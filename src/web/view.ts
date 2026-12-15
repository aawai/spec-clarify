import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { STATUS_LABELS, type ItemStatus } from "../clarification.js";
import { formatTime } from "../export.js";
import { isAdmin, ROLE_LABELS, type User } from "../store/users.js";
import { formatRelativeTime } from "./relative-time.js";
import { CLIENT_SCRIPT, PRELOAD_FONT_HREFS, STYLESHEETS } from "./style.js";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export type NavSection = "items" | "docs" | "activity" | "account" | "admin";

export const THEME_COOKIE = "spec_clarify_theme";
export const COLOR_SCHEMES = ["system", "light", "dark"] as const;
export type ColorSchemePreference = (typeof COLOR_SCHEMES)[number];

export function parseColorScheme(value: string | undefined): ColorSchemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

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

export function queueAwaitingFlag(): Html {
  return html`<span class="queue-flag queue-flag--awaiting" title="待回复"
    ><span class="queue-flag__dot" aria-hidden="true"></span>待回复</span
  >`;
}

export function queueAppliedFlag(): Html {
  return html`<span class="queue-flag queue-flag--applied" title="已落地" aria-label="已落地"
    >✓</span
  >`;
}

export function timeTag(iso: string, opts?: { className?: string; now?: Date }): Html {
  const abs = formatTime(iso);
  const rel = formatRelativeTime(iso, opts?.now, abs);
  return html`<time
    ${opts?.className ? html`class="${opts.className}"` : ""}
    datetime="${iso}"
    title="${abs}"
    data-relative-time="${iso}"
    data-abs-time="${abs}"
    >${rel}</time
  >`;
}

export function severityChip(severity: string, scale: readonly string[]): Html {
  const rank = scale.indexOf(severity);
  const tone = (rank >= 0 ? SEVERITY_TONES[rank] : undefined) ?? "tag--sev-3";
  return html`<span class="tag ${tone}">${severity}</span>`;
}

export function staleChip(label: string): Html {
  return html`<span class="tag tag--stale">${label}</span>`;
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

export function emptyState(
  message: string,
  action?: { href: string; label: string },
  detail?: string,
): Html {
  return html`<div class="empty-state">
    <p>${message}</p>
    ${detail ? html`<p class="muted">${detail}</p>` : ""}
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
  /** Preferred color scheme from cookie (`system` | `light` | `dark`). */
  colorScheme?: ColorSchemePreference;
  /** Internal dev-only boot ID for SSE live reload. */
  devReloadId?: string;
}

function themeToggleTitle(colorScheme: ColorSchemePreference): string {
  const label = colorScheme === "dark" ? "深色" : colorScheme === "light" ? "浅色" : "跟随系统";
  return `外观：${label}（点击切换主题）`;
}

function themeToggle(colorScheme: ColorSchemePreference): Html {
  return html`<ui-button class="rail-theme">
    <button
      type="button"
      class="icon-btn theme-trigger"
      data-variant="ghost"
      data-theme-toggle
      data-theme-current="${colorScheme}"
      aria-label="切换主题"
      title="${themeToggleTitle(colorScheme)}"
    >
      <svg
        class="theme-icon"
        data-theme-icon="system"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8" />
        <path d="M12 16v4" />
      </svg>
      <svg
        class="theme-icon"
        data-theme-icon="light"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="m4.93 4.93 1.41 1.41" />
        <path d="m17.66 17.66 1.41 1.41" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m6.34 17.66-1.41 1.41" />
        <path d="m19.07 4.93-1.41 1.41" />
      </svg>
      <svg
        class="theme-icon"
        data-theme-icon="dark"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
      </svg>
    </button>
  </ui-button>`;
}

function imageViewerDialog(): Html {
  return html`<ui-dialog id="image-viewer-dialog" class="image-viewer-dialog">
    <ui-dialog-backdrop hidden></ui-dialog-backdrop>
    <ui-dialog-content class="image-viewer" initial-focus="content" hidden>
      <div class="image-viewer__bar">
        <div class="image-viewer__meta">
          <ui-dialog-title class="image-viewer__title" data-viewer-title>图片预览</ui-dialog-title>
          <span class="image-viewer__path mono" data-viewer-path hidden></span>
          <span class="image-viewer__counter mono" data-viewer-counter hidden></span>
        </div>
        <div class="image-viewer__tools">
          <div class="image-viewer__zoom-group" role="group" aria-label="缩放控制">
            <button
              type="button"
              class="icon-btn image-viewer__btn"
              data-variant="ghost"
              data-viewer-zoom-out
              aria-label="缩小"
              title="缩小（-）"
            >
              −
            </button>
            <button
              type="button"
              class="image-viewer__text-btn mono"
              data-viewer-zoom-reset
              aria-label="重置缩放"
              title="适应窗口（0）"
            >
              100%
            </button>
            <button
              type="button"
              class="icon-btn image-viewer__btn"
              data-variant="ghost"
              data-viewer-zoom-in
              aria-label="放大"
              title="放大（+）"
            >
              +
            </button>
          </div>
          <button
            type="button"
            class="image-viewer__text-btn"
            data-viewer-fit-toggle
            aria-label="切换原始尺寸与适应窗口"
            title="切换 1:1 原始尺寸 / 适应窗口（1）"
          >
            1:1
          </button>
          <button
            type="button"
            class="image-viewer__text-btn"
            data-viewer-bg-toggle
            aria-label="切换图片背景衬底"
            title="切换浅色 / 深色衬底"
          >
            浅色衬底
          </button>
          <a
            class="image-viewer__text-btn image-viewer__link"
            data-viewer-open
            href="#"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="在新标签页打开原图"
            title="在新标签页打开原图"
            >新标签页</a
          >
          <a
            class="image-viewer__text-btn image-viewer__link"
            data-viewer-download
            href="#"
            aria-label="下载原图"
            title="下载原图"
            hidden
            >下载</a
          >
          <ui-dialog-close>
            <button
              type="button"
              class="icon-btn image-viewer__close"
              data-variant="ghost"
              aria-label="关闭图片查看器"
              title="关闭（Esc）"
            >
              ×
            </button>
          </ui-dialog-close>
        </div>
      </div>
      <div class="image-viewer__stage" data-viewer-stage data-canvas-bg="light">
        <button
          type="button"
          class="image-viewer__nav image-viewer__nav--prev"
          data-viewer-prev
          aria-label="上一张"
          title="上一张（←）"
          hidden
        >
          ‹
        </button>
        <div class="image-viewer__canvas">
          <img class="image-viewer__img" data-viewer-img alt="" draggable="false" />
        </div>
        <div class="image-viewer__status" data-viewer-loading hidden>正在加载图片…</div>
        <div class="image-viewer__status image-viewer__status--error" data-viewer-error hidden>
          <span>图片加载失败</span>
          <a
            class="image-viewer__error-link"
            data-viewer-error-open
            href="#"
            target="_blank"
            rel="noopener noreferrer"
            >在新标签页尝试打开</a
          >
        </div>
        <button
          type="button"
          class="image-viewer__nav image-viewer__nav--next"
          data-viewer-next
          aria-label="下一张"
          title="下一张（→）"
          hidden
        >
          ›
        </button>
      </div>
      <div class="image-viewer__hint" aria-hidden="true">
        <span
          >滚轮缩放 · 拖拽平移 · 双击切换 1:1 · <kbd class="kbd">←</kbd
          ><kbd class="kbd">→</kbd> 切换 · <kbd class="kbd">Esc</kbd> 关闭</span
        >
      </div>
    </ui-dialog-content>
  </ui-dialog>`;
}

function confirmDialog(): Html {
  return html`<ui-dialog id="confirm-dialog" class="confirm-dialog">
    <ui-dialog-backdrop hidden></ui-dialog-backdrop>
    <ui-dialog-content hidden>
      <div class="dialog-head">
        <div>
          <ui-dialog-title data-confirm-title>请确认操作</ui-dialog-title>
        </div>
        <ui-dialog-close>
          <button type="button" class="icon-btn" data-variant="ghost" aria-label="关闭">×</button>
        </ui-dialog-close>
      </div>
      <p class="confirm-dialog__message" data-confirm-message></p>
      <div class="confirm-dialog__actions">
        <ui-dialog-close>
          <ui-button>
            <button type="button" data-variant="ghost" data-size="sm" data-confirm-cancel>
              取消
            </button>
          </ui-button>
        </ui-dialog-close>
        <ui-button>
          <button type="button" data-variant="solid" data-size="sm" data-confirm-accept>
            确认
          </button>
        </ui-button>
      </div>
    </ui-dialog-content>
  </ui-dialog>`;
}

function itemPreviewCard(): Html {
  return html`<ui-hover-card
    id="item-preview-card"
    class="ref-preview-card item-preview-card"
    delay="220"
    close-delay="180"
  >
    <ui-hover-card-content
      class="ref-preview item-preview"
      aria-label="条目摘要预览"
      side="bottom"
      align="start"
      side-offset="6"
      collision-padding="12"
      keep-mounted
      hidden
    >
      <div class="ref-preview__head">
        <div class="ref-preview__meta">
          <span class="tag tag--id mono" data-item-preview-id></span>
          <span class="item-preview__status" data-item-preview-status></span>
          <span class="item-preview__sev" data-item-preview-sev hidden></span>
        </div>
        <a class="ref-preview__open" data-item-preview-open href="#">查看详情 ↗</a>
      </div>
      <div class="item-preview__content" data-item-preview-body></div>
    </ui-hover-card-content>
  </ui-hover-card>`;
}

function commandPaletteDialog(): Html {
  return html`<ui-dialog id="command-palette" class="command-palette-dialog">
    <ui-dialog-backdrop hidden></ui-dialog-backdrop>
    <ui-dialog-content class="command-palette" initial-focus="#command-palette-input" hidden>
      <ui-dialog-title class="sr-only">快速跳转命令面板</ui-dialog-title>
      <div class="command-palette__search">
        <svg
          viewBox="0 0 24 24"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id="command-palette-input"
          type="search"
          class="command-palette__input"
          placeholder="搜索条目编号、标题、分组、文档或快捷操作…"
          autocomplete="off"
          spellcheck="false"
          aria-label="搜索条目、文档或快捷操作"
          aria-autocomplete="list"
          aria-controls="command-palette-list"
          data-command-input
        />
        <kbd class="kbd" aria-hidden="true">Esc</kbd>
      </div>
      <div
        id="command-palette-list"
        class="command-palette__list"
        role="listbox"
        aria-label="搜索结果"
        data-command-list
      ></div>
      <div class="command-palette__foot" aria-hidden="true">
        <span><kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> 选择</span>
        <span><kbd class="kbd">↵</kbd> 打开</span>
        <span><kbd class="kbd">Esc</kbd> 关闭</span>
      </div>
    </ui-dialog-content>
  </ui-dialog>`;
}

function refPreviewCard(): Html {
  return html`<ui-hover-card
    id="ref-preview-card"
    class="ref-preview-card"
    delay="220"
    close-delay="180"
  >
    <ui-hover-card-content
      class="ref-preview"
      aria-label="原文预览"
      side="bottom"
      align="start"
      side-offset="6"
      collision-padding="12"
      keep-mounted
      hidden
    >
      <div class="ref-preview__head">
        <div class="ref-preview__meta">
          <span class="ref-preview__title" data-ref-preview-title></span>
          <span class="ref-preview__rev" data-ref-preview-rev hidden></span>
          <span class="ref-preview__range mono" data-ref-preview-range></span>
        </div>
        <a class="ref-preview__open" data-ref-preview-open href="#">查看原文 ↗</a>
      </div>
      <div class="ref-preview__body" data-ref-preview-body></div>
    </ui-hover-card-content>
  </ui-hover-card>`;
}

export function layout(options: LayoutOptions, body: Html): Html {
  const {
    siteTitle,
    pageTitle,
    active,
    user,
    hideHeader = false,
    pageKind = "",
    colorScheme = "system",
    devReloadId,
  } = options;
  const colorSchemeMeta = colorScheme === "system" ? "light dark" : colorScheme;
  const navLink = (section: NavSection, href: string, label: string, secondary = false) =>
    html`<a
      class="${secondary ? "top-nav__link top-nav__link--secondary" : "top-nav__link"}"
      href="${href}"
      ${active === section ? html`aria-current="page"` : ""}
      >${label}</a
    >`;

  return html`<!doctype html>
    <html lang="zh-CN" data-color-scheme="${colorScheme}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <meta name="color-scheme" content="${colorSchemeMeta}" />
        <title>${pageTitle} · ${siteTitle}</title>
        <link
          rel="icon"
          type="image/svg+xml"
          href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23111111'/%3E%3Ctext x='16' y='21.5' text-anchor='middle' fill='%23ffffff' font-family='ui-monospace,monospace' font-size='14' font-weight='700'%3ESC%3C/text%3E%3C/svg%3E"
        />
        ${PRELOAD_FONT_HREFS.map(
          (href) =>
            html`<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin />`,
        )}
        ${STYLESHEETS.map((sheet) => html`<link rel="stylesheet" href="${sheet.href}" />`)}
        <script type="module" src="${CLIENT_SCRIPT.href}" data-spec-clarify-client></script>
      </head>
      <body
        data-page="${pageKind}"
        ${user ? html` data-user-id="${user.id}"` : ""}
        ${devReloadId ? html` data-dev-reload="${devReloadId}"` : ""}
      >
        <ui-preferences data-color-scheme-host>
          ${
            hideHeader
              ? html`<main class="app-main app-main--bare">
                  <div class="bare-theme">${themeToggle(colorScheme)}</div>
                  ${body}
                </main>`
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
                                ${navLink("items", "/", "待澄清项")}
                                ${navLink("docs", "/docs", "项目文档")}
                                ${navLink("activity", "/activity", "最近动态", true)}
                                ${isAdmin(user.role) ? navLink("admin", "/admin/users", "管理后台", true) : ""}
                              </nav>`
                          : ""
                      }
                    </div>
                    ${
                      user
                        ? html`<div class="top-rail__right">
                            <button
                              type="button"
                              class="rail-cmd-trigger"
                              data-command-palette-trigger
                              aria-label="快速跳转命令面板"
                              title="快速跳转（⌘K / Ctrl+K）"
                            >
                              <span class="rail-cmd-trigger__label">跳转</span>
                              <kbd class="kbd" data-mod-k aria-hidden="true">⌘K</kbd>
                            </button>
                            <ui-menu class="rail-export">
                              <ui-menu-trigger>
                                <button
                                  type="button"
                                  class="rail-action"
                                  data-variant="ghost"
                                  data-size="sm"
                                  title="导出全项目澄清记录（不受筛选条件影响）"
                                >
                                  导出
                                </button>
                              </ui-menu-trigger>
                              <ui-menu-content side="bottom" align="end" hidden>
                                <ui-menu-item
                                  ><a href="/export.md">Markdown（表格摘要）</a></ui-menu-item
                                >
                                <ui-menu-item
                                  ><a href="/export.md?mode=full"
                                    >Markdown（含原问题）</a
                                  ></ui-menu-item
                                >
                                <ui-menu-item
                                  ><a href="/export.json">JSON（结构化数据）</a></ui-menu-item
                                >
                                <ui-menu-item
                                  ><a href="/export.csv">CSV（表格 / Excel）</a></ui-menu-item
                                >
                                <ui-menu-item
                                  ><a href="/export.html">HTML（离线归档报告）</a></ui-menu-item
                                >
                              </ui-menu-content>
                            </ui-menu>
                            <noscript><a class="rail-action" href="/export.md">导出</a></noscript>
                            <ui-menu class="rail-mobile-menu">
                              <ui-menu-trigger>
                                <button
                                  type="button"
                                  class="icon-btn"
                                  data-variant="ghost"
                                  aria-label="更多功能"
                                  title="更多功能"
                                >
                                  ⋯
                                </button>
                              </ui-menu-trigger>
                              <ui-menu-content side="bottom" align="end" hidden>
                                <ui-menu-item><a href="/activity">最近动态</a></ui-menu-item>
                                ${
                                  isAdmin(user.role)
                                    ? html`<ui-menu-item
                                        ><a href="/admin/users">管理后台</a></ui-menu-item
                                      >`
                                    : ""
                                }
                                <ui-menu-item><a href="/export.md">导出全部记录</a></ui-menu-item>
                                <ui-menu-item
                                  ><a href="/export.html">导出离线 HTML 报告</a></ui-menu-item
                                >
                                <ui-menu-item><a href="/account">账号与外观</a></ui-menu-item>
                                <ui-menu-separator></ui-menu-separator>
                                <ui-menu-item
                                  value="logout"
                                  data-logout-trigger
                                  data-agent-confirm="退出当前登录会话"
                                >
                                  退出登录
                                </ui-menu-item>
                              </ui-menu-content>
                            </ui-menu>
                            <span class="top-rail__sep" aria-hidden="true"></span>
                            <ui-menu class="rail-account-menu" data-account-menu>
                              <ui-menu-trigger>
                                <button
                                  type="button"
                                  class="rail-account user-menu__account"
                                  data-variant="ghost"
                                  data-size="sm"
                                  aria-label="账号与外观菜单"
                                  ${active === "account" ? html`aria-current="page"` : ""}
                                >
                                  ${user.displayName}<span class="user-menu__role"
                                    >· ${ROLE_LABELS[user.role]}</span
                                  >
                                </button>
                              </ui-menu-trigger>
                              <ui-menu-content side="bottom" align="end" hidden>
                                <ui-menu-item><a href="/account">账号与令牌</a></ui-menu-item>
                                ${
                                  pageKind === "list" || pageKind === "item"
                                    ? html`<ui-menu-item value="shortcuts" data-open-shortcuts>
                                        快捷键说明（?）
                                      </ui-menu-item>`
                                    : ""
                                }
                                <ui-menu-separator></ui-menu-separator>
                                <ui-menu-item
                                  value="theme-system"
                                  class="rail-theme-option"
                                  data-theme-option="system"
                                  role="menuitemradio"
                                  aria-checked="${colorScheme === "system" ? "true" : "false"}"
                                  ${colorScheme === "system" ? html`data-active="true"` : ""}
                                >
                                  <span>外观：跟随系统</span>
                                  <span class="rail-theme-option__mark" aria-hidden="true">✓</span>
                                </ui-menu-item>
                                <ui-menu-item
                                  value="theme-light"
                                  class="rail-theme-option"
                                  data-theme-option="light"
                                  role="menuitemradio"
                                  aria-checked="${colorScheme === "light" ? "true" : "false"}"
                                  ${colorScheme === "light" ? html`data-active="true"` : ""}
                                >
                                  <span>外观：浅色</span>
                                  <span class="rail-theme-option__mark" aria-hidden="true">✓</span>
                                </ui-menu-item>
                                <ui-menu-item
                                  value="theme-dark"
                                  class="rail-theme-option"
                                  data-theme-option="dark"
                                  role="menuitemradio"
                                  aria-checked="${colorScheme === "dark" ? "true" : "false"}"
                                  ${colorScheme === "dark" ? html`data-active="true"` : ""}
                                >
                                  <span>外观：深色</span>
                                  <span class="rail-theme-option__mark" aria-hidden="true">✓</span>
                                </ui-menu-item>
                                <ui-menu-separator></ui-menu-separator>
                                <ui-menu-item
                                  value="logout"
                                  data-logout-trigger
                                  data-agent-confirm="退出当前登录会话"
                                >
                                  退出登录
                                </ui-menu-item>
                              </ui-menu-content>
                            </ui-menu>
                            <form
                              id="rail-logout-form"
                              method="post"
                              action="/logout"
                              hidden
                            ></form>
                            <noscript>
                              <form method="post" action="/logout" class="rail-logout-form">
                                <button type="submit" class="rail-action">退出登录</button>
                              </form>
                            </noscript>
                          </div>`
                        : html`<div class="top-rail__right">${themeToggle(colorScheme)}</div>`
                    }
                  </header>
                  <main class="app-stage">${body}</main>
                  <div
                    id="sr-announcer"
                    class="sr-only"
                    aria-live="polite"
                    aria-atomic="true"
                  ></div>
                  ${
                    user
                      ? html`<ui-toast-region
                            id="app-toast-region"
                            class="app-toast-region"
                            aria-label="通知"
                          >
                            <template>
                              <ui-toast>
                                <div class="app-toast__body">
                                  <ui-toast-title></ui-toast-title>
                                  <ui-toast-description></ui-toast-description>
                                </div>
                                <div class="app-toast__actions">
                                  <ui-toast-action><button type="button"></button></ui-toast-action>
                                  <ui-toast-close
                                    ><button type="button" aria-label="关闭通知">
                                      ×
                                    </button></ui-toast-close
                                  >
                                </div>
                              </ui-toast>
                            </template>
                          </ui-toast-region>
                          ${imageViewerDialog()}${confirmDialog()}${refPreviewCard()}${itemPreviewCard()}${commandPaletteDialog()}${
                            pageKind === "list" || pageKind === "item"
                              ? html`<ui-dialog id="shortcuts-dialog" class="rail-shortcuts">
                                  <ui-dialog-backdrop hidden></ui-dialog-backdrop>
                                  <ui-dialog-content hidden>
                                    <div class="dialog-head">
                                      <div>
                                        <ui-dialog-title>快捷键</ui-dialog-title>
                                      </div>
                                      <ui-dialog-close>
                                        <button
                                          type="button"
                                          class="icon-btn"
                                          data-variant="ghost"
                                          aria-label="关闭"
                                        >
                                          ×
                                        </button>
                                      </ui-dialog-close>
                                    </div>
                                    <div class="shortcut-sections">
                                      <div class="shortcut-group">
                                        <h3 class="shortcut-group__title">条目导航</h3>
                                        <dl class="shortcut-list">
                                          <dt><kbd class="kbd" data-mod-k>⌘K</kbd></dt>
                                          <dd>打开全局快速跳转命令面板</dd>
                                          <dt><kbd class="kbd">/</kbd></dt>
                                          <dd>聚焦搜索框</dd>
                                          <dt><kbd class="kbd">J</kbd><kbd class="kbd">K</kbd></dt>
                                          <dd>
                                            上下移动条目，按 <kbd class="kbd">Enter</kbd> 打开
                                          </dd>
                                          <dt><kbd class="kbd">P</kbd><kbd class="kbd">N</kbd></dt>
                                          <dd>切换上一条 / 下一条</dd>
                                          <dt><kbd class="kbd">[</kbd></dt>
                                          <dd>收起 / 展开左侧队列（沉浸阅读）</dd>
                                        </dl>
                                      </div>
                                      <div class="shortcut-group">
                                        <h3 class="shortcut-group__title">澄清与操作</h3>
                                        <dl class="shortcut-list">
                                          <dt><kbd class="kbd">C</kbd></dt>
                                          <dd>聚焦澄清或评论框</dd>
                                          <dt><kbd class="kbd">R</kbd></dt>
                                          <dd>聚焦评论框</dd>
                                          <dt><kbd class="kbd" data-mod-enter>⌘↵</kbd></dt>
                                          <dd>提交当前输入框（澄清且有下一条时自动跳转）</dd>
                                          <dt><kbd class="kbd">?</kbd></dt>
                                          <dd>显示快捷键</dd>
                                        </dl>
                                      </div>
                                      <div class="shortcut-group">
                                        <h3 class="shortcut-group__title">图片查看器</h3>
                                        <dl class="shortcut-list">
                                          <dt><kbd class="kbd">←</kbd><kbd class="kbd">→</kbd></dt>
                                          <dd>切换上一张 / 下一张图片</dd>
                                          <dt><kbd class="kbd">+</kbd><kbd class="kbd">−</kbd></dt>
                                          <dd>放大 / 缩小</dd>
                                          <dt><kbd class="kbd">0</kbd><kbd class="kbd">1</kbd></dt>
                                          <dd>适应窗口 / 1:1 原始尺寸</dd>
                                          <dt><kbd class="kbd">Esc</kbd></dt>
                                          <dd>关闭查看器</dd>
                                        </dl>
                                      </div>
                                    </div>
                                  </ui-dialog-content>
                                </ui-dialog>`
                              : ""
                          }`
                      : ""
                  }`
          }
        </ui-preferences>
      </body>
    </html>`;
}
