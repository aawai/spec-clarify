import { DEFAULT_CONFIG_FILE } from "../project.js";
import { ROLES } from "../store/users.js";
import { DEFAULT_SKILL_TARGET } from "./skill.js";

export interface HelpOption {
  flag: string;
  description: string;
  meta?: string;
}

export interface HelpSubcommand {
  usage: string;
  description: string;
}

export interface CommandHelpSpec {
  name: string;
  summary: string;
  usage: string[];
  subcommands?: HelpSubcommand[];
  options: HelpOption[];
  examples: string[];
  notes?: string[];
}

export interface CommandGroupSpec {
  title: string;
  commands: Array<{ name: string; summary: string }>;
}

export const GLOBAL_OPTIONS: HelpOption[] = [
  {
    flag: "-c, --config <文件>",
    description: "指定项目配置文件路径",
    meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
  },
  { flag: "-v, --version", description: "输出当前版本号" },
  { flag: "-h, --help", description: "显示帮助信息（支持 <命令> --help）" },
];

export const GLOBAL_COMMAND_GROUPS: CommandGroupSpec[] = [
  {
    title: "项目与站点",
    commands: [
      { name: "init", summary: "初始化项目配置、示例审核文档与管理员账号" },
      { name: "check", summary: "校验配置文件、源文档、修订集与审核文档" },
      { name: "serve", summary: "启动自托管澄清协作站点" },
      { name: "export", summary: "导出全项目或筛选子集澄清记录（Markdown / JSON / CSV）" },
      { name: "backup <目标文件>", summary: "对 SQLite 数据库执行 WAL 一致在线热备" },
    ],
  },
  {
    title: "终端只读巡检",
    commands: [
      { name: "status", summary: "查看全局与各分组澄清进度、待回复与待落地统计" },
      { name: "list", summary: "按状态、分组、严重度、负责人或关键词列出审核条目" },
      { name: "show <编号...>", summary: "查看指定条目的完整审核意见、原文对照、澄清与时间线" },
      { name: "diff [文档路径]", summary: "查看修订集变更文档概览或指定文档的 Unified Diff" },
    ],
  },
  {
    title: "落地回执",
    commands: [
      { name: "ack <编号...>", summary: "标记指定条目的最新澄清已落地" },
      { name: "reopen <编号...>", summary: "取消已落地标记，重新进入待落地队列" },
    ],
  },
  {
    title: "账号与令牌",
    commands: [
      { name: "user <子命令>", summary: "创建、列表、改角色、重置密码或启停账号" },
      { name: "token <子命令>", summary: "创建、查看或吊销个人访问令牌（PAT）" },
    ],
  },
  {
    title: "AI 与工具集成",
    commands: [
      { name: "mcp", summary: "启动 stdio MCP 服务或打印客户端配置片段" },
      { name: "skill <子命令>", summary: "查看内置 Skill 路径、安装更新或一致性检查" },
    ],
  },
];

export const COMMAND_HELP: Record<string, CommandHelpSpec> = {
  init: {
    name: "init",
    summary: "初始化项目（交互终端下逐步引导；传入 -y 或非交互环境按默认值执行）",
    usage: [
      "spec-clarify init [-y] [--title <名称>] [--review <文件>] [--documents <glob>] [--with-skill]",
    ],
    options: [
      { flag: "-y, --yes", description: "跳过交互引导，直接按默认值与参数生成" },
      { flag: "--title <名称>", description: "站点名称", meta: "默认取配置目录名" },
      {
        flag: "--review <文件>",
        description: "审核文档路径（须位于配置目录内）",
        meta: "默认 docs/review.md",
      },
      {
        flag: "--documents <glob>",
        description: "源文档 glob，支持重复传入或逗号分隔",
        meta: "默认 docs/**/*.md",
      },
      { flag: "--assets <glob>", description: "显式资源 glob，支持重复传入或逗号分隔" },
      {
        flag: "--severities <列表>",
        description: "严重度顺序（逗号分隔）",
        meta: "默认 阻塞,高,中,低",
      },
      {
        flag: "--database <路径>",
        description: "SQLite 数据库路径",
        meta: "默认 data/spec-clarify.db",
      },
      { flag: "--gitignore / --no-gitignore", description: "非交互模式下控制是否更新 .gitignore" },
      { flag: "--with-skill", description: "同时安装内置 Agent Skill" },
      { flag: "--admin-username <用户名>", description: "非交互模式下创建首个管理员用户名" },
      { flag: "--admin-name <姓名>", description: "管理员显示姓名（配合 --admin-username）" },
      { flag: "--password-stdin", description: "从标准输入读取管理员初始密码" },
      { flag: "--json", description: "输出 JSON 结果（不加载交互界面）" },
      {
        flag: "--target <目录>",
        description: "内置 Skill 安装目录",
        meta: `默认 ${DEFAULT_SKILL_TARGET}`,
      },
      {
        flag: "-c, --config <文件>",
        description: "目标配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify init",
      'npx spec-clarify init -y --title "订单重构" --with-skill',
      "npx spec-clarify init -c docs/spec-clarify.config.json --review review.md",
    ],
    notes: ["交互引导中途按 Esc 或 Ctrl+C 取消不会写入任何文件或数据库。"],
  },
  serve: {
    name: "serve",
    summary: "启动自托管审核意见澄清站点（文档变更刷新页面即生效）",
    usage: ["spec-clarify serve [选项]"],
    options: [
      { flag: "--host <地址>", description: "监听地址", meta: "默认 0.0.0.0 · SPEC_CLARIFY_HOST" },
      {
        flag: "--port <端口>",
        description: "监听端口（1–65535）",
        meta: "默认 3100 · SPEC_CLARIFY_PORT",
      },
      {
        flag: "--secure-cookies",
        description: "仅经 HTTPS 发送会话 Cookie",
        meta: "SPEC_CLARIFY_SECURE_COOKIES=1",
      },
      {
        flag: "--origin <URL>",
        description: "允许通过 CSRF 校验的外部来源 Origin（可重复传入或逗号分隔）",
        meta: "SPEC_CLARIFY_ORIGIN",
      },
      {
        flag: "--trust-proxy",
        description: "信任反向代理的 X-Forwarded-Proto / Host / For 头",
        meta: "SPEC_CLARIFY_TRUST_PROXY=1",
      },
      {
        flag: "--mcp-token <令牌>",
        description: "旧版静态 Bearer 令牌（只读兼容模式；远程写入请使用账号 PAT）",
        meta: "SPEC_CLARIFY_MCP_TOKEN",
      },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify serve",
      "npx spec-clarify serve --host 127.0.0.1 --port 8080",
      "TZ=Asia/Shanghai npx spec-clarify serve --secure-cookies -c /srv/app/spec-clarify.config.json",
    ],
  },
  check: {
    name: "check",
    summary: "校验项目配置、源文档、修订集、文件资源与审核文档（含确定性静态质检）",
    usage: ["spec-clarify check [--strict] [--prd] [--with-db] [--watch] [--json] [-c <文件>]"],
    options: [
      { flag: "--strict", description: "存在任何警告（warning）时同样返回非零退出码（适合 CI）" },
      {
        flag: "--prd",
        description:
          "启用面向业务/产品 PRD 的术语检查（对研发黑话与底层错误码发出 PRD_JARGON 警告）",
      },
      {
        flag: "--with-db",
        description: "只读检查现有数据库，报告导致已澄清条目变 stale 的改动与历史已删编号撞号",
      },
      { flag: "--watch", description: "监听配置与文档变更并实时重跑校验（200ms 防抖）" },
      { flag: "--json", description: "以 JSON 格式输出结构化诊断结果" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify check",
      "npx spec-clarify check --strict --prd --with-db",
      "npx spec-clarify check --watch",
      "npx spec-clarify check --strict --json",
      "npx spec-clarify check -c examples/basic/spec-clarify.config.json",
    ],
  },
  status: {
    name: "status",
    summary: "只读展示全局及各分组澄清进度、待回复与待落地统计（无库时不建库）",
    usage: ["spec-clarify status [--json] [-c <文件>]"],
    options: [
      { flag: "--json", description: "以 JSON 格式输出结构化统计" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: ["npx spec-clarify status", "npx spec-clarify status --json"],
  },
  list: {
    name: "list",
    summary: "按筛选条件与排序方式在终端列出审核条目（无库时不建库）",
    usage: [
      "spec-clarify list [--status <状态>] [--group <分组>] [--applied <true|false>] [--severity <级别>] [--assignee <负责人>] [--q <词>] [--sort <方式>] [--limit <数>] [--json] [-c <文件>]",
    ],
    options: [
      {
        flag: "--status <状态>",
        description: "按状态筛选（all/pending/open/clarified/stale/awaiting）",
      },
      { flag: "--group <分组>", description: "按分组键或分组名筛选" },
      { flag: "--applied <true|false>", description: "按是否已落地筛选" },
      { flag: "--severity <级别>", description: "按严重度筛选（无严重度用 none）" },
      { flag: "--assignee <负责人>", description: "按负责人用户名或 unassigned 筛选" },
      { flag: "--q <关键词>", description: "按关键词筛选（支持空格多词）" },
      {
        flag: "--sort <方式>",
        description: "排序方式（default/severity/activity/comments/document）",
      },
      { flag: "--limit <数量>", description: "返回条数上限（1–500）", meta: "默认 100" },
      { flag: "--json", description: "以 JSON 格式输出条目列表" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify list --status pending",
      "npx spec-clarify list --status clarified --applied false --json",
    ],
  },
  show: {
    name: "show",
    summary: "只读查看一个或多个条目的完整审核意见、当前澄清与时间线",
    usage: ["spec-clarify show <编号...> [--json] [-c <文件>]"],
    options: [
      { flag: "--json", description: "以 JSON 格式输出完整详情（含 excerpts 与时间线）" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: ["npx spec-clarify show B1", "npx spec-clarify show B1 L1 --json"],
  },
  diff: {
    name: "diff",
    summary: "查看修订集变更概览或对比指定源文档的跨版本 Unified Diff",
    usage: [
      "spec-clarify diff [文档路径] [--rev <修订ID>] [--base <baseline|修订ID>] [--json] [-c <文件>]",
    ],
    options: [
      { flag: "--rev <修订ID>", description: "目标修订集 ID（省略时取最新修订集）" },
      { flag: "--base <版本>", description: "基准版本（baseline 或其他修订 ID）" },
      { flag: "--json", description: "以 JSON 格式输出差异统计与 Unified Diff" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify diff",
      "npx spec-clarify diff specs/login.md --rev v2 --base baseline",
    ],
  },
  backup: {
    name: "backup",
    summary: "使用 SQLite 原生 VACUUM INTO 对当前项目数据库执行 WAL 安全在线热备",
    usage: ["spec-clarify backup <目标文件> [--json] [-c <文件>]"],
    options: [
      { flag: "--json", description: "以 JSON 格式输出备份路径与字节数" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify backup backups/spec-clarify-20261204.db",
      "npx spec-clarify backup /var/backups/clarify.db --json",
    ],
  },
  export: {
    name: "export",
    summary:
      "导出全项目或按筛选条件过滤的澄清结论、评论与落地回执记录（支持 md / json / csv / html）",
    usage: [
      "spec-clarify export [-o <文件>] [--format <md|json|csv|html>] [--self-contained] [--status <状态>] [--group <分组>] [--applied <true|false>] [--severity <级别>] [--assignee <负责人>] [--q <词>] [-c <文件>]",
    ],
    options: [
      {
        flag: "-o, --output <文件>",
        description: "写入指定文件（自动创建父目录；省略时输出至标准输出）",
      },
      {
        flag: "--format <格式>",
        description: "导出格式（md / json / csv / html）",
        meta: "默认 md",
      },
      {
        flag: "--self-contained",
        description: "Markdown 导出采用自包含区块排版（附带原始审核意见摘要）",
      },
      {
        flag: "--status <状态>",
        description: "按状态筛选（all/pending/open/clarified/stale/awaiting）",
      },
      { flag: "--group <分组>", description: "按分组键或分组名筛选" },
      { flag: "--applied <true|false>", description: "按是否已落地筛选" },
      { flag: "--severity <级别>", description: "按严重度筛选（无严重度用 none）" },
      { flag: "--assignee <负责人>", description: "按负责人用户名或 unassigned 筛选" },
      { flag: "--q <关键词>", description: "按关键词筛选（支持空格多词）" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify export -o docs/clarifications.md --self-contained",
      "npx spec-clarify export --format json -o clarifications.json",
      "npx spec-clarify export --format csv --status clarified --applied false -o todo.csv",
    ],
  },
  ack: {
    name: "ack",
    summary: "将指定条目的最新澄清标记为「已落地」",
    usage: [
      "spec-clarify ack <编号[:澄清ID]...> [--clarification <ID>] [--input <json|->] [--atomic] [--by <操作人>] [--note <说明>] [--json]",
    ],
    options: [
      {
        flag: "--clarification <ID>",
        description: "绑定澄清 ID 防止覆盖较新结论（单条；批量可用 编号:ID 或 --input）",
      },
      { flag: "--input <文件|->", description: "从 JSON 文件或标准输入读取批量回执清单" },
      { flag: "--atomic", description: "原子事务模式：任一条目校验失败时整批回滚" },
      { flag: "--by <操作人>", description: "记录操作人标识", meta: "默认 cli" },
      { flag: "--note <说明>", description: "附加改动位置或落地说明" },
      { flag: "--json", description: "以 JSON 格式输出逐条回执结果" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      'npx spec-clarify ack L1:12 L2:15 --by ai --note "已更新文档"',
      "npx spec-clarify ack --input batch.json --by ai --json",
    ],
  },
  reopen: {
    name: "reopen",
    summary: "取消指定条目的「已落地」标记，使其重新进入待落地队列",
    usage: [
      "spec-clarify reopen <编号[:澄清ID]...> [--clarification <ID>] [--input <json|->] [--atomic] [--by <操作人>] [--note <说明>] [--json]",
    ],
    options: [
      { flag: "--clarification <ID>", description: "绑定澄清 ID（批量可用 编号:ID 或 --input）" },
      { flag: "--input <文件|->", description: "从 JSON 文件或标准输入读取批量清单" },
      { flag: "--atomic", description: "原子事务模式：任一条目校验失败时整批回滚" },
      { flag: "--by <操作人>", description: "记录操作人标识", meta: "默认 cli" },
      { flag: "--note <说明>", description: "取消已落地的原因说明" },
      { flag: "--json", description: "以 JSON 格式输出结果" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: ['npx spec-clarify reopen L1 --by dev --note "需补充边界用例"'],
  },
  mcp: {
    name: "mcp",
    summary: "以 stdio 模式启动 MCP 服务（默认只读），或输出多客户端配置片段",
    usage: [
      "spec-clarify mcp [--write] [--user <用户名>] [--print-config [--absolute] [--http <URL>] [--token <令牌>] [--format <standard|vscode|codex|antigravity>]] [-c <文件>]",
    ],
    options: [
      {
        flag: "--write",
        description: "开放写入工具（resolve_items；单账号时自动绑定评论身份，多账号请配合 --user）",
      },
      {
        flag: "--user <用户名>",
        description: "显式绑定 stdio 审计与评论身份账号（单可评论账号场景可省略）",
      },
      { flag: "--print-config", description: "仅向标准输出打印配置片段，不启动服务" },
      {
        flag: "--absolute",
        description: "配合 --print-config 输出 Node 与脚本绝对路径（适合全局配置）",
      },
      { flag: "--http <URL>", description: "配合 --print-config 生成远程 Streamable HTTP 配置" },
      {
        flag: "--token <令牌>",
        description: "配合 --http 指定 Bearer 令牌（省略时使用环境变量占位）",
      },
      {
        flag: "--format <格式>",
        description: "客户端格式：standard / vscode / codex / antigravity",
        meta: "默认 standard",
      },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify mcp --print-config",
      "npx spec-clarify mcp --print-config --http https://clarify.example.com/mcp --format codex",
      "npx spec-clarify mcp -c spec-clarify.config.json",
    ],
  },
  skill: {
    name: "skill",
    summary: "管理内置 spec-clarify Agent Skill（路径查询、安装更新与一致性校验）",
    usage: [
      "spec-clarify skill path",
      "spec-clarify skill install [--target <目录>] [--json]",
      "spec-clarify skill check [--target <目录>] [--json]",
    ],
    subcommands: [
      { usage: "path", description: "输出包内 Skill 目录绝对路径（纯文本，适合脚本拼接）" },
      { usage: "install", description: "安装或覆盖更新内置 Skill，并清理目录内过期或多余文件" },
      { usage: "check", description: "检查已安装 Skill 是否与当前包版本完全一致" },
    ],
    options: [
      {
        flag: "--target <目录>",
        description: "目标安装目录",
        meta: `默认 ${DEFAULT_SKILL_TARGET}`,
      },
      { flag: "--json", description: "以 JSON 格式输出结果" },
    ],
    examples: [
      "npx spec-clarify skill install",
      "npx spec-clarify skill install --target .claude/skills/spec-clarify",
      "npx spec-clarify skill check --json",
    ],
  },
  user: {
    name: "user",
    summary: "管理站点成员账号与角色权限（初始密码与重置密码仅展示一次）",
    usage: [
      `spec-clarify user add <用户名> --name <姓名> --role <${ROLES.join("|")}> [--password-stdin] [--json]`,
      "spec-clarify user list [--json]",
      `spec-clarify user role <用户名> <${ROLES.join("|")}> [--json]`,
      "spec-clarify user rename <用户名> --name <新姓名> [--json]",
      "spec-clarify user reset-password <用户名> [--password-stdin] [--json]",
      "spec-clarify user disable <用户名> | enable <用户名> [--json]",
      "spec-clarify user import <file.json|csv|-> [--json]",
    ],
    subcommands: [
      { usage: "add <用户名>", description: "创建账号并生成随机初始密码（支持 --password-stdin）" },
      { usage: "list", description: "列出全部账号及其角色与启用状态" },
      {
        usage: "role <用户名> <角色>",
        description: `修改账号角色（${ROLES.join(" / ")}，亦支持 --role）`,
      },
      { usage: "rename <用户名>", description: "修改账号展示姓名（--name <新姓名>）" },
      { usage: "reset-password <用户名>", description: "重置密码并立即注销该账号全部已登录会话" },
      { usage: "disable <用户名>", description: "停用账号并注销其全部已登录会话" },
      { usage: "enable <用户名>", description: "重新启用已停用的账号" },
      { usage: "import <文件>", description: "从 JSON 或 CSV 批量导入账号" },
    ],
    options: [
      { flag: "--name <姓名>", description: "成员展示姓名（user add / rename 使用）" },
      { flag: `--role <${ROLES.join("|")}>`, description: "成员角色（user add / role 使用）" },
      { flag: "--password-stdin", description: "从标准输入读取密码，替代随机密码" },
      { flag: "--json", description: "以 JSON 格式输出结果" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      'npx spec-clarify user add admin --name "张敏" --role admin',
      'npx spec-clarify user add guest --name "只读审阅" --role viewer',
      "npx spec-clarify user list",
      "npx spec-clarify user reset-password admin",
    ],
  },
  token: {
    name: "token",
    summary: "管理绑定账号的个人访问令牌（PAT，用于远程 /mcp 鉴权与细粒度权限控制）",
    usage: [
      "spec-clarify token create <用户名> --name <令牌名称> [--scopes read,comment,resolve] [--expires-days <天>] [--json]",
      "spec-clarify token list [--user <用户名>] [--json]",
      "spec-clarify token revoke <令牌ID> [--json]",
    ],
    subcommands: [
      { usage: "create <用户名>", description: "为指定启用账号签发个人访问令牌（明文仅输出一次）" },
      { usage: "list", description: "列出全部或指定成员的个人访问令牌及状态" },
      { usage: "revoke <令牌ID>", description: "立即吊销指定个人访问令牌" },
    ],
    options: [
      { flag: "--name <名称>", description: "令牌用途名称（如 Cursor / CI）" },
      {
        flag: "--scopes <权限>",
        description: "逗号分隔的权限范围（read / comment / resolve，受账号角色上限约束）",
        meta: "默认 read",
      },
      { flag: "--expires-days <天>", description: "可选有效期天数（1–3650，省略则永不过期）" },
      { flag: "--user <用户名>", description: "在 list 中按所属用户名筛选" },
      { flag: "--json", description: "以 JSON 格式输出结果" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      'npx spec-clarify token create dev --name "Cursor" --scopes read,comment,resolve',
      "npx spec-clarify token list --json",
      "npx spec-clarify token revoke 1",
    ],
  },
};
