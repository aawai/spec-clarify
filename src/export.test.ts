import assert from "node:assert/strict";
import { test } from "node:test";
import {
  renderExport,
  renderExportCsv,
  renderExportHtml,
  renderExportHtmlWithMeta,
  renderExportJson,
  renderExportWithMeta,
} from "./export.js";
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
