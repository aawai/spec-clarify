import { createHash, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { html, raw } from "hono/html";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { assetHref, assetTypeLabel, contentDisposition, formatFileSize } from "../assets.js";
import {
  generatePassword,
  hashPassword,
  hashSessionToken,
  MIN_PASSWORD_LENGTH,
  newSessionToken,
  SESSION_TTL_MS,
  verifyPassword,
} from "../auth.js";
import {
  itemState,
  STATUS_LABELS,
  STATUSES,
  type ItemState,
  type ItemStatus,
} from "../clarification.js";
import { formatTime, renderExport } from "../export.js";
import { handleMcpHttpRequest } from "../mcp/server.js";
import { loadWorkspace, SourceError, type ProjectConfig, type Workspace } from "../project.js";
import { renderDiffHtml } from "../render/diff.js";
import {
  createDocumentRenderer,
  createReviewRenderer,
  docHref,
  type RefEnv,
} from "../render/markdown.js";
import { buildExcerpts, type DocRef, type Excerpt } from "../render/excerpt.js";
import type { ReviewGroup, ReviewItem } from "../review/model.js";
import {
  ENTRY_LABELS,
  type Entry,
  type EntryKind,
  type EntryStore,
  type ItemActivity,
} from "../store/entries.js";
import { canClarify, ROLE_LABELS, type User, type UserStore } from "../store/users.js";
import { CLIENT_SCRIPT, STYLESHEETS } from "./style.js";
import {
  alert,
  appliedChip,
  awaitingChip,
  emptyState,
  layout,
  progressBar,
  severityChip,
  staleChip,
  statusChip,
  type Html,
  type NavSection,
} from "./view.js";

export interface AppOptions {
  config: ProjectConfig;
  entries: EntryStore;
  users: UserStore;
  /** Mark the session cookie `Secure`; enable when the site is served over HTTPS. */
  secureCookies?: boolean;
  /** Enable Streamable HTTP `/mcp` when set; authenticated via `Authorization: Bearer`. */
  mcpToken?: string;
  /** Allow MCP write tools (e.g. `resolve_items`) when `/mcp` is enabled. */
  mcpWrite?: boolean;
}

interface Session {
  user: User;
  /** Hash of the session token, to end exactly this session. */
  hash: string;
}

/** `session` is set by the sign-in guard; routes registered before it run without one. */
type Env = { Variables: { session?: Session } };

function session(c: Context<Env>): Session {
  const current = c.get("session");
  if (!current) throw new Error(`${c.req.path} is served without a signed-in user`);
  return current;
}

const SESSION_COOKIE = "spec_clarify_session";
const NO_SEVERITY = "none";
const ALL_SEVERITY = "__all__";
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const PAGE_SIZE = 50;
type ListStatus = ItemStatus | "awaiting" | "pending" | "all";
const LIST_STATUS_LABELS: Record<ListStatus, string> = {
  ...STATUS_LABELS,
  awaiting: "待回复",
  pending: "待处理",
  all: "全部",
};
const LIST_STATUSES: ListStatus[] = ["pending", "all", ...STATUSES, "awaiting"];

/** List filters; detail pages carry them along so paging and "back to list" stay in the same view. */
const ListQuery = z.object({
  group: z.string().optional(),
  status: z
    .enum(LIST_STATUSES as [ListStatus, ...ListStatus[]])
    .optional()
    .catch(undefined),
  severity: z.string().optional(),
  q: z.string().trim().optional(),
  page: z.string().optional(),
});
type ListFilter = Omit<z.infer<typeof ListQuery>, "page"> & { page?: number };
const FILTER_KEYS = ["group", "status", "severity", "q"] as const;

const STATUS_DESCRIPTIONS: Record<ListStatus, string> = {
  pending: "汇总所有未澄清、需复核及待回复条目",
  all: "按审核文档原始顺序展示全部条目",
  open: "尚未提交澄清结论",
  stale: "澄清后条目内容已发生变更，须重新核对",
  awaiting: "存在未通过新澄清回复的评论或追问",
  clarified: "已依据当前条目内容完成澄清",
};
const Body = z.string().trim().min(1, "内容不能为空").max(5000, "内容长度不可超过 5000 字");
/** `base` (the latest clarification the author saw) is required for clarifications only. */
const EntryForm = z.object({
  body: Body,
  digest: z.string().min(1),
  base: z.optional(z.coerce.number().int().min(0)),
  /** `next`: after a clarification, continue with the next item in the current filter. */
  after: z.literal("next").optional(),
});
const ResolutionForm = z.object({
  clarificationId: z.coerce.number().int().min(1),
  action: z.enum(["applied", "reopened"]),
  note: z.string().trim().max(1000, "说明长度不可超过 1000 字").optional(),
});
const LoginForm = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });
const PasswordForm = z
  .object({
    current: z.string().min(1, "请输入当前密码"),
    password: z.string().min(MIN_PASSWORD_LENGTH, `新密码至少 ${MIN_PASSWORD_LENGTH} 位`).max(200),
    confirm: z.string(),
  })
  .refine((form) => form.password === form.confirm, "两次输入的新密码不一致");

interface FormState {
  kind: "clarification" | "comment" | "resolution";
  error: string;
  body: string;
  conflictLatest?: Entry;
}

function defaultStatus(user: User): ListStatus {
  return canClarify(user.role) ? "pending" : "all";
}

function parsePage(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

function parseFilter(c: Context<Env>): ListFilter {
  const parsed = ListQuery.safeParse(c.req.query());
  const filter = parsed.success ? parsed.data : {};
  const severity =
    filter.severity && filter.severity !== ALL_SEVERITY ? filter.severity : undefined;
  return {
    group: filter.group,
    status: filter.status ?? defaultStatus(session(c).user),
    severity,
    q: filter.q,
    page: parsePage(filter.page),
  };
}

/** Query string for `filter` with `overrides` applied; `undefined` overrides drop a key. */
function filterSearch(filter: ListFilter, overrides: Partial<ListFilter> = {}): string {
  const merged: ListFilter = { ...filter, ...overrides };
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = merged[key];
    if (value) params.set(key, value);
  }
  if (merged.page && merged.page > 1) params.set("page", String(merged.page));
  const search = params.toString();
  return search ? `?${search}` : "";
}

function pageNumbers(current: number, total: number): (number | "ellipsis")[] {
  const shown = new Set<number>([1, total]);
  for (let p = Math.max(1, current - 1); p <= Math.min(total, current + 1); p++) shown.add(p);
  const sorted = [...shown].sort((a, b) => a - b);
  const result: (number | "ellipsis")[] = [];
  for (const pageNumber of sorted) {
    const previous = result.at(-1);
    if (typeof previous === "number" && pageNumber - previous > 1) result.push("ellipsis");
    result.push(pageNumber);
  }
  return result;
}

function hasActiveFilter(filter: ListFilter, user: User): boolean {
  return Boolean(
    filter.group ||
    filter.severity ||
    filter.q ||
    (filter.status && filter.status !== defaultStatus(user) && filter.status !== "all"),
  );
}

function matchesQuery(item: ReviewItem, q: string): boolean {
  const needle = q.toLowerCase();
  return [item.id, item.title, item.body ?? "", ...item.fields.map((field) => field.value)].some(
    (text) => text.toLowerCase().includes(needle),
  );
}

function matchesFilter(item: ReviewItem, state: ItemState, filter: ListFilter): boolean {
  const statusMatches =
    !filter.status ||
    filter.status === "all" ||
    (filter.status === "pending"
      ? state.status === "open" || state.status === "stale" || state.awaitingReply
      : filter.status === "awaiting"
        ? state.awaitingReply
        : state.status === filter.status);
  const severityMatches =
    !filter.severity ||
    (filter.severity === NO_SEVERITY ? !item.severity : item.severity === filter.severity);
  return (
    (!filter.group || item.group.key === filter.group) &&
    statusMatches &&
    severityMatches &&
    (!filter.q || matchesQuery(item, filter.q))
  );
}

/** Stable severity ordering is shared by the list, pager and submit-and-next. */
function orderedItems(items: ReviewItem[], severities: string[]): ReviewItem[] {
  const rank = (item: ReviewItem) => {
    const index = item.severity ? severities.indexOf(item.severity) : -1;
    return index < 0 ? severities.length : index;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

/**
 * The item after `index` in review order that matches `filter`. Found by review position because
 * the current item may itself have just left the filter (e.g. clarified while viewing 未澄清).
 */
function nextInFilter(
  items: ReviewItem[],
  index: number,
  filter: ListFilter,
  activity: Map<string, ItemActivity>,
): ReviewItem | undefined {
  return items
    .slice(index + 1)
    .find((candidate) =>
      matchesFilter(candidate, itemState(candidate, activity.get(candidate.id)), filter),
    );
}

/** Groups in review order, gathered under their navigation section. */
function groupSections(groups: ReviewGroup[]): { title: string; groups: ReviewGroup[] }[] {
  const sections: { title: string; groups: ReviewGroup[] }[] = [];
  for (const group of groups) {
    const section = sections.find((candidate) => candidate.title === group.section);
    if (section) section.groups.push(group);
    else sections.push({ title: group.section, groups: [group] });
  }
  return sections;
}

/** Only same-site paths are accepted as post-login targets. */
function safeNext(next: string | undefined): string {
  return next && /^\/(?![/\\])/.test(next) ? next : "/";
}

function text(form: Record<string, unknown>, key: string): string {
  const value = form[key];
  return typeof value === "string" ? value : "";
}

export function createApp(options: AppOptions) {
  const { config, entries, users } = options;
  function documentLabel(workspace: Workspace, name: string): string {
    const doc = workspace.resolve(name);
    if (!doc) return name;
    const filename = doc.path.split("/").at(-1);
    const configured = config.reviews.some((review) => review.path === doc.path && review.title);
    if (!configured && doc.title === filename && !/^# (.+)$/m.test(doc.source)) return doc.path;
    if (doc.revision) {
      const dupes = workspace.documents.filter(
        (other) => other.path !== doc.revision!.basePath && other.title === doc.title,
      );
      return dupes.length > 0
        ? `${doc.title}（${doc.path}）`
        : `${doc.title}（${doc.revision.label}）`;
    }
    return workspace.documents.filter((other) => other.title === doc.title).length > 1
      ? `${doc.title}（${doc.path}）`
      : doc.title;
  }

  function groupLabel(workspace: Workspace, text: string, group: ReviewGroup): string {
    const name = group.defaultDocument;
    if (!name) return text;
    return text
      .split(" · ")
      .map((part) => (part === name ? documentLabel(workspace, name) : part))
      .join(" · ");
  }

  /** Referenced source lines, one column per document so conflicting passages sit side by side. */
  function excerptsView(excerpts: Excerpt[], workspace: Workspace): Html {
    return html`<section class="panel panel--padded" id="sources">
      <h2 class="section-title">原文对照</h2>
      <div class="excerpts">
        ${excerpts.map((excerpt) => {
          const doc = workspace.resolve(excerpt.path);
          const fileHref = doc?.revision
            ? docHref(doc.revision.basePath, undefined, undefined, doc.revision.id)
            : docHref(excerpt.path);
          const baseDoc = doc?.revision
            ? workspace.documents.find((candidate) => candidate.path === doc.revision!.basePath)
            : doc;
          const changedRevs = doc?.revision
            ? (baseDoc?.revisions ?? []).filter((rev) => rev.id === doc.revision!.id && rev.changed)
            : (baseDoc?.revisions ?? []).filter((rev) => rev.changed);
          return html`<div class="excerpt">
            <div class="excerpt__head">
              <a class="excerpt__file" href="${fileHref}"
                >${documentLabel(workspace, excerpt.path)}</a
              >
              ${changedRevs.map(
                (rev) =>
                  html`<a
                    class="excerpt__diff"
                    href="${`/docs/view?${new URLSearchParams({ path: baseDoc?.path ?? excerpt.path, rev: rev.id, mode: "diff" })}`}"
                    >查看 ${rev.label} 变更对比</a
                  >`,
              )}
            </div>
            ${excerpt.windows.map((window, index) => {
              const omittedFrom = (excerpt.windows[index - 1]?.end ?? 0) + 1;
              const gapHref = doc?.revision
                ? docHref(doc.revision.basePath, omittedFrom, window.start - 1, doc.revision.id)
                : docHref(excerpt.path, omittedFrom, window.start - 1);
              return html`${
                  index
                    ? html`<a class="excerpt__gap" href="${gapHref}"
                        >已省略第 ${omittedFrom}–${window.start - 1} 行（查看完整上下文）</a
                      >`
                    : ""
                }
                <div class="excerpt__lines">
                  ${window.lines.map(
                    (line) =>
                      html`<div class="excerpt__line${line.hit ? " is-hit" : ""}">
                        <span class="excerpt__number">${line.number}</span
                        ><span class="excerpt__text">${line.text}</span>
                      </div>`,
                  )}
                </div>`;
            })}
          </div>`;
        })}
      </div>
    </section>`;
  }
  const reviewMd = createReviewRenderer();
  const entryMd = createReviewRenderer({ breaks: true });
  const documentMd = createDocumentRenderer({ trustHtml: config.trustDocumentHtml });
  const loginFailures = new Map<string, { count: number; lockedUntil: number }>();
  const receipts = new Map<
    string,
    { token: string; target: string; previous: string; entryId: number; expires: number }
  >();
  // Unknown usernames are checked against this hash so they take as long as wrong passwords.
  const dummyHash = hashPassword(generatePassword());
  const app = new Hono<Env>();

  const page = (c: Context<Env>, pageTitle: string, active: NavSection | undefined, body: Html) =>
    layout({ siteTitle: config.title, pageTitle, active, user: c.get("session")?.user }, body);
  const message = (
    c: Context<Env>,
    status: 403 | 404 | 503,
    title: string,
    text: string,
    back?: { href: string; label: string },
  ) =>
    c.html(
      page(
        c,
        title,
        undefined,
        html`<div class="page-head"><h1>${title}</h1></div>
          ${emptyState(text, back)}`,
      ),
      status,
    );

  // The item list for a few hundred items is several hundred KB of HTML; compressed it is a
  // small fraction of that, which matters on slow office networks.
  app.use(compress());
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("Content-Security-Policy")) {
      const images = config.allowExternalImages ? "* data:" : "'self' data:";
      c.header(
        "Content-Security-Policy",
        `default-src 'self'; img-src ${images}; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'`,
      );
    }
    c.header("X-Content-Type-Options", "nosniff");
  });
  const mcpToken = options.mcpToken?.trim() || undefined;
  if (mcpToken) {
    const expectedDigest = createHash("sha256").update(mcpToken).digest();
    app.all("/mcp", async (c) => {
      const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
      if (!match?.[1]) {
        return c.json(
          { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null },
          401,
          { "WWW-Authenticate": "Bearer" },
        );
      }
      const givenDigest = createHash("sha256").update(match[1]).digest();
      if (!timingSafeEqual(givenDigest, expectedDigest)) {
        return c.json(
          { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null },
          401,
          { "WWW-Authenticate": "Bearer" },
        );
      }
      return await handleMcpHttpRequest(
        { config, entries },
        c.req.raw,
        options.mcpWrite ? { allowWrite: true } : undefined,
      );
    });
  }
  app.use(csrf());

  app.onError((error, c) => {
    // Middleware rejections (CSRF) carry their own response; they are not server faults.
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof SourceError) {
      // Nothing is shown or recorded until the sources parse again: records must never attach to
      // an item text that the site can no longer read.
      return message(
        c,
        503,
        "文档读取失败，服务暂不可用",
        `错误详情：${error.message}。请修复对应文档后刷新页面；为保证数据一致性，恢复前全站暂停浏览与提交。`,
      );
    }
    console.error(error);
    return c.text("服务异常，请稍后重试或联系管理员。", 500);
  });

  for (const sheet of STYLESHEETS) {
    app.get(sheet.href, (c) =>
      c.body(sheet.css, 200, {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "public, max-age=31536000, immutable",
      }),
    );
  }
  app.get(CLIENT_SCRIPT.href, (c) =>
    c.body(CLIENT_SCRIPT.js, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    }),
  );

  const loginPage = (c: Context<Env>, next: string, error?: string, username = "") =>
    c.html(
      page(
        c,
        "登录",
        undefined,
        html`<div class="login-shell">
          <div class="login-brand">
            <span class="brand__mark" aria-hidden="true">SC</span>
            <span>${config.title}</span>
          </div>
          <form method="post" action="/login" class="panel panel--padded form">
            <div class="login-head">
              <h1>登录</h1>
            </div>
            ${error ? alert("danger", error) : ""}
            <input type="hidden" name="next" value="${next}" />
            <ui-field name="username">
              <ui-field-label>用户名</ui-field-label>
              <ui-input>
                <input name="username" value="${username}" required autocomplete="username" />
              </ui-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-field name="password">
              <ui-field-label>密码</ui-field-label>
              <ui-password-input name="password" required>
                <input type="password" name="password" required autocomplete="current-password" />
                <ui-password-input-toggle>
                  <button type="button" aria-label="显示密码"></button>
                </ui-password-input-toggle>
              </ui-password-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-button>
              <button type="submit" data-variant="solid" class="btn--full">登录</button>
            </ui-button>
            <p class="field-hint">账号由管理员统一分配；如遗忘密码，请联系管理员重置。</p>
          </form>
        </div>`,
      ),
      error ? 401 : 200,
    );

  app.get("/login", (c) => loginPage(c, safeNext(c.req.query("next"))));

  app.post("/login", async (c) => {
    const submitted = await c.req.parseBody();
    const next = safeNext(text(submitted, "next"));
    const parsed = LoginForm.safeParse(submitted);
    if (!parsed.success) return loginPage(c, next, "请填写用户名与密码。");
    const { username, password } = parsed.data;
    const key = username.toLowerCase();
    const now = Date.now();
    const failures = loginFailures.get(key);
    if (failures && failures.lockedUntil > now) {
      return loginPage(
        c,
        next,
        "连续登录失败次数过多，账号已临时锁定，请于 15 分钟后重试。",
        username,
      );
    }
    const user = await users.byUsername(username);
    const valid = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
    if (!user || !valid || user.disabled) {
      const count = (failures?.count ?? 0) + 1;
      loginFailures.set(key, {
        count: count >= MAX_LOGIN_FAILURES ? 0 : count,
        lockedUntil: count >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCK_MS : 0,
      });
      return loginPage(c, next, "用户名、密码有误，或该账号已被停用。", username);
    }
    loginFailures.delete(key);
    const token = newSessionToken();
    await users.createSession(user.id, hashSessionToken(token), new Date(now + SESSION_TTL_MS));
    setCookie(c, SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: options.secureCookies ?? false,
      maxAge: SESSION_TTL_MS / 1000,
    });
    return c.redirect(next, 303);
  });

  // Every route below requires a signed-in, enabled user.
  app.use(async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const sessionHash = token ? hashSessionToken(token) : undefined;
    const user = sessionHash ? await users.sessionUser(sessionHash) : undefined;
    if (!user || !sessionHash) {
      const target = c.req.method === "GET" ? c.req.path + new URL(c.req.url).search : "/";
      return c.redirect(`/login?${new URLSearchParams({ next: target })}`, 303);
    }
    c.set("session", { user, hash: sessionHash });
    await next();
  });

  app.post("/logout", async (c) => {
    await users.deleteSession(session(c).hash);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    receipts.delete(session(c).hash);
    return c.redirect("/login", 303);
  });

  const accountPage = (c: Context<Env>, notice?: Html, httpStatus: 200 | 422 = 200) => {
    const { user } = session(c);
    return c.html(
      page(
        c,
        "账户",
        "account",
        html`<div class="panel panel--padded form narrow">
          <h1>账户</h1>
          <dl class="profile">
            <dt>用户名</dt>
            <dd class="mono">${user.username}</dd>
            <dt>姓名</dt>
            <dd>${user.displayName}</dd>
            <dt>角色</dt>
            <dd>
              ${ROLE_LABELS[user.role]}${canClarify(user.role) ? "（权限：提交澄清、发表评论）" : "（权限：仅发表评论与追问）"}
            </dd>
          </dl>
          <ui-separator></ui-separator>
          <form method="post" action="/account/password" class="form">
            <h2 class="section-title">修改密码</h2>
            ${notice ?? ""}
            <ui-field name="current">
              <ui-field-label>当前密码</ui-field-label>
              <ui-password-input name="current" required>
                <input type="password" name="current" required autocomplete="current-password" />
                <ui-password-input-toggle>
                  <button type="button" aria-label="显示当前密码"></button>
                </ui-password-input-toggle>
              </ui-password-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-field name="password">
              <ui-field-label>新密码</ui-field-label>
              <ui-password-input name="password" required>
                <input
                  type="password"
                  name="password"
                  required
                  minlength="${MIN_PASSWORD_LENGTH}"
                  autocomplete="new-password"
                />
                <ui-password-input-toggle>
                  <button type="button" aria-label="显示新密码"></button>
                </ui-password-input-toggle>
              </ui-password-input>
              <ui-field-description
                >密码长度不少于 ${MIN_PASSWORD_LENGTH}
                位；修改密码后，其他已登录设备的会话将自动注销。</ui-field-description
              >
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-field name="confirm">
              <ui-field-label>确认新密码</ui-field-label>
              <ui-password-input name="confirm" required>
                <input type="password" name="confirm" required autocomplete="new-password" />
                <ui-password-input-toggle>
                  <button type="button" aria-label="显示确认新密码"></button>
                </ui-password-input-toggle>
              </ui-password-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <div>
              <ui-button>
                <button type="submit" data-variant="solid">修改密码</button>
              </ui-button>
            </div>
          </form>
        </div>`,
      ),
      httpStatus,
    );
  };

  app.get("/account", (c) =>
    accountPage(c, c.req.query("changed") ? alert("success", "密码已更新") : undefined),
  );

  app.post("/account/password", async (c) => {
    const parsed = PasswordForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return accountPage(
        c,
        alert("danger", parsed.error.issues.map((issue) => issue.message).join("；")),
        422,
      );
    }
    const user = await users.byId(session(c).user.id);
    if (!user || !(await verifyPassword(parsed.data.current, user.passwordHash))) {
      return accountPage(c, alert("danger", "当前密码不正确"), 422);
    }
    await users.setPassword(user.id, await hashPassword(parsed.data.password), session(c).hash);
    return c.redirect("/account?changed=1", 303);
  });

  const inline = (value: string, env: RefEnv) => raw(reviewMd.renderInline(value, env));
  const plain = (value: string) => inline(value, { resolve: () => undefined });
  const refEnv = (workspace: Workspace, item: ReviewItem): RefEnv => {
    const defaultDocument = item.defaultDocument ?? item.group.defaultDocument;
    return {
      defaultDocument,
      currentDocument: defaultDocument,
      fallbackDocument: item.group.source,
      assets: workspace.assets,
      resolveAsset: workspace.resolveAsset,
      resolve: (name) => {
        const doc = workspace.resolve(name);
        if (!doc) return undefined;
        return {
          path: doc.path,
          lineCount: doc.lineCount,
          title: documentLabel(workspace, name),
          revision: doc.revision
            ? { id: doc.revision.id, basePath: doc.revision.basePath }
            : undefined,
        };
      },
    };
  };
  const severity = (value: string) => severityChip(value, config.severities);

  app.get("/", async (c) => {
    const workspace = await loadWorkspace(config);
    const { review, reviews } = workspace;
    const activity = await entries.activity();
    const { user } = session(c);
    const filter = parseFilter(c);
    const activeFilter = hasActiveFilter(filter, user);
    const states = new Map(
      review.items.map((item) => [item.id, itemState(item, activity.get(item.id))]),
    );
    const state = (item: ReviewItem) =>
      states.get(item.id) ?? { status: "open" as const, awaitingReply: false, applied: false };

    const ordered =
      filter.status === "pending" ? orderedItems(review.items, config.severities) : review.items;
    const items = ordered.filter((item) => matchesFilter(item, state(item), filter));
    // Status tab counts honour every filter except the status itself.
    const statusScope = review.items.filter((item) =>
      matchesFilter(item, state(item), { ...filter, status: undefined }),
    );
    const clarified = (list: ReviewItem[]) =>
      list.filter((item) => state(item).status === "clarified").length;
    const clarifiedAwaiting = (list: ReviewItem[]) =>
      list.filter((item) => state(item).status === "clarified" && state(item).awaitingReply).length;

    const groupLink = (group: ReviewGroup | undefined) => {
      const groupItems = group ? review.items.filter((item) => item.group === group) : review.items;
      const done = clarified(groupItems);
      const awaitingClarified = clarifiedAwaiting(groupItems);
      const unresolvedCount = groupItems.filter((item) => {
        const currentStatus = state(item).status;
        return currentStatus === "open" || currentStatus === "stale";
      }).length;
      const pendingCount = groupItems.filter((item) =>
        matchesFilter(item, state(item), { status: "pending" }),
      ).length;
      const current = group?.key === filter.group;
      const badgeClass =
        pendingCount === 0
          ? "group-nav__badge is-zero"
          : unresolvedCount === 0
            ? "group-nav__badge group-nav__badge--accent"
            : "group-nav__badge";
      const badgeLabel =
        pendingCount > 0 && unresolvedCount === 0
          ? `待回复 ${pendingCount}`
          : `待办 ${pendingCount}`;
      const badgeTitle =
        pendingCount > 0 && unresolvedCount === 0
          ? "已提交澄清，尚有新评论或追问待回复"
          : "该分组待处理条目数（含未澄清、需复核及待回复）";
      return html`<a
        class="group-nav__link"
        href="/${filterSearch(filter, { group: group?.key, page: undefined })}"
        ${current ? html`aria-current="true"` : ""}
      >
        <span>${group ? group.label : "全部条目"}</span>
        <span class="group-nav__counts">
          ${
            filter.status === "pending"
              ? html`<span class="${badgeClass}" title="${badgeTitle}">${badgeLabel}</span>`
              : ""
          }
          <span class="group-nav__count" title="已澄清 / 总条目数"
            >${done}/${groupItems.length}</span
          >
        </span>
        ${progressBar(done, groupItems.length, undefined, awaitingClarified)}
      </a>`;
    };

    const statusTab = (value: ListStatus, label: string) => {
      const count = statusScope.filter((item) =>
        matchesFilter(item, state(item), { status: value }),
      ).length;
      return html`<a
        class="status-tab"
        href="/${filterSearch(filter, { status: value, page: undefined })}"
        title="${STATUS_DESCRIPTIONS[value]}"
        ${value === filter.status ? html`aria-current="true"` : ""}
      >
        ${label}<span class="tab-count">${count}</span>
      </a>`;
    };
    const presentSeverities = new Set(review.items.map((item) => item.severity));
    const severityOptions = [
      ...config.severities.filter((value) => presentSeverities.has(value)),
      ...[...presentSeverities]
        .filter(
          (value): value is string => Boolean(value) && !config.severities.includes(value ?? ""),
        )
        .sort(),
    ];
    const severityValue = filter.severity ?? ALL_SEVERITY;
    const severitySelect = severityOptions.length
      ? html`<ui-field class="filter-bar__severity">
          <ui-field-label class="sr-only">严重度</ui-field-label>
          <ui-select name="severity" default-value="${severityValue}" data-autosubmit-select>
            <ui-select-trigger>
              <button type="button">
                <ui-select-value></ui-select-value>
              </button>
            </ui-select-trigger>
            <ui-select-content>
              <ui-select-item value="${ALL_SEVERITY}">
                全部严重度
                <ui-select-item-indicator></ui-select-item-indicator>
              </ui-select-item>
              ${severityOptions.map(
                (value) =>
                  html`<ui-select-item value="${value}">
                    ${value}
                    <ui-select-item-indicator></ui-select-item-indicator>
                  </ui-select-item>`,
              )}
              ${
                presentSeverities.has(undefined)
                  ? html`<ui-select-item value="${NO_SEVERITY}">
                      未标注严重度
                      <ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>`
                  : ""
              }
            </ui-select-content>
          </ui-select>
        </ui-field>`
      : "";

    const totalItems = items.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
    const currentPage = Math.min(filter.page ?? 1, totalPages);
    const pageStart = (currentPage - 1) * PAGE_SIZE;
    const pagedItems = items.slice(pageStart, pageStart + PAGE_SIZE);
    const displayStart = totalItems ? pageStart + 1 : 0;
    const displayEnd = pageStart + pagedItems.length;
    const pageFilter: ListFilter = { ...filter, page: currentPage > 1 ? currentPage : undefined };
    const itemSearch = filterSearch(pageFilter);

    const table = totalItems
      ? html`<div class="items">
          <table class="items-table">
            <thead>
              <tr>
                <th class="col-id">编号</th>
                <th class="col-title">条目</th>
                <th class="col-chip">严重度</th>
                <th class="col-status">状态</th>
                <th class="col-num">记录数</th>
                <th class="col-time">最近更新</th>
              </tr>
            </thead>
            <tbody>
              ${pagedItems.map((item) => {
                const itemActivity = activity.get(item.id);
                const { status, awaitingReply, applied } = state(item);
                return html`<tr>
                  <td class="col-id mono">${item.id}</td>
                  <td class="col-title">
                    <a class="item-link" href="/items/${encodeURIComponent(item.id)}${itemSearch}"
                      >${plain(item.title)}</a
                    >
                    ${
                      !filter.group || item.severity
                        ? html`<div class="item-meta">
                            ${item.severity ? html`<span class="item-severity-mobile">${severity(item.severity)}</span>` : ""}
                            ${filter.group ? "" : html`<span>${groupLabel(workspace, item.group.title, item.group)}</span>`}
                          </div>`
                        : ""
                    }
                  </td>
                  <td class="col-chip">${item.severity ? severity(item.severity) : ""}</td>
                  <td class="col-status">
                    <div class="status-cell">
                      ${statusChip(status)} ${awaitingReply ? awaitingChip() : ""}
                      ${applied ? appliedChip() : ""}
                    </div>
                  </td>
                  <td class="col-num">
                    ${itemActivity?.entryCount ? itemActivity.entryCount : "—"}
                  </td>
                  <td class="col-time muted">
                    ${itemActivity ? formatTime(itemActivity.lastActivity) : "—"}
                  </td>
                </tr>`;
              })}
            </tbody>
          </table>
        </div>`
      : activeFilter
        ? emptyState("未检索到符合当前筛选条件的条目", { href: "/", label: "清除筛选" })
        : review.items.length
          ? emptyState("当前暂无待处理条目", { href: "/?status=all", label: "查看全部条目" })
          : emptyState("审核文档中尚未包含任何条目");

    return c.html(
      page(
        c,
        "澄清条目",
        "items",
        html`<div class="page-head">
            <div>
              <h1>澄清条目</h1>
              <p class="muted">
                来源：
                ${reviews.map(
                  (doc, index) =>
                    html`${index ? "、" : ""}<a href="${docHref(doc.path)}"
                        >${documentLabel(workspace, doc.path)}</a
                      >`,
                )}
              </p>
            </div>
            <div class="overall">
              <div class="overall__progress">
                ${progressBar(clarified(review.items), review.items.length, "已澄清", clarifiedAwaiting(review.items))}
              </div>
              ${
                filter.status === "pending" && items[0]
                  ? html`<ui-button>
                      <a
                        data-variant="solid"
                        href="/items/${encodeURIComponent(items[0].id)}${itemSearch}"
                        >开始连续处理</a
                      >
                    </ui-button>`
                  : ""
              }
            </div>
          </div>
          ${(() => {
            const activeGroup = filter.group
              ? review.groups.find((group) => group.key === filter.group)
              : undefined;
            const activeGroupItems = activeGroup
              ? review.items.filter((item) => item.group === activeGroup)
              : review.items;
            const activeDone = clarified(activeGroupItems);
            const activePending = activeGroupItems.filter((item) =>
              matchesFilter(item, state(item), { status: "pending" }),
            ).length;
            const groupNavInner = html`${
              filter.status === "pending"
                ? html`<div class="group-nav__section">文档分组（待处理 / 已澄清）</div>`
                : ""
            }
            ${groupLink(undefined)}
            ${groupSections(review.groups).map(
              (section) =>
                html`<div class="group-nav__section">
                    ${section.groups[0] ? groupLabel(workspace, section.title, section.groups[0]) : section.title}
                  </div>
                  ${section.groups.map(groupLink)}`,
            )}`;
            const pageHref = (targetPage: number) =>
              `/${filterSearch(filter, { page: targetPage > 1 ? targetPage : undefined })}`;
            const listFooter = totalItems
              ? html`<div class="list-footer">
                  <span class="list-footer__range"
                    >当前显示第 ${displayStart}–${displayEnd} 条，共 ${totalItems} 条<span
                      class="list-footer__export"
                    >
                      · 通过顶栏「导出记录」可导出全部 ${review.items.length} 条</span
                    ></span
                  >
                  ${
                    totalPages > 1
                      ? html`<nav class="pagination" aria-label="分页">
                          ${
                            currentPage > 1
                              ? html`<ui-button>
                                  <a
                                    data-size="sm"
                                    href="${pageHref(currentPage - 1)}"
                                    accesskey="p"
                                    data-shortcut-target="prev"
                                    title="上一页（快捷键 P）"
                                    >‹ 上一页</a
                                  >
                                </ui-button>`
                              : html`<ui-button disabled>
                                  <button type="button" data-size="sm">‹ 上一页</button>
                                </ui-button>`
                          }
                          <div class="pagination__pages">
                            ${pageNumbers(currentPage, totalPages).map((entry) =>
                              entry === "ellipsis"
                                ? html`<span class="pagination__ellipsis" aria-hidden="true"
                                    >…</span
                                  >`
                                : html`<a
                                    class="pagination__page"
                                    href="${pageHref(entry)}"
                                    ${entry === currentPage ? html`aria-current="page"` : ""}
                                    >${entry}</a
                                  >`,
                            )}
                          </div>
                          ${
                            currentPage < totalPages
                              ? html`<ui-button>
                                  <a
                                    data-size="sm"
                                    href="${pageHref(currentPage + 1)}"
                                    accesskey="n"
                                    data-shortcut-target="next"
                                    title="下一页（快捷键 N）"
                                    >下一页 ›</a
                                  >
                                </ui-button>`
                              : html`<ui-button disabled>
                                  <button type="button" data-size="sm">下一页 ›</button>
                                </ui-button>`
                          }
                        </nav>`
                      : ""
                  }
                </div>`
              : "";
            return html`<div class="list-layout">
              <nav
                class="group-nav group-nav--desktop"
                aria-label="${filter.status === "pending" ? "分组（待处理与已澄清进度）" : "分组"}"
              >
                ${groupNavInner}
              </nav>
              <div class="mobile-drawer-bar">
                <ui-drawer side="left">
                  <ui-drawer-trigger>
                    <button type="button" class="mobile-drawer-trigger">
                      <span>分组：${activeGroup ? activeGroup.label : "全部条目"}</span>
                      <span class="mobile-drawer-meta">
                        ${filter.status === "pending" ? `待办 ${activePending} · ` : ""}${activeDone}/${activeGroupItems.length}
                      </span>
                    </button>
                  </ui-drawer-trigger>
                  <ui-drawer-backdrop hidden></ui-drawer-backdrop>
                  <ui-drawer-content hidden>
                    <div class="drawer-head">
                      <ui-drawer-title>文档分组</ui-drawer-title>
                      <ui-drawer-close>
                        <button type="button" data-variant="ghost" data-size="sm">关闭</button>
                      </ui-drawer-close>
                    </div>
                    <nav class="drawer-scroll" aria-label="移动端分组">${groupNavInner}</nav>
                  </ui-drawer-content>
                </ui-drawer>
              </div>
              <section>
                <div class="status-bar">
                  <nav class="status-tabs" aria-label="状态">
                    <span
                      class="status-tabs__group status-tabs__group--views"
                      role="group"
                      aria-label="视图"
                    >
                      ${statusTab("pending", LIST_STATUS_LABELS.pending)}
                      ${statusTab("all", LIST_STATUS_LABELS.all)}
                    </span>
                    <ui-separator orientation="vertical" class="status-tabs__sep"></ui-separator>
                    <span
                      class="status-tabs__group status-tabs__group--states"
                      role="group"
                      aria-label="状态分布"
                    >
                      ${statusTab("open", LIST_STATUS_LABELS.open)}
                      ${statusTab("stale", LIST_STATUS_LABELS.stale)}
                      ${statusTab("awaiting", LIST_STATUS_LABELS.awaiting)}
                      ${statusTab("clarified", LIST_STATUS_LABELS.clarified)}
                    </span>
                  </nav>
                  ${
                    filter.status === "pending"
                      ? html`<p class="status-hint muted">
                          汇总未澄清、需复核及待回复条目，按严重度降序排列。
                        </p>`
                      : filter.status === "awaiting"
                        ? html`<p class="status-hint muted">
                            当前仅展示存在未回复评论或追问的条目。
                          </p>`
                        : filter.status === "stale"
                          ? html`<p class="status-hint muted">
                              条目内容在最近一次澄清后已修订，请重新核对并确认澄清结论。
                            </p>`
                          : filter.status === "clarified"
                            ? html`<p class="status-hint muted">
                                已基于最新条目内容完成澄清；如同时标注「待回复」，表示此后仍有新追问。
                              </p>`
                            : ""
                  }
                </div>
                <form
                  class="filter-bar"
                  method="get"
                  action="/"
                  role="search"
                  data-active-query="${filter.q ? "1" : "0"}"
                >
                  ${filter.group ? html`<input type="hidden" name="group" value="${filter.group}" />` : ""}
                  ${filter.status ? html`<input type="hidden" name="status" value="${filter.status}" />` : ""}
                  ${severitySelect}
                  <ui-field class="filter-bar__search">
                    <ui-field-label class="sr-only">关键词</ui-field-label>
                    <ui-input-group data-autosubmit-clear>
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        aria-hidden="true"
                      >
                        <circle cx="11" cy="11" r="7" />
                        <path d="m20 20-3.5-3.5" />
                      </svg>
                      <ui-input>
                        <input
                          type="search"
                          name="q"
                          value="${filter.q ?? ""}"
                          placeholder="搜索编号或关键词（/）"
                          accesskey="q"
                          data-shortcut-target="search"
                          title="搜索编号或关键词（快捷键 / 或 Q）"
                        />
                      </ui-input>
                      <ui-input-clear>
                        <button type="button" aria-label="清空搜索">
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            aria-hidden="true"
                          >
                            <path d="M18 6 6 18M6 6l12 12" />
                          </svg>
                        </button>
                      </ui-input-clear>
                    </ui-input-group>
                  </ui-field>
                  <ui-button>
                    <button type="submit" data-variant="solid">筛选</button>
                  </ui-button>
                  ${
                    activeFilter
                      ? html`<ui-button>
                          <a data-variant="ghost" href="/">清除筛选</a>
                        </ui-button>`
                      : ""
                  }
                  <span class="result-count"
                    >${
                      totalItems === review.items.length
                        ? `共 ${totalItems} 条`
                        : `已筛选 ${totalItems} / ${review.items.length} 条`
                    }</span
                  >
                </form>
                ${table} ${listFooter}
              </section>
            </div>`;
          })()}`,
      ),
    );
  });

  /** `httpStatus` is 422 for invalid input and 409 when newer state rejected the submission. */
  const renderItem = async (
    c: Context<Env>,
    id: string,
    form?: FormState,
    httpStatus: 200 | 409 | 422 = 200,
  ) => {
    const workspace = await loadWorkspace(config);
    const filter = parseFilter(c);
    const items =
      filter.status === "pending"
        ? orderedItems(workspace.review.items, config.severities)
        : workspace.review.items;
    const index = items.findIndex((candidate) => candidate.id === id);
    const item = items[index];
    if (!item) {
      return message(c, 404, "未找到指定条目", `审核文档中不存在编号为「${id}」的条目。`, {
        href: "/",
        label: "返回列表",
      });
    }
    const { user } = session(c);
    const search = filterSearch(filter);
    const receipt = receipts.get(session(c).hash);
    const showReceipt =
      !form &&
      receipt &&
      receipt.target === id &&
      receipt.expires > Date.now() &&
      receipt.token === c.req.query("receipt");
    if (showReceipt) receipts.delete(session(c).hash);
    const [history, activity] = await Promise.all([
      entries.entriesFor(item.id),
      entries.activity(),
    ]);
    const clarification = history.filter((entry) => entry.kind === "clarification").at(-1);
    const itemActivity = activity.get(item.id);
    const { status, awaitingReply, applied } = itemState(item, itemActivity);
    const latestResolution = itemActivity?.latestResolution;
    // Review text is rendered before the page so the references it links can be excerpted.
    const refs: DocRef[] = [];
    const env: RefEnv = { ...refEnv(workspace, item), refs };
    const fields = item.fields.map((field) => ({
      label: field.label,
      value: inline(field.value, env),
    }));
    const reviewBody = item.body ? raw(reviewMd.render(item.body, env)) : undefined;
    const excerpts = buildExcerpts(refs, (path) => workspace.resolve(path)?.source);
    const backlinks = items
      .filter((other) => other.related.includes(item.id))
      .map((other) => other.id);

    // Paging walks the filtered list in review order; the current item may have left the filter
    // (e.g. just clarified while viewing "未澄清"), so neighbours are found by review position.
    const inFilter = (candidate: ReviewItem) =>
      matchesFilter(candidate, itemState(candidate, activity.get(candidate.id)), filter);
    const matching = items.filter(inFilter);
    const previous = items.slice(0, index).filter(inFilter).at(-1);
    const next = nextInFilter(items, index, filter, activity);
    const position = matching.indexOf(item);

    const prefill = c.req.query("prefill") === "1";
    const itemHref = (target: string) => `/items/${encodeURIComponent(target)}${search}`;
    const prefillParams = new URLSearchParams(search.slice(1));
    prefillParams.set("prefill", "1");
    const prefillHref = `/items/${encodeURIComponent(item.id)}?${prefillParams}#clarify`;
    const pagerButton = (
      target: ReviewItem | undefined,
      label: string,
      shortcut: string,
      shortcutTitle: string,
      shortcutTarget: "prev" | "next",
    ) =>
      target
        ? html`<ui-button>
            <a
              data-size="sm"
              href="${itemHref(target.id)}"
              accesskey="${shortcut}"
              data-shortcut-target="${shortcutTarget}"
              title="${shortcutTitle}（快捷键 ${shortcut.toUpperCase()}）"
              >${label} <kbd class="kbd" aria-hidden="true">${shortcut.toUpperCase()}</kbd></a
            >
          </ui-button>`
        : html`<ui-button disabled>
            <button type="button" data-size="sm">${label}</button>
          </ui-button>`;
    const idLinks = (ids: string[]) =>
      ids.map(
        (relatedId) => html`<a class="tag tag--id" href="${itemHref(relatedId)}">${relatedId}</a>`,
      );

    const isCurrentClarification = (entry: Entry) => entry.id === clarification?.id;
    const clarifyOpen =
      !clarification ||
      form?.kind === "clarification" ||
      status === "stale" ||
      awaitingReply ||
      prefill;
    const historyOpen =
      awaitingReply || history.some((entry) => entry.kind === "comment") || history.length > 1;

    const entryView = (entry: Entry) =>
      html`<li id="entry-${entry.id}" class="entry entry--${entry.kind}">
        <ui-avatar aria-hidden="true">
          <ui-avatar-fallback>${Array.from(entry.author.displayName)[0] ?? ""}</ui-avatar-fallback>
        </ui-avatar>
        <div>
          <div class="entry__meta">
            <span class="entry__author">${entry.author.displayName}</span>
            <span class="tag tag--role">${ROLE_LABELS[entry.author.role]}</span>
            <span class="muted">${ENTRY_LABELS[entry.kind]}</span>
            <span class="muted">${formatTime(entry.createdAt)}</span>
            ${entry.itemDigest !== item.digest ? staleChip("基于历史版本") : ""}
          </div>
          ${
            isCurrentClarification(entry)
              ? html`<p class="muted entry__deduped">
                  ${history.length === 1 ? "此为当前唯一澄清记录，" : "此为当前生效澄清，"}完整内容见「<a
                    href="#current-clarification"
                    >当前澄清</a
                  >」。
                </p>`
              : html`<div class="prose entry__body">${raw(entryMd.render(entry.body, env))}</div>`
          }
        </div>
      </li>`;

    const errorFor = (kind: FormState["kind"]) => {
      if (form?.kind !== kind) return "";
      const errorTitle = httpStatus === 409 ? "提交失败：存在版本冲突" : "表单校验未通过";
      if ((kind === "clarification" || kind === "resolution") && form.conflictLatest) {
        const latest = form.conflictLatest;
        const excerpt = latest.body.length > 280 ? `${latest.body.slice(0, 280)}…` : latest.body;
        return alert(
          "danger",
          errorTitle,
          html`<p>${form.error}</p>
            <div class="conflict-latest">
              <div class="conflict-latest__label">
                ${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）的最新澄清摘要：
              </div>
              <div class="prose conflict-latest__body">${raw(entryMd.render(excerpt, env))}</div>
            </div>`,
        );
      }
      return alert("danger", errorTitle, form.error);
    };
    const valueFor = (kind: FormState["kind"]) => {
      if (form?.kind === kind) return form.body;
      if (kind === "clarification" && prefill && clarification) return clarification.body;
      return "";
    };
    const action = (kind: string) => `/items/${encodeURIComponent(item.id)}/${kind}${search}`;

    const clarifyFormInner = html`<form
      method="post"
      action="${action("clarifications")}"
      class="form"
    >
      ${errorFor("clarification")}
      <input type="hidden" name="digest" value="${item.digest}" />
      <input type="hidden" name="base" value="${clarification?.id ?? 0}" />
      <ui-field name="body">
        <div class="field__label-row">
          <ui-field-label>澄清内容</ui-field-label>
          ${
            clarification
              ? prefill && form?.kind !== "clarification"
                ? html`<span class="field-hint"
                    >已引用上一版正文 · <a href="${itemHref(item.id)}#clarify">重置</a></span
                  >`
                : html`<ui-button>
                    <a
                      data-size="sm"
                      href="${prefillHref}"
                      title="此操作将重新加载页面并填充上一版正文，当前未提交的草稿将被覆盖"
                      >载入上一版正文</a
                    >
                  </ui-button>`
              : ""
          }
        </div>
        <ui-textarea
          auto-resize
          submit-shortcut="mod+enter"
          ${next ? html`data-submit-button="clarify-next"` : ""}
        >
          <textarea
            id="clarify-body"
            class="clarify-textarea"
            name="body"
            rows="6"
            required
            maxlength="5000"
            accesskey="c"
            placeholder="请填写澄清结论、决策依据及待修订的文档位置"
          >
${valueFor("clarification")}</textarea>
        </ui-textarea>
        <ui-field-description>
          ${
            status === "stale"
              ? "条目内容已更新，请对照上方「当前澄清」核对后重新提交。"
              : `操作人：${user.displayName}（记录永久留存）。`
          }支持
          Markdown 与 <code>文件:行号</code> 自动链接，按 <code>⌘/Ctrl+Enter</code> 提交。
        </ui-field-description>
        <ui-field-error></ui-field-error>
      </ui-field>
      ${
        next
          ? html`<div class="clarify-actions">
              <ui-button class="clarify-actions__primary">
                <button
                  id="clarify-next"
                  type="submit"
                  name="after"
                  value="next"
                  data-variant="solid"
                  accesskey="s"
                  title="${clarification ? "更新澄清并进入下一条" : "提交澄清并进入下一条"}（快捷键 ⌘/Ctrl+Enter）"
                >
                  ${clarification ? "更新并下一条" : "提交并下一条"}
                  <kbd class="kbd" aria-hidden="true">S</kbd>
                </button>
              </ui-button>
              <ui-button>
                <button type="submit">${clarification ? "更新澄清" : "提交澄清"}</button>
              </ui-button>
            </div>`
          : html`<ui-button>
              <button type="submit" data-variant="solid" class="btn--full">
                ${clarification ? "更新澄清" : "提交澄清"}
              </button>
            </ui-button>`
      }
    </form>`;

    const clarifyForm = canClarify(user.role)
      ? clarification
        ? html`<ui-collapsible
            id="clarify"
            class="panel panel--collapsible"
            ${clarifyOpen ? "default-open" : ""}
          >
            <ui-collapsible-trigger>
              <button
                type="button"
                class="section-collapsible__trigger"
                aria-expanded="${clarifyOpen ? "true" : "false"}"
              >
                更新澄清
              </button>
            </ui-collapsible-trigger>
            <ui-collapsible-panel keep-mounted ${clarifyOpen ? "" : "hidden"}>
              <div class="section-collapsible__body">${clarifyFormInner}</div>
            </ui-collapsible-panel>
          </ui-collapsible>`
        : html`<section id="clarify" class="panel panel--padded">
            <h2 class="section-title">提交澄清</h2>
            ${clarifyFormInner}
          </section>`
      : html`<section class="panel panel--padded">
          <p class="readonly-note">
            当前账号仅具备评论与追问权限，澄清结论须由产品或管理员提交。如需确认细节，请在「评论 /
            追问」区发起讨论。
          </p>
        </section>`;

    const body = html`${
        canClarify(user.role) && clarifyOpen
          ? html`<a class="skip-link" href="#clarify-body">跳至澄清输入框</a>`
          : !canClarify(user.role)
            ? html`<a class="skip-link" href="#comment-body">跳至评论输入框</a>`
            : ""
      }
      <div class="detail-top">
        <nav class="breadcrumbs" aria-label="面包屑导航">
          <span class="breadcrumbs__item"
            ><a class="breadcrumbs__link" href="/${search}"
              >${hasActiveFilter(filter, user) ? "澄清条目（筛选结果）" : filter.status === "all" && defaultStatus(user) !== "all" ? "澄清条目（全部）" : "澄清条目"}</a
            ></span
          >
          <span class="breadcrumbs__separator" aria-hidden="true">/</span>
          <span class="breadcrumbs__item"
            ><a
              class="breadcrumbs__link"
              href="/${filterSearch(filter, { group: item.group.key, page: undefined })}"
              >${groupLabel(workspace, item.group.title, item.group)}</a
            ></span
          >
        </nav>
        <nav class="pager" aria-label="翻页">
          ${pagerButton(previous, "‹ 上一条", "p", "上一条", "prev")}
          <span class="pager__position">
            ${position >= 0 ? `${position + 1} / ${matching.length}` : `不在当前筛选范围内（共 ${matching.length} 条）`}
          </span>
          ${pagerButton(next, "下一条 ›", "n", "下一条", "next")}
        </nav>
      </div>
      <header class="item-head">
        <h1>${plain(item.title)}</h1>
        <div class="item-head__meta">
          <span class="tag tag--id">${item.id}</span>
          ${statusChip(status)} ${awaitingReply ? awaitingChip() : ""}
          ${applied ? appliedChip() : ""} ${item.severity ? severity(item.severity) : ""}
          <a href="${docHref(item.group.source, item.line, item.endLine)}"
            >${documentLabel(workspace, item.group.source)} 第 ${item.line} 行</a
          >
        </div>
      </header>
      <div class="mobile-jump">
        ${
          canClarify(user.role)
            ? clarifyOpen
              ? html`<ui-button>
                  <a data-variant="solid" data-size="sm" href="#clarify"
                    >${clarification ? "更新澄清 ↓" : "提交澄清 ↓"}</a
                  >
                </ui-button>`
              : html`<ui-button>
                  <a data-size="sm" href="#current-clarification">当前澄清 ↓</a>
                </ui-button>`
            : ""
        }
        <ui-button>
          <a data-size="sm" href="#comment">评论 / 追问 ↓</a>
        </ui-button>
        ${
          excerpts.length
            ? html`<ui-button>
                <a data-size="sm" href="#sources">原文对照 ↓</a>
              </ui-button>`
            : ""
        }
      </div>
      ${
        status === "stale"
          ? alert(
              "danger",
              "条目内容已变更，当前澄清需复核",
              canClarify(user.role)
                ? clarification
                  ? html`审核文档中的条目内容已发生更新，请核对最新描述后重新确认并提交澄清（可点击「<a
                        href="${prefillHref}"
                        >载入上一版正文</a
                      >」对照修订）。`
                  : "审核文档中的条目内容已发生更新，请核对最新描述后重新确认并提交澄清。"
                : "审核文档中的条目内容已更新，当前澄清基于历史版本；请待产品或管理员核对后重新确认。",
            )
          : ""
      }
      ${showReceipt ? html`<div class="alert alert--success" role="status">${receipt.previous === id ? html`澄清结论已保存，当前筛选范围内已无后续条目（<a href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}">查看本次提交记录</a>）。` : html`澄清结论已保存，已跳转至下一条。<a href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}">返回上一条查看提交记录</a>`}</div>` : ""}
      <div class="detail-layout">
        <div class="detail-main">
          <section class="panel panel--padded">
            <h2 class="section-title">审核意见</h2>
            ${
              fields.length
                ? html`<dl class="fields">
                    ${fields.map(
                      (field) =>
                        html`<dt>${field.label}</dt>
                          <dd>${field.value}</dd>`,
                    )}
                  </dl>`
                : ""
            }
            ${reviewBody ? html`<div class="prose">${reviewBody}</div>` : ""}
            ${item.related.length ? html`<div class="links-row"><span class="muted">相关条目</span>${idLinks(item.related)}</div>` : ""}
            ${backlinks.length ? html`<div class="links-row"><span class="muted">被以下条目引用</span>${idLinks(backlinks)}</div>` : ""}
          </section>
          ${excerpts.length ? excerptsView(excerpts, workspace) : ""}
          <ui-collapsible class="panel panel--collapsible" ${historyOpen ? "default-open" : ""}>
            <ui-collapsible-trigger>
              <button
                type="button"
                class="section-collapsible__trigger"
                aria-expanded="${historyOpen ? "true" : "false"}"
              >
                处理记录（${history.length}）
              </button>
            </ui-collapsible-trigger>
            <ui-collapsible-panel
              keep-mounted
              hidden-until-found
              ${historyOpen ? "" : html`hidden="until-found"`}
            >
              <div class="section-collapsible__body">
                ${
                  history.length
                    ? html`<ol class="timeline">
                        ${history.map(entryView)}
                      </ol>`
                    : html`<p class="muted">暂无处理记录</p>`
                }
              </div>
            </ui-collapsible-panel>
          </ui-collapsible>
          <section id="comment" class="panel panel--padded">
            <h2 class="section-title">评论 / 追问</h2>
            <form method="post" action="${action("comments")}" class="form">
              ${errorFor("comment")}
              <input type="hidden" name="digest" value="${item.digest}" />
              <ui-field name="body">
                <ui-field-label class="sr-only">评论内容</ui-field-label>
                <ui-textarea auto-resize submit-shortcut="mod+enter">
                  <textarea
                    id="comment-body"
                    name="body"
                    ${!canClarify(user.role) ? html`accesskey="c"` : ""}
                    rows="3"
                    required
                    maxlength="5000"
                    placeholder="发表评论或追问（仅记录讨论，不改变澄清状态；产品或管理员回复前条目将标记为「待回复」）"
                  >
${valueFor("comment")}</textarea>
                </ui-textarea>
                <ui-field-error></ui-field-error>
              </ui-field>
              <div class="form-actions">
                <span class="field-hint">
                  当前发言人：${user.displayName} · 支持 Markdown 与 <code>文件:行号</code>
                </span>
                <ui-button>
                  <button type="submit">发表评论</button>
                </ui-button>
              </div>
            </form>
          </section>
        </div>
        <aside class="detail-side">
          ${
            clarification
              ? html`<section
                  id="current-clarification"
                  class="panel panel--padded conclusion ${status === "stale" ? "is-stale" : ""}"
                >
                  <h2 class="section-title">
                    当前澄清 ${statusChip(status)} ${applied ? appliedChip() : ""}
                  </h2>
                  <div class="prose conclusion__body">
                    ${raw(entryMd.render(clarification.body, env))}
                  </div>
                  <div class="conclusion__meta">
                    <span>${clarification.author.displayName}</span>
                    <span class="tag tag--role">${ROLE_LABELS[clarification.author.role]}</span>
                    <span>· ${formatTime(clarification.createdAt)}</span>
                  </div>
                  ${
                    latestResolution && latestResolution.clarificationId === clarification.id
                      ? html`<p class="conclusion__resolution muted">
                          ${latestResolution.action === "applied" ? "已落地" : "已取消落地"}：${latestResolution.actor}
                          ·
                          ${formatTime(latestResolution.createdAt)}${latestResolution.note ? `（${latestResolution.note}）` : ""}
                        </p>`
                      : ""
                  }
                  ${
                    status === "clarified"
                      ? html`<form
                          method="post"
                          action="${action("resolutions")}"
                          class="resolution-form"
                        >
                          ${errorFor("resolution")}
                          <input type="hidden" name="clarificationId" value="${clarification.id}" />
                          <input
                            type="hidden"
                            name="action"
                            value="${applied ? "reopened" : "applied"}"
                          />
                          <ui-field name="note">
                            <ui-field-label class="sr-only"
                              >${applied ? "取消原因" : "落地说明"}</ui-field-label
                            >
                            <ui-input>
                              <input
                                type="text"
                                name="note"
                                maxlength="1000"
                                value="${valueFor("resolution")}"
                                placeholder="${applied ? "取消原因（可选）" : "落地说明（可选，如文档或提交号）"}"
                              />
                            </ui-input>
                          </ui-field>
                          <ui-button>
                            <button type="submit" data-size="sm">
                              ${applied ? "取消已落地" : "标记已落地"}
                            </button>
                          </ui-button>
                        </form>`
                      : ""
                  }
                </section>`
              : ""
          }
          ${clarifyForm}
        </aside>
      </div>`;
    return c.html(page(c, item.id, "items", body), httpStatus);
  };

  app.get("/items/:id", (c) => renderItem(c, c.req.param("id")));

  const submit = (kind: EntryKind) => async (c: Context<Env>) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    if (kind === "clarification" && !canClarify(user.role)) {
      return message(
        c,
        403,
        "权限不足",
        "仅产品或管理员角色可提交澄清结论；您可在条目详情页发表评论或追问。",
        {
          href: `/items/${encodeURIComponent(id)}`,
          label: "返回条目",
        },
      );
    }
    const submitted = await c.req.parseBody();
    const fail = (error: string, status: 409 | 422, conflictLatest?: Entry) =>
      renderItem(c, id, { kind, error, body: text(submitted, "body"), conflictLatest }, status);
    const parsed = EntryForm.safeParse(submitted);
    if (!parsed.success)
      return fail(parsed.error.issues.map((issue) => issue.message).join("；"), 422);
    const form = parsed.data;
    if (kind === "clarification" && form.base === undefined)
      return fail("缺少基准澄清版本参数，请刷新页面后重试。", 422);

    const filter = parseFilter(c);
    const reviewItems = (await loadWorkspace(config)).review.items;
    const items =
      filter.status === "pending" ? orderedItems(reviewItems, config.severities) : reviewItems;
    const index = items.findIndex((candidate) => candidate.id === id);
    const item = items[index];
    if (!item) return renderItem(c, id);
    if (kind === "clarification" && form.digest !== item.digest) {
      return fail(
        "审核文档中的条目内容已发生变更，请核对最新内容后重新提交（当前输入内容已为您保留）。",
        409,
      );
    }

    const result = await entries.add({
      itemId: item.id,
      kind,
      userId: user.id,
      body: form.body,
      itemDigest: form.digest,
      baseClarificationId: kind === "clarification" ? form.base : undefined,
    });
    if (!result.ok) {
      const { latest } = result;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新了澄清结论，请参考下方摘要后确认是否再次提交（当前输入内容已为您保留）。`,
        409,
        latest,
      );
    }
    if (kind === "clarification" && form.after === "next") {
      const next = nextInFilter(items, index, filter, await entries.activity());
      const target = next?.id ?? item.id;
      const token = newSessionToken();
      const now = Date.now();
      for (const [key, receipt] of receipts) if (receipt.expires <= now) receipts.delete(key);
      receipts.set(session(c).hash, {
        token,
        target,
        previous: item.id,
        entryId: result.entry.id,
        expires: now + 10 * 60 * 1000,
      });
      const params = new URLSearchParams(filterSearch(filter).slice(1));
      params.set("receipt", token);
      return c.redirect(`/items/${encodeURIComponent(target)}?${params}`, 303);
    }
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}#entry-${result.entry.id}`,
      303,
    );
  };
  app.post("/items/:id/clarifications", submit("clarification"));
  app.post("/items/:id/comments", submit("comment"));
  app.post("/items/:id/resolutions", async (c) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    const rawBody = await c.req.parseBody();
    const note = text(rawBody, "note");
    const fail = (error: string, httpStatus: 409 | 422, conflictLatest?: Entry) =>
      renderItem(c, id, { kind: "resolution", error, body: note, conflictLatest }, httpStatus);
    const parsed = ResolutionForm.safeParse(rawBody);
    if (!parsed.success) {
      return fail(parsed.error.issues[0]?.message ?? "输入内容无效，请检查后重试。", 422);
    }
    const reviewItems = (await loadWorkspace(config)).review.items;
    const item = reviewItems.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);
    const outcome = await entries.resolve({
      itemId: item.id,
      action: parsed.data.action,
      actor: user.displayName,
      note: parsed.data.note,
      clarificationId: parsed.data.clarificationId,
    });
    if (!outcome.ok) {
      if (outcome.reason === "no_clarification") {
        return fail("该条目尚未提交澄清，无法标记落地。", 409);
      }
      const { latest } = outcome;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新了澄清结论，请核对最新结论后再标记。`,
        409,
        latest,
      );
    }
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(parseFilter(c))}#current-clarification`,
      303,
    );
  });

  app.get("/docs", async (c) => {
    const { documents, assets } = await loadWorkspace(config);
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const sourceDocs = documents.filter((doc) => !reviewPaths.has(doc.path));
    const reviewDocs = documents.filter((doc) => reviewPaths.has(doc.path));
    const renderDocTile = (doc: (typeof documents)[number]) => {
      const href = doc.addedInRevision
        ? docHref(doc.path, undefined, undefined, doc.addedInRevision)
        : docHref(doc.path);
      return html`<a class="panel doc-tile" href="${href}">
        <span class="doc-tile__title">${doc.title}</span>
        <span class="doc-tile__path mono">${doc.path}</span>
        ${
          doc.revisions?.length
            ? html`<span class="doc-tile__revs">
                ${doc.revisions.map((rev) =>
                  doc.addedInRevision === rev.id
                    ? html`<span class="tag tag--awaiting"
                        >${rev.label} 新增 · +${rev.stats.added}</span
                      >`
                    : rev.changed
                      ? html`<span class="tag tag--awaiting"
                          >${rev.label} · +${rev.stats.added} / -${rev.stats.removed}</span
                        >`
                      : html`<span class="tag tag--applied">${rev.label} · 无变更</span>`,
                )}
              </span>`
            : ""
        }
      </a>`;
    };
    return c.html(
      page(
        c,
        "项目文档",
        "docs",
        html`<div class="page-head">
            <div>
              <h1>项目文档</h1>
              <p class="muted">汇集本项目全部源文档与审核文档，支持原文行号定位与版本变更对比。</p>
            </div>
          </div>
          ${
            sourceDocs.length > 0 && reviewDocs.length > 0
              ? html`<section class="docs-section">
                    <h2 class="section-title">源文档（${sourceDocs.length}）</h2>
                    <div class="doc-grid">${sourceDocs.map(renderDocTile)}</div>
                  </section>
                  <section class="docs-section">
                    <h2 class="section-title">审核文档（${reviewDocs.length}）</h2>
                    <div class="doc-grid">${reviewDocs.map(renderDocTile)}</div>
                  </section>`
              : html`<div class="doc-grid">${documents.map(renderDocTile)}</div>`
          }
          ${
            assets.length > 0
              ? html`<section class="docs-section">
                  <h2 class="section-title">文件资源（${assets.length}）</h2>
                  <div class="doc-grid">
                    ${assets.map((asset) => {
                      const name = basename(asset.path);
                      const ext = extname(asset.path).replace(/^\./, "").toUpperCase() || "FILE";
                      const openHref = assetHref(asset.path);
                      const downloadHref = assetHref(asset.path, { download: true });
                      return html`<div class="panel asset-tile">
                        ${
                          asset.kind === "image"
                            ? html`<a
                                class="asset-tile__preview"
                                href="${openHref}"
                                target="_blank"
                                rel="noopener noreferrer"
                                title="在新标签页查看原图"
                              >
                                <img
                                  class="asset-tile__thumb"
                                  src="${openHref}"
                                  alt="${name}"
                                  loading="lazy"
                                />
                              </a>`
                            : html`<div class="asset-tile__preview" aria-hidden="true">
                                <span class="asset-tile__file-badge">${ext}</span>
                              </div>`
                        }
                        <span class="doc-tile__title">${name}</span>
                        <span class="doc-tile__path mono">${asset.path}</span>
                        <div class="asset-tile__meta">
                          <span class="tag tag--applied"
                            >${assetTypeLabel(asset.path, asset.kind)}</span
                          >
                          <span class="muted">${formatFileSize(asset.size)}</span>
                        </div>
                        <div class="asset-tile__actions">
                          ${
                            asset.inline
                              ? html`<ui-button>
                                    <a
                                      data-size="sm"
                                      href="${openHref}"
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      >打开</a
                                    >
                                  </ui-button>
                                  <ui-button>
                                    <a data-variant="ghost" data-size="sm" href="${downloadHref}"
                                      >下载</a
                                    >
                                  </ui-button>`
                              : html`<ui-button>
                                  <a data-size="sm" href="${downloadHref}">下载</a>
                                </ui-button>`
                          }
                        </div>
                      </div>`;
                    })}
                  </div>
                </section>`
              : ""
          }`,
      ),
    );
  });

  app.get("/docs/asset", async (c) => {
    const workspace = await loadWorkspace(config);
    const reqPath = c.req.query("path") ?? "";
    const asset = workspace.assets.find((candidate) => candidate.path === reqPath);
    if (!asset) {
      return message(c, 404, "未找到指定资源", "项目配置中未包含该资源文件路径。", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const abs = resolve(config.root, asset.path);
    let realRoot: string;
    let realAbs: string;
    try {
      [realRoot, realAbs] = await Promise.all([realpath(config.root), realpath(abs)]);
    } catch {
      return message(c, 404, "未找到指定资源", "该资源文件当前不可读取。", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const rel = relative(realRoot, realAbs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      return message(c, 404, "未找到指定资源", "项目配置中未包含该资源文件路径。", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const bytes = await readFile(realAbs);
    const forceDownload = c.req.query("download") === "1";
    const inline = asset.inline && !forceDownload;
    const csp =
      !inline || asset.sandbox
        ? "sandbox"
        : "default-src 'self'; script-src 'none'; form-action 'none'; frame-ancestors 'none'";
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": asset.mime,
      "Content-Disposition": contentDisposition(
        inline ? "inline" : "attachment",
        basename(asset.path),
      ),
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": csp,
    });
  });

  app.get("/docs/view", async (c) => {
    const workspace = await loadWorkspace(config);
    const { documents } = workspace;
    const reqPath = c.req.query("path") ?? "";
    let doc = documents.find((candidate) => candidate.path === reqPath);
    let revParam = c.req.query("rev");
    if (!doc && reqPath) {
      const resolved = workspace.resolve(reqPath);
      if (resolved?.revision) {
        doc = documents.find((candidate) => candidate.path === resolved.revision!.basePath);
        revParam ??= resolved.revision.id;
      }
    }
    if (!doc)
      return message(c, 404, "未找到指定文档", "项目配置中未包含该文档路径。", {
        href: "/docs",
        label: "返回文档列表",
      });
    const modeParam = c.req.query("mode");
    if (modeParam !== undefined && modeParam !== "rendered" && modeParam !== "diff") {
      return message(c, 404, "视图参数无效", "不支持所请求的文档视图模式。", {
        href: docHref(doc.path),
        label: "查看文档",
      });
    }
    const effectiveRevId = revParam ?? doc.addedInRevision;
    const activeRevConfig = effectiveRevId
      ? config.revisions.find((rev) => rev.id === effectiveRevId)
      : undefined;
    if (effectiveRevId && !activeRevConfig) {
      return message(
        c,
        404,
        "未找到修订版本",
        `项目中不存在标识为「${effectiveRevId}」的修订版本。`,
        {
          href: docHref(doc.path),
          label: "查看基线版本",
        },
      );
    }
    const mode = activeRevConfig && modeParam === "diff" ? "diff" : "rendered";
    const revs = doc.revisions ?? [];
    const activeRev = activeRevConfig
      ? revs.find((rev) => rev.id === activeRevConfig.id)
      : undefined;
    const isReviewDoc = config.reviews.some((review) => review.path === doc.path);
    const showRevSwitcher = !isReviewDoc && (revs.length > 0 || config.revisions.length > 0);

    const activeRevIndex = activeRevConfig
      ? config.revisions.findIndex((rev) => rev.id === activeRevConfig.id)
      : -1;
    const inheritedRev =
      activeRevConfig && !activeRev
        ? revs
            .filter((rev) => {
              const idx = config.revisions.findIndex((cfg) => cfg.id === rev.id);
              return idx >= 0 && idx < activeRevIndex;
            })
            .at(-1)
        : undefined;
    const activeDocPath = activeRev?.path ?? inheritedRev?.path ?? doc.path;
    const displaySource = activeRev
      ? activeRev.source
      : inheritedRev
        ? inheritedRev.source
        : doc.source;

    const start = Number(c.req.query("line"));
    const end = Number(c.req.query("end") ?? start);
    const highlight =
      mode === "rendered" && Number.isInteger(start) && start > 0
        ? { start, end: Number.isInteger(end) && end >= start ? end : start }
        : undefined;

    let diffHtml = "";
    if (mode === "diff" && activeRev) {
      const baseRev = activeRev.baseId
        ? revs.find((rev) => rev.id === activeRev.baseId)
        : undefined;
      const baseSource = baseRev
        ? baseRev.source
        : doc.addedInRevision === activeRev.id
          ? undefined
          : doc.source;
      diffHtml = renderDiffHtml(baseSource, activeRev.source);
    }

    const revTabHref = (revId: string | undefined, tabMode: "rendered" | "diff" = "rendered") => {
      const params = new URLSearchParams({ path: doc.path });
      if (revId) params.set("rev", revId);
      if (tabMode === "diff") params.set("mode", "diff");
      return `/docs/view?${params}`;
    };

    const addedIdx = doc.addedInRevision
      ? config.revisions.findIndex((rev) => rev.id === doc.addedInRevision)
      : -1;
    const docNavLinks = documents.map(
      (other) =>
        html`<a
          class="group-nav__link"
          href="${other.addedInRevision ? docHref(other.path, undefined, undefined, other.addedInRevision) : docHref(other.path)}"
          ${other.path === doc.path ? html`aria-current="true"` : ""}
          ><span>${documentLabel(workspace, other.path)}</span></a
        >`,
    );

    return c.html(
      page(
        c,
        activeRevConfig ? `${doc.title}（${activeRevConfig.label}）` : doc.title,
        "docs",
        html`<div class="docs-layout">
          <nav class="group-nav group-nav--desktop" aria-label="项目文档列表">${docNavLinks}</nav>
          <div class="mobile-drawer-bar">
            <ui-drawer side="left">
              <ui-drawer-trigger>
                <button type="button" class="mobile-drawer-trigger">
                  <span>当前文档：${documentLabel(workspace, doc.path)}</span>
                  <span class="mobile-drawer-meta">切换</span>
                </button>
              </ui-drawer-trigger>
              <ui-drawer-backdrop hidden></ui-drawer-backdrop>
              <ui-drawer-content hidden>
                <div class="drawer-head">
                  <ui-drawer-title>项目文档列表</ui-drawer-title>
                  <ui-drawer-close>
                    <button type="button" data-variant="ghost" data-size="sm">关闭</button>
                  </ui-drawer-close>
                </div>
                <nav class="drawer-scroll" aria-label="移动端文档列表">${docNavLinks}</nav>
              </ui-drawer-content>
            </ui-drawer>
          </div>
          <div class="panel doc-card">
            <nav class="breadcrumbs" aria-label="面包屑导航">
              <span class="breadcrumbs__item"
                ><a class="breadcrumbs__link" href="/docs">项目文档</a></span
              >
              <span class="breadcrumbs__separator" aria-hidden="true">/</span>
              <span class="breadcrumbs__item muted">${documentLabel(workspace, doc.path)}</span>
            </nav>
            ${
              showRevSwitcher
                ? html`<nav class="rev-switcher" aria-label="文档版本与视图">
                    ${
                      doc.addedInRevision
                        ? ""
                        : html`<a
                            class="rev-switcher__link"
                            href="${revTabHref(undefined)}"
                            ${!activeRevConfig ? html`aria-current="true"` : ""}
                            >基线原文</a
                          >`
                    }
                    ${config.revisions.map((revCfg, idx) => {
                      if (addedIdx > idx) return "";
                      const hasRev = revs.some((rev) => rev.id === revCfg.id);
                      const isThisRev = activeRevConfig?.id === revCfg.id;
                      return html`<a
                          class="rev-switcher__link"
                          href="${revTabHref(revCfg.id, "rendered")}"
                          ${isThisRev && mode === "rendered" ? html`aria-current="true"` : ""}
                          >${revCfg.label}（完整正文）</a
                        >
                        ${
                          hasRev
                            ? html`<a
                                class="rev-switcher__link"
                                href="${revTabHref(revCfg.id, "diff")}"
                                ${isThisRev && mode === "diff" ? html`aria-current="true"` : ""}
                                >${revCfg.label}（变更对比）</a
                              >`
                            : ""
                        }`;
                    })}
                  </nav>`
                : ""
            }
            ${
              activeRevConfig && !activeRev
                ? html`<div class="rev-notice">
                    ${
                      inheritedRev
                        ? `${activeRevConfig.label} 未修改此文档（当前显示 ${inheritedRev.label} 内容）`
                        : `${activeRevConfig.label} 未修改此文档（当前显示基线内容）`
                    }
                  </div>`
                : ""
            }
            ${
              mode === "diff" && activeRev
                ? html`<p class="muted">
                      ${
                        activeRev.baseId
                          ? `版本对比：${revs.find((r) => r.id === activeRev.baseId)?.label ?? activeRev.baseId} → ${activeRevConfig?.label}`
                          : doc.addedInRevision === activeRev.id
                            ? `${activeRevConfig?.label} 新增文档`
                            : `版本对比：基线 → ${activeRevConfig?.label}`
                      }（+${activeRev.stats.added}
                      / -${activeRev.stats.removed}）。左侧两栏分别为原版行号与新版行号。
                    </p>
                    ${raw(diffHtml)}`
                : html`<div class="doc-callout">
                      ${
                        highlight
                          ? alert(
                              "accent",
                              `已定位至第 ${highlight.start}${highlight.end > highlight.start ? `–${highlight.end}` : ""} 行`,
                              displaySource.split("\n").length > 30 || highlight.start > 20
                                ? html`高亮区域为引用所在行，<a href="#hl">跳转至高亮位置</a
                                    >；左侧数字为源文档行号。`
                                : "高亮区域为引用所在行；左侧数字为源文档行号。",
                            )
                          : html`<p class="muted">
                              左侧数字为源文档行号，与审核文档中的
                              <code>文件:行号</code> 引用一一对应。
                            </p>`
                      }
                    </div>
                    <article class="prose doc">
                      ${raw(
                        documentMd.render(displaySource, {
                          highlight,
                          currentDocument: activeDocPath,
                          assets: workspace.assets,
                          resolveAsset: workspace.resolveAsset,
                        }),
                      )}
                    </article>`
            }
          </div>
        </div>`,
      ),
    );
  });

  app.get("/export.md", async (c) => {
    const { review, reviews } = await loadWorkspace(config);
    const [all, activity, resolutions] = await Promise.all([
      entries.all(),
      entries.activity(),
      entries.allResolutions(),
    ]);
    const markdown = renderExport({
      title: config.title,
      sources: reviews.map((doc) => doc.path),
      review,
      entries: all,
      activity,
      resolutions,
      generatedAt: new Date(),
    });
    return c.body(markdown, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="clarifications.md"`,
    });
  });

  return app;
}
