# 澄清结论落地与回执工作流（apply / ack / reopen）

## 目标与安全原则

拉取已澄清但尚未落地的条目，核实无歧义后回填目标文档或代码，并记录已落地回执（若用户仅请求对已自行落地的条目执行 `ack <编号...>` 或撤销已落地 `reopen <编号...>`，跳过第 3–4 步文件编辑，仍须严格执行第 1–2 步状态核验与第 5–6 步回执安全规则）。

- **默认修改边界（控制改动范围）**：未显式说明时，默认仅回填**源文档（需求/规格文档）**；仅当用户明确要求“修改代码 / 落地到实现”或传入代码路径时，才修改业务代码。
- **一手澄清与代码溯源原则**：回填所依据的业务结论**只能以 MCP / 数据库中真实记录的 `latestClarification` 为准**，严禁将附带的会议纪要、实施计划、其他 AI 整理结论或评论区中的工程方建议当作已确认澄清直接回填并 `ack`；当用户明确要求落地到代码时，改动前必须先读取真实目标源码与调用上下文核实（若澄清结论与现有代码存在冲突或无法唯一推导，立即触发「歧义阻断」转交追问，严禁盲改）。
- **歧义阻断原则**：若澄清结论仍含糊、与既有规则产生新冲突、或无法唯一推导改法，**禁止猜着改**——保持 `applied=false`，整理成具体的追问文案交由用户在站点评论追问。
- **并发保护原则**：通过 MCP 获取到 `latestClarification.id` 时，回执**必须**携带该 ID 防止覆盖期间新增的澄清；无 MCP 仅通过本地 `export` 降级时，因导出文本不含未落地澄清的 ID，省略 `--clarification`（严禁编造 ID）。
- **先验证后回执**：必须先完成文档或代码改动并自检通过，最后才执行 `resolve_items` 或 `ack`。

## 执行步骤

1. **拉取待落地批次（防静默建空库）**：
   - **首选 MCP**：未指定编号时调用 `list_items(status="clarified", applied=false)`（若 `total > items.length` 须调大 `limit=500` 并按 `offset` 翻页拉全直至获取全部 `total` 条，支持用户按编号、分组或条数限定批次）。
   - **无 MCP 降级**：先定位 `spec-clarify.config.json` 并检查 `database` 对应的 SQLite 文件是否实际存在：
     - **文件不存在**：**立即停止**，严禁运行 `export`、`ack` 或 `reopen`（否则会静默新建空库），提示用户配置远程 MCP 或先同步数据库；
     - **文件存在**：运行 `npx --no-install spec-clarify export -c <配置文件>` 筛出「已澄清」且未标「已落地」的条目，并提示配置 MCP 以获得精确 `clarificationId` 并发校验与行内评论。
2. **前置状态门禁、逐条研读与歧义评估**：
   - 对每条目标（含用户显式传入编号的场景）调用 `get_item(id)`（或读本地 `export` + 审核文档），**先执行状态门禁**：
     - `removedFromReview: true` 或条目不存在 → 报告无法落地并跳过；
     - `status === "open"`（未澄清）或 `status === "stale"`（需复核，条目内容变更后尚未重新确认澄清） → **严禁落地与标记回执**，归入不可落地清单说明原因；
     - `applied === true`（已落地） → 默认跳过并提示已落地（除非用户明确请求重新核对或执行 `reopen` 撤销）；
     - `awaitingReply === true`（最新澄清后存在尚未获回复的追问评论） → **默认归入「需追问 / 暂缓」**，向用户列出未答复追问内容，未经用户明确确认不得静默忽略追问直接落地。
   - 对通过门禁的条目，通读审核意见、完整澄清历史、行内评论（注意 `> 定位：<路径>:<行号>`）与「原文对照」，分为两类：
     - **可直接落地**：结论清晰、无未决追问、无冲突、修改目标明确；
     - **需追问 / 暂缓**：结论存在歧义、遗漏子问题或依赖其他未澄清条目。
3. **确认门禁与基线行号漂移检查**：
   - 若满足以下任一条件，**动手改文件前先输出「分流与改动计划（可直接落地 / 需追问 / 拟改文件）」请用户确认**：
     - 本批次待落地条目超过 5 条；
     - 涉及修改业务代码；
     - 需直接编辑**基线**源文档（而非 `revisions` 修订目录），且经读取审核文档（或 `list_items(includeBody=true)`）核实同一文档仍有其他条目引用了改动位置之后的行（直接增删基线行会导致其他条目的 `:行号` 偏移，应显式提醒风险或建议先建修订目录）。
4. **实施修改与核对**：
   - 若项目配置了 `revisions` 修订目录，先确认应写入目标修订目录还是基线文档（优先写入目标修订目录以保持基线行号稳定）。
   - 完成修改后运行 `npx --no-install spec-clarify check -c <配置文件>`；若改动了代码，同时执行对应测试或检查。
5. **标记已落地回执（严防远程 MCP 与本地旧库数据源不一致）**：
   - **MCP 开启写入权限时**（本地 `--write` 或远程 `--mcp-write`，首选）：
     `resolve_items(action="applied", actor="ai", items=[{ id, clarificationId: latestClarification.id, note: "简要说明改动位置" }])`
   - **本地只读 stdio MCP 时**（**必须先核实当前代理的 MCP 配置文件中该服务确为本地 `stdio` 模式且指向同一配置文件**，并且 `database` 对应的 SQLite 文件实际存在）：对每条**逐一**执行单编号命令（`--clarification` 仅支持单个条目编号）：

     ```sh
     npx --no-install spec-clarify ack <编号> --clarification <latestClarification.id> --by ai --note "<改动说明>" -c <配置文件>
     ```

   - **远程只读 `/mcp`（或本地数据库文件不存在）时**：只要当前连接的 MCP 配置为远程 `url` / `httpUrl`，**即便本地磁盘存在 `init` 遗留的 `.db` 文件也严禁执行本地 `ack` / `reopen`**（否则会误写本地旧库或报“尚未澄清”，且无法写入远程站点）；在报告中列出各条目的 `latestClarification.id` 与改动说明，提示用户在站点界面点击「标记已落地」或由管理员为服务端开启 `--mcp-write`。
   - **无 MCP 仅通过本地 `export` 降级且数据库存在时**（无澄清 ID，省略 `--clarification`）：

     ```sh
     npx --no-install spec-clarify ack <编号> --by ai --note "<改动说明>" -c <配置文件>
     ```

   - _取消已落地（reopen）_：若用户明确要求撤销某条已落地标记，优先调用可写 MCP `resolve_items(action="reopened", actor="ai", items=[{ id, clarificationId: latestClarification.id, note }])`，或在确认非远程 MCP 且本地数据库实际存在时运行 `npx --no-install spec-clarify reopen <编号> [--clarification <ID>] --by ai --note "<原因>" -c <配置文件>`。
   - **部分失败与并发冲突复核**：注意 MCP `resolve_items` 遇到单条冲突（`no_clarification`、`stale_clarification`、`stale_item`）时**不会返回工具级 `isError: true`**，而是返回正常 JSON（`failed > 0` 且对应项 `results[].ok === false`），**必须逐项检查 `results[].ok`**。一旦某条返回 `stale_clarification` 或 `stale_item`，立即重新调用 `get_item` 核对期间更新的结论或条目文本，并**同步复核或回退第 4 步中已针对旧版结论写入源文档/代码的修改**。
6. **输出落地报告**：
   - **已落地并成功回执**（或远程只读待人工点选回执）：条目编号、澄清 ID（如有）、改动文件与摘要；
   - **暂缓 / 需追问 / 不可落地**：条目编号、原因或歧义点，以及可直接复制到站点评论区的追问草稿。
