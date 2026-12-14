import { html, raw } from "hono/html";
import { formatTime } from "../../export.js";
import type { Workspace } from "../../project.js";
import type { AnchoredComment, Excerpt } from "../../render/excerpt.js";
import { renderSafeCodeHtmlText, renderSafeInlineHtmlText } from "../../render/inline-html.js";
import { docHref } from "../../render/markdown.js";
import type { ReviewItem } from "../../review/model.js";
import { ENTRY_LABELS, type Entry } from "../../store/entries.js";
import { ROLE_LABELS } from "../../store/users.js";
import type { FormState } from "../context.js";
import { awaitingChip, staleChip, type Html } from "../view.js";

export interface InlineCommentItem {
  entry: Entry;
  parsed: AnchoredComment;
  relocation?: { from: number; to: number };
  awaiting?: boolean;
}

export interface InlineReplyContext {
  path: string;
  line: number;
}

export interface ExcerptsViewParams {
  documentLabel: (workspace: Workspace, name: string) => string;
  excerpts: Excerpt[];
  workspace: Workspace;
  item: ReviewItem;
  commentAction: string;
  commentsByAnchor: Map<string, InlineCommentItem[]>;
  renderCommentBody: (body: string) => Html;
  renderInlineQuote?: (entry: Entry) => Html | string;
  renderInlineActions?: (entry: Entry, inlineContext: InlineReplyContext) => Html | string;
  inlineReplyTarget?: Entry;
  inlineReplySnippet?: string;
  canComment?: boolean;
  defaultNeedsReply?: boolean;
  form?: FormState;
  inlineError?: Html | string;
}

/** Referenced source lines with GitHub PR-style inline comment threads and composer template. */
export function renderExcerptsView({
  documentLabel,
  excerpts,
  workspace,
  item,
  commentAction,
  commentsByAnchor,
  renderCommentBody,
  renderInlineQuote,
  renderInlineActions,
  inlineReplyTarget,
  inlineReplySnippet,
  canComment = true,
  defaultNeedsReply = false,
  form,
  inlineError,
}: ExcerptsViewParams): Html {
  const renderInlineComposer = (
    path: string,
    lineNumber: number,
    value = "",
    errorHtml: Html | string = "",
    isTemplate = false,
    replyTarget?: Entry,
  ) => {
    const needsReplyChecked =
      !isTemplate && form?.kind === "comment" && form.needsReply !== undefined
        ? form.needsReply
        : defaultNeedsReply;
    return html`<div
      class="inline-composer"
      data-inline-composer
      data-anchor-path="${path}"
      data-anchor-line="${lineNumber || ""}"
    >
      <div class="inline-composer__head">
        <span>
          第 <span class="mono" data-inline-line-label>${lineNumber || ""}</span> 行评论
        </span>
      </div>
      <form
        method="post"
        action="${commentAction}"
        class="form inline-composer__form"
        data-ajax-detail
      >
        ${errorHtml}
        <input type="hidden" name="digest" value="${item.digest}" />
        <input type="hidden" name="anchorPath" value="${path}" />
        <input type="hidden" name="anchorLine" value="${lineNumber || ""}" />
        <input
          type="hidden"
          name="replyTo"
          value="${!isTemplate && replyTarget ? String(replyTarget.id) : ""}"
          data-reply-input
        />
        <div class="reply-banner" data-reply-banner ${!isTemplate && replyTarget ? "" : "hidden"}>
          <span class="reply-banner__text" data-reply-banner-text>
            ${
              !isTemplate && replyTarget
                ? `正在回复 ${replyTarget.author.displayName}（${ENTRY_LABELS[replyTarget.kind]} #${replyTarget.id}）${inlineReplySnippet ? `：${inlineReplySnippet}` : ""}`
                : ""
            }
          </span>
          <button type="button" class="reply-banner__clear" data-reply-clear aria-label="取消回复">
            ×
          </button>
        </div>
        <ui-field name="body">
          <ui-field-label class="sr-only">行内评论内容</ui-field-label>
          <span class="draft-status field-hint" data-inline-draft-status hidden></span>
          <ui-textarea auto-resize submit-shortcut="mod+enter">
            <textarea
              name="body"
              rows="2"
              required
              maxlength="5000"
              data-draft-key="${isTemplate ? "" : `comment:${item.id}:${path}:${lineNumber}`}"
              data-server-value="${!isTemplate && value ? "1" : "0"}"
              placeholder="输入行内评论或追问"
            >
${value}</textarea>
          </ui-textarea>
          <ui-field-error></ui-field-error>
        </ui-field>
        <div class="form-actions">
          <div class="form-actions__meta">
            <input type="hidden" name="needsReplyPresent" value="1" />
            <label class="comment-followup-check">
              <input
                type="checkbox"
                name="needsReply"
                value="1"
                data-needs-reply-checkbox
                ${needsReplyChecked ? "checked" : ""}
              />
              <span>标记为待回复</span>
            </label>
            <span class="field-hint">支持 Markdown 与 <code>文件:行号</code></span>
          </div>
          <div class="form-actions__right">
            <span class="char-count" data-inline-char-count aria-live="off"></span>
            <ui-button>
              <button type="button" data-variant="ghost" data-size="sm" data-inline-comment-cancel>
                取消
              </button>
            </ui-button>
            <ui-button>
              <button type="submit" data-variant="solid" data-size="sm">
                发表评论 <kbd class="kbd" data-mod-enter aria-hidden="true">⌘↵</kbd>
              </button>
            </ui-button>
          </div>
        </div>
      </form>
    </div>`;
  };

  return html`<section class="detail-section detail-block--sources" id="sources">
    <div class="section-head">
      <h2 class="section-title">原文对照</h2>
      ${
        canComment
          ? html`<span class="section-head__hint muted">悬停行首点击 + 添加行内评论</span>`
          : ""
      }
    </div>
    <div class="excerpts">
      ${excerpts.map((excerpt) => {
        const doc = workspace.resolve(excerpt.path);
        const fileLabel = documentLabel(workspace, excerpt.path);
        const fileHref = doc?.revision
          ? docHref(doc.revision.basePath, undefined, undefined, doc.revision.id)
          : docHref(excerpt.path);
        const baseDoc = doc?.revision
          ? workspace.documents.find((candidate) => candidate.path === doc.revision!.basePath)
          : doc;
        const changedRevs = doc?.revision
          ? (baseDoc?.revisions ?? []).filter((rev) => rev.id === doc.revision!.id && rev.changed)
          : (baseDoc?.revisions ?? []).filter((rev) => rev.changed);
        return html`<div class="excerpt" data-excerpt-path="${excerpt.path}">
          <div class="excerpt__head">
            <a class="excerpt__file" href="${fileHref}">${fileLabel}</a>
            ${changedRevs.map(
              (rev) =>
                html`<a
                  class="excerpt__diff"
                  href="${`/docs/view?${new URLSearchParams({ path: baseDoc?.path ?? excerpt.path, rev: rev.id, mode: "diff" })}`}"
                  >${rev.label} 变更对比</a
                >`,
            )}
          </div>
          ${excerpt.windows.map((window, index) => {
            const omittedFrom = (excerpt.windows[index - 1]?.end ?? 0) + 1;
            const gapHref = doc?.revision
              ? docHref(doc.revision.basePath, omittedFrom, window.start - 1, doc.revision.id)
              : docHref(excerpt.path, omittedFrom, window.start - 1);
            return html`${
                index
                  ? html`<a class="excerpt__gap" href="${gapHref}"
                      >省略第 ${omittedFrom}–${window.start - 1} 行（查看原文）</a
                    >`
                  : ""
              }
              <div class="excerpt__lines${canComment ? "" : " excerpt__lines--readonly"}">
                ${window.lines.map((line) => {
                  const anchorKey = `${excerpt.path}:${line.number}`;
                  const lineComments = commentsByAnchor.get(anchorKey) ?? [];
                  const hasOpenErrorForm =
                    form?.kind === "comment" &&
                    form.anchor?.path === excerpt.path &&
                    form.anchor?.line === line.number;
                  return html`<div
                      class="excerpt__line${line.hit ? " is-hit" : ""}${lineComments.length ? " has-comments" : ""}${hasOpenErrorForm ? " is-commenting" : ""}"
                      data-excerpt-line="${line.number}"
                    >
                      ${
                        canComment
                          ? html`<button
                              type="button"
                              class="excerpt__add-btn"
                              data-inline-comment-trigger
                              data-anchor-path="${excerpt.path}"
                              data-anchor-line="${line.number}"
                              aria-label="在 ${fileLabel} 第 ${line.number} 行添加评论"
                              title="添加行内评论"
                            >
                              <svg
                                viewBox="0 0 12 12"
                                width="11"
                                height="11"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                aria-hidden="true"
                              >
                                <path d="M6 2v8M2 6h8" />
                              </svg>
                            </button>`
                          : ""
                      }
                      <span class="excerpt__number">${line.number}</span
                      ><span class="excerpt__text"
                        >${
                          line.code
                            ? line.text
                            : raw(
                                line.indentedCode
                                  ? renderSafeCodeHtmlText(line.text)
                                  : renderSafeInlineHtmlText(line.text),
                              )
                        }</span
                      >
                      ${
                        lineComments.length
                          ? canComment
                            ? html`<button
                                type="button"
                                class="excerpt__comment-badge"
                                data-inline-comment-trigger
                                data-anchor-path="${excerpt.path}"
                                data-anchor-line="${line.number}"
                                aria-label="第 ${line.number} 行共 ${lineComments.length} 条评论，点击回复"
                                title="第 ${line.number} 行共 ${lineComments.length} 条评论，点击回复"
                              >
                                <svg
                                  viewBox="0 0 16 16"
                                  width="11"
                                  height="11"
                                  fill="none"
                                  stroke="currentColor"
                                  stroke-width="1.8"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
                                  />
                                </svg>
                                <span>${lineComments.length}</span>
                              </button>`
                            : html`<span
                                class="excerpt__comment-badge"
                                title="第 ${line.number} 行共 ${lineComments.length} 条评论"
                              >
                                <span>${lineComments.length}</span>
                              </span>`
                          : ""
                      }
                    </div>
                    ${
                      lineComments.length
                        ? html`<div class="inline-thread" data-inline-thread="${anchorKey}">
                            <div class="inline-thread__head">
                              <span class="inline-thread__title">
                                <span class="inline-thread__dot" aria-hidden="true"></span>
                                行内讨论 · 第 ${line.number} 行
                              </span>
                              <span class="inline-thread__count mono"
                                >${lineComments.length} 条</span
                              >
                            </div>
                            <ol class="inline-thread__list">
                              ${lineComments.map(
                                ({ entry, parsed, relocation, awaiting }) =>
                                  html`<li
                                    id="inline-entry-${entry.id}"
                                    class="inline-thread__item${awaiting ? " inline-thread__item--awaiting" : ""}"
                                  >
                                    <ui-avatar class="inline-thread__avatar" aria-hidden="true">
                                      <ui-avatar-fallback
                                        >${Array.from(entry.author.displayName)[0] ?? ""}</ui-avatar-fallback
                                      >
                                    </ui-avatar>
                                    <div class="inline-thread__main">
                                      <div class="inline-thread__meta">
                                        <span class="entry__id mono">#${entry.id}</span>
                                        <span class="entry__author"
                                          >${entry.author.displayName}</span
                                        >
                                        <span class="tag tag--role"
                                          >${ROLE_LABELS[entry.author.role]}</span
                                        >
                                        ${awaiting ? awaitingChip() : ""}
                                        <span class="muted">${formatTime(entry.createdAt)}</span>
                                        ${
                                          relocation
                                            ? html`<span
                                                class="tag tag--relocated mono"
                                                title="原文已变动，已按上下文自动重定位"
                                                >原 :${relocation.from} → 现 :${relocation.to}</span
                                              >`
                                            : ""
                                        }
                                        ${entry.itemDigest !== item.digest ? staleChip("基于历史版本") : ""}
                                        ${
                                          renderInlineActions
                                            ? renderInlineActions(entry, {
                                                path: excerpt.path,
                                                line: line.number,
                                              })
                                            : ""
                                        }
                                      </div>
                                      ${renderInlineQuote ? renderInlineQuote(entry) : ""}
                                      <div class="prose inline-thread__body">
                                        ${renderCommentBody(parsed.body)}
                                      </div>
                                    </div>
                                  </li>`,
                              )}
                            </ol>
                            ${
                              !canComment
                                ? ""
                                : hasOpenErrorForm
                                  ? renderInlineComposer(
                                      excerpt.path,
                                      line.number,
                                      form.body,
                                      inlineError,
                                      false,
                                      inlineReplyTarget,
                                    )
                                  : html`<div class="inline-thread__foot">
                                      <button
                                        type="button"
                                        class="inline-thread__reply-btn"
                                        data-inline-comment-trigger
                                        data-anchor-path="${excerpt.path}"
                                        data-anchor-line="${line.number}"
                                      >
                                        回复
                                      </button>
                                    </div>`
                            }
                          </div>`
                        : canComment && hasOpenErrorForm
                          ? renderInlineComposer(
                              excerpt.path,
                              line.number,
                              form.body,
                              inlineError,
                              false,
                              inlineReplyTarget,
                            )
                          : ""
                    }`;
                })}
              </div>`;
          })}
        </div>`;
      })}
    </div>
    ${
      canComment
        ? html`<template id="inline-comment-template">
            ${renderInlineComposer("", 0, "", html``, true)}
          </template>`
        : ""
    }
  </section>`;
}
