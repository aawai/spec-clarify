import { posix } from "node:path";
import MarkdownIt, {
  type MarkdownIt as MarkdownItInstance,
  type StateCore,
  type Token,
} from "markdown-it";
import { assetHref, parseLocalAssetRef, type AssetKind } from "../assets.js";
import type { DocRef } from "./excerpt.js";
import { splitNumberedField } from "./field-list.js";
import { applySafeCodeHtml, applySafeInlineHtml, installSafeCodeRenderers } from "./inline-html.js";

export interface AssetTarget {
  path: string;
  kind: AssetKind;
  inline: boolean;
}

export interface AssetEnv {
  [key: string | symbol]: unknown;
  /** Document currently being rendered, used to resolve relative asset paths. */
  currentDocument?: string;
  /** Secondary document context (e.g. review source file) for relative asset resolution. */
  fallbackDocument?: string;
  /** All configured project assets, used to auto-recognize plain-text asset paths. */
  assets?: readonly AssetTarget[];
  /** Resolves a local asset reference; unresolved paths stay untouched. */
  resolveAsset?: (name: string, fromDocumentPath?: string) => AssetTarget | undefined;
}

export interface RefTarget {
  path: string;
  lineCount: number;
  /** Optional display name; reference parsing and URLs continue to use the path. */
  title?: string;
  /** Revision metadata when `path` points to a revision file rather than a baseline document. */
  revision?: { id: string; basePath: string };
}

export interface RefEnv extends AssetEnv {
  /** Document that bare `:行号` references resolve to until an explicit `file.md:` appears. */
  defaultDocument?: string;
  /** Document path whose baseline line references render compactly as `:行号` (full target in `title`). */
  compactDocument?: string;
  /** Per-line default document resolver for full review documents. */
  defaultDocumentForLine?: (line: number) => string | undefined;
  /** Per-line compact document resolver for full review documents. */
  compactDocumentForLine?: (line: number) => string | undefined;
  /** Resolves a document name from the review text; unresolved references stay plain text. */
  resolve(name: string): RefTarget | undefined;
  /** When set, every reference that became a link is appended here, in text order. */
  refs?: DocRef[];
  /** Enabled user lookup (`lowercase username -> displayName`) for safe `@username` highlighting in entries. */
  mentions?: ReadonlyMap<string, string>;
}

export interface DocHeading {
  level: number;
  text: string;
  id: string;
  line: number;
}

export interface DocReviewItemMeta {
  id: string;
  line: number;
  endLine: number;
  defaultDocument?: string;
  status: "open" | "clarified" | "stale";
  statusLabel: string;
  awaitingReply?: boolean;
  applied?: boolean;
}

export interface SourceLineRefMarker {
  id: string;
  title: string;
  status: "open" | "clarified" | "stale";
}

export interface DocumentEnv extends AssetEnv {
  highlight?: Highlight;
  headings?: DocHeading[];
  resolve?: RefEnv["resolve"];
  defaultDocument?: string;
  compactDocument?: string;
  defaultDocumentForLine?: (line: number) => string | undefined;
  compactDocumentForLine?: (line: number) => string | undefined;
  refs?: DocRef[];
  /** Inline review-item badges shown next to source document blocks overlapping referenced lines. */
  sourceLineRefs?: Map<number, SourceLineRefMarker[]>;
  reviewItems?: readonly DocReviewItemMeta[];
  knownItemIds?: ReadonlySet<string>;
}

/**
 * Matches:
 * 1. Line references: `文件:行号`, `图@文件:行号`, `@/文件:行号`, `:行号` and `、`-continued lists.
 * 2. Bare document references: `文件.md` or `@/文件.md` without line numbers.
 * The look-behind keeps clock times (`18:04:38`), URLs and e-mail addresses from matching.
 */
const REF =
  /(?<![A-Za-z0-9_:/.@-])(?:(\p{L}{1,4}@)?(?:(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md))?:(\d+(?:[–-]\d+)?(?:(?:、|,\s*)\d+(?:[–-]\d+)?)*)|(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)(?![A-Za-z0-9_./-]|:\d))/gu;

export function docHref(path: string, start?: number, end = start, rev?: string): string {
  const params = new URLSearchParams({ path });
  if (rev) params.set("rev", rev);
  if (start !== undefined) {
    params.set("line", String(start));
    params.set("end", String(end));
  }
  return `/docs/view?${params}${start === undefined ? "" : "#hl"}`;
}

function pushText(state: StateCore, out: Token[], content: string) {
  if (!content) return;
  const token = new state.Token("text", "", 0);
  token.content = content;
  out.push(token);
}

/**
 * Text directly before a file name (e.g. `见login.md`) is matched as part of it, so the longest
 * suffix that names a known document wins; the rest stays text.
 */
function splitFile(token: string, env: RefEnv): { lead: string; file: string } {
  for (let start = 0; start < token.length; start++) {
    if (start > 0 && !/^[\p{L}\p{N}_]/u.test(token.slice(start))) continue;
    const candidate = token.slice(start);
    if (env.resolve(candidate)) return { lead: token.slice(0, start), file: candidate };
  }
  return { lead: "", file: token };
}

function linkRefs(state: StateCore) {
  // markdown-it types `env` as `any`; this renderer is called with RefEnv or DocumentEnv.
  const env: Partial<RefEnv> | undefined = state.env;
  if (!env?.resolve) return;
  const resolvedEnv = env as RefEnv;
  let currentLine = 0;
  for (const block of state.tokens) {
    if (block.map) currentLine = block.map[0] + 1;
    if (block.type !== "inline" || !block.children) continue;
    const blockLine = block.map ? block.map[0] + 1 : currentLine;
    const blockDefaultDoc =
      resolvedEnv.defaultDocumentForLine?.(blockLine) ?? resolvedEnv.defaultDocument;
    const compactDoc =
      resolvedEnv.compactDocumentForLine?.(blockLine) ?? resolvedEnv.compactDocument;
    const compactPath = compactDoc ? resolvedEnv.resolve(compactDoc)?.path : undefined;
    // `；`/`;` closes a clause; within a clause a bare `:行号` follows the last explicit file.
    let currentFile = blockDefaultDoc;
    let linkDepth = 0;
    const children: Token[] = [];
    for (const child of block.children) {
      if (child.type === "link_open") {
        linkDepth++;
        children.push(child);
        continue;
      }
      if (child.type === "link_close") {
        linkDepth = Math.max(0, linkDepth - 1);
        children.push(child);
        continue;
      }
      if (child.type !== "text" || linkDepth > 0) {
        children.push(child);
        continue;
      }
      let cursor = 0;
      for (const match of child.content.matchAll(REF)) {
        const before = child.content.slice(cursor, match.index);
        if (/[；;]/.test(before)) currentFile = blockDefaultDoc;
        pushText(state, children, before);
        cursor = match.index + match[0].length;

        const [, matchedLabel = "", atSlash = "", rawFile, list, bareAtSlash = "", bareFile] =
          match;
        if (bareFile !== undefined) {
          const { lead, file } = bareAtSlash
            ? { lead: "", file: bareFile }
            : splitFile(bareFile, resolvedEnv);
          const target = resolvedEnv.resolve(file);
          if (!target) {
            pushText(state, children, match[0]);
            continue;
          }
          pushText(state, children, lead);
          currentFile = file;
          const open = new state.Token("link_open", "a", 1);
          open.attrSet(
            "href",
            target.revision
              ? docHref(target.revision.basePath, undefined, undefined, target.revision.id)
              : docHref(target.path),
          );
          open.attrSet("class", "ref");
          if (target.title && target.title !== target.path) {
            open.attrSet("title", target.path);
          }
          children.push(open);
          pushText(state, children, target.title ?? target.path);
          children.push(new state.Token("link_close", "a", -1));
          continue;
        }

        if (atSlash && !rawFile) {
          pushText(state, children, match[0]);
          continue;
        }
        const { lead, file } = rawFile
          ? atSlash
            ? { lead: "", file: rawFile }
            : splitFile(rawFile, resolvedEnv)
          : { lead: "", file: undefined };
        // A `<label>@` prefix only belongs to the reference when it directly precedes the file.
        const label = lead ? "" : matchedLabel;
        pushText(state, children, lead ? matchedLabel + lead : "");
        if (file) currentFile = file;
        const target = currentFile ? resolvedEnv.resolve(currentFile) : undefined;
        const prefix = `${label}${file ?? ""}:`;
        const listParts = (list ?? "").split(/(、|,\s*)/);
        for (let idx = 0; idx < listParts.length; idx += 2) {
          const range = listParts[idx] ?? "";
          const sep = idx > 0 ? (listParts[idx - 1] ?? "、") : "";
          const position = idx / 2;
          if (position > 0) pushText(state, children, sep);
          const text = position === 0 ? `${prefix}${range}` : range;
          const [start = 0, end = start] = range.split(/[–-]/).map(Number);
          if (!target || start < 1 || end < start || end > target.lineCount) {
            pushText(state, children, position === 0 && !lead ? `${atSlash}${text}` : text);
            continue;
          }
          const open = new state.Token("link_open", "a", 1);
          resolvedEnv.refs?.push({ path: target.path, start, end });
          open.attrSet(
            "href",
            target.revision
              ? docHref(target.revision.basePath, start, end, target.revision.id)
              : docHref(target.path, start, end),
          );
          open.attrSet("class", "ref");
          const titleLabel =
            target.title && target.title !== target.path && !target.title.includes(target.path)
              ? `${target.title}（${target.path}）`
              : (target.title ?? target.path);
          open.attrSet("title", `${titleLabel} 第 ${range} 行`);
          children.push(open);
          const isCompact = Boolean(compactPath && target.path === compactPath && !target.revision);
          let display: string;
          if (isCompact) {
            display = `${position === 0 ? label : ""}:${range}`;
          } else {
            display =
              position === 0 && file
                ? text
                : `${position === 0 ? label : ""}${target.path}:${range}`;
            if (target.title) display = `${position === 0 ? label : ""}${target.title}:${range}`;
          }
          pushText(state, children, display);
          children.push(new state.Token("link_close", "a", -1));
        }
      }
      const trailing = child.content.slice(cursor);
      if (/[；;]/.test(trailing)) currentFile = blockDefaultDoc;
      pushText(state, children, trailing);
    }
    block.children = children;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveAssetRef(
  raw: string,
  env: AssetEnv,
): { asset: AssetTarget; fragment?: string } | undefined {
  if (!env.resolveAsset) return undefined;
  const parsed = parseLocalAssetRef(raw);
  if (!parsed) return undefined;
  const { path, fragment } = parsed;
  const direct = env.resolveAsset(path, env.currentDocument);
  if (direct) return { asset: direct, fragment };
  if (env.fallbackDocument && env.fallbackDocument !== env.currentDocument) {
    const fallback = env.resolveAsset(path, env.fallbackDocument);
    if (fallback) return { asset: fallback, fragment };
  }
  return undefined;
}

/**
 * Weakly caches compiled asset-text regexes per `assets` array identity and document context so
 * rendering dozens of fields/entries against the same workspace does not recompile the regex.
 */
const assetRegexCache = new WeakMap<readonly AssetTarget[], Map<string, RegExp | undefined>>();

function buildAssetTextRegex(env: AssetEnv): RegExp | undefined {
  const assets = env.assets;
  if (!assets || assets.length === 0) return undefined;
  const cacheKey = `${env.currentDocument ?? ""}\0${env.fallbackDocument ?? ""}`;
  let byContext = assetRegexCache.get(assets);
  if (!byContext) {
    byContext = new Map();
    assetRegexCache.set(assets, byContext);
  }
  if (byContext.has(cacheKey)) {
    const cached = byContext.get(cacheKey);
    if (cached) cached.lastIndex = 0;
    return cached;
  }
  const aliases = new Set<string>();
  const docContexts = new Set(
    [env.currentDocument, env.fallbackDocument].filter((doc): doc is string => Boolean(doc)),
  );
  const basenameCounts = new Map<string, number>();
  for (const asset of assets) {
    aliases.add(asset.path);
    const name = posix.basename(asset.path);
    basenameCounts.set(name, (basenameCounts.get(name) ?? 0) + 1);
    for (const doc of docContexts) {
      const rel = posix.relative(posix.dirname(doc), asset.path);
      if (rel && !rel.startsWith("../")) aliases.add(rel);
    }
  }
  for (const [name, count] of basenameCounts) {
    if (count === 1) aliases.add(name);
  }
  const sorted = [...aliases].filter(Boolean).sort((a, b) => b.length - a.length);
  const regex =
    sorted.length === 0
      ? undefined
      : new RegExp(
          `(?<![A-Za-z0-9_/:.@-])(?:@\\/|\\.\\/)?(?:${sorted.map(escapeRegExp).join("|")})(?:#[\\p{L}\\p{N}._=&%-]+)?(?![A-Za-z0-9_./-])`,
          "gu",
        );
  byContext.set(cacheKey, regex);
  return regex;
}

function pushAssetRefTokens(
  state: StateCore,
  out: Token[],
  asset: AssetTarget,
  fragment: string | undefined,
  inner: Token[],
) {
  const open = new state.Token("link_open", "a", 1);
  open.attrSet("href", assetHref(asset.path, { fragment }));
  open.attrSet("class", "asset-ref");
  if (asset.inline) {
    open.attrSet("target", "_blank");
    open.attrSet("rel", "noopener noreferrer");
  }
  if (asset.kind === "image") {
    open.attrSet("data-image-viewer", "");
  }
  out.push(open, ...inner);
  const badgeOpen = new state.Token("asset_badge_open", "span", 1);
  badgeOpen.attrSet("class", "asset-ref__badge");
  out.push(badgeOpen);
  pushText(state, out, asset.inline ? "打开" : "下载");
  out.push(new state.Token("asset_badge_close", "span", -1));
  out.push(new state.Token("link_close", "a", -1));
}

function pushAssetImagePreview(state: StateCore, out: Token[], asset: AssetTarget) {
  const href = assetHref(asset.path);
  const alt = posix.basename(asset.path);
  const wrapOpen = new state.Token("asset_preview_open", "span", 1);
  wrapOpen.attrSet("class", "asset-preview");
  const linkOpen = new state.Token("link_open", "a", 1);
  linkOpen.attrSet("class", "asset-image-link");
  linkOpen.attrSet("href", href);
  linkOpen.attrSet("target", "_blank");
  linkOpen.attrSet("rel", "noopener noreferrer");
  linkOpen.attrSet("title", "查看大图");
  linkOpen.attrSet("data-image-viewer", "");
  const img = new state.Token("image", "img", 0);
  img.attrSet("src", href);
  img.attrSet("alt", "");
  img.attrSet("loading", "lazy");
  const altToken = new state.Token("text", "", 0);
  altToken.content = alt;
  img.children = [altToken];
  out.push(
    wrapOpen,
    linkOpen,
    img,
    new state.Token("link_close", "a", -1),
    new state.Token("asset_preview_close", "span", -1),
  );
}

/**
 * Rewrites local Markdown images/links that target configured assets and auto-links asset paths
 * appearing in inline code or plain text; auto-recognized images also render an inline preview
 * block at the end of the containing inline element.
 */
function linkAssets(state: StateCore) {
  const env: AssetEnv | undefined = state.env;
  if (!env?.resolveAsset) return;
  const textRegex = buildAssetTextRegex(env);
  for (let blockIndex = 0; blockIndex < state.tokens.length; blockIndex++) {
    const block = state.tokens[blockIndex];
    if (!block || block.type !== "inline" || !block.children) continue;
    const isHeading = state.tokens[blockIndex - 1]?.type === "heading_open";
    let linkDepth = 0;
    const children: Token[] = [];
    const renderedImages = new Set<string>();
    const autoImages: AssetTarget[] = [];

    for (const child of block.children) {
      if (child.type === "link_open") {
        const rawHref = child.attrGet("href");
        const href = typeof rawHref === "string" ? rawHref : "";
        const resolved = resolveAssetRef(href, env);
        if (resolved) {
          child.attrSet("href", assetHref(resolved.asset.path, { fragment: resolved.fragment }));
          if (resolved.asset.inline) {
            child.attrSet("target", "_blank");
            child.attrSet("rel", "noopener noreferrer");
          }
          if (resolved.asset.kind === "image") {
            child.attrSet("data-image-viewer", "");
          }
        }
        linkDepth++;
        children.push(child);
        continue;
      }
      if (child.type === "link_close") {
        linkDepth = Math.max(0, linkDepth - 1);
        children.push(child);
        continue;
      }
      if (child.type === "image") {
        const rawSrc = child.attrGet("src");
        const src = typeof rawSrc === "string" ? rawSrc : "";
        const resolved = resolveAssetRef(src, env);
        if (resolved && resolved.asset.kind === "image") {
          const href = assetHref(resolved.asset.path);
          child.attrSet("src", href);
          child.attrSet("loading", "lazy");
          renderedImages.add(resolved.asset.path);
          if (linkDepth === 0) {
            const linkOpen = new state.Token("link_open", "a", 1);
            linkOpen.attrSet("class", "asset-image-link");
            linkOpen.attrSet("href", href);
            linkOpen.attrSet("target", "_blank");
            linkOpen.attrSet("rel", "noopener noreferrer");
            linkOpen.attrSet("title", "查看大图");
            linkOpen.attrSet("data-image-viewer", "");
            children.push(linkOpen, child, new state.Token("link_close", "a", -1));
            continue;
          }
        }
        if (resolved && resolved.asset.kind !== "image" && linkDepth === 0) {
          const label = child.content.trim() || posix.basename(resolved.asset.path);
          const labelToken = new state.Token("text", "", 0);
          labelToken.content = label;
          pushAssetRefTokens(state, children, resolved.asset, resolved.fragment, [labelToken]);
          continue;
        }
        children.push(child);
        continue;
      }
      if (child.type === "code_inline" && linkDepth === 0) {
        const resolved = resolveAssetRef(child.content, env);
        if (resolved) {
          pushAssetRefTokens(state, children, resolved.asset, resolved.fragment, [child]);
          if (resolved.asset.kind === "image") autoImages.push(resolved.asset);
          continue;
        }
        children.push(child);
        continue;
      }
      if (child.type === "text" && linkDepth === 0 && textRegex) {
        textRegex.lastIndex = 0;
        let cursor = 0;
        let matchedAny = false;
        for (const match of child.content.matchAll(textRegex)) {
          const raw = match[0];
          const resolved = resolveAssetRef(raw, env);
          if (!resolved) continue;
          matchedAny = true;
          pushText(state, children, child.content.slice(cursor, match.index));
          cursor = match.index + raw.length;
          const labelToken = new state.Token("text", "", 0);
          labelToken.content = raw;
          pushAssetRefTokens(state, children, resolved.asset, resolved.fragment, [labelToken]);
          if (resolved.asset.kind === "image") autoImages.push(resolved.asset);
        }
        if (matchedAny) {
          pushText(state, children, child.content.slice(cursor));
          continue;
        }
      }
      children.push(child);
    }

    if (!isHeading && autoImages.length > 0) {
      for (const asset of autoImages) {
        if (renderedImages.has(asset.path)) continue;
        renderedImages.add(asset.path);
        pushAssetImagePreview(state, children, asset);
      }
    }
    block.children = children;
  }
}

function wrapTables(md: MarkdownItInstance) {
  md.renderer.rules.table_open = (tokens, index, _options, _env, self) => {
    const token = tokens[index];
    if (!token) {
      return '<div class="doc-table-block"><div class="doc-table-scroll"><table>\n';
    }
    const line = token.attrGet("data-line");
    const lineAttr = line ? ` data-line="${line}"` : "";
    return `<div class="doc-table-block"${lineAttr}><div class="doc-table-scroll"><table${self.renderAttrs(token)}>\n`;
  };
  md.renderer.rules.table_close = () => "</table></div></div>\n";
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function wrapCodeBlocks(md: MarkdownItInstance) {
  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const rendered = defaultFence
      ? defaultFence(tokens, index, options, env, self)
      : self.renderToken(tokens, index, options);
    if (!token) return rendered;
    const rawLang = token.info.trim().split(/\s+/)[0] ?? "";
    const langAttr = rawLang ? ` data-lang="${escapeHtmlAttr(rawLang)}"` : "";
    return `<div class="code-block" data-code-block${langAttr}>${rendered}</div>\n`;
  };
}

function splitInlineNumberedParagraphs(state: StateCore) {
  const out: Token[] = [];
  const tokens = state.tokens;

  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    const inline = tokens[i + 1];
    const close = tokens[i + 2];

    if (
      open?.type === "paragraph_open" &&
      open.level === 0 &&
      !open.hidden &&
      inline?.type === "inline" &&
      close?.type === "paragraph_close"
    ) {
      const split = splitNumberedField(inline.content);
      if (split) {
        if (split.lead) {
          const leadOpen = new state.Token("paragraph_open", "p", 1);
          leadOpen.attrSet("class", "field-list__lead");
          leadOpen.block = true;
          leadOpen.map = open.map;
          const leadInline = new state.Token("inline", "", 0);
          leadInline.content = split.lead;
          leadInline.level = 1;
          leadInline.map = inline.map;
          leadInline.children = [];
          const leadClose = new state.Token("paragraph_close", "p", -1);
          leadClose.block = true;
          out.push(leadOpen, leadInline, leadClose);
        }

        const listOpen = new state.Token("ordered_list_open", "ol", 1);
        listOpen.attrSet("class", "field-list");
        listOpen.block = true;
        listOpen.map = open.map;
        out.push(listOpen);

        for (const entry of split.items) {
          const itemOpen = new state.Token("list_item_open", "li", 1);
          itemOpen.attrSet("class", "field-list__item");
          itemOpen.level = 1;
          itemOpen.block = true;
          itemOpen.map = open.map;

          const indexOpen = new state.Token("field_list_index_open", "span", 1);
          indexOpen.attrSet("class", "field-list__index mono");
          indexOpen.level = 2;

          const indexText = new state.Token("text", "", 0);
          indexText.content = entry.marker;
          indexText.level = 3;

          const indexClose = new state.Token("field_list_index_close", "span", -1);
          indexClose.level = 2;

          const textOpen = new state.Token("field_list_text_open", "span", 1);
          textOpen.attrSet("class", "field-list__text");
          textOpen.level = 2;

          const textInline = new state.Token("inline", "", 0);
          textInline.content = entry.text;
          textInline.level = 3;
          textInline.map = inline.map;
          textInline.children = [];

          const textClose = new state.Token("field_list_text_close", "span", -1);
          textClose.level = 2;

          const itemClose = new state.Token("list_item_close", "li", -1);
          itemClose.level = 1;
          itemClose.block = true;

          out.push(
            itemOpen,
            indexOpen,
            indexText,
            indexClose,
            textOpen,
            textInline,
            textClose,
            itemClose,
          );
        }

        const listClose = new state.Token("ordered_list_close", "ol", -1);
        listClose.block = true;
        out.push(listClose);

        i += 2;
        continue;
      }
    }

    if (open) out.push(open);
  }

  state.tokens = out;
}

const ENTRY_MENTION_RE =
  /(?<![A-Za-z0-9._%+/-])@([A-Za-z0-9][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9_-]+)*)(?![A-Za-z0-9_-])/g;

/**
 * Highlights valid `@username` mentions in clarification/comment text only. Never runs inside
 * code spans, fenced blocks, or links, and ignores unknown handles, emails, and `@/path` refs.
 */
function linkMentions(state: StateCore) {
  const env: Partial<RefEnv> | undefined = state.env;
  const mentions = env?.mentions;
  if (!mentions || mentions.size === 0) return;

  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    let linkDepth = 0;
    const children: Token[] = [];
    for (const child of block.children) {
      if (child.type === "link_open") {
        linkDepth++;
        children.push(child);
        continue;
      }
      if (child.type === "link_close") {
        linkDepth = Math.max(0, linkDepth - 1);
        children.push(child);
        continue;
      }
      if (child.type !== "text" || linkDepth > 0 || !child.content.includes("@")) {
        children.push(child);
        continue;
      }
      let cursor = 0;
      let matchedAny = false;
      for (const match of child.content.matchAll(ENTRY_MENTION_RE)) {
        const username = match[1];
        if (!username) continue;
        const displayName = mentions.get(username.toLowerCase());
        if (!displayName) continue;
        matchedAny = true;
        pushText(state, children, child.content.slice(cursor, match.index));
        cursor = match.index + match[0].length;
        const open = new state.Token("mention_open", "span", 1);
        open.attrSet("class", "mention");
        open.attrSet("title", displayName);
        children.push(open);
        pushText(state, children, `@${username}`);
        children.push(new state.Token("mention_close", "span", -1));
      }
      if (matchedAny) {
        pushText(state, children, child.content.slice(cursor));
      } else {
        children.push(child);
      }
    }
    block.children = children;
  }
}

/** Review text: no raw HTML (only safe whitelisted inline formatting); refs become links/previews. */
export function createReviewRenderer(options?: {
  breaks?: boolean;
  splitInlineLists?: boolean;
  linkMentions?: boolean;
}) {
  const md = new MarkdownIt({ html: false, linkify: false, breaks: options?.breaks ?? false });
  if (options?.splitInlineLists) {
    md.core.ruler.before("inline", "split_inline_numbered_lists", splitInlineNumberedParagraphs);
  }
  md.core.ruler.push("safe_inline_html", applySafeInlineHtml);
  md.core.ruler.push("safe_code_html", applySafeCodeHtml);
  md.core.ruler.push("doc_refs", linkRefs);
  md.core.ruler.push("asset_refs", linkAssets);
  if (options?.linkMentions) md.core.ruler.push("entry_mentions", linkMentions);
  installSafeCodeRenderers(md);
  wrapCodeBlocks(md);
  wrapTables(md);
  return md;
}

export interface Highlight {
  start: number;
  end: number;
}

/**
 * Tags every block with its 1-based source line and highlights the innermost blocks that overlap
 * the requested range; the first highlighted block receives `id="hl"` for fragment navigation.
 */
function annotateLines(state: StateCore) {
  // markdown-it types `env` as `any`; this renderer is called with a DocumentEnv.
  const { highlight, headings }: DocumentEnv = state.env ?? {};
  const stack: { token: Token; marked: boolean }[] = [];
  let anchored = false;
  for (const token of state.tokens) {
    if (token.nesting === -1) {
      stack.pop();
      continue;
    }
    let marked = false;
    if (token.map && token.type !== "inline") {
      const [from, to] = token.map;
      token.attrSet("data-line", String(from + 1));
      // Tight-list paragraphs render no element of their own, so the list item keeps the mark.
      marked =
        !token.hidden && Boolean(highlight && from < highlight.end && to > highlight.start - 1);
    }
    if (marked) {
      for (const ancestor of stack) {
        if (!ancestor.marked) continue;
        ancestor.marked = false;
        ancestor.token.attrSet("class", "");
      }
      token.attrSet("class", "hl");
    }
    if (token.nesting === 1) stack.push({ token, marked });
  }
  for (const token of state.tokens) {
    if (token.attrGet("class") === "")
      token.attrs = token.attrs?.filter(([name]) => name !== "class") ?? null;
  }
  if (headings) {
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (
        !token ||
        token.type !== "heading_open" ||
        !token.map ||
        (token.tag !== "h1" && token.tag !== "h2" && token.tag !== "h3")
      ) {
        continue;
      }
      const inline = state.tokens[i + 1];
      const text =
        inline?.type === "inline" && inline.children
          ? inline.children
              .filter((child) => child.type === "text" || child.type === "code_inline")
              .map((child) => child.content)
              .join("")
              .trim()
          : "";
      if (!text) continue;
      const line = token.map[0] + 1;
      const rawId = token.attrGet("id");
      const existingId = typeof rawId === "string" ? rawId : "";
      const id = existingId || `sec-${line}`;
      if (!existingId) token.attrSet("id", id);
      headings.push({ level: Number(token.tag.slice(1)), text, id, line });
    }
  }
  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (!token || anchored || token.attrGet("class") !== "hl") continue;
    if (token.type === "heading_open" && token.attrGet("id")) {
      const inline = state.tokens[i + 1];
      if (inline?.type === "inline" && inline.children) {
        const anchorOpen = new state.Token("hl_anchor_open", "span", 1);
        anchorOpen.attrSet("id", "hl");
        anchorOpen.attrSet("class", "hl-anchor");
        anchorOpen.attrSet("aria-hidden", "true");
        inline.children.unshift(anchorOpen, new state.Token("hl_anchor_close", "span", -1));
        anchored = true;
        continue;
      }
    }
    token.attrSet("id", "hl");
    anchored = true;
  }
}

function pushItemIdLink(
  state: StateCore,
  out: Token[],
  id: string,
  extraClass = "",
  title?: string,
) {
  const open = new state.Token("link_open", "a", 1);
  open.attrSet("href", `/items/${encodeURIComponent(id)}`);
  open.attrSet("class", extraClass ? `tag tag--id ${extraClass}` : "tag tag--id");
  open.attrSet("data-item-preview", id);
  if (title) open.attrSet("title", title);
  out.push(open);
  pushText(state, out, id);
  out.push(new state.Token("link_close", "a", -1));
}

function pushTagSpan(state: StateCore, out: Token[], className: string, label: string, dot = true) {
  const open = new state.Token("tag_open", "span", 1);
  open.attrSet("class", `tag ${className}`);
  out.push(open);
  if (dot) {
    const dotOpen = new state.Token("tag_dot_open", "span", 1);
    dotOpen.attrSet("class", "tag__dot");
    dotOpen.attrSet("aria-hidden", "true");
    out.push(dotOpen, new state.Token("tag_dot_close", "span", -1));
  }
  pushText(state, out, label);
  out.push(new state.Token("tag_close", "span", -1));
}

function pushItemStatusLink(state: StateCore, out: Token[], item: DocReviewItemMeta) {
  const open = new state.Token("link_open", "a", 1);
  open.attrSet("href", `/items/${encodeURIComponent(item.id)}`);
  open.attrSet("class", "doc-item-status");
  open.attrSet("title", `打开待澄清项 ${item.id}`);
  out.push(open);
  pushTagSpan(state, out, `tag--${item.status}`, item.statusLabel, true);
  if (item.awaitingReply) pushTagSpan(state, out, "tag--awaiting", "待回复", true);
  if (item.applied) pushTagSpan(state, out, "tag--applied", "已落地", false);
  out.push(new state.Token("link_close", "a", -1));
}

const RELATED_META_PREFIX = /^((?:相关|related)\s*[:：]\s*)(.+)$/i;

function linkReviewItems(state: StateCore) {
  const env: DocumentEnv | undefined = state.env;
  const reviewItems = env?.reviewItems;
  const knownItemIds = env?.knownItemIds;
  if ((!reviewItems || reviewItems.length === 0) && (!knownItemIds || knownItemIds.size === 0)) {
    return;
  }
  const itemByLine = new Map<number, DocReviewItemMeta>();
  if (reviewItems) {
    for (const item of reviewItems) itemByLine.set(item.line, item);
  }

  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (!token) continue;

    if (token.type === "heading_open" && token.map) {
      const item = itemByLine.get(token.map[0] + 1);
      const inline = state.tokens[i + 1];
      if (!item || inline?.type !== "inline" || !inline.children) continue;
      const children: Token[] = [];
      let linkedId = false;
      for (const child of inline.children) {
        if (
          !linkedId &&
          child.type === "text" &&
          (child.content === item.id ||
            (child.content.startsWith(item.id) && /^\s/.test(child.content.slice(item.id.length))))
        ) {
          pushItemIdLink(state, children, item.id, "doc-item-id", `查看待澄清项 ${item.id}`);
          pushText(state, children, child.content.slice(item.id.length));
          linkedId = true;
          continue;
        }
        children.push(child);
      }
      pushItemStatusLink(state, children, item);
      inline.children = children;
      continue;
    }

    if (token.type === "tr_open" && token.map) {
      const item = itemByLine.get(token.map[0] + 1);
      if (!item) continue;
      for (let j = i + 1; j < state.tokens.length; j++) {
        const cell = state.tokens[j];
        if (!cell || cell.type === "tr_close") break;
        if (cell.type !== "td_open") continue;
        const inline = state.tokens[j + 1];
        if (
          inline?.type === "inline" &&
          inline.children &&
          inline.children.length > 0 &&
          !inline.children.some((child) => child.type === "link_open")
        ) {
          const open = new state.Token("link_open", "a", 1);
          open.attrSet("href", `/items/${encodeURIComponent(item.id)}`);
          open.attrSet("class", "tag tag--id doc-item-id");
          open.attrSet("data-item-preview", item.id);
          open.attrSet("title", `查看待澄清项 ${item.id}（${item.statusLabel}）`);
          const dotOpen = new state.Token("item_dot_open", "span", 1);
          dotOpen.attrSet("class", `doc-item-dot doc-item-dot--${item.status}`);
          dotOpen.attrSet("aria-hidden", "true");
          inline.children = [
            open,
            ...inline.children,
            new state.Token("link_close", "a", -1),
            dotOpen,
            new state.Token("item_dot_close", "span", -1),
          ];
        }
        break;
      }
      continue;
    }

    if (token.type === "list_item_open" && knownItemIds && knownItemIds.size > 0) {
      const next = state.tokens[i + 1];
      const inline = next?.type === "paragraph_open" ? state.tokens[i + 2] : next;
      if (inline?.type !== "inline" || !inline.children) continue;
      const firstTextIndex = inline.children.findIndex((child) => child.type === "text");
      if (firstTextIndex < 0) continue;
      const firstText = inline.children[firstTextIndex];
      const match = firstText ? RELATED_META_PREFIX.exec(firstText.content) : null;
      if (!match?.[1] || !match[2]) continue;
      const replaced: Token[] = [];
      pushText(state, replaced, match[1]);
      let cursor = 0;
      let linkedAny = false;
      for (const idMatch of match[2].matchAll(/[\p{L}\p{N}_-]+/gu)) {
        const candidate = idMatch[0];
        if (!knownItemIds.has(candidate)) continue;
        linkedAny = true;
        pushText(state, replaced, match[2].slice(cursor, idMatch.index));
        cursor = idMatch.index + candidate.length;
        pushItemIdLink(state, replaced, candidate, "", `查看待澄清项 ${candidate}`);
      }
      if (!linkedAny) continue;
      pushText(state, replaced, match[2].slice(cursor));
      inline.children = [
        ...inline.children.slice(0, firstTextIndex),
        ...replaced,
        ...inline.children.slice(firstTextIndex + 1),
      ];
    }
  }
}

function annotateSourceLineMarkers(state: StateCore) {
  const env: DocumentEnv | undefined = state.env;
  const lineRefs = env?.sourceLineRefs;
  if (!lineRefs || lineRefs.size === 0) return;

  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (!token || token.type !== "inline" || !token.children || !token.map) continue;
    const [from, to] = token.map;
    const matched = new Map<string, SourceLineRefMarker>();
    for (let line = from + 1; line <= to; line++) {
      for (const marker of lineRefs.get(line) ?? []) {
        if (!matched.has(marker.id)) matched.set(marker.id, marker);
      }
    }
    if (matched.size === 0) continue;

    const wrapOpen = new state.Token("source_markers_open", "span", 1);
    wrapOpen.attrSet("class", "doc-line-markers");
    const markerTokens: Token[] = [wrapOpen];
    for (const marker of matched.values()) {
      const linkOpen = new state.Token("link_open", "a", 1);
      linkOpen.attrSet("href", `/items/${encodeURIComponent(marker.id)}#sources`);
      linkOpen.attrSet("class", `tag tag--id doc-line-marker doc-line-marker--${marker.status}`);
      linkOpen.attrSet("data-item-preview", marker.id);
      linkOpen.attrSet(
        "title",
        `关联审核条目 ${marker.id}：${marker.title}（点击查看或添加行内评论）`,
      );
      markerTokens.push(linkOpen);
      pushText(state, markerTokens, marker.id);
      markerTokens.push(new state.Token("link_close", "a", -1));
    }
    markerTokens.push(new state.Token("source_markers_close", "span", -1));
    token.children.push(...markerTokens);
  }
}

/**
 * Source documents with line annotations. Raw HTML is rendered only for trusted documents; untrusted
 * documents still render strictly whitelisted inline formatting tags safely. HTML blocks are wrapped
 * so they can carry line attributes too.
 */
export function createDocumentRenderer(options: { trustHtml: boolean; linkRefs?: boolean }) {
  const md = new MarkdownIt({ html: options.trustHtml, linkify: false });
  if (!options.trustHtml) md.core.ruler.push("safe_inline_html", applySafeInlineHtml);
  md.core.ruler.push("safe_code_html", applySafeCodeHtml);
  if (options.linkRefs) md.core.ruler.push("doc_refs", linkRefs);
  md.core.ruler.push("asset_refs", linkAssets);
  md.core.ruler.push("line_annotations", annotateLines);
  if (options.linkRefs) md.core.ruler.push("review_item_links", linkReviewItems);
  else md.core.ruler.push("source_line_markers", annotateSourceLineMarkers);
  installSafeCodeRenderers(md);
  md.renderer.rules.html_block = (tokens, index, _options, _env, self) => {
    const token = tokens[index];
    if (!token) return "";
    return `<div${self.renderAttrs(token)}>${token.content}</div>\n`;
  };
  wrapCodeBlocks(md);
  wrapTables(md);
  return md;
}
