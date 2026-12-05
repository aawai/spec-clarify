# spec-clarify MCP 与环境接入指南（mcp）

本手册用于 `spec-clarify mcp`（或用户请求配置 `spec-clarify` MCP）：由 AI 助手依据**自身当前运行的代理/IDE 工具**原生路径与格式，安全合并本地 stdio 或远程 `/mcp` 配置。

> 若用户显式传入 `--print-config` 或询问如何在终端启动 stdio MCP 服务，直接给出 `npx --no-install -- spec-clarify mcp` 用法即可，无需改写配置文件。

## 1. 检查项目前置状态

1. 定位工作区 `spec-clarify.config.json`（先查当前目录，再查 `docs/`、`specs/` 等常见目录；多份配置列出路径请用户选择）。
2. 按接入模式核对前置条件：
   - **本地模式（stdio）**：必须存在 `spec-clarify.config.json` 且项目已安装 `spec-clarify`（存在 `node_modules/.bin/spec-clarify`）。
     - 尚未初始化时，引导用户运行 `npx spec-clarify init`；若经同意由 AI 在无 TTY 终端代为初始化，运行 `npx --no-install -- spec-clarify init -y --title <名称> --review <文件> --documents <glob> --gitignore`（支持多 `--documents` 或逗号分隔，并可通过 `--gitignore` 直接更新 `.gitignore`）。
     - 尚未安装依赖时，提示先安装后再配置本地 stdio。
   - **远程模式（Streamable HTTP `/mcp`）**：直连已部署站点 `https://<host>/mcp`，**无需本地安装 `spec-clarify` 包，甚至在纯文档仓或非 Node 仓库中无需本地 `spec-clarify.config.json`** 即可直接配置。
3. 若本地已有 `spec-clarify.config.json`，顺带检查 `database` 对应的 SQLite 文件是否存在及审核文档是否已有正式条目（非 `init` 初始 `EX1`），供第 3 步防误建空库提醒使用。

## 2. 识别当前代理工具与配置位置

不要假设所有工具都读取根目录 `.mcp.json`；按当前代理工具原生约定定位配置：

| 常见代理 / IDE 工具      | 典型配置文件路径                                                         | 格式与顶层键                       |
| ------------------------ | ------------------------------------------------------------------------ | ---------------------------------- |
| Claude Code              | 项目根 `.mcp.json`                                                       | JSON：`mcpServers`                 |
| Cursor                   | 项目 `.cursor/mcp.json` 或全局 `~/.cursor/mcp.json`                      | JSON：`mcpServers`                 |
| Gemini CLI               | 项目 `.gemini/settings.json` 或全局 `~/.gemini/settings.json`            | JSON：`mcpServers`                 |
| Antigravity（反重力）    | 全局 `~/.gemini/config/mcp_config.json` 或项目插件目录 `mcp_config.json` | JSON：`mcpServers`                 |
| VS Code / GitHub Copilot | 项目 `.vscode/mcp.json`                                                  | JSON：`servers`（非 `mcpServers`） |
| Codex CLI                | 项目 `.codex/config.toml` 或全局 `~/.codex/config.toml`                  | TOML：`[mcp_servers.spec-clarify]` |

- 不在上表的工具，按其官方文档或既有配置文件约定处理。
- 纯 CLI 代理未启用 MCP 客户端时，直接说明已安装的 `spec-clarify` Skill 与本地 CLI 命令（`check`、`export`、`ack`、`reopen`）即可完成本地协作，无需强行写 MCP 配置。

## 3. 写入前确认两项决策

修改任何配置前用 1–2 句话确认（用户指令已明确则直接沿用）：

1. **接入模式**：
   - **本地模式（stdio，单机默认）**：直连当前仓库与本地 SQLite。
     - _防误建空库提醒_：若审核文档已有正式条目（非 `init` `EX1`）但本地尚无 SQLite 文件，须显式提醒：「本地尚无澄清数据库文件；若团队使用远程澄清站点请选择远程 `/mcp` 模式，否则本地 stdio 启动后会新建空库」。
   - **远程模式（Streamable HTTP `/mcp`）**：连接已部署站点 `https://<host>/mcp`，需要服务地址与 Bearer 令牌（推荐绑定账号的个人访问令牌 PAT `sc_pat_...`，可在站点「账号」页或 `spec-clarify token create` 生成；旧版静态 `--mcp-token` 仅支持只读兼容模式）。
2. **权限级别**：
   - **只读（默认）**：开放 11 个只读工具（`list_items`、`get_item`、`get_items`、`get_project_info`、`list_documents`、`get_document`、`diff_document`、`search_documents`、`list_assets`、`get_asset`、`list_activity`）。
   - **启用写入（可选）**：仅在用户明确需要 AI 标记「已落地 / 取消已落地」（`resolve_items`，支持 `atomic: true`）或发表评论追问（`add_comment`）时开启本地 `--write`（单可评论账号时自动绑定评论身份，多账号加 `--user <用户名>`）或在远程使用授予对应 `resolve` / `comment` scope 的账号 PAT。

## 4. 生成并转换标准配置

### 本地模式（stdio）

用 CLI 生成标准启动参数，避免手拼出错：

- **项目级配置**（`cwd` 即项目根，如 `.mcp.json`、`.cursor/mcp.json`、`.codex/config.toml`）：
  ```sh
  npx --no-install -- spec-clarify mcp --print-config [-c <配置路径>] [--write] [--format <standard|vscode|codex|antigravity>]
  ```
- **全局配置**（如 `~/.gemini/config/mcp_config.json`、`~/.codex/config.toml`，进程启动时 `cwd` 通常不在项目根）：
  ```sh
  npx --no-install -- spec-clarify mcp --print-config --absolute [-c <配置路径>] [--write] [--format <standard|vscode|codex|antigravity>]
  ```
  `--absolute` 会输出当前 `node`、包内 `cli.mjs` 与配置文件的绝对路径；远程模式可直接传 `--http https://<host>/mcp --format <standard|vscode|codex|antigravity>` 生成对应片段。

按目标工具格式写入（保留 `command` 与 `args` 原值）：

- **`mcpServers` JSON 工具**：合并进 `mcpServers["<服务名>"]`。
- **VS Code `.vscode/mcp.json`**：合并进 `servers["<服务名>"]`（可附 `"type": "stdio"`）。
- **Codex TOML**：写入 `[mcp_servers.<服务名>]`，包含 `command = "..."` 与 `args = [...]`。

### 远程模式（Streamable HTTP）

按当前工具原生远程字段与环境变量语法写入（切勿混用）：

- **Claude Code（`.mcp.json`）**：`mcpServers` 下 `{ "type": "http", "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${SPEC_CLARIFY_MCP_TOKEN}" } }`。
- **VS Code（`.vscode/mcp.json`）**：`servers` 下 `{ "type": "http", "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${env:SPEC_CLARIFY_MCP_TOKEN}" } }`（或 `inputs`）。
- **Cursor（`.cursor/mcp.json` / `~/.cursor/mcp.json`）**：`mcpServers` 下 `{ "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${env:SPEC_CLARIFY_MCP_TOKEN}" } }`。
- **Gemini CLI（`.gemini/settings.json` / `~/.gemini/settings.json`）**：`mcpServers` 下用 **`httpUrl`**（非 `url`）：`{ "httpUrl": "https://<host>/mcp", "headers": { "Authorization": "Bearer $SPEC_CLARIFY_MCP_TOKEN" } }`。
- **Antigravity**：`mcpServers` 下写 `url` 与 `headers`（**不写 `type`**）。本机私有全局文件 `~/.gemini/config/mcp_config.json` 不支持 `${...}` 自动展开，须提示用户填入令牌；若写入随仓库共享的插件配置，严禁明文令牌，须按其原生变量占位符声明。
- **Codex CLI（`.codex/config.toml` / `~/.codex/config.toml`）**：`[mcp_servers.<服务名>]` 下写 `url = "https://<host>/mcp"` 与 `bearer_token_env_var = "SPEC_CLARIFY_MCP_TOKEN"`。

> **密钥安全底线**：严禁将真实 Bearer Token 明文写入会被 Git 追踪的项目配置文件（`.mcp.json`、`.cursor/mcp.json`、`.vscode/mcp.json`、`.codex/config.toml` 等）。优先使用工具原生环境变量引用，或仅写入未纳入版本控制的本机全局私有文件。

## 5. 安全合并与校验

1. **无损合并与多项目防冲突**：
   - 目标文件已存在时完整保留其他已有 MCP 服务；文件存在语法错误时**禁止覆盖**，指出错误请用户先修复。
   - 写入全局配置文件时，若已存在 `"spec-clarify"` 且指向**另一项目配置或远程地址**，严禁静默覆盖——改用带项目标识的服务名（如 `spec-clarify-<项目目录名>`）或先征得用户确认。
2. **验证与收尾**：
   - 告知用户修改的文件路径、服务键名与权限模式（只读 / 可写）。
   - 提醒按当前工具方式重载 MCP 配置，并可通过调用 `list_documents` 或 `list_items` 验证连通性。
