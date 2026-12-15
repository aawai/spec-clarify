---
name: spec-clarify
description: 执行 spec-clarify 澄清工作流：配置 MCP 接入（mcp）、审阅需求/规格文档及升版增量复审（review / review --diff，兼容旧名 audit / revise）、审核文档三层质检（lint，兼容旧名 verify）、复核产品澄清完整性与衍生新问题（review-answers）、查询进度与详情（status / list / show）、落地回填与回执（apply / ack / reopen）、查看用法（help），以及维护审核文档与 spec-clarify.config.json。当用户使用 spec-clarify 子命令、审阅需求文档、检查审核文档质量、复核产品澄清结论、查询澄清进度或回填澄清结论时激活。
---

# spec-clarify 工作流入口

[spec-clarify](https://github.com/aawai/spec-clarify) 把一份或多份 Markdown 审核文档拆成条目，交给需求/规格归属方逐条澄清并保留只追加记录。

> **快速路径（所有 `help` 零工具直出）**：收到 `spec-clarify help`、`spec-clarify help <子命令>`、`-h`、`--help` 或不带目标与意图的裸 `spec-clarify` 时，**严禁调用任何工具（不查配置、不扫目录、不读 `references/`、不连 MCP、不跑 CLI）**，直接基于本文件的「用户速查卡片」或「单命令速查摘要」以原生 Markdown 秒出回答后立即结束；执行其他实际工作流前须完整读取「子命令路由（AI 内部）」对应的参考文档。

## 用户速查卡片（无参 `help` 直接以原生 Markdown 输出）

> 流程：`review` → `lint` → 产品澄清 → `review-answers` → `apply` → `review --diff`

### 核心工作流

| 子命令               | 常用写法                                    | 说明                                                                  |
| :------------------- | :------------------------------------------ | :-------------------------------------------------------------------- |
| **`review`**         | `spec-clarify review @docs/prd.md [@src/]`  | 审阅需求并对照源码，生成或追加待澄清条目                              |
| **`lint`**           | `spec-clarify lint [@review.md] [--fix]`    | 对审核文档做格式、行号与质量三层质检                                  |
| **`review-answers`** | `spec-clarify review-answers [--unapplied]` | 复核产品澄清完整性、冲突与衍生新问题（支持 `--comment` / `--append`） |
| **`apply`**          | `spec-clarify apply [编号...] [--rev [ID]]` | 回填已澄清结论并回执（`--rev` 保留原文档并按修订目录修正）            |
| **`review --diff`**  | `spec-clarify review --diff [v2\|@新版.md]` | 基于修订版、新版文档或 `git diff` 增量复审                            |

### 查询、回执与环境

| 子命令               | 常用写法                                                   | 说明                                           |
| :------------------- | :--------------------------------------------------------- | :--------------------------------------------- |
| **`status`**         | `spec-clarify status`                                      | 查看全局澄清进度、分组分布与下一步建议         |
| **`list`**           | `spec-clarify list [pending\|clarified\|高\|--assignee]`   | 按状态、落地标记、严重度、负责人或分组筛选条目 |
| **`show`**           | `spec-clarify show <编号...>`                              | 查看审核意见、原文对照与完整澄清/讨论记录      |
| **`activity`**       | `spec-clarify activity [--limit N]`                        | 查看全项目最近澄清、评论、回执与认领动态       |
| **`ack` / `reopen`** | `spec-clarify ack <编号>` · `reopen <编号>`                | 单独标记已落地或取消已落地状态                 |
| **`mcp`**            | `spec-clarify mcp`                                         | 为当前 AI 工具自动配置本地或远程 MCP           |
| **终端 CLI**         | `npx spec-clarify init \| serve \| check \| user \| token` | 终端建站、校验与账号/令牌管理                  |

> 单命令详情：`spec-clarify help <子命令>`（兼容旧名 `audit` / `revise` / `verify`）

## 单命令速查摘要（`help <子命令>` 零工具直出数据源）

输出单命令帮助时直接消费本节，展开为原生 Markdown 卡片（`### spec-clarify <子命令>` + 1 句作用 + 两栏 `参数 / 选项 | 说明` 表格 + `sh` 示例块 + `>` 底部提示），不暴露 `references/` 路径：

- **`review`**（兼容旧名 `audit`）：审阅需求/规格文档并对照真实源码，生成或追加待澄清条目。
  - 语法：`spec-clarify review <@需求文档...> [@源码或参考...]`
  - 参数：`<@需求文档...>` 必选（支持多份 PRD/规格/原型做跨文档一致性检查）；`[@源码或参考...]` 可选（有业务代码时默认主动溯源，辅助评审报告仅作待核验线索）。
  - 示例：`spec-clarify review @docs/prd.md`；`spec-clarify review @docs/prd.md @src/auth/`
  - 注意：坚持一手证据铁律与真实物理行号，面向业务/产品禁用研发黑话；写入后自动运行 `spec-clarify check` 校验。
- **`review --diff`**（兼容旧名 `revise`）：基于源文档修订版、新版文件或工作区 `git diff` 做增量复审。
  - 语法：`spec-clarify review --diff [修订ID|@新版文档]`
  - 参数：`修订ID` 对应配置 `revisions[].id`（如 `v2`、`r1`）；`@新版文档` 指定独立新版文件；省略时若 `documents` 下有未提交 Git 变更，确认后复审工作区 `git diff`。
  - 示例：`spec-clarify review --diff v2`；`spec-clarify review --diff @docs/spec-v2.md`；`spec-clarify review --diff`
  - 注意：缺少真实原文/Diff 时拒绝执行；绝不改号，修改会影响已澄清条目 `digest` 的内容前先征求确认。
- **`lint`**（兼容旧名 `verify`）：对审核文档执行三层质检（硬校验、行号与源码真实性、写法与内容质量）。
  - 语法：`spec-clarify lint [@审核文档] [--fix]`
  - 参数：`[@审核文档]` 可选（省略时检查配置中全部 `reviews`）；`--fix` 仅自动修复不改变已澄清条目 `digest` 的安全项及未澄清条目的客观语法错误。
  - 示例：`spec-clarify lint`；`spec-clarify lint @docs/review.md --fix`
  - 注意：默认纯只读出三档诊断（阻断/警告/提示）；涉及改变已澄清条目 `digest` 或改写语义的问题须先列清单确认。
- **`review-answers`**：产品澄清完成后、`apply` 落地前（或阶段终验时）执行四层复核，检查答复完整度、交叉/源码冲突与衍生新问题。
  - 语法：`spec-clarify review-answers [编号...] [--unapplied] [--group <分组>] [--since <澄清ID>] [--comment] [--append]`
  - 参数：无参默认检查**全部已澄清条目**（含已落地与未落地）并汇总剩余 `open`/`stale`/`awaitingReply` 缺口；`[编号...]`、`--unapplied`、`--group`、`--since` 用于缩小范围；`--comment` / `--append` 附带待确认写回清单。
  - 示例：`spec-clarify review-answers`；`spec-clarify review-answers --unapplied`；`spec-clarify review-answers L1 A2 --comment`
  - 注意：默认纯只读，即便带 `--comment` / `--append` 也须二次确认后才调用 `add_comment` 或追加新条目；严禁改动已有已澄清条目的 `digest`。
- **`status`**：查看全项目澄清总体进度、分组进度表与下一步建议。
  - 语法：`spec-clarify status`（无必选参数）
  - 示例：`spec-clarify status`
  - 注意：优先通过 MCP 实时统计，无本地库时仅做静态条目盘点，绝不编造 `0%` 在线进度。
- **`list`**：按状态、落地标记、严重度、负责人、分组或关键词筛选条目列表。
  - 语法：`spec-clarify list [状态|落地|严重度] [--group <分组>] [--assignee <mine|unassigned|用户名>] [--offset N]`
  - 参数：状态支持 `pending`（默认）/ `open` / `clarified` / `stale` / `awaiting` / `all`；落地支持 `unapplied` / `applied`（仅传落地状态时自动设 `status=clarified`）；支持严重度（如 `高`、`none`）、`--group`、`--assignee` 与翻页。
  - 示例：`spec-clarify list pending`；`spec-clarify list clarified unapplied`；`spec-clarify list 高 --assignee unassigned --group 登录`
  - 注意：未连 MCP 且无本地库时无法按在线状态或负责人筛选。
- **`show`**：查看指定条目的完整审核意见、原文对照与澄清/评论/回执时间线。
  - 语法：`spec-clarify show <编号...>`
  - 参数：`<编号...>` 必选（支持同时传入多个编号，如 `L1 A2`）。
  - 示例：`spec-clarify show L1`；`spec-clarify show L1 A2`
  - 注意：包含当前负责人、已撤回标记处理、行内评论定位与关联条目/反向引用；`stale` 条目会显式提醒需重新确认澄清。
- **`activity`**：查看全项目最近澄清、评论、撤回、已答复、落地回执与认领动态。
  - 语法：`spec-clarify activity [--limit N] [--cursor <游标>]`
  - 参数：`--limit` 限制条数（默认 50，上限 200）；`--cursor` 传入上次返回的 `nextCursor` 精确增量拉取。
  - 示例：`spec-clarify activity`；`spec-clarify activity --limit 20`
  - 注意：优先调用 MCP `list_activity`，未连 MCP 且无本地库时无法获取在线动态。
- **`apply`**：拉取已澄清且未落地的条目，核实无歧义后回填源文档（或指定代码）并写入「已落地」回执。
  - 语法：`spec-clarify apply [编号...] [--rev [修订ID]] [--label <展示名>]`
  - 参数：`[编号...]` 省略时默认处理全部「已澄清且未落地」条目；`--rev [修订ID]` 保留基线原文档，按稀疏修订目录复制最新有效版本修正并接入 `revisions`（省略 ID 时顺延既有风格或默认 `r1`）；`--label` 自定义站点展示名。
  - 示例：`spec-clarify apply`；`spec-clarify apply --rev`；`spec-clarify apply L1 A2 --rev r1`
  - 注意：结论含糊或存在未回复追问时自动暂缓并生成追问草稿；默认仅改源文档；新建修订版、超 5 条或涉及基线行号漂移时改前先确认。
- **`ack` / `reopen`**：对已自行落地的条目单独标记「已落地」或撤销「已落地」标记。
  - 语法：`spec-clarify ack <编号...>` / `spec-clarify reopen <编号...>`
  - 参数：`<编号...>` 必选；优先通过可写 MCP `resolve_items` 携带 `latestClarification.id` 写入回执。
  - 示例：`spec-clarify ack L1 A2`；`spec-clarify reopen L1`
  - 注意：仅适用 `clarified` 条目（`stale` 会被拒绝）；远程只读 MCP 模式下严禁偷跑本地 CLI。
- **`mcp`**：按当前 AI 工具（Claude Code / Codex / Cursor / Antigravity / VS Code 等）原生路径与格式自动合并 MCP 配置。
  - 语法：`spec-clarify mcp [--print-config]`
  - 参数：默认交互确认本地 stdio 或远程 `/mcp` 模式及只读/可写权限后无损合并；`--print-config` 仅输出配置片段。
  - 示例：`spec-clarify mcp`；`npx spec-clarify mcp --print-config`
  - 注意：严禁将明文 Bearer Token 写入受 Git 追踪的项目配置文件。
- **终端 CLI 原生命令**（`init`、`serve`、`check`、`export`、`backup`、`skill`、`user`、`token`）：直接给出 `npx spec-clarify <命令>` 简要用途并提示在终端运行 `npx spec-clarify <命令> --help` 查看完整参数（零工具直出，无需起子进程）：
  - `init`（初始化配置、示例审核文档与管理员账号）｜`serve`（启动自托管澄清站点）｜`check`（校验配置、源文档、修订集与审核文档）｜`export`（导出澄清记录为 Markdown）｜`backup`（SQLite WAL 在线热备）｜`skill`（查看路径、安装更新或检查内置 Skill 一致性）｜`user`（账号增查改密与启停）｜`token`（PAT 个人访问令牌管理）。

## 子命令路由（AI 内部参考，勿整表甩给用户）

| 子命令 / 意图                                                                  | 必读文件                                                                                                        | 说明                                                                                                    |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `mcp`（配置当前 AI 工具的 MCP 接入）                                           | [references/mcp.md](./references/mcp.md)                                                                        | 按当前代理/IDE 原生路径与格式合并 stdio 或远程 `/mcp` 配置                                              |
| `review`（审阅需求/规格文档生成澄清文档；兼容旧名 `audit`）                    | [references/review.md](./references/review.md) + [references/format.md](./references/format.md)                 | 按文档类型与成熟度独立审阅、代码溯源、生成/追加条目并校验                                               |
| `review --diff`（需求升版增量复审；兼容旧名 `revise`）                         | [references/review.md](./references/review.md) + [references/format.md](./references/format.md)                 | 按 `review.md` 的 `review --diff` 节基于真实 Diff 增量复审，严守不改号                                  |
| `lint`（对审核文档执行三层质检；兼容旧名 `verify`）                            | [references/lint.md](./references/lint.md) + [references/format.md](./references/format.md)                     | 硬校验、引用真实性、内容质量；默认只读诊断（`--fix` 按安全底线修复）                                    |
| `review-answers`（复核产品澄清完整性、一致性与衍生新问题）                     | [references/review-answers.md](./references/review-answers.md) + [references/format.md](./references/format.md) | 四层复核，默认全量只读；二次确认后可 `add_comment` 追问或追加衍生新条目（写新条目时同步读 `review.md`） |
| `status` / `list` / `show` / `activity`（查询进度、详情、动态或只读文档/Diff） | [references/query.md](./references/query.md)                                                                    | MCP 优先、本地库存在时 CLI 降级的只读查询，禁止编造计数                                                 |
| `apply` / `ack` / `reopen`（回填已澄清结论与变更落地回执）                     | [references/apply.md](./references/apply.md)                                                                    | 状态/歧义门禁、支持 `--rev` 保留原文档按修订目录复制修正并安全写入回执（改配置时同步读 `format.md`）    |
| `help` / `-h` / `--help` / 无参数调用                                          | 全程仅用本文件（零工具直出）                                                                                    | 输出精简速查卡片或单命令帮助卡片；拦截未知子命令与缺参调用                                              |
| 仅编写/迁移 `review.md` 与配置文件，或查 MCP 规范                              | [references/format.md](./references/format.md)                                                                  | 遵循格式、编号、行号引用、配置 schema 与 MCP 契约                                                       |

## 帮助与错误用法处理

- **显式帮助**（全部走顶部零工具快速路径，**严禁调用任何工具**）：
  - 无参 `spec-clarify help`、`-h`、`--help` 或裸 `spec-clarify`：直接以原生 Markdown 输出「用户速查卡片」（不要包在 ` ```text ` 代码块中）。
  - 单命令 `spec-clarify help <子命令>`（含下方兼容旧名与终端 CLI 原生命令）：直接消费本文件「单命令速查摘要」，按「`### spec-clarify <子命令>` + 1 句作用 + 两栏 `参数 / 选项 | 说明` 表格 + `sh` 示例块 + `>` 底部提示」以原生 Markdown 秒出回答（不读 `references/`、不跑 CLI 子进程、不暴露内部文件路径）。
- **旧子命令兼容别名**（勿判为未知子命令，正常执行对应工作流，必要时顺带提示新主名）：
  - `audit` → 等价于 `review`；
  - `revise` → 等价于 `review --diff`；
  - `verify` → 等价于 `lint`。
- **CLI 原生命令识别**（勿判为未知 Skill 子命令）：
  - `ack` / `reopen`：按 [references/apply.md](./references/apply.md) 处理（优先可写 MCP，严禁跳过三态与本地/远程核验直跑本地 CLI）。
  - `export`：先遵守下方「三态数据源」核实本地 SQLite 文件存在后方可执行；本地无库时严禁运行 `npx --no-install -- spec-clarify export`（远程站点请引导从顶栏「导出」下载，或改用 `status` / `list`）。
  - `init`、`serve`、`check`、`backup`、`skill`、`user`、`token`、`-v`/`--version`：说明其为 CLI 命令并给出 `npx spec-clarify <命令>` 用法；无库副作用的只读命令（如 `check`、`skill check`、`user list`）可按需代为执行（写命令如 `user add` 会创建/修改数据库，无本地库时勿代跑）。
  - 代为执行 `init` 时注意 AI 终端无 TTY：可显式传 `-y --title <名称> --review <文件> --documents <glob> --gitignore`（支持多 `--documents` 或逗号分隔，`--gitignore` 直接更新 `.gitignore`，支持 `--admin-username` 与 `--json`）。
  - `spec-clarify mcp` 默认按 [references/mcp.md](./references/mcp.md) 配置当前工具；仅显式带 `--print-config` 或询问终端 stdio 启动方式时给出 CLI 用法。
- **未知子命令**：按 `spec-clarify <词>` 调用且 `<词>` 既不在路由表（含旧名兼容）也非 CLI 原生命令（且非明确自然语言请求）时，**立即停止、不调用工具、不猜测意图**，给出相近拼写建议与「用户速查卡片」。
- **缺少必选参数**（立即停止，不盲扫全仓或改文件，提示补参）：
  - `review`（或旧名 `audit`）：未提供待审需求/规格路径且上下文中无指定目标；
  - `review --diff`（或旧名 `revise`）：未指定修订版 ID、新版文档或 Git 基准，且已配置 `documents` 下无未提交 Git 变更（若有未提交源文档变更，先用 1 句话确认是否针对工作区 `git diff` 复审）；
  - `show` / `ack` / `reopen`：未提供任何条目编号（如 `L1`）。
  - 注：`review-answers` 允许无参数调用，默认检查全部已澄清条目并汇总剩余未决缺口。
- **无效筛选或选项**：如 `list` 或 `review-answers` 传入无法识别的状态或选项，指出无效项并列出合法取值后停止。
- **自然语言兼容**：用户以自然语言清晰表达意图与对象（如“帮我检查 `@prd.md` 的需求冲突”“产品澄清完了，帮我查查答得全不全、有没有新问题”）时，正常路由到对应子命令。

## 全局硬红线（全工作流唯一基准）

1. **先定位配置与统一 CLI 调用**（所有 `help` / 未知子命令 / 缺参拦截除外）：执行实际工作流前先定位已有 `spec-clarify.config.json`（先查当前目录，再查 `docs/`、`specs/` 等常见文档目录；多份配置优先匹配离目标最近者，无法唯一确定时请用户选择），避免重复创建。AI 执行本地 CLI 统一使用 `npx --no-install -- spec-clarify <命令> -c <配置文件>`（本地未安装二进制时明确告知并执行静态/人工降级）。
2. **三态数据源与防静默建空库**：
   - **状态 1（首选 MCP）**：实时读取工作区与数据库。
   - **状态 2（无 MCP + 本地 SQLite 文件已存在）**：确认配置 `database` 解析后的文件在磁盘上真实存在后，方可用 `export` / `ack` / `reopen`；**严禁**将仓库里历史残留的静态导出 Markdown 当作实时状态（除非用户显式指定该离线文件并标明快照性质）。
   - **状态 3（无 MCP + 本地 SQLite 文件不存在）**：只读 `export`、`user list` 与只读 `mcp` 虽不会静默建空库，但仍看不到远程站点的在线记录——**严禁**执行本地写命令（`ack` / `reopen` / `mcp --write`）或将本地空结果误判为远程项目全未澄清。此时对既有审核文档中的正式条目遵循**保守假设（Fail-Safe）**，一律按“可能已在线澄清”对待——修改会改变 `digest` 的字段/正文或删除前须列清单请用户确认（唯独 `spec-clarify init` 生成的初始占位模板 `### EX1 示例待澄清项` 在首次正式审阅时可直接替换）。
3. **编号、格式与 MCP 契约归口**：所有审核文档编写、行号引用、`digest` 触发条件、配置 schema 与 MCP 翻页/回执规则以 [references/format.md](./references/format.md) 为唯一权威标准。条目编号全局唯一且**发布后绝不改动或复用**（含历史已删编号）。
4. **改后必校验（`--strict` 强卡点）**：新建或修改审核文档与配置后，必须运行 `npx --no-install -- spec-clarify check --strict -c <配置文件>`（审阅业务/产品 PRD 时加 `--prd`）；全新项目须退出码 0 零警告，增量项目须确保**本次新增与未澄清条目 0 warning**（老项目存量已澄清条目严禁静默改写以免触发「需复核」，在汇报中注明即可）。
