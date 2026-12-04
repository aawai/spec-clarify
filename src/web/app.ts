import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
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
  type DocHeading,
  type DocReviewItemMeta,
  type RefEnv,
} from "../render/markdown.js";
import {
  buildExcerpts,
  formatAnchoredComment,
  parseAnchoredComment,
  type AnchoredComment,
  type DocRef,
  type Excerpt,
} from "../render/excerpt.js";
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
  parseColorScheme,
  progressBar,
  severityChip,
  staleChip,
  statusChip,
  THEME_COOKIE,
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
  /** Enable internal dev-only SSE live-reload endpoint (`/__dev/events`); off by default. */
  devReload?: boolean;
}

interface Session {
  user: User;
  /** Hash of the session token, to end exactly this session. */
  hash: string;
}

/** `session` is set by the sign-in guard; routes registered before it run without one. */
type Env = { Variables: { session?: Session } };

function normalizeWeakEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
}

function matchesIfNoneMatch(header: string, etag: string): boolean {
  const target = normalizeWeakEtag(etag);
  return header.split(",").some((part) => {
    const candidate = part.trim();
    return candidate === "*" || normalizeWeakEtag(candidate) === target;
  });
}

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
  pending: "未澄清、需复核及待回复条目",
  all: "按文档顺序展示全部条目",
  open: "尚未澄清",
  stale: "澄清后条目内容已变更，需复核",
  awaiting: "有待回复的新评论",
  clarified: "已按当前内容澄清",
};
const Body = z.string().trim().min(1, "内容不能为空").max(5000, "内容不得超过 5000 字");
/** `base` (the latest clarification the author saw) is required for clarifications only. */
const EntryForm = z.object({
  body: Body,
  digest: z
    .string({ error: "缺少条目版本摘要，请刷新后重试" })
    .min(1, "缺少条目版本摘要，请刷新后重试"),
  base: z.optional(
    z.coerce
      .number({ error: "基准澄清版本无效，请刷新后重试" })
      .int("基准澄清版本无效，请刷新后重试")
      .min(0, "基准澄清版本无效，请刷新后重试"),
  ),
  /** `next`: after a clarification, continue with the next item in the current filter. */
  after: z.literal("next", { error: "提交参数无效，请刷新后重试" }).optional(),
  anchorPath: z
    .string({ error: "行内评论路径无效" })
    .trim()
    .min(1, "行内评论路径无效")
    .max(500, "行内评论路径过长")
    .optional(),
  anchorLine: z.coerce
    .number({ error: "行内评论行号无效" })
    .int("行内评论行号无效")
    .min(1, "行内评论行号无效")
    .optional(),
  replyTo: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z.coerce
      .number({ error: "回复目标无效，请刷新后重试" })
      .int("回复目标无效，请刷新后重试")
      .min(1, "回复目标无效，请刷新后重试")
      .optional(),
  ),
});
const ResolutionForm = z.object({
  clarificationId: z.coerce
    .number({ error: "澄清版本无效，请刷新后重试" })
    .int("澄清版本无效，请刷新后重试")
    .min(1, "澄清版本无效，请刷新后重试"),
  action: z.enum(["applied", "reopened"], { error: "操作类型无效" }),
  note: z.string().trim().max(1000, "说明不得超过 1000 字").optional(),
});
const LoginForm = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });
const PasswordForm = z
  .object({
    current: z.string().min(1, "请输入当前密码"),
    password: z
      .string()
      .min(MIN_PASSWORD_LENGTH, `新密码至少 ${MIN_PASSWORD_LENGTH} 位`)
      .max(200, "新密码不得超过 200 位"),
    confirm: z.string(),
  })
  .refine((form) => form.password === form.confirm, "两次输入的新密码不一致");

interface FormState {
  kind: "clarification" | "comment" | "resolution" | "retract";
  error: string;
  body: string;
  conflictLatest?: Entry;
  anchor?: { path: string; line: number };
  replyTo?: number;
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
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const isReview = reviewPaths.has(doc.path);
    const configured = config.reviews.some((review) => review.path === doc.path && review.title);
    if (!configured && doc.title === filename && !/^# (.+)$/m.test(doc.source)) return doc.path;
    if (doc.revision) {
      const dupes = workspace.documents.filter(
        (other) =>
          !reviewPaths.has(other.path) &&
          other.path !== doc.revision!.basePath &&
          other.title === doc.title,
      );
      return dupes.length > 0
        ? `${doc.title}（${doc.path}）`
        : `${doc.title}（${doc.revision.label}）`;
    }
    const sameTitleCount = workspace.documents.filter((other) => {
      if (other.title !== doc.title) return false;
      return isReview ? true : !reviewPaths.has(other.path);
    }).length;
    return sameTitleCount > 1 ? `${doc.title}（${doc.path}）` : doc.title;
  }

  function groupLabel(workspace: Workspace, text: string, group: ReviewGroup): string {
    const name = group.defaultDocument;
    if (!name) return text;
    return text
      .split(" · ")
      .map((part) => (part === name ? documentLabel(workspace, name) : part))
      .join(" · ");
  }

  interface ExcerptsViewParams {
    excerpts: Excerpt[];
    workspace: Workspace;
    item: ReviewItem;
    commentAction: string;
    commentsByAnchor: Map<string, Array<{ entry: Entry; parsed: AnchoredComment }>>;
    renderCommentBody: (body: string) => Html;
    renderInlineQuote?: (entry: Entry) => Html | string;
    renderInlineActions?: (entry: Entry) => Html | string;
    form?: FormState;
    inlineError?: Html | string;
  }

  /** Referenced source lines with GitHub PR-style inline comment threads and composer template. */
  function excerptsView({
    excerpts,
    workspace,
    item,
    commentAction,
    commentsByAnchor,
    renderCommentBody,
    renderInlineQuote,
    renderInlineActions,
    form,
    inlineError,
  }: ExcerptsViewParams): Html {
    const renderInlineComposer = (
      path: string,
      lineNumber: number,
      value = "",
      errorHtml: Html | string = "",
      isTemplate = false,
    ) =>
      html`<div
        class="inline-composer"
        data-inline-composer
        data-anchor-path="${path}"
        data-anchor-line="${lineNumber || ""}"
      >
        <div class="inline-composer__head">
          <span>
            第 <span class="mono" data-inline-line-label>${lineNumber || ""}</span> 行评论
          </span>
        </div>
        <form
          method="post"
          action="${commentAction}"
          class="form inline-composer__form"
          data-ajax-detail
        >
          ${errorHtml}
          <input type="hidden" name="digest" value="${item.digest}" />
          <input type="hidden" name="anchorPath" value="${path}" />
          <input type="hidden" name="anchorLine" value="${lineNumber || ""}" />
          <ui-field name="body">
            <ui-field-label class="sr-only">行内评论内容</ui-field-label>
            <ui-textarea auto-resize submit-shortcut="mod+enter">
              <textarea
                name="body"
                rows="2"
                required
                maxlength="5000"
                data-draft-key="${isTemplate ? "" : `comment:${item.id}:${path}:${lineNumber}`}"
                data-server-value="${!isTemplate && value ? "1" : "0"}"
                placeholder="输入行内评论"
              >
${value}</textarea>
            </ui-textarea>
            <ui-field-error></ui-field-error>
          </ui-field>
          <div class="form-actions">
            <span class="field-hint">支持 Markdown 与 <code>文件:行号</code></span>
            <div class="form-actions__right">
              <span class="char-count" data-inline-char-count aria-live="off"></span>
              <ui-button>
                <button
                  type="button"
                  data-variant="ghost"
                  data-size="sm"
                  data-inline-comment-cancel
                >
                  取消
                </button>
              </ui-button>
              <ui-button>
                <button type="submit" data-variant="solid" data-size="sm">
                  发表评论 <kbd class="kbd" data-mod-enter aria-hidden="true">⌘↵</kbd>
                </button>
              </ui-button>
            </div>
          </div>
        </form>
      </div>`;

    return html`<section class="detail-section detail-block--sources" id="sources">
      <div class="section-head">
        <h2 class="section-title">原文对照</h2>
        <span class="section-head__hint muted">悬停行首点击 + 添加行内评论</span>
      </div>
      <div class="excerpts">
        ${excerpts.map((excerpt) => {
          const doc = workspace.resolve(excerpt.path);
          const fileLabel = documentLabel(workspace, excerpt.path);
          const fileHref = doc?.revision
            ? docHref(doc.revision.basePath, undefined, undefined, doc.revision.id)
            : docHref(excerpt.path);
          const baseDoc = doc?.revision
            ? workspace.documents.find((candidate) => candidate.path === doc.revision!.basePath)
            : doc;
          const changedRevs = doc?.revision
            ? (baseDoc?.revisions ?? []).filter((rev) => rev.id === doc.revision!.id && rev.changed)
            : (baseDoc?.revisions ?? []).filter((rev) => rev.changed);
          return html`<div class="excerpt" data-excerpt-path="${excerpt.path}">
            <div class="excerpt__head">
              <a class="excerpt__file" href="${fileHref}">${fileLabel}</a>
              ${changedRevs.map(
                (rev) =>
                  html`<a
                    class="excerpt__diff"
                    href="${`/docs/view?${new URLSearchParams({ path: baseDoc?.path ?? excerpt.path, rev: rev.id, mode: "diff" })}`}"
                    >${rev.label} 变更对比</a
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
                        >省略第 ${omittedFrom}–${window.start - 1} 行（查看原文）</a
                      >`
                    : ""
                }
                <div class="excerpt__lines">
                  ${window.lines.map((line) => {
                    const anchorKey = `${excerpt.path}:${line.number}`;
                    const lineComments = commentsByAnchor.get(anchorKey) ?? [];
                    const hasOpenErrorForm =
                      form?.kind === "comment" &&
                      form.anchor?.path === excerpt.path &&
                      form.anchor?.line === line.number;
                    return html`<div
                        class="excerpt__line${line.hit ? " is-hit" : ""}${lineComments.length ? " has-comments" : ""}${hasOpenErrorForm ? " is-commenting" : ""}"
                        data-excerpt-line="${line.number}"
                      >
                        <button
                          type="button"
                          class="excerpt__add-btn"
                          data-inline-comment-trigger
                          data-anchor-path="${excerpt.path}"
                          data-anchor-line="${line.number}"
                          aria-label="在 ${fileLabel} 第 ${line.number} 行添加评论"
                          title="添加行内评论"
                        >
                          <svg
                            viewBox="0 0 12 12"
                            width="11"
                            height="11"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            aria-hidden="true"
                          >
                            <path d="M6 2v8M2 6h8" />
                          </svg>
                        </button>
                        <span class="excerpt__number">${line.number}</span
                        ><span class="excerpt__text">${line.text}</span>
                        ${
                          lineComments.length
                            ? html`<button
                                type="button"
                                class="excerpt__comment-badge"
                                data-inline-comment-trigger
                                data-anchor-path="${excerpt.path}"
                                data-anchor-line="${line.number}"
                                aria-label="第 ${line.number} 行共 ${lineComments.length} 条评论，点击回复"
                                title="第 ${line.number} 行共 ${lineComments.length} 条评论，点击回复"
                              >
                                <svg
                                  viewBox="0 0 16 16"
                                  width="11"
                                  height="11"
                                  fill="none"
                                  stroke="currentColor"
                                  stroke-width="1.8"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
                                  />
                                </svg>
                                <span>${lineComments.length}</span>
                              </button>`
                            : ""
                        }
                      </div>
                      ${
                        lineComments.length
                          ? html`<div class="inline-thread" data-inline-thread="${anchorKey}">
                              <div class="inline-thread__head">
                                <span class="inline-thread__title">
                                  <span class="inline-thread__dot" aria-hidden="true"></span>
                                  行内讨论 · 第 ${line.number} 行
                                </span>
                                <span class="inline-thread__count mono"
                                  >${lineComments.length} 条</span
                                >
                              </div>
                              <ol class="inline-thread__list">
                                ${lineComments.map(
                                  ({ entry, parsed }) =>
                                    html`<li
                                      id="inline-entry-${entry.id}"
                                      class="inline-thread__item"
                                    >
                                      <ui-avatar class="inline-thread__avatar" aria-hidden="true">
                                        <ui-avatar-fallback
                                          >${Array.from(entry.author.displayName)[0] ?? ""}</ui-avatar-fallback
                                        >
                                      </ui-avatar>
                                      <div class="inline-thread__main">
                                        <div class="inline-thread__meta">
                                          <span class="entry__id mono">#${entry.id}</span>
                                          <span class="entry__author"
                                            >${entry.author.displayName}</span
                                          >
                                          <span class="tag tag--role"
                                            >${ROLE_LABELS[entry.author.role]}</span
                                          >
                                          <span class="muted">${formatTime(entry.createdAt)}</span>
                                          ${entry.itemDigest !== item.digest ? staleChip("基于历史版本") : ""}
                                          ${renderInlineActions ? renderInlineActions(entry) : ""}
                                        </div>
                                        ${renderInlineQuote ? renderInlineQuote(entry) : ""}
                                        <div class="prose inline-thread__body">
                                          ${renderCommentBody(parsed.body)}
                                        </div>
                                      </div>
                                    </li>`,
                                )}
                              </ol>
                              ${
                                hasOpenErrorForm
                                  ? renderInlineComposer(
                                      excerpt.path,
                                      line.number,
                                      form.body,
                                      inlineError,
                                    )
                                  : html`<div class="inline-thread__foot">
                                      <button
                                        type="button"
                                        class="inline-thread__reply-btn"
                                        data-inline-comment-trigger
                                        data-anchor-path="${excerpt.path}"
                                        data-anchor-line="${line.number}"
                                      >
                                        回复
                                      </button>
                                    </div>`
                              }
                            </div>`
                          : hasOpenErrorForm
                            ? renderInlineComposer(
                                excerpt.path,
                                line.number,
                                form.body,
                                inlineError,
                              )
                            : ""
                      }`;
                  })}
                </div>`;
            })}
          </div>`;
        })}
      </div>
      <template id="inline-comment-template">
        ${renderInlineComposer("", 0, "", html``, true)}
      </template>
    </section>`;
  }
  const reviewMd = createReviewRenderer();
  const entryMd = createReviewRenderer({ breaks: true });
  const documentMd = createDocumentRenderer({ trustHtml: config.trustDocumentHtml });
  const reviewDocumentMd = createDocumentRenderer({ trustHtml: false, linkRefs: true });
  const loginFailures = new Map<string, { count: number; lockedUntil: number }>();
  const receipts = new Map<
    string,
    { token: string; target: string; previous: string; entryId: number; expires: number }
  >();
  // Unknown usernames are checked against this hash so they take as long as wrong passwords.
  const dummyHash = hashPassword(generatePassword());
  const devReloadId = options.devReload ? randomUUID() : undefined;
  const app = new Hono<Env>();

  const page = (
    c: Context<Env>,
    pageTitle: string,
    active: NavSection | undefined,
    body: Html,
    opts?: { hideHeader?: boolean; pageKind?: string; headerProgress?: Html },
  ) =>
    layout(
      {
        siteTitle: config.title,
        pageTitle,
        active,
        user: c.get("session")?.user,
        hideHeader: opts?.hideHeader,
        pageKind: opts?.pageKind,
        headerProgress: opts?.headerProgress,
        colorScheme: parseColorScheme(getCookie(c, THEME_COOKIE)),
        devReloadId: devReloadId && c.get("session")?.user ? devReloadId : undefined,
      },
      body,
    );
  const message = (
    c: Context<Env>,
    status: 403 | 404 | 503,
    title: string,
    text: string,
    back?: { href: string; label: string },
    detail?: string,
  ) =>
    c.html(
      page(
        c,
        title,
        undefined,
        html`<div class="page-sheet">
          <div class="sheet-head"><h1>${title}</h1></div>
          ${emptyState(text, back, detail)}
        </div>`,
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
        "文档加载失败",
        error.message,
        undefined,
        "请修复文档后刷新页面；恢复前全站暂停访问与提交。",
      );
    }
    console.error(error);
    return c.text("服务内部错误，请稍后重试或联系管理员", 500);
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
          <form method="post" action="/login" class="form login-card">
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
            <p class="field-hint login-foot">忘记密码请联系管理员</p>
          </form>
        </div>`,
        { hideHeader: true },
      ),
      error ? 401 : 200,
    );

  app.get("/login", (c) => loginPage(c, safeNext(c.req.query("next"))));

  app.post("/login", async (c) => {
    const submitted = await c.req.parseBody();
    const next = safeNext(text(submitted, "next"));
    const parsed = LoginForm.safeParse(submitted);
    if (!parsed.success) return loginPage(c, next, "请输入用户名和密码");
    const { username, password } = parsed.data;
    const key = username.toLowerCase();
    const now = Date.now();
    const failures = loginFailures.get(key);
    if (failures && failures.lockedUntil > now) {
      return loginPage(c, next, "登录失败次数过多，账号已锁定 15 分钟，请稍后重试", username);
    }
    const user = await users.byUsername(username);
    const valid = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
    if (!user || !valid || user.disabled) {
      const count = (failures?.count ?? 0) + 1;
      loginFailures.set(key, {
        count: count >= MAX_LOGIN_FAILURES ? 0 : count,
        lockedUntil: count >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCK_MS : 0,
      });
      return loginPage(c, next, "用户名、密码错误，或账号已停用", username);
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

  if (devReloadId) {
    app.get("/__dev/events", (c) => {
      const encoder = new TextEncoder();
      let timer: ReturnType<typeof setInterval> | undefined;
      let onAbort: (() => void) | undefined;
      const clearTimer = () => {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const cleanup = () => {
            clearTimer();
            if (onAbort) {
              c.req.raw.signal.removeEventListener("abort", onAbort);
              onAbort = undefined;
            }
            try {
              controller.close();
            } catch {
              // Stream already closed.
            }
          };
          if (c.req.raw.signal.aborted) {
            cleanup();
            return;
          }
          controller.enqueue(encoder.encode(`retry: 300\ndata: ${devReloadId}\n\n`));
          timer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              clearTimer();
            }
          }, 25_000);
          timer.unref?.();
          onAbort = cleanup;
          c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          clearTimer();
          if (onAbort) {
            c.req.raw.signal.removeEventListener("abort", onAbort);
            onAbort = undefined;
          }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    });
  }

  app.post("/logout", async (c) => {
    await users.deleteSession(session(c).hash);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    receipts.delete(session(c).hash);
    return c.redirect("/login", 303);
  });

  const accountPage = (c: Context<Env>, notice?: Html, httpStatus: 200 | 422 = 200) => {
    const { user } = session(c);
    const colorScheme = parseColorScheme(getCookie(c, THEME_COOKIE));
    return c.html(
      page(
        c,
        "账号",
        "account",
        html`<div class="page-sheet page-sheet--narrow">
          <div class="sheet-head">
            <h1>账号</h1>
          </div>
          <section class="settings-section">
            <div class="settings-section__info">
              <h2 class="section-title">基本信息</h2>
            </div>
            <div class="settings-section__content">
              <dl class="profile">
                <dt>用户名</dt>
                <dd class="mono">${user.username}</dd>
                <dt>姓名</dt>
                <dd>${user.displayName}</dd>
                <dt>角色</dt>
                <dd>
                  <span class="tag tag--role">${ROLE_LABELS[user.role]}</span>
                  <span class="muted"
                    >${canClarify(user.role) ? "可提交澄清与评论" : "仅可发表评论"}</span
                  >
                </dd>
              </dl>
            </div>
          </section>
          <section class="settings-section settings-section--appearance">
            <div class="settings-section__info">
              <h2 class="section-title">外观</h2>
              <p class="muted">切换浅色、深色或跟随系统主题，偏好保存在当前浏览器。</p>
            </div>
            <div class="settings-section__content">
              <ui-field>
                <ui-field-label>主题模式</ui-field-label>
                <ui-segmented-control
                  name="color-scheme"
                  default-value="${colorScheme}"
                  data-theme-control
                >
                  <ui-segmented-control-indicator></ui-segmented-control-indicator>
                  <ui-segmented-control-item value="system">跟随系统</ui-segmented-control-item>
                  <ui-segmented-control-item value="light">浅色</ui-segmented-control-item>
                  <ui-segmented-control-item value="dark">深色</ui-segmented-control-item>
                </ui-segmented-control>
              </ui-field>
            </div>
          </section>
          <section class="settings-section">
            <div class="settings-section__info">
              <h2 class="section-title">修改密码</h2>
              <p class="muted">修改后其他设备的登录会话将失效。</p>
            </div>
            <div class="settings-section__content">
              <form method="post" action="/account/password" class="form settings-form">
                ${notice ?? ""}
                <ui-field name="current">
                  <ui-field-label>当前密码</ui-field-label>
                  <ui-password-input name="current" required>
                    <input
                      type="password"
                      name="current"
                      required
                      autocomplete="current-password"
                    />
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
                  <ui-field-description>至少 ${MIN_PASSWORD_LENGTH} 位</ui-field-description>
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
                <div class="form-actions">
                  <ui-button>
                    <button type="submit" data-variant="solid">修改密码</button>
                  </ui-button>
                </div>
              </form>
            </div>
          </section>
        </div>`,
        { pageKind: "account" },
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
      return accountPage(c, alert("danger", "当前密码错误"), 422);
    }
    await users.setPassword(user.id, await hashPassword(parsed.data.password), session(c).hash);
    return c.redirect("/account?changed=1", 303);
  });

  const inline = (value: string, env: RefEnv) => raw(reviewMd.renderInline(value, env));
  const plain = (value: string) => inline(value, { resolve: () => undefined });
  const compactDocumentFor = (workspace: Workspace, item: ReviewItem): string | undefined => {
    const defaultDocument = item.defaultDocument ?? item.group.defaultDocument;
    if (defaultDocument) return defaultDocument;
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const sourceDocs = workspace.documents.filter((doc) => !reviewPaths.has(doc.path));
    return sourceDocs.length === 1 ? sourceDocs[0]?.path : undefined;
  };
  const docResolver =
    (workspace: Workspace): RefEnv["resolve"] =>
    (name) => {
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
    };
  const refEnv = (workspace: Workspace, item: ReviewItem): RefEnv => {
    const defaultDocument = item.defaultDocument ?? item.group.defaultDocument;
    const resolvedDefaultDoc = defaultDocument
      ? (workspace.resolve(defaultDocument)?.path ?? defaultDocument)
      : undefined;
    return {
      defaultDocument,
      compactDocument: compactDocumentFor(workspace, item),
      currentDocument: resolvedDefaultDoc,
      fallbackDocument: item.group.source,
      assets: workspace.assets,
      resolveAsset: workspace.resolveAsset,
      resolve: docResolver(workspace),
    };
  };
  const findRelatedReviewItems = (
    workspace: Workspace,
    docPath: string,
    activeDocPath: string,
    activity: Map<string, ItemActivity>,
  ): Array<{
    item: ReviewItem;
    state: ItemState;
    ranges: Array<{ start: number; end: number }>;
  }> => {
    const matchesTarget = (refPath: string): boolean => {
      if (refPath === activeDocPath || refPath === docPath) return true;
      const resolved = workspace.resolve(refPath);
      return resolved?.path === docPath || resolved?.revision?.basePath === docPath;
    };
    const results: Array<{
      item: ReviewItem;
      state: ItemState;
      ranges: Array<{ start: number; end: number }>;
    }> = [];
    for (const item of workspace.review.items) {
      const refs: DocRef[] = [];
      const env: RefEnv = { ...refEnv(workspace, item), refs };
      for (const field of item.fields) reviewMd.renderInline(field.value, env);
      if (item.body) reviewMd.render(item.body, env);
      const seen = new Set<string>();
      const ranges: Array<{ start: number; end: number }> = [];
      for (const ref of refs) {
        if (!matchesTarget(ref.path)) continue;
        const key = `${ref.start}-${ref.end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ranges.push({ start: ref.start, end: ref.end });
      }
      const defaultDocName = item.defaultDocument ?? item.group.defaultDocument;
      const defaultDoc = defaultDocName ? workspace.resolve(defaultDocName) : undefined;
      const defaultDocMatches =
        defaultDoc?.path === docPath ||
        defaultDoc?.path === activeDocPath ||
        defaultDoc?.revision?.basePath === docPath;
      if (ranges.length === 0 && !defaultDocMatches) continue;
      ranges.sort((a, b) => a.start - b.start || a.end - b.end);
      results.push({ item, state: itemState(item, activity.get(item.id)), ranges });
    }
    return results;
  };
  const severity = (value: string) => severityChip(value, config.severities);

  interface TriageOptions {
    pageKind: "list" | "item";
    selectedId?: string;
    form?: FormState;
    httpStatus?: 200 | 409 | 422;
  }

  const renderTriage = async (c: Context<Env>, opts: TriageOptions) => {
    const workspace = await loadWorkspace(config);
    const { review } = workspace;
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

    const totalItems = items.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
    const currentPage = Math.min(filter.page ?? 1, totalPages);
    const pageStart = (currentPage - 1) * PAGE_SIZE;
    const pagedItems = items.slice(pageStart, pageStart + PAGE_SIZE);
    const displayStart = totalItems ? pageStart + 1 : 0;
    const displayEnd = pageStart + pagedItems.length;
    const pageFilter: ListFilter = { ...filter, page: currentPage > 1 ? currentPage : undefined };
    const itemSearch = filterSearch(pageFilter);

    let selectedItem: ReviewItem | undefined;
    let selectedIndex = -1;
    if (opts.pageKind === "item") {
      selectedIndex = ordered.findIndex((candidate) => candidate.id === opts.selectedId);
      selectedItem = ordered[selectedIndex];
      if (!selectedItem) {
        return message(c, 404, "条目不存在", `审核文档中无编号「${opts.selectedId ?? ""}」`, {
          href: "/",
          label: "返回列表",
        });
      }
    } else if (pagedItems[0]) {
      selectedItem = pagedItems[0];
      selectedIndex = ordered.indexOf(selectedItem);
    }

    const groupLink = (group: ReviewGroup | undefined) => {
      const groupItems = group ? review.items.filter((item) => item.group === group) : review.items;
      const done = clarified(groupItems);
      const unresolvedCount = groupItems.filter((item) => {
        const currentStatus = state(item).status;
        return currentStatus === "open" || currentStatus === "stale";
      }).length;
      const pendingCount = groupItems.filter((item) =>
        matchesFilter(item, state(item), { status: "pending" }),
      ).length;
      const current = group?.key === filter.group;
      const awaitingOnly = pendingCount > 0 && unresolvedCount === 0;
      const badgeClass =
        pendingCount === 0
          ? "group-nav__badge is-zero"
          : awaitingOnly
            ? "group-nav__badge group-nav__badge--accent"
            : "group-nav__badge";
      const label = group ? group.label : "全部";
      const badgeTitle = awaitingOnly
        ? `待回复 ${pendingCount} · 已澄清 ${done}/${groupItems.length}`
        : `待处理 ${pendingCount} · 已澄清 ${done}/${groupItems.length}`;
      const linkTitle = `${group ? group.label : "全部分组"} · ${badgeTitle}`;
      return html`<a
        class="group-nav__link"
        href="/${filterSearch(filter, { group: group?.key, page: undefined })}"
        title="${linkTitle}"
        ${current ? html`aria-current="true"` : ""}
      >
        <span class="group-nav__name">${label}</span>
        ${
          !group
            ? ""
            : filter.status === "pending"
              ? html`<span class="${badgeClass}"
                  >${awaitingOnly ? html`<span class="group-nav__dot" aria-hidden="true"></span>` : ""}${pendingCount}</span
                >`
              : html`<span class="group-nav__count">${done}/${groupItems.length}</span>`
        }
      </a>`;
    };

    const statusTab = (value: ListStatus, label: string) => {
      const count = statusScope.filter((item) =>
        matchesFilter(item, state(item), { status: value }),
      ).length;
      const isCurrent = value === filter.status;
      return html`<a
        class="status-tab${count === 0 && !isCurrent ? " is-zero" : ""}"
        href="/${filterSearch(filter, { status: value, page: undefined })}"
        title="${STATUS_DESCRIPTIONS[value]}"
        ${isCurrent ? html`aria-current="true"` : ""}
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
                      无严重度
                      <ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>`
                  : ""
              }
            </ui-select-content>
          </ui-select>
        </ui-field>`
      : "";

    const queueList = totalItems
      ? html`<ul class="queue-list">
          ${pagedItems.map((item) => {
            const itemActivity = activity.get(item.id);
            const { status, awaitingReply, applied } = state(item);
            const isSelected = selectedItem?.id === item.id;
            return html`<li
              class="queue-item${isSelected ? " is-selected" : ""}"
              data-item-row
              data-item-id="${item.id}"
            >
              <div class="queue-item__top">
                <span class="queue-item__lead">
                  <span class="queue-item__id mono">${item.id}</span>
                  ${item.severity ? severity(item.severity) : ""}
                </span>
                <span class="status-cell">
                  ${statusChip(status)} ${awaitingReply ? awaitingChip() : ""}
                  ${applied ? appliedChip() : ""}
                </span>
              </div>
              <a
                class="item-link"
                href="/items/${encodeURIComponent(item.id)}${itemSearch}"
                ${isSelected ? html`aria-current="true"` : ""}
                >${plain(item.title)}</a
              >
              ${
                !filter.group || itemActivity
                  ? html`<div class="queue-item__foot">
                      <span class="queue-item__group"
                        >${filter.group ? "" : groupLabel(workspace, item.group.title, item.group)}</span
                      >
                      ${
                        itemActivity
                          ? html`<span class="queue-item__meta mono"
                              >${itemActivity.entryCount} 条 ·
                              ${formatTime(itemActivity.lastActivity)}</span
                            >`
                          : ""
                      }
                    </div>`
                  : ""
              }
            </li>`;
          })}
        </ul>`
      : activeFilter
        ? emptyState("无匹配条目", { href: "/", label: "清除筛选" })
        : review.items.length
          ? emptyState("暂无待处理条目", { href: "/?status=all", label: "查看全部" })
          : emptyState("审核文档中暂无条目");

    const sections = groupSections(review.groups);
    const groupNavInner = html`${groupLink(undefined)}
    ${sections.map((section) =>
      sections.length > 1
        ? html`<span class="group-rail__sep" aria-hidden="true"></span>
            <span class="group-nav__section">
              ${section.groups[0] ? groupLabel(workspace, section.title, section.groups[0]) : section.title}
            </span>
            ${section.groups.map(groupLink)}`
        : section.groups.map(groupLink),
    )}`;

    const pageHref = (targetPage: number) =>
      `/${filterSearch(filter, { page: targetPage > 1 ? targetPage : undefined })}`;
    const listFooter = totalItems
      ? html`<div class="master-foot">
          <span class="master-foot__range"
            >第 ${displayStart}–${displayEnd} 条，共 ${totalItems} 条</span
          >
          ${
            totalPages > 1
              ? html`<nav class="pagination" aria-label="分页">
                  ${
                    currentPage > 1
                      ? html`<ui-button>
                          <a data-size="sm" href="${pageHref(currentPage - 1)}" title="上一页">‹</a>
                        </ui-button>`
                      : html`<ui-button disabled>
                          <button type="button" data-size="sm" aria-label="上一页">‹</button>
                        </ui-button>`
                  }
                  <div class="pagination__pages">
                    ${pageNumbers(currentPage, totalPages).map((entry) =>
                      entry === "ellipsis"
                        ? html`<span class="pagination__ellipsis" aria-hidden="true">…</span>`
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
                          <a data-size="sm" href="${pageHref(currentPage + 1)}" title="下一页">›</a>
                        </ui-button>`
                      : html`<ui-button disabled>
                          <button type="button" data-size="sm" aria-label="下一页">›</button>
                        </ui-button>`
                  }
                </nav>`
              : ""
          }
        </div>`
      : "";

    const headerProgress = html`<div id="top-progress" class="rail-progress">
      ${progressBar(clarified(review.items), review.items.length, "已澄清", clarifiedAwaiting(review.items))}
    </div>`;

    const detail = selectedItem
      ? await renderDetailPane({
          c,
          workspace,
          activity,
          filter: pageFilter,
          items: ordered,
          item: selectedItem,
          index: selectedIndex,
          form: opts.form,
          httpStatus: opts.httpStatus ?? 200,
        })
      : {
          skipLink: "" as Html,
          stageHtml: html`<div class="detail-empty">
            <div class="detail-empty__inner">
              <span class="detail-empty__mark mono" aria-hidden="true">0</span>
              <p class="detail-empty__title">
                ${
                  activeFilter
                    ? "当前筛选下暂无条目"
                    : review.items.length
                      ? "当前分类已全部处理"
                      : "暂无审核条目"
                }
              </p>
              <p class="detail-empty__hint muted">
                ${
                  activeFilter
                    ? "调整分组、状态或关键词，或清除筛选以查看全部条目。"
                    : review.items.length
                      ? "可切换至「全部」回顾既有结论，或前往项目文档查看原文。"
                      : "在配置关联的审核文档中添加条目后刷新页面即可。"
                }
              </p>
            </div>
          </div>`,
        };

    const triageHtml = html`${detail.skipLink}
      <div class="triage-shell">
        ${
          review.groups.length > 0
            ? html`<nav id="group-rail" class="group-rail group-nav" aria-label="分组筛选">
                ${groupNavInner}
              </nav>`
            : ""
        }
        <div class="triage-panes">
          <aside id="master-queue" class="triage-master">
            <div class="master-head">
              <nav class="status-tabs" aria-label="状态">
                <span
                  class="status-tabs__group status-tabs__group--states"
                  role="group"
                  aria-label="状态筛选"
                >
                  ${statusTab("pending", LIST_STATUS_LABELS.pending)}
                  ${statusTab("open", LIST_STATUS_LABELS.open)}
                  ${statusTab("stale", LIST_STATUS_LABELS.stale)}
                  ${statusTab("awaiting", LIST_STATUS_LABELS.awaiting)}
                  ${statusTab("clarified", LIST_STATUS_LABELS.clarified)}
                  ${statusTab("all", LIST_STATUS_LABELS.all)}
                </span>
              </nav>
              <form
                class="filter-bar"
                method="get"
                action="/"
                role="search"
                data-active-query="${filter.q ? "1" : "0"}"
              >
                ${filter.group ? html`<input type="hidden" name="group" value="${filter.group}" />` : ""}
                ${filter.status ? html`<input type="hidden" name="status" value="${filter.status}" />` : ""}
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
                ${severitySelect}
                <ui-button>
                  <button type="submit" data-size="sm" class="filter-bar__submit">筛选</button>
                </ui-button>
                ${
                  activeFilter
                    ? html`<ui-button>
                        <a data-variant="ghost" data-size="sm" href="/">清除筛选</a>
                      </ui-button>`
                    : ""
                }
              </form>
            </div>
            <div class="master-list">${queueList}</div>
            ${listFooter}
          </aside>
          <section id="detail-stage" class="triage-detail">${detail.stageHtml}</section>
        </div>
      </div>`;

    return c.html(
      page(
        c,
        opts.pageKind === "item" && selectedItem ? selectedItem.id : "待澄清项",
        "items",
        triageHtml,
        { pageKind: opts.pageKind, headerProgress },
      ),
      opts.httpStatus ?? 200,
    );
  };

  app.get("/", (c) => renderTriage(c, { pageKind: "list" }));

  interface DetailPaneParams {
    c: Context<Env>;
    workspace: Workspace;
    activity: Map<string, ItemActivity>;
    filter: ListFilter;
    items: ReviewItem[];
    item: ReviewItem;
    index: number;
    form?: FormState;
    httpStatus: 200 | 409 | 422;
  }

  const renderDetailPane = async ({
    c,
    workspace,
    activity,
    filter,
    items,
    item,
    index,
    form,
    httpStatus,
  }: DetailPaneParams): Promise<{ skipLink: Html; stageHtml: Html }> => {
    const { user } = session(c);
    const search = filterSearch(filter);
    const receipt = receipts.get(session(c).hash);
    const showReceipt =
      !form &&
      receipt &&
      receipt.target === item.id &&
      receipt.expires > Date.now() &&
      receipt.token === c.req.query("receipt");
    if (showReceipt) receipts.delete(session(c).hash);
    const history = await entries.entriesFor(item.id);
    const clarification = history.filter((entry) => entry.kind === "clarification").at(-1);
    const itemActivity = activity.get(item.id);
    const { status, awaitingReply, applied } = itemState(item, itemActivity);
    const latestResolution = itemActivity?.latestResolution;
    // Review text is rendered before the page so the references it links can be excerpted.
    const compactDocPath = compactDocumentFor(workspace, item);
    const compactDoc = compactDocPath ? workspace.resolve(compactDocPath) : undefined;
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
      shortcutTarget: "prev" | "next",
    ) =>
      target
        ? html`<ui-button>
            <a
              data-size="sm"
              href="${itemHref(target.id)}"
              accesskey="${shortcut}"
              data-shortcut-target="${shortcutTarget}"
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

    const historyById = new Map(history.map((entry) => [entry.id, entry]));
    const latestActiveEntryId = history.reduce(
      (max, entry) => (!entry.retracted && entry.id > max ? entry.id : max),
      0,
    );
    const commentsByAnchor = new Map<string, Array<{ entry: Entry; parsed: AnchoredComment }>>();
    const excerptLineKeys = new Set<string>();
    for (const ex of excerpts) {
      for (const win of ex.windows) {
        for (const l of win.lines) excerptLineKeys.add(`${ex.path}:${l.number}`);
      }
    }
    const inlineRenderedIds = new Set<number>();
    for (const entry of history) {
      if (entry.kind !== "comment" || entry.retracted) continue;
      const parsedAnchor = parseAnchoredComment(entry.body);
      if (!parsedAnchor) continue;
      const key = `${parsedAnchor.path}:${parsedAnchor.line}`;
      const list = commentsByAnchor.get(key) ?? [];
      list.push({ entry, parsed: parsedAnchor });
      commentsByAnchor.set(key, list);
      if (excerptLineKeys.has(key)) inlineRenderedIds.add(entry.id);
    }

    const entryAnchorId = (entryId: number) =>
      inlineRenderedIds.has(entryId) ? `inline-entry-${entryId}` : `entry-${entryId}`;
    const entrySnippet = (body: string, maxLen = 48) => {
      const parsed = parseAnchoredComment(body);
      const compact = (parsed ? parsed.body : body).replace(/\s+/g, " ").trim();
      return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
    };
    const renderReplyQuote = (entry: Entry) => {
      if (entry.replyToId === undefined) return "";
      const target = historyById.get(entry.replyToId);
      if (!target) {
        return html`<div class="entry__quote is-retracted">↩ 回复 #${entry.replyToId}</div>`;
      }
      if (target.retracted) {
        return html`<div class="entry__quote is-retracted">
          ↩ 回复 ${target.author.displayName}（#${target.id} · 已撤回）
        </div>`;
      }
      const quoteText = `↩ 回复 ${target.author.displayName}（${ENTRY_LABELS[target.kind]} #${target.id}）：${entrySnippet(target.body)}`;
      return html`<a class="entry__quote" href="#${entryAnchorId(target.id)}" data-entry-jump>
        ${quoteText}
      </a>`;
    };
    const renderEntryActions = (entry: Entry) => {
      if (entry.retracted) return "";
      const hasSubsequent = latestActiveEntryId > entry.id;
      const canRetract =
        entry.kind === "comment" &&
        (user.role === "admin" || (entry.author.id === user.id && !hasSubsequent));
      const isForceRetract = canRetract && user.role === "admin" && hasSubsequent;
      const label = `${entry.author.displayName}（${ENTRY_LABELS[entry.kind]} #${entry.id}）`;
      const snippet = entrySnippet(entry.body);
      const retractAction = `/items/${encodeURIComponent(item.id)}/comments/${entry.id}/retract${search}`;
      return html`<span class="entry__actions">
        <button
          type="button"
          class="entry__action-btn"
          data-reply-trigger
          data-reply-target="comment"
          data-reply-id="${entry.id}"
          data-reply-label="${label}"
          data-reply-snippet="${snippet}"
        >
          回复
        </button>
        ${
          canClarify(user.role) && entry.kind === "comment"
            ? html`<button
                type="button"
                class="entry__action-btn"
                data-reply-trigger
                data-reply-target="clarify"
                data-reply-id="${entry.id}"
                data-reply-label="${label}"
                data-reply-snippet="${snippet}"
              >
                回复并澄清
              </button>`
            : ""
        }
        ${
          canRetract
            ? html`<form
                method="post"
                action="${retractAction}"
                class="entry__retract-form"
                data-ajax-detail
                data-confirm="${
                  isForceRetract
                    ? `该评论后已有新记录，仅撤回本条评论 #${entry.id}，不会影响后续澄清或评论。确认强制撤回？`
                    : `确认撤回评论 #${entry.id}？撤回后正文将隐藏，时间线保留撤回记录。`
                }"
              >
                <button type="submit" class="entry__action-btn entry__action-btn--danger">
                  ${isForceRetract ? "强制撤回" : "撤回"}
                </button>
              </form>`
            : ""
        }
      </span>`;
    };

    const isCurrentClarification = (entry: Entry) => entry.id === clarification?.id;
    const awaitingComments = history.filter(
      (entry) =>
        entry.kind === "comment" &&
        !entry.retracted &&
        (!clarification || entry.id > clarification.id),
    );
    const clarifyOpen =
      !clarification ||
      form?.kind === "clarification" ||
      status === "stale" ||
      awaitingReply ||
      prefill;
    const visibleHistory = history.filter((entry) => !inlineRenderedIds.has(entry.id));
    const hasUnanchoredComment = visibleHistory.some(
      (entry) => entry.kind === "comment" && !entry.retracted,
    );
    const hasUnanchoredAwaiting =
      awaitingReply &&
      visibleHistory.some(
        (entry) =>
          entry.kind === "comment" &&
          !entry.retracted &&
          (!clarification || entry.id > clarification.id),
      );
    const historyOpen =
      form?.kind === "retract" ||
      hasUnanchoredAwaiting ||
      hasUnanchoredComment ||
      visibleHistory.length > 1;

    const entryView = (entry: Entry) => {
      if (entry.retracted) {
        const selfRetracted = entry.retracted.by.id === entry.author.id;
        return html`<li id="entry-${entry.id}" class="entry entry--retracted">
          <span class="entry__retracted-dot" aria-hidden="true"></span>
          <div class="entry__retracted-line muted">
            <span class="entry__id mono">#${entry.id}</span>
            ${
              selfRetracted
                ? `${entry.author.displayName} 撤回了一条评论`
                : `${entry.author.displayName} 的评论已由 ${entry.retracted.by.displayName} 撤回`
            }
            · <span class="mono">${formatTime(entry.retracted.createdAt)}</span>
          </div>
        </li>`;
      }
      const isAwaitingComment =
        entry.kind === "comment" && (!clarification || entry.id > clarification.id);
      const isPriorComment =
        entry.kind === "comment" && Boolean(clarification) && entry.id < clarification!.id;
      return html`<li
        id="entry-${entry.id}"
        class="entry entry--${entry.kind}${isAwaitingComment ? " entry--awaiting" : ""}${isPriorComment ? " entry--prior" : ""}"
      >
        <ui-avatar aria-hidden="true">
          <ui-avatar-fallback>${Array.from(entry.author.displayName)[0] ?? ""}</ui-avatar-fallback>
        </ui-avatar>
        <div>
          <div class="entry__meta">
            <span class="entry__id mono">#${entry.id}</span>
            <span class="entry__author">${entry.author.displayName}</span>
            <span class="tag tag--role">${ROLE_LABELS[entry.author.role]}</span>
            <span class="muted">${ENTRY_LABELS[entry.kind]}</span>
            ${isAwaitingComment ? awaitingChip() : ""}
            <span class="muted">${formatTime(entry.createdAt)}</span>
            ${entry.itemDigest !== item.digest ? staleChip("基于历史版本") : ""}
            ${renderEntryActions(entry)}
          </div>
          ${renderReplyQuote(entry)}
          ${
            isCurrentClarification(entry)
              ? html`<p class="muted entry__deduped">
                  当前生效澄清（见「<a href="#current-clarification">当前澄清</a>」）
                </p>`
              : html`<div class="prose entry__body">${raw(entryMd.render(entry.body, env))}</div>`
          }
        </div>
      </li>`;
    };

    const errorFor = (kind: FormState["kind"]) => {
      if (form?.kind !== kind) return "";
      const errorTitle = httpStatus === 409 ? "提交冲突" : "输入无效";
      if ((kind === "clarification" || kind === "resolution") && form.conflictLatest) {
        const latest = form.conflictLatest;
        const excerpt = latest.body.length > 280 ? `${latest.body.slice(0, 280)}…` : latest.body;
        return alert(
          "danger",
          errorTitle,
          html`<p>${form.error}</p>
            <div class="conflict-latest">
              <div class="conflict-latest__label">
                ${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）最新澄清：
              </div>
              <div class="prose conflict-latest__body">${raw(entryMd.render(excerpt, env))}</div>
            </div>`,
        );
      }
      return alert("danger", errorTitle, form.error);
    };
    const anchorMatchesExcerpt = Boolean(
      form?.kind === "comment" &&
      form.anchor &&
      excerpts.some(
        (ex) =>
          ex.path === form.anchor!.path &&
          ex.windows.some((win) => win.lines.some((l) => l.number === form.anchor!.line)),
      ),
    );
    const commentError =
      form?.kind === "comment" && !anchorMatchesExcerpt ? errorFor("comment") : "";
    const inlineCommentError = anchorMatchesExcerpt ? errorFor("comment") : "";
    const valueFor = (kind: FormState["kind"]) => {
      if (form?.kind === kind && !(kind === "comment" && anchorMatchesExcerpt)) return form.body;
      if (kind === "clarification" && prefill && clarification) return clarification.body;
      return "";
    };
    const action = (kind: string) => `/items/${encodeURIComponent(item.id)}/${kind}${search}`;
    const replyTargetFor = (kind: "clarification" | "comment") => {
      if (form?.kind !== kind || form.replyTo === undefined) return undefined;
      const target = historyById.get(form.replyTo);
      return target && !target.retracted ? target : undefined;
    };
    const renderReplyBanner = (target: Entry | undefined) =>
      html`<div class="reply-banner" data-reply-banner ${target ? "" : "hidden"}>
        <span class="reply-banner__text" data-reply-banner-text>
          ${
            target
              ? `正在回复 ${target.author.displayName}（${ENTRY_LABELS[target.kind]} #${target.id}）：${entrySnippet(target.body)}`
              : ""
          }
        </span>
        <button type="button" class="reply-banner__clear" data-reply-clear aria-label="取消回复">
          ×
        </button>
      </div>`;
    const clarifyReplyTarget = replyTargetFor("clarification");
    const commentReplyTarget = replyTargetFor("comment");

    const clarifyFormInner = html`<form
      method="post"
      action="${action("clarifications")}"
      class="form"
      data-ajax-detail
      data-reply-form="clarify"
    >
      ${errorFor("clarification")}
      <input type="hidden" name="digest" value="${item.digest}" />
      <input type="hidden" name="base" value="${clarification?.id ?? 0}" />
      <input
        type="hidden"
        name="replyTo"
        value="${clarifyReplyTarget ? String(clarifyReplyTarget.id) : ""}"
        data-reply-input
      />
      ${renderReplyBanner(clarifyReplyTarget)}
      ${clarification ? html`<template id="clarify-prefill-source">${clarification.body}</template>` : ""}
      <ui-field name="body">
        <div class="field__label-row">
          <ui-field-label>澄清内容</ui-field-label>
          ${
            clarification
              ? prefill && form?.kind !== "clarification"
                ? html`<span class="field-hint"
                    >已载入上一版正文 · <a href="${itemHref(item.id)}#clarify">撤销</a></span
                  >`
                : html`<span class="field__label-actions">
                    <span class="prefill-status field-hint" data-prefill-status hidden></span>
                    <ui-button>
                      <a
                        data-variant="ghost"
                        data-size="sm"
                        href="${prefillHref}"
                        data-prefill-trigger
                        >载入上一版正文</a
                      >
                    </ui-button>
                  </span>`
              : ""
          }
        </div>
        <span class="draft-status field-hint" data-draft-status-for="clarify-body" hidden></span>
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
            data-draft-key="clarify:${item.id}"
            data-server-value="${form?.kind === "clarification" || prefill ? "1" : "0"}"
            placeholder="输入澄清结论、依据及待修订文档位置"
          >
${valueFor("clarification")}</textarea>
        </ui-textarea>
        <div class="field__foot">
          <ui-field-description>
            支持 Markdown 与 <code>文件:行号</code> · 记录只追加留存
          </ui-field-description>
          <span class="char-count" data-char-count-for="clarify-body" aria-live="off"></span>
        </div>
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
                >
                  ${clarification ? "更新并继续" : "提交并继续"}
                  <kbd class="kbd" data-mod-enter aria-hidden="true">⌘↵</kbd>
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
            class="decision-composer decision-composer--collapsible detail-block--clarify"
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
        : html`<section id="clarify" class="decision-composer detail-block--clarify">
            <h2 class="section-title">提交澄清</h2>
            ${clarifyFormInner}
          </section>`
      : clarification
        ? ""
        : html`<section class="decision-composer detail-block--clarify">
            <p class="readonly-note">待产品或管理员澄清</p>
          </section>`;

    const commentFormInner = html`<form
      method="post"
      action="${action("comments")}"
      class="form"
      data-ajax-detail
      data-reply-form="comment"
    >
      ${commentError}
      <input type="hidden" name="digest" value="${item.digest}" />
      <input
        type="hidden"
        name="replyTo"
        value="${commentReplyTarget ? String(commentReplyTarget.id) : ""}"
        data-reply-input
      />
      ${renderReplyBanner(commentReplyTarget)}
      <ui-field name="body">
        <ui-field-label class="sr-only">评论内容</ui-field-label>
        <span class="draft-status field-hint" data-draft-status-for="comment-body" hidden></span>
        <ui-textarea auto-resize submit-shortcut="mod+enter">
          <textarea
            id="comment-body"
            name="body"
            ${!canClarify(user.role) ? html`accesskey="c"` : ""}
            rows="3"
            required
            maxlength="5000"
            data-draft-key="comment:${item.id}"
            data-server-value="${form?.kind === "comment" && !anchorMatchesExcerpt ? "1" : "0"}"
            placeholder="输入评论或追问（提交后标记「待回复」）"
          >
${valueFor("comment")}</textarea>
        </ui-textarea>
        <ui-field-error></ui-field-error>
      </ui-field>
      <div class="form-actions">
        <span class="field-hint">支持 Markdown 与 <code>文件:行号</code></span>
        <div class="form-actions__right">
          <span class="char-count" data-char-count-for="comment-body" aria-live="off"></span>
          <ui-button>
            <button type="submit">发表评论</button>
          </ui-button>
        </div>
      </div>
    </form>`;

    const commentSectionHtml =
      excerpts.length > 0
        ? html`<ui-collapsible
            id="comment"
            class="discussion-group__composer discussion-group__composer--collapsible"
            default-open
          >
            <ui-collapsible-trigger>
              <button type="button" class="section-collapsible__trigger" aria-expanded="true">
                整体评论
              </button>
            </ui-collapsible-trigger>
            <ui-collapsible-panel keep-mounted>
              <div class="section-collapsible__body">${commentFormInner}</div>
            </ui-collapsible-panel>
          </ui-collapsible>`
        : html`<section id="comment" class="discussion-group__composer">
            <h2 class="section-title">评论</h2>
            ${commentFormInner}
          </section>`;

    const skipLink =
      canClarify(user.role) && clarifyOpen
        ? html`<a class="skip-link" href="#clarify-body">跳至澄清输入框</a>`
        : !canClarify(user.role)
          ? html`<a class="skip-link" href="#comment-body">跳至评论输入框</a>`
          : html``;

    const stageHtml = html`<div class="detail-strip">
        <div class="detail-strip__left">
          <a class="detail-back-link" href="/${search}">← 返回列表</a>
          <nav class="breadcrumbs" aria-label="面包屑导航">
            <span class="breadcrumbs__item"
              ><a class="breadcrumbs__link" href="/${search}">待澄清项</a></span
            >
            <span class="breadcrumbs__separator" aria-hidden="true">/</span>
            <span class="breadcrumbs__item"
              ><a
                class="breadcrumbs__link"
                href="/${filterSearch(filter, { group: item.group.key, page: undefined })}"
                >${groupLabel(workspace, item.group.title, item.group)}</a
              ></span
            >
            <span class="breadcrumbs__separator" aria-hidden="true">/</span>
            <span class="breadcrumbs__item mono">${item.id}</span>
          </nav>
        </div>
        <nav class="pager" aria-label="翻页">
          ${pagerButton(previous, "‹ 上一条", "p", "prev")}
          <span class="pager__position">
            ${position >= 0 ? `${position + 1} / ${matching.length}` : `不在筛选内（共 ${matching.length} 条）`}
          </span>
          ${pagerButton(next, "下一条 ›", "n", "next")}
        </nav>
      </div>
      <div class="detail-body">
        <div class="detail-scroll detail-context">
          <article class="detail-sheet" data-item-id="${item.id}">
            <header class="item-head">
              <h1>${plain(item.title)}</h1>
              <div class="item-head__meta">
                <span class="tag tag--id">${item.id}</span>
                ${statusChip(status)} ${awaitingReply ? awaitingChip() : ""}
                ${applied ? appliedChip() : ""} ${item.severity ? severity(item.severity) : ""}
                <a
                  class="item-head__source"
                  href="${docHref(item.group.source, item.line, item.endLine)}"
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
                <a data-size="sm" href="#comment">评论 ↓</a>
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
                    "条目内容已变更，需复核",
                    canClarify(user.role)
                      ? clarification
                        ? html`审核文档已更新，请核对最新内容后重新提交澄清（可「<a
                              href="${prefillHref}"
                              data-prefill-trigger
                              >载入上一版正文</a
                            >」对照修订）`
                        : "审核文档已更新，请核对最新内容后重新提交澄清"
                      : "审核文档已更新，当前澄清基于历史版本，待产品或管理员复核确认",
                  )
                : ""
            }
            ${
              showReceipt
                ? html`<div class="alert alert--success alert--dismissible" role="status">
                    <div class="alert__content">
                      ${
                        receipt.previous === item.id
                          ? html`澄清已保存，当前筛选已无后续条目 ·
                              <a
                                href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}"
                                >查看记录</a
                              >`
                          : html`澄清已保存，已跳转下一条 ·
                              <a
                                href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}"
                                >查看上一条</a
                              >`
                      }
                    </div>
                    <button
                      type="button"
                      class="alert__dismiss"
                      data-dismiss-alert
                      aria-label="关闭提示"
                    >
                      ×
                    </button>
                  </div>`
                : ""
            }
            <section class="detail-section detail-block--review">
              <div class="section-head">
                <h2 class="section-title">审核意见</h2>
                ${
                  compactDoc
                    ? html`<a
                        class="section-head__doc"
                        href="${compactDoc.revision ? docHref(compactDoc.revision.basePath, undefined, undefined, compactDoc.revision.id) : docHref(compactDoc.path)}"
                        title="${compactDoc.path}"
                        >${documentLabel(workspace, compactDoc.path)}</a
                      >`
                    : ""
                }
              </div>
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
              ${backlinks.length ? html`<div class="links-row"><span class="muted">反向引用</span>${idLinks(backlinks)}</div>` : ""}
            </section>
            ${
              excerpts.length
                ? excerptsView({
                    excerpts,
                    workspace,
                    item,
                    commentAction: action("comments"),
                    commentsByAnchor,
                    renderCommentBody: (body) => raw(entryMd.render(body, env)),
                    renderInlineQuote: renderReplyQuote,
                    renderInlineActions: renderEntryActions,
                    form,
                    inlineError: inlineCommentError,
                  })
                : ""
            }
            ${
              visibleHistory.length > 0 || canClarify(user.role)
                ? html`<div class="detail-section discussion-group detail-block--discussion">
                    ${errorFor("retract")}
                    ${
                      visibleHistory.length > 0
                        ? html`<ui-collapsible
                            class="discussion-group__history"
                            ${historyOpen ? "default-open" : ""}
                          >
                            <ui-collapsible-trigger>
                              <button
                                type="button"
                                class="section-collapsible__trigger"
                                aria-expanded="${historyOpen ? "true" : "false"}"
                              >
                                处理记录（${visibleHistory.length}）
                              </button>
                            </ui-collapsible-trigger>
                            <ui-collapsible-panel
                              keep-mounted
                              hidden-until-found
                              ${historyOpen ? "" : html`hidden="until-found"`}
                            >
                              <div class="section-collapsible__body">
                                <ol class="timeline">
                                  ${visibleHistory.map(entryView)}
                                </ol>
                              </div>
                            </ui-collapsible-panel>
                          </ui-collapsible>`
                        : ""
                    }
                    ${canClarify(user.role) ? commentSectionHtml : ""}
                  </div>`
                : ""
            }
          </article>
        </div>
        <aside class="detail-scroll detail-workbench" aria-label="澄清">
          <div class="detail-workbench__inner">
            <div class="detail-section decision-section">
              ${
                clarification
                  ? html`<section
                      id="current-clarification"
                      class="decision-card conclusion detail-block--conclusion ${status === "stale" ? "is-stale" : ""}"
                    >
                      <div class="decision-card__head">
                        <h2 class="section-title">
                          当前澄清 ${status === "stale" ? statusChip(status) : ""}
                        </h2>
                        <div class="conclusion__meta">
                          <span class="entry__id mono">#${clarification.id}</span>
                          <span>${clarification.author.displayName}</span>
                          <span class="tag tag--role"
                            >${ROLE_LABELS[clarification.author.role]}</span
                          >
                          <span class="mono">${formatTime(clarification.createdAt)}</span>
                          <button
                            type="button"
                            class="entry__action-btn"
                            data-reply-trigger
                            data-reply-target="comment"
                            data-reply-id="${clarification.id}"
                            data-reply-label="${clarification.author.displayName}（澄清 #${clarification.id}）"
                            data-reply-snippet="${entrySnippet(clarification.body)}"
                          >
                            追问
                          </button>
                        </div>
                      </div>
                      ${renderReplyQuote(clarification)}
                      <div class="prose conclusion__body">
                        ${raw(entryMd.render(clarification.body, env))}
                      </div>
                      ${
                        awaitingComments.length > 0
                          ? html`<div class="conclusion__awaiting">
                              <span>当前澄清后有 ${awaitingComments.length} 条新追问</span>
                              <a href="#${entryAnchorId(awaitingComments[0]!.id)}" data-entry-jump
                                >查看 ↓</a
                              >
                            </div>`
                          : ""
                      }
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
                          ? html`<ui-collapsible
                              class="resolution-box"
                              ${form?.kind === "resolution" ? "default-open" : ""}
                            >
                              <ui-collapsible-trigger>
                                <button
                                  type="button"
                                  class="resolution-box__trigger"
                                  aria-expanded="${form?.kind === "resolution" ? "true" : "false"}"
                                >
                                  ${applied ? "取消已落地" : "标记已落地"}
                                </button>
                              </ui-collapsible-trigger>
                              <ui-collapsible-panel
                                keep-mounted
                                ${form?.kind === "resolution" ? "" : "hidden"}
                              >
                                <form
                                  method="post"
                                  action="${action("resolutions")}"
                                  class="resolution-form"
                                  data-ajax-detail
                                >
                                  ${errorFor("resolution")}
                                  <input
                                    type="hidden"
                                    name="clarificationId"
                                    value="${clarification.id}"
                                  />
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
                                        placeholder="${applied ? "取消原因（选填）" : "落地说明（选填，如文档路径或提交号）"}"
                                      />
                                    </ui-input>
                                  </ui-field>
                                  <ui-button>
                                    <button type="submit" data-size="sm">
                                      ${applied ? "确认取消" : "确认落地"}
                                    </button>
                                  </ui-button>
                                </form>
                              </ui-collapsible-panel>
                            </ui-collapsible>`
                          : errorFor("resolution")
                      }
                    </section>`
                  : errorFor("resolution")
              }
              ${clarifyForm}
            </div>
            ${
              !canClarify(user.role)
                ? html`<div class="detail-section detail-workbench__comment">
                    ${commentSectionHtml}
                  </div>`
                : ""
            }
          </div>
        </aside>
      </div>`;

    return { skipLink, stageHtml };
  };

  const renderItem = (
    c: Context<Env>,
    id: string,
    form?: FormState,
    httpStatus: 200 | 409 | 422 = 200,
  ) => renderTriage(c, { pageKind: "item", selectedId: id, form, httpStatus });

  app.get("/items/:id", (c) => renderItem(c, c.req.param("id")));

  const submit = (kind: EntryKind) => async (c: Context<Env>) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    if (kind === "clarification" && !canClarify(user.role)) {
      return message(c, 403, "无操作权限", "仅产品或管理员可提交澄清，当前角色仅可发表评论", {
        href: `/items/${encodeURIComponent(id)}`,
        label: "返回条目",
      });
    }
    const submitted = await c.req.parseBody();
    const rawAnchorPath = text(submitted, "anchorPath").trim();
    const rawAnchorLine = Number(text(submitted, "anchorLine"));
    const submittedAnchor =
      kind === "comment" && rawAnchorPath && Number.isInteger(rawAnchorLine) && rawAnchorLine >= 1
        ? { path: rawAnchorPath, line: rawAnchorLine }
        : undefined;
    const rawReplyTo = Number(text(submitted, "replyTo").trim());
    const submittedReplyTo =
      Number.isInteger(rawReplyTo) && rawReplyTo >= 1 ? rawReplyTo : undefined;
    const fail = (error: string, status: 409 | 422, conflictLatest?: Entry) =>
      renderItem(
        c,
        id,
        {
          kind,
          error,
          body: text(submitted, "body"),
          conflictLatest,
          anchor: submittedAnchor,
          replyTo: submittedReplyTo,
        },
        status,
      );
    const parsed = EntryForm.safeParse(submitted);
    if (!parsed.success)
      return fail(parsed.error.issues.map((issue) => issue.message).join("；"), 422);
    const form = parsed.data;
    if (kind === "clarification" && form.base === undefined)
      return fail("缺少基准澄清版本，请刷新后重试", 422);

    const filter = parseFilter(c);
    const workspace = await loadWorkspace(config);
    const reviewItems = workspace.review.items;
    const items =
      filter.status === "pending" ? orderedItems(reviewItems, config.severities) : reviewItems;
    const index = items.findIndex((candidate) => candidate.id === id);
    const item = items[index];
    if (!item) return renderItem(c, id);
    if (kind === "clarification" && form.digest !== item.digest) {
      return fail("条目内容已变更，请核对最新描述后重新提交（草稿已保留）", 409);
    }

    let entryBody = form.body;
    if (kind === "comment" && (form.anchorPath !== undefined || form.anchorLine !== undefined)) {
      if (!form.anchorPath || !form.anchorLine) {
        return fail("行内评论缺少有效的文档路径或行号，请刷新后重试", 422);
      }
      const targetDoc = workspace.resolve(form.anchorPath);
      if (!targetDoc || form.anchorLine > targetDoc.lineCount) {
        return fail("所选行号无效或超出文档范围，请刷新后重试", 422);
      }
      entryBody = formatAnchoredComment(form.anchorPath, form.anchorLine, form.body);
    }

    if (form.replyTo !== undefined) {
      const existingEntries = await entries.entriesFor(item.id);
      const replyTarget = existingEntries.find((candidate) => candidate.id === form.replyTo);
      if (!replyTarget || replyTarget.retracted) {
        return fail("所回复的记录不存在或已撤回，请取消回复后重试", 422);
      }
    }

    const result = await entries.add({
      itemId: item.id,
      kind,
      userId: user.id,
      body: entryBody,
      itemDigest: form.digest,
      baseClarificationId: kind === "clarification" ? form.base : undefined,
      replyToId: form.replyTo,
    });
    if (!result.ok) {
      const { latest } = result;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新澄清，请参考下方最新内容后确认提交（草稿已保留）`,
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
  app.post("/items/:id/comments/:entryId/retract", async (c) => {
    const id = c.req.param("id") ?? "";
    const entryId = Number(c.req.param("entryId"));
    const { user } = session(c);
    const filter = parseFilter(c);
    const fail = (error: string, httpStatus: 409 | 422) =>
      renderItem(c, id, { kind: "retract", error, body: "" }, httpStatus);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return fail("评论编号无效", 422);
    }
    const reviewItems = (await loadWorkspace(config)).review.items;
    const item = reviewItems.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);

    const outcome = await entries.retractComment({
      itemId: item.id,
      entryId,
      userId: user.id,
      userRole: user.role,
    });
    if (!outcome.ok) {
      if (outcome.reason === "forbidden") {
        return message(c, 403, "无操作权限", "仅评论作者或管理员可撤回该评论", {
          href: `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}`,
          label: "返回条目",
        });
      }
      if (outcome.reason === "not_found") return fail("未找到指定评论", 422);
      if (outcome.reason === "not_comment") return fail("仅评论支持撤回，澄清记录不可撤回", 422);
      if (outcome.reason === "already_retracted") return fail("该评论已撤回", 409);
      return fail("该评论后已有新澄清或评论，无法撤回（如需处理请联系管理员）", 409);
    }
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}#entry-${entryId}`,
      303,
    );
  });
  app.post("/items/:id/resolutions", async (c) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    const rawBody = await c.req.parseBody();
    const note = text(rawBody, "note");
    const fail = (error: string, httpStatus: 409 | 422, conflictLatest?: Entry) =>
      renderItem(c, id, { kind: "resolution", error, body: note, conflictLatest }, httpStatus);
    const parsed = ResolutionForm.safeParse(rawBody);
    if (!parsed.success) {
      return fail(parsed.error.issues[0]?.message ?? "输入无效，请检查后重试", 422);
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
      itemDigest: item.digest,
    });
    if (!outcome.ok) {
      if (outcome.reason === "no_clarification") {
        return fail("条目尚未澄清，无法标记落地", 409);
      }
      if (outcome.reason === "stale_item") {
        return fail("条目内容已变更（需复核），请待重新确认澄清后再操作", 409);
      }
      const { latest } = outcome;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新澄清，请核对最新内容后再操作`,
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
    const renderDocRow = (doc: (typeof documents)[number]) => {
      const href = doc.addedInRevision
        ? docHref(doc.path, undefined, undefined, doc.addedInRevision)
        : docHref(doc.path);
      return html`<a class="doc-row" href="${href}">
        <svg
          class="doc-tile__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
        <div class="doc-row__main">
          <span class="doc-tile__title">${doc.title}</span>
          <span class="doc-tile__path mono">${doc.path}</span>
        </div>
        ${
          doc.revisions?.length
            ? html`<span class="doc-row__revs">
                ${doc.revisions.map((rev) =>
                  doc.addedInRevision === rev.id
                    ? html`<span class="rev-chip rev-chip--changed"
                        >${rev.label} 新增 · +${rev.stats.added}</span
                      >`
                    : rev.changed
                      ? html`<span class="rev-chip rev-chip--changed"
                          >${rev.label} · +${rev.stats.added} / -${rev.stats.removed}</span
                        >`
                      : html`<span class="rev-chip">${rev.label} · 无变更</span>`,
                )}
              </span>`
            : ""
        }
        <span class="doc-row__chevron" aria-hidden="true">›</span>
      </a>`;
    };
    const imageAssets = assets.filter((asset) => asset.kind === "image");
    const fileAssets = assets.filter((asset) => asset.kind !== "image");
    return c.html(
      page(
        c,
        "项目文档",
        "docs",
        html`<div class="page-sheet">
          <div class="sheet-head sheet-head--row">
            <h1>项目文档</h1>
            <ui-button>
              <a data-size="sm" href="/export.md">导出 Markdown</a>
            </ui-button>
          </div>
          ${
            sourceDocs.length > 0 && reviewDocs.length > 0
              ? html`<section class="docs-section">
                    <h2 class="section-title">源文档（${sourceDocs.length}）</h2>
                    <div class="doc-list">${sourceDocs.map(renderDocRow)}</div>
                  </section>
                  <section class="docs-section">
                    <h2 class="section-title">审核文档（${reviewDocs.length}）</h2>
                    <div class="doc-list">${reviewDocs.map(renderDocRow)}</div>
                  </section>`
              : html`<div class="doc-list">${documents.map(renderDocRow)}</div>`
          }
          ${
            assets.length > 0
              ? html`<section class="docs-section">
                  <h2 class="section-title">文件资源（${assets.length}）</h2>
                  ${
                    imageAssets.length > 0
                      ? html`<div class="doc-grid asset-grid--images">
                          ${imageAssets.map((asset) => {
                            const name = basename(asset.path);
                            const openHref = assetHref(asset.path);
                            const downloadHref = assetHref(asset.path, { download: true });
                            return html`<div class="asset-tile asset-tile--image">
                              <a
                                class="asset-tile__preview"
                                href="${openHref}"
                                target="_blank"
                                rel="noopener noreferrer"
                                title="查看大图"
                                data-image-viewer
                                data-image-title="${name}"
                              >
                                <img
                                  class="asset-tile__thumb"
                                  src="${openHref}"
                                  alt="${name}"
                                  loading="lazy"
                                />
                              </a>
                              <span class="doc-tile__title">${name}</span>
                              <span class="doc-tile__path mono">${asset.path}</span>
                              <div class="asset-tile__meta">
                                <span class="muted"
                                  >${assetTypeLabel(asset.path, asset.kind)} ·
                                  ${formatFileSize(asset.size)}</span
                                >
                              </div>
                              <div class="asset-tile__actions">
                                <ui-button>
                                  <a
                                    data-size="sm"
                                    href="${openHref}"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="在新标签页打开"
                                    >打开</a
                                  >
                                </ui-button>
                                <ui-button>
                                  <a data-variant="ghost" data-size="sm" href="${downloadHref}"
                                    >下载</a
                                  >
                                </ui-button>
                              </div>
                            </div>`;
                          })}
                        </div>`
                      : ""
                  }
                  ${
                    fileAssets.length > 0
                      ? html`<div class="doc-list">
                          ${fileAssets.map((asset) => {
                            const name = basename(asset.path);
                            const ext =
                              extname(asset.path).replace(/^\./, "").toUpperCase() || "FILE";
                            const openHref = assetHref(asset.path);
                            const downloadHref = assetHref(asset.path, { download: true });
                            return html`<div class="doc-row asset-row">
                              <div class="asset-tile__badge-box" aria-hidden="true">${ext}</div>
                              <div class="doc-row__main">
                                <span class="doc-tile__title">${name}</span>
                                <span class="doc-tile__path mono"
                                  >${asset.path} · ${assetTypeLabel(asset.path, asset.kind)} ·
                                  ${formatFileSize(asset.size)}</span
                                >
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
                                          <a
                                            data-variant="ghost"
                                            data-size="sm"
                                            href="${downloadHref}"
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
                        </div>`
                      : ""
                  }
                </section>`
              : ""
          }
        </div>`,
        { pageKind: "docs" },
      ),
    );
  });

  app.get("/docs/asset", async (c) => {
    const workspace = await loadWorkspace(config);
    const reqPath = c.req.query("path") ?? "";
    const asset = workspace.assets.find((candidate) => candidate.path === reqPath);
    if (!asset) {
      return message(c, 404, "资源不存在", "项目未配置该资源路径", {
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
      return message(c, 404, "资源不存在", "无法读取该资源文件", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const rel = relative(realRoot, realAbs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      return message(c, 404, "资源不存在", "项目未配置该资源路径", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const fileStat = await stat(realAbs);
    const etag = `W/"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}"`;
    const forceDownload = c.req.query("download") === "1";
    const ifNoneMatch = c.req.header("if-none-match");
    if (!forceDownload && ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return c.body(null, 304, {
        ETag: etag,
        "Cache-Control": "private, no-cache",
      });
    }
    const bytes = await readFile(realAbs);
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
      ETag: etag,
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": csp,
    });
  });

  app.get("/docs/view", async (c) => {
    const [workspace, activity] = await Promise.all([loadWorkspace(config), entries.activity()]);
    const { documents, assets } = workspace;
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
      return message(c, 404, "文档不存在", "项目未配置该文档路径", {
        href: "/docs",
        label: "返回文档列表",
      });
    const modeParam = c.req.query("mode");
    if (modeParam !== undefined && modeParam !== "rendered" && modeParam !== "diff") {
      return message(c, 404, "视图参数无效", "不支持的文档视图模式", {
        href: docHref(doc.path),
        label: "查看文档",
      });
    }
    const effectiveRevId = revParam ?? doc.addedInRevision;
    const activeRevConfig = effectiveRevId
      ? config.revisions.find((rev) => rev.id === effectiveRevId)
      : undefined;
    if (effectiveRevId && !activeRevConfig) {
      return message(c, 404, "修订版本不存在", `项目未配置修订版本「${effectiveRevId}」`, {
        href: docHref(doc.path),
        label: "查看基线版本",
      });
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
    const lineCount = displaySource.split("\n").length;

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
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const navSourceDocs = documents.filter((other) => !reviewPaths.has(other.path));
    const navReviewDocs = documents.filter((other) => reviewPaths.has(other.path));
    const renderDocNavLink = (other: (typeof documents)[number]) => {
      const hasChangedRev = Boolean(other.revisions?.some((rev) => rev.changed));
      return html`<a
        class="group-nav__link"
        href="${other.addedInRevision ? docHref(other.path, undefined, undefined, other.addedInRevision) : docHref(other.path)}"
        title="${other.path}"
        ${other.path === doc.path ? html`aria-current="true"` : ""}
        ><span class="group-nav__text">${documentLabel(workspace, other.path)}</span
        >${hasChangedRev ? html`<span class="rev-dot" aria-hidden="true"></span>` : ""}</a
      >`;
    };
    const renderAssetNavLink = (asset: (typeof assets)[number]) => {
      const name = basename(asset.path);
      const href = asset.inline ? assetHref(asset.path) : assetHref(asset.path, { download: true });
      return html`<a
        class="group-nav__link group-nav__link--asset"
        href="${href}"
        title="${asset.path}"
        ${asset.inline ? html`target="_blank" rel="noopener noreferrer"` : ""}
        ${asset.kind === "image" ? html`data-image-viewer data-image-title="${name}"` : ""}
        ><span class="group-nav__text">${name}</span
        ><span class="group-nav__badge">${asset.inline ? "打开" : "下载"}</span></a
      >`;
    };
    const docNavLinks = html`${
      navSourceDocs.length > 0 && navReviewDocs.length > 0
        ? html`<div class="group-nav__section">源文档</div>
            ${navSourceDocs.map(renderDocNavLink)}
            <div class="group-nav__section">审核文档</div>
            ${navReviewDocs.map(renderDocNavLink)}`
        : documents.map(renderDocNavLink)
    }${
      assets.length > 0
        ? html`<div class="group-nav__section">文件资源</div>
            ${assets.map(renderAssetNavLink)}`
        : ""
    }`;

    const docReviewItems = isReviewDoc
      ? workspace.review.items.filter((item) => item.group.source === doc.path)
      : [];
    const docReviewItemMetas: DocReviewItemMeta[] = docReviewItems.map((item) => {
      const state = itemState(item, activity.get(item.id));
      return {
        id: item.id,
        line: item.line,
        endLine: item.endLine,
        defaultDocument: item.defaultDocument ?? item.group.defaultDocument,
        status: state.status,
        statusLabel: STATUS_LABELS[state.status],
        awaitingReply: state.awaitingReply,
        applied: state.applied,
      };
    });
    const clarifiedCount = docReviewItemMetas.filter((item) => item.status === "clarified").length;
    const defaultDocumentForLine = (line: number): string | undefined => {
      const matched = docReviewItems.find((item) => line >= item.line && line <= item.endLine);
      return matched ? (matched.defaultDocument ?? matched.group.defaultDocument) : undefined;
    };

    const headings: DocHeading[] = [];
    const renderedDocHtml =
      mode === "rendered"
        ? isReviewDoc
          ? reviewDocumentMd.render(displaySource, {
              highlight,
              headings,
              currentDocument: activeDocPath,
              assets,
              resolveAsset: workspace.resolveAsset,
              resolve: docResolver(workspace),
              defaultDocumentForLine,
              compactDocumentForLine: defaultDocumentForLine,
              reviewItems: docReviewItemMetas,
              knownItemIds: new Set(workspace.review.items.map((item) => item.id)),
            })
          : documentMd.render(displaySource, {
              highlight,
              headings,
              currentDocument: activeDocPath,
              assets,
              resolveAsset: workspace.resolveAsset,
            })
        : "";
    const relatedItems =
      !isReviewDoc && mode === "rendered"
        ? findRelatedReviewItems(workspace, doc.path, activeDocPath, activity)
        : [];
    const h1Count = headings.filter((heading) => heading.level === 1).length;
    const subHeadingCount = headings.filter((heading) => heading.level > 1).length;
    const tocHeadings =
      h1Count === 1 && subHeadingCount >= 2
        ? headings.filter((heading) => heading.level > 1)
        : headings;
    const showToc = mode === "rendered" && tocHeadings.length >= 2;
    const minTocLevel =
      tocHeadings.length > 0 ? Math.min(...tocHeadings.map((heading) => heading.level)) : 1;
    const tocListHtml = html`<ol class="doc-toc__list">
      ${tocHeadings.map((heading) => {
        const depth = Math.min(2, Math.max(0, heading.level - minTocLevel));
        return html`<li
          class="doc-toc__item doc-toc__item--l${heading.level} doc-toc__item--d${depth}"
        >
          <a class="doc-toc__link" href="#${heading.id}">${heading.text}</a>
        </li>`;
      })}
    </ol>`;

    return c.html(
      page(
        c,
        activeRevConfig ? `${doc.title}（${activeRevConfig.label}）` : doc.title,
        "docs",
        html`<div class="doc-shell">
          <aside class="doc-sidebar">
            <nav class="group-nav" aria-label="项目文档">${docNavLinks}</nav>
          </aside>
          <div class="doc-main">
            <div class="detail-strip doc-topbar">
              <div class="doc-topbar__inner">
                <div class="doc-topbar__left">
                  <div class="mobile-doc-drawer">
                    <ui-drawer side="left">
                      <ui-drawer-trigger>
                        <button type="button" data-size="sm" data-variant="ghost">文档列表</button>
                      </ui-drawer-trigger>
                      <ui-drawer-backdrop hidden></ui-drawer-backdrop>
                      <ui-drawer-content hidden>
                        <div class="drawer-head">
                          <ui-drawer-title>项目文档</ui-drawer-title>
                          <ui-drawer-close>
                            <button type="button" data-variant="ghost" data-size="sm">关闭</button>
                          </ui-drawer-close>
                        </div>
                        <nav class="drawer-scroll" aria-label="项目文档">${docNavLinks}</nav>
                      </ui-drawer-content>
                    </ui-drawer>
                  </div>
                  <nav class="breadcrumbs" aria-label="面包屑导航">
                    <span class="breadcrumbs__item"
                      ><a class="breadcrumbs__link" href="/docs">项目文档</a></span
                    >
                    <span class="breadcrumbs__separator" aria-hidden="true">/</span>
                    <span class="breadcrumbs__item">${documentLabel(workspace, doc.path)}</span>
                  </nav>
                  <span class="doc-kind-tag">${isReviewDoc ? "审核文档" : "源文档"}</span>
                  <span class="doc-topbar__path mono" title="${activeDocPath}"
                    >${activeDocPath}</span
                  >
                  <span class="doc-topbar__meta mono">${lineCount} 行</span>
                </div>
                <div class="doc-toolbar">
                  ${
                    isReviewDoc && docReviewItems.length > 0
                      ? html`<a class="doc-topbar__stat" href="/?status=all"
                          >共 ${docReviewItems.length} 条 · 已澄清
                          ${clarifiedCount}/${docReviewItems.length}</a
                        >`
                      : ""
                  }
                  ${
                    !isReviewDoc && relatedItems.length > 0
                      ? html`<a class="doc-topbar__stat" href="#doc-related-items"
                          >关联审核条目 ${relatedItems.length}</a
                        >`
                      : ""
                  }
                  ${
                    showRevSwitcher
                      ? html`<nav class="rev-switcher" aria-label="文档版本">
                            ${
                              doc.addedInRevision
                                ? ""
                                : html`<a
                                    class="rev-switcher__link"
                                    href="${revTabHref(undefined)}"
                                    ${!activeRevConfig ? html`aria-current="true"` : ""}
                                    >基线</a
                                  >`
                            }
                            ${config.revisions.map((revCfg, idx) => {
                              if (addedIdx > idx) return "";
                              const revEntry = revs.find((rev) => rev.id === revCfg.id);
                              const isThisRev = activeRevConfig?.id === revCfg.id;
                              return html`<a
                                class="rev-switcher__link"
                                href="${revTabHref(revCfg.id, "rendered")}"
                                ${isThisRev ? html`aria-current="true"` : ""}
                                >${revCfg.label}${revEntry?.changed ? html`<span class="rev-dot" aria-hidden="true"></span>` : ""}</a
                              >`;
                            })}
                          </nav>
                          ${
                            activeRev
                              ? html`<nav
                                  class="rev-switcher rev-switcher--mode"
                                  aria-label="视图模式"
                                >
                                  <a
                                    class="rev-switcher__link"
                                    href="${revTabHref(activeRev.id, "rendered")}"
                                    ${mode === "rendered" ? html`aria-current="true"` : ""}
                                    >完整正文</a
                                  >
                                  <a
                                    class="rev-switcher__link"
                                    href="${revTabHref(activeRev.id, "diff")}"
                                    ${mode === "diff" ? html`aria-current="true"` : ""}
                                    >变更对比</a
                                  >
                                </nav>`
                              : ""
                          }`
                      : ""
                  }
                  ${
                    showToc
                      ? html`<div class="mobile-toc-drawer">
                          <ui-drawer side="right" data-doc-toc-drawer>
                            <ui-drawer-trigger>
                              <button type="button" data-size="sm" data-variant="ghost">
                                本页目录
                              </button>
                            </ui-drawer-trigger>
                            <ui-drawer-backdrop hidden></ui-drawer-backdrop>
                            <ui-drawer-content hidden>
                              <div class="drawer-head">
                                <ui-drawer-title>本页目录</ui-drawer-title>
                                <ui-drawer-close>
                                  <button type="button" data-variant="ghost" data-size="sm">
                                    关闭
                                  </button>
                                </ui-drawer-close>
                              </div>
                              <nav class="drawer-scroll doc-toc__drawer-nav" aria-label="本页目录">
                                ${tocListHtml}
                              </nav>
                            </ui-drawer-content>
                          </ui-drawer>
                        </div>`
                      : ""
                  }
                </div>
              </div>
            </div>
            <div
              class="doc-workspace${showToc ? " docs-layout--with-toc" : ""}${mode === "diff" ? " doc-workspace--diff" : ""}"
            >
              <div class="doc-canvas">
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
                    ? html`<div class="diff-summary">
                          <span class="diff-summary__label">
                            ${
                              activeRev.baseId
                                ? `版本对比：${revs.find((r) => r.id === activeRev.baseId)?.label ?? activeRev.baseId} → ${activeRevConfig?.label}`
                                : doc.addedInRevision === activeRev.id
                                  ? `${activeRevConfig?.label} 新增文档`
                                  : `版本对比：基线 → ${activeRevConfig?.label}`
                            }
                          </span>
                          <span class="diff-summary__stats">
                            <span class="diff-stat diff-stat--add">+${activeRev.stats.added}</span>
                            <span class="diff-stat diff-stat--del"
                              >-${activeRev.stats.removed}</span
                            >
                          </span>
                        </div>
                        ${raw(diffHtml)}`
                    : html`${
                          highlight
                            ? html`<div class="doc-callout">
                                ${alert(
                                  "accent",
                                  `已定位至第 ${highlight.start}${highlight.end > highlight.start ? `–${highlight.end}` : ""} 行`,
                                  lineCount > 30 || highlight.start > 20
                                    ? html`<a href="#hl">跳转至高亮行</a>`
                                    : undefined,
                                )}
                              </div>`
                            : ""
                        }
                        <article class="prose doc">${raw(renderedDocHtml)}</article>
                        ${
                          relatedItems.length > 0
                            ? html`<section id="doc-related-items" class="doc-related">
                                <div class="section-head">
                                  <h2 class="section-title">
                                    关联审核条目（${relatedItems.length}）
                                  </h2>
                                </div>
                                <div class="doc-related__list">
                                  ${relatedItems.map(({ item, state, ranges }) => {
                                    const href = `/items/${encodeURIComponent(item.id)}`;
                                    return html`<div class="doc-related__row">
                                      <a class="tag tag--id" href="${href}">${item.id}</a>
                                      <a class="doc-related__title" href="${href}">${item.title}</a>
                                      <div class="doc-related__meta">
                                        ${ranges.map((range) => {
                                          const label =
                                            range.end > range.start
                                              ? `:${range.start}–${range.end}`
                                              : `:${range.start}`;
                                          return html`<a
                                            class="ref"
                                            href="${docHref(doc.path, range.start, range.end, activeRevConfig?.id)}"
                                            title="定位至第 ${range.start}${range.end > range.start ? `–${range.end}` : ""} 行"
                                            >${label}</a
                                          >`;
                                        })}
                                        ${statusChip(state.status)}
                                        ${state.awaitingReply ? awaitingChip() : ""}
                                        ${state.applied ? appliedChip() : ""}
                                      </div>
                                    </div>`;
                                  })}
                                </div>
                              </section>`
                            : ""
                        }`
                }
              </div>
              ${
                showToc
                  ? html`<aside class="doc-toc" aria-label="本页目录">
                      <div class="doc-toc__title">本页目录</div>
                      ${tocListHtml}
                    </aside>`
                  : ""
              }
            </div>
          </div>
        </div>`,
        { pageKind: "doc" },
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
