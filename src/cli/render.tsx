import { renderToString } from "ink";
import type { ReactNode } from "react";

// Strip CSI (\x1b[...m) and OSC (\x1b]...BEL/ST) ANSI escape sequences.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

export function shouldUseColor(stream: { isTTY?: boolean } = process.stdout): boolean {
  const noColor = process.env.NO_COLOR;
  if (noColor !== undefined && noColor !== "") return false;
  const forceColor = process.env.FORCE_COLOR;
  if (forceColor !== undefined) return forceColor !== "0" && forceColor.toLowerCase() !== "false";
  if (process.env.TERM === "dumb") return false;
  return Boolean(stream.isTTY);
}

export function resolveColumns(stream?: { columns?: number }): number {
  const raw = stream?.columns ?? 88;
  return Math.min(Math.max(raw, 60), 100);
}

export interface RenderStaticOptions {
  columns?: number;
  color?: boolean;
}

export function renderToPlainOrAnsi(element: ReactNode, options: RenderStaticOptions = {}): string {
  const columns = options.columns ?? 88;
  const raw = renderToString(element, { columns });
  const text = options.color === false ? stripAnsi(raw) : raw;
  return `${text.trimEnd()}\n`;
}

export function printView(element: ReactNode, stream: NodeJS.WriteStream = process.stdout): void {
  const output = renderToPlainOrAnsi(element, {
    columns: resolveColumns(stream),
    color: shouldUseColor(stream),
  });
  stream.write(output);
}
