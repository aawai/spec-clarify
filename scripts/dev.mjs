import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "tsdown";

const DEFAULT_CONFIG = "examples/basic/spec-clarify.config.json";
const DEV_DEMO_USERS = [
  { username: "admin", displayName: "管理员", role: "admin", password: "admin1234" },
  { username: "pm", displayName: "产品", role: "product", password: "pm123456" },
  { username: "dev", displayName: "开发", role: "engineer", password: "dev123456" },
];

function parseServeArgs(rawArgs) {
  let configFile;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if ((arg === "-c" || arg === "--config") && rawArgs[i + 1]) {
      configFile = rawArgs[i + 1];
      i += 1;
    } else if (arg.startsWith("--config=")) {
      configFile = arg.slice("--config=".length);
    }
  }
  if (configFile) {
    return { configFile, serveArgs: rawArgs };
  }
  return {
    configFile: DEFAULT_CONFIG,
    serveArgs: ["--config", DEFAULT_CONFIG, ...rawArgs],
  };
}

let resolveInitialBuild;
const initialBuildDone = new Promise((resolve) => {
  resolveInitialBuild = resolve;
});

const handle = await build({
  config: "tsdown.client.config.ts",
  watch: true,
  hooks: {
    "build:done"() {
      resolveInitialBuild?.();
      resolveInitialBuild = undefined;
    },
  },
});

await initialBuildDone;

const { configFile, serveArgs } = parseServeArgs(process.argv.slice(2));
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

function printDemoAccounts(accounts, heading) {
  console.log(
    [
      heading,
      ...accounts.map((u) => `  │ ${u.username} / ${u.password}（${u.displayName} · ${u.role}）`),
      "",
    ].join("\n"),
  );
}

function ensureDemoUsersIfEmpty() {
  if (resolve(configFile) !== resolve(DEFAULT_CONFIG)) return;
  try {
    const raw = execFileSync(
      process.execPath,
      [tsxCli, "src/cli.ts", "user", "list", "--json", "-c", configFile],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.users) && parsed.users.length > 0) {
      const activeDemo = DEV_DEMO_USERS.filter((demo) =>
        parsed.users.some((u) => u.username === demo.username && !u.disabled),
      );
      if (activeDemo.length > 0) {
        printDemoAccounts(
          activeDemo,
          "示例项目本地演示账号（仅本地开发环境生效，如已修改密码请以实际为准）：",
        );
      } else {
        const enabledUsers = parsed.users.filter((u) => !u.disabled).map((u) => u.username);
        if (enabledUsers.length > 0) {
          console.log(`示例项目本地已有账号：${enabledUsers.join("、")}\n`);
        }
      }
      return;
    }

    execFileSync(
      process.execPath,
      [tsxCli, "src/cli.ts", "user", "import", "-", "--json", "-c", configFile],
      {
        input: JSON.stringify(DEV_DEMO_USERS),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    printDemoAccounts(DEV_DEMO_USERS, "已自动初始化示例项目演示账号（仅本地开发环境生效）：");
  } catch (error) {
    console.warn(
      `[dev] 跳过自动初始化演示账号：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

ensureDemoUsersIfEmpty();

const server = spawn(
  process.execPath,
  [
    tsxCli,
    "watch",
    "--clear-screen=false",
    "--include",
    "dist/web-client.js",
    "--include",
    "src/web/styles/**",
    "--include",
    configFile,
    "--exclude",
    "**/data/**",
    "--exclude",
    "**/*.db*",
    "src/cli.ts",
    "serve",
    ...serveArgs,
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      SPEC_CLARIFY_DEV_RELOAD: "1",
    },
  },
);

let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  await handle.watch.close();
  if (server.exitCode === null && !server.killed) {
    const exited = new Promise((resolve) => {
      server.once("exit", resolve);
    });
    server.kill(signal);
    await exited;
  }
  process.exit(exitCode);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void shutdown(signal, 0);
  });
}

server.once("exit", (code, signal) => {
  if (shuttingDown) return;
  const exitCode = signal ? 0 : (code ?? 1);
  void shutdown("SIGTERM", exitCode);
});
