import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const STYLES_DIR = join(dirname(fileURLToPath(import.meta.url)), "styles");

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

async function readSheet(name: string): Promise<string> {
  return stripComments(await readFile(join(STYLES_DIR, name), "utf8"));
}

test("business stylesheets contain zero raw color literals", async () => {
  const rawColorRe = /(#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\()/g;
  for (const file of ["triage.css", "docs.css", "responsive.css"]) {
    const css = await readSheet(file);
    const matches = css.match(rawColorRe) ?? [];
    assert.deepEqual(
      matches,
      [],
      `${file} must use semantic color tokens, found: ${matches.join(", ")}`,
    );
  }
});

test("base.css neutral gray tokens enforce zero chroma (C = 0)", async () => {
  const base = await readSheet("base.css");
  const neutralPrefixes = [
    "--ink",
    "--surface-",
    "--rule",
    "--line-number",
    "--scrollbar",
    "--login-grid-line",
    "--scroll-shadow",
  ];
  const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const match of base.matchAll(declRe)) {
    const token = match[1]!;
    const value = match[2]!;
    if (!neutralPrefixes.some((prefix) => token.startsWith(prefix))) continue;
    const oklchCalls = value.match(/oklch\([^)]+\)/g) ?? [];
    for (const call of oklchCalls) {
      assert.match(
        call,
        /^oklch\(\s*[\d.]+%\s+0\s+0(?:\s*\/\s*[\d.]+)?\s*\)$/,
        `base.css neutral token ${token} must keep chroma C = 0, got: ${call}`,
      );
    }
  }
});

test("all stylesheets enforce <= 3px regular border-radius and <= 200ms transitions", async () => {
  const radiusRe = /border-radius\s*:\s*([^;]+);/g;
  const durationRe = /(?:transition|animation)(?:-duration)?\s*:\s*([^;]+);/g;

  for (const file of ["base.css", "triage.css", "docs.css", "responsive.css", "print.css"]) {
    const css = await readSheet(file);
    for (const match of css.matchAll(radiusRe)) {
      const val = match[1]!.trim();
      const pxMatches = val.match(/(\d+(?:\.\d+)?)px/g) ?? [];
      for (const px of pxMatches) {
        const num = Number.parseFloat(px);
        // Allow 999px pill capsules, 0-3px regular radii, and 1px/2px inside calc(var(--ui-radius) - ...)
        assert.ok(
          num <= 3 || num === 999,
          `${file} has border-radius > 3px (${val}); use <= 3px or 999px/50%`,
        );
      }
    }
    for (const match of css.matchAll(durationRe)) {
      const val = match[1]!.trim();
      const msMatches = val.match(/(\d+(?:\.\d+)?)ms/g) ?? [];
      for (const ms of msMatches) {
        const num = Number.parseFloat(ms);
        assert.ok(num <= 200, `${file} has motion duration > 200ms (${val})`);
      }
    }
  }
});

test("print.css hides interactive workbench chrome", async () => {
  const printCss = await readSheet("print.css");
  for (const selector of [
    ".top-rail",
    ".rail-account-menu",
    ".split-resizer",
    ".detail-strip__sticky",
    ".code-block__copy",
    "ui-toast-region",
    ".composer-ac",
  ]) {
    assert.ok(printCss.includes(selector), `print.css must hide ${selector}`);
  }
});

test(".batch-check stacks above .queue-item .item-link::after overlay", async () => {
  const triageCss = await readSheet("triage.css");
  const match = /\.batch-check\s*\{([^}]+)\}/.exec(triageCss);
  assert.ok(match?.[1], "triage.css must define .batch-check");
  assert.match(match[1], /position\s*:\s*relative/);
  assert.match(match[1], /z-index\s*:\s*[1-9]\d*/);
});
