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
      { name: "export", summary: "导出全项目澄清与处理记录为 Markdown" },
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
    title: "账号管理",
    commands: [{ name: "user <子命令>", summary: "创建、列表、改角色、重置密码或启停账号" }],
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
        description: "源文档 glob，可重复传入多项",
        meta: "默认 docs/**/*.md",
      },
      { flag: "--with-skill", description: "同时安装内置 Agent Skill" },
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
        flag: "--mcp-token <令牌>",
        description: "开启 Bearer 鉴权的远程 /mcp 端点（默认只读）",
        meta: "SPEC_CLARIFY_MCP_TOKEN",
      },
      {
        flag: "--mcp-write",
        description: "为 /mcp 开启 resolve_items 写入工具",
        meta: "SPEC_CLARIFY_MCP_WRITE=1",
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
    summary: "校验项目配置、源文档、修订集、文件资源与审核文档（检查编号唯一性与解析正确性）",
    usage: ["spec-clarify check [-c <文件>]"],
    options: [
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify check",
      "npx spec-clarify check -c examples/basic/spec-clarify.config.json",
    ],
  },
  export: {
    name: "export",
    summary: "导出全项目澄清结论、评论与落地回执记录为 Markdown",
    usage: ["spec-clarify export [-o <文件>] [-c <文件>]"],
    options: [
      {
        flag: "-o, --output <文件>",
        description: "写入指定文件（省略时直接输出纯 Markdown 至标准输出）",
      },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify export -o docs/clarifications.md",
      "npx spec-clarify export > docs/clarifications.md",
    ],
  },
  ack: {
    name: "ack",
    summary: "将指定条目的最新澄清标记为「已落地」",
    usage: ["spec-clarify ack <编号...> [--clarification <ID>] [--by <操作人>] [--note <说明>]"],
    options: [
      {
        flag: "--clarification <ID>",
        description: "绑定澄清 ID 防止覆盖较新结论（仅支持单个条目编号）",
      },
      { flag: "--by <操作人>", description: "记录操作人标识", meta: "默认 cli" },
      { flag: "--note <说明>", description: "附加改动位置或落地说明" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      'npx spec-clarify ack L1 --clarification 12 --by ai --note "已更新 specs/login.md"',
      "npx spec-clarify ack L1 L2 --by dev",
    ],
  },
  reopen: {
    name: "reopen",
    summary: "取消指定条目的「已落地」标记，使其重新进入待落地队列",
    usage: ["spec-clarify reopen <编号...> [--clarification <ID>] [--by <操作人>] [--note <说明>]"],
    options: [
      { flag: "--clarification <ID>", description: "绑定澄清 ID（仅支持单个条目编号）" },
      { flag: "--by <操作人>", description: "记录操作人标识", meta: "默认 cli" },
      { flag: "--note <说明>", description: "取消已落地的原因说明" },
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
    summary: "以 stdio 模式启动 MCP 服务（默认只读），或输出客户端 JSON 配置片段",
    usage: ["spec-clarify mcp [--write] [--print-config [--absolute]] [-c <文件>]"],
    options: [
      { flag: "--write", description: "开放 resolve_items 落地回执写入工具（默认只读）" },
      { flag: "--print-config", description: "仅向标准输出打印纯 JSON 配置片段，不启动服务" },
      {
        flag: "--absolute",
        description: "配合 --print-config 输出 Node 与脚本绝对路径（适合全局配置）",
      },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      "npx spec-clarify mcp --print-config",
      "npx spec-clarify mcp --write --print-config --absolute",
      "npx spec-clarify mcp -c spec-clarify.config.json",
    ],
  },
  skill: {
    name: "skill",
    summary: "管理内置 spec-clarify Agent Skill（路径查询、安装更新与一致性校验）",
    usage: [
      "spec-clarify skill path",
      "spec-clarify skill install [--target <目录>]",
      "spec-clarify skill check [--target <目录>]",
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
    ],
    examples: [
      "npx spec-clarify skill install",
      "npx spec-clarify skill install --target .claude/skills/spec-clarify",
      "npx spec-clarify skill check",
    ],
  },
  user: {
    name: "user",
    summary: "管理站点成员账号与角色权限（初始密码与重置密码仅展示一次）",
    usage: [
      `spec-clarify user add <用户名> --name <姓名> --role <${ROLES.join("|")}>`,
      "spec-clarify user list",
      `spec-clarify user role <用户名> <${ROLES.join("|")}>`,
      "spec-clarify user reset-password <用户名>",
      "spec-clarify user disable <用户名> | enable <用户名>",
    ],
    subcommands: [
      { usage: "add <用户名>", description: "创建账号并生成随机初始密码（需传 --name 与 --role）" },
      { usage: "list", description: "列出全部账号及其角色与启用状态" },
      { usage: "role <用户名> <角色>", description: `修改账号角色（${ROLES.join(" / ")}）` },
      { usage: "reset-password <用户名>", description: "重置密码并立即注销该账号全部已登录会话" },
      { usage: "disable <用户名>", description: "停用账号并注销其全部已登录会话" },
      { usage: "enable <用户名>", description: "重新启用已停用的账号" },
    ],
    options: [
      { flag: "--name <姓名>", description: "成员展示姓名（user add 必填）" },
      { flag: `--role <${ROLES.join("|")}>`, description: "成员角色（user add 必填）" },
      {
        flag: "-c, --config <文件>",
        description: "项目配置文件路径",
        meta: `默认 ./${DEFAULT_CONFIG_FILE}`,
      },
    ],
    examples: [
      'npx spec-clarify user add admin --name "张敏" --role admin',
      "npx spec-clarify user list",
      "npx spec-clarify user reset-password admin",
    ],
  },
};
