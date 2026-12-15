import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { hashPassword } from "../auth.js";
import { loadProjectConfig } from "../project.js";
import { openDatabase } from "../store/database.js";
import { EntryStore } from "../store/entries.js";
import { TokenStore } from "../store/tokens.js";
import { UserStore } from "../store/users.js";
import { createApp } from "./app.js";
import { STYLESHEETS } from "./style.js";

const REVIEW = `# 审核

## 登录

### A1 锁定时长
- 文档：specs/login.md

:3 未写锁定时长。

### A2 会话续期

### A3 退出日志
`;

const ORIGIN = "http://localhost";

async function withSite(
  run: (site: {
    app: ReturnType<typeof createApp>;
    writeReview: (source: string) => Promise<void>;
    writeDocument: (name: string, source: string) => Promise<void>;
    entries: EntryStore;
    users: UserStore;
    tokens: TokenStore;
  }) => Promise<void>,
  appOptions?: {
    devReload?: boolean;
    trustProxy?: boolean;
    trustedOrigins?: string[];
    mcpToken?: string;
    mcpWrite?: boolean;
    documentTitle?: "filename" | "heading";
  },
) {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-"));
  await mkdir(join(dir, "specs"));
  await writeFile(join(dir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n");
  const writeReview = (source: string) => writeFile(join(dir, "review.md"), source);
  await writeReview(REVIEW);
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["specs/*.md"],
      reviews: [{ path: "review.md" }],
      database: "db.sqlite",
      severities: ["高", "低"],
      ...(appOptions?.documentTitle ? { documentTitle: appOptions.documentTitle } : {}),
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  try {
    const users = new UserStore(client);
    const passwordHash = await hashPassword("password-1");
    await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
    await users.create({ username: "dev", displayName: "开发", role: "engineer", passwordHash });
    await users.create({ username: "admin", displayName: "管理员", role: "admin", passwordHash });
    const entries = new EntryStore(client);
    const tokens = new TokenStore(client);
    await run({
      app: createApp({ config, entries, users, tokens, ...appOptions }),
      writeReview,
      writeDocument: (name, source) => writeFile(join(dir, "specs", name), source),
      entries,
      users,
      tokens,
    });
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function signIn(app: ReturnType<typeof createApp>, username: string): Promise<string> {
  const response = await app.request("/login", {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password: "password-1", next: "/" }),
  });
  assert.equal(response.status, 303);
  const cookie = /spec_clarify_session=[^;]+/.exec(response.headers.get("Set-Cookie") ?? "")?.[0];
  assert.ok(cookie);
  return cookie;
}

function post(
  app: ReturnType<typeof createApp>,
  cookie: string,
  path: string,
  form: Record<string, string>,
) {
  return app.request(path, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: ORIGIN,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form),
  });
}

async function formValues(app: ReturnType<typeof createApp>, cookie: string, id: string) {
  const page = await (await app.request(`/items/${id}`, { headers: { Cookie: cookie } })).text();
  return {
    digest: /name="digest" value="([^"]+)"/.exec(page)?.[1] ?? "",
    base: /name="base" value="([^"]+)"/.exec(page)?.[1],
  };
}

test("document links show titles while retaining their path and line targets", async () => {
  await withSite(async ({ app }) => {
    const cookie = await signIn(app, "pm");
    const detail = await (await app.request("/items/A1", { headers: { Cookie: cookie } })).text();
    assert.match(detail, /review\.md&amp;line=5&amp;end=8#hl"[^>]*>\s*review 第 5 行/);
    assert.match(
      detail,
      /specs%2Flogin\.md&amp;line=3&amp;end=3#hl" class="ref" title="login（specs\/login\.md） 第 3 行">:3<\/a>/,
    );
    assert.match(
      detail,
      /class="section-head__doc"\s+href="\/docs\/view\?path=specs%2Flogin\.md"\s+title="specs\/login\.md"\s*>login<\/a\s*>/,
    );
    assert.match(detail, /href="\/docs\/view\?path=specs%2Flogin\.md"\s*>login<\/a\s*>/);
    const docs = await (await app.request("/docs", { headers: { Cookie: cookie } })).text();
    assert.match(
      docs,
      /href="\/docs\/view\?path=review\.md"[\s\S]*?<span class="doc-tile__title">review<\/span>/,
    );
  });

  await withSite(
    async ({ app }) => {
      const cookie = await signIn(app, "pm");
      const detail = await (await app.request("/items/A1", { headers: { Cookie: cookie } })).text();
      assert.match(detail, /review\.md&amp;line=5&amp;end=8#hl"[^>]*>\s*审核 第 5 行/);
      assert.match(
        detail,
        /specs%2Flogin\.md&amp;line=3&amp;end=3#hl" class="ref" title="登录（specs\/login\.md） 第 3 行">:3<\/a>/,
      );
      assert.match(
        detail,
        /class="section-head__doc"\s+href="\/docs\/view\?path=specs%2Flogin\.md"\s+title="specs\/login\.md"\s*>登录<\/a\s*>/,
      );
      const docs = await (await app.request("/docs", { headers: { Cookie: cookie } })).text();
      assert.match(
        docs,
        /href="\/docs\/view\?path=review\.md"[\s\S]*?<span class="doc-tile__title">审核<\/span>/,
      );
    },
    { documentTitle: "heading" },
  );
});

test("duplicate and missing document titles retain paths to distinguish references", async () => {
  await withSite(async ({ app, writeDocument, writeReview }) => {
    await writeDocument("other.md", "# 登录\n\n另一份文档\n");
    await writeDocument("untitled.md", "无标题\n");
    await writeReview(REVIEW.replace(":3 未写锁定时长。", "login.md:3、other.md:3、untitled.md:1"));
    const cookie = await signIn(app, "pm");
    const page = await (await app.request("/items/A1", { headers: { Cookie: cookie } })).text();
    assert.match(page, /class="ref" title="login（specs\/login\.md） 第 3 行">:3<\/a>/);
    assert.match(page, /other:3/);
    assert.match(page, /untitled:1/);
  });

  await withSite(
    async ({ app, writeDocument, writeReview }) => {
      await writeDocument("other.md", "# 登录\n\n另一份文档\n");
      await writeDocument("untitled.md", "无标题\n");
      await writeReview(
        REVIEW.replace(":3 未写锁定时长。", "login.md:3、other.md:3、untitled.md:1"),
      );
      const cookie = await signIn(app, "pm");
      const page = await (await app.request("/items/A1", { headers: { Cookie: cookie } })).text();
      assert.match(page, /class="ref" title="登录（specs\/login\.md） 第 3 行">:3<\/a>/);
      assert.match(page, /登录（specs\/other\.md）:3/);
      assert.match(page, /specs\/untitled\.md:1/);

      // A source doc sharing its H1 title with review.md keeps a clean title without redundant filename suffix.
      await writeReview(REVIEW.replace("# 审核", "# 登录"));
      const sameTitlePage = await (
        await app.request("/items/A2", { headers: { Cookie: cookie } })
      ).text();
      assert.match(sameTitlePage, /class="item-head__source"[^>]*>\s*登录（review\.md） 第 /);
    },
    { documentTitle: "heading" },
  );
});

test("pages require signing in and return to the requested page afterwards", async () => {
  await withSite(async ({ app }) => {
    const response = await app.request("/items/A1?status=open");
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Location"), "/login?next=%2Fitems%2FA1%3Fstatus%3Dopen");

    const wrong = await app.request("/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "pm", password: "nope", next: "//evil.example" }),
    });
    assert.equal(wrong.status, 401);
    assert.doesNotMatch(await wrong.text(), /evil\.example/);
  });
});

test("a form posted from another origin is refused with 403", async () => {
  await withSite(async ({ app }) => {
    const response = await app.request("/login", {
      method: "POST",
      headers: {
        Origin: "http://evil.example",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ username: "pm", password: "password-1", next: "/" }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Set-Cookie"), null);
  });
});

test("clarifying while browsing 未澄清 keeps the filter and pages on to the next open item", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const { digest } = await formValues(app, pm, "A1");
    const submitted = await post(app, pm, "/items/A1/clarifications?status=open", {
      body: "锁定 30 分钟",
      digest,
      base: "0",
    });
    assert.equal(submitted.status, 303);
    const location = submitted.headers.get("Location") ?? "";
    assert.equal(location, "/items/A1?status=open#current-clarification");

    const after = await (
      await app.request(location.replace(/#.*$/, ""), { headers: { Cookie: pm } })
    ).text();
    assert.match(after, /href="\/items\/A2\?status=open"/);
    assert.match(after, /不在筛选内/);
  });
});

test("engineers can ask follow-up questions but cannot clarify", async () => {
  await withSite(async ({ app, entries }) => {
    const dev = await signIn(app, "dev");
    const { digest, base } = await formValues(app, dev, "A1");
    assert.equal(base, undefined, "engineers get no clarification form");

    const denied = await post(app, dev, "/items/A1/clarifications", {
      body: "结论",
      digest,
      base: "0",
    });
    assert.equal(denied.status, 403);
    const asked = await post(app, dev, "/items/A1/comments", { body: "解锁要记日志吗？", digest });
    assert.equal(asked.status, 303);

    const list = await (
      await app.request("/?status=awaiting", { headers: { Cookie: dev } })
    ).text();
    assert.match(list, /href="\/items\/A1\?status=awaiting"/);
    assert.deepEqual(
      (await entries.entriesFor("A1")).map((entry) => [entry.kind, entry.author.displayName]),
      [["comment", "开发"]],
    );
  });
});

test("an unreadable review blocks every page and submission until it is fixed", async () => {
  await withSite(async ({ app, writeReview, entries }) => {
    const pm = await signIn(app, "pm");
    const { digest } = await formValues(app, pm, "A1");
    await writeReview(REVIEW.replace("### A2", "### A1"));

    const page = await app.request("/items/A1", { headers: { Cookie: pm } });
    assert.equal(page.status, 503);
    assert.match(await page.text(), /Duplicate item ID A1/);
    const submitted = await post(app, pm, "/items/A1/clarifications", {
      body: "结论",
      digest,
      base: "0",
    });
    assert.equal(submitted.status, 503);
    assert.equal((await app.request("/export.md", { headers: { Cookie: pm } })).status, 503);
    assert.deepEqual(await entries.entriesFor("A1"), []);

    await writeReview(REVIEW);
    assert.equal((await app.request("/items/A1", { headers: { Cookie: pm } })).status, 200);
  });
});

test("a clarification against an edited item is refused, and removed items keep their record", async () => {
  await withSite(async ({ app, writeReview }) => {
    const pm = await signIn(app, "pm");
    const { digest } = await formValues(app, pm, "A3");
    assert.equal(
      (await post(app, pm, "/items/A3/clarifications", { body: "需要", digest, base: "0" })).status,
      303,
    );

    const before = await formValues(app, pm, "A1");
    await writeReview(REVIEW.replace("未写锁定时长", "未写锁定时长与解锁方式"));
    const stale = await post(app, pm, "/items/A1/clarifications", {
      body: "30 分钟",
      digest: before.digest,
      base: "0",
    });
    assert.equal(stale.status, 409);
    assert.match(await stale.text(), /30 分钟<\/textarea>/);

    await writeReview(REVIEW.replace("### A3 退出日志\n", ""));
    const exported = await (await app.request("/export.md", { headers: { Cookie: pm } })).text();
    assert.match(exported, /## 已从审核文档移除的条目\n\n### A3\n\n- .* 产品 澄清：\n {2}> 需要/);
  });
});

test("pages are sent gzip-compressed to browsers that accept it", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const response = await app.request("/", {
      headers: { Cookie: pm, "Accept-Encoding": "gzip, deflate, br" },
    });
    assert.equal(response.headers.get("Content-Encoding"), "gzip");
    const page = gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8");
    assert.match(page, /A1/);

    const plain = await app.request("/", { headers: { Cookie: pm } });
    assert.equal(plain.headers.get("Content-Encoding"), null);
  });
});

test("an item page shows the referenced source lines with their context", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const page = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    const excerpt = /<section[^>]*id="sources"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
    const lines = [
      ...excerpt.matchAll(/<div\s+class="excerpt__line( is-hit)?[^"]*"[^>]*>([\s\S]*?)<\/div>/g),
    ].map(([, hit, row = ""]) => `${hit ? "*" : " "}${row.replace(/<[^>]+>/g, "").trim()}`);
    assert.ok(lines.includes("*3输错 5 次锁定。"));
    assert.ok(lines.some((line) => line.includes("1登录")));

    const plain = await (await app.request("/items/A2", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(plain, /id="sources"/);
  });
});

test("提交并下一条 records the clarification and moves on to the next item in the filter", async () => {
  await withSite(async ({ app, entries }) => {
    const pm = await signIn(app, "pm");
    const { digest } = await formValues(app, pm, "A1");
    const submitted = await post(app, pm, "/items/A1/clarifications?status=open", {
      body: "锁定 30 分钟",
      digest,
      base: "0",
      after: "next",
    });
    assert.equal(submitted.status, 303);
    const location = submitted.headers.get("Location") ?? "";
    assert.match(location, /^\/items\/A2\?status=open&receipt=/);
    const dev = await signIn(app, "dev");
    const otherSession = await (await app.request(location, { headers: { Cookie: dev } })).text();
    assert.doesNotMatch(otherSession, /澄清已保存/);
    const receipt = await (await app.request(location, { headers: { Cookie: pm } })).text();
    assert.match(receipt, /澄清已保存/);
    assert.match(receipt, /href="\/items\/A1\?status=open#entry-\d+"/);
    const replay = await (await app.request(location, { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(replay, /澄清已保存/);
    const forged = await (
      await app.request("/items/A2?status=open&receipt=fake", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(forged, /澄清已保存/);
    assert.equal((await entries.entriesFor("A1")).length, 1);

    // Submitting A3 while A2 is still open wraps around to A2 with wrap-around notice.
    const last = await formValues(app, pm, "A3");
    const wrapped = await post(app, pm, "/items/A3/clarifications?status=open", {
      body: "需要",
      digest: last.digest,
      base: "0",
      after: "next",
    });
    const wrappedLocation = wrapped.headers.get("Location") ?? "";
    assert.match(wrappedLocation, /^\/items\/A2\?status=open&receipt=/);
    const wrappedPage = await (
      await app.request(wrappedLocation, { headers: { Cookie: pm } })
    ).text();
    assert.match(wrappedPage, /已回到队列开头继续处理/);
    assert.match(wrappedPage, /查看上一条/);

    // Now clarify the last remaining open item A2 -> stays on A2 with queue-exhausted notice.
    const finalForm = await formValues(app, pm, "A2");
    const atEnd = await post(app, pm, "/items/A2/clarifications?status=open", {
      body: "7 天自动续期",
      digest: finalForm.digest,
      base: "0",
      after: "next",
    });
    const endLocation = atEnd.headers.get("Location") ?? "";
    assert.match(endLocation, /^\/items\/A2\?status=open&receipt=/);
    const endPage = await (await app.request(endLocation, { headers: { Cookie: pm } })).text();
    assert.match(endPage, /当前筛选已无后续条目/);
    assert.match(endPage, /查看记录/);
    assert.doesNotMatch(endPage, /查看上一条/);
  });
});

test("product queue is a deduplicated pending union ordered by configured severity", async () => {
  await withSite(async ({ app, writeReview }) => {
    const review = REVIEW.replace("### A1 锁定时长", "### A1 锁定时长\n- 严重度：低").replace(
      "### A2 会话续期",
      "### A2 会话续期\n- 严重度：高",
    );
    await writeReview(review);
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");
    const a1 = await formValues(app, pm, "A1");
    const a3 = await formValues(app, pm, "A3");
    await post(app, pm, "/items/A1/clarifications", {
      body: "已解决",
      digest: a1.digest,
      base: "0",
    });
    await post(app, pm, "/items/A3/clarifications", {
      body: "旧结论",
      digest: a3.digest,
      base: "0",
    });
    await post(app, dev, "/items/A1/comments", { body: "仍有疑问", digest: a1.digest });
    await writeReview(review.replace("### A3 退出日志", "### A3 退出日志变更"));

    const list = await (await app.request("/", { headers: { Cookie: pm } })).text();
    const ids = [
      ...list.matchAll(/class="item-link"\s+href="\/items\/(A\d)\?status=pending"/g),
    ].map((match) => match[1]);
    assert.deepEqual(ids, ["A2", "A1", "A3"]);
    assert.match(list, /href="\/\?status=all"/);
    assert.match(list, /name="status" value="pending"/);
    const all = await (await app.request("/?status=all", { headers: { Cookie: pm } })).text();
    assert.deepEqual(
      [...all.matchAll(/class="item-link"\s+href="\/items\/(A\d)\?status=all"/g)].map((m) => m[1]),
      ["A1", "A2", "A3"],
    );
    const page = await (
      await app.request("/items/A2?status=pending", { headers: { Cookie: pm } })
    ).text();
    assert.match(page, /href="\/items\/A1\?status=pending"/);
    const values = await formValues(app, pm, "A2");
    const submitted = await post(app, pm, "/items/A2/clarifications?status=pending", {
      body: "续期结论",
      digest: values.digest,
      base: "0",
      after: "next",
    });
    assert.match(submitted.headers.get("Location") ?? "", /^\/items\/A1\?status=pending&receipt=/);

    const pmStale = await (await app.request("/items/A3", { headers: { Cookie: pm } })).text();
    assert.match(pmStale, /载入上一版正文/);
    const devStale = await (await app.request("/items/A3", { headers: { Cookie: dev } })).text();
    assert.match(devStale, /待产品或管理员复核确认/);
    assert.doesNotMatch(devStale, /重新提交|载入上一版正文/);
  });
});

test("detail forms follow roles and conflicts reopen the update with its draft", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");
    const initial = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "第一版",
      digest: initial.digest,
      base: "0",
    });
    const product = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      product,
      /<ui-collapsible[^>]*id="clarify"[^>]*>[\s\S]*?<button[^>]*aria-expanded="false"[^>]*>\s*更新澄清/,
    );
    assert.match(
      product,
      /<ui-collapsible[^>]*id="comment"[^>]*class="discussion-group__composer[^"]*"[^>]*default-open[^>]*>[\s\S]*?<button[^>]*aria-expanded="true"[^>]*>\s*整体评论[\s\S]*?<ui-collapsible-panel keep-mounted>/,
    );
    const engineer = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    assert.match(
      engineer,
      /<ui-collapsible[^>]*id="comment"[^>]*class="discussion-group__composer[^"]*"[^>]*default-open[^>]*>[\s\S]*?<button[^>]*aria-expanded="true"[^>]*>\s*整体评论[\s\S]*?<ui-collapsible-panel keep-mounted>/,
    );
    assert.match(engineer, /href="#comment-body"[^>]*>跳至评论输入框/);
    const conflict = await post(app, pm, "/items/A1/clarifications", {
      body: "我的草稿",
      digest: initial.digest,
      base: "0",
    });
    assert.equal(conflict.status, 409);
    const page = await conflict.text();
    assert.match(
      page,
      /<ui-collapsible[^>]*id="clarify"[^>]*default-open[^>]*>[\s\S]*?<button[^>]*aria-expanded="true"[^>]*>\s*更新澄清/,
    );
    assert.match(page, /我的草稿<\/textarea>/);
    assert.match(page, /第一版/);
  });
});

test("docs list, diff viewer, excerpt diff shortcuts, and entry body ref links work under strict CSP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-rev-"));
  await mkdir(join(dir, "specs/v1"), { recursive: true });
  await mkdir(join(dir, "specs/v2"), { recursive: true });
  await writeFile(join(dir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n第 4 行\n");
  await writeFile(join(dir, "specs/area.md"), "# 区域\n\n未改变。\n");
  await writeFile(
    join(dir, "specs/v1/login.md"),
    "# 登录\n\n输错 3 次锁定。\n第 4 行\n新增第 5 行\n",
  );
  await writeFile(
    join(dir, "specs/v2/login.md"),
    "# 登录\n\n输错 3 次锁定 15 分钟。\n第 4 行\n新增第 5 行\n",
  );
  await writeFile(join(dir, "review.md"), REVIEW);
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["specs/**/*.md"],
      revisions: [
        { id: "v1", label: "V1", dir: "specs/v1" },
        { id: "v2", label: "V2", dir: "specs/v2" },
      ],
      reviews: [{ path: "review.md" }],
      database: "db.sqlite",
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  try {
    const users = new UserStore(client);
    const passwordHash = await hashPassword("password-1");
    await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
    const app = createApp({ config, entries: new EntryStore(client), users });
    const pm = await signIn(app, "pm");

    // /docs aggregates logical documents and shows diff stats chips
    const docsRes = await app.request("/docs", { headers: { Cookie: pm } });
    assert.equal(docsRes.status, 200);
    const docsHtml = await docsRes.text();
    assert.match(docsHtml, /V1 · \+2 \/ -1/);
    assert.match(docsHtml, /V2 · \+1 \/ -1/);
    assert.equal(docsHtml.match(/specs\/login\.md/g)?.length, 1);
    assert.doesNotMatch(docsHtml, /specs\/v1\/login\.md/);

    // /docs/view diff mode for V1 and V2 (V2 diffs against V1)
    const v1DiffRes = await app.request("/docs/view?path=specs/login.md&rev=v1&mode=diff", {
      headers: { Cookie: pm },
    });
    assert.equal(v1DiffRes.status, 200);
    assert.match(v1DiffRes.headers.get("Content-Security-Policy") ?? "", /script-src 'self'/);
    const v1DiffHtml = await v1DiffRes.text();
    assert.match(v1DiffHtml, /<del>5<\/del>/);
    assert.match(v1DiffHtml, /<ins>3<\/ins>/);

    const v2DiffHtml = await (
      await app.request("/docs/view?path=specs/login.md&rev=v2&mode=diff", {
        headers: { Cookie: pm },
      })
    ).text();
    assert.match(v2DiffHtml, /版本对比：V1 → V2/);
    assert.match(v2DiffHtml, /<ins> 15 分钟<\/ins>/);

    // Unchanged document in V1 shows notice
    const areaV1Html = await (
      await app.request("/docs/view?path=specs/area.md&rev=v1", { headers: { Cookie: pm } })
    ).text();
    assert.match(areaV1Html, /V1 未修改此文档（当前显示基线内容）/);

    // Unknown revision returns 404
    const missingRev = await app.request("/docs/view?path=specs/login.md&rev=v99", {
      headers: { Cookie: pm },
    });
    assert.equal(missingRev.status, 404);

    // Item page: excerpt header links to V1 diff, and clarification body links doc refs without raw HTML
    const { digest } = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "请参见 @/specs/v1/login.md 与 login.md:3 <script>x</script>",
      digest,
      base: "0",
    });
    const itemHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      itemHtml,
      /href="\/docs\/view\?path=specs%2Flogin\.md&amp;rev=v1&amp;mode=diff"[^>]*>V1 变更对比<\/a\s*>/,
    );
    assert.match(
      itemHtml,
      /href="\/docs\/view\?path=specs%2Flogin\.md&amp;rev=v1" class="ref" title="specs\/v1\/login\.md">login（V1）<\/a>/,
    );
    assert.match(
      itemHtml,
      /href="\/docs\/view\?path=specs%2Flogin\.md&amp;line=3&amp;end=3#hl" class="ref" title="login（specs\/login\.md） 第 3 行">:3<\/a>/,
    );
    assert.doesNotMatch(itemHtml, /<script>x<\/script>/);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("default view omits filter-reset chrome, empty pending queue links to all, and comments auto-open history", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    const pmHome = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(pmHome, /清除筛选/);
    assert.match(pmHome, /<title>待澄清项 · /);
    assert.match(pmHome, /class="top-nav__link"[^>]*>待澄清项<\/a\s*>/);
    const devHome = await (await app.request("/", { headers: { Cookie: dev } })).text();
    assert.doesNotMatch(devHome, /清除筛选/);

    const defaultDetail = await (
      await app.request("/items/A1?status=pending", { headers: { Cookie: pm } })
    ).text();
    assert.match(defaultDetail, /class="breadcrumbs__link"[^>]*>待澄清项<\/a>/);

    const allList = await (await app.request("/?status=all", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(allList, /清除筛选/);
    const allDetail = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: pm } })
    ).text();
    assert.match(allDetail, /class="breadcrumbs__link"[^>]*>待澄清项<\/a>/);

    const filteredList = await (
      await app.request("/?status=open", { headers: { Cookie: pm } })
    ).text();
    assert.match(filteredList, /清除筛选/);
    const filteredDetail = await (
      await app.request("/items/A1?status=open", { headers: { Cookie: pm } })
    ).text();
    assert.match(filteredDetail, /class="breadcrumbs__link"[^>]*>待澄清项<\/a>/);
    // One clarification without comments keeps 处理记录 collapsed; adding a comment opens it.
    const a1 = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "15 分钟",
      digest: a1.digest,
      base: "0",
    });
    const clarified = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      clarified,
      /<ui-collapsible[^>]*class="discussion-group__history"[^>]*>[\s\S]*?<button[^>]*aria-expanded="false"[^>]*>\s*处理记录（1）/,
    );
    assert.doesNotMatch(clarified, /<ui-collapsible[^>]*default-open[^>]*>[\s\S]*?处理记录（1）/);

    await post(app, dev, "/items/A1/comments", { body: "需记日志吗？", digest: a1.digest });
    const commented = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      commented,
      /<ui-collapsible[^>]*default-open[^>]*>[\s\S]*?<button[^>]*aria-expanded="true"[^>]*>\s*处理记录（2）/,
    );

    // Reply to A1 and clarify A2/A3 so product's pending queue becomes empty.
    const a1Updated = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "15 分钟，记日志",
      digest: a1Updated.digest,
      base: a1Updated.base ?? "0",
    });
    for (const id of ["A2", "A3"]) {
      const values = await formValues(app, pm, id);
      await post(app, pm, `/items/${id}/clarifications`, {
        body: "已明确",
        digest: values.digest,
        base: values.base ?? "0",
      });
    }
    const emptyPending = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.match(emptyPending, /data-zero-inbox/);
    assert.match(emptyPending, /当前所有审核条目均已澄清/);
    assert.match(emptyPending, /href="\/\?status=all"[^>]*>查看全部/);
  });
});

test("shell brand mark, login heading hierarchy, and item-head index eyebrow order render cleanly", async () => {
  await withSite(async ({ app }) => {
    const loginHtml = await (await app.request("/login")).text();
    assert.match(loginHtml, /<span class="brand__mark"[^>]*>SC<\/span>/);
    assert.doesNotMatch(loginHtml, /<header class="app-header">/);
    assert.match(
      loginHtml,
      /<div class="login-head">\s*<p class="login-head__kicker mono">SPEC-CLARIFY \/ WORKSPACE<\/p>\s*<h1>登录<\/h1>\s*<\/div>/,
    );

    const pm = await signIn(app, "pm");
    const detail = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      detail,
      /<header class="item-head">\s*<div class="item-head__meta">[\s\S]*?<span class="tag tag--id">A1<\/span>[\s\S]*?<\/div>\s*<h1>锁定时长<\/h1>/,
    );
    const headMeta = /<div class="item-head__meta">([\s\S]*?)<\/div>/.exec(detail)?.[1] ?? "";
    assert.doesNotMatch(headMeta, /审核 · 登录/);
  });
});

test("list keeps stable columns across status tabs, shows pending context, and paginates 100+ items", async () => {
  await withSite(async ({ app, writeReview }) => {
    const lines = ["# 审核", "", "## 批量组"];
    for (let i = 1; i <= 125; i++) {
      lines.push(`### B${String(i).padStart(3, "0")} 条目 ${i}`);
    }
    await writeReview(`${lines.join("\n")}\n`);
    const pm = await signIn(app, "pm");

    // Master-Detail renders top group rail above triage-panes, queue list, and default first item in detail stage
    const page1 = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.match(page1, /<nav id="group-rail" class="group-rail group-nav"[^>]*>/);
    assert.match(
      page1,
      /<div class="triage-panes">[\s\S]*id="master-queue"[\s\S]*id="detail-stage"/,
    );
    assert.doesNotMatch(page1, /<nav id="group-rail"[^>]*>[\s\S]*class="group-nav__section"/);
    assert.match(page1, /id="master-queue"/);
    assert.match(page1, /id="detail-stage"/);
    assert.match(page1, /class="queue-list"/);
    assert.match(page1, /data-item-row[^>]*data-item-id="B001"/);
    assert.match(page1, /class="detail-sheet" data-item-id="B001"/);
    assert.match(
      page1,
      /class="group-nav__link"[^>]*title="[^"]*待处理 125 · 已澄清 0\/125"[^>]*>[\s\S]*?class="group-nav__badge"[^>]*>\s*125<\/span\s*>/,
    );
    assert.match(page1, /第 1–50 条，共 125 条/);
    assert.match(page1, /href="\/items\/B001\?status=pending"/);
    assert.doesNotMatch(page1, /href="\/items\/B051\?status=pending"/);
    assert.match(page1, /accesskey="q"/);
    assert.match(page1, /accesskey="n"/);
    assert.match(
      page1,
      /class="rail-export"[\s\S]*?title="[^"]*不受筛选条件影响[^"]*"[\s\S]*?href="\/export\.md"[\s\S]*?href="\/export\.json"[\s\S]*?href="\/export\.csv"/,
    );

    // Switching to page 2 carries page=2 to detail links and breadcrumb return links
    const page2 = await (
      await app.request("/?status=all&page=2", { headers: { Cookie: pm } })
    ).text();
    assert.match(page2, /第 51–100 条，共 125 条/);
    assert.match(page2, /href="\/items\/B051\?status=all&amp;page=2"/);
    assert.doesNotMatch(page2, /href="\/items\/B001\?status=all/);
    // Filter links (status tabs & group nav) reset back to page 1 (omit page=2)
    assert.match(page2, /href="\/\?status=open"/);
    assert.doesNotMatch(page2, /href="\/\?status=open&amp;page=2"/);

    // Detail breadcrumbs preserve page=2 back to the list
    const detailFromPage2 = await (
      await app.request("/items/B051?status=all&page=2", { headers: { Cookie: pm } })
    ).text();
    assert.match(detailFromPage2, /href="\/\?status=all&amp;page=2"/);
    assert.match(detailFromPage2, /accesskey="p"/);
    assert.match(detailFromPage2, /accesskey="n"/);
    assert.match(detailFromPage2, /accesskey="s"/);

    // Boundary page numbers: invalid/zero falls back to 1 keeping other filters; overflow clamps to last page
    const invalidPage = await (
      await app.request("/?status=all&page=abc", { headers: { Cookie: pm } })
    ).text();
    assert.match(invalidPage, /第 1–50 条，共 125 条/);
    assert.match(invalidPage, /href="\/items\/B001\?status=all"/);

    const zeroPage = await (
      await app.request("/?status=all&page=0", { headers: { Cookie: pm } })
    ).text();
    assert.match(zeroPage, /第 1–50 条，共 125 条/);

    const overflowPage = await (
      await app.request("/?status=all&page=999", { headers: { Cookie: pm } })
    ).text();
    assert.match(overflowPage, /第 101–125 条，共 125 条/);
    assert.match(overflowPage, /href="\/items\/B125\?status=all&amp;page=3"/);
  });
});

test("detail scaffolding supports permanent initial panel, prefill=1, 409 latest summary, role chips, and deduplicated single history", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // Initial clarification panel is a permanent <section> (no collapsible), with Markdown hint & mobile jump links
    const initialPage = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      initialPage,
      /<section id="clarify" class="[^"]*detail-block--clarify">\s*<h2 class="section-title">提交澄清<\/h2>/,
    );
    assert.match(initialPage, /支持\s+Markdown\s+与\s+<code>文件:行号<\/code>/);
    assert.match(initialPage, /class="mobile-jump"[\s\S]*href="#clarify"[\s\S]*href="#comment"/);
    assert.match(initialPage, /class="skip-link" href="#clarify-body"/);
    assert.match(initialPage, /id="clarify-body"[\s\S]*accesskey="c"/);

    const a1 = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "已定稿：输错 5 次锁定 15 分钟。",
      digest: a1.digest,
      base: "0",
    });

    // After 1 clarification: conclusion & history carry role tag; default textarea stays empty; single history avoids repeating full prose
    const clarified = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      clarified,
      /class="conclusion__meta"[\s\S]*?tag--role"[^>]*>\s*产品\s*<\/span\s*>/,
    );
    assert.match(clarified, /class="entry__meta"[\s\S]*?tag--role"[^>]*>\s*产品\s*<\/span\s*>/);
    assert.match(
      clarified,
      /当前生效澄清（见「<a\s+href="#current-clarification"\s*>当前澄清<\/a\s*>」）/,
    );
    assert.match(
      clarified,
      /class="mobile-jump"[\s\S]*href="#current-clarification"[\s\S]*href="#comment"/,
    );
    assert.doesNotMatch(clarified, /已定稿：输错 5 次锁定 15 分钟。<\/textarea>/);
    assert.match(
      clarified,
      /href="\/items\/A1\?status=pending&amp;prefill=1#clarify"[^>]*>载入上一版正文/,
    );

    // ?prefill=1 opens update collapsible and loads previous clarification body
    const prefilled = await (
      await app.request("/items/A1?status=pending&prefill=1", { headers: { Cookie: pm } })
    ).text();
    assert.match(prefilled, /<ui-collapsible[^>]*id="clarify"[^>]*default-open[^>]*>/);
    assert.match(prefilled, />\s*已定稿：输错 5 次锁定 15 分钟。<\/textarea>/);

    // 409 conflict includes latest clarification excerpt inside the danger alert and preserves draft
    const conflict = await post(app, pm, "/items/A1/clarifications", {
      body: "我的并发草稿",
      digest: a1.digest,
      base: "0",
    });
    assert.equal(conflict.status, 409);
    const conflictHtml = await conflict.text();
    assert.match(conflictHtml, /class="conflict-latest__label">\s*最新结论 #\d+ ·\s+产品（产品）/);
    assert.match(conflictHtml, /data-conflict-copy="append"/);
    assert.match(conflictHtml, /class="conflict-merge__draft">我的并发草稿<\/pre>/);
    assert.match(
      conflictHtml,
      /class="prose conflict-latest__body">[\s\S]*已定稿：输错 5 次锁定 15 分钟。/,
    );
    assert.match(conflictHtml, /我的并发草稿<\/textarea>/);

    // Engineer comment adds role tag, opens #clarify for awaitingReply, preserves deduplication, and marks group progress
    await post(app, dev, "/items/A1/comments", { body: "需发短信通知吗？", digest: a1.digest });
    const withComment = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(withComment, /class="entry__meta"[\s\S]*?tag--role"[^>]*>\s*工程\s*<\/span\s*>/);
    assert.match(withComment, /<ui-collapsible[^>]*id="clarify"[^>]*default-open[^>]*>/);
    assert.match(withComment, /class="mobile-jump"[\s\S]*href="#clarify"[^>]*>更新澄清/);
    assert.match(
      withComment,
      /当前生效澄清（见「<a\s+href="#current-clarification"\s*>当前澄清<\/a\s*>」）/,
    );

    const listAwaiting = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(listAwaiting, /id="top-progress"/);
    assert.match(listAwaiting, /class="queue-flag queue-flag--awaiting"/);
    assert.match(
      listAwaiting,
      /class="group-nav__link"[^>]*title="[^"]*待处理 3[^"]*"[^>]*>[\s\S]*?class="group-nav__badge"[^>]*>\s*3<\/span\s*>/,
    );

    // Once all items in the group are clarified and only an awaiting-reply item remains, show accent badge
    for (const id of ["A2", "A3"]) {
      const values = await formValues(app, pm, id);
      await post(app, pm, `/items/${id}/clarifications`, {
        body: "已明确",
        digest: values.digest,
        base: values.base ?? "0",
      });
    }
    const listOnlyAwaiting = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.match(
      listOnlyAwaiting,
      /class="group-nav__link"[^>]*title="[^"]*待回复 1[^"]*"[^>]*>[\s\S]*?group-nav__badge--accent"[^>]*>[\s\S]*?1<\/span\s*>/,
    );
  });
});

test("clarified items can be marked applied and reopened in Web UI with optimistic concurrency", async () => {
  await withSite(async ({ app, writeReview }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");
    const initial = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "锁定 15 分钟",
      digest: initial.digest,
      base: "0",
    });

    const devPage = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    const clarificationId = /name="clarificationId"\s+value="(\d+)"/.exec(devPage)?.[1] ?? "0";
    assert.notEqual(clarificationId, "0");

    const applied = await post(app, dev, "/items/A1/resolutions", {
      clarificationId,
      action: "applied",
      note: "已修改 login.md",
    });
    assert.equal(applied.status, 303);

    const detail = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    assert.match(detail, /已落地/);
    assert.match(detail, /已落地：开发/);
    assert.match(detail, /已修改 login\.md/);
    assert.match(detail, /取消已落地/);

    const listAll = await (await app.request("/?status=all", { headers: { Cookie: dev } })).text();
    assert.match(listAll, /已落地/);

    // Product submits a newer clarification -> applied badge clears and old clarificationId is rejected with 409
    await post(app, pm, "/items/A1/clarifications", {
      body: "改为锁定 30 分钟",
      digest: initial.digest,
      base: clarificationId,
    });
    const staleAck = await post(app, dev, "/items/A1/resolutions", {
      clarificationId,
      action: "applied",
      note: "旧结论",
    });
    assert.equal(staleAck.status, 409);
    const conflictPage = await staleAck.text();
    assert.match(conflictPage, /<ui-collapsible[^>]*class="resolution-box"[^>]*default-open/);
    assert.match(conflictPage, /更新澄清/);
    assert.match(conflictPage, /改为锁定 30 分钟/);

    // When the review item itself changes on disk (status becomes stale), resolution POST is rejected with 409
    const updatedDevPage = await (
      await app.request("/items/A1", { headers: { Cookie: dev } })
    ).text();
    const secondClarificationId =
      /name="clarificationId"\s+value="(\d+)"/.exec(updatedDevPage)?.[1] ?? "0";
    await writeReview(
      "# 审核\n\n## 登录\n\n### A1 锁定时长与管理员解锁未定义\n- 文档：specs/login.md\n\n:3 未写锁定时长。\n",
    );
    const staleItemRes = await post(app, dev, "/items/A1/resolutions", {
      clarificationId: secondClarificationId,
      action: "applied",
      note: "尝试在需复核状态下落地",
    });
    assert.equal(staleItemRes.status, 409);
    assert.match(await staleItemRes.text(), /需复核/);
  });
});

test("doc view groups sidebar by source/review and renders TOC for multi-heading documents", async () => {
  await withSite(async ({ app, writeDocument }) => {
    await writeDocument("login.md", "# 登录\n\n## 认证\n\n内容\n\n### 锁定\n\n详情\n");
    const pm = await signIn(app, "pm");
    const view = await (
      await app.request("/docs/view?path=specs%2Flogin.md", { headers: { Cookie: pm } })
    ).text();
    assert.match(view, /<div class="group-nav__section">源文档<\/div>/);
    assert.match(view, /<div class="group-nav__section">审核文档<\/div>/);
    assert.match(view, /docs-layout--with-toc/);
    assert.match(view, /<aside class="doc-toc" aria-label="本页目录">/);
    assert.match(view, /href="#sec-3">认证<\/a>/);
    assert.match(view, /href="#sec-7">锁定<\/a>/);
  });
});

test("serves configured assets with auth, safe CSP/disposition headers, docs listing and inline rendering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-assets-"));
  await mkdir(join(dir, "specs/reports"), { recursive: true });
  await writeFile(
    join(dir, "specs/reports/report.md"),
    [
      "# 月度汇总报表",
      "",
      "转写自 `specs/reports/月度汇总报表.pdf`。",
      "",
      "附图 1（原图见 `specs/reports/image 1.png`）",
    ].join("\n"),
  );
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pdfBytes = Buffer.from("%PDF-1.4\n%fake\n");
  await writeFile(join(dir, "specs/reports/image 1.png"), pngBytes);
  await writeFile(join(dir, "specs/reports/月度汇总报表.pdf"), pdfBytes);
  await writeFile(
    join(dir, "specs/reports/diagram.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  await writeFile(join(dir, "specs/reports/data.xlsx"), Buffer.from("PK\x03\x04"));
  await writeFile(
    join(dir, "review.md"),
    [
      "# 审核",
      "",
      "## 报表",
      "",
      "### C1 流程图核对",
      "- 文档：specs/reports/report.md",
      "",
      "请核对 `specs/reports/image 1.png` 与 `specs/reports/月度汇总报表.pdf`。",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["specs/**/*.md"],
      assets: ["specs/**/*"],
      reviews: [{ path: "review.md" }],
      database: "db.sqlite",
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  try {
    const users = new UserStore(client);
    const passwordHash = await hashPassword("password-1");
    await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
    const app = createApp({ config, entries: new EntryStore(client), users });

    // Unauthenticated asset request redirects to login
    const unauth = await app.request("/docs/asset?path=specs%2Freports%2Fimage%201.png");
    assert.equal(unauth.status, 303);
    assert.match(unauth.headers.get("Location") ?? "", /^\/login\?next=/);

    const cookie = await signIn(app, "pm");

    // Unlisted or traversal paths return 404
    const missing = await app.request("/docs/asset?path=spec-clarify.config.json", {
      headers: { Cookie: cookie },
    });
    assert.equal(missing.status, 404);
    const traversal = await app.request("/docs/asset?path=../secret.txt", {
      headers: { Cookie: cookie },
    });
    assert.equal(traversal.status, 404);

    // Inline PNG with ETag conditional caching (304 on match, 200 after modification)
    const pngRes = await app.request("/docs/asset?path=specs%2Freports%2Fimage%201.png", {
      headers: { Cookie: cookie },
    });
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get("Content-Type"), "image/png");
    assert.match(pngRes.headers.get("Content-Disposition") ?? "", /^inline;/);
    assert.equal(pngRes.headers.get("Cache-Control"), "private, no-cache");
    const pngEtag = pngRes.headers.get("ETag");
    assert.ok(pngEtag && pngEtag.startsWith('W/"'));
    assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), pngBytes);

    const pngNotModified = await app.request("/docs/asset?path=specs%2Freports%2Fimage%201.png", {
      headers: { Cookie: cookie, "If-None-Match": pngEtag },
    });
    assert.equal(pngNotModified.status, 304);
    assert.equal(pngNotModified.headers.get("ETag"), pngEtag);
    assert.equal(pngNotModified.headers.get("Cache-Control"), "private, no-cache");

    const updatedPng = Buffer.concat([pngBytes, Buffer.from([0x99])]);
    await writeFile(join(dir, "specs/reports/image 1.png"), updatedPng);
    const pngModified = await app.request("/docs/asset?path=specs%2Freports%2Fimage%201.png", {
      headers: { Cookie: cookie, "If-None-Match": pngEtag },
    });
    assert.equal(pngModified.status, 200);
    assert.notEqual(pngModified.headers.get("ETag"), pngEtag);
    assert.deepEqual(Buffer.from(await pngModified.arrayBuffer()), updatedPng);

    // Inline PDF with Chinese filename
    const pdfRes = await app.request(
      `/docs/asset?path=${encodeURIComponent("specs/reports/月度汇总报表.pdf")}`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get("Content-Type"), "application/pdf");
    assert.match(pdfRes.headers.get("Content-Disposition") ?? "", /^inline;.*filename\*=UTF-8''/);
    assert.match(pdfRes.headers.get("Content-Security-Policy") ?? "", /script-src 'none'/);
    assert.deepEqual(Buffer.from(await pdfRes.arrayBuffer()), pdfBytes);

    // Forced download override for PDF
    const pdfDownload = await app.request(
      `/docs/asset?path=${encodeURIComponent("specs/reports/月度汇总报表.pdf")}&download=1`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(pdfDownload.status, 200);
    assert.match(pdfDownload.headers.get("Content-Disposition") ?? "", /^attachment;/);
    assert.equal(pdfDownload.headers.get("Content-Security-Policy"), "sandbox");

    // SVG must be sandboxed
    const svgRes = await app.request("/docs/asset?path=specs%2Freports%2Fdiagram.svg", {
      headers: { Cookie: cookie },
    });
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get("Content-Type"), "image/svg+xml");
    assert.equal(svgRes.headers.get("Content-Security-Policy"), "sandbox");

    // Non-browser-inline XLSX forces attachment
    const xlsxRes = await app.request("/docs/asset?path=specs%2Freports%2Fdata.xlsx", {
      headers: { Cookie: cookie },
    });
    assert.equal(xlsxRes.status, 200);
    assert.match(xlsxRes.headers.get("Content-Disposition") ?? "", /^attachment;/);
    assert.equal(xlsxRes.headers.get("Content-Security-Policy"), "sandbox");

    // /docs lists assets with open/download actions
    const docsPage = await (await app.request("/docs", { headers: { Cookie: cookie } })).text();
    assert.match(docsPage, /文件资源（4）/);
    assert.match(docsPage, /asset-tile__thumb/);
    assert.match(docsPage, /月度汇总报表\.pdf/);
    assert.match(docsPage, />打开<\/a\s*>/);
    assert.match(docsPage, />下载<\/a\s*>/);

    // /docs/view renders inline image preview and PDF open link
    const docView = await (
      await app.request("/docs/view?path=specs%2Freports%2Freport.md", {
        headers: { Cookie: cookie },
      })
    ).text();
    assert.match(docView, /class="asset-preview"/);
    assert.match(docView, /src="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png"/);
    assert.match(docView, /月度汇总报表\.pdf<\/code><span class="asset-ref__badge">打开/);

    // /items/C1 also renders inline image preview and PDF open link in review body
    const itemView = await (await app.request("/items/C1", { headers: { Cookie: cookie } })).text();
    assert.match(itemView, /class="asset-preview"/);
    assert.match(itemView, /src="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png"/);
    assert.match(itemView, /月度汇总报表\.pdf<\/code><span class="asset-ref__badge">打开/);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("renders and serves document-referenced local images via runtime fallback when assets config is omitted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-fallback-assets-"));
  await mkdir(join(dir, "docs/小包客户预报及余额监控/图片和附件"), { recursive: true });
  const png1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
  const png2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02]);
  await writeFile(join(dir, "docs/小包客户预报及余额监控/图片和附件/001.png"), png1);
  await writeFile(join(dir, "docs/小包客户预报及余额监控/图片和附件/002.png"), png2);
  await writeFile(
    join(dir, "docs/小包客户预报及余额监控/spec.md"),
    [
      "# 小包客户预报及余额监控",
      "",
      "| 功能点 | 功能说明 |",
      "| --- | --- |",
      "| 客户标识 | ![image.png](图片和附件/001.png) ![win](图片和附件\\002.png?v=1) |",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "docs/review.md"),
    "# 审核\n\n## 客户\n\n### C1 字段确认\n- 文档：spec.md\n\n见 :5。\n",
  );
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["docs/**/*.md"],
      reviews: [{ path: "docs/review.md" }],
      database: "db.sqlite",
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  try {
    const users = new UserStore(client);
    const passwordHash = await hashPassword("password-1");
    await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
    const app = createApp({ config, entries: new EntryStore(client), users });

    const path1 = "docs/小包客户预报及余额监控/图片和附件/001.png";
    const path2 = "docs/小包客户预报及余额监控/图片和附件/002.png";
    const unauth = await app.request(`/docs/asset?path=${encodeURIComponent(path1)}`);
    assert.equal(unauth.status, 303);

    const cookie = await signIn(app, "pm");
    const docView = await (
      await app.request(
        `/docs/view?path=${encodeURIComponent("docs/小包客户预报及余额监控/spec.md")}`,
        { headers: { Cookie: cookie } },
      )
    ).text();
    assert.ok(docView.includes(`src="/docs/asset?path=${encodeURIComponent(path1)}"`));
    assert.ok(docView.includes(`src="/docs/asset?path=${encodeURIComponent(path2)}"`));

    const res1 = await app.request(`/docs/asset?path=${encodeURIComponent(path1)}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(res1.status, 200);
    assert.deepEqual(Buffer.from(await res1.arrayBuffer()), png1);

    const res2 = await app.request(`/docs/asset?path=${encodeURIComponent(path2)}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(res2.status, 200);
    assert.deepEqual(Buffer.from(await res2.arrayBuffer()), png2);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("serves hashed ui-sdk stylesheets and client bundle with immutable caching and normalizes severity=__all__", async () => {
  await withSite(async ({ app }) => {
    const loginHtml = await (await app.request("/login")).text();
    const cssHrefs = [...loginHtml.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(
      (m) => m[1]!,
    );
    const jsHref = /<script type="module" src="([^"]+)"/.exec(loginHtml)?.[1];
    assert.equal(cssHrefs.length, 3);
    assert.match(cssHrefs[0]!, /^\/assets\/fonts\.[a-f0-9]+\.css$/);
    assert.match(cssHrefs[1]!, /^\/assets\/ui-sdk\.[a-f0-9]+\.css$/);
    assert.match(cssHrefs[2]!, /^\/assets\/site\.[a-f0-9]+\.css$/);
    assert.match(jsHref ?? "", /^\/assets\/ui\.[a-f0-9]+\.js$/);

    for (const href of cssHrefs) {
      const res = await app.request(href);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("Content-Type") ?? "", /^text\/css/);
      assert.match(res.headers.get("Cache-Control") ?? "", /immutable/);
    }
    const jsRes = await app.request(jsHref!);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get("Content-Type") ?? "", /^text\/javascript/);
    assert.match(jsRes.headers.get("Cache-Control") ?? "", /immutable/);
    assert.ok((await jsRes.text()).length > 1000);

    const pm = await signIn(app, "pm");
    const allSeverity = await (
      await app.request("/?status=pending&severity=__all__", { headers: { Cookie: pm } })
    ).text();
    assert.match(allSeverity, /href="\/items\/A1\?status=pending"/);
    assert.doesNotMatch(allSeverity, /severity=__all__/);
  });
});

test("inline line comments anchor to source excerpt lines, validate line bounds, and render inline threads", async () => {
  await withSite(async ({ app }) => {
    const dev = await signIn(app, "dev");
    const values = await formValues(app, dev, "A1");

    // Out-of-range anchor line is rejected with 422
    const invalid = await post(app, dev, "/items/A1/comments", {
      body: "越界行号测试",
      digest: values.digest,
      anchorPath: "specs/login.md",
      anchorLine: "999",
    });
    assert.equal(invalid.status, 422);
    assert.match(await invalid.text(), /所选行号无效或超出文档范围/);

    // Valid inline comment on specs/login.md:3 succeeds and renders an inline thread directly inside #sources
    const created = await post(app, dev, "/items/A1/comments", {
      body: "这里是否需要区分 IP 与账号维度？",
      digest: values.digest,
      anchorPath: "specs/login.md",
      anchorLine: "3",
    });
    assert.equal(created.status, 303);

    const html = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    assert.match(html, /data-inline-thread="specs\/login\.md:3"/);
    assert.match(html, /行内讨论 · 第 3 行/);
    assert.match(html, /这里是否需要区分 IP 与账号维度？/);
    assert.match(html, /data-inline-comment-trigger/);
    assert.match(html, /待回复/);
    // Inline-rendered comments are excluded from bottom 处理记录, hiding the empty history section
    assert.doesNotMatch(html, /discussion-group__history/);

    // Adding an unanchored general comment makes 处理记录（1） appear and auto-open
    const general = await post(app, dev, "/items/A1/comments", {
      body: "整体是否还需要考虑短信验证码？",
      digest: values.digest,
    });
    assert.equal(general.status, 303);
    const withGeneral = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    assert.match(
      withGeneral,
      /<ui-collapsible[^>]*class="discussion-group__history"[^>]*default-open[^>]*>[\s\S]*?<button[^>]*aria-expanded="true"[^>]*>\s*处理记录（1）/,
    );
    const multiReviewDir = await mkdtemp(join(tmpdir(), "spec-clarify-multi-"));
    try {
      await mkdir(join(multiReviewDir, "specs"), { recursive: true });
      await writeFile(join(multiReviewDir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n");
      await writeFile(
        join(multiReviewDir, "r1.md"),
        "# 产品审核\n\n## 登录\n\n### P1 锁定时长\n- 文档：specs/login.md\n\n:3 需补充。\n",
      );
      await writeFile(
        join(multiReviewDir, "r2.md"),
        "# 安全审核\n\n## 认证\n\n### S1 暴力破解\n- 文档：specs/login.md\n\n:3 需限流。\n",
      );
      await writeFile(
        join(multiReviewDir, "spec-clarify.config.json"),
        JSON.stringify({
          title: "多审核测试",
          documents: ["specs/*.md"],
          reviews: [
            { path: "r1.md", title: "产品审核" },
            { path: "r2.md", title: "安全审核" },
          ],
          database: "db.sqlite",
        }),
      );
      const multiConfig = await loadProjectConfig(join(multiReviewDir, "spec-clarify.config.json"));
      const multiClient = await openDatabase(multiConfig.databasePath);
      try {
        const multiUsers = new UserStore(multiClient);
        await multiUsers.create({
          username: "pm",
          displayName: "产品",
          role: "product",
          passwordHash: await hashPassword("password-1"),
        });
        const multiApp = createApp({
          config: multiConfig,
          entries: new EntryStore(multiClient),
          users: multiUsers,
        });
        const multiPm = await signIn(multiApp, "pm");
        const multiHtml = await (
          await multiApp.request("/", { headers: { Cookie: multiPm } })
        ).text();
        assert.match(
          multiHtml,
          /<nav id="group-rail"[^>]*>[\s\S]*class="group-nav__section">\s*产品审核\s*<\/span>[\s\S]*class="group-nav__section">\s*安全审核\s*<\/span>/,
        );
      } finally {
        multiClient.close();
      }
    } finally {
      await rm(multiReviewDir, { recursive: true, force: true });
    }
  });
});

test("dev reload SSE endpoint is disabled by default and authenticated + uncompressed when enabled", async () => {
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const html = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(html, /data-dev-reload=/);
    const events = await app.request("/__dev/events", { headers: { Cookie: pm } });
    assert.equal(events.status, 404);
  });

  await withSite(
    async ({ app }) => {
      const unauth = await app.request("/__dev/events");
      assert.equal(unauth.status, 303);
      assert.match(unauth.headers.get("Location") ?? "", /^\/login\?/);

      const pm = await signIn(app, "pm");
      const html = await (await app.request("/", { headers: { Cookie: pm } })).text();
      const match = /data-dev-reload="([^"]+)"/.exec(html);
      assert.ok(match?.[1], "expected data-dev-reload boot ID on authenticated page");

      const events = await app.request("/__dev/events", {
        headers: { Cookie: pm, "Accept-Encoding": "gzip" },
      });
      assert.equal(events.status, 200);
      assert.match(events.headers.get("Content-Type") ?? "", /^text\/event-stream\b/);
      assert.match(events.headers.get("Cache-Control") ?? "", /\bno-transform\b/);
      assert.equal(events.headers.get("Content-Encoding"), null);

      const reader = events.body?.getReader();
      assert.ok(reader);
      const first = await reader.read();
      await reader.cancel();
      const chunk = new TextDecoder().decode(first.value);
      assert.equal(chunk, `retry: 300\ndata: ${match[1]}\n\n`);
    },
    { devReload: true },
  );
});

test("copy regressions: password max-length Chinese error, 503 multiline guidance, and engineer readonly note", async () => {
  await withSite(async ({ app, writeReview }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // Password exceeding 200 chars returns Chinese validation message instead of Zod English default
    const tooLong = "a".repeat(201);
    const pwRes = await post(app, pm, "/account/password", {
      current: "password-1",
      password: tooLong,
      confirm: tooLong,
    });
    assert.equal(pwRes.status, 422);
    const pwHtml = await pwRes.text();
    assert.match(pwHtml, /新密码不得超过 200 位/);
    assert.doesNotMatch(pwHtml, /Too big|expected string/);

    // Engineer sees readonly note only on unclarified items; once clarified, the redundant note disappears
    const devOpen = await (await app.request("/items/A1", { headers: { Cookie: dev } })).text();
    assert.match(devOpen, /待产品或管理员澄清/);
    const a1 = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "锁定 15 分钟",
      digest: a1.digest,
      base: "0",
    });
    const devClarified = await (
      await app.request("/items/A1", { headers: { Cookie: dev } })
    ).text();
    assert.doesNotMatch(devClarified, /待产品或管理员澄清/);
    assert.doesNotMatch(devClarified, /readonly-note/);

    // 503 SourceError separates technical message and Chinese guidance into distinct paragraphs
    await writeReview("# 审核\n\n## 登录\n\n### A1 一\n\n### A1 二\n");
    const broken = await app.request("/", { headers: { Cookie: pm } });
    assert.equal(broken.status, 503);
    const brokenHtml = await broken.text();
    assert.match(
      brokenHtml,
      /<p>[^<]*Duplicate item ID[^<]*<\/p>\s*<p class="muted">请修复文档后刷新页面；恢复前全站暂停访问与提交。<\/p>/,
    );
  });
});

test("doc view isolates review raw HTML, links review items & source backlinks, omits redundant H1 in TOC, and scopes shortcuts dialog", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-doc-view-"));
  await mkdir(join(dir, "specs/files"), { recursive: true });
  await writeFile(
    join(dir, "specs/login.md"),
    [
      "# 登录",
      "",
      "## 认证",
      "",
      '<span class="source-raw-ok">trusted-html</span>',
      "",
      "### 锁定",
      "",
      "输错 5 次锁定。",
    ].join("\n"),
  );
  await writeFile(join(dir, "specs/files/guide.pdf"), "%PDF-1.4\n%fake\n");
  await writeFile(
    join(dir, "review.md"),
    [
      "# 产品审核",
      "",
      "## 登录",
      "",
      "### A1 锁定时长",
      "- 文档：specs/login.md",
      "- 相关：A2",
      "",
      ':9 未写锁定时长。<span class="review-raw-bad">xss</span>',
      "",
      "### A2 会话续期",
      "",
      "未说明是否续期。",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["specs/*.md"],
      assets: ["specs/files/*"],
      reviews: [{ path: "review.md" }],
      database: "db.sqlite",
      trustDocumentHtml: true,
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  try {
    const users = new UserStore(client);
    const passwordHash = await hashPassword("password-1");
    await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
    const entries = new EntryStore(client);
    const app = createApp({ config, entries, users });
    const pm = await signIn(app, "pm");

    // Source doc: renders trusted raw HTML, shows backlinks to A1, lists sidebar assets, omits single H1 in TOC, hides triage shortcuts dialog
    const srcView = await (
      await app.request("/docs/view?path=specs%2Flogin.md", { headers: { Cookie: pm } })
    ).text();
    assert.match(srcView, /<span class="source-raw-ok">trusted-html<\/span>/);
    assert.match(srcView, /id="doc-related-items"/);
    assert.match(srcView, /关联审核条目（1）/);
    assert.match(srcView, /href="\/items\/A1"/);
    assert.match(srcView, /href="\/docs\/view\?path=specs%2Flogin\.md&amp;line=9&amp;end=9#hl"/);
    assert.match(srcView, /<div class="group-nav__section">文件资源<\/div>/);
    assert.match(srcView, /guide\.pdf/);
    assert.match(srcView, /class="doc-toc__item doc-toc__item--l2 doc-toc__item--d0"/);
    assert.match(srcView, /class="doc-toc__item doc-toc__item--l3 doc-toc__item--d1"/);
    assert.doesNotMatch(srcView, /<aside class="doc-toc"[\s\S]*?href="#sec-1"/);
    assert.match(srcView, /data-doc-toc-drawer/);
    assert.doesNotMatch(srcView, /id="shortcuts-dialog"/);

    // Review doc: MUST escape raw HTML even when trustDocumentHtml=true, links items/refs/related IDs, shows topbar path & progress
    const revView = await (
      await app.request("/docs/view?path=review.md", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(revView, /<span class="review-raw-bad">/);
    assert.match(revView, /&lt;span class=&quot;review-raw-bad&quot;&gt;/);
    assert.match(revView, /href="\/items\/A1" class="tag tag--id doc-item-id"/);
    assert.match(revView, /href="\/items\/A1" class="doc-item-status"/);
    assert.match(revView, /href="\/items\/A2" class="tag tag--id"/);
    assert.match(revView, /href="\/docs\/view\?path=specs%2Flogin\.md&amp;line=9&amp;end=9#hl"/);
    assert.match(revView, /共 2 条 · 已澄清\s+0\/2/);
    assert.match(revView, /review\.md/);
    assert.doesNotMatch(revView, /id="shortcuts-dialog"/);

    // Triage list page still renders shortcuts dialog
    const listPage = await (await app.request("/", { headers: { Cookie: pm } })).text();
    assert.match(listPage, /id="shortcuts-dialog"/);
  } finally {
    client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("UI audit regressions: stylesheet primitives, engineer workbench comment placement, and stale alert prefill trigger", async () => {
  const siteCss = STYLESHEETS.map((sheet) => sheet.css).join("\n");
  for (const selector of [
    ".asset-ref",
    ".asset-preview",
    ".field__label-row",
    ".filter-bar__controls",
    ".master-active-bar",
    ".sheet-header",
    ".page-tabs",
    ".page-tab",
    ".panel-title",
    ".tag--activity",
    "--strip-height: 42px",
    "--ui-radius: 3px",
    "counter-reset: detail-section",
    ".item-head .tag--id",
    '[hidden]:not([hidden="until-found"])',
    '[data-variant="ghost"]',
    '[data-size="sm"]',
    "--text-reading",
    "--text-base",
    "--text-sm",
    "--text-h1-item: 22px",
    "--text-h1-doc: 24px",
    "--font-weight-regular: 400",
    "--font-weight-medium: 500",
    "--font-weight-semibold: 600",
    "max-resolution: 1.25dppx",
    "font-optical-sizing: auto",
    "text-spacing-trim: trim-start",
    "line-break: strict",
    "--prose-letter-spacing: 0.005em",
    '"Inter Variable"',
    '"JetBrains Mono Variable"',
    '"Noto Sans SC Variable"',
    "--ink-body",
    "--ink-4",
    "--motion-fast",
    "--ease-out",
    "text-autospace: normal",
    "text-wrap: balance",
    "prefers-reduced-motion: reduce",
    "[data-starting-style]",
    "[data-ending-style]",
  ]) {
    assert.ok(siteCss.includes(selector), `expected site stylesheet to define ${selector}`);
  }
  assert.doesNotMatch(
    siteCss,
    /font-size:\s*14\.5px/,
    "entry body must not invert prose hierarchy",
  );
  assert.doesNotMatch(siteCss, /font-weight:\s*650/, "avoid non-standard CJK font-weight 650");
  assert.doesNotMatch(
    siteCss,
    /\bfont-size:\s*\d+\.5px\b/,
    "use integer type scale tokens without 0.5px sizes",
  );

  await withSite(async ({ app, writeReview }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // Engineer viewing an unclarified item sees both readonly-note and comment composer inside .detail-workbench
    const devOpen = await (await app.request("/items/A2", { headers: { Cookie: dev } })).text();
    const workbenchMatch = /<aside class="detail-scroll detail-workbench"[\s\S]*?<\/aside>/.exec(
      devOpen,
    );
    assert.ok(workbenchMatch?.[0], "expected detail-workbench aside");
    assert.match(workbenchMatch[0], /readonly-note/);
    assert.match(workbenchMatch[0], /id="comment"/);
    assert.doesNotMatch(
      devOpen,
      /class="detail-section discussion-group detail-block--discussion"/,
      "engineer with no history should not render empty discussion-group in detail-context",
    );

    // Unclarified composer keeps accessible sr-only label without duplicating the section heading
    const pmOpen = await (
      await app.request("/items/A1?applied=unapplied", { headers: { Cookie: pm } })
    ).text();
    assert.match(pmOpen, /<h2 class="section-title">提交澄清<\/h2>/);
    assert.match(pmOpen, /<ui-field-label class="sr-only">澄清内容<\/ui-field-label>/);
    assert.match(pmOpen, /class="filter-bar__controls"/);
    assert.match(pmOpen, /<ui-select name="applied"/);
    assert.match(pmOpen, /<ui-select name="assignee"/);
    assert.match(pmOpen, /class="master-active-bar"/);

    // Activity page uses unified sheet-header + page-tabs and strips Markdown syntax from snippets
    const a2 = await formValues(app, pm, "A2");
    await post(app, dev, "/items/A2/comments", {
      body: "# 标题\n> 这是一段评价",
      digest: a2.digest,
    });
    const activityHtml = await (await app.request("/activity", { headers: { Cookie: pm } })).text();
    assert.match(activityHtml, /<header class="sheet-header">/);
    assert.match(activityHtml, /class="page-tabs"/);
    assert.match(activityHtml, /标题 这是一段评价/);
    assert.doesNotMatch(activityHtml, /# 标题/);

    // Scoped tab counts on /activity follow actor/role filters
    const activityPmOnly = await (
      await app.request("/activity?role=product", { headers: { Cookie: pm } })
    ).text();
    assert.match(activityPmOnly, /class="page-tab"[^>]*>全部<span class="tab-count">0<\/span>/);

    // Admin users page uses unified sheet-header + page-tabs, panel-title, ui-select, status dot, and disabled ui-button
    const adminCookie = await signIn(app, "admin");
    const adminHtml = await (
      await app.request("/admin/users", { headers: { Cookie: adminCookie } })
    ).text();
    assert.match(adminHtml, /<header class="sheet-header">/);
    assert.match(adminHtml, /class="page-tabs"/);
    assert.match(adminHtml, /<h2 class="panel-title">新建成员账号<\/h2>/);
    assert.match(adminHtml, /<ui-select name="role" default-value="engineer">/);
    assert.match(adminHtml, /<span class="tag__dot" aria-hidden="true"><\/span>正常/);
    assert.match(adminHtml, /<ui-button disabled>/);

    // Clarify A1, then modify A1 to trigger stale banner and verify data-prefill-trigger on the alert link
    const a1 = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "锁定 15 分钟",
      digest: a1.digest,
      base: "0",
    });
    await writeReview(REVIEW.replace(":3 未写锁定时长。", ":3 未写锁定时长与解锁条件。"));
    const staleHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(
      staleHtml,
      /alert--danger[\s\S]*?data-prefill-trigger[\s\S]*?>\s*载入上一版正文\s*<\/a\s*>/,
    );

    // Self-hosted variable font stylesheet & WOFF2 endpoint work publicly and reject traversal/unknown files.
    const fontsSheet = STYLESHEETS.find((sheet) => sheet.href.startsWith("/assets/fonts."));
    assert.ok(fontsSheet, "expected fonts stylesheet in STYLESHEETS");
    assert.match(fontsSheet.css, /font-family:\s*'Inter Variable'/);
    assert.match(fontsSheet.css, /font-family:\s*'JetBrains Mono Variable'/);
    assert.match(fontsSheet.css, /font-family:\s*'Noto Sans SC Variable'/);
    // Inter's Latin unicode-range leaves CJK curly quotes/em-dash/ellipsis to the CJK font and aligns optical height.
    assert.match(fontsSheet.css, /U\+2000-2013,U\+2015-2017/);
    assert.match(fontsSheet.css, /size-adjust:\s*96\.5%/);
    // Core Latin & monospace WOFF2 files are preloaded with crossorigin in <head>.
    assert.match(
      staleHtml,
      /<link rel="preload" href="\/assets\/fonts\/inter-latin-standard-normal\.woff2" as="font" type="font\/woff2" crossorigin \/>/,
    );
    assert.match(
      staleHtml,
      /<link rel="preload" href="\/assets\/fonts\/jetbrains-mono-latin-wght-normal\.woff2" as="font" type="font\/woff2" crossorigin \/>/,
    );

    const woff2Match = fontsSheet.css.match(/url\((\/assets\/fonts\/[a-z0-9._-]+\.woff2)\)/i);
    assert.ok(woff2Match?.[1], "expected rewritten /assets/fonts/*.woff2 url");
    const fontRes = await app.request(woff2Match[1]);
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get("Content-Type"), "font/woff2");
    assert.match(fontRes.headers.get("Cache-Control") ?? "", /immutable/);
    assert.ok((await fontRes.arrayBuffer()).byteLength > 1000);

    const missingFont = await app.request("/assets/fonts/does-not-exist.woff2");
    assert.equal(missingFont.status, 404);
    const traversalFont = await app.request("/assets/fonts/..%2Fpackage.json");
    assert.equal(traversalFont.status, 404);
  });
});

test("color scheme cookie drives SSR attributes under strict CSP, and dark/print CSS contracts are present", async () => {
  const siteCss = STYLESHEETS.map((sheet) => sheet.css).join("\n");
  for (const snippet of [
    "color-scheme: light dark",
    '[data-color-scheme="dark"]',
    '[data-color-scheme="light"]',
    "light-dark(",
    "@page",
    "@media print",
    "color-scheme: light",
    "print-color-adjust: exact",
    ".discussion-group__history ui-collapsible-panel",
    ".doc-table-scroll",
  ]) {
    assert.ok(siteCss.includes(snippet), `expected stylesheet to contain ${snippet}`);
  }

  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");

    // Default (no theme cookie): system scheme, strict CSP, no inline script
    const defaultRes = await app.request("/", { headers: { Cookie: pm } });
    assert.match(defaultRes.headers.get("Content-Security-Policy") ?? "", /script-src 'self'/);
    const defaultHtml = await defaultRes.text();
    assert.match(defaultHtml, /<html lang="zh-CN" data-color-scheme="system">/);
    assert.match(defaultHtml, /<meta name="color-scheme" content="light dark" \/>/);
    assert.match(defaultHtml, /class="rail-account-menu"/);
    assert.match(defaultHtml, /data-theme-option="system"[^>]*data-active="true"/);
    assert.doesNotMatch(defaultHtml, /data-theme-toggle/);
    assert.doesNotMatch(defaultHtml, /<script(?![^>]*\bsrc=)[^>]*>/);

    // Explicit dark cookie propagates across login, triage, item, docs, and account pages
    const darkCookie = `${pm}; spec_clarify_theme=dark`;
    for (const [path, cookie] of [
      ["/login", "spec_clarify_theme=dark"],
      ["/", darkCookie],
      ["/items/A1", darkCookie],
      ["/docs", darkCookie],
      ["/account", darkCookie],
    ] as const) {
      const html = await (await app.request(path, { headers: { Cookie: cookie } })).text();
      assert.match(html, /<html lang="zh-CN" data-color-scheme="dark">/, `dark attr on ${path}`);
      assert.match(html, /<meta name="color-scheme" content="dark" \/>/, `dark meta on ${path}`);
      if (path === "/login") {
        assert.match(html, /data-theme-current="dark"/, `dark toggle state on ${path}`);
      } else {
        assert.match(
          html,
          /data-theme-option="dark"[^>]*data-active="true"/,
          `dark menu option state on ${path}`,
        );
      }
      if (path === "/account") {
        assert.match(html, /default-value="dark"/, `dark default-value on ${path}`);
      }
    }

    // Explicit light cookie
    const lightHtml = await (
      await app.request("/account", { headers: { Cookie: `${pm}; spec_clarify_theme=light` } })
    ).text();
    assert.match(lightHtml, /<html lang="zh-CN" data-color-scheme="light">/);
    assert.match(lightHtml, /<meta name="color-scheme" content="light" \/>/);
    assert.match(lightHtml, /data-theme-control/);

    // Malformed / untrusted cookie value safely falls back to system
    const invalidHtml = await (
      await app.request("/", {
        headers: { Cookie: `${pm}; spec_clarify_theme=neon" onclick="alert(1)` },
      })
    ).text();
    assert.match(invalidHtml, /<html lang="zh-CN" data-color-scheme="system">/);
    assert.match(invalidHtml, /<meta name="color-scheme" content="light dark" \/>/);
    assert.doesNotMatch(invalidHtml, /onclick=/);
  });
});

test("comment retraction, admin force-retract, and reply directionality work across Web UI and export", async () => {
  await withSite(async ({ app, entries }) => {
    const dev = await signIn(app, "dev");
    const pm = await signIn(app, "pm");
    const admin = await signIn(app, "admin");

    const digest =
      (await (await app.request("/items/A1", { headers: { Cookie: dev } })).text()).match(
        /name="digest" value="([^"]+)"/,
      )?.[1] ?? "";
    assert.ok(digest);

    // 1. Dev posts a comment and retracts it -> retraction line shown, body hidden, awaitingReply cleared, excluded from export.
    const postComment1 = await app.request("/items/A1/comments", {
      method: "POST",
      headers: {
        Cookie: dev,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ digest, body: "这是一条误发评论" }),
    });
    assert.equal(postComment1.status, 303);
    const comment1Id = (await entries.entriesFor("A1"))[0]!.id;

    const beforeRetractHtml = await (
      await app.request("/items/A1", { headers: { Cookie: dev } })
    ).text();
    assert.match(beforeRetractHtml, /这是一条误发评论/);
    assert.match(beforeRetractHtml, /撤回/);

    const retract1 = await app.request(`/items/A1/comments/${comment1Id}/retract`, {
      method: "POST",
      headers: { Cookie: dev, Origin: ORIGIN },
    });
    assert.equal(retract1.status, 303);

    const afterRetractHtml = await (
      await app.request("/items/A1", { headers: { Cookie: dev } })
    ).text();
    assert.doesNotMatch(afterRetractHtml, /这是一条误发评论/);
    assert.match(afterRetractHtml, /开发 撤回了一条评论/);

    const export1 = await (await app.request("/export.md", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(export1, /这是一条误发评论/);
    assert.match(export1, new RegExp(`#${comment1Id} 开发 评论（已由 本人 于 .* 撤回）`));

    // 2. Dev posts an inline comment on line 3, then PM replies & clarifies pointing to it.
    const postInline = await app.request("/items/A1/comments", {
      method: "POST",
      headers: {
        Cookie: dev,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        digest,
        anchorPath: "specs/login.md",
        anchorLine: "3",
        body: "第 3 行锁定多久？",
      }),
    });
    assert.equal(postInline.status, 303);
    const inlineCommentId = (await entries.entriesFor("A1")).at(-1)!.id;

    const postClarify = await app.request("/items/A1/clarifications", {
      method: "POST",
      headers: {
        Cookie: pm,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        digest,
        base: "0",
        replyTo: String(inlineCommentId),
        body: "锁定 15 分钟后自动解锁。",
      }),
    });
    assert.equal(postClarify.status, 303);
    const clarificationId = (await entries.entriesFor("A1")).at(-1)!.id;

    // Dev cannot retract inlineCommentId now that a clarification followed (409)
    const blockedRetract = await app.request(`/items/A1/comments/${inlineCommentId}/retract`, {
      method: "POST",
      headers: { Cookie: dev, Origin: ORIGIN },
    });
    assert.equal(blockedRetract.status, 409);
    assert.match(await blockedRetract.text(), /该评论后已有新澄清或评论，无法撤回/);

    // Admin force-retracts inlineCommentId -> removed from inline excerpt, retraction line shown in history,
    // subsequent clarification remains active and its reply quote degrades cleanly.
    const forceRetract = await app.request(`/items/A1/comments/${inlineCommentId}/retract`, {
      method: "POST",
      headers: { Cookie: admin, Origin: ORIGIN },
    });
    assert.equal(forceRetract.status, 303);

    const afterForceHtml = await (
      await app.request("/items/A1", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(afterForceHtml, /第 3 行锁定多久？/);
    assert.doesNotMatch(afterForceHtml, new RegExp(`id="inline-entry-${inlineCommentId}"`));
    assert.match(afterForceHtml, /开发 的评论已由 管理员 撤回/);
    assert.match(afterForceHtml, /锁定 15 分钟后自动解锁。/);
    assert.match(afterForceHtml, new RegExp(`回复 开发（#${inlineCommentId} · 已撤回）`));

    // 3. Dev replies directly to the current clarification -> current clarification card shows awaiting callout
    //    and comment shows quote bar pointing to the clarification.
    const followUp = await app.request("/items/A1/comments", {
      method: "POST",
      headers: {
        Cookie: dev,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        digest,
        replyTo: String(clarificationId),
        body: "管理员可以提前手动解锁吗？",
      }),
    });
    assert.equal(followUp.status, 303);

    const followUpHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(followUpHtml, /当前澄清后有 1 条新追问/);
    assert.match(followUpHtml, new RegExp(`回复 产品（澄清 #${clarificationId}）`));

    // Export preserves retraction lines (without original body) and reply labels
    const export2 = await (await app.request("/export.md", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(export2, /第 3 行锁定多久？/);
    assert.match(export2, new RegExp(`#${inlineCommentId} 开发 评论（已由 管理员 于 .* 撤回）`));
    assert.match(export2, new RegExp(`回复 开发 #${inlineCommentId}，原评论已撤回`));
    assert.match(export2, new RegExp(`回复 产品 #${clarificationId}`));
  });
});

test("security hardening: proxy CSRF origins, login/password/MCP rate limits, MCP size cap, and agent confirm marks", async () => {
  await withSite(
    async ({ app }) => {
      const pm = await signIn(app, "pm");
      // 1. Login rate limit locks with 429 + Retry-After after 5 failed attempts
      for (let i = 0; i < 5; i++) {
        const res = await app.request("/login", {
          method: "POST",
          headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ username: "pm", password: "wrong-password" }),
        });
        assert.equal(res.status, 401);
      }
      const locked = await app.request("/login", {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ username: "pm", password: "wrong-password" }),
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get("retry-after")) >= 1);

      // 2. Password change rate limit locks with 429 after 5 failed attempts
      for (let i = 0; i < 5; i++) {
        const res = await app.request("/account/password", {
          method: "POST",
          headers: {
            Cookie: pm,
            Origin: ORIGIN,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            current: "not-my-password",
            password: "new-password-123",
            confirm: "new-password-123",
          }),
        });
        assert.equal(res.status, 422);
      }
      const pwdLocked = await app.request("/account/password", {
        method: "POST",
        headers: {
          Cookie: pm,
          Origin: ORIGIN,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          current: "not-my-password",
          password: "new-password-123",
          confirm: "new-password-123",
        }),
      });
      assert.equal(pwdLocked.status, 429);

      // 3. Trusted proxy origin passes CSRF check while untrusted cross-origin stays 403
      const proxiedLogout = await app.request("/logout", {
        method: "POST",
        headers: {
          Cookie: pm,
          Origin: "https://clarify.example.com",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "clarify.example.com",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(),
      });
      assert.equal(proxiedLogout.status, 303);

      const badOrigin = await app.request("/login", {
        method: "POST",
        headers: {
          Origin: "https://evil.example.com",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ username: "pm", password: "x" }),
      });
      assert.equal(badOrigin.status, 403);

      // 4. MCP OPTIONS -> 204, oversized body -> 413, repeated bad tokens -> 429
      const optRes = await app.request("/mcp", { method: "OPTIONS" });
      assert.equal(optRes.status, 204);

      const bigBody = "a".repeat(1024 * 1024 + 16);
      const tooBig = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-mcp-token",
          "Content-Type": "application/json",
        },
        body: bigBody,
      });
      assert.equal(tooBig.status, 413);

      for (let i = 0; i < 20; i++) {
        const res = await app.request("/mcp", {
          method: "POST",
          headers: { Authorization: "Bearer wrong", "X-Forwarded-For": "198.51.100.7" },
          body: "{}",
        });
        assert.equal(res.status, 401);
      }
      const mcpBlocked = await app.request("/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer wrong", "X-Forwarded-For": "198.51.100.7" },
        body: "{}",
      });
      assert.equal(mcpBlocked.status, 429);
    },
    { trustProxy: true, mcpToken: "test-mcp-token" },
  );

  // 5. High-risk buttons carry data-agent-confirm so WebMCP allow guard is active
  await withSite(async ({ app }) => {
    const pm = await signIn(app, "pm");
    const itemHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(itemHtml, /data-agent-confirm="提交澄清记录（不可撤回）"/);
    assert.match(itemHtml, /data-agent-confirm="退出当前登录会话"/);
    const accountHtml = await (await app.request("/account", { headers: { Cookie: pm } })).text();
    assert.match(accountHtml, /data-agent-confirm="修改账号密码并注销其他设备会话"/);
  });
});

test("asset route supports streaming byte ranges (206/416) without gzip corruption", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-range-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/spec.md"), "# 规格\n\n见附件。\n");
    await writeFile(join(dir, "specs/clip.mp4"), Buffer.from("0123456789abcdef"));
    await writeFile(join(dir, "review.md"), "# 审核\n\n## 组\n\n### R1 条目\n\n正文。\n");
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        assets: ["specs/*.mp4"],
        reviews: [{ path: "review.md" }],
        database: "db.sqlite",
      }),
    );
    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const client = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(client);
      await users.create({
        username: "pm",
        displayName: "产品",
        role: "product",
        passwordHash: await hashPassword("password-1"),
      });
      const app = createApp({ config, entries: new EntryStore(client), users });
      const pm = await signIn(app, "pm");

      const full = await app.request("/docs/asset?path=specs/clip.mp4", {
        headers: { Cookie: pm, "Accept-Encoding": "gzip" },
      });
      assert.equal(full.status, 200);
      assert.equal(full.headers.get("accept-ranges"), "bytes");
      assert.equal(full.headers.get("content-encoding"), null);
      assert.equal(await full.text(), "0123456789abcdef");

      const partial = await app.request("/docs/asset?path=specs/clip.mp4", {
        headers: { Cookie: pm, Range: "bytes=2-7" },
      });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-range"), "bytes 2-7/16");
      assert.equal(partial.headers.get("content-length"), "6");
      assert.equal(await partial.text(), "234567");

      const suffix = await app.request("/docs/asset?path=specs/clip.mp4", {
        headers: { Cookie: pm, Range: "bytes=-4" },
      });
      assert.equal(suffix.status, 206);
      assert.equal(suffix.headers.get("content-range"), "bytes 12-15/16");
      assert.equal(await suffix.text(), "cdef");

      const oob = await app.request("/docs/asset?path=specs/clip.mp4", {
        headers: { Cookie: pm, Range: "bytes=99-120" },
      });
      assert.equal(oob.status, 416);
      assert.equal(oob.headers.get("content-range"), "bytes */16");
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("M0.3 regressions: /healthz, inline comment anchor redirect, export applied column & orphaned resolutions", async () => {
  await withSite(async ({ app, entries, writeReview }) => {
    // 1. /healthz works without login
    const health = await app.request("/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const pm = await signIn(app, "pm");
    const { digest } = await formValues(app, pm, "A1");

    // 2. Inline comment redirects to #inline-entry-<id>
    const inlineRes = await post(app, pm, "/items/A1/comments", {
      digest,
      anchorPath: "login.md",
      anchorLine: "3",
      body: "行内追问测试",
    });
    assert.equal(inlineRes.status, 303);
    assert.match(inlineRes.headers.get("Location") ?? "", /#inline-entry-\d+$/);

    // 3. Clarify & resolve A3, then remove A3 from review -> export includes applied summary & orphaned resolution
    const a3Form = await formValues(app, pm, "A3");
    const cRes = await post(app, pm, "/items/A3/clarifications", {
      digest: a3Form.digest,
      base: a3Form.base ?? "0",
      body: "记录退出日志",
    });
    assert.equal(cRes.status, 303);
    const a3Entries = await entries.entriesFor("A3");
    const cId = a3Entries.find((e) => e.kind === "clarification")!.id;
    await entries.resolve({
      itemId: "A3",
      action: "applied",
      actor: "开发",
      note: "已落地 commit 123",
      clarificationId: cId,
    });
    await writeReview(REVIEW.replace(/\n### A3 退出日志\n/, "\n"));

    const exported = await (await app.request("/export.md", { headers: { Cookie: pm } })).text();
    assert.match(exported, /\| 分组 \| 条目数 \| .* \| 待回复 \| 已落地 \|/);
    assert.match(
      exported,
      /## 已从审核文档移除的条目[\s\S]*### A3[\s\S]*已落地（针对澄清 #\d+）：已落地 commit 123/,
    );
  });
});

test("M2.2: stale items render snapshot diff and support one-click reconfirmation with optimistic concurrency", async () => {
  await withSite(async ({ app, writeReview, entries }) => {
    const pm = await signIn(app, "pm");
    const admin = await signIn(app, "admin");
    const dev = await signIn(app, "dev");

    // 1. Clarify A1 -> snapshot is automatically stored.
    const initial = await formValues(app, pm, "A1");
    assert.equal(
      (
        await post(app, pm, "/items/A1/clarifications", {
          body: "锁定 15 分钟，管理员可手动解锁。",
          digest: initial.digest,
          base: initial.base ?? "0",
        })
      ).status,
      303,
    );
    const firstClarify = (await entries.entriesFor("A1"))[0]!;
    assert.ok(firstClarify.itemSnapshot?.includes("锁定时长"));

    // 2. Edit review text -> item becomes stale, detail page renders inline diff & one-click reconfirm button.
    await writeReview(REVIEW.replace("未写锁定时长。", "未写锁定时长（含管理员账号）。"));
    const staleHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.match(staleHtml, /条目内容变更对照（上次澄清时 vs 当前版本）/);
    assert.match(staleHtml, /<div class="diff"/);
    assert.match(staleHtml, /核对无实质变更 · 维持原结论/);

    // Engineer cannot reconfirm (403).
    const updated = await formValues(app, pm, "A1");
    const devDenied = await post(app, dev, "/items/A1/clarifications", {
      digest: updated.digest,
      base: String(firstClarify.id),
      keepPrevious: "1",
    });
    assert.equal(devDenied.status, 403);

    // 3. Click one-click reconfirm -> appends new clarification keeping exact body, item returns to clarified.
    const reconfirmed = await post(app, pm, "/items/A1/clarifications", {
      digest: updated.digest,
      base: String(firstClarify.id),
      keepPrevious: "1",
    });
    assert.equal(reconfirmed.status, 303);
    const allA1 = await entries.entriesFor("A1");
    assert.equal(allA1.length, 2);
    assert.equal(allA1[1]!.body, "锁定 15 分钟，管理员可手动解锁。");
    assert.equal(allA1[1]!.itemDigest, updated.digest);

    const clarifiedHtml = await (
      await app.request("/items/A1", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(clarifiedHtml, /条目内容变更对照/);

    // 4. Stale base on keepPrevious returns 409 with conflictLatest.
    const conflict = await post(app, admin, "/items/A1/clarifications", {
      digest: updated.digest,
      base: String(firstClarify.id),
      keepPrevious: "1",
    });
    assert.equal(conflict.status, 409);
    assert.match(await conflict.text(), /最新澄清/);

    // 5. Legacy clarification without snapshot degrades gracefully on stale items.
    const a2Initial = await formValues(app, pm, "A2");
    const pmUserId = allA1[0]!.author.id;
    await entries.add({
      itemId: "A2",
      kind: "clarification",
      userId: pmUserId,
      body: "旧版无快照结论",
      itemDigest: a2Initial.digest,
      baseClarificationId: 0,
    });
    await writeReview(
      REVIEW.replace("未写锁定时长。", "未写锁定时长（含管理员账号）。").replace(
        "### A2 会话续期",
        "### A2 会话有效期",
      ),
    );
    const legacyStaleHtml = await (
      await app.request("/items/A2", { headers: { Cookie: pm } })
    ).text();
    assert.match(legacyStaleHtml, /历史澄清未记录条目快照/);
    assert.match(legacyStaleHtml, /核对无实质变更 · 维持原结论/);
  });
});

test("M2.3: awaitingReply ignores clarifier comments, discussion-acks clears awaitingReply, and inline anchors relocate or degrade on drift", async () => {
  await withSite(async ({ app, writeDocument, writeReview, entries }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // 1. Product comment does NOT trigger awaitingReply; engineer comment DOES.
    const a1 = await formValues(app, pm, "A1");
    assert.equal(
      (await post(app, pm, "/items/A1/comments", { body: "产品补充说明", digest: a1.digest }))
        .status,
      303,
    );
    const awaitingAfterPm = await (
      await app.request("/?status=awaiting", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(awaitingAfterPm, /data-item-id="A1"/);

    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          body: "工程追问：含超管吗？",
          digest: a1.digest,
        })
      ).status,
      303,
    );
    const questionId = (await entries.entriesFor("A1")).at(-1)!.id;
    const awaitingAfterDev = await (
      await app.request("/?status=awaiting", { headers: { Cookie: pm } })
    ).text();
    assert.match(awaitingAfterDev, /data-item-id="A1"/);

    // 2. Engineer cannot ack discussion (403); PM can ack discussion -> clears awaitingReply & exports cleanly.
    const devAck = await post(app, dev, "/items/A1/discussion-acks", {
      afterEntryId: String(questionId),
    });
    assert.equal(devAck.status, 403);

    const pmAck = await post(app, pm, "/items/A1/discussion-acks", {
      afterEntryId: String(questionId),
      note: "已回复，结论不变",
    });
    assert.equal(pmAck.status, 303);

    const awaitingAfterAck = await (
      await app.request("/?status=awaiting", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(awaitingAfterAck, /data-item-id="A1"/);

    const detailAfterAck = await (
      await app.request("/items/A1", { headers: { Cookie: pm } })
    ).text();
    assert.match(detailAfterAck, /标记已答复（结论不变/);
    const exported = await (await app.request("/export.md", { headers: { Cookie: pm } })).text();
    assert.match(exported, /标记已答复（结论不变，针对追问 #\d+）：已回复，结论不变/);

    // 3. Inline comment captures structured anchor; shifting source lines relocates it with badge.
    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          body: "这里按 IP 还是账号锁定？",
          digest: a1.digest,
          anchorPath: "specs/login.md",
          anchorLine: "3",
        })
      ).status,
      303,
    );
    // Insert 2 lines above line 3 and update review line ref so excerpt shows line 5.
    await writeDocument("login.md", "# 登录\n\n新增背景 1\n新增背景 2\n输错 5 次锁定。\n");
    await writeReview(REVIEW.replace(":3 未写锁定时长。", ":5 未写锁定时长。"));

    const relocatedHtml = await (
      await app.request("/items/A1", { headers: { Cookie: pm } })
    ).text();
    assert.match(relocatedHtml, /data-inline-thread="specs\/login\.md:5"/);
    assert.match(relocatedHtml, /原 :3 → 现 :5/);

    // 4. Completely rewriting the anchored line drifts the anchor to bottom timeline with drift badge.
    await writeDocument("login.md", "# 登录\n\n新增背景 1\n新增背景 2\n改为触发滑动验证码。\n");
    const driftedHtml = await (await app.request("/items/A1", { headers: { Cookie: pm } })).text();
    assert.doesNotMatch(driftedHtml, /data-inline-thread="specs\/login\.md:5"/);
    assert.match(driftedHtml, /原锚定行 specs\/login\.md:3 已变动/);
  });
});

test("M3.1 & M3.2: unified search, applied/sort filters, batch resolve, filtered export, /activity, and Markdown preview", async () => {
  await withSite(async ({ app, entries }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    const a1 = await formValues(app, pm, "A1");
    await post(app, pm, "/items/A1/clarifications", {
      body: "采用滑动窗口 15 分钟锁定",
      digest: a1.digest,
      base: "0",
    });
    const a2 = await formValues(app, pm, "A2");
    await post(app, pm, "/items/A2/clarifications", {
      body: "Token 有效期 7 天",
      digest: a2.digest,
      base: "0",
    });
    await post(app, dev, "/items/A2/comments", {
      body: "需要支持多端踢出吗？",
      digest: a2.digest,
    });
    const a1ClarId = (await entries.entriesFor("A1"))[0]!.id;
    const a2ClarId = (await entries.entriesFor("A2"))[0]!.id;

    // 1. Unified multi-keyword search matches clarification body and comment author.
    const searchRes = await (
      await app.request("/?status=all&q=%E5%A4%9A%E7%AB%AF+%E5%BC%80%E5%8F%91", {
        headers: { Cookie: pm },
      })
    ).text();
    assert.match(searchRes, /data-item-id="A2"/);
    assert.doesNotMatch(searchRes, /data-item-id="A1"/);

    // 2. Sort by comments puts A2 first.
    const sortedHtml = await (
      await app.request("/?status=all&sort=comments", { headers: { Cookie: pm } })
    ).text();
    const posA2 = sortedHtml.indexOf('data-item-id="A2"');
    const posA1 = sortedHtml.indexOf('data-item-id="A1"');
    assert.ok(posA2 > 0 && posA1 > 0 && posA2 < posA1);

    // 3. Batch resolve: A1 succeeds while A2 with stale clarificationId fails cleanly -> partial receipt.
    const batchBody = new URLSearchParams();
    batchBody.append("item", `A1:${a1ClarId}`);
    batchBody.append("item", `A2:${a2ClarId + 99}`);
    batchBody.set("note", "批量回归落地");
    const batchRes = await app.request("/items/batch-resolve?status=all", {
      method: "POST",
      headers: {
        Cookie: dev,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: batchBody,
    });
    assert.equal(batchRes.status, 303);
    const batchLoc = batchRes.headers.get("Location") ?? "";
    assert.match(batchLoc, /batchReceipt=/);
    const afterBatchHtml = await (await app.request(batchLoc, { headers: { Cookie: dev } })).text();
    assert.match(afterBatchHtml, /已批量标记已落地[\s\S]*1 条/);
    assert.match(afterBatchHtml, /1 条跳过：A2（已有新版澄清/);

    // 4. Applied filter separates A1 (applied) and A2 (unapplied).
    const appliedHtml = await (
      await app.request("/?status=clarified&applied=applied", { headers: { Cookie: pm } })
    ).text();
    assert.match(appliedHtml, /data-item-id="A1"/);
    assert.doesNotMatch(appliedHtml, /data-item-id="A2"/);

    // 5. Filtered export only exports matching subset and sets filtered filename.
    const filteredExportRes = await app.request("/export.md?status=clarified&applied=unapplied", {
      headers: { Cookie: pm },
    });
    assert.equal(filteredExportRes.status, 200);
    assert.match(
      filteredExportRes.headers.get("Content-Disposition") ?? "",
      /^attachment; filename="clarifications-filtered-\d{8}-\d{4}\.md"; filename\*=UTF-8''/,
    );
    assert.ok(
      (filteredExportRes.headers.get("Content-Disposition") ?? "").includes(
        encodeURIComponent("规格澄清-筛选-"),
      ),
    );
    const filteredMd = await filteredExportRes.text();
    assert.match(filteredMd, /\| A2 \|/);
    assert.doesNotMatch(filteredMd, /\| A1 \|/);

    // 6. Recent activity page (/activity) aggregates clarifications, comments, and resolutions with filters.
    const activityHtml = await (await app.request("/activity", { headers: { Cookie: pm } })).text();
    assert.match(activityHtml, /最近动态/);
    assert.match(activityHtml, /提交了澄清/);
    assert.match(activityHtml, /发表了评论/);
    assert.match(activityHtml, /已落地（针对澄清/);

    const onlyResolutions = await (
      await app.request("/activity?type=resolution", { headers: { Cookie: pm } })
    ).text();
    assert.match(onlyResolutions, /批量回归落地/);
    assert.doesNotMatch(onlyResolutions, /需要支持多端踢出吗？/);

    // 7. Server-side Markdown preview validates references and reports warnings.
    const previewRes = await app.request("/items/A1/preview", {
      method: "POST",
      headers: {
        Cookie: pm,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        body: "见 :3 与 :999 以及 missing.md:2",
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as { html: string; warnings: string[] };
    assert.match(previewJson.html, /class="ref"/);
    assert.ok(previewJson.warnings.some((w) => w.includes(":999")));
    assert.ok(previewJson.warnings.some((w) => w.includes("missing.md")));

    // 8. Mobile list-only view skips rendering detail pane.
    const listOnlyHtml = await (
      await app.request("/?view=list", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(listOnlyHtml, /id="clarify-body"/);
  });
});

test("M3.3: parallel baseDir revisions, removed baseline docs, sparse inheritance, baseline asset fallback, cross-version Diff, and source line markers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-m33-"));
  try {
    await mkdir(join(dir, "docs/v0/img"), { recursive: true });
    await mkdir(join(dir, "docs/v1"), { recursive: true });
    await mkdir(join(dir, "docs/v2"), { recursive: true });
    await writeFile(
      join(dir, "docs/v0/img/flow.png"),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    await writeFile(
      join(dir, "docs/v0/login.md"),
      "# 登录\n\n输错 5 次锁定。\n\n![流程图](img/flow.png)\n",
    );
    await writeFile(join(dir, "docs/v0/legacy.md"), "# 旧版模块\n\n即将下线。\n");
    await writeFile(
      join(dir, "docs/v1/login.md"),
      "# 登录\n\n输错 3 次锁定 15 分钟。\n\n![流程图](img/flow.png)\n",
    );
    await writeFile(
      join(dir, "docs/v2/login.md"),
      "# 登录\n\n输错 3 次锁定 30 分钟。\n\n![流程图](img/flow.png)\n",
    );
    await writeFile(
      join(dir, "review.md"),
      `# 审核\n\n## 登录\n\n### L1 锁定时长\n- 文档：docs/v0/login.md\n\n:3 与 v1/legacy.md:3 待确认。\n`,
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["docs/v0/*.md"],
        revisions: [
          { id: "v1", label: "v1.1", dir: "docs/v1", baseDir: "docs/v0" },
          { id: "v2", label: "v2.0", dir: "docs/v2", baseDir: "docs/v0", removed: ["legacy.md"] },
        ],
        reviews: [{ path: "review.md" }],
        database: "db.sqlite",
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const client = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(client);
      const passwordHash = await hashPassword("password-1");
      await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
      const entries = new EntryStore(client);
      const app = createApp({ config, entries, users });
      const pm = await signIn(app, "pm");

      // 1. /docs shows removed chip and supports ?rev=v2 filtering.
      const docsHtml = await (await app.request("/docs", { headers: { Cookie: pm } })).text();
      assert.match(docsHtml, /v2\.0 · 已移除/);
      const rev2Docs = await (
        await app.request("/docs?rev=v2", { headers: { Cookie: pm } })
      ).text();
      assert.match(rev2Docs, /docs\/v0\/login\.md/);
      assert.match(rev2Docs, /docs\/v0\/legacy\.md/);

      // 2. Baseline rendered doc shows inline review-item marker for L1 and resolves fallback asset in v1 revision!
      const baseDocHtml = await (
        await app.request("/docs/view?path=docs/v0/login.md", { headers: { Cookie: pm } })
      ).text();
      assert.match(baseDocHtml, /class="tag tag--id doc-line-marker[^>]*>L1<\/a>/);
      const v1DocHtml = await (
        await app.request("/docs/view?path=docs/v0/login.md&rev=v1", { headers: { Cookie: pm } })
      ).text();
      assert.match(v1DocHtml, /\/docs\/asset\?path=docs%2Fv0%2Fimg%2Fflow\.png/);

      // 3. Cross-version Diff (baseline -> v2) works with hunk markers & clickable line numbers.
      const crossDiffHtml = await (
        await app.request("/docs/view?path=docs/v0/login.md&rev=v2&base=baseline&mode=diff", {
          headers: { Cookie: pm },
        })
      ).text();
      assert.match(crossDiffHtml, /版本对比：基线 → v2\.0/);
      assert.match(crossDiffHtml, /data-diff-hunk/);
      assert.match(crossDiffHtml, /class="diff__num diff__num--link"/);
      assert.match(crossDiffHtml, /<del>5<\/del>/);
      assert.match(crossDiffHtml, /<ins>30<\/ins>|<ins> 30 分钟<\/ins>/);

      // 4. Removed doc in v2 shows removed banner in rendered mode and full deletion diff in diff mode.
      const removedRendered = await (
        await app.request("/docs/view?path=docs/v0/legacy.md&rev=v2", { headers: { Cookie: pm } })
      ).text();
      assert.match(removedRendered, /本文档在「v2\.0」中已移除/);
      const removedDiff = await (
        await app.request("/docs/view?path=docs/v0/legacy.md&rev=v2&mode=diff", {
          headers: { Cookie: pm },
        })
      ).text();
      assert.match(removedDiff, /即将下线/);

      // 5. Sparse inherited ref `v1/legacy.md:3` resolves on item page!
      const itemHtml = await (await app.request("/items/L1", { headers: { Cookie: pm } })).text();
      assert.match(
        itemHtml,
        /\/docs\/view\?path=docs%2Fv0%2Flegacy\.md&amp;rev=v1&amp;line=3&amp;end=3#hl/,
      );
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("M4.1 & M4.3: viewer read-only, /login redirect & empty-user hint, /account sessions & PAT, /admin console, claim/assign, and /api/version", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-m4-"));
  try {
    await mkdir(join(dir, "specs"));
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n");
    await writeFile(join(dir, "review.md"), REVIEW);
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        reviews: [{ path: "review.md" }],
        database: "db.sqlite",
        severities: ["高", "低"],
      }),
    );
    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const client = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(client);
      const entries = new EntryStore(client);
      const tokens = new TokenStore(client);
      const app = createApp({ config, entries, users, tokens });

      // 1. Zero-user /login shows initialization guidance
      const emptyLogin = await (await app.request("/login")).text();
      assert.match(emptyLogin, /尚未创建管理员账号/);

      const passwordHash = await hashPassword("password-1");
      const adminUser = await users.create({
        username: "admin",
        displayName: "主管理员",
        role: "admin",
        passwordHash,
      });
      const devUser = await users.create({
        username: "dev",
        displayName: "开发",
        role: "engineer",
        passwordHash,
      });
      await users.create({
        username: "guest",
        displayName: "访客",
        role: "viewer",
        passwordHash,
      });

      const admin = await signIn(app, "admin");
      const dev = await signIn(app, "dev");
      const viewer = await signIn(app, "guest");

      // 2. Signed-in GET /login redirects 303 to target
      const loginBounce = await app.request("/login?next=%2Fdocs", { headers: { Cookie: admin } });
      assert.equal(loginBounce.status, 303);
      assert.equal(loginBounce.headers.get("Location"), "/docs");

      // 3. Viewer is strictly read-only across all write endpoints and UI
      const viewerItemHtml = await (
        await app.request("/items/A1", { headers: { Cookie: viewer } })
      ).text();
      assert.match(viewerItemHtml, /当前为只读账号/);
      assert.match(viewerItemHtml, /excerpt__lines--readonly/);
      assert.doesNotMatch(viewerItemHtml, /id="comment-body"/);
      assert.doesNotMatch(viewerItemHtml, /data-inline-comment-trigger/);

      const { digest } = await formValues(app, admin, "A1");
      assert.equal(
        (await post(app, viewer, "/items/A1/clarifications", { body: "x", digest, base: "0" }))
          .status,
        403,
      );
      assert.equal(
        (await post(app, viewer, "/items/A1/comments", { body: "x", digest })).status,
        403,
      );
      assert.equal(
        (await post(app, viewer, "/items/A1/assign", { assigneeId: String(devUser.id) })).status,
        403,
      );
      assert.equal(
        (
          await post(app, viewer, "/items/A1/resolutions", {
            clarificationId: "1",
            action: "applied",
          })
        ).status,
        403,
      );
      assert.equal((await post(app, viewer, "/items/batch-resolve", { item: "A1:1" })).status, 403);

      // 4. /account profile rename, active sessions, and PAT create/revoke
      const renameRes = await post(app, dev, "/account/profile", { displayName: "高级开发" });
      assert.equal(renameRes.status, 303);
      const dev2 = await signIn(app, "dev");
      const acctHtml = await (await app.request("/account", { headers: { Cookie: dev2 } })).text();
      assert.match(acctHtml, /高级开发/);
      assert.match(acctHtml, /活跃会话（2）/);
      assert.match(acctHtml, /注销其他设备会话（1）/);
      assert.match(acctHtml, /http:\/\/localhost\/mcp/);

      const revokeOthers = await post(app, dev2, "/account/sessions/revoke-others", {});
      assert.equal(revokeOthers.status, 303);
      assert.equal((await app.request("/account", { headers: { Cookie: dev } })).status, 303);

      const createPat = await post(app, dev2, "/account/tokens", {
        name: "My Cursor",
        scopes: "comment",
      });
      assert.equal(createPat.status, 200);
      const patHtml = await createPat.text();
      assert.match(patHtml, /sc_pat_[A-Za-z0-9_-]+/);
      assert.match(patHtml, /data-copy-target="pat-secret-value"/);
      assert.match(patHtml, /data-copy-target="pat-snippet-standard"/);
      assert.match(patHtml, /pat-snippet-vscode/);
      assert.match(patHtml, /pat-snippet-codex/);
      assert.match(patHtml, /pat-snippet-antigravity/);
      assert.match(patHtml, /http:\/\/localhost\/mcp/);

      // Forwarded HTTPS origin behind a trusted proxy is reflected in generated PAT snippets
      const proxyApp = createApp({ config, entries, users, tokens, trustProxy: true });
      const proxyDev = await signIn(proxyApp, "dev");
      const proxyPatRes = await proxyApp.request("/account/tokens", {
        method: "POST",
        headers: {
          Cookie: proxyDev,
          Origin: "https://clarify.example.com",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "clarify.example.com",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ name: "Prod IDE", scopes: "read" }),
      });
      assert.equal(proxyPatRes.status, 200);
      assert.match(await proxyPatRes.text(), /https:\/\/clarify\.example\.com\/mcp/);

      // 5. /admin/users & /admin/tokens: non-admin 403, admin CRUD + last-admin protection
      assert.equal((await app.request("/admin/users", { headers: { Cookie: dev2 } })).status, 403);
      const adminUsersHtml = await (
        await app.request("/admin/users", { headers: { Cookie: admin } })
      ).text();
      assert.match(adminUsersHtml, /管理后台/);
      assert.match(adminUsersHtml, /主管理员/);

      // Cannot demote or disable the last active admin
      const demoteLast = await post(app, admin, `/admin/users/${adminUser.id}/update`, {
        displayName: "主管理员",
        role: "product",
      });
      assert.equal(demoteLast.status, 409);
      const disableLast = await post(app, admin, `/admin/users/${adminUser.id}/toggle`, {
        disabled: "1",
      });
      assert.equal(disableLast.status, 409);

      // Admin can create a new user (one-time password) and revoke tokens globally
      const createdUser = await post(app, admin, "/admin/users", {
        username: "qa",
        displayName: "测试同学",
        role: "viewer",
      });
      assert.equal(createdUser.status, 200);
      assert.match(await createdUser.text(), /已创建账号 qa（只读）/);

      const adminTokensHtml = await (
        await app.request("/admin/tokens", { headers: { Cookie: admin } })
      ).text();
      assert.match(adminTokensHtml, /My Cursor/);
      const tokenIdMatch = /action="\/admin\/tokens\/(\d+)\/revoke"/.exec(adminTokensHtml);
      assert.ok(tokenIdMatch?.[1]);
      const adminRevoke = await post(app, admin, `/admin/tokens/${tokenIdMatch[1]}/revoke`, {});
      assert.equal(adminRevoke.status, 303);

      // 6. Claim / Assign + assignee filter + GET /api/version
      const v0 = (await (
        await app.request("/api/version", { headers: { Cookie: dev2 } })
      ).json()) as { maxAssignmentId: number };
      assert.equal(v0.maxAssignmentId, 0);

      const claimRes = await post(app, dev2, "/items/A1/assign", {
        assigneeId: String(devUser.id),
      });
      assert.equal(claimRes.status, 303);

      const assignedDetailHtml = await (
        await app.request("/items/A1?status=all", { headers: { Cookie: dev2 } })
      ).text();
      assert.match(assignedDetailHtml, /<link\s+rel="icon"\s+type="image\/svg\+xml"/);
      assert.match(
        assignedDetailHtml,
        /class="top-nav__link top-nav__link--secondary"[^>]*>最近动态/,
      );
      assert.match(assignedDetailHtml, /class="rail-account-menu"/);
      assert.match(assignedDetailHtml, /data-assign-menu/);
      assert.match(assignedDetailHtml, /<span>指派<\/span>/);
      assert.match(assignedDetailHtml, /data-assign-radio/);
      assert.doesNotMatch(assignedDetailHtml, /assign-bar__select/);

      // Viewer on an unclarified item renders a single merged readonly-note (not two stacked boxes)
      const viewerDetailHtml = await (
        await app.request("/items/A2?status=all", { headers: { Cookie: viewer } })
      ).text();
      const readonlyNoteMatches = viewerDetailHtml.match(/class="readonly-note"/g) ?? [];
      assert.equal(readonlyNoteMatches.length, 1);

      // Admin users table wraps role select with monochrome chevron
      assert.match(adminUsersHtml, /class="admin-select-wrap"/);
      assert.match(adminUsersHtml, /class="admin-select__chevron"/);

      // Clarify A1 so batch resolve bar renders and starts with <ui-button disabled>
      const a1DetailForBatch = await (
        await app.request("/items/A1?status=all", { headers: { Cookie: admin } })
      ).text();
      const digestMatch = /name="digest"\s+value="([^"]+)"/.exec(a1DetailForBatch);
      assert.ok(digestMatch?.[1]);
      const clarifyForBatch = await post(app, admin, "/items/A1/clarifications", {
        digest: digestMatch[1],
        base: "0",
        body: "batch test clarification",
      });
      assert.equal(clarifyForBatch.status, 303);
      const batchHomeHtml = await (
        await app.request("/?status=all", { headers: { Cookie: admin } })
      ).text();
      assert.match(batchHomeHtml, /<ui-button disabled>[\s\S]*?data-batch-submit/);

      const v1 = (await (
        await app.request("/api/version", { headers: { Cookie: dev2 } })
      ).json()) as { maxAssignmentId: number };
      assert.ok(v1.maxAssignmentId > v0.maxAssignmentId);

      const mineList = await (
        await app.request("/?status=all&assignee=mine", { headers: { Cookie: dev2 } })
      ).text();
      assert.match(mineList, /data-item-id="A1"/);
      assert.doesNotMatch(mineList, /data-item-id="A2"/);

      const unassignedList = await (
        await app.request("/?status=all&assignee=unassigned", { headers: { Cookie: dev2 } })
      ).text();
      assert.doesNotMatch(unassignedList, /data-item-id="A1"/);
      assert.match(unassignedList, /data-item-id="A2"/);
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("multi-suggestion fields render as ordered hanging-indent lists and /docs/excerpt serves bounded line previews", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-ref-preview-"));
  try {
    await mkdir(join(dir, "specs/v1"), { recursive: true });
    const longDoc = [
      "# 岗位管理",
      "",
      "第 3 行说明",
      '第 4 行含 <font color="red">高亮</font> 与 <script>alert(1)</script>',
      ...Array.from({ length: 24 }, (_, idx) => `第 ${idx + 5} 行规则内容`),
    ].join("\n");
    await writeFile(join(dir, "specs/jobs.md"), `${longDoc}\n`);
    await writeFile(join(dir, "specs/v1/jobs.md"), "# 岗位管理 V1\n\n修订后第 3 行。\n");
    await writeFile(join(dir, "specs/legacy.md"), "# 旧文档\n\n旧内容。\n");
    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 岗位

### J1 多条建议与行号引用
- 严重度：高
- 文档：specs/jobs.md
- 建议：1）明确岗位名称来源；导入统一要求必填（推荐）；2）允许一级部门绑定岗位（见 :4）

:4 与 :5-26 需要确认。

### J2 单条建议保持内联
- 严重度：低
- 文档：specs/jobs.md
- 建议：明确单条建议无需拆分为列表

:3 说明。

### J3 存量正文行内编号兼容分行展示
- 严重度：低
- 文档：specs/jobs.md
- 建议：保持单条建议

**现状**：1) 第 :2 行定义名称。2) 第 :4 行定义权限。

**标准列表**：

1. 第一项
2. 第二项
`,
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/jobs.md", "specs/legacy.md"],
        revisions: [{ id: "v1", label: "V1", dir: "specs/v1", removed: ["specs/legacy.md"] }],
        reviews: [{ path: "review.md" }],
        database: "db.sqlite",
        severities: ["高", "低"],
      }),
    );
    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const client = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(client);
      const entries = new EntryStore(client);
      const app = createApp({ config, entries, users });
      const passwordHash = await hashPassword("password-1");
      await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
      const pm = await signIn(app, "pm");

      // 1. Multi-suggestion field renders as <ol class="field-list"> with ref links intact.
      const j1Html = await (await app.request("/items/J1", { headers: { Cookie: pm } })).text();
      assert.match(j1Html, /<ol class="field-list">/);
      assert.match(j1Html, /<span class="field-list__index mono">1）<\/span>/);
      assert.match(j1Html, /明确岗位名称来源；导入统一要求必填（推荐）/);
      assert.match(j1Html, /<span class="field-list__index mono">2）<\/span>/);
      assert.match(
        j1Html,
        /允许一级部门绑定岗位（见 <a href="\/docs\/view\?path=specs%2Fjobs\.md&amp;line=4&amp;end=4#hl" class="ref"/,
      );
      assert.match(j1Html, /id="ref-preview-card"/);

      // 2. Single-suggestion field remains inline without <ol class="field-list">.
      const j2Html = await (await app.request("/items/J2", { headers: { Cookie: pm } })).text();
      assert.doesNotMatch(j2Html, /<ol class="field-list">/);
      assert.match(j2Html, /明确单条建议无需拆分为列表/);

      // 2b. Legacy review body with inline numbered items renders as <ol class="field-list"> with refs & excerpts intact,
      // while native Markdown ordered lists remain plain <ol>.
      const j3Html = await (await app.request("/items/J3", { headers: { Cookie: pm } })).text();
      assert.match(j3Html, /<p class="field-list__lead"><strong>现状<\/strong>：<\/p>/);
      assert.match(j3Html, /<ol class="field-list">/);
      assert.match(j3Html, /<span class="field-list__index mono">1\)<\/span>/);
      assert.match(
        j3Html,
        /第 <a href="\/docs\/view\?path=specs%2Fjobs\.md&amp;line=2&amp;end=2#hl" class="ref"/,
      );
      assert.match(j3Html, /<span class="field-list__index mono">2\)<\/span>/);
      assert.match(j3Html, /<ol>\s*<li>第一项<\/li>\s*<li>第二项<\/li>\s*<\/ol>/);
      assert.match(j3Html, /原文对照/);

      // 3. Unauthenticated /docs/excerpt is rejected.
      const unauth = await app.request("/docs/excerpt?path=specs/jobs.md&line=4");
      assert.notEqual(unauth.status, 200);

      // 4. Valid single-line /docs/excerpt returns context + safe inline HTML + Cache-Control.
      const singleRes = await app.request("/docs/excerpt?path=specs/jobs.md&line=4&end=4", {
        headers: { Cookie: pm },
      });
      assert.equal(singleRes.status, 200);
      assert.equal(singleRes.headers.get("Cache-Control"), "private, no-cache");
      const single = (await singleRes.json()) as {
        path: string;
        title: string;
        start: number;
        end: number;
        removed: boolean;
        lines: Array<{ number: number; hit: boolean; html: string }>;
      };
      assert.equal(single.path, "specs/jobs.md");
      assert.equal(single.start, 4);
      assert.equal(single.end, 4);
      assert.equal(single.removed, false);
      const hitLine = single.lines.find((l) => l.number === 4);
      assert.ok(hitLine?.hit);
      assert.match(hitLine.html, /<span class="md-fmt"/);
      assert.doesNotMatch(hitLine.html, /<script>/);
      assert.match(hitLine.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.ok(single.lines.some((l) => l.number === 3 && !l.hit));
      assert.ok(single.lines.some((l) => l.number === 5 && !l.hit));

      // 5. Long range truncates middle lines with omitted metadata.
      const longRes = await app.request("/docs/excerpt?path=specs/jobs.md&line=5&end=26", {
        headers: { Cookie: pm },
      });
      assert.equal(longRes.status, 200);
      const longJson = (await longRes.json()) as {
        omitted?: { from: number; to: number; count: number };
        lines: Array<{ number: number }>;
      };
      assert.equal(longJson.lines.length, 16);
      assert.ok(longJson.omitted && longJson.omitted.count > 0);

      // 6. Revision resolution and removed document handling.
      const revRes = await app.request("/docs/excerpt?path=specs/jobs.md&rev=v1&line=3", {
        headers: { Cookie: pm },
      });
      assert.equal(revRes.status, 200);
      const revJson = (await revRes.json()) as {
        rev?: string;
        revLabel?: string;
        lines: Array<{ number: number; html: string; hit: boolean }>;
      };
      assert.equal(revJson.rev, "v1");
      assert.equal(revJson.revLabel, "V1");
      assert.match(revJson.lines.find((l) => l.number === 3)?.html ?? "", /修订后第 3 行/);

      const removedRes = await app.request("/docs/excerpt?path=specs/legacy.md&rev=v1&line=1", {
        headers: { Cookie: pm },
      });
      assert.equal(removedRes.status, 200);
      const removedJson = (await removedRes.json()) as { removed: boolean; lines: unknown[] };
      assert.equal(removedJson.removed, true);
      assert.equal(removedJson.lines.length, 0);

      // 7. Validation & error responses.
      assert.equal(
        (
          await app.request("/docs/excerpt?path=specs/jobs.md&line=999", {
            headers: { Cookie: pm },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await app.request("/docs/excerpt?path=specs/missing.md&line=1", {
            headers: { Cookie: pm },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await app.request("/docs/excerpt?path=specs/jobs.md&line=5&end=3", {
            headers: { Cookie: pm },
          })
        ).status,
        422,
      );
      assert.equal(
        (await app.request("/docs/excerpt?path=specs/jobs.md&line=0", { headers: { Cookie: pm } }))
          .status,
        422,
      );
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("explicit needsReply checkbox lets admin/product request replies and engineer opt out", async () => {
  await withSite(async ({ app, entries, users, tokens }) => {
    const admin = await signIn(app, "admin");
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // 1. Default checkbox state: unchecked for admin/product, checked for engineer.
    const adminDetail = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: admin } })
    ).text();
    assert.match(adminDetail, /name="needsReplyPresent" value="1"/);
    assert.doesNotMatch(adminDetail, /data-needs-reply-checkbox\s+checked/);

    const devDetail = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: dev } })
    ).text();
    assert.match(devDetail, /data-needs-reply-checkbox\s+checked/);

    // Clarify A1 so it leaves pending queue, and verify clarification card's 追问 trigger carries data-reply-needs-reply="1".
    const a1 = await formValues(app, pm, "A1");
    assert.equal(
      (
        await post(app, pm, "/items/A1/clarifications", {
          body: "锁定 30 分钟",
          digest: a1.digest,
          base: a1.base ?? "0",
        })
      ).status,
      303,
    );
    const clarifiedAdminDetail = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: admin } })
    ).text();
    assert.match(clarifiedAdminDetail, /data-reply-needs-reply="1"[\s\S]*?>\s*追问\s*</);

    // 2. Admin posting a normal comment (needsReplyPresent=1 without needsReply=1) does NOT trigger pending/awaiting.
    assert.equal(
      (
        await post(app, admin, "/items/A1/comments", {
          body: "管理员普通备注",
          digest: a1.digest,
          needsReplyPresent: "1",
        })
      ).status,
      303,
    );
    const pendingAfterNote = await (
      await app.request("/?status=pending", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(pendingAfterNote, /data-item-id="A1"/);

    // 3. Admin posting a comment with needsReply=1 DOES trigger awaitingReply and returns A1 to pending queue.
    assert.equal(
      (
        await post(app, admin, "/items/A1/comments", {
          body: "管理员追问：锁定期间允许找回密码吗？",
          digest: a1.digest,
          needsReplyPresent: "1",
          needsReply: "1",
        })
      ).status,
      303,
    );
    const pendingAfterFollowUp = await (
      await app.request("/?status=pending", { headers: { Cookie: pm } })
    ).text();
    assert.match(pendingAfterFollowUp, /data-item-id="A1"/);
    const awaitingAfterFollowUp = await (
      await app.request("/?status=awaiting", { headers: { Cookie: pm } })
    ).text();
    assert.match(awaitingAfterFollowUp, /data-item-id="A1"/);

    // PM can clear admin's follow-up via discussion-acks.
    const adminQuestionId = (await entries.entriesFor("A1")).at(-1)!.id;
    assert.equal(
      (
        await post(app, pm, "/items/A1/discussion-acks", {
          afterEntryId: String(adminQuestionId),
          note: "允许找回密码，结论不变",
        })
      ).status,
      303,
    );
    const pendingAfterAck = await (
      await app.request("/?status=pending", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(pendingAfterAck, /data-item-id="A1"/);

    // 4. Engineer explicitly unchecking (needsReplyPresent=1 without needsReply) does NOT trigger awaitingReply.
    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          body: "收到，已按结论开发",
          digest: a1.digest,
          needsReplyPresent: "1",
        })
      ).status,
      303,
    );
    const awaitingAfterDevNote = await (
      await app.request("/?status=awaiting", { headers: { Cookie: pm } })
    ).text();
    assert.doesNotMatch(awaitingAfterDevNote, /data-item-id="A1"/);

    // 5. Validation error (422) preserves explicit needsReply=1 selection for admin.
    const invalidRes = await post(app, admin, "/items/A1/comments", {
      body: "   ",
      digest: a1.digest,
      needsReplyPresent: "1",
      needsReply: "1",
    });
    assert.equal(invalidRes.status, 422);
    const invalidHtml = await invalidRes.text();
    assert.match(
      invalidHtml,
      /data-reply-form="comment"[\s\S]*?data-needs-reply-checkbox\s+checked/,
    );

    // 6. P0 consistency checks: assignee filter lists team members, /export.md honors assignee,
    // /activity includes assignment and role-filtered resolutions, and password change revokes PATs.
    const listHtml = await (await app.request("/?status=all", { headers: { Cookie: pm } })).text();
    assert.match(listHtml, /<ui-select-item value="dev" label="开发">/);

    const devUser = (await users.byUsername("dev"))!;
    assert.equal(
      (
        await post(app, pm, "/items/A1/assign", {
          assigneeId: String(devUser.id),
        })
      ).status,
      303,
    );
    const exportDev = await (
      await app.request("/export.md?assignee=dev", { headers: { Cookie: pm } })
    ).text();
    assert.match(exportDev, /\| A1 \|/);
    assert.doesNotMatch(exportDev, /\| A2 \|/);
    const exportMineForDev = await (
      await app.request("/export.md?assignee=mine", { headers: { Cookie: dev } })
    ).text();
    assert.match(exportMineForDev, /\| A1 \|/);
    assert.doesNotMatch(exportMineForDev, /\| A2 \|/);

    // Engineer resolves A1 so resolution carries user_id and appears in /activity?role=engineer.
    const latestClar = (await entries.entriesFor("A1"))
      .filter((e) => e.kind === "clarification")
      .at(-1)!;
    assert.equal(
      (
        await post(app, dev, "/items/A1/resolutions", {
          clarificationId: String(latestClar.id),
          action: "applied",
          note: "已落地验证",
        })
      ).status,
      303,
    );
    const activityAll = await (await app.request("/activity", { headers: { Cookie: pm } })).text();
    assert.match(activityAll, /将条目指派给 开发/);
    assert.match(activityAll, /tag--activity-assignment/);
    const activityEng = await (
      await app.request("/activity?role=engineer&type=resolution", { headers: { Cookie: pm } })
    ).text();
    assert.match(activityEng, /已落地验证/);

    // Changing password via /account/password revokes existing PATs immediately.
    const devPat = await tokens.create({
      userId: devUser.id,
      name: "Dev Token",
      scopes: ["read"],
    });
    assert.ok(await tokens.authenticate(devPat.token));
    assert.equal(
      (
        await post(app, dev, "/account/password", {
          current: "password-1",
          password: "dev-pass-new-2",
          confirm: "dev-pass-new-2",
        })
      ).status,
      303,
    );
    assert.equal(await tokens.authenticate(devPat.token), undefined);
  });
});

test("P1 workbench: adopt suggestion buttons, multi-clarification diff, item summary/command-index, and /docs full-text search", async () => {
  await withSite(async ({ app, writeReview, entries }) => {
    await writeReview(`# 审核

## 登录

### A1 锁定时长
- 严重度：高
- 文档：specs/login.md
- 相关：A2
- 建议：1) 锁定 15 分钟；2) 锁定 30 分钟

:3 未写锁定时长。

### A2 会话续期
- 严重度：低
- 建议：滑动续期 7 天

默认续期规则待定。
`);
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");

    // M1.1: Suggestion adopt buttons rendered for clarifier, omitted for engineer.
    const pmA1 = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: pm } })
    ).text();
    assert.match(pmA1, /data-adopt-suggestion="锁定 15 分钟"/);
    assert.match(pmA1, /data-adopt-suggestion="锁定 30 分钟"/);
    assert.match(pmA1, /data-item-preview="A2"/);
    assert.match(pmA1, /tag__dot--open/);
    assert.match(pmA1, /data-toggle-master/);
    assert.match(pmA1, /id="command-palette"/);

    const devA1 = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: dev } })
    ).text();
    assert.doesNotMatch(devA1, /data-adopt-suggestion=/);

    const pmA2 = await (
      await app.request("/items/A2?status=all", { headers: { Cookie: pm } })
    ).text();
    assert.match(pmA2, /data-adopt-suggestion="滑动续期 7 天"/);

    // M1.2: Two clarifications produce inline clarification diff & version badges.
    const digest = /name="digest" value="([^"]+)"/.exec(pmA1)?.[1] ?? "";
    assert.ok(digest);
    assert.equal(
      (
        await post(app, pm, "/items/A1/clarifications", {
          digest,
          base: "0",
          body: "锁定 15 分钟。",
        })
      ).status,
      303,
    );
    const firstClarId = (await entries.entriesFor("A1")).at(-1)!.id;
    assert.equal(
      (
        await post(app, pm, "/items/A1/clarifications", {
          digest,
          base: String(firstClarId),
          body: "锁定 30 分钟，支持管理员提前解锁。",
        })
      ).status,
      303,
    );
    // Two follow-up questions trigger multi-question confirm prompt on ack button.
    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          digest,
          body: "追问 1：是否发短信？",
        })
      ).status,
      303,
    );
    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          digest,
          body: "追问 2：是否记录审计日志？",
        })
      ).status,
      303,
    );

    const pmA1After = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: pm } })
    ).text();
    assert.match(pmA1After, /class="clarify-diff"/);
    assert.match(pmA1After, /与上一版澄清对比/);
    assert.match(pmA1After, /tag--version/);
    assert.match(pmA1After, /全部标为已答复（2 条 · 结论不变）/);
    assert.match(pmA1After, /data-confirm="将同时消除当前澄清后的全部 2 条待回复追问/);

    // M1.3: /items/:id/summary returns structured JSON; missing returns 404.
    const summaryRes = await app.request("/items/A1/summary", { headers: { Cookie: pm } });
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      id: string;
      status: string;
      hasClarification: boolean;
      excerpt: string;
    };
    assert.equal(summary.id, "A1");
    assert.equal(summary.status, "clarified");
    assert.equal(summary.hasClarification, true);
    assert.match(summary.excerpt, /锁定 30 分钟/);
    assert.equal(
      (await app.request("/items/NO_SUCH/summary", { headers: { Cookie: pm } })).status,
      404,
    );

    // M1.4: /api/command-index returns items, groups, and documents.
    const cmdRes = await app.request("/api/command-index", { headers: { Cookie: pm } });
    assert.equal(cmdRes.status, 200);
    const cmdData = (await cmdRes.json()) as {
      items: Array<{ id: string }>;
      groups: Array<{ key: string }>;
      documents: Array<{ path: string }>;
    };
    assert.ok(cmdData.items.some((i) => i.id === "A1"));
    assert.ok(cmdData.groups.length >= 1);
    assert.ok(cmdData.documents.some((d) => d.path === "specs/login.md"));

    // M1.5: /docs?q=输错 finds full-text hit in specs/login.md line 3 with <mark> highlight.
    const docsSearchHtml = await (
      await app.request("/docs?q=%E8%BE%93%E9%94%99", { headers: { Cookie: pm } })
    ).text();
    assert.match(docsSearchHtml, /正文全文命中/);
    assert.match(docsSearchHtml, /<mark>输错<\/mark>/);
    assert.match(docsSearchHtml, /path=specs%2Flogin\.md&amp;line=3&amp;end=3#hl/);
  });
});

test("P2 web suite: batch-assign, @username mentions, involvement filter, and multi-format export", async () => {
  await withSite(async ({ app, entries, users }) => {
    const pm = await signIn(app, "pm");
    const dev = await signIn(app, "dev");
    const viewerUser = await users.create({
      username: "guest",
      displayName: "访客",
      role: "viewer",
      passwordHash: await hashPassword("password-1"),
    });
    assert.ok(viewerUser.id > 0);
    const viewer = await signIn(app, "guest");
    const devUser = (await users.byUsername("dev"))!;

    // 1. Batch assign: viewer is 403; PM batch-assigns A1 & A2 to dev, then releases A2.
    assert.equal(
      (
        await post(app, viewer, "/items/batch-assign", {
          item: "A1",
          assigneeId: String(devUser.id),
        })
      ).status,
      403,
    );
    const assignBody = new URLSearchParams();
    assignBody.append("item", "A1");
    assignBody.append("item", "A2");
    assignBody.set("assigneeId", String(devUser.id));
    const assignRes = await app.request("/items/batch-assign?status=all", {
      method: "POST",
      headers: {
        Cookie: pm,
        Origin: ORIGIN,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: assignBody,
    });
    assert.equal(assignRes.status, 303);
    const receiptLoc = assignRes.headers.get("Location") ?? "/";
    const afterAssignHtml = await (
      await app.request(receiptLoc, { headers: { Cookie: pm } })
    ).text();
    assert.match(afterAssignHtml, /已批量指派给 开发 2 条/);
    assert.equal((await entries.assignmentsFor("A1")).at(-1)?.assignee?.username, "dev");
    assert.equal((await entries.assignmentsFor("A2")).at(-1)?.assignee?.username, "dev");

    // 2. @username mentions: highlighted in entry bodies, never in code spans / emails / unknown handles
    const a1PageBefore = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: dev } })
    ).text();
    const digest = /name="digest" value="([^"]+)"/.exec(a1PageBefore)?.[1] ?? "";
    assert.ok(digest);
    assert.equal(
      (
        await post(app, dev, "/items/A1/comments", {
          digest,
          body: "请 @pm 确认，忽略 `@pm`、foo@pm.com 与 @unknown。",
        })
      ).status,
      303,
    );
    const a1Html = await (
      await app.request("/items/A1?status=all", { headers: { Cookie: pm } })
    ).text();
    assert.match(a1Html, /<span class="mention" title="产品">@pm<\/span>/);
    assert.match(a1Html, /<code>@pm<\/code>/);
    assert.doesNotMatch(a1Html, /<span class="mention"[^>]*>@unknown/);

    // 3. Involvement filter: mentioned & participated
    const mentionedHtml = await (
      await app.request("/?status=all&involvement=mentioned", { headers: { Cookie: pm } })
    ).text();
    assert.match(mentionedHtml, /data-item-id="A1"/);
    assert.doesNotMatch(mentionedHtml, /data-item-id="A3"/);
    assert.match(mentionedHtml, /提到我/);

    // 4. Multi-format export endpoints: /export.json, /export.csv, /export.md?mode=full
    const jsonRes = await app.request("/export.json?status=all&involvement=mentioned", {
      headers: { Cookie: pm },
    });
    assert.equal(jsonRes.status, 200);
    assert.match(jsonRes.headers.get("Content-Type") ?? "", /application\/json/);
    const jsonPayload = (await jsonRes.json()) as {
      schemaVersion: number;
      items: Array<{ id: string }>;
    };
    assert.equal(jsonPayload.schemaVersion, 1);
    assert.deepEqual(
      jsonPayload.items.map((i) => i.id),
      ["A1"],
    );

    const csvRes = await app.request("/export.csv?status=all", { headers: { Cookie: pm } });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("Content-Type") ?? "", /text\/csv/);
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.match(csvBuf.toString("utf8"), /编号,分组,标题,严重度/);

    const fullMdRes = await app.request("/export.md?mode=full", { headers: { Cookie: pm } });
    assert.equal(fullMdRes.status, 200);
    assert.match(
      fullMdRes.headers.get("Content-Disposition") ?? "",
      /^attachment; filename="clarifications-full-\d{8}-\d{4}\.md"; filename\*=UTF-8''/,
    );
    assert.ok(
      (fullMdRes.headers.get("Content-Disposition") ?? "").includes(
        encodeURIComponent("规格澄清-自包含-"),
      ),
    );
    const fullMd = await fullMdRes.text();
    assert.match(fullMd, /自包含模式/);
    assert.match(fullMd, /#### 审核意见/);

    const htmlRes = await app.request("/export.html?status=clarified", { headers: { Cookie: pm } });
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get("Content-Type") ?? "", /text\/html/);
    assert.match(
      htmlRes.headers.get("Content-Disposition") ?? "",
      /^attachment; filename="clarifications-filtered-\d{8}-\d{4}\.html"; filename\*=UTF-8''/,
    );
    assert.ok(
      (htmlRes.headers.get("Content-Disposition") ?? "").includes(
        encodeURIComponent("规格澄清-筛选-"),
      ),
    );
    assert.match(htmlRes.headers.get("Content-Security-Policy") ?? "", /default-src 'none'/);
    const htmlExport = await htmlRes.text();
    assert.match(htmlExport, /SPEC-CLARIFY \/ OFFLINE DOSSIER/);
    assert.doesNotMatch(htmlExport, /<script/i);
  });
});

test("HTML export route /export.html inlines local Markdown images as base64 data URIs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sc-export-html-img-"));
  try {
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images", "fig.png"), tinyPng);
    await writeFile(
      join(dir, "review.md"),
      "## 分组\n\n### I1 图片条目\n- 严重度：高\n\n![附图：分支图](images/fig.png)\n",
      "utf8",
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "HTML 图片测试",
        reviews: [{ path: "review.md" }],
        assets: ["images/*"],
      }),
      "utf8",
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const db = await openDatabase(config.databasePath);
    try {
      const users = new UserStore(db);
      await users.create({
        username: "pm",
        displayName: "产品",
        role: "product",
        passwordHash: await hashPassword("password-1"),
      });
      const app = createApp({ config, entries: new EntryStore(db), users });
      const pm = await signIn(app, "pm");
      const res = await app.request("/export.html", { headers: { Cookie: pm } });
      assert.equal(res.status, 200);
      assert.match(
        res.headers.get("Content-Disposition") ?? "",
        /^attachment; filename="clarifications-\d{8}-\d{4}\.html"; filename\*=UTF-8''/,
      );
      assert.ok(
        (res.headers.get("Content-Disposition") ?? "").includes(
          encodeURIComponent("HTML-图片测试-澄清纪要-"),
        ),
      );
      assert.match(res.headers.get("Content-Security-Policy") ?? "", /img-src data:/);
      const html = await res.text();
      assert.ok(
        html.includes(`src="data:image/png;base64,${tinyPng.toString("base64")}"`),
        "expected exported HTML to inline local PNG as data URI",
      );
      assert.ok(html.includes('alt="附图：分支图"'));
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
