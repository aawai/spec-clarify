import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadProjectConfig, loadWorkspace } from "../project.js";
import { buildExcerpts } from "./excerpt.js";
import {
  renderSafeCodeHtmlText,
  renderSafeInlineHtmlText,
  stripInlineHtmlForTitle,
} from "./inline-html.js";
import { createDocumentRenderer, createReviewRenderer, type DocHeading } from "./markdown.js";

test("renders safe inline HTML formatting in untrusted documents and review text", () => {
  const docMd = createDocumentRenderer({ trustHtml: false });
  const reviewMd = createReviewRenderer();

  const colored =
    '<font style="color:rgb(223, 42, 63);">必填</font> 与 <span style="background-color:#fff3b0;">高亮</span>';
  for (const md of [docMd, reviewMd]) {
    const html = md.renderInline(colored, {});
    assert.match(html, /<span class="md-fmt" style="color:rgb\(223, 42, 63\)">必填<\/span>/);
    assert.match(
      html,
      /<span class="md-fmt md-fmt--bg" style="background-color:light-dark\(rgb\(255, 243, 176\), rgba\(255, 243, 176, 0\.28\)\)">高亮<\/span>/,
    );
  }

  const semantic =
    "<u>下划线</u>、H<sub>2</sub>O、x<sup>2</sup>、<mark>重点</mark>、<del>旧</del>、A<br>B";
  assert.equal(
    reviewMd.renderInline(semantic, {}),
    "<u>下划线</u>、H<sub>2</sub>O、x<sup>2</sup>、<mark>重点</mark>、<del>旧</del>、A<br>B",
  );
});

test("omits neutral dark ink and default white paper for dark-mode legibility and lifts dark chromatic colors", () => {
  const md = createDocumentRenderer({ trustHtml: false });

  // Yuque/Feishu default near-black text and white background unwrap cleanly without hardcoding black/white
  assert.equal(
    md.renderInline(
      '<font style="color:rgb(13, 13, 13);background-color:rgb(255, 255, 255);">业务背景</font>',
      {},
    ),
    "业务背景",
  );
  assert.equal(
    md.renderInline('<font style="color:rgb(0, 0, 0);">合同终止日期</font>', {}),
    "合同终止日期",
  );

  // Dark chromatic colors get a light-dark() contrast lift for dark mode
  const darkBlue = md.renderInline('<font style="color:#003399;">深蓝</font>', {});
  assert.match(darkBlue, /color:light-dark\(rgb\(0, 51, 153\), rgb\(/);
});

test("blocks unsafe HTML tags, disallowed attributes, dangerous CSS, and preserves code spans", () => {
  const md = createReviewRenderer();

  assert.doesNotMatch(
    md.renderInline('<img src="x" onerror="alert(1)"><script>alert(1)</script>', {}),
    /<img|<script/,
  );
  // Disallowed attributes such as class or onclick reject the whole tag and keep it escaped
  assert.match(
    md.renderInline('<span class="review-raw-bad">x</span>', {}),
    /&lt;span class=&quot;review-raw-bad&quot;&gt;x&lt;\/span&gt;/,
  );
  assert.match(
    md.renderInline('<font onclick="alert(1)" color="red">x</font>', {}),
    /&lt;font onclick=&quot;alert\(1\)&quot; color=&quot;red&quot;&gt;/,
  );
  assert.match(
    md.renderInline('<span style="background:url(javascript:alert(1))">x</span>', {}),
    /&lt;span style=&quot;background:url\(javascript:alert\(1\)\)&quot;&gt;/,
  );
  // Unsafe / unclosed / simple HTML tags inside inline code spans stay literal escaped
  assert.equal(
    md.renderInline("`<script>alert(1)</script>`", {}),
    "<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>",
  );
  assert.equal(
    md.renderInline('`<font onclick="alert(1)" color="red">code</font>`', {}),
    "<code>&lt;font onclick=&quot;alert(1)&quot; color=&quot;red&quot;&gt;code&lt;/font&gt;</code>",
  );
  assert.equal(
    md.renderInline('`<span class="bad">code</span>`', {}),
    "<code>&lt;span class=&quot;bad&quot;&gt;code&lt;/span&gt;</code>",
  );
  assert.equal(
    md.renderInline('`<font color="red">unclosed`', {}),
    "<code>&lt;font color=&quot;red&quot;&gt;unclosed</code>",
  );
  assert.equal(
    md.renderInline("`<br>` 与 `<b>bold</b>` 与 `**kwargs`", {}),
    "<code>&lt;br&gt;</code> 与 <code>&lt;b&gt;bold&lt;/b&gt;</code> 与 <code>**kwargs</code>",
  );
});

test("renders paired styled HTML tags and bold wrappers inside inline code while preserving refs, assets, and TOC", () => {
  const docMd = createDocumentRenderer({ trustHtml: false });
  const trustedDocMd = createDocumentRenderer({ trustHtml: true });
  const reviewMd = createReviewRenderer();

  // Neutral dark ink unwraps cleanly in inline code (paragraphs and tables)
  for (const md of [docMd, trustedDocMd, reviewMd]) {
    assert.equal(
      md.renderInline('默认导出为 `<font style="color:rgb(34, 34, 34);">.xlsx</font>` 格式', {}),
      "默认导出为 <code>.xlsx</code> 格式",
    );
    assert.equal(
      md.renderInline(
        '使用 `<font style="color:rgb(13, 13, 13);">localStorage.removeItem(key)</font>` 严禁使用 `**<font style="color:rgb(13, 13, 13);">clear()</font>**`',
        {},
      ),
      "使用 <code>localStorage.removeItem(key)</code> 严禁使用 <code><strong>clear()</strong></code>",
    );
    assert.equal(
      md.renderInline('`<font style="color:rgb(13, 13, 13);">**clear()**</font>`', {}),
      "<code><strong>clear()</strong></code>",
    );
    assert.equal(
      md.renderInline('`<font style="color:rgb(223, 42, 63);">.xlsx</font>`', {}),
      '<code><span class="md-fmt" style="color:rgb(223, 42, 63)">.xlsx</span></code>',
    );
    assert.equal(
      md.renderInline('`<font color="red">code</font>`', {}),
      '<code><span class="md-fmt" style="color:rgb(255, 0, 0)">code</span></code>',
    );
    assert.equal(
      md.renderInline('`<span style="background-color:#fff3b0;">key</span>`', {}),
      '<code><span class="md-fmt md-fmt--bg" style="background-color:light-dark(rgb(255, 243, 176), rgba(255, 243, 176, 0.28))">key</span></code>',
    );
    // Generics and unsafe tags nested inside a valid styled font stay escaped
    assert.equal(
      md.renderInline(
        '`<font style="color:rgb(34, 34, 34);">Array<T> & <script>x</script></font>`',
        {},
      ),
      "<code>Array&lt;T&gt; &amp; &lt;script&gt;x&lt;/script&gt;</code>",
    );
  }

  // Table cell inline code renders cleanly
  const tableHtml = docMd.render(
    '| 字段 | 备注 |\n| --- | --- |\n| 创建时间 | 格式：`<font style="color:rgb(34, 34, 34);">YYYY-MM-DD HH:mm:ss</font>` |\n',
    {},
  );
  assert.match(tableHtml, /<td>格式：<code>YYYY-MM-DD HH:mm:ss<\/code><\/td>/);

  // Colored inline code must NOT trigger linkRefs inside code spans
  const refHtml = reviewMd.renderInline('`<font color="red">login.md:5</font>`', {
    resolve: (name: string) =>
      name === "login.md" ? { path: "specs/login.md", lineCount: 20 } : undefined,
  });
  assert.equal(
    refHtml,
    '<code><span class="md-fmt" style="color:rgb(255, 0, 0)">login.md:5</span></code>',
  );

  // Neutral-ink inline code wrapping an asset path still auto-links via linkAssets
  const asset = { path: "specs/image.png", kind: "image" as const, inline: true };
  const assetHtml = docMd.render(
    '原图见 `<font style="color:rgb(34, 34, 34);">specs/image.png</font>`',
    {
      currentDocument: "specs/prd.md",
      assets: [asset],
      resolveAsset: (name: string) => (name === "specs/image.png" ? asset : undefined),
    },
  );
  assert.match(assetHtml, /class="asset-ref"[^>]*><code>specs\/image\.png<\/code>/);

  // TOC heading text stays clean when inline code contains styled font tags
  const headings: DocHeading[] = [];
  docMd.render('## `<font style="color:rgb(34, 34, 34);">Auth</font>` 流程\n', { headings });
  assert.deepEqual(
    headings.map((h) => h.text),
    ["Auth 流程"],
  );
});

test("renders paired styled HTML inside indented code blocks while keeping fenced code blocks literal", () => {
  const docMd = createDocumentRenderer({ trustHtml: false });
  const trustedDocMd = createDocumentRenderer({ trustHtml: true });
  const indentedSource = [
    "##### 数据列表",
    '    数据列表支持用户通过**<font style="color:rgb(31, 35, 41);background-color:rgba(0, 0, 0, 0);">拖拽表头列与列之间的分隔线</font>**，实时调整该列的显示宽度。',
    "    底部分页：展示“共 N 条”与当前页码。",
  ].join("\n");

  for (const md of [docMd, trustedDocMd]) {
    const html = md.render(indentedSource, { highlight: { start: 2, end: 2 } });
    assert.match(
      html,
      /<pre data-line="2" class="hl" id="hl"><code>数据列表支持用户通过<strong>拖拽表头列与列之间的分隔线<\/strong>，实时调整该列的显示宽度。\n底部分页：展示“共 N 条”与当前页码。\n<\/code><\/pre>/,
    );
  }

  // Plain indented code without styled tags stays escaped verbatim
  const plainIndented = "    const x = a < b && c > d;\n    <div>raw</div>\n";
  assert.match(
    docMd.render(plainIndented, {}),
    /<pre data-line="1"><code>const x = a &lt; b &amp;&amp; c &gt; d;\n&lt;div&gt;raw&lt;\/div&gt;\n<\/code><\/pre>/,
  );

  // Fenced code blocks always stay strictly literal even when containing <font>
  const fencedSource = '```html\n<font style="color:rgb(34, 34, 34);">.xlsx</font>\n```\n';
  for (const md of [docMd, trustedDocMd]) {
    assert.match(
      md.render(fencedSource, {}),
      /<pre><code data-line="1" class="language-html">&lt;font style=&quot;color:rgb\(34, 34, 34\);&quot;&gt;\.xlsx&lt;\/font&gt;\n<\/code><\/pre>/,
    );
  }
});

test("recovers CommonMark bold markers blocked by adjacent safe inline HTML tags", () => {
  const md = createDocumentRenderer({ trustHtml: false });

  assert.equal(
    md.renderInline(
      '数据列表支持用户通过**<font style="color:rgb(31, 35, 41);background-color:rgba(0, 0, 0, 0);">拖拽表头列与列之间的分隔线</font>**，实时调整该列的显示宽度。',
      {},
    ),
    "数据列表支持用户通过<strong>拖拽表头列与列之间的分隔线</strong>，实时调整该列的显示宽度。",
  );
  assert.equal(
    md.renderInline('通过**<font color="red">文本</font>**，继续', {}),
    '通过<strong><span class="md-fmt" style="color:rgb(255, 0, 0)">文本</span></strong>，继续',
  );
  assert.equal(
    md.renderInline('通过**前缀<font color="red">文本</font>**继续', {}),
    '通过<strong>前缀<span class="md-fmt" style="color:rgb(255, 0, 0)">文本</span></strong>继续',
  );
  assert.equal(
    md.renderInline('通过**<font color="red">文本</font>后缀**，继续', {}),
    '通过<strong><span class="md-fmt" style="color:rgb(255, 0, 0)">文本</span>后缀</strong>，继续',
  );
  assert.equal(
    md.renderInline('通过**<u>下划线</u>**与**<font color="red">红字</font>**。', {}),
    '通过<strong><u>下划线</u></strong>与<strong><span class="md-fmt" style="color:rgb(255, 0, 0)">红字</span></strong>。',
  );
  // Legitimate bold between two tags without outer `**` stays intact
  assert.equal(
    md.renderInline('<u>下划线</u>**加粗**<font color="red">红字</font>', {}),
    '<u>下划线</u><strong>加粗</strong><span class="md-fmt" style="color:rgb(255, 0, 0)">红字</span>',
  );

  // Negative cases stay literal and never produce overlapping HTML
  assert.equal(
    md.renderInline('通过**<font color="red">未闭合', {}),
    '通过**<span class="md-fmt" style="color:rgb(255, 0, 0)">未闭合</span>',
  );
  assert.equal(
    md.renderInline('通过** <font color="red">空格</font> **', {}),
    '通过** <span class="md-fmt" style="color:rgb(255, 0, 0)">空格</span> **',
  );
  assert.equal(
    md.renderInline('通过**<font color="red">交叉** 嵌套</font>', {}),
    '通过**<span class="md-fmt" style="color:rgb(255, 0, 0)">交叉** 嵌套</span>',
  );
  assert.equal(
    md.renderInline('a ** b 与 <font color="red">c</font>', {}),
    'a ** b 与 <span class="md-fmt" style="color:rgb(255, 0, 0)">c</span>',
  );
});

test("supports nested Markdown and document references inside safe inline HTML and auto-closes unclosed tags", () => {
  const md = createReviewRenderer();
  const nested = md.renderInline('<font color="red">**加粗** 与 login.md:3</font>', {
    resolve: (name: string) =>
      name === "login.md" ? { path: "specs/login.md", lineCount: 20 } : undefined,
  });
  assert.match(
    nested,
    /<span class="md-fmt" style="color:rgb\(255, 0, 0\)"><strong>加粗<\/strong> 与 <a href="\/docs\/view\?path=specs%2Flogin\.md&amp;line=3&amp;end=3#hl" class="ref" title="specs\/login\.md 第 3 行">login\.md:3<\/a><\/span>/,
  );

  // Unclosed tag is closed before the block ends
  assert.equal(
    md.renderInline('<font color="red">未闭合', {}),
    '<span class="md-fmt" style="color:rgb(255, 0, 0)">未闭合</span>',
  );
});

test("strips inline HTML from document titles and TOC headings while preserving non-HTML angle brackets", async () => {
  assert.equal(
    stripInlineHtmlForTitle('<font style="color:rgb(13, 13, 13);">业务背景</font>'),
    "业务背景",
  );
  assert.equal(
    stripInlineHtmlForTitle("使用 <T> 泛型与 <project-root>"),
    "使用 <T> 泛型与 <project-root>",
  );

  const headings: DocHeading[] = [];
  const md = createDocumentRenderer({ trustHtml: false });
  md.render(
    '# <font style="color:rgb(13, 13, 13);">业务背景</font>\n\n## <font color="red">重点</font>\n',
    {
      headings,
    },
  );
  assert.deepEqual(
    headings.map((h) => h.text),
    ["业务背景", "重点"],
  );

  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-title-html-"));
  try {
    await writeFile(
      join(dir, "doc.md"),
      '# <font style="color:rgb(13, 13, 13);">业务背景</font>\n\n正文\n',
    );
    await writeFile(join(dir, "review.md"), "# 审核\n\n## 组\n\n### A1 标题\n\n见 doc.md:1\n");
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documentTitle: "heading",
        documents: ["doc.md"],
        reviews: [{ path: "review.md" }],
      }),
    );
    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);
    assert.equal(workspace.resolve("doc.md")?.title, "业务背景");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("renders safe inline HTML on excerpt lines including styled backtick spans and indented code while keeping fenced code literal", () => {
  assert.equal(
    renderSafeInlineHtmlText(
      '+ <font style="color:rgb(0, 0, 0);">合同终止日期</font> 与 <font color="red">必填</font>',
    ),
    '+ 合同终止日期 与 <span class="md-fmt" style="color:rgb(255, 0, 0)">必填</span>',
  );
  assert.equal(
    renderSafeInlineHtmlText(
      '格式 `<font style="color:rgb(34, 34, 34);">.xlsx</font>` 与 `<font color="red">raw</font>` 与 `<br>` 与 <img src=x>',
    ),
    '格式 `.xlsx` 与 `<span class="md-fmt" style="color:rgb(255, 0, 0)">raw</span>` 与 `&lt;br&gt;` 与 &lt;img src=x&gt;',
  );
  assert.equal(
    renderSafeInlineHtmlText('<font color="red">跨行未闭合'),
    '<span class="md-fmt" style="color:rgb(255, 0, 0)">跨行未闭合</span>',
  );
  assert.equal(
    renderSafeCodeHtmlText(
      '    数据列表支持用户通过**<font style="color:rgb(31, 35, 41);background-color:rgba(0, 0, 0, 0);">拖拽表头</font>**与 <script>x</script>',
    ),
    "    数据列表支持用户通过**拖拽表头**与 &lt;script&gt;x&lt;/script&gt;",
  );

  const source = [
    "```html",
    '<font color="red">code</font>',
    "```",
    '<font color="red">text</font>',
    "",
    '    <font style="color:rgb(34, 34, 34);">indented</font>',
    "",
  ].join("\n");
  const [excerpt] = buildExcerpts(
    [
      { path: "a.md", start: 2, end: 2 },
      { path: "a.md", start: 4, end: 4 },
      { path: "a.md", start: 6, end: 6 },
    ],
    () => source,
  );
  const lines = excerpt?.windows[0]?.lines ?? [];
  assert.equal(lines.find((l) => l.number === 2)?.code, true);
  assert.equal(lines.find((l) => l.number === 2)?.indentedCode, undefined);
  assert.equal(lines.find((l) => l.number === 4)?.code, undefined);
  assert.equal(lines.find((l) => l.number === 4)?.indentedCode, undefined);
  assert.equal(lines.find((l) => l.number === 6)?.code, undefined);
  assert.equal(lines.find((l) => l.number === 6)?.indentedCode, true);
});
