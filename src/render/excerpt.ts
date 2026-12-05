import MarkdownIt from "markdown-it";

/** A resolved, in-range line reference from review text (`文件:行号`). */
export interface DocRef {
  path: string;
  start: number;
  end: number;
}

export interface ExcerptLine {
  /** 1-based line number in the source document. */
  number: number;
  text: string;
  /** Whether a reference points at this line, as opposed to surrounding context. */
  hit: boolean;
  /** True when the line belongs to a fenced code block and must stay strictly literal. */
  code?: boolean;
  /** True when the line belongs to a 4-space indented code block (only paired styled HTML renders). */
  indentedCode?: boolean;
}

export interface ExcerptWindow {
  start: number;
  end: number;
  lines: ExcerptLine[];
}

export interface Excerpt {
  path: string;
  windows: ExcerptWindow[];
}

/** Lines of context shown above and below each referenced range. */
const CONTEXT_LINES = 3;
/**
 * Keeps a reference to a whole section from turning the item page into the document: a longer
 * window shows only its first and last `MAX_WINDOW_LINES / 2` lines, so both ends of the
 * referenced range stay visible and the middle is left to the document view.
 */
const MAX_WINDOW_LINES = 40;

const markdown = new MarkdownIt({ html: true });

export interface ExcerptStructure {
  headingLines: Set<number>;
  verbatimLines: Set<number>;
  codeLines: Set<number>;
  indentedCodeLines: Set<number>;
}

export interface RefExcerptResult {
  lines: ExcerptLine[];
  omitted?: { from: number; to: number; count: number };
}

/** Parses and optionally caches heading/code-block line metadata for a Markdown document. */
export function getOrBuildExcerptStructure(
  path: string,
  text: string,
  structureCache?: Map<string, ExcerptStructure>,
): ExcerptStructure {
  const cached = structureCache?.get(path);
  if (cached) return cached;
  const headingLines = new Set<number>();
  const verbatimLines = new Set<number>();
  const codeLines = new Set<number>();
  const indentedCodeLines = new Set<number>();
  for (const token of markdown.parse(text, {})) {
    if (!token.map) continue;
    if (token.type === "heading_open" && token.markup.startsWith("#")) {
      headingLines.add(token.map[0] + 1);
    } else if (token.type === "fence") {
      for (let line = token.map[0] + 1; line <= token.map[1]; line++) {
        verbatimLines.add(line);
        codeLines.add(line);
      }
    } else if (token.type === "code_block") {
      for (let line = token.map[0] + 1; line <= token.map[1]; line++) {
        verbatimLines.add(line);
        indentedCodeLines.add(line);
      }
    } else if (token.type === "html_block") {
      for (let line = token.map[0] + 1; line <= token.map[1]; line++) verbatimLines.add(line);
    }
  }
  const structure: ExcerptStructure = {
    headingLines,
    verbatimLines,
    codeLines,
    indentedCodeLines,
  };
  structureCache?.set(path, structure);
  return structure;
}

function buildWindowLines(
  lines: readonly string[],
  structure: ExcerptStructure,
  start: number,
  end: number,
  isHit: (lineNumber: number) => boolean,
): ExcerptLine[] {
  const { headingLines, verbatimLines, codeLines, indentedCodeLines } = structure;
  const excerptLines = lines.slice(start - 1, end).map((line, index) => {
    const number = start + index;
    return {
      number,
      text: headingLines.has(number)
        ? line.replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, "").replace(/[ \t]+#+[ \t]*$/, "")
        : line,
      hit: isHit(number),
      ...(codeLines.has(number) ? { code: true } : {}),
      ...(indentedCodeLines.has(number) ? { indentedCode: true } : {}),
    };
  });
  // Keep referenced blank lines, but suppress redundant and edge-only context whitespace.
  return excerptLines.filter((line, index) => {
    if (line.hit || line.text.trim() || verbatimLines.has(line.number)) return true;
    if (index === 0 || index === excerptLines.length - 1) return false;
    return Boolean(excerptLines[index - 1]?.text.trim());
  });
}

/**
 * Extracts a compact preview window around `[start, end]` for hover cards, keeping both ends
 * visible when the referenced range exceeds `maxLines`.
 */
export function extractRefExcerptWindow(
  text: string,
  structure: ExcerptStructure,
  opts: { start: number; end: number; context?: number; maxLines?: number },
): RefExcerptResult {
  const lines = text.split("\n");
  const context = Math.max(0, Math.min(5, opts.context ?? 2));
  const maxLines = Math.max(4, opts.maxLines ?? 16);
  const start = Math.max(1, opts.start - context);
  const end = Math.min(lines.length, opts.end + context);
  const isHit = (n: number) => n >= opts.start && n <= opts.end;

  const full = buildWindowLines(lines, structure, start, end, isHit);
  if (full.length <= maxLines) {
    return { lines: full };
  }
  const headCount = Math.floor(maxLines / 2);
  const tailCount = maxLines - headCount;
  const head = full.slice(0, headCount);
  const tail = full.slice(full.length - tailCount);
  const omittedFrom = (head.at(-1)?.number ?? start) + 1;
  const omittedTo = (tail[0]?.number ?? end) - 1;
  const count = Math.max(0, full.length - head.length - tail.length);
  return {
    lines: [...head, ...tail],
    ...(count > 0 && omittedTo >= omittedFrom
      ? { omitted: { from: omittedFrom, to: omittedTo, count } }
      : {}),
  };
}

/**
 * Source lines around every reference, one excerpt per document in order of first reference.
 * Ranges whose context overlaps or touches share a window, so each line is shown once.
 */
export function buildExcerpts(
  refs: readonly DocRef[],
  source: (path: string) => string | undefined,
  structureCache?: Map<string, ExcerptStructure>,
): Excerpt[] {
  const byPath = new Map<string, DocRef[]>();
  for (const ref of refs) byPath.set(ref.path, [...(byPath.get(ref.path) ?? []), ref]);

  const excerpts: Excerpt[] = [];
  for (const [path, docRefs] of byPath) {
    const text = source(path);
    if (text === undefined) continue;
    const lines = text.split("\n");
    // Use parsed headings rather than a line-only regex so fenced and indented code stays intact.
    const structure = getOrBuildExcerptStructure(path, text, structureCache);
    const hits = new Set<number>();
    const spans: { start: number; end: number }[] = [];
    for (const ref of [...docRefs].sort((a, b) => a.start - b.start)) {
      for (let line = ref.start; line <= ref.end; line++) hits.add(line);
      const start = Math.max(1, ref.start - CONTEXT_LINES);
      const end = Math.min(lines.length, ref.end + CONTEXT_LINES);
      const last = spans.at(-1);
      if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
      else spans.push({ start, end });
    }
    const window = (start: number, end: number): ExcerptWindow => ({
      start,
      end,
      lines: buildWindowLines(lines, structure, start, end, (number) => hits.has(number)),
    });
    const half = MAX_WINDOW_LINES / 2;
    excerpts.push({
      path,
      windows: spans.flatMap(({ start, end }) =>
        end - start + 1 > MAX_WINDOW_LINES
          ? [window(start, start + half - 1), window(end - half + 1, end)]
          : [window(start, end)],
      ),
    });
  }
  return excerpts;
}

/** A comment anchored to a specific line in a source document via a readable Markdown prefix. */
export interface AnchoredComment {
  path: string;
  line: number;
  body: string;
}

const ANCHOR_RE = /^>\s*定位：(.+?):([1-9]\d*)\r?\n+([\s\S]+)$/;

export function formatAnchoredComment(path: string, line: number, body: string): string {
  return `> 定位：${path}:${line}\n\n${body.trim()}`;
}

export function parseAnchoredComment(body: string): AnchoredComment | undefined {
  const match = ANCHOR_RE.exec(body.trim());
  if (!match) return undefined;
  const path = match[1]?.trim() ?? "";
  const line = Number(match[2]);
  const content = match[3]?.trim() ?? "";
  if (!path || !Number.isSafeInteger(line) || line < 1 || !content) return undefined;
  return { path, line, body: content };
}

export interface AnchorContext {
  lineText: string;
  contextBefore: string;
  contextAfter: string;
}

export interface AnchorSignature extends AnchorContext {
  lineNumber: number;
}

export type RelocatedAnchor =
  | { status: "exact"; line: number }
  | { status: "relocated"; line: number; originalLine: number }
  | { status: "drifted"; originalLine: number };

const ANCHOR_CONTEXT_RADIUS = 2;

function normalizeAnchorLine(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function splitSourceLines(source: string): string[] {
  return source.replace(/\r\n/g, "\n").split("\n");
}

/** Extracts the target line and up to 2 lines of surrounding context for anti-drift anchoring. */
export function extractAnchorContext(
  source: string,
  lineNumber: number,
): AnchorContext | undefined {
  const lines = splitSourceLines(source);
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || lineNumber > lines.length) {
    return undefined;
  }
  const lineText = lines[lineNumber - 1] ?? "";
  const contextBefore = lines
    .slice(Math.max(0, lineNumber - 1 - ANCHOR_CONTEXT_RADIUS), lineNumber - 1)
    .join("\n");
  const contextAfter = lines
    .slice(lineNumber, Math.min(lines.length, lineNumber + ANCHOR_CONTEXT_RADIUS))
    .join("\n");
  return { lineText, contextBefore, contextAfter };
}

function scoreContextMatch(
  lines: readonly string[],
  candidateLine: number,
  expectedBefore: string,
  expectedAfter: string,
): number {
  const actualBefore = lines
    .slice(Math.max(0, candidateLine - 1 - ANCHOR_CONTEXT_RADIUS), candidateLine - 1)
    .map(normalizeAnchorLine);
  const actualAfter = lines
    .slice(candidateLine, Math.min(lines.length, candidateLine + ANCHOR_CONTEXT_RADIUS))
    .map(normalizeAnchorLine);
  const wantBefore = expectedBefore
    ? splitSourceLines(expectedBefore).map(normalizeAnchorLine)
    : [];
  const wantAfter = expectedAfter ? splitSourceLines(expectedAfter).map(normalizeAnchorLine) : [];

  let score = 0;
  if (wantBefore.some(Boolean) && actualBefore.join("\n") === wantBefore.join("\n")) {
    score += 2;
  }
  if (wantAfter.some(Boolean) && actualAfter.join("\n") === wantAfter.join("\n")) {
    score += 2;
  }
  // Compare immediate neighbours (closest lines above and below).
  const wantPrev = wantBefore.at(-1);
  const actualPrev = actualBefore.at(-1);
  if (wantPrev && actualPrev === wantPrev) score += 2;
  const wantNext = wantAfter[0];
  const actualNext = actualAfter[0];
  if (wantNext && actualNext === wantNext) score += 2;
  // Compare second-hop neighbours if present.
  if (wantBefore.length >= 2 && actualBefore.length >= 2) {
    const wantPrev2 = wantBefore.at(-2);
    if (wantPrev2 && actualBefore.at(-2) === wantPrev2) score += 1;
  }
  if (wantAfter.length >= 2 && actualAfter.length >= 2) {
    const wantNext2 = wantAfter[1];
    if (wantNext2 && actualAfter[1] === wantNext2) score += 1;
  }
  return score;
}

/**
 * Verifies whether a stored inline comment anchor still points to the same line in `source`,
 * relocating it within `±windowRadius` lines when surrounding edits shifted line numbers,
 * or marking it `drifted` when the line was rewritten/removed or cannot be disambiguated.
 */
export function relocateAnchor(
  anchor: AnchorSignature,
  source: string,
  windowRadius = 40,
): RelocatedAnchor {
  const lines = splitSourceLines(source);
  const target = normalizeAnchorLine(anchor.lineText);
  const hasContext = Boolean(
    normalizeAnchorLine(anchor.contextBefore) || normalizeAnchorLine(anchor.contextAfter),
  );

  // 1. Exact position check.
  if (anchor.lineNumber >= 1 && anchor.lineNumber <= lines.length) {
    if (normalizeAnchorLine(lines[anchor.lineNumber - 1] ?? "") === target) {
      if (target !== "") {
        return { status: "exact", line: anchor.lineNumber };
      }
      // Blank-line anchors require context agreement to count as exact.
      const exactScore = scoreContextMatch(
        lines,
        anchor.lineNumber,
        anchor.contextBefore,
        anchor.contextAfter,
      );
      if (exactScore >= 2) return { status: "exact", line: anchor.lineNumber };
    }
  }

  // 2. Search within ±windowRadius lines for matching line text.
  const minLine = Math.max(1, anchor.lineNumber - windowRadius);
  const maxLine = Math.min(lines.length, anchor.lineNumber + windowRadius);
  const candidates: Array<{ line: number; score: number; distance: number }> = [];
  for (let line = minLine; line <= maxLine; line++) {
    if (normalizeAnchorLine(lines[line - 1] ?? "") !== target) continue;
    const score = scoreContextMatch(lines, line, anchor.contextBefore, anchor.contextAfter);
    if (target === "" && score < 2) continue;
    candidates.push({ line, score, distance: Math.abs(line - anchor.lineNumber) });
  }

  if (candidates.length === 0) {
    return { status: "drifted", originalLine: anchor.lineNumber };
  }

  candidates.sort((a, b) => b.score - a.score || a.distance - b.distance);
  const best = candidates[0]!;
  // If multiple identical lines exist and none match any stored context, treat as ambiguous drift.
  if (candidates.length > 1 && best.score === 0 && hasContext) {
    return { status: "drifted", originalLine: anchor.lineNumber };
  }
  // If top two candidates tie on both context score and distance, refuse to guess.
  const second = candidates[1];
  if (second && second.score === best.score && second.distance === best.distance) {
    return { status: "drifted", originalLine: anchor.lineNumber };
  }

  if (best.line === anchor.lineNumber) {
    return { status: "exact", line: best.line };
  }
  return { status: "relocated", line: best.line, originalLine: anchor.lineNumber };
}
