import { glob, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, posix, relative, resolve, sep } from "node:path";
import MarkdownIt from "markdown-it";
import { z } from "zod";
import {
  classifyAsset,
  isAutoDiscoverableAsset,
  parseLocalAssetRef,
  type AssetKind,
} from "./assets.js";
import { diffStats } from "./render/diff.js";
import {
  ADAPTER_NAMES,
  ADAPTER_OPTION_SCHEMAS,
  ADAPTERS,
  type ReviewParser,
} from "./review/adapters/index.js";
import { buildReview, type ParsedReview, type Review } from "./review/model.js";
export const DEFAULT_CONFIG_FILE = "spec-clarify.config.json";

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
            /** Name in the navigation and the export; defaults to the document's `#` heading. */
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
  parse: ReviewParser;
}

export interface RevisionConfig {
  id: string;
  label: string;
  /** Project-relative directory path with `/` separators. */
  dir: string;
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
  trustDocumentHtml: boolean;
  allowExternalImages: boolean;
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
  const revisions = config.revisions.map((rev): RevisionConfig => ({
    id: rev.id,
    label: rev.label,
    dir: toPosix(relative(root, resolve(root, rev.dir))),
  }));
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
    trustDocumentHtml: config.trustDocumentHtml,
    allowExternalImages: config.allowExternalImages,
  };
}

/** A configured document or review source that cannot be read or parsed. */
export class SourceError extends Error {}

export interface DocumentRevision {
  id: string;
  label: string;
  /** Revision file's project-relative path, e.g. "prd/v1/account.md". */
  path: string;
  source: string;
  lineCount: number;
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
  md: MarkdownIt,
  source: string,
): Array<{ raw: string; kind: "image" | "link" }> {
  const refs: Array<{ raw: string; kind: "image" | "link" }> = [];
  for (const block of md.parse(source, {})) {
    if (block.type !== "inline" || !block.children) continue;
    for (const child of block.children) {
      if (child.type === "image") {
        const src = child.attrGet("src");
        if (src) refs.push({ raw: src, kind: "image" });
      } else if (child.type === "link_open") {
        const href = child.attrGet("href");
        if (href) refs.push({ raw: href, kind: "link" });
      }
    }
  }
  return refs;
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
    if (
      normalized.split("/").some((segment) => segment.startsWith(".") || segment === "node_modules")
    ) {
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

async function readDocument(root: string, path: string): Promise<SourceDocument> {
  const source = await readFile(resolve(root, path), "utf8");
  return {
    path,
    title: /^# (.+)$/m.exec(source)?.[1]?.trim() ?? basename(path),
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
    const baselineDocs = await Promise.all(
      [...paths].sort().map((path) => readDocument(config.root, path)),
    );
    const reviews = await Promise.all(
      config.reviews.map(async (source) => {
        const doc = await readDocument(config.root, source.path);
        return { source, doc: { ...doc, title: source.title ?? doc.title } };
      }),
    );
    const baselineByPath = new Map(baselineDocs.map((doc) => [doc.path, doc]));
    const revisionOnlyByKey = new Map<string, SourceDocument>();
    const revisionLookup = new Map<string, SourceDocument>();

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
      for (const relPath of revRelFiles) {
        const fullPath = `${rev.dir}/${relPath}`;
        if (reviewPaths.has(fullPath)) continue;
        const revDoc = await readDocument(config.root, fullPath);
        const siblingPath = revParent === "." ? relPath : `${revParent}/${relPath}`;
        const baseline = baselineByPath.get(relPath) ?? baselineByPath.get(siblingPath);
        const target = baseline ?? revisionOnlyByKey.get(siblingPath);
        if (target) {
          const prevRev = target.revisions?.at(-1);
          const baseSource = prevRev ? prevRev.source : baseline ? baseline.source : undefined;
          const stats = diffStats(baseSource, revDoc.source);
          const entry: DocumentRevision = {
            id: rev.id,
            label: rev.label,
            path: fullPath,
            source: revDoc.source,
            lineCount: revDoc.lineCount,
            changed: stats.changed,
            stats: { added: stats.added, removed: stats.removed },
            baseId: prevRev?.id,
          };
          target.revisions = [...(target.revisions ?? []), entry];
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
          const stats = diffStats(undefined, revDoc.source);
          const entry: DocumentRevision = {
            id: rev.id,
            label: rev.label,
            path: fullPath,
            source: revDoc.source,
            lineCount: revDoc.lineCount,
            changed: stats.changed,
            stats: { added: stats.added, removed: stats.removed },
          };
          const addedDoc: SourceDocument = {
            ...revDoc,
            revisions: [entry],
            addedInRevision: rev.id,
          };
          revisionOnlyByKey.set(siblingPath, addedDoc);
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

    const resolveDoc = (name: string): SourceDocument | undefined => {
      const exact = byPath.get(name);
      if (exact) return exact;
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
      for (const pattern of assetPatterns) {
        for await (const match of glob(pattern, { cwd: config.root })) {
          const abs = resolve(config.root, match);
          const rel = toPosix(relative(config.root, abs));
          if (!rel || rel.startsWith("../") || isAbsolute(rel)) {
            throw new Error(`Asset ${match} lies outside the project`);
          }
          const info = await stat(abs);
          if (!info.isFile()) continue;
          const realAbs = await realpath(abs);
          const realRel = toPosix(relative(realRoot, realAbs));
          if (!realRel || realRel.startsWith("../") || isAbsolute(realRel)) {
            throw new Error(`Asset ${match} lies outside the project`);
          }
          if (excludedAbs.has(abs) || excludedAbs.has(realAbs) || loadedDocPaths.has(rel)) {
            continue;
          }
          if (!assetMap.has(rel)) {
            assetMap.set(rel, {
              path: rel,
              size: info.size,
              ...classifyAsset(rel),
              source: "config",
            });
          }
        }
      }
    }

    // Fallback: auto-discover safe local attachments explicitly referenced in loaded Markdown docs.
    const refMd = new MarkdownIt({ html: false, linkify: false });
    const scanTargets: Array<{ docPath: string; source: string }> = [];
    for (const doc of documents) {
      scanTargets.push({ docPath: doc.path, source: doc.source });
      for (const rev of doc.revisions ?? []) {
        scanTargets.push({ docPath: rev.path, source: rev.source });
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
      const direct = lookupAsset(stripped, fromDocumentPath, rooted);
      if (direct) return direct;
      if (stripped.includes("%")) {
        try {
          const decoded = decodeURIComponent(stripped).replaceAll("\\", "/");
          if (decoded && decoded !== stripped && !EXTERNAL_OR_ABSOLUTE_PATH.test(decoded)) {
            return lookupAsset(decoded, fromDocumentPath, rooted);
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
