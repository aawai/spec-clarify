import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { itemState } from "../clarification.js";
import { openDatabase } from "./database.js";
import { EntryStore, type NewEntry } from "./entries.js";
import { UserStore } from "./users.js";

async function withStore(
  run: (entries: EntryStore, userIds: { a: number; b: number; dev: number }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-"));
  const client = await openDatabase(join(dir, "db.sqlite"));
  try {
    const users = new UserStore(client);
    const a = await users.create({
      username: "a",
      displayName: "产品 A",
      role: "product",
      passwordHash: "x",
    });
    const b = await users.create({
      username: "b",
      displayName: "产品 B",
      role: "product",
      passwordHash: "x",
    });
    const dev = await users.create({
      username: "dev",
      displayName: "开发",
      role: "engineer",
      passwordHash: "x",
    });
    await run(new EntryStore(client), { a: a.id, b: b.id, dev: dev.id });
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const clarification = (overrides: Partial<NewEntry>): NewEntry => ({
  itemId: "C1",
  kind: "clarification",
  userId: 0,
  body: "以登录文档为准",
  itemDigest: "d1",
  baseClarificationId: 0,
  ...overrides,
});

const stateOf = async (entries: EntryStore, digest = "d1") =>
  itemState({ digest }, (await entries.activity()).get("C1"));

test("a clarification based on an outdated answer is rejected and reports the newer one", async () => {
  await withStore(async (entries, users) => {
    const first = await entries.add(clarification({ userId: users.a }));
    assert.ok(first.ok);

    const concurrent = await entries.add(clarification({ userId: users.b, body: "另一结论" }));
    assert.equal(concurrent.ok, false);
    assert.equal(concurrent.ok ? undefined : concurrent.latest.author.displayName, "产品 A");

    const followUp = await entries.add(
      clarification({ userId: users.b, body: "补充", baseClarificationId: first.entry.id }),
    );
    assert.ok(followUp.ok);
    assert.equal((await entries.activity()).get("C1")?.latestClarification?.body, "补充");
  });
});

test("comments never conflict; only non-clarifier comments trigger awaitingReply and discussion_acks clear it", async () => {
  await withStore(async (entries, users) => {
    assert.deepEqual(await stateOf(entries), {
      status: "open",
      awaitingReply: false,
      applied: false,
    });
    // Clarifier (product) comment does NOT trigger awaitingReply.
    assert.ok((await entries.add({ ...clarification({ userId: users.a }), kind: "comment" })).ok);
    assert.deepEqual(await stateOf(entries), {
      status: "open",
      awaitingReply: false,
      applied: false,
    });

    // Engineer comment DOES trigger awaitingReply.
    const q1 = await entries.add({ ...clarification({ userId: users.dev }), kind: "comment" });
    assert.ok(q1.ok);
    assert.deepEqual(await stateOf(entries), {
      status: "open",
      awaitingReply: true,
      applied: false,
    });

    // Clarification clears awaitingReply and stores itemSnapshot.
    const answer = await entries.add(
      clarification({ userId: users.a, itemSnapshot: "标题：锁定时长\n\n原正文" }),
    );
    assert.ok(answer.ok);
    assert.equal(answer.entry.itemSnapshot, "标题：锁定时长\n\n原正文");
    assert.deepEqual(await stateOf(entries), {
      status: "clarified",
      awaitingReply: false,
      applied: false,
    });
    assert.deepEqual(await stateOf(entries, "d2"), {
      status: "stale",
      awaitingReply: false,
      applied: false,
    });

    // Product supplementary comment after clarification does NOT trigger awaitingReply.
    assert.ok((await entries.add({ ...clarification({ userId: users.b }), kind: "comment" })).ok);
    assert.deepEqual(await stateOf(entries), {
      status: "clarified",
      awaitingReply: false,
      applied: false,
    });

    // Engineer follow-up with structured anchor DOES trigger awaitingReply.
    const q2 = await entries.add({
      ...clarification({
        userId: users.dev,
        anchor: {
          docPath: "specs/login.md",
          lineNumber: 3,
          lineText: "输错 5 次锁定。",
          contextBefore: "# 登录\n",
          contextAfter: "",
        },
      }),
      kind: "comment",
    });
    assert.ok(q2.ok);
    assert.equal(q2.entry.anchor?.docPath, "specs/login.md");
    assert.equal(q2.entry.anchor?.lineNumber, 3);
    assert.deepEqual(await stateOf(entries), {
      status: "clarified",
      awaitingReply: true,
      applied: false,
    });

    // Stale afterEntryId is rejected; exact afterEntryId clears awaitingReply.
    assert.deepEqual(
      await entries.ackDiscussion({ itemId: "C1", userId: users.a, afterEntryId: q1.entry.id }),
      { ok: false, reason: "stale_question", latestQuestionId: q2.entry.id },
    );
    const acked = await entries.ackDiscussion({
      itemId: "C1",
      userId: users.a,
      afterEntryId: q2.entry.id,
      note: "已口头说明，结论不变",
    });
    assert.ok(acked.ok);
    assert.equal(acked.ack.note, "已口头说明，结论不变");
    assert.deepEqual(await stateOf(entries), {
      status: "clarified",
      awaitingReply: false,
      applied: false,
    });

    // Another engineer follow-up re-triggers awaitingReply.
    const q3 = await entries.add({ ...clarification({ userId: users.dev }), kind: "comment" });
    assert.ok(q3.ok);
    assert.deepEqual(await stateOf(entries), {
      status: "clarified",
      awaitingReply: true,
      applied: false,
    });
  });
});

test("resolutions track applied clarifications, reject stale IDs, and clear on newer clarifications or stale items", async () => {
  await withStore(async (entries, users) => {
    const before = await entries.resolve({ itemId: "C1", action: "applied", actor: "ai" });
    assert.deepEqual(before, { ok: false, reason: "no_clarification" });

    const first = await entries.add(clarification({ userId: users.a }));
    assert.ok(first.ok);

    const applied = await entries.resolve({
      itemId: "C1",
      action: "applied",
      actor: "claude",
      note: "已更新 specs/login.md",
      clarificationId: first.entry.id,
    });
    assert.ok(applied.ok);
    assert.equal(applied.resolution.clarificationId, first.entry.id);
    assert.equal((await stateOf(entries)).applied, true);
    assert.equal((await stateOf(entries, "d2")).applied, false);

    const reopened = await entries.resolve({
      itemId: "C1",
      action: "reopened",
      actor: "dev",
      note: "需要回滚",
    });
    assert.ok(reopened.ok);
    assert.equal((await stateOf(entries)).applied, false);

    const reapplied = await entries.resolve({ itemId: "C1", action: "applied", actor: "ai" });
    assert.ok(reapplied.ok);
    assert.equal((await stateOf(entries)).applied, true);

    const second = await entries.add(
      clarification({ userId: users.b, body: "补充要求", baseClarificationId: first.entry.id }),
    );
    assert.ok(second.ok);
    assert.equal((await stateOf(entries)).applied, false);

    const staleAck = await entries.resolve({
      itemId: "C1",
      action: "applied",
      actor: "ai",
      clarificationId: first.entry.id,
    });
    assert.equal(staleAck.ok, false);
    if (!staleAck.ok && staleAck.reason === "stale_clarification") {
      assert.equal(staleAck.latest.id, second.entry.id);
    } else {
      assert.fail("Expected stale_clarification");
    }

    const staleItemAck = await entries.resolve({
      itemId: "C1",
      action: "applied",
      actor: "ai",
      clarificationId: second.entry.id,
      itemDigest: "d2",
    });
    assert.equal(staleItemAck.ok, false);
    if (!staleItemAck.ok && staleItemAck.reason === "stale_item") {
      assert.equal(staleItemAck.latest.id, second.entry.id);
    } else {
      assert.fail("Expected stale_item");
    }
  });
});

test("comment retraction enforces ownership/subsequent-activity rules, lets admin force-retract without affecting clarifications, and supports replyTo links", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-"));
  const client = await openDatabase(join(dir, "db.sqlite"));
  try {
    const users = new UserStore(client);
    const dev = await users.create({
      username: "dev",
      displayName: "开发",
      role: "engineer",
      passwordHash: "x",
    });
    const pm = await users.create({
      username: "pm",
      displayName: "产品",
      role: "product",
      passwordHash: "x",
    });
    const admin = await users.create({
      username: "admin",
      displayName: "管理员",
      role: "admin",
      passwordHash: "x",
    });
    const entries = new EntryStore(client);

    // 1. Author retracts own latest comment -> awaitingReply clears and entryCount drops to 0.
    const c1 = await entries.add({
      itemId: "C1",
      kind: "comment",
      userId: dev.id,
      body: "误发评论",
      itemDigest: "d1",
    });
    assert.ok(c1.ok);
    assert.equal((await stateOf(entries)).awaitingReply, true);

    // Non-author non-admin cannot retract
    const forbidden = await entries.retractComment({
      itemId: "C1",
      entryId: c1.entry.id,
      userId: pm.id,
      userRole: pm.role,
    });
    assert.deepEqual(forbidden, { ok: false, reason: "forbidden" });

    const retracted1 = await entries.retractComment({
      itemId: "C1",
      entryId: c1.entry.id,
      userId: dev.id,
      userRole: dev.role,
    });
    assert.ok(retracted1.ok);
    assert.equal(retracted1.entry.retracted?.by.username, "dev");
    assert.equal((await stateOf(entries)).awaitingReply, false);
    assert.equal((await entries.activity()).get("C1"), undefined);

    // Retracting again returns already_retracted
    assert.deepEqual(
      await entries.retractComment({
        itemId: "C1",
        entryId: c1.entry.id,
        userId: dev.id,
        userRole: dev.role,
      }),
      { ok: false, reason: "already_retracted" },
    );

    // 2. Comment followed by clarification (with replyTo) -> author blocked, clarification cannot be retracted, admin can force-retract comment only.
    const c2 = await entries.add({
      itemId: "C1",
      kind: "comment",
      userId: dev.id,
      body: "锁定时长是否含管理员？",
      itemDigest: "d1",
    });
    assert.ok(c2.ok);

    const ans = await entries.add({
      itemId: "C1",
      kind: "clarification",
      userId: pm.id,
      body: "默认锁定 15 分钟，管理员可提前解锁。",
      itemDigest: "d1",
      baseClarificationId: 0,
      replyToId: c2.entry.id,
    });
    assert.ok(ans.ok);
    assert.equal(ans.entry.replyToId, c2.entry.id);

    // Clarifications can never be retracted (even by admin)
    assert.deepEqual(
      await entries.retractComment({
        itemId: "C1",
        entryId: ans.entry.id,
        userId: admin.id,
        userRole: admin.role,
      }),
      { ok: false, reason: "not_comment" },
    );

    // Author cannot retract once subsequent clarification exists
    assert.deepEqual(
      await entries.retractComment({
        itemId: "C1",
        entryId: c2.entry.id,
        userId: dev.id,
        userRole: dev.role,
      }),
      { ok: false, reason: "has_subsequent_activity" },
    );

    // Admin force-retracts c2; subsequent clarification remains intact & active
    const forced = await entries.retractComment({
      itemId: "C1",
      entryId: c2.entry.id,
      userId: admin.id,
      userRole: admin.role,
    });
    assert.ok(forced.ok);
    assert.equal(forced.entry.retracted?.by.username, "admin");
    const state = await stateOf(entries);
    assert.deepEqual(state, { status: "clarified", awaitingReply: false, applied: false });
    assert.equal((await entries.activity()).get("C1")?.latestClarification?.id, ans.entry.id);

    // 3. Cross-item replyToId is rejected
    await assert.rejects(
      () =>
        entries.add({
          itemId: "C2",
          kind: "comment",
          userId: dev.id,
          body: "跨条目回复",
          itemDigest: "d1",
          replyToId: ans.entry.id,
        }),
      /Invalid reply target/,
    );
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("explicit needsReply overrides role defaults and preserves legacy NULL fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-needs-reply-"));
  const client = await openDatabase(join(dir, "test.db"));
  try {
    const userStore = new UserStore(client);
    const admin = await userStore.create({
      username: "admin",
      displayName: "管理员",
      role: "admin",
      passwordHash: "hash",
    });
    const pm = await userStore.create({
      username: "pm",
      displayName: "产品",
      role: "product",
      passwordHash: "hash",
    });
    const dev = await userStore.create({
      username: "dev",
      displayName: "工程",
      role: "engineer",
      passwordHash: "hash",
    });
    const entries = new EntryStore(client);

    // Clarify C1 first.
    const ans = await entries.add(clarification({ userId: pm.id, body: "初始澄清" }));
    assert.ok(ans.ok);
    assert.equal(ans.entry.needsReply, undefined);

    // 1. Admin comment without explicit needsReply defaults to false (no awaitingReply).
    const adminNote = await entries.add({
      itemId: "C1",
      kind: "comment",
      userId: admin.id,
      body: "管理员补充说明",
      itemDigest: "d1",
    });
    assert.ok(adminNote.ok);
    assert.equal(adminNote.entry.needsReply, false);
    assert.equal((await stateOf(entries)).awaitingReply, false);

    // 2. Admin comment with explicit needsReply=true triggers awaitingReply and can be acked.
    const adminFollowUp = await entries.add({
      itemId: "C1",
      kind: "comment",
      userId: admin.id,
      body: "管理员追问：这里是否包含超管？",
      itemDigest: "d1",
      needsReply: true,
    });
    assert.ok(adminFollowUp.ok);
    assert.equal(adminFollowUp.entry.needsReply, true);
    assert.equal((await stateOf(entries)).awaitingReply, true);

    const acked = await entries.ackDiscussion({
      itemId: "C1",
      userId: pm.id,
      afterEntryId: adminFollowUp.entry.id,
      note: "已答复管理员追问",
    });
    assert.ok(acked.ok);
    assert.equal((await stateOf(entries)).awaitingReply, false);

    // 3. Engineer comment with explicit needsReply=false does NOT trigger awaitingReply.
    const devAckNote = await entries.add({
      itemId: "C1",
      kind: "comment",
      userId: dev.id,
      body: "收到，按此实现",
      itemDigest: "d1",
      needsReply: false,
    });
    assert.ok(devAckNote.ok);
    assert.equal(devAckNote.entry.needsReply, false);
    assert.equal((await stateOf(entries)).awaitingReply, false);

    // 4. Legacy NULL row falls back to !canClarify(role): engineer triggers, admin does not.
    await client.execute({
      sql: `INSERT INTO entries (item_id, kind, user_id, body, item_digest, created_at, needs_reply)
            VALUES ('C1', 'comment', ?, '旧版工程追问', 'd1', '2026-01-05T00:00:00.000Z', NULL)`,
      args: [dev.id],
    });
    assert.equal((await stateOf(entries)).awaitingReply, true);
    const latestEntry = (await entries.entriesFor("C1")).at(-1)!;
    assert.equal(latestEntry.needsReply, true);

    // 5. assignItem deduplicates consecutive identical assignments, and resolution records userId metadata.
    const firstAssign = await entries.assignItem({
      itemId: "C1",
      assigneeUserId: pm.id,
      assignedByUserId: admin.id,
    });
    const dupAssign = await entries.assignItem({
      itemId: "C1",
      assigneeUserId: pm.id,
      assignedByUserId: dev.id,
    });
    assert.equal(dupAssign.id, firstAssign.id);
    assert.equal((await entries.allAssignments()).length, 1);

    const resolved = await entries.resolve({
      itemId: "C1",
      action: "applied",
      actor: dev.displayName,
      userId: dev.id,
      note: "已更新文档",
    });
    assert.ok(resolved.ok);
    assert.equal(resolved.resolution.by?.username, "dev");
    assert.equal(resolved.resolution.by?.role, "engineer");

    // First clarification rejects non-zero baseClarificationId.
    await assert.rejects(
      () =>
        entries.add({
          itemId: "NEW_ITEM",
          kind: "clarification",
          userId: pm.id,
          body: "首次澄清",
          itemDigest: "d-new",
          baseClarificationId: 99,
        }),
      /Invalid base clarification/,
    );
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});
