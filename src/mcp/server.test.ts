import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { hashPassword } from "../auth.js";
import { loadProjectConfig, loadWorkspace, type ProjectConfig } from "../project.js";
import { openDatabase } from "../store/database.js";
import { EntryStore } from "../store/entries.js";
import { TokenStore } from "../store/tokens.js";
import { UserStore } from "../store/users.js";
import { createApp } from "../web/app.js";
import { getItem, listItems } from "./query.js";
import { createMcpServer, runStdioMcpServer } from "./server.js";

const REVIEW_SOURCE = `# 审核

## 登录

### L1 锁定时长未定义
- 严重度：高
- 文档：specs/login.md
- 相关：L2
- 建议：补充锁定时长

:3 规定输错 5 次锁定，但未写锁定多久。

### L2 会话续期
- 严重度：低
- 文档：specs/login.md

:4 有效期 7 天。
`;

interface Fixture {
  dir: string;
  config: ProjectConfig;
  entries: EntryStore;
  users: UserStore;
  tokens: TokenStore;
  pmId: number;
  devId: number;
}

async function withFixture(run: (fx: Fixture) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-mcp-"));
  try {
    await mkdir(join(dir, "specs/v1"), { recursive: true });
    await mkdir(join(dir, "specs/v2"), { recursive: true });
    await writeFile(
      join(dir, "specs/login.md"),
      "# 登录\n\n第 2 行\n输错 5 次锁定。\n有效期 7 天。\n",
    );
    await writeFile(join(dir, "specs/unchanged.md"), "# 保持不变\n\n基线正文。\n");
    await writeFile(
      join(dir, "specs/v1/login.md"),
      "# 登录\n\n第 2 行\n输错 3 次锁定 15 分钟。\n有效期 7 天。\n",
    );
    await writeFile(join(dir, "specs/v2/added.md"), "# 新增文档\n\nV2 新增内容。\n");
    await writeFile(join(dir, "review.md"), REVIEW_SOURCE);
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "MCP 测试项目",
        documents: ["specs/**/*.md"],
        revisions: [
          { id: "v1", label: "V1", dir: "specs/v1" },
          { id: "v2", label: "V2", dir: "specs/v2" },
        ],
        reviews: [{ path: "review.md" }],
        severities: ["高", "低"],
        database: "data/spec-clarify.db",
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const client = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(client);
      const passwordHash = await hashPassword("password-1");
      const pm = await users.create({
        username: "pm",
        displayName: "产品",
        role: "product",
        passwordHash,
      });
      const dev = await users.create({
        username: "dev",
        displayName: "工程",
        role: "engineer",
        passwordHash,
      });
      const entries = new EntryStore(client);
      const tokens = new TokenStore(client);
      await run({ dir, config, entries, users, tokens, pmId: pm.id, devId: dev.id });
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function parseToolJson<T>(result: { content: Array<{ type: string; text?: string }> }): T {
  const first = result.content[0];
  assert.equal(first?.type, "text");
  return JSON.parse(first.text ?? "") as T;
}

test("MCP tools expose filtered clarifications, item excerpts, revision status, inherited docs and unified diffs", async () => {
  await withFixture(async ({ dir, config, entries, pmId, devId }) => {
    // Clarify L1 against current digest, then add a comment on L2, and leave a stale clarification on removed item X9.
    const l1Body = REVIEW_SOURCE;
    assert.ok(l1Body);
    const server = createMcpServer({ config, entries });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const pkg = JSON.parse(
        await readFile(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
      ) as { version: string };
      assert.deepEqual(client.getServerVersion(), {
        name: "spec-clarify",
        version: pkg.version,
      });
      // Seed L1 clarification with exact digest read from get_item
      const initialL1 = parseToolJson<{ digest: string }>(
        (await client.callTool({ name: "get_item", arguments: { id: "L1" } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pmId,
        body: "锁定 15 分钟，管理员可提前解锁。",
        itemDigest: initialL1.digest,
        baseClarificationId: 0,
      });
      await entries.add({
        itemId: "L2",
        kind: "comment",
        userId: devId,
        body: "是否需要滑动续期？",
        itemDigest: "unused",
      });
      await entries.add({
        itemId: "X9",
        kind: "clarification",
        userId: pmId,
        body: "历史已移除条目的结论。",
        itemDigest: "old-digest",
        baseClarificationId: 0,
      });

      const tools = await client.listTools();
      assert.deepEqual(
        tools.tools.map((t) => t.name),
        [
          "list_items",
          "get_item",
          "get_items",
          "get_project_info",
          "list_documents",
          "get_document",
          "diff_document",
          "search_documents",
          "list_assets",
          "get_asset",
          "list_activity",
        ],
      );

      // 1. list_items filtering
      const clarified = parseToolJson<{
        removedItemIds: string[];
        summary: { total: number; clarified: number; open: number; awaitingReply: number };
        groups: Array<{ key: string; title: string; label: string }>;
        items: Array<{
          id: string;
          status: string;
          latestClarification?: { body: string };
          body?: string;
        }>;
      }>(
        (await client.callTool({
          name: "list_items",
          arguments: { status: "clarified" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(clarified.removedItemIds, ["X9"]);
      assert.equal(clarified.groups[0]?.label, "登录");
      assert.equal(clarified.summary.total, 2);
      assert.equal(clarified.summary.clarified, 1);
      assert.equal(clarified.summary.open, 1);
      assert.equal(clarified.summary.awaitingReply, 1);
      assert.equal(clarified.items.length, 1);
      assert.equal(clarified.items[0]?.id, "L1");
      assert.equal(
        clarified.items[0]?.latestClarification?.body,
        "锁定 15 分钟，管理员可提前解锁。",
      );
      assert.equal(clarified.items[0]?.body, undefined);

      // 2. get_item with excerpts and backlinks
      const l2 = parseToolJson<{
        id: string;
        awaitingReply: boolean;
        backlinks: Array<{ id: string }>;
        excerpts: Array<{ path: string; windows: Array<{ lines: Array<{ hit: boolean }> }> }>;
      }>(
        (await client.callTool({ name: "get_item", arguments: { id: "L2" } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.equal(l2.awaitingReply, true);
      assert.deepEqual(
        l2.backlinks.map((b) => b.id),
        ["L1"],
      );
      assert.equal(l2.excerpts[0]?.path, "specs/login.md");
      assert.ok(l2.excerpts[0]?.windows[0]?.lines.some((line) => line.hit));

      // Removed item keeps history
      const removed = parseToolJson<{
        removedFromReview?: boolean;
        entries: Array<{ body: string }>;
      }>(
        (await client.callTool({ name: "get_item", arguments: { id: "X9" } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.equal(removed.removedFromReview, true);
      assert.equal(removed.entries[0]?.body, "历史已移除条目的结论。");

      // 3. list_documents with rev + changedOnly
      const v1Changed = parseToolJson<{
        documents: Array<{ path: string; statusInRevision?: string }>;
      }>(
        (await client.callTool({
          name: "list_documents",
          arguments: { rev: "v1", changedOnly: true },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(v1Changed.documents, [
        {
          path: "specs/login.md",
          title: "login",
          lineCount: 6,
          isReview: false,
          revisions: [
            {
              id: "v1",
              label: "V1",
              path: "specs/v1/login.md",
              changed: true,
              added: 1,
              removed: 1,
            },
          ],
          statusInRevision: "modified",
        },
      ]);

      // 4. get_document inherits v1 content when viewing v2 of login.md
      const inheritedDoc = parseToolJson<{
        revision: { id: string; inherited: boolean; inheritedFrom?: string; sourcePath: string };
        content: string;
      }>(
        (await client.callTool({
          name: "get_document",
          arguments: { path: "login.md", rev: "v2", startLine: 3, endLine: 4 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(inheritedDoc.revision.id, "v2");
      assert.equal(inheritedDoc.revision.inherited, true);
      assert.equal(inheritedDoc.revision.inheritedFrom, "v1");
      assert.equal(inheritedDoc.revision.sourcePath, "specs/v1/login.md");
      assert.match(inheritedDoc.content, /3 \| 第 2 行\n4 \| 输错 3 次锁定 15 分钟。/);

      // 5. diff_document
      const v1Diff = parseToolJson<{
        changed: boolean;
        stats: { added: number; removed: number };
        unifiedDiff: string;
      }>(
        (await client.callTool({
          name: "diff_document",
          arguments: { path: "specs/login.md", rev: "v1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(v1Diff.changed, true);
      assert.deepEqual(v1Diff.stats, { changed: true, added: 1, removed: 1 });
      assert.match(v1Diff.unifiedDiff, /-输错 5 次锁定。\n\+输错 3 次锁定 15 分钟。/);

      const v2UnchangedDiff = parseToolJson<{ changed: boolean; note?: string }>(
        (await client.callTool({
          name: "diff_document",
          arguments: { path: "specs/login.md", rev: "v2" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(v2UnchangedDiff.changed, false);
      assert.match(v2UnchangedDiff.note ?? "", /未修改/);

      const v2AddedDiff = parseToolJson<{ changed: boolean; unifiedDiff: string }>(
        (await client.callTool({
          name: "diff_document",
          arguments: { path: "specs/v2/added.md", rev: "v2" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(v2AddedDiff.changed, true);
      assert.match(v2AddedDiff.unifiedDiff, /^--- \/dev\/null\n\+\+\+ specs\/v2\/added\.md/m);

      // Unknown item & SourceError surface as isError: true
      const missingItem = await client.callTool({ name: "get_item", arguments: { id: "NOPE" } });
      assert.equal(missingItem.isError, true);

      await writeFile(join(dir, "review.md"), "## 坏掉的组\n\n### 没有编号\n");
      const broken = await client.callTool({ name: "list_items", arguments: {} });
      assert.equal(broken.isError, true);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});

test("stdio MCP server handles JSON-RPC initialize, tool call, and EOF shutdown", async () => {
  await withFixture(async ({ config, entries }) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const { promise: gotResponse, resolve: resolveGotResponse } = Promise.withResolvers<void>();
    let output = "";
    stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes('"id":2')) resolveGotResponse();
    });

    const running = runStdioMcpServer({ config, entries }, { stdin, stdout });
    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "stdio-test", version: "1.0.0" },
        },
      })}\n`,
    );
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_documents", arguments: { changedOnly: true } },
      })}\n`,
    );

    await gotResponse;
    stdin.end();
    await running;
    assert.match(output, /"id":1/);
    assert.match(output, /specs\/login\.md/);
    assert.match(output, /specs\/v2\/added\.md/);
  });
});

test("HTTP /mcp endpoint enforces Bearer auth, bypasses web CSRF/cookie guard, and works with StreamableHTTPClientTransport", async () => {
  await withFixture(async ({ config, entries, users }) => {
    // Disabled when mcpToken is not configured (falls through to web guards).
    const disabledApp = createApp({ config, entries, users });
    const disabledGet = await disabledApp.request("/mcp");
    assert.equal(disabledGet.status, 303);
    const disabledPost = await disabledApp.request("/mcp", { method: "POST" });
    assert.equal(disabledPost.status, 403);
    const token = "secret-mcp-token-123";
    const app = createApp({ config, entries, users, mcpToken: token });

    // Missing or wrong Bearer token -> 401
    const unauth = await app.request("/mcp", { method: "POST" });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("www-authenticate"), "Bearer");

    const wrong = await app.request("/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal(wrong.status, 401);

    // GET /mcp -> 405 Method Not Allowed
    const getRes = await app.request("/mcp", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getRes.status, 405);

    // Full MCP client over StreamableHTTPClientTransport + cross-origin header (verifies CSRF bypass on Bearer endpoint)
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: "https://remote-mcp-client.example",
        },
      },
      fetch: async (input, init) =>
        app.request(input instanceof Request ? input : new Request(input, init)),
    });
    const client = new Client({ name: "http-test-client", version: "1.0.0" });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      assert.equal(tools.tools.length, 11);
      const doc = parseToolJson<{ path: string; content: string }>(
        (await client.callTool({
          name: "get_document",
          arguments: { path: "specs/login.md", rev: "v1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(doc.path, "specs/login.md");
      assert.match(doc.content, /输错 3 次锁定 15 分钟。/);
    } finally {
      await client.close();
    }
  });
});

test("MCP applied filtering, afterClarificationId cursor, and PAT-scoped resolve_items workflow (legacy --mcp-token stays read-only)", async () => {
  await withFixture(async ({ dir, config, entries, users, tokens, pmId, devId }) => {
    const legacyToken = "secret-mcp-legacy-token";
    const { token: patToken } = await tokens.create({
      userId: devId,
      name: "Agent Write PAT",
      scopes: ["read", "resolve"],
    });
    const app = createApp({
      config,
      entries,
      users,
      tokens,
      mcpToken: legacyToken,
      mcpWrite: true,
    });

    // Legacy static --mcp-token converges to read-only compatibility mode even with mcpWrite: true.
    const legacyTransport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${legacyToken}` } },
      fetch: async (input, init) =>
        app.request(input instanceof Request ? input : new Request(input, init)),
    });
    const legacyClient = new Client({ name: "legacy-client", version: "1.0.0" });
    await legacyClient.connect(legacyTransport);
    try {
      const legacyTools = await legacyClient.listTools();
      assert.ok(!legacyTools.tools.some((t) => t.name === "resolve_items"));
      assert.ok(!legacyTools.tools.some((t) => t.name === "add_comment"));
      const info = parseToolJson<{
        auth: { mode: string };
        capabilities: { read: boolean; comment: boolean; resolve: boolean };
      }>(
        (await legacyClient.callTool({ name: "get_project_info", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.equal(info.auth.mode, "legacy_token");
      assert.deepEqual(info.capabilities, { read: true, comment: false, resolve: false });
    } finally {
      await legacyClient.close();
    }

    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${patToken}` } },
      fetch: async (input, init) =>
        app.request(input instanceof Request ? input : new Request(input, init)),
    });
    const client = new Client({ name: "write-client", version: "1.0.0" });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      assert.ok(tools.tools.some((t) => t.name === "resolve_items"));
      assert.ok(!tools.tools.some((t) => t.name === "add_comment"));

      const l1 = parseToolJson<{ digest: string }>(
        (await client.callTool({ name: "get_item", arguments: { id: "L1" } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      const l2 = parseToolJson<{ digest: string }>(
        (await client.callTool({ name: "get_item", arguments: { id: "L2" } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      const c1 = await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pmId,
        body: "第一批 L1 结论",
        itemDigest: l1.digest,
        baseClarificationId: 0,
      });
      const c2 = await entries.add({
        itemId: "L2",
        kind: "clarification",
        userId: pmId,
        body: "第一批 L2 结论",
        itemDigest: l2.digest,
        baseClarificationId: 0,
      });
      assert.ok(c1.ok && c2.ok);

      // Mark only L1 applied; L2 stays unapplied
      const resolved = parseToolJson<{
        succeeded: number;
        failed: number;
        results: Array<{ id: string; ok: boolean }>;
      }>(
        (await client.callTool({
          name: "resolve_items",
          arguments: {
            items: [{ id: "L1", clarificationId: c1.entry.id, note: "已更新 login.md" }],
            actor: "claude",
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(resolved.succeeded, 1);
      assert.equal(resolved.failed, 0);

      const pendingApply = parseToolJson<{
        summary: { clarified: number; applied: number; unappliedClarified: number };
        items: Array<{ id: string; applied: boolean }>;
      }>(
        (await client.callTool({
          name: "list_items",
          arguments: { status: "clarified", applied: false },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(pendingApply.summary.clarified, 2);
      assert.equal(pendingApply.summary.applied, 1);
      assert.equal(pendingApply.summary.unappliedClarified, 1);
      assert.deepEqual(
        pendingApply.items.map((i) => i.id),
        ["L2"],
      );

      // afterClarificationId cursor returns only items clarified after c1
      const afterC1 = parseToolJson<{ items: Array<{ id: string }> }>(
        (await client.callTool({
          name: "list_items",
          arguments: { afterClarificationId: c1.entry.id },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        afterC1.items.map((i) => i.id),
        ["L2"],
      );

      // Newer clarification on L1 automatically makes L1 unapplied again, and stale ack is rejected
      const c1New = await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pmId,
        body: "第二批补充 L1",
        itemDigest: l1.digest,
        baseClarificationId: c1.entry.id,
      });
      assert.ok(c1New.ok);

      const conflict = parseToolJson<{
        succeeded: number;
        failed: number;
        results: Array<{ id: string; ok: boolean; reason?: string }>;
      }>(
        (await client.callTool({
          name: "resolve_items",
          arguments: {
            items: [{ id: "L1", clarificationId: c1.entry.id }],
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(conflict.failed, 1);
      assert.equal(conflict.results[0]?.reason, "stale_clarification");

      const unappliedAfterBatch2 = parseToolJson<{ items: Array<{ id: string }> }>(
        (await client.callTool({
          name: "list_items",
          arguments: { status: "clarified", applied: false },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        unappliedAfterBatch2.items.map((i) => i.id),
        ["L1", "L2"],
      );

      // Multi-review project: group filter matches short group label ("安全") even when title is prefixed
      await writeFile(
        join(dir, "security-review.md"),
        "# 安全审核\n\n## 安全\n\n### S1 暴力破解防护\n- 严重度：高\n- 文档：specs/login.md\n\n:3 需补充验证码。\n",
      );
      await writeFile(
        join(dir, "spec-clarify.config.json"),
        JSON.stringify({
          title: "MCP 测试项目",
          documents: ["specs/**/*.md"],
          revisions: [
            { id: "v1", label: "V1", dir: "specs/v1" },
            { id: "v2", label: "V2", dir: "specs/v2" },
          ],
          reviews: [{ path: "review.md" }, { path: "security-review.md" }],
          severities: ["高", "低"],
          database: "data/spec-clarify.db",
        }),
      );
      const multiConfig = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
      const multiApp = createApp({
        config: multiConfig,
        entries,
        users,
        tokens,
      });
      const multiTransport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
        requestInit: { headers: { Authorization: `Bearer ${patToken}` } },
        fetch: async (input, init) =>
          multiApp.request(input instanceof Request ? input : new Request(input, init)),
      });
      const multiClient = new Client({ name: "multi-client", version: "1.0.0" });
      await multiClient.connect(multiTransport);
      try {
        const byShortLabel = parseToolJson<{ items: Array<{ id: string; groupTitle: string }> }>(
          (await multiClient.callTool({
            name: "list_items",
            arguments: { group: "安全" },
          })) as { content: Array<{ type: string; text?: string }> },
        );
        assert.deepEqual(
          byShortLabel.items.map((i) => i.id),
          ["S1"],
        );
        assert.equal(byShortLabel.items[0]?.groupTitle, "security-review · 安全");

        // Editing L1 in review.md makes its clarification stale; resolve_items must reject it
        await writeFile(
          join(dir, "review.md"),
          REVIEW_SOURCE.replace("锁定时长未定义", "锁定时长与冷却规则未定义"),
        );
        const staleItemRes = parseToolJson<{
          succeeded: number;
          failed: number;
          results: Array<{ id: string; ok: boolean; reason?: string }>;
        }>(
          (await multiClient.callTool({
            name: "resolve_items",
            arguments: {
              items: [{ id: "L1", clarificationId: c1New.entry.id }],
            },
          })) as { content: Array<{ type: string; text?: string }> },
        );
        assert.equal(staleItemRes.succeeded, 0);
        assert.equal(staleItemRes.failed, 1);
        assert.equal(staleItemRes.results[0]?.reason, "stale_item");
      } finally {
        await multiClient.close();
      }
    } finally {
      await client.close();
    }
  });
});

test("MCP list_items and get_item exclude retracted comments and expose replyTo metadata", async () => {
  await withFixture(async ({ config, entries, users }) => {
    const dev = await users.create({
      username: "dev2",
      displayName: "开发乙",
      role: "engineer",
      passwordHash: "x",
    });
    const pm = await users.create({
      username: "pm2",
      displayName: "产品乙",
      role: "product",
      passwordHash: "x",
    });
    const admin = await users.create({
      username: "admin2",
      displayName: "管理员乙",
      role: "admin",
      passwordHash: "x",
    });

    const comment = await entries.add({
      itemId: "L1",
      kind: "comment",
      userId: dev.id,
      body: "这条将被管理员撤回",
      itemDigest: "d1",
    });
    assert.ok(comment.ok);

    const clarification = await entries.add({
      itemId: "L1",
      kind: "clarification",
      userId: pm.id,
      body: "锁定 15 分钟。",
      itemDigest: "d1",
      baseClarificationId: 0,
      replyToId: comment.entry.id,
    });
    assert.ok(clarification.ok);

    const followUp = await entries.add({
      itemId: "L1",
      kind: "comment",
      userId: dev.id,
      body: "追问当前澄清",
      itemDigest: "d1",
      replyToId: clarification.entry.id,
    });
    assert.ok(followUp.ok);

    // Admin force-retracts the first comment; dev retracts their own follow-up comment
    assert.ok(
      (
        await entries.retractComment({
          itemId: "L1",
          entryId: comment.entry.id,
          userId: admin.id,
          userRole: admin.role,
        })
      ).ok,
    );
    assert.ok(
      (
        await entries.retractComment({
          itemId: "L1",
          entryId: followUp.entry.id,
          userId: dev.id,
          userRole: dev.role,
        })
      ).ok,
    );

    const ctx = { config, entries };
    const listed = await listItems(ctx);
    const l1Summary = listed.items.find((i) => i.id === "L1")!;
    assert.equal(l1Summary.awaitingReply, false);
    assert.equal(l1Summary.entryCount, 1);

    const detail = await getItem(ctx, "L1");
    assert.equal(detail.awaitingReply, false);
    assert.equal(detail.entries.length, 1);
    assert.equal(detail.entries[0]?.id, clarification.entry.id);
    assert.deepEqual(detail.entries[0]?.replyTo, {
      id: comment.entry.id,
      kind: "comment",
      kindLabel: "评论",
      author: "开发乙",
      retracted: true,
    });

    // Product supplementary comment does NOT trigger awaitingReply; engineer question DOES,
    // and discussion_acks clears awaitingReply and surfaces in get_item.discussionAcks.
    const pmNote = await entries.add({
      itemId: "L1",
      kind: "comment",
      userId: pm.id,
      body: "补充说明，无需修改结论",
      itemDigest: "d1",
    });
    assert.ok(pmNote.ok);
    assert.equal((await listItems(ctx)).items.find((i) => i.id === "L1")?.awaitingReply, false);
    assert.equal((await getItem(ctx, "L1")).awaitingReply, false);

    const devQuestion = await entries.add({
      itemId: "L1",
      kind: "comment",
      userId: dev.id,
      body: "追问：锁定时长可配置吗？",
      itemDigest: "d1",
    });
    assert.ok(devQuestion.ok);
    assert.equal((await listItems(ctx)).items.find((i) => i.id === "L1")?.awaitingReply, true);
    assert.equal((await getItem(ctx, "L1")).awaitingReply, true);

    const acked = await entries.ackDiscussion({
      itemId: "L1",
      userId: pm.id,
      afterEntryId: devQuestion.entry.id,
      note: "已答复，暂不做配置化",
    });
    assert.ok(acked.ok);
    assert.equal((await listItems(ctx)).items.find((i) => i.id === "L1")?.awaitingReply, false);
    const afterAck = await getItem(ctx, "L1");
    assert.equal(afterAck.awaitingReply, false);
    assert.equal(afterAck.discussionAcks?.length, 1);
    assert.equal(afterAck.discussionAcks?.[0]?.afterEntryId, devQuestion.entry.id);
    assert.equal(afterAck.discussionAcks?.[0]?.note, "已答复，暂不做配置化");
  });
});

test("M4.2 MCP PAT scopes, new tools (get_items, assets, activity, search_documents, add_comment), atomic resolve, truncation and structured errors", async () => {
  await withFixture(async ({ dir, entries, users, tokens, pmId, devId }) => {
    // Create a tiny 1x1 PNG asset and configure assets glob.
    await mkdir(join(dir, "assets"), { recursive: true });
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await writeFile(join(dir, "assets/flow.png"), Buffer.from(pngBase64, "base64"));
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "MCP 测试项目",
        documents: ["specs/**/*.md"],
        assets: ["assets/**/*"],
        revisions: [
          { id: "v1", label: "V1", dir: "specs/v1" },
          { id: "v2", label: "V2", dir: "specs/v2" },
        ],
        reviews: [{ path: "review.md" }],
        severities: ["高", "低"],
        database: "data/spec-clarify.db",
      }),
    );
    const updatedConfig = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const { token: fullPat } = await tokens.create({
      userId: devId,
      name: "Full Dev PAT",
      scopes: ["read", "comment", "resolve"],
    });
    const app = createApp({ config: updatedConfig, entries, users, tokens });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${fullPat}` } },
      fetch: async (input, init) =>
        app.request(input instanceof Request ? input : new Request(input, init)),
    });
    const client = new Client({ name: "m42-client", version: "1.0.0" });
    await client.connect(transport);
    try {
      const info = parseToolJson<{
        assetCount: number;
        auth: { mode: string; user: { username: string } };
        capabilities: { read: boolean; comment: boolean; resolve: boolean };
      }>(
        (await client.callTool({ name: "get_project_info", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.equal(info.assetCount, 1);
      assert.equal(info.auth.mode, "pat");
      assert.equal(info.auth.user.username, "dev");
      assert.deepEqual(info.capabilities, { read: true, comment: true, resolve: true });

      // get_items fetches multiple items + reports missingIds
      const batch = parseToolJson<{
        items: Array<{ id: string; digest: string }>;
        missingIds: string[];
      }>(
        (await client.callTool({
          name: "get_items",
          arguments: { ids: ["L1", "L2", "NOPE"] },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        batch.items.map((i) => i.id),
        ["L1", "L2"],
      );
      assert.deepEqual(batch.missingIds, ["NOPE"]);

      // add_comment with inline anchor writes as bound PAT user ("工程")
      const commented = parseToolJson<{
        ok: boolean;
        entry: { id: number; author: string; body: string };
      }>(
        (await client.callTool({
          name: "add_comment",
          arguments: {
            itemId: "L1",
            body: "这里需要明确冷却时间",
            anchor: { path: "specs/login.md", line: 4 },
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(commented.ok, true);
      assert.equal(commented.entry.author, "工程");
      assert.match(commented.entry.body, /specs\/login\.md:4/);

      // search_documents finds matching lines across baseline and revision
      const searched = parseToolJson<{
        totalMatches: number;
        documents: Array<{ path: string; matches: Array<{ line: number; text: string }> }>;
      }>(
        (await client.callTool({
          name: "search_documents",
          arguments: { q: "锁定 15", rev: "v1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(searched.totalMatches, 1);
      assert.equal(searched.documents[0]?.path, "specs/login.md");
      assert.equal(searched.documents[0]?.matches[0]?.line, 4);

      // list_assets & get_asset (includes MCP image block for <= 1MiB PNG)
      const assets = parseToolJson<{ assets: Array<{ path: string; kind: string }> }>(
        (await client.callTool({ name: "list_assets", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.equal(assets.assets[0]?.path, "assets/flow.png");
      const assetRes = (await client.callTool({
        name: "get_asset",
        arguments: { path: "assets/flow.png" },
      })) as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> };
      assert.equal(assetRes.content.length, 2);
      assert.equal(assetRes.content[1]?.type, "image");
      assert.equal(assetRes.content[1]?.mimeType, "image/png");
      assert.equal(assetRes.content[1]?.data, pngBase64);

      // list_activity surfaces recent comment
      const act = parseToolJson<{ events: Array<{ type: string; itemId: string }> }>(
        (await client.callTool({ name: "list_activity", arguments: { limit: 10 } })) as {
          content: Array<{ type: string; text?: string }>;
        },
      );
      assert.ok(act.events.some((e) => e.type === "comment" && e.itemId === "L1"));

      // atomic resolve_items rolls back all when one item has no clarification, then commits when all valid
      const l1Digest = batch.items[0]!.digest;
      const l2Digest = batch.items[1]!.digest;
      const c1 = await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pmId,
        body: "锁定 15 分钟",
        itemDigest: l1Digest,
        baseClarificationId: 0,
      });
      assert.ok(c1.ok);

      const atomicFail = parseToolJson<{
        committed: boolean;
        succeeded: number;
        failed: number;
        results: Array<{ id: string; ok: boolean; reason?: string }>;
      }>(
        (await client.callTool({
          name: "resolve_items",
          arguments: {
            atomic: true,
            actor: "spoofed-actor",
            items: [{ id: "L1", clarificationId: c1.entry.id }, { id: "L2" }],
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(atomicFail.committed, false);
      assert.equal(atomicFail.succeeded, 0);
      assert.equal(atomicFail.results[0]?.reason, "aborted");
      assert.equal(atomicFail.results[1]?.reason, "no_clarification");
      assert.equal((await entries.resolutionsFor("L1")).length, 0);

      // Now clarify L2 and commit atomically; actor is locked to bound PAT displayName ("工程")
      const c2 = await entries.add({
        itemId: "L2",
        kind: "clarification",
        userId: pmId,
        body: "7 天滑动续期",
        itemDigest: l2Digest,
        baseClarificationId: 0,
      });
      assert.ok(c2.ok);
      const atomicOk = parseToolJson<{
        committed: boolean;
        succeeded: number;
        results: Array<{ id: string; resolution?: { actor: string } }>;
      }>(
        (await client.callTool({
          name: "resolve_items",
          arguments: {
            atomic: true,
            actor: "spoofed-actor",
            items: [
              { id: "L1", clarificationId: c1.entry.id },
              { id: "L2", clarificationId: c2.entry.id },
            ],
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(atomicOk.committed, true);
      assert.equal(atomicOk.succeeded, 2);
      assert.equal(atomicOk.results[0]?.resolution?.actor, "工程");

      // Truncation guard & structured error JSON
      await writeFile(
        join(dir, "specs/long.md"),
        Array.from(
          { length: 40 },
          (_, i) => `第 ${i + 1} 行：这是一段较长的测试文本内容用于触发截断。`,
        ).join("\n"),
      );
      const trunc = parseToolJson<{ truncated?: boolean; nextStartLine?: number; endLine: number }>(
        (await client.callTool({
          name: "get_document",
          arguments: { path: "specs/long.md", maxBytes: 300 },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(trunc.truncated, true);
      assert.equal(trunc.nextStartLine, trunc.endLine + 1);

      const errRes = (await client.callTool({
        name: "get_item",
        arguments: { id: "MISSING" },
      })) as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
      };
      assert.equal(errRes.isError, true);
      const errBody = JSON.parse(errRes.content[0]?.text ?? "{}") as {
        code: string;
        message: string;
        retryable: boolean;
      };
      assert.equal(errBody.code, "NOT_FOUND");
      assert.equal(errBody.retryable, false);
    } finally {
      await client.close();
    }
  });
});

test("MCP add_comment supports explicit needsReply for admin follow-ups and engineer opt-out", async () => {
  await withFixture(async ({ config, entries, users, tokens, pmId }) => {
    const adminUser = await users.create({
      username: "admin2",
      displayName: "管理员",
      role: "admin",
      passwordHash: await hashPassword("admin123456"),
    });
    const devUser = (await users.byUsername("dev"))!;
    const adminPat = await tokens.create({
      userId: adminUser.id,
      name: "Admin Review",
      scopes: ["read", "comment", "resolve"],
    });
    const devPat = await tokens.create({
      userId: devUser.id,
      name: "Dev Review",
      scopes: ["read", "comment"],
    });
    const app = createApp({ config, entries, users, tokens });
    const l1Initial = await getItem({ config, entries }, "L1");
    assert.ok(l1Initial?.digest);
    const clarified = await entries.add({
      itemId: "L1",
      kind: "clarification",
      userId: pmId,
      body: "锁定 30 分钟",
      itemDigest: l1Initial.digest,
      baseClarificationId: 0,
    });
    assert.ok(clarified.ok);

    const connectWithPat = async (token: string) => {
      const client = new Client({ name: "test-client", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
        fetch: async (input, init) =>
          app.request(input instanceof Request ? input : String(input), init),
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      await client.connect(transport);
      return client;
    };

    const adminClient = await connectWithPat(adminPat.token);
    const devClient = await connectWithPat(devPat.token);
    try {
      // Admin comment with needsReply=true triggers awaitingReply on already-clarified L1.
      const adminFollowUp = parseToolJson<{
        ok: boolean;
        entry: { id: number; needsReply?: boolean };
      }>(
        (await adminClient.callTool({
          name: "add_comment",
          arguments: {
            itemId: "L1",
            body: "管理员通过 MCP 发起追问",
            needsReply: true,
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(adminFollowUp.ok, true);
      assert.equal(adminFollowUp.entry.needsReply, true);

      const l1AfterAdmin = parseToolJson<{
        awaitingReply?: boolean;
        entries: Array<{ id: number; needsReply?: boolean }>;
      }>(
        (await adminClient.callTool({
          name: "get_item",
          arguments: { id: "L1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(l1AfterAdmin.awaitingReply, true);
      assert.equal(
        l1AfterAdmin.entries.find((e) => e.id === adminFollowUp.entry.id)?.needsReply,
        true,
      );

      // Clear awaitingReply with discussion ack, then verify engineer needsReply=false does NOT re-trigger.
      const acked = await entries.ackDiscussion({
        itemId: "L1",
        userId: adminUser.id,
        afterEntryId: adminFollowUp.entry.id,
        note: "已答复",
      });
      assert.ok(acked.ok);

      const devNote = parseToolJson<{
        ok: boolean;
        entry: { id: number; needsReply?: boolean };
      }>(
        (await devClient.callTool({
          name: "add_comment",
          arguments: {
            itemId: "L1",
            body: "收到，无需回复",
            needsReply: false,
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(devNote.ok, true);
      assert.equal(devNote.entry.needsReply, false);

      const l1AfterDevNote = parseToolJson<{ awaitingReply?: boolean }>(
        (await devClient.callTool({
          name: "get_item",
          arguments: { id: "L1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(l1AfterDevNote.awaitingReply, false);

      // P0: list_activity includes assignment, resolution user metadata, and cursor incremental polling without dropping events.
      const snap0 = parseToolJson<{
        total: number;
        latestEntryId: number;
        nextCursor: string;
        events: Array<{ type: string; id: number; username?: string; role?: string }>;
      }>(
        (await devClient.callTool({
          name: "list_activity",
          arguments: {},
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.ok(snap0.nextCursor.startsWith("v1:"));

      // Now perform: assignment, resolution via PAT, and retraction of an earlier comment (devNote).
      await entries.assignItem({
        itemId: "L1",
        assigneeUserId: devUser.id,
        assignedByUserId: adminUser.id,
      });
      await adminClient.callTool({
        name: "resolve_items",
        arguments: { items: [{ id: "L1" }], action: "applied", note: "MCP PAT 落地" },
      });
      await entries.retractComment({
        itemId: "L1",
        entryId: devNote.entry.id,
        userId: devUser.id,
        userRole: devUser.role,
      });

      const incremental = parseToolJson<{
        total: number;
        nextCursor: string;
        events: Array<{ type: string; id: number; username?: string; role?: string }>;
      }>(
        (await devClient.callTool({
          name: "list_activity",
          arguments: { cursor: snap0.nextCursor },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      const incTypes = new Set(incremental.events.map((e) => e.type));
      assert.ok(incTypes.has("assignment"));
      assert.ok(incTypes.has("resolution"));
      assert.ok(incTypes.has("retraction"));
      const resEvent = incremental.events.find((e) => e.type === "resolution");
      assert.equal(resEvent?.username, "admin2");
      assert.equal(resEvent?.role, "admin");

      // Polling again with the new cursor yields zero events.
      const emptyNext = parseToolJson<{ total: number; events: unknown[] }>(
        (await devClient.callTool({
          name: "list_activity",
          arguments: { cursor: incremental.nextCursor },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(emptyNext.total, 0);
      assert.equal(emptyNext.events.length, 0);
    } finally {
      await adminClient.close();
      await devClient.close();
    }
  });
});

test("P2 MCP suite: list_items sort/hasComments/updatedAfter, anchor & staleDiff, write tools, Resources & Prompts", async () => {
  await withFixture(async ({ config, entries, users, dir, pmId, devId }) => {
    const pmUser = (await users.byId(pmId))!;
    const devUser = (await users.byId(devId))!;

    const server = createMcpServer(
      { config, entries, users },
      {
        allowWrite: true,
        allowResolve: true,
        allowComment: true,
        auth: { mode: "pat", user: pmUser, scopes: ["read", "comment", "resolve"] },
      },
    );
    const devServer = createMcpServer(
      { config, entries, users },
      {
        allowWrite: true,
        allowResolve: true,
        allowComment: true,
        auth: { mode: "pat", user: devUser, scopes: ["read", "comment", "resolve"] },
      },
    );
    const [pmClientTransport, pmServerTransport] = InMemoryTransport.createLinkedPair();
    const pmClient = new Client({ name: "pm-client", version: "1.0.0" });
    await Promise.all([server.connect(pmServerTransport), pmClient.connect(pmClientTransport)]);

    const [devClientTransport, devServerTransport] = InMemoryTransport.createLinkedPair();
    const devClient = new Client({ name: "dev-client", version: "1.0.0" });
    await Promise.all([
      devServer.connect(devServerTransport),
      devClient.connect(devClientTransport),
    ]);

    try {
      // Tool visibility: pm sees assign_item, retract_comment, ack_discussion; dev does NOT see ack_discussion; neither sees any clarify tool.
      const pmTools = new Set((await pmClient.listTools()).tools.map((t) => t.name));
      const devTools = new Set((await devClient.listTools()).tools.map((t) => t.name));
      assert.ok(pmTools.has("assign_item"));
      assert.ok(pmTools.has("retract_comment"));
      assert.ok(pmTools.has("ack_discussion"));
      assert.ok(devTools.has("assign_item"));
      assert.ok(devTools.has("retract_comment"));
      assert.equal(devTools.has("ack_discussion"), false);
      assert.equal(pmTools.has("add_clarification"), false);

      // Seed a clarification with snapshot on L1, then edit L1 in review.md to make it stale.
      const ws1 = await loadWorkspace(config);
      const l1Before = ws1.review.items.find((i) => i.id === "L1")!;
      await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pmUser.id,
        body: "锁定 15 分钟。",
        itemDigest: l1Before.digest,
        itemSnapshot: `标题：${l1Before.title}\n\n${l1Before.body ?? ""}`,
      });
      await writeFile(
        join(dir, "review.md"),
        (await readFile(join(dir, "review.md"), "utf8")).replace(
          "### L1 锁定时长未定义",
          "### L1 锁定时长与解锁策略未定义",
        ),
      );

      // Dev posts an anchored follow-up comment and assigns L1 to self, then retracts a second comment.
      const commentRes = parseToolJson<{
        ok: boolean;
        entry: { id: number; anchor?: { status: string; currentLine?: number } };
      }>(
        (await devClient.callTool({
          name: "add_comment",
          arguments: {
            itemId: "L1",
            body: "@pm 这里是否包含管理员解锁？",
            anchor: { path: "specs/login.md", line: 3 },
            needsReply: true,
          },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(commentRes.ok, true);
      assert.equal(commentRes.entry.anchor?.status, "exact");
      assert.equal(commentRes.entry.anchor?.currentLine, 3);

      const mentionedItems = parseToolJson<{ items: Array<{ id: string }> }>(
        (await pmClient.callTool({
          name: "list_items",
          arguments: { involvement: "mentioned" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        mentionedItems.items.map((i) => i.id),
        ["L1"],
      );
      const participatedItems = parseToolJson<{ items: Array<{ id: string }> }>(
        (await devClient.callTool({
          name: "list_items",
          arguments: { involvement: "participated" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        participatedItems.items.map((i) => i.id),
        ["L1"],
      );

      const assignRes = parseToolJson<{
        ok: boolean;
        assignment: { assignee: { username: string } | null };
      }>(
        (await devClient.callTool({
          name: "assign_item",
          arguments: { itemId: "L1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(assignRes.ok, true);
      assert.equal(assignRes.assignment.assignee?.username, "dev");

      const tempComment = parseToolJson<{ ok: boolean; entry: { id: number } }>(
        (await devClient.callTool({
          name: "add_comment",
          arguments: { itemId: "L1", body: "误发草稿", needsReply: false },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      const retractRes = parseToolJson<{ ok: boolean; entryId: number }>(
        (await devClient.callTool({
          name: "retract_comment",
          arguments: { itemId: "L1", entryId: tempComment.entry.id },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(retractRes.ok, true);
      assert.equal(retractRes.entryId, tempComment.entry.id);

      // get_item returns staleDiff and anchor status
      const itemDetail = parseToolJson<{
        status: string;
        staleDiff?: string;
        entries: Array<{ id: number; anchor?: { status: string } }>;
      }>(
        (await pmClient.callTool({
          name: "get_item",
          arguments: { id: "L1" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(itemDetail.status, "stale");
      assert.match(itemDetail.staleDiff ?? "", /-标题：锁定时长未定义/);
      assert.match(itemDetail.staleDiff ?? "", /\+标题：锁定时长与解锁策略未定义/);
      assert.ok(itemDetail.entries.some((e) => e.anchor?.status === "exact"));

      // list_items supports sort, hasComments, updatedAfter
      const withComments = parseToolJson<{ items: Array<{ id: string }> }>(
        (await pmClient.callTool({
          name: "list_items",
          arguments: { hasComments: true, sort: "comments", updatedAfter: "2020-01-01T00:00:00Z" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.deepEqual(
        withComments.items.map((i) => i.id),
        ["L1"],
      );

      // PM acknowledges discussion
      const ackRes = parseToolJson<{ ok: boolean; ack: { afterEntryId: number } }>(
        (await pmClient.callTool({
          name: "ack_discussion",
          arguments: { itemId: "L1", afterEntryId: commentRes.entry.id, note: "已在口头同步" },
        })) as { content: Array<{ type: string; text?: string }> },
      );
      assert.equal(ackRes.ok, true);
      assert.equal(ackRes.ack.afterEntryId, commentRes.entry.id);

      // MCP Resources: project, item, doc
      const textOf = (entry: { text?: string } | { blob?: string } | undefined) =>
        entry && "text" in entry && typeof entry.text === "string" ? entry.text : "";
      const projectRes = await pmClient.readResource({ uri: "spec-clarify://project" });
      assert.match(textOf(projectRes.contents[0]), /"projectTitle"/);
      const itemRes = await pmClient.readResource({ uri: "spec-clarify://items/L1" });
      assert.match(textOf(itemRes.contents[0]), /"id": "L1"/);
      const docRes = await pmClient.readResource({ uri: "spec-clarify://docs/specs/login.md" });
      assert.match(textOf(docRes.contents[0]), /1 \| # 登录/);

      // MCP Prompts: review-answers, apply-batch, triage-summary
      const prompts = (await pmClient.listPrompts()).prompts.map((p) => p.name);
      assert.ok(prompts.includes("review-answers"));
      assert.ok(prompts.includes("apply-batch"));
      assert.ok(prompts.includes("triage-summary"));
      const promptMsg = await pmClient.getPrompt({
        name: "review-answers",
        arguments: { itemIds: "L1" },
      });
      assert.match(
        String((promptMsg.messages[0]?.content as { text?: string })?.text ?? ""),
        /staleDiff/,
      );
    } finally {
      await pmClient.close();
      await devClient.close();
      await server.close();
      await devServer.close();
    }
  });
});
