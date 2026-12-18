# Changelog

## [Unreleased]

## [0.9.3] - 2026-12-18

### Changed

- 升级全部运行时与开发依赖至最新版本（含 `hono` v5、`markdown-it` v15、`@ui-sdk/core` 与 `@ui-sdk/web` `0.1.0-beta.25`、`typescript` 7.1 等），移除已由 `markdown-it` 内置类型替代的 `@types/markdown-it`，并同步适配排序筛选按钮无障碍标签。

## [0.9.2] - 2026-12-15

### Changed

- 离线 HTML 导出（`/export.html`、`spec-clarify export --format html`）对重复引用图片（≥ 2 次）采用零脚本内联 SVG `<defs>` + `<use>` 去重，使同一图片的 Base64 数据在导出文件中仅保留一份。

## [0.9.1] - 2026-12-15

### Changed

- Web 导出下载文件名（`/export.md`、`/export.json`、`/export.csv`、`/export.html`）从固定 `clarifications` 升级为 `<项目标题>-澄清纪要[-筛选][-自包含]-YYYYMMDD-HHmm.<ext>`，通过 RFC 5987 UTF-8 编码并保留可读 ASCII fallback。

### Fixed

- 修复离线 HTML 导出（`/export.html`、`spec-clarify export --format html`）中本地图片碎图问题：自动按条目默认文档与审核文档上下文解析 Markdown 本地图片引用（含 `/docs/asset?path=...`、中文及相对路径、SVG/PNG 等图片资源），安全校验路径后内联为 Base64 `data:` URI，并为 `.prose img` 补充响应式缩放与防打印截断样式。

## [0.9.0] - 2026-12-15

### Added

- Web 工作台体验升级：
  - 审核意见「建议」字段对可澄清角色支持一键「采纳」填入澄清框（含行内撤销与本地草稿同步）；同一条目存在多条未回复追问时，「标记已答复（结论不变）」明确标注总条数并弹出站内确认提示防误清。
  - 多轮澄清卡片新增可折叠「与上一版澄清对比」Unified Diff，历史时间线为历次澄清标注版本序次（`v1`/`v2`…）。
  - 新增双向条目摘要 Hover Card（`GET /items/:id/summary`）：详情页「相关条目 / 反向引用」补齐状态信号点并支持悬浮预览，同步覆盖 `/docs/view` 源文档行旁关联审核条目徽标与关联列表。
  - 新增全局快速跳转命令面板（`⌘K` / `Ctrl+K`，`GET /api/command-index`）支持检索条目、分组、文档与快捷动作；桌面三栏工作台新增 `[` 快捷键与切换按钮折叠左侧队列进入沉浸阅读。
  - 「项目文档」页（`/docs`）接入与 MCP 共享的多关键词正文全文检索，按文档分组高亮展示命中行并点击直达原文定位。
  - 列表页「批量操作」支持全非只读角色多选执行批量认领/指派/释放（`POST /items/batch-assign`）与批量标记已落地；澄清与评论正文新增轻量 `@username` 单色提及高亮（忽略代码块、链接、邮箱与源文档/审核文本），筛选弹层新增「与我相关（提到我 / 我参与）」维度。
- 多格式与自包含导出：新增 JSON（`/export.json`、`--format json`）、RFC 4180 CSV 带 UTF-8 BOM（`/export.csv`、`--format csv`）与自包含区块排版 Markdown（`/export.md?mode=full`、`--self-contained`）；同步增强常规 Markdown 导出的筛选条件回显、汇总表「待处理 / 待落地」列、分组表「严重度 / 负责人」列与时间线待回复/认领记录。
- 终端只读巡检命令族与 `check` 深化：
  - 新增 `spec-clarify status`、`list`、`show <编号...>`、`diff [文档路径]` 只读命令（复用 MCP 纯查询层、无库时不建空库、均支持 `--json`），并为 `ack` / `reopen` 补齐 `--atomic` 单事务原子回滚选项。
  - `spec-clarify check` 新增 7 项确定性静态规则（`BOLD_METADATA_KEY`、`OVERLONG_GROUP_TITLE`、`MALFORMED_LINE_REF`、`AMBIGUOUS_BARE_LINE_REF`、`MISSING_SEVERITY`、`EMPTY_GROUP`、`INVALID_REMOVED_DOC`）、字段级精确行号定位、超 20 条截断时的诊断类型频次汇总，以及 `--watch` 实时监听与 `--with-db` 数据库漂移（`DB_STALE_CLARIFIED`）/ 历史编号撞号（`DB_REMOVED_ID_COLLISION`）检查。
- MCP 深度扩展：
  - `get_items` 底层切换为参数化 `IN (...)` 批量查询；`list_items` 新增 `sort`、`hasComments`、`updatedAfter` 参数；`get_item` / `get_items` 输出行内评论结构化 `anchor` 重定位状态及 `stale` 条目纯文本 `staleDiff`。
  - 新增非澄清协作写工具 `assign_item`、`retract_comment`、`ack_discussion`（严格遵循角色与 PAT scope 权限交集，仍绝不开放覆写正式澄清）；注册只读 MCP Resources（`spec-clarify://project`、`spec-clarify://items/{id}`、`spec-clarify://docs/{+path}`）与标准工作流 Prompts（`review-answers`、`apply-batch`、`triage-summary`）。
- 轻量异步 Webhook 通知：配置新增可选 `webhooks`（支持 `${ENV_VAR}` 密钥插值与 `X-Spec-Clarify-Signature-256` HMAC 签名，明文密钥由 `check` 发出 `PLAINTEXT_WEBHOOK_SECRET` 警告），在澄清、追问、讨论已答复、落地回执与指派事件时零依赖 fire-and-forget 派发。
- 品味与交互细节打磨：
  - 顶栏右侧收束为 3 个纯净文字锚点（`跳转 ⌘K` · `导出` · 统一账号菜单，移除冗余全局进度条并在账号菜单内集成设置、快捷键、三态外观切换与退出登录）；左侧队列行收敛次级状态记号并全面采用语义化相对时间（打印与悬停保留精确绝对时间）；待处理清零后呈现瑞士排版摘要卡，登录页引入建筑网格比例线。
  - 编辑器支持行内 `@username` 成员提及与 `#item` 条目编号自动补全（严格守卫中文输入法 IME）；桌面工作台支持拖拽调节 Master/Detail 分栏宽度与详情滚动吸顶上下文；接入 `@ui-sdk/web/toast` 单色轻反馈与渐进式 View Transitions；代码块支持一键复制，宽表格增加左右滚动阴影提示。
  - 终端 CLI 对齐 Web 瑞士单色体系（`│` 左侧竖线 Callout、1/8 亚像素进度条、OSC 8 终端超链接、`< 80` 列自动堆叠卡片并严守 `NO_COLOR`）；新增零外链离线单文件 HTML 澄清纪要导出（`/export.html`、`--format html`）与出版级 `@page` 打印页码。
  - 新增 `src/web/styles.contract.test.ts` 自动化视觉契约测试，在 CI 阶段守卫零裸色、中性 `C = 0`、圆角/动效上限与打印隐藏规则。

### Changed

- 统一 Web 与 CLI 交互和视觉一致性：行内评论切换未提交草稿确认框迁至站内 `<ui-dialog>`（消除原生 `window.confirm`）；文档 Diff 跨版本对比选择器升级为 `<ui-select>` 点选即时切换；CLI `token list` / `token create` / `token revoke` / `backup` 升级为结构化 Ink 表格与卡片视图，并修复 `init` 摘要硬编码数据库路径提示。
- 工作台「负责人」筛选下拉框列出全部启用中的团队成员及命中计数；全站「最近动态」（`/activity`）与 MCP `list_activity` 纳入认领/指派动态，并通过数据库 v8 迁移为 `resolutions` 关联可选 `user_id`，使按角色/成员筛选动态时完整包含已落地回执。
- 升级 MCP `list_activity` 增量同步机制：新增精确复合游标 `cursor` / `nextCursor` 并同步修复旧版 `afterEntryId` 跳过后续已答复/落地回执/认领及历史评论撤回的问题。
- 同步更新内置 `spec-clarify` Skill（`SKILL.md`、`format.md`、`lint.md`、`query.md`、`apply.md`）：补充 `activity` 动态查询与 `assignee` 负责人筛选，更新显式 `needsReply`、反引号附件告警与批量 `ack` 契约。

### Fixed

- 修复修改密码或重置密码（Web 个人账号页、管理后台及 CLI `user reset-password`）未同步吊销对应账号个人访问令牌（PAT）的安全缺口。
- 修复 CLI `user role` / `user disable` 缺少保护最后一名活跃管理员校验的问题，与管理后台权限规则对齐。
- 修复 Web「导出筛选」（`/export.md`）静默忽略 `assignee` 筛选条件及 CLI `export -o` 筛选导出时终端回执误报全项目条目总数的问题，CLI `export` 同步新增 `--assignee` 选项。
- 修复 `spec-clarify mcp --print-config` 的 `--format vscode`（补齐 `${env:...}` 环境变量语法）与 `--format antigravity`（采用原生 `url` 字段并移除 `type`）配置格式偏差。

## [0.8.2] - 2026-12-14

### Added

- 评论新增显式「标记为待回复」（`needsReply`）选项：Web 整体评论与行内评论表单均提供复选框（`engineer` 默认勾选，`product` / `admin` 默认不勾选；点击澄清卡片「追问」自动勾选），MCP `add_comment` 同步新增可选 `needsReply` 布尔参数且 `get_item` / `get_items` 的评论记录返回 `needsReply` 字段。数据库经 v7 迁移向后兼容（历史旧评论沿用既有角色规则），使管理员等具备双边能力的角色既可正常发表补充讨论，也可显式发起会进入「待处理」队列的追问。

## [0.8.1] - 2026-12-09

### Added

- `spec-clarify check`（`checkWorkspace`）针对默认 `markdown` 适配器新增 6 项通用静态可读性与原子性警告：正文主句嵌入源码锚点（`INLINE_SOURCE_REF`）、单行「建议」字段过长疑似捆绑多决策（`OVERPACKED_SUGGESTION`，>140 字）、「待确认」包含 ≥3 个独立编号问题（`TOO_MANY_QUESTIONS`）、单处连续堆砌 ≥6 处离散行号（`DENSE_LINE_REFS`）、条目标题过长（`OVERLONG_ITEM_TITLE`，>36 字）以及正文/字段使用数学集合符号 `∪`/`∩`（`MATH_SET_SYMBOL`）。
- `spec-clarify check` 新增可选 `--prd` 选项（对应库 API `CheckOptions.prd`），启用面向业务/产品 PRD 的术语静态检查（`PRD_JARGON`），拦截标题、字段与正文中的研发/运维黑话及带报错上下文的底层 HTTP 状态码，对普通数字单位、代码块、末尾参考代码附注与非 PRD 技术规格零误报。

### Changed

- 升级内置 `spec-clarify` Skill（`SKILL.md`、`review.md`、`format.md`、`lint.md`、`review-answers.md`）的面向业务读者写作与质检规范：明确“一条一决策”量化门槛（标题 ≤24 字、待确认 1–2 问、建议 ≤100 字且互斥可拍板、禁止跨主题打包与明显笔误混写），扩充禁用工程抽象词、数学集合符号与底层表字段/HTTP 状态码外泄规范，要求真实业务词举例、开放清单先给默认推荐项、行号精选与自包含写作（禁用增量日记腔与内部澄清流水号），补充多文档大项目分批审阅防压缩策略，并将交付校验升级为 `check --strict [--prd]` 强卡点（附存量已澄清条目防误触发「需复核」豁免规则）及「业务读者 5 问门禁」。

## [0.8.0] - 2026-12-06

### Added

- 内置 `spec-clarify` Skill 新增 `review-answers` 子命令（`references/review-answers.md`），用于在产品澄清完成后、`apply` 落地前（或全项目阶段终验时）执行四层复核：全局完成度门禁、逐条答复完整性与可落地性（含 `discussionAcks` 口径漂移与建议方案简写还原）、跨条目/源文档（按当前有效修订版）/真实源码一致性、以及衍生新问题识别与分流；默认全量只读出报告，支持 `--unapplied` / `--group` / `--since` 缩小范围，并在用户二次确认后按需通过 MCP `add_comment` 发表原条追问（附角色与防重校验）或将衍生新问题追加写入审核文档（`--comment` / `--append`）。
- 内置 `spec-clarify` Skill 的 `apply` 工作流新增修订版副本落地模式（`--rev [修订ID] [--label <展示名>]`）：保留原有基线需求文档不改，无论单文档还是多文档统一以稀疏覆盖修订目录（默认沿用已有 `revisions` 布局或 `revisions/r1/...`）复制最新有效版本并应用修正，接入 `spec-clarify.config.json` 的 `revisions` 以避免基线行号漂移并支持跨版本 Diff 与 `review --diff` 增量复审。

### Changed

- 校准内置 `spec-clarify` Skill 子命令命名与参考手册文件：`audit` 调整为 `review`（`references/review.md`）、`revise` 归并为 `review --diff`、`verify` 调整为 `lint`（`references/lint.md`），同时在 `SKILL.md` 中保留 `audit` / `revise` / `verify` 兼容别名，避免与 CLI `check` 及新子命令产生语义混淆。
- 优化内置 `spec-clarify` Skill 的 `help` 响应速度与排版：为无参 `help` 及所有单命令 `help <子命令>` 建立零工具直出快速路径，内联全套单命令速查摘要并采用以子命令居首的原生 Markdown 速查表格。

## [0.7.7] - 2026-12-05

### Changed

- 内置 `spec-clarify` Skill（`format.md`、`audit.md`、`verify.md`）明确要求审核正文出现 2 条及以上顺序编号要点时改写为「独立导语行 + 标准 Markdown 有序列表（`1. ` / `2. `）」，与单行元数据字段（如 `- 建议：`）区分边界，并明确 `--fix` 对已澄清条目 `digest` 的确认策略。
- `spec-clarify check`（`checkWorkspace`）对默认 `markdown` 适配器审核正文段落中未拆分为有序列表的行内顺序编号新增 `INLINE_NUMBERED_LIST` 警告诊断。
- Web 详情页审核正文渲染（`createReviewRenderer({ splitInlineLists: true })`）兼容存量审核文档中的行内顺序编号段落（含 `**现状**：1) … 2) …`、`**现状：** 1) … 2) …` 等形式），自动按 `.field-list` 悬挂缩进有序列表分行展示，不修改原始文档、不触发「需复核」。

## [0.7.6] - 2026-12-05

### Changed

- 审核意见元数据字段（如 `建议`）包含多条顺序编号项（如 `1）…；2）…`、`1) …；2) …`、`（1）…；（2）…`、`1. …`、`①…②…`）时自动按悬挂缩进有序列表分行展示，不改变原始文本与 `digest` 计算。
- 鼠标悬浮或键盘聚焦任意文档行号引用芯片（如 `:62`、`入职管理:304`）时，通过共享 Hover Card 浮窗按需预览对应源文档行及上下文（高亮命中行并支持直达原文），覆盖审核意见、澄清与评论、编辑器预览及文档视图。
- 扩展安全内联 HTML 排版渲染：支持在行内代码（`` `...` ``）、4 空格缩进代码块及「原文对照」中安全渲染语雀/飞书等导出的成对 `<font>` / `<span>` 样式标签（及紧贴其内外的 `**...**` 加粗），并自动恢复正文中因紧邻安全 HTML 标签而被 CommonMark 阻断的 `**...**` 加粗；围栏代码块（` ``` `）、未闭合标签、普通 HTML 标签与危险属性仍严格转义。

## [0.7.5] - 2026-12-05

### Changed

- 全面优化全站字体与字阶排版体系并同步更新 `DESIGN.md`：引入零外链自托管可变字体（`Inter Variable` 辅以 `size-adjust: 96.5%` 中英视觉对齐、`JetBrains Mono Variable` 与按 `unicode-range` 词频分片懒加载的 `Noto Sans SC Variable`，macOS 优先命中本机 `PingFang SC` 零中文字体下载），通过 `/assets/fonts/*.woff2` 强缓存提供并对核心拉丁/等宽 WOFF2 启用 `<link rel="preload">`，解决 Windows 下 `Microsoft YaHei` 缺失 `500/600` 字重与等宽区域中文跌落点阵宋体的问题；新增中文标点挤压（`text-spacing-trim: trim-start` + `line-break: strict`）、1x 屏幕笔画补偿（`415/510/600`）与深色模式光学膨胀补偿（`385/485/585`，1x 深色 `400/500/585`，正文微扩字距 `0.005em`）。
- 重校全站整数像素字阶与视觉主次：条目主标题由 `28px` 收敛至 `22px`（文档页 `24px`）并放宽中文标题字距至 `-0.005em`；队列条目标题抬升至 `14px`（整数 `20px` 行高）并调轻未选中编号权重；审核元数据表、编辑器、预览与评论统一收敛至 `14px`，原文对照与 Diff 提升至 `13px`，条目来源行去除整行等宽。
- 恢复分组条选中芯片及待澄清队列筛选/排序激活图标按钮的实心单色反色样式（`--ink` 底配 `--surface-0` 前景，并统一悬停/展开态与反色徽标点），收紧桌面端分组条芯片至 `24px` 整数高与 `12px` 字号（分组条上下内边距收至 `6px`，移动端保持 `min-height: 30px` 触控热区），去除顶栏账号页激活态的 `1px` 硬黑框，并同步更新 `DESIGN.md` 单色激活语法与字阶规则。
- 深化瑞士建筑单色风格：拉大浅/深双主题下中心纯白阅读区（`--surface-0`）与侧栏/决策区（`--surface-1`）的表面明度差并同步微调网格线；全站圆角收紧至 `3px`（`--ui-radius`）/ `2px`（芯片与微徽标）；条目页头升级为顶部瑞士编目眉标（`.item-head__meta` 置顶配细框等宽 `.tag--id` 编号标），中栏详情区块通过 CSS 计数器自动呈现 `01` / `02` / `03` 等宽序号并与右栏保持 `24px` 顶基线对齐，同时收轻队列未选中项墨水浓度以强化焦点对比，并同步更新 `DESIGN.md`。
- 顶栏与独立页外观主题按钮由下拉菜单改为单击智能循环切换（默认跟随系统时首次点击立即按当前系统明暗反切，后续依次循环并在提示文案与无障碍播报中显示当前/下一主题），与「账号 → 外观」分段开关保持双向同步。

## [0.7.4] - 2026-12-05

### Changed

- 优化内置 `spec-clarify` Skill（`audit.md`、`format.md`、`verify.md`）的面向受众表达规范：审阅业务/产品 PRD 时明确禁用 `现网`、`契约` / `契约边界` / `降级契约`、`强约束`、`兜底`、`闭环`、`幂等`、`在途`、`回刷`、`细粒度口径` 等研发/运维黑话并提供直白业务平替对照；清理审阅提示词自身的诱导术语（默认 `维度` 候选由 `契约` 改为 `规则`）；规范源码锚点统一置于「现状」末尾附注而非插入中文主句中，并在 `verify` 第 3 层质检中显式纳入去黑话与源码锚点排版检查。

## [0.7.3] - 2026-12-05

### Changed

- 网页「账号」页生成个人访问令牌（PAT）后直接展示当前站点远程 `/mcp` 地址、一键复制令牌与多客户端即用配置片段（自动按项目目录派生服务名避免多项目重名冲突），并在令牌区块说明中直接呈现 `/mcp` 端点地址。
- 本地 `spec-clarify mcp --write` 在未传 `--user` 且数据库中恰好存在 1 个启用中的可评论账号时自动绑定该账号以解锁 `add_comment`（多账号场景仍需显式 `--user <用户名>`）；`mcp --print-config` 同步支持携带 `--user`。
- 移除已废弃的 `spec-clarify serve --mcp-write` / `SPEC_CLARIFY_MCP_WRITE` 命令行参数与文档残留。

### Fixed

- 修复 `spec-clarify serve` 启动横幅在 PAT 鉴权模式下误显示 `已启用 /mcp（只读）` 的问题，改为准确展示 `已启用 /mcp（按 PAT 权限）`。

## [0.7.2] - 2026-12-04

### Changed

- 建立视觉风格规范 `DESIGN.md` 并统一全站视觉细节：次级常驻选中态（分组条选中项、筛选/排序激活态、顶栏账号当前页与窄屏跳转按钮）退让为框线反衬以突出主提交按钮权重；统一全站可点击控件与输入控件的 `:focus-visible` 焦点环；强化深色模式浮层与弹框边框层级，并收敛浮层/弹框圆角至 `5px` 与全局 `strong` 字重至 `600`。

### Fixed

- 修复 `viewer` 只读账号下原文对照 `.excerpt__line` 缺少行内添加按钮导致四列网格错位与评论计数条拉伸的问题。
- 修复深色模式「需复核」快照 Diff 文本继承弱化色导致对比度不足（< WCAG AA 4.5:1）的问题。
- 修复 409 并发冲突对比卡在桌面窄决策栏中按钮折行、打印态漏隐藏操作按钮及原文对照空行距异常、Alert 内按钮误带下划线、文档侧栏选中条圆角裁切、管理后台表格操作列左缩进偏差、右栏编辑器提示孤字折行与 `/account` 表单主按钮高度不一的问题。

## [0.7.1] - 2026-12-04

### Changed

- 源文档与审核文档默认标题改为取去扩展名的文件名（如 `docs/prd/入职管理.md` 显示为 `入职管理`，审核文档显式配置 `reviews[].title` 时仍优先取配置值）；新增配置项 `documentTitle`（可选 `"filename"` / `"heading"`，默认 `"filename"`），支持按需切回提取首个 `#` 一级标题。

## [0.7.0] - 2026-12-04

### Added

- 新增 `viewer`（只读）角色、站内管理后台与个人账号自助能力（数据库迁移升级至 `v6`：`v4` 扩展 `users` 角色与 `last_login_at` 及 `sessions` 设备元数据、`v5` 新增 `api_tokens`、`v6` 新增只追加 `item_assignments`）：
  - `viewer` 在服务端与前端强制只读（澄清、评论、撤回、落地、认领均返回 `403`）；
  - 新增仅 `admin` 可见的站内管理后台（`/admin/users` 与 `/admin/tokens`），支持创建成员（一次性强密码展示）、修改姓名/角色、重置密码、启停账号（禁止降级或停用最后一名活跃管理员）及全局 PAT 审计吊销；
  - `/account` 新增自助修改显示名称、活跃会话列表与单设备/注销其他设备下线，以及个人访问令牌（PAT）创建与吊销；已登录访问 `/login` 自动 `303` 重定向，零账号时显示初始化引导。
- 升级远程 `/mcp` 鉴权模型并全面扩展 MCP 工具集：
  - 新增绑定账号的个人访问令牌（PAT，`sc_pat_...`）与 CLI `spec-clarify token create / list / revoke`（及 `mcp --user <用户名>`），支持 `read` / `comment` / `resolve` 权限并与账号角色取交集，写入审计身份自动锁定为所属账号；旧版静态 `--mcp-token` 收敛为只读兼容模式；
  - 新增 `get_items`（单次批量读取最多 50 条）、`get_project_info`、`search_documents`、`list_assets`、`get_asset`（<= 1 MiB 图片自动附带 MCP `image` 内容块）、`list_activity`、`add_comment`（支持行内锚点与单层回复），为 `resolve_items` 增加 `atomic: true` 单事务原子执行，为 `get_document` / `diff_document` 增加 `maxBytes` 截断保护，并统一结构化错误 JSON（`{ code, message, retryable }`）。
- 新增多人协同认领/指派、静默动态轮询与 409 并排冲突合并：
  - 支持在条目详情页「认领 / 释放 / 指派」负责人（`POST /items/:id/assign`，只追加留痕），工作台与 MCP `list_items` 支持按 `assignee`（`mine` / `unassigned` / 用户名）筛选；
  - 新增轻量 `GET /api/version` 与页面可见态 30 秒静默轮询，远端有新动态时展示可关闭顶部提示条且不干扰本地草稿；
  - 澄清提交遇 HTTP `409` 冲突时并排展示「最新结论」与「你的草稿」，支持一键「追加到草稿 / 覆盖草稿」并自动更新最新基准版本。
- 统一 Web、MCP 与导出筛选搜索口径（新增 `src/query-filter.ts`）：支持空格分隔多关键词 AND 检索并覆盖条目字段、澄清正文、未撤回评论与作者名；工作台左侧筛选区重构为单行搜索槽（带 `/` 快捷键徽标）+ 筛选弹层按钮（收纳严重度 / 落地状态 / 负责人并显示激活角标）+ 排序图标按钮（支持默认 / 严重度优先 / 最近活动 / 评论最多 / 文档原序），激活条件在下方以可一键移除的标签芯片展示；同步新增多分组快速筛选框、「批量落地」多选提交（`POST /items/batch-resolve`，逐条乐观并发校验并分项回执）、按当前筛选条件导出（`/export.md?...`）以及全局「最近动态」时间线页（`/activity`，支持按类型、角色与成员筛选）；工作台搜索、筛选、状态 Tab、分组栏与分页全链路接入 Ajax 局部无闪更新，搜索框支持 250ms 防抖实时筛选（兼容中文输入法合成期不打断）且保持控件焦点稳定。
- 升级表单编辑器与交互体验：新增服务端只读预览接口 `POST /items/:id/preview`（零客户端 Markdown 依赖、严格维持 CSP `script-src 'self'`）与「编辑 / 预览」切换标签及引用越界/断链提醒、「插入引用」快捷按钮；草稿同步留存回复目标并在左栏队列显示「草稿」徽标、补齐 `beforeunload` 离开提醒与非 Ajax 失败保留草稿；「提交并继续」在队列末尾自动回绕至队列开头；回执改按随机短 token 键入有界 Map（消除同账号多标签互盖并自动清理地址栏 `?receipt=`）；评论撤回改用站内 `<ui-dialog>` 确认框；补充 `R` 直达评论框、`J`/`K` 到边界自动翻页、Ajax 切换焦点管理与 `aria-live` 播报、窄屏顶栏收纳菜单与列表滚动位置恢复；图片查看器默认衬底跟随深浅主题并记忆切换，修复触屏双指缩放抬起一指后无缝续接单指平移。
- 全面升级多版本修订集（`revisions`）与文档阅读/Diff 视图：
  - `spec-clarify.config.json` 的 `revisions[]` 新增可选 `baseDir`（支持平行目录结构如 `docs/v0` 与 `docs/v1`）与 `removed`（声明移除/废止的基线文档，在 `/docs`、`/docs/view` 与 MCP 中完整支持）；
  - 支持修订文档相对路径本地资源回退至基线对应目录解析，以及审核/正文中稀疏继承修订路径（如 `v2/未改动.md:10`）自动解析到有效版本；
  - `/docs` 新增关键词搜索与按修订版筛选变更文档；`/docs/view` 支持任意跨版本对比（`?base=<baseline|revId>`）、变更块上下跳转、一键展开/折叠全部与点击 Diff 行号直达对应正文行，并在源文档渲染正文旁内联标注关联审核条目徽标。
- 新增基于 SQLite `PRAGMA user_version` 的版本化事务迁移框架（`src/store/migrations.ts`，当前 schema `v6`）：旧版 `v0.6.1`（`user_version = 0`）数据库启动时自动无损升级，并拒绝以旧版代码打开更新 schema 版本的数据库；新增只追加表 `entry_item_snapshots`、`entry_anchors`、`discussion_acks` 与 `item_assignments`（均带 `UPDATE`/`DELETE` 拦截触发器）及 `api_tokens` 令牌表。
- 「需复核（`stale`）」条目支持行内快照 Diff 对照与一键复核：提交澄清时自动保存条目文本快照，当条目变为「需复核」时详情页直接展示「条目内容变更对照（上次澄清时 vs 当前版本）」统一 Diff，并为产品/管理员提供「核对无实质变更 · 维持原结论」按钮（经乐观并发校验只追加新确认记录；无历史快照的旧记录优雅降级）。
- 升级「待回复（`awaitingReply`）」语义与行内讨论防漂移能力：
  - 仅非澄清角色（如 `engineer`）的评论触发「待回复」，产品与管理员的补充评论不再误触发；新增「标记已答复（结论不变）」（`POST /items/:id/discussion-acks`，只追加留痕并同步写入导出 Markdown 与 MCP `get_item`）；
  - 行内评论持久化行文本与上下文锚点，源文档行号偏移时自动重定位并展示 `原 :旧 → 现 :新` 标记，原文改写/删除无法匹配时退回底部时间线并展示「原锚定行已变动」提示；
  - 行内讨论中的「回复」就地打开当前行内评论框（保持同锚点与 `replyTo` 引用条），并补齐行内草稿恢复提示条与切换未提交内容确认。
- `spec-clarify check` 新增确定性静态质检引擎（同步导出纯逻辑库 API `checkWorkspace`），支持 `--strict`（有警告即返回非零退出码）与 `--json`（机器可读诊断），自动检测行号越界、孤立裸 `:行号`、无效 `- 文档：`、断链文档、反引号包裹行号、未知严重度、无效 `- 相关：`、重复内建元数据、空行断裂元数据、疑似误写条目标题、超 40 行截断窗口与未声明本地附件。
- 新增 `spec-clarify backup <目标文件> [--json]`（基于 SQLite `VACUUM INTO` 的 WAL 安全在线热备，零外部 `sqlite3` CLI 依赖）。
- 全面增强 CLI 自动化能力：`check`、`init`、`backup`、`ack`/`reopen`、`skill`、`user` 全线支持 `--json` 输出；`init` 补齐 `--gitignore`/`--no-gitignore`、`--database`、`--assets`、`--severities`、`--admin-username`/`--admin-name`、`--password-stdin`、失败原子回滚、交互向导 `Ctrl+B` 返回上一步与重名预检；`user` 新增 `rename`、`import <json|csv>` 与 `--password-stdin`；`ack`/`reopen` 支持 `ITEM:ID` 与 `--input <json|->` 批量并发保护；`export` 支持按 `--status`/`--group`/`--applied`/`--severity`/`--q` 筛选导出；`mcp --print-config` 新增 `--http`、`--token` 与 `--format <standard|vscode|codex|antigravity>`。
- `serve` 新增 `--origin`（`SPEC_CLARIFY_ORIGIN`）与 `--trust-proxy`（`SPEC_CLARIFY_TRUST_PROXY=1`），支持 HTTPS 反向代理场景下的 CSRF Origin 校验与按客户端 IP 限流；新增免登录 `GET /healthz` 健康检查端点与 5 秒优雅停机超时兜底。
- `/docs/asset` 升级为流式传输并支持 HTTP `Range`（`206 Partial Content` / `416 Range Not Satisfiable`），支持大文件低内存读取与音视频进度拖动。

### Changed

- 支持在文档阅读页（含默认 `trustDocumentHtml: false`）、审核/澄清/评论正文及「原文对照」中安全渲染白名单内联 HTML 排版标记（如语雀/飞书导出的 `<font style="color:...">`、`<span style="...">`、`<u>`、`<br>`、`<sub>`、`<sup>`、`<mark>` 等，零新增依赖）：自动剥离提取 `#` 文档标题与 TOC 中的内联 HTML 标记，忽略默认纯黑字色与纯白底色并借助 `light-dark()` 兼容深色主题，同时继续严格转义其余原始 HTML、危险属性与代码块内容。
- 加固认证与安全边界：登录限流升级为有界滑动窗口（IP + 用户名双维防单用户名锁定 DoS，返回 `429` 与 `Retry-After` 及实际剩余分钟数）；修改密码与 `/mcp` 鉴权均增加失败限流，`/mcp` 增加 1 MiB 请求体上限与 `OPTIONS` 处理；显式 `assets` 通配符自动排除隐藏文件（`.git`、`.env` 等）与 `node_modules`；为高危 Web 操作按钮补齐 `data-agent-confirm` 以激活 WebMCP 确认守卫。
- 优化工作区与渲染性能：基于纳秒级文件与目录 `stat` 签名缓存工作区并合并并发请求、修订 `diffStats` 惰性计算、Myers Diff 空间优化与大改退化保护、资产正则与关联条目索引缓存。
- 导出 Markdown 汇总表新增「已落地」列与多分组「合计」行，单条记录将澄清/评论与落地回执按时间线交错排序，「已从审核文档移除的条目」补齐落地回执历史；只读命令（`export`、`user list`、只读 `mcp`）在无数据库文件时不再静默创建空 `.db` 文件，`export -o` 自动创建父目录。

### Fixed

- 修复 Ajax 表单提交遇 403/500/503 错误时误跳 GET POST 路径导致假 404 的问题，增加导航与提交互斥中止及断网就地提示。
- 修复行内评论提交后锚点错位（现定位至 `#inline-entry-<id>`）、首条澄清提交重定向（现定位至 `#current-clarification`）、跨 50 条分页上下条跳转左栏脱节、草稿按用户 ID 隔离且登出清空、409 冲突完整渲染不截断 Markdown 语法、打印样式漏隐藏操作按钮、TOC 底部短章节不高亮、移动端抽屉图片画廊范围与非法 URL Hash 抛 `URIError` 等问题。
- 修复修订版文档页关联审核条目将基线行号错拼至修订 URL 的问题；修复 `linkRefs` 句尾分号漏重置上下文、未闭合代码块围栏、`prd-review` 围栏与模块失配串模块、表格反引号内 `|` 列错位、非图片 `![]()` 破图以及 MCP `removedItemIds` 漏报全撤回移除条目的问题。

## [0.6.1] - 2026-12-04

### Added

- 支持评论撤回（基于只追加 `entry_retractions` 表，零迁移兼容既有库）：评论后无更新澄清或有效评论时，作者本人与管理员可撤回；之后已有新记录时仅管理员可强制撤回（仅撤回本条评论，不影响后续澄清与评论）；撤回后自动重算「待回复」状态，详情页「处理记录」与导出 Markdown 均保留一行撤回记录（隐藏原正文、行内线程中移除），MCP `get_item` / `list_items` 自动排除已撤回评论。
- 支持单层回复指向（基于只追加 `entry_replies` 表）与澄清/评论关系联动：记录显示 `#编号` 并提供「回复」「回复并澄清」「追问」入口，正文上方展示可点击定位的引用条（目标已撤回时自动降级提示）；右侧「当前澄清」卡片在有新追问时显示计数与跳转链接，时间线清晰区分当前澄清后的「待回复」追问与澄清前历史讨论；导出 Markdown 与 MCP `get_item` 同步附带回复指向信息。

### Changed

- 精修与重构内置 `spec-clarify` Skill（覆盖 `SKILL.md` 及全部 6 份参考手册）：确立 `SKILL.md` + `format.md` 单一真相源并将 `apply` / `ack` / `reopen` 与 `format.md` 解耦，整体精简体积约 17%；补充规范条目正反示例、汇报模板骨架、大文档分段读取策略、反过度审计防洪阀（同根因合并与不报清单）与 `verify --fix` 分级修复边界；闭环只读文档/修订 Diff 查询，并补齐反引号附件 `assets` 兜底盲区、含空格/括号 `.md` 路径约束、只读 MCP 无法核实模式时的保守兜底、`init --documents` 多值传参及可读性与受众表达规范。

## [0.6.0] - 2026-12-02

### Added

- 新增站内窗口图片查看器（Lightbox）：点击源文档、审核意见、澄清/评论正文及「项目文档」资源列表中的图片（含开启 `allowExternalImages` 后的独立外链图）时，直接在当前窗口内通过 `@ui-sdk/web` 对话框打开查看器，支持滚轮/按钮/双指缩放、1:1 原始尺寸切换、拖拽平移、深浅棋盘衬底切换、同上下文多图去重翻页（`←`/`→`）、新标签页打开与下载，并保留 `Ctrl`/`⌘` 点击、中键及无 JS 环境的新标签页退化路径；同时为 `/docs/asset` 增加弱 `ETag` / `304 Not Modified` 协商缓存。
- 新增文档引用本地附件的运行时自动兜底与配置提醒：即使暂未配置 `assets`，站点也会安全自动加载已加载文档（含修订版与审核条目）中通过标准 Markdown 显式引用的项目内图片与常见附件（经项目边界、`realpath` 防符号链接逃逸与隐藏文件/`node_modules`/非附件类型过滤，仍走 `/docs/asset` 鉴权）；`spec-clarify check` 会对仅靠兜底加载的引用资源输出警告及建议 `assets` glob，`spec-clarify init` 会按 `documents` 的具体非根目录前缀自动推导默认 `assets`。

### Changed

- 强化内置 `spec-clarify` Skill（`audit`、`revise`、`verify`、`format`）的本地资源处理约束：审阅时强制扫描目标文档目录及子目录附件（如 `图片和附件/`）与正文引用并主动追加配置 `assets`，交付前须消除 `check` 的未声明资源提醒。
- 优化待澄清项正文与元数据字段显示样式：移除审核正文二次限宽以对齐整列右边界，修复字段卡片（`.fields dd`）行内 Markdown 提前折行与间距异常，将审核意见与当前澄清正文提升至 `15px` 阅读字号并优化段距与引导列表耦合，拉开可点击行号引用胶囊与行内代码的视觉层级，并为审核/澄清正文内的 Markdown 表格补齐横向滚动容器。
- 强化内置 `spec-clarify` Skill 的独立审阅、有代码必溯源与辅助参考一手证据核验约束（覆盖 `audit`、`revise`、`verify`、`apply`、`status/list/show` 与 `format`，并统一替换“现网 / 爆炸半径 / 脑裂 / 重签”等晦涩用词）：将输入明确区分为 Target 需求原文、项目代码库（有代码必溯源）与辅助参考（其他 AI 审核文件、未定稿实施计划、旧文档等），要求先独立通读一手文档与真实源码，再对辅助参考逐条核验真伪与准入标准、禁止直接采信或将计划隐性假设当作已确认答案跳过记录；同步补齐 `revise` 无真实 Diff 拦截、`verify` 逐条源码核验、`apply` 仅以真实 `latestClarification` 为准且改代码前核实真实源码、`query` 禁止误读历史导出快照及 `format` 外部审核报告格式迁移确认边界。

### Fixed

- 兼容本地图片与附件路径中的 Windows 反斜杠（`\` 及 `%5C`）与 `?query` 查询串（同时保留 `#fragment` 锚点），并解析审核条目 `- 文档：` 简写文件名对应的相对资源目录。

## [0.5.0] - 2026-12-01

### Added

- 新增 `spec-clarify init` 初始化命令（交互终端下逐步引导配置、示例审核文档、`.gitignore` 数据库忽略规则、内置 Skill 安装与首个管理员账号创建，中途取消不落盘；传 `-y`/`--yes` 或非交互环境按默认值与参数执行，不覆盖已有配置并自动探测本地 `$schema`）、`-v` / `--version` 版本参数及 `spec-clarify skill check` 已安装 Skill 一致性校验命令。
- 内置 Agent Skill 新增 `spec-clarify mcp` 子命令与 `references/mcp.md` 参考手册，由 AI 助手按当前代理/IDE 工具原生路径与格式自动安全合并本地 stdio 或远程 `/mcp` 配置。
- 配置文件支持可选 `$schema` 字段，构建期自动产出 Draft 2020-12 JSON Schema（`dist/config.schema.json` 及 `spec-clarify/config.schema.json` 导出），供编辑器补全与校验。
- 扩展公共库 API：`spec-clarify` 入口新增 `buildConfigJsonSchema`、`buildReview`、`itemState`、`renderExport`、`formatTime` 等轻量纯逻辑导出；新增 `spec-clarify/server` 子路径导出（`createApp`、`openDatabase`、`EntryStore`、`UserStore` 及密码/角色工具）。
- `spec-clarify mcp --print-config` 新增 `--absolute` 选项，可输出 Node 与脚本绝对路径配置以适配全局/桌面 MCP 客户端。

### Changed

- 引入 Ink 重构命令行工具（`src/cli/`），全面升级终端视觉布局、中文文案与交互体验：
  - 交互终端下 `spec-clarify init` 升级为多步骤 Ink 交互向导（支持中文输入编辑、步骤进度回显、路径实时校验及 `Esc`/`Ctrl+C` 零写入取消）；
  - 为全部子命令新增按命令查询帮助（`spec-clarify <命令> --help` 与 `spec-clarify help <命令>`）、命令拼写纠错建议及中文参数报错，并优化 `check`、`serve`（自动展示本机与局域网访问地址）、`user`、`ack`/`reopen`、`skill` 与 `export -o` 的结构化排版；
  - 保持 `--version`、`skill path`、`mcp`（含 `--print-config`）与 `export` 标准输出等机器可读/协议路径零 Ink 加载与纯净输出，尊重 `NO_COLOR` 及非 TTY 自动去色，`spec-clarify` 与 `spec-clarify/server` 库入口保持零 Ink/React 依赖。
- 将 `@ui-sdk/core` 与 `@ui-sdk/web` 移出运行时 `dependencies` 并在构建期产出 `dist/ui-sdk.css`，消除消费端多余依赖与预发布版本浮动风险。
- `spec-clarify mcp --print-config` 默认输出改为 `npx --no-install -- spec-clarify mcp`，避免未发布到 npm 时误触发远端查询。
- `spec-clarify skill install` 升级覆盖时自动清理目标目录中不再属于内置 Skill 的过期或多余文件（并拦截误指项目根目录的 `--target`），检测到同级旧目录 `spec-clarify-review` 时输出清理提示。
- MCP `list_items` 支持按短分组名（`label`）匹配多审核文档或 `prd-review` 分组，并在响应中附带 `removedItemIds`（已从审核文档移除但在数据库保留记录的编号）以防止新条目撞号。
- 全面加固内置 `spec-clarify` Skill 各子命令契约、MCP 服务提示词与安全门禁：将 `ack`/`reopen`/`export` 纳入三态数据库检查并要求核实本地 `stdio` MCP 配置以防止远程 `/mcp` 与本地旧库脑裂；补齐 `apply` 对 `awaitingReply` / `stale` / `open` / `applied` 的前置门禁及 `resolve_items` 逐项 `results[].ok` 冲突复核（同步更新 MCP `instructions` 与参数说明）；完善 `status`/`list` 在纯静态无库、本地 `export` 及落地筛选下的降级与排序规则；修正 `mcp` 跨客户端配置路径/令牌规则与子目录 `.gitignore` 提示，解除 `init` 初始 `EX1` 占位条目的保守锁定，并细化 `- 文档：` 元数据值、跨句行号上下文重置及默认适配器表格 `digest` 红线。

### Fixed

- 修复条目变为「需复核（`stale`）」后执行 CLI `ack`/`reopen`、MCP `resolve_items` 或提交站点回执表单仍会写入 `resolutions` 并误报成功（实际 `applied` 仍为 `false`）的问题：统一校验最新澄清的 `itemDigest`，不一致时拒绝写入并提示需先重新确认澄清。

## [0.4.0] - 2026-12-01

### Changed

- 将内置 Agent Skill 从 `spec-clarify-review` 更名为 `spec-clarify`，并拆分为子命令路由入口（`skills/spec-clarify/SKILL.md`）与按需加载的参考文档（`references/format.md` 格式与 MCP 契约、`references/audit.md` 多类型需求自适应审核与升版增量复审、`references/verify.md` 澄清文档三层质检、`references/query.md` 状态/列表/详情查询、`references/apply.md` 已澄清结论回填与回执），支持在 AI 助手中以 `spec-clarify audit / revise / verify / status / list / show / apply / help` 执行完整澄清工作流（含错误用法拦截、CLI 命令识别、防静默建库与保守修改安全边界）。
- 同步更新 `spec-clarify skill path` 与 `spec-clarify skill install` 指向 `skills/spec-clarify`（默认安装路径改为 `.agents/skills/spec-clarify`；已安装旧版 Skill 的项目升级后可手动移除旧的 `.agents/skills/spec-clarify-review` 目录）。

## [0.3.1] - 2026-12-01

### Changed

- 将顶栏导航、列表页标题、面包屑及文档内条目链接提示中的「澄清条目」统一调整为「待澄清项」（保留「未澄清 / 已澄清 / 提交澄清」状态与操作文案）。

## [0.3.0] - 2026-12-01

### Added

- 支持深色模式（跟随系统 / 浅色 / 深色）：基于 `@ui-sdk/core` `createColorScheme` + Cookie 持久化与 CSS `light-dark()` 语义色板实现零闪烁首屏渲染（保持 `script-src 'self'` 严格 CSP，无内联脚本）；在顶栏与登录页提供主题切换菜单，并在「账号」页新增「外观」分段切换控件。
- 新增全站打印样式（`@media print` 与 `@page`）：打印时自动切换为高对比白底黑字纸面色板（即使当前处于深色模式），隐藏顶栏、侧栏、筛选与编辑表单，解除列表/详情/文档页的视口滚动锁定，自动展开条目页折叠的「处理记录」，并取消宽表格与代码块截断以优化分页与 PDF 导出。

### Fixed

- 修复本地开发模式（`npm run dev`）下热重载 SSE 连接（`/__dev/events`）未在页面导航时主动关闭且多标签页各自建连，导致占满浏览器 HTTP/1.1 同源 6 连接上限后切换页面卡死的问题：在 `beforeunload` / `pagehide` 时立即释放连接（下载未卸载场景自动恢复，BFCache `pageshow` 重连），并通过 `navigator.locks` 与 `BroadcastChannel` 协调全源仅保持单条 SSE 连接（非安全上下文自动降级为按页面可见性启停）。
- 修复项目文档详情页（`/docs/view`）多项安全、渲染与交互问题：
  - 隔离源文档与审核文档渲染器，即使开启 `trustDocumentHtml` 审核文档也永不渲染原始 HTML；审核文档内的 `文件:行号`、裸文档路径、条目标题 ID/状态徽标与 `相关：` 条目 ID 均可直接点击跳转，源文档底部新增「关联审核条目」反向链接与行号定位。
  - 修复行号槽对齐偏移及引用块、宽松/嵌套列表与表格中的行号重复与错位，为宽表格增加横向滚动容器，补全 `.prose h1`–`h4` 与分隔线排版样式，并解除高亮 `#hl` 与目录 `#sec-<line>` 锚点冲突。
  - 修复右侧「本页目录」层级缩进（去除单 `h1` 冗余并按相对深度缩进）、新增滚动位置高亮（scrollspy）及中/小屏目录抽屉；对齐顶栏与正文水平轴线并补充文档类型、路径、行数与进度统计，降低左侧边栏选中态视觉权重并补齐「文件资源」入口，仅在条目工作台展示 `?` 快捷键弹窗，收窄移动端行号槽宽度。

## [0.2.3] - 2026-11-30

### Changed

- 优化审核意见与澄清正文阅读排版：正文字号调整为 `14px / 1.85` 行高、柔和深炭灰墨色与 `660px` 黄金行宽（保留表格/图片/代码块宽幅），为「审核意见」元数据区增加轻卡片区隔；将正文行号引用 `a.ref` 改为轻量化行内微标，对指向当前条目默认文档（或单源文档项目）的基线引用紧凑显示为 `:行号` / `图@:行号`（悬浮提示与「审核意见」抬头展示完整文档），并修复源文档与审核文档同标题时的冗余文件名复读；同步在 `SKILL.md` 中补充正文分段与分条陈述规范。
- 将审校列表页的分组筛选移至顶栏下方全宽横向分组胶囊条（`#group-rail`），解除 `128px` 名称截断与 `76px` 固定限高，支持多审核文档分区展示与客户端 Ajax 计数同步；移动端列表页改为单行横向滑动胶囊条并自动滚入当前选中项，详情页自动隐藏以保留阅读空间；同步调整左栏宽度与状态栏间距以消除右侧截断，并在内置 Skill（`skills/spec-clarify-review/SKILL.md`）中明确 `##` 分组标题言简意赅（建议 2–6 字）约定。
- 精简并统一全站界面、导出报告、CLI 与 MCP 中文文案：统一顶栏导航「澄清条目 / 项目文档」、个人页「账号」、「待处理 / 选填 / 需复核」与 `reopened` 动作「取消已落地」（跨 Web、导出、CLI 与 MCP），将严重度默认选项改为「全部严重度」、连续处理主按钮改为「提交并继续 / 更新并继续」，移除页面冗余副标题、重复按钮与双重 tooltip，统一单句提示标点，并补齐表单隐藏域与密码超长校验的中文报错及 503 故障页中英分行提示。

## [0.2.2] - 2026-11-30

### Changed

- 优化内置审核文档编写约定 Skill（`skills/spec-clarify-review/SKILL.md`）：补齐 MCP 读取澄清结论、对比修订差异、回填文档并标记已落地的触发描述；明确 `##` 分组简短命名与不缩进 `- ` 元数据语法边界；提醒行号引用不要用反引号包裹以驱动「原文对照」与行内评论；补充 `list_items` / `get_item` 分步读取及行内评论正文 `> 定位：<路径>:<行号>` 前缀约定。

### Fixed

- 修复 MCP 服务 `serverInfo.version` 硬编码为 `0.1.8` 的问题，改为动态读取当前包 `package.json` 版本号（兼容源码与 `dist/` 打包产物）。

## [0.2.1] - 2026-11-30

### Changed

- 以 **Architectural Monochrome（极简黑白瑞士网格）+ Master-Detail 分屏审校台** 全面重构站点视觉、布局与交互体验：
  - **极简黑白瑞士网格视觉体系**：95% 纯黑白与中性灰阶（`#0a0a0a` / `#ffffff` / `#fafafa` / `#e6e6e6`），实心纯黑主按钮，零彩色圆角胶囊与阴影卡片；仅保留克制的 6px 语义信号点（朱红阻塞/需复核、琥珀未澄清、森绿已澄清、纯黑待回复），配合 `1.75rem` 标题与 `15px / 1.75` 中文阅读排版、1px 细线网格、无箭头悬浮极细滚动条与黑白下划线引用链接。
  - **Master-Detail 三栏独立滚动审校台**：桌面宽屏（`≥1280px`）采用 `48px` 极简顶部轨道 + 全视口三轨独立滚动（左侧 `344px` 3 行精简筛选队列 `#master-queue` + 中栏纯白「标题 / 审核意见 / 原文对照 / 整体评论与历史」上下文与讨论区 + 右栏 `360–440px` 专属「当前澄清与提交/更新澄清」定稿区），实现左看问题与追问、右侧专注定稿且零外层双滚动条；中等桌面（`961–1279px`）自动合并中右栏为单栏阅读流，窄屏（`≤960px`）切换为列表/详情单栏与「← 队列」返回栏。文档索引页与账户页改为瑞士网格通栏水平行，文档阅读页新增多标题右侧吸顶目录（TOC）并修复列表项行号去重与高亮。
  - **无刷新渐进增强交互与原文行内评论**：点击队列条目、上下翻页或提交澄清/评论/落地回执时，在服务端渲染（SSR）与可收藏 URL 基础上以 `fetch` + `DOMParser` 原地局部刷新 `#detail-stage`、`#master-queue`（保持滚动位置）与顶栏进度条并同步浏览器历史记录（支持 `popstate` 与无 JS 降级）；「原文对照」支持 GitHub PR 风格行内评论（悬停行首 `+` 直接在对应行下展开输入并挂载高亮讨论线程，行内评论项支持清晰悬停高亮，已行内展示的评论不再在底部「处理记录」重复出现，底部「添加整体评论 / 追问」默认展开，零数据库表结构变更，兼容导出与失锚回退）；同时提供客户端原地「载入上一版正文」与撤销、`sessionStorage` 草稿自动保存/恢复/清除、实时字数统计、防重复提交、可关闭回执提示、平台自适应 `⌘↵`/`Ctrl↵` 标识与 `J`/`K` 键盘行导航。
- 为本地开发脚本 `npm run dev`（`scripts/dev.mjs`）增加完整热重载：自动监听服务端源码、客户端 `src/web/client.ts` 增量打包与项目配置文件，快速重启并通过仅开发态启用的鉴权 SSE 端点（`/__dev/events`）自动刷新浏览器页面。

## [0.2.0] - 2026-11-30

### Added

- 新增项目文件资源配置 `assets`（glob 白名单）与受登录鉴权的 `/docs/asset` 路由：支持在源文档、审核意见与澄清/评论中直接加载本地图片（含标准 Markdown 图片语法及自动识别的反引号/纯文本图片路径预览），支持 PDF、图片、纯文本等浏览器原生可打开资源的新标签页「打开」（SVG 强制 `sandbox` CSP）与其他文件的「下载」，并在「项目文档」页展示「文件资源」列表与 `spec-clarify check` 资源计数。

### Changed

- 使用 `@ui-sdk/core` 与 `@ui-sdk/web`（Web Components + `web.css`，本地自托管打包至 `/assets/ui.<hash>.js`，CSP 为 `script-src 'self'`）全面重构站点视觉风格与交互体验，移除 `@heroui/styles`：
  - 建立高对比纸石与墨水视觉体系（WCAG AA/AAA 对比度），统一状态/严重度语义标签、分段式版本切换条与源文档行号槽高亮。
  - 提升批量澄清效率：列表页严重度 `<ui-select>` 支持点选即时筛选、搜索框支持一键清空与 `/` 聚焦及 `j`/`k` 行导航；详情页澄清与评论输入框支持自动增高与 `⌘/Ctrl+Enter` 直接提交（优先「提交并下一条」），操作按钮改为并排布局，并新增顶栏 `?` 快捷键说明弹窗。
  - 全面优化移动端体验（`≤640px`）：顶栏压缩为紧凑双行，分组与文档切换升级为 `<ui-drawer>` 抽屉，条目列表改为全宽卡片行彻底解决窄屏标题截断问题。
  - 文档索引页拆分为「源文档」与「审核文档」分组，并统一「文件资源」卡片预览高度；登录与账户页密码框支持显隐切换；接入 `@ui-sdk/web/agent`（WebMCP）并保证全站交互控件具备完整可访问名称。

## [0.1.9] - 2026-11-13

### Added

- 新增只读 MCP 服务（`spec-clarify mcp` 本地 stdio 模式与 `serve --mcp-token` / `SPEC_CLARIFY_MCP_TOKEN` 远程 Streamable HTTP `/mcp` 端点），支持 `list_items`、`get_item`、`list_documents`、`get_document` 与 `diff_document`，供 AI 助手按条件读取澄清结论、源文档版本与纯文本 Unified Diff；提供 `spec-clarify mcp --print-config` 输出 `.mcp.json` 配置片段。
- 新增只追加的澄清“已落地”回执（`resolutions` 表与 `applied` 状态推导）：支持通过站点条目页“标记已落地 / 取消已落地”、CLI `spec-clarify ack` / `reopen` 以及可选开启的 MCP `resolve_items`（`mcp --write` / `serve --mcp-write` / `SPEC_CLARIFY_MCP_WRITE=1`）记录并校验 `clarificationId`；MCP `list_items` 新增 `applied` 与 `afterClarificationId` 过滤参数，并在产品更新澄清或条目变为“需复核”时自动失效，支持多批澄清增量处理。导出 Markdown 与站点列表/详情同步展示“已落地”状态与回执历史。
- 将 `skills/` 纳入分发包并新增 `spec-clarify skill path` / `spec-clarify skill install [--target <目录>]`，方便第三方项目在装包后直接同步或更新内置审核文档 Skill。

## [0.1.8] - 2026-11-13

### Changed

- 列表页统一“待处理”术语并强化主视图（待处理 / 全部）与状态分布视觉层级，固定右上角进度条位置，切换至“全部”不再弹出“清除筛选”；分组导航与全局进度条区分“已澄清且无待回复”（绿）与“已澄清但待回复”（蓝），避免满格绿条与待办角标冲突。
- 详情页在“待回复”状态下自动展开“更新澄清”表单，将“评论 / 追问”改为常驻表单避免移动端锚点跳转到闭合折叠条；历史记录始终对当前生效澄清正文去重；替换圆角卡片的左边框语义条，统一为全周语义细边框；精简登录页重复站点标题及短文档的冗余高亮跳转链接。
- 全面规范化全站、导出报告与命令行中文文案：消除口语化第二人称与简称（如“待 N”调整为“待办 N”、“退出”调整为“退出登录”、“增量 Diff”统一为“变更对比”等），区分 409 版本冲突与 422 表单校验提示，统一「」引用规范与术语口径。

### Fixed

- 为正文、字段、提示与文档内的行内引用链接恢复持久下划线，修复 WCAG 1.4.1 仅靠颜色区分链接的无障碍问题。
- 放大移动端（`≤640px`）顶栏按钮、导航与翻页/锚点跳转按钮的触控热区至 40–44px，增大退出按钮间距；为详情页输入框增加 `accesskey="c"` 与键盘跳过链接，并在按钮与提示中标注快捷键。

## [0.1.7] - 2026-11-13

### Added

- 列表页新增服务器端分页（`?page=`，默认每页 50 条，筛选参数自动透传、变更筛选时归回第 1 页）与吸顶表头；为搜索框（`q`）、上/下一条及翻页（`p` / `n`）、“提交并下一条”（`s`）增加原生 `accesskey` 快捷键支持。
- 条目详情页“更新澄清”支持一键 `?prefill=1#clarify` 载入上一版正文；409 并发冲突告警内直接展示对方最新澄清正文摘要；时间线与“当前澄清”元信息新增作者角色标签（产品 / 工程 / 管理员）。

### Changed

- 重建站点语义色板 Token（微冷石色背景、深靛蓝强调色、深化次要灰阶与状态/严重度语义色），并移除文档行号及页签计数的半透明降权，使按钮、链接、次要说明、徽章、Diff 行号与文档行号均达到 WCAG AA 对比度要求。
- 重构表面层级与去框套设计：顶栏与左侧导航采用二级中性表面区分，`.excerpt` 与 `.diff` 改为浅底色槽，`.conclusion` / `.is-stale` 改用左侧语义色带；统一 `.button--secondary` 轮廓样式与 `.filter-bar` 控件 `36px` 高度；启用 `.brand__mark` 标识并优化 `/login` 排版层次；将 `.diff-Hunk-expand` 规范化为 `.diff__fold`。
- 重塑页面字阶（`h1` 提升至 `24px`、`.section-title` 提升至 `16px`），将详情页 `.item-head` 标题置于元数据上方并移除与面包屑重复的分组名；统一 `原文对照` 与 `Diff` 的等宽字体、行号槽分隔线及行内间距；将 `.fields` 首列改为 `max-content` 并为 `.doc` 正文约束 `76ch` 阅读宽度。

### Fixed

- 补齐输入框与提示框（`input` / `textarea` / `alert`）在去阴影后的边框与语义底色，修复白底卡片内输入框和提示区域不可见的问题。
- 修复默认首页被误判为“已筛选”（常驻“清除筛选”、面包屑显示“（筛选结果）”）的问题，待处理队列清空后改为引导查看全部条目；筛选提交按钮文案调整为“筛选”。
- 调整条目详情页窄屏阅读顺序（审核意见与原文对照在前，操作表单在后），并在有评论、待回复或多次记录时默认展开“处理记录”。
- 改善列表页进度区域间距、移动端严重度标签与文档行号显示、编号列文本可选中性，以及修订切换标签横向滚动对齐。
- 精简列表页状态视图分组（区分“需我处理 / 全部”与状态分布）并补充口径说明，保持默认“待处理”模式下左侧分组栏展示已澄清进度条与待处理角标；固定渲染 `记录` 与 `最近更新` 列（空值显示 `—`）并统一表格整行焦点/悬停热区（保留 `编号` 列可直接拖选复制）；明确顶栏“导出记录”为导出全项目全部条目。
- 将详情页初次“提交澄清”改为常驻开放面板（去除折叠三角）、放宽写作侧栏与输入框高度、拉开“提交并下一条”与“提交澄清”主次区分并补充 Markdown / `文件:行号` 提示；仅有 1 条澄清且无评论时，“处理记录（1）”避免重复展示全文。
- 优化移动端（`390px`）首屏结构：列表与文档侧栏在窄屏收拢为默认折叠的原生 `<details>` 摘要栏、紧凑化顶栏避免“导出记录”单独占行、修订切换标签改为自动换行按钮组、详情页顶部增加直达表单与原文的锚点跳转按钮。

## [0.1.6] - 2026-11-13

### Added

- 支持配置源文档多版本修订集（`revisions`）：采用基线 + 稀疏覆盖目录组织，自动排除 `documents` 中的修订子目录并保持历史短文件名始终锚定基线文档。
- 文档列表聚合展示各修订版增删行数统计；文档阅读页新增纯服务端渲染的版本切换与增量 Diff 视图（默认对比上一修订版，保留双栏行号、行内修改高亮与 `<details>` 折叠）。
- 支持在审核意见、澄清与评论正文中引用无行号文档路径（如 `prd/v1/account.md`）及 `@/` 前缀路径；条目页“原文对照”支持一键查看对应修订版增量变动。

## [0.1.5] - 2026-11-07

### Changed

- 文档引用、来源与原文对照优先显示文档标题，标题重复时附带路径；链接仍定位到原文件和行号。

## [0.1.4] - 2026-11-07

### Changed

- 产品与管理员默认进入按严重度排序的待处理队列；连续提交澄清进入下一条时显示成功回执。
- 简化列表与条目页面的视觉层级，区分澄清与评论，改善引用、移动端导航和键盘焦点显示。

## [0.1.3] - 2026-11-07

### Fixed

- “原文对照”中超过 40 行的引用范围原先只显示前 40 行，后面被引用的行看不到；现在显示首尾各 20 行，中间省略处可直接跳到文档对应位置。
- 窄屏（约 360px 以下）上“原文对照”不再撑出页面宽度。

## [0.1.2] - 2026-11-07

### Added

- 条目页新增“原文对照”：审核意见引用的源文档行按文档并排显示，带行号与上下文、高亮被引用行，无需分别打开各个文档。
- 澄清表单新增“提交并下一条”：提交后直接进入当前筛选结果中的下一条，便于逐条批量澄清。

### Changed

- 浏览器支持时以 gzip 压缩传输页面与样式，条目较多时列表页的下载量大幅减少。

## [0.1.1] - 2026-11-07

### Fixed

- 经 HTTP 用 IP 或主机名访问站点（非 `localhost`、非 HTTPS）时登录及所有表单提交被拒绝：页面的 Referrer 策略由 `no-referrer` 改为 `same-origin`，浏览器提交表单时会带上真实 `Origin`，可以通过同源校验；跨站请求仍不发送 Referer。
- 跨站表单提交被 CSRF 校验拒绝时返回 403，而不是 500「服务器内部错误」。

## [0.1.0] - 2026-11-07

### Added

- 站点：按分组、状态（未澄清 / 已澄清 / 需复核 / 待回复）、严重度和关键词筛选条目；条目详情含原文行号跳转、相关条目与反向引用、澄清与评论记录。
- 审核文档格式：默认 `markdown` 格式与兼容中文 PRD 审核报告的 `prd-review` 适配器。
- 一个站点同时澄清多份审核文档（配置 `reviews` 列表），条目编号跨文档唯一，相关条目可跨文档引用。
- 账号与角色：产品、管理员可提交澄清，工程可评论追问；命令行管理账号，站内修改密码。
- 记录只追加，带并发保护与条目变更检测；审核文档无法解析时暂停查看与提交。
- `spec-clarify` 命令行：`serve`、`check`、`export`、`user`；`serve` 默认监听 `0.0.0.0:3100`。
- Agent Skill `skills/spec-clarify-review`：审核文档的编写约定。
