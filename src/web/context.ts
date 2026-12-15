import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { html, raw } from "hono/html";
import { z } from "zod";
import { generatePassword, hashPassword, MIN_PASSWORD_LENGTH } from "../auth.js";
import {
  itemState,
  STATUS_LABELS,
  STATUSES,
  type ItemState,
  type ItemStatus,
} from "../clarification.js";
import { WorkspaceCache, type ProjectConfig, type Workspace } from "../project.js";
import {
  matchesItemFilter,
  matchesItemQuery,
  SORT_LABELS,
  SORT_ORDERS,
  sortReviewItems,
  type AppliedFilter,
  type ItemSearchContext,
  type SortOrder,
} from "../query-filter.js";
import { type DocRef, type ExcerptStructure } from "../render/excerpt.js";
import { createDocumentRenderer, createReviewRenderer, type RefEnv } from "../render/markdown.js";
import type { ReviewGroup, ReviewItem } from "../review/model.js";
import type { Entry, EntryStore, ItemActivity } from "../store/entries.js";
import type { TokenStore } from "../store/tokens.js";
import { canClarify, ROLES, type Role, type User, type UserStore } from "../store/users.js";
import { WebhookDispatcher } from "../webhook.js";
import { parseTrustedOrigins, RateLimiter } from "./security.js";
import {
  emptyState,
  layout,
  parseColorScheme,
  severityChip,
  THEME_COOKIE,
  type Html,
  type NavSection,
} from "./view.js";

export interface AppOptions {
  config: ProjectConfig;
  entries: EntryStore;
  users: UserStore;
  /** Personal access token store; enables PAT management on `/account` & `/admin/tokens` and PAT auth on `/mcp`. */
  tokens?: TokenStore;
  /** Mark the session cookie `Secure`; enable when the site is served over HTTPS. */
  secureCookies?: boolean;
  /** Additional external Origins allowed to pass CSRF checks (e.g. behind HTTPS reverse proxy). */
  trustedOrigins?: string[];
  /** Trust reverse-proxy headers (`X-Forwarded-Proto` / `X-Forwarded-Host` / `X-Forwarded-For`). */
  trustProxy?: boolean;
  /** Enable legacy read-only Streamable HTTP `/mcp` compatibility mode via `Authorization: Bearer`. */
  mcpToken?: string;
  /** @deprecated Legacy static `--mcp-token` is read-only; use user-bound PATs for MCP writes. */
  mcpWrite?: boolean;
  /** Enable internal dev-only SSE live-reload endpoint (`/__dev/events`); off by default. */
  devReload?: boolean;
}

export interface Session {
  user: User;
  /** Hash of the session token, to end exactly this session. */
  hash: string;
}

/** `session` is set by the sign-in guard; routes registered before it run without one. */
export type Env = { Variables: { session?: Session } };

export function normalizeWeakEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
}

export function matchesIfNoneMatch(header: string, etag: string): boolean {
  const target = normalizeWeakEtag(etag);
  return header.split(",").some((part) => {
    const candidate = part.trim();
    return candidate === "*" || normalizeWeakEtag(candidate) === target;
  });
}

export function parseByteRange(
  header: string,
  size: number,
): { ok: true; start: number; end: number } | { ok: false } {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { ok: false };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { ok: false };
  if (size <= 0) return { ok: false };
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { ok: false };
    const start = Math.max(0, size - suffix);
    return { ok: true, start, end: size - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { ok: false };
  if (!rawEnd) return { ok: true, start, end: size - 1 };
  const end = Math.min(Number(rawEnd), size - 1);
  if (!Number.isSafeInteger(end) || end < start) return { ok: false };
  return { ok: true, start, end };
}

export function session(c: Context<Env>): Session {
  const current = c.get("session");
  if (!current) throw new Error(`${c.req.path} is served without a signed-in user`);
  return current;
}

export const SESSION_COOKIE = "spec_clarify_session";
export const NO_SEVERITY = "none";
export const ALL_SEVERITY = "__all__";
export const MAX_LOGIN_FAILURES = 5;
export const MAX_IP_LOGIN_FAILURES = 25;
export const MAX_MCP_AUTH_FAILURES = 20;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
export const MAX_MCP_BODY_BYTES = 1024 * 1024;
export const PAGE_SIZE = 50;

export type ListStatus = ItemStatus | "awaiting" | "pending" | "all";
export const LIST_STATUS_LABELS: Record<ListStatus, string> = {
  ...STATUS_LABELS,
  awaiting: "待回复",
  pending: "待处理",
  all: "全部",
};
export const LIST_STATUSES: ListStatus[] = ["pending", "all", ...STATUSES, "awaiting"];

export { SORT_LABELS, SORT_ORDERS, type AppliedFilter, type SortOrder };
export const MAX_RECEIPTS = 200;

export const ListQuery = z.object({
  group: z.string().optional(),
  status: z
    .enum(LIST_STATUSES as [ListStatus, ...ListStatus[]])
    .optional()
    .catch(undefined),
  applied: z.enum(["applied", "unapplied"]).optional().catch(undefined),
  severity: z.string().optional(),
  assignee: z.string().trim().optional(),
  involvement: z.enum(["mentioned", "participated"]).optional().catch(undefined),
  sort: z
    .enum(SORT_ORDERS as [SortOrder, ...SortOrder[]])
    .optional()
    .catch(undefined),
  q: z.string().trim().optional(),
  page: z.string().optional(),
});
export type ListFilter = Omit<z.infer<typeof ListQuery>, "page"> & { page?: number };
const FILTER_KEYS = [
  "group",
  "status",
  "applied",
  "severity",
  "assignee",
  "involvement",
  "sort",
  "q",
] as const;

export const STATUS_DESCRIPTIONS: Record<ListStatus, string> = {
  pending: "未澄清、需复核及待回复条目",
  all: "按文档顺序展示全部条目",
  open: "尚未澄清",
  stale: "澄清后条目内容已变更，需复核",
  awaiting: "有待回复的新评论",
  clarified: "已按当前内容澄清",
};

const Body = z.preprocess(
  (value) => (typeof value === "string" ? value.replace(/\r\n/g, "\n") : value),
  z.string().trim().min(1, "内容不能为空").max(5000, "内容不得超过 5000 字"),
);

export const EntryForm = z.object({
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
  needsReply: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z
      .enum(["0", "1", "true", "false", "on"], { error: "追问标记无效，请刷新后重试" })
      .transform((value) => value === "1" || value === "true" || value === "on")
      .optional(),
  ),
  needsReplyPresent: z.literal("1").optional(),
});

export const ReconfirmForm = z.object({
  keepPrevious: z.literal("1"),
  digest: z
    .string({ error: "缺少条目版本摘要，请刷新后重试" })
    .min(1, "缺少条目版本摘要，请刷新后重试"),
  base: z.coerce
    .number({ error: "基准澄清版本无效，请刷新后重试" })
    .int("基准澄清版本无效，请刷新后重试")
    .min(1, "基准澄清版本无效，请刷新后重试"),
  after: z.literal("next", { error: "提交参数无效，请刷新后重试" }).optional(),
});

export const DiscussionAckForm = z.object({
  afterEntryId: z.coerce
    .number({ error: "追问编号无效，请刷新后重试" })
    .int("追问编号无效，请刷新后重试")
    .min(1, "追问编号无效，请刷新后重试"),
  note: z.string().trim().max(500, "说明不得超过 500 字").optional(),
});

export const BatchResolveForm = z.object({
  action: z.enum(["applied", "reopened"]).default("applied"),
  note: z.string().trim().max(1000, "说明不得超过 1000 字").optional(),
});

export const PreviewForm = z.object({
  body: z.preprocess(
    (value) => (typeof value === "string" ? value.replace(/\r\n/g, "\n") : value),
    z.string().max(5000, "内容不得超过 5000 字"),
  ),
});

export const ResolutionForm = z.object({
  clarificationId: z.coerce
    .number({ error: "澄清版本无效，请刷新后重试" })
    .int("澄清版本无效，请刷新后重试")
    .min(1, "澄清版本无效，请刷新后重试"),
  action: z.enum(["applied", "reopened"], { error: "操作类型无效" }),
  note: z.string().trim().max(1000, "说明不得超过 1000 字").optional(),
});

export const LoginForm = z.object({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(200),
});

export const PasswordForm = z
  .object({
    current: z.string().min(1, "请输入当前密码"),
    password: z
      .string()
      .min(MIN_PASSWORD_LENGTH, `新密码至少 ${MIN_PASSWORD_LENGTH} 位`)
      .max(200, "新密码不得超过 200 位"),
    confirm: z.string(),
  })
  .refine((form) => form.password === form.confirm, "两次输入的新密码不一致");

export const ProfileForm = z.object({
  displayName: z.string().trim().min(1, "显示名称不能为空").max(60, "显示名称不得超过 60 字"),
});

export const CreateTokenForm = z.object({
  name: z.string().trim().min(1, "令牌名称不能为空").max(80, "令牌名称不得超过 80 字"),
  expiresDays: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z.coerce
      .number({ error: "有效期天数须为正整数" })
      .int("有效期天数须为正整数")
      .min(1, "有效期至少 1 天")
      .max(3650, "有效期不得超过 3650 天")
      .optional(),
  ),
});

export const AdminCreateUserForm = z.object({
  username: z.string().trim().min(2, "用户名至少 2 位").max(64, "用户名不得超过 64 位"),
  displayName: z.string().trim().min(1, "显示名称不能为空").max(60, "显示名称不得超过 60 字"),
  role: z.enum(ROLES as unknown as [Role, ...Role[]], { error: "无效的角色" }),
});

export const AdminUpdateUserForm = z.object({
  displayName: z.string().trim().min(1, "显示名称不能为空").max(60, "显示名称不得超过 60 字"),
  role: z.enum(ROLES as unknown as [Role, ...Role[]], { error: "无效的角色" }),
});

export const AssignForm = z.object({
  assigneeId: z.preprocess(
    (value) => (value === "" || value === undefined || value === "none" ? null : value),
    z.union([
      z.null(),
      z.coerce.number({ error: "负责人参数无效" }).int("负责人参数无效").min(1, "负责人参数无效"),
    ]),
  ),
});

/** Produces a concise browser/platform label from a raw User-Agent header. */
export function summarizeUserAgent(ua: string): string {
  const trimmed = ua.trim();
  if (!trimmed) return "未知设备";
  const browser = /Edg\//.test(trimmed)
    ? "Edge"
    : /Chrome\//.test(trimmed)
      ? "Chrome"
      : /Firefox\//.test(trimmed)
        ? "Firefox"
        : /Safari\//.test(trimmed)
          ? "Safari"
          : /curl\//i.test(trimmed)
            ? "curl"
            : trimmed.slice(0, 32);
  const os = /Mac OS X|Macintosh/.test(trimmed)
    ? "macOS"
    : /Windows/.test(trimmed)
      ? "Windows"
      : /Android/.test(trimmed)
        ? "Android"
        : /iPhone|iPad/.test(trimmed)
          ? "iOS"
          : /Linux/.test(trimmed)
            ? "Linux"
            : "";
  return os ? `${browser} · ${os}` : browser;
}

export interface FormState {
  kind: "clarification" | "comment" | "resolution" | "retract" | "ack" | "batch";
  error: string;
  body: string;
  conflictLatest?: Entry;
  anchor?: { path: string; line: number };
  replyTo?: number;
  needsReply?: boolean;
}

export interface Receipt {
  token: string;
  sessionHash: string;
  target: string;
  previous: string;
  entryId: number;
  wrapped?: boolean;
  expires: number;
}

export interface BatchReceipt {
  token: string;
  sessionHash: string;
  action: "applied" | "reopened" | "assigned" | "unassigned";
  assigneeLabel?: string;
  succeeded: string[];
  failed: Array<{ id: string; reason: string }>;
  expires: number;
}

export interface RelatedRange {
  start: number;
  end: number;
  revId?: string;
}

export function defaultStatus(user: User): ListStatus {
  return canClarify(user.role) ? "pending" : "all";
}

function parsePage(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export function parseFilter(c: Context<Env>): ListFilter {
  const parsed = ListQuery.safeParse(c.req.query());
  const filter = parsed.success ? parsed.data : {};
  const severity =
    filter.severity && filter.severity !== ALL_SEVERITY ? filter.severity : undefined;
  const rawAssignee = filter.assignee?.trim();
  const assignee = rawAssignee && rawAssignee !== ALL_SEVERITY ? rawAssignee : undefined;
  const sort = filter.sort && filter.sort !== "default" ? filter.sort : undefined;
  return {
    group: filter.group,
    status: filter.status ?? defaultStatus(session(c).user),
    applied: filter.applied,
    severity,
    assignee,
    involvement: filter.involvement,
    sort,
    q: filter.q,
    page: parsePage(filter.page),
  };
}

export function filterSearch(filter: ListFilter, overrides: Partial<ListFilter> = {}): string {
  const merged: ListFilter = { ...filter, ...overrides };
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = merged[key];
    if (value && !(key === "sort" && value === "default")) params.set(key, value);
  }
  if (merged.page && merged.page > 1) params.set("page", String(merged.page));
  const search = params.toString();
  return search ? `?${search}` : "";
}

export function pageNumbers(current: number, total: number): (number | "ellipsis")[] {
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

export function hasActiveFilter(filter: ListFilter, user: User): boolean {
  return Boolean(
    filter.group ||
    filter.applied ||
    filter.severity ||
    filter.assignee ||
    filter.involvement ||
    (filter.sort && filter.sort !== "default") ||
    filter.q ||
    (filter.status && filter.status !== defaultStatus(user) && filter.status !== "all"),
  );
}

export function matchesQuery(
  item: ReviewItem,
  q: string,
  activity?: ItemActivity,
  searchContext?: ItemSearchContext,
): boolean {
  return matchesItemQuery(item, activity, q, searchContext);
}

export function matchesFilter(
  item: ReviewItem,
  state: ItemState,
  filter: ListFilter,
  activity?: ItemActivity,
  searchContext?: ItemSearchContext,
  currentUsername?: string,
): boolean {
  return matchesItemFilter(item, state, activity, { ...filter, currentUsername }, searchContext);
}

export function orderedItems(items: ReviewItem[], severities: string[]): ReviewItem[] {
  return sortReviewItems(items, {
    sort: "severity",
    severities,
    activity: new Map(),
  });
}

export function nextInFilter(
  items: ReviewItem[],
  index: number,
  filter: ListFilter,
  activity: Map<string, ItemActivity>,
  searchContexts?: Map<string, ItemSearchContext>,
  currentUsername?: string,
): { item: ReviewItem; wrapped: boolean } | undefined {
  const matches = (candidate: ReviewItem) =>
    matchesFilter(
      candidate,
      itemState(candidate, activity.get(candidate.id)),
      filter,
      activity.get(candidate.id),
      searchContexts?.get(candidate.id),
      currentUsername,
    );
  const after = items.slice(index + 1).find(matches);
  if (after) return { item: after, wrapped: false };
  const before = items.slice(0, Math.max(0, index)).find(matches);
  if (before) return { item: before, wrapped: true };
  return undefined;
}

export function groupSections(groups: ReviewGroup[]): { title: string; groups: ReviewGroup[] }[] {
  const sections: { title: string; groups: ReviewGroup[] }[] = [];
  for (const group of groups) {
    const section = sections.find((candidate) => candidate.title === group.section);
    if (section) section.groups.push(group);
    else sections.push({ title: group.section, groups: [group] });
  }
  return sections;
}

export function safeNext(next: string | undefined): string {
  return next && /^\/(?![/\\])/.test(next) ? next : "/";
}

export function text(form: Record<string, unknown>, key: string): string {
  const value = form[key];
  return typeof value === "string" ? value : "";
}

export function createAppServices(options: AppOptions) {
  const { config, entries, users, tokens } = options;
  const workspaceCache = new WorkspaceCache(config);
  const getWorkspace = () => workspaceCache.get();
  const reviewPathSet = new Set(config.reviews.map((review) => review.path));
  const configuredReviewTitles = new Set(
    config.reviews.filter((review) => Boolean(review.title)).map((review) => review.path),
  );
  const labelCacheByWorkspace = new WeakMap<Workspace, Map<string, string>>();
  const excerptCacheByWorkspace = new WeakMap<Workspace, Map<string, ExcerptStructure>>();
  const relatedIndexByWorkspace = new WeakMap<
    Workspace,
    Map<string, Array<{ item: ReviewItem; ranges: RelatedRange[] }>>
  >();

  const reviewMd = createReviewRenderer({ splitInlineLists: true });
  const entryMd = createReviewRenderer({ breaks: true, linkMentions: true });
  const documentMd = createDocumentRenderer({ trustHtml: config.trustDocumentHtml });
  const reviewDocumentMd = createDocumentRenderer({ trustHtml: false, linkRefs: true });
  const trustProxy = options.trustProxy ?? false;
  const trustedOrigins = parseTrustedOrigins(options.trustedOrigins);

  const loginUserLimiter = new RateLimiter({
    maxAttempts: MAX_LOGIN_FAILURES,
    windowMs: LOGIN_LOCK_MS,
    lockMs: LOGIN_LOCK_MS,
  });
  const loginIpLimiter = new RateLimiter({
    maxAttempts: MAX_IP_LOGIN_FAILURES,
    windowMs: LOGIN_LOCK_MS,
    lockMs: LOGIN_LOCK_MS,
  });
  const passwordLimiter = new RateLimiter({
    maxAttempts: MAX_LOGIN_FAILURES,
    windowMs: LOGIN_LOCK_MS,
    lockMs: LOGIN_LOCK_MS,
  });
  const mcpAuthLimiter = new RateLimiter({
    maxAttempts: MAX_MCP_AUTH_FAILURES,
    windowMs: LOGIN_LOCK_MS,
    lockMs: LOGIN_LOCK_MS,
  });
  const receipts = new Map<string, Receipt>();
  const batchReceipts = new Map<string, BatchReceipt>();
  const dummyHash = hashPassword(generatePassword());
  const devReloadId = options.devReload ? randomUUID() : undefined;
  const webhooks = new WebhookDispatcher(config.title, config.webhooks ?? []);

  function getExcerptCache(workspace: Workspace): Map<string, ExcerptStructure> {
    let cache = excerptCacheByWorkspace.get(workspace);
    if (!cache) {
      cache = new Map();
      excerptCacheByWorkspace.set(workspace, cache);
    }
    return cache;
  }

  function documentLabel(workspace: Workspace, name: string): string {
    let cache = labelCacheByWorkspace.get(workspace);
    if (!cache) {
      cache = new Map();
      labelCacheByWorkspace.set(workspace, cache);
    }
    const hit = cache.get(name);
    if (hit !== undefined) return hit;

    const doc = workspace.resolve(name);
    if (!doc) return name;
    const pathHit = cache.get(doc.path);
    if (pathHit !== undefined) {
      cache.set(name, pathHit);
      return pathHit;
    }

    const filename = doc.path.split("/").at(-1);
    const isReview = reviewPathSet.has(doc.path);
    const configured = configuredReviewTitles.has(doc.path);
    const titleMode = config.documentTitle ?? "filename";
    let computed: string;
    if (
      titleMode === "heading" &&
      !configured &&
      doc.title === filename &&
      !/^# (.+)$/m.test(doc.source)
    ) {
      computed = doc.path;
    } else if (doc.revision) {
      const dupes = workspace.documents.filter(
        (other) =>
          !reviewPathSet.has(other.path) &&
          other.path !== doc.revision!.basePath &&
          other.title === doc.title,
      );
      computed =
        dupes.length > 0 ? `${doc.title}（${doc.path}）` : `${doc.title}（${doc.revision.label}）`;
    } else {
      const sameTitleCount = workspace.documents.filter((other) => {
        if (other.title !== doc.title) return false;
        return isReview ? true : !reviewPathSet.has(other.path);
      }).length;
      computed = sameTitleCount > 1 ? `${doc.title}（${doc.path}）` : doc.title;
    }
    cache.set(doc.path, computed);
    cache.set(name, computed);
    return computed;
  }

  function groupLabel(workspace: Workspace, rawText: string, group: ReviewGroup): string {
    const name = group.defaultDocument;
    if (!name) return rawText;
    return rawText
      .split(" · ")
      .map((part) => (part === name ? documentLabel(workspace, name) : part))
      .join(" · ");
  }

  const page = (
    c: Context<Env>,
    pageTitle: string,
    active: NavSection | undefined,
    body: Html,
    opts?: { hideHeader?: boolean; pageKind?: string },
  ) =>
    layout(
      {
        siteTitle: config.title,
        pageTitle,
        active,
        user: c.get("session")?.user,
        hideHeader: opts?.hideHeader,
        pageKind: opts?.pageKind,
        colorScheme: parseColorScheme(getCookie(c, THEME_COOKIE)),
        devReloadId: devReloadId && c.get("session")?.user ? devReloadId : undefined,
      },
      body,
    );

  const message = (
    c: Context<Env>,
    httpStatus: 403 | 404 | 503,
    heading: string,
    detail: string,
    action?: { href: string; label: string },
    hint?: string,
  ) =>
    c.html(
      page(
        c,
        heading,
        undefined,
        html`<div class="page-sheet">
          <div class="sheet-head"><h1>${heading}</h1></div>
          ${emptyState(detail, action, hint)}
        </div>`,
      ),
      httpStatus,
    );

  const inline = (value: string, env: RefEnv) => raw(reviewMd.renderInline(value, env));
  const plain = (value: string) => inline(value, { resolve: () => undefined });

  const compactDocumentFor = (workspace: Workspace, item: ReviewItem): string | undefined => {
    const defaultDocument = item.defaultDocument ?? item.group.defaultDocument;
    if (defaultDocument) return defaultDocument;
    const sourceDocs = workspace.documents.filter((doc) => !reviewPathSet.has(doc.path));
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

  const getRelatedReviewIndex = (
    workspace: Workspace,
  ): Map<string, Array<{ item: ReviewItem; ranges: RelatedRange[] }>> => {
    const cached = relatedIndexByWorkspace.get(workspace);
    if (cached) return cached;

    const index = new Map<string, Array<{ item: ReviewItem; ranges: RelatedRange[] }>>();
    const pushItemForDoc = (canonicalPath: string, item: ReviewItem, ranges: RelatedRange[]) => {
      const bucket = index.get(canonicalPath);
      if (bucket) bucket.push({ item, ranges });
      else index.set(canonicalPath, [{ item, ranges }]);
    };

    const resolveRefDoc = (name: string) => {
      const doc = workspace.resolve(name);
      if (!doc) return undefined;
      return {
        path: doc.path,
        lineCount: doc.lineCount,
        revision: doc.revision
          ? { id: doc.revision.id, basePath: doc.revision.basePath }
          : undefined,
      };
    };

    for (const item of workspace.review.items) {
      const refs: DocRef[] = [];
      const defaultDocument = item.defaultDocument ?? item.group.defaultDocument;
      const env: RefEnv = { defaultDocument, resolve: resolveRefDoc, refs };
      for (const field of item.fields) reviewMd.renderInline(field.value, env);
      if (item.body) reviewMd.render(item.body, env);

      const rangesByDoc = new Map<string, Map<string, RelatedRange>>();
      const addRange = (targetPath: string, start: number, end: number, revId?: string) => {
        let map = rangesByDoc.get(targetPath);
        if (!map) {
          map = new Map();
          rangesByDoc.set(targetPath, map);
        }
        map.set(`${revId ?? ""}:${start}-${end}`, { start, end, revId });
      };
      for (const ref of refs) {
        const resolved = workspace.resolve(ref.path);
        const revId = resolved?.revision?.id;
        const canonical = resolved?.revision?.basePath ?? resolved?.path ?? ref.path;
        addRange(canonical, ref.start, ref.end, revId);
        if (resolved?.revision && resolved.path !== canonical) {
          addRange(resolved.path, ref.start, ref.end, revId);
        }
      }
      const defaultDoc = defaultDocument ? workspace.resolve(defaultDocument) : undefined;
      if (defaultDoc) {
        const canonical = defaultDoc.revision?.basePath ?? defaultDoc.path;
        if (!rangesByDoc.has(canonical)) rangesByDoc.set(canonical, new Map());
      }

      for (const [docKey, rangeMap] of rangesByDoc) {
        const ranges = [...rangeMap.values()].sort((a, b) => a.start - b.start || a.end - b.end);
        pushItemForDoc(docKey, item, ranges);
      }
    }

    relatedIndexByWorkspace.set(workspace, index);
    return index;
  };

  const findRelatedReviewItems = (
    workspace: Workspace,
    docPath: string,
    activeDocPath: string,
    activity: Map<string, ItemActivity>,
  ): Array<{ item: ReviewItem; state: ItemState; ranges: RelatedRange[] }> => {
    const index = getRelatedReviewIndex(workspace);
    const merged = new Map<string, { item: ReviewItem; ranges: Map<string, RelatedRange> }>();
    const keys = activeDocPath === docPath ? [docPath] : [docPath, activeDocPath];
    for (const key of keys) {
      for (const entry of index.get(key) ?? []) {
        let existing = merged.get(entry.item.id);
        if (!existing) {
          existing = { item: entry.item, ranges: new Map() };
          merged.set(entry.item.id, existing);
        }
        for (const r of entry.ranges) {
          existing.ranges.set(`${r.revId ?? ""}:${r.start}-${r.end}`, r);
        }
      }
    }
    return [...merged.values()].map(({ item, ranges }) => ({
      item,
      state: itemState(item, activity.get(item.id)),
      ranges: [...ranges.values()].sort((a, b) => a.start - b.start || a.end - b.end),
    }));
  };

  const severity = (value: string) => severityChip(value, config.severities);

  return {
    options,
    config,
    entries,
    users,
    tokens,
    workspaceCache,
    getWorkspace,
    reviewPathSet,
    reviewMd,
    entryMd,
    documentMd,
    reviewDocumentMd,
    trustProxy,
    trustedOrigins,
    loginUserLimiter,
    loginIpLimiter,
    passwordLimiter,
    mcpAuthLimiter,
    receipts,
    batchReceipts,
    dummyHash,
    devReloadId,
    webhooks,
    getExcerptCache,
    documentLabel,
    groupLabel,
    page,
    message,
    inline,
    plain,
    compactDocumentFor,
    docResolver,
    refEnv,
    findRelatedReviewItems,
    severity,
  };
}

export type AppServices = ReturnType<typeof createAppServices>;
