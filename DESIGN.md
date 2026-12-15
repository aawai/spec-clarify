# spec-clarify 视觉风格约束（DESIGN.md）

本文档的核心职责是**锁定 `spec-clarify` 的视觉风格不走偏**。所有 Web 界面、样式、组件、主题、响应式与打印变更均须遵循本约束；具体 Token 数值以 `src/web/styles/base.css` 为单一事实源，样式模块归属见 `AGENTS.md`。

> **核心原则**：现有实现不是设计正确性的证据。若新需求无法用现有语义表达，须先在本文档与 `base.css` 中定义新的系统级 Token 与边界，不得以“代码里已有类似写法”为由新增违规裸值；改动触及存量裸值时顺带收敛。

---

## 1. 风格定位

- **是什么**：**零色度建筑单色 × 瑞士发丝细线网格 × 开发者编辑工作台（Architectural Monochrome / Swiss Grid Editorial Workbench）**——以纯黑白灰阶、1px 通栏分割线、精密中文排版与高信噪比信号色服务高频、长时间的审核澄清决策。
- **不是什么**：不是带品牌主色的通用 SaaS 仪表盘、不是多层圆角卡片堆叠的后台模板、不是软萌大圆角消费级 App，也不是重装饰的营销页面。

---

## 2. 防走偏红线（Hard Don'ts）

以下行为会直接破坏系统风格，**一律禁止**：

1. **禁止品牌色与彩色化界面**：不得引入蓝/紫等品牌主按钮、彩色渐变、彩色图标组，或带冷暖色相的灰阶（所有中性灰 `oklch` 色度严格为 `C = 0`）。
2. **禁止 SaaS 卡片套娃与常规阴影**：常规列表行、设置区块、元信息、动态流不得套入圆角白卡片或叠加阴影；阴影仅用于浮层、弹框、行内评论线程、图片预览与分段滑块。
3. **禁止大圆角、药丸按钮与毛玻璃**：常规容器与控件圆角不得超过 `--ui-radius`（`3px`）；不得使用 `6px+` 大圆角、全药丸按钮（`999px` 仅限进度条轨道、圆形信号点与极小计数胶囊）或 `backdrop-filter` 毛玻璃。
4. **禁止彩色状态药丸泛滥**：高频出现的状态标签不得加彩色底色或彩色边框；全站仅第 0 级最高严重度允许彩色实心底。
5. **禁止黑块权重滥用**：同一视觉区块最多出现 1 个 `solid` 主操作按钮；不得将大面积面板、卡片或非交互容器做成实心 `--ink` 反色（紧凑的全局单选芯片、筛选/排序激活图标按钮与当前页码允许使用实心反色以保持单色可扫视性）。
6. **禁止装饰元素与过度字重**：不得添加装饰插画、大号 KPI 营销卡、无语义配图或 `700+` 重黑体大标题（`700` 仅限品牌 Mark）。
7. **禁止慢动效与弹跳动效**：不得引入 `> 200ms` 的粘滞过渡或回弹/弹簧曲线。
8. **禁止选中态布局抖动**：列表行、侧栏项与原文高亮行的左侧强调条必须使用 `box-shadow: inset`，不得用动态增减 `border-left` 导致文本横向偏移。

---

## 3. 核心视觉语法

### 3.1 色彩、双主题、对比度与信号色配额

- **原生双主题**：`<html data-color-scheme="system | light | dark">` 驱动 `color-scheme` 与 `light-dark()`（持久化于 Cookie `spec_clarify_theme`）。任何新语义色必须同时提供 Light / Dark 双态。
- **对比度铁律（WCAG AA）**：正文、标签与按钮文字对比度 `≥ 4.5:1`，大标题与关键 UI 边界 `≥ 3:1`。
- **单色层级（`C = 0`）**：
  - 文字：`--ink`（标题/激活/主按钮底）→ `--ink-body`（长正文）→ `--ink-2`（次级正文/默认控件）→ `--ink-3`（元信息/时间戳）→ `--ink-4`（极弱/零计数）；反色底次级字用 `--ink-inverse-muted`。
  - 表面：`--surface-0`（主阅读画布/顶栏）→ `--surface-1`（结构侧栏/分组条/决策栏，与 `--surface-0` 在浅/深双主题下保持可感知的主次空间明度差）→ `--surface-2`（Hover/搜索底/分段轨道）→ `--surface-3`（深一层反馈）；代码与评论专用 `--surface-code`、`--surface-comment`。
  - 线条：`--rule`（1px 结构分隔）→ `--rule-strong`（控件与引用芯片描边）→ `--rule-hover`（控件 Hover 描边）；链接下划线用 `--rule-link`，行号用 `--line-number`。
- **深色浮层边缘强化**：Dialog、Popover、Hover Card、Menu、Select、Tooltip 与行内评论线程在深色模式下不得与底层粘连，边框须通过语义浮层边框 Token（浅色 `--rule`，深色提升至 `--rule-strong`）保持清晰边界。
- **彩色严格限额（仅四类业务域）**：
  1. **状态信号**：`--dot-danger`（需复核/最高严重度/危险）、`--dot-open`（未澄清，**仅限信号点与边框，禁止直接作浅色底正文文字色**）、`--dot-ok`（已澄清/已落地）、`--dot-muted`（中性）。新增需兼顾底色与文字的语义色时，按 `*-bg` / `*-border` / `*-ink` 拆分，避免单色多用导致对比度失守。
  2. **告警与需复核横幅**：`--alert-danger-{bg,bar}`、`--alert-ok-{bg,bar}`（低饱和度底 + 左侧 `3px` 色条）。
  3. **原文引用高亮**：`--highlight*`（暖黄系，用于被引用源文档行）。
  4. **Unified Diff**：`--diff-add-*`（绿）与 `--diff-del-*`（红）。
- **内容色与图片衬底例外**：`src/render/inline-html.ts` 渲染的白名单 Markdown 作者格式色（`.md-fmt`）属于文档内容而非 UI Chrome；图片查看器使用 `--viewer-*` 浅/深棋盘格衬底保障透明图可见性。

### 3.2 容器语法与 Z-index 阶梯

- **默认平铺细线**：列表、队列（`.queue-item`）、文档索引（`.doc-row`）、动态流（`.activity-item`）、定义表（`.fields`）与双列设置行（`.settings-section`）统一以通栏 `1px solid var(--rule)` 分隔，不套外框。
- **受控围合卡片**：仅在**独立浮岛或权威块**场景使用四边 `1px` 边框——登录卡（`.login-card`）、权威结论卡（`.decision-card`）、告警横幅（`.alert`）、媒体缩略格（`.asset-tile--image`）、原文与 Diff 容器（`.excerpt`/`.diff`）、行内评论线程（`.inline-thread`）及弹层。
- **四类页面骨架**：Triage 视口锁定三栏工作台（桌面 `100dvh`，宽屏详情再分纯白阅读区 + 浅灰决策栏，条目页头采用编目眉标 `.item-head__meta` 置于 `<h1>` 之上并配细框 `.tag--id`，中栏阅读区块由 CSS 计数器自动标注 `01` / `02` / `03` 等宽索引序号）、文档阅读器（`.doc-shell`）、标准单页工作表（`.page-sheet` / `.page-sheet--narrow`）、无顶栏独立认证壳（`.login-shell`）。
- **Z-index 阶梯契约**（禁止随意书写 `999+`）：
  - `1–2`：局部组件内叠层（聚焦控件、Lightbox 翻页箭）。
  - `20`：粘性二级工具条（`.doc-topbar`、窄屏 `.detail-strip`）。
  - `30`：吸顶主顶栏（`.top-rail`）与无顶栏主题切换器（`.bare-theme`）。
  - `50` / `60`：`@ui-sdk/web` 浮层/弹框/抽屉（`50`）与 Toast（`60`）。
  - `100`：无障碍跳转链接（`.skip-link`）。

### 3.3 单色激活语法与权重分级

除语义信号色外，系统内的激活、选中与主操作严格分级，避免视觉权重撞车：

1. **最高权重 · 实心反色（`background: var(--ink); border-color: var(--ink); color: var(--surface-0)`）**：用于**核心主操作按钮**（`data-variant="solid"`，同区块最多 1 个）、**紧凑激活控件与单选芯片**（分组条选中项、已激活筛选/排序图标按钮、当前页码）、**瞬时强悬停反馈**（`a.ref` / `a.tag--id` Hover）与**微徽标**（澄清事件标、行内评论计数胶囊）。
2. **次级激活 · 轻底色或表单框线**：顶栏工具入口激活态（`.rail-account[aria-current="page"]`）采用 `background: var(--surface-2); border-color: transparent; color: var(--ink); font-weight: 600`（不加硬黑框）；筛选弹层内的已激活下拉选择框保留 `border-color: var(--ink)` 配 `--surface-0` 底色。
3. **顶部/页面级页签**：底部 `2px solid var(--ink)`（顶栏导航、状态页签、`.page-tab`）。
4. **列表/侧栏/代码行**：左侧无位移内阴影 `box-shadow: inset 2px 0 0 var(--ink)`（文档侧栏）或 `inset 3px 0 0`（选中队列项、原文高亮行）。左侧 `border-left: 3px` 仅用于独立块 `.decision-card` 与 `.alert`（左圆角置 `0`）。

### 3.4 排版、字体、字重与字距律

- **自托管可变字体体系（零外部 CDN）**：由服务端从 `/assets/fonts/*.woff2` 强缓存（`immutable`）按需提供三套 SIL OFL 1.1 可变字体，确保 Windows / macOS / Linux 三端一致的 `400 / 500 / 600` 字重与清晰混排：
  - **西文与数字**：`Inter Variable`（含 `wght` + `opsz` 光学尺寸，`font-optical-sizing: auto`，`size-adjust: 96.5%` 对齐中英混排视觉高度；其 `unicode-range` 剔除中文全角引号与破折号/省略号 `“”‘’—…`，让中文标点交由中文字体排版）。核心拉丁与等宽 WOFF2 在 `<head>` 以 `rel="preload" as="font" crossorigin` 预加载，减少首屏跳变。
  - **中文无衬线**：macOS 优先命中本机 `PingFang SC`（零下载）；Windows / Linux 自动按 `unicode-range` 词频分片懒加载 `Noto Sans SC Variable`，并保留 `"Microsoft YaHei UI", "Microsoft YaHei"` 兜底。
  - **等宽体系**：`JetBrains Mono Variable` 负责编号、行号、引用、路径、计数、快捷键、代码与 Diff，中文回退链路必须包含 `"PingFang SC", "Noto Sans SC Variable", "Microsoft YaHei UI", "Microsoft YaHei"`，**禁止跌落到点阵宋体**；含中文文档名的元信息（如 `.item-head__source`）使用无衬线 + `tabular-nums`，不整行强套等宽。
- **严格单调的整数像素字阶（消除亚像素抖动）**：
  - 正文与控件阶：`--text-2xs`（11px，仅限 2 字最高严重度微徽标、`<kbd>` 与极小计数，**禁用于常规中文短语**）→ `--text-xs`（12px，辅助元信息/时间戳/紧凑工具条/分组条/常规标签）→ `--text-sm`（13px，主导航/按钮/表格/代码块/原文对照与 Diff）→ `--text-base`（14px，队列标题/定义表/编辑器/预览/评论统一基准）→ `--text-reading`（15px，审核正文/权威结论/源文档）。
  - 标题阶：`--text-h4`（16px）→ `--text-h3`（18px）→ `--text-h2`（20px）→ `--text-h1-login`（21px）→ `--text-h1-item`（22px）→ `--text-h1-doc`（24px）。收敛主标题与正文的倍率至 `1.47×`–`1.6×`，避免长中文标题形成重黑块压迫。
- **字重阶梯、1x 低分屏与深色光学补偿**：
  - 全站主体统一引用 `--font-weight-regular`（400）、`--font-weight-medium`（500）、`--font-weight-semibold`（600），常规文本禁止 `700+`（`700` 仅限 `.brand__mark`）。
  - 针对 100%–125% 缩放的普通 Windows 屏（`@media (max-resolution: 1.25dppx)`），利用可变字体连续字重轴将常规/中等字重微提至 `415 / 510`（保持半粗 `600`），补偿 1x 屏 ClearType 笔画偏虚的问题，同时维持三阶层次清晰。
  - 针对深色模式下的光学膨胀（Halation），在显式暗色与系统暗色下将高分屏字重微降为 `385 / 485 / 585`（1x 屏收敛回 `400 / 500 / 585`），并把正文 `--prose-letter-spacing` 微扩至 `0.005em`。
- **字距、标点挤压、对齐与行宽**：
  - 中文主标题采用克制微紧字距（`-0.005em`）配 `text-wrap: balance`（避免 `-0.015em` 挤压方块汉字）；H2–H4 `0`；正文引用 `--prose-letter-spacing`；等宽编号 `-0.01em`；章节小标题 `0.02em`；正文段落 `text-wrap: pretty`。
  - 全局启用 `text-autospace: normal`、`text-spacing-trim: trim-start`（收紧相邻全角标点与行首引号留白）、`line-break: strict` 与 `hanging-punctuation: allow-end`；全部计数、行号、页码、进度与时间戳**必须** `font-variant-numeric: tabular-nums`。队列标题使用整数像素行高（`20px`）；阅读行高 `1.55`（基础）/`1.65`（定义表/编辑/预览/评论）/`1.75`（审核正文与结论）/`1.8`（源文档）；长文行宽受控（正文 `≤ 780px`，源文档 `≤ 76ch`）。

### 3.5 控件、状态矩阵与三类标签

- **`@ui-sdk/web` 桥接**：优先复用 `@ui-sdk/web` 组件（使用前查 `node_modules/@ui-sdk/web/docs/llms.txt`），经 `--ui-*` 映射至单色体系（`--ui-primary: var(--ink)`）。
  - 按钮四变体：`solid`（核心主操作）、`outline`（或默认描边，明确次级操作）、`ghost`（顶栏与工具栏轻量动作）、`.btn--danger-ghost`（撤回/删除等破坏性操作）。
  - 同一工具条内的按钮、输入框与下拉框**必须严格等高对齐**（紧凑工具栏范围 `26px`–`32px`）。
- **统一交互状态矩阵**：
  - `loading`：容器降透明（`opacity: 0.55`）并阻断重复交互（`pointer-events: none`），不加花哨旋转遮罩。
  - `disabled`：降透明（`opacity: 0.4`–`0.45`）+ `cursor: not-allowed`，保持轮廓可读。
  - `invalid`：控件边框切 `--ui-destructive` / `--dot-danger`，下方呈现内联错误说明（`<ui-field-error>`）。
  - `stale / conflict`：红左条 + `--alert-danger-bg` 底色，保留用户草稿并提供对照 Diff，绝不静默覆盖。
  - `read-only`（如 `viewer` 或无澄清权限角色）：隐藏不可执行的提交/撤回/落地控件，必要时仅用轻量 `.readonly-note` 说明，不堆砌整排置灰禁用按钮。
- **三类分层标签**：
  1. **高频核心状态（无框 + 6px `.tag__dot`）**：`未澄清`（琥珀点）、`已澄清`（绿点）、`需复核`（红点 + 红字，最高警示）、`待回复`（`--ink` 点 + 主色字）、`已落地`（绿点 + `--ink-3` 弱化字）。
  2. **严重度分级**：第 0 级（`.tag--sev-0`）唯一实心红底反白；第 1 级红字无底；第 2/3 级中性灰字。
  3. **元信息与动态徽标（1px 细框 `2px` 圆角）**：角色（`.tag--role`）、负责人（`.tag--assignee`）、草稿与撤回（虚线框）、修订芯片（`.rev-chip`，漂移/删除用红框）、动态事件（`.tag--activity*`，澄清事件反色实心）。
- **领域组件契约**：`a.ref` 引用芯片用等宽 + `--rule-strong` 描边 + 底部 1px 实线阴影（悬停及关联 Hover Card 展开态 `[data-open]` 切为实心 `--ink` 反色），悬停/聚焦展示共享 `.ref-preview` 浮窗并复刻 `.excerpt` 的行号槽与暖黄命中行语法；关联条目芯片（`a.tag--id-linked`）与源文档行旁关联徽标自带状态信号点并共享 `.item-preview` 浮窗按需预览摘要；澄清/评论正文中的有效 `@username` 以克制单色 `.mention`（`--surface-2` 底 + `--rule` 细框 + `--font-weight-medium`）内联呈现；`.fields` 与审核正文 `.prose` 段落中包含多条顺序编号项时均以 `.field-list` 等宽悬挂缩进分行呈现，「建议」类字段对可澄清角色在行尾提供克制单色 `.field-adopt-btn` 采纳微按钮；`.decision-card.is-stale` 用红左条 + 淡红底 + 可折叠快照 Diff，多轮澄清卡片内置可折叠 `.clarify-diff` 与上一版对比；`.excerpt` 与挂载式 `.inline-thread` 通过行号槽、暖黄高亮与左侧 2px 连接线绑定；全局命令面板（`#command-palette`，`⌘K`/`Ctrl+K`）采用单色无装饰 1px 细线行与左侧 `inset 2px` 选中条，桌面工作台支持 `[` 收起左侧队列沉浸阅读；顶栏右侧收敛为 3 个锚点（`跳转 ⌘K` · `导出` · 统一账号菜单 `.rail-account-menu` 集成设置/快捷键/三态主题/退出）；队列行收敛为「1 个主状态芯片 + 轻量次级记号（`.queue-flag`）」，时间统一以 `<time data-relative-time>` 呈现相对时间（悬停与打印显示绝对时间）；待处理清零后呈现无装饰瑞士排版 `.zero-inbox` 摘要卡；登录页 `.login-shell` 使用 `--login-grid-line` 单色网格比例线；编辑器支持 `@`/`#` 行内单色自动补全（`.composer-ac`，严格守卫 IME）；桌面分栏支持 `.split-resizer` 拖拽调宽（`280px`–`520px`），详情条滚动后渐现 `.detail-strip__sticky`；轻量操作反馈使用底部 `@ui-sdk/web/toast`（`ui-toast-region` Z-index `60`）与 `≤ 110ms` 渐进式 `startViewTransition`；代码块提供悬停/聚焦 `.code-block__copy`，宽表格通过 `--scroll-shadow` 呈现左右滚动阴影。

---

## 4. Token 边界与合法例外

| 维度           | 硬约束                                                                                                                                     | 合法例外                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **颜色**       | **严禁**在 `base.css` / `print.css` 之外写裸色值（`#hex`、`rgb()`、`hsl()`、`oklch()`），一律引用语义 Token                                | `transparent`、`currentColor`、`inherit`；Markdown 白名单内容色 `.md-fmt`               |
| **字号**       | UI 与正文文本必须使用 `--text-*` 字阶                                                                                                      | 随父字号缩放的内嵌芯片（`0.84em`–`0.92em`）；纯符号图标字号（`×`、`‹›` 等）             |
| **字重**       | 主体字重使用 `--font-weight-{regular,medium,semibold}`（400/500/600，1x 屏由系统级 Token 补偿至 415/510/600）                              | `.brand__mark` 独占 `700`                                                               |
| **动效**       | 交互过渡必须使用 `--motion-fast`（110ms）/ `--motion-normal`（170ms）与 `--ease-out`（按钮微按压 `scale: 0.985`）                          | `transition: none`、`prefers-reduced-motion` 归零、Drawer 物理手势由 `@ui-sdk/web` 托管 |
| **阴影**       | 浮层、卡片与芯片投影必须使用 `--ui-shadow` / `--shadow-card` / `--shadow-card-hover` / `--shadow-chip`                                     | 1–3px 实色边线模拟（`inset 2px/3px 0 0`、`0 1px 0 var(--rule)`）                        |
| **圆角**       | 严格使用离散白名单：`var(--ui-radius)`（`3px`，常规容器/按钮/输入框/弹层）、`2px`（紧凑芯片/微徽标/按键）、`999px`/`50%`（胶囊/圆点）、`0` | 贴合父容器内框的 `calc(var(--ui-radius) - 1px)` / `calc(var(--ui-radius) - 2px)`        |
| **间距与尺寸** | 遵循 2px / 4px 节奏；顶栏/侧栏骨架引用 `--rail-height`、`--strip-height`、`--master-width`、`--doc-sidebar-width`                          | 局部布局宽、高、内边距可直接写像素或 `ch`/`rem`，无需为一次性尺寸造假 Token             |

---

## 5. 响应式、打印与无障碍底线

- **统一焦点环语言**：全站**可点击控件**（含 `@ui-sdk/web` 按钮/菜单/下拉触发器与自定义链接/页签）统一使用锐利实线 `:focus-visible` 焦点环（`outline: 2px solid var(--ink)`，常规 `outline-offset: 2px`，贴边行/页签 `-2px`）；**文本输入控件**（`input` / `textarea` / `input-group`）聚焦时边框切 `--ink` 并辅以克制 `2px` 轻外环（`var(--ui-ring)`），取代默认过厚的 `4px` 柔环，消除 Tab 键游走时的双套视觉割裂。
- **无障碍与无脚本**：全局支持 `prefers-reduced-motion: reduce`、`.skip-link`、`#sr-announcer` 与 `<kbd class="kbd">`；核心浏览与提交流程无脚本仍完整可用。
- **四档断点降级（`responsive.css`）**：`≤ 1279px` 详情双栏转纵向单栏；`≤ 1160px` 文档右侧 TOC 转抽屉；`≤ 960px` 解除 `100dvh` 锁定、Triage 切单屏 Master/Detail、文档侧栏入抽屉、设置与定义表转单列；`≤ 640px` 顶栏次级入口收进更多菜单、Lightbox 铺满视口、压缩行号与 Diff 槽宽。
- **打印契约（`print.css`）与离线报告**：`print.css` 设定 `@page` 页边距与右下角页码（`counter(page) / counter(pages)`），强制纯白黑字高对比度与 `pt` 字阶、清零阴影；隐藏导航/筛选/表单/弹层/Toast/拖拽条/复制按钮/自动补全等交互控件并自动展开历史折叠面板，将相对时间还原为 `YYYY-MM-DD HH:mm`；对状态点、`.tag--sev-0`、Alert、决策卡、原文高亮与 Diff 启用 `print-color-adjust: exact`；标题防孤行（`break-after: avoid`），`.zero-inbox`/`.code-block`/`.decision-card`/表格行/记录防截断（`break-inside: avoid`）。离线单文件 HTML 纪要（`/export.html`、`--format html`）复用同等单色排版且零脚本、零外链。
- **CLI 对齐边界**：`src/cli/` 的 Ink 终端界面与 Web 共享同一瑞士单色克制美学（主强调中性加粗，彩色仅用于语义状态），色彩与符号（1/8 亚像素进度条 `▏▎▍▌▋▊▉█`、安全 OSC 8 超链接、`NO_COLOR` 支持）统一收口于 `src/cli/ui/theme.ts`，`Callout` / `CredentialCard` 采用左侧竖线 `│`，`DataTable` 在 `< 80` 列时自动切换堆叠卡片。

---

## 6. 防走偏自检清单

每次修改或新增 Web 界面后，按以下 6 项逐条核对：

1. **红线零违背**：无品牌彩色按钮、无 `C > 0` 灰阶、无套娃圆角卡片、无 `> 3px` 常规圆角、无彩色状态药丸泛滥、无装饰元素、同区块最多 1 个 `solid` 主按钮。
2. **语法与层级一致**：列表/设置默认通栏 `1px` 细线平铺；实心反色仅用于主操作按钮、紧凑单选/筛选激活控件与微徽标，同区块主按钮不超过 1 个；左侧强调条用 `inset` 防抖动；同栏控件等高对齐；Z-index 遵循阶梯契约。
3. **零违规裸值**：业务 CSS 中无新增裸色、裸文本字号、裸阴影或裸过渡时长。
4. **双主题与对比度**：浅色与深色下文字 `≥ 4.5:1`、深色浮层边框清晰不粘连、`--dot-open` 未作浅色底正文色。
5. **统一焦点与状态完整**：Tab 导航全站焦点环风格一致；`loading`/`disabled`/`invalid`/`read-only` 符合状态矩阵；支持 `prefers-reduced-motion` 与无脚本降级。
6. **响应式与打印**：覆盖 `1279px` / `960px` / `640px` 断点无溢出；新增交互控件已在 `print.css` 隐藏，新增内容块具备防断页保护。
7. **自动化门禁**：`src/web/styles.contract.test.ts` 在 `npm test` 中自动检查零裸色、`C = 0` 中性色、圆角/动效上限与打印隐藏规则。

### Anti-Patterns（常见退化反例）

- 在顶栏右侧重新堆叠零散独立图标按钮或冗余进度条，破坏 3 锚点克制布局。
- 在 `.queue-item` 单行同时渲染 3 个以上同权重彩色/描边药丸。
- 使用会导致页面上下跳动的顶部横幅替代轻量 Toast，或在 Toast 中使用高饱和彩色背景。
- 在业务 CSS 中手写 `#hex` / `rgba()` / `oklch()` 裸色，或 `> 3px` 圆角、`> 200ms` 过渡。
