import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rmdir, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG_FILE } from "../project.js";
import { resolvePackageVersion } from "../version.js";
import { UsageError } from "./args.js";

export const DEFAULT_SKILL_TARGET = ".agents/skills/spec-clarify";

export interface SkillInstallResult {
  version: string;
  target: string;
  updated: boolean;
  fileCount: number;
  removedFiles: string[];
  legacyDir?: string;
}

export type SkillCheckResult =
  | {
      status: "up_to_date";
      version: string;
      target: string;
      fileCount: number;
      legacyDir?: string;
    }
  | {
      status: "missing";
      version: string;
      target: string;
      targetFlag: string;
      legacyDir?: string;
    }
  | {
      status: "drifted";
      version: string;
      target: string;
      targetFlag: string;
      missing: string[];
      modified: string[];
      extra: string[];
      legacyDir?: string;
    };

async function listRelativeFiles(rootDir: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(full, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

async function pruneEmptyDirs(dir: string, stopAt: string): Promise<void> {
  let current = dir;
  while (current !== stopAt && current.startsWith(`${stopAt}${sep}`)) {
    const remaining = await readdir(current);
    if (remaining.length > 0) break;
    await rmdir(current);
    current = dirname(current);
  }
}

function detectLegacySkillSibling(target: string): string | undefined {
  if (basename(target) !== "spec-clarify") return undefined;
  const legacyDir = join(dirname(target), "spec-clarify-review");
  return existsSync(legacyDir) ? legacyDir : undefined;
}

/** Resolves the embedded skill directory from both `src/cli/` and bundled `dist/`. */
export async function resolveSkillSourceDir(): Promise<string> {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "../skills/spec-clarify"),
    join(currentDir, "../../skills/spec-clarify"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      await stat(candidate);
      return candidate;
    }
  }
  const fallback = candidates[0]!;
  await stat(fallback);
  return fallback;
}

export function resolveSkillTarget(rawTarget: string | undefined): string {
  if (rawTarget !== undefined && !rawTarget.trim()) {
    throw new UsageError("--target 不能为空", { command: "skill" });
  }
  return resolve(rawTarget?.trim() || DEFAULT_SKILL_TARGET);
}

export async function installSkill(rawTarget: string | undefined): Promise<SkillInstallResult> {
  const sourceDir = await resolveSkillSourceDir();
  const target = resolveSkillTarget(rawTarget);
  if (target === sourceDir) {
    throw new UsageError("目标目录不能与内置 Skill 目录相同", { command: "skill" });
  }
  if (
    existsSync(join(target, ".git")) ||
    existsSync(join(target, "package.json")) ||
    existsSync(join(target, DEFAULT_CONFIG_FILE))
  ) {
    throw new UsageError(
      "--target 须指向独立的 Skill 目录（如 .agents/skills/spec-clarify），不能指向项目根目录",
      { command: "skill" },
    );
  }
  const sourceFiles = await listRelativeFiles(sourceDir);
  const sourceSet = new Set(sourceFiles);
  const existed = existsSync(target);
  await mkdir(dirname(target), { recursive: true });
  await cp(sourceDir, target, { recursive: true, force: true });
  const removedFiles: string[] = [];
  if (existed) {
    const installedFiles = await listRelativeFiles(target);
    for (const rel of installedFiles) {
      if (!sourceSet.has(rel)) {
        const obsolete = join(target, ...rel.split("/"));
        await unlink(obsolete);
        await pruneEmptyDirs(dirname(obsolete), target);
        removedFiles.push(rel);
      }
    }
  }
  return {
    version: resolvePackageVersion(),
    target,
    updated: existed,
    fileCount: sourceFiles.length,
    removedFiles,
    legacyDir: detectLegacySkillSibling(target),
  };
}

export async function checkSkill(rawTarget: string | undefined): Promise<SkillCheckResult> {
  const sourceDir = await resolveSkillSourceDir();
  const target = resolveSkillTarget(rawTarget);
  const targetFlag = rawTarget?.trim() ? ` --target ${rawTarget.trim()}` : "";
  const version = resolvePackageVersion();
  const legacyDir = detectLegacySkillSibling(target);

  if (!existsSync(target)) {
    return { status: "missing", version, target, targetFlag, legacyDir };
  }

  const sourceFiles = await listRelativeFiles(sourceDir);
  const targetFiles = await listRelativeFiles(target);
  const sourceSet = new Set(sourceFiles);
  const targetSet = new Set(targetFiles);
  const missing = sourceFiles.filter((file) => !targetSet.has(file));
  const extra = targetFiles.filter((file) => !sourceSet.has(file));
  const modified: string[] = [];
  for (const file of sourceFiles) {
    if (!targetSet.has(file)) continue;
    const [srcBuf, dstBuf] = await Promise.all([
      readFile(join(sourceDir, ...file.split("/"))),
      readFile(join(target, ...file.split("/"))),
    ]);
    if (Buffer.compare(srcBuf, dstBuf) !== 0) {
      modified.push(file);
    }
  }
  if (!missing.length && !modified.length && !extra.length) {
    return {
      status: "up_to_date",
      version,
      target,
      fileCount: sourceFiles.length,
      legacyDir,
    };
  }
  return {
    status: "drifted",
    version,
    target,
    targetFlag,
    missing,
    modified,
    extra,
    legacyDir,
  };
}
