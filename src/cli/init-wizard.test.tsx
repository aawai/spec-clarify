import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { verifyPassword } from "../auth.js";
import { executeInit, InitCancelledError, prepareInitContext } from "../init.js";
import { openDatabase } from "../store/database.js";
import { UserStore } from "../store/users.js";
import { runInitWizardSession } from "./run.js";
import type { SkillInstallResult } from "./skill.js";

function createMockTty() {
  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean;
    setRawMode: (mode: boolean) => void;
    ref: () => void;
    unref: () => void;
  };
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  stdin.ref = () => {};
  stdin.unref = () => {};

  const stdout = new PassThrough() as PassThrough & {
    isTTY: boolean;
    columns: number;
    rows: number;
  };
  stdout.isTTY = true;
  stdout.columns = 88;
  stdout.rows = 30;

  const stderr = new PassThrough() as PassThrough & {
    isTTY: boolean;
    columns: number;
    rows: number;
  };
  stderr.isTTY = true;
  stderr.columns = 88;
  stderr.rows = 30;

  const chunks: Buffer[] = [];
  stdout.on("data", (chunk: Buffer | string) => {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  });

  return {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stderr as unknown as NodeJS.WriteStream,
    rawStdin: stdin,
    output: () => Buffer.concat(chunks).toString("utf8"),
  };
}

async function sendKeys(stdin: PassThrough, steps: string[], delayMs = 25): Promise<void> {
  for (const seq of steps) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    stdin.write(seq);
  }
}

const stubSkill = async (target?: string): Promise<SkillInstallResult> => ({
  version: "0.4.0",
  target: target ?? ".agents/skills/spec-clarify",
  updated: false,
  fileCount: 7,
  removedFiles: [],
});

test("InitWizard completes full interactive flow with CJK input, defaults, and admin creation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-wizard-"));
  try {
    const ctx = await prepareInitContext({ cwd: dir, withSkill: false });
    const tty = createMockTty();

    const wizardPromise = runInitWizardSession(ctx, {
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: tty.stderr,
      version: "0.4.0",
    });

    await sendKeys(tty.rawStdin, [
      "支付澄清",
      "\r", // title
      "specs/**/*.md, prd/*.md",
      "\r", // documents
      "\r", // review (default docs/review.md)
      "\r", // .gitignore (default true)
      "\r", // skill (default true)
      "\r", // createAdmin (default true)
      "boss",
      "\r", // adminUsername
      "张三",
      "\r", // adminDisplayName
    ]);

    const answers = await wizardPromise;
    assert.equal(answers.title, "支付澄清");
    assert.deepEqual(answers.documents, ["specs/**/*.md", "prd/*.md"]);
    assert.equal(answers.review.rel, "docs/review.md");
    assert.equal(answers.updateGitignore, true);
    assert.equal(answers.installSkill, true);
    assert.deepEqual(answers.adminAccount, { username: "boss", displayName: "张三" });

    const result = await executeInit(ctx, answers, stubSkill);
    assert.equal(result.admin?.status, "created");
    if (result.admin?.status !== "created") throw new Error("expected created admin");

    const client = await openDatabase(join(dir, "data/spec-clarify.db"));
    try {
      const users = new UserStore(client);
      const boss = await users.byUsername("boss");
      assert.ok(boss);
      assert.equal(boss.displayName, "张三");
      assert.equal(await verifyPassword(result.admin.password, boss.passwordHash), true);
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("InitWizard retries invalid review path inline and supports declining optional steps", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-wizard-"));
  const prevCi = process.env.CI;
  process.env.CI = "true";
  try {
    const ctx = await prepareInitContext({ cwd: dir, withSkill: false });
    const tty = createMockTty();

    const wizardPromise = runInitWizardSession(ctx, {
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: tty.stderr,
      version: "0.4.0",
    });

    await sendKeys(
      tty.rawStdin,
      [
        "\r", // title default
        "\r", // documents default
        "../escape.md",
        "\r", // invalid review path -> stays on step with error
      ],
      30,
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    await sendKeys(
      tty.rawStdin,
      [
        "\x15", // Ctrl+U clear line
        "reviews/main.md",
        "\r", // valid review path
        "n",
        "\r", // .gitignore = false
        "n",
        "\r", // skill = false
        "n",
        "\r", // createAdmin = false
      ],
      30,
    );

    const answers = await wizardPromise;
    assert.equal(answers.review.rel, "reviews/main.md");
    assert.equal(answers.updateGitignore, false);
    assert.equal(answers.installSkill, false);
    assert.equal(answers.adminAccount, undefined);
    assert.match(tty.output(), /--review 路径须位于配置目录内/);
  } finally {
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
    await rm(dir, { recursive: true, force: true });
  }
});

test("InitWizard skips pre-supplied flags and already-covered .gitignore", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-wizard-"));
  try {
    await writeFile(join(dir, ".gitignore"), "data/spec-clarify.db*\n");
    const ctx = await prepareInitContext({
      cwd: dir,
      title: "预设标题",
      review: "reviews/main.md",
      documents: ["specs/*.md"],
      withSkill: true,
    });
    const tty = createMockTty();

    const wizardPromise = runInitWizardSession(ctx, {
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: tty.stderr,
      version: "0.4.0",
    });

    // Only createAdmin prompt remains
    await sendKeys(tty.rawStdin, ["n", "\r"]);

    const answers = await wizardPromise;
    assert.equal(answers.title, "预设标题");
    assert.deepEqual(answers.documents, ["specs/*.md"]);
    assert.equal(answers.review.rel, "reviews/main.md");
    assert.equal(answers.installSkill, true);
    assert.equal(answers.adminAccount, undefined);

    await executeInit(ctx, answers, stubSkill);
    const config = JSON.parse(
      await readFile(join(dir, "spec-clarify.config.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(config.title, "预设标题");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("InitWizard cancels cleanly on Ctrl+C, Esc, and premature EOF without writing files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-wizard-"));
  try {
    for (const mode of ["ctrl-c", "esc", "eof"] as const) {
      const sub = join(dir, mode);
      await mkdir(sub, { recursive: true });
      const ctx = await prepareInitContext({ cwd: sub, withSkill: false });
      const tty = createMockTty();

      const wizardPromise = runInitWizardSession(ctx, {
        stdin: tty.stdin,
        stdout: tty.stdout,
        stderr: tty.stderr,
        version: "0.4.0",
      });

      if (mode === "ctrl-c") {
        await sendKeys(tty.rawStdin, ["部分输入", "\x03"]);
      } else if (mode === "esc") {
        await sendKeys(tty.rawStdin, ["部分输入", "\x1b"]);
      } else {
        await sendKeys(tty.rawStdin, ["部分输入"]);
        await new Promise((resolve) => setTimeout(resolve, 25));
        tty.rawStdin.end();
      }

      await assert.rejects(wizardPromise, (err) => err instanceof InitCancelledError);
      assert.equal(existsSync(join(sub, "spec-clarify.config.json")), false);
      assert.equal(existsSync(join(sub, "docs")), false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
