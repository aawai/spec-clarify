import { existsSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve } from "node:path";
import MarkdownIt from "markdown-it";
import { isAutoDiscoverableAsset, parseLocalAssetRef, suggestAssetGlobs } from "./assets.js";
import type { ProjectConfig, Workspace } from "./project.js";
import type { DocRef } from "./render/excerpt.js";
import { splitNumberedField } from "./render/field-list.js";

export type DiagnosticSeverity = "error" | "warning";

export type DiagnosticCode =
  | "INVALID_DEFAULT_DOC"
  | "LINE_OUT_OF_RANGE"
  | "ORPHAN_BARE_LINE_REF"
  | "BROKEN_DOC_REF"
  | "BACKTICK_LINE_REF"
  | "UNKNOWN_SEVERITY"
  | "INVALID_RELATED_ID"
  | "DUPLICATE_META_KEY"
  | "BROKEN_META_AFTER_BLANK"
  | "SUSPICIOUS_ITEM_HEADING"
  | "EXCERPT_TRUNCATED"
  | "FALLBACK_ASSET"
  | "UNDECLARED_ASSET_REF"
  | "INLINE_NUMBERED_LIST";

export interface CheckDiagnostic {
  severity: DiagnosticSeverity;
  code: DiagnosticCode;
  file: string;
  line?: number;
  itemId?: string;
  message: string;
  suggestion?: string;
}

export interface CheckSummary {
  items: number;
  groups: number;
  reviews: number;
  sourceDocuments: number;
  revisions: number;
  assets: number;
  fallbackAssets: number;
  errors: number;
  warnings: number;
}

export interface CheckResult {
  /** True when there are zero error-level diagnostics. */
  ok: boolean;
  /** True when there are zero errors and zero warnings. */
  strictOk: boolean;
  summary: CheckSummary;
  suggestedAssets: string[];
  unknownSeverities: Array<{ name: string; count: number }>;
  diagnostics: CheckDiagnostic[];
}

const MAX_EXCERPT_WINDOW_LINES = 40;
const EXCERPT_CONTEXT_LINES = 3;

const REF_RE =
  /(?<![A-Za-z0-9_:/.@-])(?:(\p{L}{1,4}@)?(?:(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md))?:(\d+(?:[–-]\d+)?(?:(?:、|,\s*)\d+(?:[–-]\d+)?)*)|(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)(?![A-Za-z0-9_./-]|:\d))/gu;

const BACKTICK_REF_RE =
  /^(?:(\p{L}{1,4}@)?(?:(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md))?:(\d+(?:[–-]\d+)?(?:(?:、|,\s*)\d+(?:[–-]\d+)?)*))$/u;

const META_LINE_RE = /^- ([^:：\n]{1,20})[:：]\s*(.*)$/;
const BUILTIN_META_KEYS = new Set(["严重度", "severity", "文档", "document", "相关", "related"]);
const SINGLETON_META_KEYS = new Set(["严重度", "severity", "文档", "document"]);
const SUSPICIOUS_HEADING_RE =
  /^(?:#{4,6}\s+([A-Za-z][A-Za-z0-9_-]*)\s+\S|###([A-Za-z][A-Za-z0-9_-]*)\s+\S)/;

const md = new MarkdownIt({ html: false, linkify: false });

function splitFileCandidate(
  token: string,
  workspace: Workspace,
): { lead: string; file: string; resolved: ReturnType<Workspace["resolve"]> } {
  for (let start = 0; start < token.length; start++) {
    if (start > 0 && !/^[\p{L}\p{N}_]/u.test(token.slice(start))) continue;
    const candidate = token.slice(start);
    const resolved = workspace.resolve(candidate);
    if (resolved) return { lead: token.slice(0, start), file: candidate, resolved };
  }
  return { lead: "", file: token, resolved: undefined };
}

function resolvePotentialLocalAssetOnDisk(
  raw: string,
  fromDocPath: string,
  config: ProjectConfig,
  loadedDocPaths: ReadonlySet<string>,
): string | undefined {
  const parsed = parseLocalAssetRef(raw);
  if (!parsed) return undefined;
  const rooted = parsed.path.startsWith("@/");
  const stripped = rooted ? parsed.path.slice(2) : parsed.path;
  if (!stripped || /^[a-z][a-z0-9+.-]*:/i.test(stripped) || stripped.startsWith("/")) {
    return undefined;
  }
  const docDir = posix.dirname(fromDocPath);
  const candidates = rooted
    ? [posix.normalize(stripped)]
    : [
        posix.normalize(docDir === "." ? stripped : `${docDir}/${stripped}`),
        posix.normalize(stripped),
      ];
  for (const rel of candidates) {
    if (!rel || rel === "." || rel.startsWith("../") || isAbsolute(rel)) continue;
    if (rel.split("/").some((seg) => seg.startsWith(".") || seg === "node_modules")) continue;
    if (loadedDocPaths.has(rel)) continue;
    if (!isAutoDiscoverableAsset(rel, "link") && !isAutoDiscoverableAsset(rel, "image")) continue;
    const abs = resolve(config.root, rel);
    const inside = relative(config.root, abs);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) continue;
    try {
      if (existsSync(abs) && statSync(abs).isFile()) return rel;
    } catch {
      // Ignore unreadable filesystem probes.
    }
  }
  return undefined;
}

function inspectMarkdownText(
  text: string,
  opts: {
    file: string;
    baseLine: number;
    itemId: string;
    defaultDoc: string | undefined;
    docContext: string;
    config: ProjectConfig;
    workspace: Workspace;
    loadedDocPaths: ReadonlySet<string>;
    diagnostics: CheckDiagnostic[];
    collectedRefs: DocRef[];
    seenUndeclaredAssets: Set<string>;
    checkInlineNumberedLists?: boolean;
  },
): void {
  const tokens = md.parse(text, {});
  const {
    file,
    baseLine,
    itemId,
    defaultDoc,
    docContext,
    config,
    workspace,
    loadedDocPaths,
    diagnostics,
    collectedRefs,
    seenUndeclaredAssets,
    checkInlineNumberedLists,
  } = opts;

  for (let i = 0; i < tokens.length; i++) {
    const block = tokens[i];
    if (!block) continue;

    if (
      checkInlineNumberedLists &&
      block.type === "paragraph_open" &&
      block.level === 0 &&
      !block.hidden &&
      tokens[i + 1]?.type === "inline" &&
      tokens[i + 2]?.type === "paragraph_close"
    ) {
      const split = splitNumberedField(tokens[i + 1]!.content);
      if (split) {
        const markers = `${split.items
          .slice(0, 3)
          .map((entry) => entry.marker)
          .join(" / ")}${split.items.length > 3 ? " …" : ""}`;
        diagnostics.push({
          severity: "warning",
          code: "INLINE_NUMBERED_LIST",
          file,
          line: block.map ? baseLine + block.map[0] : baseLine,
          itemId,
          message: `条目 ${itemId} 正文段落包含 ${split.items.length} 条行内顺序编号（${markers}），建议改写为标准 Markdown 有序列表`,
          suggestion:
            "将行内序号拆为独立导语行与标准 Markdown 有序列表（1. … / 2. …）；已澄清条目修改正文会触发「需复核」，请确认后再改",
        });
      }
    }

    if (block.type !== "inline" || !block.children) continue;
    const line = block.map ? baseLine + block.map[0] : baseLine;
    let currentFile = defaultDoc;
    let linkDepth = 0;

    for (const child of block.children) {
      if (child.type === "link_open") {
        linkDepth++;
        continue;
      }
      if (child.type === "link_close") {
        linkDepth = Math.max(0, linkDepth - 1);
        continue;
      }
      if (child.type === "code_inline" && linkDepth === 0) {
        const content = child.content.trim();
        const btMatch = BACKTICK_REF_RE.exec(content);
        if (btMatch) {
          const rawFile = btMatch[3];
          const resolvedFile = rawFile ? workspace.resolve(rawFile) : undefined;
          // Only warn when the backticked reference points to a real loaded document (avoiding
          // false positives on placeholder syntax examples like `docs/prd.md:12`).
          if (resolvedFile || (!rawFile && defaultDoc && workspace.resolve(defaultDoc))) {
            diagnostics.push({
              severity: "warning",
              code: "BACKTICK_LINE_REF",
              file,
              line,
              itemId,
              message: `条目 ${itemId} 使用反引号包裹了行号引用 \`${content}\`，页面不会将其渲染为可点击链接或原文对照`,
              suggestion: `去掉反引号直接书写 ${content}`,
            });
          }
        } else if (!workspace.resolveAsset(content, docContext)) {
          const onDisk = resolvePotentialLocalAssetOnDisk(
            content,
            docContext,
            config,
            loadedDocPaths,
          );
          if (onDisk && !seenUndeclaredAssets.has(`${itemId}:${onDisk}`)) {
            seenUndeclaredAssets.add(`${itemId}:${onDisk}`);
            diagnostics.push({
              severity: "warning",
              code: "UNDECLARED_ASSET_REF",
              file,
              line,
              itemId,
              message: `条目 ${itemId} 以反引号引用了本地资源 \`${onDisk}\`，但该文件未包含在 assets 配置中`,
              suggestion: `在 spec-clarify.config.json 的 assets 中补充该路径或其目录 glob`,
            });
          }
        }
        continue;
      }
      if (child.type !== "text" || linkDepth > 0) continue;

      let cursor = 0;
      for (const match of child.content.matchAll(REF_RE)) {
        const before = child.content.slice(cursor, match.index);
        if (/[；;]/.test(before)) currentFile = defaultDoc;
        cursor = match.index + match[0].length;

        const [, , atSlash = "", rawFile, list, bareAtSlash = "", bareFile] = match;
        if (bareFile !== undefined) {
          const { resolved } = bareAtSlash
            ? { resolved: workspace.resolve(bareFile) }
            : splitFileCandidate(bareFile, workspace);
          if (resolved) {
            currentFile = resolved.path;
          } else if (bareAtSlash || bareFile.includes("/")) {
            diagnostics.push({
              severity: "warning",
              code: "BROKEN_DOC_REF",
              file,
              line,
              itemId,
              message: `条目 ${itemId} 引用了无法解析的文档路径 "${match[0]}"`,
              suggestion:
                "核对路径拼写或将其纳入 spec-clarify.config.json 的 documents / revisions",
            });
          }
          continue;
        }

        if (atSlash && !rawFile) continue;

        let target = currentFile ? workspace.resolve(currentFile) : undefined;
        if (rawFile) {
          const split = atSlash
            ? { file: rawFile, resolved: workspace.resolve(rawFile) }
            : splitFileCandidate(rawFile, workspace);
          if (split.resolved) {
            currentFile = split.file;
            target = split.resolved;
          } else {
            diagnostics.push({
              severity: "warning",
              code: "BROKEN_DOC_REF",
              file,
              line,
              itemId,
              message: `条目 ${itemId} 的行号引用 "${match[0]}" 指向的文档不存在或未纳入配置`,
              suggestion: "核对文档路径及 documents / revisions 配置",
            });
            continue;
          }
        } else if (!target) {
          diagnostics.push({
            severity: "error",
            code: "ORPHAN_BARE_LINE_REF",
            file,
            line,
            itemId,
            message: `条目 ${itemId} 使用了裸行号引用 "${match[0]}"，但缺少有效的 "- 文档：" 元数据或前置显式文档`,
            suggestion: "在条目元数据补充 - 文档：<路径>，或改写为 <文档路径>:行号",
          });
          continue;
        }

        const listParts = (list ?? "").split(/(、|,\s*)/);
        for (let idx = 0; idx < listParts.length; idx += 2) {
          const range = listParts[idx] ?? "";
          const [start = 0, end = start] = range.split(/[–-]/).map(Number);
          if (start < 1 || end < start || end > target.lineCount) {
            diagnostics.push({
              severity: "error",
              code: "LINE_OUT_OF_RANGE",
              file,
              line,
              itemId,
              message: `条目 ${itemId} 引用的 ${target.path}:${range} 越界（该文档共 ${target.lineCount} 行）`,
              suggestion: "核对源文档最新行号并更新引用",
            });
          } else {
            collectedRefs.push({ path: target.path, start, end });
          }
        }
      }
      const trailing = child.content.slice(cursor);
      if (/[；;]/.test(trailing)) currentFile = defaultDoc;
    }
  }
}

function inspectRawMarkdownItemSource(
  rawLines: readonly string[],
  item: Workspace["review"]["items"][number],
  knownItemIds: ReadonlySet<string>,
  diagnostics: CheckDiagnostic[],
): number | undefined {
  const startIdx = Math.max(0, item.line - 1);
  const endIdx = Math.min(rawLines.length, item.endLine);
  let metaDone = false;
  let sawMeta = false;
  let bodyStartLine: number | undefined;
  const seenSingleton = new Map<string, number>();
  let fence: { char: string; length: number } | undefined;

  for (let i = startIdx + 1; i < endIdx; i++) {
    const line = rawLines[i] ?? "";
    const lineNo = i + 1;

    let isFenceLine = false;
    if (fence) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (
        closeMatch?.[1] &&
        closeMatch[1][0] === fence.char &&
        closeMatch[1].length >= fence.length
      ) {
        fence = undefined;
        isFenceLine = true;
      }
    } else {
      const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch?.[1] && (openMatch[1][0] !== "`" || !(openMatch[2] ?? "").includes("`"))) {
        fence = { char: openMatch[1][0]!, length: openMatch[1].length };
        isFenceLine = true;
      }
    }
    if (fence || isFenceLine) {
      if (!metaDone) metaDone = true;
      if (bodyStartLine === undefined && line.trim()) bodyStartLine = lineNo;
      continue;
    }

    const meta = META_LINE_RE.exec(line);
    if (!metaDone && meta) {
      sawMeta = true;
      const key = (meta[1]?.trim() ?? "").toLowerCase();
      const val = meta[2]?.trim() ?? "";
      const canonical =
        key === "严重度" || key === "severity"
          ? "严重度"
          : key === "文档" || key === "document"
            ? "文档"
            : key === "相关" || key === "related"
              ? "相关"
              : key;
      if (SINGLETON_META_KEYS.has(key)) {
        const prevLine = seenSingleton.get(canonical);
        if (prevLine !== undefined) {
          diagnostics.push({
            severity: "warning",
            code: "DUPLICATE_META_KEY",
            file: item.group.source,
            line: lineNo,
            itemId: item.id,
            message: `条目 ${item.id} 重复声明了元数据 "- ${canonical}："（首次出现在第 ${prevLine} 行），后者将覆盖前者`,
            suggestion: "合并或删除重复的元数据行",
          });
        } else {
          seenSingleton.set(canonical, lineNo);
        }
      }
      if (canonical === "相关" && val) {
        const tokens = val
          .split(/[^\p{L}\p{N}_-]+/u)
          .map((t) => t.trim())
          .filter((t) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(t));
        for (const token of tokens) {
          if (token === item.id || !knownItemIds.has(token)) {
            diagnostics.push({
              severity: "warning",
              code: "INVALID_RELATED_ID",
              file: item.group.source,
              line: lineNo,
              itemId: item.id,
              message:
                token === item.id
                  ? `条目 ${item.id} 的 "- 相关：" 引用了自身`
                  : `条目 ${item.id} 的 "- 相关：" 引用了不存在的条目编号 "${token}"`,
              suggestion: "核对关联条目编号拼写或移除已删除的编号",
            });
          }
        }
      }
      continue;
    }

    if (!metaDone && !line.trim() && !sawMeta) continue;
    if (!metaDone) {
      metaDone = true;
      if (!line.trim()) continue;
    }
    if (bodyStartLine === undefined && line.trim()) bodyStartLine = lineNo;

    if (meta) {
      const key = (meta[1]?.trim() ?? "").toLowerCase();
      if (BUILTIN_META_KEYS.has(key)) {
        diagnostics.push({
          severity: "warning",
          code: "BROKEN_META_AFTER_BLANK",
          file: item.group.source,
          line: lineNo,
          itemId: item.id,
          message: `条目 ${item.id} 正文中出现了内建元数据格式 "${line.trim()}"，可能因上方空行或非元数据行导致未被解析为元数据`,
          suggestion:
            "若需作为条目元数据，请将其紧邻条目标题后的元数据列表连续书写（中间不留空行）",
        });
      }
    }

    const suspicious = SUSPICIOUS_HEADING_RE.exec(line);
    if (suspicious) {
      diagnostics.push({
        severity: "warning",
        code: "SUSPICIOUS_ITEM_HEADING",
        file: item.group.source,
        line: lineNo,
        itemId: item.id,
        message: `条目 ${item.id} 正文中包含疑似误写层级的条目标题 "${line.trim()}"`,
        suggestion: '审核条目须使用 "### <编号> <标题>"（三级标题且编号前保留空格）',
      });
    }
  }
  return bodyStartLine;
}

/**
 * Runs deterministic static quality checks across a loaded workspace: reference validity, line
 * bounds, metadata pitfalls, unknown severities, excerpt truncation, and undeclared assets.
 */
export function checkWorkspace(config: ProjectConfig, workspace: Workspace): CheckResult {
  const diagnostics: CheckDiagnostic[] = [];
  const { review, reviews, documents, assets } = workspace;

  const knownItemIds = new Set(review.items.map((item) => item.id));
  const configuredSeverities = new Set(config.severities);
  const unknownSeverityCounts = new Map<string, number>();

  const reviewAdapterByPath = new Map(config.reviews.map((r) => [r.path, r.adapter ?? "markdown"]));
  const reviewLinesByPath = new Map(
    reviews.map((doc) => [doc.path, doc.source.replace(/\r\n?/g, "\n").split("\n")]),
  );
  const loadedDocPaths = new Set<string>(documents.map((d) => d.path));
  for (const doc of documents) {
    for (const rev of doc.revisions ?? []) loadedDocPaths.add(rev.path);
  }
  const seenUndeclaredAssets = new Set<string>();

  for (const item of review.items) {
    // 1. Severity whitelist check
    if (config.severities.length > 0 && item.severity && !configuredSeverities.has(item.severity)) {
      unknownSeverityCounts.set(item.severity, (unknownSeverityCounts.get(item.severity) ?? 0) + 1);
      diagnostics.push({
        severity: "warning",
        code: "UNKNOWN_SEVERITY",
        file: item.group.source,
        line: item.line,
        itemId: item.id,
        message: `条目 ${item.id} 的严重度 "${item.severity}" 不在配置 severities（${config.severities.join("、")}）中`,
        suggestion: "修改为已配置的严重度或将其加入 spec-clarify.config.json 的 severities",
      });
    }

    // 2. Default document existence check
    const rawDefaultDoc = item.defaultDocument ?? item.group.defaultDocument;
    const resolvedDefaultDoc = rawDefaultDoc ? workspace.resolve(rawDefaultDoc) : undefined;
    if (rawDefaultDoc && !resolvedDefaultDoc) {
      diagnostics.push({
        severity: "error",
        code: "INVALID_DEFAULT_DOC",
        file: item.group.source,
        line: item.line,
        itemId: item.id,
        message: `条目 ${item.id} 指定的默认文档 "${rawDefaultDoc}" 不存在或未纳入 documents 配置`,
        suggestion: "检查 - 文档： 路径拼写或补充 documents glob",
      });
    }

    // 3. Raw markdown adapter structural checks
    const isMarkdownAdapter = reviewAdapterByPath.get(item.group.source) === "markdown";
    let bodyStartLine: number | undefined;
    if (isMarkdownAdapter) {
      const rawLines = reviewLinesByPath.get(item.group.source);
      if (rawLines) {
        bodyStartLine = inspectRawMarkdownItemSource(rawLines, item, knownItemIds, diagnostics);
      }
    }

    // 4. Reference & line-range checks across fields and body
    const collectedRefs: DocRef[] = [];
    const docContext = resolvedDefaultDoc?.path ?? item.group.source;
    for (const field of item.fields) {
      inspectMarkdownText(field.value, {
        file: item.group.source,
        baseLine: item.line,
        itemId: item.id,
        defaultDoc: resolvedDefaultDoc?.path,
        docContext,
        config,
        workspace,
        loadedDocPaths,
        diagnostics,
        collectedRefs,
        seenUndeclaredAssets,
      });
    }
    if (item.body) {
      inspectMarkdownText(item.body, {
        file: item.group.source,
        baseLine: bodyStartLine ?? item.line,
        itemId: item.id,
        defaultDoc: resolvedDefaultDoc?.path,
        docContext,
        config,
        workspace,
        loadedDocPaths,
        diagnostics,
        collectedRefs,
        seenUndeclaredAssets,
        checkInlineNumberedLists: isMarkdownAdapter,
      });
    }

    // 5. Excerpt window truncation check (> 40 lines including +/-3 context)
    if (collectedRefs.length > 0) {
      const byPath = new Map<string, DocRef[]>();
      for (const ref of collectedRefs) {
        byPath.set(ref.path, [...(byPath.get(ref.path) ?? []), ref]);
      }
      for (const [docPath, docRefs] of byPath) {
        const doc = workspace.resolve(docPath);
        if (!doc) continue;
        const spans: Array<{ start: number; end: number }> = [];
        for (const ref of [...docRefs].sort((a, b) => a.start - b.start)) {
          const start = Math.max(1, ref.start - EXCERPT_CONTEXT_LINES);
          const end = Math.min(doc.lineCount, ref.end + EXCERPT_CONTEXT_LINES);
          const last = spans.at(-1);
          if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
          else spans.push({ start, end });
        }
        const truncated = spans.find(
          (span) => span.end - span.start + 1 > MAX_EXCERPT_WINDOW_LINES,
        );
        if (truncated) {
          diagnostics.push({
            severity: "warning",
            code: "EXCERPT_TRUNCATED",
            file: item.group.source,
            line: item.line,
            itemId: item.id,
            message: `条目 ${item.id} 在 ${docPath} 的原文对照窗口（含上下文共 ${truncated.end - truncated.start + 1} 行）超过 ${MAX_EXCERPT_WINDOW_LINES} 行，详情页将仅显示首尾各 20 行`,
            suggestion: "建议精简为具体关键行号范围（通常单段不超过 34 行）",
          });
        }
      }
    }
  }

  // 6. Fallback asset declarations
  const fallbackAssets = assets.filter((asset) => asset.source === "referenced");
  const suggestedAssets =
    fallbackAssets.length > 0 ? suggestAssetGlobs(fallbackAssets.map((a) => a.path)) : [];
  for (const asset of fallbackAssets) {
    diagnostics.push({
      severity: "warning",
      code: "FALLBACK_ASSET",
      file: asset.path,
      message: `本地资源 "${asset.path}" 当前仅靠文档引用自动兜底加载，未在 spec-clarify.config.json 的 assets 中显式声明`,
      suggestion:
        suggestedAssets.length > 0
          ? `在 spec-clarify.config.json 中补充 "assets": ${JSON.stringify(suggestedAssets)}`
          : undefined,
    });
  }

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.filter((d) => d.severity === "warning").length;

  return {
    ok: errors === 0,
    strictOk: errors === 0 && warnings === 0,
    summary: {
      items: review.items.length,
      groups: review.groups.length,
      reviews: reviews.length,
      sourceDocuments: documents.length - reviews.length,
      revisions: config.revisions.length,
      assets: assets.length,
      fallbackAssets: fallbackAssets.length,
      errors,
      warnings,
    },
    suggestedAssets,
    unknownSeverities: [...unknownSeverityCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    diagnostics,
  };
}
