import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export interface FontBundle {
  css: string;
  files: ReadonlyMap<string, string>;
  preloadHrefs: readonly string[];
}

interface FontSourceSpec {
  packageName: string;
  cssFiles: readonly string[];
  excludeCjkPunctuation?: boolean;
  sizeAdjust?: string;
  preloadFiles?: readonly string[];
}

const FONT_SOURCES: readonly FontSourceSpec[] = [
  {
    packageName: "@fontsource-variable/inter",
    cssFiles: ["standard.css", "standard-italic.css"],
    excludeCjkPunctuation: true,
    sizeAdjust: "96.5%",
    preloadFiles: ["inter-latin-standard-normal.woff2"],
  },
  {
    packageName: "@fontsource-variable/jetbrains-mono",
    cssFiles: ["wght.css", "wght-italic.css"],
    preloadFiles: ["jetbrains-mono-latin-wght-normal.woff2"],
  },
  {
    packageName: "@fontsource-variable/noto-sans-sc",
    cssFiles: ["wght.css"],
  },
];

// Split U+2000-206F to leave CJK quotes (“” ‘’) and em-dash/ellipsis (— …) to the CJK font.
const LATIN_PUNCTUATION_RANGE = "U+2000-2013,U+2015-2017,U+201A-201B,U+201E-2025,U+2027-206F";

export function loadFontBundle(): FontBundle {
  const require = createRequire(import.meta.url);
  const files = new Map<string, string>();
  const cssParts: string[] = [];
  const preloadHrefs: string[] = [];

  for (const spec of FONT_SOURCES) {
    const pkgDir = dirname(require.resolve(`${spec.packageName}/package.json`));
    for (const cssFile of spec.cssFiles) {
      const raw = readFileSync(join(pkgDir, cssFile), "utf8");
      let rewritten = raw
        .replace(/url\(\.\/files\/([a-z0-9._-]+\.woff2)\)/gi, (_match, filename: string) => {
          const fullPath = join(pkgDir, "files", filename);
          if (!existsSync(fullPath)) {
            throw new Error(`Missing font file ${filename} in ${spec.packageName}`);
          }
          const existing = files.get(filename);
          if (existing && existing !== fullPath) {
            throw new Error(`Duplicate font asset filename: ${filename}`);
          }
          files.set(filename, fullPath);
          return `url(/assets/fonts/${filename})`;
        })
        .replace(/format\(['"]woff2-variations['"]\)/gi, "format('woff2')");

      if (spec.excludeCjkPunctuation) {
        rewritten = rewritten.replace(/U\+2000-206F/g, LATIN_PUNCTUATION_RANGE);
      }
      if (spec.sizeAdjust) {
        rewritten = rewritten.replace(/(\n\})/g, `\n  size-adjust: ${spec.sizeAdjust};$1`);
      }

      cssParts.push(rewritten.trim());
    }

    for (const filename of spec.preloadFiles ?? []) {
      if (!files.has(filename)) {
        throw new Error(`Preload font file ${filename} not registered by ${spec.packageName}`);
      }
      preloadHrefs.push(`/assets/fonts/${filename}`);
    }
  }

  return {
    css: `${cssParts.join("\n\n")}\n`,
    files,
    preloadHrefs,
  };
}
