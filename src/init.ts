import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { generatePassword, hashPassword, MIN_PASSWORD_LENGTH } from "./auth.js";
import type { SkillInstallResult } from "./cli/skill.js";
import { DEFAULT_CONFIG_FILE, loadProjectConfig } from "./project.js";
import { openDatabase, openDatabaseIfExists } from "./store/database.js";
import { UserStore, validateUsername } from "./store/users.js";

export class InitUsageError extends Error {}
export class InitCancelledError extends Error {}

export const DEFAULT_REVIEW_PATH = "docs/review.md";
export const DEFAULT_DOCUMENTS = ["docs/**/*.md"] as const;

export type McpConfigFormat = "standard" | "vscode" | "codex" | "antigravity";

export interface McpServerConfigOptions {
  allowWrite: boolean;
  user?: string;
  config?: string;
  absolute: boolean;
  cliPath: string;
  cwd?: string;
  httpUrl?: string;
  token?: string;
  format?: McpConfigFormat;
  serverName?: string;
}

export interface HttpMcpConfigOptions {
  httpUrl: string;
  token?: string;
  format?: McpConfigFormat;
  serverName?: string;
}

/** Derives a safe ASCII MCP server key from the project root directory to avoid multi-project collisions. */
export function deriveMcpServerName(rootDir: string): string {
  const raw = basename(rootDir)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (!raw || raw === "spec-clarify") return "spec-clarify";
  return `spec-clarify-${raw}`;
}

export interface McpServerEntry {
  command: string;
  args: string[];
}

export function buildMcpServerConfig(options: McpServerConfigOptions): McpServerEntry {
  const userArgs = options.user?.trim() ? ["--user", options.user.trim()] : [];
  if (options.absolute) {
    const configPath = resolve(options.cwd ?? process.cwd(), options.config ?? DEFAULT_CONFIG_FILE);
    return {
      command: process.execPath,
      args: [
        options.cliPath,
        "mcp",
        ...(options.allowWrite ? ["--write"] : []),
        ...userArgs,
        "-c",
        configPath,
      ],
    };
  }
  return {
    command: "npx",
    args: [
      "--no-install",
      "--",
      "spec-clarify",
      "mcp",
      ...(options.allowWrite ? ["--write"] : []),
      ...userArgs,
      ...(options.config ? ["-c", options.config] : []),
    ],
  };
}

export function buildHttpMcpConfig(options: HttpMcpConfigOptions): string {
  const format = options.format ?? "standard";
  const httpUrl = options.httpUrl.trim();
  const serverName = options.serverName?.trim() || "spec-clarify";
  const rawToken = options.token?.trim();
  const tokenValue = rawToken || "${SPEC_CLARIFY_MCP_TOKEN}";

  if (format === "codex") {
    const lines = [
      `[mcp_servers.${serverName}]`,
      `url = ${JSON.stringify(httpUrl)}`,
      rawToken
        ? `http_headers = { Authorization = ${JSON.stringify(`Bearer ${rawToken}`)} }`
        : `bearer_token_env_var = "SPEC_CLARIFY_MCP_TOKEN"`,
    ];
    return lines.join("\n");
  }

  const headers = { Authorization: `Bearer ${tokenValue}` };
  if (format === "vscode") {
    const vscodeHeaders = {
      Authorization: `Bearer ${rawToken || "${env:SPEC_CLARIFY_MCP_TOKEN}"}`,
    };
    return JSON.stringify(
      {
        servers: {
          [serverName]: { type: "http", url: httpUrl, headers: vscodeHeaders },
        },
      },
      null,
      2,
    );
  }
  if (format === "antigravity") {
    return JSON.stringify(
      {
        mcpServers: {
          [serverName]: { url: httpUrl, headers },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: { type: "http", url: httpUrl, headers },
      },
    },
    null,
    2,
  );
}

export function buildMcpConfigJson(options: McpServerConfigOptions): string {
  const format = options.format ?? "standard";
  const httpUrl = options.httpUrl?.trim();
  const serverName = options.serverName?.trim() || "spec-clarify";

  if (httpUrl) {
    return buildHttpMcpConfig({
      httpUrl,
      token: options.token,
      format,
      serverName,
    });
  }

  const entry = buildMcpServerConfig(options);
  if (format === "codex") {
    return [
      `[mcp_servers.${serverName}]`,
      `command = ${JSON.stringify(entry.command)}`,
      `args = ${JSON.stringify(entry.args)}`,
    ].join("\n");
  }
  if (format === "vscode") {
    return JSON.stringify(
      {
        servers: {
          [serverName]: { type: "stdio", ...entry },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: entry,
      },
    },
    null,
    2,
  );
}

const STARTER_REVIEW = `# 需求审核

> 本文件由 \`spec-clarify init\` 生成。请将示例条目替换为实际待澄清问题，条目编号发布后请勿改动或复用。

## 示例

### EX1 示例待澄清项

- 严重度：中
- 建议：确认预期行为后更新需求文档

在此描述待确认的需求歧义、冲突或遗漏点，可直接引用源文档行号（例如 \`docs/prd.md:12\`，正式引用时请不要用反引号包裹；若使用裸 \`:12\` 简写，须在上方补充 \`- 文档：docs/prd.md\` 元数据）。
`;

const GITIGNORE_DB_PATTERNS = new Set([
  "data/spec-clarify.db*",
  "/data/spec-clarify.db*",
  "data/spec-clarify.db",
  "/data/spec-clarify.db",
  "**/spec-clarify.db*",
  "**/spec-clarify.db",
  "data/",
  "/data/",
  "data",
  "/data",
  "*.db",
  "*.db*",
  "**/*.db",
  "**/*.db*",
]);

function toPosix(filePath: string): string {
  return sep === "/" ? filePath : filePath.split(sep).join(posix.sep);
}

function findLocalConfigSchema(root: string): string | undefined {
  let dir = resolve(root);
  for (let depth = 0; depth <= 5; depth += 1) {
    const candidate = join(dir, "node_modules", "spec-clarify", "dist", "config.schema.json");
    if (existsSync(candidate)) {
      const rel = toPosix(relative(root, candidate));
      return rel.startsWith(".") ? rel : `./${rel}`;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export function validateReviewPath(root: string, reviewArg: string): { full: string; rel: string } {
  const trimmed = reviewArg.trim();
  if (!trimmed) {
    throw new InitUsageError("--review 不能为空");
  }
  const full = resolve(root, trimmed);
  const rel = toPosix(relative(root, full));
  if (!rel || rel === "." || rel === ".." || rel.startsWith("../")) {
    throw new InitUsageError(`--review 路径须位于配置目录内：${trimmed}`);
  }
  return { full, rel };
}

export function parseDocumentsInput(raw: string): string[] {
  const parsed = raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
  return parsed.length ? parsed : [...DEFAULT_DOCUMENTS];
}

const GLOB_META = /[*?[{]/;

/**
 * Derives default `assets` globs from concrete non-root directory prefixes of `documents`.
 * Never emits a project-root wildcard for root-level patterns like `*.md` or `prd.md`.
 */
export function deriveDefaultAssets(documents: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const rawPattern of documents) {
    const normalized = rawPattern.trim().replaceAll("\\", "/").replace(/^\.\//, "");
    if (!normalized || normalized.startsWith("/")) continue;
    let dir: string;
    if (!GLOB_META.test(normalized)) {
      dir = posix.dirname(posix.normalize(normalized));
    } else {
      const segments = normalized.split("/");
      const staticPrefix: string[] = [];
      for (const segment of segments) {
        if (!segment || segment === ".") continue;
        if (GLOB_META.test(segment)) break;
        staticPrefix.push(segment);
      }
      dir = staticPrefix.length ? posix.normalize(staticPrefix.join("/")) : ".";
    }
    if (!dir || dir === "." || dir === ".." || dir.startsWith("../")) continue;
    dirs.add(dir);
  }
  const sorted = [...dirs].sort();
  return sorted
    .filter((dir) => !sorted.some((parent) => parent !== dir && dir.startsWith(`${parent}/`)))
    .map((dir) => `${dir}/**/*`);
}

function gitignoreCoversDatabase(content: string): boolean {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line !== "" && !line.startsWith("#") && GITIGNORE_DB_PATTERNS.has(line));
}

export interface PrepareInitOptions {
  cwd: string;
  configPath?: string;
  title?: string;
  review?: string;
  documents?: string[];
  assets?: string[];
  severities?: string[];
  database?: string;
  updateGitignore?: boolean;
  withSkill: boolean;
  skillTarget?: string;
  adminAccount?: { username: string; displayName: string; password?: string };
}

export interface InitContext {
  configFile: string;
  configPath?: string;
  root: string;
  defaultTitle: string;
  gitignorePath: string;
  existingGitignore?: string;
  alreadyIgnored: boolean;
  existingUsernames: ReadonlySet<string>;
  explicitTitle?: string;
  explicitDocuments?: string[];
  explicitAssets?: string[];
  explicitSeverities?: string[];
  explicitDatabase?: string;
  explicitUpdateGitignore?: boolean;
  explicitReview?: { full: string; rel: string };
  explicitAdmin?: { username: string; displayName: string; password?: string };
  withSkill: boolean;
  skillTarget?: string;
}

export interface InitAnswers {
  title: string;
  documents: string[];
  assets?: string[];
  severities?: string[];
  database?: string;
  review: { full: string; rel: string };
  updateGitignore: boolean;
  installSkill: boolean;
  adminAccount?: { username: string; displayName: string; password?: string };
}

export type InitAdminResult =
  | { status: "created"; username: string; displayName: string; password: string }
  | { status: "exists"; username: string };

export interface InitResult {
  configFile: string;
  title: string;
  documents: string[];
  assets?: string[];
  database: string;
  reviewPath: string;
  reviewStatus: "created" | "preserved";
  gitignorePath: string;
  gitignoreStatus: "created" | "updated" | "already_covered" | "skipped";
  skillResult?: SkillInstallResult;
  admin?: InitAdminResult;
  configFlag: string;
}

export async function prepareInitContext(options: PrepareInitOptions): Promise<InitContext> {
  const configFile = resolve(options.cwd, options.configPath ?? DEFAULT_CONFIG_FILE);
  if (existsSync(configFile)) {
    throw new Error(`配置文件已存在：${configFile}，未覆盖`);
  }
  if (options.title !== undefined && !options.title.trim()) {
    throw new InitUsageError("--title 不能为空");
  }
  if (options.review !== undefined && !options.review.trim()) {
    throw new InitUsageError("--review 不能为空");
  }
  const explicitDocuments = options.documents?.length
    ? options.documents.flatMap((pattern) => {
        const items = pattern
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean);
        if (!items.length) throw new InitUsageError("--documents 不能为空");
        return items;
      })
    : undefined;
  const explicitAssets = options.assets?.length
    ? options.assets.flatMap((pattern) =>
        pattern
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean),
      )
    : undefined;
  const explicitSeverities = options.severities?.length
    ? options.severities.map((s) => s.trim()).filter(Boolean)
    : undefined;
  const explicitDatabase = options.database?.trim() || undefined;
  if (options.database !== undefined && !explicitDatabase) {
    throw new InitUsageError("--database 不能为空");
  }

  let explicitAdmin: { username: string; displayName: string; password?: string } | undefined;
  if (options.adminAccount) {
    let username: string;
    try {
      username = validateUsername(options.adminAccount.username);
    } catch (error) {
      throw new InitUsageError(error instanceof Error ? error.message : String(error));
    }
    const displayName = options.adminAccount.displayName.trim() || "管理员";
    const password = options.adminAccount.password;
    if (
      password !== undefined &&
      (password.length < MIN_PASSWORD_LENGTH || password.length > 200)
    ) {
      throw new InitUsageError(`管理员密码长度须为 ${MIN_PASSWORD_LENGTH}–200 位`);
    }
    explicitAdmin = { username, displayName, ...(password !== undefined ? { password } : {}) };
  }

  const root = dirname(configFile);
  const explicitReview =
    options.review !== undefined ? validateReviewPath(root, options.review.trim()) : undefined;

  const gitignorePath = join(root, ".gitignore");
  const existingGitignore = existsSync(gitignorePath)
    ? await readFile(gitignorePath, "utf8")
    : undefined;
  const alreadyIgnored =
    existingGitignore !== undefined && gitignoreCoversDatabase(existingGitignore);

  const dbPath = resolve(root, explicitDatabase ?? "data/spec-clarify.db");
  const existingUsernames = new Set<string>();
  const existingClient = await openDatabaseIfExists(dbPath);
  if (existingClient) {
    try {
      for (const user of await new UserStore(existingClient).list()) {
        existingUsernames.add(user.username.toLowerCase());
      }
    } finally {
      existingClient.close();
    }
  }

  return {
    configFile,
    configPath: options.configPath,
    root,
    defaultTitle: basename(root) || "规格澄清",
    gitignorePath,
    existingGitignore,
    alreadyIgnored,
    existingUsernames,
    explicitTitle: options.title?.trim(),
    explicitDocuments,
    explicitAssets,
    explicitSeverities,
    explicitDatabase,
    explicitUpdateGitignore: options.updateGitignore,
    explicitReview,
    explicitAdmin,
    withSkill: options.withSkill,
    skillTarget: options.skillTarget,
  };
}

export function defaultInitAnswers(ctx: InitContext): InitAnswers {
  return {
    title: ctx.explicitTitle ?? ctx.defaultTitle,
    documents: ctx.explicitDocuments ?? [...DEFAULT_DOCUMENTS],
    ...(ctx.explicitAssets ? { assets: ctx.explicitAssets } : {}),
    ...(ctx.explicitSeverities ? { severities: ctx.explicitSeverities } : {}),
    ...(ctx.explicitDatabase ? { database: ctx.explicitDatabase } : {}),
    review: ctx.explicitReview ?? validateReviewPath(ctx.root, DEFAULT_REVIEW_PATH),
    updateGitignore: ctx.explicitUpdateGitignore ?? false,
    installSkill: ctx.withSkill,
    ...(ctx.explicitAdmin ? { adminAccount: ctx.explicitAdmin } : {}),
  };
}

export async function executeInit(
  ctx: InitContext,
  answers: InitAnswers,
  installSkillFn: (rawTarget?: string) => Promise<SkillInstallResult>,
): Promise<InitResult> {
  if (answers.adminAccount) {
    try {
      answers.adminAccount.username = validateUsername(answers.adminAccount.username);
    } catch (error) {
      throw new InitUsageError(error instanceof Error ? error.message : String(error));
    }
  }
  const schemaRef = findLocalConfigSchema(ctx.root);
  const assets = answers.assets ?? deriveDefaultAssets(answers.documents);
  const database = answers.database ?? "data/spec-clarify.db";
  const severities = answers.severities ?? ["阻塞", "高", "中", "低"];
  const configData: Record<string, unknown> = {
    ...(schemaRef ? { $schema: schemaRef } : {}),
    title: answers.title,
    documents: answers.documents,
    ...(assets.length ? { assets } : {}),
    reviews: [{ path: answers.review.rel }],
    severities,
    database,
  };

  // Track newly created/modified files so a late failure rolls back cleanly without leftovers.
  const createdFiles: string[] = [];
  let gitignoreTouched = false;

  try {
    await mkdir(ctx.root, { recursive: true });
    await writeFile(ctx.configFile, `${JSON.stringify(configData, null, 2)}\n`);
    createdFiles.push(ctx.configFile);

    let reviewStatus: "created" | "preserved";
    if (existsSync(answers.review.full)) {
      reviewStatus = "preserved";
    } else {
      await mkdir(dirname(answers.review.full), { recursive: true });
      await writeFile(answers.review.full, STARTER_REVIEW);
      createdFiles.push(answers.review.full);
      reviewStatus = "created";
    }

    let gitignoreStatus: InitResult["gitignoreStatus"];
    if (ctx.alreadyIgnored) {
      gitignoreStatus = "already_covered";
    } else if (answers.updateGitignore) {
      const dbPattern = database.startsWith("/") ? "data/spec-clarify.db*" : `${database}*`;
      const block = `# spec-clarify local SQLite database\n${dbPattern}\n`;
      if (ctx.existingGitignore === undefined) {
        await writeFile(ctx.gitignorePath, block);
        createdFiles.push(ctx.gitignorePath);
        gitignoreStatus = "created";
      } else {
        const separator =
          ctx.existingGitignore.length === 0
            ? ""
            : ctx.existingGitignore.endsWith("\n")
              ? "\n"
              : "\n\n";
        await writeFile(ctx.gitignorePath, `${ctx.existingGitignore}${separator}${block}`);
        gitignoreTouched = true;
        gitignoreStatus = "updated";
      }
    } else {
      gitignoreStatus = "skipped";
    }

    let skillResult: SkillInstallResult | undefined;
    if (answers.installSkill) {
      skillResult = await installSkillFn(ctx.skillTarget);
    }

    let admin: InitAdminResult | undefined;
    if (answers.adminAccount) {
      const loadedConfig = await loadProjectConfig(ctx.configFile);
      const client = await openDatabase(loadedConfig.databasePath);
      try {
        const users = new UserStore(client);
        if (await users.byUsername(answers.adminAccount.username)) {
          admin = { status: "exists", username: answers.adminAccount.username };
        } else {
          const password = answers.adminAccount.password ?? generatePassword();
          await users.create({
            username: answers.adminAccount.username,
            displayName: answers.adminAccount.displayName,
            role: "admin",
            passwordHash: await hashPassword(password),
          });
          admin = {
            status: "created",
            username: answers.adminAccount.username,
            displayName: answers.adminAccount.displayName,
            password,
          };
        }
      } finally {
        client.close();
      }
    }

    return {
      configFile: ctx.configFile,
      title: answers.title,
      documents: answers.documents,
      ...(assets.length ? { assets } : {}),
      database,
      reviewPath: answers.review.full,
      reviewStatus,
      gitignorePath: ctx.gitignorePath,
      gitignoreStatus,
      skillResult,
      admin,
      configFlag: ctx.configPath ? ` -c ${ctx.configPath}` : "",
    };
  } catch (error) {
    // Roll back any newly created/updated files to guarantee atomic init on failure.
    if (gitignoreTouched && ctx.existingGitignore !== undefined) {
      await writeFile(ctx.gitignorePath, ctx.existingGitignore).catch(() => {});
    }
    for (const file of createdFiles.reverse()) {
      await rm(file, { force: true }).catch(() => {});
    }
    throw error;
  }
}
