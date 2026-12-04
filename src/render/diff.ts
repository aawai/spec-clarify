export interface DiffStats {
  changed: boolean;
  added: number;
  removed: number;
}

export interface DiffLine {
  type: "equal" | "del" | "add";
  oldLine?: number;
  newLine?: number;
  text: string;
}

interface InlineSegment {
  type: "equal" | "del" | "add";
  text: string;
}

const CONTEXT_LINES = 3;
const MIN_FOLD_LINES = 3;
/** Cap Myers edit distance so pathological multi-thousand-line rewrites never exhaust memory. */
const MAX_MYERS_D = 1500;
/** Cap line count fed into exact Myers diff; larger mid-sections degrade cleanly to block diff. */
const MAX_MYERS_LINES = 8000;
/** Cap adjacent del/add lines that run character-level inline diffs per hunk. */
const MAX_INLINE_DIFF_PAIRS = 80;

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Myers O(ND) shortest edit script over arbitrary string sequences.
 * Stores only the active `[-d, d]` diagonal slice per step (instead of the full `2*(n+m)+1` array)
 * and degrades cleanly to a delete-then-add block diff if the edit distance exceeds `MAX_MYERS_D`.
 */
function myersDiff(a: readonly string[], b: readonly string[]): ("equal" | "del" | "add")[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return Array.from({ length: m }, () => "add");
  if (m === 0) return Array.from({ length: n }, () => "del");
  if (n + m > MAX_MYERS_LINES) {
    return [
      ...Array.from({ length: n }, () => "del" as const),
      ...Array.from({ length: m }, () => "add" as const),
    ];
  }

  const max = n + m;
  const maxD = Math.min(max, MAX_MYERS_D);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  // trace[d] stores the snapshot of v[offset - d .. offset + d] taken BEFORE step d updates v.
  const trace: Int32Array[] = [];

  for (let d = 0; d <= maxD; d++) {
    const prevSlice = v.slice(offset - d, offset + d + 1);
    trace.push(prevSlice);
    for (let k = -d; k <= d; k += 2) {
      const prevAt = (diag: number) => prevSlice[diag + d]!;
      let x: number;
      if (k === -d || (k !== d && prevAt(k - 1) < prevAt(k + 1))) {
        x = prevAt(k + 1);
      } else {
        x = prevAt(k - 1) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        const ops: ("equal" | "del" | "add")[] = [];
        let bx = n;
        let by = m;
        for (let step = d; step > 0; step--) {
          const prev = trace[step]!;
          const bk = bx - by;
          const prevK =
            bk === -step || (bk !== step && prev[bk - 1 + step]! < prev[bk + 1 + step]!)
              ? bk + 1
              : bk - 1;
          const prevX = prev[prevK + step]!;
          const prevY = prevX - prevK;
          while (bx > prevX && by > prevY) {
            ops.push("equal");
            bx--;
            by--;
          }
          if (bx === prevX) {
            ops.push("add");
            by--;
          } else {
            ops.push("del");
            bx--;
          }
        }
        while (bx > 0 && by > 0) {
          ops.push("equal");
          bx--;
          by--;
        }
        return ops.reverse();
      }
    }
  }
  return [
    ...Array.from({ length: n }, () => "del" as const),
    ...Array.from({ length: m }, () => "add" as const),
  ];
}

/**
 * Computes line-by-line diff between `oldSource` (or `undefined` for newly added files) and
 * `newSource` (or `undefined` for removed files), trimming matching outer lines before Myers diff.
 */
export function diffLines(
  oldSource: string | undefined,
  newSource: string | undefined,
): DiffLine[] {
  if (oldSource === undefined && newSource === undefined) return [];
  if (newSource === undefined) {
    return splitLines(oldSource!).map((text, index) => ({
      type: "del",
      oldLine: index + 1,
      text,
    }));
  }
  const newLines = splitLines(newSource);
  if (oldSource === undefined) {
    return newLines.map((text, index) => ({ type: "add", newLine: index + 1, text }));
  }
  const oldLines = splitLines(oldSource);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({ type: "equal", oldLine: i + 1, newLine: i + 1, text: oldLines[i]! });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);
  const ops = myersDiff(midOld, midNew);
  let oldIdx = prefix;
  let newIdx = prefix;
  for (const op of ops) {
    if (op === "equal") {
      out.push({
        type: "equal",
        oldLine: oldIdx + 1,
        newLine: newIdx + 1,
        text: oldLines[oldIdx]!,
      });
      oldIdx++;
      newIdx++;
    } else if (op === "del") {
      out.push({ type: "del", oldLine: oldIdx + 1, text: oldLines[oldIdx]! });
      oldIdx++;
    } else {
      out.push({ type: "add", newLine: newIdx + 1, text: newLines[newIdx]! });
      newIdx++;
    }
  }

  for (let i = 0; i < suffix; i++) {
    const oi = oldLines.length - suffix + i;
    const ni = newLines.length - suffix + i;
    out.push({ type: "equal", oldLine: oi + 1, newLine: ni + 1, text: oldLines[oi]! });
  }
  return out;
}

export function diffStats(oldSource: string | undefined, newSource: string | undefined): DiffStats {
  if (oldSource === newSource) return { changed: false, added: 0, removed: 0 };
  if (oldSource === undefined && newSource !== undefined) {
    return { changed: true, added: splitLines(newSource).length, removed: 0 };
  }
  if (newSource === undefined && oldSource !== undefined) {
    return { changed: true, added: 0, removed: splitLines(oldSource).length };
  }
  const lines = diffLines(oldSource, newSource);
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "add") added++;
    else if (line.type === "del") removed++;
  }
  return { changed: added > 0 || removed > 0, added, removed };
}

function mergeSegments(segments: InlineSegment[]): InlineSegment[] {
  const merged: InlineSegment[] = [];
  for (const seg of segments) {
    const prev = merged.at(-1);
    if (prev && prev.type === seg.type) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

function diffInlinePair(
  oldText: string,
  newText: string,
): { oldSegs: InlineSegment[]; newSegs: InlineSegment[] } | undefined {
  const a = oldText.match(/[A-Za-z0-9_]+|\s+|./gu) ?? [];
  const b = newText.match(/[A-Za-z0-9_]+|\s+|./gu) ?? [];
  // Skip inline diff on very long lines to keep rendering bounded.
  if (a.length + b.length > 800) return undefined;
  const ops = myersDiff(a, b);
  let ai = 0;
  let bi = 0;
  let equalNonSpace = 0;
  const oldSegs: InlineSegment[] = [];
  const newSegs: InlineSegment[] = [];
  for (const op of ops) {
    if (op === "equal") {
      const tok = a[ai]!;
      if (tok.trim()) equalNonSpace++;
      oldSegs.push({ type: "equal", text: tok });
      newSegs.push({ type: "equal", text: tok });
      ai++;
      bi++;
    } else if (op === "del") {
      oldSegs.push({ type: "del", text: a[ai]! });
      ai++;
    } else {
      newSegs.push({ type: "add", text: b[bi]! });
      bi++;
    }
  }
  if (equalNonSpace === 0) return undefined;
  return { oldSegs: mergeSegments(oldSegs), newSegs: mergeSegments(newSegs) };
}

function renderInlineSegments(segments: InlineSegment[] | undefined, fallback: string): string {
  if (!segments) return escapeHtml(fallback);
  return segments
    .map((seg) => {
      const escaped = escapeHtml(seg.text);
      if (seg.type === "del") return `<del>${escaped}</del>`;
      if (seg.type === "add") return `<ins>${escaped}</ins>`;
      return escaped;
    })
    .join("");
}

export interface RenderDiffHtmlOptions {
  oldLineHref?: (line: number) => string;
  newLineHref?: (line: number) => string;
  emptyLabel?: string;
}

function renderLineNumCell(lineNum: number | undefined, hrefFn?: (line: number) => string): string {
  if (lineNum === undefined) return `<span class="diff__num"></span>`;
  if (hrefFn) {
    return `<a class="diff__num diff__num--link" href="${escapeHtml(hrefFn(lineNum))}" title="定位至第 ${lineNum} 行">${lineNum}</a>`;
  }
  return `<span class="diff__num">${lineNum}</span>`;
}

function renderRow(
  line: DiffLine,
  inlineSegments?: InlineSegment[],
  opts?: RenderDiffHtmlOptions,
  isHunkStart = false,
): string {
  const oldCell = renderLineNumCell(line.oldLine, opts?.oldLineHref);
  const newCell = renderLineNumCell(line.newLine, opts?.newLineHref);
  const marker = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
  const body = renderInlineSegments(inlineSegments, line.text);
  const hunkAttr = isHunkStart ? " data-diff-hunk" : "";
  return `<div class="diff__row diff__row--${line.type}"${hunkAttr}>${oldCell}${newCell}<span class="diff__sign" aria-hidden="true">${marker}</span><span class="diff__code">${body || " "}</span></div>`;
}

/**
 * Renders a pure-HTML unified diff with dual line numbers, word/character inline highlights on
 * paired edits, hunk markers for navigation, and native `<details>` folds for long unchanged regions.
 */
export function renderDiffHtml(
  oldSource: string | undefined,
  newSource: string | undefined,
  options?: RenderDiffHtmlOptions,
): string {
  const lines = diffLines(oldSource, newSource);
  const hasChange = lines.some((line) => line.type !== "equal");
  if (!hasChange) {
    return `<p class="muted">${escapeHtml(options?.emptyLabel ?? "与基准版本无变更")}</p>`;
  }

  // Pair adjacent del + add blocks for inline highlights.
  const inlineMap = new Map<number, InlineSegment[]>();
  for (let i = 0; i < lines.length;) {
    if (lines[i]!.type !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i]!.type === "del") i++;
    const addStart = i;
    while (i < lines.length && lines[i]!.type === "add") i++;
    const paired = Math.min(addStart - delStart, i - addStart, MAX_INLINE_DIFF_PAIRS);
    for (let k = 0; k < paired; k++) {
      const result = diffInlinePair(lines[delStart + k]!.text, lines[addStart + k]!.text);
      if (!result) continue;
      inlineMap.set(delStart + k, result.oldSegs);
      inlineMap.set(addStart + k, result.newSegs);
    }
  }

  // Mark lines visible in hunks (changed lines +/- CONTEXT_LINES).
  const visible = Array.from({ length: lines.length }, () => false);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.type === "equal") continue;
    const from = Math.max(0, i - CONTEXT_LINES);
    const to = Math.min(lines.length - 1, i + CONTEXT_LINES);
    for (let j = from; j <= to; j++) visible[j] = true;
  }

  const chunks: string[] = [];
  for (let i = 0; i < lines.length;) {
    if (visible[i]) {
      const isHunkStart = lines[i]!.type !== "equal" && (i === 0 || lines[i - 1]!.type === "equal");
      chunks.push(renderRow(lines[i]!, inlineMap.get(i), options, isHunkStart));
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && !visible[i]) i++;
    const hidden = lines.slice(start, i);
    if (hidden.length < MIN_FOLD_LINES) {
      for (let j = start; j < i; j++) {
        chunks.push(renderRow(lines[j]!, undefined, options));
      }
      continue;
    }
    const firstNew = hidden[0]!.newLine;
    const lastNew = hidden.at(-1)!.newLine;
    const rangeLabel =
      firstNew !== undefined && lastNew !== undefined ? `第 ${firstNew}–${lastNew} 行` : "";
    chunks.push(
      `<details class="diff__fold"><summary class="diff__expand">展开未变更的 ${hidden.length} 行${rangeLabel ? `（${rangeLabel}）` : ""}</summary><div class="diff__folded">${hidden.map((line) => renderRow(line, undefined, options)).join("")}</div></details>`,
    );
  }

  return `<div class="diff" role="region" aria-label="变更对比">${chunks.join("")}</div>`;
}

export interface UnifiedDiffOptions {
  oldLabel?: string;
  newLabel?: string;
  contextLines?: number;
}

/**
 * Renders a standard plain-text unified diff (`---`/`+++` + `@@` hunks) over `diffLines`.
 * Returns an empty string when there are no changes.
 */
export function formatUnifiedDiff(
  oldSource: string | undefined,
  newSource: string | undefined,
  options?: UnifiedDiffOptions,
): string {
  const lines = diffLines(oldSource, newSource);
  if (!lines.some((line) => line.type !== "equal")) return "";

  const context = Math.max(0, options?.contextLines ?? CONTEXT_LINES);
  const ranges: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.type === "equal") continue;
    const from = Math.max(0, i - context);
    const to = Math.min(lines.length - 1, i + context);
    const prev = ranges.at(-1);
    if (prev && from <= prev.to + 1) {
      prev.to = to;
    } else {
      ranges.push({ from, to });
    }
  }

  const oldLabel = options?.oldLabel ?? (oldSource === undefined ? "/dev/null" : "a");
  const newLabel = options?.newLabel ?? (newSource === undefined ? "/dev/null" : "b");
  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];

  for (const { from, to } of ranges) {
    const slice = lines.slice(from, to + 1);
    const oldCount = slice.filter((line) => line.type !== "add").length;
    const newCount = slice.filter((line) => line.type !== "del").length;
    const firstOld = slice.find((line) => line.oldLine !== undefined)?.oldLine;
    const firstNew = slice.find((line) => line.newLine !== undefined)?.newLine;
    const prevOld = from > 0 ? (lines[from - 1]?.oldLine ?? 0) : 0;
    const prevNew = from > 0 ? (lines[from - 1]?.newLine ?? 0) : 0;
    const oldStart = firstOld ?? prevOld;
    const newStart = firstNew ?? prevNew;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const line of slice) {
      const prefix = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
      out.push(`${prefix}${line.text}`);
    }
  }

  return `${out.join("\n")}\n`;
}
