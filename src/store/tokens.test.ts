import assert from "node:assert/strict";
import { test } from "node:test";
import { openInMemoryDatabase } from "./database.js";
import { allowedScopesForRole, parseTokenScopes, PAT_PREFIX, TokenStore } from "./tokens.js";
import { UserStore } from "./users.js";

test("TokenStore creates, authenticates, scopes, expires, revokes, and blocks disabled users", async () => {
  const client = await openInMemoryDatabase();
  try {
    const users = new UserStore(client);
    const tokens = new TokenStore(client);
    const dev = await users.create({
      username: "dev",
      displayName: "开发甲",
      role: "engineer",
      passwordHash: "h",
    });
    const viewer = await users.create({
      username: "guest",
      displayName: "访客",
      role: "viewer",
      passwordHash: "h",
    });

    assert.deepEqual(allowedScopesForRole("viewer"), ["read"]);
    assert.deepEqual(allowedScopesForRole("engineer"), ["read", "comment", "resolve"]);
    assert.throws(() => parseTokenScopes(["read", "comment"], "viewer"), /不支持授予令牌权限/);

    const created = await tokens.create({
      userId: dev.id,
      name: "Cursor",
      scopes: parseTokenScopes(["comment", "resolve"], dev.role),
    });
    assert.ok(created.token.startsWith(PAT_PREFIX));
    assert.deepEqual(created.record.scopes, ["read", "comment", "resolve"]);

    const auth = await tokens.authenticate(created.token);
    assert.ok(auth);
    assert.equal(auth.user.username, "dev");
    assert.deepEqual(auth.effectiveScopes, { read: true, comment: true, resolve: true });

    // Demoting the user to viewer immediately intersects effective scopes down to read-only.
    await users.setRole(dev.id, "viewer");
    const demotedAuth = await tokens.authenticate(created.token);
    assert.ok(demotedAuth);
    assert.deepEqual(demotedAuth.effectiveScopes, { read: true, comment: false, resolve: false });

    // Disabling the user blocks authentication immediately.
    await users.setDisabled(dev.id, true);
    assert.equal(await tokens.authenticate(created.token), undefined);
    await users.setDisabled(dev.id, false);
    assert.ok(await tokens.authenticate(created.token));

    // Expired token is rejected.
    const expired = await tokens.create({
      userId: viewer.id,
      name: "Expired",
      scopes: ["read"],
      expiresAt: new Date(Date.now() - 1000),
    });
    assert.equal(await tokens.authenticate(expired.token), undefined);

    // Non-owner non-admin cannot revoke another user's token; owner or admin can.
    assert.equal(
      await tokens.revoke(created.record.id, { userId: viewer.id, isAdmin: false }),
      false,
    );
    assert.equal(await tokens.revoke(created.record.id, { userId: dev.id, isAdmin: false }), true);
    assert.equal(await tokens.authenticate(created.token), undefined);

    // Changing or resetting password immediately revokes all active PATs for that user.
    await users.setRole(dev.id, "engineer");
    const fresh = await tokens.create({
      userId: dev.id,
      name: "Second Token",
      scopes: ["read", "comment"],
    });
    assert.ok(await tokens.authenticate(fresh.token));
    await users.setPassword(dev.id, "new-password-hash");
    assert.equal(await tokens.authenticate(fresh.token), undefined);
  } finally {
    client.close();
  }
});
