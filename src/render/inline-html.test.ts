import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadProjectConfig, loadWorkspace } from "../project.js";
import { buildExcerpts } from "./excerpt.js";
import { renderSafeInlineHtmlText, stripInlineHtmlForTitle } from "./inline-html.js";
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
  // Inline code spans stay untouched
  assert.equal(
    md.renderInline('`<font color="red">code</font>`', {}),
    "<code>&lt;font color=&quot;red&quot;&gt;code&lt;/font&gt;</code>",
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

test("renders safe inline HTML on excerpt lines while keeping code blocks and backtick spans literal", () => {
  assert.equal(
    renderSafeInlineHtmlText(
      '+ <font style="color:rgb(0, 0, 0);">合同终止日期</font> 与 <font color="red">必填</font>',
    ),
    '+ 合同终止日期 与 <span class="md-fmt" style="color:rgb(255, 0, 0)">必填</span>',
  );
  assert.equal(
    renderSafeInlineHtmlText('代码 `<font color="red">raw</font>` 与 <img src=x>'),
    "代码 `&lt;font color=&quot;red&quot;&gt;raw&lt;/font&gt;` 与 &lt;img src=x&gt;",
  );
  assert.equal(
    renderSafeInlineHtmlText('<font color="red">跨行未闭合'),
    '<span class="md-fmt" style="color:rgb(255, 0, 0)">跨行未闭合</span>',
  );

  const source = '```html\n<font color="red">code</font>\n```\n<font color="red">text</font>\n';
  const [excerpt] = buildExcerpts(
    [
      { path: "a.md", start: 2, end: 2 },
      { path: "a.md", start: 4, end: 4 },
    ],
    () => source,
  );
  const lines = excerpt?.windows[0]?.lines ?? [];
  assert.equal(lines.find((l) => l.number === 2)?.code, true);
  assert.equal(lines.find((l) => l.number === 4)?.code, undefined);
});
