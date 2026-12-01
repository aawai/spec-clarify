import { writeFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { render, Text } from "ink";
import { generatePassword, hashPassword } from "../auth.js";
import { renderExport } from "../export.js";
import {
  defaultInitAnswers,
  executeInit,
  type InitAnswers,
  InitCancelledError,
  type InitContext,
  InitUsageError,
  prepareInitContext,
} from "../init.js";
import {
  DEFAULT_CONFIG_FILE,
  loadProjectConfig,
  loadWorkspace,
  type ProjectConfig,
  SourceError,
} from "../project.js";
import { openDatabase } from "../store/database.js";
import { EntryStore } from "../store/entries.js";
import { isRole, ROLES, UserStore } from "../store/users.js";
import { resolvePackageVersion } from "../version.js";
import { createApp } from "../web/app.js";
import { type ParsedCliArgs, parsePort, suggestCommand, UsageError } from "./args.js";
import { COMMAND_HELP } from "./help-data.js";
import { printView } from "./render.js";
import { checkSkill, installSkill } from "./skill.js";
import { SYMBOLS } from "./ui/theme.js";
import { getLanAddresses } from "./ui/width.js";
import { CheckView } from "./views/CheckView.js";
import { RuntimeErrorView, UsageErrorView } from "./views/ErrorView.js";
import { ExportView } from "./views/ExportView.js";
import { CommandHelpView, GlobalHelpView } from "./views/HelpView.js";
import { InitSummaryView } from "./views/InitSummaryView.js";
import { InitWizard } from "./views/InitWizard.js";
import {
  type ResolutionFailureItem,
  ResolutionFailureView,
  type ResolutionSuccessItem,
  ResolutionSuccessView,
} from "./views/ResolutionView.js";
import { ServeBannerView, ServeShutdownView } from "./views/ServeView.js";
import { SkillCheckView, SkillInstallView, SkillLegacyWarningView } from "./views/SkillView.js";
import {
  UserCreatedView,
  UserListView,
  UserPasswordResetView,
  UserUpdatedView,
} from "./views/UserView.js";

async function withStores<T>(
  config: ProjectConfig,
  run: (stores: { entries: EntryStore; users: UserStore }) => Promise<T>,
): Promise<T> {
  const client = await openDatabase(config.databasePath);
  try {
    return await run({ entries: new EntryStore(client), users: new UserStore(client) });
  } finally {
    client.close();
  }
}

export interface RunInitWizardOptions {
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  stderr?: NodeJS.WriteStream;
  version?: string;
}

export async function runInitWizardSession(
  ctx: InitContext,
  options: RunInitWizardOptions = {},
): Promise<InitAnswers> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const version = options.version ?? resolvePackageVersion();

  let result: InitAnswers | undefined;
  let cancelled = false;

  const instance = render(
    <InitWizard
      version={version}
      ctx={ctx}
      onComplete={(answers) => {
        result = answers;
      }}
      onCancel={() => {
        cancelled = true;
      }}
    />,
    { stdin, stdout, stderr, exitOnCtrlC: false, interactive: Boolean(stdout.isTTY) },
  );

  const handleEof = () => {
    if (!result) {
      cancelled = true;
      instance.unmount();
    }
  };
  stdin.once("end", handleEof);
  stdin.once("close", handleEof);

  try {
    await instance.waitUntilExit();
  } finally {
    stdin.off("end", handleEof);
    stdin.off("close", handleEof);
    instance.unmount();
  }

  if (cancelled || !result) {
    throw new InitCancelledError("已取消初始化");
  }
  return result;
}

function renderHelp(targetCommand?: string): void {
  const version = resolvePackageVersion();
  if (!targetCommand) {
    printView(<GlobalHelpView version={version} />);
    return;
  }
  const spec = COMMAND_HELP[targetCommand];
  if (!spec) {
    throw new UsageError(`无效命令：${targetCommand}`, {
      suggestion: suggestCommand(targetCommand),
    });
  }
  printView(<CommandHelpView version={version} spec={spec} />);
}

export async function runUiCommand(parsed: ParsedCliArgs): Promise<void> {
  const { values, positionals } = parsed;
  const [command, ...args] = positionals;

  if (command === "help") {
    renderHelp(args[0]);
    return;
  }

  if (values.help || !command) {
    renderHelp(command);
    return;
  }

  const configPath = values.config ?? DEFAULT_CONFIG_FILE;
  const configFlag = values.config ? ` -c ${values.config}` : "";
  const getConfig = () => loadProjectConfig(configPath);

  switch (command) {
    case "init": {
      try {
        const ctx = await prepareInitContext({
          cwd: process.cwd(),
          configPath: values.config,
          title: values.title,
          review: values.review,
          documents: values.documents,
          withSkill: Boolean(values["with-skill"]),
          skillTarget: values.target,
        });
        const interactive = !values.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY);
        const answers = interactive ? await runInitWizardSession(ctx) : defaultInitAnswers(ctx);
        const result = await executeInit(ctx, answers, installSkill);
        printView(<InitSummaryView result={result} />);
      } catch (error) {
        if (error instanceof InitUsageError) {
          throw new UsageError(error.message, { command: "init" });
        }
        if (error instanceof InitCancelledError) {
          printView(
            <Text dimColor>{`${SYMBOLS.dotOff} 已取消初始化，未写入任何文件。`}</Text>,
            process.stdout,
          );
          process.exitCode = 130;
          return;
        }
        throw error;
      }
      return;
    }

    case "check": {
      const config = await getConfig();
      const workspace = await loadWorkspace(config);
      printView(<CheckView config={config} configPath={configPath} workspace={workspace} />);
      return;
    }

    case "export": {
      const config = await getConfig();
      const { review, reviews } = await loadWorkspace(config);
      const markdown = await withStores(config, async ({ entries }) =>
        renderExport({
          title: config.title,
          sources: reviews.map((doc) => doc.path),
          review,
          entries: await entries.all(),
          activity: await entries.activity(),
          resolutions: await entries.allResolutions(),
          generatedAt: new Date(),
        }),
      );
      if (values.output) {
        await writeFile(values.output, markdown);
        printView(
          <ExportView
            outputPath={values.output}
            itemCount={review.items.length}
            byteLength={Buffer.byteLength(markdown, "utf8")}
          />,
          process.stderr,
        );
      } else {
        process.stdout.write(markdown);
      }
      return;
    }

    case "ack":
    case "reopen": {
      const ids = args.map((id) => id.trim()).filter(Boolean);
      if (!ids.length) {
        throw new UsageError("请至少指定一个条目编号", { command });
      }
      let clarificationId: number | undefined;
      if (values.clarification !== undefined) {
        if (ids.length > 1) {
          throw new UsageError("--clarification 仅支持单个条目编号", { command });
        }
        if (!/^[1-9]\d*$/.test(values.clarification)) {
          throw new UsageError("--clarification 须为正整数", { command });
        }
        clarificationId = Number(values.clarification);
      }
      const config = await getConfig();
      const { review } = await loadWorkspace(config);
      const itemById = new Map(review.items.map((item) => [item.id, item]));
      const unknown = ids.filter((id) => !itemById.has(id));
      if (unknown.length) {
        throw new UsageError(`条目不存在：${unknown.join("、")}`, { command });
      }
      const action = command === "ack" ? "applied" : "reopened";
      const actor = values.by?.trim() || "cli";
      const note = values.note?.trim() ?? "";

      const succeeded: ResolutionSuccessItem[] = [];
      const failed: ResolutionFailureItem[] = [];

      await withStores(config, async ({ entries }) => {
        for (const itemId of ids) {
          const outcome = await entries.resolve({
            itemId,
            action,
            actor,
            note,
            clarificationId,
            itemDigest: itemById.get(itemId)?.digest,
          });
          if (outcome.ok) {
            succeeded.push({
              itemId,
              clarificationId: outcome.resolution.clarificationId,
            });
          } else if (outcome.reason === "no_clarification") {
            failed.push({ itemId, message: "条目尚未澄清" });
          } else if (outcome.reason === "stale_item") {
            failed.push({
              itemId,
              message: "条目内容已变更（需复核），请待重新确认澄清后再操作",
            });
          } else {
            failed.push({
              itemId,
              message: `最新澄清已更新为 #${outcome.latest.id}（${outcome.latest.author.displayName}），请核对`,
            });
          }
        }
      });

      if (succeeded.length > 0) {
        printView(
          <ResolutionSuccessView
            action={action}
            items={succeeded}
            actor={values.by?.trim()}
            note={note || undefined}
            totalRequested={ids.length}
          />,
          process.stdout,
        );
      }
      if (failed.length > 0) {
        printView(<ResolutionFailureView items={failed} />, process.stderr);
        process.exitCode = 1;
      }
      return;
    }

    case "skill": {
      const [action] = args;
      if (action === "install") {
        const result = await installSkill(values.target);
        printView(<SkillInstallView result={result} />, process.stdout);
        if (result.legacyDir) {
          printView(<SkillLegacyWarningView legacyDir={result.legacyDir} />, process.stderr);
        }
        return;
      }
      if (action === "check") {
        const result = await checkSkill(values.target);
        if (result.legacyDir) {
          printView(<SkillLegacyWarningView legacyDir={result.legacyDir} />, process.stderr);
        }
        if (result.status === "up_to_date") {
          printView(<SkillCheckView result={result} />, process.stdout);
        } else {
          printView(<SkillCheckView result={result} />, process.stderr);
          process.exitCode = 1;
        }
        return;
      }
      throw new UsageError(`无效的 skill 子命令：${action ?? ""}`, { command: "skill" });
    }

    case "serve": {
      const config = await getConfig();
      const host = values.host ?? process.env.SPEC_CLARIFY_HOST ?? "0.0.0.0";
      const port = parsePort(values.port ?? process.env.SPEC_CLARIFY_PORT ?? "3100");
      const secureCookies =
        values["secure-cookies"] ?? process.env.SPEC_CLARIFY_SECURE_COOKIES === "1";
      if (values["mcp-token"] !== undefined && !values["mcp-token"].trim()) {
        throw new UsageError("--mcp-token 不能为空", { command: "serve" });
      }
      const mcpToken =
        (values["mcp-token"] ?? process.env.SPEC_CLARIFY_MCP_TOKEN)?.trim() || undefined;
      const mcpWrite = values["mcp-write"] ?? process.env.SPEC_CLARIFY_MCP_WRITE === "1";
      const devReload = process.env.SPEC_CLARIFY_DEV_RELOAD === "1";

      // Fail at startup, not on the first request, when the sources cannot be read.
      const { review, reviews, documents, assets } = await loadWorkspace(config);
      const client = await openDatabase(config.databasePath);
      const users = new UserStore(client);
      const userCount = await users.count();
      const app = createApp({
        config,
        entries: new EntryStore(client),
        users,
        secureCookies,
        mcpToken,
        mcpWrite,
        devReload,
      });

      const version = resolvePackageVersion();
      const lanAddresses = host === "0.0.0.0" || host === "::" ? getLanAddresses() : [];

      const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
        printView(
          <ServeBannerView
            version={version}
            title={config.title}
            address={info.address}
            port={info.port}
            lanAddresses={lanAddresses}
            itemCount={review.items.length}
            groupCount={review.groups.length}
            reviewCount={reviews.length}
            sourceDocCount={documents.length - reviews.length}
            revisionCount={config.revisions.length}
            assetCount={assets.length}
            databasePath={config.databasePath}
            secureCookies={secureCookies}
            mcpEnabled={Boolean(mcpToken)}
            mcpWrite={mcpWrite}
            userCount={userCount}
            configFlag={configFlag}
            devReload={devReload}
          />,
          process.stdout,
        );
      });

      let shuttingDown = false;
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, () => {
          if (shuttingDown) return;
          shuttingDown = true;
          printView(<ServeShutdownView />, process.stdout);
          server.close(() => {
            client.close();
            process.exit(0);
          });
          if (devReload) {
            if (
              "closeAllConnections" in server &&
              typeof server.closeAllConnections === "function"
            ) {
              server.closeAllConnections();
            }
          } else if (
            "closeIdleConnections" in server &&
            typeof server.closeIdleConnections === "function"
          ) {
            server.closeIdleConnections();
          }
        });
      }
      return;
    }

    case "user": {
      const config = await getConfig();
      const [action, username, extra] = args;
      await withStores(config, async ({ users }) => {
        if (action === "list") {
          printView(<UserListView users={await users.list()} configFlag={configFlag} />);
          return;
        }
        if (!username) {
          throw new UsageError("缺少用户名", { command: "user" });
        }
        if (action === "add") {
          const role = values.role ?? "";
          if (!isRole(role)) {
            throw new UsageError(`--role 须为 ${ROLES.join("、")} 之一`, { command: "user" });
          }
          const displayName = values.name?.trim();
          if (!displayName) {
            throw new UsageError("缺少 --name <姓名>", { command: "user" });
          }
          if (await users.byUsername(username)) {
            throw new UsageError(`用户名 ${username} 已存在`, { command: "user" });
          }
          const password = generatePassword();
          await users.create({
            username,
            displayName,
            role,
            passwordHash: await hashPassword(password),
          });
          printView(
            <UserCreatedView
              username={username}
              displayName={displayName}
              role={role}
              password={password}
            />,
          );
          return;
        }
        const user = await users.byUsername(username);
        if (!user) {
          throw new UsageError(`用户不存在：${username}`, { command: "user" });
        }
        switch (action) {
          case "reset-password": {
            const password = generatePassword();
            await users.setPassword(user.id, await hashPassword(password));
            printView(<UserPasswordResetView username={username} password={password} />);
            return;
          }
          case "role": {
            const role = extra ?? "";
            if (!isRole(role)) {
              throw new UsageError(`角色须为 ${ROLES.join("、")} 之一`, { command: "user" });
            }
            await users.setRole(user.id, role);
            printView(
              <UserUpdatedView
                action={{
                  kind: "role",
                  username,
                  previousRole: user.role,
                  nextRole: role,
                }}
              />,
            );
            return;
          }
          case "disable":
          case "enable":
            await users.setDisabled(user.id, action === "disable");
            printView(<UserUpdatedView action={{ kind: action, username }} />);
            return;
          default:
            throw new UsageError(`无效的 user 子命令：${action ?? ""}`, { command: "user" });
        }
      });
      return;
    }

    default:
      throw new UsageError(`无效命令：${command}`, {
        suggestion: suggestCommand(command),
      });
  }
}

export function renderCliError(error: unknown): never {
  if (error instanceof UsageError) {
    printView(
      <UsageErrorView
        message={error.message}
        command={error.command}
        suggestion={error.suggestion}
      />,
      process.stderr,
    );
    process.exit(2);
  }

  const message = error instanceof Error ? error.message : String(error);
  const title = error instanceof SourceError ? "校验失败" : "执行失败";
  const hint =
    message.includes(DEFAULT_CONFIG_FILE) && /ENOENT|不存在|无法读取/.test(message)
      ? "可执行 npx spec-clarify init 初始化项目，或通过 -c <文件> 指定配置文件"
      : undefined;

  printView(<RuntimeErrorView title={title} message={message} hint={hint} />, process.stderr);
  process.exit(1);
}
