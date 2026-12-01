import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Resolves the installed spec-clarify package version from both `src/` and bundled `dist/`. */
export function resolvePackageVersion(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(currentDir, "../package.json"), join(currentDir, "../../package.json")];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "name" in parsed &&
        parsed.name === "spec-clarify" &&
        "version" in parsed &&
        typeof parsed.version === "string"
      ) {
        return parsed.version;
      }
    } catch {
      // Ignore unreadable or malformed package.json candidates.
    }
  }
  return "0.0.0";
}
