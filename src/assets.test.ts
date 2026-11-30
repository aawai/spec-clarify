import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assetHref,
  assetTypeLabel,
  classifyAsset,
  contentDisposition,
  formatFileSize,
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
