import { canClarify, isRole, type Role } from "./users.js";
import type { Client, Row } from "@libsql/client";

export type EntryKind = "clarification" | "comment";

export const ENTRY_LABELS: Record<EntryKind, string> = {
  clarification: "澄清",
  comment: "评论",
};

export type ResolutionAction = "applied" | "reopened";

export const RESOLUTION_LABELS: Record<ResolutionAction, string> = {
  applied: "已落地",
  reopened: "取消已落地",
};

export interface Resolution {
  id: number;
  itemId: string;
  clarificationId: number;
  action: ResolutionAction;
  actor: string;
  by?: { id: number; username: string; displayName: string; role: Role };
  note: string;
  createdAt: string;
}

export interface NewResolution {
  itemId: string;
  action: ResolutionAction;
  actor: string;
  /** Optional authenticated user ID when resolved via Web or bound MCP account. */
  userId?: number;
  note?: string;
  /** Optional optimistic check: must match the item's current latest clarification ID. */
  clarificationId?: number;
  /** Optional current item digest: rejects resolving an answer recorded on older item text (`stale`). */
  itemDigest?: string;
}

export type ResolveResult =
  | { ok: true; resolution: Resolution }
  | { ok: false; reason: "no_clarification" }
  | { ok: false; reason: "stale_clarification"; latest: Entry }
  | { ok: false; reason: "stale_item"; latest: Entry };

export type AtomicResolveResult = ResolveResult | { ok: false; reason: "aborted" };

export interface EntryRetraction {
  by: { id: number; username: string; displayName: string; role: Role };
  createdAt: string;
}

export interface EntryAnchor {
  docPath: string;
  lineNumber: number;
  lineText: string;
  contextBefore: string;
  contextAfter: string;
}

export interface DiscussionAck {
  id: number;
  itemId: string;
  afterEntryId: number;
  by: { id: number; username: string; displayName: string; role: Role };
  note: string;
  createdAt: string;
}

export interface NewDiscussionAck {
  itemId: string;
  userId: number;
  /** Optimistic check: must match the latest active question comment ID (`needsReply`) on this item. */
  afterEntryId: number;
  note?: string;
}

export type AckDiscussionResult =
  | { ok: true; ack: DiscussionAck }
  | { ok: false; reason: "no_question" }
  | { ok: false; reason: "stale_question"; latestQuestionId: number };

export interface ItemAssignment {
  id: number;
  itemId: string;
  assignee?: { id: number; username: string; displayName: string; role: Role };
  assignedBy: { id: number; username: string; displayName: string; role: Role };
  createdAt: string;
}

export interface NewItemAssignment {
  itemId: string;
  /** Target user ID, or `null` to release / unassign the item. */
  assigneeUserId: number | null;
  assignedByUserId: number;
}

export interface StoreVersionSnapshot {
  maxEntryId: number;
  maxResolutionId: number;
  maxAckId: number;
  maxAssignmentId: number;
  retractionCount: number;
}

export interface Entry {
  id: number;
  itemId: string;
  kind: EntryKind;
  author: { id: number; username: string; displayName: string; role: Role };
  body: string;
  /** Digest of the item text the author was looking at. */
  itemDigest: string;
  /** Readable snapshot of item fields/body at the time this clarification was submitted. */
  itemSnapshot?: string;
  /** Structured inline anchor metadata captured when submitting a source-line comment. */
  anchor?: EntryAnchor;
  createdAt: string;
  /** Optional target entry ID within the same item that this entry replies to. */
  replyToId?: number;
  /**
   * For comments: whether this comment requests a reply and triggers `awaitingReply`.
   * Legacy records without an explicit flag fall back to `!canClarify(author.role)`.
   */
  needsReply?: boolean;
  /** Present when a comment has been retracted via append-only retraction log. */
  retracted?: EntryRetraction;
}

/**
 * Resolves whether an entry is a follow-up question that triggers `awaitingReply`.
 * Explicit `needsReply` takes precedence; legacy records without it fall back to `!canClarify(role)`.
 */
export function commentNeedsReply(entry: Pick<Entry, "kind" | "author" | "needsReply">): boolean {
  if (entry.kind !== "comment") return false;
  if (entry.needsReply !== undefined) return entry.needsReply;
  return !canClarify(entry.author.role);
}

export interface NewEntry {
  itemId: string;
  kind: EntryKind;
  userId: number;
  body: string;
  itemDigest: string;
  /** Optional readable snapshot of item text, persisted for clarifications to diff stale items. */
  itemSnapshot?: string;
  /** Optional structured inline anchor metadata, persisted for source-line comments. */
  anchor?: EntryAnchor;
  /** For clarifications: ID of the latest clarification the author saw (0 if none). */
  baseClarificationId?: number;
  /** Optional target entry ID within the same item that this entry replies to. */
  replyToId?: number;
  /**
   * For comments: whether to mark as awaiting reply.
   * When omitted, defaults to `!canClarify(author.role)` at write time.
   */
  needsReply?: boolean;
}

export interface RetractCommentInput {
  itemId: string;
  entryId: number;
  userId: number;
  userRole: Role;
}

export type RetractResult =
  | { ok: true; entry: Entry }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_comment"
        | "already_retracted"
        | "forbidden"
        | "has_subsequent_activity";
    };

export type AddResult = { ok: true; entry: Entry } | { ok: false; latest: Entry };

export interface ItemActivity {
  latestClarification?: Entry;
  /** ID of the latest active comment (any role). */
  latestCommentId?: number;
  /**
   * ID of the latest active follow-up comment (`needsReply === true`), or `0` when none exists.
   * Used to determine `awaitingReply`.
   */
  latestQuestionCommentId?: number;
  latestDiscussionAck?: DiscussionAck;
  latestResolution?: Resolution;
  latestAssignment?: ItemAssignment;
  entryCount: number;
  lastActivity: string;
}

const QUESTION_COMMENT_SQL = `entries.kind = 'comment' AND (
  entries.needs_reply = 1
  OR (entries.needs_reply IS NULL AND users.role NOT IN ('admin', 'product'))
)`;

const SELECT = `SELECT entries.*, users.username, users.display_name, users.role,
    er.target_entry_id AS reply_to_id,
    ret.user_id AS retracted_by_id,
    ret.created_at AS retracted_at,
    ret_u.username AS retracted_by_username,
    ret_u.display_name AS retracted_by_display_name,
    ret_u.role AS retracted_by_role,
    eis.snapshot_text AS item_snapshot,
    ea.doc_path AS anchor_doc_path,
    ea.line_number AS anchor_line_number,
    ea.line_text AS anchor_line_text,
    ea.context_before AS anchor_context_before,
    ea.context_after AS anchor_context_after
  FROM entries
  JOIN users ON users.id = entries.user_id
  LEFT JOIN entry_replies er ON er.entry_id = entries.id
  LEFT JOIN entry_retractions ret ON ret.entry_id = entries.id
  LEFT JOIN users ret_u ON ret_u.id = ret.user_id
  LEFT JOIN entry_item_snapshots eis ON eis.entry_id = entries.id
  LEFT JOIN entry_anchors ea ON ea.entry_id = entries.id`;

const SELECT_ACK = `SELECT da.*, u.username, u.display_name, u.role
  FROM discussion_acks da
  JOIN users u ON u.id = da.user_id`;

const SELECT_ASSIGNMENT = `SELECT ia.*,
    au.username AS assignee_username,
    au.display_name AS assignee_display_name,
    au.role AS assignee_role,
    bu.username AS assigned_by_username,
    bu.display_name AS assigned_by_display_name,
    bu.role AS assigned_by_role
  FROM item_assignments ia
  LEFT JOIN users au ON au.id = ia.assignee_user_id
  JOIN users bu ON bu.id = ia.assigned_by_user_id`;

function toEntry(row: Row): Entry {
  const kind = String(row.kind);
  if (kind !== "clarification" && kind !== "comment") throw new Error(`Unknown entry kind ${kind}`);
  const role = String(row.role);
  if (!isRole(role)) throw new Error(`Unknown role ${role}`);
  const entry: Entry = {
    id: Number(row.id),
    itemId: String(row.item_id),
    kind,
    author: {
      id: Number(row.user_id),
      username: String(row.username),
      displayName: String(row.display_name),
      role,
    },
    body: String(row.body),
    itemDigest: String(row.item_digest),
    createdAt: String(row.created_at),
  };
  if (row.item_snapshot !== null && row.item_snapshot !== undefined) {
    entry.itemSnapshot = String(row.item_snapshot);
  }
  if (
    row.anchor_doc_path !== null &&
    row.anchor_doc_path !== undefined &&
    row.anchor_line_number !== null &&
    row.anchor_line_number !== undefined
  ) {
    entry.anchor = {
      docPath: String(row.anchor_doc_path),
      lineNumber: Number(row.anchor_line_number),
      lineText: String(row.anchor_line_text ?? ""),
      contextBefore: String(row.anchor_context_before ?? ""),
      contextAfter: String(row.anchor_context_after ?? ""),
    };
  }
  if (row.reply_to_id !== null && row.reply_to_id !== undefined) {
    entry.replyToId = Number(row.reply_to_id);
  }
  if (kind === "comment") {
    entry.needsReply =
      row.needs_reply === null || row.needs_reply === undefined
        ? !canClarify(role)
        : Number(row.needs_reply) === 1;
  }
  if (row.retracted_by_id !== null && row.retracted_by_id !== undefined) {
    const retractedRole = String(row.retracted_by_role);
    if (!isRole(retractedRole)) throw new Error(`Unknown role ${retractedRole}`);
    entry.retracted = {
      by: {
        id: Number(row.retracted_by_id),
        username: String(row.retracted_by_username),
        displayName: String(row.retracted_by_display_name),
        role: retractedRole,
      },
      createdAt: String(row.retracted_at),
    };
  }
  return entry;
}

function toDiscussionAck(row: Row): DiscussionAck {
  const role = String(row.role);
  if (!isRole(role)) throw new Error(`Unknown role ${role}`);
  return {
    id: Number(row.id),
    itemId: String(row.item_id),
    afterEntryId: Number(row.after_entry_id),
    by: {
      id: Number(row.user_id),
      username: String(row.username),
      displayName: String(row.display_name),
      role,
    },
    note: String(row.note),
    createdAt: String(row.created_at),
  };
}
const SELECT_RESOLUTION = `SELECT r.id, r.item_id, r.clarification_id, r.action, r.actor, r.user_id, r.note, r.created_at,
  u.username AS by_username, u.display_name AS by_display_name, u.role AS by_role
  FROM resolutions r
  LEFT JOIN users u ON u.id = r.user_id`;

function toResolution(row: Row): Resolution {
  const action = String(row.action);
  if (action !== "applied" && action !== "reopened") {
    throw new Error(`Unknown resolution action ${action}`);
  }
  const resolution: Resolution = {
    id: Number(row.id),
    itemId: String(row.item_id),
    clarificationId: Number(row.clarification_id),
    action,
    actor: String(row.actor),
    note: String(row.note),
    createdAt: String(row.created_at),
  };
  if (
    row.user_id !== null &&
    row.user_id !== undefined &&
    row.by_username !== null &&
    row.by_username !== undefined
  ) {
    const byRole = String(row.by_role);
    if (!isRole(byRole)) throw new Error(`Unknown role ${byRole}`);
    resolution.by = {
      id: Number(row.user_id),
      username: String(row.by_username),
      displayName: String(row.by_display_name),
      role: byRole,
    };
  }
  return resolution;
}

function toAssignment(row: Row): ItemAssignment {
  const assignedByRole = String(row.assigned_by_role);
  if (!isRole(assignedByRole)) throw new Error(`Unknown role ${assignedByRole}`);
  const assignment: ItemAssignment = {
    id: Number(row.id),
    itemId: String(row.item_id),
    assignedBy: {
      id: Number(row.assigned_by_user_id),
      username: String(row.assigned_by_username),
      displayName: String(row.assigned_by_display_name),
      role: assignedByRole,
    },
    createdAt: String(row.created_at),
  };
  if (row.assignee_user_id !== null && row.assignee_user_id !== undefined) {
    const assigneeRole = String(row.assignee_role);
    if (!isRole(assigneeRole)) throw new Error(`Unknown role ${assigneeRole}`);
    assignment.assignee = {
      id: Number(row.assignee_user_id),
      username: String(row.assignee_username),
      displayName: String(row.assignee_display_name),
      role: assigneeRole,
    };
  }
  return assignment;
}

/**
 * Append-only clarification log. An item's current answer is its latest clarification; a new
 * clarification must name the one it replaces, so two people answering at once cannot silently
 * bury each other's answer.
 */
export class EntryStore {
  constructor(private readonly client: Client) {}

  async add(entry: NewEntry, now = new Date()): Promise<AddResult> {
    const tx = await this.client.transaction("write");
    try {
      if (entry.kind === "clarification") {
        const latest = await tx.execute({
          sql: `${SELECT} WHERE entries.item_id = ? AND entries.kind = 'clarification'
                ORDER BY entries.id DESC LIMIT 1`,
          args: [entry.itemId],
        });
        const row = latest.rows[0];
        if (row && Number(row.id) !== entry.baseClarificationId) {
          await tx.rollback();
          return { ok: false, latest: toEntry(row) };
        }
        if (!row && entry.baseClarificationId !== undefined && entry.baseClarificationId !== 0) {
          await tx.rollback();
          throw new Error(
            `Invalid base clarification ${entry.baseClarificationId} for unclarified item ${entry.itemId}`,
          );
        }
      }
      if (entry.replyToId !== undefined) {
        const target = await tx.execute({
          sql: `SELECT id, item_id FROM entries WHERE id = ?`,
          args: [entry.replyToId],
        });
        const targetRow = target.rows[0];
        if (!targetRow || String(targetRow.item_id) !== entry.itemId) {
          await tx.rollback();
          throw new Error(`Invalid reply target ${entry.replyToId} for item ${entry.itemId}`);
        }
      }
      const inserted =
        entry.kind === "comment" && entry.needsReply === undefined
          ? await tx.execute({
              sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at, needs_reply)
                    VALUES (?, ?, ?, ?, ?, ?, CASE WHEN (SELECT role FROM users WHERE id = ?) NOT IN ('admin', 'product') THEN 1 ELSE 0 END)
                    RETURNING id`,
              args: [
                entry.itemId,
                entry.kind,
                entry.userId,
                entry.body,
                entry.itemDigest,
                now.toISOString(),
                entry.userId,
              ],
            })
          : await tx.execute({
              sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at, needs_reply)
                    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
              args: [
                entry.itemId,
                entry.kind,
                entry.userId,
                entry.body,
                entry.itemDigest,
                now.toISOString(),
                entry.kind === "comment" ? (entry.needsReply ? 1 : 0) : null,
              ],
            });
      const id = inserted.rows[0]?.id;
      if (id !== undefined && entry.replyToId !== undefined) {
        await tx.execute({
          sql: `INSERT INTO entry_replies (entry_id, target_entry_id) VALUES (?, ?)`,
          args: [id, entry.replyToId],
        });
      }
      if (id !== undefined && entry.kind === "clarification" && entry.itemSnapshot !== undefined) {
        await tx.execute({
          sql: `INSERT INTO entry_item_snapshots (entry_id, item_digest, snapshot_text)
                VALUES (?, ?, ?)`,
          args: [id, entry.itemDigest, entry.itemSnapshot],
        });
      }
      if (id !== undefined && entry.kind === "comment" && entry.anchor !== undefined) {
        await tx.execute({
          sql: `INSERT INTO entry_anchors (entry_id, doc_path, line_number, line_text, context_before, context_after)
                VALUES (?, ?, ?, ?, ?, ?)`,
          args: [
            id,
            entry.anchor.docPath,
            entry.anchor.lineNumber,
            entry.anchor.lineText,
            entry.anchor.contextBefore,
            entry.anchor.contextAfter,
          ],
        });
      }
      const row = (await tx.execute({ sql: `${SELECT} WHERE entries.id = ?`, args: [id ?? null] }))
        .rows[0];
      await tx.commit();
      if (!row) throw new Error("INSERT returned no row");
      return { ok: true, entry: toEntry(row) };
    } finally {
      tx.close();
    }
  }

  /**
   * Retracts a comment via append-only `entry_retractions`.
   * Clarifications cannot be retracted; non-admins can only retract their own comment when no
   * subsequent active entry exists on the item. Admins may force-retract any active comment
   * without affecting subsequent clarifications or comments.
   */
  async retractComment(input: RetractCommentInput, now = new Date()): Promise<RetractResult> {
    const tx = await this.client.transaction("write");
    try {
      const existing = await tx.execute({
        sql: `${SELECT} WHERE entries.id = ? AND entries.item_id = ?`,
        args: [input.entryId, input.itemId],
      });
      const row = existing.rows[0];
      if (!row) {
        await tx.rollback();
        return { ok: false, reason: "not_found" };
      }
      const entry = toEntry(row);
      if (entry.kind !== "comment") {
        await tx.rollback();
        return { ok: false, reason: "not_comment" };
      }
      if (entry.retracted) {
        await tx.rollback();
        return { ok: false, reason: "already_retracted" };
      }
      if (input.userRole !== "admin" && entry.author.id !== input.userId) {
        await tx.rollback();
        return { ok: false, reason: "forbidden" };
      }
      if (input.userRole !== "admin") {
        const subsequent = await tx.execute({
          sql: `SELECT 1 FROM entries e
                LEFT JOIN entry_retractions r ON r.entry_id = e.id
                WHERE e.item_id = ? AND e.id > ? AND r.entry_id IS NULL
                LIMIT 1`,
          args: [input.itemId, input.entryId],
        });
        if (subsequent.rows.length > 0) {
          await tx.rollback();
          return { ok: false, reason: "has_subsequent_activity" };
        }
      }
      await tx.execute({
        sql: `INSERT INTO entry_retractions (entry_id, user_id, created_at) VALUES (?, ?, ?)`,
        args: [input.entryId, input.userId, now.toISOString()],
      });
      const updated = (
        await tx.execute({ sql: `${SELECT} WHERE entries.id = ?`, args: [input.entryId] })
      ).rows[0];
      await tx.commit();
      if (!updated) throw new Error("Retracted entry vanished");
      return { ok: true, entry: toEntry(updated) };
    } finally {
      tx.close();
    }
  }

  async entriesFor(itemId: string): Promise<Entry[]> {
    const result = await this.client.execute({
      sql: `${SELECT} WHERE entries.item_id = ? ORDER BY entries.id`,
      args: [itemId],
    });
    return result.rows.map(toEntry);
  }

  async entriesForMany(itemIds: readonly string[]): Promise<Map<string, Entry[]>> {
    const unique = [...new Set(itemIds)];
    const map = new Map<string, Entry[]>();
    if (unique.length === 0) return map;
    const placeholders = unique.map(() => "?").join(", ");
    const result = await this.client.execute({
      sql: `${SELECT} WHERE entries.item_id IN (${placeholders}) ORDER BY entries.item_id, entries.id`,
      args: unique,
    });
    for (const row of result.rows) {
      const entry = toEntry(row);
      const list = map.get(entry.itemId);
      if (list) list.push(entry);
      else map.set(entry.itemId, [entry]);
    }
    return map;
  }

  async all(): Promise<Entry[]> {
    const result = await this.client.execute(`${SELECT} ORDER BY entries.item_id, entries.id`);
    return result.rows.map(toEntry);
  }
  async resolve(input: NewResolution, now = new Date()): Promise<ResolveResult> {
    const tx = await this.client.transaction("write");
    try {
      const latest = await tx.execute({
        sql: `${SELECT} WHERE entries.item_id = ? AND entries.kind = 'clarification'
              ORDER BY entries.id DESC LIMIT 1`,
        args: [input.itemId],
      });
      const latestRow = latest.rows[0];
      if (!latestRow) {
        await tx.rollback();
        return { ok: false, reason: "no_clarification" };
      }
      const clarificationId = Number(latestRow.id);
      if (input.clarificationId !== undefined && input.clarificationId !== clarificationId) {
        await tx.rollback();
        return { ok: false, reason: "stale_clarification", latest: toEntry(latestRow) };
      }
      if (input.itemDigest !== undefined && String(latestRow.item_digest) !== input.itemDigest) {
        await tx.rollback();
        return { ok: false, reason: "stale_item", latest: toEntry(latestRow) };
      }
      const inserted = await tx.execute({
        sql: `INSERT INTO resolutions (item_id, clarification_id, action, actor, user_id, note, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        args: [
          input.itemId,
          clarificationId,
          input.action,
          input.actor.trim() || "cli",
          input.userId ?? null,
          input.note?.trim() ?? "",
          now.toISOString(),
        ],
      });
      const insertedId = inserted.rows[0]?.id;
      const row = (
        await tx.execute({ sql: `${SELECT_RESOLUTION} WHERE r.id = ?`, args: [insertedId ?? null] })
      ).rows[0];
      await tx.commit();
      if (!row) throw new Error("INSERT returned no row");
      return { ok: true, resolution: toResolution(row) };
    } finally {
      tx.close();
    }
  }

  /**
   * Atomically resolves multiple items in a single SQLite write transaction.
   * If any item fails optimistic validation, rolls back all writes and reports every item's check.
   */
  async resolveBatchAtomic(
    inputs: readonly NewResolution[],
    now = new Date(),
  ): Promise<{ committed: boolean; results: AtomicResolveResult[] }> {
    const tx = await this.client.transaction("write");
    try {
      const checked: Array<
        | { ok: true; input: NewResolution; clarificationId: number }
        | { ok: false; result: ResolveResult }
      > = [];
      let anyFailed = false;

      for (const input of inputs) {
        const latest = await tx.execute({
          sql: `${SELECT} WHERE entries.item_id = ? AND entries.kind = 'clarification'
                ORDER BY entries.id DESC LIMIT 1`,
          args: [input.itemId],
        });
        const latestRow = latest.rows[0];
        if (!latestRow) {
          anyFailed = true;
          checked.push({ ok: false, result: { ok: false, reason: "no_clarification" } });
          continue;
        }
        const clarificationId = Number(latestRow.id);
        if (input.clarificationId !== undefined && input.clarificationId !== clarificationId) {
          anyFailed = true;
          checked.push({
            ok: false,
            result: { ok: false, reason: "stale_clarification", latest: toEntry(latestRow) },
          });
          continue;
        }
        if (input.itemDigest !== undefined && String(latestRow.item_digest) !== input.itemDigest) {
          anyFailed = true;
          checked.push({
            ok: false,
            result: { ok: false, reason: "stale_item", latest: toEntry(latestRow) },
          });
          continue;
        }
        checked.push({ ok: true, input, clarificationId });
      }

      if (anyFailed) {
        await tx.rollback();
        return {
          committed: false,
          results: checked.map((c) => (c.ok ? { ok: false, reason: "aborted" } : c.result)),
        };
      }

      const results: ResolveResult[] = [];
      const nowIso = now.toISOString();
      for (const item of checked) {
        if (!item.ok) continue;
        const inserted = await tx.execute({
          sql: `INSERT INTO resolutions (item_id, clarification_id, action, actor, user_id, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          args: [
            item.input.itemId,
            item.clarificationId,
            item.input.action,
            item.input.actor.trim() || "cli",
            item.input.userId ?? null,
            item.input.note?.trim() ?? "",
            nowIso,
          ],
        });
        const insertedId = inserted.rows[0]?.id;
        const row = (
          await tx.execute({
            sql: `${SELECT_RESOLUTION} WHERE r.id = ?`,
            args: [insertedId ?? null],
          })
        ).rows[0];
        if (!row) throw new Error("INSERT returned no row");
        results.push({ ok: true, resolution: toResolution(row) });
      }
      await tx.commit();
      return { committed: true, results };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    } finally {
      tx.close();
    }
  }

  async resolutionsFor(itemId: string): Promise<Resolution[]> {
    const result = await this.client.execute({
      sql: `${SELECT_RESOLUTION} WHERE r.item_id = ? ORDER BY r.id`,
      args: [itemId],
    });
    return result.rows.map(toResolution);
  }

  async allResolutions(): Promise<Resolution[]> {
    const result = await this.client.execute(`${SELECT_RESOLUTION} ORDER BY r.item_id, r.id`);
    return result.rows.map(toResolution);
  }

  /**
   * Appends a "discussion answered (conclusion unchanged)" acknowledgement to clear `awaitingReply`
   * without creating a duplicate clarification entry. Rejects optimistically if a newer question
   * arrived after `afterEntryId`.
   */
  async ackDiscussion(input: NewDiscussionAck, now = new Date()): Promise<AckDiscussionResult> {
    const tx = await this.client.transaction("write");
    try {
      const latest = await tx.execute({
        sql: `SELECT MAX(entries.id) AS latest_id
              FROM entries
              JOIN users ON users.id = entries.user_id
              LEFT JOIN entry_retractions ret ON ret.entry_id = entries.id
              WHERE entries.item_id = ?
                AND ${QUESTION_COMMENT_SQL}
                AND ret.entry_id IS NULL`,
        args: [input.itemId],
      });
      const rawLatest = latest.rows[0]?.latest_id;
      if (rawLatest === null || rawLatest === undefined) {
        await tx.rollback();
        return { ok: false, reason: "no_question" };
      }
      const latestQuestionId = Number(rawLatest);
      if (latestQuestionId !== input.afterEntryId) {
        await tx.rollback();
        return { ok: false, reason: "stale_question", latestQuestionId };
      }
      const inserted = await tx.execute({
        sql: `INSERT INTO discussion_acks (item_id, after_entry_id, user_id, note, created_at)
              VALUES (?, ?, ?, ?, ?) RETURNING id`,
        args: [
          input.itemId,
          input.afterEntryId,
          input.userId,
          input.note?.trim() ?? "",
          now.toISOString(),
        ],
      });
      const id = inserted.rows[0]?.id;
      const row = (await tx.execute({ sql: `${SELECT_ACK} WHERE da.id = ?`, args: [id ?? null] }))
        .rows[0];
      await tx.commit();
      if (!row) throw new Error("INSERT returned no row");
      return { ok: true, ack: toDiscussionAck(row) };
    } finally {
      tx.close();
    }
  }

  async discussionAcksFor(itemId: string): Promise<DiscussionAck[]> {
    const result = await this.client.execute({
      sql: `${SELECT_ACK} WHERE da.item_id = ? ORDER BY da.id`,
      args: [itemId],
    });
    return result.rows.map(toDiscussionAck);
  }

  async discussionAcksForMany(itemIds: readonly string[]): Promise<Map<string, DiscussionAck[]>> {
    const unique = [...new Set(itemIds)];
    const map = new Map<string, DiscussionAck[]>();
    if (unique.length === 0) return map;
    const placeholders = unique.map(() => "?").join(", ");
    const result = await this.client.execute({
      sql: `${SELECT_ACK} WHERE da.item_id IN (${placeholders}) ORDER BY da.item_id, da.id`,
      args: unique,
    });
    for (const row of result.rows) {
      const ack = toDiscussionAck(row);
      const list = map.get(ack.itemId);
      if (list) list.push(ack);
      else map.set(ack.itemId, [ack]);
    }
    return map;
  }

  async resolutionsForMany(itemIds: readonly string[]): Promise<Map<string, Resolution[]>> {
    const unique = [...new Set(itemIds)];
    const map = new Map<string, Resolution[]>();
    if (unique.length === 0) return map;
    const placeholders = unique.map(() => "?").join(", ");
    const result = await this.client.execute({
      sql: `${SELECT_RESOLUTION} WHERE r.item_id IN (${placeholders}) ORDER BY r.item_id, r.id`,
      args: unique,
    });
    for (const row of result.rows) {
      const res = toResolution(row);
      const list = map.get(res.itemId);
      if (list) list.push(res);
      else map.set(res.itemId, [res]);
    }
    return map;
  }

  async allDiscussionAcks(): Promise<DiscussionAck[]> {
    const result = await this.client.execute(`${SELECT_ACK} ORDER BY da.item_id, da.id`);
    return result.rows.map(toDiscussionAck);
  }

  /** Appends an assignment or unassignment record for an item (deduplicating no-op re-assignments). */
  async assignItem(input: NewItemAssignment, now = new Date()): Promise<ItemAssignment> {
    const latestRes = await this.client.execute({
      sql: `${SELECT_ASSIGNMENT} WHERE ia.item_id = ? ORDER BY ia.id DESC LIMIT 1`,
      args: [input.itemId],
    });
    const latestRow = latestRes.rows[0];
    if (latestRow) {
      const latest = toAssignment(latestRow);
      if ((latest.assignee?.id ?? null) === input.assigneeUserId) {
        return latest;
      }
    }
    const inserted = await this.client.execute({
      sql: `INSERT INTO item_assignments (item_id, assignee_user_id, assigned_by_user_id, created_at)
            VALUES (?, ?, ?, ?) RETURNING id`,
      args: [input.itemId, input.assigneeUserId, input.assignedByUserId, now.toISOString()],
    });
    const id = inserted.rows[0]?.id;
    const row = (
      await this.client.execute({ sql: `${SELECT_ASSIGNMENT} WHERE ia.id = ?`, args: [id ?? null] })
    ).rows[0];
    if (!row) throw new Error("INSERT returned no row");
    return toAssignment(row);
  }

  async assignmentsFor(itemId: string): Promise<ItemAssignment[]> {
    const result = await this.client.execute({
      sql: `${SELECT_ASSIGNMENT} WHERE ia.item_id = ? ORDER BY ia.id`,
      args: [itemId],
    });
    return result.rows.map(toAssignment);
  }

  async allAssignments(): Promise<ItemAssignment[]> {
    const result = await this.client.execute(`${SELECT_ASSIGNMENT} ORDER BY ia.id`);
    return result.rows.map(toAssignment);
  }

  async latestAssignments(): Promise<Map<string, ItemAssignment>> {
    const result = await this.client.execute(
      `${SELECT_ASSIGNMENT} WHERE ia.id IN (SELECT MAX(id) FROM item_assignments GROUP BY item_id)`,
    );
    return new Map(result.rows.map((row) => [String(row.item_id), toAssignment(row)]));
  }

  async latestAssignmentsForMany(itemIds: readonly string[]): Promise<Map<string, ItemAssignment>> {
    const unique = [...new Set(itemIds)];
    if (unique.length === 0) return new Map();
    const placeholders = unique.map(() => "?").join(", ");
    const result = await this.client.execute({
      sql: `${SELECT_ASSIGNMENT} WHERE ia.id IN (
        SELECT MAX(id) FROM item_assignments WHERE item_id IN (${placeholders}) GROUP BY item_id
      )`,
      args: unique,
    });
    return new Map(result.rows.map((row) => [String(row.item_id), toAssignment(row)]));
  }

  /** Lightweight monotonic version counters for non-intrusive live polling. */
  async versionSnapshot(): Promise<StoreVersionSnapshot> {
    const result = await this.client.execute(`SELECT
      (SELECT COALESCE(MAX(id), 0) FROM entries) AS max_entry_id,
      (SELECT COALESCE(MAX(id), 0) FROM resolutions) AS max_resolution_id,
      (SELECT COALESCE(MAX(id), 0) FROM discussion_acks) AS max_ack_id,
      (SELECT COALESCE(MAX(id), 0) FROM item_assignments) AS max_assignment_id,
      (SELECT COUNT(*) FROM entry_retractions) AS retraction_count`);
    const row = result.rows[0];
    return {
      maxEntryId: Number(row?.max_entry_id ?? 0),
      maxResolutionId: Number(row?.max_resolution_id ?? 0),
      maxAckId: Number(row?.max_ack_id ?? 0),
      maxAssignmentId: Number(row?.max_assignment_id ?? 0),
      retractionCount: Number(row?.retraction_count ?? 0),
    };
  }

  /** Returns every item ID that has any recorded entry (including retracted) or resolution. */
  async allItemIds(): Promise<string[]> {
    const result = await this.client.execute(
      `SELECT item_id FROM entries UNION SELECT item_id FROM resolutions ORDER BY item_id`,
    );
    return result.rows.map((row) => String(row.item_id));
  }

  async activity(): Promise<Map<string, ItemActivity>> {
    const [summary, clarifications, resolutions, acks, assignments] = await Promise.all([
      this.client
        .execute(`SELECT entries.item_id, COUNT(*) AS entry_count, MAX(entries.created_at) AS last_activity,
          MAX(CASE WHEN entries.kind = 'comment' THEN entries.id END) AS latest_comment_id,
          MAX(CASE WHEN ${QUESTION_COMMENT_SQL} THEN entries.id END) AS latest_question_comment_id
        FROM entries
        JOIN users ON users.id = entries.user_id
        LEFT JOIN entry_retractions ret ON ret.entry_id = entries.id
        WHERE ret.entry_id IS NULL
        GROUP BY entries.item_id`),
      this.client.execute(`${SELECT} WHERE entries.id IN (
          SELECT MAX(id) FROM entries WHERE kind = 'clarification' GROUP BY item_id)`),
      this.client.execute(`${SELECT_RESOLUTION} WHERE r.id IN (
          SELECT MAX(id) FROM resolutions GROUP BY item_id)`),
      this.client.execute(`${SELECT_ACK} WHERE da.id IN (
          SELECT MAX(id) FROM discussion_acks GROUP BY item_id)`),
      this.latestAssignments(),
    ]);
    const latest = new Map(clarifications.rows.map((row) => [String(row.item_id), toEntry(row)]));
    const latestResolutions = new Map(
      resolutions.rows.map((row) => [String(row.item_id), toResolution(row)]),
    );
    const latestAcks = new Map(acks.rows.map((row) => [String(row.item_id), toDiscussionAck(row)]));
    const map = new Map<string, ItemActivity>();
    for (const row of summary.rows) {
      const itemId = String(row.item_id);
      const commentId = row.latest_comment_id;
      const questionId = row.latest_question_comment_id;
      map.set(itemId, {
        latestClarification: latest.get(itemId),
        latestCommentId: commentId === null ? undefined : Number(commentId),
        latestQuestionCommentId: questionId === null ? 0 : Number(questionId),
        latestDiscussionAck: latestAcks.get(itemId),
        latestResolution: latestResolutions.get(itemId),
        latestAssignment: assignments.get(itemId),
        entryCount: Number(row.entry_count),
        lastActivity: String(row.last_activity),
      });
    }
    for (const [itemId, assignment] of assignments) {
      if (!map.has(itemId)) {
        map.set(itemId, {
          latestAssignment: assignment,
          entryCount: 0,
          lastActivity: "",
        });
      }
    }
    return map;
  }
}
