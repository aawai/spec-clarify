import type { Client } from "@libsql/client";

export interface Migration {
  version: number;
  description: string;
  statements?: readonly string[];
  /** Optional imperative migration for table rebuilds requiring `PRAGMA foreign_keys = OFF`. */
  run?: (client: Client) => Promise<void>;
}

/**
 * Ordered, forward-only SQLite schema migrations keyed by `PRAGMA user_version`.
 * Every history/audit table enforces append-only semantics via SQLite triggers.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: "baseline schema (users, sessions, entries, resolutions, retractions, replies)",
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'product', 'engineer')),
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users (id),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)",
      `CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('clarification', 'comment')),
        user_id INTEGER NOT NULL REFERENCES users (id),
        body TEXT NOT NULL,
        item_digest TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS entries_item ON entries (item_id, id)",
      `CREATE TRIGGER IF NOT EXISTS entries_no_update BEFORE UPDATE ON entries
        BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS entries_no_delete BEFORE DELETE ON entries
        BEGIN SELECT RAISE(ABORT, 'entries are append-only'); END`,
      `CREATE TABLE IF NOT EXISTS resolutions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL,
        clarification_id INTEGER NOT NULL REFERENCES entries (id),
        action TEXT NOT NULL CHECK (action IN ('applied', 'reopened')),
        actor TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS resolutions_item ON resolutions (item_id, id)",
      `CREATE TRIGGER IF NOT EXISTS resolutions_no_update BEFORE UPDATE ON resolutions
        BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS resolutions_no_delete BEFORE DELETE ON resolutions
        BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END`,
      `CREATE TABLE IF NOT EXISTS entry_retractions (
        entry_id INTEGER PRIMARY KEY REFERENCES entries (id),
        user_id INTEGER NOT NULL REFERENCES users (id),
        created_at TEXT NOT NULL
      )`,
      `CREATE TRIGGER IF NOT EXISTS entry_retractions_no_update BEFORE UPDATE ON entry_retractions
        BEGIN SELECT RAISE(ABORT, 'entry_retractions are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS entry_retractions_no_delete BEFORE DELETE ON entry_retractions
        BEGIN SELECT RAISE(ABORT, 'entry_retractions are append-only'); END`,
      `CREATE TABLE IF NOT EXISTS entry_replies (
        entry_id INTEGER PRIMARY KEY REFERENCES entries (id),
        target_entry_id INTEGER NOT NULL REFERENCES entries (id)
      )`,
      "CREATE INDEX IF NOT EXISTS entry_replies_target ON entry_replies (target_entry_id)",
      `CREATE TRIGGER IF NOT EXISTS entry_replies_no_update BEFORE UPDATE ON entry_replies
        BEGIN SELECT RAISE(ABORT, 'entry_replies are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS entry_replies_no_delete BEFORE DELETE ON entry_replies
        BEGIN SELECT RAISE(ABORT, 'entry_replies are append-only'); END`,
    ],
  },
  {
    version: 2,
    description: "clarification item text snapshots for stale diffing",
    statements: [
      `CREATE TABLE IF NOT EXISTS entry_item_snapshots (
        entry_id INTEGER PRIMARY KEY REFERENCES entries (id),
        item_digest TEXT NOT NULL,
        snapshot_text TEXT NOT NULL
      )`,
      `CREATE TRIGGER IF NOT EXISTS entry_item_snapshots_no_update BEFORE UPDATE ON entry_item_snapshots
        BEGIN SELECT RAISE(ABORT, 'entry_item_snapshots are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS entry_item_snapshots_no_delete BEFORE DELETE ON entry_item_snapshots
        BEGIN SELECT RAISE(ABORT, 'entry_item_snapshots are append-only'); END`,
    ],
  },
  {
    version: 3,
    description: "structured inline comment anchors and append-only discussion acks",
    statements: [
      `CREATE TABLE IF NOT EXISTS entry_anchors (
        entry_id INTEGER PRIMARY KEY REFERENCES entries (id),
        doc_path TEXT NOT NULL,
        line_number INTEGER NOT NULL CHECK (line_number >= 1),
        line_text TEXT NOT NULL,
        context_before TEXT NOT NULL DEFAULT '',
        context_after TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TRIGGER IF NOT EXISTS entry_anchors_no_update BEFORE UPDATE ON entry_anchors
        BEGIN SELECT RAISE(ABORT, 'entry_anchors are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS entry_anchors_no_delete BEFORE DELETE ON entry_anchors
        BEGIN SELECT RAISE(ABORT, 'entry_anchors are append-only'); END`,
      `CREATE TABLE IF NOT EXISTS discussion_acks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL,
        after_entry_id INTEGER NOT NULL REFERENCES entries (id),
        user_id INTEGER NOT NULL REFERENCES users (id),
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS discussion_acks_item ON discussion_acks (item_id, id)",
      `CREATE TRIGGER IF NOT EXISTS discussion_acks_no_update BEFORE UPDATE ON discussion_acks
        BEGIN SELECT RAISE(ABORT, 'discussion_acks are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS discussion_acks_no_delete BEFORE DELETE ON discussion_acks
        BEGIN SELECT RAISE(ABORT, 'discussion_acks are append-only'); END`,
    ],
  },
  {
    version: 4,
    description: "add viewer role, user last_login_at, and session device metadata",
    async run(client) {
      await client.execute("PRAGMA foreign_keys = OFF");
      try {
        const tx = await client.transaction("write");
        try {
          await tx.execute(`CREATE TABLE users_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE COLLATE NOCASE,
            display_name TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'product', 'engineer', 'viewer')),
            password_hash TEXT NOT NULL,
            disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
            created_at TEXT NOT NULL,
            last_login_at TEXT
          )`);
          await tx.execute(`INSERT INTO users_new
            (id, username, display_name, role, password_hash, disabled, created_at)
            SELECT id, username, display_name, role, password_hash, disabled, created_at FROM users`);
          await tx.execute("DROP TABLE users");
          await tx.execute("ALTER TABLE users_new RENAME TO users");
          await tx.execute("ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''");
          await tx.execute("ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''");
          await tx.execute("PRAGMA user_version = 4");
          await tx.commit();
        } catch (error) {
          await tx.rollback();
          throw error;
        } finally {
          tx.close();
        }
      } finally {
        await client.execute("PRAGMA foreign_keys = ON");
      }
      const fkCheck = await client.execute("PRAGMA foreign_key_check");
      if (fkCheck.rows.length > 0) {
        throw new Error(`Foreign key integrity check failed after v4 migration`);
      }
    },
  },
  {
    version: 5,
    description: "personal access tokens (api_tokens) for scoped MCP access",
    statements: [
      `CREATE TABLE IF NOT EXISTS api_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users (id),
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        expires_at TEXT,
        revoked_at TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens (user_id)",
    ],
  },
  {
    version: 6,
    description: "append-only item_assignments log for multi-user claim and delegation",
    statements: [
      `CREATE TABLE IF NOT EXISTS item_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL,
        assignee_user_id INTEGER REFERENCES users (id),
        assigned_by_user_id INTEGER NOT NULL REFERENCES users (id),
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS item_assignments_item ON item_assignments (item_id, id)",
      `CREATE TRIGGER IF NOT EXISTS item_assignments_no_update BEFORE UPDATE ON item_assignments
        BEGIN SELECT RAISE(ABORT, 'item_assignments are append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS item_assignments_no_delete BEFORE DELETE ON item_assignments
        BEGIN SELECT RAISE(ABORT, 'item_assignments are append-only'); END`,
    ],
  },
  {
    version: 7,
    description: "explicit needs_reply flag on comments for role-independent follow-up tracking",
    statements: [
      "ALTER TABLE entries ADD COLUMN needs_reply INTEGER CHECK (needs_reply IN (0, 1))",
    ],
  },
  {
    version: 8,
    description: "optional user_id on resolutions for role/actor activity filtering",
    statements: ["ALTER TABLE resolutions ADD COLUMN user_id INTEGER REFERENCES users (id)"],
  },
];

export const CURRENT_SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;

/**
 * Reads `PRAGMA user_version` and applies any pending migrations transactionally.
 * Refuses to open a database created by a newer schema version.
 */
export async function runMigrations(client: Client): Promise<number> {
  const result = await client.execute("PRAGMA user_version");
  const raw = result.rows[0]?.user_version ?? Object.values(result.rows[0] ?? {})[0];
  const currentVersion = Number(raw ?? 0);
  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    throw new Error(`Invalid SQLite user_version: ${String(raw)}`);
  }
  if (currentVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version (v${currentVersion}) is newer than supported (v${CURRENT_SCHEMA_VERSION}). Upgrade spec-clarify before opening this database.`,
    );
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue;
    if (migration.run) {
      await migration.run(client);
    } else if (migration.statements) {
      await client.batch(
        [...migration.statements, `PRAGMA user_version = ${migration.version}`],
        "write",
      );
    }
  }
  return CURRENT_SCHEMA_VERSION;
}
