import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildExportFilename,
  createExportImageResolver,
  formatTime,
  renderExport,
  renderExportCsv,
  renderExportHtml,
  renderExportHtmlWithMeta,
  renderExportJson,
  renderExportWithMeta,
} from "./export.js";
import { loadProjectConfig, loadWorkspace } from "./project.js";
import { parseMarkdownReview } from "./review/adapters/markdown.js";
import { buildReview } from "./review/model.js";
import type { Entry, ItemActivity, ItemAssignment, Resolution } from "./store/entries.js";
import type { User } from "./store/users.js";

const PM: User = {
  id: 1,
  username: "pm",
  displayName: "产品经理",
  role: "product",
  disabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const DEV: User = {
  id: 2,
  username: "dev",
  displayName: "开发同学",
  role: "engineer",
  disabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function makeFixture() {
  const review = buildReview([
    parseMarkdownReview(
      `## 登录

### L1 密码错误锁定时长
- 严重度：高
- 文档：specs/login.md
- 建议：建议锁定 15 分钟

正文包含“引号”与,逗号。

### L2 会话续期策略
- 严重度：低

默认 7 天是否滑动续期？
`,
      "review.md",
    ),
  ]);
  const l1 = review.items[0]!;
  const entries: Entry[] = [
    {
      id: 1,
      itemId: "L1",
      kind: "clarification",
      author: PM,
      body: '锁定 15 分钟，支持管理员提前解锁。\n第二行补充，含"引号"和,逗号。',
      itemDigest: l1.digest,
      createdAt: "2026-03-01T10:00:00.000Z",
    },
    {
      id: 2,
      itemId: "L1",
      kind: "comment",
      author: DEV,
      body: "@pm 是否区分不同终端？",
      itemDigest: l1.digest,
      needsReply: true,
      createdAt: "2026-03-01T10:05:00.000Z",
    },
    {
      id: 3,
      itemId: "OLD1",
      kind: "clarification",
      author: PM,
      body: "已删除条目的历史结论",
      itemDigest: "old-digest",
      createdAt: "2026-02-01T09:00:00.000Z",
    },
  ];
  const resolutions: Resolution[] = [
    {
      id: 1,
      itemId: "L1",
      clarificationId: 1,
      action: "applied",
      actor: DEV.displayName,
      by: DEV,
      note: "已更新 specs/login.md",
      createdAt: "2026-03-01T11:00:00.000Z",
    },
  ];
  const assignments: ItemAssignment[] = [
    {
      id: 1,
      itemId: "L1",
      assignee: DEV,
      assignedBy: PM,
      createdAt: "2026-03-01T09:50:00.000Z",
    },
  ];
  const activity = new Map<string, ItemActivity>([
    [
      "L1",
      {
        latestClarification: entries[0],
        latestCommentId: 2,
        latestQuestionCommentId: 2,
        latestResolution: resolutions[0],
        latestAssignment: assignments[0],
        entryCount: 2,
        lastActivity: "2026-03-01T10:05:00.000Z",
      },
    ],
  ]);

  return {
    title: "测试项目",
    sources: ["review.md"],
    review,
    entries,
    activity,
    resolutions,
    discussionAcks: [],
    assignments,
    generatedAt: new Date("2026-03-02T00:00:00.000Z"),
  };
}

test("renderExport supports filter echo, enhanced columns, timeline badges, and selfContained mode", () => {
  const input = makeFixture();
  const fullMd = renderExport(input);
  assert.match(
    fullMd,
    /\| 分组 \| 条目数 \| 未澄清 \| 已澄清 \| 需复核 \| 待处理 \| 待回复 \| 已落地 \| 待落地 \|/,
  );
  assert.match(
    fullMd,
    /\| 编号 \| 严重度 \| 标题 \| 负责人 \| 状态 \| 当前澄清 \| 澄清人 \/ 时间 \|/,
  );
  assert.match(fullMd, /\| L1 \| 高 \| 密码错误锁定时长 \| 开发同学 \|/);
  assert.match(fullMd, /产品经理 将条目指派给 开发同学/);
  assert.match(fullMd, /开发同学 评论（待回复）：/);
  assert.match(fullMd, /## 已从审核文档移除的条目[\s\S]*### OLD1/);

  const filtered = renderExportWithMeta({
    ...input,
    filter: { status: "clarified", severity: "高", assignee: "dev" },
  });
  assert.equal(filtered.itemCount, 1);
  assert.match(filtered.markdown, /> 筛选条件：状态=已澄清 · 严重度=高 · 负责人=dev/);
  assert.doesNotMatch(filtered.markdown, /### OLD1/);
  assert.doesNotMatch(filtered.markdown, /\| L2 \|/);

  const selfContainedMd = renderExport({ ...input, selfContained: true });
  assert.match(selfContainedMd, /自包含模式/);
  assert.match(selfContainedMd, /#### 审核意见/);
  assert.match(selfContainedMd, /- \*\*建议\*\*：建议锁定 15 分钟/);
  assert.match(selfContainedMd, /#### 当前澄清/);
  assert.match(selfContainedMd, /#### 记录时间线/);
});

test("renderExportJson produces schemaVersion=1 structured payload with summary, items, and removedItems", () => {
  const input = makeFixture();
  const parsed = JSON.parse(renderExportJson(input)) as {
    schemaVersion: number;
    title: string;
    summary: { total: number; applied: number; awaitingReply: number; unappliedClarified: number };
    items: Array<{
      id: string;
      severity: string | null;
      assignee: { username: string } | null;
      timeline: unknown[];
    }>;
    removedItems: Array<{ id: string }>;
  };
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.title, "测试项目");
  assert.equal(parsed.summary.total, 2);
  assert.equal(parsed.summary.applied, 1);
  assert.equal(parsed.summary.awaitingReply, 1);
  assert.equal(parsed.summary.unappliedClarified, 0);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]?.id, "L1");
  assert.equal(parsed.items[0]?.severity, "高");
  assert.equal(parsed.items[0]?.assignee?.username, "dev");
  assert.ok((parsed.items[0]?.timeline.length ?? 0) >= 4);
  assert.deepEqual(
    parsed.removedItems.map((r) => r.id),
    ["OLD1"],
  );
});

test("renderExportCsv includes UTF-8 BOM and RFC 4180 escaping for quotes, commas, and newlines", () => {
  const input = makeFixture();
  const csv = renderExportCsv(input);
  assert.ok(csv.startsWith("\uFEFF"), "CSV should start with UTF-8 BOM");
  assert.match(
    csv,
    /编号,分组,标题,严重度,状态,待回复,已落地,负责人,最新澄清人,最新澄清时间,最新澄清正文,评论数,落地说明/,
  );
  // Body contains newline, comma, and double quotes -> must be RFC 4180 escaped with ""
  assert.ok(csv.includes('"锁定 15 分钟，支持管理员提前解锁。\n第二行补充，含""引号""和,逗号。"'));
  assert.ok(csv.includes("已更新 specs/login.md"));
});

test("renderExportHtml generates self-contained offline dossier with filter echo, removed appendix, and XSS escaping", () => {
  const input = { ...makeFixture(), severities: ["阻塞", "高", "中", "低"] as const };
  input.review.items[0]!.fields.push({ label: "建议", value: "1) 锁定 15 分钟；2) 记录日志" });
  input.entries.push({
    id: 99,
    itemId: "L2",
    itemDigest: input.review.items[1]!.digest,
    kind: "comment",
    body: '<script>alert(1)</script><img src=x onerror="alert(2)">',
    author: DEV,
    createdAt: "2026-04-02T03:00:00.000Z",
    needsReply: false,
  });

  const result = renderExportHtmlWithMeta(input);
  assert.equal(result.format, "html");
  assert.equal(result.itemCount, 2);
  const html = result.content;
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /SPEC-CLARIFY \/ OFFLINE DOSSIER/);
  assert.match(html, /测试项目 · 澄清纪要/);
  assert.match(html, /class="toc-row"/);
  assert.match(html, /class="field-list"/);
  assert.match(html, /class="tag tag--sev-1"/);
  assert.match(html, /class="tag__dot"/);
  assert.match(html, /产品经理（产品）/);
  assert.match(html, /已从审核文档移除的历史记录（1 条）/);
  assert.match(html, /OLD1/);
  assert.match(html, /已删除条目的历史结论/);
  assert.doesNotMatch(html, /<script[\s>]/i);
  assert.doesNotMatch(html, /<img[^>]+onerror/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const filtered = renderExportHtml({ ...input, filter: { status: "clarified" } });
  assert.match(filtered, /筛选范围：状态=已澄清/);
  assert.doesNotMatch(filtered, /已从审核文档移除的历史记录/);
});

test("renderExportHtmlWithMeta inlines Markdown images via resolveImageDataUri across fields, body, clarification, comments, and removed items", () => {
  const input = makeFixture();
  input.review.items[0]!.fields.push({
    label: "图示",
    value: "1) 首图 ![附图1](fig1.png)；2) 矢量 ![流程图](diagram.svg)",
  });
  input.review.items[0]!.body = "正文附图：\n\n![附图 2：提成计算分支图](fig2.png)";
  input.entries[0]!.body = "澄清附图：![澄清图](clar.png)";
  input.entries[1]!.body = "追问附图：![追问图](comment.png)";
  input.entries[2]!.body = "历史附图：![历史图](old.png)";

  const calls: Array<{ src: string; defaultDocument?: string; reviewSource?: string }> = [];
  const html = renderExportHtml({
    ...input,
    resolveImageDataUri: (src, context) => {
      calls.push({ src, ...context });
      if (src === "diagram.svg") return "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
      return `data:image/png;base64,${Buffer.from(src).toString("base64")}`;
    },
  });

  assert.match(html, /\.prose img,\s*\.prose svg\.export-img-ref\s*\{/);
  assert.match(html, /<img src="data:image\/png;base64,ZmlnMS5wbmc=" alt="附图1">/);
  assert.match(html, /<img src="data:image\/svg\+xml;base64,PHN2Zz48L3N2Zz4=" alt="流程图">/);
  assert.match(
    html,
    /<img src="data:image\/png;base64,ZmlnMi5wbmc=" alt="附图 2：提成计算分支图">/,
  );
  assert.match(html, /<img src="data:image\/png;base64,Y2xhci5wbmc=" alt="澄清图">/);
  assert.match(html, /<img src="data:image\/png;base64,Y29tbWVudC5wbmc=" alt="追问图">/);
  assert.match(html, /<img src="data:image\/png;base64,b2xkLnBuZw==" alt="历史图">/);
  assert.ok(
    calls.some(
      (c) =>
        c.src === "fig2.png" &&
        c.defaultDocument === "specs/login.md" &&
        c.reviewSource === "review.md",
    ),
  );
});

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("createExportImageResolver preloads local, Chinese, /docs/asset, and SVG images while rejecting outside symlinks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sc-export-img-"));
  const outside = await mkdtemp(join(tmpdir(), "sc-export-outside-"));
  try {
    await mkdir(join(dir, "docs", "images"), { recursive: true });
    await mkdir(join(dir, "review-assets"), { recursive: true });
    await writeFile(
      join(dir, "docs", "spec.md"),
      "# Spec\n\n![附图 2](images/附图2.png)\n",
      "utf8",
    );
    await writeFile(join(dir, "docs", "images", "附图2.png"), TINY_PNG);
    await writeFile(
      join(dir, "review-assets", "flow.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
    );
    await writeFile(join(outside, "secret.png"), TINY_PNG);
    await writeFile(join(dir, "docs", "images", "escape.png"), TINY_PNG);

    await writeFile(
      join(dir, "review.md"),
      `## 核对

### R1 附图展示
- 严重度：高
- 文档：docs/spec.md

![附图 2：提成计算分支图](images/附图2.png)

![流程](review-assets/flow.svg)

![越界](images/escape.png)

### R2 仅过滤外条目
- 严重度：低

正文无图。
`,
      "utf8",
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "图片导出测试",
        documents: ["docs/*.md"],
        assets: ["docs/images/*", "review-assets/*"],
        reviews: [{ path: "review.md" }],
      }),
      "utf8",
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);
    // Replace the asset with an outside symlink after workspace load to exercise resolver's own realpath guard.
    await unlink(join(dir, "docs", "images", "escape.png"));
    await symlink(join(outside, "secret.png"), join(dir, "docs", "images", "escape.png"));
    const r1 = workspace.review.items[0]!;
    const entries: Entry[] = [
      {
        id: 1,
        itemId: "R1",
        kind: "comment",
        author: DEV,
        body: "见资源 ![资源图](/docs/asset?path=docs%2Fimages%2F%E9%99%84%E5%9B%BE2.png)",
        itemDigest: r1.digest,
        createdAt: "2026-03-01T10:00:00.000Z",
        needsReply: false,
      },
    ];

    const exportInput = {
      title: config.title,
      sources: workspace.reviews.map((d) => d.path),
      review: workspace.review,
      entries,
      activity: new Map<string, ItemActivity>(),
      generatedAt: new Date("2026-03-02T00:00:00.000Z"),
    };

    const resolveImageDataUri = await createExportImageResolver(dir, workspace, exportInput);
    const html = renderExportHtml({ ...exportInput, resolveImageDataUri });

    const expectedPngUri = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
    const expectedSvgUri = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64")}`;

    // 附图2.png appears twice (item body + comment) -> deduplicated into <defs> + <use>
    assert.equal(html.split(expectedPngUri).length - 1, 1);
    assert.ok(
      html.includes(
        `<svg class="img-defs" aria-hidden="true" focusable="false"><defs><image id="export-img-0" href="${expectedPngUri}" width="1" height="1"/></defs></svg>`,
      ),
    );
    assert.ok(
      html.includes(
        '<svg class="export-img-ref" viewBox="0 0 1 1" width="1" height="1" role="img" aria-label="附图 2：提成计算分支图"><title>附图 2：提成计算分支图</title><use href="#export-img-0"/></svg>',
      ),
    );
    assert.ok(
      html.includes(
        '<svg class="export-img-ref" viewBox="0 0 1 1" width="1" height="1" role="img" aria-label="资源图"><title>资源图</title><use href="#export-img-0"/></svg>',
      ),
    );
    // Single-use image stays as a plain <img>
    assert.ok(html.includes(`<img src="${expectedSvgUri}" alt="流程">`));
    // Symlink pointing outside project root must not be read or inlined.
    assert.ok(html.includes(`<img src="images/escape.png" alt="越界">`));

    // Filtered scope that excludes R1 should not inline R1's images.
    const filteredResolver = await createExportImageResolver(dir, workspace, {
      ...exportInput,
      filter: { severity: "低" },
    });
    assert.equal(
      filteredResolver("images/附图2.png", {
        defaultDocument: "docs/spec.md",
        reviewSource: "review.md",
      }),
      undefined,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("buildExportFilename formats title, deduplication, sanitization, mode tags, and YYYYMMDD-HHmm timestamp", () => {
  const generatedAt = new Date("2026-12-15T03:45:00.000Z");
  const formatted = formatTime(generatedAt.toISOString());
  const match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(formatted);
  assert.ok(match);
  const stamp = `${match[1]}${match[2]}${match[3]}-${match[4]}${match[5]}`;

  assert.deepEqual(
    buildExportFilename({
      title: "销售提成制度",
      format: "html",
      generatedAt,
    }),
    {
      filename: `销售提成制度-澄清纪要-${stamp}.html`,
      asciiFallback: `clarifications-${stamp}.html`,
    },
  );

  // Titles already containing "澄清" avoid duplicating "澄清纪要".
  assert.deepEqual(
    buildExportFilename({
      title: "规格澄清",
      format: "md",
      generatedAt,
      filtered: true,
      selfContained: true,
    }),
    {
      filename: `规格澄清-筛选-自包含-${stamp}.md`,
      asciiFallback: `clarifications-filtered-full-${stamp}.md`,
    },
  );

  // selfContained only applies to md exports.
  assert.deepEqual(
    buildExportFilename({
      title: "规格澄清",
      format: "json",
      generatedAt,
      selfContained: true,
    }),
    {
      filename: `规格澄清-${stamp}.json`,
      asciiFallback: `clarifications-${stamp}.json`,
    },
  );

  // Strips illegal filesystem characters, trailing dots, Windows reserved names, and truncates long titles.
  assert.equal(
    buildExportFilename({
      title: '  /订单:A*B? "V2".... ',
      format: "csv",
      generatedAt,
    }).filename,
    `订单-A-B-V2-澄清纪要-${stamp}.csv`,
  );
  assert.equal(
    buildExportFilename({
      title: "CON",
      format: "html",
      generatedAt,
    }).filename,
    `澄清纪要-${stamp}.html`,
  );
  assert.equal(
    buildExportFilename({
      title: "???...",
      format: "html",
      generatedAt,
    }).filename,
    `澄清纪要-${stamp}.html`,
  );
  const longResult = buildExportFilename({
    title: "超".repeat(80),
    format: "html",
    generatedAt,
  });
  assert.equal(longResult.filename, `${"超".repeat(60)}-澄清纪要-${stamp}.html`);
});

test("renderExportHtml deduplicates repeated base64 images via SVG defs/use and falls back cleanly", () => {
  const input = makeFixture();
  const png320x180 = Buffer.from(TINY_PNG);
  png320x180.writeUInt32BE(320, 16);
  png320x180.writeUInt32BE(180, 20);
  const repeatedPngUri = `data:image/png;base64,${png320x180.toString("base64")}`;
  const repeatedSvgUri = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect width="400" height="200"/></svg>').toString("base64")}`;
  const uniquePngUri = `data:image/png;base64,${Buffer.from("unique").toString("base64")}`;
  const invalidRepeatedUri = `data:image/png;base64,${Buffer.from("not-a-valid-png").toString("base64")}`;

  input.review.items[0]!.body =
    "![图A](shared.png)\n\n![图B](unique.png)\n\n![矢量A](shared.svg)\n\n![坏图1](bad.png)";
  input.review.items[1]!.body =
    "![<script>alert(1)</script>](shared.png)\n\n![矢量B](shared.svg)\n\n![坏图2](bad.png)";
  input.entries[0]!.body = "澄清引用：![图C](shared.png)";

  const map: Record<string, string> = {
    "shared.png": repeatedPngUri,
    "shared.svg": repeatedSvgUri,
    "unique.png": uniquePngUri,
    "bad.png": invalidRepeatedUri,
  };
  const html = renderExportHtml({
    ...input,
    resolveImageDataUri: (src) => map[src],
  });

  // Repeated valid PNG (4 uses: L1 body, L2 body, L1 latestClarification + timeline) and SVG (2 uses) emit their base64 payload only once in <defs>.
  assert.equal(html.split(repeatedPngUri).length - 1, 1);
  assert.equal(html.split(repeatedSvgUri).length - 1, 1);
  assert.equal(html.split('<use href="#export-img-0"/>').length - 1, 4);
  assert.equal(html.split('<use href="#export-img-1"/>').length - 1, 2);
  assert.ok(html.includes('viewBox="0 0 320 180" width="320" height="180"'));
  assert.ok(html.includes('viewBox="0 0 400 200" width="400" height="200"'));
  assert.ok(html.includes('aria-label="&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.doesNotMatch(html, /<script[\s>]/i);

  // Single-use image and unparseable repeated image fall back to native <img>.
  assert.ok(html.includes(`<img src="${uniquePngUri}" alt="图B">`));
  assert.equal(html.split(invalidRepeatedUri).length - 1, 2);

  // No repeated images -> no <svg class="img-defs"> emitted.
  const singleOnlyHtml = renderExportHtml({
    ...makeFixture(),
    resolveImageDataUri: () => uniquePngUri,
  });
  assert.doesNotMatch(singleOnlyHtml, /class="img-defs"/);
});
