export const COLORS = {
  accent: undefined as string | undefined,
  success: "green",
  warning: "yellow",
  error: "red",
  muted: "gray",
} as const;

export const SYMBOLS = {
  ok: "✓",
  fail: "✕",
  warn: "!",
  info: "·",
  dotOn: "●",
  dotOff: "○",
  arrow: "→",
  pointer: "›",
  barFilled: "█",
  barEmpty: "─",
} as const;

const FRACTION_BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"] as const;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

export function isColorDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return true;
  if (env.FORCE_COLOR === "0") return true;
  return false;
}

/**
 * Renders a sub-character progress bar using 1/8 fractional block glyphs (`▏▎▍▌▋▊▉█`)
 * and a hairline track (`─`), falling back to ASCII `=` / `-` when requested.
 */
export function renderProgressBar(
  done: number,
  total: number,
  width = 16,
  asciiOnly = false,
): string {
  const safeWidth = Math.max(1, Math.floor(width));
  if (total <= 0) return (asciiOnly ? "-" : SYMBOLS.barEmpty).repeat(safeWidth);
  const ratio = Math.max(0, Math.min(1, done / total));
  if (asciiOnly) {
    const filled = Math.round(ratio * safeWidth);
    return "=".repeat(filled) + "-".repeat(safeWidth - filled);
  }
  const eighths = Math.round(ratio * safeWidth * 8);
  const full = Math.floor(eighths / 8);
  const rem = eighths % 8;
  const partial = rem > 0 ? FRACTION_BLOCKS[rem]! : "";
  const empty = Math.max(0, safeWidth - full - (partial ? 1 : 0));
  return `${SYMBOLS.barFilled.repeat(full)}${partial}${SYMBOLS.barEmpty.repeat(empty)}`;
}

/**
 * Emits a safe OSC 8 terminal hyperlink when TTY output and colors are enabled.
 * Strips control characters to prevent terminal escape injection.
 */
export function terminalLink(label: string, url: string, enabled?: boolean): string {
  const safeLabel = label.replace(CONTROL_CHARS_RE, "");
  const safeUrl = url.replace(CONTROL_CHARS_RE, "");
  const active = enabled ?? (Boolean(process.stdout.isTTY) && !isColorDisabled());
  if (!active || !safeUrl) return safeLabel;
  return `\u001b]8;;${safeUrl}\u0007${safeLabel}\u001b]8;;\u0007`;
}
