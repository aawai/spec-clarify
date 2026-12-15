import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import type { Hono } from "hono";
import { html, raw } from "hono/html";
import { z } from "zod";
import { assetHref, assetTypeLabel, contentDisposition, formatFileSize } from "../../assets.js";
import { itemState, STATUS_LABELS } from "../../clarification.js";
import { searchWorkspaceDocuments } from "../../project.js";
import { diffStats, renderDiffHtml } from "../../render/diff.js";
import { extractRefExcerptWindow, getOrBuildExcerptStructure } from "../../render/excerpt.js";
import { renderSafeCodeHtmlText, renderSafeInlineHtmlText } from "../../render/inline-html.js";
import {
  docHref,
  type DocHeading,
  type DocReviewItemMeta,
  type SourceLineRefMarker,
} from "../../render/markdown.js";
import { matchesIfNoneMatch, parseByteRange, type AppServices, type Env } from "../context.js";
import { alert, appliedChip, awaitingChip, emptyState, statusChip } from "../view.js";

export function registerDocsRoutes(app: Hono<Env>, services: AppServices): void {
  const {
    config,
    entries,
    getWorkspace,
    getExcerptCache,
    documentMd,
    reviewDocumentMd,
    documentLabel,
    page,
    message,
    docResolver,
    findRelatedReviewItems,
  } = services;

  const ExcerptQuery = z.object({
    path: z.string().trim().min(1, "缺少文档路径"),
    line: z.coerce.number().int("行号须为正整数").min(1, "行号须为正整数"),
    end: z.preprocess(
      (value) => (value === "" || value === undefined ? undefined : value),
      z.coerce.number().int("结束行号须为正整数").min(1, "结束行号须为正整数").optional(),
    ),
    rev: z.string().trim().min(1).optional(),
    context: z.preprocess(
      (value) => (value === "" || value === undefined ? undefined : value),
      z.coerce.number().int().min(0).max(5).optional(),
    ),
  });

  const escapePlainHtml = (value: string) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");

  app.get("/docs/excerpt", async (c) => {
    const parsed = ExcerptQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数无效" }, 422);
    }
    const { path: reqPath, line, end: rawEnd, rev: rawRev, context } = parsed.data;
    const requestedEnd = rawEnd ?? line;
    if (requestedEnd < line) {
      return c.json({ error: "结束行号不能小于起始行号" }, 422);
    }

    const workspace = await getWorkspace();
    let doc = workspace.documents.find((candidate) => candidate.path === reqPath);
    let revParam = rawRev;
    if (!doc) {
      const resolved = workspace.resolve(reqPath);
      if (resolved?.revision) {
        doc = workspace.documents.find(
          (candidate) => candidate.path === resolved.revision!.basePath,
        );
        revParam ??= resolved.revision.id;
      } else if (resolved) {
        doc = workspace.documents.find((candidate) => candidate.path === resolved.path);
      }
    }
    if (!doc) {
      return c.json({ error: "文档不存在" }, 404);
    }

    const effectiveRevId = revParam ?? doc.addedInRevision;
    const activeRevConfig = effectiveRevId
      ? config.revisions.find((rev) => rev.id === effectiveRevId)
      : undefined;
    if (effectiveRevId && !activeRevConfig) {
      return c.json({ error: `修订版本「${effectiveRevId}」不存在` }, 404);
    }

    const revs = doc.revisions ?? [];
    const activeRev = activeRevConfig
      ? revs.find((rev) => rev.id === activeRevConfig.id)
      : undefined;
    const activeRevIndex = activeRevConfig
      ? config.revisions.findIndex((rev) => rev.id === activeRevConfig.id)
      : -1;
    const inheritedRev =
      activeRevConfig && !activeRev
        ? revs
            .filter((rev) => {
              const idx = config.revisions.findIndex((cfg) => cfg.id === rev.id);
              return idx >= 0 && idx < activeRevIndex;
            })
            .at(-1)
        : undefined;
    const isRemovedInActiveRev = Boolean(
      activeRev?.removed || (!activeRev && inheritedRev?.removed),
    );
    const activeDocPath = activeRev?.path ?? inheritedRev?.path ?? doc.path;
    const title = documentLabel(workspace, doc.path);

    c.header("Cache-Control", "private, no-cache");
    if (isRemovedInActiveRev) {
      return c.json({
        path: doc.path,
        activePath: activeDocPath,
        title,
        rev: activeRevConfig?.id,
        revLabel: activeRevConfig?.label,
        start: line,
        end: requestedEnd,
        lineCount: 0,
        href: docHref(doc.path, undefined, undefined, activeRevConfig?.id),
        removed: true,
        lines: [],
      });
    }

    const displaySource = activeRev
      ? activeRev.source
      : inheritedRev
        ? inheritedRev.source
        : doc.source;
    const lineCount = displaySource.split("\n").length;
    if (line > lineCount) {
      return c.json({ error: "行号超出文档范围" }, 404);
    }
    const effectiveEnd = Math.min(requestedEnd, lineCount);
    const structure = getOrBuildExcerptStructure(
      activeDocPath,
      displaySource,
      getExcerptCache(workspace),
    );
    const extracted = extractRefExcerptWindow(displaySource, structure, {
      start: line,
      end: effectiveEnd,
      context: context ?? 2,
      maxLines: 16,
    });

    return c.json({
      path: doc.path,
      activePath: activeDocPath,
      title,
      rev: activeRevConfig?.id,
      revLabel: activeRevConfig?.label,
      start: line,
      end: effectiveEnd,
      lineCount,
      href: docHref(doc.path, line, effectiveEnd, activeRevConfig?.id),
      removed: false,
      ...(extracted.omitted ? { omitted: extracted.omitted } : {}),
      lines: extracted.lines.map((entry) => ({
        number: entry.number,
        hit: entry.hit,
        html: entry.code
          ? escapePlainHtml(entry.text)
          : entry.indentedCode
            ? renderSafeCodeHtmlText(entry.text)
            : renderSafeInlineHtmlText(entry.text),
      })),
    });
  });

  app.get("/docs", async (c) => {
    const workspace = await getWorkspace();
    const { documents, assets } = workspace;
    const rawQ = c.req.query("q")?.trim() ?? "";
    const rawRev = c.req.query("rev")?.trim() ?? "";
    const activeRevFilter = config.revisions.find((r) => r.id === rawRev)?.id;
    const activeRevIdx = activeRevFilter
      ? config.revisions.findIndex((r) => r.id === activeRevFilter)
      : -1;
    const highlightTerms = rawQ
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const highlightSearchLine = (line: string) => {
      const escaped = escapePlainHtml(line);
      if (highlightTerms.length === 0) return escaped;
      const pattern = new RegExp(
        `(${highlightTerms.map((t) => escapePlainHtml(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
        "gi",
      );
      return escaped.replace(pattern, "<mark>$1</mark>");
    };
    const matchesDocSearch = (title: string, path: string) => {
      if (!rawQ) return true;
      const hay = `${title}\n${path}`.toLowerCase();
      return highlightTerms.every((term) => hay.includes(term));
    };
    const fullTextSearch = rawQ
      ? searchWorkspaceDocuments(config, workspace, {
          q: rawQ,
          rev: activeRevFilter,
          limit: 40,
          includeReviews: !activeRevFilter,
        })
      : undefined;
    const matchesRevFilter = (doc: (typeof documents)[number]) => {
      if (!activeRevFilter) return true;
      if (doc.addedInRevision === activeRevFilter) return true;
      const revEntry = doc.revisions?.find((r) => r.id === activeRevFilter);
      return Boolean(revEntry && (revEntry.changed || revEntry.removed));
    };

    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const sourceDocs = documents.filter(
      (doc) =>
        !reviewPaths.has(doc.path) &&
        matchesDocSearch(doc.title, doc.path) &&
        matchesRevFilter(doc),
    );
    const reviewDocs = activeRevFilter
      ? []
      : documents.filter(
          (doc) => reviewPaths.has(doc.path) && matchesDocSearch(doc.title, doc.path),
        );
    const filteredAssets = activeRevFilter
      ? []
      : assets.filter((asset) => matchesDocSearch(basename(asset.path), asset.path));

    const renderDocRow = (doc: (typeof documents)[number]) => {
      const targetRev = activeRevFilter ?? doc.addedInRevision;
      const href = targetRev
        ? docHref(doc.path, undefined, undefined, targetRev)
        : docHref(doc.path);
      return html`<a class="doc-row" href="${href}">
        <svg
          class="doc-tile__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
        <div class="doc-row__main">
          <span class="doc-tile__title">${doc.title}</span>
          <span class="doc-tile__path mono">${doc.path}</span>
        </div>
        ${
          doc.revisions?.length
            ? html`<span class="doc-row__revs">
                ${doc.revisions.map((rev) =>
                  rev.removed
                    ? html`<span class="rev-chip rev-chip--removed">${rev.label} · 已移除</span>`
                    : doc.addedInRevision === rev.id
                      ? html`<span class="rev-chip rev-chip--changed"
                          >${rev.label} 新增 · +${rev.stats.added}</span
                        >`
                      : rev.changed
                        ? html`<span class="rev-chip rev-chip--changed"
                            >${rev.label} · +${rev.stats.added} / -${rev.stats.removed}</span
                          >`
                        : html`<span class="rev-chip">${rev.label} · 无变更</span>`,
                )}
              </span>`
            : ""
        }
        <span class="doc-row__chevron" aria-hidden="true">›</span>
      </a>`;
    };
    const imageAssets = filteredAssets.filter((asset) => asset.kind === "image");
    const fileAssets = filteredAssets.filter((asset) => asset.kind !== "image");
    const hasDocsFilter = Boolean(rawQ || activeRevFilter);
    const docsFilterHref = (revId?: string) => {
      const params = new URLSearchParams();
      if (revId) params.set("rev", revId);
      if (rawQ) params.set("q", rawQ);
      const s = params.toString();
      return s ? `/docs?${s}` : "/docs";
    };
    const hasAnyResult =
      sourceDocs.length > 0 ||
      reviewDocs.length > 0 ||
      filteredAssets.length > 0 ||
      Boolean(fullTextSearch && fullTextSearch.totalMatches > 0);
    return c.html(
      page(
        c,
        "项目文档",
        "docs",
        html`<div class="page-sheet">
          <div class="sheet-head sheet-head--row">
            <h1>项目文档</h1>
            <ui-button>
              <a data-size="sm" href="/export.md">导出 Markdown</a>
            </ui-button>
          </div>
          <div class="docs-filter-bar">
            <form
              method="get"
              action="/docs"
              class="docs-search-form"
              role="search"
              data-active-query="${rawQ ? "1" : "0"}"
            >
              ${activeRevFilter ? html`<input type="hidden" name="rev" value="${activeRevFilter}" />` : ""}
              <ui-field>
                <ui-field-label class="sr-only">搜索文档</ui-field-label>
                <ui-input-group data-autosubmit-clear>
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <ui-input>
                    <input
                      type="search"
                      name="q"
                      value="${rawQ}"
                      placeholder="搜索文档标题、路径、正文或资源名"
                      data-shortcut-target="search"
                    />
                  </ui-input>
                  <kbd class="filter-bar__kbd" aria-hidden="true">/</kbd>
                  <ui-input-clear>
                    <button type="button" aria-label="清空文档搜索">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        aria-hidden="true"
                      >
                        <path d="M18 6 6 18M6 6l12 12" />
                      </svg>
                    </button>
                  </ui-input-clear>
                </ui-input-group>
              </ui-field>
              <ui-button>
                <button type="submit">搜索</button>
              </ui-button>
              ${
                hasDocsFilter
                  ? html`<ui-button>
                      <a data-variant="ghost" href="/docs">清除筛选</a>
                    </ui-button>`
                  : ""
              }
            </form>
            ${
              config.revisions.length > 0
                ? html`<nav class="rev-switcher docs-rev-filter" aria-label="按修订版筛选变更文档">
                    <a
                      class="rev-switcher__link"
                      href="${docsFilterHref(undefined)}"
                      ${!activeRevFilter ? html`aria-current="true"` : ""}
                      >全部文档</a
                    >
                    ${config.revisions.map((revCfg) => {
                      const isCur = activeRevFilter === revCfg.id;
                      return html`<a
                        class="rev-switcher__link"
                        href="${docsFilterHref(revCfg.id)}"
                        ${isCur ? html`aria-current="true"` : ""}
                        >${revCfg.label} 变更</a
                      >`;
                    })}
                  </nav>`
                : ""
            }
          </div>
          ${
            !hasAnyResult
              ? emptyState(
                  activeRevIdx >= 0
                    ? `修订版「${config.revisions[activeRevIdx]?.label}」下无匹配变更文档`
                    : "无匹配文档或资源",
                  hasDocsFilter ? { href: "/docs", label: "清除筛选" } : undefined,
                )
              : sourceDocs.length > 0 && reviewDocs.length > 0
                ? html`<section class="docs-section">
                      <h2 class="section-title">源文档（${sourceDocs.length}）</h2>
                      <div class="doc-list">${sourceDocs.map(renderDocRow)}</div>
                    </section>
                    <section class="docs-section">
                      <h2 class="section-title">审核文档（${reviewDocs.length}）</h2>
                      <div class="doc-list">${reviewDocs.map(renderDocRow)}</div>
                    </section>`
                : sourceDocs.length > 0 || reviewDocs.length > 0
                  ? html`<div class="doc-list">
                      ${[...sourceDocs, ...reviewDocs].map(renderDocRow)}
                    </div>`
                  : ""
          }
          ${
            fullTextSearch && fullTextSearch.totalMatches > 0
              ? html`<section class="docs-section docs-fulltext">
                  <div class="section-head">
                    <h2 class="section-title">
                      正文全文命中（${fullTextSearch.totalMatches}${fullTextSearch.truncated ? "+" : ""}
                      处 · ${fullTextSearch.documents.length} 份文档）
                    </h2>
                    ${
                      fullTextSearch.truncated
                        ? html`<span class="muted docs-fulltext__note"
                            >仅展示前 ${fullTextSearch.totalMatches} 处，可增加关键词缩小范围</span
                          >`
                        : ""
                    }
                  </div>
                  <div class="doc-search-results">
                    ${fullTextSearch.documents.map(
                      (hit) =>
                        html`<div class="doc-search-group">
                          <div class="doc-search-group__head">
                            <a
                              class="doc-search-group__title"
                              href="${docHref(hit.path, undefined, undefined, hit.revId)}"
                              >${hit.title}</a
                            >
                            <span class="doc-search-group__path mono muted">${hit.sourcePath}</span>
                            ${hit.isReview ? html`<span class="doc-kind-tag">审核文档</span>` : ""}
                          </div>
                          <ol class="doc-search-hits">
                            ${hit.matches.map(
                              (m) =>
                                html`<li>
                                  <a
                                    class="doc-search-hit"
                                    href="${docHref(hit.path, m.line, undefined, hit.revId)}"
                                  >
                                    <span class="doc-search-hit__num mono">${m.line}</span>
                                    <span class="doc-search-hit__text"
                                      >${raw(highlightSearchLine(m.text))}</span
                                    >
                                  </a>
                                </li>`,
                            )}
                          </ol>
                        </div>`,
                    )}
                  </div>
                </section>`
              : ""
          }
          ${
            filteredAssets.length > 0
              ? html`<section class="docs-section">
                  <h2 class="section-title">文件资源（${filteredAssets.length}）</h2>
                  ${
                    imageAssets.length > 0
                      ? html`<div class="doc-grid asset-grid--images">
                          ${imageAssets.map((asset) => {
                            const name = basename(asset.path);
                            const openHref = assetHref(asset.path);
                            const downloadHref = assetHref(asset.path, { download: true });
                            return html`<div class="asset-tile asset-tile--image">
                              <a
                                class="asset-tile__preview"
                                href="${openHref}"
                                target="_blank"
                                rel="noopener noreferrer"
                                title="查看大图"
                                data-image-viewer
                                data-image-title="${name}"
                              >
                                <img
                                  class="asset-tile__thumb"
                                  src="${openHref}"
                                  alt="${name}"
                                  loading="lazy"
                                />
                              </a>
                              <span class="doc-tile__title">${name}</span>
                              <span class="doc-tile__path mono">${asset.path}</span>
                              <div class="asset-tile__meta">
                                <span class="muted"
                                  >${assetTypeLabel(asset.path, asset.kind)} ·
                                  ${formatFileSize(asset.size)}</span
                                >
                              </div>
                              <div class="asset-tile__actions">
                                <ui-button>
                                  <a
                                    data-size="sm"
                                    href="${openHref}"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="在新标签页打开"
                                    >打开</a
                                  >
                                </ui-button>
                                <ui-button>
                                  <a data-variant="ghost" data-size="sm" href="${downloadHref}"
                                    >下载</a
                                  >
                                </ui-button>
                              </div>
                            </div>`;
                          })}
                        </div>`
                      : ""
                  }
                  ${
                    fileAssets.length > 0
                      ? html`<div class="doc-list">
                          ${fileAssets.map((asset) => {
                            const name = basename(asset.path);
                            const ext =
                              extname(asset.path).replace(/^\./, "").toUpperCase() || "FILE";
                            const openHref = assetHref(asset.path);
                            const downloadHref = assetHref(asset.path, { download: true });
                            return html`<div class="doc-row asset-row">
                              <div class="asset-tile__badge-box" aria-hidden="true">${ext}</div>
                              <div class="doc-row__main">
                                <span class="doc-tile__title">${name}</span>
                                <span class="doc-tile__path mono"
                                  >${asset.path} · ${assetTypeLabel(asset.path, asset.kind)} ·
                                  ${formatFileSize(asset.size)}</span
                                >
                              </div>
                              <div class="asset-tile__actions">
                                ${
                                  asset.inline
                                    ? html`<ui-button>
                                          <a
                                            data-size="sm"
                                            href="${openHref}"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            >打开</a
                                          >
                                        </ui-button>
                                        <ui-button>
                                          <a
                                            data-variant="ghost"
                                            data-size="sm"
                                            href="${downloadHref}"
                                            >下载</a
                                          >
                                        </ui-button>`
                                    : html`<ui-button>
                                        <a data-size="sm" href="${downloadHref}">下载</a>
                                      </ui-button>`
                                }
                              </div>
                            </div>`;
                          })}
                        </div>`
                      : ""
                  }
                </section>`
              : ""
          }
        </div>`,
        { pageKind: "docs" },
      ),
    );
  });

  app.get("/docs/asset", async (c) => {
    const workspace = await getWorkspace();
    const reqPath = c.req.query("path") ?? "";
    const asset = workspace.assets.find((candidate) => candidate.path === reqPath);
    if (!asset) {
      return message(c, 404, "资源不存在", "项目未配置该资源路径", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const abs = resolve(config.root, asset.path);
    let realRoot: string;
    let realAbs: string;
    try {
      [realRoot, realAbs] = await Promise.all([realpath(config.root), realpath(abs)]);
    } catch {
      return message(c, 404, "资源不存在", "无法读取该资源文件", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const rel = relative(realRoot, realAbs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      return message(c, 404, "资源不存在", "项目未配置该资源路径", {
        href: "/docs",
        label: "返回文档列表",
      });
    }
    const fileStat = await stat(realAbs);
    const etag = `W/"${fileStat.size}-${Math.trunc(fileStat.mtimeMs)}"`;
    const forceDownload = c.req.query("download") === "1";
    const ifNoneMatch = c.req.header("if-none-match");
    if (!forceDownload && ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return c.body(null, 304, {
        ETag: etag,
        "Cache-Control": "private, no-cache",
      });
    }
    const inline = asset.inline && !forceDownload;
    const csp =
      !inline || asset.sandbox
        ? "sandbox"
        : "default-src 'self'; script-src 'none'; form-action 'none'; frame-ancestors 'none'";
    const baseHeaders: Record<string, string> = {
      "Content-Type": asset.mime,
      "Content-Disposition": contentDisposition(
        inline ? "inline" : "attachment",
        basename(asset.path),
      ),
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": csp,
    };

    const rangeHeader = !forceDownload ? c.req.header("range") : undefined;
    if (rangeHeader) {
      const parsedRange = parseByteRange(rangeHeader, fileStat.size);
      if (!parsedRange.ok) {
        return c.body(null, 416, {
          ...baseHeaders,
          "Content-Range": `bytes */${fileStat.size}`,
        });
      }
      const { start, end } = parsedRange;
      const chunkLength = end - start + 1;
      const stream = Readable.toWeb(
        createReadStream(realAbs, { start, end }),
      ) as ReadableStream<Uint8Array>;
      return new Response(stream, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${fileStat.size}`,
          "Content-Length": String(chunkLength),
        },
      });
    }

    if (fileStat.size === 0) {
      return c.body(new Uint8Array(0), 200, {
        ...baseHeaders,
        "Content-Length": "0",
      });
    }
    const stream = Readable.toWeb(createReadStream(realAbs)) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(fileStat.size),
      },
    });
  });

  app.get("/docs/view", async (c) => {
    const [workspace, activity] = await Promise.all([getWorkspace(), entries.activity()]);
    const { documents, assets } = workspace;
    const reqPath = c.req.query("path") ?? "";
    let doc = documents.find((candidate) => candidate.path === reqPath);
    let revParam = c.req.query("rev");
    if (!doc && reqPath) {
      const resolved = workspace.resolve(reqPath);
      if (resolved?.revision) {
        doc = documents.find((candidate) => candidate.path === resolved.revision!.basePath);
        revParam ??= resolved.revision.id;
      }
    }
    if (!doc)
      return message(c, 404, "文档不存在", "项目未配置该文档路径", {
        href: "/docs",
        label: "返回文档列表",
      });
    const modeParam = c.req.query("mode");
    if (modeParam !== undefined && modeParam !== "rendered" && modeParam !== "diff") {
      return message(c, 404, "视图参数无效", "不支持的文档视图模式", {
        href: docHref(doc.path),
        label: "查看文档",
      });
    }
    const effectiveRevId = revParam ?? doc.addedInRevision;
    const activeRevConfig = effectiveRevId
      ? config.revisions.find((rev) => rev.id === effectiveRevId)
      : undefined;
    if (effectiveRevId && !activeRevConfig) {
      return message(c, 404, "修订版本不存在", `项目未配置修订版本「${effectiveRevId}」`, {
        href: docHref(doc.path),
        label: "查看基线版本",
      });
    }
    const mode = activeRevConfig && modeParam === "diff" ? "diff" : "rendered";
    const revs = doc.revisions ?? [];
    const activeRev = activeRevConfig
      ? revs.find((rev) => rev.id === activeRevConfig.id)
      : undefined;
    const isReviewDoc = config.reviews.some((review) => review.path === doc.path);
    const showRevSwitcher = !isReviewDoc && (revs.length > 0 || config.revisions.length > 0);

    const activeRevIndex = activeRevConfig
      ? config.revisions.findIndex((rev) => rev.id === activeRevConfig.id)
      : -1;
    const inheritedRev =
      activeRevConfig && !activeRev
        ? revs
            .filter((rev) => {
              const idx = config.revisions.findIndex((cfg) => cfg.id === rev.id);
              return idx >= 0 && idx < activeRevIndex;
            })
            .at(-1)
        : undefined;
    const isRemovedInActiveRev = Boolean(
      activeRev?.removed || (!activeRev && inheritedRev?.removed),
    );
    const activeDocPath = activeRev?.path ?? inheritedRev?.path ?? doc.path;
    const displaySource = isRemovedInActiveRev
      ? ""
      : activeRev
        ? activeRev.source
        : inheritedRev
          ? inheritedRev.source
          : doc.source;
    const lineCount = isRemovedInActiveRev ? 0 : displaySource.split("\n").length;

    const resolveVersion = (
      revId: string | undefined,
    ): { id: string; label: string; source: string | undefined; revQuery?: string } => {
      if (!revId || revId === "baseline") {
        return {
          id: "baseline",
          label: "基线",
          source: doc.addedInRevision ? undefined : doc.source,
          revQuery: undefined,
        };
      }
      const cfg = config.revisions.find((r) => r.id === revId);
      if (!cfg) {
        return {
          id: "baseline",
          label: "基线",
          source: doc.addedInRevision ? undefined : doc.source,
          revQuery: undefined,
        };
      }
      const idx = config.revisions.findIndex((r) => r.id === revId);
      const addedI = doc.addedInRevision
        ? config.revisions.findIndex((r) => r.id === doc.addedInRevision)
        : -1;
      if (addedI > idx) {
        return { id: cfg.id, label: cfg.label, source: undefined, revQuery: cfg.id };
      }
      const exact = revs.find((r) => r.id === revId);
      if (exact) {
        return {
          id: cfg.id,
          label: cfg.label,
          source: exact.removed ? undefined : exact.source,
          revQuery: cfg.id,
        };
      }
      const prior = revs
        .filter((r) => {
          const ri = config.revisions.findIndex((c2) => c2.id === r.id);
          return ri >= 0 && ri < idx;
        })
        .at(-1);
      if (prior) {
        return {
          id: cfg.id,
          label: cfg.label,
          source: prior.removed ? undefined : prior.source,
          revQuery: cfg.id,
        };
      }
      return { id: cfg.id, label: cfg.label, source: doc.source, revQuery: cfg.id };
    };

    const start = Number(c.req.query("line"));
    const end = Number(c.req.query("end") ?? start);
    const highlight =
      mode === "rendered" && !isRemovedInActiveRev && Number.isInteger(start) && start > 0
        ? { start, end: Number.isInteger(end) && end >= start ? end : start }
        : undefined;

    const baseParam = c.req.query("base")?.trim();
    if (
      baseParam !== undefined &&
      baseParam !== "" &&
      baseParam !== "baseline" &&
      !config.revisions.some((r) => r.id === baseParam)
    ) {
      return message(c, 404, "基准版本不存在", `项目未配置基准版本「${baseParam}」`, {
        href: docHref(doc.path),
        label: "查看文档",
      });
    }

    let diffHtml = "";
    let diffBaseLabel = "基线";
    let diffBaseId = "baseline";
    let diffTargetLabel = activeRevConfig?.label ?? "基线";
    let diffCalculatedStats = { changed: false, added: 0, removed: 0 };
    if (mode === "diff" && activeRevConfig) {
      const targetVer = resolveVersion(activeRevConfig.id);
      diffTargetLabel = targetVer.label;
      let baseVer: { id: string; label: string; source: string | undefined; revQuery?: string };
      if (baseParam) {
        baseVer = resolveVersion(baseParam);
      } else if (activeRev?.baseId) {
        baseVer = resolveVersion(activeRev.baseId);
      } else if (doc.addedInRevision === activeRevConfig.id) {
        baseVer = { id: "baseline", label: "基线", source: undefined, revQuery: undefined };
      } else if (inheritedRev) {
        baseVer = resolveVersion("baseline");
      } else {
        baseVer = resolveVersion("baseline");
      }
      diffBaseLabel = baseVer.label;
      diffBaseId = baseVer.id;
      diffCalculatedStats = diffStats(baseVer.source, targetVer.source);
      diffHtml = renderDiffHtml(baseVer.source, targetVer.source, {
        oldLineHref:
          baseVer.source !== undefined
            ? (line) => docHref(doc.path, line, undefined, baseVer.revQuery)
            : undefined,
        newLineHref:
          targetVer.source !== undefined
            ? (line) => docHref(doc.path, line, undefined, targetVer.revQuery)
            : undefined,
      });
    }

    const revTabHref = (revId: string | undefined, tabMode: "rendered" | "diff" = "rendered") => {
      const params = new URLSearchParams({ path: doc.path });
      if (revId) params.set("rev", revId);
      if (tabMode === "diff") params.set("mode", "diff");
      return `/docs/view?${params}`;
    };

    const addedIdx = doc.addedInRevision
      ? config.revisions.findIndex((rev) => rev.id === doc.addedInRevision)
      : -1;
    const reviewPaths = new Set(config.reviews.map((review) => review.path));
    const navSourceDocs = documents.filter((other) => !reviewPaths.has(other.path));
    const navReviewDocs = documents.filter((other) => reviewPaths.has(other.path));
    const renderDocNavLink = (other: (typeof documents)[number]) => {
      const hasChangedRev = Boolean(other.revisions?.some((rev) => rev.changed));
      return html`<a
        class="group-nav__link"
        href="${other.addedInRevision ? docHref(other.path, undefined, undefined, other.addedInRevision) : docHref(other.path)}"
        title="${other.path}"
        ${other.path === doc.path ? html`aria-current="true"` : ""}
        ><span class="group-nav__text">${documentLabel(workspace, other.path)}</span
        >${hasChangedRev ? html`<span class="rev-dot" aria-hidden="true"></span>` : ""}</a
      >`;
    };
    const renderAssetNavLink = (asset: (typeof assets)[number]) => {
      const name = basename(asset.path);
      const href = asset.inline ? assetHref(asset.path) : assetHref(asset.path, { download: true });
      return html`<a
        class="group-nav__link group-nav__link--asset"
        href="${href}"
        title="${asset.path}"
        ${asset.inline ? html`target="_blank" rel="noopener noreferrer"` : ""}
        ${asset.kind === "image" ? html`data-image-viewer data-image-title="${name}"` : ""}
        ><span class="group-nav__text">${name}</span
        ><span class="group-nav__badge">${asset.inline ? "打开" : "下载"}</span></a
      >`;
    };
    const docNavLinks = html`${
      navSourceDocs.length > 0 && navReviewDocs.length > 0
        ? html`<div class="group-nav__section">源文档</div>
            ${navSourceDocs.map(renderDocNavLink)}
            <div class="group-nav__section">审核文档</div>
            ${navReviewDocs.map(renderDocNavLink)}`
        : documents.map(renderDocNavLink)
    }${
      assets.length > 0
        ? html`<div class="group-nav__section">文件资源</div>
            ${assets.map(renderAssetNavLink)}`
        : ""
    }`;

    const docReviewItems = isReviewDoc
      ? workspace.review.items.filter((item) => item.group.source === doc.path)
      : [];
    const docReviewItemMetas: DocReviewItemMeta[] = docReviewItems.map((item) => {
      const state = itemState(item, activity.get(item.id));
      return {
        id: item.id,
        line: item.line,
        endLine: item.endLine,
        defaultDocument: item.defaultDocument ?? item.group.defaultDocument,
        status: state.status,
        statusLabel: STATUS_LABELS[state.status],
        awaitingReply: state.awaitingReply,
        applied: state.applied,
      };
    });
    const clarifiedCount = docReviewItemMetas.filter((item) => item.status === "clarified").length;
    const defaultDocumentForLine = (line: number): string | undefined => {
      const matched = docReviewItems.find((item) => line >= item.line && line <= item.endLine);
      return matched ? (matched.defaultDocument ?? matched.group.defaultDocument) : undefined;
    };

    const relatedItems =
      !isReviewDoc && mode === "rendered"
        ? findRelatedReviewItems(workspace, doc.path, activeDocPath, activity)
        : [];
    const sourceLineRefs = new Map<number, SourceLineRefMarker[]>();
    if (!isReviewDoc && mode === "rendered" && !isRemovedInActiveRev) {
      for (const { item, state, ranges } of relatedItems) {
        const marker: SourceLineRefMarker = {
          id: item.id,
          title: item.title,
          status: state.status,
        };
        for (const range of ranges) {
          // Only annotate lines matching the currently viewed revision (or baseline when on baseline).
          const rangeMatchesView = activeRevConfig
            ? range.revId === activeRevConfig.id
            : !range.revId;
          if (!rangeMatchesView) continue;
          const bucket = sourceLineRefs.get(range.start) ?? [];
          if (!bucket.some((m) => m.id === marker.id)) bucket.push(marker);
          sourceLineRefs.set(range.start, bucket);
        }
      }
    }

    const headings: DocHeading[] = [];
    const renderedDocHtml =
      mode === "rendered" && !isRemovedInActiveRev
        ? isReviewDoc
          ? reviewDocumentMd.render(displaySource, {
              highlight,
              headings,
              currentDocument: activeDocPath,
              assets,
              resolveAsset: workspace.resolveAsset,
              resolve: docResolver(workspace),
              defaultDocumentForLine,
              compactDocumentForLine: defaultDocumentForLine,
              reviewItems: docReviewItemMetas,
              knownItemIds: new Set(workspace.review.items.map((item) => item.id)),
            })
          : documentMd.render(displaySource, {
              highlight,
              headings,
              currentDocument: activeDocPath,
              assets,
              resolveAsset: workspace.resolveAsset,
              sourceLineRefs,
            })
        : "";
    const h1Count = headings.filter((heading) => heading.level === 1).length;
    const subHeadingCount = headings.filter((heading) => heading.level > 1).length;
    const tocHeadings =
      h1Count === 1 && subHeadingCount >= 2
        ? headings.filter((heading) => heading.level > 1)
        : headings;
    const showToc = mode === "rendered" && tocHeadings.length >= 2;
    const minTocLevel =
      tocHeadings.length > 0 ? Math.min(...tocHeadings.map((heading) => heading.level)) : 1;
    const tocListHtml = html`<ol class="doc-toc__list">
      ${tocHeadings.map((heading) => {
        const depth = Math.min(2, Math.max(0, heading.level - minTocLevel));
        return html`<li
          class="doc-toc__item doc-toc__item--l${heading.level} doc-toc__item--d${depth}"
        >
          <a class="doc-toc__link" href="#${heading.id}">${heading.text}</a>
        </li>`;
      })}
    </ol>`;

    return c.html(
      page(
        c,
        activeRevConfig ? `${doc.title}（${activeRevConfig.label}）` : doc.title,
        "docs",
        html`<div class="doc-shell">
          <aside class="doc-sidebar">
            <nav class="group-nav" aria-label="项目文档">${docNavLinks}</nav>
          </aside>
          <div class="doc-main">
            <div class="detail-strip doc-topbar">
              <div class="doc-topbar__inner">
                <div class="doc-topbar__left">
                  <div class="mobile-doc-drawer">
                    <ui-drawer side="left">
                      <ui-drawer-trigger>
                        <button type="button" data-size="sm" data-variant="ghost">文档列表</button>
                      </ui-drawer-trigger>
                      <ui-drawer-backdrop hidden></ui-drawer-backdrop>
                      <ui-drawer-content hidden>
                        <div class="drawer-head">
                          <ui-drawer-title>项目文档</ui-drawer-title>
                          <ui-drawer-close>
                            <button type="button" data-variant="ghost" data-size="sm">关闭</button>
                          </ui-drawer-close>
                        </div>
                        <nav class="drawer-scroll" aria-label="项目文档">${docNavLinks}</nav>
                      </ui-drawer-content>
                    </ui-drawer>
                  </div>
                  <nav class="breadcrumbs" aria-label="面包屑导航">
                    <span class="breadcrumbs__item"
                      ><a class="breadcrumbs__link" href="/docs">项目文档</a></span
                    >
                    <span class="breadcrumbs__separator" aria-hidden="true">/</span>
                    <span class="breadcrumbs__item">${documentLabel(workspace, doc.path)}</span>
                  </nav>
                  <span class="doc-kind-tag">${isReviewDoc ? "审核文档" : "源文档"}</span>
                  <span class="doc-topbar__path mono" title="${activeDocPath}"
                    >${activeDocPath}</span
                  >
                  <span class="doc-topbar__meta mono">${lineCount} 行</span>
                </div>
                <div class="doc-toolbar">
                  ${
                    isReviewDoc && docReviewItems.length > 0
                      ? (() => {
                          const docGroups = workspace.review.groups.filter(
                            (g) => g.source === doc.path,
                          );
                          const statHref =
                            docGroups.length === 1 && docGroups[0]
                              ? `/?group=${encodeURIComponent(docGroups[0].key)}&status=all`
                              : "/?status=all";
                          return html`<a class="doc-topbar__stat" href="${statHref}"
                            >共 ${docReviewItems.length} 条 · 已澄清
                            ${clarifiedCount}/${docReviewItems.length}</a
                          >`;
                        })()
                      : ""
                  }
                  ${
                    !isReviewDoc && relatedItems.length > 0
                      ? html`<a class="doc-topbar__stat" href="#doc-related-items"
                          >关联审核条目 ${relatedItems.length}</a
                        >`
                      : ""
                  }
                  ${
                    showRevSwitcher
                      ? html`<nav class="rev-switcher" aria-label="文档版本">
                            ${
                              doc.addedInRevision
                                ? ""
                                : html`<a
                                    class="rev-switcher__link"
                                    href="${revTabHref(undefined)}"
                                    ${!activeRevConfig ? html`aria-current="true"` : ""}
                                    >基线</a
                                  >`
                            }
                            ${config.revisions.map((revCfg, idx) => {
                              if (addedIdx > idx) return "";
                              const revEntry = revs.find((rev) => rev.id === revCfg.id);
                              const isThisRev = activeRevConfig?.id === revCfg.id;
                              return html`<a
                                class="rev-switcher__link"
                                href="${revTabHref(revCfg.id, "rendered")}"
                                ${isThisRev ? html`aria-current="true"` : ""}
                                >${revCfg.label}${revEntry?.changed ? html`<span class="rev-dot" aria-hidden="true"></span>` : ""}</a
                              >`;
                            })}
                          </nav>
                          ${
                            activeRevConfig
                              ? html`<nav
                                  class="rev-switcher rev-switcher--mode"
                                  aria-label="视图模式"
                                >
                                  <a
                                    class="rev-switcher__link"
                                    href="${revTabHref(activeRevConfig.id, "rendered")}"
                                    ${mode === "rendered" ? html`aria-current="true"` : ""}
                                    >完整正文</a
                                  >
                                  <a
                                    class="rev-switcher__link"
                                    href="${revTabHref(activeRevConfig.id, "diff")}"
                                    ${mode === "diff" ? html`aria-current="true"` : ""}
                                    >变更对比</a
                                  >
                                </nav>`
                              : ""
                          }`
                      : ""
                  }
                  ${
                    showToc
                      ? html`<div class="mobile-toc-drawer">
                          <ui-drawer side="right" data-doc-toc-drawer>
                            <ui-drawer-trigger>
                              <button type="button" data-size="sm" data-variant="ghost">
                                本页目录
                              </button>
                            </ui-drawer-trigger>
                            <ui-drawer-backdrop hidden></ui-drawer-backdrop>
                            <ui-drawer-content hidden>
                              <div class="drawer-head">
                                <ui-drawer-title>本页目录</ui-drawer-title>
                                <ui-drawer-close>
                                  <button type="button" data-variant="ghost" data-size="sm">
                                    关闭
                                  </button>
                                </ui-drawer-close>
                              </div>
                              <nav class="drawer-scroll doc-toc__drawer-nav" aria-label="本页目录">
                                ${tocListHtml}
                              </nav>
                            </ui-drawer-content>
                          </ui-drawer>
                        </div>`
                      : ""
                  }
                </div>
              </div>
            </div>
            <div
              class="doc-workspace${showToc ? " docs-layout--with-toc" : ""}${mode === "diff" ? " doc-workspace--diff" : ""}"
            >
              <div class="doc-canvas">
                ${
                  activeRevConfig && !activeRev && !isRemovedInActiveRev
                    ? html`<div class="rev-notice">
                        ${
                          inheritedRev
                            ? `${activeRevConfig.label} 未修改此文档（当前显示 ${inheritedRev.label} 内容）`
                            : `${activeRevConfig.label} 未修改此文档（当前显示基线内容）`
                        }
                      </div>`
                    : ""
                }
                ${
                  mode === "diff" && activeRevConfig
                    ? html`<div class="diff-summary" data-diff-toolbar>
                          <div class="diff-summary__left">
                            <span class="diff-summary__label">
                              ${
                                doc.addedInRevision === activeRevConfig.id && !baseParam
                                  ? `${activeRevConfig.label} 新增文档`
                                  : isRemovedInActiveRev
                                    ? `版本对比：${diffBaseLabel} → ${diffTargetLabel}（已移除）`
                                    : `版本对比：${diffBaseLabel} → ${diffTargetLabel}`
                              }
                            </span>
                            <span class="diff-summary__stats">
                              <span class="diff-stat diff-stat--add"
                                >+${diffCalculatedStats.added}</span
                              >
                              <span class="diff-stat diff-stat--del"
                                >-${diffCalculatedStats.removed}</span
                              >
                            </span>
                          </div>
                          <div class="diff-toolbar__controls">
                            <form method="get" action="/docs/view" class="diff-compare-form">
                              <input type="hidden" name="path" value="${doc.path}" />
                              <input type="hidden" name="mode" value="diff" />
                              <ui-field class="diff-compare-field">
                                <ui-field-label class="sr-only">基准版本</ui-field-label>
                                <ui-select
                                  name="base"
                                  default-value="${diffBaseId}"
                                  data-autosubmit-select
                                >
                                  <ui-select-trigger>
                                    <button
                                      type="button"
                                      title="选择基准版本"
                                      aria-label="基准版本"
                                    >
                                      <ui-select-value></ui-select-value>
                                    </button>
                                  </ui-select-trigger>
                                  <ui-select-content>
                                    <ui-select-item value="baseline" label="基线">
                                      基线<ui-select-item-indicator></ui-select-item-indicator>
                                    </ui-select-item>
                                    ${config.revisions.map(
                                      (r) =>
                                        html`<ui-select-item value="${r.id}" label="${r.label}">
                                          ${r.label}<ui-select-item-indicator
                                          ></ui-select-item-indicator>
                                        </ui-select-item>`,
                                    )}
                                  </ui-select-content>
                                </ui-select>
                              </ui-field>
                              <span class="muted" aria-hidden="true">→</span>
                              <ui-field class="diff-compare-field">
                                <ui-field-label class="sr-only">目标版本</ui-field-label>
                                <ui-select
                                  name="rev"
                                  default-value="${activeRevConfig.id}"
                                  data-autosubmit-select
                                >
                                  <ui-select-trigger>
                                    <button
                                      type="button"
                                      title="选择目标版本"
                                      aria-label="目标版本"
                                    >
                                      <ui-select-value></ui-select-value>
                                    </button>
                                  </ui-select-trigger>
                                  <ui-select-content>
                                    ${config.revisions.map(
                                      (r) =>
                                        html`<ui-select-item value="${r.id}" label="${r.label}">
                                          ${r.label}<ui-select-item-indicator
                                          ></ui-select-item-indicator>
                                        </ui-select-item>`,
                                    )}
                                  </ui-select-content>
                                </ui-select>
                              </ui-field>
                              <noscript>
                                <ui-button>
                                  <button type="submit" data-size="sm">对比</button>
                                </ui-button>
                              </noscript>
                            </form>
                            <span class="diff-hunk-nav">
                              <span class="muted mono" data-diff-hunk-counter></span>
                              <button
                                type="button"
                                class="field-action"
                                data-diff-prev
                                title="上一处变更块"
                              >
                                上一处
                              </button>
                              <button
                                type="button"
                                class="field-action"
                                data-diff-next
                                title="下一处变更块"
                              >
                                下一处
                              </button>
                              <button type="button" class="field-action" data-diff-expand-all>
                                展开全部
                              </button>
                              <button type="button" class="field-action" data-diff-collapse-all>
                                折叠全部
                              </button>
                            </span>
                          </div>
                        </div>
                        ${raw(diffHtml)}`
                    : isRemovedInActiveRev && activeRevConfig
                      ? html`<div class="doc-callout">
                          ${alert(
                            "danger",
                            `本文档在「${activeRevConfig.label}」中已移除`,
                            html`<p>该基线文档在当前修订版本中已标记为移除或废止。</p>
                              <div class="doc-removed-actions">
                                ${
                                  !doc.addedInRevision
                                    ? html`<ui-button>
                                        <a
                                          data-size="sm"
                                          href="${revTabHref(undefined, "rendered")}"
                                          >查看基线版本</a
                                        >
                                      </ui-button>`
                                    : ""
                                }
                                <ui-button>
                                  <a
                                    data-size="sm"
                                    data-variant="ghost"
                                    href="${revTabHref(activeRevConfig.id, "diff")}"
                                    >查看删除对比</a
                                  >
                                </ui-button>
                              </div>`,
                          )}
                        </div>`
                      : html`${
                            highlight
                              ? html`<div class="doc-callout">
                                  ${alert(
                                    "accent",
                                    `已定位至第 ${highlight.start}${highlight.end > highlight.start ? `–${highlight.end}` : ""} 行`,
                                    lineCount > 30 || highlight.start > 20
                                      ? html`<a href="#hl">跳转至高亮行</a>`
                                      : undefined,
                                  )}
                                </div>`
                              : ""
                          }
                          <article class="prose doc">${raw(renderedDocHtml)}</article>
                          ${
                            relatedItems.length > 0
                              ? html`<section id="doc-related-items" class="doc-related">
                                  <div class="section-head">
                                    <h2 class="section-title">
                                      关联审核条目（${relatedItems.length}）
                                    </h2>
                                  </div>
                                  <div class="doc-related__list">
                                    ${relatedItems.map(({ item, state, ranges }) => {
                                      const href = `/items/${encodeURIComponent(item.id)}`;
                                      return html`<div class="doc-related__row">
                                        <a
                                          class="tag tag--id tag--id-linked"
                                          href="${href}"
                                          title="${item.id} · ${item.title}"
                                          data-item-preview="${item.id}"
                                          ><span
                                            class="tag__dot tag__dot--${state.status}"
                                            aria-hidden="true"
                                          ></span
                                          >${item.id}</a
                                        >
                                        <a
                                          class="doc-related__title"
                                          href="${href}"
                                          data-item-preview="${item.id}"
                                          >${item.title}</a
                                        >
                                        <div class="doc-related__meta">
                                          ${ranges.map((range) => {
                                            const targetRev = range.revId;
                                            const isBaselineRefInRevView = Boolean(
                                              activeRevConfig && !targetRev,
                                            );
                                            const label =
                                              range.end > range.start
                                                ? `:${range.start}–${range.end}`
                                                : `:${range.start}`;
                                            const displayLabel = isBaselineRefInRevView
                                              ? `基线${label}`
                                              : label;
                                            const titleText = isBaselineRefInRevView
                                              ? `定位至基线第 ${range.start}${range.end > range.start ? `–${range.end}` : ""} 行`
                                              : `定位至第 ${range.start}${range.end > range.start ? `–${range.end}` : ""} 行`;
                                            return html`<a
                                              class="ref"
                                              href="${docHref(doc.path, range.start, range.end, targetRev)}"
                                              title="${titleText}"
                                              >${displayLabel}</a
                                            >`;
                                          })}
                                          ${statusChip(state.status)}
                                          ${state.awaitingReply ? awaitingChip() : ""}
                                          ${state.applied ? appliedChip() : ""}
                                        </div>
                                      </div>`;
                                    })}
                                  </div>
                                </section>`
                              : ""
                          }`
                }
              </div>
              ${
                showToc
                  ? html`<aside class="doc-toc" aria-label="本页目录">
                      <div class="doc-toc__title">本页目录</div>
                      ${tocListHtml}
                    </aside>`
                  : ""
              }
            </div>
          </div>
        </div>`,
        { pageKind: "doc" },
      ),
    );
  });
}
