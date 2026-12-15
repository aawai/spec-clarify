# 澄清结论落地与回执工作流（apply / ack / reopen）

拉取已澄清但尚未落地的条目，核实无歧义后回填目标文档或代码，并记录已落地回执。若用户仅请求对已自行落地的条目执行 `ack <编号...>` 或撤销标记 `reopen <编号...>`，跳过第 3–4 步文件编辑，仍须严格执行第 1–2 步状态核验与第 5–6 步回执安全规则。

> 遵循 `SKILL.md`（配置定位、三态数据源防静默建空库）；需要新增 `revisions` 配置或联动修改审核文档时，同步读取 `references/format.md`。
> **与 `review-answers` 的分工**：整批澄清完成后，建议先运行 `spec-clarify review-answers` 做全量完整性、跨条目/源文档/源码一致性与衍生新问题验收；本工作流仍保留单条前置状态门禁与歧义阻断兜底。

## 调用语法与文档落地模式

```text
spec-clarify apply [编号...] [--rev [修订ID]] [--label <展示名>]
spec-clarify ack <编号...>
spec-clarify reopen <编号...>
```

- **默认模式**：原地更新目标源文档（项目已有 `revisions` 时仍优先确认写入目标修订目录；直接编辑基线且触发行号漂移风险时，主动建议改用 `--rev`）。
- **修订版模式（`--rev`）**：保留原有基线需求文档纹丝不动，无论本次修改 1 份还是多份源文档，统一以**稀疏覆盖修订目录**复制受影响文档并应用修正，同时接入 `spec-clarify.config.json` 的 `revisions`（确保基线 `:行号` 零漂移、相对图片/附件自动回退基线、站点自带跨版本 Diff 与后续 `spec-clarify review --diff <id>` 增量复审）。

## 核心原则

- **默认修改边界**：未显式说明时，默认仅回填**源文档（需求/规格文档）**；仅当用户明确要求“修改代码 / 落地到实现”或传入代码路径时，才修改业务代码。
- **一手澄清与源码核实**：回填所依据的业务结论**只能以 MCP / 数据库中真实记录的 `latestClarification` 为准**，严禁把会议纪要、实施计划、其他 AI 整理结论或评论区工程方建议当作已确认澄清回填并 `ack`；改动业务代码前须先读真实目标源码与调用上下文（若结论与现有代码冲突或无法唯一推导，立即触发歧义阻断）。
- **歧义阻断**：澄清结论仍含糊、与既有规则产生新冲突或无法唯一推导改法时，**禁止猜着改**——保持 `applied=false`，整理具体追问文案交由用户在站点评论区追问。
- **并发保护与先验证后回执**：获取到 `latestClarification.id`（或 `export` 历史行 `#<id>`）时必须携带以防覆盖新澄清（旧版不含 `#<id>` 的导出省略 `--clarification`，禁编造 ID）；必须先完成文档/代码修改并自检通过，最后才写入回执。

## 执行步骤

### 1. 拉取待落地批次

- **首选 MCP**：未指定编号时调用 `list_items(status="clarified", applied=false)`（默认 `limit=100`，若 `total > items.length` 须设 `limit=500` 按 `offset` 翻页取全 `total` 条；支持按编号、分组或条数限定批次）。多人并行落地且具备 `comment` 写权限时，可先调用 `assign_item(itemId)` 认领本批次条目防撞车。
- **无 MCP 降级**（遵守 `SKILL.md` 三态规则）：
  - 本地 SQLite 文件**不存在** → **立即停止**，严禁运行写入命令，提示配置远程 MCP 或同步数据库；
  - 本地 SQLite 文件**存在** → 运行 `npx --no-install -- spec-clarify list --status clarified --applied false --json -c <配置文件>` 与 `show <编号...> --json` 拉取待落地条目，并提示配置 MCP 以获得精确并发校验与行内评论。

### 2. 前置状态门禁、逐条研读与分流

对每条目标（含用户显式传入编号）调用 `get_item(id)` 或批量 `get_items(ids)`（无 MCP 时读本地 `export` + 审核文档），**先执行门禁**：

- `removedFromReview: true` 或条目不存在 → 报告无法落地并跳过；
- `status === "open"`（未澄清）或 `status === "stale"`（需复核） → **严禁落地与标记回执**，归入不可落地清单说明原因；
- `applied === true` → 默认跳过并提示已落地（除非用户要求复核或执行 `reopen`）；
- `awaitingReply === true`（最新澄清后有未回复追问） → **默认归入「需追问 / 暂缓」**，列出追问内容，未经用户明确确认不得静默忽略追问直接落地。

对通过门禁的条目，通读审核意见、完整澄清历史、行内评论（`> 定位：<路径>:<行号>`）、`replyTo` 回复指向与「原文对照」（本地 `export` 中已撤回评论仅保留撤回标记行，不视为未回复追问），分为两类：

- **可直接落地**：结论清晰、无未决追问、无冲突、改动目标明确；
- **需追问 / 暂缓**：结论存在歧义、遗漏子问题或依赖其他未澄清条目。

### 3. 修订版落地模式（`--rev`）规划规则

当用户携带 `--rev`（或自然语言要求“保留原文档，复制一份新版再修正”）时，按以下规则确定修订版参数、目录与复制来源：

1. **修订 ID 与展示名推导**：
   - 用户显式传入 `--rev <id>` 时直接使用，须校验匹配 `^[A-Za-z0-9_-]+$`（不支持小数点 `.`）；若 `<id>` 已存在于配置 `revisions` 中则复用该修订目录增量修改，否则新建修订版；省略 `--label` 时给出清晰展示名（如 `澄清修订 R1`）。
   - 未传具体 ID（裸 `--rev` 或自然语言触发）时，**绝不直接抢占 `v1`**：
     - 项目已有 `revisions` → 沿用既有命名风格顺延（如 `r1` → `r2`、`clarified-1` → `clarified-2`、`2026-12-01` → 当天日期、`v1` → `v2`）；
     - 项目尚无 `revisions` → 默认推荐 **`r1` / `r2`…**（展示名 `澄清修订 R1` / `澄清修订 R2`…）。
2. **统一目录布局（单/多文档均用目录）**：
   - 项目已有 `revisions`：自动沿用既有布局（方式 A 同级子目录、方式 B 独立修订根目录、或方式 C 平行目录含 `baseDir`）；
   - 项目尚无 `revisions`：默认采用 **方式 B（`revisions/<id>/<原相对路径>`）**——无论本次修改 1 份还是跨目录多份文档均统一存放，不污染原需求目录，且 `documents` glob 会自动排除 `revisions[].dir`（`dir` 不可为 `.`，不可与 `reviews` 或其他 `revisions[].dir` 重叠）。
3. **稀疏复制与版本继承（防丢前序改动）**：
   - **仅复制本次实际需要修改的源文档**，未改动的文档不复制（站点自动继承有效版本）；**绝不修改基线原文档**。
   - **新建修订版**：若项目已有前置修订版，须从每个目标文档的**当前最新有效版本**复制（MCP 可参考 `list_documents()` / `get_document(path, rev=<最新修订ID>)` 或直接取磁盘最新有效修订文件，避免从过期基线复制导致丢失前序修订改动）；前序修订未改动该文档时从基线复制。
   - **复用已有修订版**：目标文档若已在该修订目录中则直接在该副本上编辑；尚未在目录中则从其上一有效版本复制后再编辑。

### 4. 改动前确认门禁

满足以下任一条件时，**改文件前必须先输出「分流与改动计划（可直接落地 / 需追问 / 拟改文件）」请用户确认**：

- 本批次待落地条目超过 5 条；
- 涉及修改业务代码；
- 使用 `--rev` 且需**新建修订版**（新建修订目录并写入 `spec-clarify.config.json` 的 `revisions`），或未指定具体 ID 由 AI 推导建议 `id` / `label` / `dir` 时（须在计划中明确列出 `id`、`label`、`dir`、各目标文档的复制来源版本及拟写入路径）；
- 需直接编辑**基线**源文档（未使用 `--rev` 也未写入已有 `revisions` 目录），且经核查审核文档（或 `list_items(includeBody=true)`）同一文档仍有其他条目引用改动位置之后的行（直接增删基线行会导致其他条目 `:行号` 漂移，须显式提示风险并建议改用 `spec-clarify apply --rev`）。

### 5. 实施修改与核对

- **默认模式**：若项目配置了 `revisions` 修订目录，先确认应写入目标修订目录还是基线文档（优先写入目标修订目录以稳定基线行号）。
- **修订版模式（`--rev`）**：按第 3 步规则将受影响源文档稀疏复制到目标修订目录并在副本上应用修正；若为新建修订版，按 `references/format.md` 严格 schema 向 `spec-clarify.config.json` 的 `revisions` 数组按顺序追加 `{ "id", "label", "dir"[, "baseDir"] }`。
- 修改后运行 `npx --no-install -- spec-clarify check -c <配置文件>` 确认退出码为 0；若改动了代码，同步执行对应测试或类型/静态检查。

### 6. 标记已落地 / 取消已落地回执

严防远程 MCP 与本地遗留 `.db` 数据源不一致（修订版模式下建议在 `note` 中附带目标修订版 ID 与副本路径，如 `已落地至修订版 r1（revisions/r1/specs/login.md）`）：

- **可写 MCP（首选，本地 `--write` 或远程具备 `resolve` scope 的账号 PAT）**：
  调用 `resolve_items(action="applied", actor="ai", items=[{ id, clarificationId: latestClarification.id, note: "简要说明改动位置" }])`（单次上限 **100 条**，超限分批调用）。
- **只读 MCP — 判别本地 vs 远程**：
  按 [references/mcp.md](./mcp.md) 中对应代理工具的配置路径核查当前 `spec-clarify` MCP 服务定义：
  - **确认为本地 `stdio` 模式、指向同一配置文件且本地 SQLite 文件存在**：可使用 `编号:澄清ID` 批量执行（或通过 `--input <json|->` 传入逐条 `note`，单条目时也可用 `--clarification <ID>`）：
    ```sh
    npx --no-install -- spec-clarify ack L1:12 L2:15 --atomic --by ai --note "<改动说明>" --json -c <配置文件>
    ```
  - **配置为远程 `url` / `httpUrl`、本地数据库不存在，或无法核实当前 MCP 连接模式**：**一律按远程只读保守处理，严禁执行本地 `ack` / `reopen`**（即便磁盘存在 `init` 遗留的 `.db` 文件）；在报告中列出各条 `latestClarification.id` 与改动说明，提示用户在站点点选「标记已落地」或改用具备 `resolve` 权限的个人访问令牌（PAT）接入远程 `/mcp`。
- **无 MCP（本地 `export` 降级且数据库存在）**：
  ```sh
  npx --no-install -- spec-clarify ack <编号> [--clarification <id>] --by ai --note "<改动说明>" -c <配置文件>
  ```
- **取消已落地（`reopen`）**：仅适用于 `status === "clarified" && applied === true` 的条目（`stale` 条目的已落地标记已自动失效，且调用 `reopen` 会被 `stale_item` 拒绝）。优先调用可写 MCP `resolve_items(action="reopened", actor="ai", items=[{ id, clarificationId: latestClarification.id, note }])`；否则在确认非远程 MCP 且本地库存在时执行 `npx --no-install -- spec-clarify reopen <编号> [--clarification <ID>] --by ai --note "<原因>" -c <配置文件>`。
- **部分失败与并发冲突复核**：`resolve_items` 遇到单条冲突（`no_clarification` / `stale_clarification` / `stale_item`）**不返回 `isError: true`**，**必须逐项检查 `results[].ok`**。遇到 `stale_clarification` 或 `stale_item` 时，立即重调 `get_item` 核对更新后的结论或条目，并**同步复核或回退第 5 步已针对旧结论写入的修改**。

### 7. 输出落地报告

按以下骨架输出：

```md
### 落地汇总

- 本批处理：已落地并回执 N ｜ 已改文件待站点点选回执 N ｜ 暂缓/需追问 N ｜ 不可落地 N
- 修订版（仅 `--rev` 模式输出）：`<id>`（`<label>`，`dir: <修订目录>`，基线原文档保持未改）
- 校验：`spec-clarify check`（及代码测试，如有）结果

### 已落地清单

| 编号 | 澄清 ID | 改动文件与摘要 | 回执状态 |
| ---- | ------- | -------------- | -------- |

### 暂缓 / 需追问 / 不可落地

- `<编号>`（原因）：<歧义点或阻断原因>
  > 建议追问草稿：<可直接复制到站点评论区的具体追问>

<!-- 仅 `--rev` 模式附带 -->

### 下一步建议

- 在站点「项目文档」页查看修订版 `<id>` 与上一版本的跨版本 Diff；
- 如需复审本次落地是否引入新冲突，运行 `spec-clarify review --diff <id>`。
```
