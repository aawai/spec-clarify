import type { ItemState, ItemStatus } from "./clarification.js";
import type { ReviewItem } from "./review/model.js";
import type { Entry, ItemActivity } from "./store/entries.js";

export type FilterStatus = ItemStatus | "awaiting" | "pending" | "all";
export type AppliedFilter = "applied" | "unapplied";
export type SortOrder = "default" | "severity" | "activity" | "comments" | "document";

export const SORT_ORDERS: readonly SortOrder[] = [
  "default",
  "severity",
  "activity",
  "comments",
  "document",
];

export const SORT_LABELS: Record<SortOrder, string> = {
  default: "默认排序",
  severity: "严重度优先",
  activity: "最近活动",
  comments: "评论最多",
  document: "文档原序",
};

export interface ItemSearchContext {
  /** All non-retracted entry bodies and author names for full-text matching. */
  entryTexts: string[];
  /** Number of active (non-retracted) comments on this item. */
  commentCount: number;
}

export interface ItemQueryFilter {
  group?: string;
  status?: FilterStatus;
  applied?: AppliedFilter | boolean;
  severity?: string;
  assignee?: string;
  currentUsername?: string;
  q?: string;
}

export const NO_SEVERITY_FILTER = "none";

/**
 * Builds per-item search text and active comment counts from the project's entry log.
 * Retracted comments are excluded so hidden text never matches search queries or inflates counts.
 */
export function buildSearchContextMap(entries: readonly Entry[]): Map<string, ItemSearchContext> {
  const map = new Map<string, ItemSearchContext>();
  for (const entry of entries) {
    if (entry.retracted) continue;
    let ctx = map.get(entry.itemId);
    if (!ctx) {
      ctx = { entryTexts: [], commentCount: 0 };
      map.set(entry.itemId, ctx);
    }
    ctx.entryTexts.push(entry.body, entry.author.displayName, entry.author.username);
    if (entry.kind === "comment") ctx.commentCount++;
  }
  return map;
}

/**
 * Unified multi-keyword (space-separated AND) search shared by Web, MCP, and filtered Export.
 * Matches item ID, title, group titles, fields, body, latest clarification, and (when provided)
 * all active clarification/comment bodies and author names.
 */
export function matchesItemQuery(
  item: ReviewItem,
  activity: ItemActivity | undefined,
  q: string,
  searchContext?: ItemSearchContext,
): boolean {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const parts: string[] = [
    item.id,
    item.title,
    item.group.title,
    item.group.label,
    item.body ?? "",
    ...item.fields.map((field) => field.value),
  ];
  if (activity?.latestClarification) {
    parts.push(
      activity.latestClarification.body,
      activity.latestClarification.author.displayName,
      activity.latestClarification.author.username,
    );
  }
  if (searchContext) {
    parts.push(...searchContext.entryTexts);
  }
  const haystack = parts.join("\n").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function normalizeAppliedFilter(
  value: AppliedFilter | boolean | undefined,
): boolean | undefined {
  if (value === true || value === "applied") return true;
  if (value === false || value === "unapplied") return false;
  return undefined;
}

/** Unified filter predicate shared across Web triage, MCP `list_items`, and filtered Markdown export. */
export function matchesItemFilter(
  item: ReviewItem,
  state: ItemState,
  activity: ItemActivity | undefined,
  filter: ItemQueryFilter,
  searchContext?: ItemSearchContext,
): boolean {
  if (filter.group) {
    const g = filter.group.trim();
    if (item.group.key !== g && item.group.title !== g && item.group.label !== g) return false;
  }
  if (filter.status && filter.status !== "all") {
    if (filter.status === "pending") {
      if (state.status !== "open" && state.status !== "stale" && !state.awaitingReply) return false;
    } else if (filter.status === "awaiting") {
      if (!state.awaitingReply) return false;
    } else if (state.status !== filter.status) {
      return false;
    }
  }
  const applied = normalizeAppliedFilter(filter.applied);
  if (applied !== undefined && state.applied !== applied) return false;
  if (filter.severity) {
    if (filter.severity === NO_SEVERITY_FILTER) {
      if (item.severity) return false;
    } else if (item.severity !== filter.severity) {
      return false;
    }
  }
  if (filter.assignee) {
    const want = filter.assignee.trim();
    const assigned = activity?.latestAssignment?.assignee;
    if (want === "unassigned") {
      if (assigned) return false;
    } else if (want === "mine") {
      if (
        !assigned ||
        !filter.currentUsername ||
        assigned.username.toLowerCase() !== filter.currentUsername.toLowerCase()
      ) {
        return false;
      }
    } else if (!assigned || assigned.username.toLowerCase() !== want.toLowerCase()) {
      return false;
    }
  }
  if (filter.q && !matchesItemQuery(item, activity, filter.q, searchContext)) return false;
  return true;
}

export interface SortReviewItemsOptions {
  sort?: SortOrder;
  status?: FilterStatus;
  severities: readonly string[];
  activity: Map<string, ItemActivity>;
  searchContexts?: Map<string, ItemSearchContext>;
}

/**
 * Sorts review items deterministically according to the selected order while preserving original
 * review-document order as the final tie-breaker.
 */
export function sortReviewItems(
  items: readonly ReviewItem[],
  options: SortReviewItemsOptions,
): ReviewItem[] {
  const mode = options.sort ?? "default";
  const effective: SortOrder =
    mode === "default" ? (options.status === "pending" ? "severity" : "document") : mode;
  if (effective === "document") return [...items];

  const rankOf = (item: ReviewItem) => {
    const idx = item.severity ? options.severities.indexOf(item.severity) : -1;
    return idx < 0 ? options.severities.length : idx;
  };

  if (effective === "severity") {
    return [...items].sort((a, b) => rankOf(a) - rankOf(b));
  }
  if (effective === "activity") {
    return [...items].sort((a, b) => {
      const ta = options.activity.get(a.id)?.lastActivity ?? "";
      const tb = options.activity.get(b.id)?.lastActivity ?? "";
      if (ta === tb) return 0;
      if (!ta) return 1;
      if (!tb) return -1;
      return tb.localeCompare(ta);
    });
  }
  if (effective === "comments") {
    return [...items].sort((a, b) => {
      const ca = options.searchContexts?.get(a.id)?.commentCount ?? 0;
      const cb = options.searchContexts?.get(b.id)?.commentCount ?? 0;
      if (ca !== cb) return cb - ca;
      const ea = options.activity.get(a.id)?.entryCount ?? 0;
      const eb = options.activity.get(b.id)?.entryCount ?? 0;
      return eb - ea;
    });
  }
  return [...items];
}
