import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyPassword } from "./auth.js";
import type { SkillInstallResult } from "./cli/skill.js";
import {
  buildMcpConfigJson,
  defaultInitAnswers,
  deriveDefaultAssets,
  executeInit,
  InitUsageError,
  parseDocumentsInput,
  prepareInitContext,
  validateReviewPath,
} from "./init.js";
import { openDatabase } from "./store/database.js";
import { UserStore } from "./store/users.js";

function stubSkillInstall(target: string): (rawTarget?: string) => Promise<SkillInstallResult> {
  return async () => ({
    version: "0.4.0",
    target,
    updated: false,
    fileCount: 7,
    removedFiles: [],
  });
}

test("prepareInitContext validates flags, detects local schema and existing .gitignore coverage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-init-"));
  try {
    await assert.rejects(
      prepareInitContext({ cwd: dir, title: "   ", withSkill: false }),
      (err) => err instanceof InitUsageError,
    );
    await assert.rejects(
      prepareInitContext({ cwd: dir, review: "../outside.md", withSkill: false }),
      (err) => err instanceof InitUsageError,
    );
    await assert.rejects(
      prepareInitContext({ cwd: dir, documents: ["  "], withSkill: false }),
      (err) => err instanceof InitUsageError,
    );

    assert.deepEqual(parseDocumentsInput("specs/**/*.md, prd/*.md， api/*.md"), [
      "specs/**/*.md",
      "prd/*.md",
      "api/*.md",
    ]);
    assert.deepEqual(parseDocumentsInput("   "), ["docs/**/*.md"]);
    assert.deepEqual(deriveDefaultAssets(["docs/**/*.md"]), ["docs/**/*"]);
    assert.deepEqual(deriveDefaultAssets(["specs/**/*.md", "prd/*.md"]), [
      "prd/**/*",
      "specs/**/*",
    ]);
    assert.deepEqual(deriveDefaultAssets(["docs/**/*.md", "docs/sub/*.md"]), ["docs/**/*"]);
    assert.deepEqual(deriveDefaultAssets(["specs/login.md"]), ["specs/**/*"]);
    assert.deepEqual(deriveDefaultAssets(["**/*.md", "*.md", "prd.md"]), []);

    await writeFile(join(dir, ".gitignore"), "data/spec-clarify.db*\n");
    const ctx = await prepareInitContext({
      cwd: dir,
      title: "支付澄清",
      withSkill: false,
    });
    assert.equal(ctx.alreadyIgnored, true);
    assert.equal(ctx.explicitTitle, "支付澄清");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeInit writes config with $schema, starter review, .gitignore, skill, and admin account", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-init-"));
  try {
    const schemaPath = join(dir, "node_modules/spec-clarify/dist/config.schema.json");
    await mkdir(join(schemaPath, ".."), { recursive: true });
    await writeFile(schemaPath, "{}");

    const ctx = await prepareInitContext({ cwd: dir, withSkill: false });
    const installedTargets: Array<string | undefined> = [];
    const result = await executeInit(
      ctx,
      {
        title: "支付澄清",
        documents: ["specs/**/*.md", "prd/*.md"],
        review: validateReviewPath(ctx.root, "docs/review.md"),
        updateGitignore: true,
        installSkill: true,
        adminAccount: { username: "boss", displayName: "张三" },
      },
      async (target) => {
        installedTargets.push(target);
        return stubSkillInstall(join(dir, ".agents/skills/spec-clarify"))(target);
      },
    );

    const config = JSON.parse(
      await readFile(join(dir, "spec-clarify.config.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(config.$schema, "./node_modules/spec-clarify/dist/config.schema.json");
    assert.equal(config.title, "支付澄清");
    assert.deepEqual(config.documents, ["specs/**/*.md", "prd/*.md"]);
    assert.deepEqual(config.assets, ["prd/**/*", "specs/**/*"]);
    assert.deepEqual(config.reviews, [{ path: "docs/review.md" }]);
    assert.equal(result.reviewStatus, "created");
    assert.equal(result.gitignoreStatus, "created");
    assert.ok(existsSync(join(dir, "docs/review.md")));
    assert.equal(existsSync(join(dir, ".mcp.json")), false);

    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    assert.match(gitignore, /data\/spec-clarify\.db\*/);
    assert.deepEqual(installedTargets, [undefined]);

    assert.equal(result.admin?.status, "created");
    if (result.admin?.status !== "created") throw new Error("expected created admin");

    const client = await openDatabase(join(dir, "data/spec-clarify.db"));
    try {
      const users = new UserStore(client);
      const boss = await users.byUsername("boss");
      assert.ok(boss);
      assert.equal(boss.displayName, "张三");
      assert.equal(boss.role, "admin");
      assert.equal(await verifyPassword(result.admin.password, boss.passwordHash), true);
    } finally {
      client.close();
    }

    // Refuses to overwrite existing config
    await assert.rejects(prepareInitContext({ cwd: dir, withSkill: false }), /配置文件已存在/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeInit appends cleanly to existing .gitignore and preserves existing review file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-init-"));
  try {
    await writeFile(join(dir, ".gitignore"), "node_modules/");
    await mkdir(join(dir, "docs"), { recursive: true });
    const existingReview = "# 已有审核\n\n## 分组\n\n### A1 原条目\n\n正文。\n";
    await writeFile(join(dir, "docs/review.md"), existingReview);

    const ctx = await prepareInitContext({ cwd: dir, withSkill: false });
    const result = await executeInit(
      ctx,
      {
        ...defaultInitAnswers(ctx),
        updateGitignore: true,
      },
      stubSkillInstall(join(dir, ".agents/skills/spec-clarify")),
    );

    assert.equal(result.reviewStatus, "preserved");
    assert.equal(result.gitignoreStatus, "updated");
    assert.equal(await readFile(join(dir, "docs/review.md"), "utf8"), existingReview);
    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    assert.match(gitignore, /^node_modules\/\n\n# spec-clarify/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeInit rolls back created files on late failure and recognizes **/spec-clarify.db* in .gitignore", async () => {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-init-atomic-"));
  try {
    await writeFile(join(dir, ".gitignore"), "node_modules/\n");
    const ctx = await prepareInitContext({
      cwd: dir,
      documents: ["docs/**/*.md, specs/**/*.md"],
      updateGitignore: true,
      withSkill: true,
    });
    assert.deepEqual(ctx.explicitDocuments, ["docs/**/*.md", "specs/**/*.md"]);

    await assert.rejects(
      executeInit(ctx, defaultInitAnswers(ctx), async () => {
        throw new Error("simulated skill failure");
      }),
      /simulated skill failure/,
    );
    assert.equal(existsSync(join(dir, "spec-clarify.config.json")), false);
    assert.equal(existsSync(join(dir, "docs/review.md")), false);
    assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "node_modules/\n");

    // Recognizes Skill-recommended **/spec-clarify.db* pattern
    await writeFile(join(dir, ".gitignore"), "**/spec-clarify.db*\n");
    const ctxCovered = await prepareInitContext({ cwd: dir, withSkill: false });
    assert.equal(ctxCovered.alreadyIgnored, true);

    // buildMcpConfigJson supports http and multiple IDE formats
    const codexHttp = buildMcpConfigJson({
      allowWrite: false,
      absolute: false,
      cliPath: "/app/cli.mjs",
      httpUrl: "https://clarify.example.com/mcp",
      format: "codex",
    });
    assert.match(codexHttp, /\[mcp_servers\.spec-clarify\]/);
    assert.match(codexHttp, /bearer_token_env_var = "SPEC_CLARIFY_MCP_TOKEN"/);

    const vscodeHttp = JSON.parse(
      buildMcpConfigJson({
        allowWrite: false,
        absolute: false,
        cliPath: "/app/cli.mjs",
        httpUrl: "https://clarify.example.com/mcp",
        format: "vscode",
      }),
    );
    assert.equal(
      vscodeHttp.servers["spec-clarify"].headers.Authorization,
      "Bearer ${env:SPEC_CLARIFY_MCP_TOKEN}",
    );

    const antigravityHttp = JSON.parse(
      buildMcpConfigJson({
        allowWrite: false,
        absolute: false,
        cliPath: "/app/cli.mjs",
        httpUrl: "https://clarify.example.com/mcp",
        format: "antigravity",
      }),
    );
    assert.equal(antigravityHttp.mcpServers["spec-clarify"].url, "https://clarify.example.com/mcp");
    assert.equal(antigravityHttp.mcpServers["spec-clarify"].type, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
