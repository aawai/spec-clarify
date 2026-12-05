import type MarkdownIt from "markdown-it";
import type StateCore from "markdown-it/lib/rules_core/state_core.mjs";
import type Token from "markdown-it/lib/token.mjs";

const SIMPLE_TAGS = new Set(["u", "sub", "sup", "mark", "del", "s", "b", "strong", "i", "em"]);
const STYLED_TAGS = new Set(["font", "span"]);
const TITLE_STRIP_TAGS = new Set([
  ...SIMPLE_TAGS,
  ...STYLED_TAGS,
  "br",
  "small",
  "big",
  "ins",
  "code",
  "a",
  "img",
  "div",
  "p",
]);

const NAMED_COLORS = new Map<string, readonly [number, number, number]>([
  ["black", [0, 0, 0]],
  ["white", [255, 255, 255]],
  ["red", [255, 0, 0]],
  ["green", [0, 128, 0]],
  ["blue", [0, 0, 255]],
  ["yellow", [255, 255, 0]],
  ["orange", [255, 165, 0]],
  ["purple", [128, 0, 128]],
  ["pink", [255, 192, 203]],
  ["brown", [165, 42, 42]],
  ["gray", [128, 128, 128]],
  ["grey", [128, 128, 128]],
  ["silver", [192, 192, 192]],
  ["maroon", [128, 0, 0]],
  ["navy", [0, 0, 128]],
  ["teal", [0, 128, 128]],
  ["olive", [128, 128, 0]],
  ["lime", [0, 255, 0]],
  ["aqua", [0, 255, 255]],
  ["cyan", [0, 255, 255]],
  ["fuchsia", [255, 0, 255]],
  ["magenta", [255, 0, 255]],
  ["crimson", [220, 20, 60]],
  ["darkred", [139, 0, 0]],
  ["firebrick", [178, 34, 34]],
  ["indianred", [205, 92, 92]],
  ["coral", [255, 127, 80]],
  ["tomato", [255, 99, 71]],
  ["orangered", [255, 69, 0]],
  ["gold", [255, 215, 0]],
  ["goldenrod", [218, 165, 32]],
  ["darkorange", [255, 140, 0]],
  ["darkgreen", [0, 100, 0]],
  ["forestgreen", [34, 139, 34]],
  ["seagreen", [46, 139, 87]],
  ["mediumseagreen", [60, 179, 113]],
  ["limegreen", [50, 205, 50]],
  ["darkblue", [0, 0, 139]],
  ["mediumblue", [0, 0, 205]],
  ["royalblue", [65, 105, 225]],
  ["dodgerblue", [30, 144, 255]],
  ["steelblue", [70, 130, 180]],
  ["deepskyblue", [0, 191, 255]],
  ["skyblue", [135, 206, 235]],
  ["lightblue", [173, 216, 230]],
  ["indigo", [75, 0, 130]],
  ["blueviolet", [138, 43, 226]],
  ["darkviolet", [148, 0, 211]],
  ["mediumpurple", [147, 112, 219]],
  ["plum", [221, 160, 221]],
  ["violet", [238, 130, 238]],
  ["orchid", [218, 112, 214]],
  ["deeppink", [255, 20, 147]],
  ["hotpink", [255, 105, 180]],
  ["dimgray", [105, 105, 105]],
  ["dimgrey", [105, 105, 105]],
  ["darkgray", [169, 169, 169]],
  ["darkgrey", [169, 169, 169]],
  ["lightgray", [211, 211, 211]],
  ["lightgrey", [211, 211, 211]],
  ["slategray", [112, 128, 144]],
  ["slategrey", [112, 128, 144]],
  ["darkslategray", [47, 79, 79]],
  ["darkslategrey", [47, 79, 79]],
]);

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const DANGEROUS_STYLE_RE = /url\s*\(|expression\s*\(|javascript:|@import|\\/i;
const FONT_WEIGHT_RE = /^(?:normal|bold|[4-9]00)$/;
const FONT_STYLE_RE = /^(?:normal|italic)$/;
const TEXT_DECORATION_RE = /^(?:none|underline|line-through)$/;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseRgbChannel(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return undefined;
    return Math.round((pct / 100) * 255);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 255) return undefined;
  return Math.round(num);
}

function parseAlpha(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return undefined;
    return Number((pct / 100).toFixed(3));
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1) return undefined;
  return Number(num.toFixed(3));
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

function parseCssColor(raw: string): RgbaColor | undefined {
  const value = raw.trim().toLowerCase();
  if (!value) return undefined;
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  const named = NAMED_COLORS.get(value);
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 };

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex?.[1]) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) {
      const r = Number.parseInt(digits[0]! + digits[0]!, 16);
      const g = Number.parseInt(digits[1]! + digits[1]!, 16);
      const b = Number.parseInt(digits[2]! + digits[2]!, 16);
      const a =
        digits.length === 4
          ? Number((Number.parseInt(digits[3]! + digits[3]!, 16) / 255).toFixed(3))
          : 1;
      return { r, g, b, a };
    }
    const r = Number.parseInt(digits.slice(0, 2), 16);
    const g = Number.parseInt(digits.slice(2, 4), 16);
    const b = Number.parseInt(digits.slice(4, 6), 16);
    const a =
      digits.length === 8 ? Number((Number.parseInt(digits.slice(6, 8), 16) / 255).toFixed(3)) : 1;
    return { r, g, b, a };
  }

  const rgbMatch = /^rgba?\(([^()]+)\)$/.exec(value);
  if (rgbMatch?.[1]) {
    const inner = rgbMatch[1].trim();
    const parts = inner.includes(",")
      ? inner.split(",").map((p) => p.trim())
      : inner
          .replace(/\s*\/\s*/, " ")
          .split(/\s+/)
          .filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    const r = parseRgbChannel(parts[0] ?? "");
    const g = parseRgbChannel(parts[1] ?? "");
    const b = parseRgbChannel(parts[2] ?? "");
    const a = parts.length === 4 ? parseAlpha(parts[3] ?? "") : 1;
    if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined;
    return { r, g, b, a };
  }

  const hslMatch = /^hsla?\(([^()]+)\)$/.exec(value);
  if (hslMatch?.[1]) {
    const inner = hslMatch[1].trim();
    const parts = inner.includes(",")
      ? inner.split(",").map((p) => p.trim())
      : inner
          .replace(/\s*\/\s*/, " ")
          .split(/\s+/)
          .filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    const hRaw = (parts[0] ?? "").replace(/deg$/, "");
    const sRaw = parts[1] ?? "";
    const lRaw = parts[2] ?? "";
    if (!sRaw.endsWith("%") || !lRaw.endsWith("%")) return undefined;
    const h = Number(hRaw);
    const s = Number(sRaw.slice(0, -1));
    const l = Number(lRaw.slice(0, -1));
    const a = parts.length === 4 ? parseAlpha(parts[3] ?? "") : 1;
    if (
      !Number.isFinite(h) ||
      !Number.isFinite(s) ||
      !Number.isFinite(l) ||
      s < 0 ||
      s > 100 ||
      l < 0 ||
      l > 100 ||
      a === undefined
    ) {
      return undefined;
    }
    const [r, g, b] = hslToRgb(h, s / 100, l / 100);
    return { r, g, b, a };
  }

  return undefined;
}

function relativeLuminance({ r, g, b }: RgbaColor): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function formatRgba({ r, g, b, a }: RgbaColor): string {
  return a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
}

/**
 * Normalizes a foreground color so neutral dark ink (common in Yuque/Feishu exports) inherits the
 * active theme ink, and very dark chromatic colors gain a legible dark-mode lift via `light-dark()`.
 */
function formatForegroundColor(color: RgbaColor): string | undefined {
  if (color.a <= 0.05) return undefined;
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  const chroma = max - min;
  if (chroma <= 20 && max <= 64) return undefined;

  const light = formatRgba(color);
  const lum = relativeLuminance(color);
  if (lum < 0.16) {
    // Lift dark chromatic colors toward white for dark-mode readability while preserving hue.
    const lift = 0.45;
    const dark: RgbaColor = {
      r: clamp(Math.round(color.r + (255 - color.r) * lift), 0, 255),
      g: clamp(Math.round(color.g + (255 - color.g) * lift), 0, 255),
      b: clamp(Math.round(color.b + (255 - color.b) * lift), 0, 255),
      a: color.a,
    };
    return `light-dark(${light}, ${formatRgba(dark)})`;
  }
  return light;
}

/**
 * Normalizes a background highlight so default white paper is omitted and pastel fills adapt to
 * dark surfaces via `light-dark()`.
 */
function formatBackgroundColor(color: RgbaColor): string | undefined {
  if (color.a <= 0.05) return undefined;
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  const chroma = max - min;
  if (chroma <= 15 && min >= 245) return undefined;

  const light = formatRgba(color);
  const lum = relativeLuminance(color);
  if (lum > 0.55) {
    return `light-dark(${light}, rgba(${color.r}, ${color.g}, ${color.b}, 0.28))`;
  }
  if (color.a >= 0.7) {
    return `light-dark(${light}, rgba(${color.r}, ${color.g}, ${color.b}, 0.38))`;
  }
  return light;
}

interface ParsedSafeTag {
  kind: "open" | "close" | "void";
  sourceTag: string;
  renderTag: string;
  style?: string;
  hasBackground?: boolean;
  /** True when a valid `<font>`/`<span>` had all styles omitted (e.g. neutral black ink). */
  unwrap?: boolean;
}

const ATTR_RE = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

function parseAttributes(raw: string): Map<string, string> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return new Map();
  const attrs = new Map<string, string>();
  let cursor = 0;
  for (const match of trimmed.matchAll(ATTR_RE)) {
    if (trimmed.slice(cursor, match.index).trim()) return undefined;
    cursor = match.index + match[0].length;
    const name = match[1]?.toLowerCase() ?? "";
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!name || attrs.has(name)) return undefined;
    attrs.set(name, value);
  }
  if (trimmed.slice(cursor).trim()) return undefined;
  return attrs;
}

function parseSafeStyle(
  styleAttr: string | undefined,
  legacyColorAttr: string | undefined,
): { style?: string; hasBackground: boolean } | undefined {
  if (styleAttr && DANGEROUS_STYLE_RE.test(styleAttr)) return undefined;
  if (legacyColorAttr && DANGEROUS_STYLE_RE.test(legacyColorAttr)) return undefined;

  let fgColor: RgbaColor | undefined;
  let bgColor: RgbaColor | undefined;
  let fontWeight: string | undefined;
  let fontStyle: string | undefined;
  let textDecoration: string | undefined;

  if (legacyColorAttr) {
    fgColor = parseCssColor(legacyColorAttr);
  }

  if (styleAttr) {
    for (const part of styleAttr.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(":");
      if (colon <= 0) continue;
      const prop = trimmed.slice(0, colon).trim().toLowerCase();
      const val = trimmed
        .slice(colon + 1)
        .replace(/\s*!important\s*$/i, "")
        .trim();
      if (!val) continue;
      if (prop === "color") {
        const parsed = parseCssColor(val);
        if (parsed) fgColor = parsed;
      } else if (prop === "background-color" || prop === "background") {
        const parsed = parseCssColor(val);
        if (parsed) bgColor = parsed;
      } else if (prop === "font-weight" && FONT_WEIGHT_RE.test(val.toLowerCase())) {
        fontWeight = val.toLowerCase();
      } else if (prop === "font-style" && FONT_STYLE_RE.test(val.toLowerCase())) {
        fontStyle = val.toLowerCase();
      } else if (prop === "text-decoration" && TEXT_DECORATION_RE.test(val.toLowerCase())) {
        textDecoration = val.toLowerCase();
      }
    }
  }

  const declarations: string[] = [];
  const fg = fgColor ? formatForegroundColor(fgColor) : undefined;
  if (fg) declarations.push(`color:${fg}`);
  const bg = bgColor ? formatBackgroundColor(bgColor) : undefined;
  if (bg) declarations.push(`background-color:${bg}`);
  if (fontWeight) declarations.push(`font-weight:${fontWeight}`);
  if (fontStyle) declarations.push(`font-style:${fontStyle}`);
  if (textDecoration) declarations.push(`text-decoration:${textDecoration}`);

  return {
    ...(declarations.length > 0 ? { style: declarations.join(";") } : {}),
    hasBackground: Boolean(bg),
  };
}

function parseSafeTag(rawTag: string): ParsedSafeTag | undefined {
  const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9]*)\s*>$/.exec(rawTag);
  if (closeMatch?.[1]) {
    const tag = closeMatch[1].toLowerCase();
    if (SIMPLE_TAGS.has(tag)) {
      return { kind: "close", sourceTag: tag, renderTag: tag };
    }
    if (STYLED_TAGS.has(tag)) {
      return { kind: "close", sourceTag: tag, renderTag: "span" };
    }
    return undefined;
  }

  const openMatch = /^<([a-zA-Z][a-zA-Z0-9]*)(\s[^<>]*?)?\s*(\/?)>$/.exec(rawTag);
  if (!openMatch?.[1]) return undefined;
  const tag = openMatch[1].toLowerCase();
  const rawAttrs = openMatch[2] ?? "";
  const selfClosing = openMatch[3] === "/";

  if (tag === "br") {
    if (rawAttrs.trim()) return undefined;
    return { kind: "void", sourceTag: "br", renderTag: "br" };
  }
  if (selfClosing) return undefined;

  if (SIMPLE_TAGS.has(tag)) {
    if (rawAttrs.trim()) return undefined;
    return { kind: "open", sourceTag: tag, renderTag: tag };
  }

  if (STYLED_TAGS.has(tag)) {
    const attrs = parseAttributes(rawAttrs);
    if (!attrs || attrs.size === 0) return undefined;
    for (const attrName of attrs.keys()) {
      if (tag === "font" && (attrName === "color" || attrName === "style")) continue;
      if (tag === "span" && attrName === "style") continue;
      return undefined;
    }
    const parsedStyle = parseSafeStyle(attrs.get("style"), attrs.get("color"));
    if (!parsedStyle) return undefined;
    return {
      kind: "open",
      sourceTag: tag,
      renderTag: "span",
      ...(parsedStyle.style ? { style: parsedStyle.style } : { unwrap: true }),
      hasBackground: parsedStyle.hasBackground,
    };
  }

  return undefined;
}

const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*?)?\s*\/?>/g;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pushText(state: StateCore, out: Token[], content: string) {
  if (!content) return;
  const token = new state.Token("text", "", 0);
  token.content = content;
  out.push(token);
}

interface OpenFrame {
  sourceTag: string;
  renderTag: string;
  unwrap: boolean;
}

interface InlineEntry {
  token: Token;
  beforeOpenTag?: boolean;
  afterCloseTag?: boolean;
}

interface BoldDelimiter {
  entryIndex: number;
  offset: number;
  depth: number;
  touchedOpenTag: boolean;
  touchedCloseTag: boolean;
  canOpen: boolean;
  canClose: boolean;
}

function nextVisibleChar(
  entries: readonly InlineEntry[],
  entryIndex: number,
  afterOffset: number,
): string | undefined {
  const current = entries[entryIndex]?.token;
  if (current && current.type === "text" && afterOffset < current.content.length) {
    return current.content[afterOffset];
  }
  for (let i = entryIndex + 1; i < entries.length; i++) {
    const tok = entries[i]?.token;
    if (!tok) continue;
    if ((tok.type === "text" || tok.type === "code_inline") && tok.content.length > 0) {
      return tok.content[0];
    }
    if (tok.type === "softbreak" || tok.type === "hardbreak" || tok.type === "safe_html_br") {
      return "\n";
    }
    if (tok.type === "image") return "x";
  }
  return undefined;
}

function prevVisibleChar(
  entries: readonly InlineEntry[],
  entryIndex: number,
  beforeOffset: number,
): string | undefined {
  const current = entries[entryIndex]?.token;
  if (current && current.type === "text" && beforeOffset > 0) {
    return current.content[beforeOffset - 1];
  }
  for (let i = entryIndex - 1; i >= 0; i--) {
    const tok = entries[i]?.token;
    if (!tok) continue;
    if ((tok.type === "text" || tok.type === "code_inline") && tok.content.length > 0) {
      return tok.content[tok.content.length - 1];
    }
    if (tok.type === "softbreak" || tok.type === "hardbreak" || tok.type === "safe_html_br") {
      return "\n";
    }
    if (tok.type === "image") return "x";
  }
  return undefined;
}

function hasVisibleContentBetween(
  entries: readonly InlineEntry[],
  open: BoldDelimiter,
  close: BoldDelimiter,
): boolean {
  if (open.entryIndex === close.entryIndex) {
    const content = entries[open.entryIndex]?.token.content ?? "";
    return content.slice(open.offset + 2, close.offset).trim().length > 0;
  }
  const first = entries[open.entryIndex]?.token.content ?? "";
  if (first.slice(open.offset + 2).trim().length > 0) return true;
  for (let i = open.entryIndex + 1; i < close.entryIndex; i++) {
    const tok = entries[i]?.token;
    if (!tok) continue;
    if ((tok.type === "text" || tok.type === "code_inline") && tok.content.trim().length > 0) {
      return true;
    }
    if (tok.type === "image") return true;
  }
  const last = entries[close.entryIndex]?.token.content ?? "";
  return last.slice(0, close.offset).trim().length > 0;
}

function minDepthBetween(
  entryDepths: readonly number[],
  openEntryIndex: number,
  closeEntryIndex: number,
): number {
  let min = entryDepths[openEntryIndex] ?? 0;
  for (let i = openEntryIndex + 1; i <= closeEntryIndex; i++) {
    const d = entryDepths[i] ?? 0;
    if (d < min) min = d;
  }
  return min;
}

/**
 * Recovers CommonMark `**...**` bold markers that failed to parse only because an adjacent
 * whitelisted HTML tag (`<` / `>`) acted as ASCII punctuation during inline emphasis scanning.
 */
function recoverTagBlockedBold(state: StateCore, rawEntries: readonly InlineEntry[]): Token[] {
  // When two `**<tag>...</tag>**` spans appear in the same line (e.g.
  // `通过**<u>A</u>**与**<font>B</font>**。`), CommonMark mis-pairs the closing `**` of the first
  // span with the opening `**` of the second span into `<strong>与</strong>`. Detect that exact
  // pattern (only when surrounded by outer `**` delimiters) and restore those `**` markers first.
  const entries: InlineEntry[] = [...rawEntries];
  const hasOuterOpen = entries.some(
    (e) => e.beforeOpenTag && e.token.type === "text" && e.token.content.endsWith("**"),
  );
  const hasOuterClose = entries.some(
    (e) => e.afterCloseTag && e.token.type === "text" && e.token.content.startsWith("**"),
  );
  if (hasOuterOpen && hasOuterClose) {
    for (let i = 0; i < entries.length; i++) {
      const openEntry = entries[i]!;
      if (
        openEntry.token.type !== "strong_open" ||
        openEntry.token.markup !== "**" ||
        !openEntry.afterCloseTag
      ) {
        continue;
      }
      let nested = 0;
      let closeIdx = -1;
      for (let j = i + 1; j < entries.length; j++) {
        const tok = entries[j]!.token;
        if (tok.type === "strong_open") nested++;
        else if (tok.type === "strong_close") {
          if (nested === 0) {
            closeIdx = j;
            break;
          }
          nested--;
        }
      }
      if (closeIdx < 0) continue;
      const closeEntry = entries[closeIdx]!;
      if (closeEntry.token.markup !== "**" || !closeEntry.beforeOpenTag) continue;

      const openStars = new state.Token("text", "", 0);
      openStars.content = "**";
      entries[i] = { token: openStars, afterCloseTag: true };

      const closeStars = new state.Token("text", "", 0);
      closeStars.content = "**";
      entries[closeIdx] = { token: closeStars, beforeOpenTag: true };
    }
  }

  const entryDepths: number[] = [];
  const delimiters: BoldDelimiter[] = [];
  let depth = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const tok = entry.token;
    if (tok.nesting === -1) depth = Math.max(0, depth - 1);
    entryDepths.push(depth);

    if (tok.type === "text" && tok.content.includes("**")) {
      const content = tok.content;
      for (const run of content.matchAll(/\*+/g)) {
        if (run[0].length !== 2) continue;
        const offset = run.index;
        const nextCh = nextVisibleChar(entries, i, offset + 2);
        const prevCh = prevVisibleChar(entries, i, offset);
        const touchedOpenTag = Boolean(entry.beforeOpenTag && offset + 2 === content.length);
        const touchedCloseTag = Boolean(entry.afterCloseTag && offset === 0);
        delimiters.push({
          entryIndex: i,
          offset,
          depth,
          touchedOpenTag,
          touchedCloseTag,
          canOpen: nextCh !== undefined && !/\s/.test(nextCh),
          canClose: prevCh !== undefined && !/\s/.test(prevCh),
        });
      }
    }

    if (tok.nesting === 1) depth++;
  }

  if (delimiters.length < 2) return entries.map((e) => e.token);

  const openerStack: BoldDelimiter[] = [];
  const replacementsByEntry = new Map<number, Array<{ offset: number; kind: "open" | "close" }>>();

  for (const delim of delimiters) {
    let matchedIdx = -1;
    if (delim.canClose) {
      for (let s = openerStack.length - 1; s >= 0; s--) {
        const opener = openerStack[s]!;
        if (opener.depth !== delim.depth) continue;
        if (!opener.touchedOpenTag && !delim.touchedCloseTag) continue;
        if (minDepthBetween(entryDepths, opener.entryIndex, delim.entryIndex) < opener.depth) {
          continue;
        }
        if (!hasVisibleContentBetween(entries, opener, delim)) continue;
        matchedIdx = s;
        break;
      }
    }

    if (matchedIdx >= 0) {
      const opener = openerStack[matchedIdx]!;
      openerStack.length = matchedIdx;
      const openList = replacementsByEntry.get(opener.entryIndex) ?? [];
      openList.push({ offset: opener.offset, kind: "open" });
      replacementsByEntry.set(opener.entryIndex, openList);
      const closeList = replacementsByEntry.get(delim.entryIndex) ?? [];
      closeList.push({ offset: delim.offset, kind: "close" });
      replacementsByEntry.set(delim.entryIndex, closeList);
    } else if (delim.canOpen) {
      openerStack.push(delim);
    }
  }

  if (replacementsByEntry.size === 0) return entries.map((e) => e.token);

  const out: Token[] = [];
  for (let i = 0; i < entries.length; i++) {
    const tok = entries[i]!.token;
    const reps = replacementsByEntry.get(i);
    if (!reps || tok.type !== "text") {
      out.push(tok);
      continue;
    }
    reps.sort((a, b) => a.offset - b.offset);
    let cursor = 0;
    for (const rep of reps) {
      pushText(state, out, tok.content.slice(cursor, rep.offset));
      cursor = rep.offset + 2;
      out.push(
        rep.kind === "open"
          ? new state.Token("strong_open", "strong", 1)
          : new state.Token("strong_close", "strong", -1),
      );
    }
    pushText(state, out, tok.content.slice(cursor));
  }
  return out;
}

/**
 * Markdown-it core rule that turns strictly whitelisted inline formatting tags (such as Yuque /
 * Feishu `<font style="color:...">`, `<span style="...">`, `<u>`, `<br>`, `<sub>`, `<sup>`,
 * `<mark>`) into sanitized HTML tokens while leaving all other HTML escaped as plain text.
 */
export function applySafeInlineHtml(state: StateCore): void {
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    if (!block.children.some((child) => child.type === "text" && child.content.includes("<"))) {
      continue;
    }

    const entries: InlineEntry[] = [];
    const stack: OpenFrame[] = [];
    let transformedSafeTag = false;
    let pendingAfterCloseTag = false;

    const pushEntryText = (content: string, beforeOpenTag = false) => {
      if (!content) return;
      const token = new state.Token("text", "", 0);
      token.content = content;
      const entry: InlineEntry = { token };
      if (beforeOpenTag) entry.beforeOpenTag = true;
      if (pendingAfterCloseTag) {
        entry.afterCloseTag = true;
        pendingAfterCloseTag = false;
      }
      entries.push(entry);
    };

    const markPrecedingBeforeOpenTag = () => {
      for (let i = entries.length - 1; i >= 0; i--) {
        const prev = entries[i]!;
        if (prev.token.type === "text" || prev.token.type === "strong_close") {
          prev.beforeOpenTag = true;
          return;
        }
        if (prev.token.type === "safe_html_open") continue;
        return;
      }
    };

    for (const child of block.children) {
      if (child.type !== "text" || !child.content.includes("<")) {
        const entry: InlineEntry = { token: child };
        if (pendingAfterCloseTag && child.type === "strong_open") {
          entry.afterCloseTag = true;
        }
        pendingAfterCloseTag = false;
        entries.push(entry);
        continue;
      }

      let cursor = 0;
      HTML_TAG_RE.lastIndex = 0;
      for (const match of child.content.matchAll(HTML_TAG_RE)) {
        const raw = match[0];
        const parsed = parseSafeTag(raw);
        if (!parsed) continue;

        const before = child.content.slice(cursor, match.index);
        cursor = match.index + raw.length;

        if (parsed.kind === "void") {
          pushEntryText(before);
          pendingAfterCloseTag = false;
          entries.push({ token: new state.Token("safe_html_br", "br", 0) });
          transformedSafeTag = true;
          continue;
        }

        if (parsed.kind === "open") {
          if (before) {
            pushEntryText(before, true);
          } else {
            markPrecedingBeforeOpenTag();
          }
          pendingAfterCloseTag = false;
          transformedSafeTag = true;
          stack.push({
            sourceTag: parsed.sourceTag,
            renderTag: parsed.renderTag,
            unwrap: Boolean(parsed.unwrap),
          });
          if (!parsed.unwrap) {
            const open = new state.Token("safe_html_open", parsed.renderTag, 1);
            if (parsed.renderTag === "span") {
              open.attrSet("class", parsed.hasBackground ? "md-fmt md-fmt--bg" : "md-fmt");
              if (parsed.style) open.attrSet("style", parsed.style);
            }
            entries.push({ token: open });
          }
          continue;
        }

        pushEntryText(before);

        // Closing tag: match the nearest open frame of the same source tag and auto-close any
        // inner tags in between; ignore unmatched closing tags of whitelisted formatting elements.
        let matchIndex = -1;
        for (let idx = stack.length - 1; idx >= 0; idx--) {
          if (stack[idx]?.sourceTag === parsed.sourceTag) {
            matchIndex = idx;
            break;
          }
        }
        if (matchIndex >= 0) {
          transformedSafeTag = true;
          for (let idx = stack.length - 1; idx >= matchIndex; idx--) {
            const frame = stack.pop();
            if (frame && !frame.unwrap) {
              entries.push({ token: new state.Token("safe_html_close", frame.renderTag, -1) });
            }
          }
          pendingAfterCloseTag = true;
        } else {
          pushEntryText(raw);
        }
      }

      pushEntryText(child.content.slice(cursor));
    }

    while (stack.length > 0) {
      const frame = stack.pop();
      if (frame && !frame.unwrap) {
        entries.push({ token: new state.Token("safe_html_close", frame.renderTag, -1) });
      }
    }

    const needsBoldRecovery =
      transformedSafeTag &&
      entries.some((entry) => entry.token.type === "text" && entry.token.content.includes("**"));
    block.children = needsBoldRecovery
      ? recoverTagBlockedBold(state, entries)
      : entries.map((entry) => entry.token);
  }
}

interface StyledCodeTagEvent {
  start: number;
  end: number;
  consumeStart: number;
  consumeEnd: number;
  parsed: ParsedSafeTag;
  pairIndex?: number;
  outerBold?: boolean;
  innerBold?: boolean;
}

function renderSafeStyledCodeHtml(
  raw: string,
  options?: { unwrapBold?: boolean },
): { html: string; plainText: string } | undefined {
  if (!raw.includes("<")) return undefined;

  const events: StyledCodeTagEvent[] = [];
  HTML_TAG_RE.lastIndex = 0;
  for (const match of raw.matchAll(HTML_TAG_RE)) {
    const rawTag = match[0];
    const parsed = parseSafeTag(rawTag);
    if (!parsed || !STYLED_TAGS.has(parsed.sourceTag)) continue;
    if (parsed.kind !== "open" && parsed.kind !== "close") continue;
    const start = match.index;
    const end = start + rawTag.length;
    events.push({ start, end, consumeStart: start, consumeEnd: end, parsed });
  }

  if (events.length < 2) return undefined;

  const openStack: number[] = [];
  let matchedPairs = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.parsed.kind === "open") {
      openStack.push(i);
      continue;
    }
    let matchStackIdx = -1;
    for (let s = openStack.length - 1; s >= 0; s--) {
      const openIdx = openStack[s]!;
      if (events[openIdx]?.parsed.sourceTag === ev.parsed.sourceTag) {
        matchStackIdx = s;
        break;
      }
    }
    if (matchStackIdx >= 0) {
      const openIdx = openStack[matchStackIdx]!;
      // Any unclosed opens above `matchStackIdx` remain unmatched and stay literal escaped text.
      openStack.length = matchStackIdx;
      events[openIdx]!.pairIndex = i;
      ev.pairIndex = openIdx;
      matchedPairs++;
    }
  }

  if (matchedPairs === 0) return undefined;

  const matched = events.filter((ev) => ev.pairIndex !== undefined);

  if (options?.unwrapBold) {
    const overlapsMatched = (start: number, end: number): boolean =>
      matched.some((ev) => start < ev.consumeEnd && end > ev.consumeStart);

    const hasInnerText = (from: number, to: number): boolean => {
      if (to <= from) return false;
      let cursor = from;
      for (const ev of matched) {
        if (ev.consumeEnd <= from) continue;
        if (ev.consumeStart >= to) break;
        if (ev.consumeStart > cursor && raw.slice(cursor, ev.consumeStart).trim().length > 0) {
          return true;
        }
        cursor = Math.max(cursor, ev.consumeEnd);
      }
      return cursor < to && raw.slice(cursor, to).trim().length > 0;
    };

    for (let i = 0; i < events.length; i++) {
      const open = events[i]!;
      if (open.parsed.kind !== "open" || open.pairIndex === undefined) continue;
      const close = events[open.pairIndex]!;

      const canOuterBold =
        open.start >= 2 &&
        raw.slice(open.start - 2, open.start) === "**" &&
        (open.start < 3 || (raw[open.start - 3] !== "*" && raw[open.start - 3] !== "\\")) &&
        raw.slice(close.end, close.end + 2) === "**" &&
        raw[close.end + 2] !== "*" &&
        !overlapsMatched(open.start - 2, open.start) &&
        !overlapsMatched(close.end, close.end + 2) &&
        hasInnerText(open.end, close.start);

      if (canOuterBold) {
        open.outerBold = true;
        close.outerBold = true;
        open.consumeStart = open.start - 2;
        close.consumeEnd = close.end + 2;
        continue;
      }

      const canInnerBold =
        raw.slice(open.end, open.end + 2) === "**" &&
        raw[open.end + 2] !== "*" &&
        close.start >= open.end + 4 &&
        raw.slice(close.start - 2, close.start) === "**" &&
        (close.start < 3 || (raw[close.start - 3] !== "*" && raw[close.start - 3] !== "\\")) &&
        !overlapsMatched(open.end, open.end + 2) &&
        !overlapsMatched(close.start - 2, close.start) &&
        hasInnerText(open.end + 2, close.start - 2);

      if (canInnerBold) {
        open.innerBold = true;
        close.innerBold = true;
        open.consumeEnd = open.end + 2;
        close.consumeStart = close.start - 2;
      }
    }
  }

  matched.sort((a, b) => a.consumeStart - b.consumeStart);

  let html = "";
  let plainText = "";
  let cursor = 0;

  for (const ev of matched) {
    if (ev.consumeStart > cursor) {
      const seg = raw.slice(cursor, ev.consumeStart);
      html += escapeHtml(seg);
      plainText += seg;
    }
    if (ev.parsed.kind === "open") {
      if (ev.outerBold) html += "<strong>";
      if (!ev.parsed.unwrap) {
        const cls = ev.parsed.hasBackground ? "md-fmt md-fmt--bg" : "md-fmt";
        const styleAttr = ev.parsed.style ? ` style="${escapeHtml(ev.parsed.style)}"` : "";
        html += `<span class="${cls}"${styleAttr}>`;
      }
      if (ev.innerBold) html += "<strong>";
    } else {
      const pairedOpen = ev.pairIndex !== undefined ? events[ev.pairIndex] : undefined;
      if (ev.innerBold) html += "</strong>";
      if (pairedOpen && !pairedOpen.parsed.unwrap) html += "</span>";
      if (ev.outerBold) html += "</strong>";
    }
    cursor = ev.consumeEnd;
  }

  if (cursor < raw.length) {
    const tail = raw.slice(cursor);
    html += escapeHtml(tail);
    plainText += tail;
  }

  return { html, plainText };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getSafeCodeHtml(token: Token): string | undefined {
  const meta: unknown = token.meta;
  if (isRecord(meta) && typeof meta.safeHtml === "string") {
    return meta.safeHtml;
  }
  return undefined;
}

/**
 * Markdown-it core rule that renders paired whitelisted `<font>` / `<span>` style tags (and bold
 * wrappers directly around them) inside inline code spans (`code_inline`) and 4-space indented code
 * blocks (`code_block`), while leaving fenced code blocks (`fence`) and all other HTML literal.
 */
export function applySafeCodeHtml(state: StateCore): void {
  for (const block of state.tokens) {
    if (block.type === "code_block") {
      const rendered = renderSafeStyledCodeHtml(block.content, { unwrapBold: true });
      if (rendered) {
        const prevMeta = isRecord(block.meta) ? block.meta : {};
        block.meta = { ...prevMeta, safeHtml: rendered.html };
      }
      continue;
    }
    if (block.type !== "inline" || !block.children) continue;
    for (const child of block.children) {
      if (child.type !== "code_inline") continue;
      const rendered = renderSafeStyledCodeHtml(child.content, { unwrapBold: true });
      if (!rendered) continue;
      child.content = rendered.plainText;
      if (rendered.html !== escapeHtml(rendered.plainText)) {
        const prevMeta = isRecord(child.meta) ? child.meta : {};
        child.meta = { ...prevMeta, safeHtml: rendered.html };
      }
    }
  }
}

/**
 * Installs `code_inline` and `code_block` renderer hooks that emit sanitized HTML stored by
 * `applySafeCodeHtml` while preserving token attributes (such as `data-line` and `class="hl"`).
 */
export function installSafeCodeRenderers(md: MarkdownIt): void {
  const defaultCodeInline = md.renderer.rules.code_inline;
  md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (!token) return "";
    const safeHtml = getSafeCodeHtml(token);
    if (safeHtml !== undefined) {
      return `<code${self.renderAttrs(token)}>${safeHtml}</code>`;
    }
    return defaultCodeInline
      ? defaultCodeInline(tokens, idx, options, env, self)
      : `<code${self.renderAttrs(token)}>${escapeHtml(token.content)}</code>`;
  };

  const defaultCodeBlock = md.renderer.rules.code_block;
  md.renderer.rules.code_block = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (!token) return "";
    const safeHtml = getSafeCodeHtml(token);
    if (safeHtml !== undefined) {
      return `<pre${self.renderAttrs(token)}><code>${safeHtml}</code></pre>\n`;
    }
    return defaultCodeBlock
      ? defaultCodeBlock(tokens, idx, options, env, self)
      : `<pre${self.renderAttrs(token)}><code>${escapeHtml(token.content)}</code></pre>\n`;
  };
}

/**
 * Renders paired whitelisted `<font>` / `<span>` style tags in a code-context line (such as a
 * backtick span or 4-space indented code block line in source excerpts) while escaping all other
 * HTML and preserving Markdown syntax literally.
 */
export function renderSafeCodeHtmlText(text: string): string {
  return renderSafeStyledCodeHtml(text, { unwrapBold: false })?.html ?? escapeHtml(text);
}

/**
 * Strips known inline HTML tags from a Markdown `#` heading so document titles stay clean plain
 * text while preserving non-HTML angle-bracket expressions such as `<T>` or `<project-root>`.
 */
export function stripInlineHtmlForTitle(raw: string): string {
  const cleaned = raw.replace(HTML_TAG_RE, (tag) => {
    const nameMatch = /^<\/?([a-zA-Z][a-zA-Z0-9]*)/.exec(tag);
    const name = nameMatch?.[1]?.toLowerCase() ?? "";
    if (!TITLE_STRIP_TAGS.has(name)) return tag;
    return name === "br" ? " " : "";
  });
  return cleaned.replace(/\s+/g, " ").trim();
}

const BACKTICK_SPAN_RE = /(`+)([\s\S]*?)\1/g;

function renderSafeHtmlSegment(segment: string, stack: OpenFrame[]): string {
  let result = "";
  let cursor = 0;
  HTML_TAG_RE.lastIndex = 0;

  for (const match of segment.matchAll(HTML_TAG_RE)) {
    const raw = match[0];
    const parsed = parseSafeTag(raw);
    if (!parsed) continue;

    result += escapeHtml(segment.slice(cursor, match.index));
    cursor = match.index + raw.length;

    if (parsed.kind === "void") {
      result += "<br>";
      continue;
    }

    if (parsed.kind === "open") {
      stack.push({
        sourceTag: parsed.sourceTag,
        renderTag: parsed.renderTag,
        unwrap: Boolean(parsed.unwrap),
      });
      if (!parsed.unwrap) {
        if (parsed.renderTag === "span") {
          const cls = parsed.hasBackground ? "md-fmt md-fmt--bg" : "md-fmt";
          const styleAttr = parsed.style ? ` style="${escapeHtml(parsed.style)}"` : "";
          result += `<span class="${cls}"${styleAttr}>`;
        } else {
          result += `<${parsed.renderTag}>`;
        }
      }
      continue;
    }

    let matchIndex = -1;
    for (let idx = stack.length - 1; idx >= 0; idx--) {
      if (stack[idx]?.sourceTag === parsed.sourceTag) {
        matchIndex = idx;
        break;
      }
    }
    if (matchIndex >= 0) {
      for (let idx = stack.length - 1; idx >= matchIndex; idx--) {
        const frame = stack.pop();
        if (frame && !frame.unwrap) {
          result += `</${frame.renderTag}>`;
        }
      }
    } else {
      result += escapeHtml(raw);
    }
  }

  result += escapeHtml(segment.slice(cursor));
  return result;
}

/**
 * Renders a single source excerpt line with safe whitelisted inline HTML formatting while escaping
 * everything else and keeping inline backtick code spans untouched.
 */
export function renderSafeInlineHtmlText(text: string): string {
  if (!text.includes("<")) return escapeHtml(text);

  const stack: OpenFrame[] = [];
  let result = "";
  let cursor = 0;
  BACKTICK_SPAN_RE.lastIndex = 0;

  for (const match of text.matchAll(BACKTICK_SPAN_RE)) {
    result += renderSafeHtmlSegment(text.slice(cursor, match.index), stack);
    const ticks = match[1] ?? "";
    const inner = match[2] ?? "";
    result += escapeHtml(ticks) + renderSafeCodeHtmlText(inner) + escapeHtml(ticks);
    cursor = match.index + match[0].length;
  }
  result += renderSafeHtmlSegment(text.slice(cursor), stack);

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame && !frame.unwrap) {
      result += `</${frame.renderTag}>`;
    }
  }

  return result;
}
