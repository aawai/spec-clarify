import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { STATUS_LABELS, type ItemStatus } from "../clarification.js";
import { ROLE_LABELS, type User } from "../store/users.js";
import { CLIENT_SCRIPT, STYLESHEETS } from "./style.js";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export type NavSection = "items" | "docs" | "account";

const STATUS_TONES: Record<ItemStatus, string> = {
  open: "tag--open",
  clarified: "tag--clarified",
  stale: "tag--stale",
};

const SEVERITY_TONES = ["tag--sev-0", "tag--sev-1", "tag--sev-2"];

export function statusChip(status: ItemStatus): Html {
  return html`<span class="tag ${STATUS_TONES[status]}"
    ><span class="tag__dot" aria-hidden="true"></span>${STATUS_LABELS[status]}</span
  >`;
}

export function awaitingChip(): Html {
  return html`<span class="tag tag--awaiting"
    ><span class="tag__dot" aria-hidden="true"></span>待回复</span
  >`;
}

export function appliedChip(): Html {
  return html`<span class="tag tag--applied">已落地</span>`;
}

export function severityChip(severity: string, scale: readonly string[]): Html {
  const rank = scale.indexOf(severity);
  const tone = (rank >= 0 ? SEVERITY_TONES[rank] : undefined) ?? "tag--sev-3";
  return html`<span class="tag ${tone}">${severity}</span>`;
}

export function staleChip(label: string): Html {
  return html`<span class="tag tag--stale">${label}</span>`;
}

export function progressBar(done: number, total: number, label?: string, awaitingDone = 0): Html {
  const safeTotal = Math.max(total, 1);
  const totalPercent = total ? Math.round((done / total) * 100) : 0;
  const awaitingCount = Math.max(0, Math.min(done, awaitingDone));
  const readyDone = done - awaitingCount;
  const readyPercent = total ? Math.round((readyDone / total) * 100) : 0;
  const outputText =
    awaitingCount > 0 ? `${done}/${total}（含 ${awaitingCount} 待回复）` : `${done}/${total}`;
  const legendTitle =
    awaitingCount > 0
      ? `已完成 ${done} / ${total}（${totalPercent}%）：其中 ${readyDone} 条无待回复，${awaitingCount} 条存在待回复追问`
      : `已完成 ${done} / ${total}（${totalPercent}%）`;
  return html`<ui-progress
    class="${label ? "progress-bar--md" : "progress-bar--sm"}"
    value="${readyDone}"
    max="${safeTotal}"
    title="${legendTitle}"
    ${label ? "" : html`aria-hidden="true"`}
  >
    ${
      label
        ? html`<ui-progress-label>${label}</ui-progress-label>
            <ui-progress-value>${outputText}</ui-progress-value>`
        : ""
    }
    <ui-progress-track>
      ${
        awaitingCount > 0
          ? html`<div class="progress-bar__awaiting" style="width: ${totalPercent}%"></div>`
          : ""
      }
      <ui-progress-indicator style="width: ${readyPercent}%"></ui-progress-indicator>
    </ui-progress-track>
  </ui-progress>`;
}

export function alert(
  tone: "danger" | "accent" | "success",
  title: string,
  description?: Html | string,
): Html {
  return html`<div class="alert alert--${tone}" role="${tone === "danger" ? "alert" : "status"}">
    <p class="alert__title">${title}</p>
    ${description ? html`<div class="alert__description">${description}</div>` : ""}
  </div>`;
}

export function emptyState(message: string, action?: { href: string; label: string }): Html {
  return html`<div class="empty-state">
    <p>${message}</p>
    ${action ? html`<ui-button><a href="${action.href}">${action.label}</a></ui-button>` : ""}
  </div>`;
}

export interface LayoutOptions {
  siteTitle: string;
  pageTitle: string;
  active?: NavSection;
  user?: User;
  hideHeader?: boolean;
  /** Page kind for responsive Master-Detail visibility (`list` | `item` | `docs` | `doc` | `account`). */
  pageKind?: string;
  /** Optional compact inline progress widget shown in the top rail on triage pages. */
  headerProgress?: Html;
  /** Internal dev-only boot ID for SSE live reload. */
  devReloadId?: string;
}

export function layout(options: LayoutOptions, body: Html): Html {
  const {
    siteTitle,
    pageTitle,
    active,
    user,
    hideHeader = false,
    pageKind = "",
    headerProgress,
    devReloadId,
  } = options;
  const navLink = (section: NavSection, href: string, label: string) =>
    html`<a
      class="top-nav__link"
      href="${href}"
      ${active === section ? html`aria-current="page"` : ""}
      >${label}</a
    >`;

  return html`<!doctype html>
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <title>${pageTitle} · ${siteTitle}</title>
        ${STYLESHEETS.map((sheet) => html`<link rel="stylesheet" href="${sheet.href}" />`)}
        <script type="module" src="${CLIENT_SCRIPT.href}" data-spec-clarify-client></script>
      </head>
      <body data-page="${pageKind}" ${devReloadId ? html` data-dev-reload="${devReloadId}"` : ""}>
        ${
          hideHeader
            ? html`<main class="app-main app-main--bare">${body}</main>`
            : html`<header class="top-rail">
                  <div class="top-rail__left">
                    <a class="brand" href="/">
                      <span class="brand__mark" aria-hidden="true">SC</span>
                      <span class="brand__title">${siteTitle}</span>
                    </a>
                    ${
                      user
                        ? html`<span class="top-rail__slash" aria-hidden="true">/</span>
                            <nav class="top-nav" aria-label="主导航">
                              ${navLink("items", "/", "审校队列")}
                              ${navLink("docs", "/docs", "项目文档")}
                            </nav>`
                        : ""
                    }
                  </div>
                  ${
                    user
                      ? html`<div class="top-rail__right">
                          ${headerProgress ?? ""}
                          <ui-tooltip class="rail-export">
                            <ui-tooltip-trigger>
                              <a
                                class="rail-action"
                                data-variant="ghost"
                                data-size="sm"
                                href="/export.md"
                                title="导出全项目所有条目的当前状态与完整历史（Markdown 格式，不受筛选条件影响）"
                                >导出</a
                              >
                            </ui-tooltip-trigger>
                            <ui-tooltip-content side="bottom"
                              >导出全项目所有条目的当前状态与完整历史（不受筛选条件影响）</ui-tooltip-content
                            >
                          </ui-tooltip>
                          <ui-dialog id="shortcuts-dialog" class="rail-shortcuts">
                            <ui-dialog-trigger>
                              <button
                                type="button"
                                class="icon-btn"
                                data-variant="ghost"
                                aria-label="快捷键说明"
                                title="键盘快捷键（?）"
                              >
                                ?
                              </button>
                            </ui-dialog-trigger>
                            <ui-dialog-backdrop hidden></ui-dialog-backdrop>
                            <ui-dialog-content hidden>
                              <div class="dialog-head">
                                <div>
                                  <ui-dialog-title>键盘快捷键</ui-dialog-title>
                                  <ui-dialog-description
                                    >非输入状态下可直接按键触发，加速批量审校与连续澄清。</ui-dialog-description
                                  >
                                </div>
                                <ui-dialog-close>
                                  <button
                                    type="button"
                                    class="icon-btn"
                                    data-variant="ghost"
                                    aria-label="关闭快捷键说明"
                                  >
                                    ×
                                  </button>
                                </ui-dialog-close>
                              </div>
                              <div class="shortcut-sections">
                                <div class="shortcut-group">
                                  <h3 class="shortcut-group__title">队列导航</h3>
                                  <dl class="shortcut-list">
                                    <dt><kbd class="kbd">/</kbd></dt>
                                    <dd>聚焦搜索框</dd>
                                    <dt><kbd class="kbd">J</kbd><kbd class="kbd">K</kbd></dt>
                                    <dd>在队列中上下移动，按 <kbd class="kbd">Enter</kbd> 切换</dd>
                                    <dt><kbd class="kbd">P</kbd><kbd class="kbd">N</kbd></dt>
                                    <dd>直接切换上一条 / 下一条</dd>
                                  </dl>
                                </div>
                                <div class="shortcut-group">
                                  <h3 class="shortcut-group__title">签审定稿</h3>
                                  <dl class="shortcut-list">
                                    <dt><kbd class="kbd">C</kbd></dt>
                                    <dd>展开并聚焦澄清或评论框</dd>
                                    <dt><kbd class="kbd" data-mod-enter>⌘↵</kbd></dt>
                                    <dd>提交澄清并进入下一条（Win/Linux 为 Ctrl+Enter）</dd>
                                    <dt><kbd class="kbd">?</kbd></dt>
                                    <dd>打开此快捷键说明</dd>
                                  </dl>
                                </div>
                              </div>
                              <div class="dialog-foot">
                                <ui-dialog-close>
                                  <button type="button" data-variant="solid" data-size="sm">
                                    关闭
                                  </button>
                                </ui-dialog-close>
                              </div>
                            </ui-dialog-content>
                          </ui-dialog>
                          <span class="top-rail__sep" aria-hidden="true"></span>
                          <ui-button>
                            <a
                              class="rail-account user-menu__account"
                              data-variant="ghost"
                              data-size="sm"
                              href="/account"
                              ${active === "account" ? html`aria-current="page"` : ""}
                              >${user.displayName}<span class="user-menu__role"
                                >· ${ROLE_LABELS[user.role]}</span
                              ></a
                            >
                          </ui-button>
                          <form method="post" action="/logout" class="rail-logout-form">
                            <ui-button>
                              <button type="submit" data-variant="ghost" data-size="sm">
                                退出登录
                              </button>
                            </ui-button>
                          </form>
                        </div>`
                      : ""
                  }
                </header>
                <main class="app-stage">${body}</main>`
        }
      </body>
    </html>`;
}
