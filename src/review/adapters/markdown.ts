import { z } from "zod";
import type { ItemDraft, ParsedReview, ReviewGroup } from "../model.js";

/**
 * Default review format:
 *
 * ```md
 * ## 分组标题
 *
 * ### ID 条目标题
 * - 严重度：高
 * - 文档：specs/login.md
 * - 相关：A2、B1
 * - 其他字段：值
 *
 * 正文 Markdown……
 * ```
 *
 * Every `###` heading inside a `##` group is one item and must start with its ID. The metadata
 * list is optional and must directly follow the heading; the body runs to the next `##`/`###`.
 */
export const markdownOptions = z.object({}).strict();

const ITEM_ID = /^[A-Za-z][A-Za-z0-9_-]*$/;
const META = /^- ([^:：\n]{1,20})[:：]\s*(.*)$/;
const SEVERITY_LABELS = new Set(["严重度", "severity"]);
const DOCUMENT_LABELS = new Set(["文档", "document"]);
const RELATED_LABELS = new Set(["相关", "related"]);

/** `path` is the review document's project-relative path; it scopes group keys and line links. */
export function parseMarkdownReview(source: string, path: string): ParsedReview {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const groups: ReviewGroup[] = [];
  const drafts: ItemDraft[] = [];
  let group: ReviewGroup | undefined;
  let item: { draft: ItemDraft; start: number; metaDone: boolean; body: string[] } | undefined;
  let fence: { char: string; length: number; startLine: number } | undefined;

  const closeItem = () => {
    if (!item) return;
    const body = item.body.join("\n").trim();
    drafts.push({ ...item.draft, body: body || undefined });
    item = undefined;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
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
      if (openMatch?.[1]) {
        const mark = openMatch[1];
        const info = openMatch[2] ?? "";
        if (mark[0] !== "`" || !info.includes("`")) {
          fence = { char: mark[0]!, length: mark.length, startLine: index + 1 };
          isFenceLine = true;
        }
      }
    }
    const heading = fence || isFenceLine ? undefined : /^(#{2,3}) (.+)$/.exec(line);

    if (heading?.[1] === "##") {
      closeItem();
      const title = heading[2]?.trim() ?? "";
      const key = `${path}#${title}`;
      if (groups.some((existing) => existing.key === key)) {
        throw new Error(`Line ${index + 1}: duplicate group "${title}"`);
      }
      // An empty section lists the group directly under its review document.
      group = { key, source: path, title, label: title, section: "" };
      groups.push(group);
      continue;
    }
    if (heading?.[1] === "###") {
      closeItem();
      if (!group) throw new Error(`Line ${index + 1}: item heading outside of a "##" group`);
      const [id = "", ...titleParts] = (heading[2] ?? "").trim().split(/\s+/);
      if (!ITEM_ID.test(id) || titleParts.length === 0) {
        throw new Error(
          `Line ${index + 1}: item headings must read "### <ID> <标题>" with an ID such as A1 or login-3`,
        );
      }
      item = {
        draft: {
          id,
          group,
          title: titleParts.join(" "),
          fields: [],
          relatedText: [],
          line: index + 1,
          endLine: index + 1,
        },
        start: index,
        metaDone: false,
        body: [],
      };
      continue;
    }
    if (!item) continue;

    const meta = item.metaDone ? undefined : META.exec(line);
    if (meta) {
      const label = meta[1]?.trim() ?? "";
      const value = meta[2]?.trim() ?? "";
      const key = label.toLowerCase();
      if (SEVERITY_LABELS.has(key)) item.draft.severity = value || undefined;
      else if (DOCUMENT_LABELS.has(key)) item.draft.defaultDocument = value || undefined;
      else if (RELATED_LABELS.has(key)) item.draft.relatedText.push(value);
      else item.draft.fields.push({ label, value, line: index + 1 });
      item.draft.endLine = index + 1;
      continue;
    }
    // Blank lines between the heading and the metadata list are allowed; the first blank line
    // after metadata, or any other line, starts the body.
    if (!item.metaDone && !line.trim() && item.draft.endLine === item.draft.line) continue;
    item.metaDone = true;
    item.body.push(line);
    if (line.trim()) item.draft.endLine = index + 1;
  }
  if (fence) {
    throw new Error(`Line ${fence.startLine}: unclosed fenced code block`);
  }
  closeItem();
  return { groups, drafts };
}
