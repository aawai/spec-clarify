import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDocumentRenderer,
  createReviewRenderer,
  type DocHeading,
  type RefEnv,
} from "./markdown.js";

const documents = new Map([
  ["prd/login.md", 200],
  ["prd/account.md", 300],
  ["规格/任务.md", 50],
  ["a/dup.md", 10],
  ["b/dup.md", 10],
]);
const resolve: RefEnv["resolve"] = (name) => {
  const exact = documents.get(name);
  if (exact) return { path: name, lineCount: exact };
  const matches = [...documents].filter(([path]) => path.endsWith(`/${name}`));
  const [match] = matches;
  return matches.length === 1 && match ? { path: match[0], lineCount: match[1] } : undefined;
};
const md = createReviewRenderer();
const links = (text: string, defaultDocument?: string, compactDocument?: string) =>
  [
    ...md
      .renderInline(text, { defaultDocument, compactDocument, resolve })
      .matchAll(/<a href="([^"]+)" class="ref"(?: title="[^"]*")?>([^<]+)<\/a>/g),
  ].map(([, href = "", label]) => {
    const params = new URL(href.replaceAll("&amp;", "&"), "http://x").searchParams;
    return `${label} -> ${params.get("path")}:${params.get("line")}-${params.get("end")}`;
  });

test("bare line references follow the last explicit file until a ；-clause ends", () => {
  assert.deepEqual(links(":7；account.md:110、:222；图@:23", "prd/login.md"), [
    "prd/login.md:7 -> prd/login.md:7-7",
    "account.md:110 -> prd/account.md:110-110",
    "prd/account.md:222 -> prd/account.md:222-222",
    "图@prd/login.md:23 -> prd/login.md:23-23",
  ]);
});

test("compactDocument shortens baseline refs to the default document while keeping cross-doc and revision labels", () => {
  assert.deepEqual(links(":7；account.md:110；图@login.md:23", "prd/login.md", "prd/login.md"), [
    ":7 -> prd/login.md:7-7",
    "account.md:110 -> prd/account.md:110-110",
    "图@:23 -> prd/login.md:23-23",
  ]);
  const rendered = md.renderInline("见 :7 与 v1/login.md:9", {
    defaultDocument: "prd/login.md",
    compactDocument: "prd/login.md",
    resolve: (name: string) => {
      if (name === "prd/login.md") return { path: "prd/login.md", lineCount: 200, title: "登录" };
      if (name === "v1/login.md") {
        return {
          path: "prd/v1/login.md",
          lineCount: 200,
          title: "登录（V1）",
          revision: { id: "v1", basePath: "prd/login.md" },
        };
      }
      return undefined;
    },
  });
  assert.match(rendered, /class="ref" title="登录（prd\/login\.md） 第 7 行">:7<\/a>/);
  assert.match(
    rendered,
    /class="ref" title="登录（V1）（prd\/v1\/login\.md） 第 9 行">登录（V1）:9<\/a>/,
  );
});

test("、-continued numbers and ranges link to the same file", () => {
  assert.deepEqual(links("图@:50–74、120", "prd/account.md"), [
    "图@prd/account.md:50–74 -> prd/account.md:50-74",
    "prd/account.md:120 -> prd/account.md:120-120",
  ]);
});

test("resolves paths, non-ASCII names and file names written right after other text", () => {
  assert.deepEqual(links("见规格/任务.md:3，另见login.md:4"), [
    "规格/任务.md:3 -> 规格/任务.md:3-3",
    "login.md:4 -> prd/login.md:4-4",
  ]);
});

test("leaves clock times, URLs, ambiguous or unknown files and out-of-range lines as text", () => {
  assert.deepEqual(links("创建于 2026-11-04 18:04:38", "prd/login.md"), []);
  assert.deepEqual(links("http://host:8080/x", "prd/login.md"), []);
  assert.deepEqual(links("dup.md:3、other.md:3、login.md:999"), []);
  assert.deepEqual(links(":12 无默认文件"), []);
  assert.deepEqual(links("`login.md:5`"), []);
});

test("collects the references it links, in text order", () => {
  const env: RefEnv = { defaultDocument: "prd/login.md", resolve, refs: [] };
  md.render("account.md:110 vs :7–9、12；login.md:999\n\n见 :3", env);
  assert.deepEqual(env.refs, [
    { path: "prd/account.md", start: 110, end: 110 },
    { path: "prd/account.md", start: 7, end: 9 },
    { path: "prd/account.md", start: 12, end: 12 },
    { path: "prd/login.md", start: 3, end: 3 },
  ]);
});

test("highlights the innermost blocks of the requested lines and anchors the first", () => {
  const source = "# 标题\n\n- 第一项\n- 第二项\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
  const renderer = createDocumentRenderer({ trustHtml: false });
  const rendered = renderer.render(source, { highlight: { start: 4, end: 4 } });
  assert.match(rendered, /<li data-line="4" class="hl" id="hl">/);
  assert.doesNotMatch(rendered, /<ul[^>]*class="hl"/);
  assert.equal(rendered.match(/class="hl"/g)?.length, 1);
  const row = renderer.render(source, { highlight: { start: 8, end: 8 } });
  assert.match(row, /<tr data-line="8" class="hl" id="hl">/);
});

test("raw HTML in documents is rendered only when the documents are trusted", () => {
  const source = '<font color="red">红</font>\n\n<img src="x" onerror="alert(1)">\n';
  assert.doesNotMatch(
    createDocumentRenderer({ trustHtml: false }).render(source, {}),
    /<img|<font/,
  );
  assert.match(
    createDocumentRenderer({ trustHtml: true }).render(source, {}),
    /<font color="red">/,
  );
});

test("links revision paths with line numbers and bare document paths including @/ prefix", () => {
  const revDocs = new Map<
    string,
    { path: string; lineCount: number; revision?: { id: string; basePath: string } }
  >([
    ["prd/account.md", { path: "prd/account.md", lineCount: 100 }],
    [
      "prd/v1/account.md",
      {
        path: "prd/v1/account.md",
        lineCount: 120,
        revision: { id: "v1", basePath: "prd/account.md" },
      },
    ],
  ]);
  const resolveRev: RefEnv["resolve"] = (name) => revDocs.get(name);
  const env: RefEnv = { resolve: resolveRev, refs: [] };
  const rendered = md.renderInline(
    "见 prd/v1/account.md:20，另参见 prd/v1/account.md 与 @/prd/v1/account.md，忽略 `prd/v1/account.md` 与 https://example.com/prd/v1/account.md",
    env,
  );
  assert.deepEqual(env.refs, [{ path: "prd/v1/account.md", start: 20, end: 20 }]);
  const anchors = [
    ...rendered.matchAll(/<a href="([^"]+)" class="ref"(?: title="[^"]*")?>([^<]+)<\/a>/g),
  ].map(([, href = "", label]) => `${label} -> ${href.replaceAll("&amp;", "&")}`);
  assert.deepEqual(anchors, [
    "prd/v1/account.md:20 -> /docs/view?path=prd%2Faccount.md&rev=v1&line=20&end=20#hl",
    "prd/v1/account.md -> /docs/view?path=prd%2Faccount.md&rev=v1",
    "prd/v1/account.md -> /docs/view?path=prd%2Faccount.md&rev=v1",
  ]);
});

test("rewrites standard Markdown asset images/links and auto-recognizes backtick and plain-text asset paths", () => {
  const assets = [
    {
      path: "specs/reports/月度汇总报表.pdf",
      kind: "browser" as const,
      inline: true,
    },
    { path: "specs/reports/image 1.png", kind: "image" as const, inline: true },
    { path: "specs/reports/明细模板.xlsx", kind: "download" as const, inline: false },
  ];
  const resolveAsset = (raw: string) => {
    const cleaned = raw.replace(/^@\/|^\.\//, "");
    const decoded = cleaned.includes("%") ? decodeURIComponent(cleaned) : cleaned;
    return assets.find((a) => a.path === decoded || a.path.endsWith(`/${decoded}`));
  };
  const docRenderer = createDocumentRenderer({ trustHtml: false });
  const source = [
    "本文档转写自 `specs/reports/月度汇总报表.pdf`（共 19 页）。",
    "",
    "附图 1：总体流程图（原图见 `specs/reports/image 1.png`）",
    "",
    "另见模板 `specs/reports/明细模板.xlsx` 与纯文本 specs/reports/月度汇总报表.pdf#page=3。",
    "",
    "标准图片：![流程图](<specs/reports/image 1.png>) 与 [原件 PDF](specs/reports/月度汇总报表.pdf#page=2)",
    "",
    "```",
    "specs/reports/image 1.png",
    "```",
    "",
    "外链不误匹配：https://example.com/specs/reports/image 1.png",
  ].join("\n");

  const html = docRenderer.render(source, {
    currentDocument: "specs/reports/report.md",
    assets,
    resolveAsset,
  });

  // Backtick PDF -> open link with badge (not image viewer)
  assert.match(
    html,
    /<a href="\/docs\/asset\?path=specs%2Freports%2F%E6%9C%88%E5%BA%A6%E6%B1%87%E6%80%BB%E6%8A%A5%E8%A1%A8\.pdf" class="asset-ref" target="_blank" rel="noopener noreferrer"><code>specs\/reports\/月度汇总报表\.pdf<\/code><span class="asset-ref__badge">打开<\/span><\/a>/,
  );
  // Backtick PNG -> open link (with image viewer marker) + inline image preview at end of paragraph
  assert.match(
    html,
    /<a href="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" class="asset-ref" target="_blank" rel="noopener noreferrer" data-image-viewer=""><code>specs\/reports\/image 1\.png<\/code><span class="asset-ref__badge">打开<\/span><\/a>）<span class="asset-preview"><a class="asset-image-link" href="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" target="_blank" rel="noopener noreferrer" title="查看大图" data-image-viewer=""><img src="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" alt="image 1\.png" loading="lazy"><\/a><\/span>/,
  );
  // Backtick XLSX -> download link without target=_blank or image viewer
  assert.match(
    html,
    /<a href="\/docs\/asset\?path=specs%2Freports%2F%E6%98%8E%E7%BB%86%E6%A8%A1%E6%9D%BF\.xlsx" class="asset-ref"><code>specs\/reports\/明细模板\.xlsx<\/code><span class="asset-ref__badge">下载<\/span><\/a>/,
  );
  // Plain text PDF with fragment
  assert.match(
    html,
    /href="\/docs\/asset\?path=specs%2Freports%2F%E6%9C%88%E5%BA%A6%E6%B1%87%E6%80%BB%E6%8A%A5%E8%A1%A8\.pdf#page=3" class="asset-ref" target="_blank" rel="noopener noreferrer">specs\/reports\/月度汇总报表\.pdf#page=3<span class="asset-ref__badge">打开<\/span><\/a>/,
  );
  // Standard Markdown image & link rewritten
  assert.match(
    html,
    /<a class="asset-image-link" href="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" target="_blank" rel="noopener noreferrer" title="查看大图" data-image-viewer=""><img src="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" alt="流程图" loading="lazy"><\/a>/,
  );
  assert.match(
    html,
    /<a href="\/docs\/asset\?path=specs%2Freports%2F%E6%9C%88%E5%BA%A6%E6%B1%87%E6%80%BB%E6%8A%A5%E8%A1%A8\.pdf#page=2" target="_blank" rel="noopener noreferrer">原件 PDF<\/a>/,
  );
  // Fenced code block stays literal (no asset-ref inside <pre><code>)
  assert.match(html, /<pre><code[^>]*>specs\/reports\/image 1\.png\n<\/code><\/pre>/);
  // External URL is not mis-linked
  assert.match(html, /外链不误匹配：https:\/\/example\.com\/specs\/reports\/image 1\.png/);

  // Deduplicates repeated image references within one paragraph
  const dedup = docRenderer.render("见 `specs/reports/image 1.png` 与 specs/reports/image 1.png", {
    currentDocument: "specs/reports/report.md",
    assets,
    resolveAsset,
  });
  assert.equal(dedup.match(/class="asset-preview"/g)?.length, 1);

  // Also works in review renderer alongside .md line refs
  const reviewHtml = md.renderInline("详见 login.md:3 及 `specs/reports/image 1.png`", {
    defaultDocument: "prd/login.md",
    resolve,
    assets,
    resolveAsset,
  });
  assert.match(reviewHtml, /class="ref" title="prd\/login\.md 第 3 行">login\.md:3<\/a>/);
  assert.match(reviewHtml, /class="asset-preview"/);

  // Supports Windows backslashes, query strings, and query + fragment combinations
  const compatHtml = docRenderer.render(
    [
      "![反斜杠](specs\\reports\\image.png)",
      "![带空格和查询串](<specs\\reports\\image 1.png?v=2>)",
      "![仅查询串](specs/reports/image.png?x-oss-process=resize)",
      "[带查询和页码](specs/reports/月度汇总报表.pdf?dl=1#page=3)",
      "行内代码：`specs\\reports\\image.png?v=1`",
    ].join("\n\n"),
    {
      currentDocument: "specs/reports/report.md",
      assets: [
        ...assets,
        { path: "specs/reports/image.png", kind: "image" as const, inline: true },
      ],
      resolveAsset: (name: string) => {
        const decoded = decodeURIComponent(name.replace(/^@\//, ""));
        return [
          ...assets,
          { path: "specs/reports/image.png", kind: "image" as const, inline: true },
        ].find((a) => a.path === decoded || a.path.endsWith(`/${decoded}`));
      },
    },
  );
  assert.equal(
    compatHtml.match(/src="\/docs\/asset\?path=specs%2Freports%2Fimage\.png"/g)?.length,
    3,
  );
  assert.match(
    compatHtml,
    /src="\/docs\/asset\?path=specs%2Freports%2Fimage\+1\.png" alt="带空格和查询串"/,
  );
  assert.match(
    compatHtml,
    /href="\/docs\/asset\?path=specs%2Freports%2F%E6%9C%88%E5%BA%A6%E6%B1%87%E6%80%BB%E6%8A%A5%E8%A1%A8\.pdf#page=3" target="_blank" rel="noopener noreferrer">带查询和页码<\/a>/,
  );
});

test("extracts h1-h3 headings for document TOC and keeps stable heading id alongside #hl anchor", () => {
  const renderer = createDocumentRenderer({ trustHtml: false });
  const source = "# 概览\n\n## `Auth` 流程\n\n正文\n\n### 锁定策略\n\n#### 四级不收录\n";
  const headings: DocHeading[] = [];
  const html = renderer.render(source, { highlight: { start: 3, end: 3 }, headings });
  assert.deepEqual(headings, [
    { level: 1, text: "概览", id: "sec-1", line: 1 },
    { level: 2, text: "Auth 流程", id: "sec-3", line: 3 },
    { level: 3, text: "锁定策略", id: "sec-7", line: 7 },
  ]);
  assert.match(html, /<h1 data-line="1" id="sec-1">概览<\/h1>/);
  assert.match(
    html,
    /<h2 data-line="3" class="hl" id="sec-3"><span id="hl" class="hl-anchor" aria-hidden="true"><\/span><code>Auth<\/code> 流程<\/h2>/,
  );
  assert.match(html, /<h3 data-line="7" id="sec-7">锁定策略<\/h3>/);
});

test("wraps tables in horizontal scroll container while preserving data-line and row highlight", () => {
  const renderer = createDocumentRenderer({ trustHtml: false });
  const source = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
  const html = renderer.render(source, { highlight: { start: 3, end: 3 } });
  assert.match(
    html,
    /<div class="doc-table-block" data-line="1"><div class="doc-table-scroll"><table data-line="1">/,
  );
  assert.match(html, /<tr data-line="3" class="hl" id="hl">/);
  assert.match(html, /<\/table><\/div><\/div>/);
});

test("review renderer wraps tables in horizontal scroll container", () => {
  const renderer = createReviewRenderer();
  const source = "| 方案 | 说明 |\n| --- | --- |\n| A | 扩展现有表 |\n";
  const html = renderer.render(source, { resolve });
  assert.match(html, /<div class="doc-table-block"><div class="doc-table-scroll"><table>/);
  assert.match(html, /<\/table><\/div><\/div>/);
});

test("review document renderer links per-item refs, item headings, status chips and related IDs without polluting TOC", () => {
  const renderer = createDocumentRenderer({ trustHtml: false, linkRefs: true });
  const source = [
    "# 产品审核",
    "",
    "## 登录",
    "",
    "### L1 锁定时长未定义",
    "",
    "- 严重度：高",
    "- 文档：prd/login.md",
    "- 相关：L2、UNKNOWN",
    "",
    ":7 规定锁定，见 account.md:10。",
  ].join("\n");
  const headings: DocHeading[] = [];
  const html = renderer.render(source, {
    headings,
    resolve,
    defaultDocumentForLine: (line: number) =>
      line >= 5 && line <= 11 ? "prd/login.md" : undefined,
    compactDocumentForLine: (line: number) =>
      line >= 5 && line <= 11 ? "prd/login.md" : undefined,
    reviewItems: [
      {
        id: "L1",
        line: 5,
        endLine: 11,
        defaultDocument: "prd/login.md",
        status: "open",
        statusLabel: "未澄清",
      },
    ],
    knownItemIds: new Set(["L1", "L2"]),
  });

  // TOC keeps clean heading text without status chip text
  assert.deepEqual(headings, [
    { level: 1, text: "产品审核", id: "sec-1", line: 1 },
    { level: 2, text: "登录", id: "sec-3", line: 3 },
    { level: 3, text: "L1 锁定时长未定义", id: "sec-5", line: 5 },
  ]);
  // Heading ID + status link
  assert.match(
    html,
    /<h3 data-line="5" id="sec-5"><a href="\/items\/L1" class="tag tag--id doc-item-id" data-item-preview="L1" title="查看待澄清项 L1">L1<\/a> 锁定时长未定义<a href="\/items\/L1" class="doc-item-status" title="打开待澄清项 L1"><span class="tag tag--open"><span class="tag__dot" aria-hidden="true"><\/span>未澄清<\/span><\/a><\/h3>/,
  );
  // Document path, related item ID, and compact/explicit line refs are linked
  assert.match(
    html,
    /文档：<a href="\/docs\/view\?path=prd%2Flogin\.md" class="ref">prd\/login\.md<\/a>/,
  );
  assert.match(
    html,
    /相关：<a href="\/items\/L2" class="tag tag--id" data-item-preview="L2" title="查看待澄清项 L2">L2<\/a>、UNKNOWN/,
  );
  assert.match(
    html,
    /href="\/docs\/view\?path=prd%2Flogin\.md&amp;line=7&amp;end=7#hl" class="ref" title="prd\/login\.md 第 7 行">:7<\/a>/,
  );
  assert.match(
    html,
    /href="\/docs\/view\?path=prd%2Faccount\.md&amp;line=10&amp;end=10#hl" class="ref" title="prd\/account\.md 第 10 行">account\.md:10<\/a>/,
  );
});

test("resets clause context on trailing semicolons, supports comma lists, and degrades non-image ![]() links", () => {
  const docs = new Map([
    ["specs/a.md", { path: "specs/a.md", lineCount: 20, title: "A文档" }],
    ["specs/b.md", { path: "specs/b.md", lineCount: 20, title: "B文档" }],
  ]);
  const md = createReviewRenderer();
  const refs: Array<{ path: string; start: number; end: number }> = [];
  const html = md.render("见 specs/b.md:2, 5；**重点** :3 与 ![规格附件](specs/manual.pdf)", {
    defaultDocument: "specs/a.md",
    resolve: (name: string) => docs.get(name),
    refs,
    assets: [{ path: "specs/manual.pdf", kind: "document", mime: "application/pdf", inline: true }],
    resolveAsset: (name: string) =>
      name === "specs/manual.pdf"
        ? { path: "specs/manual.pdf", kind: "document", mime: "application/pdf", inline: true }
        : undefined,
  });
  assert.deepEqual(refs, [
    { path: "specs/b.md", start: 2, end: 2 },
    { path: "specs/b.md", start: 5, end: 5 },
    { path: "specs/a.md", start: 3, end: 3 },
  ]);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /href="\/docs\/asset\?path=specs%2Fmanual\.pdf"/);
});

test("splitInlineLists splits top-level numbered paragraphs while preserving refs, inline markup, blockquotes, and native lists", () => {
  const docs = new Map([["specs/a.md", { path: "specs/a.md", lineCount: 20, title: "A文档" }]]);
  const defaultMd = createReviewRenderer();
  const splitMd = createReviewRenderer({ splitInlineLists: true });
  const source = [
    "**现状**：1) 第 :2 行要求唯一。2) 第 :4 行未校验。",
    "",
    "**待确认：** 1) 是否拦截？2) 是否提示？",
    "",
    "> 引用：1) 引用块不拆分。2) 保持原样。",
    "",
    "1. 标准列表一",
    "2. 标准列表二",
  ].join("\n");

  const defaultHtml = defaultMd.render(source, {
    defaultDocument: "specs/a.md",
    resolve: (name: string) => docs.get(name),
  });
  assert.doesNotMatch(defaultHtml, /<ol class="field-list">/);

  const refs: Array<{ path: string; start: number; end: number }> = [];
  const html = splitMd.render(source, {
    defaultDocument: "specs/a.md",
    resolve: (name: string) => docs.get(name),
    refs,
  });

  assert.deepEqual(refs, [
    { path: "specs/a.md", start: 2, end: 2 },
    { path: "specs/a.md", start: 4, end: 4 },
  ]);
  assert.match(html, /<p class="field-list__lead"><strong>现状<\/strong>：<\/p>/);
  assert.match(html, /<p class="field-list__lead"><strong>待确认：<\/strong><\/p>/);
  assert.match(html, /<ol class="field-list">/);
  assert.match(
    html,
    /<li class="field-list__item">\s*<span class="field-list__index mono">1\)<\/span><span class="field-list__text">第 <a href="\/docs\/view\?path=specs%2Fa\.md&amp;line=2&amp;end=2#hl" class="ref" title="A文档（specs\/a\.md） 第 2 行">A文档:2<\/a> 行要求唯一。<\/span><\/li>/,
  );
  assert.match(
    html,
    /<blockquote>\s*<p>引用：1\) 引用块不拆分。2\) 保持原样。<\/p>\s*<\/blockquote>/,
  );
  assert.match(html, /<ol>\s*<li>标准列表一<\/li>\s*<li>标准列表二<\/li>\s*<\/ol>/);
});

test("wraps fenced code blocks with data-code-block and tables with data-table-scroll", () => {
  const md = createReviewRenderer();
  const rendered = md.render(
    ["```ts", 'const x = "<script>";', "```", "", "| A | B |", "| - | - |", "| 1 | 2 |"].join("\n"),
    { resolve: () => undefined },
  );
  assert.match(
    rendered,
    /<div class="code-block" data-code-block data-lang="ts"><pre><code class="language-ts">const x = &quot;&lt;script&gt;&quot;;\n<\/code><\/pre>\s*<\/div>/,
  );
  assert.match(rendered, /<div class="doc-table-block"><div class="doc-table-scroll"><table>/);
});
