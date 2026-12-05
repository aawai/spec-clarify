import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const NPM_CMD = process.platform === "win32" ? "npm.cmd" : "npm";

async function run(command, args, cwd) {
  return execFileAsync(command, args, {
    cwd,
    env: { ...process.env, npm_config_loglevel: "error" },
  });
}

const repoRoot = resolve(".");
const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
const workDir = await mkdtemp(join(tmpdir(), "spec-clarify-pack-"));

try {
  const { stdout: packStdout } = await run(
    NPM_CMD,
    ["pack", "--pack-destination", workDir],
    repoRoot,
  );
  const tarballName = packStdout
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  assert.ok(tarballName?.endsWith(".tgz"), `Unexpected npm pack output: ${packStdout}`);
  const tarballPath = join(workDir, tarballName);

  const consumerDir = join(workDir, "consumer");
  await mkdir(consumerDir, { recursive: true });
  await writeFile(
    join(consumerDir, "package.json"),
    `${JSON.stringify({ name: "consumer-smoke", private: true, type: "module" }, null, 2)}\n`,
  );

  await run(
    NPM_CMD,
    ["install", "--prefer-offline", "--no-audit", "--no-fund", tarballPath],
    consumerDir,
  );

  // Build-only UI SDK packages must not be installed into consumer node_modules.
  assert.equal(
    existsSync(join(consumerDir, "node_modules/@ui-sdk/core")),
    false,
    "@ui-sdk/core should not be installed as a runtime dependency",
  );
  assert.equal(
    existsSync(join(consumerDir, "node_modules/@ui-sdk/web")),
    false,
    "@ui-sdk/web should not be installed as a runtime dependency",
  );

  const installedDist = join(consumerDir, "node_modules/spec-clarify/dist");
  for (const file of [
    "cli.mjs",
    "index.mjs",
    "index.d.mts",
    "server.mjs",
    "server.d.mts",
    "web-client.js",
    "ui-sdk.css",
    "config.schema.json",
  ]) {
    assert.ok(existsSync(join(installedDist, file)), `Missing packaged artifact dist/${file}`);
  }

  // Library entries must remain free of CLI Ink/React runtime imports.
  for (const libFile of ["index.mjs", "server.mjs"]) {
    const code = await readFile(join(installedDist, libFile), "utf8");
    assert.equal(
      code.includes('"ink"') || code.includes("'ink'"),
      false,
      `dist/${libFile} must not import ink`,
    );
    assert.equal(
      code.includes('"react"') || code.includes("'react'"),
      false,
      `dist/${libFile} must not import react`,
    );
  }

  const binPath = join(
    consumerDir,
    "node_modules/.bin",
    process.platform === "win32" ? "spec-clarify.cmd" : "spec-clarify",
  );

  const { stdout: versionOut } = await run(binPath, ["--version"], consumerDir);
  assert.equal(versionOut.trim(), pkg.version);

  const { stdout: helpOut } = await run(binPath, ["--help"], consumerDir);
  assert.match(helpOut, /spec-clarify/);
  assert.match(helpOut, /项目与站点/);

  const { stdout: serveHelpOut } = await run(binPath, ["serve", "--help"], consumerDir);
  assert.match(serveHelpOut, /SPEC_CLARIFY_PORT/);

  await run(binPath, ["init", "--title", "冒烟项目", "--with-skill"], consumerDir);
  const initConfig = JSON.parse(
    await readFile(join(consumerDir, "spec-clarify.config.json"), "utf8"),
  );
  assert.equal(initConfig.$schema, "./node_modules/spec-clarify/dist/config.schema.json");

  const { stdout: checkOut } = await run(binPath, ["check"], consumerDir);
  assert.match(checkOut, /共 1 个条目/);

  await run(binPath, ["skill", "check"], consumerDir);

  const { stdout: mcpOut } = await run(binPath, ["mcp", "--print-config"], consumerDir);
  const mcpConfig = JSON.parse(mcpOut);
  assert.deepEqual(mcpConfig.mcpServers["spec-clarify"].args, [
    "--no-install",
    "--",
    "spec-clarify",
    "mcp",
  ]);

  await run(binPath, ["user", "add", "admin", "--name", "管理员", "--role", "admin"], consumerDir);

  const { stdout: exportOut } = await run(binPath, ["export"], consumerDir);
  assert.match(exportOut, /# 冒烟项目 澄清记录/);

  // Verify ESM imports from both "spec-clarify" and "spec-clarify/server" in the consumer package.
  const consumerScript = `
    import assert from "node:assert/strict";
    import {
      buildConfigJsonSchema,
      itemState,
      loadProjectConfig,
      loadWorkspace,
      renderExport,
    } from "spec-clarify";
    import { createApp, EntryStore, openDatabase, UserStore } from "spec-clarify/server";

    const schema = buildConfigJsonSchema();
    assert.equal(schema.additionalProperties, false);

    const config = await loadProjectConfig("spec-clarify.config.json");
    const ws = await loadWorkspace(config);
    assert.equal(ws.review.items.length, 1);
    assert.equal(itemState(ws.review.items[0], undefined).status, "open");

    const client = await openDatabase(config.databasePath);
    try {
      const entries = new EntryStore(client);
      const users = new UserStore(client);
      const md = renderExport({
        title: config.title,
        sources: ws.reviews.map((doc) => doc.path),
        review: ws.review,
        entries: await entries.all(),
        activity: await entries.activity(),
        resolutions: await entries.allResolutions(),
        generatedAt: new Date(),
      });
      assert.match(md, /EX1/);

      const app = createApp({ config, entries, users });
      const loginRes = await app.request("/login");
      assert.equal(loginRes.status, 200);
      const html = await loginRes.text();

      const cssHrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(
        (m) => m[1],
      );
      assert.ok(cssHrefs.length >= 3, "Expected fonts, ui-sdk, and site stylesheets");
      let sawUiSdkLayer = false;
      let fontUrl;
      for (const href of cssHrefs) {
        const res = await app.request(href);
        assert.equal(res.status, 200);
        const css = await res.text();
        assert.ok(css.length > 0, \`Empty stylesheet: \${href}\`);
        if (css.includes("@layer")) sawUiSdkLayer = true;
        if (!fontUrl) {
          const match = css.match(/url\\((\\/assets\\/fonts\\/[a-z0-9._-]+\\.woff2)\\)/i);
          if (match?.[1]) fontUrl = match[1];
        }
      }
      assert.ok(sawUiSdkLayer, "Expected bundled @ui-sdk/core CSS");
      assert.ok(fontUrl, "Expected self-hosted font URL in fonts stylesheet");
      const fontRes = await app.request(fontUrl);
      assert.equal(fontRes.status, 200);
      assert.equal(fontRes.headers.get("content-type"), "font/woff2");
      assert.ok((await fontRes.arrayBuffer()).byteLength > 1000, "Expected non-empty woff2 font");

      const scriptMatch = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/);
      assert.ok(scriptMatch?.[1], "Expected client module script");
      const jsRes = await app.request(scriptMatch[1]);
      assert.equal(jsRes.status, 200);
      const js = await jsRes.text();
      assert.ok(js.length > 1000, "Expected non-empty bundled web-client.js");
    } finally {
      client.close();
    }
  `;
  await run(process.execPath, ["--input-type=module", "-e", consumerScript], consumerDir);
  console.log(`verify:pack 通过（spec-clarify@${pkg.version}）`);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
