# spec-clarify

`spec-clarify` 是一款轻量级、自托管的需求审核与澄清协作站点。它将一份或多份 Markdown 审核文档拆分为结构化的待澄清项，供产品与业务负责人逐条定稿，工程方评论追问并标记落地；全部澄清、讨论与回执记录以只追加方式持久化于单个 SQLite 文件，支持导出为 Markdown，并可通过 MCP 与内置 Agent Skill 接入 AI 编程助手。

A self-hosted site that turns one or more Markdown reviews of your specs into structured items for product and spec owners to clarify one by one, with engineering follow-ups, revision diffs, MCP access, an embedded Agent Skill, and an append-only, exportable SQLite record. The UI is in Chinese.

**目录**：[核心特性](#核心特性) · [快速开始](#快速开始) · [协作流程](#协作流程) · [项目配置](#项目配置) · [审核文档格式](#审核文档格式) · [站点协作与规则](#站点协作与规则) · [AI 集成](#ai-集成) · [命令行参考](#命令行参考) · [部署与运维](#部署与运维) · [开发与库 API](#开发与库-api)

## 核心特性

- **文件为单一真相源**：待澄清项与源文档均直接读取仓库文件，SQLite 仅保存澄清、评论与落地回执；文档变更后刷新页面即生效，无需重启服务。
- **原文对照与行内评论**：支持 `文件:行号`、修订路径与本地资源引用跳转并高亮原文；条目页自动展示引用行及上下各 3 行上下文，支持直接在原文行下发起行内评论并在文档改行后自动重定位。
- **多版本修订对比**：通过稀疏覆盖目录配置多版源文档修订集（`revisions`），提供版本切换、任意跨版本服务端 Unified Diff 与变更块跳转。
- **严谨的状态流转与只追加留痕**：条目在澄清后被修改自动标为「需复核」并展示快照 Diff，追问评论可标为「待回复」（`engineer` 默认开启，`product`/`admin` 可勾选或在澄清卡片点击「追问」自动开启），落地后可绑定澄清 ID 标记「已落地」；数据库触发器强制记录只追加、不可篡改。
- **四角色权限与零外链安全架构**：内置管理员、产品、工程、只读四种角色权限控制；前端采用服务端渲染搭配本地自托管 `@ui-sdk/web`（按内容哈希打包、零外部 CDN 依赖），严格执行 `script-src 'self'` CSP，支持浅色 / 深色 / 跟随系统主题、全站打印样式、键盘快捷键与浏览器 Agent（WebMCP）。
- **AI 协作与完备 CLI**：内置 `spec-clarify` Agent Skill（覆盖审阅、升版复审、质检、查询与落地回执）与本地 / 远程 MCP 服务，并配备校验、导出、热备、账号与令牌管理 CLI。

## 快速开始

### 环境与安装

需要 Node.js 24 或更高版本：

```sh
npm install --save-dev github:aawai/spec-clarify
```

> **安装说明**：
>
> - 建议在 `package.json` 中固定发布 tag 或具体提交，例如 `github:aawai/spec-clarify#v0.7.5`。
> - npm 12 默认禁止 git 依赖，需先在项目 `.npmrc` 中添加 `allow-git=root`。
> - pnpm v10+ 需在 `package.json` 的 `pnpm.onlyBuiltDependencies` 中放行 `spec-clarify`，以确保安装时通过 `prepare` 自动构建 `dist/`。

### 初始化并启动

在交互终端中运行 `init` 会逐步引导完成配置、示例审核文档、`.gitignore` 规则、内置 Skill 安装及首个管理员账号创建；传入 `-y` 或在非交互环境下按默认值与参数生成：

```sh
npx spec-clarify init                                 # 交互式初始化（配置、.gitignore、Skill、管理员账号）
npx spec-clarify init -y --with-skill                 # 非交互一键生成配置、示例审核文档并安装内置 Skill
npx spec-clarify check                                # 校验配置、源文档、修订集与审核文档
npx spec-clarify serve                                # 启动站点，默认监听 0.0.0.0:3100
```

### 体验示例项目

如需在本地快速试用仓库自带示例：

```sh
git clone https://github.com/aawai/spec-clarify && cd spec-clarify
npm install
npm run dev
```

首次运行 `npm run dev` 若示例库尚无账号会自动初始化本地演示账号（`admin` / `admin1234`、`pm` / `pm123456`、`dev` / `dev123456`），每次启动均会在终端打印当前可用的演示账号提示；访问 `http://127.0.0.1:3001` 即可体验。

## 协作流程

1. **审阅与校验**：由审核人员或 AI 助手（安装[内置 Agent Skill](#内置-agent-skill) 后可在对话中运行 `spec-clarify review @prd.md`）生成审核文档，执行 `npx spec-clarify check`（或 `spec-clarify lint`）确认编号全局唯一、引用有效且格式合法。
2. **启动与建号**：管理员完成 `spec-clarify.config.json` 配置并启动 `serve`，通过 `init` 向导、`spec-clarify user add` 或站内「管理后台」（`/admin/users`）为产品、工程及只读成员创建账号。
3. **澄清与复核**：产品方在「待处理」队列中逐条定稿；工程方结合「原文对照」与版本 Diff 核对细节，有疑问时发表整体评论或原文行内评论追问（条目标为「待回复」），也可通过 AI 助手运行 `spec-clarify review-answers` 复核澄清完整度、交叉冲突与衍生新问题。
4. **落地与回执**：工程方或 AI 助手通过[导出记录](#导出记录)或 [MCP 服务](#mcp-服务)获取已澄清结论并修改文档/代码，随后通过站内「标记已落地」、`spec-clarify ack` 或 MCP `resolve_items` 绑定当前澄清 ID 完成留痕。

## 项目配置

命令与服务默认读取当前目录下的 `spec-clarify.config.json`（可通过 `-c` / `--config` 指定）。配置采用严格模式校验（拒绝未定义字段），所有相对路径均相对配置文件所在目录解析。

### 顶层字段

| 字段                  | 默认值                   | 说明                                                                                                                                                                                      |
| --------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`             | —                        | 可选 JSON Schema 路径或 URL（如 `./node_modules/spec-clarify/dist/config.schema.json`），供编辑器补全与校验                                                                               |
| `title`               | `"规格澄清"`             | 站点名称，显示于页头、页面标题与导出文件中                                                                                                                                                |
| `documents`           | `[]`                     | 源文档 glob 列表，如 `["specs/**/*.md"]`；自动排除各 `revisions[].dir`，审核文档自动纳入文档列表                                                                                          |
| `assets`              | `[]`                     | 项目本地资源（图片、PDF、附件等）glob 列表，如 `["specs/**/*.{png,jpg,pdf}"]`                                                                                                             |
| `revisions`           | `[]`                     | 有序的源文档修订集（稀疏覆盖目录），见[源文档修订集](#源文档修订集revisions)                                                                                                              |
| `reviews`             | 必填（至少 1 项）        | 纳入澄清的审核文档列表，字段见下表                                                                                                                                                        |
| `severities`          | `[]`                     | 严重度从高到低排列，如 `["阻塞", "高", "中", "低"]`；决定标识配色与默认排序                                                                                                               |
| `database`            | `"data/spec-clarify.db"` | SQLite 文件路径（支持相对或绝对路径）；一个数据库对应一个项目                                                                                                                             |
| `documentTitle`       | `"filename"`             | 文档默认标题来源：`"filename"`（去扩展名的文件名）或 `"heading"`（首个 `#` 一级标题，缺失时回退文件名）；审核文档显式设置 `reviews[].title` 时始终优先取配置值                            |
| `trustDocumentHtml`   | `false`                  | 是否渲染源文档中的任意原始 HTML；关闭时仅安全渲染白名单内联排版标记（`<font>`/`<span>` 颜色底色、`<u>`、`<br>`、`<sub>`、`<sup>`、`<mark>` 等）并转义其余 HTML；审核文本永不渲染原始 HTML |
| `allowExternalImages` | `false`                  | 是否允许源文档加载外链图片；默认仅允许同源与 `data:` 图片（受 CSP 限制）                                                                                                                  |

### 审核文档配置（`reviews`）

| 字段      | 默认值                                       | 说明                                                                                       |
| --------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `path`    | 必填                                         | 审核文档路径，须位于项目目录内且不可重复                                                   |
| `title`   | 跟随 `documentTitle`（默认去扩展名的文件名） | 配置多份审核文档时，导航与导出按该标题归类各文档下的分组；显式配置后优先于 `documentTitle` |
| `adapter` | `"markdown"`                                 | 审核文档格式适配器：`"markdown"`（默认）或 `"prd-review"`                                  |
| `options` | —                                            | 适配器选项（使用 `"prd-review"` 时必填）                                                   |

多份审核文档配置示例：

```json
{
  "$schema": "./node_modules/spec-clarify/dist/config.schema.json",
  "documents": ["specs/**/*.md"],
  "reviews": [
    { "path": "reviews/product.md", "title": "产品审核" },
    { "path": "reviews/security.md", "title": "安全审核" }
  ]
}
```

多份审核文档共享同一套账号体系、整体进度与导出文件。条目编号必须在**全部**审核文档中全局唯一；若出现重复编号或任意审核文档解析失败，站点拒绝加载并指出具体位置。「相关」字段支持跨审核文档引用条目。

### 源文档修订集（`revisions`）

配置 `revisions` 后，可在同一站点中切换并对比多版源文档变更：

| 字段      | 默认值 | 说明                                                                                      |
| --------- | ------ | ----------------------------------------------------------------------------------------- |
| `id`      | 必填   | 修订版标识（仅限 `A-Za-z0-9_-`），项目内唯一，用于 URL 与文档引用                         |
| `label`   | 必填   | 界面展示名称，例如 `V1`                                                                   |
| `dir`     | 必填   | 修订目录路径，须在项目目录内（不能为 `.`），且不与 `reviews` 或其他修订目录重叠           |
| `baseDir` | —      | 可选基线目录，用于平行目录结构（如基线在 `docs/v0`、修订在 `docs/v1` 时设为 `"docs/v0"`） |
| `removed` | `[]`   | 可选基线文档路径列表，显式声明在该修订版中已移除/废止的文档（在文档总览与 Diff 中标出）   |

**目录组织与解析规则**：

- **稀疏覆盖**：修订目录只需放置相对基线有修改或新增的 `.md` 文件（固定扫描目录内 `**/*.md`），删除/废止的文档通过 `removed` 声明。修订文件按 `baseDir + "/" + relPath` → `relPath` → `dirname(rev.dir) + "/" + relPath` 顺序匹配基线，推荐以下三种结构之一：

```text
# 方式 A：修订目录与基线同级（specs/v1/login.md 匹配 specs/login.md）
specs/login.md
specs/v1/login.md

# 方式 B：独立修订根目录（revisions/v1/specs/login.md 匹配 specs/login.md）
specs/login.md
revisions/v1/specs/login.md

# 方式 C：平行目录结构（配置 baseDir: "docs/v0"，docs/v1/login.md 匹配 docs/v0/login.md）
docs/v0/login.md
docs/v1/login.md
```

- **引用与资源回退**：短文件名（如 `login.md:12`）始终锚定基线与审核文档，不因修订版同名产生歧义；引用未改动文档的稀疏路径（如 `v2/未改动.md:10`）自动继承至有效版本；修订文档引用相对路径本地资源若目录内不存在，自动回退至基线对应目录解析。
- **文档与 Diff 视图**：「项目文档」页（`/docs`）支持标题/路径与**正文全文多关键词搜索**（高亮命中行并点击直达原文定位）及按修订版筛选变更文档；阅读页（`/docs/view`）支持任意跨版本 Diff 对比（`?base=<baseline|revId>`）、变更块上下跳转、展开/折叠全部、点击 Diff 行号直达正文，以及在源文档旁内联标注关联审核条目徽标（支持悬浮预览条目摘要）。

### 本地图片与文件资源（`assets`）

配置 `assets` glob 后（`spec-clarify init` 会按 `documents` 的非根目录前缀自动推导，如 `docs/**/*.md` → `docs/**/*`），站点通过需登录鉴权的 `/docs/asset` 路由提供静态资源，自动排除配置文件、SQLite 数据库、已加载 Markdown、隐藏文件（`.git`、`.env` 等）与 `node_modules`，并拦截项目外路径及符号链接逃逸：

- **内联图片与站内查看器**：源文档、审核意见及澄清/评论中的标准 Markdown 图片（如 `![说明](<needs/image 1.png>)`）自动改写为同源地址并渲染，点击打开站内图片查看器（支持滚轮/双指/按钮缩放、1:1 切换、拖拽平移、深浅衬底切换、同文档多图翻页、新标签页打开与下载；`Ctrl`/`⌘` 点击、中键或无 JS 时直接新标签页打开）。路径解析兼容相对路径、`@/` 项目根路径、URL 编码、Windows 反斜杠 `\` 与 `?query`。
- **文档引用自动兜底**：即使未配置 `assets`，已加载文档中通过标准 Markdown 图片/链接显式引用的项目内常见图片与附件（PDF、Office、CSV、压缩包、音视频、XMind/Draw.io 等），经边界与安全校验后也会自动放行渲染；`spec-clarify check` 会提示这些未显式声明的资源及建议 glob。
- **打开与下载策略**：常见图片（PNG/JPG/GIF/WebP/AVIF/SVG，其中 SVG 强制附带 `Content-Security-Policy: sandbox`）、PDF、纯文本、JSON 与音视频以 `inline` 响应，支持新标签页直接打开（保留 `#page=N` 锚点）；Office 文档、压缩包与 HTML 等以 `attachment` 触发下载。
- **路径自动识别**：「项目文档」页列出「文件资源」并提供「打开 / 下载」入口；文档与审核意见中命中 `assets` 的标准链接、反引号行内路径（如 `` `specs/reports/汇总.pdf` ``）与纯文本路径均自动附加「打开 / 下载」链接，命中图片时在段落末尾展示内联预览图。

### 轻量异步 Webhook 通知（`webhooks`）

可在 `spec-clarify.config.json` 中可选配置 `webhooks`（默认 `[]`），在澄清、追问、讨论已答复、落地回执与认领/指派发生时以零依赖 `fetch` 异步（fire-and-forget）向外部端点推送标准 JSON 事件，绝不阻塞 Web 提交或 MCP 调用：

```json
{
  "webhooks": [
    {
      "url": "https://hooks.example.com/spec-clarify",
      "events": ["clarification", "question", "discussion_ack", "resolution", "assignment"],
      "secret": "${SPEC_CLARIFY_WEBHOOK_SECRET}",
      "timeoutMs": 5000
    }
  ]
}
```

- `url` 须为 `http://` 或 `https://` 地址；`events` 默认订阅全部 5 类事件；`timeoutMs` 限制 `500–30000`（默认 `5000`）。
- `secret` 推荐使用 `${ENV_VAR}` 环境变量引用，配置后请求头自动附带 `X-Spec-Clarify-Signature-256: sha256=<hmac>` 与 `X-Spec-Clarify-Event`；若写明文密钥仍可运行，但 `spec-clarify check` 会给出安全警告。

## 审核文档格式

### 默认 `markdown` 格式

```md
## 登录

### L1 锁定时长未定义

- 严重度：高
- 文档：specs/login.md
- 相关：L2
- 建议：补充锁定时长

:7 规定输错 5 次锁定，但没有写锁定多久。
```

- **分组与条目**：`##` 开启分组（建议 2–6 字、不超过 8 字），分组内每个 `###` 为一个条目，格式为 `### <编号> <标题>`。首个 `##` 之前及分组标题与首个条目间的内容不解析为条目；`####` 及更深标题、围栏代码块内的 `#` 均属正文。
- **编号规则**：匹配 `^[A-Za-z][A-Za-z0-9_-]*$`（以英文字母开头，不含中文、`.` 或空格），在项目全部审核文档中全局唯一，一经发布不再改动或复用。
- **元数据列表**：紧跟条目标题后（中间允许空行）的连续不缩进 `- 键：值` 列表解析为元数据（支持全角 `：` 或半角 `:`，键长 1–20 字符）。内建键：`严重度`/`severity`、`文档`/`document`（裸 `:行号` 的默认目标）、`相关`/`related`；其余键作为自定义字段展示。首个空行或非元数据行起为正文。

### 行号与文档引用

审核意见、字段值及澄清/评论正文中均支持以下引用语法（行内代码与已有 Markdown 链接内不转换），未命中或行号越界时保持纯文本：

| 写法                 | 说明                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `specs/login.md:12`  | 指向该文件第 12 行；文件名在基线或审核文档中唯一时可简写为 `login.md:12`                                                     |
| `v1/login.md:12`     | 指向修订版 `v1` 对应文件第 12 行（`<修订ID>/<相对修订目录路径>:行号`，方式 B 为 `v1/specs/login.md:12`；也支持完整修订路径） |
| `specs/login.md`     | 无行号文档路径（支持 `@/specs/login.md` 前缀与修订路径）                                                                     |
| `:12`                | 指向当前分句已出现的显式文件，否则回退至条目 `文档` 元数据指定的文件                                                         |
| `:12–20` 或 `:12-20` | 行范围                                                                                                                       |
| `:12、15、20–22`     | 同一文件的多处位置                                                                                                           |
| `图@:12`             | 带 1–4 字符标签的引用（亦支持 `图@login.md:12`）                                                                             |

`；`、`;` 或段落结束会重置当前分句的文件上下文，之后的 `:行号` 回到条目默认文档。文档链接优先展示目标文档标题（受 `documentTitle` 与 `reviews[].title` 控制，重名时附加路径区分）；指向当前条目默认文档（或单源文档项目）的基线行号引用渲染为紧凑微标（如 `:12`）并带完整悬浮提示。

完整编写规范与审阅模板见 [`skills/spec-clarify/references/format.md`](skills/spec-clarify/references/format.md)。

### `prd-review` 适配器

除默认格式外，还内置兼容中文「PRD 审核报告」版式的 `prd-review` 适配器：

- 第 2–5 节（`## 2. …` 至 `## 5. …`）解析跨模块矛盾、风险、共享规则（`### G<n> 标题` 段落）与工程默认参数表，表格须包含 `ID` 或 `#` 列。
- 附录 `### A.<n> <文件>.md` 下的 `####` 子节「问题清单」（取表格 `ID` 列）、「图中独有的规则」「图文冲突」「需产品决策的问题」（分别按 `<前缀>-F<#>`、`<前缀>-X<#>`、`<前缀>-Q<序号>` 编号）解析为各模块分组。
- 必须在 `options.modules` 中为所有出现的 `<文件>.md` 指定大写英文字母前缀（键以 `.md` 结尾，前缀匹配 `^[A-Z]+$`）：

```json
{
  "reviews": [
    {
      "path": "docs/prd-review.md",
      "adapter": "prd-review",
      "options": { "modules": { "login.md": "L", "account.md": "A" } }
    }
  ]
}
```

## 站点协作与规则

### 账号与角色权限

| 角色            | 提交 / 更新澄清 | 评论 / 追问 / 认领 | 标记已落地 | 管理后台 |
| --------------- | --------------- | ------------------ | ---------- | -------- |
| `admin` 管理员  | ✓               | ✓                  | ✓          | ✓        |
| `product` 产品  | ✓               | ✓                  | ✓          | —        |
| `engineer` 工程 | —               | ✓                  | ✓          | —        |
| `viewer` 只读   | —               | —                  | —          | —        |

- **管理后台（`/admin/users`、`/admin/tokens`）**：`admin` 可创建成员、修改姓名与角色、重置密码、启停账号及全局审计吊销令牌（禁止降级或停用最后一名活跃管理员；随机初始密码与重置密码仅展示一次）。
- **个人账号页（`/account`）**：登录后可自助修改显示姓名、修改密码（至少 8 位，改密后注销其他设备会话并吊销所有 PAT）、管理活跃会话，以及按角色上限创建和吊销个人访问令牌（PAT）。
- **登录与安全策略**：未登录用户仅可访问 `/healthz`、登录页与静态资源（无账号时 `/login` 显示初始化引导）；会话有效期 30 天；登录、改密与 `/mcp` 鉴权均启用滑动窗口限流（返回 `429` 与 `Retry-After`）。

### 状态流转与只追加记录

| 机制           | 规则说明                                                                                                                                                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **条目状态**   | **澄清**决定条目状态：`未澄清` → `已澄清`；若澄清后条目内容变动（标题、严重度、字段、正文或 `文档` 元数据变化；空白/对齐与 `相关` 不计入），自动转为 `需复核`，展示上次澄清时的快照 Diff 并支持「核对无实质变更 · 维持原结论」一键确认。                                                                  |
| **待回复**     | 评论支持显式「标记为待回复」（`engineer` 默认勾选、`product`/`admin` 默认不勾选；点击澄清卡片「追问」自动勾选；MCP `add_comment` 支持 `needsReply` 参数）。在最新澄清与最近一次「已答复」确认后出现标为待回复的评论即触发「待回复」并进入「待处理」队列，可通过更新澄清或「标记已答复（结论不变）」消除。 |
| **只追加存储** | 数据库触发器拒绝记录表的 `UPDATE` / `DELETE`。更正结论需提交新版澄清；删除审核条目不会删除历史记录，导出文件末尾会保留「已从审核文档移除的条目」。                                                                                                                                                        |
| **评论撤回**   | 仅评论可撤回（只追加软删除），澄清不可撤回。评论后无更新澄清或有效评论时作者与 `admin` 可撤回；之后已有新记录时仅 `admin` 可强制撤回（不影响后续记录）。撤回后重算「待回复」，处理记录与导出保留撤回标记行，MCP 自动排除。                                                                                |
| **单层回复**   | 每条记录带 `#编号`，支持对任意未撤回记录点击「回复」（行内讨论就地保持同锚点，产品/管理员可选「回复并澄清」跳至澄清区），正文上方展示可点击定位的引用条。                                                                                                                                                 |
| **已落地回执** | 已澄清条目可经站内「标记已落地」、`spec-clarify ack` 或 MCP `resolve_items` 绑定当前澄清 ID 标记为「已落地」；随后若出现新版澄清或条目变为「需复核」，该标记自动失效。可通过「取消已落地」或 `reopen` 撤销。                                                                                              |

### 工作台功能与快捷键

- **筛选、排序与协同**：
  - `product` / `admin` 默认进入「待处理」，`engineer` / `viewer` 默认进入「全部」；支持按分组、状态、落地状态（`全部 / 未落地 / 已落地`）、负责人（`全部 / 我负责 / 未认领` 或指定成员）、与我相关（`全部 / 提到我 / 我参与`）、严重度及**多关键词 AND 搜索**（覆盖编号、标题、字段、正文、澄清、未撤回评论与作者名，与 MCP `list_items` 一致）筛选，支持默认 / 严重度优先 / 最近活动 / 评论最多 / 文档原序排序，每页 50 条（`?page=`）。
  - 非只读角色可在条目页「认领 / 释放 / 指派」负责人（只追加留痕），并可在任意列表页开启「批量操作」执行「批量指派 / 认领 / 释放」与「批量标记已落地」（按条并发校验并分项反馈）。
  - 澄清与评论正文支持轻量 `@username` 提及高亮（仅匹配启用账号，不触碰代码块、链接、邮箱与源文档/审核意见），可配合筛选弹层「提到我 / 我参与」避免追问漏看。
  - 顶栏提供「最近动态」（`/activity`）全局时间线（含澄清、评论、撤回、已答复、落地回执与认领动态）；页面可见时每 30 秒静默轮询 `GET /api/version`，有远端新动态时展示可关闭刷新提示条且不干扰草稿。
- **连续处理与表单**：详情页存在下一条时提供「提交并继续 / 更新并继续」（队列末尾自动检查前方剩余项并回绕）；「建议」字段对可澄清角色提供一键「采纳」填入澄清框（带撤销）；多轮澄清卡片内置可折叠「与上一版澄清对比」Diff；相关条目与源文档行旁关联徽标支持悬浮预览摘要；输入框支持服务端「编辑 / 预览」（同步检测越界或未命中引用）、「插入引用」、本地草稿与回复目标自动留存（左栏展示「草稿」徽标）及离开防误丢提醒；支持 `⌘K` / `Ctrl+K` 全局命令面板与 `[` 折叠左栏沉浸阅读。
- **原文对照与行内防漂移**：引用窗口含上下各 3 行上下文，超过 40 行自动折叠展示首尾各 20 行；悬停行首可直接在原文行下发表行内评论并记录结构化上下文锚点。文档插删改行时自动在邻近窗口重定位并标注 `原 :旧行 → 现 :新行`；原文行被改写或删除时自动退回底部时间线并标注「原锚定行已变动」。

**快捷键一览**（列表与详情工作台按 `?` 查看弹窗）：

| 场景       | 快捷键                                   | 作用                                                   |
| ---------- | ---------------------------------------- | ------------------------------------------------------ |
| 列表与导航 | `⌘K`（Win/Linux：`Ctrl+K`）              | 打开全局快速跳转命令面板（条目、分组、文档与快捷操作） |
| 列表与导航 | `/`                                      | 聚焦搜索框                                             |
| 列表与导航 | `J` / `K`，`Enter`                       | 上下移动条目（到边界自动翻页），按 `Enter` 打开        |
| 列表与导航 | `P` / `N`                                | 切换上一条 / 下一条                                    |
| 列表与导航 | `[`                                      | 收起 / 展开左侧队列（桌面端沉浸阅读）                  |
| 澄清与评论 | `C` / `R`                                | 聚焦澄清或评论输入框 / 直达评论框                      |
| 澄清与评论 | `⌘+Enter`（Win/Linux：`Ctrl+Enter`）     | 提交当前输入框（澄清且存在下一条时自动跳转）           |
| 图片查看器 | `←` / `→`，`+` / `-`，`0` / `1`，`Esc`   | 切换图片、缩放、适应窗口 / 1:1 原始尺寸、关闭查看器    |
| 无脚本降级 | `accesskey`：`q` / `c` / `p` / `n` / `s` | 原生浏览器修饰键操作（搜索、聚焦、切换、提交并继续）   |

### 导出记录

站内顶栏「导出」菜单导出全项目**全部条目**（不受当前筛选条件影响），提供 `Markdown（表格摘要）`（`/export.md`）、`Markdown（含原问题自包含）`（`/export.md?mode=full`）、`JSON`（`/export.json`）、`CSV`（`/export.csv`，带 UTF-8 BOM 兼容 Excel）与 `HTML（离线归档报告）`（`/export.html`，零外链可打印单文件）五种形式；筛选状态下提供「导出筛选 / JSON / CSV / HTML」导出当前命中子集；也可通过命令行导出：

```sh
npx spec-clarify export -o docs/clarifications.md
npx spec-clarify export --self-contained -o docs/clarifications-full.md
npx spec-clarify export --format json -o docs/clarifications.json
npx spec-clarify export --format csv --status clarified --applied false -o todo.csv
npx spec-clarify export --format html -o docs/clarifications.html
```

省略 `-o` 时输出至标准输出。Markdown 导出包含生效筛选条件回显、分组状态汇总（含待处理/待回复/已落地/待落地统计）、含严重度与负责人的分组明细、按时间线交错排列的澄清/评论/已答复/回执/认领完整记录，以及全量导出末尾的「已从审核文档移除的条目」；开启 `--self-contained`（或 `?mode=full`）时改用可读分节附带原始审核意见摘要。时间按服务器时区格式化，可通过 `TZ` 指定（如 `TZ=Asia/Shanghai`）。

### 并发与故障保护

- **乐观并发保护与并排合并**：提交澄清须携带页面上的条目 `digest` 与最近一次澄清 ID；任一不符返回 HTTP `409` 并保留草稿。若他人已提交更新结论，系统并排展示「最新结论」与「你的草稿」，提供「追加到草稿 / 覆盖草稿」快捷按钮并更新基准版本，合并确认后即可提交。
- **源文档故障熔断**：任意源文档或审核文档无法读取或解析时（如编号重复），所有页面、提交与导出均返回 HTTP `503` 并指出错误位置，修复后刷新即恢复，绝不展示旧数据或错误挂载记录。

## AI 集成

### 内置 Agent Skill

仓库内置符合 Agent Skills 规范的 [`skills/spec-clarify/`](skills/spec-clarify/SKILL.md) 工作流，包含入口路由 [`SKILL.md`](skills/spec-clarify/SKILL.md) 与 7 份按需加载参考手册：

- [`mcp.md`](skills/spec-clarify/references/mcp.md)：多工具 MCP 自动配置
- [`format.md`](skills/spec-clarify/references/format.md)：审核文档格式、引用与配置契约
- [`review.md`](skills/spec-clarify/references/review.md)：需求自适应审阅与升版增量复审
- [`lint.md`](skills/spec-clarify/references/lint.md)：审核文档三层质检与分级修复
- [`review-answers.md`](skills/spec-clarify/references/review-answers.md)：产品澄清完整性、交叉一致性与衍生新问题复核
- [`query.md`](skills/spec-clarify/references/query.md)：状态、列表、详情与文档/Diff 查询
- [`apply.md`](skills/spec-clarify/references/apply.md)：已澄清结论回填与安全回执

安装与一致性校验：

```sh
npx spec-clarify skill install                                    # 默认写入 .agents/skills/spec-clarify（同步清理过期文件）
npx spec-clarify skill install --target .claude/skills/spec-clarify
npx spec-clarify skill check                                      # 升级依赖后校验已安装 Skill 是否与当前包一致
```

亦可通过 `npx skills add aawai/spec-clarify` 安装，或用 `npx spec-clarify skill path` 获取包内路径自行软链接。安装后可在 AI 助手中调用全套工作流子命令（旧名 `audit` / `revise` / `verify` 保持兼容）：

- `spec-clarify mcp`：按当前 AI 工具（Claude Code、Codex、Cursor、Antigravity、VS Code 等）原生路径与格式自动合并 MCP 配置；
- `spec-clarify review @prd.md [@ref...]`：独立审阅需求文档并对照源码生成或追加审核条目（兼容旧名 `audit`）；
- `spec-clarify review --diff <修订版ID|@新版文档>`：基于修订差异或工作区 `git diff` 增量复审（兼容旧名 `revise`）；
- `spec-clarify lint [@review.md] [--fix]`：对审核文档执行硬校验、引用真实性与内容质量三层质检（兼容旧名 `verify`）；
- `spec-clarify review-answers [编号...] [--unapplied] [--group <分组>] [--since <澄清ID>] [--comment] [--append]`：复核产品澄清结论是否完整、有无跨条/源文档/真实源码冲突及是否衍生新问题（默认全量只读，确认后可 `add_comment` 追问或追加衍生新条目）；
- `spec-clarify status` / `list [筛选]` / `show <编号...>`：查询全局进度、按条件筛选或查看完整上下文；
- `spec-clarify apply [编号...] [--rev [修订ID]] [--label <展示名>]` / `ack` / `reopen`：拉取已澄清未落地批次并回填文档或变更落地回执（`--rev` 保留原有基线文档，按稀疏修订目录复制修正并接入 `revisions`）；
- `spec-clarify help [子命令]`：查看子命令速查与参数说明。

### MCP 服务

内置 MCP（Model Context Protocol）服务，默认只读，可选开启落地回执与评论追问写入。已安装内置 Skill 时，建议直接在 AI 助手中运行 `spec-clarify mcp` 自动配置；手动配置方式如下：

#### 本地模式（stdio）

在项目根目录 `.mcp.json` 中添加以下配置（可用 `npx spec-clarify mcp --print-config` 生成；加 `--write` 启用 `resolve_items`；库中仅 1 个启用的可评论账号时自动绑定评论身份，多账号时加 `--user <用户名>` 显式指定以启用 `add_comment`；全局/桌面客户端可加 `--absolute` 输出 Node 与脚本绝对路径）：

```json
{
  "mcpServers": {
    "spec-clarify": {
      "command": "npx",
      "args": ["--no-install", "--", "spec-clarify", "mcp", "-c", "spec-clarify.config.json"]
    }
  }
}
```

#### 远程模式（Streamable HTTP `/mcp`）

`spec-clarify serve` 默认启用 `/mcp`，推荐使用**绑定账号的个人访问令牌（PAT，`sc_pat_...`）**经 `Authorization: Bearer` 鉴权：

- 在网页「账号」页创建 PAT 后会直接展示当前站点 `/mcp` 地址、一键复制令牌与多客户端即用配置片段（亦可通过 `spec-clarify token create` 创建）。
- 支持 `read` / `comment` / `resolve` 细粒度权限并与账号角色取交集，写入审计身份自动锁定为令牌所属账号显示名，账号停用或令牌吊销即时失效。
- 旧版静态 `--mcp-token` / `SPEC_CLARIFY_MCP_TOKEN` 仅保留为**只读兼容模式**（不再授予写入权限）。

客户端配置示例（同机接入多个项目时可按项目使用不同服务名与环境变量名）：

```json
{
  "mcpServers": {
    "spec-clarify": {
      "type": "http",
      "url": "https://clarify.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${SPEC_CLARIFY_MCP_TOKEN}"
      }
    }
  }
}
```

#### 内置 MCP 工具清单

所有工具在出错时统一返回结构化 JSON `{ code, message, retryable }`：

| 工具名             | 权限要求                                                                      | 说明                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_items`       | 只读                                                                          | 按状态、`applied`、分组、严重度、`assignee`（用户名/`mine`/`unassigned`）、`q`、`sort`、`hasComments`、`updatedAfter` 与 `afterClarificationId` 筛选，附 `removedItemIds` |
| `get_item`         | 只读                                                                          | 获取单个条目的完整审核意见、澄清与评论历史（含行内 `anchor` 重定位状态）、负责人、落地回执、关联条目、原文对照与 `staleDiff`                                              |
| `get_items`        | 只读                                                                          | 单次批量读取最多 50 个条目的完整详情（底层参数化 `IN (...)` 批量查询）                                                                                                    |
| `get_project_info` | 只读                                                                          | 返回项目元信息、统计汇总、当前传输模式、鉴权身份与可用权限能力                                                                                                            |
| `list_documents`   | 只读                                                                          | 列出全部源文档、审核文档及各修订版增删/移除统计                                                                                                                           |
| `get_document`     | 只读                                                                          | 读取指定版本文档原文（支持 `maxBytes` 字节上限截断与续读行号提示）                                                                                                        |
| `diff_document`    | 只读                                                                          | 输出源文档修订版 Unified Diff（支持 `baseRev` 与 `maxBytes` 截断保护）                                                                                                    |
| `search_documents` | 只读                                                                          | 在源文档（或指定修订版）中执行多关键词全文检索并返回命中行号与上下文                                                                                                      |
| `list_assets`      | 只读                                                                          | 列出项目本地图片与附件资源的路径、类型与大小                                                                                                                              |
| `get_asset`        | 只读                                                                          | 读取资源元信息；不超过 1 MiB 的图片自动附带 MCP `image` 内容块供多模态模型查看                                                                                            |
| `list_activity`    | 只读                                                                          | 返回全项目最新澄清、评论、撤回、讨论已答复、落地回执与认领动态流（支持 `cursor` / `nextCursor` 精确增量游标与旧版 `afterEntryId`）                                        |
| `resolve_items`    | `resolve` scope 或 stdio `--write`                                            | 批量标记 `applied` / `reopened`，支持 `clarificationId` 防并发覆盖与 `atomic: true` 单事务原子执行                                                                        |
| `add_comment`      | `comment` scope + 非只读角色，或 stdio `--write`（单账号自动绑定 / `--user`） | 以绑定账号身份追加评论或源文档行内追问（支持 `replyToId`、`anchor` 与 `needsReply`），绝不覆写正式澄清结论                                                                |
| `assign_item`      | `comment` scope + 非只读角色，或 stdio `--write`                              | 认领（默认自己/`mine`）、指派指定用户名或释放（`null`）条目负责人                                                                                                         |
| `retract_comment`  | `comment` scope + 非只读角色，或 stdio `--write`                              | 撤回已发表评论（遵循作者仅可撤回末尾评论、管理员可强制撤回的规则，正式澄清不可撤回）                                                                                      |
| `ack_discussion`   | `comment` scope + `product`/`admin` 角色                                      | 标记最新追问已答复（结论不变，支持 `afterEntryId` 并发保护与附注）                                                                                                        |

此外，MCP 服务内置只读 **Resources**（`spec-clarify://project`、`spec-clarify://items/{id}`、`spec-clarify://docs/{+path}`）与标准工作流 **Prompts**（`review-answers`、`apply-batch`、`triage-summary`）。

多批澄清场景下，AI 助手只需调用 `list_items(status="clarified", applied=false)` 获取待落地批次，完成修改后调用 `resolve_items`（或本地执行 `spec-clarify ack`）即可避免重复处理。

## 命令行参考

所有子命令支持通用选项 `-c, --config <文件>`（默认 `./spec-clarify.config.json`）、`-v, --version` 与 `-h, --help`（运行 `spec-clarify <命令> --help` 或 `spec-clarify help <命令>` 查看完整说明与示例）。

### 项目、站点、只读巡检与导出

| 命令     | 用法与主要选项                                                                                                                                                                                                                                                               | 说明                                                                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`   | `init [-y] [--title <名称>] [--review <文件>] [--documents <glob>] [--assets <glob>] [--severities <列表>] [--database <路径>] [--gitignore\|--no-gitignore] [--with-skill] [--target <目录>] [--admin-username <用户名>] [--admin-name <姓名>] [--password-stdin] [--json]` | 初始化项目（交互向导支持 `Ctrl+B` 返回上一步、重名预检与失败原子回滚；`-y` 支持自动化初始化）                                                      |
| `check`  | `check [--strict] [--prd] [--with-db] [--watch] [--json]`                                                                                                                                                                                                                    | 校验配置、源文档、修订集与审核文档并执行静态质检（`--with-db` 只读检查 `stale` 漂移与历史撞号，`--watch` 监听实时重跑，`--strict` 将警告视为失败） |
| `status` | `status [--json]`                                                                                                                                                                                                                                                            | 终端只读展示全局与各分组澄清进度、待回复与待落地统计（无库时不建空库）                                                                             |
| `list`   | `list [--status <状态>] [--group <分组>] [--applied <true\|false>] [--severity <级别>] [--assignee <负责人>] [--q <词>] [--sort <方式>] [--limit <数>] [--json]`                                                                                                             | 按筛选与排序条件在终端表格中列出审核条目（无库时不建空库）                                                                                         |
| `show`   | `show <编号...> [--json]`                                                                                                                                                                                                                                                    | 只读查看指定条目的完整审核意见、原文对照、当前澄清、负责人与时间线（无库时不建空库）                                                               |
| `diff`   | `diff [文档路径] [--rev <修订ID>] [--base <baseline\|修订ID>] [--json]`                                                                                                                                                                                                      | 查看修订集变更文档概览或指定文档的终端彩色 Unified Diff                                                                                            |
| `serve`  | `serve [--host] [--port] [--secure-cookies] [--origin] [--trust-proxy] [--mcp-token]`                                                                                                                                                                                        | 启动 HTTP 站点（详见[部署与运维](#部署与运维)）                                                                                                    |
| `export` | `export [-o <文件>] [--format <md\|json\|csv\|html>] [--self-contained] [--status <状态>] [--group <分组>] [--applied <true\|false>] [--severity <级别>] [--assignee <负责人>] [--q <词>]`                                                                                   | 导出全项目或筛选子集（支持 Markdown / 自包含 Markdown / JSON / CSV / 离线单文件 HTML，`-o` 自动建目录，省略输出至标准输出，无库时不建空库）        |
| `backup` | `backup <目标文件> [--json]`                                                                                                                                                                                                                                                 | 基于 SQLite `VACUUM INTO` 执行 WAL 安全在线热备（零 `sqlite3` CLI 依赖，原子写入目标路径）                                                         |

### 落地回执与 AI 工具

| 命令     | 用法与主要选项                                                                                                                                    | 说明                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `ack`    | `ack <编号[:澄清ID]...> [--clarification <ID>] [--input <json\|->] [--atomic] [--by <操作人>] [--note <说明>] [--json]`                           | 标记指定条目的最新澄清已落地（`--atomic` 支持单事务全成功或全回滚；批量可用 `L1:12` 或 `--input`） |
| `reopen` | `reopen <编号[:澄清ID]...> [--clarification <ID>] [--input <json\|->] [--atomic] [--by <操作人>] [--note <说明>] [--json]`                        | 取消已落地标记，使条目重新进入待落地队列                                                           |
| `mcp`    | `mcp [--write] [--user <用户名>] [--print-config [--absolute] [--http <URL>] [--token <令牌>] [--format <standard\|vscode\|codex\|antigravity>]]` | 启动 stdio MCP 服务（`--user` 绑定审计与评论身份），或输出多客户端本地/远程配置片段                |
| `skill`  | `skill path` / `skill install [--target <目录>] [--json]` / `skill check [--target <目录>] [--json]`                                              | 输出内置 Skill 路径、安装/覆盖更新（默认 `.agents/skills/spec-clarify`）或校验是否与当前包版本一致 |

### 账号与令牌管理

| 命令    | 用法与主要选项                                                                                          | 说明                                           |
| ------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `user`  | `user add <用户名> --name <姓名> --role <admin\|product\|engineer\|viewer> [--password-stdin] [--json]` | 创建账号并打印初始密码（或经标准输入设置密码） |
|         | `user list [--json]`                                                                                    | 列出所有账号（无库时不创建空库）               |
|         | `user role <用户名> <admin\|product\|engineer\|viewer> [--json]`                                        | 修改账号角色（亦支持 `--role`）                |
|         | `user rename <用户名> --name <新姓名> [--json]`                                                         | 修改账号展示姓名                               |
|         | `user reset-password <用户名> [--password-stdin] [--json]`                                              | 重置密码并注销该账号全部已登录会话             |
|         | `user disable <用户名>` / `user enable <用户名> [--json]`                                               | 停用（同步注销全部会话与 PAT 访问）或启用账号  |
|         | `user import <file.json\|csv\|-> [--json]`                                                              | 从 JSON 或 CSV 批量导入账号                    |
| `token` | `token create <用户名> --name <名称> [--scopes read,comment,resolve] [--expires-days <天>] [--json]`    | 为指定启用账号签发 PAT（明文仅输出一次）       |
|         | `token list [--user <用户名>] [--json]` / `token revoke <令牌ID> [--json]`                              | 查看或立即吊销个人访问令牌                     |

## 部署与运维

```sh
TZ=Asia/Shanghai npx spec-clarify serve --config /srv/project/spec-clarify.config.json
```

| 选项               | 环境变量                        | 默认值               |
| ------------------ | ------------------------------- | -------------------- |
| `--host`           | `SPEC_CLARIFY_HOST`             | `0.0.0.0`            |
| `--port`           | `SPEC_CLARIFY_PORT`             | `3100`               |
| `--secure-cookies` | `SPEC_CLARIFY_SECURE_COOKIES=1` | 关闭                 |
| `--origin`         | `SPEC_CLARIFY_ORIGIN`           | 关闭                 |
| `--trust-proxy`    | `SPEC_CLARIFY_TRUST_PROXY=1`    | 关闭                 |
| `--mcp-token`      | `SPEC_CLARIFY_MCP_TOKEN`        | 关闭（旧版只读兼容） |

- **网络与反向代理**：默认监听所有网卡（`0.0.0.0`）；仅限本机访问或前置同机反代时建议使用 `--host 127.0.0.1`。经公网访问时应部署在 HTTPS 反向代理之后并开启 `--secure-cookies`，配合 `--trust-proxy`（信任 `X-Forwarded-Proto`/`Host`/`For`）或 `--origin`（可重复或逗号分隔）确保 CSRF 校验与按客户端 IP 的限流准确生效。另提供免登录的 `GET /healthz` 探活端点。
- **数据备份**：数据库运行于 WAL 模式，切勿直接复制单个主 `.db` 文件；请使用 `npx spec-clarify backup <目标文件>` 执行在线一致热备，亦可定期导出 Markdown 纳入版本控制。
- **实时生效与传输**：站点按文件系统时间戳缓存工作区并在文档或资源变更时即时失效，`git pull` 更新仓库后刷新页面即可生效。HTML 与样式默认启用 gzip 压缩，`/docs/asset` 支持流式传输与 HTTP `Range`（`206 Partial Content`）。
- **优雅退出**：收到 `SIGINT`（`Ctrl+C`）或 `SIGTERM` 时先关闭 HTTP 服务与数据库连接后再退出（含 5 秒强制超时兜底）。

## 开发与库 API

### 本地开发

```sh
npm install
npm run dev          # 启动示例项目并开启热重载，http://127.0.0.1:3001
npm test             # 运行测试套件
npm run typecheck    # TypeScript 类型检查
npm run lint         # Oxlint 静态检查
npm run format:check # Oxfmt 格式检查（npm run format 自动格式化）
npm run build        # 构建 dist/
npm run verify:pack  # 在临时目录模拟第三方安装 tarball 并做端到端冒烟
```

### 库 API

- **`spec-clarify`**（轻量纯逻辑入口，零 HTTP/SQLite/Ink 依赖）：导出 `loadProjectConfig`、`loadWorkspace`、`checkWorkspace`、`buildConfigJsonSchema`、`buildReview`、`formatItemSnapshot`、`itemState`、`STATUSES`、`STATUS_LABELS`、`renderExport`、`formatTime`、`DEFAULT_CONFIG_FILE`、`DOCUMENT_TITLE_MODES`、`ADAPTER_NAMES`、`SourceError` 及模型与适配器类型，适合 CI 校验、自动化测试或自定义导出脚本。
- **`spec-clarify/server`**（服务端与存储入口）：导出 `openDatabase`、`openDatabaseIfExists`、`backupDatabase`、`runMigrations`、`CURRENT_SCHEMA_VERSION`、`EntryStore`、`UserStore`、`TokenStore`、`createApp` 及密码、令牌与角色辅助函数，便于嵌入已有 Hono/Node 服务或编写数据库脚本。
- **`spec-clarify/config.schema.json`**：配置文件 Draft 2020-12 JSON Schema。

```ts
import { loadProjectConfig, loadWorkspace } from "spec-clarify";
import { createApp, EntryStore, openDatabase, TokenStore, UserStore } from "spec-clarify/server";

const config = await loadProjectConfig("spec-clarify.config.json");
const workspace = await loadWorkspace(config); // 解析或读取失败时抛出 SourceError
console.log(workspace.review.items.length);

// 嵌入 Hono 应用（传入 TokenStore 以启用站内 PAT 管理与远程 PAT /mcp 鉴权）
const client = await openDatabase(config.databasePath);
const app = createApp({
  config,
  entries: new EntryStore(client),
  users: new UserStore(client),
  tokens: new TokenStore(client),
});
```

## 许可证

[Apache-2.0](LICENSE)
