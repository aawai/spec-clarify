import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadFontBundle } from "./fonts.js";

export const SITE_STYLE_FILES = [
  "base.css",
  "triage.css",
  "docs.css",
  "responsive.css",
  "print.css",
] as const;

export interface Stylesheet {
  href: string;
  css: string;
}

export interface ClientScript {
  href: string;
  js: string;
}

function stylesheet(name: string, css: string): Stylesheet {
  const hash = createHash("sha256").update(css).digest("hex").slice(0, 12);
  return { href: `/assets/${name}.${hash}.css`, css };
}

function resolveClientBundle(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "web-client.js"),
    join(currentDir, "../../dist/web-client.js"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  return "";
}

function resolveUiSdkCss(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(currentDir, "ui-sdk.css"), join(currentDir, "../../dist/ui-sdk.css")];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  // Fallback for dev/test via tsx before a full build.
  return readFileSync(createRequire(import.meta.url).resolve("@ui-sdk/core/web.css"), "utf8");
}

function resolveSiteCss(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  // Prefer modular source CSS when running directly from src/ (dev & tests).
  const sourceStylesDir = join(currentDir, "styles");
  if (existsSync(join(sourceStylesDir, SITE_STYLE_FILES[0]))) {
    return SITE_STYLE_FILES.map((file) => readFileSync(join(sourceStylesDir, file), "utf8")).join(
      "\n",
    );
  }
  // Built package reads the pre-bundled dist/site.css adjacent to the compiled module.
  const bundled = [join(currentDir, "site.css"), join(currentDir, "../../dist/site.css")];
  for (const path of bundled) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  throw new Error("Unable to locate site stylesheet bundle (site.css)");
}

const FONT_BUNDLE = loadFontBundle();

export const FONT_FILES: ReadonlyMap<string, string> = FONT_BUNDLE.files;
export const PRELOAD_FONT_HREFS: readonly string[] = FONT_BUNDLE.preloadHrefs;

export const STYLESHEETS: readonly Stylesheet[] = [
  stylesheet("fonts", FONT_BUNDLE.css),
  stylesheet("ui-sdk", resolveUiSdkCss()),
  stylesheet("site", resolveSiteCss()),
];

const clientBundle = resolveClientBundle();
const clientHash = createHash("sha256").update(clientBundle).digest("hex").slice(0, 12);

export const CLIENT_SCRIPT: ClientScript = {
  href: `/assets/ui.${clientHash}.js`,
  js: clientBundle,
};
