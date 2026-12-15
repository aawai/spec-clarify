import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { hashPassword } from "./auth.js";
import { loadProjectConfig, loadWorkspace } from "./project.js";
import { openDatabase } from "./store/database.js";
import { EntryStore } from "./store/entries.js";
import { UserStore } from "./store/users.js";

const execFileAsyncBase = promisify(execFile);
const CLI_PATH = resolve("src/cli.ts");
const TSCONFIG_PATH = resolve("tsconfig.json");
const TSX_LOADER = createRequire(import.meta.url).resolve("tsx");
const TSX_ARGS = ["--import", TSX_LOADER, CLI_PATH];

function execFileAsync(
  file: string,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
) {
  return execFileAsyncBase(file, args, {
    ...options,
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: TSCONFIG_PATH,
      ...options.env,
    },
  });
}

test("version flags print package version without needing config file", async () => {
  const pkg = JSON.parse(await readFile(resolve("package.json"), "utf8")) as { version: string };
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    for (const flag of ["--version", "-v"]) {
      const { stdout } = await execFileAsync(process.execPath, [...TSX_ARGS, flag], { cwd: dir });
      assert.equal(stdout.trim(), pkg.version);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("init scaffolds config and starter review, detects local $schema, preserves existing review, and supports --with-skill", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    // Fresh directory without local node_modules schema (supports -y flag)
    await execFileAsync(process.execPath, [...TSX_ARGS, "init", "-y", "--title", "新项目"], {
      cwd: dir,
    });
    const config = JSON.parse(
      await readFile(join(dir, "spec-clarify.config.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(config.$schema, undefined);
    assert.equal(config.title, "新项目");
    assert.deepEqual(config.reviews, [{ path: "docs/review.md" }]);
    const { stdout: checkOut } = await execFileAsync(process.execPath, [...TSX_ARGS, "check"], {
      cwd: dir,
    });
    assert.match(checkOut, /共 1 个条目/);

    // Refuses to overwrite existing config
    await assert.rejects(execFileAsync(process.execPath, [...TSX_ARGS, "init"], { cwd: dir }));

    // Subdirectory config with local node_modules schema + existing review + --with-skill
    const schemaPath = join(dir, "node_modules/spec-clarify/dist/config.schema.json");
    await mkdir(join(schemaPath, ".."), { recursive: true });
    await writeFile(schemaPath, "{}");
    const customReview = "# 已有审核\n\n## 组\n\n### A1 保留内容\n\n正文。\n";
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/existing.md"), customReview);

    await execFileAsync(
      process.execPath,
      [
        ...TSX_ARGS,
        "init",
        "-c",
        "specs/spec-clarify.config.json",
        "--review",
        "existing.md",
        "--documents",
        "*.md",
        "--with-skill",
      ],
      { cwd: dir },
    );
    const subConfig = JSON.parse(
      await readFile(join(dir, "specs/spec-clarify.config.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(subConfig.$schema, "../node_modules/spec-clarify/dist/config.schema.json");
    assert.equal(await readFile(join(dir, "specs/existing.md"), "utf8"), customReview);
    await execFileAsync(process.execPath, [...TSX_ARGS, "skill", "check"], { cwd: dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("skill path, install, check, stale cleanup, and legacy sibling notice work without config", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    const { stdout: skillPath } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "skill", "path"],
      {
        cwd: dir,
      },
    );
    assert.equal(skillPath.trim(), resolve("skills/spec-clarify"));

    // Missing skill fails check
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "skill", "check"], { cwd: dir }),
    );

    const expectedFiles = [
      "SKILL.md",
      "references/mcp.md",
      "references/format.md",
      "references/review.md",
      "references/lint.md",
      "references/review-answers.md",
      "references/query.md",
      "references/apply.md",
    ];
    const sources = await Promise.all(
      expectedFiles.map((file) => readFile(resolve("skills/spec-clarify", file), "utf8")),
    );

    // Legacy sibling directory triggers notice
    await mkdir(join(dir, ".agents/skills/spec-clarify-review"), { recursive: true });

    // Default target (.agents/skills/spec-clarify)
    const { stderr: installStderr } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "skill", "install"],
      { cwd: dir },
    );
    assert.match(installStderr, /spec-clarify-review/);
    for (const [index, file] of expectedFiles.entries()) {
      const installed = await readFile(join(dir, ".agents/skills/spec-clarify", file), "utf8");
      assert.equal(installed, sources[index]);
    }
    await execFileAsync(process.execPath, [...TSX_ARGS, "skill", "check"], { cwd: dir });

    // Drifted or extra files (both .md and non-.md) fail check, and re-install cleans them up
    await writeFile(join(dir, ".agents/skills/spec-clarify/references/obsolete.md"), "old");
    await writeFile(join(dir, ".agents/skills/spec-clarify/.DS_Store"), "junk");
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "skill", "check"], { cwd: dir }),
    );
    await execFileAsync(process.execPath, [...TSX_ARGS, "skill", "install"], { cwd: dir });
    await execFileAsync(process.execPath, [...TSX_ARGS, "skill", "check"], { cwd: dir });

    // Refuses unsafe --target pointing at project root
    await writeFile(join(dir, "package.json"), "{}");
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "skill", "install", "--target", "."], {
        cwd: dir,
      }),
    );

    // Custom target
    await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "skill", "install", "--target", ".claude/skills/spec-clarify"],
      { cwd: dir },
    );
    for (const [index, file] of expectedFiles.entries()) {
      const installed = await readFile(join(dir, ".claude/skills/spec-clarify", file), "utf8");
      assert.equal(installed, sources[index]);
    }
    await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "skill", "check", "--target", ".claude/skills/spec-clarify"],
      { cwd: dir },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mcp --print-config outputs .mcp.json snippet without needing config file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    const { stdout: defaultJson } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "mcp", "--print-config"],
      { cwd: dir },
    );
    assert.deepEqual(JSON.parse(defaultJson), {
      mcpServers: {
        "spec-clarify": {
          command: "npx",
          args: ["--no-install", "--", "spec-clarify", "mcp"],
        },
      },
    });

    const { stdout: customJson } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "mcp", "--print-config", "-c", "docs/spec-clarify.config.json"],
      { cwd: dir },
    );
    assert.deepEqual(JSON.parse(customJson), {
      mcpServers: {
        "spec-clarify": {
          command: "npx",
          args: [
            "--no-install",
            "--",
            "spec-clarify",
            "mcp",
            "-c",
            "docs/spec-clarify.config.json",
          ],
        },
      },
    });

    const { stdout: absJson } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "mcp", "--print-config", "--absolute", "-c", "docs/spec-clarify.config.json"],
      { cwd: dir },
    );
    assert.deepEqual(JSON.parse(absJson), {
      mcpServers: {
        "spec-clarify": {
          command: process.execPath,
          args: [CLI_PATH, "mcp", "-c", join(dir, "docs/spec-clarify.config.json")],
        },
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mcp --write --print-config includes --write and optional --user flag", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "mcp", "--write", "--print-config"],
      { cwd: dir },
    );
    assert.deepEqual(JSON.parse(stdout), {
      mcpServers: {
        "spec-clarify": {
          command: "npx",
          args: ["--no-install", "--", "spec-clarify", "mcp", "--write"],
        },
      },
    });

    const withUser = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "mcp", "--write", "--user", "dev", "--print-config"],
      { cwd: dir },
    );
    assert.deepEqual(JSON.parse(withUser.stdout), {
      mcpServers: {
        "spec-clarify": {
          command: "npx",
          args: ["--no-install", "--", "spec-clarify", "mcp", "--write", "--user", "dev"],
        },
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function listStdioMcpTools(cwd: string, extraArgs: readonly string[]): Promise<string[]> {
  return await new Promise<string[]>((resolveTools, rejectTools) => {
    const child = spawn(process.execPath, [...TSX_ARGS, "mcp", ...extraArgs], {
      cwd,
      env: { ...process.env, TSX_TSCONFIG_PATH: TSCONFIG_PATH },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectTools);
    child.on("close", (code) => {
      if (code !== 0) {
        rejectTools(new Error(`stdio mcp exited with ${code}: ${stderr}`));
        return;
      }
      const messages = stdout
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map(
          (line) =>
            JSON.parse(line) as { id?: number; result?: { tools?: Array<{ name: string }> } },
        );
      const listResp = messages.find((m) => m.id === 2);
      const names = (listResp?.result?.tools ?? []).map((t) => t.name);
      resolveTools(names);
    });

    const requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "cli-test", version: "1.0.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ];
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

test("local stdio mcp --write auto-binds a sole active commentable user and requires --user when ambiguous", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-stdio-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n内容。\n");
    await writeFile(
      join(dir, "review.md"),
      "# 审核\n\n## 功能\n\n### A1 标题\n\n- **严重度**：低\n\n描述。\n",
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "Stdio 自动绑定测试",
        documents: ["specs/**/*.md"],
        reviews: [{ path: "review.md" }],
        database: "data/clarify.db",
      }),
    );

    const client = await openDatabase(join(dir, "data/clarify.db"));
    const users = new UserStore(client);
    const pw = await hashPassword("secret123");
    await users.create({
      username: "solo",
      displayName: "单人开发",
      role: "admin",
      passwordHash: pw,
    });
    await users.create({
      username: "guest",
      displayName: "访客",
      role: "viewer",
      passwordHash: pw,
    });
    client.close();

    // Sole active commentable user (ignoring viewer) auto-binds add_comment
    const singleTools = await listStdioMcpTools(dir, ["--write"]);
    assert.ok(singleTools.includes("resolve_items"));
    assert.ok(singleTools.includes("add_comment"));

    // Adding a second active commentable user makes implicit binding ambiguous
    const client2 = await openDatabase(join(dir, "data/clarify.db"));
    await new UserStore(client2).create({
      username: "dev2",
      displayName: "同事",
      role: "engineer",
      passwordHash: pw,
    });
    client2.close();

    const multiTools = await listStdioMcpTools(dir, ["--write"]);
    assert.ok(multiTools.includes("resolve_items"));
    assert.ok(!multiTools.includes("add_comment"));

    const explicitTools = await listStdioMcpTools(dir, ["--write", "--user", "dev2"]);
    assert.ok(explicitTools.includes("add_comment"));

    // Deprecated serve --mcp-write flag is no longer accepted
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "serve", "--mcp-write"], { cwd: dir }),
      /未知选项|不支持选项|mcp-write/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ack and reopen commands update resolution state, enforce --clarification, and show in export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n内容。\n");
    await writeFile(
      join(dir, "review.md"),
      "# 审核\n\n## 登录\n\n### L1 锁定时长\n- 文档：specs/login.md\n\n:3 需补充。\n",
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "CLI 测试",
        documents: ["specs/*.md"],
        reviews: [{ path: "review.md" }],
        database: "data/db.sqlite",
      }),
    );
    const client = await openDatabase(join(dir, "data/db.sqlite"));
    let clarificationId = 0;
    try {
      const users = new UserStore(client);
      const pm = await users.create({
        username: "pm",
        displayName: "产品",
        role: "product",
        passwordHash: await hashPassword("password-1"),
      });
      const entries = new EntryStore(client);
      const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
      const ws = await loadWorkspace(config);
      const added = await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pm.id,
        body: "锁定 15 分钟",
        itemDigest: ws.review.items[0]!.digest,
        baseClarificationId: 0,
      });
      assert.ok(added.ok);
      clarificationId = added.entry.id;
    } finally {
      client.close();
    }

    // Wrong --clarification fails with exit code 1
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [...TSX_ARGS, "ack", "L1", "--clarification", String(clarificationId + 99)],
        { cwd: dir },
      ),
    );

    const acked = await execFileAsync(
      process.execPath,
      [
        ...TSX_ARGS,
        "ack",
        "L1",
        "--clarification",
        String(clarificationId),
        "--by",
        "codex",
        "--note",
        "已写入 specs/login.md",
      ],
      { cwd: dir },
    );
    assert.match(acked.stdout, /L1 已标记为已落地/);

    const exportedApplied = await execFileAsync(process.execPath, [...TSX_ARGS, "export"], {
      cwd: dir,
    });
    assert.match(exportedApplied.stdout, /已澄清（已落地）/);
    assert.match(exportedApplied.stdout, /codex 已落地（针对澄清 #\d+）：已写入 specs\/login\.md/);

    const reopened = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "reopen", "L1", "--by", "dev", "--note", "待补充测试"],
      { cwd: dir },
    );
    assert.match(reopened.stdout, /L1 已取消已落地/);

    const exportedReopened = await execFileAsync(process.execPath, [...TSX_ARGS, "export"], {
      cwd: dir,
    });
    assert.doesNotMatch(exportedReopened.stdout, /已澄清（已落地）/);
    assert.match(exportedReopened.stdout, /dev 取消已落地（针对澄清 #\d+）：待补充测试/);

    // Editing item text makes clarification stale -> ack must fail rather than falsely reporting applied
    await writeFile(
      join(dir, "review.md"),
      "# 审核\n\n## 登录\n\n### L1 锁定时长与解锁权限\n- 文档：specs/login.md\n\n:3 需补充。\n",
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [...TSX_ARGS, "ack", "L1", "--clarification", String(clarificationId)],
        { cwd: dir },
      ),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 1);
        assert.match(e.stderr ?? "", /需复核/);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("help, per-command help, typo suggestions, unknown options, user commands, and export -o work cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-"));
  try {
    // Global help & per-command help
    const { stdout: globalHelp } = await execFileAsync(process.execPath, [...TSX_ARGS, "--help"], {
      cwd: dir,
    });
    assert.match(globalHelp, /项目与站点/);
    assert.match(globalHelp, /spec-clarify <命令> --help/);

    const { stdout: serveHelp } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "serve", "--help"],
      { cwd: dir },
    );
    assert.match(serveHelp, /SPEC_CLARIFY_PORT/);

    const { stdout: userHelp } = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "help", "user"],
      { cwd: dir },
    );
    assert.match(userHelp, /reset-password/);

    // Unknown command exits with code 2 and suggests close match
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "serv"], { cwd: dir }),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 2);
        assert.match(e.stderr ?? "", /无效命令：serv/);
        assert.match(e.stderr ?? "", /spec-clarify serve/);
        return true;
      },
    );

    // Unknown option exits with code 2 and Chinese error message
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "serve", "--unknown-flag"], { cwd: dir }),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 2);
        assert.match(e.stderr ?? "", /未知选项：--unknown-flag/);
        assert.match(e.stderr ?? "", /spec-clarify serve --help/);
        return true;
      },
    );

    // User lifecycle + export -o
    await execFileAsync(process.execPath, [...TSX_ARGS, "init", "-y", "--title", "账号测试"], {
      cwd: dir,
    });

    const added = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "add", "alice", "--name", "爱丽丝", "--role", "engineer"],
      { cwd: dir },
    );
    assert.match(added.stdout, /初始密码：/);

    const listed = await execFileAsync(process.execPath, [...TSX_ARGS, "user", "list"], {
      cwd: dir,
    });
    assert.match(listed.stdout, /alice/);
    assert.match(listed.stdout, /爱丽丝/);
    assert.match(listed.stdout, /工程/);
    assert.match(listed.stdout, /共 1 个账号/);

    const promoted = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "role", "alice", "product"],
      { cwd: dir },
    );
    assert.match(promoted.stdout, /产品/);
    assert.match(promoted.stdout, /原角色：工程/);

    const reset = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "reset-password", "alice"],
      { cwd: dir },
    );
    assert.match(reset.stdout, /新密码：/);

    const disabled = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "disable", "alice"],
      { cwd: dir },
    );
    assert.match(disabled.stdout, /已停用/);

    const enabled = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "enable", "alice"],
      { cwd: dir },
    );
    assert.match(enabled.stdout, /已启用/);

    const exported = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "export", "-o", "out.md"],
      { cwd: dir },
    );
    assert.equal(exported.stdout, "");
    assert.match(exported.stderr, /已导出澄清记录/);
    assert.match(await readFile(join(dir, "out.md"), "utf8"), /# 账号测试 澄清记录/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("read-only export and user list do not create an empty database, and export -o creates parent dirs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-ro-"));
  try {
    await writeFile(join(dir, "review.md"), "# 审核\n\n## 组\n\n### A1 标题\n\n正文。\n");
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "只读测试",
        documents: [],
        reviews: [{ path: "review.md" }],
        database: "data/spec-clarify.db",
      }),
    );

    const exportedStdout = await execFileAsync(process.execPath, [...TSX_ARGS, "export"], {
      cwd: dir,
    });
    assert.match(exportedStdout.stdout, /# 只读测试 澄清记录/);
    await assert.rejects(() => access(join(dir, "data/spec-clarify.db")));

    const listedUsers = await execFileAsync(process.execPath, [...TSX_ARGS, "user", "list"], {
      cwd: dir,
    });
    assert.match(listedUsers.stdout, /暂无账号|0/);
    await assert.rejects(() => access(join(dir, "data/spec-clarify.db")));

    const exportedFile = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "export", "-o", "nested/reports/clarifications.md"],
      { cwd: dir },
    );
    assert.match(exportedFile.stderr, /已导出澄清记录/);
    assert.match(
      await readFile(join(dir, "nested/reports/clarifications.md"), "utf8"),
      /# 只读测试 澄清记录/,
    );
    await assert.rejects(() => access(join(dir, "data/spec-clarify.db")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("M1 CLI suite: option whitelist, check --strict/--json, init flags, user rename/import, batch ack, filtered export, backup, mcp formats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-m1-"));
  try {
    // 1. Subcommand option whitelist rejects unrelated flags
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "check", "--port", "8080"], { cwd: dir }),
      /不支持选项 --port/,
    );

    // 2. Non-interactive init -y with full automation flags + --json
    const initOut = await execFileAsync(
      process.execPath,
      [
        ...TSX_ARGS,
        "init",
        "-y",
        "--title",
        "自动化项目",
        "--documents",
        "specs/*.md",
        "--review",
        "review.md",
        "--severities",
        "高,低",
        "--gitignore",
        "--admin-username",
        "boss",
        "--admin-name",
        "负责人",
        "--json",
      ],
      { cwd: dir },
    );
    const initJson = JSON.parse(initOut.stdout) as {
      title: string;
      gitignoreStatus: string;
      admin?: { status: string; username: string; password?: string };
    };
    assert.equal(initJson.title, "自动化项目");
    assert.equal(initJson.gitignoreStatus, "created");
    assert.equal(initJson.admin?.status, "created");
    assert.equal(initJson.admin?.username, "boss");
    assert.ok(initJson.admin?.password);

    // 3. check --json and --strict detect diagnostics with proper exit codes
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "specs/s.md"), "# 规格\n\n第3行\n");
    await writeFile(
      join(dir, "review.md"),
      "# 审核\n\n## 组\n\n### A1 正常\n\n- 严重度：高\n- 文档：specs/s.md\n\n:3 正常引用。\n\n### A2 警告\n\n- 严重度：未知级别\n- 文档：specs/s.md\n\n:3 另一条。\n",
    );
    const checkJsonOut = await execFileAsync(process.execPath, [...TSX_ARGS, "check", "--json"], {
      cwd: dir,
    });
    const checkData = JSON.parse(checkJsonOut.stdout) as {
      ok: boolean;
      strictOk: boolean;
      diagnostics: Array<{ code: string }>;
    };
    assert.equal(checkData.ok, true);
    assert.equal(checkData.strictOk, false);
    assert.ok(checkData.diagnostics.some((d) => d.code === "UNKNOWN_SEVERITY"));

    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "check", "--strict", "--json"], { cwd: dir }),
    );

    // 3b. check --prd detects PRD_JARGON and --prd is rejected on non-check commands
    await writeFile(
      join(dir, "review.md"),
      "# 审核\n\n## 组\n\n### A1 正常\n\n- 严重度：高\n- 文档：specs/s.md\n\n:3 与现网白名单冲突，直接返回 400。\n\n### A2 另一条\n\n- 严重度：中\n- 文档：specs/s.md\n\n:3 另一条。\n",
    );
    const prdCheckOut = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "check", "--prd", "--json"],
      { cwd: dir },
    );
    const prdCheckData = JSON.parse(prdCheckOut.stdout) as {
      ok: boolean;
      strictOk: boolean;
      prd: boolean;
      diagnostics: Array<{ code: string }>;
    };
    assert.equal(prdCheckData.ok, true);
    assert.equal(prdCheckData.strictOk, false);
    assert.equal(prdCheckData.prd, true);
    assert.ok(prdCheckData.diagnostics.some((d) => d.code === "PRD_JARGON"));
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "check", "--strict", "--prd", "--json"], {
        cwd: dir,
      }),
    );
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "export", "--prd"], { cwd: dir }),
      /--prd/,
    );

    // 4. user error ordering, rename, role --role, import CSV, list --json
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "user", "unknowncmd"], { cwd: dir }),
      /无效的 user 子命令/,
    );
    const renamed = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "rename", "boss", "--name", "总负责人", "--json"],
      { cwd: dir },
    );
    assert.equal(JSON.parse(renamed.stdout).displayName, "总负责人");

    const csvPath = join(dir, "users.csv");
    await writeFile(csvPath, "username,name,role\npm1,产品一,product\ndev1,研发一,engineer\n");
    const imported = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "import", csvPath, "--json"],
      { cwd: dir },
    );
    assert.equal(JSON.parse(imported.stdout).created.length, 2);

    const listJson = JSON.parse(
      (await execFileAsync(process.execPath, [...TSX_ARGS, "user", "list", "--json"], { cwd: dir }))
        .stdout,
    ) as { users: Array<{ username: string }> };
    assert.equal(listJson.users.length, 3);

    // 5. Batch ack with ITEM:CLARIFICATION_ID + filtered export + online backup
    const cfg = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
    const ws = await loadWorkspace(cfg);
    const db = await openDatabase(cfg.databasePath);
    let c1 = 0;
    let c2 = 0;
    try {
      const users = new UserStore(db);
      const bossUser = (await users.byUsername("boss"))!;
      const entries = new EntryStore(db);
      const r1 = await entries.add({
        itemId: "A1",
        kind: "clarification",
        userId: bossUser.id,
        body: "A1 结论",
        itemDigest: ws.review.items[0]!.digest,
        baseClarificationId: 0,
      });
      const r2 = await entries.add({
        itemId: "A2",
        kind: "clarification",
        userId: bossUser.id,
        body: "A2 结论",
        itemDigest: ws.review.items[1]!.digest,
        baseClarificationId: 0,
      });
      if (r1.ok) c1 = r1.entry.id;
      if (r2.ok) c2 = r2.entry.id;
    } finally {
      db.close();
    }

    const ackOut = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "ack", `A1:${c1}`, "--by", "qa", "--json"],
      { cwd: dir },
    );
    const ackJson = JSON.parse(ackOut.stdout) as { succeeded: Array<{ itemId: string }> };
    assert.equal(ackJson.succeeded[0]?.itemId, "A1");

    // Filtered export for unapplied clarified items should include A2 only
    const filteredExport = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "export", "--status", "clarified", "--applied", "false"],
      { cwd: dir },
    );
    assert.match(filteredExport.stdout, /已按筛选条件导出子集/);
    assert.match(filteredExport.stdout, /\| A2 \|/);
    assert.doesNotMatch(filteredExport.stdout, /\| A1 \|/);

    // Batch ack via --input JSON file
    const batchFile = join(dir, "batch.json");
    await writeFile(
      batchFile,
      JSON.stringify([{ itemId: "A2", clarificationId: c2, note: "批量回执" }]),
    );
    const batchAck = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "ack", "--input", batchFile, "--json"],
      { cwd: dir },
    );
    assert.equal(JSON.parse(batchAck.stdout).succeeded[0]?.itemId, "A2");

    // Online WAL-safe backup
    const backupOut = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "backup", "backups/snap.db", "--json"],
      { cwd: dir },
    );
    const backupJson = JSON.parse(backupOut.stdout) as { destination: string; bytes: number };
    assert.ok(backupJson.bytes > 0);
    const backupDb = await openDatabase(backupJson.destination);
    try {
      const backupUsers = await new UserStore(backupDb).list();
      assert.equal(backupUsers.length, 3);
    } finally {
      backupDb.close();
    }

    // 6. mcp --print-config with --http and --format vscode
    const mcpVsCode = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            ...TSX_ARGS,
            "mcp",
            "--print-config",
            "--http",
            "https://clarify.example.com/mcp",
            "--format",
            "vscode",
          ],
          { cwd: dir },
        )
      ).stdout,
    ) as { servers: { "spec-clarify": { type: string; url: string } } };
    assert.equal(mcpVsCode.servers["spec-clarify"].type, "http");
    assert.equal(mcpVsCode.servers["spec-clarify"].url, "https://clarify.example.com/mcp");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("M4 CLI: user add --role viewer and token create / list / revoke lifecycle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-m4-"));
  try {
    await execFileAsync(process.execPath, [...TSX_ARGS, "init", "-y"], { cwd: dir });
    const viewerAdd = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "user", "add", "guest", "--name", "只读访客", "--role", "viewer", "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { username: string; role: string };
    assert.equal(viewerAdd.username, "guest");
    assert.equal(viewerAdd.role, "viewer");

    const devAdd = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "user", "add", "dev", "--name", "开发", "--role", "engineer", "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { username: string; role: string };
    assert.equal(devAdd.username, "dev");

    // Viewer cannot be granted comment scope
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [...TSX_ARGS, "token", "create", "guest", "--name", "Bad", "--scopes", "read,comment"],
        { cwd: dir },
      ),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 2);
        assert.match(e.stderr ?? "", /不支持授予令牌权限/);
        return true;
      },
    );

    const created = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [
            ...TSX_ARGS,
            "token",
            "create",
            "dev",
            "--name",
            "Cursor",
            "--scopes",
            "read,comment,resolve",
            "--expires-days",
            "30",
            "--json",
          ],
          { cwd: dir },
        )
      ).stdout,
    ) as { id: number; token: string; scopes: string[]; expiresAt: string | null };
    assert.ok(created.token.startsWith("sc_pat_"));
    assert.deepEqual(created.scopes, ["read", "comment", "resolve"]);
    assert.ok(created.expiresAt);

    const listed = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "token", "list", "--user", "dev", "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { tokens: Array<{ id: number; name: string; revokedAt?: string }> };
    assert.equal(listed.tokens.length, 1);
    assert.equal(listed.tokens[0]?.name, "Cursor");

    const revoked = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "token", "revoke", String(created.id), "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { id: number; revoked: boolean };
    assert.equal(revoked.revoked, true);

    // P0: CLI protects the last active admin from demotion or disabling.
    await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "user", "add", "boss", "--name", "超管", "--role", "admin"],
      { cwd: dir },
    );
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "user", "role", "boss", "viewer"], {
        cwd: dir,
      }),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 2);
        assert.match(e.stderr ?? "", /至少保留一名启用中的管理员/);
        return true;
      },
    );
    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "user", "disable", "boss"], { cwd: dir }),
      (err: unknown) => {
        const e = err as { code?: number; stderr?: string };
        assert.equal(e.code, 2);
        assert.match(e.stderr ?? "", /至少保留一名启用中的管理员/);
        return true;
      },
    );

    // P0: CLI export supports --assignee and reports filtered itemCount accurately on -o.
    const dbClient = await openDatabase(join(dir, "data/spec-clarify.db"));
    try {
      const users = new UserStore(dbClient);
      const entries = new EntryStore(dbClient);
      const devUser = (await users.byUsername("dev"))!;
      await entries.assignItem({
        itemId: "EX1",
        assigneeUserId: devUser.id,
        assignedByUserId: devUser.id,
      });
    } finally {
      dbClient.close();
    }
    const exportAssigneeRes = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "export", "--assignee", "unassigned", "-o", "out/unassigned.md"],
      { cwd: dir },
    );
    assert.match(exportAssigneeRes.stderr, /共 0 个条目/);
    const exportDevRes = await execFileAsync(
      process.execPath,
      [...TSX_ARGS, "export", "--assignee", "dev", "-o", "out/dev.md"],
      { cwd: dir },
    );
    assert.match(exportDevRes.stderr, /共 1 个条目/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("P2 CLI suite: status/list/show/diff (zero DB creation), export --format json/csv/--self-contained, ack --atomic, check --with-db", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-cli-p2-"));
  try {
    await mkdir(join(dir, "specs"), { recursive: true });
    await mkdir(join(dir, "revs/v1/specs"), { recursive: true });
    await writeFile(join(dir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n");
    await writeFile(join(dir, "revs/v1/specs/login.md"), "# 登录\n\n输错 5 次锁定 15 分钟。\n");
    await writeFile(
      join(dir, "review.md"),
      `# 审核

## 登录

### L1 锁定时长
- 严重度：高
- 文档：specs/login.md

:3 缺少时长。

### L2 提示文案
- 严重度：低
- 文档：specs/login.md

:3 缺少文案。
`,
    );
    await writeFile(
      join(dir, "spec-clarify.config.json"),
      JSON.stringify({
        title: "P2 测试项目",
        documents: ["specs/*.md"],
        reviews: [{ path: "review.md" }],
        severities: ["高", "中", "低"],
        revisions: [{ id: "v1", label: "修订一", dir: "revs/v1" }],
      }),
    );

    const dbPath = join(dir, "data/spec-clarify.db");
    // 1. Read-only inspect commands must not create an empty database file
    const statusJson = JSON.parse(
      (await execFileAsync(process.execPath, [...TSX_ARGS, "status", "--json"], { cwd: dir }))
        .stdout,
    ) as { summary: { total: number; open: number } };
    assert.equal(statusJson.summary.total, 2);
    assert.equal(statusJson.summary.open, 2);

    const listJson = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "list", "--status", "open", "--sort", "severity", "--limit", "1", "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { total: number; items: Array<{ id: string }> };
    assert.equal(listJson.total, 2);
    assert.deepEqual(
      listJson.items.map((i) => i.id),
      ["L1"],
    );

    const showJson = JSON.parse(
      (await execFileAsync(process.execPath, [...TSX_ARGS, "show", "L1", "--json"], { cwd: dir }))
        .stdout,
    ) as { items: Array<{ id: string }>; notFound: string[] };
    assert.equal(showJson.items[0]?.id, "L1");
    assert.deepEqual(showJson.notFound, []);

    const diffJson = JSON.parse(
      (
        await execFileAsync(
          process.execPath,
          [...TSX_ARGS, "diff", "specs/login.md", "--rev", "v1", "--json"],
          { cwd: dir },
        )
      ).stdout,
    ) as { changed: boolean; unifiedDiff: string };
    assert.equal(diffJson.changed, true);
    assert.match(diffJson.unifiedDiff, /\+输错 5 次锁定 15 分钟/);

    assert.equal(existsSync(dbPath), false, "read-only inspect commands must not create DB file");

    // 2. Multi-format export (json / csv / self-contained md)
    const expJson = JSON.parse(
      (
        await execFileAsync(process.execPath, [...TSX_ARGS, "export", "--format", "json"], {
          cwd: dir,
        })
      ).stdout,
    ) as { schemaVersion: number; items: Array<{ id: string }> };
    assert.equal(expJson.schemaVersion, 1);
    assert.equal(expJson.items.length, 2);

    const expCsv = (
      await execFileAsync(process.execPath, [...TSX_ARGS, "export", "--format", "csv"], {
        cwd: dir,
      })
    ).stdout;
    assert.ok(expCsv.startsWith("\uFEFF"));
    assert.match(expCsv, /L1,登录,锁定时长,高/);

    const expFullMd = (
      await execFileAsync(process.execPath, [...TSX_ARGS, "export", "--self-contained"], {
        cwd: dir,
      })
    ).stdout;
    assert.match(expFullMd, /#### 审核意见/);

    const expHtml = (
      await execFileAsync(process.execPath, [...TSX_ARGS, "export", "--format", "html"], {
        cwd: dir,
      })
    ).stdout;
    assert.match(expHtml, /<!doctype html>/i);
    assert.match(expHtml, /SPEC-CLARIFY \/ OFFLINE DOSSIER/);

    // Verify CLI HTML export inlines local images as base64 data URIs
    const imgPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await writeFile(join(dir, "specs", "fig.png"), imgPng);
    const prevReview = await readFile(join(dir, "review.md"), "utf8");
    await writeFile(join(dir, "review.md"), `${prevReview}\n![附图 CLI](specs/fig.png)\n`, "utf8");
    const expHtmlWithImg = (
      await execFileAsync(process.execPath, [...TSX_ARGS, "export", "--format", "html"], {
        cwd: dir,
      })
    ).stdout;
    assert.ok(
      expHtmlWithImg.includes(`src="data:image/png;base64,${imgPng.toString("base64")}"`),
      "CLI HTML export should inline local PNG as data URI",
    );
    await writeFile(join(dir, "review.md"), prevReview, "utf8");

    // 3. Seed clarification on L1 (leaving L2 open) -> ack --atomic rolls back whole batch!
    const db = await openDatabase(dbPath);
    try {
      const users = new UserStore(db);
      const entries = new EntryStore(db);
      const pm = await users.create({
        username: "pm",
        displayName: "产品",
        role: "product",
        passwordHash: await hashPassword("password123"),
      });
      const cfg = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
      const ws = await loadWorkspace(cfg);
      const l1 = ws.review.items.find((i) => i.id === "L1")!;
      await entries.add({
        itemId: "L1",
        kind: "clarification",
        userId: pm.id,
        body: "15 分钟",
        itemDigest: l1.digest,
        itemSnapshot: `标题：${l1.title}\n\n${l1.body ?? ""}`,
      });
    } finally {
      db.close();
    }

    await assert.rejects(
      execFileAsync(process.execPath, [...TSX_ARGS, "ack", "L1", "L2", "--atomic", "--json"], {
        cwd: dir,
      }),
      (err: unknown) => {
        const e = err as { code?: number; stdout?: string };
        assert.equal(e.code, 1);
        const parsed = JSON.parse(e.stdout ?? "{}") as { committed: boolean; succeeded: unknown[] };
        assert.equal(parsed.committed, false);
        assert.equal(parsed.succeeded.length, 0);
        return true;
      },
    );

    // 4. Modify L1 to make it stale -> check --with-db reports DB_STALE_CLARIFIED warning
    await writeFile(
      join(dir, "review.md"),
      (await readFile(join(dir, "review.md"), "utf8")).replace(
        ":3 缺少时长。",
        ":3 缺少锁定时长说明。",
      ),
    );
    const checkDbOut = JSON.parse(
      (
        await execFileAsync(process.execPath, [...TSX_ARGS, "check", "--with-db", "--json"], {
          cwd: dir,
        })
      ).stdout,
    ) as {
      ok: boolean;
      strictOk: boolean;
      dbExists: boolean;
      diagnostics: Array<{ code: string }>;
    };
    assert.equal(checkDbOut.dbExists, true);
    assert.equal(checkDbOut.ok, true);
    assert.equal(checkDbOut.strictOk, false);
    assert.ok(checkDbOut.diagnostics.some((d) => d.code === "DB_STALE_CLARIFIED"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
