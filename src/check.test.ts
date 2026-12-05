import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkWorkspace } from "./check.js";
import { loadProjectConfig, loadWorkspace } from "./project.js";

test("checkWorkspace detects errors and warnings deterministically with zero false positives on clean projects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-check-"));
  try {
    await mkdir(join(dir, "specs/img"), { recursive: true });
    const specLines = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行规格内容`).join("\n");
    await writeFile(join(dir, "specs/login.md"), `# 登录\n\n${specLines}\n`);
    await writeFile(join(dir, "specs/img/flow.png"), Buffer.from([137, 80, 78, 71]));
    await writeFile(join(dir, "specs/img/manual.pdf"), Buffer.from("%PDF-1.4\n"));

    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 登录

### L1 干净条目

- 严重度：高
- 文档：specs/login.md

:5 正常引用。

### L2 各类问题汇总

- 严重度：紧急
- 严重度：高
- 文档：specs/login.md
- 相关：L1、L2、NO_SUCH

- 文档：specs/login.md

\`specs/login.md:5\` 反引号包裹引用，\`specs/img/manual.pdf\` 未声明附件，见 specs/missing.md:2 与 :999，以及 :1-50 长区间。

#### L9 误写四级标题

### L3 孤立裸行号

:5 没有默认文档。

### L4 无效默认文档

- 文档：specs/not-found.md

正文。
`,
    );

    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        reviews: [{ path: "review.md" }],
        severities: ["高", "中", "低"],
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);
    const result = checkWorkspace(config, workspace);

    assert.equal(result.ok, false);
    assert.equal(result.strictOk, false);

    const codes = new Set(result.diagnostics.map((d) => d.code));
    assert.ok(codes.has("LINE_OUT_OF_RANGE"));
    assert.ok(codes.has("ORPHAN_BARE_LINE_REF"));
    assert.ok(codes.has("INVALID_DEFAULT_DOC"));
    assert.ok(codes.has("BROKEN_DOC_REF"));
    assert.ok(codes.has("BACKTICK_LINE_REF"));
    assert.ok(codes.has("DUPLICATE_META_KEY"));
    assert.ok(codes.has("INVALID_RELATED_ID"));
    assert.ok(codes.has("BROKEN_META_AFTER_BLANK"));
    assert.ok(codes.has("SUSPICIOUS_ITEM_HEADING"));
    assert.ok(codes.has("EXCERPT_TRUNCATED"));
    assert.ok(codes.has("UNDECLARED_ASSET_REF"));

    // Clean review passes both ok and strictOk
    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 登录

### L1 干净条目

- 严重度：高
- 文档：specs/login.md

:5 正常引用，示例占位 \`docs/placeholder.md:12\` 不应误报。
`,
    );
    const cleanWorkspace = await loadWorkspace(config);
    const cleanResult = checkWorkspace(config, cleanWorkspace);
    assert.equal(cleanResult.ok, true);
    assert.equal(cleanResult.strictOk, true);
    assert.deepEqual(cleanResult.diagnostics, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkWorkspace warns on inline numbered body paragraphs only for markdown adapter, ignoring metadata fields, native lists, blockquotes, and prd-review", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-check-inline-list-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n第 3 行。\n第 4 行。\n");

    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 登录

### L1 行内序号正文
- 严重度：高
- 文档：specs/login.md
- 建议：1) 元数据单行不告警；2) 保持单行

**现状**：1) 第 :3 行未定义范围。2) 第 :4 行未说明时机。

**待确认：** 1）是否拦截？2）是否提示？

> 1) 引用块不告警。2) 保持原样。

1. 标准有序列表一
2. 标准有序列表二
`,
    );

    await writeFile(
      join(dir, "prd-review.md"),
      `# PRD 审核

## 2. 直接矛盾

| # | 矛盾 | 位置 |
| --- | --- | --- |
| C1 | 现状：1) 第一处冲突。2) 第二处冲突。 | login.md:3 |

## 4. 未定义的共享规则

### G1 共享规则

现状：1) 第一点。2) 第二点。
`,
    );

    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        reviews: [
          { path: "review.md" },
          {
            path: "prd-review.md",
            adapter: "prd-review",
            options: { modules: { "login.md": "L" } },
          },
        ],
        severities: ["高", "中", "低"],
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);
    const result = checkWorkspace(config, workspace);

    assert.equal(result.ok, true);
    assert.equal(result.strictOk, false);

    const inlineDiags = result.diagnostics.filter((d) => d.code === "INLINE_NUMBERED_LIST");
    assert.equal(inlineDiags.length, 2);
    assert.equal(inlineDiags[0]?.itemId, "L1");
    assert.equal(inlineDiags[0]?.line, 10);
    assert.equal(inlineDiags[1]?.itemId, "L1");
    assert.equal(inlineDiags[1]?.line, 12);
    assert.equal(result.diagnostics.filter((d) => d.itemId === "C1").length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
