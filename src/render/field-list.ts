export interface NumberedFieldItem {
  /** Display marker preserved from source, e.g. "1）", "1)", "1.", "(1)", "①". */
  marker: string;
  /** Inline Markdown content for this item (trailing inter-item `;`/`；` trimmed). */
  text: string;
}

export interface SplitFieldList {
  /** Optional short intro ending with `:`/`：` before item 1. */
  lead?: string;
  items: NumberedFieldItem[];
}

type MarkerFamily = "paren-right" | "paren-wrap" | "dot" | "dunhao" | "circled";

interface MarkerMatch {
  family: MarkerFamily;
  index: number;
  marker: string;
  length: number;
}

const CIRCLED_BASE = 0x2460; // ①
const CIRCLED_MAX = 10;

function matchMarkerAt(
  text: string,
  pos: number,
  expectedFamily?: MarkerFamily,
): MarkerMatch | undefined {
  const slice = text.slice(pos);

  if (!expectedFamily || expectedFamily === "circled") {
    const code = slice.charCodeAt(0);
    if (code >= CIRCLED_BASE && code < CIRCLED_BASE + CIRCLED_MAX) {
      return {
        family: "circled",
        index: code - CIRCLED_BASE + 1,
        marker: slice[0]!,
        length: 1,
      };
    }
    if (expectedFamily === "circled") return undefined;
  }

  if (!expectedFamily || expectedFamily === "paren-wrap") {
    const m = /^([（(])(\d{1,2})([）)])/.exec(slice);
    if (m?.[1] && m[2] && m[3]) {
      const index = Number(m[2]);
      if (index >= 1) {
        return {
          family: "paren-wrap",
          index,
          marker: m[0],
          length: m[0].length,
        };
      }
    }
    if (expectedFamily === "paren-wrap") return undefined;
  }

  if (!expectedFamily || expectedFamily === "paren-right") {
    const m = /^(\d{1,2})([)）])/.exec(slice);
    if (m?.[1] && m[2]) {
      const index = Number(m[1]);
      if (index >= 1) {
        return {
          family: "paren-right",
          index,
          marker: m[0],
          length: m[0].length,
        };
      }
    }
    if (expectedFamily === "paren-right") return undefined;
  }

  if (!expectedFamily || expectedFamily === "dot") {
    const m = /^(\d{1,2})\.(?!\d)/.exec(slice);
    if (m?.[1]) {
      const index = Number(m[1]);
      if (index >= 1) {
        return {
          family: "dot",
          index,
          marker: m[0],
          length: m[0].length,
        };
      }
    }
    if (expectedFamily === "dot") return undefined;
  }

  if (!expectedFamily || expectedFamily === "dunhao") {
    const m = /^(\d{1,2})、/.exec(slice);
    if (m?.[1]) {
      const index = Number(m[1]);
      if (index >= 1) {
        return {
          family: "dunhao",
          index,
          marker: m[0],
          length: m[0].length,
        };
      }
    }
  }

  return undefined;
}

const CLAUSE_END_CHARS = new Set(["；", ";", "。", "！", "!", "？", "?", "\n"]);
const COUNTER_PREFIX_CHARS = new Set(["第", "表", "图", "见"]);

function hasClauseBoundaryBefore(text: string, pos: number): boolean {
  let j = pos - 1;
  let sawSpace = false;
  while (j >= 0 && (text[j] === " " || text[j] === "\t")) {
    sawSpace = true;
    j--;
  }
  if (j < 0) return false;
  const ch = text[j]!;
  if (CLAUSE_END_CHARS.has(ch)) return true;

  const before = text.slice(0, j + 1);
  if (/<br\s*\/?>$/i.test(before)) return true;

  if (sawSpace && !/\d/.test(ch) && !COUNTER_PREFIX_CHARS.has(ch)) {
    return true;
  }
  return false;
}

function findFirstMarker(
  trimmed: string,
): { lead?: string; startPos: number; first: MarkerMatch } | undefined {
  const direct = matchMarkerAt(trimmed, 0);
  if (direct && direct.index === 1) {
    return { startPos: 0, first: direct };
  }

  // Allow an optional short intro ending with `:` or `：` before marker 1.
  let codeTicks = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let boldOpen = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "`") {
      let run = 1;
      while (trimmed[i + run] === "`") run++;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      i += run - 1;
      continue;
    }
    if (codeTicks > 0) continue;

    if (ch === "*" && trimmed[i + 1] === "*") {
      let run = 2;
      while (trimmed[i + run] === "*") run++;
      if (run === 2 || run === 3) {
        const wasBoldOpen = boldOpen;
        boldOpen = !boldOpen;
        if (
          wasBoldOpen &&
          !boldOpen &&
          parenDepth === 0 &&
          bracketDepth === 0 &&
          i > 0 &&
          (trimmed[i - 1] === "：" || trimmed[i - 1] === ":")
        ) {
          let nextPos = i + run;
          while (
            nextPos < trimmed.length &&
            (trimmed[nextPos] === " " || trimmed[nextPos] === "\t" || trimmed[nextPos] === "\n")
          ) {
            nextPos++;
          }
          const candidate = matchMarkerAt(trimmed, nextPos);
          if (candidate && candidate.index === 1) {
            const lead = trimmed.slice(0, i + run).trim();
            return { lead, startPos: nextPos, first: candidate };
          }
          return undefined;
        }
      }
      i += run - 1;
      continue;
    }

    if (ch === "(" || ch === "（") {
      parenDepth++;
      continue;
    }
    if (ch === ")" || ch === "）") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === "[" || ch === "【") {
      bracketDepth++;
      continue;
    }
    if (ch === "]" || ch === "】") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }

    if (parenDepth === 0 && bracketDepth === 0 && !boldOpen && (ch === "：" || ch === ":")) {
      let nextPos = i + 1;
      while (
        nextPos < trimmed.length &&
        (trimmed[nextPos] === " " || trimmed[nextPos] === "\t" || trimmed[nextPos] === "\n")
      ) {
        nextPos++;
      }
      const candidate = matchMarkerAt(trimmed, nextPos);
      if (candidate && candidate.index === 1) {
        const lead = trimmed.slice(0, i + 1).trim();
        return { lead, startPos: nextPos, first: candidate };
      }
      return undefined;
    }
  }

  return undefined;
}

/**
 * Splits a single-line metadata field value containing `>= 2` strictly sequential numbered items
 * (`1) ...; 2) ...`, `1）...；2）...`, `(1)...(2)...`, `1. ...; 2. ...`, `1、...；2、...`, `①...②...`)
 * into structured list entries without altering raw review text or item digests.
 */
export function splitNumberedField(value: string): SplitFieldList | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const intro = findFirstMarker(trimmed);
  if (!intro) return undefined;

  const { lead, startPos, first } = intro;
  const family = first.family;
  const hits: Array<{ pos: number; marker: string; length: number }> = [
    { pos: startPos, marker: first.marker, length: first.length },
  ];

  let expectedIndex = 2;
  let codeTicks = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let boldOpen = false;

  for (let i = startPos + first.length; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "`") {
      let run = 1;
      while (trimmed[i + run] === "`") run++;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      i += run - 1;
      continue;
    }
    if (codeTicks > 0) continue;

    if (ch === "*" && trimmed[i + 1] === "*") {
      let run = 2;
      while (trimmed[i + run] === "*") run++;
      if (run === 2 || run === 3) boldOpen = !boldOpen;
      i += run - 1;
      continue;
    }

    if (codeTicks === 0 && parenDepth === 0 && bracketDepth === 0 && !boldOpen) {
      const next = matchMarkerAt(trimmed, i, family);
      if (next && next.index === expectedIndex && hasClauseBoundaryBefore(trimmed, i)) {
        hits.push({ pos: i, marker: next.marker, length: next.length });
        expectedIndex++;
        i += next.length - 1;
        continue;
      }
    }

    if (ch === "(" || ch === "（") {
      parenDepth++;
      continue;
    }
    if (ch === ")" || ch === "）") {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === "[" || ch === "【") {
      bracketDepth++;
      continue;
    }
    if (ch === "]" || ch === "】") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
  }

  if (hits.length < 2) return undefined;

  const items: NumberedFieldItem[] = [];
  for (let idx = 0; idx < hits.length; idx++) {
    const current = hits[idx]!;
    const next = hits[idx + 1];
    const rawSegment = trimmed.slice(
      current.pos + current.length,
      next ? next.pos : trimmed.length,
    );
    let text = rawSegment.trim();
    if (next) {
      text = text
        .replace(/(?:\s*<br\s*\/?>\s*)+$/i, "")
        .replace(/[；;]+$/, "")
        .trim();
    }
    if (!text) return undefined;
    items.push({ marker: current.marker, text });
  }

  return lead ? { lead, items } : { items };
}
