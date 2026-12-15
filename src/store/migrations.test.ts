import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { openDatabase } from "./database.js";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "./migrations.js";

test("upgrades a legacy v0.6.1 database (user_version = 0) losslessly and enforces append-only triggers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-mig-"));
  const dbPath = join(dir, "legacy.db");
  try {
    // Build a realistic pre-migration v0.6.1 DB with user_version = 0 and existing records.
    const legacy = createClient({ url: pathToFileURL(dbPath).href });
    try {
      await legacy.execute("PRAGMA foreign_keys = ON");
      await legacy.batch([...(MIGRATIONS[0]!.statements ?? [])], "write");
      await legacy.execute({
        sql: `INSERT INTO users (username, display_name, role, password_hash, disabled, created_at)
              VALUES ('pm', '产品', 'product', 'hash', 0, '2026-01-01T00:00:00.000Z')`,
      });
      await legacy.execute({
        sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at)
              VALUES ('A1', 'clarification', 1, '历史结论', 'd1', '2026-01-01T01:00:00.000Z')`,
      });
      const ver = await legacy.execute("PRAGMA user_version");
      assert.equal(Number(ver.rows[0]?.user_version), 0);
    } finally {
      legacy.close();
    }

    // Open with current openDatabase -> runs v1..CURRENT_SCHEMA_VERSION cleanly.
    const upgraded = await openDatabase(dbPath);
    try {
      const ver = await upgraded.execute("PRAGMA user_version");
      assert.equal(Number(ver.rows[0]?.user_version), CURRENT_SCHEMA_VERSION);

      // Existing data is 100% preserved.
      const existing = await upgraded.execute("SELECT item_id, body FROM entries");
      assert.equal(existing.rows.length, 1);
      assert.equal(existing.rows[0]?.item_id, "A1");
      assert.equal(existing.rows[0]?.body, "历史结论");

      // New tables accept inserts and reject UPDATE / DELETE via append-only triggers.
      await upgraded.execute({
        sql: `INSERT INTO entry_item_snapshots (entry_id, item_digest, snapshot_text)
              VALUES (1, 'd1', '标题：旧标题')`,
      });
      await assert.rejects(
        () => upgraded.execute("UPDATE entry_item_snapshots SET snapshot_text = 'x'"),
        /append-only/,
      );
      await assert.rejects(
        () => upgraded.execute("DELETE FROM entry_item_snapshots"),
        /append-only/,
      );

      await upgraded.execute({
        sql: `INSERT INTO entry_anchors (entry_id, doc_path, line_number, line_text, context_before, context_after)
              VALUES (1, 'specs/login.md', 3, '输错 5 次锁定。', '# 登录', '')`,
      });
      await assert.rejects(
        () => upgraded.execute("UPDATE entry_anchors SET line_number = 4"),
        /append-only/,
      );
      await assert.rejects(() => upgraded.execute("DELETE FROM entry_anchors"), /append-only/);

      await upgraded.execute({
        sql: `INSERT INTO discussion_acks (item_id, after_entry_id, user_id, note, created_at)
              VALUES ('A1', 1, 1, '结论不变', '2026-01-02T00:00:00.000Z')`,
      });
      await assert.rejects(
        () => upgraded.execute("UPDATE discussion_acks SET note = 'x'"),
        /append-only/,
      );
      await assert.rejects(() => upgraded.execute("DELETE FROM discussion_acks"), /append-only/);

      // V4: viewer role, last_login_at, and session device metadata work with FK intact.
      await upgraded.execute({
        sql: `INSERT INTO users (username, display_name, role, password_hash, disabled, created_at, last_login_at)
              VALUES ('guest', '只读', 'viewer', 'hash', 0, '2026-01-03T00:00:00.000Z', '2026-01-03T01:00:00.000Z')`,
      });
      await upgraded.execute({
        sql: `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, last_seen_at)
              VALUES ('tok1', 2, '2026-01-03T00:00:00.000Z', '2026-02-01T00:00:00.000Z', 'Mozilla/5.0', '2026-01-03T01:00:00.000Z')`,
      });

      // V5: api_tokens table accepts scoped PAT records.
      await upgraded.execute({
        sql: `INSERT INTO api_tokens (user_id, name, token_hash, scopes, created_at)
              VALUES (1, 'CLI', 'hash1', 'read,comment,resolve', '2026-01-03T00:00:00.000Z')`,
      });

      // V6: item_assignments enforces append-only triggers.
      await upgraded.execute({
        sql: `INSERT INTO item_assignments (item_id, assignee_user_id, assigned_by_user_id, created_at)
              VALUES ('A1', 1, 1, '2026-01-03T00:00:00.000Z')`,
      });
      await assert.rejects(
        () => upgraded.execute("UPDATE item_assignments SET assignee_user_id = NULL"),
        /append-only/,
      );
      await assert.rejects(() => upgraded.execute("DELETE FROM item_assignments"), /append-only/);

      // V7: entries.needs_reply accepts 0/1/NULL, preserves legacy NULL rows, and rejects invalid values.
      await upgraded.execute({
        sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at, needs_reply)
              VALUES ('A1', 'comment', 1, '管理员追问', 'd1', '2026-01-04T00:00:00.000Z', 1)`,
      });
      await assert.rejects(
        () =>
          upgraded.execute({
            sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at, needs_reply)
                  VALUES ('A1', 'comment', 1, '非法标记', 'd1', '2026-01-04T00:01:00.000Z', 2)`,
          }),
        /CHECK/,
      );

      // V8: resolutions.user_id accepts nullable FK to users while remaining append-only.
      await upgraded.execute({
        sql: `INSERT INTO resolutions (item_id, clarification_id, action, actor, user_id, note, created_at)
              VALUES ('A1', 1, 'applied', '产品', 1, '已落地', '2026-01-05T00:00:00.000Z')`,
      });
      await upgraded.execute({
        sql: `INSERT INTO resolutions (item_id, clarification_id, action, actor, user_id, note, created_at)
              VALUES ('A1', 1, 'reopened', 'cli', NULL, 'CLI 重开', '2026-01-05T01:00:00.000Z')`,
      });

      const fk = await upgraded.execute("PRAGMA foreign_key_check");
      assert.equal(fk.rows.length, 0);
    } finally {
      upgraded.close();
    }

    // Re-opening is idempotent.
    const reopened = await openDatabase(dbPath);
    try {
      const ver = await reopened.execute("PRAGMA user_version");
      assert.equal(Number(ver.rows[0]?.user_version), CURRENT_SCHEMA_VERSION);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("refuses to open a database whose user_version is newer than supported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-mig-future-"));
  const dbPath = join(dir, "future.db");
  try {
    const client = createClient({ url: pathToFileURL(dbPath).href });
    try {
      await client.execute(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 5}`);
    } finally {
      client.close();
    }
    await assert.rejects(
      () => openDatabase(dbPath),
      /Database schema version .* is newer than supported/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
