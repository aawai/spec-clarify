import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { generatePassword, hashPassword } from "./auth.js";
import type { SkillInstallResult } from "./cli/skill.js";
import { DEFAULT_CONFIG_FILE, loadProjectConfig } from "./project.js";
import { openDatabase } from "./store/database.js";
import { UserStore } from "./store/users.js";

export class InitUsageError extends Error {}
export class InitCancelledError extends Error {}

export const DEFAULT_REVIEW_PATH = "docs/review.md";
export const DEFAULT_DOCUMENTS = ["docs/**/*.md"] as const;

export interface McpServerConfigOptions {
  allowWrite: boolean;
  config?: string;
  absolute: boolean;
  cliPath: string;
  cwd?: string;
}

export interface McpServerEntry {
  command: string;
  args: string[];
}

export function buildMcpServerConfig(options: McpServerConfigOptions): McpServerEntry {
  if (options.absolute) {
    const configPath = resolve(options.cwd ?? process.cwd(), options.config ?? DEFAULT_CONFIG_FILE);
    return {
      command: process.execPath,
      args: [options.cliPath, "mcp", ...(options.allowWrite ? ["--write"] : []), "-c", configPath],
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
      ...(options.config ? ["-c", options.config] : []),
    ],
  };
}

export function buildMcpConfigJson(options: McpServerConfigOptions): string {
  return JSON.stringify(
    {
      mcpServers: {
        "spec-clarify": buildMcpServerConfig(options),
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
  "data/",
  "/data/",
  "data",
  "/data",
  "*.db",
  "*.db*",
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
  withSkill: boolean;
  skillTarget?: string;
}

export interface InitContext {
  configFile: string;
  configPath?: string;
  root: string;
  defaultTitle: string;
  gitignorePath: string;
  existingGitignore?: string;
  alreadyIgnored: boolean;
  explicitTitle?: string;
  explicitDocuments?: string[];
  explicitReview?: { full: string; rel: string };
  withSkill: boolean;
  skillTarget?: string;
}

export interface InitAnswers {
  title: string;
  documents: string[];
  review: { full: string; rel: string };
  updateGitignore: boolean;
  installSkill: boolean;
  adminAccount?: { username: string; displayName: string };
}

export type InitAdminResult =
  | { status: "created"; username: string; displayName: string; password: string }
  | { status: "exists"; username: string };

export interface InitResult {
  configFile: string;
  title: string;
  documents: string[];
  assets?: string[];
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
    ? options.documents.map((pattern) => {
        const trimmed = pattern.trim();
        if (!trimmed) throw new InitUsageError("--documents 不能为空");
        return trimmed;
      })
    : undefined;

  const root = dirname(configFile);
  const explicitReview =
    options.review !== undefined ? validateReviewPath(root, options.review.trim()) : undefined;

  const gitignorePath = join(root, ".gitignore");
  const existingGitignore = existsSync(gitignorePath)
    ? await readFile(gitignorePath, "utf8")
    : undefined;
  const alreadyIgnored =
    existingGitignore !== undefined && gitignoreCoversDatabase(existingGitignore);

  return {
    configFile,
    configPath: options.configPath,
    root,
    defaultTitle: basename(root) || "规格澄清",
    gitignorePath,
    existingGitignore,
    alreadyIgnored,
    explicitTitle: options.title?.trim(),
    explicitDocuments,
    explicitReview,
    withSkill: options.withSkill,
    skillTarget: options.skillTarget,
  };
}

export function defaultInitAnswers(ctx: InitContext): InitAnswers {
  return {
    title: ctx.explicitTitle ?? ctx.defaultTitle,
    documents: ctx.explicitDocuments ?? [...DEFAULT_DOCUMENTS],
    review: ctx.explicitReview ?? validateReviewPath(ctx.root, DEFAULT_REVIEW_PATH),
    updateGitignore: false,
    installSkill: ctx.withSkill,
  };
}

export async function executeInit(
  ctx: InitContext,
  answers: InitAnswers,
  installSkillFn: (rawTarget?: string) => Promise<SkillInstallResult>,
): Promise<InitResult> {
  const schemaRef = findLocalConfigSchema(ctx.root);
  const assets = deriveDefaultAssets(answers.documents);
  const configData: Record<string, unknown> = {
    ...(schemaRef ? { $schema: schemaRef } : {}),
    title: answers.title,
    documents: answers.documents,
    ...(assets.length ? { assets } : {}),
    reviews: [{ path: answers.review.rel }],
    severities: ["阻塞", "高", "中", "低"],
    database: "data/spec-clarify.db",
  };
  await mkdir(ctx.root, { recursive: true });
  await writeFile(ctx.configFile, `${JSON.stringify(configData, null, 2)}\n`);

  let reviewStatus: "created" | "preserved";
  if (existsSync(answers.review.full)) {
    reviewStatus = "preserved";
  } else {
    await mkdir(dirname(answers.review.full), { recursive: true });
    await writeFile(answers.review.full, STARTER_REVIEW);
    reviewStatus = "created";
  }

  let gitignoreStatus: InitResult["gitignoreStatus"];
  if (ctx.alreadyIgnored) {
    gitignoreStatus = "already_covered";
  } else if (answers.updateGitignore) {
    const block = "# spec-clarify local SQLite database\ndata/spec-clarify.db*\n";
    if (ctx.existingGitignore === undefined) {
      await writeFile(ctx.gitignorePath, block);
      gitignoreStatus = "created";
    } else {
      const separator =
        ctx.existingGitignore.length === 0
          ? ""
          : ctx.existingGitignore.endsWith("\n")
            ? "\n"
            : "\n\n";
      await writeFile(ctx.gitignorePath, `${ctx.existingGitignore}${separator}${block}`);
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
        const password = generatePassword();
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
    reviewPath: answers.review.full,
    reviewStatus,
    gitignorePath: ctx.gitignorePath,
    gitignoreStatus,
    skillResult,
    admin,
    configFlag: ctx.configPath ? ` -c ${ctx.configPath}` : "",
  };
}
