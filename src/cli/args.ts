import { parseArgs } from "node:util";

export const KNOWN_COMMANDS = [
  "init",
  "serve",
  "check",
  "export",
  "ack",
  "reopen",
  "mcp",
  "skill",
  "user",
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
  "mcp-token": { type: "string" },
  "mcp-write": { type: "boolean" },
  write: { type: "boolean" },
  clarification: { type: "string" },
  by: { type: "string" },
  note: { type: "string" },
  "print-config": { type: "boolean" },
  absolute: { type: "boolean" },
  target: { type: "string" },
  yes: { type: "boolean", short: "y" },
  title: { type: "string" },
  review: { type: "string" },
  documents: { type: "string", multiple: true },
  "with-skill": { type: "boolean" },
  name: { type: "string" },
  role: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

export interface ParsedCliArgs {
  values: {
    config?: string;
    output?: string;
    version?: boolean;
    host?: string;
    port?: string;
    "secure-cookies"?: boolean;
    "mcp-token"?: string;
    "mcp-write"?: boolean;
    write?: boolean;
    clarification?: string;
    by?: string;
    note?: string;
    "print-config"?: boolean;
    absolute?: boolean;
    target?: string;
    yes?: boolean;
    title?: string;
    review?: string;
    documents?: string[];
    "with-skill"?: boolean;
    name?: string;
    role?: string;
    help?: boolean;
  };
  positionals: string[];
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
