import type { Client, Row } from "@libsql/client";

export const ROLES = ["admin", "product", "engineer", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "管理员",
  product: "产品",
  engineer: "工程",
  viewer: "只读",
};

export const USERNAME_RE = /^[A-Za-z0-9._-]{2,64}$/;

/** Normalizes and validates a login username. Throws an Error with Chinese guidance if invalid. */
export function validateUsername(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("用户名不能为空");
  if (!USERNAME_RE.test(trimmed)) {
    throw new Error("用户名须为 2–64 位英文字母、数字、点、下划线或连字符");
  }
  return trimmed;
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

/** Product owners and admins clarify items. */
export function canClarify(role: Role): boolean {
  return role === "product" || role === "admin";
}

/** Everyone except read-only viewers may post comments, retract own comments, or claim items. */
export function canComment(role: Role): boolean {
  return role !== "viewer";
}

/** Everyone except read-only viewers may mark clarified items as applied or reopened. */
export function canResolve(role: Role): boolean {
  return role !== "viewer";
}

export interface User {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt?: string;
  lastLoginAt?: string;
}

export interface UserWithPassword extends User {
  passwordHash: string;
}

export interface UserSession {
  tokenHash: string;
  userId: number;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

function toUser(row: Row): UserWithPassword {
  const role = String(row.role);
  if (!isRole(role)) throw new Error(`Unknown role ${role}`);
  const user: UserWithPassword = {
    id: Number(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role,
    disabled: Number(row.disabled) === 1,
    passwordHash: String(row.password_hash),
  };
  if (row.created_at !== null && row.created_at !== undefined) {
    user.createdAt = String(row.created_at);
  }
  if (row.last_login_at !== null && row.last_login_at !== undefined) {
    user.lastLoginAt = String(row.last_login_at);
  }
  return user;
}

function toSession(row: Row): UserSession {
  return {
    tokenHash: String(row.token_hash),
    userId: Number(row.user_id),
    userAgent: String(row.user_agent ?? ""),
    createdAt: String(row.created_at),
    lastSeenAt: String(row.last_seen_at || row.created_at),
    expiresAt: String(row.expires_at),
  };
}

function withoutPassword({ passwordHash: _hash, ...user }: UserWithPassword): User {
  return user;
}

export class UserStore {
  constructor(private readonly client: Client) {}

  async create(
    user: { username: string; displayName: string; role: Role; passwordHash: string },
    now = new Date(),
  ): Promise<User> {
    const result = await this.client.execute({
      sql: `INSERT INTO users (username, display_name, role, password_hash, created_at)
            VALUES (?, ?, ?, ?, ?) RETURNING *`,
      args: [user.username, user.displayName, user.role, user.passwordHash, now.toISOString()],
    });
    const row = result.rows[0];
    if (!row) throw new Error("INSERT returned no row");
    return withoutPassword(toUser(row));
  }

  async byUsername(username: string): Promise<UserWithPassword | undefined> {
    const result = await this.client.execute({
      sql: "SELECT * FROM users WHERE username = ?",
      args: [username],
    });
    const row = result.rows[0];
    return row ? toUser(row) : undefined;
  }

  async byId(id: number): Promise<UserWithPassword | undefined> {
    const result = await this.client.execute({
      sql: "SELECT * FROM users WHERE id = ?",
      args: [id],
    });
    const row = result.rows[0];
    return row ? toUser(row) : undefined;
  }

  async list(): Promise<User[]> {
    const result = await this.client.execute("SELECT * FROM users ORDER BY id");
    return result.rows.map((row) => withoutPassword(toUser(row)));
  }

  async count(): Promise<number> {
    const result = await this.client.execute("SELECT COUNT(*) AS n FROM users");
    return Number(result.rows[0]?.n ?? 0);
  }

  async countActiveAdmins(): Promise<number> {
    const result = await this.client.execute(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0",
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  /** Changing the password signs the user out everywhere except `keepSession` and revokes all PATs. */
  async setPassword(id: number, passwordHash: string, keepSession?: string, now = new Date()) {
    await this.client.batch(
      [
        { sql: "UPDATE users SET password_hash = ? WHERE id = ?", args: [passwordHash, id] },
        {
          sql: "DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?",
          args: [id, keepSession ?? null],
        },
        {
          sql: "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
          args: [now.toISOString(), id],
        },
      ],
      "write",
    );
  }

  async setRole(id: number, role: Role) {
    await this.client.execute({ sql: "UPDATE users SET role = ? WHERE id = ?", args: [role, id] });
  }

  async setDisplayName(id: number, displayName: string) {
    await this.client.execute({
      sql: "UPDATE users SET display_name = ? WHERE id = ?",
      args: [displayName, id],
    });
  }

  /** Disabling a user also ends all of their sessions. */
  async setDisabled(id: number, disabled: boolean) {
    await this.client.batch(
      [
        { sql: "UPDATE users SET disabled = ? WHERE id = ?", args: [disabled ? 1 : 0, id] },
        ...(disabled ? [{ sql: "DELETE FROM sessions WHERE user_id = ?", args: [id] }] : []),
      ],
      "write",
    );
  }

  async createSession(
    userId: number,
    tokenHash: string,
    expiresAt: Date,
    now = new Date(),
    userAgent = "",
  ) {
    const nowIso = now.toISOString();
    const safeUa = userAgent.trim().slice(0, 300);
    await this.client.batch(
      [
        { sql: "DELETE FROM sessions WHERE expires_at <= ?", args: [nowIso] },
        {
          sql: `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?)`,
          args: [tokenHash, userId, nowIso, expiresAt.toISOString(), safeUa, nowIso],
        },
        {
          sql: "UPDATE users SET last_login_at = ? WHERE id = ?",
          args: [nowIso, userId],
        },
      ],
      "write",
    );
  }

  /** The signed-in user of an unexpired session; disabled users have no sessions. */
  async sessionUser(tokenHash: string, now = new Date()): Promise<User | undefined> {
    const nowIso = now.toISOString();
    const result = await this.client.execute({
      sql: `SELECT users.*, sessions.last_seen_at AS session_last_seen_at
            FROM sessions JOIN users ON users.id = sessions.user_id
            WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.disabled = 0`,
      args: [tokenHash, nowIso],
    });
    const row = result.rows[0];
    if (!row) return undefined;
    const prevSeen = String(row.session_last_seen_at ?? "");
    const prevMs = prevSeen ? Date.parse(prevSeen) : 0;
    if (!prevMs || now.getTime() - prevMs >= 60_000) {
      await this.client
        .execute({
          sql: "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?",
          args: [nowIso, tokenHash],
        })
        .catch(() => {});
    }
    return withoutPassword(toUser(row));
  }

  async listSessions(userId: number, now = new Date()): Promise<UserSession[]> {
    const result = await this.client.execute({
      sql: `SELECT * FROM sessions
            WHERE user_id = ? AND expires_at > ?
            ORDER BY last_seen_at DESC, created_at DESC`,
      args: [userId, now.toISOString()],
    });
    return result.rows.map(toSession);
  }

  async deleteSession(tokenHash: string) {
    await this.client.execute({
      sql: "DELETE FROM sessions WHERE token_hash = ?",
      args: [tokenHash],
    });
  }

  async deleteUserSession(userId: number, tokenHash: string): Promise<boolean> {
    const result = await this.client.execute({
      sql: "DELETE FROM sessions WHERE user_id = ? AND token_hash = ?",
      args: [userId, tokenHash],
    });
    return result.rowsAffected > 0;
  }

  async deleteOtherSessions(userId: number, keepTokenHash: string): Promise<number> {
    const result = await this.client.execute({
      sql: "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
      args: [userId, keepTokenHash],
    });
    return result.rowsAffected;
  }
}
