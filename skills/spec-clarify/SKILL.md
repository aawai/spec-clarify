---
name: spec-clarify
description: 执行 spec-clarify 澄清工作流：配置 MCP 接入（mcp）、审阅需求/规格文档生成澄清条目（audit）、升版增量复审（revise）、三层质检（verify）、查询进度与详情（status / list / show）、落地回填与回执（apply / ack / reopen）、查看用法（help），以及维护审核文档与 spec-clarify.config.json。当用户使用 spec-clarify 子命令、审阅需求文档、检查审核文档质量、查询澄清进度或回填澄清结论时激活。
---

# spec-clarify 工作流入口

[spec-clarify](https://github.com/aawai/spec-clarify) 把一份或多份 Markdown 审核文档拆成条目，交给需求/规格归属方逐条澄清并保留只追加记录。**执行前必须先完整读取路由表对应的参考文档。**

## 子命令路由

| 子命令 / 意图                                               | 必读文件                                                                                        | 说明                                                                    |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `mcp`（配置当前 AI 工具的 MCP 接入）                        | [references/mcp.md](./references/mcp.md)                                                        | 按当前代理/IDE 原生路径与格式合并 stdio 或远程 `/mcp` 配置              |
| `audit`（审阅需求/规格文档生成澄清文档）                    | [references/audit.md](./references/audit.md) + [references/format.md](./references/format.md)   | 按文档类型与成熟度独立审阅、代码溯源、生成/追加条目并校验               |
| `revise`（需求升版或修订集增量复审）                        | [references/audit.md](./references/audit.md) + [references/format.md](./references/format.md)   | 按 `audit.md` 的 `revise` 节基于真实 Diff 增量复审，严守不改号          |
| `verify`（对审核文档执行三层质检）                          | [references/verify.md](./references/verify.md) + [references/format.md](./references/format.md) | 硬校验、引用真实性、内容质量；默认只读诊断                              |
| `status` / `list` / `show`（查询进度、详情或只读文档/Diff） | [references/query.md](./references/query.md)                                                    | MCP 优先、本地库存在时 CLI 降级的只读查询，禁止编造计数                 |
| `apply` / `ack` / `reopen`（回填已澄清结论与变更落地回执）  | [references/apply.md](./references/apply.md)                                                    | 状态/歧义门禁、控制改动范围并安全写入回执（改配置时按需读 `format.md`） |
| `help` / `-h` / `--help` / 无参数调用                       | 无参 `help` 仅用本文件；`help <子命令>` 按需读对应参考                                          | 输出速查表或单命令用法；拦截未知子命令与缺参调用                        |
| 仅编写/迁移 `review.md` 与配置文件，或查 MCP 规范           | [references/format.md](./references/format.md)                                                  | 遵循格式、编号、行号引用、配置 schema 与 MCP 契约                       |

## 常用调用示例

- `spec-clarify help` / `spec-clarify help audit`：查看全套速查表或指定子命令用法
- `spec-clarify mcp`：按当前 AI 工具（Claude Code / Codex / Cursor / Antigravity / VS Code 等）自动配置 MCP
- `spec-clarify audit @docs/prd.md @src/auth/`：审阅需求文档并对照源码生成或追加澄清文档
- `spec-clarify revise v2` / `spec-clarify revise @docs/spec-v2.md`：基于修订版或新版文档做增量复审
- `spec-clarify verify` / `spec-clarify verify @docs/review.md --fix`：三层质检（默认只读，`--fix` 按安全底线修复）
- `spec-clarify status`：查看全局澄清进度、分组分布与下一步建议
- `spec-clarify list pending` / `spec-clarify list clarified unapplied` / `spec-clarify list 高 --group 登录`：按条件筛选条目
- `spec-clarify show L1 A2`：查看指定条目的审核意见、原文对照与完整澄清/讨论历史
- `spec-clarify apply` / `spec-clarify apply L1 A2` / `spec-clarify ack L1` / `spec-clarify reopen L1`：回填已澄清结论或单独变更落地标记

## 帮助与错误用法处理

- **显式帮助**：收到 `spec-clarify help`、`-h`、`--help` 或不带目标与意图的裸 `spec-clarify` 时，直接输出上方「子命令路由」与「常用调用示例」，不读取项目文件。`spec-clarify help <子命令>` 属 Skill 子命令则读对应参考展开，属 CLI 原生命令则执行 `npx --no-install -- spec-clarify help <命令>`（或直接给出其 CLI 用法）。
- **CLI 原生命令识别**（勿判为未知 Skill 子命令）：
  - `ack` / `reopen`：按 [references/apply.md](./references/apply.md) 处理（优先可写 MCP，严禁跳过三态与本地/远程核验直跑本地 CLI）。
  - `export`：先遵守下方「三态数据源」核实本地 SQLite 文件存在后方可执行；本地无库时严禁运行 `npx --no-install -- spec-clarify export`（远程站点请引导从顶栏「导出」下载，或改用 `status` / `list`）。
  - `init`、`serve`、`check`、`backup`、`skill`、`user`、`-v`/`--version`：说明其为 CLI 命令并给出 `npx spec-clarify <命令>` 用法；无库副作用的只读命令（如 `check`、`skill check`、`user list`）可按需代为执行（写命令如 `user add` 会创建/修改数据库，无本地库时勿代跑）。
  - 代为执行 `init` 时注意 AI 终端无 TTY：可显式传 `-y --title <名称> --review <文件> --documents <glob> --gitignore`（支持多 `--documents` 或逗号分隔，`--gitignore` 直接更新 `.gitignore`，支持 `--admin-username` 与 `--json`）。
  - `spec-clarify mcp` 默认按 [references/mcp.md](./references/mcp.md) 配置当前工具；仅显式带 `--print-config` 或询问终端 stdio 启动方式时给出 CLI 用法。
- **未知子命令**：按 `spec-clarify <词>` 调用且 `<词>` 既不在路由表也非 CLI 原生命令（且非明确自然语言请求）时，**立即停止、不猜测意图**，给出相近拼写建议与速查表。
- **缺少必选参数**（立即停止，不盲扫全仓或改文件，提示补参）：
  - `audit`：未提供待审需求/规格路径且上下文中无指定目标；
  - `revise`：未指定修订版 ID、新版文档或 Git 基准，且已配置 `documents` 下无未提交 Git 变更（若有未提交源文档变更，先用 1 句话确认是否针对工作区 `git diff` 复审）；
  - `show` / `ack` / `reopen`：未提供任何条目编号（如 `L1`）。
- **无效筛选或选项**：如 `list` 传入无法识别的状态或选项，指出无效项并列出合法取值后停止。
- **自然语言兼容**：用户以自然语言清晰表达意图与对象（如“帮我检查 `@prd.md` 的需求冲突”）时，正常路由到对应子命令。

## 全局硬红线（全工作流唯一基准）

1. **先定位配置与统一 CLI 调用**：任何操作前先定位已有 `spec-clarify.config.json`（先查当前目录，再查 `docs/`、`specs/` 等常见文档目录；多份配置优先匹配离目标最近者，无法唯一确定时请用户选择），避免重复创建。AI 执行本地 CLI 统一使用 `npx --no-install -- spec-clarify <命令> -c <配置文件>`（本地未安装二进制时明确告知并执行静态/人工降级）。
2. **三态数据源与防静默建空库**：
   - **状态 1（首选 MCP）**：实时读取工作区与数据库。
   - **状态 2（无 MCP + 本地 SQLite 文件已存在）**：确认配置 `database` 解析后的文件在磁盘上真实存在后，方可用 `export` / `ack` / `reopen`；**严禁**将仓库里历史残留的静态导出 Markdown 当作实时状态（除非用户显式指定该离线文件并标明快照性质）。
   - **状态 3（无 MCP + 本地 SQLite 文件不存在）**：只读 `export`、`user list` 与只读 `mcp` 虽不会静默建空库，但仍看不到远程站点的在线记录——**严禁**执行本地写命令（`ack` / `reopen` / `mcp --write`）或将本地空结果误判为远程项目全未澄清。此时对既有审核文档中的正式条目遵循**保守假设（Fail-Safe）**，一律按“可能已在线澄清”对待——修改会改变 `digest` 的字段/正文或删除前须列清单请用户确认（唯独 `spec-clarify init` 生成的初始占位模板 `### EX1 示例待澄清项` 在首次正式审阅时可直接替换）。
3. **编号、格式与 MCP 契约归口**：所有审核文档编写、行号引用、`digest` 触发条件、配置 schema 与 MCP 翻页/回执规则以 [references/format.md](./references/format.md) 为唯一权威标准。条目编号全局唯一且**发布后绝不改动或复用**（含历史已删编号）。
4. **改后必校验**：新建或修改审核文档与配置后，必须运行 `npx --no-install -- spec-clarify check -c <配置文件>` 通过后再交付。
