# 澄清结论落地与回执工作流（apply / ack / reopen）

拉取已澄清但尚未落地的条目，核实无歧义后回填目标文档或代码，并记录已落地回执。若用户仅请求对已自行落地的条目执行 `ack <编号...>` 或撤销标记 `reopen <编号...>`，跳过第 3–4 步文件编辑，仍须严格执行第 1–2 步状态核验与第 5–6 步回执安全规则。

> 遵循 `SKILL.md`（配置定位、三态数据源防静默建空库）；仅当需要新增 `revisions` 配置或联动修改审核文档时，再按需读取 `references/format.md`。

## 核心原则

- **默认修改边界**：未显式说明时，默认仅回填**源文档（需求/规格文档）**；仅当用户明确要求“修改代码 / 落地到实现”或传入代码路径时，才修改业务代码。
- **一手澄清与源码核实**：回填所依据的业务结论**只能以 MCP / 数据库中真实记录的 `latestClarification` 为准**，严禁把会议纪要、实施计划、其他 AI 整理结论或评论区工程方建议当作已确认澄清回填并 `ack`；改动业务代码前须先读真实目标源码与调用上下文（若结论与现有代码冲突或无法唯一推导，立即触发歧义阻断）。
- **歧义阻断**：澄清结论仍含糊、与既有规则产生新冲突或无法唯一推导改法时，**禁止猜着改**——保持 `applied=false`，整理具体追问文案交由用户在站点评论区追问。
- **并发保护与先验证后回执**：获取到 `latestClarification.id`（或 `export` 历史行 `#<id>`）时必须携带以防覆盖新澄清（旧版不含 `#<id>` 的导出省略 `--clarification`，禁编造 ID）；必须先完成文档/代码修改并自检通过，最后才写入回执。

## 执行步骤

### 1. 拉取待落地批次

- **首选 MCP**：未指定编号时调用 `list_items(status="clarified", applied=false)`（默认 `limit=100`，若 `total > items.length` 须设 `limit=500` 按 `offset` 翻页取全 `total` 条；支持按编号、分组或条数限定批次）。
- **无 MCP 降级**（遵守 `SKILL.md` 三态规则）：
  - 本地 SQLite 文件**不存在** → **立即停止**，严禁运行 `export`/`ack`/`reopen`，提示配置远程 MCP 或同步数据库；
  - 本地 SQLite 文件**存在** → 运行 `npx --no-install -- spec-clarify export -c <配置文件>` 筛出「已澄清」且未标「已落地」的条目，并提示配置 MCP 以获得精确并发校验与行内评论。

### 2. 前置状态门禁、逐条研读与分流

对每条目标（含用户显式传入编号）调用 `get_item(id)`（或读本地 `export` + 审核文档），**先执行门禁**：

- `removedFromReview: true` 或条目不存在 → 报告无法落地并跳过；
- `status === "open"`（未澄清）或 `status === "stale"`（需复核） → **严禁落地与标记回执**，归入不可落地清单说明原因；
- `applied === true` → 默认跳过并提示已落地（除非用户要求复核或执行 `reopen`）；
- `awaitingReply === true`（最新澄清后有未回复追问） → **默认归入「需追问 / 暂缓」**，列出追问内容，未经用户明确确认不得静默忽略追问直接落地。

对通过门禁的条目，通读审核意见、完整澄清历史、行内评论（`> 定位：<路径>:<行号>`）、`replyTo` 回复指向与「原文对照」（本地 `export` 中已撤回评论仅保留撤回标记行，不视为未回复追问），分为两类：

- **可直接落地**：结论清晰、无未决追问、无冲突、改动目标明确；
- **需追问 / 暂缓**：结论存在歧义、遗漏子问题或依赖其他未澄清条目。

### 3. 改动前确认门禁

满足以下任一条件时，**改文件前必须先输出「分流与改动计划（可直接落地 / 需追问 / 拟改文件）」请用户确认**：

- 本批次待落地条目超过 5 条；
- 涉及修改业务代码；
- 需直接编辑**基线**源文档（而非 `revisions` 修订目录），且经核查审核文档（或 `list_items(includeBody=true)`）同一文档仍有其他条目引用改动位置之后的行（直接增删基线行会导致其他条目 `:行号` 漂移，须显式提示风险或建议先建修订目录）。

### 4. 实施修改与核对

- 若项目配置了 `revisions` 修订目录，先确认应写入目标修订目录还是基线文档（优先写入目标修订目录以稳定基线行号）。
- 修改后运行 `npx --no-install -- spec-clarify check -c <配置文件>`；若改动了代码，同步执行对应测试或类型/静态检查。

### 5. 标记已落地 / 取消已落地回执

严防远程 MCP 与本地遗留 `.db` 数据源不一致：

- **可写 MCP（首选，本地 `--write` 或远程具备 `resolve` scope 的账号 PAT）**：
  调用 `resolve_items(action="applied", actor="ai", items=[{ id, clarificationId: latestClarification.id, note: "简要说明改动位置" }])`（单次上限 **100 条**，超限分批调用）。
- **只读 MCP — 判别本地 vs 远程**：
  按 [references/mcp.md](./mcp.md) 中对应代理工具的配置路径核查当前 `spec-clarify` MCP 服务定义：
  - **确认为本地 `stdio` 模式、指向同一配置文件且本地 SQLite 文件存在**：对每条**逐一**执行单编号命令（`--clarification` 仅支持单个编号）：
    ```sh
    npx --no-install -- spec-clarify ack <编号> --clarification <latestClarification.id> --by ai --note "<改动说明>" -c <配置文件>
    ```
  - **配置为远程 `url` / `httpUrl`、本地数据库不存在，或无法核实当前 MCP 连接模式**：**一律按远程只读保守处理，严禁执行本地 `ack` / `reopen`**（即便磁盘存在 `init` 遗留的 `.db` 文件）；在报告中列出各条 `latestClarification.id` 与改动说明，提示用户在站点点选「标记已落地」或改用具备 `resolve` 权限的个人访问令牌（PAT）接入远程 `/mcp`。
- **无 MCP（本地 `export` 降级且数据库存在）**：
  ```sh
  npx --no-install -- spec-clarify ack <编号> [--clarification <id>] --by ai --note "<改动说明>" -c <配置文件>
  ```
- **取消已落地（`reopen`）**：仅适用于 `status === "clarified" && applied === true` 的条目（`stale` 条目的已落地标记已自动失效，且调用 `reopen` 会被 `stale_item` 拒绝）。优先调用可写 MCP `resolve_items(action="reopened", actor="ai", items=[{ id, clarificationId: latestClarification.id, note }])`；否则在确认非远程 MCP 且本地库存在时执行 `npx --no-install -- spec-clarify reopen <编号> [--clarification <ID>] --by ai --note "<原因>" -c <配置文件>`。
- **部分失败与并发冲突复核**：`resolve_items` 遇到单条冲突（`no_clarification` / `stale_clarification` / `stale_item`）**不返回 `isError: true`**，**必须逐项检查 `results[].ok`**。遇到 `stale_clarification` 或 `stale_item` 时，立即重调 `get_item` 核对更新后的结论或条目，并**同步复核或回退第 4 步已针对旧结论写入的修改**。

### 6. 输出落地报告

按以下骨架输出：

```md
### 落地汇总

- 本批处理：已落地并回执 N ｜ 已改文件待站点点选回执 N ｜ 暂缓/需追问 N ｜ 不可落地 N
- 校验：`spec-clarify check`（及代码测试，如有）结果

### 已落地清单

| 编号 | 澄清 ID | 改动文件与摘要 | 回执状态 |
| ---- | ------- | -------------- | -------- |

### 暂缓 / 需追问 / 不可落地

- `<编号>`（原因）：<歧义点或阻断原因>
  > 建议追问草稿：<可直接复制到站点评论区的具体追问>
```
