# AGENTS.md

spec-clarify 是自托管的审核意见澄清站点（单 Node.js 进程 + SQLite，SSR HTML + 自托管 `@ui-sdk/web`，零外部 CDN），公开仓库以 git 依赖分发（不发 npm，安装时由 `prepare` 构建 `dist/`）。

## 语言与安全

- 回复、界面文案、CLI 输出使用简体中文（通用技术术语保留英文）；代码注释与错误消息使用英文。
- 未经明确要求，不执行破坏性、不可逆或发布操作（打 tag、GitHub Release、发布 npm、推送 `main`），不覆盖用户未提交修改。
- 公开仓库：不得提交真实项目文档、审核内容、数据库、凭据或内部资料；示例与测试仅用虚构数据。

## 契约与同步

- **`README.md`**：面向使用者的契约（配置、审核格式、权限、CLI、部署、库 API）；外部可观察行为变化时同步。
- **`DESIGN.md`**：Web 视觉规范。现有实现不是设计正确性的证据；所有 Web UI/CSS/主题/响应式/打印改动必须遵循它，视觉例外须先在 `DESIGN.md` 与 `src/web/styles/base.css` 定义系统级语义，禁止新增违规裸值。
- **`skills/spec-clarify/`**：下游 AI 助手工作流与审核格式约定；改动默认 `markdown` 适配器、引用解析、MCP 工具或配置 schema 时同步。
- **公开导出**：`src/index.ts`、`src/server.ts`（`spec-clarify/server`）与 `dist/config.schema.json` 为下游公开 contract；配置 schema 为 `strict`。
- **数据库兼容**：`src/store/migrations.ts` 基于 `PRAGMA user_version` 执行单向事务迁移；改既有表结构必须新增向后兼容迁移，改动 `item_id` 或 digest 语义前先说明影响范围。
- **`CHANGELOG.md`**：只记外部可观察的最终变化，写在 `## [Unreleased]` 下；不改已发布版本章节。

## Invariants

- **`item_id` 显式且跨文档唯一**：由审核文档显式书写，不得按行序/位置生成；重复编号必须导致整个工作区加载失败并指出两处位置。
- **核心记录只追加**：`entries`、`resolutions`、`entry_retractions`、`entry_replies`、`entry_item_snapshots`、`entry_anchors`、`discussion_acks`、`item_assignments` 由数据库触发器禁止 `UPDATE`/`DELETE`；澄清不可撤回，删除条目不删历史（导出时保留）。
- **Digest 与并发保护**：digest 仅随条目内容变化（忽略空白、表格对齐与 `相关`），与最近澄清不一致即「需复核」；提交澄清须校验 `digest` 与最近澄清 ID（`base`），不符返回 409 并保留草稿（评论不校验）。
- **源不可用即拒绝**：任一源文档或审核文档读取/解析失败抛出 `SourceError`，所有页面、提交与导出返回 503，不展示旧数据、不写入。
- **服务端权限与凭据**：仅 `product`/`admin` 可澄清，`viewer` 严格只读，`/admin/*` 仅 `admin`；未登录仅开放 `/healthz`、登录页与静态资源；`/mcp` 走 Bearer 鉴权（PAT `sc_pat_...` 与账号角色取交集，旧版 `--mcp-token` 仅只读）。会话与 PAT 仅存 SHA-256 摘要，密码用 scrypt；停用账号或改密立即失效对应会话/PAT。
- **XSS / CSRF 防护**：CSP 强制 `script-src 'self'`、`form-action 'self'`（禁内联脚本、`eval` 与外链脚本）；表单经 CSRF Origin 校验；源文档原始 HTML 仅在 `trustDocumentHtml` 时渲染，审核文本永不渲染原始 HTML。

## 架构与代码约定

- **依赖方向**：`cli / web → project / review / clarification / export → store / fs`。按业务域组织代码，避免无边界的 `utils`/`helpers`/`common`。
- **TypeScript & 状态**：ESM + strict 模式，相对导入必须带 `.js` 扩展名；禁止 `any` / `as any`；外部 runtime 输入（配置、文档、表单、查询、DB 行）在边界用 Zod 校验；禁止模块级 mutable global（跨请求状态挂在 `createApp` 实例或 DB）。
- **Web 栈与样式**：服务端 `hono/html` 表单路由（非公开 REST API；提交成功 303，状态码约定 `422/409/403/404/503`）+ `@ui-sdk/web` 自定义元素，禁止引入 React 或 Tailwind（React + Ink 仅限 CLI）。使用 `ui-sdk` 前先遵循 `ui-sdk` skill 并查阅 `node_modules/@ui-sdk/web/docs/llms.txt`。样式基于 `@layer ui-sdk;` 拆在 `src/web/styles/`（`base.css`、`triage.css`、`docs.css`、`responsive.css`、`print.css`），由 `src/web/style.ts` 装配。
- **审核适配器**：放 `src/review/adapters/` 并在 `index.ts` 注册 Zod 选项 schema；只产出 `ParsedReview`，分组键以审核文档路径为前缀并设 `source`。

## 测试与验证

- 测试与源码同目录（`src/**/*.test.ts`），临时文件/数据库须清理；解析、渲染、状态与存储并发用单元测试，路由/权限/表单用 `createApp` + `app.request`。
- `oxfmt` 会格式化 `examples/` 中的 Markdown；改示例后核对审核文档 `文件:行号` 引用仍指向正确行。
- 完整 CI 门禁见 `.github/workflows/ci.yml`（`typecheck` → `lint` → `format:check` → `test` → `build` → `node dist/cli.mjs check --config examples/basic/spec-clarify.config.json` → `verify:pack`）；改动构建、导出或打包配置时务必跑 `npm run verify:pack`。
