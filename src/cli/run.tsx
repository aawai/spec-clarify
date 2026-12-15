import { watch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { render, Text } from "ink";
import { generatePassword, hashPassword, MIN_PASSWORD_LENGTH } from "../auth.js";
import { exportProject } from "./export.js";
import {
  runCheckWorkspace,
  runDiffQuery,
  runListQuery,
  runShowQuery,
  runStatusQuery,
} from "./inspect.js";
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
import { backupDatabase, openDatabase, openDatabaseIfExists } from "../store/database.js";
import { EntryStore } from "../store/entries.js";
import { parseTokenScopes, TokenStore } from "../store/tokens.js";
import { isRole, ROLES, UserStore, validateUsername } from "../store/users.js";
import { resolvePackageVersion } from "../version.js";
import { createApp } from "../web/app.js";
import { parseTrustedOrigins } from "../web/security.js";
import {
  type ParsedCliArgs,
  parseExportFilterOptions,
  parseExportFormat,
  parseListSortAndLimit,
  parsePort,
  suggestCommand,
  UsageError,
  validateCommandOptions,
} from "./args.js";
import { COMMAND_HELP } from "./help-data.js";
import { printView } from "./render.js";
import { checkSkill, installSkill } from "./skill.js";
import { COLORS, SYMBOLS } from "./ui/theme.js";
import { getLanAddresses } from "./ui/width.js";
import { BackupView } from "./views/BackupView.js";
import { CheckView } from "./views/CheckView.js";
import { RuntimeErrorView, UsageErrorView } from "./views/ErrorView.js";
import { ExportView } from "./views/ExportView.js";
import { CommandHelpView, GlobalHelpView } from "./views/HelpView.js";
import { InitSummaryView } from "./views/InitSummaryView.js";
import { InitWizard } from "./views/InitWizard.js";
import { DiffView, ListView, ShowView, StatusView } from "./views/InspectView.js";
import {
  type ResolutionFailureItem,
  ResolutionFailureView,
  type ResolutionSuccessItem,
  ResolutionSuccessView,
} from "./views/ResolutionView.js";
import { ServeBannerView, ServeShutdownView } from "./views/ServeView.js";
import { SkillCheckView, SkillInstallView, SkillLegacyWarningView } from "./views/SkillView.js";
import { TokenCreatedView, TokenListView, TokenRevokedView } from "./views/TokenView.js";
import {
  UserCreatedView,
  UserListView,
  UserPasswordResetView,
  UserUpdatedView,
} from "./views/UserView.js";

async function withStores<T>(
  config: ProjectConfig,
  run: (stores: { entries: EntryStore; users: UserStore; tokens: TokenStore }) => Promise<T>,
): Promise<T> {
  const client = await openDatabase(config.databasePath);
  try {
    return await run({
      entries: new EntryStore(client),
      users: new UserStore(client),
      tokens: new TokenStore(client),
    });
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

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readPasswordFromStdin(command: string): Promise<string> {
  const raw = (await readAllStdin()).replace(/\r?\n$/, "");
  if (raw.length < MIN_PASSWORD_LENGTH || raw.length > 200) {
    throw new UsageError(`密码长度须为 ${MIN_PASSWORD_LENGTH}–200 位`, { command });
  }
  return raw;
}

interface ResolutionTargetSpec {
  itemId: string;
  clarificationId?: number;
  note?: string;
}

function parseResolutionToken(token: string, command: "ack" | "reopen"): ResolutionTargetSpec {
  const colonIdx = token.indexOf(":");
  if (colonIdx === -1) return { itemId: token };
  const itemId = token.slice(0, colonIdx).trim();
  const rawCid = token.slice(colonIdx + 1).trim();
  if (!itemId || !/^[1-9]\d*$/.test(rawCid)) {
    throw new UsageError(`无效的条目/澄清ID 参数：${token}（格式应为 <编号> 或 <编号>:<澄清ID>）`, {
      command,
    });
  }
  return { itemId, clarificationId: Number(rawCid) };
}

async function parseResolutionTargets(
  args: string[],
  values: ParsedCliArgs["values"],
  command: "ack" | "reopen",
): Promise<ResolutionTargetSpec[]> {
  if (values.input) {
    const raw = values.input === "-" ? await readAllStdin() : await readFile(values.input, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new UsageError("--input 内容不是合法 JSON", { command });
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new UsageError("--input 须为非空 JSON 数组", { command });
    }
    const specs: ResolutionTargetSpec[] = [];
    for (const entry of parsed) {
      if (typeof entry === "string") {
        specs.push(parseResolutionToken(entry, command));
      } else if (entry && typeof entry === "object") {
        const rawId = Reflect.get(entry, "itemId");
        const rawCid = Reflect.get(entry, "clarificationId");
        const rawNote = Reflect.get(entry, "note");
        if (typeof rawId !== "string" || !rawId.trim()) {
          throw new UsageError("--input 数组中存在缺少 itemId 的项", { command });
        }
        let cid: number | undefined;
        if (rawCid !== undefined && rawCid !== null) {
          if (typeof rawCid !== "number" || !Number.isInteger(rawCid) || rawCid < 1) {
            throw new UsageError(`条目 ${rawId} 的 clarificationId 须为正整数`, { command });
          }
          cid = rawCid;
        }
        specs.push({
          itemId: rawId.trim(),
          clarificationId: cid,
          note: typeof rawNote === "string" ? rawNote.trim() : undefined,
        });
      } else {
        throw new UsageError("--input 数组中包含无法识别的项", { command });
      }
    }
    return specs;
  }

  const tokens = args.map((id) => id.trim()).filter(Boolean);
  if (!tokens.length) {
    throw new UsageError("请至少指定一个条目编号或通过 --input 传入 JSON", { command });
  }
  let cliClarificationId: number | undefined;
  if (values.clarification !== undefined) {
    if (tokens.length > 1) {
      throw new UsageError(
        "--clarification 仅支持单个条目编号；批量指定请用 <编号>:<澄清ID> 或 --input",
        { command },
      );
    }
    if (!/^[1-9]\d*$/.test(values.clarification)) {
      throw new UsageError("--clarification 须为正整数", { command });
    }
    cliClarificationId = Number(values.clarification);
  }
  return tokens.map((token) => {
    const spec = parseResolutionToken(token, command);
    if (cliClarificationId !== undefined) {
      if (spec.clarificationId !== undefined && spec.clarificationId !== cliClarificationId) {
        throw new UsageError(`条目 ${spec.itemId} 同时指定了冲突的澄清 ID`, { command });
      }
      spec.clarificationId = cliClarificationId;
    }
    return spec;
  });
}

interface UserImportRecord {
  username: string;
  displayName: string;
  role: string;
  password?: string;
}

function parseUserImportPayload(raw: string, filePath: string): UserImportRecord[] {
  const trimmed = raw.trim();
  if (!trimmed) throw new UsageError("导入文件为空", { command: "user" });
  if (filePath.endsWith(".json") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new UsageError("JSON 导入文件解析失败", { command: "user" });
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new UsageError("JSON 导入文件须为非空数组", { command: "user" });
    }
    return parsed.map((row, idx) => {
      if (!row || typeof row !== "object") {
        throw new UsageError(`第 ${idx + 1} 项不是合法对象`, { command: "user" });
      }
      const u = Reflect.get(row, "username");
      const n = Reflect.get(row, "displayName") ?? Reflect.get(row, "name");
      const r = Reflect.get(row, "role");
      const p = Reflect.get(row, "password");
      return {
        username: typeof u === "string" ? u : "",
        displayName: typeof n === "string" ? n : "",
        role: typeof r === "string" ? r : "",
        password: typeof p === "string" && p.length > 0 ? p : undefined,
      };
    });
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const records: UserImportRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i]!.split(",").map((col) => col.trim());
    if (i === 0 && cols[0]?.toLowerCase() === "username") continue;
    records.push({
      username: cols[0] ?? "",
      displayName: cols[1] ?? "",
      role: cols[2] ?? "",
      password: cols[3] || undefined,
    });
  }
  if (!records.length) throw new UsageError("CSV 导入文件中无有效记录", { command: "user" });
  return records;
}

function writeJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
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

  validateCommandOptions(command, values);

  const configPath = values.config ?? DEFAULT_CONFIG_FILE;
  const configFlag = values.config ? ` -c ${values.config}` : "";
  const getConfig = () => loadProjectConfig(configPath);

  switch (command) {
    case "init": {
      try {
        if (values.gitignore && values["no-gitignore"]) {
          throw new UsageError("--gitignore 与 --no-gitignore 不能同时使用", { command: "init" });
        }
        const updateGitignore = values.gitignore
          ? true
          : values["no-gitignore"]
            ? false
            : undefined;
        let adminAccount: { username: string; displayName: string; password?: string } | undefined;
        if (values["admin-username"]) {
          const password = values["password-stdin"]
            ? await readPasswordFromStdin("init")
            : undefined;
          adminAccount = {
            username: values["admin-username"],
            displayName: values["admin-name"]?.trim() || "管理员",
            ...(password !== undefined ? { password } : {}),
          };
        } else if (values["admin-name"] || values["password-stdin"]) {
          throw new UsageError("--admin-name / --password-stdin 须配合 --admin-username 使用", {
            command: "init",
          });
        }
        const severities = values.severities
          ? values.severities
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
        const ctx = await prepareInitContext({
          cwd: process.cwd(),
          configPath: values.config,
          title: values.title,
          review: values.review,
          documents: values.documents,
          assets: values.assets,
          severities,
          database: values.database,
          updateGitignore,
          withSkill: Boolean(values["with-skill"]),
          skillTarget: values.target,
          adminAccount,
        });
        const interactive =
          !values.yes && !values.json && Boolean(process.stdin.isTTY && process.stdout.isTTY);
        const answers = interactive ? await runInitWizardSession(ctx) : defaultInitAnswers(ctx);
        const result = await executeInit(ctx, answers, installSkill);
        if (values.json) writeJson(result);
        else printView(<InitSummaryView result={result} />);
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
      const prd = Boolean(values.prd);
      const withDb = Boolean(values["with-db"]);
      const strict = Boolean(values.strict);
      const runOnce = async () => {
        const {
          config,
          workspace,
          result: report,
          dbExists,
        } = await runCheckWorkspace(configPath, {
          prd,
          withDb,
        });
        if (values.json) {
          writeJson({
            configPath,
            strict,
            prd,
            withDb,
            ...(withDb ? { dbExists } : {}),
            ...report,
          });
        } else {
          printView(
            <CheckView
              config={config}
              configPath={configPath}
              workspace={workspace}
              result={report}
              strict={strict}
            />,
          );
          if (withDb && !dbExists) {
            printView(
              <Text dimColor>
                {`${SYMBOLS.info} 数据库尚不存在（${config.databasePath}），已跳过数据库比对检查。`}
              </Text>,
              process.stderr,
            );
          }
        }
        return strict ? report.strictOk : report.ok;
      };

      if (values.watch) {
        if (values.json) {
          throw new UsageError("--watch 与 --json 不能同时使用", { command: "check" });
        }
        const watchDir = dirname(resolve(configPath));
        const runWatchCycle = async () => {
          if (process.stdout.isTTY) process.stdout.write("\x1bc");
          try {
            const ok = await runOnce();
            process.exitCode = ok ? 0 : 1;
          } catch (err) {
            renderCliError(err);
          }
          printView(
            <Text dimColor>{`${SYMBOLS.info} 正在监听 ${watchDir} 变更（按 Ctrl+C 退出）…`}</Text>,
            process.stderr,
          );
        };
        await runWatchCycle();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let running = false;
        let pending = false;
        const trigger = () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(async () => {
            timer = undefined;
            if (running) {
              pending = true;
              return;
            }
            running = true;
            try {
              await runWatchCycle();
            } finally {
              running = false;
              if (pending) {
                pending = false;
                trigger();
              }
            }
          }, 200);
        };
        const watcher = watch(watchDir, { recursive: true }, (_event, filename) => {
          if (
            filename &&
            (filename.includes(".git") ||
              filename.endsWith(".db") ||
              filename.endsWith(".db-wal") ||
              filename.endsWith(".db-shm"))
          ) {
            return;
          }
          trigger();
        });
        await new Promise<void>((resolveDone) => {
          const stop = () => {
            if (timer) clearTimeout(timer);
            watcher.close();
            resolveDone();
          };
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
        });
        return;
      }

      const ok = await runOnce();
      if (!ok) process.exitCode = 1;
      return;
    }

    case "status": {
      const result = await runStatusQuery(configPath);
      if (values.json) {
        writeJson({
          projectTitle: result.projectTitle,
          summary: result.summary,
          groups: result.groups,
          removedItemIds: result.removedItemIds,
        });
      } else {
        printView(<StatusView result={result} />, process.stdout);
      }
      return;
    }

    case "list": {
      const filter = parseExportFilterOptions(values, "list");
      const { sort, limit } = parseListSortAndLimit(values);
      const result = await runListQuery(configPath, { ...filter, sort, limit });
      if (values.json) {
        writeJson(result);
      } else {
        printView(<ListView result={result} />, process.stdout);
      }
      return;
    }

    case "show": {
      const ids = args.map((id) => id.trim()).filter(Boolean);
      if (ids.length === 0) {
        throw new UsageError("请指定至少一个条目编号：spec-clarify show <编号...>", {
          command: "show",
        });
      }
      const result = await runShowQuery(configPath, ids);
      if (values.json) {
        writeJson(result);
      } else {
        if (result.items.length > 0) {
          printView(<ShowView items={result.items} />, process.stdout);
        }
        if (result.notFound.length > 0) {
          printView(
            <Text color={COLORS.warning}>
              {`${SYMBOLS.fail} 未找到条目：${result.notFound.join("、")}`}
            </Text>,
            process.stderr,
          );
        }
      }
      if (result.items.length === 0 && result.notFound.length > 0) process.exitCode = 1;
      return;
    }

    case "diff": {
      const result = await runDiffQuery(configPath, {
        path: args[0]?.trim() || undefined,
        rev: values.rev?.trim() || undefined,
        base: values.base?.trim() || undefined,
      });
      if (values.json) {
        writeJson(result.diff ?? result.documents);
      } else {
        printView(<DiffView diff={result.diff} documents={result.documents} />, process.stdout);
      }
      return;
    }

    case "backup": {
      const dest = args[0]?.trim();
      if (!dest) {
        throw new UsageError("请指定备份目标路径：spec-clarify backup <目标文件>", {
          command: "backup",
        });
      }
      const config = await getConfig();
      const result = await backupDatabase(config.databasePath, dest);
      if (values.json) {
        writeJson(result);
      } else {
        printView(
          <BackupView
            source={result.source}
            destination={result.destination}
            bytes={result.bytes}
          />,
          process.stdout,
        );
      }
      return;
    }

    case "export": {
      const filter = parseExportFilterOptions(values);
      const format = parseExportFormat(values.format);
      const { content, itemCount } = await exportProject(configPath, {
        filter,
        format,
        selfContained: Boolean(values["self-contained"]),
      });
      if (values.output) {
        await mkdir(dirname(values.output), { recursive: true });
        await writeFile(values.output, content);
        printView(
          <ExportView
            outputPath={values.output}
            itemCount={itemCount}
            byteLength={Buffer.byteLength(content, "utf8")}
          />,
          process.stderr,
        );
      } else {
        process.stdout.write(content);
      }
      return;
    }

    case "ack":
    case "reopen": {
      const targets = await parseResolutionTargets(args, values, command);
      const config = await getConfig();
      const { review } = await loadWorkspace(config);
      const itemById = new Map(review.items.map((item) => [item.id, item]));
      const unknown = targets.map((t) => t.itemId).filter((id) => !itemById.has(id));
      if (unknown.length) {
        throw new UsageError(`条目不存在：${[...new Set(unknown)].join("、")}`, { command });
      }
      const action = command === "ack" ? "applied" : "reopened";
      const actor = values.by?.trim() || "cli";
      const defaultNote = values.note?.trim() ?? "";

      const succeeded: ResolutionSuccessItem[] = [];
      const failed: ResolutionFailureItem[] = [];
      let atomicRolledBack = false;

      await withStores(config, async ({ entries }) => {
        if (values.atomic) {
          const batch = await entries.resolveBatchAtomic(
            targets.map((target) => ({
              itemId: target.itemId,
              action,
              actor,
              note: target.note ?? defaultNote,
              clarificationId: target.clarificationId,
              itemDigest: itemById.get(target.itemId)?.digest,
            })),
          );
          atomicRolledBack = !batch.committed;
          for (let idx = 0; idx < batch.results.length; idx++) {
            const outcome = batch.results[idx]!;
            const itemId = targets[idx]!.itemId;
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
            } else if (outcome.reason === "aborted") {
              failed.push({
                itemId,
                message: "因同批其他条目校验失败而回滚",
              });
            } else {
              failed.push({
                itemId,
                message: `最新澄清已更新为 #${outcome.latest.id}（${outcome.latest.author.displayName}），请核对`,
              });
            }
          }
          if (atomicRolledBack) succeeded.length = 0;
          return;
        }
        for (const target of targets) {
          const outcome = await entries.resolve({
            itemId: target.itemId,
            action,
            actor,
            note: target.note ?? defaultNote,
            clarificationId: target.clarificationId,
            itemDigest: itemById.get(target.itemId)?.digest,
          });
          if (outcome.ok) {
            succeeded.push({
              itemId: target.itemId,
              clarificationId: outcome.resolution.clarificationId,
            });
          } else if (outcome.reason === "no_clarification") {
            failed.push({ itemId: target.itemId, message: "条目尚未澄清" });
          } else if (outcome.reason === "stale_item") {
            failed.push({
              itemId: target.itemId,
              message: "条目内容已变更（需复核），请待重新确认澄清后再操作",
            });
          } else {
            failed.push({
              itemId: target.itemId,
              message: `最新澄清已更新为 #${outcome.latest.id}（${outcome.latest.author.displayName}），请核对`,
            });
          }
        }
      });

      if (values.json) {
        writeJson({
          action,
          actor,
          ...(values.atomic ? { atomic: true, committed: !atomicRolledBack } : {}),
          totalRequested: targets.length,
          succeeded,
          failed,
        });
        if (failed.length > 0) process.exitCode = 1;
        return;
      }

      if (atomicRolledBack) {
        printView(
          <Text color={COLORS.error}>
            {`${SYMBOLS.fail} 原子事务校验未通过，整批已回滚，未写入任何记录。`}
          </Text>,
          process.stderr,
        );
      }

      if (succeeded.length > 0) {
        printView(
          <ResolutionSuccessView
            action={action}
            items={succeeded}
            actor={values.by?.trim()}
            note={defaultNote || undefined}
            totalRequested={targets.length}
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
        if (values.json) {
          writeJson(result);
          return;
        }
        printView(<SkillInstallView result={result} />, process.stdout);
        if (result.legacyDir) {
          printView(<SkillLegacyWarningView legacyDir={result.legacyDir} />, process.stderr);
        }
        return;
      }
      if (action === "check") {
        const result = await checkSkill(values.target);
        if (values.json) {
          writeJson(result);
          if (result.status !== "up_to_date") process.exitCode = 1;
          return;
        }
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
      const trustProxy = values["trust-proxy"] ?? process.env.SPEC_CLARIFY_TRUST_PROXY === "1";
      const rawOrigins = [
        ...(values.origin ?? []),
        ...(process.env.SPEC_CLARIFY_ORIGIN ? [process.env.SPEC_CLARIFY_ORIGIN] : []),
      ];
      let trustedOrigins: string[] = [];
      try {
        trustedOrigins = [...parseTrustedOrigins(rawOrigins.join(","))];
      } catch (error) {
        throw new UsageError(
          `无效的 --origin / SPEC_CLARIFY_ORIGIN：${error instanceof Error ? error.message : String(error)}`,
          { command: "serve" },
        );
      }
      if (values["mcp-token"] !== undefined && !values["mcp-token"].trim()) {
        throw new UsageError("--mcp-token 不能为空", { command: "serve" });
      }
      const mcpToken =
        (values["mcp-token"] ?? process.env.SPEC_CLARIFY_MCP_TOKEN)?.trim() || undefined;
      const devReload = process.env.SPEC_CLARIFY_DEV_RELOAD === "1";

      // Fail at startup, not on the first request, when the sources cannot be read.
      const { review, reviews, documents, assets } = await loadWorkspace(config);
      const client = await openDatabase(config.databasePath);
      const users = new UserStore(client);
      const tokens = new TokenStore(client);
      const userCount = await users.count();
      const app = createApp({
        config,
        entries: new EntryStore(client),
        users,
        tokens,
        secureCookies,
        trustedOrigins,
        trustProxy,
        mcpToken,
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
            mcpEnabled={true}
            legacyMcpToken={Boolean(mcpToken)}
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
          const forceExit = setTimeout(() => {
            if (
              "closeAllConnections" in server &&
              typeof server.closeAllConnections === "function"
            ) {
              server.closeAllConnections();
            }
            client.close();
            process.exit(0);
          }, 5000);
          forceExit.unref();
          server.close(() => {
            clearTimeout(forceExit);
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
      const [action, rawUsername, extra] = args;
      const validActions = new Set([
        "list",
        "add",
        "reset-password",
        "role",
        "rename",
        "disable",
        "enable",
        "import",
      ]);
      if (!action || !validActions.has(action)) {
        throw new UsageError(`无效的 user 子命令：${action ?? ""}`, { command: "user" });
      }
      if (action === "list") {
        const client = await openDatabaseIfExists(config.databasePath);
        try {
          const list = client ? await new UserStore(client).list() : [];
          if (values.json) writeJson({ users: list });
          else printView(<UserListView users={list} configFlag={configFlag} />);
        } finally {
          client?.close();
        }
        return;
      }
      if (action === "import") {
        const filePath = rawUsername?.trim();
        if (!filePath) {
          throw new UsageError("请指定导入文件路径：spec-clarify user import <file.json|csv>", {
            command: "user",
          });
        }
        const raw = filePath === "-" ? await readAllStdin() : await readFile(filePath, "utf8");
        const records = parseUserImportPayload(raw, filePath);
        const created: Array<{
          username: string;
          displayName: string;
          role: string;
          password: string;
        }> = [];
        const skipped: Array<{ username: string; reason: string }> = [];
        await withStores(config, async ({ users }) => {
          for (const rec of records) {
            let cleanUsername: string;
            try {
              cleanUsername = validateUsername(rec.username);
            } catch (err) {
              throw new UsageError(
                `导入记录 "${rec.username}" 无效：${err instanceof Error ? err.message : String(err)}`,
                { command: "user" },
              );
            }
            const displayName = rec.displayName.trim();
            if (!displayName) {
              throw new UsageError(`导入记录 "${cleanUsername}" 缺少姓名`, { command: "user" });
            }
            if (!isRole(rec.role)) {
              throw new UsageError(
                `导入记录 "${cleanUsername}" 角色无效：${rec.role}（须为 ${ROLES.join("、")} 之一）`,
                { command: "user" },
              );
            }
            if (
              rec.password &&
              (rec.password.length < MIN_PASSWORD_LENGTH || rec.password.length > 200)
            ) {
              throw new UsageError(
                `导入记录 "${cleanUsername}" 密码长度须为 ${MIN_PASSWORD_LENGTH}–200 位`,
                { command: "user" },
              );
            }
            if (await users.byUsername(cleanUsername)) {
              skipped.push({ username: cleanUsername, reason: "已存在" });
              continue;
            }
            const password = rec.password ?? generatePassword();
            await users.create({
              username: cleanUsername,
              displayName,
              role: rec.role,
              passwordHash: await hashPassword(password),
            });
            created.push({ username: cleanUsername, displayName, role: rec.role, password });
          }
        });
        if (values.json) {
          writeJson({ created, skipped });
        } else {
          for (const item of created) {
            printView(
              <UserCreatedView
                username={item.username}
                displayName={item.displayName}
                role={item.role as (typeof ROLES)[number]}
                password={item.password}
              />,
            );
          }
          if (skipped.length > 0) {
            printView(
              <Text dimColor>
                {`已跳过 ${skipped.length} 个已存在账号：${skipped.map((s) => s.username).join("、")}`}
              </Text>,
              process.stderr,
            );
          }
        }
        return;
      }

      if (!rawUsername) {
        throw new UsageError("缺少用户名", { command: "user" });
      }
      let username: string;
      try {
        username = validateUsername(rawUsername);
      } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error), {
          command: "user",
        });
      }

      await withStores(config, async ({ users }) => {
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
          const password = values["password-stdin"]
            ? await readPasswordFromStdin("user")
            : generatePassword();
          await users.create({
            username,
            displayName,
            role,
            passwordHash: await hashPassword(password),
          });
          if (values.json) {
            writeJson({ username, displayName, role, password });
          } else {
            printView(
              <UserCreatedView
                username={username}
                displayName={displayName}
                role={role}
                password={password}
              />,
            );
          }
          return;
        }
        const user = await users.byUsername(username);
        if (!user) {
          throw new UsageError(`用户不存在：${username}`, { command: "user" });
        }
        switch (action) {
          case "reset-password": {
            const password = values["password-stdin"]
              ? await readPasswordFromStdin("user")
              : generatePassword();
            await users.setPassword(user.id, await hashPassword(password));
            if (values.json) {
              writeJson({ username, password, sessionsRevoked: true, tokensRevoked: true });
            } else printView(<UserPasswordResetView username={username} password={password} />);
            return;
          }
          case "role": {
            const role = extra ?? values.role ?? "";
            if (!isRole(role)) {
              throw new UsageError(`角色须为 ${ROLES.join("、")} 之一`, { command: "user" });
            }
            if (user.role === "admin" && !user.disabled && role !== "admin") {
              if ((await users.countActiveAdmins()) <= 1) {
                throw new UsageError("至少保留一名启用中的管理员，不能降级最后一个管理员账号", {
                  command: "user",
                });
              }
            }
            await users.setRole(user.id, role);
            if (values.json) {
              writeJson({ username, previousRole: user.role, role });
            } else {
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
            }
            return;
          }
          case "rename": {
            const nextName = (values.name ?? extra ?? "").trim();
            if (!nextName) {
              throw new UsageError("缺少新姓名（--name <新姓名>）", { command: "user" });
            }
            await users.setDisplayName(user.id, nextName);
            if (values.json) {
              writeJson({ username, previousName: user.displayName, displayName: nextName });
            } else {
              printView(
                <UserUpdatedView
                  action={{
                    kind: "rename",
                    username,
                    previousName: user.displayName,
                    nextName,
                  }}
                />,
              );
            }
            return;
          }
          case "disable":
          case "enable":
            if (action === "disable" && user.role === "admin" && !user.disabled) {
              if ((await users.countActiveAdmins()) <= 1) {
                throw new UsageError("至少保留一名启用中的管理员，不能停用最后一个管理员账号", {
                  command: "user",
                });
              }
            }
            await users.setDisabled(user.id, action === "disable");
            if (values.json) {
              writeJson({ username, disabled: action === "disable" });
            } else {
              printView(<UserUpdatedView action={{ kind: action, username }} />);
            }
            return;
        }
      });
      return;
    }

    case "token": {
      const config = await getConfig();
      const [action, target] = args;
      if (action === "list") {
        const client = await openDatabaseIfExists(config.databasePath);
        try {
          const all = client ? await new TokenStore(client).listAll() : [];
          const filterUser = values.user?.trim().toLowerCase();
          const list = filterUser
            ? all.filter((t) => t.owner.username.toLowerCase() === filterUser)
            : all;
          if (values.json) {
            writeJson({ tokens: list });
          } else {
            printView(
              <TokenListView tokens={list} filterUser={values.user?.trim()} />,
              process.stdout,
            );
          }
        } finally {
          client?.close();
        }
        return;
      }

      if (action === "create") {
        const rawUsername = target ?? values.user;
        if (!rawUsername) {
          throw new UsageError(
            "请指定所属用户名：spec-clarify token create <username> --name <令牌名> [--scopes read,comment,resolve]",
            { command: "token" },
          );
        }
        const tokenName = values.name?.trim();
        if (!tokenName) {
          throw new UsageError("缺少 --name <令牌名称>", { command: "token" });
        }
        let expiresAt: Date | undefined;
        if (values["expires-days"] !== undefined) {
          const days = Number(values["expires-days"]);
          if (!Number.isInteger(days) || days < 1 || days > 3650) {
            throw new UsageError("--expires-days 须为 1–3650 的整数", { command: "token" });
          }
          expiresAt = new Date(Date.now() + days * 86_400_000);
        }
        const rawScopes = values.scopes
          ? values.scopes.split(/[,，]/).map((s) => s.trim())
          : ["read"];
        await withStores(config, async ({ users, tokens }) => {
          const user = await users.byUsername(rawUsername.trim());
          if (!user) throw new UsageError(`用户不存在：${rawUsername}`, { command: "token" });
          if (user.disabled) {
            throw new UsageError(`用户已停用，无法签发令牌：${user.username}`, {
              command: "token",
            });
          }
          let scopes;
          try {
            scopes = parseTokenScopes(rawScopes, user.role);
          } catch (error) {
            throw new UsageError(error instanceof Error ? error.message : String(error), {
              command: "token",
            });
          }
          const created = await tokens.create({
            userId: user.id,
            name: tokenName,
            scopes,
            expiresAt,
          });
          if (values.json) {
            writeJson({
              id: created.record.id,
              username: user.username,
              name: created.record.name,
              scopes: created.record.scopes,
              expiresAt: created.record.expiresAt ?? null,
              token: created.token,
            });
          } else {
            printView(
              <TokenCreatedView
                id={created.record.id}
                username={user.username}
                name={created.record.name}
                scopes={created.record.scopes}
                expiresAt={created.record.expiresAt}
                token={created.token}
              />,
              process.stdout,
            );
          }
        });
        return;
      }

      if (action === "revoke") {
        const id = Number(target);
        if (!target || !Number.isInteger(id) || id < 1) {
          throw new UsageError("请指定正整数令牌 ID：spec-clarify token revoke <id>", {
            command: "token",
          });
        }
        await withStores(config, async ({ tokens }) => {
          const ok = await tokens.revoke(id, { userId: 0, isAdmin: true });
          if (!ok) {
            throw new UsageError(`令牌 #${id} 不存在或已吊销`, { command: "token" });
          }
          if (values.json) {
            writeJson({ id, revoked: true });
          } else {
            printView(<TokenRevokedView id={id} />, process.stdout);
          }
        });
        return;
      }

      throw new UsageError(`无效的 token 子命令：${action ?? ""}（支持 create / list / revoke）`, {
        command: "token",
      });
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
