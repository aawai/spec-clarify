import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assetHref,
  assetTypeLabel,
  classifyAsset,
  contentDisposition,
  formatFileSize,
  isAutoDiscoverableAsset,
  parseLocalAssetRef,
  readImageDimensions,
  suggestAssetGlobs,
} from "./assets.js";

test("classifies images, browser-openable documents, sandboxed SVG, and forced downloads", () => {
  assert.deepEqual(classifyAsset("needs/image 1.png"), {
    mime: "image/png",
    kind: "image",
    inline: true,
  });
  assert.deepEqual(classifyAsset("diagrams/flow.SVG"), {
    mime: "image/svg+xml",
    kind: "image",
    inline: true,
    sandbox: true,
  });
  assert.deepEqual(classifyAsset("specs/月度汇总报表.pdf"), {
    mime: "application/pdf",
    kind: "browser",
    inline: true,
  });
  assert.deepEqual(classifyAsset("notes/sample.txt"), {
    mime: "text/plain; charset=utf-8",
    kind: "browser",
    inline: true,
  });
  // HTML and Office files must never be served inline on the authenticated origin.
  assert.deepEqual(classifyAsset("pages/demo.html"), {
    mime: "application/octet-stream",
    kind: "download",
    inline: false,
  });
  assert.deepEqual(classifyAsset("sheets/data.xlsx"), {
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "download",
    inline: false,
  });
});

test("builds RFC 5987 Content-Disposition headers safe for non-ASCII and spaced filenames", () => {
  const header = contentDisposition("inline", "月度汇总报表.pdf");
  assert.match(header, /^inline; filename="[^"]+"; filename\*=UTF-8''/);
  // Must stay strictly within ASCII/Latin-1 for Node HTTP header validation.
  assert.ok(/^[\x20-\x7E]+$/.test(header));
  assert.ok(header.includes(encodeURIComponent("月度汇总报表.pdf")));

  const spaced = contentDisposition("attachment", 'image "1".png');
  assert.equal(
    spaced,
    "attachment; filename=\"image _1_.png\"; filename*=UTF-8''image%20%221%22.png",
  );

  const customFallback = contentDisposition(
    "attachment",
    "销售提成制度-澄清纪要-20261215-1140.html",
    "clarifications-20261215-1140.html",
  );
  assert.equal(
    customFallback,
    `attachment; filename="clarifications-20261215-1140.html"; filename*=UTF-8''${encodeURIComponent("销售提成制度-澄清纪要-20261215-1140.html")}`,
  );
});

test("formats asset URLs, sizes and type labels", () => {
  assert.equal(
    assetHref("specs/reports/image 1.png"),
    "/docs/asset?path=specs%2Freports%2Fimage+1.png",
  );
  assert.equal(
    assetHref("needs/report.pdf", { download: true, fragment: "page=3" }),
    "/docs/asset?path=needs%2Freport.pdf&download=1#page=3",
  );
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(245 * 1024), "245 KB");
  assert.equal(formatFileSize(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(assetTypeLabel("a/b.png", "image"), "图片");
  assert.equal(assetTypeLabel("a/b.pdf", "browser"), "PDF");
  assert.equal(assetTypeLabel("a/b.xlsx", "download"), "XLSX");
});

test("parseLocalAssetRef normalizes Windows backslashes, strips query strings, and rejects external/absolute URLs", () => {
  assert.deepEqual(parseLocalAssetRef("图片和附件\\001.png"), {
    path: "图片和附件/001.png",
    fragment: undefined,
  });
  assert.deepEqual(parseLocalAssetRef("%E5%9B%BE%E7%89%87%5Cimage%201.png?v=2#p=1"), {
    path: "%E5%9B%BE%E7%89%87/image%201.png",
    fragment: "p=1",
  });
  assert.deepEqual(parseLocalAssetRef("specs/reports/月度汇总报表.pdf?dl=1#page=3"), {
    path: "specs/reports/月度汇总报表.pdf",
    fragment: "page=3",
  });
  assert.deepEqual(parseLocalAssetRef("@/specs/reports/image 1.png?x=1"), {
    path: "@/specs/reports/image 1.png",
    fragment: undefined,
  });
  assert.deepEqual(parseLocalAssetRef("specs/a.png#"), {
    path: "specs/a.png",
    fragment: undefined,
  });

  // External, scheme-prefixed, root-absolute, and empty references are rejected.
  for (const rejected of [
    "",
    "   ",
    "https://example.com/a.png",
    "http://example.com/a.png",
    "data:image/png;base64,AAA",
    "//cdn.example.com/a.png",
    "/etc/passwd",
    "\\etc\\passwd",
    "\\\\server\\share\\a.png",
    "C:\\Users\\a.png",
    "%5Csecret.png",
    "#section",
    "?v=1",
  ]) {
    assert.equal(parseLocalAssetRef(rejected), undefined, `expected ${rejected} to be rejected`);
  }
});

test("isAutoDiscoverableAsset allows images and safe attachments while rejecting code, docs, and configs", () => {
  assert.equal(isAutoDiscoverableAsset("图片和附件/001.png", "image"), true);
  assert.equal(isAutoDiscoverableAsset("diagrams/flow.SVG", "image"), true);
  assert.equal(isAutoDiscoverableAsset("docs/spec.pdf", "image"), false);

  assert.equal(isAutoDiscoverableAsset("图片和附件/001.png", "link"), true);
  assert.equal(isAutoDiscoverableAsset("图片和附件/原型.pdf", "link"), true);
  assert.equal(isAutoDiscoverableAsset("图片和附件/模板.xlsx", "link"), true);
  assert.equal(isAutoDiscoverableAsset("图片和附件/导图.xmind", "link"), true);
  assert.equal(isAutoDiscoverableAsset("media/demo.mp4", "link"), true);

  for (const denied of [
    "README.md",
    "package.json",
    "src/app.ts",
    "pages/demo.html",
    ".env",
    "notes.txt",
    "app.log",
  ]) {
    assert.equal(isAutoDiscoverableAsset(denied, "link"), false, `expected ${denied} denied`);
  }
});

test("suggestAssetGlobs deduplicates nested directories and keeps root files explicit", () => {
  assert.deepEqual(
    suggestAssetGlobs([
      "docs/小包客户预报及余额监控/图片和附件/001.png",
      "docs/小包客户预报及余额监控/图片和附件/sub/002.png",
      "docs/小包客户预报及余额监控/图片和附件/模板.xlsx",
    ]),
    ["docs/小包客户预报及余额监控/图片和附件/**/*"],
  );
  assert.deepEqual(suggestAssetGlobs(["docs/a.png", "docs/sub/b.png", "root-diagram.png"]), [
    "docs/**/*",
    "root-diagram.png",
  ]);
});

test("readImageDimensions parses PNG, GIF, JPEG (including EXIF rotation), WebP, BMP, and SVG safely", () => {
  // PNG: 320x180
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(320, 16);
  png.writeUInt32BE(180, 20);
  assert.deepEqual(readImageDimensions(png, "image/png"), { width: 320, height: 180 });

  // GIF89a: 640x480
  const gif = Buffer.alloc(10);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(640, 6);
  gif.writeUInt16LE(480, 8);
  assert.deepEqual(readImageDimensions(gif, "image/gif"), { width: 640, height: 480 });

  // JPEG without EXIF: 800x600
  const jpg = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x22, 0x00, 0x02,
    0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ]);
  assert.deepEqual(readImageDimensions(jpg, "image/jpeg"), { width: 800, height: 600 });

  // JPEG with EXIF Orientation 6 (90 deg CW -> swaps 800x600 to 600x800)
  const exifApp1 = Buffer.alloc(32);
  exifApp1.writeUInt16BE(0xffe1, 0);
  exifApp1.writeUInt16BE(30, 2); // seg length (includes 2-byte length field)
  exifApp1.write("Exif\0\0", 4, "ascii");
  exifApp1.write("II", 10, "ascii");
  exifApp1.writeUInt16LE(0x002a, 12);
  exifApp1.writeUInt32LE(8, 14); // IFD0 offset from TIFF start
  exifApp1.writeUInt16LE(1, 18); // 1 entry
  exifApp1.writeUInt16LE(0x0112, 20); // Orientation tag
  exifApp1.writeUInt16LE(3, 22); // SHORT
  exifApp1.writeUInt32LE(1, 24);
  exifApp1.writeUInt16LE(6, 28); // Orientation = 6
  const jpgRotated = Buffer.concat([jpg.subarray(0, 2), exifApp1, jpg.subarray(2)]);
  assert.deepEqual(readImageDimensions(jpgRotated, "image/jpeg"), { width: 600, height: 800 });

  // WebP VP8 (lossy): 256x144
  const webpVp8 = Buffer.alloc(30);
  webpVp8.write("RIFF", 0, "ascii");
  webpVp8.write("WEBP", 8, "ascii");
  webpVp8.write("VP8 ", 12, "ascii");
  webpVp8[23] = 0x9d;
  webpVp8[24] = 0x01;
  webpVp8[25] = 0x2a;
  webpVp8.writeUInt16LE(256, 26);
  webpVp8.writeUInt16LE(144, 28);
  assert.deepEqual(readImageDimensions(webpVp8, "image/webp"), { width: 256, height: 144 });

  // WebP VP8L (lossless): 128x64
  const webpVp8l = Buffer.alloc(25);
  webpVp8l.write("RIFF", 0, "ascii");
  webpVp8l.write("WEBP", 8, "ascii");
  webpVp8l.write("VP8L", 12, "ascii");
  webpVp8l[20] = 0x2f;
  webpVp8l.writeUInt32LE(((64 - 1) << 14) | (128 - 1), 21);
  assert.deepEqual(readImageDimensions(webpVp8l, "image/webp"), { width: 128, height: 64 });

  // WebP VP8X (extended): 1024x768
  const webpVp8x = Buffer.alloc(30);
  webpVp8x.write("RIFF", 0, "ascii");
  webpVp8x.write("WEBP", 8, "ascii");
  webpVp8x.write("VP8X", 12, "ascii");
  const wMinus1 = 1024 - 1;
  const hMinus1 = 768 - 1;
  webpVp8x[24] = wMinus1 & 0xff;
  webpVp8x[25] = (wMinus1 >> 8) & 0xff;
  webpVp8x[26] = (wMinus1 >> 16) & 0xff;
  webpVp8x[27] = hMinus1 & 0xff;
  webpVp8x[28] = (hMinus1 >> 8) & 0xff;
  webpVp8x[29] = (hMinus1 >> 16) & 0xff;
  assert.deepEqual(readImageDimensions(webpVp8x, "image/webp"), { width: 1024, height: 768 });

  // BMP: 100x50 (top-down negative height)
  const bmp = Buffer.alloc(26);
  bmp.write("BM", 0, "ascii");
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(100, 18);
  bmp.writeInt32LE(-50, 22);
  assert.deepEqual(readImageDimensions(bmp, "image/bmp"), { width: 100, height: 50 });

  // SVG: explicit px attributes and viewBox fallback
  assert.deepEqual(
    readImageDimensions(Buffer.from('<svg width="400px" height="200">'), "image/svg+xml"),
    { width: 400, height: 200 },
  );
  assert.deepEqual(
    readImageDimensions(Buffer.from('<svg viewBox="0 0 640 360">'), "image/svg+xml"),
    { width: 640, height: 360 },
  );
  assert.equal(
    readImageDimensions(Buffer.from('<svg width="100%" height="auto">'), "image/svg+xml"),
    undefined,
  );

  // Truncated / unknown payloads return undefined without throwing
  assert.equal(readImageDimensions(Buffer.from([0x89, 0x50]), "image/png"), undefined);
  assert.equal(readImageDimensions(Buffer.from("bad"), "image/jpeg"), undefined);
  assert.equal(readImageDimensions(png, "image/avif"), undefined);
});
