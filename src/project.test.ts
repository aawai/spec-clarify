import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildConfigJsonSchema,
  loadProjectConfig,
  loadWorkspace,
  SourceError,
  WorkspaceCache,
} from "./project.js";

async function withProject(
  files: Record<string, string>,
  config: object,
  run: (configPath: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "spec-clarify-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    await writeFile(join(dir, "spec-clarify.config.json"), JSON.stringify(config));
    await run(join(dir, "spec-clarify.config.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const LOGIN_REVIEW = "# 登录审核\n\n## 问题\n\n### L1 锁定时长\n\n- 相关：T1\n";
const TASK_REVIEW = "# 任务审核\n\n## 问题\n\n### T1 删除确认\n";

test("several review documents form one site with separate groups and cross-document links", async () => {
  await withProject(
    { "reviews/login.md": LOGIN_REVIEW, "reviews/tasks.md": TASK_REVIEW },
    { reviews: [{ path: "reviews/login.md" }, { path: "./reviews/tasks.md", title: "任务" }] },
    async (configPath) => {
      const { review, reviews } = await loadWorkspace(await loadProjectConfig(configPath));
      assert.deepEqual(
        reviews.map((doc) => [doc.path, doc.title]),
        [
          ["reviews/login.md", "login"],
          ["reviews/tasks.md", "任务"],
        ],
      );
      // Groups with the same heading stay apart and are listed under their document.
      assert.deepEqual(
        review.groups.map((group) => [group.source, group.title, group.section]),
        [
          ["reviews/login.md", "login · 问题", "login"],
          ["reviews/tasks.md", "任务 · 问题", "任务"],
        ],
      );
      assert.notEqual(review.groups[0]?.key, review.groups[1]?.key);
      const [l1, t1] = review.items;
      assert.equal(t1?.group.source, "reviews/tasks.md");
      assert.equal(t1?.line, 5);
      assert.deepEqual(l1?.related, ["T1"]);
    },
  );
});

test("documentTitle defaults to filename without extension, supports heading mode, and honors review title override", async () => {
  const files = {
    "docs/prd/入职管理.md": "# 业务背景\n\n正文\n",
    "docs/prd/员工档案.md": "# 业务背景\n\n正文\n",
    "docs/README": "无扩展名文档\n",
    "docs/.md": "隐藏文件\n",
    "reviews/login.md": LOGIN_REVIEW,
    "reviews/tasks.md": TASK_REVIEW,
  };
  await withProject(
    files,
    {
      documents: ["docs/prd/*.md", "docs/README", "docs/.md"],
      reviews: [{ path: "reviews/login.md" }, { path: "reviews/tasks.md", title: "任务评审" }],
    },
    async (configPath) => {
      const config = await loadProjectConfig(configPath);
      assert.equal(config.documentTitle, "filename");
      const workspace = await loadWorkspace(config);
      assert.equal(workspace.resolve("docs/prd/入职管理.md")?.title, "入职管理");
      assert.equal(workspace.resolve("docs/prd/员工档案.md")?.title, "员工档案");
      assert.equal(workspace.resolve("docs/README")?.title, "README");
      assert.equal(workspace.resolve("docs/.md")?.title, ".md");
      assert.deepEqual(
        workspace.reviews.map((doc) => [doc.path, doc.title]),
        [
          ["reviews/login.md", "login"],
          ["reviews/tasks.md", "任务评审"],
        ],
      );
    },
  );

  await withProject(
    files,
    {
      documentTitle: "heading",
      documents: ["docs/prd/*.md", "docs/README", "docs/.md"],
      reviews: [{ path: "reviews/login.md" }, { path: "reviews/tasks.md", title: "任务评审" }],
    },
    async (configPath) => {
      const config = await loadProjectConfig(configPath);
      assert.equal(config.documentTitle, "heading");
      const workspace = await loadWorkspace(config);
      assert.equal(workspace.resolve("docs/prd/入职管理.md")?.title, "业务背景");
      assert.equal(workspace.resolve("docs/README")?.title, "README");
      assert.deepEqual(
        workspace.reviews.map((doc) => [doc.path, doc.title]),
        [
          ["reviews/login.md", "登录审核"],
          ["reviews/tasks.md", "任务评审"],
        ],
      );
    },
  );

  const schema = buildConfigJsonSchema() as {
    properties?: { documentTitle?: { enum?: string[]; default?: string } };
  };
  assert.deepEqual(schema.properties?.documentTitle?.enum, ["filename", "heading"]);
  assert.equal(schema.properties?.documentTitle?.default, "filename");
});

test("an item ID used in two review documents stops the site and names both places", async () => {
  await withProject(
    { "a.md": LOGIN_REVIEW, "b.md": LOGIN_REVIEW.replace("锁定时长", "另一个问题") },
    { reviews: [{ path: "a.md" }, { path: "b.md" }] },
    async (configPath) => {
      await assert.rejects(
        loadWorkspace(await loadProjectConfig(configPath)),
        (error) =>
          error instanceof SourceError &&
          error.message === "Duplicate item ID L1: a.md:5 and b.md:5",
      );
    },
  );
});

test("rejects a review listed twice or outside the project", async () => {
  await withProject(
    { "a.md": LOGIN_REVIEW },
    { reviews: [{ path: "a.md" }, { path: "./a.md" }] },
    (path) => assert.rejects(loadProjectConfig(path), /review a\.md is listed twice/),
  );
  await withProject({ "a.md": LOGIN_REVIEW }, { reviews: [{ path: "../a.md" }] }, (path) =>
    assert.rejects(loadProjectConfig(path), /lies outside the project/),
  );
});

test("revisions pair onto baseline docs, exclude rev dirs from baseline glob, and keep short names anchored to baseline", async () => {
  await withProject(
    {
      "reviews/login.md": LOGIN_REVIEW,
      "prd/account.md": "# 账号\n\n第 1 条\n第 2 条\n",
      "prd/area.md": "# 区域\n\n保持不变\n",
      "prd/v1/account.md": "# 账号\n\n第 1 条（改）\n第 2 条\n第 3 条\n",
      "prd/v1/added.md": "# 新增文档\n\n内容\n",
      "prd/v2/account.md": "# 账号\n\n第 1 条（改）\n第 2 条（V2）\n第 3 条\n",
    },
    {
      documents: ["prd/**/*.md"],
      revisions: [
        { id: "v1", label: "V1", dir: "prd/v1" },
        { id: "v2", label: "V2", dir: "prd/v2" },
      ],
      reviews: [{ path: "reviews/login.md" }],
    },
    async (configPath) => {
      const workspace = await loadWorkspace(await loadProjectConfig(configPath));
      assert.deepEqual(
        workspace.documents.map((doc) => doc.path),
        ["prd/account.md", "prd/area.md", "prd/v1/added.md", "reviews/login.md"],
      );
      const account = workspace.resolve("account.md");
      assert.equal(account?.path, "prd/account.md");
      assert.equal(account?.revisions?.length, 2);
      assert.deepEqual(account?.revisions?.[0]?.stats, { added: 2, removed: 1 });
      assert.equal(account?.revisions?.[0]?.baseId, undefined);
      // v2 diffs against v1 (not baseline)
      assert.deepEqual(account?.revisions?.[1]?.stats, { added: 1, removed: 1 });
      assert.equal(account?.revisions?.[1]?.baseId, "v1");

      const v1View = workspace.resolve("prd/v1/account.md");
      assert.equal(v1View?.path, "prd/v1/account.md");
      assert.deepEqual(v1View?.revision, { id: "v1", label: "V1", basePath: "prd/account.md" });
      assert.equal(workspace.resolve("v1/account.md")?.path, "prd/v1/account.md");

      // Newly added revision-only doc is resolvable by path, not short basename
      assert.equal(workspace.resolve("prd/v1/added.md")?.addedInRevision, "v1");
      assert.equal(workspace.resolve("added.md"), undefined);
    },
  );
});

test("rejects invalid revision configs and missing revision directories", async () => {
  await withProject(
    { "a.md": LOGIN_REVIEW },
    {
      revisions: [{ id: "v1", label: "V1", dir: "../outside" }],
      reviews: [{ path: "a.md" }],
    },
    (path) => assert.rejects(loadProjectConfig(path), /outside the project/),
  );
  await withProject(
    { "a.md": LOGIN_REVIEW },
    {
      revisions: [
        { id: "v1", label: "V1", dir: "prd/v1" },
        { id: "v1", label: "V1-dup", dir: "prd/v2" },
      ],
      reviews: [{ path: "a.md" }],
    },
    (path) => assert.rejects(loadProjectConfig(path), /duplicated/),
  );
  await withProject(
    { "reviews/a.md": LOGIN_REVIEW },
    {
      revisions: [{ id: "v1", label: "V1", dir: "reviews" }],
      reviews: [{ path: "reviews/a.md" }],
    },
    (path) => assert.rejects(loadProjectConfig(path), /overlaps review/),
  );
  await withProject(
    { "a.md": LOGIN_REVIEW },
    {
      revisions: [{ id: "v1", label: "V1", dir: "prd/v1" }],
      reviews: [{ path: "a.md" }],
    },
    async (path) => {
      const config = await loadProjectConfig(path);
      await assert.rejects(
        loadWorkspace(config),
        (err) => err instanceof SourceError && /prd\/v1/.test(err.message),
      );
    },
  );
});

test("loads configured assets while skipping directories, loaded docs, config and database, and resolves paths", async () => {
  await withProject(
    {
      "reviews/login.md": LOGIN_REVIEW,
      "specs/reports/report.md": "# 报表\n",
      "specs/reports/月度汇总报表.pdf": "%PDF-1.4",
      "specs/reports/image 1.png": "png-bytes",
      "specs/reports/v1/report.md": "# 报表 V1\n",
      "specs/reports/v1/image 1.png": "png-v1-bytes",
      "specs/other/dup.png": "dup-1",
      "specs/extra/dup.png": "dup-2",
      "data/spec-clarify.db": "sqlite",
    },
    {
      documents: ["specs/reports/*.md"],
      assets: ["specs/**/*", "spec-clarify.config.json", "data/**"],
      revisions: [{ id: "v1", label: "V1", dir: "specs/reports/v1" }],
      reviews: [{ path: "reviews/login.md" }],
    },
    async (configPath) => {
      const workspace = await loadWorkspace(await loadProjectConfig(configPath));
      assert.deepEqual(
        workspace.assets.map((asset) => asset.path),
        [
          "specs/extra/dup.png",
          "specs/other/dup.png",
          "specs/reports/image 1.png",
          "specs/reports/v1/image 1.png",
          "specs/reports/月度汇总报表.pdf",
        ],
      );
      // Project-relative, @/ prefix, URL-encoded spaces, and document-relative resolution
      assert.equal(
        workspace.resolveAsset("specs/reports/image 1.png")?.path,
        "specs/reports/image 1.png",
      );
      assert.equal(
        workspace.resolveAsset("@/specs/reports/image%201.png")?.path,
        "specs/reports/image 1.png",
      );
      assert.equal(
        workspace.resolveAsset("image 1.png", "specs/reports/report.md")?.path,
        "specs/reports/image 1.png",
      );
      assert.equal(
        workspace.resolveAsset("image 1.png", "specs/reports/v1/report.md")?.path,
        "specs/reports/v1/image 1.png",
      );
      // Unique basename resolves from anywhere; ambiguous basename does not
      assert.equal(
        workspace.resolveAsset("月度汇总报表.pdf")?.path,
        "specs/reports/月度汇总报表.pdf",
      );
      assert.equal(workspace.resolveAsset("dup.png"), undefined);
      assert.equal(
        workspace.resolveAsset("dup.png", "specs/other/doc.md")?.path,
        "specs/other/dup.png",
      );
    },
  );
});

test("rejects assets outside the project root including symlink escapes", async () => {
  const outer = await mkdtemp(join(tmpdir(), "spec-clarify-outside-"));
  try {
    const outsideFile = join(outer, "secret.png");
    await writeFile(outsideFile, "secret");
    const projectDir = join(outer, "project");
    await mkdir(join(projectDir, "assets"), { recursive: true });
    await writeFile(join(projectDir, "a.md"), LOGIN_REVIEW);
    await writeFile(
      join(projectDir, "spec-clarify.config.json"),
      JSON.stringify({ assets: ["../secret.png"], reviews: [{ path: "a.md" }] }),
    );
    const parentConfig = await loadProjectConfig(join(projectDir, "spec-clarify.config.json"));
    await assert.rejects(
      loadWorkspace(parentConfig),
      (err) => err instanceof SourceError && /lies outside the project/.test(err.message),
    );

    await symlink(outsideFile, join(projectDir, "assets", "escape.png"));
    await writeFile(
      join(projectDir, "spec-clarify.config.json"),
      JSON.stringify({ assets: ["assets/**"], reviews: [{ path: "a.md" }] }),
    );
    const symlinkConfig = await loadProjectConfig(join(projectDir, "spec-clarify.config.json"));
    await assert.rejects(
      loadWorkspace(symlinkConfig),
      (err) => err instanceof SourceError && /lies outside the project/.test(err.message),
    );
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
});

test("accepts $schema in config while keeping strict mode and builds a Draft 2020-12 JSON Schema", async () => {
  await withProject(
    { "a.md": LOGIN_REVIEW },
    {
      $schema: "./node_modules/spec-clarify/dist/config.schema.json",
      reviews: [{ path: "a.md" }],
    },
    async (configPath) => {
      const config = await loadProjectConfig(configPath);
      assert.equal(config.reviews[0]?.path, "a.md");
    },
  );
  await withProject(
    { "a.md": LOGIN_REVIEW },
    {
      $schema: "./node_modules/spec-clarify/dist/config.schema.json",
      unknownField: true,
      reviews: [{ path: "a.md" }],
    },
    (configPath) => assert.rejects(loadProjectConfig(configPath), /Unrecognized key/),
  );

  const schema = buildConfigJsonSchema();
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["reviews"]);
  const properties = schema.properties as Record<string, unknown>;
  assert.ok("$schema" in properties);
  assert.ok("reviews" in properties);
  const reviewsProp = properties.reviews as { items?: { anyOf?: Array<Record<string, unknown>> } };
  assert.equal(reviewsProp.items?.anyOf?.length, 2);
});

test("auto-discovers document-referenced local attachments as runtime fallback while enforcing security boundaries", async () => {
  const outer = await mkdtemp(join(tmpdir(), "spec-clarify-fallback-outside-"));
  try {
    const outsidePng = join(outer, "outside.png");
    await writeFile(outsidePng, "outside-secret");
    const projectDir = join(outer, "project");
    await mkdir(join(projectDir, "docs/小包客户预报及余额监控/图片和附件"), { recursive: true });
    await mkdir(join(projectDir, "node_modules/pkg"), { recursive: true });
    await mkdir(join(projectDir, "src"), { recursive: true });

    await writeFile(join(projectDir, "docs/小包客户预报及余额监控/图片和附件/001.png"), "png-1");
    await writeFile(join(projectDir, "docs/小包客户预报及余额监控/图片和附件/002.png"), "png-2");
    await writeFile(join(projectDir, "docs/小包客户预报及余额监控/图片和附件/模板.xlsx"), "xlsx-1");
    await writeFile(
      join(projectDir, "docs/小包客户预报及余额监控/图片和附件/unlinked.pdf"),
      "%PDF-1.4",
    );
    await writeFile(
      join(projectDir, "docs/小包客户预报及余额监控/图片和附件/review-only.png"),
      "png-review",
    );
    await symlink(
      outsidePng,
      join(projectDir, "docs/小包客户预报及余额监控/图片和附件/escape.png"),
    );
    await writeFile(join(projectDir, ".env"), "SECRET=1");
    await writeFile(join(projectDir, "node_modules/pkg/a.png"), "pkg-png");
    await writeFile(join(projectDir, "README.md"), "# readme\n");
    await writeFile(join(projectDir, "package.json"), "{}");
    await writeFile(join(projectDir, "src/app.ts"), "export const x = 1;\n");

    await writeFile(
      join(projectDir, "docs/小包客户预报及余额监控/spec.md"),
      [
        "# 小包客户预报及余额监控",
        "",
        "![image.png](图片和附件/001.png)",
        "![win](图片和附件\\002.png?v=1)",
        "[附件](图片和附件/模板.xlsx#sheet=1)",
        "![missing](图片和附件/not-found.png)",
        "![outside](../../../outside.png)",
        "![symlink](图片和附件/escape.png)",
        "[env](../../.env)",
        "[nm](../../node_modules/pkg/a.png)",
        "[readme](../../README.md)",
        "[pkg](../../package.json)",
        "[code](../../src/app.ts)",
      ].join("\n"),
    );
    await writeFile(
      join(projectDir, "docs/review.md"),
      [
        "# 审核",
        "",
        "## 余额",
        "",
        "### B1 核对示意图",
        "- 文档：spec.md",
        "",
        "见 ![图](图片和附件/review-only.png?v=2)。",
      ].join("\n"),
    );
    await writeFile(
      join(projectDir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["docs/**/*.md"],
        reviews: [{ path: "docs/review.md" }],
      }),
    );

    const workspace = await loadWorkspace(
      await loadProjectConfig(join(projectDir, "spec-clarify.config.json")),
    );
    assert.deepEqual(
      workspace.assets.map((asset) => [asset.path, asset.source]),
      [
        ["docs/小包客户预报及余额监控/图片和附件/001.png", "referenced"],
        ["docs/小包客户预报及余额监控/图片和附件/002.png", "referenced"],
        ["docs/小包客户预报及余额监控/图片和附件/review-only.png", "referenced"],
        ["docs/小包客户预报及余额监控/图片和附件/模板.xlsx", "referenced"],
      ],
    );

    // resolveAsset also normalizes backslashes, percent-encoded backslashes, query strings, and fragments
    assert.equal(
      workspace.resolveAsset("图片和附件\\002.png?v=1#top", "docs/小包客户预报及余额监控/spec.md")
        ?.path,
      "docs/小包客户预报及余额监控/图片和附件/002.png",
    );
    assert.equal(
      workspace.resolveAsset(
        "%E5%9B%BE%E7%89%87%E5%92%8C%E9%99%84%E4%BB%B6%5C002.png?v=1",
        "docs/小包客户预报及余额监控/spec.md",
      )?.path,
      "docs/小包客户预报及余额监控/图片和附件/002.png",
    );

    // Explicit assets config takes precedence (`source: "config"`) and also includes unlinked siblings
    await writeFile(
      join(projectDir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["docs/**/*.md"],
        assets: ["docs/**/图片和附件/*.{png,xlsx,pdf}"],
        reviews: [{ path: "docs/review.md" }],
      }),
    );
    // Remove escape symlink before testing explicit glob (explicit glob rejects symlinks outside root)
    await rm(join(projectDir, "docs/小包客户预报及余额监控/图片和附件/escape.png"));
    const configured = await loadWorkspace(
      await loadProjectConfig(join(projectDir, "spec-clarify.config.json")),
    );
    assert.deepEqual(
      configured.assets.map((asset) => [asset.path, asset.source]),
      [
        ["docs/小包客户预报及余额监控/图片和附件/001.png", "config"],
        ["docs/小包客户预报及余额监控/图片和附件/002.png", "config"],
        ["docs/小包客户预报及余额监控/图片和附件/review-only.png", "config"],
        ["docs/小包客户预报及余额监控/图片和附件/unlinked.pdf", "config"],
        ["docs/小包客户预报及余额监控/图片和附件/模板.xlsx", "config"],
      ],
    );

    // Explicit wildcard assets glob must still exclude dotfiles (.git, .env) and node_modules
    await mkdir(join(projectDir, ".git"), { recursive: true });
    await writeFile(join(projectDir, ".git/config"), "[core]\n");
    await writeFile(join(projectDir, ".env"), "SECRET=1\n");
    await mkdir(join(projectDir, "node_modules/pkg"), { recursive: true });
    await writeFile(join(projectDir, "node_modules/pkg/file.png"), Buffer.from([1, 2, 3]));
    await writeFile(
      join(projectDir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["docs/**/*.md"],
        assets: ["**/*"],
        reviews: [{ path: "docs/review.md" }],
      }),
    );
    const wildcard = await loadWorkspace(
      await loadProjectConfig(join(projectDir, "spec-clarify.config.json")),
    );
    const wildcardPaths = wildcard.assets.map((a) => a.path);
    assert.ok(wildcardPaths.includes("docs/小包客户预报及余额监控/图片和附件/001.png"));
    assert.ok(
      !wildcardPaths.some((p) => p.includes(".git") || p === ".env" || p.includes("node_modules")),
    );

    // WorkspaceCache reuses workspace when files are untouched and invalidates immediately on edits
    const wildcardConfig = await loadProjectConfig(join(projectDir, "spec-clarify.config.json"));
    const cache = new WorkspaceCache(wildcardConfig);
    const first = await cache.get();
    const [second, third] = await Promise.all([cache.get(), cache.get()]);
    assert.equal(first, second);
    assert.equal(second, third);

    await writeFile(
      join(projectDir, "docs/review.md"),
      "# 审核\n\n## 组\n\n### A1 新标题\n\n- 文档：docs/小包客户预报及余额监控/spec.md\n\n正文已修改\n",
    );
    const refreshed = await cache.get();
    assert.notEqual(refreshed, first);
    assert.equal(refreshed.review.items[0]?.title, "新标题");
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
});
