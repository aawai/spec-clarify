import { itemState, STATUS_LABELS, STATUSES, type ItemStatus } from "./clarification.js";
import { buildSearchContextMap, matchesItemFilter } from "./query-filter.js";
import type { Review } from "./review/model.js";
import {
  ENTRY_LABELS,
  RESOLUTION_LABELS,
  type DiscussionAck,
  type Entry,
  type ItemActivity,
  type Resolution,
} from "./store/entries.js";

function tableCell(text: string): string {
  return text.replace(/\r?\n/g, "<br>").replace(/(?<!\\)\|/g, "\\|");
}

const TIME_FORMAT = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });

/** `YYYY-MM-DD HH:mm` in the server's time zone (`TZ`), shared by the site and the export. */
export function formatTime(iso: string): string {
  return TIME_FORMAT.format(new Date(iso));
}

export type ExportFilterStatus = ItemStatus | "awaiting" | "pending" | "all";

export interface ExportFilter {
  status?: ExportFilterStatus;
  group?: string;
  applied?: boolean;
  severity?: string;
  q?: string;
}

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
  generatedAt: Date;
  /** Optional filter subset; omitted exports the entire project including removed items. */
  filter?: ExportFilter;
}

/**
 * Clarification record: a status summary per group, a table of every item with its current
 * clarification, then the full history of every item that has entries.
 */
export function renderExport(input: ExportInput): string {
  const { review, activity } = input;
  const byItem = new Map<string, Entry[]>();
  const entryById = new Map<number, Entry>();
  for (const entry of input.entries) {
    entryById.set(entry.id, entry);
    byItem.set(entry.itemId, [...(byItem.get(entry.itemId) ?? []), entry]);
  }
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
  const resolutionsByItem = new Map<string, Resolution[]>();
  for (const res of input.resolutions ?? []) {
    resolutionsByItem.set(res.itemId, [...(resolutionsByItem.get(res.itemId) ?? []), res]);
  }
  const acksByItem = new Map<string, DiscussionAck[]>();
  for (const ack of input.discussionAcks ?? []) {
    acksByItem.set(ack.itemId, [...(acksByItem.get(ack.itemId) ?? []), ack]);
  }
  const itemById = new Map(review.items.map((item) => [item.id, item]));
  const state = (id: string) => {
    const item = itemById.get(id);
    if (!item) throw new Error(`Unknown item ${id}`);
    return itemState(item, activity.get(id));
  };

  const renderTimeline = (
    history: readonly Entry[] | undefined,
    itemResolutions: readonly Resolution[] | undefined,
    itemAcks: readonly DiscussionAck[] | undefined,
    currentDigest?: string,
  ): string[] => {
    type Event =
      | { kind: "entry"; time: string; id: number; entry: Entry }
      | { kind: "ack"; time: string; id: number; ack: DiscussionAck }
      | { kind: "resolution"; time: string; id: number; resolution: Resolution };
    const eventOrder = { entry: 0, ack: 1, resolution: 2 } as const;
    const events: Event[] = [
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
    ];
    events.sort((a, b) => {
      const cmp = a.time.localeCompare(b.time);
      if (cmp !== 0) return cmp;
      if (a.kind !== b.kind) return eventOrder[a.kind] - eventOrder[b.kind];
      return a.id - b.id;
    });

    const lines: string[] = [];
    for (const ev of events) {
      if (ev.kind === "entry") {
        const entry = ev.entry;
        if (entry.retracted) {
          lines.push(retractedLine(entry));
          continue;
        }
        const stale =
          currentDigest !== undefined && entry.itemDigest !== currentDigest
            ? "（基于历史版本）"
            : "";
        const quoted = entry.body.split(/\r?\n/).map((line) => `  > ${line}`);
        lines.push(
          `- ${formatTime(entry.createdAt)} #${entry.id} ${entry.author.displayName} ${ENTRY_LABELS[entry.kind]}${replyLabel(entry)}${stale}：`,
          ...quoted,
        );
      } else if (ev.kind === "ack") {
        const ack = ev.ack;
        const noteSuffix = ack.note ? `：${ack.note}` : "";
        lines.push(
          `- ${formatTime(ack.createdAt)} ${ack.by.displayName} 标记已答复（结论不变，针对追问 #${ack.afterEntryId}）${noteSuffix}`,
        );
      } else {
        const res = ev.resolution;
        const noteSuffix = res.note ? `：${res.note}` : "";
        lines.push(
          `- ${formatTime(res.createdAt)} ${res.actor} ${RESOLUTION_LABELS[res.action]}（针对澄清 #${res.clarificationId}）${noteSuffix}`,
        );
      }
    }
    return lines;
  };

  const filter = input.filter;
  const hasFilter = Boolean(
    filter &&
    ((filter.status && filter.status !== "all") ||
      filter.group ||
      filter.applied !== undefined ||
      filter.severity ||
      filter.q),
  );
  const searchContexts = hasFilter && filter?.q ? buildSearchContextMap(input.entries) : undefined;
  const includedItems = hasFilter
    ? review.items.filter((item) =>
        matchesItemFilter(
          item,
          state(item.id),
          activity.get(item.id),
          filter!,
          searchContexts?.get(item.id),
        ),
      )
    : review.items;
  const includedGroups = hasFilter
    ? review.groups.filter((group) => includedItems.some((item) => item.group === group))
    : review.groups;

  const filterNote = hasFilter ? "（已按筛选条件导出子集）" : "";
  const out: string[] = [
    `# ${input.title} 澄清记录${filterNote}`,
    "",
    `> 依据审核文档（${input.sources.map((source) => `\`${source}\``).join("、")}）与系统记录生成，导出时间：${formatTime(input.generatedAt.toISOString())}。条目描述以审核文档为准。`,
    "",
    "## 汇总",
    "",
    `| 分组 | 条目数 | ${STATUSES.map((status) => STATUS_LABELS[status]).join(" | ")} | 待回复 | 已落地 |`,
    `| --- | --- | ${STATUSES.map(() => "---").join(" | ")} | --- | --- |`,
  ];
  let totalCount = 0;
  const totalByStatus = STATUSES.map(() => 0);
  let totalAwaiting = 0;
  let totalApplied = 0;
  for (const group of includedGroups) {
    const items = includedItems.filter((item) => item.group === group);
    const states = items.map((item) => state(item.id));
    const counts = STATUSES.map((status) => states.filter((s) => s.status === status).length);
    const awaiting = states.filter((s) => s.awaitingReply).length;
    const applied = states.filter((s) => s.applied).length;
    totalCount += items.length;
    counts.forEach((n, idx) => {
      totalByStatus[idx] = (totalByStatus[idx] ?? 0) + n;
    });
    totalAwaiting += awaiting;
    totalApplied += applied;
    out.push(
      `| ${tableCell(group.title)} | ${items.length} | ${counts.join(" | ")} | ${awaiting} | ${applied} |`,
    );
  }
  if (includedGroups.length > 1) {
    out.push(
      `| **合计** | ${totalCount} | ${totalByStatus.join(" | ")} | ${totalAwaiting} | ${totalApplied} |`,
    );
  }

  for (const group of includedGroups) {
    const items = includedItems.filter((item) => item.group === group);
    out.push(
      "",
      `## ${group.title}`,
      "",
      "| 编号 | 标题 | 状态 | 当前澄清 | 澄清人 / 时间 |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const item of items) {
      const { status, awaitingReply, applied } = state(item.id);
      const clarification = activity.get(item.id)?.latestClarification;
      out.push(
        `| ${item.id} | ${tableCell(item.title)} | ${STATUS_LABELS[status]}${awaitingReply ? "（待回复）" : ""}${applied ? "（已落地）" : ""} | ${tableCell(
          clarification?.body ?? "",
        )} | ${
          clarification
            ? `${tableCell(clarification.author.displayName)} / ${formatTime(clarification.createdAt)}`
            : ""
        } |`,
      );
    }
    for (const item of items) {
      const history = byItem.get(item.id);
      const itemResolutions = resolutionsByItem.get(item.id);
      const itemAcks = acksByItem.get(item.id);
      if (!history && !itemResolutions && !itemAcks) continue;
      out.push("", `### ${item.id} ${item.title.replace(/\r?\n/g, " ")}`, "");
      out.push(...renderTimeline(history, itemResolutions, itemAcks, item.digest));
    }
  }

  // Records are never dropped: full exports keep history of items removed from the review here.
  if (!hasFilter) {
    const known = new Set(review.items.map((item) => item.id));
    const orphanSet = new Set<string>([
      ...byItem.keys(),
      ...resolutionsByItem.keys(),
      ...acksByItem.keys(),
    ]);
    const orphaned = [...orphanSet].filter((id) => !known.has(id)).sort();
    if (orphaned.length) out.push("", "## 已从审核文档移除的条目");
    for (const id of orphaned) {
      out.push("", `### ${id}`, "");
      out.push(...renderTimeline(byItem.get(id), resolutionsByItem.get(id), acksByItem.get(id)));
    }
  }
  return `${out.join("\n")}\n`;
}
