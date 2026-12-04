import { isRole, type Role } from "./users.js";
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
  note: string;
  createdAt: string;
}

export interface NewResolution {
  itemId: string;
  action: ResolutionAction;
  actor: string;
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

export interface EntryRetraction {
  by: { id: number; username: string; displayName: string; role: Role };
  createdAt: string;
}

export interface Entry {
  id: number;
  itemId: string;
  kind: EntryKind;
  author: { id: number; username: string; displayName: string; role: Role };
  body: string;
  /** Digest of the item text the author was looking at. */
  itemDigest: string;
  createdAt: string;
  /** Optional target entry ID within the same item that this entry replies to. */
  replyToId?: number;
  /** Present when a comment has been retracted via append-only retraction log. */
  retracted?: EntryRetraction;
}

export interface NewEntry {
  itemId: string;
  kind: EntryKind;
  userId: number;
  body: string;
  itemDigest: string;
  /** For clarifications: ID of the latest clarification the author saw (0 if none). */
  baseClarificationId?: number;
  /** Optional target entry ID within the same item that this entry replies to. */
  replyToId?: number;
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
  /** ID of the latest comment, to tell whether a question came in after the last clarification. */
  latestCommentId?: number;
  latestResolution?: Resolution;
  entryCount: number;
  lastActivity: string;
}

const SELECT = `SELECT entries.*, users.username, users.display_name, users.role,
    er.target_entry_id AS reply_to_id,
    ret.user_id AS retracted_by_id,
    ret.created_at AS retracted_at,
    ret_u.username AS retracted_by_username,
    ret_u.display_name AS retracted_by_display_name,
    ret_u.role AS retracted_by_role
  FROM entries
  JOIN users ON users.id = entries.user_id
  LEFT JOIN entry_replies er ON er.entry_id = entries.id
  LEFT JOIN entry_retractions ret ON ret.entry_id = entries.id
  LEFT JOIN users ret_u ON ret_u.id = ret.user_id`;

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
  if (row.reply_to_id !== null && row.reply_to_id !== undefined) {
    entry.replyToId = Number(row.reply_to_id);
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
function toResolution(row: Row): Resolution {
  const action = String(row.action);
  if (action !== "applied" && action !== "reopened") {
    throw new Error(`Unknown resolution action ${action}`);
  }
  return {
    id: Number(row.id),
    itemId: String(row.item_id),
    clarificationId: Number(row.clarification_id),
    action,
    actor: String(row.actor),
    note: String(row.note),
    createdAt: String(row.created_at),
  };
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
      const inserted = await tx.execute({
        sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at)
              VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        args: [
          entry.itemId,
          entry.kind,
          entry.userId,
          entry.body,
          entry.itemDigest,
          now.toISOString(),
        ],
      });
      const id = inserted.rows[0]?.id;
      if (id !== undefined && entry.replyToId !== undefined) {
        await tx.execute({
          sql: `INSERT INTO entry_replies (entry_id, target_entry_id) VALUES (?, ?)`,
          args: [id, entry.replyToId],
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
        sql: `INSERT INTO resolutions (item_id, clarification_id, action, actor, note, created_at)
              VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
        args: [
          input.itemId,
          clarificationId,
          input.action,
          input.actor.trim() || "cli",
          input.note?.trim() ?? "",
          now.toISOString(),
        ],
      });
      const row = inserted.rows[0];
      await tx.commit();
      if (!row) throw new Error("INSERT returned no row");
      return { ok: true, resolution: toResolution(row) };
    } finally {
      tx.close();
    }
  }

  async resolutionsFor(itemId: string): Promise<Resolution[]> {
    const result = await this.client.execute({
      sql: `SELECT * FROM resolutions WHERE item_id = ? ORDER BY id`,
      args: [itemId],
    });
    return result.rows.map(toResolution);
  }

  async allResolutions(): Promise<Resolution[]> {
    const result = await this.client.execute(`SELECT * FROM resolutions ORDER BY item_id, id`);
    return result.rows.map(toResolution);
  }

  async activity(): Promise<Map<string, ItemActivity>> {
    const [summary, clarifications, resolutions] = await Promise.all([
      this.client
        .execute(`SELECT entries.item_id, COUNT(*) AS entry_count, MAX(entries.created_at) AS last_activity,
          MAX(CASE WHEN entries.kind = 'comment' THEN entries.id END) AS latest_comment_id
        FROM entries
        LEFT JOIN entry_retractions ret ON ret.entry_id = entries.id
        WHERE ret.entry_id IS NULL
        GROUP BY entries.item_id`),
      this.client.execute(`${SELECT} WHERE entries.id IN (
          SELECT MAX(id) FROM entries WHERE kind = 'clarification' GROUP BY item_id)`),
      this.client.execute(`SELECT * FROM resolutions WHERE id IN (
          SELECT MAX(id) FROM resolutions GROUP BY item_id)`),
    ]);
    const latest = new Map(clarifications.rows.map((row) => [String(row.item_id), toEntry(row)]));
    const latestResolutions = new Map(
      resolutions.rows.map((row) => [String(row.item_id), toResolution(row)]),
    );
    return new Map(
      summary.rows.map((row) => {
        const itemId = String(row.item_id);
        const commentId = row.latest_comment_id;
        return [
          itemId,
          {
            latestClarification: latest.get(itemId),
            latestCommentId: commentId === null ? undefined : Number(commentId),
            latestResolution: latestResolutions.get(itemId),
            entryCount: Number(row.entry_count),
            lastActivity: String(row.last_activity),
          },
        ];
      }),
    );
  }
}
