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
