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

test("checkWorkspace warns on readability and atomicity issues only for markdown adapter with zero false positives", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-check-readability-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    const specLines = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行规格内容`).join("\n");
    await writeFile(join(dir, "specs/order.md"), `# 订单\n\n${specLines}\n`);

    const overpackedSuggestion =
      "1) 统一修改订单导出字段并同步增加部门筛选规则与状态流转限制且补充异常重试逻辑和历史数据迁移方案并保留旧版接口兼容同时补全审批节点权限校验与通知模板配置（推荐）；2) 维持现状仅调整前端展示并另行排期处理导出字段、部门筛选、状态流转、权限校验、通知模板、审批规则与历史数据迁移等全部未决事项";
    assert.ok(overpackedSuggestion.length > 140);

    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 订单

### O1 各类可读性与原子性警告
- 严重度：高
- 文档：specs/order.md
- 建议：${overpackedSuggestion}

**现状**：现有实现（\`src/orders/service.ts:42\`）按旧规则处理，且多处引用 :1、2、3、4、5、6 存在冲突（\`src/orders/routes.ts:18\`）。

**待确认**：

1. 第一项独立决策是什么？
2. 第二项独立决策是什么？
3. 第三项独立决策是什么？

### O2 行内多问与字段密集行号
- 严重度：中
- 文档：specs/order.md
- 建议：清理 :1、2、3、4、5、6 处冗余描述（推荐）

**待确认**：1) 第一问？2) 第二问？3) 第三问？

### O3 干净规范条目
- 严重度：高
- 文档：specs/order.md
- 建议：1) 按自然月统计（推荐）；2) 按查询区间统计

**现状**：:1、2、3、4、5 定义了统计窗口，但未说明跨月处理。调用 \`POST /api/v1/orders\` 时按默认规则返回（参考代码：\`src/orders/service.ts:42\`）。

（参考代码：\`src/orders/service.ts:42\`、\`src/orders/routes.ts:18\`）

\`\`\`ts
// src/orders/service.ts:99
const ok = true;
\`\`\`

**待确认**：

1. 跨月查询时以哪种统计窗口为准？
   - 方案 A：按自然月统计
   - 方案 B：按查询区间统计
2. 是否需要在页面顶部展示当前统计口径说明？
`,
    );

    await writeFile(
      join(dir, "prd-review.md"),
      `# PRD 审核

## 4. 未定义的共享规则

### G1 共享规则

现状：参考 \`src/orders/service.ts:42\`，涉及 order.md:1、2、3、4、5、6。

**待确认**：

1. 问题一？
2. 问题二？
3. 问题三？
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
            options: { modules: { "order.md": "O" } },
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

    // O1 triggers all 4 readability/atomicity warnings
    const o1Diags = result.diagnostics.filter((d) => d.itemId === "O1");
    assert.equal(o1Diags.filter((d) => d.code === "OVERPACKED_SUGGESTION").length, 1);
    assert.equal(o1Diags.find((d) => d.code === "OVERPACKED_SUGGESTION")?.line, 8);
    assert.equal(o1Diags.filter((d) => d.code === "INLINE_SOURCE_REF").length, 2);
    assert.equal(o1Diags.filter((d) => d.code === "DENSE_LINE_REFS").length, 1);
    assert.equal(o1Diags.filter((d) => d.code === "TOO_MANY_QUESTIONS").length, 1);

    // O2 triggers DENSE_LINE_REFS in field and TOO_MANY_QUESTIONS for inline 3-question paragraph
    const o2Diags = result.diagnostics.filter((d) => d.itemId === "O2");
    assert.equal(o2Diags.filter((d) => d.code === "DENSE_LINE_REFS").length, 1);
    assert.equal(o2Diags.filter((d) => d.code === "TOO_MANY_QUESTIONS").length, 1);

    // O3 is clean: zero warnings
    assert.deepEqual(
      result.diagnostics.filter((d) => d.itemId === "O3"),
      [],
    );

    // prd-review adapter is immune to the markdown-only readability warnings
    assert.deepEqual(
      result.diagnostics.filter((d) => d.itemId === "G1"),
      [],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkWorkspace detects OVERLONG_ITEM_TITLE, MATH_SET_SYMBOL, and opt-in PRD_JARGON cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-check-prd-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/order.md"), "# 订单\n\n第 3 行规则。\n第 4 行规则。\n");

    const overlongTitle =
      "订单列表多条件部门筛选规则与历史导出字段范围及异常重试状态流转边界全面冲突说明";
    assert.ok(overlongTitle.length > 36);

    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 订单

### P1 ${overlongTitle}
- 严重度：高
- 文档：specs/order.md
- 建议：1) 按目标部门 ∪ 协作部门合并展示（推荐）；2) 仅按目标部门展示

**现状**：:3 未定义过滤语义，与现网白名单规则冲突，直接返回 400（参考代码：\`src/orders/service.ts:12\`）。

### P2 干净业务条目含普通数字与代码
- 严重度：中
- 文档：specs/order.md
- 建议：1) 单次导出上限 5000 条、备注限 500 字（推荐）；2) 金额超过 400 元需复核

**现状**：:4 规定备注最长 500 字、满 400 元包邮；行内代码 \`A ∪ B\` 与 \`现网返回 500\` 不应误报。

（参考代码：现网实现 \`src/orders/service.ts:20\`）

\`\`\`text
现网返回 500，集合 A ∩ B
\`\`\`
`,
    );

    await writeFile(
      join(dir, "prd-review.md"),
      `# PRD 审核

## 4. 未定义的共享规则

### G1 现网投影视图白名单与超长标题示例一二三四五六七八九十一二三四五六七八九十

现状：按目标归属 ∪ 协作归属计算，返回 400。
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
            options: { modules: { "order.md": "O" } },
          },
        ],
        severities: ["高", "中", "低"],
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);

    // Default mode (prd: false): flags OVERLONG_ITEM_TITLE and MATH_SET_SYMBOL, not PRD_JARGON
    const defaultResult = checkWorkspace(config, workspace);
    assert.equal(defaultResult.ok, true);
    assert.equal(defaultResult.strictOk, false);
    const p1Default = defaultResult.diagnostics.filter((d) => d.itemId === "P1");
    assert.equal(p1Default.filter((d) => d.code === "OVERLONG_ITEM_TITLE").length, 1);
    assert.equal(p1Default.filter((d) => d.code === "MATH_SET_SYMBOL").length, 1);
    assert.equal(p1Default.filter((d) => d.code === "PRD_JARGON").length, 0);
    assert.deepEqual(
      defaultResult.diagnostics.filter((d) => d.itemId === "P2"),
      [],
    );
    assert.deepEqual(
      defaultResult.diagnostics.filter((d) => d.itemId === "G1"),
      [],
    );

    // PRD mode (prd: true): additionally flags PRD_JARGON on P1, still zero false positives on P2 & G1
    const prdResult = checkWorkspace(config, workspace, { prd: true });
    const p1Prd = prdResult.diagnostics.filter((d) => d.itemId === "P1");
    const jargonDiags = p1Prd.filter((d) => d.code === "PRD_JARGON");
    assert.equal(jargonDiags.length, 1);
    assert.match(jargonDiags[0]?.message ?? "", /现网/);
    assert.match(jargonDiags[0]?.message ?? "", /白名单/);
    assert.match(jargonDiags[0]?.message ?? "", /返回 400/);
    assert.deepEqual(
      prdResult.diagnostics.filter((d) => d.itemId === "P2"),
      [],
    );
    assert.deepEqual(
      prdResult.diagnostics.filter((d) => d.itemId === "G1"),
      [],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkWorkspace P2 rules detect bold meta, overlong/empty group, malformed/ambiguous refs, missing severity, removed doc, webhook secret, and DB drift/collision", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-check-p2-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await mkdir(join(dir, "revs/v1"), { recursive: true });
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n第3行\n第4行\n第5行\n第6行\n");
    await writeFile(join(dir, "specs/other.md"), "# 其他\n\n第3行\n第4行\n第5行\n");

    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 空分组

## 登录认证与风控安全及会话管理超长分组

### A1 缺少严重度且含加粗元数据与错误引用
- **严重度**：高
- 文档：specs/login.md
- 建议：见 :3~5 与 :3，4 以及 图1@:3

见 specs/other.md:3。随后继续用裸行号 :4。

### A2 历史已删撞号示例
- 严重度：高
- 文档：specs/login.md

支付回调验签口径。
`,
    );

    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        reviews: [{ path: "review.md" }],
        severities: ["高", "中", "低"],
        revisions: [
          {
            id: "v1",
            label: "修订一",
            dir: "revs/v1",
            removed: ["specs/nonexistent.md"],
          },
        ],
        webhooks: [
          {
            url: "https://hooks.example.com/clarify",
            secret: "hardcoded-plaintext-secret",
          },
        ],
      }),
    );

    const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const workspace = await loadWorkspace(config);

    const fakeUser = {
      id: 1,
      username: "pm",
      displayName: "产品",
      role: "product" as const,
      disabled: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const dbActivity = new Map([
      [
        "A1",
        {
          latestClarification: {
            id: 1,
            itemId: "A1",
            kind: "clarification" as const,
            author: fakeUser,
            body: "旧结论",
            itemDigest: "different-digest",
            itemSnapshot: "标题：缺少严重度且含加粗元数据旧标题\n正文",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          entryCount: 1,
          lastActivity: "2026-01-01T00:00:00.000Z",
        },
      ],
      [
        "A2",
        {
          latestClarification: {
            id: 2,
            itemId: "A2",
            kind: "clarification" as const,
            author: fakeUser,
            body: "旧结论",
            itemDigest: "old-removed-digest",
            itemSnapshot: "标题：登录密码锁定时长\n正文",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          entryCount: 1,
          lastActivity: "2026-01-01T00:00:00.000Z",
        },
      ],
    ]);

    const result = checkWorkspace(config, workspace, { dbActivity });
    const codes = new Set(result.diagnostics.map((d) => d.code));
    assert.ok(codes.has("EMPTY_GROUP"));
    assert.ok(codes.has("OVERLONG_GROUP_TITLE"));
    assert.ok(codes.has("BOLD_METADATA_KEY"));
    assert.ok(codes.has("MISSING_SEVERITY"));
    assert.ok(codes.has("MALFORMED_LINE_REF"));
    assert.ok(codes.has("AMBIGUOUS_BARE_LINE_REF"));
    assert.ok(codes.has("INVALID_REMOVED_DOC"));
    assert.ok(codes.has("PLAINTEXT_WEBHOOK_SECRET"));
    assert.ok(codes.has("DB_STALE_CLARIFIED"));
    assert.ok(codes.has("DB_REMOVED_ID_COLLISION"));

    // Field diagnostic should point to exact field line (line 10) rather than heading line (line 7)
    const malformed = result.diagnostics.find((d) => d.code === "MALFORMED_LINE_REF");
    assert.equal(malformed?.line, 10);

    // Collision is error (ok=false), stale is warning
    assert.equal(
      result.diagnostics.find((d) => d.code === "DB_REMOVED_ID_COLLISION")?.severity,
      "error",
    );
    assert.equal(
      result.diagnostics.find((d) => d.code === "DB_STALE_CLARIFIED")?.severity,
      "warning",
    );
    assert.equal(result.ok, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
