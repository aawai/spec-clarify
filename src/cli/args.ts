import { parseArgs } from "node:util";
import type { ExportFilter, ExportFilterStatus, ExportFormat } from "../export.js";
import { SORT_ORDERS, type SortOrder } from "../query-filter.js";

export const KNOWN_COMMANDS = [
  "init",
  "serve",
  "check",
  "status",
  "list",
  "show",
  "diff",
  "export",
  "backup",
  "ack",
  "reopen",
  "mcp",
  "skill",
  "user",
  "token",
  "help",
] as const;

export type KnownCommand = (typeof KNOWN_COMMANDS)[number];

export interface UsageErrorOptions {
  command?: string;
  suggestion?: string;
}

export class UsageError extends Error {
  readonly command?: string;
  readonly suggestion?: string;

  constructor(message: string, options?: UsageErrorOptions) {
    super(message);
    this.name = "UsageError";
    this.command = options?.command;
    this.suggestion = options?.suggestion;
  }
}

export function isKnownCommand(value: string): value is KnownCommand {
  return (KNOWN_COMMANDS as readonly string[]).includes(value);
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[a.length]![b.length]!;
}

export function suggestCommand(input: string): string | undefined {
  const normalized = input.trim().toLowerCase();
  if (!normalized) return undefined;
  let best: { cmd: string; dist: number } | undefined;
  for (const cmd of KNOWN_COMMANDS) {
    const dist = levenshtein(normalized, cmd);
    if (dist <= 2 && (!best || dist < best.dist)) {
      best = { cmd, dist };
    }
  }
  return best?.cmd;
}

const CLI_OPTIONS = {
  config: { type: "string", short: "c" },
  output: { type: "string", short: "o" },
  version: { type: "boolean", short: "v" },
  host: { type: "string" },
  port: { type: "string" },
  "secure-cookies": { type: "boolean" },
  origin: { type: "string", multiple: true },
  "trust-proxy": { type: "boolean" },
  "mcp-token": { type: "string" },
  write: { type: "boolean" },
  clarification: { type: "string" },
  by: { type: "string" },
  note: { type: "string" },
  input: { type: "string" },
  "print-config": { type: "boolean" },
  absolute: { type: "boolean" },
  http: { type: "string" },
  token: { type: "string" },
  format: { type: "string" },
  target: { type: "string" },
  yes: { type: "boolean", short: "y" },
  title: { type: "string" },
  review: { type: "string" },
  documents: { type: "string", multiple: true },
  assets: { type: "string", multiple: true },
  severities: { type: "string" },
  database: { type: "string" },
  gitignore: { type: "boolean" },
  "no-gitignore": { type: "boolean" },
  "with-skill": { type: "boolean" },
  "admin-username": { type: "string" },
  "admin-name": { type: "string" },
  "password-stdin": { type: "boolean" },
  name: { type: "string" },
  role: { type: "string" },
  user: { type: "string" },
  scopes: { type: "string" },
  "expires-days": { type: "string" },
  strict: { type: "boolean" },
  prd: { type: "boolean" },
  watch: { type: "boolean" },
  "with-db": { type: "boolean" },
  atomic: { type: "boolean" },
  json: { type: "boolean" },
  status: { type: "string" },
  group: { type: "string" },
  applied: { type: "string" },
  severity: { type: "string" },
  assignee: { type: "string" },
  sort: { type: "string" },
  limit: { type: "string" },
  rev: { type: "string" },
  base: { type: "string" },
  q: { type: "string" },
  "self-contained": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export type CliOptionName = keyof typeof CLI_OPTIONS;

const COMMAND_ALLOWED_OPTIONS: Record<KnownCommand, ReadonlySet<CliOptionName>> = {
  init: new Set([
    "config",
    "yes",
    "title",
    "review",
    "documents",
    "assets",
    "severities",
    "database",
    "gitignore",
    "no-gitignore",
    "with-skill",
    "target",
    "admin-username",
    "admin-name",
    "password-stdin",
    "json",
    "help",
  ]),
  serve: new Set([
    "config",
    "host",
    "port",
    "secure-cookies",
    "origin",
    "trust-proxy",
    "mcp-token",
    "help",
  ]),
  check: new Set(["config", "strict", "prd", "watch", "with-db", "json", "help"]),
  status: new Set(["config", "json", "help"]),
  list: new Set([
    "config",
    "status",
    "group",
    "applied",
    "severity",
    "assignee",
    "q",
    "sort",
    "limit",
    "json",
    "help",
  ]),
  show: new Set(["config", "json", "help"]),
  diff: new Set(["config", "rev", "base", "json", "help"]),
  export: new Set([
    "config",
    "output",
    "format",
    "self-contained",
    "status",
    "group",
    "applied",
    "severity",
    "assignee",
    "q",
    "help",
  ]),
  backup: new Set(["config", "json", "help"]),
  ack: new Set(["config", "clarification", "by", "note", "input", "atomic", "json", "help"]),
  reopen: new Set(["config", "clarification", "by", "note", "input", "atomic", "json", "help"]),
  mcp: new Set([
    "config",
    "write",
    "user",
    "print-config",
    "absolute",
    "http",
    "token",
    "format",
    "help",
  ]),
  skill: new Set(["target", "json", "help"]),
  user: new Set(["config", "name", "role", "password-stdin", "json", "help"]),
  token: new Set(["config", "name", "scopes", "expires-days", "user", "json", "help"]),
  help: new Set(["help"]),
};

export interface ParsedCliArgs {
  values: {
    config?: string;
    output?: string;
    version?: boolean;
    host?: string;
    port?: string;
    "secure-cookies"?: boolean;
    origin?: string[];
    "trust-proxy"?: boolean;
    "mcp-token"?: string;
    write?: boolean;
    clarification?: string;
    by?: string;
    note?: string;
    input?: string;
    "print-config"?: boolean;
    absolute?: boolean;
    http?: string;
    token?: string;
    format?: string;
    target?: string;
    yes?: boolean;
    title?: string;
    review?: string;
    documents?: string[];
    assets?: string[];
    severities?: string;
    database?: string;
    gitignore?: boolean;
    "no-gitignore"?: boolean;
    "with-skill"?: boolean;
    "admin-username"?: string;
    "admin-name"?: string;
    "password-stdin"?: boolean;
    name?: string;
    role?: string;
    user?: string;
    scopes?: string;
    "expires-days"?: string;
    strict?: boolean;
    prd?: boolean;
    watch?: boolean;
    "with-db"?: boolean;
    atomic?: boolean;
    json?: boolean;
    status?: string;
    group?: string;
    applied?: string;
    severity?: string;
    assignee?: string;
    sort?: string;
    limit?: string;
    rev?: string;
    base?: string;
    q?: string;
    "self-contained"?: boolean;
    help?: boolean;
  };
  positionals: string[];
}

export function validateCommandOptions(
  command: string | undefined,
  values: ParsedCliArgs["values"],
): void {
  if (!command || values.help || values.version || !isKnownCommand(command)) return;
  const allowed = COMMAND_ALLOWED_OPTIONS[command];
  for (const [key, val] of Object.entries(values)) {
    if (val === undefined) continue;
    if (!allowed.has(key as CliOptionName)) {
      throw new UsageError(`命令 "${command}" 不支持选项 --${key}`, { command });
    }
  }
}

function inferCommandFromArgv(argv: string[]): string | undefined {
  for (const token of argv) {
    if (token === "--") break;
    if (token.startsWith("-")) continue;
    if (isKnownCommand(token) && token !== "help") return token;
    return undefined;
  }
  return undefined;
}

function translateParseArgsError(error: unknown, argv: string[]): UsageError | undefined {
  if (!(error instanceof Error)) return undefined;
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  if (!code?.startsWith("ERR_PARSE_ARGS_")) return undefined;

  const command = inferCommandFromArgv(argv);
  const msg = error.message;

  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const match = msg.match(/Unknown option '([^']+)'/);
    const flag = match?.[1];
    return new UsageError(flag ? `未知选项：${flag}` : "包含无法识别的命令行选项", { command });
  }
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    const missingMatch = msg.match(/Option '([^']+)' argument missing/);
    if (missingMatch?.[1]) {
      return new UsageError(`选项 ${missingMatch[1]} 缺少参数值`, { command });
    }
    const unexpectedMatch = msg.match(/Option '([^']+)' does not take an argument/);
    if (unexpectedMatch?.[1]) {
      return new UsageError(`选项 ${unexpectedMatch[1]} 不接受参数值`, { command });
    }
    return new UsageError("命令行选项参数格式无效", { command });
  }
  return new UsageError(msg, { command });
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: CLI_OPTIONS,
    });
    return parsed as ParsedCliArgs;
  } catch (error) {
    const translated = translateParseArgsError(error, argv);
    if (translated) throw translated;
    throw error;
  }
}

export function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new UsageError("端口须为 1–65535 之间的整数", { command: "serve" });
  }
  return Number(raw);
}

const VALID_EXPORT_STATUSES = new Set<ExportFilterStatus>([
  "all",
  "pending",
  "open",
  "clarified",
  "stale",
  "awaiting",
]);

export function parseExportFilterOptions(
  values: {
    status?: string;
    group?: string;
    applied?: string;
    severity?: string;
    assignee?: string;
    q?: string;
  },
  command = "export",
): ExportFilter | undefined {
  let status: ExportFilterStatus | undefined;
  if (values.status !== undefined) {
    const normalized = values.status.trim() as ExportFilterStatus;
    if (!VALID_EXPORT_STATUSES.has(normalized)) {
      throw new UsageError(
        `无效的 --status：${values.status}（须为 all/pending/open/clarified/stale/awaiting 之一）`,
        { command },
      );
    }
    status = normalized;
  }
  let applied: boolean | undefined;
  if (values.applied !== undefined) {
    const normalized = values.applied.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") applied = true;
    else if (normalized === "false" || normalized === "0") applied = false;
    else throw new UsageError("--applied 须为 true 或 false", { command });
  }
  const group = values.group?.trim() || undefined;
  const severity = values.severity?.trim() || undefined;
  const assignee = values.assignee?.trim() || undefined;
  const q = values.q?.trim() || undefined;
  if (!status && !group && applied === undefined && !severity && !assignee && !q) return undefined;
  return { status, group, applied, severity, assignee, q };
}

export function parseListSortAndLimit(values: { sort?: string; limit?: string }): {
  sort?: SortOrder;
  limit?: number;
} {
  let sort: SortOrder | undefined;
  if (values.sort !== undefined) {
    const normalized = values.sort.trim() as SortOrder;
    if (!(SORT_ORDERS as readonly string[]).includes(normalized)) {
      throw new UsageError(`无效的 --sort：${values.sort}（须为 ${SORT_ORDERS.join("/")} 之一）`, {
        command: "list",
      });
    }
    sort = normalized;
  }
  let limit: number | undefined;
  if (values.limit !== undefined) {
    if (!/^[1-9]\d*$/.test(values.limit.trim()) || Number(values.limit) > 500) {
      throw new UsageError("--limit 须为 1–500 之间的正整数", { command: "list" });
    }
    limit = Number(values.limit.trim());
  }
  return { sort, limit };
}

const VALID_EXPORT_FORMATS = new Set<ExportFormat>(["md", "json", "csv", "html"]);

export function parseExportFormat(raw: string | undefined): ExportFormat {
  if (raw === undefined) return "md";
  const normalized = raw.trim().toLowerCase() as ExportFormat;
  if (!VALID_EXPORT_FORMATS.has(normalized)) {
    throw new UsageError(`无效的 --format：${raw}（须为 md/json/csv/html 之一）`, {
      command: "export",
    });
  }
  return normalized;
}
