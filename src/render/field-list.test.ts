import assert from "node:assert/strict";
import { test } from "node:test";
import { splitNumberedField } from "./field-list.js";

test("splits multi-suggestion field while preserving internal semicolons", () => {
  const input =
    "1）明确岗位名称采用新增的 {岗位名称} 字典还是独立自由文本（≤50 字，删去“岗位字典”表述）；导入统一要求二级部门必填且状态用 启用/停用；岗位编码定为 GW+YYYYMMDD+3位流水；级联统一仅取所选最末级部门的启用岗位；组织部门存在岗位绑定时禁止物理删除（推荐）；2）允许一级部门绑定岗位并按字典管理岗位名称（与当前系统员工仅挂二至四级部门冲突）";

  const result = splitNumberedField(input);
  assert.ok(result);
  assert.equal(result.lead, undefined);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0]?.marker, "1）");
  assert.equal(
    result.items[0]?.text,
    "明确岗位名称采用新增的 {岗位名称} 字典还是独立自由文本（≤50 字，删去“岗位字典”表述）；导入统一要求二级部门必填且状态用 启用/停用；岗位编码定为 GW+YYYYMMDD+3位流水；级联统一仅取所选最末级部门的启用岗位；组织部门存在岗位绑定时禁止物理删除（推荐）",
  );
  assert.equal(result.items[1]?.marker, "2）");
  assert.equal(
    result.items[1]?.text,
    "允许一级部门绑定岗位并按字典管理岗位名称（与当前系统员工仅挂二至四级部门冲突）",
  );
});

test("supports halfwidth, mixed-width, wrapped-paren, dot, dunhao, and circled markers", () => {
  assert.deepEqual(splitNumberedField("1) 锁定 30 分钟（推荐）；2) 锁定 24 小时"), {
    items: [
      { marker: "1)", text: "锁定 30 分钟（推荐）" },
      { marker: "2)", text: "锁定 24 小时" },
    ],
  });

  assert.deepEqual(splitNumberedField("1）方案一；2) 方案二；3）方案三"), {
    items: [
      { marker: "1）", text: "方案一" },
      { marker: "2)", text: "方案二" },
      { marker: "3）", text: "方案三" },
    ],
  });

  assert.deepEqual(splitNumberedField("（1）方案甲；（2）方案乙"), {
    items: [
      { marker: "（1）", text: "方案甲" },
      { marker: "（2）", text: "方案乙" },
    ],
  });

  assert.deepEqual(splitNumberedField("(1) Option A; (2) Option B"), {
    items: [
      { marker: "(1)", text: "Option A" },
      { marker: "(2)", text: "Option B" },
    ],
  });

  assert.deepEqual(splitNumberedField("1. 统一按自然月结算；2. 按查询区间试算"), {
    items: [
      { marker: "1.", text: "统一按自然月结算" },
      { marker: "2.", text: "按查询区间试算" },
    ],
  });

  assert.deepEqual(splitNumberedField("1、保留原状态；2、重置为草稿"), {
    items: [
      { marker: "1、", text: "保留原状态" },
      { marker: "2、", text: "重置为草稿" },
    ],
  });

  assert.deepEqual(splitNumberedField("① 仅放行续费返利；② 全部正向订单照算"), {
    items: [
      { marker: "①", text: "仅放行续费返利" },
      { marker: "②", text: "全部正向订单照算" },
    ],
  });
});

test("supports period-separated, space-separated, br-separated, and lead-prefixed lists", () => {
  assert.deepEqual(splitNumberedField("1）方案一。2）方案二。"), {
    items: [
      { marker: "1）", text: "方案一。" },
      { marker: "2）", text: "方案二。" },
    ],
  });

  assert.deepEqual(splitNumberedField("1) 方案一 2) 方案二"), {
    items: [
      { marker: "1)", text: "方案一" },
      { marker: "2)", text: "方案二" },
    ],
  });

  assert.deepEqual(splitNumberedField("1）方案一<br>2）方案二"), {
    items: [
      { marker: "1）", text: "方案一" },
      { marker: "2）", text: "方案二" },
    ],
  });

  assert.deepEqual(splitNumberedField("可选方案：1）锁定 30 分钟；2）锁定 24 小时"), {
    lead: "可选方案：",
    items: [
      { marker: "1）", text: "锁定 30 分钟" },
      { marker: "2）", text: "锁定 24 小时" },
    ],
  });

  assert.deepEqual(splitNumberedField("**现状**：1) 第一点。2) 第二点。3) 第三点。"), {
    lead: "**现状**：",
    items: [
      { marker: "1)", text: "第一点。" },
      { marker: "2)", text: "第二点。" },
      { marker: "3)", text: "第三点。" },
    ],
  });

  assert.deepEqual(splitNumberedField("**现状：** 1) 第一问？2) 第二问？"), {
    lead: "**现状：**",
    items: [
      { marker: "1)", text: "第一问？" },
      { marker: "2)", text: "第二问？" },
    ],
  });

  assert.deepEqual(splitNumberedField("**现状：**1) A；2) B"), {
    lead: "**现状：**",
    items: [
      { marker: "1)", text: "A" },
      { marker: "2)", text: "B" },
    ],
  });

  assert.deepEqual(splitNumberedField("**现状**：\n1、第一点\n2、第二点"), {
    lead: "**现状**：",
    items: [
      { marker: "1、", text: "第一点" },
      { marker: "2、", text: "第二点" },
    ],
  });

  assert.deepEqual(splitNumberedField("**现状**：\n① 第一点\n② 第二点"), {
    lead: "**现状**：",
    items: [
      { marker: "①", text: "第一点" },
      { marker: "②", text: "第二点" },
    ],
  });
});

test("does not falsely split single items, code spans, parens, decimals, unclosed bold, or non-sequential markers", () => {
  assert.equal(splitNumberedField("1）唯一方案"), undefined);
  assert.equal(splitNumberedField("明确锁定时长；补充解锁路径"), undefined);
  assert.equal(splitNumberedField("`1) a; 2) b`"), undefined);
  assert.equal(splitNumberedField("1）参考（见 2）节说明）"), undefined);
  assert.equal(splitNumberedField("1.5 倍费率；2.0 倍费率"), undefined);
  assert.equal(splitNumberedField("**1）方案一；2）方案二**"), undefined);
  assert.equal(splitNumberedField("1）方案一；3）方案三"), undefined);
  assert.equal(splitNumberedField("参考表 1）与表 2）"), undefined);
  assert.equal(splitNumberedField("**说明：** 普通正文不是列表"), undefined);
  assert.equal(splitNumberedField("部门等级：1、2、3 级"), undefined);
});
