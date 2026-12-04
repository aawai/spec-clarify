import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildExcerpts,
  extractAnchorContext,
  formatAnchoredComment,
  parseAnchoredComment,
  relocateAnchor,
  type Excerpt,
} from "./excerpt.js";

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `第 ${index + 1} 行`).join("\n");
const sources = new Map([
  ["a.md", lines(100)],
  ["b.md", lines(20)],
]);
const source = (path: string) => sources.get(path);

/** Each window as `start-end` with hit line numbers, e.g. `7-13 hits 10`. */
const shape = (excerpts: Excerpt[]) =>
  excerpts.map(({ path, windows }) => ({
    path,
    windows: windows.map(
      (window) =>
        `${window.start}-${window.end} hits ${window.lines
          .filter((line) => line.hit)
          .map((line) => line.number)
          .join(",")}`,
    ),
  }));

test("documents keep the order of their first reference and nearby ranges share a window", () => {
  const excerpts = buildExcerpts(
    [
      { path: "b.md", start: 15, end: 15 },
      { path: "a.md", start: 10, end: 10 },
      { path: "a.md", start: 60, end: 61 },
      { path: "a.md", start: 14, end: 14 },
      { path: "b.md", start: 15, end: 15 },
    ],
    source,
  );
  assert.deepEqual(shape(excerpts), [
    { path: "b.md", windows: ["12-18 hits 15"] },
    { path: "a.md", windows: ["7-17 hits 10,14", "57-64 hits 60,61"] },
  ]);
  assert.equal(excerpts[1]?.windows[0]?.lines[3]?.text, "第 10 行");
});

test("context stops at the start and end of the document", () => {
  assert.deepEqual(
    shape(
      buildExcerpts(
        [
          { path: "b.md", start: 1, end: 1 },
          { path: "b.md", start: 20, end: 20 },
        ],
        source,
      ),
    ),
    [{ path: "b.md", windows: ["1-4 hits 1", "17-20 hits 20"] }],
  );
});

test("a long referenced range keeps both of its ends and leaves out the middle", () => {
  const [excerpt] = buildExcerpts([{ path: "a.md", start: 5, end: 90 }], source);
  const windows = excerpt?.windows ?? [];
  assert.deepEqual(
    windows.map((window) => [window.start, window.end, window.lines.length]),
    [
      [2, 21, 20],
      [74, 93, 20],
    ],
  );
  const hits = windows.flatMap((window) => window.lines.filter((line) => line.hit));
  assert.equal(hits.at(0)?.number, 5);
  assert.equal(hits.at(-1)?.number, 90);
});

test("references to unknown documents are skipped", () => {
  assert.deepEqual(buildExcerpts([{ path: "gone.md", start: 1, end: 1 }], source), []);
});

test("compacts context whitespace while preserving referenced blank lines and source numbers", () => {
  const text = "\n\n# 标题 #\n\n\n正文\n\n";
  const [excerpt] = buildExcerpts([{ path: "a.md", start: 3, end: 4 }], () => text);
  assert.deepEqual(excerpt?.windows[0]?.lines, [
    { number: 3, text: "标题", hit: true },
    { number: 4, text: "", hit: true },
    { number: 6, text: "正文", hit: false },
  ]);
});

test("keeps Markdown-looking code and its blank lines intact", () => {
  const text = "```md\n# not a heading\n\n\ncontent\n```";
  const [excerpt] = buildExcerpts([{ path: "a.md", start: 3, end: 3 }], () => text);
  assert.deepEqual(
    excerpt?.windows[0]?.lines.map((line) => [line.number, line.text]),
    [
      [1, "```md"],
      [2, "# not a heading"],
      [3, ""],
      [4, ""],
      [5, "content"],
      [6, "```"],
    ],
  );
});

test("formats and parses line-anchored comments while leaving plain comments unanchored", () => {
  const formatted = formatAnchoredComment("specs/登录.md", 7, "是否按 IP 联合限流？\n\n请确认。");
  assert.equal(formatted, "> 定位：specs/登录.md:7\n\n是否按 IP 联合限流？\n\n请确认。");
  assert.deepEqual(parseAnchoredComment(formatted), {
    path: "specs/登录.md",
    line: 7,
    body: "是否按 IP 联合限流？\n\n请确认。",
  });
  assert.equal(parseAnchoredComment("普通评论，没有行号锚点"), undefined);
  assert.equal(parseAnchoredComment("> 定位：specs/login.md:0\n\n无效行号"), undefined);
});

test("extractAnchorContext and relocateAnchor detect exact, relocated, and drifted anchors", () => {
  const original = [
    "# 登录",
    "背景说明",
    "连续输错 5 次锁定。",
    "锁定后提示联系管理员。",
    "重复行",
    "上下文 B",
    "重复行",
  ].join("\n");

  const ctx = extractAnchorContext(original, 3);
  assert.ok(ctx);
  assert.equal(ctx.lineText, "连续输错 5 次锁定。");
  assert.equal(ctx.contextBefore, "# 登录\n背景说明");
  assert.equal(ctx.contextAfter, "锁定后提示联系管理员。\n重复行");

  // 1. Exact match on unchanged document.
  assert.deepEqual(relocateAnchor({ lineNumber: 3, ...ctx }, original), {
    status: "exact",
    line: 3,
  });

  // 2. Relocated when lines are inserted above.
  const shifted = ["新增前言 1", "新增前言 2", original].join("\n");
  assert.deepEqual(relocateAnchor({ lineNumber: 3, ...ctx }, shifted), {
    status: "relocated",
    line: 5,
    originalLine: 3,
  });

  // 3. Disambiguates duplicate lines using surrounding context.
  const dupCtx = extractAnchorContext(original, 7)!;
  const shiftedDup = ["前言", original].join("\n");
  assert.deepEqual(relocateAnchor({ lineNumber: 7, ...dupCtx }, shiftedDup), {
    status: "relocated",
    line: 8,
    originalLine: 7,
  });

  // 4. Drifted when line is rewritten.
  const rewritten = original.replace("连续输错 5 次锁定。", "连续输错 10 次触发验证码。");
  assert.deepEqual(relocateAnchor({ lineNumber: 3, ...ctx }, rewritten), {
    status: "drifted",
    originalLine: 3,
  });

  // 5. Drifted when multiple duplicate lines remain and none match stored context.
  const ambiguous = ["全新段落 A", "重复行", "全新段落 B", "全新段落 C", "重复行"].join("\n");
  assert.deepEqual(relocateAnchor({ lineNumber: 7, ...dupCtx }, ambiguous), {
    status: "drifted",
    originalLine: 7,
  });
});
