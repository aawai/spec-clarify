import { extname } from "node:path";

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
export function contentDisposition(disposition: "inline" | "attachment", filename: string): string {
  const cleaned = filename.replace(/[\r\n]/g, "");
  const ascii = cleaned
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
