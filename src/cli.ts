#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { checkWorkspace } from "./check.js";
import {
  parseCliArgs,
  parseExportFilterOptions,
  UsageError,
  validateCommandOptions,
} from "./cli/args.js";
import { resolveSkillSourceDir } from "./cli/skill.js";
import { renderExport } from "./export.js";
import { buildMcpConfigJson, type McpConfigFormat } from "./init.js";
import { runStdioMcpServer } from "./mcp/server.js";
import { DEFAULT_CONFIG_FILE, loadProjectConfig, loadWorkspace } from "./project.js";
import {
  backupDatabase,
  openDatabase,
  openDatabaseIfExists,
  openInMemoryDatabase,
} from "./store/database.js";
import { EntryStore } from "./store/entries.js";
import { canComment, canResolve, type User, UserStore } from "./store/users.js";
import { resolvePackageVersion } from "./version.js";

const VALID_MCP_FORMATS = new Set<McpConfigFormat>(["standard", "vscode", "codex", "antigravity"]);

async function main(argv: string[]) {
  const parsed = parseCliArgs(argv);
  const { values, positionals } = parsed;
  const [command, ...args] = positionals;

  // Machine-readable & protocol fast paths: never load Ink or React.
  if (values.version) {
    process.stdout.write(`${resolvePackageVersion()}\n`);
    return;
  }

  validateCommandOptions(command, values);

  if (!values.help) {
    if (command === "skill" && args[0] === "path") {
      process.stdout.write(`${await resolveSkillSourceDir()}\n`);
      return;
    }

    if (command === "check" && values.json) {
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const config = await loadProjectConfig(configPath);
      const workspace = await loadWorkspace(config);
      const prd = Boolean(values.prd);
      const report = checkWorkspace(config, workspace, { prd });
      const strict = Boolean(values.strict);
      process.stdout.write(`${JSON.stringify({ configPath, strict, prd, ...report }, null, 2)}\n`);
      if (strict ? !report.strictOk : !report.ok) process.exitCode = 1;
      return;
    }

    if (command === "backup" && values.json) {
      const dest = args[0]?.trim();
      if (!dest)
        throw new UsageError("请指定备份目标路径：spec-clarify backup <目标文件>", {
          command: "backup",
        });
      const config = await loadProjectConfig(values.config ?? DEFAULT_CONFIG_FILE);
      const result = await backupDatabase(config.databasePath, dest);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    if (command === "mcp") {
      const allowWrite = Boolean(values.write);
      if (values["print-config"]) {
        const format = (values.format?.trim() ?? "standard") as McpConfigFormat;
        if (!VALID_MCP_FORMATS.has(format)) {
          throw new UsageError(
            `无效的 --format：${values.format}（须为 standard/vscode/codex/antigravity 之一）`,
            { command: "mcp" },
          );
        }
        process.stdout.write(
          `${buildMcpConfigJson({
            allowWrite,
            user: values.user?.trim() || undefined,
            config: values.config,
            absolute: Boolean(values.absolute),
            cliPath: fileURLToPath(import.meta.url),
            httpUrl: values.http,
            token: values.token,
            format,
          })}\n`,
        );
        return;
      }
      if (values.http || values.token || values.format || values.absolute) {
        throw new UsageError(
          "--http / --token / --format / --absolute 仅能配合 --print-config 使用",
          {
            command: "mcp",
          },
        );
      }
      const config = await loadProjectConfig(values.config ?? DEFAULT_CONFIG_FILE);
      const client =
        allowWrite || values.user
          ? await openDatabase(config.databasePath)
          : ((await openDatabaseIfExists(config.databasePath)) ?? (await openInMemoryDatabase()));
      try {
        const userStore = new UserStore(client);
        let boundUser: User | undefined;
        if (values.user) {
          const username = values.user.trim();
          const found = await userStore.byUsername(username);
          if (!found || found.disabled) {
            throw new UsageError(`--user 指定的账号不存在或已停用：${username}`, {
              command: "mcp",
            });
          }
          boundUser = found;
        } else if (allowWrite) {
          const commentable = (await userStore.list()).filter(
            (candidate) => !candidate.disabled && canComment(candidate.role),
          );
          if (commentable.length === 1) {
            boundUser = commentable[0];
          }
        }
        await runStdioMcpServer({ config, entries: new EntryStore(client) }, undefined, {
          transport: "stdio",
          allowWrite,
          allowResolve: allowWrite && (boundUser ? canResolve(boundUser.role) : true),
          allowComment: Boolean(allowWrite && boundUser && canComment(boundUser.role)),
          auth: boundUser ? { mode: "stdio", user: boundUser } : { mode: "stdio" },
        });
      } finally {
        client.close();
      }
      return;
    }

    if (command === "export" && !values.output) {
      const filter = parseExportFilterOptions(values);
      const config = await loadProjectConfig(values.config ?? DEFAULT_CONFIG_FILE);
      const { review, reviews } = await loadWorkspace(config);
      const client = await openDatabaseIfExists(config.databasePath);
      try {
        const entries = client ? new EntryStore(client) : undefined;
        const markdown = renderExport({
          title: config.title,
          sources: reviews.map((doc) => doc.path),
          review,
          entries: entries ? await entries.all() : [],
          activity: entries ? await entries.activity() : new Map(),
          resolutions: entries ? await entries.allResolutions() : [],
          discussionAcks: entries ? await entries.allDiscussionAcks() : [],
          generatedAt: new Date(),
          filter,
        });
        process.stdout.write(markdown);
      } finally {
        client?.close();
      }
      return;
    }
  }

  const { runUiCommand } = await import("./cli/run.js");
  await runUiCommand(parsed);
}

main(process.argv.slice(2)).catch(async (error: unknown) => {
  try {
    const { renderCliError } = await import("./cli/run.js");
    renderCliError(error);
  } catch {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
});
