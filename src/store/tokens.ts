import { createHash, randomBytes } from "node:crypto";
import type { Client, Row } from "@libsql/client";
import { canComment, canResolve, isRole, type Role, type User } from "./users.js";

export const PAT_PREFIX = "sc_pat_";
export const TOKEN_SCOPES = ["read", "comment", "resolve"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const TOKEN_SCOPE_LABELS: Record<TokenScope, string> = {
  read: "只读查询",
  comment: "发表评论",
  resolve: "标记已落地",
};

export function isTokenScope(value: string): value is TokenScope {
  return (TOKEN_SCOPES as readonly string[]).includes(value);
}

/** Returns the maximum token scopes permitted for a user's role. */
export function allowedScopesForRole(role: Role): TokenScope[] {
  const allowed: TokenScope[] = ["read"];
  if (canComment(role)) allowed.push("comment");
  if (canResolve(role)) allowed.push("resolve");
  return allowed;
}

/**
 * Validates, deduplicates, and canonically orders requested token scopes.
 * Always includes `read` so tokens can inspect items before acting.
 */
export function parseTokenScopes(raw: readonly string[], role?: Role): TokenScope[] {
  const picked = new Set<TokenScope>();
  for (const item of raw) {
    const trimmed = item.trim().toLowerCase();
    if (!trimmed) continue;
    if (!isTokenScope(trimmed)) {
      throw new Error(`无效的令牌权限范围：${item}（须为 read / comment / resolve）`);
    }
    picked.add(trimmed);
  }
  picked.add("read");
  if (role) {
    const allowed = new Set(allowedScopesForRole(role));
    for (const scope of picked) {
      if (!allowed.has(scope)) {
        throw new Error(`当前角色不支持授予令牌权限：${scope}`);
      }
    }
  }
  return TOKEN_SCOPES.filter((scope) => picked.has(scope));
}

export function hashApiToken(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

export function generateApiToken(): string {
  return `${PAT_PREFIX}${randomBytes(24).toString("base64url")}`;
}

export interface ApiToken {
  id: number;
  userId: number;
  name: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
  revokedAt?: string;
}

export interface ApiTokenWithOwner extends ApiToken {
  owner: {
    id: number;
    username: string;
    displayName: string;
    role: Role;
    disabled: boolean;
  };
}

export interface AuthenticatedToken {
  token: ApiToken;
  user: User;
  effectiveScopes: {
    read: boolean;
    comment: boolean;
    resolve: boolean;
  };
}

function parseStoredScopes(raw: unknown): TokenScope[] {
  const parts = String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(isTokenScope);
  return parts.length ? TOKEN_SCOPES.filter((s) => parts.includes(s)) : ["read"];
}

function toToken(row: Row): ApiToken {
  const token: ApiToken = {
    id: Number(row.id),
    userId: Number(row.user_id),
    name: String(row.name),
    scopes: parseStoredScopes(row.scopes),
    createdAt: String(row.created_at),
  };
  if (row.last_used_at !== null && row.last_used_at !== undefined) {
    token.lastUsedAt = String(row.last_used_at);
  }
  if (row.expires_at !== null && row.expires_at !== undefined) {
    token.expiresAt = String(row.expires_at);
  }
  if (row.revoked_at !== null && row.revoked_at !== undefined) {
    token.revokedAt = String(row.revoked_at);
  }
  return token;
}

function toTokenWithOwner(row: Row): ApiTokenWithOwner {
  const role = String(row.owner_role);
  if (!isRole(role)) throw new Error(`Unknown role ${role}`);
  return {
    ...toToken(row),
    owner: {
      id: Number(row.user_id),
      username: String(row.owner_username),
      displayName: String(row.owner_display_name),
      role,
      disabled: Number(row.owner_disabled) === 1,
    },
  };
}

export class TokenStore {
  constructor(private readonly client: Client) {}

  async create(
    input: {
      userId: number;
      name: string;
      scopes: readonly TokenScope[];
      expiresAt?: Date;
    },
    now = new Date(),
  ): Promise<{ token: string; record: ApiToken }> {
    const cleanName = input.name.trim();
    if (!cleanName || cleanName.length > 80) {
      throw new Error("令牌名称长度须为 1–80 字");
    }
    const scopes = parseTokenScopes(input.scopes);
    const plaintext = generateApiToken();
    const tokenHash = hashApiToken(plaintext);
    const result = await this.client.execute({
      sql: `INSERT INTO api_tokens (user_id, name, token_hash, scopes, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      args: [
        input.userId,
        cleanName,
        tokenHash,
        scopes.join(","),
        now.toISOString(),
        input.expiresAt ? input.expiresAt.toISOString() : null,
      ],
    });
    const row = result.rows[0];
    if (!row) throw new Error("INSERT returned no row");
    return { token: plaintext, record: toToken(row) };
  }

  /**
   * Authenticates a plaintext PAT. Returns `undefined` when unknown, revoked, expired, or
   * owned by a disabled user. Effective permissions are always intersected with the owner's role.
   */
  async authenticate(plaintext: string, now = new Date()): Promise<AuthenticatedToken | undefined> {
    if (!plaintext.startsWith(PAT_PREFIX)) return undefined;
    const tokenHash = hashApiToken(plaintext);
    const nowIso = now.toISOString();
    const result = await this.client.execute({
      sql: `SELECT t.*,
              u.username AS owner_username,
              u.display_name AS owner_display_name,
              u.role AS owner_role,
              u.disabled AS owner_disabled,
              u.created_at AS owner_created_at,
              u.last_login_at AS owner_last_login_at
            FROM api_tokens t
            JOIN users u ON u.id = t.user_id
            WHERE t.token_hash = ?
              AND t.revoked_at IS NULL
              AND (t.expires_at IS NULL OR t.expires_at > ?)
              AND u.disabled = 0`,
      args: [tokenHash, nowIso],
    });
    const row = result.rows[0];
    if (!row) return undefined;
    const token = toToken(row);
    const role = String(row.owner_role);
    if (!isRole(role)) throw new Error(`Unknown role ${role}`);
    const user: User = {
      id: Number(row.user_id),
      username: String(row.owner_username),
      displayName: String(row.owner_display_name),
      role,
      disabled: false,
      ...(row.owner_created_at ? { createdAt: String(row.owner_created_at) } : {}),
      ...(row.owner_last_login_at ? { lastLoginAt: String(row.owner_last_login_at) } : {}),
    };
    const prevMs = token.lastUsedAt ? Date.parse(token.lastUsedAt) : 0;
    if (!prevMs || now.getTime() - prevMs >= 30_000) {
      await this.client
        .execute({
          sql: "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
          args: [nowIso, token.id],
        })
        .catch(() => {});
    }
    return {
      token,
      user,
      effectiveScopes: {
        read: token.scopes.includes("read"),
        comment: token.scopes.includes("comment") && canComment(user.role),
        resolve: token.scopes.includes("resolve") && canResolve(user.role),
      },
    };
  }

  async listForUser(userId: number): Promise<ApiToken[]> {
    const result = await this.client.execute({
      sql: `SELECT * FROM api_tokens WHERE user_id = ? ORDER BY id DESC`,
      args: [userId],
    });
    return result.rows.map(toToken);
  }

  async listAll(): Promise<ApiTokenWithOwner[]> {
    const result = await this.client.execute(
      `SELECT t.*,
         u.username AS owner_username,
         u.display_name AS owner_display_name,
         u.role AS owner_role,
         u.disabled AS owner_disabled
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       ORDER BY t.id DESC`,
    );
    return result.rows.map(toTokenWithOwner);
  }

  async byId(id: number): Promise<ApiTokenWithOwner | undefined> {
    const result = await this.client.execute({
      sql: `SELECT t.*,
              u.username AS owner_username,
              u.display_name AS owner_display_name,
              u.role AS owner_role,
              u.disabled AS owner_disabled
            FROM api_tokens t
            JOIN users u ON u.id = t.user_id
            WHERE t.id = ?`,
      args: [id],
    });
    const row = result.rows[0];
    return row ? toTokenWithOwner(row) : undefined;
  }

  async revoke(
    id: number,
    actor: { userId: number; isAdmin: boolean },
    now = new Date(),
  ): Promise<boolean> {
    const sql = actor.isAdmin
      ? "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
      : "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL";
    const args = actor.isAdmin ? [now.toISOString(), id] : [now.toISOString(), id, actor.userId];
    const result = await this.client.execute({ sql, args });
    return result.rowsAffected > 0;
  }
}
