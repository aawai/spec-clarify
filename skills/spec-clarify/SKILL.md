---
name: spec-clarify
description: 用于执行 spec-clarify 全套工作流：审阅各类需求与规格文档（PRD、技术规格/RFC、API/SDK/CLI 契约、交互设计、数据与迁移方案等）排查冲突、歧义与实现缺漏并生成澄清文档（audit），需求升版增量复审（revise），对已生成的澄清文档执行三层质检（verify），查询全局澄清状态、筛选列表与单条详情（status / list / show），拉取已澄清条目回填文档/代码并标记已落地（apply），查看使用说明与子命令速查（help），以及维护审核文档（review.md）与 spec-clarify.config.json。当用户在项目中使用 spec-clarify 及其任意子命令、审阅需求/规格文档、检查审核文档质量、查询澄清进度或回填澄清结论时激活。
---

# spec-clarify 工作流入口

[spec-clarify](https://github.com/aawai/spec-clarify) 把一份或多份 Markdown 审核文档拆成条目，交给需求/规格归属方（产品、业务或技术负责人）逐条澄清并保留记录。本 Skill 适用于业务 PRD、交互设计、API/SDK/CLI 规格、数据/AI 方案与系统迁移方案等各类需求文档，**执行前必须先完整读取对应参考文档**。

## 子命令路由

| 子命令 / 意图                                                                     | 必读文件                                        | 说明                                                             |
| --------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| `audit`（审阅需求/规格文档，查冲突、歧义与实现缺漏并生成或增量更新澄清文档）      | `references/audit.md` + `references/format.md`  | 按文档类型与成熟度自适应审阅，产出或追加审核文档、同步配置并校验 |
| `revise`（需求升版或修订集变更后的增量复审）                                      | `references/audit.md` + `references/format.md`  | 按「需求升版增量复审（revise）」节基于 Diff 增量复审，严守不改号 |
| `verify`（检查已生成的澄清文档是否存在结构、引用或内容问题）                      | `references/verify.md` + `references/format.md` | 三层质检（硬校验、行号真实性、内容质量），默认只读诊断           |
| `status` / `list` / `show`（查询全局进度、筛选列表或查看单条详情）                | `references/query.md`                           | MCP 优先、本地库存在时 CLI 降级的只读查询，禁止编造计数          |
| `apply`（拉取已澄清条目回填文档/代码并标记已落地）                                | `references/apply.md` + `references/format.md`  | 歧义门禁 + 爆炸半径控制 + 带 `clarificationId` 回执              |
| `help` / `-h` / `--help` / 无参数或错误用法                                       | 仅使用本文件（无需读 `references/`）            | 输出完整速查表或指定子命令用法；拦截未知子命令与缺参调用         |
| 仅编写、修订审核文档（`review.md`）与 `spec-clarify.config.json`，或查阅 MCP 规范 | `references/format.md`                          | 严格遵循格式、编号、行号引用、配置与 MCP 回执契约                |

## 常用调用示例

- `spec-clarify help` / `spec-clarify help audit`：查看全套子命令速查表或指定子命令用法
- `spec-clarify audit @docs/prd.md @src/auth/`：审阅需求文档并对照现网代码生成或增量追加澄清文档
- `spec-clarify revise v2` / `spec-clarify revise @docs/spec-v2.md`：针对修订版差异做增量复审
- `spec-clarify verify` / `spec-clarify verify @docs/review.md --fix`：对审核文档执行三层质检（默认只读，`--fix` 按安全底线修复）
- `spec-clarify status`：查看全局澄清进度、分组分布与下一步建议
- `spec-clarify list pending` / `spec-clarify list clarified unapplied` / `spec-clarify list 高 --group 登录`：按条件筛选条目列表
- `spec-clarify show L1 A2`：查看指定条目的审核意见、原文对照与完整澄清/讨论历史
- `spec-clarify apply` / `spec-clarify apply L1 A2`：拉取未落地澄清结论、回填源文档（或按明确指令改代码）并标记已落地

## 帮助与错误用法处理

- **显式帮助**：收到 `spec-clarify help`、`-h`、`--help` 或不带任何目标与意图的裸 `spec-clarify` 时，直接输出上方「子命令路由」与「常用调用示例」速查表（若写 `spec-clarify help <子命令>`，可按需读取对应参考文档并仅展开该子命令的用法与参数说明），不读取项目文件。
- **CLI 原生命令识别**：若用户调用的是 `spec-clarify` 命令行工具的原生子命令（`serve`、`check`、`export`、`ack`、`reopen`、`mcp`、`skill`、`user`），**不要判为未知 Skill 子命令**；应说明其属于 CLI 命令并给出对应的 `npx spec-clarify <命令>` 用法（对只读命令如 `check`，可按上下文直接代为执行）。
- **未知子命令**：当用户按 `spec-clarify <词>` 格式调用，且 `<词>` 既不在上方路由表也不是 CLI 原生命令（且不是明确的自然语言描述）时，**立即停止执行，不猜测意图**：说明 `<词>` 不是有效子命令，拼写相近时给出最可能的正确子命令建议，并附上完整速查表。
- **缺少必选参数**：出现以下情况时**立即停止执行，不盲扫全仓或修改文件**，提示正确用法并请用户补充：
  - `audit`：未提供待审需求/规格路径，且当前对话上下文中也未指定目标文档；
  - `revise`：未指定修订版 ID（如 `v2`）或新版文档路径；
  - `show`：未提供任何条目编号（如 `L1`）。
- **无效筛选或选项**：如 `list` 传入无法识别的状态或选项，指出无效项并列出合法取值后停止。
- **自然语言兼容**：若用户以自然语言明确表达了意图与对象（例如“帮我检查 `@prd.md` 的需求冲突”），正常路由到对应子命令，不触发错误拦截。

## `audit` 参数约定

用户输入通常形如 `spec-clarify audit @target1 @target2 ...`：

1. **显式指定优先**：若用户明确区分了“待审文档”与“参考文件/代码”（例如“审核 `@a.md`，参考 `@b.md` 与 `@src/auth/`”），严格按用户指定执行。
2. **未显式区分时的默认判定**：
   - 需求 / PRD / 技术规格 / RFC / 原型类文档归为 **Target（待审对象）**；
   - 源代码目录、已有 API 契约、架构文档、历史规格归为 **Context（对照基准，仅用于发现与现状的冲突或实现缺口，不单独作为待审对象）**；
   - 若多份文档均属于本次待审需求，全部纳入 Target 并执行跨文档一致性检查；
   - 若角色存在明显歧义，先用 1–2 句话向用户确认 Target 与 Context 的分工再开始审核。

## 核心硬约束

- **先定位已有配置**：任何操作前先定位项目现有的 `spec-clarify.config.json`（优先当前目录，若不存在则检查 `docs/` 等常见文档目录），避免在已有子目录配置时于根目录重复创建；运行 CLI 命令时按实际路径传入 `-c <配置文件>`。
- **格式与编号红线**：所有审核文档的新建与修订必须先完整阅读 `references/format.md`。条目编号在项目所有审核文档中唯一且**发布后绝不改动或复用**。
- **保守假设（Fail-Safe）**：当无法连接 MCP 且本地不存在已有的 SQLite 数据库时，无法得知远程站点的澄清状态；此时对既有审核文档中**已存在的条目**默认按“可能已在线澄清”对待，修改其标题、字段、正文或删除前必须先列清单征得用户确认（避免推送后触发线上「需复核」）。
- **行号引用规范**：Markdown 源文档的行号引用**严禁使用反引号包裹**（直接写 `specs/login.md:12` 或 `:12`），以确保站点生成跳转链接与「原文对照」。
- **交付前校验**：写入或修改审核文档与配置后，必须运行 `npx spec-clarify check` 校验通过后再交付。
