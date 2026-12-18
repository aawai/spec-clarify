import { randomBytes } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import MarkdownIt, { type MarkdownIt as MarkdownItInstance } from "markdown-it";
import { readImageDimensions, type ImageDimensions } from "./assets.js";
import { itemState, STATUS_LABELS, STATUSES, type ItemStatus } from "./clarification.js";
import type { AssetFile, Workspace } from "./project.js";
import {
  buildSearchContextMap,
  matchesItemFilter,
  type InvolvementFilter,
} from "./query-filter.js";
import { splitNumberedField } from "./render/field-list.js";
import type { Review, ReviewGroup, ReviewItem } from "./review/model.js";
import {
  commentNeedsReply,
  ENTRY_LABELS,
  RESOLUTION_LABELS,
  type ItemAssignment,
  type DiscussionAck,
  type Entry,
  type ItemActivity,
  type Resolution,
} from "./store/entries.js";
import { ROLE_LABELS } from "./store/users.js";

function tableCell(text: string): string {
  return text.replace(/\r?\n/g, "<br>").replace(/(?<!\\)\|/g, "\\|");
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

const TIME_FORMAT = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });

/** `YYYY-MM-DD HH:mm` in the server's time zone (`TZ`), shared by the site and the export. */
export function formatTime(iso: string): string {
  return TIME_FORMAT.format(new Date(iso));
}

export interface ExportFilenameOptions {
  title: string;
  format: ExportFormat;
  generatedAt: Date;
  filtered?: boolean;
  selfContained?: boolean;
}

export interface ExportFilenameResult {
  filename: string;
  asciiFallback: string;
}

const WINDOWS_RESERVED_FILENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const MAX_EXPORT_TITLE_CODEPOINTS = 60;

function formatExportFilenameStamp(generatedAt: Date): string {
  const formatted = formatTime(generatedAt.toISOString());
  const match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(formatted);
  if (match) {
    return `${match[1]}${match[2]}${match[3]}-${match[4]}${match[5]}`;
  }
  const iso = generatedAt.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

function sanitizeExportFilenameTitle(rawTitle: string): string {
  const cleaned = rawTitle
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/[\s-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  const truncated = Array.from(cleaned)
    .slice(0, MAX_EXPORT_TITLE_CODEPOINTS)
    .join("")
    .replace(/[-.]+$/g, "");
  if (!truncated || WINDOWS_RESERVED_FILENAME_RE.test(truncated)) return "";
  return truncated;
}

/**
 * Builds a descriptive download filename (`<title>-澄清纪要[-筛选][-自包含]-YYYYMMDD-HHmm.<ext>`)
 * along with a clean ASCII fallback for RFC 5987 `Content-Disposition`.
 */
export function buildExportFilename(options: ExportFilenameOptions): ExportFilenameResult {
  const stamp = formatExportFilenameStamp(options.generatedAt);
  const safeTitle = sanitizeExportFilenameTitle(options.title);
  const isSelfContainedMd = Boolean(options.selfContained && options.format === "md");

  const parts = safeTitle
    ? safeTitle.includes("澄清")
      ? [safeTitle]
      : [safeTitle, "澄清纪要"]
    : ["澄清纪要"];
  if (options.filtered) parts.push("筛选");
  if (isSelfContainedMd) parts.push("自包含");
  parts.push(stamp);

  const asciiParts = ["clarifications"];
  if (options.filtered) asciiParts.push("filtered");
  if (isSelfContainedMd) asciiParts.push("full");
  asciiParts.push(stamp);

  return {
    filename: `${parts.join("-")}.${options.format}`,
    asciiFallback: `${asciiParts.join("-")}.${options.format}`,
  };
}

export type ExportFormat = "md" | "json" | "csv" | "html";
export type ExportFilterStatus = ItemStatus | "awaiting" | "pending" | "all";

export interface ExportFilter {
  status?: ExportFilterStatus;
  group?: string;
  applied?: boolean;
  severity?: string;
  assignee?: string;
  involvement?: InvolvementFilter;
  currentUsername?: string;
  q?: string;
}

export interface ExportResult {
  markdown: string;
  itemCount: number;
}

export interface FormattedExportResult {
  content: string;
  format: ExportFormat;
  itemCount: number;
}

export interface ExportImageContext {
  /** Item or group default document name/path (may be a short name like `spec.md`). */
  defaultDocument?: string;
  /** Review document path where the item is defined (e.g. `review.md`). */
  reviewSource?: string;
}

export type ExportImageResolver = (src: string, context?: ExportImageContext) => string | undefined;

export interface ExportInput {
  title: string;
  /** Paths of the review documents the items come from. */
  sources: string[];
  review: Review;
  /** Every entry, in ID order per item. */
  entries: Entry[];
  activity: Map<string, ItemActivity>;
  resolutions?: Resolution[];
  discussionAcks?: DiscussionAck[];
  assignments?: ItemAssignment[];
  generatedAt: Date;
  /** Optional filter subset; omitted exports the entire project including removed items. */
  filter?: ExportFilter;
  /** When true, Markdown export uses readable per-item sections including original review description. */
  selfContained?: boolean;
  /** Optional severity scale from project config for tiered badge rendering in HTML export. */
  severities?: readonly string[];
  /** Optional resolver turning local Markdown image `src` into inline `data:` URIs for offline HTML export. */
  resolveImageDataUri?: ExportImageResolver;
}

const FILTER_STATUS_LABELS: Record<ExportFilterStatus, string> = {
  ...STATUS_LABELS,
  awaiting: "待回复",
  pending: "待处理",
  all: "全部",
};

function hasActiveExportFilter(filter: ExportFilter | undefined): boolean {
  return Boolean(
    filter &&
    ((filter.status && filter.status !== "all") ||
      filter.group ||
      filter.applied !== undefined ||
      filter.severity ||
      filter.assignee ||
      filter.involvement ||
      filter.q),
  );
}

function describeExportFilter(filter: ExportFilter | undefined): string[] {
  if (!filter) return [];
  const parts: string[] = [];
  if (filter.status && filter.status !== "all") {
    parts.push(`状态=${FILTER_STATUS_LABELS[filter.status]}`);
  }
  if (filter.group) parts.push(`分组=${filter.group}`);
  if (filter.applied !== undefined) parts.push(`落地=${filter.applied ? "已落地" : "未落地"}`);
  if (filter.severity)
    parts.push(`严重度=${filter.severity === "none" ? "无严重度" : filter.severity}`);
  if (filter.assignee) {
    const label =
      filter.assignee === "mine"
        ? "我负责"
        : filter.assignee === "unassigned"
          ? "未认领"
          : filter.assignee;
    parts.push(`负责人=${label}`);
  }
  if (filter.involvement) {
    parts.push(`与我相关=${filter.involvement === "mentioned" ? "提到我" : "我参与"}`);
  }
  if (filter.q) parts.push(`关键词=${filter.q}`);
  return parts;
}

interface ResolvedExportScope {
  hasFilter: boolean;
  byItem: Map<string, Entry[]>;
  entryById: Map<number, Entry>;
  resolutionsByItem: Map<string, Resolution[]>;
  acksByItem: Map<string, DiscussionAck[]>;
  assignmentsByItem: Map<string, ItemAssignment[]>;
  includedItems: ReviewItem[];
  includedGroups: ReviewGroup[];
  orphanedIds: string[];
  stateOf: (item: ReviewItem) => ReturnType<typeof itemState>;
}

function resolveExportScope(input: ExportInput): ResolvedExportScope {
  const { review, activity } = input;
  const byItem = new Map<string, Entry[]>();
  const entryById = new Map<number, Entry>();
  for (const entry of input.entries) {
    entryById.set(entry.id, entry);
    const list = byItem.get(entry.itemId);
    if (list) list.push(entry);
    else byItem.set(entry.itemId, [entry]);
  }
  const resolutionsByItem = new Map<string, Resolution[]>();
  for (const res of input.resolutions ?? []) {
    const list = resolutionsByItem.get(res.itemId);
    if (list) list.push(res);
    else resolutionsByItem.set(res.itemId, [res]);
  }
  const acksByItem = new Map<string, DiscussionAck[]>();
  for (const ack of input.discussionAcks ?? []) {
    const list = acksByItem.get(ack.itemId);
    if (list) list.push(ack);
    else acksByItem.set(ack.itemId, [ack]);
  }
  const assignmentsByItem = new Map<string, ItemAssignment[]>();
  for (const assignment of input.assignments ?? []) {
    const list = assignmentsByItem.get(assignment.itemId);
    if (list) list.push(assignment);
    else assignmentsByItem.set(assignment.itemId, [assignment]);
  }

  const stateCache = new Map<string, ReturnType<typeof itemState>>();
  const stateOf = (item: ReviewItem) => {
    let cached = stateCache.get(item.id);
    if (!cached) {
      cached = itemState(item, activity.get(item.id));
      stateCache.set(item.id, cached);
    }
    return cached;
  };

  const hasFilter = hasActiveExportFilter(input.filter);
  const needSearchContext = Boolean(hasFilter && (input.filter?.q || input.filter?.involvement));
  const searchContexts = needSearchContext ? buildSearchContextMap(input.entries) : undefined;
  const includedItems = hasFilter
    ? review.items.filter((item) =>
        matchesItemFilter(
          item,
          stateOf(item),
          activity.get(item.id),
          input.filter!,
          searchContexts?.get(item.id),
        ),
      )
    : review.items;
  const includedGroups = hasFilter
    ? review.groups.filter((group) => includedItems.some((item) => item.group === group))
    : review.groups;

  let orphanedIds: string[] = [];
  if (!hasFilter) {
    const known = new Set(review.items.map((item) => item.id));
    const orphanSet = new Set<string>([
      ...byItem.keys(),
      ...resolutionsByItem.keys(),
      ...acksByItem.keys(),
      ...assignmentsByItem.keys(),
    ]);
    orphanedIds = [...orphanSet].filter((id) => !known.has(id)).sort();
  }

  return {
    hasFilter,
    byItem,
    entryById,
    resolutionsByItem,
    acksByItem,
    assignmentsByItem,
    includedItems,
    includedGroups,
    orphanedIds,
    stateOf,
  };
}

type TimelineEvent =
  | { kind: "entry"; time: string; id: number; entry: Entry }
  | { kind: "ack"; time: string; id: number; ack: DiscussionAck }
  | { kind: "resolution"; time: string; id: number; resolution: Resolution }
  | { kind: "assignment"; time: string; id: number; assignment: ItemAssignment };

function buildSortedTimelineEvents(
  history: readonly Entry[] | undefined,
  itemResolutions: readonly Resolution[] | undefined,
  itemAcks: readonly DiscussionAck[] | undefined,
  itemItemAssignments: readonly ItemAssignment[] | undefined,
): TimelineEvent[] {
  const eventOrder = { entry: 0, ack: 1, resolution: 2, assignment: 3 } as const;
  const events: TimelineEvent[] = [
    ...(history ?? []).map((entry) => ({
      kind: "entry" as const,
      time: entry.createdAt,
      id: entry.id,
      entry,
    })),
    ...(itemAcks ?? []).map((ack) => ({
      kind: "ack" as const,
      time: ack.createdAt,
      id: ack.id,
      ack,
    })),
    ...(itemResolutions ?? []).map((resolution) => ({
      kind: "resolution" as const,
      time: resolution.createdAt,
      id: resolution.id,
      resolution,
    })),
    ...(itemItemAssignments ?? []).map((assignment) => ({
      kind: "assignment" as const,
      time: assignment.createdAt,
      id: assignment.id,
      assignment,
    })),
  ];
  events.sort((a, b) => {
    const cmp = a.time.localeCompare(b.time);
    if (cmp !== 0) return cmp;
    if (a.kind !== b.kind) return eventOrder[a.kind] - eventOrder[b.kind];
    return a.id - b.id;
  });
  return events;
}

/**
 * Clarification record with metadata (e.g. actual exported item count after filtering).
 */
export function renderExportWithMeta(input: ExportInput): ExportResult {
  const { activity } = input;
  const scope = resolveExportScope(input);
  const {
    hasFilter,
    byItem,
    entryById,
    resolutionsByItem,
    acksByItem,
    assignmentsByItem,
    includedItems,
    includedGroups,
    orphanedIds,
    stateOf,
  } = scope;

  const replyLabel = (entry: Entry) => {
    if (entry.replyToId === undefined) return "";
    const target = entryById.get(entry.replyToId);
    if (!target) return `（回复 #${entry.replyToId}）`;
    return target.retracted
      ? `（回复 ${target.author.displayName} #${target.id}，原评论已撤回）`
      : `（回复 ${target.author.displayName} #${target.id}）`;
  };
  const retractedLine = (entry: Entry) => {
    const retracted = entry.retracted!;
    const actor = retracted.by.id === entry.author.id ? "本人" : retracted.by.displayName;
    return `- ${formatTime(entry.createdAt)} #${entry.id} ${entry.author.displayName} ${ENTRY_LABELS[entry.kind]}（已由 ${actor} 于 ${formatTime(retracted.createdAt)} 撤回）`;
  };

  const renderTimeline = (
    history: readonly Entry[] | undefined,
    itemResolutions: readonly Resolution[] | undefined,
    itemAcks: readonly DiscussionAck[] | undefined,
    itemItemAssignments: readonly ItemAssignment[] | undefined,
    currentDigest?: string,
  ): string[] => {
    const events = buildSortedTimelineEvents(
      history,
      itemResolutions,
      itemAcks,
      itemItemAssignments,
    );
    const lines: string[] = [];
    for (const ev of events) {
      if (ev.kind === "entry") {
        const entry = ev.entry;
        if (entry.retracted) {
          lines.push(retractedLine(entry));
          continue;
        }
        const needsReplyTag =
          entry.kind === "comment" && commentNeedsReply(entry) ? "（待回复）" : "";
        const stale =
          currentDigest !== undefined && entry.itemDigest !== currentDigest
            ? "（基于历史版本）"
            : "";
        const quoted = entry.body.split(/\r?\n/).map((line) => `  > ${line}`);
        lines.push(
          `- ${formatTime(entry.createdAt)} #${entry.id} ${entry.author.displayName} ${ENTRY_LABELS[entry.kind]}${needsReplyTag}${replyLabel(entry)}${stale}：`,
          ...quoted,
        );
      } else if (ev.kind === "ack") {
        const ack = ev.ack;
        const noteSuffix = ack.note ? `：${ack.note}` : "";
        lines.push(
          `- ${formatTime(ack.createdAt)} ${ack.by.displayName} 标记已答复（结论不变，针对追问 #${ack.afterEntryId}）${noteSuffix}`,
        );
      } else if (ev.kind === "resolution") {
        const res = ev.resolution;
        const noteSuffix = res.note ? `：${res.note}` : "";
        lines.push(
          `- ${formatTime(res.createdAt)} ${res.actor} ${RESOLUTION_LABELS[res.action]}（针对澄清 #${res.clarificationId}）${noteSuffix}`,
        );
      } else {
        const assignment = ev.assignment;
        const actionText = assignment.assignee
          ? assignment.assignee.id === assignment.assignedBy.id
            ? "认领了该条目"
            : `将条目指派给 ${assignment.assignee.displayName}`
          : "释放了认领";
        lines.push(
          `- ${formatTime(assignment.createdAt)} ${assignment.assignedBy.displayName} ${actionText}`,
        );
      }
    }
    return lines;
  };

  const filterNote = hasFilter ? "（已按筛选条件导出子集）" : "";
  const filterParts = describeExportFilter(input.filter);
  const out: string[] = [
    `# ${input.title} 澄清记录${filterNote}`,
    "",
    `> 依据审核文档（${input.sources.map((source) => `\`${source}\``).join("、")}）与系统记录生成，导出时间：${formatTime(input.generatedAt.toISOString())}。${input.selfContained ? "本文件为自包含模式（含原始审核意见摘要）。" : "条目描述以审核文档为准。"}`,
  ];
  if (filterParts.length > 0) {
    out.push(`> 筛选条件：${filterParts.join(" · ")}`);
  }
  out.push(
    "",
    "## 汇总",
    "",
    `| 分组 | 条目数 | ${STATUSES.map((status) => STATUS_LABELS[status]).join(" | ")} | 待处理 | 待回复 | 已落地 | 待落地 |`,
    `| --- | --- | ${STATUSES.map(() => "---").join(" | ")} | --- | --- | --- | --- |`,
  );

  let totalCount = 0;
  const totalByStatus = STATUSES.map(() => 0);
  let totalPending = 0;
  let totalAwaiting = 0;
  let totalApplied = 0;
  let totalUnappliedClarified = 0;

  for (const group of includedGroups) {
    const items = includedItems.filter((item) => item.group === group);
    const states = items.map((item) => stateOf(item));
    const counts = STATUSES.map((status) => states.filter((s) => s.status === status).length);
    const pending = states.filter(
      (s) => s.status === "open" || s.status === "stale" || s.awaitingReply,
    ).length;
    const awaiting = states.filter((s) => s.awaitingReply).length;
    const applied = states.filter((s) => s.applied).length;
    const unappliedClarified = states.filter((s) => s.status === "clarified" && !s.applied).length;
    totalCount += items.length;
    counts.forEach((n, idx) => {
      totalByStatus[idx] = (totalByStatus[idx] ?? 0) + n;
    });
    totalPending += pending;
    totalAwaiting += awaiting;
    totalApplied += applied;
    totalUnappliedClarified += unappliedClarified;
    out.push(
      `| ${tableCell(group.title)} | ${items.length} | ${counts.join(" | ")} | ${pending} | ${awaiting} | ${applied} | ${unappliedClarified} |`,
    );
  }
  if (includedGroups.length > 1) {
    out.push(
      `| **合计** | ${totalCount} | ${totalByStatus.join(" | ")} | ${totalPending} | ${totalAwaiting} | ${totalApplied} | ${totalUnappliedClarified} |`,
    );
  }

  for (const group of includedGroups) {
    const items = includedItems.filter((item) => item.group === group);
    out.push("", `## ${group.title}`);
    if (input.selfContained) {
      for (const item of items) {
        const { status, awaitingReply, applied } = stateOf(item);
        const itemActivity = activity.get(item.id);
        const clarification = itemActivity?.latestClarification;
        const assignee = itemActivity?.latestAssignment?.assignee;
        const metaParts = [
          `状态：${STATUS_LABELS[status]}${awaitingReply ? "（待回复）" : ""}${applied ? "（已落地）" : ""}`,
          item.severity ? `严重度：${item.severity}` : undefined,
          assignee ? `负责人：${assignee.displayName}` : undefined,
          `来源：\`${item.group.source}:${item.line}\``,
        ].filter(Boolean);
        out.push(
          "",
          `### ${item.id} ${item.title.replace(/\r?\n/g, " ")}`,
          "",
          metaParts.join(" · "),
        );

        if (item.fields.length > 0 || item.body) {
          out.push("", "#### 审核意见", "");
          for (const field of item.fields) {
            out.push(`- **${field.label}**：${field.value}`);
          }
          if (item.body) {
            if (item.fields.length > 0) out.push("");
            out.push(item.body);
          }
        }

        out.push("", "#### 当前澄清", "");
        if (clarification) {
          out.push(
            `> ${clarification.author.displayName} · ${formatTime(clarification.createdAt)}（#${clarification.id}）`,
            "",
            clarification.body,
          );
        } else {
          out.push("_尚未澄清_");
        }

        const timeline = renderTimeline(
          byItem.get(item.id),
          resolutionsByItem.get(item.id),
          acksByItem.get(item.id),
          assignmentsByItem.get(item.id),
          item.digest,
        );
        if (timeline.length > 0) {
          out.push("", "#### 记录时间线", "", ...timeline);
        }
      }
      continue;
    }

    out.push(
      "",
      "| 编号 | 严重度 | 标题 | 负责人 | 状态 | 当前澄清 | 澄清人 / 时间 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const item of items) {
      const { status, awaitingReply, applied } = stateOf(item);
      const itemActivity = activity.get(item.id);
      const clarification = itemActivity?.latestClarification;
      const assignee = itemActivity?.latestAssignment?.assignee;
      out.push(
        `| ${item.id} | ${tableCell(item.severity ?? "")} | ${tableCell(item.title)} | ${tableCell(assignee?.displayName ?? "")} | ${STATUS_LABELS[status]}${awaitingReply ? "（待回复）" : ""}${applied ? "（已落地）" : ""} | ${tableCell(
          clarification?.body ?? "",
        )} | ${
          clarification
            ? `${tableCell(clarification.author.displayName)} / ${formatTime(clarification.createdAt)}`
            : ""
        } |`,
      );
    }
    for (const item of items) {
      const timeline = renderTimeline(
        byItem.get(item.id),
        resolutionsByItem.get(item.id),
        acksByItem.get(item.id),
        assignmentsByItem.get(item.id),
        item.digest,
      );
      if (timeline.length === 0) continue;
      out.push("", `### ${item.id} ${item.title.replace(/\r?\n/g, " ")}`, "");
      out.push(...timeline);
    }
  }

  // Records are never dropped: full exports keep history of items removed from the review here.
  if (!hasFilter && orphanedIds.length > 0) {
    out.push("", "## 已从审核文档移除的条目");
    for (const id of orphanedIds) {
      out.push("", `### ${id}`, "");
      out.push(
        ...renderTimeline(
          byItem.get(id),
          resolutionsByItem.get(id),
          acksByItem.get(id),
          assignmentsByItem.get(id),
        ),
      );
    }
  }
  return {
    markdown: `${out.join("\n")}\n`,
    itemCount: includedItems.length,
  };
}

/**
 * Clarification record: a status summary per group, a table of every item with its current
 * clarification, then the full history of every item that has entries.
 */
export function renderExport(input: ExportInput): string {
  return renderExportWithMeta(input).markdown;
}

function serializeTimelineEvents(
  history: readonly Entry[] | undefined,
  itemResolutions: readonly Resolution[] | undefined,
  itemAcks: readonly DiscussionAck[] | undefined,
  itemItemAssignments: readonly ItemAssignment[] | undefined,
) {
  return buildSortedTimelineEvents(history, itemResolutions, itemAcks, itemItemAssignments).map(
    (ev) => {
      if (ev.kind === "entry") {
        const e = ev.entry;
        return {
          type: e.kind,
          id: e.id,
          createdAt: e.createdAt,
          author: {
            username: e.author.username,
            displayName: e.author.displayName,
            role: e.author.role,
          },
          body: e.retracted ? null : e.body,
          needsReply: e.kind === "comment" ? commentNeedsReply(e) : false,
          replyToId: e.replyToId ?? null,
          itemDigest: e.itemDigest,
          retracted: e.retracted
            ? {
                at: e.retracted.createdAt,
                by: {
                  username: e.retracted.by.username,
                  displayName: e.retracted.by.displayName,
                },
              }
            : null,
        };
      }
      if (ev.kind === "ack") {
        return {
          type: "discussion_ack" as const,
          id: ev.ack.id,
          createdAt: ev.ack.createdAt,
          afterEntryId: ev.ack.afterEntryId,
          by: {
            username: ev.ack.by.username,
            displayName: ev.ack.by.displayName,
            role: ev.ack.by.role,
          },
          note: ev.ack.note ?? null,
        };
      }
      if (ev.kind === "resolution") {
        return {
          type: "resolution" as const,
          id: ev.resolution.id,
          createdAt: ev.resolution.createdAt,
          action: ev.resolution.action,
          clarificationId: ev.resolution.clarificationId,
          actor: ev.resolution.actor,
          by: ev.resolution.by
            ? {
                username: ev.resolution.by.username,
                displayName: ev.resolution.by.displayName,
                role: ev.resolution.by.role,
              }
            : null,
          note: ev.resolution.note ?? null,
        };
      }
      return {
        type: "assignment" as const,
        id: ev.assignment.id,
        createdAt: ev.assignment.createdAt,
        assignee: ev.assignment.assignee
          ? {
              username: ev.assignment.assignee.username,
              displayName: ev.assignment.assignee.displayName,
            }
          : null,
        assignedBy: {
          username: ev.assignment.assignedBy.username,
          displayName: ev.assignment.assignedBy.displayName,
        },
      };
    },
  );
}

/** Renders structured JSON export with schemaVersion, summary, items, and removedItems. */
export function renderExportJsonWithMeta(input: ExportInput): FormattedExportResult {
  const scope = resolveExportScope(input);
  const {
    hasFilter,
    byItem,
    resolutionsByItem,
    acksByItem,
    assignmentsByItem,
    includedItems,
    includedGroups,
    orphanedIds,
    stateOf,
  } = scope;

  const byStatus: Record<ItemStatus, number> = { open: 0, clarified: 0, stale: 0 };
  let pending = 0;
  let awaitingReply = 0;
  let applied = 0;
  let unappliedClarified = 0;

  const groupSummaries = includedGroups.map((group) => {
    const groupItems = includedItems.filter((item) => item.group === group);
    const groupStatus: Record<ItemStatus, number> = { open: 0, clarified: 0, stale: 0 };
    let groupPending = 0;
    let groupAwaiting = 0;
    let groupApplied = 0;
    let groupUnapplied = 0;
    for (const item of groupItems) {
      const s = stateOf(item);
      groupStatus[s.status]++;
      byStatus[s.status]++;
      if (s.status === "open" || s.status === "stale" || s.awaitingReply) {
        groupPending++;
        pending++;
      }
      if (s.awaitingReply) {
        groupAwaiting++;
        awaitingReply++;
      }
      if (s.applied) {
        groupApplied++;
        applied++;
      }
      if (s.status === "clarified" && !s.applied) {
        groupUnapplied++;
        unappliedClarified++;
      }
    }
    return {
      key: group.key,
      title: group.title,
      source: group.source,
      total: groupItems.length,
      byStatus: groupStatus,
      pending: groupPending,
      awaitingReply: groupAwaiting,
      applied: groupApplied,
      unappliedClarified: groupUnapplied,
    };
  });

  const items = includedItems.map((item) => {
    const s = stateOf(item);
    const act = input.activity.get(item.id);
    const latestClar = act?.latestClarification;
    const latestRes = act?.latestResolution;
    const assignee = act?.latestAssignment?.assignee;
    const history = byItem.get(item.id) ?? [];
    const activeCommentCount = history.filter((e) => e.kind === "comment" && !e.retracted).length;
    return {
      id: item.id,
      title: item.title,
      group: { key: item.group.key, title: item.group.title, source: item.group.source },
      line: item.line,
      severity: item.severity ?? null,
      status: s.status,
      statusLabel: STATUS_LABELS[s.status],
      awaitingReply: s.awaitingReply,
      applied: s.applied,
      digest: item.digest,
      fields: item.fields,
      body: item.body ?? null,
      assignee: assignee
        ? { username: assignee.username, displayName: assignee.displayName }
        : null,
      latestClarification: latestClar
        ? {
            id: latestClar.id,
            body: latestClar.body,
            createdAt: latestClar.createdAt,
            author: {
              username: latestClar.author.username,
              displayName: latestClar.author.displayName,
              role: latestClar.author.role,
            },
          }
        : null,
      latestResolution: latestRes
        ? {
            id: latestRes.id,
            action: latestRes.action,
            clarificationId: latestRes.clarificationId,
            actor: latestRes.actor,
            note: latestRes.note ?? null,
            createdAt: latestRes.createdAt,
          }
        : null,
      commentCount: activeCommentCount,
      timeline: serializeTimelineEvents(
        byItem.get(item.id),
        resolutionsByItem.get(item.id),
        acksByItem.get(item.id),
        assignmentsByItem.get(item.id),
      ),
    };
  });

  const removedItems = orphanedIds.map((id) => ({
    id,
    timeline: serializeTimelineEvents(
      byItem.get(id),
      resolutionsByItem.get(id),
      acksByItem.get(id),
      assignmentsByItem.get(id),
    ),
  }));

  const payload = {
    schemaVersion: 1,
    generatedAt: input.generatedAt.toISOString(),
    title: input.title,
    sources: input.sources,
    filter: hasFilter ? (input.filter ?? null) : null,
    summary: {
      total: includedItems.length,
      byStatus,
      pending,
      awaitingReply,
      applied,
      unappliedClarified,
      groups: groupSummaries,
    },
    items,
    removedItems,
  };

  return {
    content: `${JSON.stringify(payload, null, 2)}\n`,
    format: "json",
    itemCount: includedItems.length,
  };
}

export function renderExportJson(input: ExportInput): string {
  return renderExportJsonWithMeta(input).content;
}

/** Renders RFC 4180 CSV with UTF-8 BOM for direct spreadsheet compatibility. */
export function renderExportCsvWithMeta(input: ExportInput): FormattedExportResult {
  const scope = resolveExportScope(input);
  const { byItem, includedItems, stateOf } = scope;

  const header = [
    "编号",
    "分组",
    "标题",
    "严重度",
    "状态",
    "待回复",
    "已落地",
    "负责人",
    "最新澄清人",
    "最新澄清时间",
    "最新澄清正文",
    "评论数",
    "落地说明",
  ];
  const rows: string[] = [header.map(csvCell).join(",")];

  for (const item of includedItems) {
    const s = stateOf(item);
    const act = input.activity.get(item.id);
    const latestClar = act?.latestClarification;
    const latestRes = act?.latestResolution;
    const assignee = act?.latestAssignment?.assignee;
    const history = byItem.get(item.id) ?? [];
    const commentCount = history.filter((e) => e.kind === "comment" && !e.retracted).length;
    const row = [
      item.id,
      item.group.title,
      item.title,
      item.severity ?? "",
      STATUS_LABELS[s.status],
      s.awaitingReply ? "是" : "否",
      s.applied ? "是" : "否",
      assignee ? assignee.displayName : "",
      latestClar ? latestClar.author.displayName : "",
      latestClar ? formatTime(latestClar.createdAt) : "",
      latestClar ? latestClar.body : "",
      String(commentCount),
      s.applied && latestRes?.note ? latestRes.note : "",
    ];
    rows.push(row.map(csvCell).join(","));
  }

  return {
    content: `\uFEFF${rows.join("\r\n")}\r\n`,
    format: "csv",
    itemCount: includedItems.length,
  };
}

export function renderExportCsv(input: ExportInput): string {
  return renderExportCsvWithMeta(input).content;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function severityRank(sev: string, scale?: readonly string[]): number {
  if (scale && scale.length > 0) {
    const idx = scale.indexOf(sev);
    if (idx >= 0) return idx;
  }
  const normalized = sev.trim().toLowerCase();
  if (/阻塞|blocker|critical|p0|严重/.test(normalized)) return 0;
  if (/高|high|major|p1/.test(normalized)) return 1;
  if (/中|medium|normal|p2/.test(normalized)) return 2;
  return 3;
}

const DOSSIER_CSS = `
  :root {
    color-scheme: light dark;
    --ink: oklch(11% 0 0);
    --ink-body: oklch(18% 0 0);
    --ink-2: oklch(34% 0 0);
    --ink-3: oklch(48% 0 0);
    --ink-4: oklch(64% 0 0);
    --surface-0: oklch(100% 0 0);
    --surface-1: oklch(97.5% 0 0);
    --surface-2: oklch(94.5% 0 0);
    --surface-code: oklch(11% 0 0 / 0.045);
    --rule: oklch(89% 0 0);
    --rule-strong: oklch(76% 0 0);
    --dot-danger: oklch(52% 0.21 25);
    --dot-open: oklch(66% 0.165 65);
    --dot-ok: oklch(50% 0.14 152);
    --alert-danger-bg: oklch(97.5% 0.015 24);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ink: oklch(95% 0 0);
      --ink-body: oklch(89% 0 0);
      --ink-2: oklch(78% 0 0);
      --ink-3: oklch(66% 0 0);
      --ink-4: oklch(48% 0 0);
      --surface-0: oklch(13% 0 0);
      --surface-1: oklch(17.5% 0 0);
      --surface-2: oklch(22.5% 0 0);
      --surface-code: oklch(95% 0 0 / 0.075);
      --rule: oklch(27% 0 0);
      --rule-strong: oklch(40% 0 0);
      --dot-danger: oklch(70% 0.185 24);
      --dot-open: oklch(76% 0.155 72);
      --dot-ok: oklch(70% 0.145 152);
      --alert-danger-bg: oklch(21% 0.035 24);
    }
  }
  * { box-sizing: border-box; }
  html {
    background: var(--surface-0);
    color: var(--ink-body);
    text-autospace: normal;
    text-spacing-trim: trim-start;
    line-break: strict;
    hanging-punctuation: allow-end;
    -webkit-font-smoothing: antialiased;
  }
  body {
    margin: 0;
    padding: 40px 24px 72px;
    background: var(--surface-0);
    color: var(--ink-body);
    font-family: "Inter Variable", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;
    font-size: 14px;
    line-height: 1.65;
  }
  .dossier { max-width: 880px; margin: 0 auto; }
  .mono {
    font-family: "JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  .cover {
    border-bottom: 2px solid var(--ink);
    padding-bottom: 20px;
    margin-bottom: 20px;
  }
  .cover__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .kicker {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: var(--ink-3);
  }
  .cover__progress {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink-2);
  }
  .pbar {
    display: inline-block;
    width: 84px;
    height: 4px;
    border-radius: 999px;
    background: var(--rule);
    overflow: hidden;
    vertical-align: middle;
  }
  .pbar__fill {
    display: block;
    height: 100%;
    background: var(--ink);
    border-radius: 999px;
  }
  h1 {
    margin: 0 0 10px;
    font-size: 24px;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: -0.005em;
    color: var(--ink);
  }
  .meta { margin: 4px 0; font-size: 12px; color: var(--ink-3); }
  .stats {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 12px;
    padding: 14px 0;
    border-bottom: 1px solid var(--rule);
    margin-bottom: 28px;
  }
  .stat-label { font-size: 11px; color: var(--ink-3); display: block; margin-bottom: 2px; }
  .stat-val { font-size: 18px; font-weight: 600; color: var(--ink); }
  .stat-val.is-zero { color: var(--ink-4); font-weight: 400; }

  .sec-title {
    margin: 28px 0 12px;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--ink-2);
    break-after: avoid;
  }

  /* Swiss Hairline Tables (No vertical cell grid clutter) */
  .summary-table {
    width: 100%;
    border-collapse: collapse;
    margin: 0 0 28px;
    font-size: 13px;
  }
  .summary-table th,
  .summary-table td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--rule);
    text-align: left;
    vertical-align: middle;
  }
  .summary-table th {
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-3);
    border-bottom: 1.5px solid var(--ink);
    background: transparent;
  }
  .summary-table tr:last-child td { border-bottom-color: var(--rule-strong); }
  .summary-table .num { text-align: right; width: 68px; }
  .summary-table .is-zero { color: var(--ink-4); }
  .summary-table a { color: var(--ink); text-decoration: none; font-weight: 500; }
  .summary-table a:hover { text-decoration: underline; text-underline-offset: 3px; }
  .summary-table .pbar { width: 56px; }

  /* Clean Grouped TOC */
  .toc {
    margin: 0 0 36px;
    padding: 16px 18px;
    border: 1px solid var(--rule);
    border-radius: 3px;
    background: var(--surface-1);
  }
  .toc__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding-bottom: 10px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--rule);
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .toc__group-label {
    margin: 12px 0 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.03em;
    color: var(--ink-3);
  }
  .toc__group-label:first-of-type { margin-top: 4px; }
  .toc-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .toc-row {
    display: grid;
    grid-template-columns: 52px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 5px 8px;
    margin: 0 -8px;
    border-radius: 2px;
    text-decoration: none;
    color: var(--ink-body);
    font-size: 13px;
  }
  .toc-row:hover { background: var(--surface-2); color: var(--ink); }
  .toc-row__id { font-size: 12px; font-weight: 600; color: var(--ink-3); }
  .toc-row:hover .toc-row__id { color: var(--ink); }
  .toc-row__title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .toc-row__meta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  /* Group Section Header */
  .group-sec { margin-top: 36px; }
  .group-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 0 12px;
    border-top: 2px solid var(--ink);
    border-bottom: 1px solid var(--rule);
    margin-bottom: 4px;
    break-after: avoid;
  }
  .group-head__left {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }
  .group-head__num {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-3);
  }
  .group-head h2 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: var(--ink);
    line-height: 1.35;
  }
  .group-head__right {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    font-size: 12px;
    color: var(--ink-3);
    flex-shrink: 0;
  }
  .group-head__top {
    color: var(--ink-3);
    text-decoration: none;
    font-size: 12px;
  }
  .group-head__top:hover { color: var(--ink); }

  /* Item Block */
  .item {
    padding: 20px 0 22px;
    border-bottom: 1px solid var(--rule);
  }
  .item:last-child { border-bottom: 0; }
  .item-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-bottom: 6px;
  }
  .item h3 {
    margin: 0 0 12px;
    font-size: 16px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--ink);
    break-after: avoid;
  }

  /* Tags matching DESIGN.md three-tier system */
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    line-height: 1.35;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .tag__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    flex-shrink: 0;
  }
  .tag--id {
    padding: 1px 6px;
    border: 1px solid var(--rule-strong);
    border-radius: 2px;
    font-weight: 600;
    font-size: 12px;
    color: var(--ink);
    background: var(--surface-0);
  }
  .tag--open .tag__dot { background: var(--dot-open); }
  .tag--clarified .tag__dot { background: var(--dot-ok); }
  .tag--stale { color: var(--dot-danger); font-weight: 500; }
  .tag--stale .tag__dot { background: var(--dot-danger); }
  .tag--awaiting { color: var(--ink); font-weight: 500; }
  .tag--awaiting .tag__dot { background: var(--ink); }
  .tag--applied { color: var(--ink-3); }
  .tag--applied .tag__dot { background: var(--dot-ok); }
  .tag--sev-0 {
    padding: 1px 6px;
    border-radius: 2px;
    background: var(--dot-danger);
    color: var(--surface-0);
    font-size: 11px;
    font-weight: 600;
  }
  .tag--sev-1 { color: var(--dot-danger); font-weight: 500; }
  .tag--sev-2, .tag--sev-3 { color: var(--ink-3); }
  .tag--meta {
    padding: 1px 6px;
    border: 1px solid var(--rule);
    border-radius: 2px;
    font-size: 11px;
    color: var(--ink-3);
  }

  /* Two-column hairline definition list */
  .fields {
    margin: 0 0 12px;
    border-top: 1px solid var(--rule);
  }
  .field-row {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 12px;
    padding: 7px 0;
    border-bottom: 1px solid var(--rule);
    font-size: 13.5px;
    align-items: baseline;
  }
  .field-row dt {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-3);
  }
  .field-row dd {
    margin: 0;
    min-width: 0;
    color: var(--ink-body);
  }
  .field-row dd p:first-child { margin-top: 0; }
  .field-row dd p:last-child { margin-bottom: 0; }

  /* Hanging-indent numbered lists inside fields */
  .field-list {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field-list__lead { margin: 0 0 2px; }
  .field-list__item {
    display: flex;
    align-items: baseline;
    gap: 6px;
    break-inside: avoid;
  }
  .field-list__index {
    color: var(--ink-3);
    font-size: 12px;
    flex-shrink: 0;
  }

  /* Prose & Markdown tables */
  .item-body { margin: 8px 0 12px; }
  .prose { font-size: 14px; line-height: 1.7; color: var(--ink-body); }
  .prose p { margin: 6px 0; }
  .prose ul, .prose ol { margin: 6px 0; padding-left: 20px; }
  .prose li { margin: 3px 0; }
  .prose blockquote {
    margin: 8px 0;
    padding: 2px 0 2px 12px;
    border-left: 2px solid var(--rule-strong);
    color: var(--ink-2);
  }
  .prose pre {
    margin: 8px 0;
    padding: 10px 12px;
    background: var(--surface-1);
    border: 1px solid var(--rule);
    border-radius: 3px;
    overflow-x: auto;
    font-size: 12.5px;
    line-height: 1.55;
    break-inside: avoid;
  }
  .prose code {
    font-family: "JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    font-size: 0.88em;
    background: var(--surface-code);
    padding: 1px 4px;
    border-radius: 2px;
  }
  .prose pre code { background: transparent; padding: 0; font-size: 1em; }
  .img-defs {
    position: absolute;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .prose img,
  .prose svg.export-img-ref {
    max-width: 100%;
    height: auto;
    border-radius: 3px;
    border: 1px solid var(--rule);
    break-inside: avoid;
  }
  .prose svg.export-img-ref {
    display: inline-block;
    vertical-align: middle;
  }
  .prose table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 13px;
  }
  .prose th, .prose td {
    padding: 6px 10px;
    border-bottom: 1px solid var(--rule);
    text-align: left;
    vertical-align: top;
  }
  .prose th {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-2);
    border-bottom: 1px solid var(--rule-strong);
    background: var(--surface-1);
  }

  /* Decision & Pending Conclusion Blocks */
  .decision {
    margin: 12px 0 0;
    padding: 12px 14px;
    border: 1px solid var(--rule-strong);
    border-left: 3px solid var(--ink);
    border-radius: 0 3px 3px 0;
    background: var(--surface-1);
    break-inside: avoid;
  }
  .decision--stale {
    border-left-color: var(--dot-danger);
    background: var(--alert-danger-bg);
  }
  .decision-head {
    font-size: 12px;
    color: var(--ink-2);
    margin-bottom: 6px;
  }
  .decision--pending {
    margin: 10px 0 0;
    padding: 7px 12px;
    border: 1px dashed var(--rule-strong);
    border-radius: 2px;
    font-size: 12px;
    color: var(--ink-3);
    background: transparent;
  }

  /* Hairline Vertical Timeline */
  .timeline {
    list-style: none;
    margin: 12px 0 0 4px;
    padding: 0 0 0 14px;
    border-left: 1px solid var(--rule);
    font-size: 12.5px;
    color: var(--ink-2);
  }
  .timeline li {
    position: relative;
    margin: 6px 0;
    break-inside: avoid;
  }
  .timeline li::before {
    content: "";
    position: absolute;
    left: -17.5px;
    top: 7px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--surface-0);
    border: 1.5px solid var(--rule-strong);
  }
  .timeline li .prose { font-size: 13px; margin-top: 2px; }
  .timeline li .prose p { margin: 2px 0; }

  @media (max-width: 640px) {
    body { padding: 20px 14px 48px; }
    .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .field-row { grid-template-columns: minmax(0, 1fr); gap: 2px; }
    .toc-row { grid-template-columns: 48px minmax(0, 1fr); }
    .toc-row__meta { grid-column: 2; }
  }

  @page {
    margin: 16mm 14mm;
    @bottom-right {
      content: counter(page) " / " counter(pages);
      font-size: 8pt;
      color: oklch(44% 0 0);
    }
  }
  @media print {
    :root {
      color-scheme: light;
      --ink: oklch(0% 0 0);
      --ink-body: oklch(15% 0 0);
      --ink-2: oklch(28% 0 0);
      --ink-3: oklch(44% 0 0);
      --ink-4: oklch(58% 0 0);
      --surface-0: oklch(100% 0 0);
      --surface-1: oklch(97% 0 0);
      --surface-2: oklch(94% 0 0);
      --surface-code: oklch(96% 0 0);
      --rule: oklch(85% 0 0);
      --rule-strong: oklch(68% 0 0);
      --dot-danger: oklch(48% 0.21 25);
      --dot-open: oklch(62% 0.165 65);
      --dot-ok: oklch(46% 0.14 152);
      --alert-danger-bg: oklch(97.5% 0.015 24);
    }
    body { padding: 0; font-size: 9.5pt; }
    .no-print { display: none; }
    .tag__dot, .tag--sev-0, .decision, .pbar__fill {
      print-color-adjust: exact;
      -webkit-print-color-adjust: exact;
    }
  }
`.trim();

const EXPORT_IMAGE_READ_CONCURRENCY = 16;

function resolveExportImageAsset(
  workspace: Workspace,
  rawSrc: string,
  context?: ExportImageContext,
  singleSourceDoc?: string,
): AssetFile | undefined {
  const trimmed = rawSrc.trim();
  if (!trimmed) return undefined;

  let asset: AssetFile | undefined;
  if (trimmed.startsWith("/docs/asset?")) {
    const pathParam = new URL(trimmed, "http://localhost").searchParams.get("path")?.trim();
    if (!pathParam) return undefined;
    asset = workspace.resolveAsset(pathParam);
  } else {
    const currentDocument = context?.defaultDocument
      ? (workspace.resolve(context.defaultDocument)?.path ?? context.defaultDocument)
      : undefined;
    asset =
      (currentDocument ? workspace.resolveAsset(trimmed, currentDocument) : undefined) ??
      (context?.reviewSource ? workspace.resolveAsset(trimmed, context.reviewSource) : undefined) ??
      (singleSourceDoc &&
      singleSourceDoc !== currentDocument &&
      singleSourceDoc !== context?.reviewSource
        ? workspace.resolveAsset(trimmed, singleSourceDoc)
        : undefined) ??
      workspace.resolveAsset(trimmed);
  }
  return asset?.kind === "image" ? asset : undefined;
}

function collectMarkdownImageSources(md: MarkdownItInstance, source: string, out: string[]): void {
  for (const block of md.parse(source, {})) {
    if (block.type !== "inline" || !block.children) continue;
    for (const child of block.children) {
      if (child.type !== "image") continue;
      const rawSrc = child.attrGet("src");
      const src = typeof rawSrc === "string" ? rawSrc.trim() : "";
      if (src) out.push(src);
    }
  }
}

/**
 * Preloads project image assets referenced by items in the exported HTML scope into base64
 * `data:` URIs so offline HTML exports remain self-contained without broken relative images.
 */
export async function createExportImageResolver(
  root: string,
  workspace: Workspace,
  input: ExportInput,
): Promise<ExportImageResolver> {
  const scope = resolveExportScope(input);
  const reviewPaths = new Set(workspace.reviews.map((doc) => doc.path));
  const sourceDocs = workspace.documents.filter((doc) => !reviewPaths.has(doc.path));
  const singleSourceDoc = sourceDocs.length === 1 ? sourceDocs[0]?.path : undefined;

  const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
  const neededAssets = new Map<string, AssetFile>();

  const collectFromText = (text: string | undefined, context?: ExportImageContext) => {
    if (!text) return;
    const sources: string[] = [];
    collectMarkdownImageSources(md, text, sources);
    for (const src of sources) {
      const asset = resolveExportImageAsset(workspace, src, context, singleSourceDoc);
      if (asset && !neededAssets.has(asset.path)) {
        neededAssets.set(asset.path, asset);
      }
    }
  };

  for (const item of scope.includedItems) {
    const context: ExportImageContext = {
      defaultDocument: item.defaultDocument ?? item.group.defaultDocument,
      reviewSource: item.group.source,
    };
    for (const field of item.fields) {
      collectFromText(field.value, context);
    }
    collectFromText(item.body, context);
    collectFromText(input.activity.get(item.id)?.latestClarification?.body, context);
    for (const entry of scope.byItem.get(item.id) ?? []) {
      if (!entry.retracted) collectFromText(entry.body, context);
    }
  }

  if (!scope.hasFilter) {
    for (const orphanId of scope.orphanedIds) {
      collectFromText(input.activity.get(orphanId)?.latestClarification?.body, {});
      for (const entry of scope.byItem.get(orphanId) ?? []) {
        if (!entry.retracted) collectFromText(entry.body, {});
      }
    }
  }

  if (neededAssets.size === 0) return () => undefined;

  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return () => undefined;
  }

  const dataUris = new Map<string, string>();
  const assetList = [...neededAssets.values()];
  let cursor = 0;
  const workerCount = Math.min(EXPORT_IMAGE_READ_CONCURRENCY, assetList.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < assetList.length) {
        const asset = assetList[cursor++];
        if (!asset) continue;
        try {
          const abs = resolve(root, asset.path);
          const realAbs = await realpath(abs);
          const rel = relative(realRoot, realAbs);
          if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
          const info = await stat(realAbs);
          if (!info.isFile()) continue;
          const buf = await readFile(realAbs);
          dataUris.set(asset.path, `data:${asset.mime};base64,${buf.toString("base64")}`);
        } catch {
          // Skip unreadable or missing files without failing the entire export.
        }
      }
    }),
  );

  if (dataUris.size === 0) return () => undefined;

  return (src, context) => {
    const asset = resolveExportImageAsset(workspace, src, context, singleSourceDoc);
    return asset ? dataUris.get(asset.path) : undefined;
  };
}

/**
 * Renders a completely self-contained offline HTML5 clarification dossier.
 * Contains zero external dependencies, zero scripts, and escapes all untrusted HTML.
 */
export function renderExportHtmlWithMeta(input: ExportInput): FormattedExportResult {
  const scope = resolveExportScope(input);
  const {
    hasFilter,
    byItem,
    entryById,
    resolutionsByItem,
    acksByItem,
    assignmentsByItem,
    includedItems,
    includedGroups,
    orphanedIds,
    stateOf,
  } = scope;

  const INLINE_BASE64_IMAGE_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/;
  const safeMd = new MarkdownIt({ html: false, linkify: false, breaks: true });
  const resolveImage = input.resolveImageDataUri;
  const imgNonce = randomBytes(16).toString("hex");
  const inlineImages = new Map<
    string,
    {
      dataUri: string;
      mime: string;
      base64: string;
      count: number;
      defId?: string;
      dims?: ImageDimensions;
    }
  >();
  const imgSites: Array<{ entryKey: string; alt: string; title?: string; defaultHtml: string }> =
    [];

  if (resolveImage) {
    safeMd.core.ruler.push("inline_export_images", (state) => {
      const env = state.env as { imageContext?: ExportImageContext } | undefined;
      for (const block of state.tokens) {
        if (block.type !== "inline" || !block.children) continue;
        for (const child of block.children) {
          if (child.type !== "image") continue;
          const rawSrc = child.attrGet("src");
          const src = typeof rawSrc === "string" ? rawSrc : "";
          if (!src) continue;
          const dataUri = resolveImage(src, env?.imageContext);
          if (dataUri) child.attrSet("src", dataUri);
        }
      }
    });

    const defaultImageRule =
      safeMd.renderer.rules.image ??
      ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
    safeMd.renderer.rules.image = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      const defaultHtml = defaultImageRule(tokens, idx, options, env, self);
      if (!token) return defaultHtml;
      const rawSrc = token.attrGet("src");
      const src = typeof rawSrc === "string" ? rawSrc : "";
      const match = INLINE_BASE64_IMAGE_RE.exec(src);
      if (!match?.[1] || !match[2]) return defaultHtml;
      let entry = inlineImages.get(src);
      if (!entry) {
        entry = { dataUri: src, mime: match[1], base64: match[2], count: 0 };
        inlineImages.set(src, entry);
      }
      entry.count++;
      const alt = self.renderInlineAsText(token.children ?? [], options, env);
      const rawTitle = token.attrGet("title");
      const title = typeof rawTitle === "string" ? rawTitle : undefined;
      const siteId = imgSites.length;
      imgSites.push({ entryKey: src, alt, title, defaultHtml });
      return `<!--sc-img:${imgNonce}:${siteId}-->`;
    };
  }
  const filterParts = describeExportFilter(input.filter);

  const countStatus = (list: readonly ReviewItem[], st: ItemStatus) =>
    list.filter((it) => stateOf(it).status === st).length;
  const totalOpen = countStatus(includedItems, "open");
  const totalClarified = countStatus(includedItems, "clarified");
  const totalStale = countStatus(includedItems, "stale");
  const totalApplied = includedItems.filter((it) => stateOf(it).applied).length;
  const totalAwaiting = includedItems.filter(
    (it) => stateOf(it).status === "clarified" && stateOf(it).awaitingReply,
  ).length;
  const overallPct = includedItems.length
    ? Math.round((totalClarified / includedItems.length) * 100)
    : 100;

  const renderStatusTag = (status: ItemStatus) =>
    `<span class="tag tag--${status}"><span class="tag__dot" aria-hidden="true"></span>${escapeHtml(STATUS_LABELS[status])}</span>`;

  const renderSeverityTag = (sev: string) => {
    const rank = severityRank(sev, input.severities);
    const tone = rank === 0 ? "tag--sev-0" : rank === 1 ? "tag--sev-1" : "tag--sev-2";
    return `<span class="tag ${tone}">${escapeHtml(sev)}</span>`;
  };

  const renderFieldValue = (value: string, imageContext?: ExportImageContext) => {
    const env = { imageContext };
    const split = splitNumberedField(value);
    if (!split) return safeMd.render(value, env);
    const leadHtml = split.lead
      ? `<p class="field-list__lead">${safeMd.renderInline(split.lead, env)}</p>`
      : "";
    const itemsHtml = split.items
      .map(
        (entry) =>
          `<li class="field-list__item"><span class="field-list__index mono">${escapeHtml(entry.marker)}</span><span>${safeMd.renderInline(entry.text, env)}</span></li>`,
      )
      .join("");
    return `${leadHtml}<ol class="field-list">${itemsHtml}</ol>`;
  };

  const zeroClass = (n: number) => (n === 0 ? " is-zero" : "");

  const groupRowsHtml = includedGroups
    .map((group) => {
      const groupItems = includedItems.filter((it) => it.group === group);
      const openCount = countStatus(groupItems, "open");
      const clarifiedCount = countStatus(groupItems, "clarified");
      const staleCount = countStatus(groupItems, "stale");
      const appliedCount = groupItems.filter((it) => stateOf(it).applied).length;
      const pct = groupItems.length ? Math.round((clarifiedCount / groupItems.length) * 100) : 100;
      return `<tr><td><a href="#group-${encodeURIComponent(group.key)}">${escapeHtml(group.label)}</a></td><td class="num mono${zeroClass(openCount)}">${openCount}</td><td class="num mono${zeroClass(clarifiedCount)}">${clarifiedCount}</td><td class="num mono${zeroClass(staleCount)}">${staleCount}</td><td class="num mono${zeroClass(appliedCount)}">${appliedCount}</td><td class="num mono">${groupItems.length}</td><td class="num"><span class="pbar" title="${pct}%"><span class="pbar__fill" style="width:${pct}%"></span></span></td></tr>`;
    })
    .join("\n");

  const tocHtml = includedGroups
    .map((group) => {
      const groupItems = includedItems.filter((it) => it.group === group);
      const rows = groupItems
        .map((item) => {
          const s = stateOf(item);
          const sevBadge =
            item.severity && severityRank(item.severity, input.severities) <= 1
              ? renderSeverityTag(item.severity)
              : "";
          return `<li><a class="toc-row" href="#item-${encodeURIComponent(item.id)}"><span class="toc-row__id mono">${escapeHtml(item.id)}</span><span class="toc-row__title">${escapeHtml(item.title)}</span><span class="toc-row__meta">${sevBadge}${renderStatusTag(s.status)}</span></a></li>`;
        })
        .join("\n");
      return `<p class="toc__group-label">${escapeHtml(group.label)}</p><ul class="toc-list">${rows}</ul>`;
    })
    .join("\n");

  const renderTimelineList = (itemId: string, imageContext?: ExportImageContext) => {
    const timeline = buildSortedTimelineEvents(
      byItem.get(itemId),
      resolutionsByItem.get(itemId),
      acksByItem.get(itemId),
      assignmentsByItem.get(itemId),
    );
    if (timeline.length === 0) return "";
    const env = { imageContext };
    return `<ul class="timeline">${timeline
      .map((ev) => {
        if (ev.kind === "entry") {
          const e = ev.entry;
          if (e.retracted) {
            return `<li><span class="mono">${escapeHtml(formatTime(e.retracted.createdAt))}</span> · ${escapeHtml(e.author.displayName)} 的评论已撤回</li>`;
          }
          const replyNote = e.replyToId
            ? (() => {
                const target = entryById.get(e.replyToId);
                return target
                  ? `（回复 ${escapeHtml(target.author.displayName)} #${target.id}）`
                  : "";
              })()
            : "";
          return `<li><span class="mono">${escapeHtml(formatTime(e.createdAt))}</span> · <strong>${escapeHtml(e.author.displayName)}</strong> [${escapeHtml(ENTRY_LABELS[e.kind])}]${replyNote}：<div class="prose">${safeMd.render(e.body, env)}</div></li>`;
        }
        if (ev.kind === "ack") {
          return `<li><span class="mono">${escapeHtml(formatTime(ev.ack.createdAt))}</span> · ${escapeHtml(ev.ack.by.displayName)} 标记已答复${ev.ack.note ? `（${escapeHtml(ev.ack.note)}）` : ""}</li>`;
        }
        if (ev.kind === "resolution") {
          return `<li><span class="mono">${escapeHtml(formatTime(ev.resolution.createdAt))}</span> · ${escapeHtml(ev.resolution.actor)} ${escapeHtml(RESOLUTION_LABELS[ev.resolution.action])}${ev.resolution.note ? `：${escapeHtml(ev.resolution.note)}` : ""}</li>`;
        }
        return `<li><span class="mono">${escapeHtml(formatTime(ev.assignment.createdAt))}</span> · ${escapeHtml(ev.assignment.assignedBy.displayName)} 指派给 ${ev.assignment.assignee ? escapeHtml(ev.assignment.assignee.displayName) : "未认领"}</li>`;
      })
      .join("")}</ul>`;
  };

  const groupsHtml = includedGroups
    .map((group, groupIndex) => {
      const groupItems = includedItems.filter((it) => it.group === group);
      const groupDone = countStatus(groupItems, "clarified");
      const indexLabel = String(groupIndex + 1).padStart(2, "0");
      const itemsHtml = groupItems
        .map((item) => {
          const s = stateOf(item);
          const act = input.activity.get(item.id);
          const latestClar = act?.latestClarification;
          const latestRes = act?.latestResolution;
          const assignee = act?.latestAssignment?.assignee;

          const tags = [
            `<span class="tag tag--id mono">${escapeHtml(item.id)}</span>`,
            renderStatusTag(s.status),
            s.awaitingReply
              ? `<span class="tag tag--awaiting"><span class="tag__dot" aria-hidden="true"></span>待回复</span>`
              : "",
            s.applied
              ? `<span class="tag tag--applied"><span class="tag__dot" aria-hidden="true"></span>已落地</span>`
              : "",
            item.severity ? renderSeverityTag(item.severity) : "",
            assignee
              ? `<span class="tag tag--meta">${escapeHtml(assignee.displayName)}</span>`
              : "",
          ]
            .filter(Boolean)
            .join(" ");

          const imageContext: ExportImageContext = {
            defaultDocument: item.defaultDocument ?? item.group.defaultDocument,
            reviewSource: item.group.source,
          };
          const imageEnv = { imageContext };

          const fieldsHtml = item.fields.length
            ? `<dl class="fields">${item.fields
                .map(
                  (f) =>
                    `<div class="field-row"><dt>${escapeHtml(f.label)}</dt><dd class="prose">${renderFieldValue(f.value, imageContext)}</dd></div>`,
                )
                .join("")}</dl>`
            : "";

          const bodyHtml = item.body
            ? `<div class="item-body prose">${safeMd.render(item.body, imageEnv)}</div>`
            : "";

          const decisionHtml = latestClar
            ? `<div class="decision${s.status === "stale" ? " decision--stale" : ""}">
                <div class="decision-head"><strong>权威澄清</strong> · ${escapeHtml(latestClar.author.displayName)}（${escapeHtml(ROLE_LABELS[latestClar.author.role])}）· <span class="mono">${escapeHtml(formatTime(latestClar.createdAt))}</span>${
                  s.applied && latestRes
                    ? ` · 已落地（${escapeHtml(latestRes.actor)}${latestRes.note ? `：${escapeHtml(latestRes.note)}` : ""}）`
                    : ""
                }</div>
                <div class="prose">${safeMd.render(latestClar.body, imageEnv)}</div>
              </div>`
            : `<p class="decision--pending">待澄清 · 尚未提交正式结论</p>`;

          const timelineHtml = renderTimelineList(item.id, imageContext);

          return `<article class="item" id="item-${encodeURIComponent(item.id)}">
            <div class="item-head">${tags}</div>
            <h3>${escapeHtml(item.title)}</h3>
            ${fieldsHtml}
            ${bodyHtml}
            ${decisionHtml}
            ${timelineHtml}
          </article>`;
        })
        .join("\n");

      return `<section class="group-sec" id="group-${encodeURIComponent(group.key)}">
        <div class="group-head">
          <div class="group-head__left">
            <span class="group-head__num mono">${indexLabel}</span>
            <h2>${escapeHtml(group.label)}</h2>
          </div>
          <div class="group-head__right">
            <span class="mono">${groupDone} / ${groupItems.length} 已澄清</span>
            <a class="group-head__top no-print" href="#top">↑ 目录</a>
          </div>
        </div>
        ${itemsHtml}
      </section>`;
    })
    .join("\n");

  const orphanHtml =
    !hasFilter && orphanedIds.length > 0
      ? `<section class="group-sec">
          <div class="group-head">
            <div class="group-head__left">
              <span class="group-head__num mono">—</span>
              <h2>已从审核文档移除的历史记录（${orphanedIds.length} 条）</h2>
            </div>
          </div>
          ${orphanedIds
            .map((id) => {
              const act = input.activity.get(id);
              const latestClar = act?.latestClarification;
              const decisionHtml = latestClar
                ? `<div class="decision">
                    <div class="decision-head"><strong>历史澄清</strong> · ${escapeHtml(latestClar.author.displayName)}（${escapeHtml(ROLE_LABELS[latestClar.author.role])}）· <span class="mono">${escapeHtml(formatTime(latestClar.createdAt))}</span></div>
                    <div class="prose">${safeMd.render(latestClar.body, { imageContext: {} })}</div>
                  </div>`
                : "";
              const timelineHtml = renderTimelineList(id, {});
              return `<article class="item" id="item-${encodeURIComponent(id)}">
                <div class="item-head"><span class="tag tag--id mono">${escapeHtml(id)}</span><span class="tag tag--meta">已移除</span></div>
                ${decisionHtml}
                ${timelineHtml}
              </article>`;
            })
            .join("\n")}
        </section>`
      : "";

  const defsList: string[] = [];
  if (imgSites.length > 0) {
    let defIndex = 0;
    for (const entry of inlineImages.values()) {
      if (entry.count < 2) continue;
      const dims = readImageDimensions(Buffer.from(entry.base64, "base64"), entry.mime);
      if (!dims) continue;
      const defId = `export-img-${defIndex++}`;
      entry.defId = defId;
      entry.dims = dims;
      defsList.push(
        `<image id="${defId}" href="${entry.dataUri}" width="${dims.width}" height="${dims.height}"/>`,
      );
    }
  }

  const finalizeExportImages = (htmlFragment: string): string => {
    if (imgSites.length === 0) return htmlFragment;
    const markerRe = new RegExp(`<!--sc-img:${imgNonce}:(\\d+)-->`, "g");
    return htmlFragment.replace(markerRe, (_full, rawId: string) => {
      const site = imgSites[Number(rawId)];
      if (!site) return "";
      const entry = inlineImages.get(site.entryKey);
      if (!entry?.defId || !entry.dims) return site.defaultHtml;
      const { width, height } = entry.dims;
      const labelAttr = site.alt ? ` aria-label="${escapeHtml(site.alt)}"` : ' aria-hidden="true"';
      const titleText = site.title ?? site.alt;
      const titleEl = titleText ? `<title>${escapeHtml(titleText)}</title>` : "";
      return `<svg class="export-img-ref" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img"${labelAttr}>${titleEl}<use href="#${entry.defId}"/></svg>`;
    });
  };

  const finalGroupsHtml = finalizeExportImages(groupsHtml);
  const finalOrphanHtml = finalizeExportImages(orphanHtml);
  const imgDefsHtml =
    defsList.length > 0
      ? `<svg class="img-defs" aria-hidden="true" focusable="false"><defs>${defsList.join("")}</defs></svg>\n  `
      : "";

  const content = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} · 澄清纪要</title>
  <style>${DOSSIER_CSS}</style>
</head>
<body>
  ${imgDefsHtml}<main class="dossier" id="top">
    <header class="cover">
      <div class="cover__top">
        <p class="kicker mono">SPEC-CLARIFY / OFFLINE DOSSIER</p>
        <span class="cover__progress">
          <span class="pbar"><span class="pbar__fill" style="width:${overallPct}%"></span></span>
          <span class="mono">${totalClarified}/${includedItems.length} (${overallPct}%)</span>
        </span>
      </div>
      <h1>${escapeHtml(input.title)} · 澄清纪要</h1>
      <p class="meta">生成时间：<span class="mono">${escapeHtml(formatTime(input.generatedAt.toISOString()))}</span> · 审核文档：${escapeHtml(input.sources.join("、"))}</p>
      ${filterParts.length ? `<p class="meta">筛选范围：${escapeHtml(filterParts.join(" · "))}</p>` : ""}
    </header>

    <section class="stats">
      <div><span class="stat-label">纳入条目</span><span class="stat-val mono${zeroClass(includedItems.length)}">${includedItems.length}</span></div>
      <div><span class="stat-label">未澄清</span><span class="stat-val mono${zeroClass(totalOpen)}">${totalOpen}</span></div>
      <div><span class="stat-label">已澄清</span><span class="stat-val mono${zeroClass(totalClarified)}">${totalClarified}</span></div>
      <div><span class="stat-label">需复核</span><span class="stat-val mono${zeroClass(totalStale)}">${totalStale}</span></div>
      <div><span class="stat-label">待回复</span><span class="stat-val mono${zeroClass(totalAwaiting)}">${totalAwaiting}</span></div>
      <div><span class="stat-label">已落地</span><span class="stat-val mono${zeroClass(totalApplied)}">${totalApplied}</span></div>
    </section>

    ${
      includedGroups.length
        ? `<section>
            <h2 class="sec-title">分组汇总</h2>
            <table class="summary-table">
              <thead><tr><th>分组</th><th class="num">未澄清</th><th class="num">已澄清</th><th class="num">需复核</th><th class="num">已落地</th><th class="num">小计</th><th class="num">进度</th></tr></thead>
              <tbody>${groupRowsHtml}</tbody>
            </table>
          </section>`
        : ""
    }

    ${
      includedItems.length
        ? `<nav class="toc" aria-label="条目目录">
            <div class="toc__head"><span>条目目录</span><span class="mono">${includedItems.length} 项</span></div>
            ${tocHtml}
          </nav>`
        : `<p class="meta">当前范围下无条目。</p>`
    }

    ${finalGroupsHtml}
    ${finalOrphanHtml}
  </main>
</body>
</html>`;

  return {
    content,
    format: "html",
    itemCount: includedItems.length,
  };
}

export function renderExportHtml(input: ExportInput): string {
  return renderExportHtmlWithMeta(input).content;
}
