import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import {
  formatRetryMinutes,
  isAllowedCsrfOrigin,
  parseTrustedOrigins,
  RateLimiter,
  resolveClientIp,
} from "./security.js";

test("RateLimiter locks after maxAttempts, expires failures after window, and evicts bounded entries", () => {
  const limiter = new RateLimiter({
    maxAttempts: 3,
    windowMs: 60_000,
    lockMs: 120_000,
    maxEntries: 3,
  });

  // 2 failures do not lock
  assert.equal(limiter.recordFailure("u1", 1_000).locked, false);
  assert.equal(limiter.recordFailure("u1", 2_000).locked, false);
  assert.deepEqual(limiter.check("u1", 3_000), { allowed: true });

  // After sliding window expires, previous 2 failures reset instead of locking on the next error
  assert.equal(limiter.recordFailure("u1", 70_000).locked, false);
  assert.equal(limiter.recordFailure("u1", 71_000).locked, false);
  assert.equal(limiter.recordFailure("u1", 72_000).locked, true);

  const blocked = limiter.check("u1", 100_000);
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.retryAfterMs, 92_000);
    assert.equal(formatRetryMinutes(blocked.retryAfterMs), 2);
  }

  // Unlocked once lockMs elapses
  assert.deepEqual(limiter.check("u1", 192_001), { allowed: true });

  // Bounded capacity evicts oldest entries
  limiter.recordFailure("a", 200_000);
  limiter.recordFailure("b", 200_001);
  limiter.recordFailure("c", 200_002);
  limiter.recordFailure("d", 200_003);
  assert.equal(limiter.size, 3);
  assert.deepEqual(limiter.check("a", 200_004), { allowed: true });
});

test("parseTrustedOrigins normalizes valid origins and rejects invalid schemes", () => {
  const origins = parseTrustedOrigins("https://clarify.example.com/path, http://localhost:8080 ");
  assert.deepEqual([...origins], ["https://clarify.example.com", "http://localhost:8080"]);
  assert.throws(() => parseTrustedOrigins("ftp://example.com"));
  assert.throws(() => parseTrustedOrigins("not-a-url"));
});

test("isAllowedCsrfOrigin and resolveClientIp honor trustedOrigins and trustProxy safely", async () => {
  const trustedOrigins = parseTrustedOrigins(["https://trusted.example.com"]);
  const app = new Hono();
  app.post("/check", (c) => {
    const origin = c.req.header("origin") ?? "";
    const trustProxy = c.req.header("x-test-proxy") === "1";
    return c.json({
      allowed: isAllowedCsrfOrigin(origin, c, { trustedOrigins, trustProxy }),
      ip: resolveClientIp(c, trustProxy),
    });
  });

  // Explicit trusted origin passes even without proxy mode
  const r1 = await app.request("http://127.0.0.1:3100/check", {
    method: "POST",
    headers: { Origin: "https://trusted.example.com", "X-Forwarded-For": "203.0.113.5" },
  });
  assert.deepEqual(await r1.json(), { allowed: true, ip: "local" });

  // Forwarded proto ignored when trustProxy is false
  const r2 = await app.request("http://clarify.example.com/check", {
    method: "POST",
    headers: {
      Origin: "https://clarify.example.com",
      "X-Forwarded-Proto": "https",
      "X-Forwarded-For": "203.0.113.5, 10.0.0.1",
    },
  });
  assert.deepEqual(await r2.json(), { allowed: false, ip: "local" });

  // Forwarded proto + host honored when trustProxy is true
  const r3 = await app.request("http://127.0.0.1:3100/check", {
    method: "POST",
    headers: {
      Origin: "https://clarify.example.com",
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "clarify.example.com",
      "X-Forwarded-For": "203.0.113.5, 10.0.0.1",
      "x-test-proxy": "1",
    },
  });
  assert.deepEqual(await r3.json(), { allowed: true, ip: "203.0.113.5" });
});
