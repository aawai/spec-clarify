import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "tsdown";

const DEFAULT_CONFIG = "examples/basic/spec-clarify.config.json";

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

const server = spawn(
  process.execPath,
  [
    tsxCli,
    "watch",
    "--clear-screen=false",
    "--include",
    "dist/web-client.js",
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
