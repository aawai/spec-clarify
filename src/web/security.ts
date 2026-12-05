import type { Context } from "hono";

export interface RateLimiterOptions {
  maxAttempts: number;
  windowMs: number;
  lockMs: number;
  maxEntries?: number;
}

interface RateLimitEntry {
  count: number;
  firstAttemptAt: number;
  lockedUntil: number;
}

export type RateLimitCheck = { allowed: true } | { allowed: false; retryAfterMs: number };

/**
 * Bounded in-memory sliding-window rate limiter with timed lockout.
 * Kept per-app instance (never module-global) so tests and servers stay isolated.
 */
export class RateLimiter {
  private readonly entries = new Map<string, RateLimitEntry>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly lockMs: number;
  private readonly maxEntries: number;

  constructor(options: RateLimiterOptions) {
    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
    this.lockMs = options.lockMs;
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  get size(): number {
    return this.entries.size;
  }

  check(key: string, now = Date.now()): RateLimitCheck {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true };
    if (entry.lockedUntil > now) {
      return { allowed: false, retryAfterMs: entry.lockedUntil - now };
    }
    if (entry.lockedUntil > 0 || now - entry.firstAttemptAt > this.windowMs) {
      this.entries.delete(key);
    }
    return { allowed: true };
  }

  recordFailure(key: string, now = Date.now()): { locked: boolean; retryAfterMs: number } {
    const existing = this.entries.get(key);
    const active =
      existing && existing.lockedUntil === 0 && now - existing.firstAttemptAt <= this.windowMs
        ? existing
        : undefined;
    const nextCount = (active?.count ?? 0) + 1;
    const locked = nextCount >= this.maxAttempts;
    const updated: RateLimitEntry = locked
      ? { count: 0, firstAttemptAt: now, lockedUntil: now + this.lockMs }
      : { count: nextCount, firstAttemptAt: active?.firstAttemptAt ?? now, lockedUntil: 0 };

    // Refresh insertion order for deterministic LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, updated);
    if (this.entries.size > this.maxEntries) {
      this.prune(now);
    }
    return { locked, retryAfterMs: locked ? this.lockMs : 0 };
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      const expiredLock = entry.lockedUntil > 0 && entry.lockedUntil <= now;
      const expiredWindow = entry.lockedUntil === 0 && now - entry.firstAttemptAt > this.windowMs;
      if (expiredLock || expiredWindow) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

export function formatRetryMinutes(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 60_000));
}

export function parseTrustedOrigins(input?: string | readonly string[]): Set<string> {
  const result = new Set<string>();
  if (!input) return result;
  const parts = typeof input === "string" ? input.split(",") : input;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid trusted origin: ${trimmed}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Trusted origin must use http or https: ${trimmed}`);
    }
    result.add(parsed.origin);
  }
  return result;
}

function firstHeaderToken(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const first = value.split(",")[0]?.trim();
  return first ? first.slice(0, 256) : undefined;
}

function socketRemoteAddress(env: unknown): string | undefined {
  if (!env || typeof env !== "object") return undefined;
  const incoming = Reflect.get(env, "incoming");
  if (!incoming || typeof incoming !== "object") return undefined;
  const socket = Reflect.get(incoming, "socket");
  if (!socket || typeof socket !== "object") return undefined;
  const addr = Reflect.get(socket, "remoteAddress");
  return typeof addr === "string" && addr.trim() ? addr.trim() : undefined;
}

export function resolveClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = firstHeaderToken(c.req.header("x-forwarded-for"));
    if (forwarded) return forwarded;
    const realIp = firstHeaderToken(c.req.header("x-real-ip"));
    if (realIp) return realIp;
  }
  return socketRemoteAddress(c.env) ?? "local";
}

export function resolvePublicOrigin(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const proto = firstHeaderToken(c.req.header("x-forwarded-proto"))?.toLowerCase();
    const host =
      firstHeaderToken(c.req.header("x-forwarded-host")) ?? firstHeaderToken(c.req.header("host"));
    if ((proto === "http" || proto === "https") && host) {
      try {
        return new URL(`${proto}://${host}`).origin;
      } catch {
        // Malformed forwarded host falls through to the direct request URL.
      }
    }
  }
  return new URL(c.req.url).origin;
}

export function isAllowedCsrfOrigin(
  origin: string,
  c: Context,
  options: { trustedOrigins: ReadonlySet<string>; trustProxy: boolean },
): boolean {
  if (origin === new URL(c.req.url).origin) return true;
  if (options.trustedOrigins.has(origin)) return true;
  if (options.trustProxy) {
    const proto = firstHeaderToken(c.req.header("x-forwarded-proto"))?.toLowerCase();
    const host =
      firstHeaderToken(c.req.header("x-forwarded-host")) ?? firstHeaderToken(c.req.header("host"));
    if ((proto === "http" || proto === "https") && host) {
      try {
        if (origin === new URL(`${proto}://${host}`).origin) return true;
      } catch {
        // Malformed forwarded host falls through to rejection.
      }
    }
  }
  return false;
}
