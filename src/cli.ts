#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import {
  parseCliArgs,
  parseExportFilterOptions,
  parseExportFormat,
  parseListSortAndLimit,
  UsageError,
  validateCommandOptions,
} from "./cli/args.js";
import { exportProject } from "./cli/export.js";
import {
  runCheckWorkspace,
  runDiffQuery,
  runListQuery,
  runShowQuery,
  runStatusQuery,
} from "./cli/inspect.js";
import { resolveSkillSourceDir } from "./cli/skill.js";
import { buildMcpConfigJson, type McpConfigFormat } from "./init.js";
import { runStdioMcpServer } from "./mcp/server.js";
import { DEFAULT_CONFIG_FILE, loadProjectConfig } from "./project.js";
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

    if (command === "check" && values.json && !values.watch) {
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const prd = Boolean(values.prd);
      const withDb = Boolean(values["with-db"]);
      const { result: report, dbExists } = await runCheckWorkspace(configPath, { prd, withDb });
      const strict = Boolean(values.strict);
      process.stdout.write(
        `${JSON.stringify({ configPath, strict, prd, withDb, ...(withDb ? { dbExists } : {}), ...report }, null, 2)}\n`,
      );
      if (strict ? !report.strictOk : !report.ok) process.exitCode = 1;
      return;
    }

    if (command === "status" && values.json) {
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const result = await runStatusQuery(configPath);
      process.stdout.write(
        `${JSON.stringify(
          {
            projectTitle: result.projectTitle,
            summary: result.summary,
            groups: result.groups,
            removedItemIds: result.removedItemIds,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }

    if (command === "list" && values.json) {
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const filter = parseExportFilterOptions(values, "list");
      const { sort, limit } = parseListSortAndLimit(values);
      const result = await runListQuery(configPath, { ...filter, sort, limit });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    if (command === "show" && values.json) {
      const ids = args.map((id) => id.trim()).filter(Boolean);
      if (ids.length === 0) {
        throw new UsageError("请指定至少一个条目编号：spec-clarify show <编号...>", {
          command: "show",
        });
      }
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const result = await runShowQuery(configPath, ids);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.items.length === 0 && result.notFound.length > 0) process.exitCode = 1;
      return;
    }

    if (command === "diff" && values.json) {
      const configPath = values.config ?? DEFAULT_CONFIG_FILE;
      const result = await runDiffQuery(configPath, {
        path: args[0]?.trim() || undefined,
        rev: values.rev?.trim() || undefined,
        base: values.base?.trim() || undefined,
      });
      process.stdout.write(`${JSON.stringify(result.diff ?? result.documents, null, 2)}\n`);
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
        await runStdioMcpServer(
          { config, entries: new EntryStore(client), users: userStore },
          undefined,
          {
            transport: "stdio",
            allowWrite,
            allowResolve: allowWrite && (boundUser ? canResolve(boundUser.role) : true),
            allowComment: Boolean(allowWrite && boundUser && canComment(boundUser.role)),
            auth: boundUser ? { mode: "stdio", user: boundUser } : { mode: "stdio" },
          },
        );
      } finally {
        client.close();
      }
      return;
    }

    if (command === "export" && !values.output) {
      const filter = parseExportFilterOptions(values);
      const format = parseExportFormat(values.format);
      const { content } = await exportProject(values.config ?? DEFAULT_CONFIG_FILE, {
        filter,
        format,
        selfContained: Boolean(values["self-contained"]),
      });
      process.stdout.write(content);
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
