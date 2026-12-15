import { existsSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve } from "node:path";
import MarkdownIt from "markdown-it";
import { isAutoDiscoverableAsset, parseLocalAssetRef, suggestAssetGlobs } from "./assets.js";
import type { ProjectConfig, Workspace } from "./project.js";
import type { DocRef } from "./render/excerpt.js";
import { splitNumberedField } from "./render/field-list.js";
import type { ItemActivity } from "./store/entries.js";

export type DiagnosticSeverity = "error" | "warning";

export type DiagnosticCode =
  | "INVALID_DEFAULT_DOC"
  | "LINE_OUT_OF_RANGE"
  | "ORPHAN_BARE_LINE_REF"
  | "BROKEN_DOC_REF"
  | "BACKTICK_LINE_REF"
  | "UNKNOWN_SEVERITY"
  | "MISSING_SEVERITY"
  | "INVALID_RELATED_ID"
  | "DUPLICATE_META_KEY"
  | "BOLD_METADATA_KEY"
  | "BROKEN_META_AFTER_BLANK"
  | "SUSPICIOUS_ITEM_HEADING"
  | "EMPTY_GROUP"
  | "OVERLONG_GROUP_TITLE"
  | "MALFORMED_LINE_REF"
  | "AMBIGUOUS_BARE_LINE_REF"
  | "INVALID_REMOVED_DOC"
  | "EXCERPT_TRUNCATED"
  | "FALLBACK_ASSET"
  | "UNDECLARED_ASSET_REF"
  | "INLINE_NUMBERED_LIST"
  | "INLINE_SOURCE_REF"
  | "OVERPACKED_SUGGESTION"
  | "TOO_MANY_QUESTIONS"
  | "DENSE_LINE_REFS"
  | "MATH_SET_SYMBOL"
  | "OVERLONG_ITEM_TITLE"
  | "PRD_JARGON"
  | "DB_STALE_CLARIFIED"
  | "DB_REMOVED_ID_COLLISION"
  | "PLAINTEXT_WEBHOOK_SECRET";

export interface CheckOptions {
  /** Enable business/product PRD jargon & leaked HTTP error code checks (`PRD_JARGON`). */
  prd?: boolean;
  /** Optional database activity map for `--with-db` drift and historical ID collision checks. */
  dbActivity?: Map<string, ItemActivity>;
}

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
const MAX_SUGGESTION_CHARS = 140;
const MAX_CONFIRM_QUESTIONS = 2;
const MAX_INLINE_REF_ITEMS = 5;
const MAX_ITEM_TITLE_CHARS = 36;
const MAX_CJK_GROUP_TITLE_CHARS = 8;
const MAX_ASCII_GROUP_TITLE_CHARS = 24;
const BOLD_META_KEY_RE = /^(?:\*\*([^*]+)\*\*|__([^_]+)__)$/;
const MALFORMED_RANGE_REF_RE =
  /(?<![A-Za-z0-9_:/.@-])(?:(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)?:(\d+[~～—]\d+)/gu;
const MALFORMED_COMMA_REF_RE =
  /(?<![A-Za-z0-9_:/.@-])(?:(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)?:(\d+(?:[–-]\d+)?(?:，\s*\d+(?:[–-]\d+)?)+)/gu;
const MALFORMED_LABEL_REF_RE =
  /(?<![A-Za-z0-9_:/.@-])([\p{L}]+\d+@)(?:(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)?:\d+/gu;

function extractTitleTokens(title: string): Set<string> {
  const normalized = title.toLowerCase().trim();
  const tokens = new Set<string>();
  for (const m of normalized.matchAll(/[a-z0-9]{2,}/g)) {
    tokens.add(m[0]);
  }
  const cjkRuns = normalized.match(/[\p{Script=Han}]+/gu) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function titlesShareAnyToken(a: string, b: string): boolean {
  const ta = extractTitleTokens(a);
  const tb = extractTitleTokens(b);
  if (ta.size === 0 || tb.size === 0) return true;
  for (const token of ta) {
    if (tb.has(token)) return true;
  }
  return false;
}

const REF_RE =
  /(?<![A-Za-z0-9_:/.@-])(?:(\p{L}{1,4}@)?(?:(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md))?:(\d+(?:[–-]\d+)?(?:(?:、|,\s*)\d+(?:[–-]\d+)?)*)|(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md)(?![A-Za-z0-9_./-]|:\d))/gu;

const BACKTICK_REF_RE =
  /^(?:(\p{L}{1,4}@)?(?:(@\/)?((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.md))?:(\d+(?:[–-]\d+)?(?:(?:、|,\s*)\d+(?:[–-]\d+)?)*))$/u;

const META_LINE_RE = /^- ([^:：\n]{1,20})[:：]\s*(.*)$/;
const BUILTIN_META_KEYS = new Set(["严重度", "severity", "文档", "document", "相关", "related"]);
const SINGLETON_META_KEYS = new Set(["严重度", "severity", "文档", "document"]);
const SUGGESTION_FIELD_KEYS = new Set(["建议", "suggestion"]);
const SUSPICIOUS_HEADING_RE =
  /^(?:#{4,6}\s+([A-Za-z][A-Za-z0-9_-]*)\s+\S|###([A-Za-z][A-Za-z0-9_-]*)\s+\S)/;
const SOURCE_CODE_REF_RE =
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|cpp|c|h|hpp|sql|vue|svelte|swift|scala|sh):[0-9][0-9–—\-、,]*$/u;
const TRAILING_SOURCE_NOTE_RE =
  /(?:[（(]\s*(?:参考代码|参考源码|源码参考|代码参考|参考实现|源码|source|code\s*ref)\s*[:：][^）)]*[）)]\s*[。.]?\s*)$/iu;
const STANDALONE_SOURCE_NOTE_RE =
  /^(?:\*\*)?(?:参考代码|参考源码|源码参考|代码参考|参考实现|源码|source|code\s*ref)(?:\*\*)?\s*[:：]/iu;
const CONFIRM_LEAD_RE =
  /^(?:\*{1,2}|_{1,2})?\s*待确认(?:问题|事项)?\s*(?:\*{1,2}|_{1,2})?\s*[:：]?/u;
const MATH_SET_SYMBOL_RE = /[∪∩]/gu;
const PRD_SKIP_FIELD_KEYS = new Set(["文档", "document", "相关", "related"]);
const PRD_JARGON_TERMS_RE =
  /(?:现网|契约|强约束|强校验|硬编码|兜底|幂等|在途|回刷|切流|白名单|过滤语义|组合语义|交集语义|投影视图|双写|钳位|流式导出|非级联外键|部分唯一索引|CHECK\s*约束|SET\s+NULL|落库|互搏)/gu;
const PRD_HTTP_CODE_RE =
  /(?:(?:返回|报|报错|状态码|HTTP|触发|直接|拒绝|拦截|失败|错误|冲突|崩溃)\s*(?:400|403|409|500)(?![0-9])|(?<![0-9])(?:400|403|409|500)\s*(?:错误|报错|拒绝|拦截|失败|冲突|崩溃))/gu;

function collectPrdJargonHits(text: string): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const re of [PRD_JARGON_TERMS_RE, PRD_HTTP_CODE_RE]) {
    for (const match of text.matchAll(re)) {
      const term = match[0].trim();
      if (term && !seen.has(term)) {
        seen.add(term);
        hits.push(term);
      }
    }
  }
  return hits;
}

function formatPrdJargonPreview(hits: readonly string[]): string {
  const preview = hits.slice(0, 4).join("、");
  return hits.length > 4 ? `${preview} 等` : preview;
}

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
    checkSourceRefs?: boolean;
    checkDenseLineRefs?: boolean;
    checkTooManyQuestions?: boolean;
    checkMathSetSymbols?: boolean;
    checkPrdJargon?: boolean;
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
    checkSourceRefs,
    checkDenseLineRefs,
    checkTooManyQuestions,
    checkMathSetSymbols,
    checkPrdJargon,
  } = opts;
  const seenInlineSourceRefs = new Set<string>();
  const seenMathSymbolLines = new Set<number>();
  const seenPrdJargonLines = new Set<number>();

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

    if (
      checkTooManyQuestions &&
      (block.type === "paragraph_open" || block.type === "heading_open") &&
      block.level === 0 &&
      !block.hidden &&
      tokens[i + 1]?.type === "inline" &&
      (tokens[i + 2]?.type === "paragraph_close" || tokens[i + 2]?.type === "heading_close")
    ) {
      const inlineText = tokens[i + 1]!.content.trim();
      if (CONFIRM_LEAD_RE.test(inlineText)) {
        if (block.type === "paragraph_open") {
          const split = splitNumberedField(inlineText);
          if (split && split.items.length > MAX_CONFIRM_QUESTIONS) {
            diagnostics.push({
              severity: "warning",
              code: "TOO_MANY_QUESTIONS",
              file,
              line: block.map ? baseLine + block.map[0] : baseLine,
              itemId,
              message: `条目 ${itemId} 的「待确认」包含 ${split.items.length} 个独立编号问题（建议每条 1–2 问），疑似复合条目未拆分`,
              suggestion: "遵循“一条一决策”原则，将独立决策点拆分为多个条目并用「- 相关：」关联",
            });
          }
        }
        const nextList = tokens[i + 3];
        if (nextList?.type === "ordered_list_open" && nextList.level === 0) {
          let questionCount = 0;
          for (let j = i + 4; j < tokens.length; j++) {
            const t = tokens[j];
            if (!t) break;
            if (t.type === "ordered_list_close" && t.level === nextList.level) break;
            if (t.type === "list_item_open" && t.level === nextList.level + 1) {
              questionCount++;
            }
          }
          if (questionCount > MAX_CONFIRM_QUESTIONS) {
            diagnostics.push({
              severity: "warning",
              code: "TOO_MANY_QUESTIONS",
              file,
              line: nextList.map ? baseLine + nextList.map[0] : baseLine,
              itemId,
              message: `条目 ${itemId} 的「待确认」包含 ${questionCount} 个独立编号问题（建议每条 1–2 问），疑似复合条目未拆分`,
              suggestion: "遵循“一条一决策”原则，将独立决策点拆分为多个条目并用「- 相关：」关联",
            });
          }
        }
      }
    }

    if (block.type !== "inline" || !block.children) continue;
    const line = block.map ? baseLine + block.map[0] : baseLine;
    const trimmedContent = block.content.trim();
    const unwrappedContent = trimmedContent
      .replace(/^[（(]\s*/, "")
      .replace(/\s*[）)]\s*[。.]?$/, "")
      .trim();
    const isStandaloneSourceNote = STANDALONE_SOURCE_NOTE_RE.test(unwrappedContent);
    const mainProse =
      checkSourceRefs && !isStandaloneSourceNote
        ? block.content.replace(TRAILING_SOURCE_NOTE_RE, "")
        : "";
    let currentFile = defaultDoc;
    let switchedByExplicitFile = false;
    let sawPeriodSinceSwitch = false;
    let linkDepth = 0;
    const plainTextParts: string[] = [];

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
          } else if (
            !onDisk &&
            checkSourceRefs &&
            SOURCE_CODE_REF_RE.test(content) &&
            mainProse.includes(child.content)
          ) {
            const sourceKey = `${itemId}:${line}:${content}`;
            if (!seenInlineSourceRefs.has(sourceKey)) {
              seenInlineSourceRefs.add(sourceKey);
              diagnostics.push({
                severity: "warning",
                code: "INLINE_SOURCE_REF",
                file,
                line,
                itemId,
                message: `条目 ${itemId} 在正文主句中嵌入了源码锚点 \`${content}\`，可能干扰业务阅读`,
                suggestion: `先用业务语言描述当前系统行为，将源码锚点统一附在「现状」末尾括注或独立尾行（如 （参考代码：\`${content}\`））`,
              });
            }
          }
        }
        continue;
      }
      if (child.type !== "text" || linkDepth > 0) continue;
      plainTextParts.push(child.content);

      for (const bad of child.content.matchAll(MALFORMED_RANGE_REF_RE)) {
        diagnostics.push({
          severity: "warning",
          code: "MALFORMED_LINE_REF",
          file,
          line,
          itemId,
          message: `条目 ${itemId} 的行号区间 "${bad[0]}" 使用了 ~ 或 —，页面无法识别为连续区间`,
          suggestion: `请改用半角连字符 "-" 或短破折号 "–"（如 ${bad[0].replace(/[~～—]/g, "-")}）`,
        });
      }
      for (const bad of child.content.matchAll(MALFORMED_COMMA_REF_RE)) {
        diagnostics.push({
          severity: "warning",
          code: "MALFORMED_LINE_REF",
          file,
          line,
          itemId,
          message: `条目 ${itemId} 的多行引用 "${bad[0]}" 使用了全角逗号 "，"，后续行号不会被链接`,
          suggestion: `请改用顿号 "、" 或半角逗号 ","（如 ${bad[0].replace(/，\s*/g, "、")}）`,
        });
      }
      for (const bad of child.content.matchAll(MALFORMED_LABEL_REF_RE)) {
        diagnostics.push({
          severity: "warning",
          code: "MALFORMED_LINE_REF",
          file,
          line,
          itemId,
          message: `条目 ${itemId} 的标签前缀引用 "${bad[0]}" 包含数字（如 "${bad[1]}"），页面仅支持纯字母/汉字前缀`,
          suggestion: "去掉前缀中的数字（如改为 图@:行号），或直接书写 :行号",
        });
      }

      let cursor = 0;
      for (const match of child.content.matchAll(REF_RE)) {
        const before = child.content.slice(cursor, match.index);
        if (/[；;]/.test(before)) {
          currentFile = defaultDoc;
          switchedByExplicitFile = false;
          sawPeriodSinceSwitch = false;
        } else if (switchedByExplicitFile && /。/.test(before)) {
          sawPeriodSinceSwitch = true;
        }
        cursor = match.index + match[0].length;

        const [, , atSlash = "", rawFile, list, bareAtSlash = "", bareFile] = match;
        if (bareFile !== undefined) {
          const { resolved } = bareAtSlash
            ? { resolved: workspace.resolve(bareFile) }
            : splitFileCandidate(bareFile, workspace);
          if (resolved) {
            currentFile = resolved.path;
            switchedByExplicitFile = Boolean(defaultDoc && resolved.path !== defaultDoc);
            sawPeriodSinceSwitch = false;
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
            switchedByExplicitFile = Boolean(defaultDoc && split.resolved.path !== defaultDoc);
            sawPeriodSinceSwitch = false;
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
        } else if (switchedByExplicitFile && sawPeriodSinceSwitch && defaultDoc) {
          diagnostics.push({
            severity: "warning",
            code: "AMBIGUOUS_BARE_LINE_REF",
            file,
            line,
            itemId,
            message: `条目 ${itemId} 在跨文档引用并经句号 "。" 后继续使用了裸行号 "${match[0]}"，系统仍将其解析到 ${target.path} 而非默认文档 ${defaultDoc}`,
            suggestion: `句号不会重置隐式文档上下文（仅分号 ；/; 重置）；请显式写明 ${defaultDoc}${match[0]} 或 ${target.path}${match[0]}`,
          });
        }

        const listParts = (list ?? "").split(/(、|,\s*)/);
        const refCount = Math.ceil(listParts.length / 2);
        if (checkDenseLineRefs && refCount > MAX_INLINE_REF_ITEMS) {
          diagnostics.push({
            severity: "warning",
            code: "DENSE_LINE_REFS",
            file,
            line,
            itemId,
            message: `条目 ${itemId} 单处行号引用 "${match[0]}" 连续列举了 ${refCount} 处离散行号，易打断阅读流`,
            suggestion: "精选 2–3 处最核心的定义或冲突行号并在正文说明“等处”，避免单处堆砌过多行号",
          });
        }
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
      if (/[；;]/.test(trailing)) {
        currentFile = defaultDoc;
        switchedByExplicitFile = false;
        sawPeriodSinceSwitch = false;
      } else if (switchedByExplicitFile && /。/.test(trailing)) {
        sawPeriodSinceSwitch = true;
      }
    }

    if (plainTextParts.length > 0 && (checkMathSetSymbols || checkPrdJargon)) {
      const joinedPlain = plainTextParts.join("");
      if (checkMathSetSymbols && !seenMathSymbolLines.has(line)) {
        const symbols = [
          ...new Set([...joinedPlain.matchAll(MATH_SET_SYMBOL_RE)].map((m) => m[0])),
        ];
        if (symbols.length > 0) {
          seenMathSymbolLines.add(line);
          diagnostics.push({
            severity: "warning",
            code: "MATH_SET_SYMBOL",
            file,
            line,
            itemId,
            message: `条目 ${itemId} 正文/字段使用了数学集合符号（${symbols.join("、")}），非技术读者不易直接理解`,
            suggestion: "改用直白业务表达（如“合并包含（A 和 B 都算）”“同时满足（A 且 B）”）",
          });
        }
      }
      if (checkPrdJargon && !isStandaloneSourceNote && !seenPrdJargonLines.has(line)) {
        const prosePlain = joinedPlain.replace(TRAILING_SOURCE_NOTE_RE, "");
        const hits = collectPrdJargonHits(prosePlain);
        if (hits.length > 0) {
          seenPrdJargonLines.add(line);
          diagnostics.push({
            severity: "warning",
            code: "PRD_JARGON",
            file,
            line,
            itemId,
            message: `条目 ${itemId} 在业务/产品模式（--prd）下包含研发术语或底层错误码（${formatPrdJargonPreview(hits)}），可能影响业务读者理解`,
            suggestion:
              "改写为直白业务语言（如“现有系统”“规则”“具体字段清单”“提交会报错失败”），底层代码细节仅放末尾参考代码附注",
          });
        }
      }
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
      const rawLabel = meta[1]?.trim() ?? "";
      const boldMatch = BOLD_META_KEY_RE.exec(rawLabel);
      if (boldMatch) {
        const plainKey = (boldMatch[1] ?? boldMatch[2] ?? "").trim();
        diagnostics.push({
          severity: "warning",
          code: "BOLD_METADATA_KEY",
          file: item.group.source,
          line: lineNo,
          itemId: item.id,
          message: `条目 ${item.id} 的元数据键名 "${rawLabel}" 使用了加粗语法，无法被识别为内建字段`,
          suggestion: `去掉键名加粗，直接写为 "- ${plainKey}：${meta[2]?.trim() ?? ""}"`,
        });
      }
      const key = rawLabel.toLowerCase();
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
      if (SUGGESTION_FIELD_KEYS.has(key) && val.length > MAX_SUGGESTION_CHARS) {
        const label = meta[1]?.trim() ?? key;
        diagnostics.push({
          severity: "warning",
          code: "OVERPACKED_SUGGESTION",
          file: item.group.source,
          line: lineNo,
          itemId: item.id,
          message: `条目 ${item.id} 的「${label}」字段长达 ${val.length} 字（超过 ${MAX_SUGGESTION_CHARS} 字），可能在一项建议中捆绑了多个独立决策`,
          suggestion:
            "精简为当前单一决策的 2–3 个简短互斥选项（建议 ≤100 字）；若包含多个独立问题请拆分为独立条目",
        });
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
export function checkWorkspace(
  config: ProjectConfig,
  workspace: Workspace,
  options: CheckOptions = {},
): CheckResult {
  const diagnostics: CheckDiagnostic[] = [];
  const { review, reviews, documents, assets } = workspace;
  const prdMode = Boolean(options.prd);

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

  // 0. Group-level structural checks (EMPTY_GROUP, OVERLONG_GROUP_TITLE)
  const itemCountByGroupKey = new Map<string, number>();
  for (const item of review.items) {
    itemCountByGroupKey.set(item.group.key, (itemCountByGroupKey.get(item.group.key) ?? 0) + 1);
  }
  for (const group of review.groups) {
    const isMarkdownAdapter = reviewAdapterByPath.get(group.source) === "markdown";
    if ((itemCountByGroupKey.get(group.key) ?? 0) === 0) {
      diagnostics.push({
        severity: "warning",
        code: "EMPTY_GROUP",
        file: group.source,
        message: `分组 "${group.title}" 下没有任何审核条目`,
        suggestion: "删除空分组或在其下补充 ### <编号> <标题> 条目",
      });
    }
    if (isMarkdownAdapter) {
      const title = group.label.trim();
      const hasCjk = /[\p{Script=Han}]/u.test(title);
      const tooLong = hasCjk
        ? title.length > MAX_CJK_GROUP_TITLE_CHARS
        : title.length > MAX_ASCII_GROUP_TITLE_CHARS;
      const multiTopic = /(?:[、/&]|与|及)/.test(title) && title.length > 6;
      if (tooLong || multiTopic) {
        diagnostics.push({
          severity: "warning",
          code: "OVERLONG_GROUP_TITLE",
          file: group.source,
          message: `分组标题 "${title}" 偏长或疑似拼合多个主题（建议 2–6 字单模块短名）`,
          suggestion: "精简为短模块名，并将不同主题拆分为独立 ## 分组",
        });
      }
    }
  }

  // 0b. Revision removed-document validity check (INVALID_REMOVED_DOC)
  const reviewPathSet = new Set(reviews.map((r) => r.path));
  const baselineDocPaths = new Set(
    documents.filter((d) => !reviewPathSet.has(d.path) && !d.addedInRevision).map((d) => d.path),
  );
  for (const rev of config.revisions) {
    for (const removedPath of rev.removed ?? []) {
      const normalized = removedPath.replace(/\\/g, "/");
      if (!baselineDocPaths.has(normalized)) {
        diagnostics.push({
          severity: "warning",
          code: "INVALID_REMOVED_DOC",
          file: "spec-clarify.config.json",
          message: `修订集 "${rev.id}" 的 removed 项 "${removedPath}" 未命中任何基线源文档`,
          suggestion: "核对路径是否与 documents 匹配的相对路径完全一致，或移除无效项",
        });
      }
    }
  }

  // 0c. Webhook plaintext secret check (PLAINTEXT_WEBHOOK_SECRET)
  for (const hook of config.webhooks ?? []) {
    if (hook.secret && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(hook.secret.trim())) {
      diagnostics.push({
        severity: "warning",
        code: "PLAINTEXT_WEBHOOK_SECRET",
        file: "spec-clarify.config.json",
        message: `Webhook (${hook.url}) 的 secret 疑似明文硬编码在配置文件中`,
        suggestion: '建议改为环境变量引用，如 "secret": "${SPEC_CLARIFY_WEBHOOK_SECRET}"',
      });
    }
  }

  for (const item of review.items) {
    const isMarkdownAdapter = reviewAdapterByPath.get(item.group.source) === "markdown";

    // 1. Severity whitelist & missing severity check
    if (isMarkdownAdapter && config.severities.length > 0 && !item.severity) {
      diagnostics.push({
        severity: "warning",
        code: "MISSING_SEVERITY",
        file: item.group.source,
        line: item.line,
        itemId: item.id,
        message: `条目 ${item.id} 未声明严重度（已配置 severities：${config.severities.join("、")}）`,
        suggestion: `在条目标题下方元数据区补充 - 严重度：${config.severities[0]}`,
      });
    } else if (
      config.severities.length > 0 &&
      item.severity &&
      !configuredSeverities.has(item.severity)
    ) {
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
    const trimmedTitle = item.title.trim();
    if (isMarkdownAdapter && trimmedTitle.length > MAX_ITEM_TITLE_CHARS) {
      diagnostics.push({
        severity: "warning",
        code: "OVERLONG_ITEM_TITLE",
        file: item.group.source,
        line: item.line,
        itemId: item.id,
        message: `条目 ${item.id} 标题长达 ${trimmedTitle.length} 字（超过 ${MAX_ITEM_TITLE_CHARS} 字），可能在一项中打包了多个无关主题`,
        suggestion: "压缩为 ≤24 字的单议题标题；若包含多个独立决策请拆分为多个条目",
      });
    }
    if (isMarkdownAdapter && prdMode) {
      const titleHits = collectPrdJargonHits(trimmedTitle);
      if (titleHits.length > 0) {
        diagnostics.push({
          severity: "warning",
          code: "PRD_JARGON",
          file: item.group.source,
          line: item.line,
          itemId: item.id,
          message: `条目 ${item.id} 标题在业务/产品模式（--prd）下包含研发术语或底层错误码（${formatPrdJargonPreview(titleHits)}），可能影响业务读者理解`,
          suggestion:
            "改写为直白业务语言（如“现有系统”“规则”“具体字段清单”“提交会报错失败”），底层代码细节仅放末尾参考代码附注",
        });
      }
    }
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
        baseLine: field.line ?? item.line,
        itemId: item.id,
        defaultDoc: resolvedDefaultDoc?.path,
        docContext,
        config,
        workspace,
        loadedDocPaths,
        diagnostics,
        collectedRefs,
        seenUndeclaredAssets,
        checkDenseLineRefs: isMarkdownAdapter,
        checkMathSetSymbols: isMarkdownAdapter,
        checkPrdJargon:
          isMarkdownAdapter &&
          prdMode &&
          !PRD_SKIP_FIELD_KEYS.has(field.label.trim().toLowerCase()),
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
        checkSourceRefs: isMarkdownAdapter,
        checkDenseLineRefs: isMarkdownAdapter,
        checkTooManyQuestions: isMarkdownAdapter,
        checkMathSetSymbols: isMarkdownAdapter,
        checkPrdJargon: isMarkdownAdapter && prdMode,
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

    // 5b. Optional DB drift & historical ID collision check (--with-db)
    if (options.dbActivity) {
      const act = options.dbActivity.get(item.id);
      const latestClar = act?.latestClarification;
      if (latestClar && latestClar.itemDigest !== item.digest) {
        const snapshotTitleMatch = latestClar.itemSnapshot
          ? /^标题：(.+)$/m.exec(latestClar.itemSnapshot)
          : null;
        const oldTitle = snapshotTitleMatch?.[1]?.trim();
        if (oldTitle && !titlesShareAnyToken(oldTitle, item.title)) {
          diagnostics.push({
            severity: "error",
            code: "DB_REMOVED_ID_COLLISION",
            file: item.group.source,
            line: item.line,
            itemId: item.id,
            message: `条目编号 ${item.id} 与数据库历史记录撞号（原澄清标题为「${oldTitle}」，现为「${item.title}」）`,
            suggestion: "item_id 须全局唯一且不可复用历史已删编号，请为新条目分配新的唯一编号",
          });
        } else {
          diagnostics.push({
            severity: "warning",
            code: "DB_STALE_CLARIFIED",
            file: item.group.source,
            line: item.line,
            itemId: item.id,
            message: `条目 ${item.id} 内容较已澄清版本（#${latestClar.id}）发生变化，加载后状态将变为「需复核」`,
            suggestion: "若仅为勘误或措辞微调请确认是否必要；实质改题后请通知产品重新确认澄清",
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
