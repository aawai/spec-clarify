# 澄清状态与列表查询协议（status / list / show）

> 遵循 `SKILL.md`（配置定位与三态数据源防静默建空库原则）。

## 查询降级与防编造规则（硬约束）

1. **首选 MCP 工具**实时读取工作区与数据库。
2. **无 MCP 时按三态降级**：
   - 本地 SQLite 文件**已存在** → 运行 `npx --no-install -- spec-clarify export -c <配置文件>` 读取状态与记录；
   - 本地 SQLite 文件**不存在** → 严禁运行 `export`，直接运行 `npx --no-install -- spec-clarify check -c <配置文件>` 并读审核文档原文，同时在输出开头**明确声明**：`当前未连接 MCP 且本地不存在澄清数据库（<数据库路径>），以下仅基于静态审核文档，不含在线/远程澄清记录`。
3. **严禁编造数字或误读历史导出快照**：所有计数、状态与澄清正文必须直接来自工具结果；严禁将仓库里残留的静态导出 Markdown（如旧版 `clarifications.md`）静默当作实时状态（仅当用户显式指定该离线导出文件要求统计时才读取，并在开头注明「基于用户提供的离线导出快照，非实时数据库状态」）。

## 子命令：`status`（全局澄清进度）

1. **数据读取**：
   - **MCP 模式**：调用 `list_items(limit=1, includeBody=false)` 获取 `summary`、`groups` 与 `removedItemIds`；项目配置了修订集时可补充调用 `list_documents()` 汇总修订概况。
   - **本地 `export` 降级**：`export` 顶部的「汇总」表不含去重后的 `pending` 与落地计数——**严禁直接将 `未澄清 + 需复核 + 待回复` 相加**（同一条目可同时处于 `未澄清/需复核` 与 `待回复`）；必须遍历各分组条目表的「状态」列逐行统计去重后的 `pending`（含 `未澄清`、`需复核` 或 `（待回复）`）、`applied`（含 `已澄清` 且带 `（已落地）`）与 `unappliedClarified`。
   - **纯静态无库降级**：仅统计审核文档静态条目总数、各分组条目数与严重度分布，在线澄清与落地分项一律标为 `未知（未连库）`，**严禁**输出 `0 / N（0%）` 或将静态条目归入 `未澄清 (open)`。
2. **输出结构**：
   - **总体进度**（已连 MCP 或有本地库）：`已澄清 / 总计（百分比）`，并列关键分项：`未澄清 (open)`、`需复核 (stale)`、`待回复 (awaitingReply)`、`待处理总计 (pending)`、`已澄清待落地 (unappliedClarified)`、`已落地 (applied)`（存在 `removedItemIds` 时附注数量）。
   - **分组进度表**：`分组 | 总数 | 已澄清 | 待处理`（按待处理降序，已清空放后；纯静态无库仅输出 `分组 | 条目数`）。
   - **下一步建议**（仅列非零项，≤3 条）：
     - 纯静态无库 → 提示运行 `spec-clarify mcp` 配置远程 `/mcp` 或本地 MCP；
     - `unappliedClarified > 0` → 提示先运行 `spec-clarify review-answers` 复核澄清完整度与冲突，确认无误后再运行 `spec-clarify apply` 落地回填；
     - `stale > 0` 或 `awaitingReply > 0` → 提示通知归属方复核或回复；
     - `open > 0` → 提示运行 `spec-clarify list pending` 按严重度查看高优待处理项。

## 子命令：`list`（筛选条目列表）

1. **参数映射**（支持自然语言与关键词混用）：
   - **状态词**：`待处理` → `pending`、`未澄清` → `open`、`已澄清` → `clarified`、`需复核` → `stale`、`待回复` → `awaiting`、`全部` → `all`；
   - **落地状态**：`未落地` / `待落地` / `unapplied` → `applied=false`，`已落地` / `applied` → `applied=true`；
   - **默认状态规则**：传入落地状态且**未显式指定状态词**时，`status` **必须设为 `"clarified"`**（不可用 `"pending"`）；其余未指定状态词的场景（已连 MCP 或有本地库）默认 `status="pending"`；
   - **纯静态无库降级**：若用户显式传入依赖在线记录的筛选条件（`pending`、`open`、`clarified`、`stale`、`awaiting`、`applied`/`unapplied`、`afterClarificationId`），**立即说明未连库无法按在线状态筛选并提示先运行 `spec-clarify mcp`**；未传状态词时按静态全量展示（支持 `severity`、`group`、审核文本关键词 `q`），「状态」与「最新澄清摘要」列固定填 `—（未连库）`；
   - **其他筛选与分页**：严重度（`无严重度` → `"none"`）→ `severity`；分组（`key` / 完整标题 / 短分组名 `label`）→ `group`；关键词 → `q`；增量游标 → `afterClarificationId`；翻页偏移（`--offset N` / “第 P 页” → `(P - 1) * limit`）→ `offset`；
   - MCP 模式默认传 `includeBody=false`、`limit=50`；**本地 `export` 降级**因 `export` 不含 `严重度` 与审核意见正文/字段，**必须同步读取审核文档**补齐 `严重度` 列及严重度/关键词筛选。
2. **输出结构**：
   - 首行声明本次生效条件与命中数（如 `筛选：status=clarified, applied=false｜共 12 条，展示第 1–12 条`）。
   - 紧凑表格：`编号 | 严重度 | 分组 | 状态 | 标题 | 最新澄清摘要（≤40 字，无则 —）`（「状态」列同步体现复合标记，如 `已澄清（已落地）`、`未澄清（待回复）`）。
   - 总数超当前页时提示可用“第 N 页”或更细筛选继续查看，并提示可用 `spec-clarify show <编号>` 查看详情。

## 子命令：`show <编号...>`（单条完整详情）

1. 对每个目标编号调用 `get_item(id)`（无 MCP 时按降级规则读取审核文档对应条目、源文档引用行及本地已有数据库的 `export`）。
2. 按以下结构紧凑呈现：
   - **基本信息**：编号、标题、分组、严重度、当前状态、待回复/已落地状态、来源位置（`审核文档:行号`）；若 `removedFromReview: true`（或仅见于 `export` 的「已从审核文档移除的条目」），显式标明**「已从审核文档移除（仅展示历史记录）」**。
   - **审核意见与字段**：完整字段与正文（未移除条目）。
   - **原文对照**：展示 `excerpts` 中的源文档路径与关键引用行（避免大段刷屏）。
   - **澄清与讨论时间线**：按时间顺序展示澄清、整体评论、行内评论（保留 `> 定位：<路径>:<行号>`）、单层回复指向（`replyTo`，目标已撤回时标注已撤回）及落地回执历史；MCP 自动排除已撤回评论（本地 `export` 仅显撤回标记行、无正文）。`status === "clarified"` 时标出当前生效澄清 ID；`status === "stale"` 时明确提示**「最新澄清基于旧版条目（需复核），重新确认澄清前不可标记已落地」**。
   - **关联条目**：列出 `related` 与 `backlinks`。

## 只读文档与修订差异查询（自然语言）

当用户仅需只读查看项目文档列表、某修订版文档原文或版本 Diff（如“有哪些源文档和修订版”“看看 `login.md` 的 `v2` 改了什么”）时，优先直接调用 MCP `list_documents` / `get_document` / `diff_document` 回答（无 MCP 时读本地配置与对应文档 / `git diff`），无需启动 `review --diff` 增量复审流程。
