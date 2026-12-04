import assert from "node:assert/strict";
import { test } from "node:test";
import { itemState } from "./clarification.js";
import {
  buildSearchContextMap,
  matchesItemFilter,
  matchesItemQuery,
  sortReviewItems,
} from "./query-filter.js";
import type { ReviewGroup, ReviewItem } from "./review/model.js";
import type { Entry, ItemActivity } from "./store/entries.js";

const group: ReviewGroup = {
  key: "r:login",
  source: "review.md",
  title: "登录",
  label: "登录",
  section: "分组",
};

const makeItem = (id: string, title: string, severity?: string, body?: string): ReviewItem => ({
  id,
  group,
  title,
  severity,
  fields: [],
  body,
  related: [],
  line: 1,
  endLine: 3,
  digest: `d-${id}`,
});

const makeEntry = (
  id: number,
  itemId: string,
  kind: "clarification" | "comment",
  body: string,
  authorName: string,
  retracted = false,
): Entry => ({
  id,
  itemId,
  kind,
  author: {
    id,
    username: authorName.toLowerCase(),
    displayName: authorName,
    role: kind === "clarification" ? "product" : "engineer",
  },
  body,
  itemDigest: `d-${itemId}`,
  createdAt: `2026-01-0${id}T00:00:00.000Z`,
  ...(retracted
    ? {
        retracted: {
          by: { id, username: "admin", displayName: "管理员", role: "admin" },
          createdAt: `2026-01-0${id}T01:00:00.000Z`,
        },
      }
    : {}),
});

test("unified multi-keyword AND search covers fields, clarifications, active comments, and authors while ignoring retracted comments", () => {
  const a1 = makeItem("A1", "锁定时长", "高", "登录失败处理");
  const a2 = makeItem("A2", "会话续期", "低", "令牌有效期");
  const entries: Entry[] = [
    makeEntry(1, "A1", "clarification", "默认锁定 15 分钟", "张产品"),
    makeEntry(2, "A1", "comment", "是否区分 IP 维度？", "李开发"),
    makeEntry(3, "A2", "comment", "已撤回的敏感关键词", "王测试", true),
  ];
  const ctxMap = buildSearchContextMap(entries);
  const activity = new Map<string, ItemActivity>([
    [
      "A1",
      {
        latestClarification: entries[0],
        latestCommentId: 2,
        latestQuestionCommentId: 2,
        entryCount: 2,
        lastActivity: entries[1]!.createdAt,
      },
    ],
  ]);

  assert.equal(matchesItemQuery(a1, activity.get("A1"), "15 分钟 李开发", ctxMap.get("A1")), true);
  assert.equal(matchesItemQuery(a1, activity.get("A1"), "15 分钟 不存在", ctxMap.get("A1")), false);
  // Retracted comment text must NOT match search.
  assert.equal(matchesItemQuery(a2, undefined, "敏感关键词", ctxMap.get("A2")), false);
  // Applied filter works for both string and boolean forms.
  const stateA1 = itemState(a1, activity.get("A1"));
  assert.equal(matchesItemFilter(a1, stateA1, activity.get("A1"), { applied: "unapplied" }), true);
  assert.equal(matchesItemFilter(a1, stateA1, activity.get("A1"), { applied: "applied" }), false);
});

test("sortReviewItems supports severity, activity, comments, document, and default ordering", () => {
  const items = [
    makeItem("A1", "一", "低"),
    makeItem("A2", "二", "高"),
    makeItem("A3", "三", "中"),
  ];
  const entries: Entry[] = [
    makeEntry(1, "A1", "comment", "c1", "Dev"),
    makeEntry(2, "A1", "comment", "c2", "Dev"),
    makeEntry(3, "A3", "comment", "c3", "Dev"),
  ];
  const searchContexts = buildSearchContextMap(entries);
  const activity = new Map<string, ItemActivity>([
    ["A1", { entryCount: 2, lastActivity: "2026-01-02T00:00:00.000Z" }],
    ["A3", { entryCount: 1, lastActivity: "2026-01-05T00:00:00.000Z" }],
  ]);
  const severities = ["高", "中", "低"];

  assert.deepEqual(
    sortReviewItems(items, { sort: "severity", severities, activity }).map((i) => i.id),
    ["A2", "A3", "A1"],
  );
  assert.deepEqual(
    sortReviewItems(items, { sort: "activity", severities, activity }).map((i) => i.id),
    ["A3", "A1", "A2"],
  );
  assert.deepEqual(
    sortReviewItems(items, { sort: "comments", severities, activity, searchContexts }).map(
      (i) => i.id,
    ),
    ["A1", "A3", "A2"],
  );
  assert.deepEqual(
    sortReviewItems(items, { sort: "document", severities, activity }).map((i) => i.id),
    ["A1", "A2", "A3"],
  );
});
