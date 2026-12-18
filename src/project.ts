import { glob, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, posix, relative, resolve, sep } from "node:path";
import MarkdownIt, { type MarkdownIt as MarkdownItInstance } from "markdown-it";
import { z } from "zod";
import {
  classifyAsset,
  isAutoDiscoverableAsset,
  parseLocalAssetRef,
  type AssetKind,
} from "./assets.js";
import { diffStats } from "./render/diff.js";
import { stripInlineHtmlForTitle } from "./render/inline-html.js";
import {
  ADAPTER_NAMES,
  ADAPTER_OPTION_SCHEMAS,
  ADAPTERS,
  type AdapterName,
  type ReviewParser,
} from "./review/adapters/index.js";
import { buildReview, type ParsedReview, type Review } from "./review/model.js";
export const DEFAULT_CONFIG_FILE = "spec-clarify.config.json";
export const DOCUMENT_TITLE_MODES = ["filename", "heading"] as const;
export type DocumentTitleMode = (typeof DOCUMENT_TITLE_MODES)[number];
export const WEBHOOK_EVENTS = [
  "clarification",
  "question",
  "discussion_ack",
  "resolution",
  "assignment",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

const WebhookEntry = z
  .object({
    url: z
      .string()
      .trim()
      .url("Webhook url must be a valid http:// or https:// URL")
      .refine((u) => /^https?:\/\//i.test(u), "Webhook url must start with http:// or https://")
      .describe("HTTP(S) endpoint receiving POST JSON webhook notifications"),
    events: z
      .array(z.enum(WEBHOOK_EVENTS))
      .min(1)
      .default([...WEBHOOK_EVENTS])
      .describe("Event types that trigger this webhook (defaults to all events)"),
    secret: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Optional HMAC-SHA256 signing secret; supports "${ENV_VAR}" environment variable interpolation',
      ),
    timeoutMs: z
      .number()
      .int()
      .min(500)
      .max(30000)
      .default(5000)
      .describe("Request timeout in milliseconds (500–30000, default 5000)"),
  })
  .strict();

const RevisionEntry = z
  .object({
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/, "Revision id must match /^[A-Za-z0-9_-]+$/")
      .describe("Unique revision identifier used in URLs and document references"),
    label: z.string().trim().min(1).describe("Display label shown in the revision switcher"),
    dir: z
      .string()
      .min(1)
      .describe("Project-relative directory containing sparse Markdown overrides"),
    baseDir: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional baseline directory paired with this revision dir for parallel layouts (e.g. docs/v0 paired with docs/v1)",
      ),
    removed: z
      .array(z.string().trim().min(1))
      .optional()
      .describe("Optional baseline document paths declared removed/deprecated in this revision"),
  })
  .strict();

const SharedConfigFields = {
  /** JSON Schema reference for editor autocomplete and validation (ignored at runtime). */
  $schema: z
    .string()
    .min(1)
    .optional()
    .describe("JSON Schema path or URL for editor autocomplete and validation"),
  /** Site name shown in the header, page titles and the export. */
  title: z
    .string()
    .trim()
    .min(1)
    .default("规格澄清")
    .describe("Site name shown in the header, page titles and the export"),
  /** Glob patterns, relative to the config file, of the documents the reviews refer to. */
  documents: z
    .array(z.string().min(1))
    .default([])
    .describe("Glob patterns (relative to the config file) of source Markdown documents"),
  /** Glob patterns, relative to the config file, of project assets (images, PDFs, attachments). */
  assets: z
    .array(z.string().min(1))
    .default([])
    .describe("Glob patterns (relative to the config file) of project static assets"),
  /** Ordered sparse revision overlays layered on top of baseline documents. */
  revisions: z
    .array(RevisionEntry)
    .default([])
    .describe("Ordered sparse revision overlays layered on top of baseline documents"),
  /** Severity scale from most to least severe; determines chip colours and filter order. */
  severities: z
    .array(z.string().trim().min(1))
    .default([])
    .describe("Severity levels ordered from highest to lowest"),
  /** SQLite database, relative to the config file. One database holds one project. */
  database: z
    .string()
    .min(1)
    .default("data/spec-clarify.db")
    .describe("SQLite database path (relative to the config file or absolute)"),
  /** Default title source for source and review documents ("filename" or "heading"). */
  documentTitle: z
    .enum(DOCUMENT_TITLE_MODES)
    .default("filename")
    .describe(
      'Default title source for documents: "filename" (filename without extension, default) or "heading" (first `#` heading)',
    ),
  /** Render raw HTML inside documents. Only enable for documents you control. */
  trustDocumentHtml: z
    .boolean()
    .default(false)
    .describe("Render raw HTML inside source documents (off by default)"),
  /** Let documents load images from other origins (otherwise only same-origin and data: URLs). */
  allowExternalImages: z
    .boolean()
    .default(false)
    .describe("Allow source documents to load external images (off by default)"),
  /** Optional async webhook endpoints notified on clarifications, follow-ups, resolutions, and assignments. */
  webhooks: z
    .array(WebhookEntry)
    .default([])
    .describe("Optional async webhook endpoints for clarification and collaboration events"),
};

const ConfigFile = z
  .object({
    ...SharedConfigFields,
    /** Review documents clarified on this site; item IDs must be unique across all of them. */
    reviews: z
      .array(
        z
          .object({
            /** Review document, relative to the config file. */
            path: z.string().min(1),
            /** Name in the navigation and the export; overrides `documentTitle`. */
            title: z.string().trim().min(1).optional(),
            adapter: z.enum(ADAPTER_NAMES).default("markdown"),
            options: z.unknown().optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const ConfigJsonSchemaSource = z
  .object({
    ...SharedConfigFields,
    reviews: z
      .array(
        z.union([
          z
            .object({
              path: z.string().min(1).describe("Review document path relative to the config file"),
              title: z
                .string()
                .trim()
                .min(1)
                .optional()
                .describe("Display title used in navigation and exports"),
              adapter: z.literal("markdown").default("markdown").describe("Default review adapter"),
              options: ADAPTER_OPTION_SCHEMAS.markdown.optional(),
            })
            .strict(),
          z
            .object({
              path: z.string().min(1).describe("Review document path relative to the config file"),
              title: z
                .string()
                .trim()
                .min(1)
                .optional()
                .describe("Display title used in navigation and exports"),
              adapter: z.literal("prd-review").describe("Chinese PRD review report layout adapter"),
              options: ADAPTER_OPTION_SCHEMAS["prd-review"],
            })
            .strict(),
        ]),
      )
      .min(1)
      .describe("Review documents clarified on this site (at least one)"),
  })
  .strict();

/** Builds the Draft 2020-12 JSON Schema for `spec-clarify.config.json`. */
export function buildConfigJsonSchema(): Record<string, unknown> {
  return {
    title: "spec-clarify configuration",
    ...z.toJSONSchema(ConfigJsonSchemaSource, { io: "input" }),
  };
}

export interface ReviewSource {
  /** Project-relative path with `/` separators. */
  path: string;
  title?: string;
  adapter?: AdapterName;
  parse: ReviewParser;
}

export interface RevisionConfig {
  id: string;
  label: string;
  /** Project-relative directory path with `/` separators. */
  dir: string;
  /** Optional project-relative baseline directory paired with `dir` for parallel revision layouts. */
  baseDir?: string;
  /** Optional baseline document paths declared removed/deprecated in this revision. */
  removed?: string[];
}

export interface WebhookConfig {
  url: string;
  events: WebhookEventType[];
  secret?: string;
  timeoutMs: number;
}

export interface ProjectConfig {
  /** Directory containing the config file; every configured path is relative to it. */
  root: string;
  /** Resolved path to the configuration file itself. */
  configPath?: string;
  title: string;
  documentPatterns: string[];
  assetPatterns: string[];
  revisions: RevisionConfig[];
  reviews: ReviewSource[];
  severities: string[];
  databasePath: string;
  documentTitle?: DocumentTitleMode;
  trustDocumentHtml: boolean;
  allowExternalImages: boolean;
  webhooks?: WebhookConfig[];
}

export async function loadProjectConfig(configPath: string): Promise<ProjectConfig> {
  const file = resolve(configPath);
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read config ${file}: ${error instanceof Error ? error.message : error}`,
      {
        cause: error,
      },
    );
  }
  const parsed = ConfigFile.safeParse(json);
  if (!parsed.success) throw new Error(`Invalid config ${file}:\n${z.prettifyError(parsed.error)}`);
  const config = parsed.data;
  const root = dirname(file);
  const reviews = config.reviews.map((review): ReviewSource => ({
    path: toPosix(relative(root, resolve(root, review.path))),
    title: review.title,
    adapter: review.adapter,
    parse: ADAPTERS[review.adapter](review.options),
  }));
  const paths = new Set<string>();
  for (const review of reviews) {
    if (review.path.startsWith("../")) {
      throw new Error(`Invalid config ${file}: review ${review.path} lies outside the project`);
    }
    if (paths.has(review.path)) {
      throw new Error(`Invalid config ${file}: review ${review.path} is listed twice`);
    }
    paths.add(review.path);
  }
  const revisions = config.revisions.map((rev): RevisionConfig => {
    const dir = toPosix(relative(root, resolve(root, rev.dir)));
    const baseDir = rev.baseDir ? toPosix(relative(root, resolve(root, rev.baseDir))) : undefined;
    const removed = rev.removed?.map((entry) => entry.replaceAll("\\", "/").replace(/^\.\//, ""));
    return {
      id: rev.id,
      label: rev.label,
      dir,
      ...(baseDir !== undefined ? { baseDir } : {}),
      ...(removed && removed.length > 0 ? { removed } : {}),
    };
  });
  const revIds = new Set<string>();
  const revDirs: string[] = [];
  for (const rev of revisions) {
    if (revIds.has(rev.id)) {
      throw new Error(`Invalid config ${file}: revision id ${rev.id} is duplicated`);
    }
    revIds.add(rev.id);
    if (!rev.dir || rev.dir === "." || rev.dir.startsWith("../")) {
      throw new Error(
        `Invalid config ${file}: revision ${rev.id} dir ${rev.dir || "."} lies outside the project or at root`,
      );
    }
    if (rev.baseDir !== undefined && (rev.baseDir === "." || rev.baseDir.startsWith("../"))) {
      throw new Error(
        `Invalid config ${file}: revision ${rev.id} baseDir ${rev.baseDir || "."} lies outside the project or at root`,
      );
    }
    for (const review of reviews) {
      if (
        review.path === rev.dir ||
        review.path.startsWith(`${rev.dir}/`) ||
        rev.dir.startsWith(`${review.path}/`)
      ) {
        throw new Error(
          `Invalid config ${file}: revision ${rev.id} dir ${rev.dir} overlaps review ${review.path}`,
        );
      }
    }
    for (const prevDir of revDirs) {
      if (
        prevDir === rev.dir ||
        prevDir.startsWith(`${rev.dir}/`) ||
        rev.dir.startsWith(`${prevDir}/`)
      ) {
        throw new Error(
          `Invalid config ${file}: revision ${rev.id} dir ${rev.dir} overlaps revision dir ${prevDir}`,
        );
      }
    }
    revDirs.push(rev.dir);
  }
  return {
    root,
    configPath: file,
    title: config.title,
    documentPatterns: config.documents,
    assetPatterns: config.assets,
    revisions,
    reviews,
    severities: config.severities,
    databasePath: isAbsolute(config.database) ? config.database : resolve(root, config.database),
    documentTitle: config.documentTitle,
    trustDocumentHtml: config.trustDocumentHtml,
    allowExternalImages: config.allowExternalImages,
    webhooks: config.webhooks,
  };
}

/** A configured document or review source that cannot be read or parsed. */
export class SourceError extends Error {}

export interface DocumentRevision {
  id: string;
  label: string;
  /** Revision file's project-relative path, e.g. "prd/v1/account.md" (or baseline path when removed). */
  path: string;
  source: string;
  lineCount: number;
  /** True when this revision explicitly marks the document removed/deprecated. */
  removed?: boolean;
  /** Whether content changed relative to the previous existing revision (or baseline). */
  changed: boolean;
  stats: { added: number; removed: number };
  /** Revision id compared against (`undefined` means compared against baseline or newly added). */
  baseId?: string;
}

export interface SourceDocument {
  /** Path relative to the project root, with `/` separators; used in URLs. */
  path: string;
  title: string;
  source: string;
  lineCount: number;
  /** Revisions containing this document, in configuration order. */
  revisions?: DocumentRevision[];
  /** When this document has no baseline counterpart, the revision id where it first appeared. */
  addedInRevision?: string;
  /** When a revision marks this document removed (and no later revision re-adds it), that revision id. */
  removedInRevision?: string;
  /** Present when returned by `resolve()` for a specific revision path. */
  revision?: { id: string; label: string; basePath: string };
}

export type AssetSource = "config" | "referenced";

export interface AssetFile {
  /** Path relative to the project root, with `/` separators; used in URLs. */
  path: string;
  /** File size in bytes. */
  size: number;
  mime: string;
  kind: AssetKind;
  /** Whether the browser can open this resource inline. */
  inline: boolean;
  /** Whether inline rendering requires a sandbox CSP (e.g. SVG). */
  sandbox?: boolean;
  /**
   * How this asset entered the workspace:
   * - `"config"`: matched by configured `assets` globs.
   * - `"referenced"`: auto-discovered runtime fallback from explicit Markdown links/images in loaded documents.
   */
  source?: AssetSource;
}

export interface Workspace {
  /** Items of every review document, in configuration order. */
  review: Review;
  /** The review documents, in configuration order; `title` honours the configured title. */
  reviews: SourceDocument[];
  /** Configured documents in path order, then the review documents. */
  documents: SourceDocument[];
  /** Configured project assets in path order. */
  assets: AssetFile[];
  /**
   * Resolves a reference such as `login.md` or `specs/login.md`: an exact relative path first,
   * then a file name that is unique among the documents.
   */
  resolve(name: string): SourceDocument | undefined;
  /**
   * Resolves an asset reference (project-relative path, path relative to `fromDocumentPath`,
   * or a basename unique among configured assets).
   */
  resolveAsset(name: string, fromDocumentPath?: string): AssetFile | undefined;
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

const EXTERNAL_OR_ABSOLUTE_PATH = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/|#|\/)/;

function extractMarkdownAssetRefs(
  md: MarkdownItInstance,
  source: string,
): Array<{ raw: string; kind: "image" | "link" }> {
  const refs: Array<{ raw: string; kind: "image" | "link" }> = [];
  for (const block of md.parse(source, {})) {
    if (block.type !== "inline" || !block.children) continue;
    for (const child of block.children) {
      if (child.type === "image") {
        const src = child.attrGet("src");
        if (typeof src === "string" && src) refs.push({ raw: src, kind: "image" });
      } else if (child.type === "link_open") {
        const href = child.attrGet("href");
        if (typeof href === "string" && href) refs.push({ raw: href, kind: "link" });
      }
    }
  }
  return refs;
}

const IO_CONCURRENCY = 16;

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = Array.from<R>({ length: items.length });
  let cursor = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await fn(items[index]!);
      }
    }),
  );
  return results;
}

function createLazyRevision(
  meta: {
    id: string;
    label: string;
    path: string;
    source: string;
    lineCount: number;
    baseId?: string;
  },
  baseSource: string | undefined,
): DocumentRevision {
  let computed: { changed: boolean; stats: { added: number; removed: number } } | undefined;
  const ensure = () => {
    if (!computed) {
      const s = diffStats(baseSource, meta.source);
      computed = { changed: s.changed, stats: { added: s.added, removed: s.removed } };
    }
    return computed;
  };
  const entry: DocumentRevision = {
    id: meta.id,
    label: meta.label,
    path: meta.path,
    source: meta.source,
    lineCount: meta.lineCount,
    ...(meta.baseId !== undefined ? { baseId: meta.baseId } : {}),
    get changed() {
      return ensure().changed;
    },
    get stats() {
      return ensure().stats;
    },
  };
  return entry;
}

function hasUnsafeAssetSegment(posixPath: string): boolean {
  return posixPath
    .split("/")
    .some((segment) => segment.startsWith(".") || segment === "node_modules");
}

function resolveReferencedAssetCandidates(raw: string, fromDocPath: string): string[] {
  const parsed = parseLocalAssetRef(raw);
  if (!parsed) return [];
  const rooted = parsed.path.startsWith("@/");
  const stripped = rooted ? parsed.path.slice(2) : parsed.path;
  if (!stripped || EXTERNAL_OR_ABSOLUTE_PATH.test(stripped)) return [];

  const variants = [stripped];
  if (stripped.includes("%")) {
    try {
      const decoded = decodeURIComponent(stripped).replaceAll("\\", "/");
      if (decoded && decoded !== stripped && !EXTERNAL_OR_ABSOLUTE_PATH.test(decoded)) {
        variants.push(decoded);
      }
    } catch {
      // Malformed percent-encoding stays skipped.
    }
  }

  const docDir = posix.dirname(fromDocPath);
  const candidates = new Set<string>();
  const addCandidate = (candidate: string) => {
    const normalized = posix.normalize(candidate);
    if (
      !normalized ||
      normalized === "." ||
      normalized.startsWith("../") ||
      isAbsolute(normalized)
    ) {
      return;
    }
    if (hasUnsafeAssetSegment(normalized)) {
      return;
    }
    candidates.add(normalized);
  };

  for (const variant of variants) {
    if (!rooted) {
      addCandidate(docDir === "." ? variant : `${docDir}/${variant}`);
    }
    addCandidate(variant);
  }
  return [...candidates];
}

function filenameTitle(path: string): string {
  const name = basename(path);
  const ext = extname(name);
  return ext && ext !== name ? name.slice(0, -ext.length) : name;
}

async function readDocument(
  root: string,
  path: string,
  documentTitle: DocumentTitleMode,
): Promise<SourceDocument> {
  const source = await readFile(resolve(root, path), "utf8");
  let title: string;
  if (documentTitle === "heading") {
    const rawHeading = /^# (.+)$/m.exec(source)?.[1]?.trim();
    title = (rawHeading ? stripInlineHtmlForTitle(rawHeading) : "") || basename(path);
  } else {
    title = filenameTitle(path);
  }
  return {
    path,
    title,
    source,
    lineCount: source.split("\n").length,
  };
}

/**
 * With several review documents, groups are shown under their document's title so that groups of
 * the same name stay apart; with one document the document level is left out.
 */
function placeGroups(parsed: ParsedReview, reviewTitle: string, multiple: boolean) {
  for (const group of parsed.groups) {
    if (!multiple) {
      group.section ||= "分组";
      continue;
    }
    group.section = group.section ? `${reviewTitle} · ${group.section}` : reviewTitle;
    group.title = `${reviewTitle} · ${group.title}`;
  }
}

/**
 * Reads the documents and the reviews on every call, so edits to the sources show up without a
 * restart. Any failure is a `SourceError`: the site then refuses to show or record anything
 * rather than attaching records to reviews it cannot read.
 */
export async function loadWorkspace(config: ProjectConfig): Promise<Workspace> {
  try {
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const revDirs = config.revisions.map((rev) => rev.dir);
    const isInRevisionDir = (path: string) =>
      revDirs.some((dir) => path === dir || path.startsWith(`${dir}/`));
    const paths = new Set<string>();
    for (const pattern of config.documentPatterns) {
      for await (const match of glob(pattern, { cwd: config.root })) {
        const path = toPosix(relative(config.root, resolve(config.root, match)));
        if (path.startsWith("../")) throw new Error(`Document ${match} lies outside the project`);
        if (!reviewPaths.has(path) && !isInRevisionDir(path)) paths.add(path);
      }
    }
    const documentTitle = config.documentTitle ?? "filename";
    const baselineDocs = await Promise.all(
      [...paths].sort().map((path) => readDocument(config.root, path, documentTitle)),
    );
    const reviews = await Promise.all(
      config.reviews.map(async (source) => {
        const doc = await readDocument(config.root, source.path, documentTitle);
        return { source, doc: { ...doc, title: source.title ?? doc.title } };
      }),
    );
    const baselineByPath = new Map(baselineDocs.map((doc) => [doc.path, doc]));
    const revisionOnlyByKey = new Map<string, SourceDocument>();
    const revisionLookup = new Map<string, SourceDocument>();
    const revisionToBaseDoc = new Map<string, string>();

    for (const rev of config.revisions) {
      const revAbs = resolve(config.root, rev.dir);
      let info;
      try {
        info = await stat(revAbs);
      } catch (error) {
        throw new Error(
          `Revision ${rev.id} directory ${rev.dir} cannot be read: ${error instanceof Error ? error.message : error}`,
          { cause: error },
        );
      }
      if (!info.isDirectory()) {
        throw new Error(`Revision ${rev.id} dir ${rev.dir} is not a directory`);
      }
      const revRelFiles: string[] = [];
      for await (const match of glob("**/*.md", { cwd: revAbs })) {
        revRelFiles.push(toPosix(match));
      }
      revRelFiles.sort();
      const revParent = posix.dirname(rev.dir);
      const revCandidates = revRelFiles
        .map((relPath) => ({ relPath, fullPath: `${rev.dir}/${relPath}` }))
        .filter(({ fullPath }) => !reviewPaths.has(fullPath));
      const revDocs = await mapConcurrent(revCandidates, IO_CONCURRENCY, async (item) => ({
        ...item,
        revDoc: await readDocument(config.root, item.fullPath, documentTitle),
      }));
      const touchedTargetPaths = new Set<string>();
      for (const { relPath, fullPath, revDoc } of revDocs) {
        const baseDirPath = rev.baseDir ? `${rev.baseDir}/${relPath}` : undefined;
        const siblingPath = revParent === "." ? relPath : `${revParent}/${relPath}`;
        const logicalKey = baseDirPath ?? siblingPath;
        const baseline =
          (baseDirPath ? baselineByPath.get(baseDirPath) : undefined) ??
          baselineByPath.get(relPath) ??
          baselineByPath.get(siblingPath);
        const target =
          baseline ?? revisionOnlyByKey.get(logicalKey) ?? revisionOnlyByKey.get(siblingPath);
        if (target) {
          touchedTargetPaths.add(target.path);
          const prevRev = target.revisions?.at(-1);
          const baseSource = prevRev
            ? prevRev.removed
              ? undefined
              : prevRev.source
            : baseline
              ? baseline.source
              : undefined;
          const entry = createLazyRevision(
            {
              id: rev.id,
              label: rev.label,
              path: fullPath,
              source: revDoc.source,
              lineCount: revDoc.lineCount,
              baseId: prevRev?.id,
            },
            baseSource,
          );
          target.revisions = [...(target.revisions ?? []), entry];
          target.removedInRevision = undefined;
          revisionToBaseDoc.set(fullPath, target.path);
          const resolvedView: SourceDocument = {
            ...revDoc,
            revision: { id: rev.id, label: rev.label, basePath: target.path },
          };
          revisionLookup.set(fullPath, resolvedView);
          const shortRevPath = `${rev.id}/${relPath}`;
          if (!baselineByPath.has(shortRevPath) && !revisionLookup.has(shortRevPath)) {
            revisionLookup.set(shortRevPath, resolvedView);
          }
        } else {
          const entry = createLazyRevision(
            {
              id: rev.id,
              label: rev.label,
              path: fullPath,
              source: revDoc.source,
              lineCount: revDoc.lineCount,
            },
            undefined,
          );
          const addedDoc: SourceDocument = {
            ...revDoc,
            revisions: [entry],
            addedInRevision: rev.id,
          };
          revisionOnlyByKey.set(logicalKey, addedDoc);
          touchedTargetPaths.add(addedDoc.path);
          const resolvedView: SourceDocument = {
            ...revDoc,
            revision: { id: rev.id, label: rev.label, basePath: fullPath },
          };
          revisionLookup.set(fullPath, resolvedView);
          const shortRevPath = `${rev.id}/${relPath}`;
          if (!baselineByPath.has(shortRevPath) && !revisionLookup.has(shortRevPath)) {
            revisionLookup.set(shortRevPath, resolvedView);
          }
        }
      }

      // Apply explicit `removed` declarations for baseline/earlier-added docs absent from this revision.
      for (const rawRemoved of rev.removed ?? []) {
        const baseDirCandidate = rev.baseDir ? `${rev.baseDir}/${rawRemoved}` : undefined;
        const siblingCandidate = revParent === "." ? rawRemoved : `${revParent}/${rawRemoved}`;
        let target =
          baselineByPath.get(rawRemoved) ??
          (baseDirCandidate ? baselineByPath.get(baseDirCandidate) : undefined) ??
          baselineByPath.get(siblingCandidate) ??
          revisionOnlyByKey.get(rawRemoved) ??
          (baseDirCandidate ? revisionOnlyByKey.get(baseDirCandidate) : undefined) ??
          revisionOnlyByKey.get(siblingCandidate);
        if (!target && !rawRemoved.includes("/")) {
          const byBase = baselineDocs.filter((d) => basename(d.path) === rawRemoved);
          if (byBase.length === 1) target = byBase[0];
        }
        if (!target || touchedTargetPaths.has(target.path)) continue;
        const prevRev = target.revisions?.at(-1);
        if (prevRev?.removed) continue;
        const prevLineCount = prevRev ? prevRev.lineCount : target.lineCount;
        const removedEntry: DocumentRevision = {
          id: rev.id,
          label: rev.label,
          path: target.path,
          source: "",
          lineCount: 0,
          removed: true,
          changed: true,
          stats: { added: 0, removed: prevLineCount },
          ...(prevRev ? { baseId: prevRev.id } : {}),
        };
        target.revisions = [...(target.revisions ?? []), removedEntry];
        target.removedInRevision = rev.id;
      }
    }

    const documents = [
      ...baselineDocs,
      ...revisionOnlyByKey.values(),
      ...reviews.map(({ doc }) => doc),
    ];

    const parsed = reviews.map(({ source, doc }) => {
      try {
        const result = source.parse(doc.source, doc.path);
        placeGroups(result, doc.title, reviews.length > 1);
        return result;
      } catch (error) {
        throw new Error(`${doc.path}: ${error instanceof Error ? error.message : error}`, {
          cause: error,
        });
      }
    });
    const review = buildReview(parsed);

    const byPath = new Map<string, SourceDocument>(documents.map((doc) => [doc.path, doc]));
    for (const [revPath, doc] of revisionLookup) {
      if (!byPath.has(revPath)) byPath.set(revPath, doc);
    }
    // Short-name lookup only indexes baseline + review documents so revisions never cause basename collisions.
    const byName = new Map<string, SourceDocument[]>();
    for (const doc of [...baselineDocs, ...reviews.map(({ doc }) => doc)]) {
      const name = basename(doc.path);
      byName.set(name, [...(byName.get(name) ?? []), doc]);
    }

    const resolveSparseRevisionDoc = (name: string): SourceDocument | undefined => {
      for (let revIdx = 0; revIdx < config.revisions.length; revIdx++) {
        const rev = config.revisions[revIdx]!;
        let relPath: string | undefined;
        if (name.startsWith(`${rev.dir}/`)) relPath = name.slice(rev.dir.length + 1);
        else if (name.startsWith(`${rev.id}/`)) relPath = name.slice(rev.id.length + 1);
        if (!relPath) continue;
        const revParent = posix.dirname(rev.dir);
        const baseDirCandidate = rev.baseDir ? `${rev.baseDir}/${relPath}` : undefined;
        const siblingCandidate = revParent === "." ? relPath : `${revParent}/${relPath}`;
        const target =
          (baseDirCandidate ? baselineByPath.get(baseDirCandidate) : undefined) ??
          baselineByPath.get(relPath) ??
          baselineByPath.get(siblingCandidate) ??
          (baseDirCandidate ? revisionOnlyByKey.get(baseDirCandidate) : undefined) ??
          revisionOnlyByKey.get(siblingCandidate);
        if (!target) continue;
        const addedIdx = target.addedInRevision
          ? config.revisions.findIndex((cfg) => cfg.id === target.addedInRevision)
          : -1;
        if (addedIdx > revIdx) continue;
        const revs = target.revisions ?? [];
        const activeOrPrior = revs
          .filter((r) => {
            const idx = config.revisions.findIndex((cfg) => cfg.id === r.id);
            return idx >= 0 && idx <= revIdx;
          })
          .at(-1);
        if (activeOrPrior?.removed) continue;
        const effectiveSource = activeOrPrior ? activeOrPrior.source : target.source;
        const effectiveLineCount = activeOrPrior ? activeOrPrior.lineCount : target.lineCount;
        return {
          path: name,
          title: target.title,
          source: effectiveSource,
          lineCount: effectiveLineCount,
          revision: { id: rev.id, label: rev.label, basePath: target.path },
        };
      }
      return undefined;
    };

    const resolveDoc = (name: string): SourceDocument | undefined => {
      const exact = byPath.get(name);
      if (exact) return exact;
      const sparse = resolveSparseRevisionDoc(name);
      if (sparse) return sparse;
      const candidates = byName.get(name);
      return candidates?.length === 1 ? candidates[0] : undefined;
    };

    const loadedDocPaths = new Set<string>(documents.map((doc) => doc.path));
    for (const doc of documents) {
      for (const rev of doc.revisions ?? []) loadedDocPaths.add(rev.path);
    }
    const excludedAbs = new Set<string>([
      resolve(config.configPath ?? resolve(config.root, DEFAULT_CONFIG_FILE)),
      resolve(config.databasePath),
      `${resolve(config.databasePath)}-wal`,
      `${resolve(config.databasePath)}-shm`,
      `${resolve(config.databasePath)}-journal`,
    ]);
    const assetMap = new Map<string, AssetFile>();
    const realRoot = await realpath(config.root);
    const assetPatterns = config.assetPatterns ?? [];
    if (assetPatterns.length > 0) {
      const matchedAssets: string[] = [];
      for (const pattern of assetPatterns) {
        for await (const match of glob(pattern, { cwd: config.root })) {
          matchedAssets.push(match);
        }
      }
      const checkedAssets = await mapConcurrent(matchedAssets, IO_CONCURRENCY, async (match) => {
        const abs = resolve(config.root, match);
        const rel = toPosix(relative(config.root, abs));
        if (!rel || rel.startsWith("../") || isAbsolute(rel)) {
          throw new Error(`Asset ${match} lies outside the project`);
        }
        const info = await stat(abs);
        if (!info.isFile()) return undefined;
        const realAbs = await realpath(abs);
        const realRel = toPosix(relative(realRoot, realAbs));
        if (!realRel || realRel.startsWith("../") || isAbsolute(realRel)) {
          throw new Error(`Asset ${match} lies outside the project`);
        }
        if (
          excludedAbs.has(abs) ||
          excludedAbs.has(realAbs) ||
          loadedDocPaths.has(rel) ||
          hasUnsafeAssetSegment(rel) ||
          hasUnsafeAssetSegment(realRel)
        ) {
          return undefined;
        }
        return {
          path: rel,
          size: info.size,
          ...classifyAsset(rel),
          source: "config" as const,
        };
      });
      for (const entry of checkedAssets) {
        if (entry && !assetMap.has(entry.path)) {
          assetMap.set(entry.path, entry);
        }
      }
    }

    // Fallback: auto-discover safe local attachments explicitly referenced in loaded Markdown docs.
    const refMd = new MarkdownIt({ html: false, linkify: false });
    const scanTargets: Array<{ docPath: string; source: string }> = [];
    for (const doc of documents) {
      scanTargets.push({ docPath: doc.path, source: doc.source });
      for (const rev of doc.revisions ?? []) {
        if (!rev.removed && rev.path !== doc.path) {
          scanTargets.push({ docPath: rev.path, source: rev.source });
          // Also scan relative to the baseline document's directory for inherited assets.
          scanTargets.push({ docPath: doc.path, source: rev.source });
        }
      }
    }
    for (const item of review.items) {
      const rawDefaultDoc = item.defaultDocument ?? item.group.defaultDocument;
      if (!rawDefaultDoc) continue;
      const targetDocPath = resolveDoc(rawDefaultDoc)?.path ?? rawDefaultDoc;
      if (targetDocPath === item.group.source) continue;
      if (item.body) scanTargets.push({ docPath: targetDocPath, source: item.body });
      for (const field of item.fields) {
        if (field.value) scanTargets.push({ docPath: targetDocPath, source: field.value });
      }
    }

    for (const { docPath, source } of scanTargets) {
      for (const ref of extractMarkdownAssetRefs(refMd, source)) {
        const candidates = resolveReferencedAssetCandidates(ref.raw, docPath);
        for (const rel of candidates) {
          if (assetMap.has(rel)) break;
          if (loadedDocPaths.has(rel) || !isAutoDiscoverableAsset(rel, ref.kind)) continue;
          const abs = resolve(config.root, rel);
          let info;
          try {
            info = await stat(abs);
          } catch {
            continue;
          }
          if (!info.isFile()) continue;
          let realAbs: string;
          try {
            realAbs = await realpath(abs);
          } catch {
            continue;
          }
          const realRel = toPosix(relative(realRoot, realAbs));
          if (!realRel || realRel.startsWith("../") || isAbsolute(realRel)) continue;
          if (excludedAbs.has(abs) || excludedAbs.has(realAbs)) continue;
          assetMap.set(rel, {
            path: rel,
            size: info.size,
            ...classifyAsset(rel),
            source: "referenced",
          });
          break;
        }
      }
    }

    const assets = [...assetMap.values()].sort((a, b) => a.path.localeCompare(b.path));
    const assetByPath = new Map(assets.map((asset) => [asset.path, asset]));
    const assetByName = new Map<string, AssetFile[]>();
    for (const asset of assets) {
      const name = basename(asset.path);
      assetByName.set(name, [...(assetByName.get(name) ?? []), asset]);
    }

    const lookupAsset = (
      candidate: string,
      fromDocumentPath: string | undefined,
      rooted: boolean,
    ) => {
      if (fromDocumentPath && !rooted) {
        const docDir = posix.dirname(fromDocumentPath);
        const joined = posix.normalize(docDir === "." ? candidate : `${docDir}/${candidate}`);
        if (!joined.startsWith("../")) {
          const relativeHit = assetByPath.get(joined);
          if (relativeHit) return relativeHit;
        }
      }
      const normalized = posix.normalize(candidate);
      const exact = assetByPath.get(normalized);
      if (exact) return exact;
      if (!normalized.includes("/")) {
        const candidates = assetByName.get(normalized);
        return candidates?.length === 1 ? candidates[0] : undefined;
      }
      return undefined;
    };

    const resolveAsset = (name: string, fromDocumentPath?: string): AssetFile | undefined => {
      const parsed = parseLocalAssetRef(name);
      if (!parsed) return undefined;
      const rooted = parsed.path.startsWith("@/");
      const stripped = rooted ? parsed.path.slice(2) : parsed.path;
      if (!stripped || EXTERNAL_OR_ABSOLUTE_PATH.test(stripped)) return undefined;
      const fallbackBaseDoc =
        fromDocumentPath && !rooted ? revisionToBaseDoc.get(fromDocumentPath) : undefined;
      const tryLookup = (candidate: string) =>
        lookupAsset(candidate, fromDocumentPath, rooted) ??
        (fallbackBaseDoc ? lookupAsset(candidate, fallbackBaseDoc, false) : undefined);
      const direct = tryLookup(stripped);
      if (direct) return direct;
      if (stripped.includes("%")) {
        try {
          const decoded = decodeURIComponent(stripped).replaceAll("\\", "/");
          if (decoded && decoded !== stripped && !EXTERNAL_OR_ABSOLUTE_PATH.test(decoded)) {
            return tryLookup(decoded);
          }
        } catch {
          // Malformed percent-encoding stays unresolved.
        }
      }
      return undefined;
    };

    return {
      review,
      reviews: reviews.map(({ doc }) => doc),
      documents,
      assets,
      resolve: resolveDoc,
      resolveAsset,
    };
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

interface StatStamp {
  abs: string;
  isDir: boolean;
  mtimeNs: bigint;
  ctimeNs: bigint;
  size: bigint;
  ino: bigint;
}

async function captureStamp(abs: string, isDir: boolean): Promise<StatStamp | undefined> {
  try {
    const info = await stat(abs, { bigint: true });
    return {
      abs,
      isDir,
      mtimeNs: info.mtimeNs,
      ctimeNs: info.ctimeNs,
      size: isDir ? 0n : info.size,
      ino: info.ino,
    };
  } catch {
    return undefined;
  }
}

function collectTrackedPaths(
  config: ProjectConfig,
  workspace: Workspace,
): Array<{ abs: string; isDir: boolean }> {
  const files = new Set<string>();
  const dirs = new Set<string>([resolve(config.root)]);
  if (config.configPath) files.add(resolve(config.configPath));
  for (const rev of config.revisions) dirs.add(resolve(config.root, rev.dir));
  const trackFile = (relPath: string) => {
    const abs = resolve(config.root, relPath);
    files.add(abs);
    dirs.add(dirname(abs));
  };
  for (const doc of workspace.documents) {
    trackFile(doc.path);
    for (const rev of doc.revisions ?? []) {
      if (!rev.removed) trackFile(rev.path);
    }
  }
  for (const asset of workspace.assets) {
    trackFile(asset.path);
  }
  return [
    ...[...files].map((abs) => ({ abs, isDir: false })),
    ...[...dirs].map((abs) => ({ abs, isDir: true })),
  ];
}

/**
 * Per-instance workspace cache backed by nanosecond filesystem stat stamps (`mtimeNs`, `ctimeNs`,
 * `size`, `ino`) on all loaded documents, assets, and their parent directories.
 * Preserves "edit file, refresh page immediately sees change" while eliminating redundant full
 * reloads during concurrent requests (e.g. multiple inline images on a document page).
 */
export class WorkspaceCache {
  private cached: { workspace: Workspace; stamps: StatStamp[] } | undefined;
  private inFlight: Promise<Workspace> | undefined;

  constructor(private readonly config: ProjectConfig) {}

  invalidate(): void {
    this.cached = undefined;
  }

  get(): Promise<Workspace> {
    if (this.inFlight) return this.inFlight;
    const promise = this.resolveWorkspace().finally(() => {
      if (this.inFlight === promise) this.inFlight = undefined;
    });
    this.inFlight = promise;
    return promise;
  }

  private async resolveWorkspace(): Promise<Workspace> {
    if (this.cached && (await this.isFresh(this.cached.stamps))) {
      return this.cached.workspace;
    }
    try {
      const workspace = await loadWorkspace(this.config);
      const tracked = collectTrackedPaths(this.config, workspace);
      const rawStamps = await mapConcurrent(tracked, IO_CONCURRENCY, ({ abs, isDir }) =>
        captureStamp(abs, isDir),
      );
      const stamps = rawStamps.filter((item): item is StatStamp => item !== undefined);
      this.cached = { workspace, stamps };
      return workspace;
    } catch (error) {
      this.cached = undefined;
      throw error;
    }
  }

  private async isFresh(stamps: readonly StatStamp[]): Promise<boolean> {
    const checks = await mapConcurrent(stamps, IO_CONCURRENCY, async (stamp) => {
      const current = await captureStamp(stamp.abs, stamp.isDir);
      if (!current) return false;
      return (
        current.mtimeNs === stamp.mtimeNs &&
        current.ctimeNs === stamp.ctimeNs &&
        current.size === stamp.size &&
        current.ino === stamp.ino
      );
    });
    return checks.every(Boolean);
  }
}

export interface DocumentSearchMatch {
  line: number;
  text: string;
  contextBefore?: string;
  contextAfter?: string;
}

export interface DocumentSearchHit {
  path: string;
  title: string;
  sourcePath: string;
  revId?: string;
  isReview: boolean;
  matches: DocumentSearchMatch[];
}

export interface DocumentSearchResult {
  query: string;
  rev: string;
  totalMatches: number;
  truncated?: boolean;
  documents: DocumentSearchHit[];
}

/** Resolves the effective text of a document at `baseline` or a configured revision ID. */
function resolveDocumentSourceForSearch(
  config: ProjectConfig,
  doc: SourceDocument,
  revId: string | undefined,
): { source: string; sourcePath: string; revId?: string } | undefined {
  if (revId === undefined || revId === "baseline") {
    if (doc.addedInRevision) return undefined;
    return { source: doc.source, sourcePath: doc.path };
  }
  const targetIdx = config.revisions.findIndex((r) => r.id === revId);
  if (targetIdx < 0) return undefined;
  const addedIdx = doc.addedInRevision
    ? config.revisions.findIndex((r) => r.id === doc.addedInRevision)
    : -1;
  if (addedIdx > targetIdx) return undefined;
  const revs = doc.revisions ?? [];
  const exact = revs.find((r) => r.id === revId);
  if (exact) {
    return exact.removed ? undefined : { source: exact.source, sourcePath: exact.path, revId };
  }
  const prior = revs
    .filter((r) => {
      const idx = config.revisions.findIndex((cfg) => cfg.id === r.id);
      return idx >= 0 && idx < targetIdx;
    })
    .at(-1);
  if (prior) {
    return prior.removed ? undefined : { source: prior.source, sourcePath: prior.path, revId };
  }
  return { source: doc.source, sourcePath: doc.path, revId };
}

/**
 * Multi-keyword (space-separated AND) full-text search across workspace documents.
 * Shared between Web `/docs` and MCP `search_documents`.
 */
export function searchWorkspaceDocuments(
  config: ProjectConfig,
  workspace: Workspace,
  options: { q: string; rev?: string; limit?: number; includeReviews?: boolean },
): DocumentSearchResult {
  const query = options.q.trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  if (terms.length === 0) {
    return { query, rev: options.rev ?? "baseline", totalMatches: 0, documents: [] };
  }
  const reviewPaths = new Set(config.reviews.map((r) => r.path));
  let totalMatches = 0;
  let truncated = false;
  const documents: DocumentSearchHit[] = [];

  for (const doc of workspace.documents) {
    const isReview = reviewPaths.has(doc.path);
    if (isReview && !options.includeReviews) continue;
    const effectiveRev = isReview ? undefined : (options.rev ?? doc.addedInRevision);
    const resolved = resolveDocumentSourceForSearch(config, doc, effectiveRev);
    if (!resolved) continue;
    const lines = resolved.source.split("\n");
    const docMatches: DocumentSearchMatch[] = [];
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i]!;
      const lower = lineText.toLowerCase();
      if (!terms.every((t) => lower.includes(t))) continue;
      totalMatches++;
      if (totalMatches > limit) {
        truncated = true;
        break;
      }
      docMatches.push({
        line: i + 1,
        text: lineText,
        ...(i > 0 ? { contextBefore: lines[i - 1] } : {}),
        ...(i + 1 < lines.length ? { contextAfter: lines[i + 1] } : {}),
      });
    }
    if (docMatches.length > 0) {
      documents.push({
        path: doc.path,
        title: doc.title,
        sourcePath: resolved.sourcePath,
        ...(resolved.revId ? { revId: resolved.revId } : {}),
        isReview,
        matches: docMatches,
      });
    }
    if (truncated) break;
  }

  return {
    query,
    rev: options.rev ?? "baseline",
    totalMatches: Math.min(totalMatches, limit),
    ...(truncated ? { truncated: true } : {}),
    documents,
  };
}
