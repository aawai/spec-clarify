# spec-clarify MCP 与环境接入指南（mcp）

本手册用于 `spec-clarify mcp`（或用户请求「帮我配置 spec-clarify MCP / 接入 spec-clarify」）：由 AI 助手根据**自身当前运行的代理/IDE 工具**，安全地配置 `spec-clarify` MCP 或引导使用本地 CLI。

> 若用户显式传入 `--print-config` 或询问如何在终端启动 stdio MCP 服务，直接给出对应的 `npx spec-clarify mcp` 命令用法即可，无需改写配置文件。

## 1. 检查项目前置状态

1. 查找工作区中的 `spec-clarify.config.json`（先查当前目录，再查 `docs/`、`specs/` 等常见文档目录；若发现多份配置文件，列出路径请用户选择）。
2. 按预期接入方式区分前置条件：
   - **本地模式（stdio）**：必须存在 `spec-clarify.config.json`，且项目已安装 `spec-clarify`（存在 `node_modules/.bin/spec-clarify`）。若尚未初始化，提示用户运行 `npx spec-clarify init`（或在用户同意后以 `npx --no-install spec-clarify init -y --title ... --review ... --documents ...` 初始化，因 `-y` 非交互模式不会自动更新 `.gitignore`，执行后须同步检查 `.gitignore` 是否已忽略数据库文件，如 `**/spec-clarify.db*` 或实际相对路径）；若未安装依赖，提示先安装后再配置本地 stdio。
   - **远程模式（Streamable HTTP `/mcp`）**：直连已部署站点的 `https://<host>/mcp`，**无需本地安装 `spec-clarify` npm 包，甚至在纯文档仓或非 Node 仓库中无需本地 `spec-clarify.config.json`** 即可直接配置。
3. 若本地已存在 `spec-clarify.config.json`，顺带检查其 `database` 字段对应的本地 SQLite 文件是否已存在，以及审核文档是否已有正式条目（非 `init` 初始 `EX1`），供第 3 步提示参考。

## 2. 识别当前代理工具与配置位置

不同 AI 工具的 MCP 配置文件路径与格式各不相同，**不要假设所有工具都读取根目录 `.mcp.json`**；优先依据当前代理工具自身的原生配置约定处理：

| 常见代理 / IDE 工具      | 典型配置文件路径                                                                                      | 格式与顶层键                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Claude Code              | 项目根 `.mcp.json`                                                                                    | JSON：`mcpServers`                 |
| Cursor                   | 项目 `.cursor/mcp.json` 或全局 `~/.cursor/mcp.json`                                                   | JSON：`mcpServers`                 |
| Gemini CLI               | 项目 `.gemini/settings.json` 或全局 `~/.gemini/settings.json`                                         | JSON：`mcpServers`                 |
| Antigravity（反重力）    | 全局 `~/.gemini/config/mcp_config.json` 或插件 `.agents/plugins/<name>/mcp_config.json`（含清单文件） | JSON：`mcpServers`                 |
| VS Code / GitHub Copilot | 项目 `.vscode/mcp.json`                                                                               | JSON：`servers`（非 `mcpServers`） |
| Codex CLI                | 项目 `.codex/config.toml` 或全局 `~/.codex/config.toml`                                               | TOML：`[mcp_servers.spec-clarify]` |

- 若当前代理工具不在上表，按该工具自身的官方文档或既有配置文件约定定位路径与格式。
- 若当前工具以 CLI + Skill 为主且未启用 MCP 客户端（如纯 CLI 代理），直接告知用户：已安装的 `spec-clarify` Skill 与本地 CLI 命令（`check`、`export`、`ack`、`reopen` 等）即可完成本地全部协作，无需强行添加 MCP 配置。

## 3. 写入前向用户确认两项决策

在修改任何配置文件前，用 1–2 句话确认（若用户指令已明确则直接沿用）：

1. **接入模式**：
   - **本地模式（stdio，单机默认）**：直连当前仓库与本地 SQLite，适合单机开发或本地审阅。
     - _防误建空库提醒_：若审核文档中已有正式条目（非 `init` 生成的 `EX1`），但本地磁盘尚不存在 `database` 对应的 SQLite 文件，确认时须显式提醒：「本地尚无澄清数据库文件；若团队使用远程澄清站点请选择远程 `/mcp` 模式，否则本地 stdio 启动后会新建空库」。
   - **远程模式（Streamable HTTP `/mcp`）**：连接已部署站点的 `https://<host>/mcp`，需要服务地址与 `SPEC_CLARIFY_MCP_TOKEN`。
2. **权限级别**：
   - **只读（默认）**：仅开放查询与 Diff 工具（`list_items`、`get_item`、`list_documents`、`get_document`、`diff_document`）。
   - **启用写入（可选）**：仅在用户明确需要由 AI 标记「已落地 / 取消已落地」（`resolve_items`）时开启 `--write`（本地）或确认远程站点已配置 `--mcp-write`。

## 4. 生成并转换标准配置

### 本地模式（stdio）

运行 CLI 获取标准启动参数，避免手拼出错：

- **项目级配置**（工作目录即项目根，如 `.mcp.json`、`.cursor/mcp.json`、`.codex/config.toml`）：
  ```sh
  npx --no-install -- spec-clarify mcp --print-config [-c <配置路径>] [--write]
  ```
- **全局配置**（如 `~/.gemini/config/mcp_config.json`、`~/.codex/config.toml`，MCP 进程启动时 `cwd` 通常不在项目根下）：
  ```sh
  npx --no-install -- spec-clarify mcp --print-config --absolute [-c <配置路径>] [--write]
  ```
  `--absolute` 会输出当前 `node` 可执行文件、包内 `cli.mjs` 与配置文件的绝对路径，确保任意工作目录下都能启动。

按目标工具格式转换并写入（保留 `command` 与 `args` 原值）：

- **`mcpServers` JSON 工具**：直接合并进 `mcpServers["<服务名>"]`。
- **VS Code `.vscode/mcp.json`**：合并进 `servers["<服务名>"]`（可附 `"type": "stdio"`）。
- **Codex TOML**：写入 `[mcp_servers.<服务名>]`，包含 `command = "..."` 与 `args = [...]`。

### 远程模式（Streamable HTTP）

按当前工具原生远程 HTTP MCP 字段写入（各工具字段名与环境变量语法不同，切勿混用）：

- **Claude Code（`.mcp.json`）**：在 `mcpServers` 下写 `{ "type": "http", "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${SPEC_CLARIFY_MCP_TOKEN}" } }`。
- **VS Code（`.vscode/mcp.json`）**：在 `servers` 下写 `{ "type": "http", "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${env:SPEC_CLARIFY_MCP_TOKEN}" } }`（或使用 `inputs` 交互变量）。
- **Cursor（`.cursor/mcp.json` / `~/.cursor/mcp.json`）**：在 `mcpServers` 下写 `{ "url": "https://<host>/mcp", "headers": { "Authorization": "Bearer ${env:SPEC_CLARIFY_MCP_TOKEN}" } }`。
- **Gemini CLI（`.gemini/settings.json` / `~/.gemini/settings.json`）**：在 `mcpServers` 下使用 **`httpUrl`**（非 `url`）：`{ "httpUrl": "https://<host>/mcp", "headers": { "Authorization": "Bearer $SPEC_CLARIFY_MCP_TOKEN" } }`。
- **Antigravity（全局 `~/.gemini/config/mcp_config.json` 或插件 `.agents/plugins/<name>/mcp_config.json`）**：在 `mcpServers` 下写 `url` 与 `headers`（**不要写 `type` 字段**）。注意全局 `~/.gemini/config/mcp_config.json`（本机私有文件）的 `headers` 不支持 `${...}` 环境变量自动展开，须直接填写令牌或提示用户自行填入；若写入项目/共享插件 `.agents/plugins/<name>/mcp_config.json`（同目录必须存在 `plugin.json` 清单文件），严禁明文写令牌，须在 `headers` 中使用 `"Bearer ${SPEC_CLARIFY_MCP_TOKEN}"` 并在同一服务对象声明 `"variables": [{ "name": "SPEC_CLARIFY_MCP_TOKEN", "title": "MCP Token", "description": "spec-clarify Bearer token" }]`。
- **Codex CLI（`.codex/config.toml` / `~/.codex/config.toml`）**：在 `[mcp_servers.<服务名>]` 下写 `url = "https://<host>/mcp"` 与 `bearer_token_env_var = "SPEC_CLARIFY_MCP_TOKEN"`。

> **密钥安全底线**：严禁将真实 Bearer Token 明文写入会被 Git 追踪的项目配置文件（如 `.mcp.json`、`.cursor/mcp.json`、`.vscode/mcp.json`、`.codex/config.toml`）。优先使用上述各工具支持的环境变量引用，或仅写入未纳入版本控制的本机全局私有配置文件。

## 5. 安全合并与校验

1. **无损合并与多项目全局防冲突**：
   - 目标文件已存在时，完整保留其他已有 MCP 服务与配置项；若目标文件存在语法错误，**不要覆盖**，指出问题后请用户先修复。
   - **全局配置文件防误盖**：写入 `~/.gemini/config/mcp_config.json`、`~/.cursor/mcp.json`、`~/.codex/config.toml` 等全局文件时，若已存在 `"spec-clarify"` 条目且指向**另一项目的配置文件或远程地址**，严禁静默覆盖——应改用带项目标识的服务名（如 `spec-clarify-<项目目录名>`）或先征得用户确认。
2. **验证与收尾**：
   - 告知用户修改的具体文件路径、服务键名及权限模式（只读 / 可写）。
   - 提醒用户按当前工具方式重载 MCP 配置（例如重启会话或刷新 MCP 服务器列表），随后可通过调用 `list_documents` 或 `list_items` 验证连通性。
