import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { assetHref } from "../assets.js";
import { itemState, STATUS_LABELS, type ItemStatus } from "../clarification.js";
import {
  buildSearchContextMap,
  matchesItemFilter,
  sortReviewItems,
  type FilterStatus,
  type InvolvementFilter,
  type SortOrder,
} from "../query-filter.js";
import {
  loadWorkspace,
  searchWorkspaceDocuments,
  type ProjectConfig,
  type SourceDocument,
  type Workspace,
  type WorkspaceCache,
} from "../project.js";
import { diffStats, formatUnifiedDiff, type DiffStats } from "../render/diff.js";
import {
  buildExcerpts,
  extractAnchorContext,
  formatAnchoredComment,
  relocateAnchor,
  type DocRef,
  type Excerpt,
} from "../render/excerpt.js";
import { createReviewRenderer, type RefEnv } from "../render/markdown.js";
import { formatItemSnapshot, type ReviewField, type ReviewItem } from "../review/model.js";
import {
  commentNeedsReply,
  ENTRY_LABELS,
  RESOLUTION_LABELS,
  type DiscussionAck,
  type Entry,
  type EntryAnchor,
  type EntryStore,
  type ItemAssignment,
  type Resolution,
  type ResolutionAction,
} from "../store/entries.js";
import {
  canClarify,
  canComment,
  ROLE_LABELS,
  type Role,
  type User,
  type UserStore,
} from "../store/users.js";
import type { WebhookDispatcher } from "../webhook.js";

export type ListFilterStatus = FilterStatus;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_INLINE_IMAGE_BYTES = 1024 * 1024;

export interface McpContext {
  config: ProjectConfig;
  entries: EntryStore;
  users?: UserStore;
  workspaceCache?: WorkspaceCache;
  webhooks?: WebhookDispatcher;
}

function getWorkspace(ctx: McpContext): Promise<Workspace> {
  return ctx.workspaceCache ? ctx.workspaceCache.get() : loadWorkspace(ctx.config);
}

export type QueryErrorCode =
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "CONFLICT"
  | "SOURCE_ERROR"
  | "INTERNAL";

/** Raised for missing items, documents, revisions, or invalid query parameters. */
export class QueryError extends Error {
  readonly code: QueryErrorCode;
  readonly retryable: boolean;

  constructor(message: string, options?: { code?: QueryErrorCode; retryable?: boolean }) {
    super(message);
    this.name = "QueryError";
    this.code = options?.code ?? "INVALID_INPUT";
    this.retryable = options?.retryable ?? false;
  }
}

export interface ListItemsInput {
  status?: ListFilterStatus;
  applied?: boolean;
  afterClarificationId?: number;
  group?: string;
  severity?: string;
  assignee?: string;
  involvement?: InvolvementFilter;
  currentUsername?: string;
  q?: string;
  sort?: SortOrder;
  hasComments?: boolean;
  updatedAfter?: string;
  includeBody?: boolean;
  limit?: number;
  offset?: number;
}

export interface ItemResolutionDetail {
  id: number;
  clarificationId: number;
  action: ResolutionAction;
  actionLabel: string;
  actor: string;
  note: string;
  createdAt: string;
}

export interface ItemSummary {
  id: string;
  title: string;
  groupKey: string;
  groupTitle: string;
  severity?: string;
  status: ItemStatus;
  statusLabel: string;
  awaitingReply: boolean;
  applied: boolean;
  entryCount: number;
  lastActivity?: string;
  latestClarification?: {
    id: number;
    author: string;
    role: Role;
    roleLabel: string;
    body: string;
    stale: boolean;
    createdAt: string;
  };
  latestResolution?: ItemResolutionDetail;
  assignee?: { username: string; displayName: string; role: Role };
  fields?: ReviewField[];
  body?: string;
}

export interface ListItemsResult {
  projectTitle: string;
  total: number;
  offset: number;
  limit: number;
  removedItemIds: string[];
  summary: {
    total: number;
    open: number;
    clarified: number;
    stale: number;
    awaitingReply: number;
    pending: number;
    applied: number;
    unappliedClarified: number;
  };
  groups: Array<{
    key: string;
    title: string;
    label: string;
    section: string;
    total: number;
    clarified: number;
    pending: number;
  }>;
  items: ItemSummary[];
}

export interface ItemEntryDetail {
  id: number;
  kind: Entry["kind"];
  kindLabel: string;
  author: string;
  role: Role;
  roleLabel: string;
  body: string;
  itemDigest: string;
  stale: boolean;
  createdAt: string;
  needsReply?: boolean;
  replyTo?: {
    id: number;
    kind: Entry["kind"];
    kindLabel: string;
    author: string;
    retracted?: boolean;
  };
  anchor?: {
    path: string;
    originalLine: number;
    status: "exact" | "relocated" | "drifted";
    currentLine?: number;
  };
}

export interface ItemDiscussionAckDetail {
  id: number;
  afterEntryId: number;
  author: string;
  role: Role;
  roleLabel: string;
  note: string;
  createdAt: string;
}

export interface GetItemResult {
  id: string;
  title?: string;
  removedFromReview?: boolean;
  group?: {
    key: string;
    title: string;
    section: string;
    source: string;
  };
  line?: number;
  endLine?: number;
  severity?: string;
  defaultDocument?: string;
  digest?: string;
  status?: ItemStatus;
  statusLabel?: string;
  awaitingReply?: boolean;
  applied?: boolean;
  assignee?: { username: string; displayName: string; role: Role };
  fields?: ReviewField[];
  body?: string;
  related?: string[];
  backlinks?: Array<{ id: string; title: string }>;
  entries: ItemEntryDetail[];
  resolutions?: ItemResolutionDetail[];
  discussionAcks?: ItemDiscussionAckDetail[];
  excerpts?: Array<Excerpt & { title?: string }>;
  staleDiff?: string;
}

export interface ListDocumentsInput {
  rev?: string;
  changedOnly?: boolean;
}

export interface DocumentRevisionSummary {
  id: string;
  label: string;
  path: string;
  changed: boolean;
  added: number;
  removed: number;
  isRemoved?: boolean;
  baseId?: string;
}

export interface DocumentListEntry {
  path: string;
  title: string;
  lineCount: number;
  isReview: boolean;
  addedInRevision?: string;
  removedInRevision?: string;
  revisions: DocumentRevisionSummary[];
  statusInRevision?: "added" | "modified" | "inherited" | "not_yet_added" | "removed";
}

export interface ListDocumentsResult {
  projectTitle: string;
  configuredRevisions: Array<{ id: string; label: string; dir: string }>;
  documents: DocumentListEntry[];
}

export interface GetDocumentInput {
  path: string;
  rev?: string;
  startLine?: number;
  endLine?: number;
  withLineNumbers?: boolean;
  maxBytes?: number;
}

export interface GetDocumentResult {
  path: string;
  title: string;
  revision: {
    id: string;
    label: string;
    sourcePath: string;
    inherited: boolean;
    inheritedFrom?: string;
  };
  totalLines: number;
  startLine: number;
  endLine: number;
  content: string;
  truncated?: boolean;
  nextStartLine?: number;
  note?: string;
}

export interface DiffDocumentInput {
  path: string;
  rev: string;
  baseRev?: string;
  contextLines?: number;
  maxBytes?: number;
}

export interface DiffDocumentResult {
  path: string;
  title: string;
  base: { id: string; label: string; sourcePath?: string } | null;
  target: { id: string; label: string; sourcePath: string };
  changed: boolean;
  stats: DiffStats;
  unifiedDiff: string;
  truncated?: boolean;
  note?: string;
}

function formatEntry(
  entry: Entry,
  entryById: Map<number, Entry>,
  currentDigest?: string,
  workspace?: Workspace,
): ItemEntryDetail {
  const target = entry.replyToId !== undefined ? entryById.get(entry.replyToId) : undefined;
  const detail: ItemEntryDetail = {
    id: entry.id,
    kind: entry.kind,
    kindLabel: ENTRY_LABELS[entry.kind],
    author: entry.author.displayName,
    role: entry.author.role,
    roleLabel: ROLE_LABELS[entry.author.role],
    body: entry.body,
    itemDigest: entry.itemDigest,
    stale:
      currentDigest !== undefined &&
      entry.kind === "clarification" &&
      entry.itemDigest !== currentDigest,
    createdAt: entry.createdAt,
  };
  if (entry.kind === "comment") {
    detail.needsReply = commentNeedsReply(entry);
  }
  if (target) {
    detail.replyTo = {
      id: target.id,
      kind: target.kind,
      kindLabel: ENTRY_LABELS[target.kind],
      author: target.author.displayName,
      ...(target.retracted ? { retracted: true } : {}),
    };
  }
  if (entry.anchor) {
    const doc = workspace?.resolve(entry.anchor.docPath);
    if (doc) {
      const relocated = relocateAnchor(entry.anchor, doc.source);
      detail.anchor = {
        path: entry.anchor.docPath,
        originalLine: entry.anchor.lineNumber,
        status: relocated.status,
        ...(relocated.status !== "drifted" ? { currentLine: relocated.line } : {}),
      };
    } else {
      detail.anchor = {
        path: entry.anchor.docPath,
        originalLine: entry.anchor.lineNumber,
        status: "drifted",
      };
    }
  }
  return detail;
}
function formatResolution(resolution: Resolution): ItemResolutionDetail {
  return {
    id: resolution.id,
    clarificationId: resolution.clarificationId,
    action: resolution.action,
    actionLabel: RESOLUTION_LABELS[resolution.action],
    actor: resolution.actor,
    note: resolution.note,
    createdAt: resolution.createdAt,
  };
}

function formatDiscussionAck(ack: DiscussionAck): ItemDiscussionAckDetail {
  return {
    id: ack.id,
    afterEntryId: ack.afterEntryId,
    author: ack.by.displayName,
    role: ack.by.role,
    roleLabel: ROLE_LABELS[ack.by.role],
    note: ack.note,
    createdAt: ack.createdAt,
  };
}

export async function listItems(
  ctx: McpContext,
  input: ListItemsInput = {},
): Promise<ListItemsResult> {
  const query = input.q?.trim();
  let updatedAfterMs: number | undefined;
  if (input.updatedAfter !== undefined) {
    const parsedTime = Date.parse(input.updatedAfter.trim());
    if (!Number.isFinite(parsedTime)) {
      throw new QueryError(`Invalid updatedAfter timestamp: "${input.updatedAfter}"`, {
        code: "INVALID_INPUT",
      });
    }
    updatedAfterMs = parsedTime;
  }
  const needSearchContext = Boolean(
    query || input.sort === "comments" || input.hasComments !== undefined || input.involvement,
  );
  const [workspace, activity, recordedIds, allEntries] = await Promise.all([
    getWorkspace(ctx),
    ctx.entries.activity(),
    ctx.entries.allItemIds(),
    needSearchContext ? ctx.entries.all() : Promise.resolve(undefined),
  ]);
  const searchContexts = allEntries ? buildSearchContextMap(allEntries) : undefined;
  const { review } = workspace;
  const states = new Map(
    review.items.map((item) => [item.id, itemState(item, activity.get(item.id))]),
  );
  const stateOf = (item: ReviewItem) =>
    states.get(item.id) ?? { status: "open" as const, awaitingReply: false, applied: false };
  const isPending = (item: ReviewItem) => {
    const s = stateOf(item);
    return s.status === "open" || s.status === "stale" || s.awaitingReply;
  };

  let open = 0;
  let clarified = 0;
  let stale = 0;
  let awaitingReply = 0;
  let pending = 0;
  let applied = 0;
  let unappliedClarified = 0;
  for (const item of review.items) {
    const s = stateOf(item);
    if (s.status === "open") open++;
    else if (s.status === "clarified") {
      clarified++;
      if (s.applied) applied++;
      else unappliedClarified++;
    } else stale++;
    if (s.awaitingReply) awaitingReply++;
    if (isPending(item)) pending++;
  }
  const knownIds = new Set(review.items.map((item) => item.id));
  const removedItemIds = recordedIds.filter((id) => !knownIds.has(id)).sort();
  const groups = review.groups.map((group) => {
    const groupItems = review.items.filter((item) => item.group === group);
    return {
      key: group.key,
      title: group.title,
      label: group.label,
      section: group.section,
      total: groupItems.length,
      clarified: groupItems.filter((item) => stateOf(item).status === "clarified").length,
      pending: groupItems.filter(isPending).length,
    };
  });

  const statusFilter = input.status ?? "all";
  const ordered = sortReviewItems(review.items, {
    sort: input.sort ?? "default",
    status: statusFilter,
    severities: ctx.config.severities,
    activity,
    searchContexts,
  });

  const filtered = ordered.filter((item) => {
    const s = stateOf(item);
    if (
      !matchesItemFilter(
        item,
        s,
        activity.get(item.id),
        {
          group: input.group,
          status: statusFilter,
          applied: input.applied,
          severity: input.severity,
          assignee: input.assignee,
          involvement: input.involvement,
          currentUsername: input.currentUsername,
          q: query,
        },
        searchContexts?.get(item.id),
      )
    ) {
      return false;
    }
    if (input.afterClarificationId !== undefined) {
      const latestClarificationId = activity.get(item.id)?.latestClarification?.id ?? 0;
      if (latestClarificationId <= input.afterClarificationId) return false;
    }
    if (input.hasComments !== undefined) {
      const commentCount = searchContexts?.get(item.id)?.commentCount ?? 0;
      if (commentCount > 0 !== input.hasComments) return false;
    }
    if (updatedAfterMs !== undefined) {
      const lastAct = activity.get(item.id)?.lastActivity;
      if (!lastAct) return false;
      const lastActMs = Date.parse(lastAct);
      if (!Number.isFinite(lastActMs) || lastActMs <= updatedAfterMs) return false;
    }
    return true;
  });

  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.min(500, Math.max(1, input.limit ?? 100));
  const paged = filtered.slice(offset, offset + limit);

  return {
    projectTitle: ctx.config.title,
    total: filtered.length,
    offset,
    limit,
    removedItemIds,
    summary: {
      total: review.items.length,
      open,
      clarified,
      stale,
      awaitingReply,
      applied,
      unappliedClarified,
      pending,
    },
    groups,
    items: paged.map((item): ItemSummary => {
      const s = stateOf(item);
      const act = activity.get(item.id);
      const latest = act?.latestClarification;
      const summary: ItemSummary = {
        id: item.id,
        title: item.title,
        groupKey: item.group.key,
        groupTitle: item.group.title,
        severity: item.severity,
        status: s.status,
        statusLabel: STATUS_LABELS[s.status],
        awaitingReply: s.awaitingReply,
        applied: s.applied,
        entryCount: act?.entryCount ?? 0,
        lastActivity: act?.lastActivity,
        latestClarification: latest
          ? {
              id: latest.id,
              author: latest.author.displayName,
              role: latest.author.role,
              roleLabel: ROLE_LABELS[latest.author.role],
              body: latest.body,
              stale: latest.itemDigest !== item.digest,
              createdAt: latest.createdAt,
            }
          : undefined,
        latestResolution: act?.latestResolution
          ? formatResolution(act.latestResolution)
          : undefined,
        ...(act?.latestAssignment?.assignee
          ? {
              assignee: {
                username: act.latestAssignment.assignee.username,
                displayName: act.latestAssignment.assignee.displayName,
                role: act.latestAssignment.assignee.role,
              },
            }
          : {}),
      };
      if (input.includeBody) {
        summary.fields = item.fields;
        summary.body = item.body;
      }
      return summary;
    }),
  };
}

function buildGetItemResult(
  workspace: Workspace,
  trimmed: string,
  itemEntries: Entry[],
  itemResolutions: Resolution[],
  itemDiscussionAcks: DiscussionAck[],
  latestAssignment?: ItemAssignment,
): GetItemResult | undefined {
  const entryById = new Map(itemEntries.map((entry) => [entry.id, entry]));
  const activeEntries = itemEntries.filter((entry) => !entry.retracted);
  const item = workspace.review.items.find((candidate) => candidate.id === trimmed);
  if (!item) {
    if (activeEntries.length > 0 || itemResolutions.length > 0 || itemDiscussionAcks.length > 0) {
      return {
        id: trimmed,
        removedFromReview: true,
        entries: activeEntries.map((entry) => formatEntry(entry, entryById)),
        resolutions: itemResolutions.map(formatResolution),
        ...(itemDiscussionAcks.length > 0
          ? { discussionAcks: itemDiscussionAcks.map(formatDiscussionAck) }
          : {}),
      };
    }
    return undefined;
  }

  let latestClarification: Entry | undefined;
  let latestCommentId: number | undefined;
  let latestQuestionCommentId = 0;
  for (const entry of activeEntries) {
    if (entry.kind === "clarification") {
      latestClarification = entry;
    } else {
      latestCommentId = entry.id;
      if (commentNeedsReply(entry)) latestQuestionCommentId = entry.id;
    }
  }
  const state = itemState(item, {
    latestClarification,
    latestCommentId,
    latestQuestionCommentId,
    latestDiscussionAck: itemDiscussionAcks.at(-1),
    latestResolution: itemResolutions.at(-1),
    latestAssignment,
    entryCount: activeEntries.length,
    lastActivity: activeEntries.at(-1)?.createdAt ?? "",
  });
  const refs: DocRef[] = [];
  const env: RefEnv = {
    defaultDocument: item.defaultDocument ?? item.group.defaultDocument,
    resolve: (name) => {
      const doc = workspace.resolve(name);
      if (!doc) return undefined;
      return {
        path: doc.path,
        lineCount: doc.lineCount,
        revision: doc.revision
          ? { id: doc.revision.id, basePath: doc.revision.basePath }
          : undefined,
      };
    },
    refs,
  };
  const md = createReviewRenderer({ splitInlineLists: true });
  for (const field of item.fields) md.renderInline(field.value, env);
  if (item.body) md.render(item.body, env);
  const excerpts = buildExcerpts(refs, (path) => workspace.resolve(path)?.source).map(
    (excerpt) => ({
      ...excerpt,
      title: workspace.resolve(excerpt.path)?.title,
    }),
  );

  const backlinks = workspace.review.items
    .filter((other) => other.related.includes(item.id))
    .map((other) => ({ id: other.id, title: other.title }));

  let staleDiff: string | undefined;
  if (state.status === "stale" && latestClarification?.itemSnapshot) {
    const diffText = formatUnifiedDiff(latestClarification.itemSnapshot, formatItemSnapshot(item), {
      oldLabel: `clarification #${latestClarification.id}`,
      newLabel: "current",
    });
    if (diffText) staleDiff = diffText;
  }

  return {
    id: item.id,
    title: item.title,
    group: {
      key: item.group.key,
      title: item.group.title,
      section: item.group.section,
      source: item.group.source,
    },
    line: item.line,
    endLine: item.endLine,
    severity: item.severity,
    defaultDocument: item.defaultDocument,
    digest: item.digest,
    status: state.status,
    statusLabel: STATUS_LABELS[state.status],
    awaitingReply: state.awaitingReply,
    applied: state.applied,
    ...(latestAssignment?.assignee
      ? {
          assignee: {
            username: latestAssignment.assignee.username,
            displayName: latestAssignment.assignee.displayName,
            role: latestAssignment.assignee.role,
          },
        }
      : {}),
    fields: item.fields,
    body: item.body,
    related: item.related,
    backlinks,
    entries: activeEntries.map((entry) => formatEntry(entry, entryById, item.digest, workspace)),
    resolutions: itemResolutions.map(formatResolution),
    ...(itemDiscussionAcks.length > 0
      ? { discussionAcks: itemDiscussionAcks.map(formatDiscussionAck) }
      : {}),
    excerpts,
    ...(staleDiff ? { staleDiff } : {}),
  };
}

export async function getItem(ctx: McpContext, id: string): Promise<GetItemResult> {
  const trimmed = id.trim();
  if (!trimmed) throw new QueryError("Item ID must not be empty", { code: "INVALID_INPUT" });
  const [workspace, itemEntries, itemResolutions, itemDiscussionAcks, assignments] =
    await Promise.all([
      getWorkspace(ctx),
      ctx.entries.entriesFor(trimmed),
      ctx.entries.resolutionsFor(trimmed),
      ctx.entries.discussionAcksFor(trimmed),
      ctx.entries.assignmentsFor(trimmed),
    ]);
  const built = buildGetItemResult(
    workspace,
    trimmed,
    itemEntries,
    itemResolutions,
    itemDiscussionAcks,
    assignments.at(-1),
  );
  if (!built) throw new QueryError(`Item "${trimmed}" not found`, { code: "NOT_FOUND" });
  return built;
}

export async function getItems(
  ctx: McpContext,
  ids: readonly string[],
): Promise<{ items: GetItemResult[]; missingIds: string[] }> {
  const normalized = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (!normalized.length) {
    throw new QueryError("At least one item ID is required", { code: "INVALID_INPUT" });
  }
  if (normalized.length > 50) {
    throw new QueryError("At most 50 item IDs may be fetched per call", { code: "INVALID_INPUT" });
  }
  const [workspace, entriesByItem, resolutionsByItem, acksByItem, latestAssignMap] =
    await Promise.all([
      getWorkspace(ctx),
      ctx.entries.entriesForMany(normalized),
      ctx.entries.resolutionsForMany(normalized),
      ctx.entries.discussionAcksForMany(normalized),
      ctx.entries.latestAssignmentsForMany(normalized),
    ]);

  const items: GetItemResult[] = [];
  const missingIds: string[] = [];
  for (const id of normalized) {
    const built = buildGetItemResult(
      workspace,
      id,
      entriesByItem.get(id) ?? [],
      resolutionsByItem.get(id) ?? [],
      acksByItem.get(id) ?? [],
      latestAssignMap.get(id),
    );
    if (built) items.push(built);
    else missingIds.push(id);
  }
  return { items, missingIds };
}

export interface ResolveItemInput {
  id: string;
  clarificationId?: number;
  note?: string;
}

export interface ResolveItemsInput {
  items: ResolveItemInput[];
  action?: ResolutionAction;
  actor?: string;
  note?: string;
  atomic?: boolean;
}

export interface ResolveItemOutcome {
  id: string;
  ok: boolean;
  resolution?: ItemResolutionDetail;
  reason?: "no_clarification" | "stale_clarification" | "stale_item" | "aborted";
  latestClarification?: {
    id: number;
    author: string;
    body: string;
    createdAt: string;
  };
}

export interface ResolveItemsResult {
  total: number;
  succeeded: number;
  failed: number;
  atomic?: boolean;
  committed?: boolean;
  results: ResolveItemOutcome[];
}

export async function resolveItems(
  ctx: McpContext,
  input: ResolveItemsInput,
  options?: { boundActor?: string; boundUserId?: number },
): Promise<ResolveItemsResult> {
  if (!input.items.length) {
    throw new QueryError("At least one item is required", { code: "INVALID_INPUT" });
  }
  const workspace = await getWorkspace(ctx);
  const itemById = new Map(workspace.review.items.map((item) => [item.id, item]));
  const normalized = input.items.map((entry) => {
    const id = entry.id.trim();
    if (!id) throw new QueryError("Item ID must not be empty", { code: "INVALID_INPUT" });
    const reviewItem = itemById.get(id);
    if (!reviewItem) throw new QueryError(`Item "${id}" not found`, { code: "NOT_FOUND" });
    return { ...entry, id, digest: reviewItem.digest };
  });

  const action: ResolutionAction = input.action ?? "applied";
  const actor = options?.boundActor?.trim() || input.actor?.trim() || "ai";

  if (input.atomic) {
    const batch = await ctx.entries.resolveBatchAtomic(
      normalized.map((item) => ({
        itemId: item.id,
        action,
        actor,
        userId: options?.boundUserId,
        note: item.note ?? input.note,
        clarificationId: item.clarificationId,
        itemDigest: item.digest,
      })),
    );
    const results: ResolveItemOutcome[] = batch.results.map((outcome, idx) => {
      const id = normalized[idx]!.id;
      if (outcome.ok) {
        return { id, ok: true, resolution: formatResolution(outcome.resolution) };
      }
      if (outcome.reason === "no_clarification" || outcome.reason === "aborted") {
        return { id, ok: false, reason: outcome.reason };
      }
      return {
        id,
        ok: false,
        reason: outcome.reason,
        latestClarification: {
          id: outcome.latest.id,
          author: outcome.latest.author.displayName,
          body: outcome.latest.body,
          createdAt: outcome.latest.createdAt,
        },
      };
    });
    const succeeded = results.filter((r) => r.ok).length;
    if (batch.committed && ctx.webhooks) {
      for (const r of results) {
        if (!r.ok) continue;
        const reviewItem = itemById.get(r.id);
        if (!reviewItem) continue;
        ctx.webhooks.dispatch({
          event: "resolution",
          item: { id: reviewItem.id, title: reviewItem.title, group: reviewItem.group.title },
          actor: { displayName: actor },
          summary: `${RESOLUTION_LABELS[action]}${r.resolution?.note ? `：${r.resolution.note}` : ""}`,
        });
      }
    }
    return {
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
      atomic: true,
      committed: batch.committed,
      results,
    };
  }

  const results: ResolveItemOutcome[] = [];
  let succeeded = 0;
  let failed = 0;

  for (const item of normalized) {
    const outcome = await ctx.entries.resolve({
      itemId: item.id,
      action,
      actor,
      userId: options?.boundUserId,
      note: item.note ?? input.note,
      clarificationId: item.clarificationId,
      itemDigest: item.digest,
    });
    if (outcome.ok) {
      succeeded++;
      results.push({ id: item.id, ok: true, resolution: formatResolution(outcome.resolution) });
      const reviewItem = itemById.get(item.id);
      if (reviewItem && ctx.webhooks) {
        ctx.webhooks.dispatch({
          event: "resolution",
          item: { id: reviewItem.id, title: reviewItem.title, group: reviewItem.group.title },
          actor: { displayName: actor },
          summary: `${RESOLUTION_LABELS[action]}${outcome.resolution.note ? `：${outcome.resolution.note}` : ""}`,
        });
      }
    } else if (outcome.reason === "no_clarification") {
      failed++;
      results.push({ id: item.id, ok: false, reason: "no_clarification" });
    } else {
      failed++;
      results.push({
        id: item.id,
        ok: false,
        reason: outcome.reason,
        latestClarification: {
          id: outcome.latest.id,
          author: outcome.latest.author.displayName,
          body: outcome.latest.body,
          createdAt: outcome.latest.createdAt,
        },
      });
    }
  }

  return { total: results.length, succeeded, failed, results };
}

function assertRevisionId(config: ProjectConfig, revId: string): { id: string; label: string } {
  const found = config.revisions.find((rev) => rev.id === revId);
  if (!found) {
    const valid = config.revisions.map((rev) => rev.id);
    throw new QueryError(
      valid.length
        ? `Unknown revision "${revId}". Configured revisions: ${valid.join(", ")}`
        : `Unknown revision "${revId}". This project has no configured revisions.`,
    );
  }
  return found;
}

function resolveDocumentTarget(
  workspace: Workspace,
  pathOrName: string,
): { doc: SourceDocument; impliedRevId?: string } {
  const trimmed = pathOrName.trim();
  if (!trimmed) throw new QueryError("Document path must not be empty");
  const exact = workspace.documents.find((doc) => doc.path === trimmed);
  if (exact) return { doc: exact };

  const resolved = workspace.resolve(trimmed);
  if (resolved?.revision) {
    const baseDoc = workspace.documents.find((doc) => doc.path === resolved.revision!.basePath);
    if (baseDoc) return { doc: baseDoc, impliedRevId: resolved.revision.id };
  }
  if (resolved) {
    const baseDoc = workspace.documents.find((doc) => doc.path === resolved.path);
    if (baseDoc) return { doc: baseDoc };
  }
  throw new QueryError(`Document "${trimmed}" not found (or short name is ambiguous)`);
}

interface ResolvedRevisionSource {
  id: string;
  label: string;
  sourcePath: string;
  source: string;
  removed?: boolean;
  inherited: boolean;
  inheritedFrom?: string;
}

function resolveSourceAtRevision(
  config: ProjectConfig,
  doc: SourceDocument,
  revId: string | undefined,
): ResolvedRevisionSource {
  if (revId === undefined || revId === "baseline") {
    if (doc.addedInRevision) {
      throw new QueryError(
        `Document "${doc.path}" does not exist in baseline; it was added in revision "${doc.addedInRevision}".`,
      );
    }
    return {
      id: "baseline",
      label: "基线",
      sourcePath: doc.path,
      source: doc.source,
      inherited: false,
    };
  }

  const revCfg = assertRevisionId(config, revId);
  const targetIdx = config.revisions.findIndex((rev) => rev.id === revId);
  const addedIdx = doc.addedInRevision
    ? config.revisions.findIndex((rev) => rev.id === doc.addedInRevision)
    : -1;
  if (addedIdx > targetIdx) {
    throw new QueryError(
      `Document "${doc.path}" did not exist in revision "${revId}"; it was added in revision "${doc.addedInRevision}".`,
    );
  }

  const revs = doc.revisions ?? [];
  const active = revs.find((rev) => rev.id === revId);
  if (active) {
    return {
      id: active.id,
      label: active.label,
      sourcePath: active.path,
      source: active.source,
      removed: active.removed,
      inherited: false,
    };
  }

  const inheritedRev = revs
    .filter((rev) => {
      const idx = config.revisions.findIndex((cfg) => cfg.id === rev.id);
      return idx >= 0 && idx < targetIdx;
    })
    .at(-1);

  if (inheritedRev) {
    return {
      id: revCfg.id,
      label: revCfg.label,
      sourcePath: inheritedRev.path,
      source: inheritedRev.source,
      removed: inheritedRev.removed,
      inherited: true,
      inheritedFrom: inheritedRev.id,
    };
  }

  return {
    id: revCfg.id,
    label: revCfg.label,
    sourcePath: doc.path,
    source: doc.source,
    inherited: true,
    inheritedFrom: "baseline",
  };
}

export async function listDocuments(
  ctx: McpContext,
  input: ListDocumentsInput = {},
): Promise<ListDocumentsResult> {
  const workspace = await getWorkspace(ctx);
  if (input.rev) assertRevisionId(ctx.config, input.rev);
  const reviewPaths = new Set(ctx.config.reviews.map((review) => review.path));
  const revIndex = input.rev ? ctx.config.revisions.findIndex((rev) => rev.id === input.rev) : -1;

  const docs: DocumentListEntry[] = [];
  for (const doc of workspace.documents) {
    const revisions: DocumentRevisionSummary[] = (doc.revisions ?? []).map((rev) => ({
      id: rev.id,
      label: rev.label,
      path: rev.path,
      changed: rev.changed,
      added: rev.stats.added,
      removed: rev.stats.removed,
      ...(rev.removed ? { isRemoved: true } : {}),
      baseId: rev.baseId,
    }));

    let statusInRevision: DocumentListEntry["statusInRevision"];
    if (input.rev) {
      const addedIdx = doc.addedInRevision
        ? ctx.config.revisions.findIndex((rev) => rev.id === doc.addedInRevision)
        : -1;
      if (addedIdx > revIndex) {
        statusInRevision = "not_yet_added";
      } else if (doc.addedInRevision === input.rev) {
        statusInRevision = "added";
      } else {
        const active = doc.revisions?.find((rev) => rev.id === input.rev);
        if (active?.removed) {
          statusInRevision = "removed";
        } else {
          const priorRemoved = (doc.revisions ?? [])
            .filter((r) => {
              const idx = ctx.config.revisions.findIndex((cfg) => cfg.id === r.id);
              return idx >= 0 && idx < revIndex;
            })
            .at(-1)?.removed;
          if (!active && priorRemoved) statusInRevision = "removed";
          else
            statusInRevision = active ? (active.changed ? "modified" : "inherited") : "inherited";
        }
      }
      if (
        input.changedOnly &&
        statusInRevision !== "added" &&
        statusInRevision !== "modified" &&
        statusInRevision !== "removed"
      ) {
        continue;
      }
    } else if (input.changedOnly && !revisions.some((rev) => rev.changed)) {
      continue;
    }

    docs.push({
      path: doc.path,
      title: doc.title,
      lineCount: doc.lineCount,
      isReview: reviewPaths.has(doc.path),
      addedInRevision: doc.addedInRevision,
      ...(doc.removedInRevision ? { removedInRevision: doc.removedInRevision } : {}),
      revisions,
      statusInRevision,
    });
  }

  return {
    projectTitle: ctx.config.title,
    configuredRevisions: ctx.config.revisions,
    documents: docs,
  };
}

export async function getDocument(
  ctx: McpContext,
  input: GetDocumentInput,
): Promise<GetDocumentResult> {
  const workspace = await getWorkspace(ctx);
  const { doc, impliedRevId } = resolveDocumentTarget(workspace, input.path);
  const isReviewDoc = ctx.config.reviews.some((review) => review.path === doc.path);
  const effectiveRev =
    isReviewDoc && input.rev === undefined
      ? undefined
      : (input.rev ?? impliedRevId ?? doc.addedInRevision);

  const resolved = resolveSourceAtRevision(ctx.config, doc, effectiveRev);
  if (resolved.removed) {
    throw new QueryError(
      `Document "${doc.path}" was removed in revision "${resolved.inheritedFrom ?? resolved.id}".`,
    );
  }
  const lines = resolved.source.split("\n");
  const totalLines = lines.length;
  const startLine = input.startLine ?? 1;
  const endLine = input.endLine ?? totalLines;
  if (!Number.isInteger(startLine) || startLine < 1) {
    throw new QueryError(`Invalid startLine ${startLine}: must be >= 1`);
  }
  if (!Number.isInteger(endLine) || endLine < startLine) {
    throw new QueryError(`Invalid endLine ${endLine}: must be >= startLine (${startLine})`);
  }
  if (startLine > totalLines) {
    throw new QueryError(`startLine ${startLine} exceeds document length (${totalLines} lines)`);
  }

  const clampedEnd = Math.min(endLine, totalLines);
  const width = String(clampedEnd).length;
  const withNumbers = input.withLineNumbers ?? true;
  const maxBytes = Math.max(256, input.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
  const slice = lines.slice(startLine - 1, clampedEnd);
  const formattedLines = withNumbers
    ? slice.map((line, index) => `${String(startLine + index).padStart(width)} | ${line}`)
    : slice;

  let actualEnd = clampedEnd;
  let truncated = false;
  let content = "";
  let usedBytes = 0;
  for (let i = 0; i < formattedLines.length; i++) {
    const piece = (i > 0 ? "\n" : "") + formattedLines[i]!;
    const pieceBytes = Buffer.byteLength(piece, "utf8");
    if (i > 0 && usedBytes + pieceBytes > maxBytes) {
      actualEnd = startLine + i - 1;
      truncated = true;
      break;
    }
    content += piece;
    usedBytes += pieceBytes;
  }

  return {
    path: doc.path,
    title: doc.title,
    revision: {
      id: resolved.id,
      label: resolved.label,
      sourcePath: resolved.sourcePath,
      inherited: resolved.inherited,
      inheritedFrom: resolved.inheritedFrom,
    },
    totalLines,
    startLine,
    endLine: actualEnd,
    content,
    ...(truncated
      ? {
          truncated: true,
          nextStartLine: actualEnd + 1,
          note: `内容超过 ${maxBytes} 字节上限，已截断至第 ${actualEnd} 行；请传 startLine=${actualEnd + 1} 继续读取。`,
        }
      : {}),
  };
}

export async function diffDocument(
  ctx: McpContext,
  input: DiffDocumentInput,
): Promise<DiffDocumentResult> {
  const workspace = await getWorkspace(ctx);
  const { doc, impliedRevId } = resolveDocumentTarget(workspace, input.path);
  const targetRevId = input.rev || impliedRevId;
  if (!targetRevId) throw new QueryError("rev is required");
  const targetCfg = assertRevisionId(ctx.config, targetRevId);

  if (input.baseRev !== undefined) {
    if (input.baseRev === targetRevId) {
      const targetResolved = resolveSourceAtRevision(ctx.config, doc, targetRevId);
      return {
        path: doc.path,
        title: doc.title,
        base: {
          id: targetResolved.id,
          label: targetResolved.label,
          sourcePath: targetResolved.sourcePath,
        },
        target: {
          id: targetResolved.id,
          label: targetResolved.label,
          sourcePath: targetResolved.sourcePath,
        },
        changed: false,
        stats: { changed: false, added: 0, removed: 0 },
        unifiedDiff: "",
      };
    }

    const targetResolved = resolveSourceAtRevision(ctx.config, doc, targetRevId);
    const targetSource = targetResolved.removed ? undefined : targetResolved.source;
    let oldSource: string | undefined;
    let baseMeta: DiffDocumentResult["base"];
    if (input.baseRev === "baseline" && doc.addedInRevision) {
      oldSource = undefined;
      baseMeta = { id: "baseline", label: "基线" };
    } else {
      const baseResolved = resolveSourceAtRevision(ctx.config, doc, input.baseRev);
      oldSource = baseResolved.removed ? undefined : baseResolved.source;
      baseMeta = {
        id: baseResolved.id,
        label: baseResolved.label,
        sourcePath: baseResolved.sourcePath,
      };
    }

    const stats = diffStats(oldSource, targetSource);
    const rawDiff = formatUnifiedDiff(oldSource, targetSource, {
      oldLabel: baseMeta.sourcePath ?? "/dev/null",
      newLabel: targetResolved.removed ? "/dev/null" : targetResolved.sourcePath,
      contextLines: input.contextLines,
    });
    const maxBytes = Math.max(256, input.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    const capped = truncateUtf8ByLines(rawDiff, maxBytes);
    return {
      path: doc.path,
      title: doc.title,
      base: baseMeta,
      target: {
        id: targetResolved.id,
        label: targetResolved.label,
        sourcePath: targetResolved.sourcePath,
      },
      changed: stats.changed,
      stats,
      unifiedDiff: capped.text,
      ...(capped.truncated
        ? {
            truncated: true,
            note: `Diff 内容超过 ${maxBytes} 字节上限，已截断；可调小 contextLines 或使用 get_document 分段查看。`,
          }
        : {}),
    };
  }

  const revs = doc.revisions ?? [];
  const activeRev = revs.find((rev) => rev.id === targetRevId);
  if (!activeRev) {
    const resolved = resolveSourceAtRevision(ctx.config, doc, targetRevId);
    return {
      path: doc.path,
      title: doc.title,
      base: null,
      target: {
        id: targetCfg.id,
        label: targetCfg.label,
        sourcePath: resolved.sourcePath,
      },
      changed: false,
      stats: { changed: false, added: 0, removed: 0 },
      unifiedDiff: "",
      note: `文档在修订版「${targetCfg.label}」中未修改（沿用 ${resolved.inheritedFrom ?? "基线"} 内容），如需跨版本对比请指定 baseRev。`,
    };
  }

  const baseRev = activeRev.baseId ? revs.find((rev) => rev.id === activeRev.baseId) : undefined;
  const oldSource = baseRev
    ? baseRev.removed
      ? undefined
      : baseRev.source
    : doc.addedInRevision === activeRev.id
      ? undefined
      : doc.source;
  const newSource = activeRev.removed ? undefined : activeRev.source;
  const baseMeta: DiffDocumentResult["base"] = baseRev
    ? { id: baseRev.id, label: baseRev.label, sourcePath: baseRev.path }
    : doc.addedInRevision === activeRev.id
      ? null
      : { id: "baseline", label: "基线", sourcePath: doc.path };

  const rawDiff = formatUnifiedDiff(oldSource, newSource, {
    oldLabel: baseMeta?.sourcePath ?? "/dev/null",
    newLabel: activeRev.removed ? "/dev/null" : activeRev.path,
    contextLines: input.contextLines,
  });
  const maxBytes = Math.max(256, input.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
  const capped = truncateUtf8ByLines(rawDiff, maxBytes);

  return {
    path: doc.path,
    title: doc.title,
    base: baseMeta,
    target: {
      id: activeRev.id,
      label: activeRev.label,
      sourcePath: activeRev.path,
    },
    changed: activeRev.changed,
    stats: { changed: activeRev.changed, ...activeRev.stats },
    unifiedDiff: capped.text,
    ...(capped.truncated
      ? {
          truncated: true,
          note: `Diff 内容超过 ${maxBytes} 字节上限，已截断；可调小 contextLines 或使用 get_document 分段查看。`,
        }
      : {}),
  };
}

function truncateUtf8ByLines(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  const lines = text.split("\n");
  let out = "";
  let bytes = 0;
  for (let i = 0; i < lines.length; i++) {
    const piece = (i > 0 ? "\n" : "") + lines[i]!;
    const len = Buffer.byteLength(piece, "utf8");
    if (i > 0 && bytes + len > maxBytes) {
      return { text: out, truncated: true };
    }
    out += piece;
    bytes += len;
  }
  return { text: out, truncated: false };
}

export interface AddCommentInput {
  itemId: string;
  body: string;
  replyToId?: number;
  anchor?: { path: string; line: number };
  needsReply?: boolean;
}

export async function addComment(
  ctx: McpContext,
  input: AddCommentInput,
  user: User,
): Promise<{ ok: true; entry: ItemEntryDetail }> {
  if (!canComment(user.role)) {
    throw new QueryError("Current user role is read-only and cannot post comments", {
      code: "FORBIDDEN",
    });
  }
  const itemId = input.itemId.trim();
  const rawBody = input.body.replace(/\r\n/g, "\n").trim();
  if (!itemId) throw new QueryError("itemId must not be empty", { code: "INVALID_INPUT" });
  if (!rawBody || rawBody.length > 5000) {
    throw new QueryError("Comment body must be 1–5000 characters", { code: "INVALID_INPUT" });
  }
  const workspace = await getWorkspace(ctx);
  const item = workspace.review.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new QueryError(`Item "${itemId}" not found`, { code: "NOT_FOUND" });

  let body = rawBody;
  let anchor: EntryAnchor | undefined;
  if (input.anchor) {
    const targetDoc = workspace.resolve(input.anchor.path);
    if (!targetDoc) {
      throw new QueryError(`Anchor document "${input.anchor.path}" not found`, {
        code: "NOT_FOUND",
      });
    }
    if (
      !Number.isInteger(input.anchor.line) ||
      input.anchor.line < 1 ||
      input.anchor.line > targetDoc.lineCount
    ) {
      throw new QueryError(
        `Anchor line ${input.anchor.line} out of range (1–${targetDoc.lineCount}) for "${targetDoc.path}"`,
        { code: "INVALID_INPUT" },
      );
    }
    body = formatAnchoredComment(targetDoc.path, input.anchor.line, rawBody);
    const anchorCtx = extractAnchorContext(targetDoc.source, input.anchor.line);
    if (anchorCtx) {
      anchor = {
        docPath: targetDoc.path,
        lineNumber: input.anchor.line,
        ...anchorCtx,
      };
    }
  }

  let existingEntries: Entry[] = [];
  if (input.replyToId !== undefined) {
    existingEntries = await ctx.entries.entriesFor(item.id);
    const target = existingEntries.find((candidate) => candidate.id === input.replyToId);
    if (!target || target.retracted) {
      throw new QueryError(`Reply target #${input.replyToId} not found or retracted`, {
        code: "NOT_FOUND",
      });
    }
  }

  const added = await ctx.entries.add({
    itemId: item.id,
    kind: "comment",
    userId: user.id,
    body,
    itemDigest: item.digest,
    anchor,
    replyToId: input.replyToId,
    needsReply: input.needsReply,
  });
  if (!added.ok) {
    throw new QueryError("Unexpected conflict while adding comment", {
      code: "CONFLICT",
      retryable: true,
    });
  }
  const entryById = new Map(existingEntries.map((e) => [e.id, e]));
  entryById.set(added.entry.id, added.entry);
  if (ctx.webhooks && commentNeedsReply(added.entry)) {
    ctx.webhooks.dispatch({
      event: "question",
      item: { id: item.id, title: item.title, group: item.group.title },
      actor: { username: user.username, displayName: user.displayName, role: user.role },
      summary: body.slice(0, 200),
    });
  }
  return { ok: true, entry: formatEntry(added.entry, entryById, item.digest, workspace) };
}

export interface AssignItemInput {
  itemId: string;
  /** Target username to assign, `null` / `""` to unassign, or omitted/`"mine"` to claim for self. */
  assignee?: string | null;
}

export async function assignItem(
  ctx: McpContext,
  input: AssignItemInput,
  user: User,
): Promise<{
  ok: true;
  itemId: string;
  assignment: {
    id: number;
    assignee: { username: string; displayName: string; role: Role } | null;
    assignedBy: { username: string; displayName: string; role: Role };
    createdAt: string;
  };
}> {
  if (!canComment(user.role)) {
    throw new QueryError("Current user role is read-only and cannot assign items", {
      code: "FORBIDDEN",
    });
  }
  const itemId = input.itemId.trim();
  if (!itemId) throw new QueryError("itemId must not be empty", { code: "INVALID_INPUT" });
  const workspace = await getWorkspace(ctx);
  const item = workspace.review.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new QueryError(`Item "${itemId}" not found`, { code: "NOT_FOUND" });

  let assigneeUserId: number | null;
  if (input.assignee === null || input.assignee === "" || input.assignee === "unassigned") {
    assigneeUserId = null;
  } else if (input.assignee === undefined || input.assignee.trim() === "mine") {
    assigneeUserId = user.id;
  } else {
    const targetUsername = input.assignee.trim();
    if (targetUsername.toLowerCase() === user.username.toLowerCase()) {
      assigneeUserId = user.id;
    } else {
      if (!ctx.users) {
        throw new QueryError("User store is unavailable to resolve other assignees", {
          code: "INVALID_INPUT",
        });
      }
      const target = await ctx.users.byUsername(targetUsername);
      if (!target || target.disabled) {
        throw new QueryError(`Assignee user "${targetUsername}" not found or disabled`, {
          code: "NOT_FOUND",
        });
      }
      assigneeUserId = target.id;
    }
  }

  const assignment = await ctx.entries.assignItem({
    itemId: item.id,
    assigneeUserId,
    assignedByUserId: user.id,
  });
  ctx.webhooks?.dispatch({
    event: "assignment",
    item: { id: item.id, title: item.title, group: item.group.title },
    actor: { username: user.username, displayName: user.displayName, role: user.role },
    summary: assignment.assignee ? `指派给 ${assignment.assignee.displayName}` : "释放认领",
  });
  return {
    ok: true,
    itemId: item.id,
    assignment: {
      id: assignment.id,
      assignee: assignment.assignee
        ? {
            username: assignment.assignee.username,
            displayName: assignment.assignee.displayName,
            role: assignment.assignee.role,
          }
        : null,
      assignedBy: {
        username: assignment.assignedBy.username,
        displayName: assignment.assignedBy.displayName,
        role: assignment.assignedBy.role,
      },
      createdAt: assignment.createdAt,
    },
  };
}

export interface RetractCommentInput {
  itemId: string;
  entryId: number;
}

export async function retractComment(
  ctx: McpContext,
  input: RetractCommentInput,
  user: User,
): Promise<{
  ok: true;
  itemId: string;
  entryId: number;
  retractedAt: string;
  by: { username: string; displayName: string; role: Role };
}> {
  if (!canComment(user.role)) {
    throw new QueryError("Current user role is read-only and cannot retract comments", {
      code: "FORBIDDEN",
    });
  }
  const itemId = input.itemId.trim();
  if (!itemId) throw new QueryError("itemId must not be empty", { code: "INVALID_INPUT" });
  if (!Number.isInteger(input.entryId) || input.entryId < 1) {
    throw new QueryError("entryId must be a positive integer", { code: "INVALID_INPUT" });
  }
  const workspace = await getWorkspace(ctx);
  const item = workspace.review.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new QueryError(`Item "${itemId}" not found`, { code: "NOT_FOUND" });

  const outcome = await ctx.entries.retractComment({
    itemId: item.id,
    entryId: input.entryId,
    userId: user.id,
    userRole: user.role,
  });
  if (!outcome.ok) {
    if (outcome.reason === "forbidden") {
      throw new QueryError("Only the comment author or an admin may retract this comment", {
        code: "FORBIDDEN",
      });
    }
    if (outcome.reason === "not_found") {
      throw new QueryError(`Comment #${input.entryId} not found on item "${item.id}"`, {
        code: "NOT_FOUND",
      });
    }
    if (outcome.reason === "not_comment") {
      throw new QueryError("Only comments may be retracted; clarifications are append-only", {
        code: "INVALID_INPUT",
      });
    }
    if (outcome.reason === "already_retracted") {
      throw new QueryError(`Comment #${input.entryId} was already retracted`, {
        code: "CONFLICT",
      });
    }
    throw new QueryError(
      `Comment #${input.entryId} has subsequent entries and can only be retracted by an admin`,
      { code: "CONFLICT" },
    );
  }
  return {
    ok: true,
    itemId: item.id,
    entryId: outcome.entry.id,
    retractedAt: outcome.entry.retracted?.createdAt ?? new Date().toISOString(),
    by: {
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    },
  };
}

export interface AckDiscussionInput {
  itemId: string;
  afterEntryId?: number;
  note?: string;
}

export async function ackDiscussion(
  ctx: McpContext,
  input: AckDiscussionInput,
  user: User,
): Promise<{ ok: true; itemId: string; ack: ItemDiscussionAckDetail }> {
  if (!canClarify(user.role)) {
    throw new QueryError("Only product or admin roles may acknowledge discussions", {
      code: "FORBIDDEN",
    });
  }
  const itemId = input.itemId.trim();
  if (!itemId) throw new QueryError("itemId must not be empty", { code: "INVALID_INPUT" });
  const workspace = await getWorkspace(ctx);
  const item = workspace.review.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new QueryError(`Item "${itemId}" not found`, { code: "NOT_FOUND" });

  let afterEntryId = input.afterEntryId;
  if (afterEntryId === undefined) {
    const activity = await ctx.entries.activity();
    const latestQ = activity.get(item.id)?.latestQuestionCommentId ?? 0;
    if (latestQ < 1) {
      throw new QueryError(`Item "${item.id}" has no pending follow-up question to acknowledge`, {
        code: "CONFLICT",
      });
    }
    afterEntryId = latestQ;
  } else if (!Number.isInteger(afterEntryId) || afterEntryId < 1) {
    throw new QueryError("afterEntryId must be a positive integer", { code: "INVALID_INPUT" });
  }

  const note = input.note?.trim();
  if (note && note.length > 500) {
    throw new QueryError("note must not exceed 500 characters", { code: "INVALID_INPUT" });
  }

  const outcome = await ctx.entries.ackDiscussion({
    itemId: item.id,
    userId: user.id,
    afterEntryId,
    note,
  });
  if (!outcome.ok) {
    if (outcome.reason === "no_question") {
      throw new QueryError(`Item "${item.id}" has no pending follow-up question to acknowledge`, {
        code: "CONFLICT",
      });
    }
    throw new QueryError(
      `Newer follow-up question (#${outcome.latestQuestionId}) arrived after #${afterEntryId}`,
      { code: "CONFLICT", retryable: true },
    );
  }
  ctx.webhooks?.dispatch({
    event: "discussion_ack",
    item: { id: item.id, title: item.title, group: item.group.title },
    actor: { username: user.username, displayName: user.displayName, role: user.role },
    summary: note
      ? `标记已答复（针对 #${afterEntryId}）：${note}`
      : `标记已答复（针对 #${afterEntryId}）`,
  });
  return {
    ok: true,
    itemId: item.id,
    ack: formatDiscussionAck(outcome.ack),
  };
}

export async function getProjectInfo(
  ctx: McpContext,
  meta: {
    transport: "stdio" | "http";
    auth: {
      mode: "stdio" | "pat" | "legacy_token";
      user?: { username: string; displayName: string; role: Role };
      scopes?: string[];
    };
    capabilities: { read: boolean; comment: boolean; resolve: boolean };
  },
) {
  const [workspace, activity] = await Promise.all([getWorkspace(ctx), ctx.entries.activity()]);
  const reviewPaths = new Set(ctx.config.reviews.map((r) => r.path));
  let open = 0;
  let clarified = 0;
  let stale = 0;
  let awaitingReply = 0;
  let applied = 0;
  for (const item of workspace.review.items) {
    const s = itemState(item, activity.get(item.id));
    if (s.status === "open") open++;
    else if (s.status === "clarified") {
      clarified++;
      if (s.applied) applied++;
    } else stale++;
    if (s.awaitingReply) awaitingReply++;
  }
  return {
    projectTitle: ctx.config.title,
    severities: ctx.config.severities,
    documentCount: workspace.documents.filter((d) => !reviewPaths.has(d.path)).length,
    reviewCount: workspace.reviews.length,
    assetCount: workspace.assets.length,
    revisions: ctx.config.revisions.map((r) => ({ id: r.id, label: r.label, dir: r.dir })),
    summary: {
      total: workspace.review.items.length,
      open,
      clarified,
      stale,
      awaitingReply,
      applied,
      unappliedClarified: clarified - applied,
    },
    transport: meta.transport,
    auth: meta.auth,
    capabilities: meta.capabilities,
  };
}

export async function listAssets(ctx: McpContext) {
  const workspace = await getWorkspace(ctx);
  return {
    projectTitle: ctx.config.title,
    total: workspace.assets.length,
    assets: workspace.assets.map((asset) => ({
      path: asset.path,
      mime: asset.mime,
      kind: asset.kind,
      size: asset.size,
      url: assetHref(asset.path),
    })),
  };
}

export async function getAsset(
  ctx: McpContext,
  input: { path: string; includeImageData?: boolean },
): Promise<{
  metadata: {
    path: string;
    mime: string;
    kind: string;
    size: number;
    url: string;
    imageDataIncluded: boolean;
    note?: string;
  };
  image?: { data: string; mimeType: string };
}> {
  const trimmed = input.path.trim();
  if (!trimmed) throw new QueryError("Asset path must not be empty", { code: "INVALID_INPUT" });
  const workspace = await getWorkspace(ctx);
  const asset = workspace.resolveAsset(trimmed);
  if (!asset) throw new QueryError(`Asset "${trimmed}" not found`, { code: "NOT_FOUND" });
  const wantImage = input.includeImageData !== false && asset.kind === "image";
  if (wantImage && asset.size <= MAX_INLINE_IMAGE_BYTES) {
    const buf = await readFile(resolve(ctx.config.root, asset.path));
    return {
      metadata: {
        path: asset.path,
        mime: asset.mime,
        kind: asset.kind,
        size: asset.size,
        url: assetHref(asset.path),
        imageDataIncluded: true,
      },
      image: { data: buf.toString("base64"), mimeType: asset.mime },
    };
  }
  return {
    metadata: {
      path: asset.path,
      mime: asset.mime,
      kind: asset.kind,
      size: asset.size,
      url: assetHref(asset.path),
      imageDataIncluded: false,
      ...(wantImage && asset.size > MAX_INLINE_IMAGE_BYTES
        ? {
            note: `图片大小 (${asset.size} B) 超过内联上限 (${MAX_INLINE_IMAGE_BYTES} B)，仅返回元数据`,
          }
        : {}),
    },
  };
}

export interface ActivityFeedEvent {
  type: "clarification" | "comment" | "retraction" | "discussion_ack" | "resolution" | "assignment";
  id: number;
  itemId: string;
  itemTitle?: string;
  actor: string;
  username?: string;
  role?: Role;
  summary: string;
  createdAt: string;
}

interface ActivityCursor {
  entryId: number;
  ackId: number;
  resolutionId: number;
  assignmentId: number;
  retractedAt: string;
  retractedEntryId: number;
}

const ActivityCursorSchema = z.object({
  entryId: z.number().int().min(0),
  ackId: z.number().int().min(0),
  resolutionId: z.number().int().min(0),
  assignmentId: z.number().int().min(0),
  retractedAt: z.string(),
  retractedEntryId: z.number().int().min(0),
});

function encodeActivityCursor(cursor: ActivityCursor): string {
  return `v1:${Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")}`;
}

function decodeActivityCursor(raw: string): ActivityCursor {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("v1:")) {
    throw new QueryError("Invalid activity cursor format", { code: "INVALID_INPUT" });
  }
  try {
    const json = Buffer.from(trimmed.slice(3), "base64url").toString("utf8");
    const parsed = ActivityCursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success) {
      throw new QueryError("Invalid activity cursor payload", { code: "INVALID_INPUT" });
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof QueryError) throw error;
    throw new QueryError("Invalid activity cursor encoding", { code: "INVALID_INPUT" });
  }
}

export async function listActivity(
  ctx: McpContext,
  input: { afterEntryId?: number; cursor?: string; limit?: number } = {},
) {
  const parsedCursor = input.cursor ? decodeActivityCursor(input.cursor) : undefined;
  const [workspace, allEntries, allResolutions, allAcks, allAssignments] = await Promise.all([
    getWorkspace(ctx),
    ctx.entries.all(),
    ctx.entries.allResolutions(),
    ctx.entries.allDiscussionAcks(),
    ctx.entries.allAssignments(),
  ]);
  const titleById = new Map(workspace.review.items.map((item) => [item.id, item.title]));
  const events: ActivityFeedEvent[] = [];

  let afterEntryCutoffTime: string | undefined;
  if (!parsedCursor && input.afterEntryId !== undefined && input.afterEntryId > 0) {
    const exact = allEntries.find((e) => e.id === input.afterEntryId);
    if (exact) {
      afterEntryCutoffTime = exact.createdAt;
    } else {
      for (const e of allEntries) {
        if (
          e.id <= input.afterEntryId &&
          (!afterEntryCutoffTime || e.createdAt > afterEntryCutoffTime)
        ) {
          afterEntryCutoffTime = e.createdAt;
        }
      }
    }
  }

  let latestEntryId = 0;
  let latestRetractedAt = "";
  let latestRetractedEntryId = 0;
  for (const entry of allEntries) {
    if (entry.id > latestEntryId) latestEntryId = entry.id;
    if (entry.retracted) {
      const rAt = entry.retracted.createdAt;
      if (
        rAt > latestRetractedAt ||
        (rAt === latestRetractedAt && entry.id > latestRetractedEntryId)
      ) {
        latestRetractedAt = rAt;
        latestRetractedEntryId = entry.id;
      }
    }
  }
  const latestAckId = allAcks.reduce((max, a) => (a.id > max ? a.id : max), 0);
  const latestResolutionId = allResolutions.reduce((max, r) => (r.id > max ? r.id : max), 0);
  const latestAssignmentId = allAssignments.reduce((max, a) => (a.id > max ? a.id : max), 0);

  for (const entry of allEntries) {
    if (entry.retracted) {
      if (parsedCursor) {
        const rAt = entry.retracted.createdAt;
        const isAfter =
          rAt > parsedCursor.retractedAt ||
          (rAt === parsedCursor.retractedAt && entry.id > parsedCursor.retractedEntryId);
        if (!isAfter) continue;
      } else if (input.afterEntryId !== undefined) {
        const isNewEntry = entry.id > input.afterEntryId;
        const isLaterRetraction =
          afterEntryCutoffTime !== undefined && entry.retracted.createdAt > afterEntryCutoffTime;
        if (!isNewEntry && !isLaterRetraction) continue;
      }
      events.push({
        type: "retraction",
        id: entry.id,
        itemId: entry.itemId,
        itemTitle: titleById.get(entry.itemId),
        actor: entry.retracted.by.displayName,
        username: entry.retracted.by.username,
        role: entry.retracted.by.role,
        summary: `撤回评论 #${entry.id}`,
        createdAt: entry.retracted.createdAt,
      });
    } else {
      if (parsedCursor) {
        if (entry.id <= parsedCursor.entryId) continue;
      } else if (input.afterEntryId !== undefined && entry.id <= input.afterEntryId) {
        continue;
      }
      events.push({
        type: entry.kind,
        id: entry.id,
        itemId: entry.itemId,
        itemTitle: titleById.get(entry.itemId),
        actor: entry.author.displayName,
        username: entry.author.username,
        role: entry.author.role,
        summary: entry.body.slice(0, 200),
        createdAt: entry.createdAt,
      });
    }
  }

  for (const ack of allAcks) {
    if (parsedCursor) {
      if (ack.id <= parsedCursor.ackId) continue;
    } else if (input.afterEntryId !== undefined && input.afterEntryId > 0) {
      if (afterEntryCutoffTime === undefined || ack.createdAt <= afterEntryCutoffTime) continue;
    }
    events.push({
      type: "discussion_ack",
      id: ack.id,
      itemId: ack.itemId,
      itemTitle: titleById.get(ack.itemId),
      actor: ack.by.displayName,
      username: ack.by.username,
      role: ack.by.role,
      summary: ack.note
        ? `标记已答复（针对 #${ack.afterEntryId}）：${ack.note}`
        : `标记已答复（针对 #${ack.afterEntryId}）`,
      createdAt: ack.createdAt,
    });
  }

  for (const res of allResolutions) {
    if (parsedCursor) {
      if (res.id <= parsedCursor.resolutionId) continue;
    } else if (input.afterEntryId !== undefined && input.afterEntryId > 0) {
      if (afterEntryCutoffTime === undefined || res.createdAt <= afterEntryCutoffTime) continue;
    }
    events.push({
      type: "resolution",
      id: res.id,
      itemId: res.itemId,
      itemTitle: titleById.get(res.itemId),
      actor: res.actor,
      ...(res.by ? { username: res.by.username, role: res.by.role } : {}),
      summary: `${RESOLUTION_LABELS[res.action]}（澄清 #${res.clarificationId}）${res.note ? `：${res.note}` : ""}`,
      createdAt: res.createdAt,
    });
  }

  for (const assign of allAssignments) {
    if (parsedCursor) {
      if (assign.id <= parsedCursor.assignmentId) continue;
    } else if (input.afterEntryId !== undefined && input.afterEntryId > 0) {
      if (afterEntryCutoffTime === undefined || assign.createdAt <= afterEntryCutoffTime) continue;
    }
    const summary = assign.assignee
      ? assign.assignee.id === assign.assignedBy.id
        ? "认领了条目"
        : `将条目指派给 ${assign.assignee.displayName}`
      : "释放了条目认领";
    events.push({
      type: "assignment",
      id: assign.id,
      itemId: assign.itemId,
      itemTitle: titleById.get(assign.itemId),
      actor: assign.assignedBy.displayName,
      username: assign.assignedBy.username,
      role: assign.assignedBy.role,
      summary,
      createdAt: assign.createdAt,
    });
  }

  events.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  const nextCursor = encodeActivityCursor({
    entryId: latestEntryId,
    ackId: latestAckId,
    resolutionId: latestResolutionId,
    assignmentId: latestAssignmentId,
    retractedAt: latestRetractedAt,
    retractedEntryId: latestRetractedEntryId,
  });
  return {
    total: events.length,
    latestEntryId,
    nextCursor,
    events: events.slice(0, limit),
  };
}

export async function searchDocuments(
  ctx: McpContext,
  input: { q: string; rev?: string; limit?: number },
) {
  const terms = input.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length)
    throw new QueryError("Search query q must not be empty", { code: "INVALID_INPUT" });
  const workspace = await getWorkspace(ctx);
  if (input.rev && input.rev !== "baseline") assertRevisionId(ctx.config, input.rev);
  const res = searchWorkspaceDocuments(ctx.config, workspace, {
    q: input.q,
    rev: input.rev,
    limit: input.limit,
    includeReviews: false,
  });
  return {
    query: res.query,
    rev: res.rev,
    totalMatches: res.totalMatches,
    ...(res.truncated ? { truncated: true } : {}),
    documents: res.documents.map(({ path, title, sourcePath, matches }) => ({
      path,
      title,
      sourcePath,
      matches,
    })),
  };
}
