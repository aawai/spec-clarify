# spec-clarify

`spec-clarify` 是一款轻量级、自托管的需求审核与澄清协作站点。它将一份或多份 Markdown 审核文档拆分为结构化的待澄清项，供产品与业务负责人在线逐条定稿，工程方评论追问并标记落地；全部澄清、讨论与回执记录均以只追加方式持久化于单个 SQLite 文件，支持导出为 Markdown，并可通过 MCP 与内置 Agent Skill 无缝接入 AI 编程助手。

A self-hosted site that turns one or more Markdown reviews of your specs into structured items for product and spec owners to clarify one by one, with engineering follow-ups, revision diffs, MCP access, an embedded Agent Skill, and an append-only, exportable SQLite record. The UI is in Chinese.

## 核心特性

- **实时文件驱动**：待澄清项与源文档均以仓库文件为唯一真相源，数据库仅保存澄清、评论与已落地回执；文档更新后刷新页面即可生效，无需重启服务。
- **原文定位与行内评论**：支持 `文件:行号`、修订路径与本地资源引用跳转并高亮原文；详情页在「原文对照」中按文档并排展示引用行及上下各 3 行上下文，并支持直接在对应原文行下挂载行内评论。
- **多版本修订对比**：支持通过稀疏覆盖目录配置多版源文档修订集（`revisions`），提供版本切换与纯服务端渲染的变更对比（Diff）视图。
- **清晰的状态流转与只追加留痕**：条目在澄清后被修改会自动标为「需复核」，工程方追问后标为「待回复」，已澄清条目可进一步绑定澄清 ID 标记「已落地」；底层通过 SQLite 触发器保证记录只追加、不可篡改。
- **角色权限与安全架构**：内置管理员、产品、工程三种角色权限控制；前端采用服务端渲染结合本地自托管的 `@ui-sdk/web` 与 `@ui-sdk/core/web.css`（按内容哈希打包、零外部 CDN 依赖），严格执行 `script-src 'self'` CSP，支持浅色 / 深色 / 跟随系统主题、全站打印样式、键盘快捷键与浏览器 Agent（WebMCP）。
- **AI 协作与命令行集成**：内置 `spec-clarify` Agent Skill（覆盖审阅、升版复审、质检、查询与落地回执全流程）及只读 / 可选写入的 MCP 服务，并提供完整的校验、导出与账号管理命令行工具。

## 快速开始

### 环境与安装

需要 Node.js 24 或更高版本。

```sh
npm install --save-dev github:aawai/spec-clarify
```

> **提示**：npm 12 默认禁止 git 依赖，需先在项目的 `.npmrc` 中添加 `allow-git=root`；使用 pnpm v10+ 时需在 `package.json` 的 `pnpm.onlyBuiltDependencies` 中放行 `spec-clarify`，以确保安装时通过 `prepare` 自动构建 `dist/`。建议在 `package.json` 中将依赖固定到发布 tag 或具体提交，例如 `github:aawai/spec-clarify#v0.7.2`。

### 在项目中启动

在交互终端中运行 `init` 会逐步引导完成配置、示例审核文档、`.gitignore` 规则、内置 Skill 安装及首个管理员账号创建（传入 `-y` 或在非交互环境下则直接按默认值与参数生成）：

```sh
npx spec-clarify init                                      # 交互式初始化（配置、.gitignore、Skill、管理员账号）
npx spec-clarify init -y --with-skill                      # 非交互一键生成配置、示例审核文档并安装内置 Skill
npx spec-clarify check                                     # 校验配置、源文档与审核文档
npx spec-clarify serve                                     # 启动站点，默认监听 0.0.0.0:3100
```

### 体验示例项目

如需在本地快速试用仓库自带的示例项目：

```sh
git clone https://github.com/aawai/spec-clarify && cd spec-clarify
npm install
npm run dev
```

首次运行 `npm run dev` 若示例项目尚无账号，会自动初始化本地演示账号（`admin` / `admin1234`、`pm` / `pm123456`、`dev` / `dev123456`）并在终端打印；访问 `http://127.0.0.1:3100` 即可体验。

## 协作流程

1. **审阅与校验**：审核人员或 AI 助手（可先通过 `npx spec-clarify skill install` 安装[内置 Agent Skill](#内置-agent-skill)，在对话中执行 `spec-clarify audit @prd.md @related.md` 生成审核文档）编写待澄清条目，运行 `npx spec-clarify check` 确认编号唯一与格式合法。
2. **启动与建号**：管理员完成 `spec-clarify.config.json` 配置，通过 `spec-clarify user add` 为产品与工程成员创建账号并启动 `serve`。
3. **澄清与追问**：产品方在「待处理」队列中逐条提交澄清；工程方结合「原文对照」与版本 Diff 核对细节，如有疑问可直接发表整体评论或原文行内评论追问（条目标为「待回复」），待产品方更新澄清。
4. **落地与回执**：工程方或 AI 助手通过[导出记录](#导出记录)或 [MCP 服务](#mcp-服务)获取已澄清结论并修改文档或代码，随后通过站内「标记已落地」、`spec-clarify ack` 或 MCP `resolve_items` 绑定当前澄清 ID 完成留痕。

## 项目配置

命令行与服务默认读取当前目录下的 `spec-clarify.config.json`（可通过 `-c` / `--config` 指定路径）。配置文件采用严格模式校验（拒绝未定义字段），其中所有相对路径均相对于配置文件所在目录解析：

| 字段                  | 默认值                 | 说明                                                                                                                                                                                           |
| --------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`             | —                      | 可选 JSON Schema 路径或 URL（如 `./node_modules/spec-clarify/dist/config.schema.json`），供编辑器补全与校验                                                                                    |
| `title`               | `规格澄清`             | 站点名称，显示于页头、页面标题及导出文件中                                                                                                                                                     |
| `documents`           | `[]`                   | 源文档的 glob 列表，例如 `["specs/**/*.md"]`；审核文档与修订目录的处理规则见下文                                                                                                               |
| `assets`              | `[]`                   | 项目文件资源（图片、PDF、附件等）的 glob 列表，例如 `["specs/**/*.{png,jpg,pdf}"]`                                                                                                             |
| `revisions`           | `[]`                   | 有序的源文档修订集（稀疏覆盖目录），详见[源文档修订集](#源文档修订集revisions)                                                                                                                 |
| `reviews`             | 必填，至少一项         | 本站点纳入澄清的审核文档列表，每项字段见下表                                                                                                                                                   |
| `severities`          | `[]`                   | 严重度从高到低排列，例如 `["阻塞", "高", "中", "低"]`；决定标识配色与待处理排序                                                                                                                |
| `database`            | `data/spec-clarify.db` | SQLite 文件路径（支持相对或绝对路径）；一个数据库对应一个项目                                                                                                                                  |
| `documentTitle`       | `"filename"`           | 文档默认标题来源：`"filename"`（去扩展名的文件名，默认）或 `"heading"`（第一个 `#` 一级标题，无一级标题时回退文件名）；审核文档配置了 `reviews[].title` 时始终优先取配置值                     |
| `trustDocumentHtml`   | `false`                | 是否渲染源文档中的任意原始 HTML；默认仅安全渲染白名单内联排版标记（如 `<font>`/`<span>` 颜色与背景、`<u>`、`<br>`、`<sub>`、`<sup>`、`<mark>` 等）并对其余 HTML 转义，仅对完全可信的源文档开启 |
| `allowExternalImages` | `false`                | 是否允许源文档加载外链图片；默认仅允许同源与 `data:` 图片（受 CSP 限制）                                                                                                                       |

`reviews` 数组每项字段说明：

| 字段      | 默认值                                       | 说明                                                                                       |
| --------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `path`    | 必填                                         | 审核文档路径，须位于项目目录内且不可重复                                                   |
| `title`   | 跟随 `documentTitle`（默认去扩展名的文件名） | 配置多份审核文档时，导航与导出按该标题将分组归类至各自文档下；设置后优先于 `documentTitle` |
| `adapter` | `markdown`                                   | 审核文档格式适配器：`markdown`（默认）或 `prd-review`（见下文）                            |
| `options` | —                                            | 适配器选项（使用 `prd-review` 适配器时必填）                                               |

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

多份审核文档共享同一套账号体系、整体进度与导出文件。条目编号必须在**全部**审核文档中全局唯一（澄清记录仅按编号绑定）；若出现重复编号或任意审核文档解析失败，站点将拒绝加载并指出具体位置。「相关」字段支持跨审核文档引用条目。

### 源文档修订集（`revisions`）

配置 `revisions` 后，可在同一站点中切换并对比多版源文档的变更：

| 字段      | 默认值 | 说明                                                                                               |
| --------- | ------ | -------------------------------------------------------------------------------------------------- |
| `id`      | 必填   | 修订版标识（仅限英文字母、数字、`_`、`-`），项目内唯一，用于 URL 与文档引用                        |
| `label`   | 必填   | 界面展示名称，例如 `V1`                                                                            |
| `dir`     | 必填   | 修订目录路径，须在项目目录内（不能为 `.`），且不与 `reviews` 或其他修订目录重叠                    |
| `baseDir` | 无     | 可选基线目录，用于平行目录结构（如基线在 `docs/v0`、修订在 `docs/v1` 时配置 `baseDir: "docs/v0"`） |
| `removed` | `[]`   | 可选基线文档路径列表，显式声明在当前修订版中已移除/废止的文档（在文档总览与 Diff 中标出）          |

路径映射与使用规则：

- `documents` 会自动排除各 `revisions[].dir` 下的文件；审核文档本身则自动纳入项目文档列表。
- 修订目录采用稀疏覆盖机制，仅需放置相对基线有修改或新增的 `.md` 文件（固定扫描目录内 `**/*.md`），并通过 `removed` 声明被删除/废止的文档。修订文件按以下顺序匹配基线：`baseDir + "/" + relPath` → `relPath` → `dirname(rev.dir) + "/" + relPath`。推荐以下三种目录结构之一：

```text
# 方式 A：修订目录与基线文档同级（specs/v1/login.md 匹配 specs/login.md）
specs/login.md
specs/v1/login.md

# 方式 B：独立修订根目录（revisions/v1/specs/login.md 匹配 specs/login.md）
specs/login.md
revisions/v1/specs/login.md

# 方式 C：平行目录结构（配置 baseDir: "docs/v0"，docs/v1/login.md 匹配 docs/v0/login.md）
docs/v0/login.md
docs/v1/login.md
```

- 短文件名（如 `login.md:12`）始终锚定基线版本与审核文档，不会因修订版出现同名文件而产生歧义；引用未改动文档的稀疏修订路径（如 `v2/未改动.md:10`）自动继承并解析至有效版本。
- 修订文档引用相对路径本地资源（如 `img/flow.png`）时，若修订目录内不存在会自动回退到基线文档对应目录解析。
- 「项目文档」页支持按关键词搜索及按修订版筛选变更文档；文档阅读页支持任意跨版本 Diff 对比（`?base=<baseline|revId>`）、变更块跳转、展开/折叠全部与点击行号直达正文，并在源文档正文旁内联展示关联审核条目徽标。

### 本地图片与文件资源（`assets`）

配置 `assets` glob 后（如 `["needs/**/*"]` 或 `["specs/**/*.{png,jpg,pdf,xlsx}"]`；`spec-clarify init` 会自动按 `documents` 的非根目录前缀推导默认 `assets`，如 `docs/**/*.md` → `docs/**/*`），站点通过需登录鉴权的 `/docs/asset` 路由提供项目内静态资源，自动排除配置文件、SQLite 数据库与已加载的 Markdown 文档，并拦截项目外路径及符号链接逃逸：

- **页面内联图片与站内查看器**：源文档、审核意见及澄清/评论中的标准 Markdown 图片（`![说明](<needs/image 1.png>)`）会自动改写为站内同源地址并直接渲染，点击在当前窗口内打开图片查看器（支持滚轮/按钮缩放、1:1 原始尺寸切换、拖拽平移、深浅衬底切换、同文档多图左右切换，以及新标签页打开与下载；按住 `Ctrl`/`⌘` 点击、中键点击或无 JS 时自动退化为新标签页打开）；路径解析兼容相对当前文档路径、`@/` 项目根路径、URL 编码、Windows 反斜杠 `\` 与 `?query` 查询串。
- **文档引用自动兜底**：即便暂未配置 `assets`，只要已加载的源文档、修订文档或审核文档正文通过标准 Markdown 图片/链接显式引用了项目内真实存在的图片或常见附件（PDF、Office、CSV、压缩包、音视频、XMind/Draw.io 等），站点也会在通过项目边界、防符号链接逃逸及排除隐藏文件 / `node_modules` / 配置文件 / 数据库 / 未加载 `.md` / 源码校验后自动放行渲染；`spec-clarify check` 会同时提示这些未在 `assets` 中显式声明的资源及建议 glob，便于补齐配置以覆盖同目录未链接的独立附件。
- **浏览器打开与强制下载**：PDF、常见图片（PNG/JPG/GIF/WebP/AVIF/SVG，其中 SVG 强制附带 `Content-Security-Policy: sandbox` 隔离）、纯文本、JSON 及常见音视频以 `Content-Disposition: inline` 响应，支持新标签页直接打开（兼容 `#page=N` 等锚点）；Office 文档、压缩包及 HTML 等不适合同源内联的文件以 `attachment` 触发下载。
- **路径自动识别**：「项目文档」页（`/docs`）会展示「文件资源」列表并提供「打开 / 下载」入口；同时，文档与审核意见中命中 `assets` 的标准 Markdown 链接、反引号行内路径（如 `` `specs/reports/月度汇总报表.pdf` ``、`` `specs/reports/image 1.png` ``）及纯文本路径均会自动附加「打开 / 下载」链接，命中图片路径还会在当前段落末尾渲染内联预览图。

## 审核文档格式

默认 `markdown` 适配器采用简洁可读的标题层级与元数据语法：

```md
## 登录

### L1 锁定时长未定义

- 严重度：高
- 文档：specs/login.md
- 相关：L2
- 建议：补充锁定时长

:7 规定输错 5 次锁定，但没有写锁定多久。
```

- **分组与条目**：`##` 开启一个分组（建议 2–6 字、不超过 8 字），分组内每个 `###` 为一个条目，格式为 `### <编号> <标题>`。首个 `##` 之前以及分组标题与首个条目之间的内容不解析为条目；`####` 及更深标题、围栏代码块内的 `#` 均属于正文内容。
- **编号约束**：编号须以英文字母开头，仅含英文字母、数字、`_`、`-`（匹配 `^[A-Za-z][A-Za-z0-9_-]*$`，不可含中文、`.` 或空格），在项目全部审核文档中全局唯一，且一经发布不再改动。
- **元数据列表**：紧跟条目标题后（中间允许空行）的连续不缩进 `- 键：值` 列表会解析为元数据（支持全角 `：` 或半角 `:`，键长 1–20 字符）。内建键为 `严重度` / `severity`、`文档` / `document`（不带文件名的 `:行号` 默认指向该文件）、`相关` / `related`；其余键作为自定义字段展示。首个空行或非元数据行起为正文，正文中的列表不再当作元数据。

### 行号与文档引用

审核意见、字段值以及澄清/评论正文中均支持以下引用语法（行内代码与已有 Markdown 链接内不转换），未命中或行号越界时保持纯文本：

| 写法                 | 说明                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specs/login.md:12`  | 指向该文件第 12 行；文件名在基线或审核文档中唯一时也可简写为 `login.md:12`                                                                                       |
| `v1/login.md:12`     | 指向修订版 `id` 为 `v1` 的对应文件第 12 行（格式 `<修订ID>/<相对修订目录路径>:行号`，方式 B 为 `v1/specs/login.md:12`；也支持完整路径如 `specs/v1/login.md:12`） |
| `specs/login.md`     | 无行号文档路径（同时支持 `@/specs/login.md` 前缀与修订路径）                                                                                                     |
| `:12`                | 指向当前分句已出现的显式文件，否则回退至条目 `文档` 元数据指定的文件                                                                                             |
| `:12–20` 或 `:12-20` | 行范围                                                                                                                                                           |
| `:12、15、20–22`     | 同一文件的多处位置                                                                                                                                               |
| `图@:12`             | 带 1–4 字符标签的引用（也可写 `图@login.md:12`）                                                                                                                 |

`；`、`;` 或段落结束会重置当前分句的文件上下文，之后的 `:行号` 回到条目默认文档。文档链接优先展示目标文档的标题（默认取去扩展名的文件名，可通过 `documentTitle: "heading"` 改为第一个 `#` 一级标题；审核文档配置了 `title` 时始终取配置标题，`heading` 模式下无标题时显示路径，同类文档标题重复时附加路径区分）；指向当前条目默认文档（或单源文档项目）的基线行号引用以紧凑微标（如 `:12`、`图@:12`）渲染并附带完整悬浮提示，跨文档与修订版引用保留文档标题。

完整编写规范与 AI 审阅工作流请参阅[内置 Agent Skill](#内置-agent-skill)（[`skills/spec-clarify/references/format.md`](skills/spec-clarify/references/format.md)）。

### `prd-review` 适配器

除默认格式外，还内置兼容一种中文「PRD 审核报告」版式的 `prd-review` 适配器：

- 第 2–5 节（`## 2. …` 至 `## 5. …`）对应跨模块的矛盾、风险、共享规则（`### G<n> 标题` 段落）与工程默认参数表，表格须包含 `ID` 或 `#` 列。
- 附录 `### A.<n> <文件>.md` 下的 `####` 子节「问题清单」「图中独有的规则」「图文冲突」「需产品决策的问题」会解析为各模块分组。「问题清单」取表格 `ID` 列；后三类分别按 `<前缀>-F<#>`、`<前缀>-X<#>`、`<前缀>-Q<序号>` 生成编号，取自表格 `#` 列或有序列表序号。
- 必须在 `options.modules` 中为所有出现的 `<文件>.md` 指定大写英文字母前缀（键须以 `.md` 结尾，前缀匹配 `^[A-Z]+$`）：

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

## 站点规则与账号权限

### 账号与角色

| 角色            | 提交 / 更新澄清 | 评论 / 追问 / 认领 | 标记已落地 | 管理后台 |
| --------------- | --------------- | ------------------ | ---------- | -------- |
| `admin` 管理员  | ✓               | ✓                  | ✓          | ✓        |
| `product` 产品  | ✓               | ✓                  | ✓          | —        |
| `engineer` 工程 | —               | ✓                  | ✓          | —        |
| `viewer` 只读   | —               | —                  | —          | —        |

账号既可通过命令行创建与管理，也可由 `admin` 在站内「管理后台」（`/admin/users`、`/admin/tokens`）创建成员、修改姓名与角色、重置密码、启停账号与审计吊销令牌（系统禁止降级或停用最后一个启用中的管理员；随机生成的初始密码与重置密码仅展示一次）。用户登录后可在「账号」页（`/account`）自助修改显示名称、修改密码（至少 8 位，改密后其他设备会话失效）、查看与下线活跃会话，以及按角色上限创建和吊销个人访问令牌（PAT）。已登录用户访问 `/login` 自动重定向至目标页；数据库尚无账号时 `/login` 显示初始化引导。会话有效期为 30 天；登录、改密与 `/mcp` 鉴权均启用滑动窗口限流（返回 `429` 与 `Retry-After`）。

### 状态流转与只追加记录

- **状态推导**：**澄清**决定条目状态（`未澄清` → `已澄清`；条目内容在澄清后被修改则为 `需复核`，系统自动展示上次澄清时的条目快照 Diff，并支持「核对无实质变更 · 维持原结论」一键追加确认）；**评论 / 追问**仅追加讨论，仅当非澄清角色（如 `engineer`）在最新澄清与最近一次「已答复」确认之后发表评论时，条目标为「待回复」（`product` / `admin` 补充评论不触发「待回复」）；若答复讨论后原结论无需修改，产品与管理员可点击「标记已答复（结论不变）」以只追加记录消除「待回复」。
- **只追加存储**：数据库触发器拒绝针对记录表的 `UPDATE` 与 `DELETE`。如需更正结论，再次提交新版澄清即可；从审核文档中删除条目不会删除其历史记录。
- **评论撤回（只追加软删除）**：仅支持撤回评论，澄清记录不可撤回。评论之后尚无更新澄清或有效评论时，评论作者本人与 `admin` 可撤回；一旦之后已有新澄清或有效评论，普通作者不可撤回，仅 `admin` 可强制撤回（只撤回该条评论本身，不影响后续澄清与评论）。撤回后系统自动重算「待回复」状态，详情页「处理记录」与导出 Markdown 均保留一行撤回记录（隐藏原正文、行内线程中移除），MCP `get_item` / `list_items` 自动排除已撤回评论。
- **回复指向与澄清/评论联动**：每条澄清与评论均带 `#编号`；任意未撤回记录均可点击「回复」（行内讨论中的「回复」就地打开当前行内评论框并保持同锚点，产品与管理员在评论上还可选「回复并澄清」跳至澄清工作台），在正文上方展示单层引用条并支持点击定位（不点回复直接提交仍作为针对整条目的普通评论）；右侧「当前澄清」卡片在存在新追问时自动提示条数、支持一键跳转与「标记已答复（结论不变）」，处理记录同步标出当前待回复追问。
- **已落地回执**：已澄清条目可通过站内「标记已落地」、`spec-clarify ack` 或 MCP `resolve_items` 绑定当前澄清 ID 标记为「已落地」；若随后出现新版澄清或条目内容变更需复核，该标记自动失效，避免遗漏后续批次。也可通过「取消已落地」或 `spec-clarify reopen` 撤销标记。

### 工作台交互与快捷键

- **队列、统一搜索、排序、认领指派与批量落地**：产品与管理员默认进入「待处理」视图，工程与只读角色默认查看「全部」；支持按分组、状态、落地状态（`全部 / 未落地 / 已落地`）、负责人（`全部 / 我负责 / 未认领`）、严重度与**多关键词 AND 搜索**（覆盖编号、标题、字段、正文、澄清正文、未撤回评论与作者名，与 MCP `list_items` 口径完全一致）筛选，并支持按默认、严重度优先、最近活动、评论最多、文档原序排序；每页 50 条（`?page=`），非只读角色可在条目页「认领 / 释放 / 指派」负责人（记录只追加留痕于 `item_assignments`）及本页「批量落地」多选提交（按条乐观并发校验并分项反馈）；顶栏另提供「最近动态」（`/activity`）全局时间线页，工作台在标签页可见时每 30 秒静默轮询 `GET /api/version`，有远端新动态时展示可关闭提示条（不干扰未提交草稿）。
- **连续处理、实时预览与表单**：详情页存在后续匹配条目时提供「提交并继续」（更新时为「更新并继续」），在队列末尾自动检查前方是否仍有剩余项并回绕至队列开头；澄清与评论输入框提供服务端实时「编辑 / 预览」切换（同时检测未命中与越界行号引用）与「插入引用」快捷按钮，草稿自动留存正文与回复指向并在左栏队列展示「草稿」徽标，存在未提交内容时离开页面触发防误丢提醒，评论撤回使用站内确认弹窗。
- **原文对照与行内评论**：引用窗口（含上下各 3 行上下文）超过 40 行时，「原文对照」自动展示首尾各 20 行并在中间提供原文跳转；悬停对照区行首即可在对应源文档行下直接发表行内评论（同时保存结构化行文本与上下文锚点）。当源文档发生插入/删除导致行号偏移时，系统自动在邻近窗口内按上下文重定位并显示 `原 :旧行 → 现 :新行` 标记；若原文该行已被改写或删除，行内评论不再误挂到错误行，而是退回底部时间线并标注「原锚定行已变动」。行内评论框支持本地草稿恢复/清除提示与切换防误丢确认。
- **键盘快捷键**：
  - **单键与组合键**（渐进增强，列表与详情工作台支持按 `?` 查看快捷键弹窗）：`/` 聚焦搜索框，`J` / `K` 上下移动条目（到页首/页尾自动翻页）并按 `Enter` 打开，`P` / `N` 切换上一条 / 下一条，`C` 聚焦澄清或评论输入框，`R` 直达评论框，`⌘+Enter`（Windows/Linux 为 `Ctrl+Enter`）提交当前输入框（澄清且存在下一条时自动跳转）；图片查看器支持 `←` / `→`、`+` / `-`、`0` / `1`、`Esc`。
  - **无脚本降级**：同时保留原生 `accesskey`（需配合浏览器修饰键，如 macOS 下 `Control+Option+键`、Windows/Linux 下 `Alt+键`）：`q` 聚焦搜索框，`c` 聚焦输入框，`p` / `n` 切换上 / 下一条或翻页，`s` 提交并继续；详情页顶部另提供键盘跳过链接直达输入区。

### 并发与故障保护

- **乐观并发保护与并排合并**：浏览或撰写澄清期间，若其他成员已提交更新的澄清或审核文档中的条目内容发生改动，提交将返回 HTTP `409` 并拒绝覆盖；当他人已提交新澄清时，系统会保留你的草稿并并排展示「最新结论」与「你的草稿」，提供「追加到草稿 / 覆盖草稿」快捷按钮并自动更新表单基准版本，合并确认后即可提交新版本。
- **源文档故障熔断**：当任意源文档或审核文档无法读取或解析时（如编号重复），所有页面、提交与导出均返回 HTTP `503` 并指出错误位置，修复后刷新即恢复，避免将澄清记录错误挂载。

## 导出记录

在站内点击顶栏「导出」（导出全项目**全部条目**，不受当前筛选条件影响），或在筛选状态下点击「导出筛选」（`/export.md?...`，按当前筛选条件导出子集）；也可在命令行执行：

```sh
npx spec-clarify export -o docs/clarifications.md
```

省略 `-o` 时直接输出至标准输出。导出文件包含各分组状态汇总、每个条目的当前澄清与已落地状态，以及有记录条目的完整澄清、评论（含回复指向；已撤回评论保留撤回标记行并隐藏原正文）与落地回执历史；已从审核文档移除的条目，其历史记录单独保留在文件末尾。时间按服务器时区格式化，部署时可通过 `TZ` 指定（如 `TZ=Asia/Shanghai`）。

## AI 集成

### 内置 Agent Skill

仓库内置符合 Agent Skills 规范的 [`skills/spec-clarify/`](skills/spec-clarify/SKILL.md) 工作流，包含入口路由 [`SKILL.md`](skills/spec-clarify/SKILL.md) 及 6 份按需加载的参考手册（MCP 接入配置 [`mcp.md`](skills/spec-clarify/references/mcp.md)、格式规范 [`format.md`](skills/spec-clarify/references/format.md)、需求审阅与升版复审 [`audit.md`](skills/spec-clarify/references/audit.md)、三层质检 [`verify.md`](skills/spec-clarify/references/verify.md)、状态与列表查询 [`query.md`](skills/spec-clarify/references/query.md)、落地回填与回执 [`apply.md`](skills/spec-clarify/references/apply.md)）。

安装方式：

```sh
npx spec-clarify skill install                                    # 默认写入 .agents/skills/spec-clarify（同步清理目录内过期或多余文件）
npx spec-clarify skill install --target .claude/skills/spec-clarify
npx spec-clarify skill check                                      # 升级依赖后校验已安装 Skill 是否与当前包一致
```

也可通过 `npx skills add aawai/spec-clarify` 安装，或使用 `npx spec-clarify skill path` 查看包内 Skill 路径后自行软链接。安装后即可在 AI 助手中使用全套子命令：

- `spec-clarify mcp`：由 AI 助手根据当前代理/IDE 工具（Claude Code、Codex、Cursor、Antigravity、VS Code 等）原生路径与格式自动配置 `spec-clarify` MCP 接入；
- `spec-clarify audit @prd.md [@ref...]`：按文档类型与成熟度自适应审阅需求文档，生成或增量追加审核文档并校验；
- `spec-clarify revise <修订版ID|@新版文档>`：基于修订差异增量复审，识别新增问题与受影响的既有条目；
- `spec-clarify verify [@review.md] [--fix]`：对审核文档执行三层质检（硬校验、行号与原文真实性、内容质量）；
- `spec-clarify status` / `list [筛选]` / `show <编号...>`：查询全局澄清进度、按条件筛选列表或查看单条完整上下文；
- `spec-clarify apply [编号...]`：拉取已澄清未落地批次、检查歧义后回填文档并记录已落地回执（亦支持单独标记或取消已落地 `ack` / `reopen`）；
- `spec-clarify help [子命令]`：查看子命令速查与参数说明（错误用法自动拦截提示）。

### MCP 服务

内置 MCP（Model Context Protocol）服务，供 AI 助手实时查询澄清结论、原文对照与源文档修订差异；默认只读，可选开启落地回执写入。已安装内置 Skill 时，可直接在 AI 助手中执行 `spec-clarify mcp` 由其按当前代理/IDE 工具自动完成配置；也可参考下方手动配置：

- **本地模式（stdio）**：在项目根目录 `.mcp.json` 中加入以下配置（可运行 `npx spec-clarify mcp --print-config` 生成，加 `--write` 启用 `resolve_items`，配合 `--user <用户名>` 可绑定审计身份并按角色启用 `add_comment`；若用于工作目录不在项目根下的全局/桌面 MCP 客户端，可加 `--absolute` 输出 Node 与脚本绝对路径）：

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

- **远程模式（Streamable HTTP `/mcp`）**：`spec-clarify serve` 默认启用 `/mcp`，推荐使用**绑定账号的个人访问令牌（PAT，`sc_pat_...`）**经 `Authorization: Bearer` 鉴权（在网页「账号」页或 `spec-clarify token create` 生成，支持 `read` / `comment` / `resolve` 细粒度权限并与账号角色取交集，写入操作自动锁定为令牌所属账号显示名，账号停用或令牌吊销即时失效）。旧版静态 `--mcp-token` / `SPEC_CLARIFY_MCP_TOKEN` 保留为**只读兼容模式**（不再授予写入权限）。客户端配置示例（若客户端不支持 `${...}` 环境变量替换，请直接填写令牌）：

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

内置工具列表（错误均返回结构化 JSON `{ code, message, retryable }`）：

- **只读工具（11 个）**：
  - `list_items`：按状态、已落地状态（`applied`）、分组、严重度、负责人（`assignee`：`用户名`/`mine`/`unassigned`）、多关键词（`q`）及 `afterClarificationId` 游标筛选条目，并附带已移除条目的历史编号列表（`removedItemIds`）。
  - `get_item` / `get_items`：获取单个或批量（单次最多 50 条）完整审核意见、澄清与评论历史、负责人、落地回执、关联条目与原文对照片段。
  - `get_project_info`：返回项目元信息、统计汇总、当前传输模式、鉴权身份与可用权限能力。
  - `list_documents`：列出全部源文档与审核文档，以及各修订版的增删/移除统计。
  - `get_document` / `diff_document`：读取指定版本文档原文或输出 Unified Diff（内置 `maxBytes` 字节上限截断保护与续读行号提示）。
  - `search_documents`：在源文档（或指定修订版）中执行多关键词全文检索并返回命中行号及上下文。
  - `list_assets` / `get_asset`：列出项目图片与附件资源；`get_asset` 对不超过 1 MiB 的图片自动附带 MCP `image` 内容块供多模态模型直接查看。
  - `list_activity`：返回全项目最新澄清、评论、撤回、讨论已答复与落地回执动态流（支持 `afterEntryId` 增量游标）。
- **可选写入工具**（需对应 PAT scope 或 stdio `--write`）：
  - `resolve_items`（`resolve` scope 或 stdio `--write`）：批量标记 `applied` / `reopened`，支持传入 `clarificationId` 防并发覆盖与 `atomic: true` 单事务全成/全回滚。
  - `add_comment`（`comment` scope + 非只读角色，或 stdio `--write --user <用户名>`）：以绑定账号身份追加评论或源文档行内追问（支持 `replyToId` 与 `anchor`），绝不覆写正式澄清结论。

多批澄清场景下，AI 助手只需调用 `list_items(status="clarified", applied=false)` 获取尚未落地的澄清条目，完成修改后调用 `resolve_items`（或本地执行 `spec-clarify ack`）即可避免后续重复处理。

## 命令行参考

所有子命令均支持通用选项 `-c, --config <文件>`（默认 `./spec-clarify.config.json`）、`-v, --version` 与 `-h, --help`（支持 `spec-clarify <命令> --help` 或 `spec-clarify help <命令>` 查看具体选项与示例）：

| 命令                                                                                                                                                                                          | 说明                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec-clarify init [-y] [--title] [--review] [--documents] [--assets] [--severities] [--database] [--gitignore] [--with-skill] [--admin-username] [--admin-name] [--password-stdin] [--json]` | 初始化项目（交互向导支持 `Ctrl+B` 返回上一步与重名预检；失败原子回滚；`-y` 支持全参数自动化初始化）                                                                 |
| `spec-clarify serve [选项]`                                                                                                                                                                   | 启动 HTTP 站点（选项与环境变量见[部署与运维](#部署与运维)）                                                                                                         |
| `spec-clarify check [--strict] [--json]`                                                                                                                                                      | 校验配置、源文档、修订目录与审核文档，并执行确定性静态质检（行号越界、孤立裸行号、断链、未知严重度、无效关联等；`--strict` 将警告视为失败，`--json` 输出诊断 JSON） |
| `spec-clarify export [-o <文件>] [--status] [--group] [--applied <true\|false>] [--severity] [--q]`                                                                                           | 导出全项目或按筛选条件过滤的澄清记录为 Markdown（`-o` 自动创建父目录；省略时输出至标准输出；无库时不创建空库）                                                      |
| `spec-clarify backup <目标文件> [--json]`                                                                                                                                                     | 基于 SQLite 原生 `VACUUM INTO` 执行 WAL 安全在线热备（零外部 `sqlite3` CLI 依赖，原子写入目标路径）                                                                 |
| `spec-clarify ack <编号[:澄清ID]...> [--clarification <ID>] [--input <json\|->] [--by] [--note] [--json]`                                                                                     | 标记指定条目的最新澄清已落地（批量带并发保护可用 `L1:12 L2:15` 或 `--input` JSON 数组）                                                                             |
| `spec-clarify reopen <编号[:澄清ID]...> [--clarification <ID>] [--input <json\|->] [--by] [--note] [--json]`                                                                                  | 取消已落地标记，使条目重新进入待落地队列                                                                                                                            |
| `spec-clarify mcp [--write] [--user <用户名>] [--print-config [--absolute] [--http <URL>] [--token] [--format <standard\|vscode\|codex\|antigravity>]]`                                       | 以 stdio 模式启动 MCP 服务（`--user` 绑定审计身份并按角色启用 `add_comment`），或打印多客户端本地/远程配置片段                                                      |
| `spec-clarify skill path` / `install [--target <目录>] [--json]` / `check [--target <目录>] [--json]`                                                                                         | 打印内置 Skill 路径、安装/更新 Skill（默认 `.agents/skills/spec-clarify`）或校验是否与当前包一致                                                                    |
| `spec-clarify user add <用户名> --name <姓名> --role <admin\|product\|engineer\|viewer> [--password-stdin] [--json]`                                                                          | 创建账号并打印初始密码（或经标准输入设置密码）                                                                                                                      |
| `spec-clarify user reset-password <用户名> [--password-stdin] [--json]`                                                                                                                       | 重置密码并注销该账号全部已登录会话                                                                                                                                  |
| `spec-clarify user role <用户名> <admin\|product\|engineer\|viewer> [--json]`                                                                                                                 | 修改账号角色（亦支持 `--role`）                                                                                                                                     |
| `spec-clarify user rename <用户名> --name <新姓名> [--json]`                                                                                                                                  | 修改账号展示姓名                                                                                                                                                    |
| `spec-clarify user disable <用户名>` / `enable <用户名> [--json]`                                                                                                                             | 停用（并注销所有会话与 PAT 访问）或启用账号                                                                                                                         |
| `spec-clarify user import <file.json\|csv\|-> [--json]`                                                                                                                                       | 从 JSON 或 CSV 批量导入账号                                                                                                                                         |
| `spec-clarify user list [--json]`                                                                                                                                                             | 列出所有账号（无库时不创建空库）                                                                                                                                    |
| `spec-clarify token create <用户名> --name <名称> [--scopes read,comment,resolve] [--expires-days <天>] [--json]`                                                                             | 为指定启用账号签发个人访问令牌（PAT，明文仅输出一次）                                                                                                               |
| `spec-clarify token list [--user <用户名>] [--json]` / `revoke <令牌ID> [--json]`                                                                                                             | 查看或立即吊销个人访问令牌                                                                                                                                          |

## 部署与运维

```sh
TZ=Asia/Shanghai npx spec-clarify serve --config /srv/project/spec-clarify.config.json
```

| 选项               | 环境变量                        | 默认值    |
| ------------------ | ------------------------------- | --------- |
| `--host`           | `SPEC_CLARIFY_HOST`             | `0.0.0.0` |
| `--port`           | `SPEC_CLARIFY_PORT`             | `3100`    |
| `--secure-cookies` | `SPEC_CLARIFY_SECURE_COOKIES=1` | 关闭      |
| `--origin`         | `SPEC_CLARIFY_ORIGIN`           | 关闭      |
| `--trust-proxy`    | `SPEC_CLARIFY_TRUST_PROXY=1`    | 关闭      |
| `--mcp-token`      | `SPEC_CLARIFY_MCP_TOKEN`        | 关闭      |
| `--mcp-write`      | `SPEC_CLARIFY_MCP_WRITE=1`      | 关闭      |

- **网络与反向代理**：默认监听所有网卡（`0.0.0.0`）；仅限本机访问或前置同机反向代理时建议使用 `--host 127.0.0.1`。经公网或不可信网络访问时，应部署在 HTTPS 反向代理之后并开启 `--secure-cookies`，同时可开启 `--trust-proxy`（信任 `X-Forwarded-Proto` / `X-Forwarded-Host` / `X-Forwarded-For`）或通过 `--origin` 指定允许的外部来源以配合 CSRF 校验与按客户端 IP 的登录/MCP 限流。另提供免登录的 `GET /healthz` 探活端点。
- **数据备份**：SQLite 数据库运行于 WAL 模式，可直接运行 `npx spec-clarify backup <目标文件>` 执行在线一致热备（内置 `VACUUM INTO`，无需宿主机安装 `sqlite3` CLI），切勿直接复制单个主文件；也可定期导出 Markdown 纳入版本控制。
- **文档更新与传输**：站点按文件系统时间戳缓存工作区并在文档或资源变更时即时失效，`git pull` 更新仓库文件后刷新页面即可生效。页面与样式默认启用 gzip 压缩；`/docs/asset` 采用流式传输并支持 HTTP `Range`（`206 Partial Content`）。
- **优雅退出**：收到 `Ctrl+C`（`SIGINT`）或 `SIGTERM` 时，进程会先关闭 HTTP 服务与数据库连接后再退出（含 5 秒强制超时兜底）。

## 开发与库 API

### 本地开发

```sh
npm install
npm run dev          # 启动示例项目并开启热重载，http://127.0.0.1:3100
npm test             # 运行测试套件
npm run typecheck    # TypeScript 类型检查
npm run lint         # Oxlint 静态检查
npm run format:check # Oxfmt 格式检查（npm run format 自动格式化）
npm run build        # 构建 dist/
npm run verify:pack  # 在临时目录模拟第三方安装 tarball 并做端到端冒烟
```

### 库 API（文档校验与服务端集成）

- **`spec-clarify`**（轻量纯逻辑入口，不引入 HTTP/SQLite 运行时）：导出 `loadProjectConfig`、`loadWorkspace`、`checkWorkspace`、`buildConfigJsonSchema`、`buildReview`、`itemState`、`STATUSES`、`STATUS_LABELS`、`renderExport`、`formatTime`、`SourceError` 及模型与适配器类型，适合在自动化测试、CI 校验或自定义适配器脚本中使用。
- **`spec-clarify/server`**（服务端与存储入口）：导出 `openDatabase`、`openDatabaseIfExists`、`backupDatabase`、`runMigrations`、`EntryStore`、`UserStore`、`TokenStore`、`createApp`、密码/令牌与角色辅助函数，便于将站点挂载至已有 Hono/Node 服务或编写数据库集成脚本。
- **`spec-clarify/config.schema.json`**：配置文件 Draft 2020-12 JSON Schema。

```ts
import { loadProjectConfig, loadWorkspace, renderExport } from "spec-clarify";
import { createApp, EntryStore, openDatabase, UserStore } from "spec-clarify/server";

const config = await loadProjectConfig("spec-clarify.config.json");
const workspace = await loadWorkspace(config); // 解析或读取失败时抛出 SourceError
console.log(workspace.review.items.length);

// 按需嵌入 Hono 应用或编程式导出
const client = await openDatabase(config.databasePath);
const app = createApp({ config, entries: new EntryStore(client), users: new UserStore(client) });
```

## 许可证

[Apache-2.0](LICENSE)
