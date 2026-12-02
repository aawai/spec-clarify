---
name: spec-clarify
description: 用于执行 spec-clarify 全套工作流：配置当前 AI 工具的 MCP 接入与环境检查（mcp），审阅各类需求与规格文档（PRD、技术规格/RFC、API/SDK/CLI 契约、交互设计、数据与迁移方案等）排查冲突、歧义与实现缺漏并生成澄清文档（audit），需求升版增量复审（revise），对已生成的澄清文档执行三层质检（verify），查询全局澄清状态、筛选列表与单条详情（status / list / show），拉取已澄清条目回填文档/代码及标记或取消已落地（apply / ack / reopen），查看使用说明与子命令速查（help），以及维护审核文档（review.md）与 spec-clarify.config.json。当用户在项目中使用 spec-clarify 及其任意子命令、配置 spec-clarify MCP、审阅需求/规格文档、检查审核文档质量、查询澄清进度或回填澄清结论时激活。
---

# spec-clarify 工作流入口

[spec-clarify](https://github.com/aawai/spec-clarify) 把一份或多份 Markdown 审核文档拆成条目，交给需求/规格归属方（产品、业务或技术负责人）逐条澄清并保留记录。本 Skill 适用于业务 PRD、交互设计、API/SDK/CLI 规格、数据/AI 方案与系统迁移方案等各类需求文档，**执行前必须先完整读取对应参考文档**。

## 子命令路由

| 子命令 / 意图                                                                      | 必读文件                                                                                        | 说明                                                                   |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `mcp`（为当前 AI 代理/IDE 工具配置 `spec-clarify` MCP 接入与环境检查）             | [references/mcp.md](./references/mcp.md)                                                        | 按当前工具原生路径与格式安全合并本地 stdio 或远程 `/mcp` 配置          |
| `audit`（审阅需求/规格文档，查冲突、歧义与实现缺漏并生成或增量更新澄清文档）       | [references/audit.md](./references/audit.md) + [references/format.md](./references/format.md)   | 按文档类型与成熟度自适应审阅，产出或追加审核文档、同步配置并校验       |
| `revise`（需求升版或修订集变更后的增量复审）                                       | [references/audit.md](./references/audit.md) + [references/format.md](./references/format.md)   | 按「需求升版增量复审（revise）」节基于 Diff 增量复审，严守不改号       |
| `verify`（检查已生成的澄清文档是否存在结构、引用或内容问题）                       | [references/verify.md](./references/verify.md) + [references/format.md](./references/format.md) | 三层质检（硬校验、行号真实性、内容质量），默认只读诊断                 |
| `status` / `list` / `show`（查询全局进度、筛选列表或查看单条详情）                 | [references/query.md](./references/query.md)                                                    | MCP 优先、本地库存在时 CLI 降级的只读查询，禁止编造计数                |
| `apply`（拉取已澄清条目回填文档/代码并标记已落地；亦含单独 `ack` / `reopen` 回执） | [references/apply.md](./references/apply.md) + [references/format.md](./references/format.md)   | 歧义门禁 + 控制改动范围 + 区分本地/远程数据源记录 `applied`/`reopened` |
| `help` / `-h` / `--help` / 无参数或错误用法                                        | 无参 `help` 仅用本文件；`help <子命令>` 按需读对应 `references/`                                | 输出完整速查表或指定子命令用法；拦截未知子命令与缺参调用               |
| 仅编写、修订审核文档（`review.md`）与 `spec-clarify.config.json`，或查阅 MCP 规范  | [references/format.md](./references/format.md)                                                  | 严格遵循格式、编号、行号引用、配置与 MCP 回执契约                      |

## 常用调用示例

- `spec-clarify help` / `spec-clarify help audit`：查看全套子命令速查表或指定子命令用法
- `spec-clarify mcp`：按当前 AI 工具（Claude Code / Codex / Cursor / Antigravity / VS Code 等）自动配置 `spec-clarify` MCP
- `spec-clarify audit @docs/prd.md @src/auth/`：审阅需求文档并对照现有代码生成或增量追加澄清文档
- `spec-clarify revise v2` / `spec-clarify revise @docs/spec-v2.md`：针对修订版差异做增量复审
- `spec-clarify verify` / `spec-clarify verify @docs/review.md --fix`：对审核文档执行三层质检（默认只读，`--fix` 按安全底线修复）
- `spec-clarify status`：查看全局澄清进度、分组分布与下一步建议
- `spec-clarify list pending` / `spec-clarify list clarified unapplied` / `spec-clarify list 高 --group 登录`：按条件筛选条目列表
- `spec-clarify show L1 A2`：查看指定条目的审核意见、原文对照与完整澄清/讨论历史
- `spec-clarify apply` / `spec-clarify apply L1 A2` / `spec-clarify reopen L1`：拉取未落地澄清结论、回填源文档（或按明确指令改代码）并标记已落地，或取消指定条目的已落地标记

## 帮助与错误用法处理

- **显式帮助**：收到 `spec-clarify help`、`-h`、`--help` 或不带任何目标与意图的裸 `spec-clarify` 时，直接输出上方「子命令路由」与「常用调用示例」速查表，不读取项目文件；若写 `spec-clarify help <子命令>`：属上方 Skill 子命令则读取对应参考文档并仅展开该子命令用法，属下方 CLI 原生命令则执行 `npx --no-install spec-clarify help <命令>`（或直接给出其 CLI 参数说明）。
- **CLI 原生命令识别**：
  - 对话中请求标记或取消已落地（`spec-clarify ack <编号...>` / `spec-clarify reopen <编号...>`）时，按 [references/apply.md](./references/apply.md) 的回执规则处理（优先使用可写 MCP `resolve_items`，严禁跳过三态数据库与本地/远程核验直接运行本地 CLI）。
  - 对话中调用 `spec-clarify export` 时，必须先遵守下方「三态数据源与防静默建空库」核实配置 `database` 对应的本地 SQLite 文件是否存在：**本地数据库不存在时严禁执行或盲目引导直接运行本地 `npx spec-clarify export`**（远程 `/mcp` 项目请引导在站点顶栏点击「导出」下载全量报告，或用 `status` / `list` 查询）。
  - 对其余原生 CLI 命令（`init`、`serve`、`check`、`skill`、`user` 及 `-v`/`--version`），**不要判为未知 Skill 子命令**；说明其属于 CLI 命令并给出对应的 `npx spec-clarify <命令>` 用法（对无库副作用的只读命令如 `check`、`skill check`，可按上下文代为执行 `npx --no-install spec-clarify ...`；提及 `init` 时注意 AI 终端无 TTY，代为执行须显式传 `-y --title ... --review ... --documents ...`，且因 `-y` 不会自动修改 `.gitignore`，执行后须补检 `.gitignore` 是否已忽略数据库文件，否则引导用户在交互终端运行）。对话中调用 `spec-clarify mcp` 默认按 [references/mcp.md](./references/mcp.md) 为当前工具配置 MCP（仅在显式带 `--print-config` 或询问终端 stdio 启动方式时给出 `npx spec-clarify mcp` 用法）。
- **未知子命令**：当用户按 `spec-clarify <词>` 格式调用，且 `<词>` 既不在上方路由表也不是 CLI 原生命令（且不是明确的自然语言描述）时，**立即停止执行，不猜测意图**：说明 `<词>` 不是有效子命令，拼写相近时给出最可能的正确子命令建议，并附上完整速查表。
- **缺少必选参数**：出现以下情况时**立即停止执行，不盲扫全仓或修改文件**，提示正确用法并请用户补充：
  - `audit`：未提供待审需求/规格路径，且当前对话上下文中也未指定目标文档；
  - `revise`：未指定修订版 ID（如 `v2`）、新版/已改文档路径或 Git 基准引用（如 `HEAD~1`），且已配置 `documents` 下不存在未提交的 Git 变更（若存在未提交的源文档变更，先用 1 句话向用户确认是否针对当前工作区 `git diff` 执行复审）；
  - `show`：未提供任何条目编号（如 `L1`）。
- **无效筛选或选项**：如 `list` 传入无法识别的状态或选项，指出无效项并列出合法取值后停止。
- **自然语言兼容**：若用户以自然语言明确表达了意图与对象（例如“帮我检查 `@prd.md` 的需求冲突”），正常路由到对应子命令，不触发错误拦截。

## `audit` 参数约定

用户输入通常形如 `spec-clarify audit @target1 @target2 ...`：

1. **显式指定优先（守住一手溯源红线）**：若用户明确区分了“待审文档”与“参考文件/代码”（例如“审核 `@a.md`，参考 `@b.md` 与 `@src/auth/`”），按用户指定分工执行；但无论是否显式指定为参考，**其他 AI 审核文件、未定稿实施计划、架构/历史文档等辅助材料均严禁直接采信照搬**（若用户明确仅要求将既有审核报告按格式迁移为 `spec-clarify` 语法而不重新审阅，应改走 [references/format.md](./references/format.md) 并在写文件前确认）。
2. **未显式区分时的默认判定与信源分级**：
   - **Target（待审对象 · 需求一手源）**：需求 / PRD / 技术规格 / RFC / 原型类文档，属于本次真正交付归属方澄清的一手文档；若多份文档均属于本次待审需求，全部纳入 Target 并执行跨文档一致性检查；
   - **项目代码库（现状一手源，有代码必溯源）**：真实源码、Schema、配置与测试（无论用户是否显式 `@src/`，只要当前工作区存在对应业务代码，凡涉及现有实现、既有行为、字段/接口/权限与兼容性的判断都**必须从代码溯源**，不单独作为待审对象）；
   - **辅助参考（待核验线索，严禁直接采信）**：**其他 AI 已审核的文件/评审报告、实施计划/技术方案、既有架构文档、历史规格、会议纪要与草稿批注等**——仅用于启发排查方向与暴露计划中的隐性假设，**任何采信（无论是采纳问题点还是认可现状/已有定义）都必须回到 Target 原文、真实源码或 spec-clarify 已确认澄清记录拿到充分一手证据**；
   - 若某份文件（如实施计划、技术方案或 RFC）究竟属于本次正式 Target 还是辅助参考存在明显歧义，先用 1–2 句话向用户确认分工再开始审核。

## 核心硬约束

- **先定位已有配置**：任何操作前先定位项目现有的 `spec-clarify.config.json`（优先当前目录，若不存在则检查 `docs/`、`specs/` 等常见文档目录；若检出多份配置文件，优先匹配离目标文档最近的配置，无法唯一确定时列出路径请用户选择），避免重复创建；AI 自动运行本地 CLI 命令时统一使用 `npx --no-install spec-clarify ... -c <配置文件>`（本地未安装二进制时明确告知并执行人工/静态降级）。
- **三态数据源与防静默建空库**：
  1. **首选 MCP**（实时读取工作区与数据库）；
  2. **无 MCP + 本地数据库文件已存在**（检查配置 `database` 解析后的 SQLite 文件实际存在）：可用 `npx --no-install spec-clarify export -c <配置文件>` 读取历史记录；
  3. **无 MCP + 本地数据库文件不存在**：**严禁执行 `export`、`ack`、`reopen` 或启动本地 stdio `mcp`**（否则 `openDatabase` 会静默新建空库污染工作区）；对既有审核文档中已存在的正式条目遵循**保守假设（Fail-Safe）**，默认按“可能已在线澄清”对待，修改标题、`严重度`、`文档`、字段、正文或删除前须列清单请用户确认（唯独 `spec-clarify init` 生成的初始占位条目 `EX1` 在首次正式审阅时可直接替换）。
- **格式与编号红线**：所有审核文档的新建与修订必须先完整阅读 [references/format.md](./references/format.md)。条目编号在项目所有审核文档中唯一且**发布后绝不改动或复用**（含已删除的历史编号）。
- **行号引用规范**：Markdown 源文档的行号引用**严禁使用反引号包裹**（直接写 `specs/login.md:12` 或 `:12`；裸 `:12` 前紧邻英文字母或数字时须留空格），且正文或字段值使用裸 `:12` 时条目必须配置 `- 文档：<路径>`（单源文档项目也不例外，且 `- 文档：` 的值严禁加反引号、`@/` 前缀、`:行号` 或多文件），以确保站点生成跳转链接与「原文对照」。
- **交付前校验**：写入或修改审核文档与配置后，必须运行 `npx --no-install spec-clarify check -c <配置文件>` 校验通过后再交付。
