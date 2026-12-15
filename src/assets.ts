import { extname, posix } from "node:path";

export type AssetKind = "image" | "browser" | "download";

export interface AssetType {
  mime: string;
  kind: AssetKind;
  /** Whether the browser can safely display this file inline (`Content-Disposition: inline`). */
  inline: boolean;
  /** Whether inline rendering must carry a sandbox CSP to block active content (e.g. SVG). */
  sandbox?: boolean;
}

const IMAGE_TYPES: Record<string, AssetType> = {
  ".png": { mime: "image/png", kind: "image", inline: true },
  ".jpg": { mime: "image/jpeg", kind: "image", inline: true },
  ".jpeg": { mime: "image/jpeg", kind: "image", inline: true },
  ".gif": { mime: "image/gif", kind: "image", inline: true },
  ".webp": { mime: "image/webp", kind: "image", inline: true },
  ".avif": { mime: "image/avif", kind: "image", inline: true },
  ".bmp": { mime: "image/bmp", kind: "image", inline: true },
  ".ico": { mime: "image/x-icon", kind: "image", inline: true },
  ".svg": { mime: "image/svg+xml", kind: "image", inline: true, sandbox: true },
};

const BROWSER_TYPES: Record<string, AssetType> = {
  ".pdf": { mime: "application/pdf", kind: "browser", inline: true },
  ".txt": { mime: "text/plain; charset=utf-8", kind: "browser", inline: true },
  ".log": { mime: "text/plain; charset=utf-8", kind: "browser", inline: true },
  ".json": { mime: "application/json; charset=utf-8", kind: "browser", inline: true },
  ".mp4": { mime: "video/mp4", kind: "browser", inline: true },
  ".webm": { mime: "video/webm", kind: "browser", inline: true },
  ".mp3": { mime: "audio/mpeg", kind: "browser", inline: true },
  ".wav": { mime: "audio/wav", kind: "browser", inline: true },
  ".ogg": { mime: "audio/ogg", kind: "browser", inline: true },
};

const DOWNLOAD_MIMES: Record<string, string> = {
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".csv": "text/csv; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".7z": "application/x-7z-compressed",
};

const AUTO_DISCOVER_LINK_EXTRA_EXTS = new Set([
  ".pdf",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
  ".ogg",
  ".rar",
  ".xmind",
  ".drawio",
]);

const EXTERNAL_OR_ABSOLUTE_URL = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/|#|\/)/;

/**
 * Normalizes a local Markdown/code asset reference:
 * - converts Windows backslashes (`\` and percent-encoded `%5C`) to `/`
 * - rejects external URLs, scheme-prefixed paths (including Windows drive letters), and root-absolute paths
 * - strips `#fragment` (preserved separately) and `?query`
 */
export function parseLocalAssetRef(raw: string): { path: string; fragment?: string } | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const slashNormalized = trimmed.replace(/\\|%5c/gi, "/");
  if (EXTERNAL_OR_ABSOLUTE_URL.test(slashNormalized)) return undefined;
  const hashIndex = slashNormalized.indexOf("#");
  const withoutHash = hashIndex < 0 ? slashNormalized : slashNormalized.slice(0, hashIndex);
  const fragment = hashIndex < 0 ? undefined : slashNormalized.slice(hashIndex + 1) || undefined;
  const queryIndex = withoutHash.indexOf("?");
  const path = (queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex)).trim();
  if (!path) return undefined;
  return { path, fragment };
}

/**
 * Returns whether a file extension is safe to auto-discover as a runtime fallback when explicitly
 * referenced from a loaded Markdown document (excludes source code, config JSONs, `.md`, `.html`, etc.).
 */
export function isAutoDiscoverableAsset(filePath: string, refKind: "image" | "link"): boolean {
  const ext = extname(filePath).toLowerCase();
  if (refKind === "image") return ext in IMAGE_TYPES;
  return ext in IMAGE_TYPES || ext in DOWNLOAD_MIMES || AUTO_DISCOVER_LINK_EXTRA_EXTS.has(ext);
}

/**
 * Suggests minimal `assets` glob patterns covering the given project-relative asset paths.
 * Keeps root-level files explicit rather than emitting an overly broad root wildcard.
 */
export function suggestAssetGlobs(assetPaths: readonly string[]): string[] {
  const dirs = new Set<string>();
  const rootFiles = new Set<string>();
  for (const assetPath of assetPaths) {
    const normalized = posix.normalize(assetPath);
    const dir = posix.dirname(normalized);
    if (dir === "." || !dir) {
      rootFiles.add(normalized);
    } else {
      dirs.add(dir);
    }
  }
  const sortedDirs = [...dirs].sort();
  const topDirs = sortedDirs.filter(
    (dir) => !sortedDirs.some((parent) => parent !== dir && dir.startsWith(`${parent}/`)),
  );
  return [...topDirs.map((dir) => `${dir}/**/*`), ...[...rootFiles].sort()];
}

/** Classifies a project asset by extension for safe inline viewing vs. download. */
export function classifyAsset(filePath: string): AssetType {
  const ext = extname(filePath).toLowerCase();
  const image = IMAGE_TYPES[ext];
  if (image) return image;
  const browser = BROWSER_TYPES[ext];
  if (browser) return browser;
  return {
    mime: DOWNLOAD_MIMES[ext] ?? "application/octet-stream",
    kind: "download",
    inline: false,
  };
}

export function assetHref(
  path: string,
  options?: { download?: boolean; fragment?: string },
): string {
  const params = new URLSearchParams({ path });
  if (options?.download) params.set("download", "1");
  const frag = options?.fragment ? `#${options.fragment}` : "";
  return `/docs/asset?${params}${frag}`;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Formats an RFC 6266 / RFC 5987 `Content-Disposition` header with a safe ASCII fallback so
 * non-ASCII filenames (e.g. Chinese) never fail Node/Fetch header validation.
 */
export function contentDisposition(
  disposition: "inline" | "attachment",
  filename: string,
  asciiFallback?: string,
): string {
  const cleaned = filename.replace(/[\r\n]/g, "");
  const fallbackSource = (asciiFallback ?? cleaned).replace(/[\r\n]/g, "");
  const ascii = fallbackSource
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\]/g, "_")
    .trim();
  const fallback = ascii || "file";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(cleaned)}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function assetTypeLabel(filePath: string, kind: AssetKind): string {
  if (kind === "image") return "图片";
  const ext = extname(filePath).slice(1).toUpperCase();
  return ext || "文件";
}

export interface ImageDimensions {
  width: number;
  height: number;
}

const MAX_IMAGE_DIMENSION = 65535;

function validDimensions(width: number, height: number): ImageDimensions | undefined {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION
  ) {
    return undefined;
  }
  return { width, height };
}

function readUInt16BE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! << 8) | buf[offset + 1]!;
}

function readUInt16LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readUInt24LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16);
}

function readUInt32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset]! << 24) |
      (buf[offset + 1]! << 16) |
      (buf[offset + 2]! << 8) |
      buf[offset + 3]!) >>>
    0
  );
}

function readUInt32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function readInt32LE(buf: Uint8Array, offset: number): number {
  return (
    buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16) | (buf[offset + 3]! << 24)
  );
}

function matchAscii(buf: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > buf.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function readExifSwapDimensions(buf: Uint8Array, start: number, end: number): boolean {
  if (start + 14 > end || !matchAscii(buf, start, "Exif\0\0")) return false;
  const tiff = start + 6;
  const littleEndian = matchAscii(buf, tiff, "II");
  const bigEndian = matchAscii(buf, tiff, "MM");
  if (!littleEndian && !bigEndian) return false;
  const u16 = (pos: number) => (littleEndian ? readUInt16LE(buf, pos) : readUInt16BE(buf, pos));
  const u32 = (pos: number) => (littleEndian ? readUInt32LE(buf, pos) : readUInt32BE(buf, pos));
  if (u16(tiff + 2) !== 0x002a) return false;
  const ifdOffset = u32(tiff + 4);
  const ifd = tiff + ifdOffset;
  if (ifd + 2 > end) return false;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) break;
    if (u16(entry) === 0x0112) {
      const orientation = u16(entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

function readJpegDimensions(buf: Uint8Array): ImageDimensions | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let offset = 2;
  let swapDims = false;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset++]!;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > buf.length) break;
    const segLen = readUInt16BE(buf, offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
    if (marker === 0xe1) {
      swapDims = readExifSwapDimensions(buf, offset + 2, offset + segLen) || swapDims;
    } else if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (offset + 7 > buf.length) break;
      const height = readUInt16BE(buf, offset + 3);
      const width = readUInt16BE(buf, offset + 5);
      return swapDims ? validDimensions(height, width) : validDimensions(width, height);
    }
    offset += segLen;
  }
  return undefined;
}

function readWebpDimensions(buf: Uint8Array): ImageDimensions | undefined {
  if (buf.length < 25 || !matchAscii(buf, 0, "RIFF") || !matchAscii(buf, 8, "WEBP")) {
    return undefined;
  }
  const chunk = String.fromCharCode(buf[12]!, buf[13]!, buf[14]!, buf[15]!);
  if (chunk === "VP8 ") {
    if (buf.length < 30 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      return undefined;
    }
    const width = readUInt16LE(buf, 26) & 0x3fff;
    const height = readUInt16LE(buf, 28) & 0x3fff;
    return validDimensions(width, height);
  }
  if (chunk === "VP8L") {
    if (buf.length < 25 || buf[20] !== 0x2f) return undefined;
    const packed = readUInt32LE(buf, 21);
    const width = (packed & 0x3fff) + 1;
    const height = ((packed >> 14) & 0x3fff) + 1;
    return validDimensions(width, height);
  }
  if (chunk === "VP8X") {
    if (buf.length < 30) return undefined;
    const width = readUInt24LE(buf, 24) + 1;
    const height = readUInt24LE(buf, 27) + 1;
    return validDimensions(width, height);
  }
  return undefined;
}

function parseSvgLength(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(px)?\s*$/i.exec(raw);
  if (!match?.[1]) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function readSvgDimensions(buf: Uint8Array): ImageDimensions | undefined {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, 8192));
  const svgTag = /<svg\b([^>]*)>/i.exec(head)?.[1];
  if (!svgTag) return undefined;
  const widthAttr = /\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgTag);
  const heightAttr = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgTag);
  const width = parseSvgLength(widthAttr?.[1] ?? widthAttr?.[2]);
  const height = parseSvgLength(heightAttr?.[1] ?? heightAttr?.[2]);
  if (width !== undefined && height !== undefined) {
    return validDimensions(width, height);
  }
  const viewBoxMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgTag);
  const viewBoxRaw = (viewBoxMatch?.[1] ?? viewBoxMatch?.[2] ?? "").trim();
  if (!viewBoxRaw) return undefined;
  const parts = viewBoxRaw.split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return validDimensions(parts[2]!, parts[3]!);
}

/**
 * Parses intrinsic pixel/user-unit dimensions from image bytes (or SVG header) without external
 * dependencies; returns `undefined` for unsupported or malformed payloads.
 */
export function readImageDimensions(data: Uint8Array, mime: string): ImageDimensions | undefined {
  const normalizedMime = mime.trim().toLowerCase().split(";")[0] ?? "";
  if (normalizedMime === "image/png") {
    if (
      data.length < 24 ||
      data[0] !== 0x89 ||
      !matchAscii(data, 1, "PNG\r\n") ||
      data[6] !== 0x1a ||
      data[7] !== 0x0a ||
      !matchAscii(data, 12, "IHDR")
    ) {
      return undefined;
    }
    return validDimensions(readUInt32BE(data, 16), readUInt32BE(data, 20));
  }
  if (normalizedMime === "image/gif") {
    if (data.length < 10 || (!matchAscii(data, 0, "GIF87a") && !matchAscii(data, 0, "GIF89a"))) {
      return undefined;
    }
    return validDimensions(readUInt16LE(data, 6), readUInt16LE(data, 8));
  }
  if (normalizedMime === "image/jpeg") {
    return readJpegDimensions(data);
  }
  if (normalizedMime === "image/webp") {
    return readWebpDimensions(data);
  }
  if (normalizedMime === "image/bmp") {
    if (data.length < 26 || !matchAscii(data, 0, "BM")) return undefined;
    const dibSize = readUInt32LE(data, 14);
    if (dibSize >= 40 && data.length >= 26) {
      return validDimensions(readInt32LE(data, 18), Math.abs(readInt32LE(data, 22)));
    }
    if (dibSize === 12 && data.length >= 22) {
      return validDimensions(readUInt16LE(data, 18), readUInt16LE(data, 20));
    }
    return undefined;
  }
  if (normalizedMime === "image/svg+xml") {
    return readSvgDimensions(data);
  }
  return undefined;
}
