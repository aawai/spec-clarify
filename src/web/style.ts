import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_CSS = `@layer ui-sdk;

:root,
:root[data-color-scheme="system"] {
  color-scheme: light dark;
}

:root[data-color-scheme="light"] {
  color-scheme: light;
}

:root[data-color-scheme="dark"] {
  color-scheme: dark;
}

:root {
  /* Architectural Monochrome Palette (Vercel / Swiss Grid Precision) */
  --ink: light-dark(oklch(11% 0 0), oklch(95% 0 0));
  --ink-body: light-dark(oklch(18% 0 0), oklch(89% 0 0));
  --ink-2: light-dark(oklch(34% 0 0), oklch(78% 0 0));
  --ink-3: light-dark(oklch(46% 0 0), oklch(69% 0 0));
  --ink-4: light-dark(oklch(54% 0 0), oklch(62% 0 0));
  --ink-inverse-muted: light-dark(oklch(86% 0 0), oklch(36% 0 0));
  --surface-0: light-dark(oklch(100% 0 0), oklch(14% 0 0));
  --surface-1: light-dark(oklch(98.4% 0 0), oklch(17.5% 0 0));
  --surface-2: light-dark(oklch(95.4% 0 0), oklch(22.5% 0 0));
  --surface-3: light-dark(oklch(93.8% 0 0), oklch(26.5% 0 0));
  --surface-code: light-dark(oklch(11% 0 0 / 0.05), oklch(95% 0 0 / 0.08));
  --surface-comment: light-dark(oklch(97.8% 0 0), oklch(19.5% 0 0));
  --rule: light-dark(oklch(91% 0 0), oklch(28% 0 0));
  --rule-strong: light-dark(oklch(80% 0 0), oklch(39% 0 0));
  --rule-hover: light-dark(oklch(64% 0 0), oklch(58% 0 0));
  --rule-link: light-dark(oklch(72% 0 0), oklch(50% 0 0));
  --progress-awaiting: light-dark(oklch(74% 0 0), oklch(52% 0 0));
  --kbd-on-solid-border: light-dark(oklch(100% 0 0 / 0.28), oklch(14% 0 0 / 0.28));
  --kbd-on-solid-bg: light-dark(oklch(100% 0 0 / 0.14), oklch(14% 0 0 / 0.12));

  /* Integer Type Scale (eliminates 0.5px subpixel jitter) */
  --text-2xs: 11px;
  --text-xs: 12px;
  --text-sm: 13px;
  --text-base: 14px;
  --text-reading: 15px;
  --text-h4: 0.9375rem;
  --text-h3: 1.0625rem;
  --text-h2: 1.25rem;
  --text-h1-doc: 1.625rem;
  --text-h1-item: 1.75rem;
  --text-h1-login: 1.375rem;

  /* Precision Motion */
  --motion-fast: 110ms;
  --motion-normal: 170ms;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);

  /* @ui-sdk/core token bridge */
  --ui-background: var(--surface-0);
  --ui-foreground: var(--ink);
  --ui-muted: var(--surface-2);
  --ui-muted-foreground: var(--ink-3);
  --ui-border: var(--rule);
  --ui-input: light-dark(oklch(72% 0 0), oklch(52% 0 0));
  --ui-input-hover: light-dark(oklch(46% 0 0), oklch(72% 0 0));
  --ui-primary: var(--ink);
  --ui-primary-hover: light-dark(oklch(24% 0 0), oklch(86% 0 0));
  --ui-primary-foreground: var(--surface-0);
  --ui-destructive: light-dark(oklch(46% 0.21 25), oklch(71% 0.18 24));
  --ui-ring: light-dark(oklch(11% 0 0 / 0.14), oklch(95% 0 0 / 0.24));
  --ui-ring-border: var(--ink);
  --ui-overlay: light-dark(oklch(11% 0 0 / 0.42), oklch(0% 0 0 / 0.68));
  --ui-shadow:
    0 4px 12px light-dark(oklch(11% 0 0 / 0.08), oklch(0% 0 0 / 0.45)),
    0 18px 40px -12px light-dark(oklch(11% 0 0 / 0.18), oklch(0% 0 0 / 0.65));
  --ui-radius: 5px;
  --ui-spacing: 0.25rem;
  --ui-font-size: 0.875rem;
  --ui-line-height: 1.55;
  --ui-font-sans:
    -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC",
    "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;
  --ui-font-mono:
    ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "PingFang SC", "Noto Sans CJK SC",
    monospace;

  /* Restrained semantic signal dots only */
  --dot-danger: light-dark(oklch(52% 0.21 25), oklch(70% 0.185 24));
  --dot-open: light-dark(oklch(66% 0.165 65), oklch(76% 0.155 72));
  --dot-ok: light-dark(oklch(50% 0.14 152), oklch(70% 0.145 152));
  --dot-muted: light-dark(oklch(52% 0 0), oklch(62% 0 0));

  /* Alert, highlight & diff surfaces */
  --alert-danger-bg: light-dark(oklch(97.5% 0.015 24), oklch(21% 0.035 24));
  --alert-danger-bar: var(--dot-danger);
  --alert-ok-bg: light-dark(oklch(97.6% 0.014 152), oklch(21% 0.03 152));
  --alert-ok-bar: light-dark(oklch(48% 0.14 152), oklch(68% 0.145 152));

  --highlight: light-dark(oklch(96.5% 0.055 92), oklch(25% 0.045 85));
  --highlight-hover: light-dark(oklch(95% 0.06 90), oklch(28% 0.05 85));
  --highlight-active: light-dark(oklch(93.8% 0.072 88), oklch(31% 0.058 85));
  --highlight-bar: light-dark(oklch(66% 0.16 70), oklch(74% 0.15 72));
  --line-number: light-dark(oklch(52% 0 0), oklch(64% 0 0));

  --diff-add-bg: light-dark(oklch(96% 0.03 150), oklch(21% 0.035 150));
  --diff-add-gutter-bg: light-dark(oklch(93.5% 0.035 150), oklch(24% 0.045 150));
  --diff-add-gutter-ink: light-dark(oklch(38% 0.08 150), oklch(76% 0.11 150));
  --diff-add-mark: light-dark(oklch(88% 0.075 150), oklch(32% 0.075 150));
  --diff-del-bg: light-dark(oklch(96% 0.025 22), oklch(21% 0.035 22));
  --diff-del-gutter-bg: light-dark(oklch(93.5% 0.03 22), oklch(24% 0.045 22));
  --diff-del-gutter-ink: light-dark(oklch(42% 0.1 22), oklch(76% 0.11 22));
  --diff-del-mark: light-dark(oklch(88% 0.065 22), oklch(32% 0.075 22));

  --scrollbar-thumb: light-dark(oklch(11% 0 0 / 0.18), oklch(95% 0 0 / 0.22));
  --scrollbar-thumb-hover: light-dark(oklch(11% 0 0 / 0.36), oklch(95% 0 0 / 0.42));
  --shadow-card: 0 2px 10px light-dark(oklch(11% 0 0 / 0.05), oklch(0% 0 0 / 0.35));
  --shadow-card-hover: 0 3px 12px light-dark(oklch(11% 0 0 / 0.08), oklch(0% 0 0 / 0.5));
  --shadow-chip: 0 1px 2px light-dark(oklch(11% 0 0 / 0.08), oklch(0% 0 0 / 0.4));
  --scroll-fade-edge: light-dark(oklch(11% 0 0 / 0.1), oklch(0% 0 0 / 0.45));
  --scroll-fade-clear: light-dark(oklch(100% 0 0 / 0), oklch(14% 0 0 / 0));

  /* Image Viewer Lightbox */
  --viewer-backdrop: light-dark(oklch(11% 0 0 / 0.72), oklch(4% 0 0 / 0.86));
  --viewer-bar-bg: var(--surface-0);
  --viewer-stage-bg: light-dark(oklch(94.5% 0 0), oklch(11.5% 0 0));
  --viewer-canvas-light: oklch(99% 0 0);
  --viewer-canvas-light-grid: oklch(93% 0 0);
  --viewer-canvas-dark: oklch(16% 0 0);
  --viewer-canvas-dark-grid: oklch(21% 0 0);
  --viewer-nav-bg: light-dark(oklch(100% 0 0 / 0.9), oklch(18% 0 0 / 0.88));
  --viewer-nav-bg-hover: light-dark(oklch(100% 0 0), oklch(24% 0 0));

  /* Layout metrics */
  --rail-height: 48px;
  --master-width: 360px;
  --doc-sidebar-width: 248px;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

/* Firefox thin monochrome scrollbars (isolated so Chromium 121+ keeps ::-webkit-scrollbar) */
@supports (-moz-appearance: none) {
  * {
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar-thumb) transparent;
  }
}

::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}

::-webkit-scrollbar-track,
::-webkit-scrollbar-corner {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background-color: transparent;
  border: 2px solid transparent;
  background-clip: content-box;
  border-radius: 999px;
}

:hover::-webkit-scrollbar-thumb {
  background-color: var(--scrollbar-thumb);
}

::-webkit-scrollbar-thumb:hover {
  background-color: var(--scrollbar-thumb-hover);
}

html {
  background: var(--surface-0);
  color: var(--ink);
  font-family: var(--ui-font-sans);
  font-size: 16px;
  line-height: 1.55;
  text-autospace: normal;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

body {
  margin: 0;
  min-height: 100dvh;
  background: var(--surface-0);
  color: var(--ink);
}

html:has(body[data-page="list"]),
html:has(body[data-page="item"]),
body[data-page="list"],
body[data-page="item"] {
  height: 100dvh;
  overflow: hidden;
}

input[type="search"]::-webkit-search-decoration,
input[type="search"]::-webkit-search-cancel-button,
input[type="search"]::-webkit-search-results-button,
input[type="search"]::-webkit-search-results-decoration {
  -webkit-appearance: none;
  appearance: none;
}

a {
  color: inherit;
}

code,
pre,
.mono {
  font-family: var(--ui-font-mono);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.muted {
  color: var(--ink-3);
}

.skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 100;
  padding: 6px 12px;
  background: var(--ink);
  color: var(--surface-0);
  border-radius: var(--ui-radius);
  font-size: 13px;
  text-decoration: none;
  transform: translateY(-200%);
}

.skip-link:focus-visible {
  transform: translateY(0);
}

.app-stage {
  min-width: 0;
}

.app-main--bare {
  min-height: 100dvh;
}

/* ---------- Top Rail (48px Monochrome) ---------- */

.top-rail {
  position: sticky;
  top: 0;
  z-index: 30;
  height: var(--rail-height);
  padding: 0 16px;
  background: var(--surface-0);
  border-bottom: 1px solid var(--rule);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.top-rail__left,
.top-rail__right {
  display: flex;
  align-items: center;
  min-width: 0;
}

.top-rail__left {
  gap: 10px;
}

.top-rail__right {
  gap: 6px;
  flex-shrink: 0;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  text-decoration: none;
  color: var(--ink);
  min-width: 0;
  flex-shrink: 0;
}

.brand__mark {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 4px;
  background: var(--ink);
  color: var(--surface-0);
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  font-weight: 700;
  letter-spacing: -0.02em;
  flex-shrink: 0;
}

.brand__title {
  font-size: var(--text-base);
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
}

.top-rail__slash {
  color: var(--rule-strong);
  font-size: var(--text-base);
  user-select: none;
}

.top-rail__sep {
  width: 1px;
  height: 16px;
  background: var(--rule);
  margin: 0 2px;
  flex-shrink: 0;
}

.top-nav {
  display: inline-flex;
  align-items: stretch;
  gap: 4px;
  height: var(--rail-height);
}

.top-nav__link {
  display: inline-flex;
  align-items: center;
  padding: 0 10px;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out);
  white-space: nowrap;
}

.top-nav__link:hover {
  color: var(--ink);
}

.top-nav__link[aria-current="page"] {
  color: var(--ink);
  border-bottom-color: var(--ink);
}

/* Inline Monochrome Progress inside Top Rail */
.rail-progress {
  display: inline-flex;
  align-items: center;
  padding-right: 10px;
  margin-right: 4px;
  border-right: 1px solid var(--rule);
}

.rail-progress ui-progress.progress-bar--md {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  width: auto;
  font-size: var(--text-xs);
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rail-progress ui-progress-label {
  color: var(--ink-3);
  font-size: var(--text-xs);
  font-weight: 500;
}

.rail-progress ui-progress-value {
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  color: var(--ink-2);
  order: 3;
}

.rail-progress ui-progress-track {
  position: relative;
  width: 72px;
  height: 4px;
  border-radius: 999px;
  background: var(--rule);
  overflow: hidden;
  order: 2;
}

.progress-bar__awaiting {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--progress-awaiting);
  border-radius: 999px;
}

ui-progress-indicator {
  position: relative;
  display: block;
  height: 100%;
  background: var(--ink);
  border-radius: 999px;
}

.rail-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius);
  background: transparent;
  color: var(--ink-2);
  font-size: var(--text-xs);
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out);
}

.rail-action:hover {
  background: var(--surface-2);
  border-color: transparent;
  color: var(--ink);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: transparent;
  color: var(--ink-2);
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  font-weight: 500;
  cursor: pointer;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.icon-btn:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.user-menu__role {
  margin-left: 4px;
  font-size: var(--text-xs);
  color: var(--ink-3);
  font-weight: 400;
}

.rail-logout-form {
  margin: 0;
  display: inline-flex;
}

.top-rail ui-button > a,
.top-rail ui-button > button {
  height: 28px;
  padding-inline: 9px;
  font-size: var(--text-xs);
  border-color: transparent;
  background: transparent;
  color: var(--ink-2);
}

.top-rail ui-button > a:hover,
.top-rail ui-button > button:hover {
  background: var(--surface-2);
  border-color: transparent;
  color: var(--ink);
}

.top-rail .rail-account[aria-current="page"] {
  background: var(--surface-2);
  color: var(--ink);
  font-weight: 600;
}

/* Shortcuts Dialog */
#shortcuts-dialog ui-dialog-content {
  width: min(36rem, calc(100% - 2rem));
}

.dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 0;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rule);
}

.shortcut-sections {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.shortcut-group__title {
  margin: 0 0 10px;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink-3);
}

.shortcut-list {
  margin: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px 14px;
  align-items: center;
  font-size: var(--text-sm);
}

.shortcut-list dt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.shortcut-list dd {
  margin: 0;
  color: var(--ink-2);
  line-height: 1.5;
}

/* Image Viewer Lightbox Dialog */
#image-viewer-dialog ui-dialog-backdrop {
  background: var(--viewer-backdrop);
}

#image-viewer-dialog ui-dialog-content {
  width: min(96vw, 1440px);
  max-width: none;
  height: min(92dvh, 960px);
  max-height: 92dvh;
  padding: 0;
  gap: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--viewer-bar-bg);
}

.image-viewer__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 46px;
  padding: 8px 12px 8px 16px;
  border-bottom: 1px solid var(--rule);
  background: var(--viewer-bar-bg);
  flex-shrink: 0;
}

.image-viewer__meta {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.image-viewer__title {
  font-size: var(--text-base);
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.image-viewer__path {
  font-size: var(--text-xs);
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.image-viewer__counter {
  flex-shrink: 0;
  font-size: var(--text-xs);
  color: var(--ink-2);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--rule);
}

.image-viewer__tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.image-viewer__zoom-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
}

.image-viewer__btn {
  width: 26px;
  height: 26px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--ink-2);
  font-size: var(--text-base);
  line-height: 1;
}

.image-viewer__btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.image-viewer__text-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-0);
  color: var(--ink-2);
  font-family: var(--ui-font-sans);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.image-viewer__zoom-group .image-viewer__text-btn {
  height: 26px;
  min-width: 48px;
  padding: 0 6px;
  border-color: transparent;
  background: transparent;
  font-family: var(--ui-font-mono);
}

.image-viewer__text-btn:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.image-viewer__zoom-group .image-viewer__text-btn:hover {
  border-color: transparent;
}

.image-viewer__text-btn:focus-visible,
.image-viewer__btn:focus-visible,
.image-viewer__nav:focus-visible {
  outline: 2px solid var(--ui-ring-border);
  outline-offset: 2px;
}

.image-viewer__close {
  width: 28px;
  height: 28px;
  padding: 0;
  border-color: var(--rule);
  background: transparent;
  color: var(--ink-2);
  font-size: 18px;
  line-height: 1;
}

.image-viewer__stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--viewer-stage-bg);
  touch-action: none;
  user-select: none;
}

.image-viewer__stage[data-zoomed="true"] {
  cursor: grab;
}

.image-viewer__stage[data-dragging="true"] {
  cursor: grabbing;
}

.image-viewer__canvas {
  width: 100%;
  height: 100%;
  padding: 20px;
  display: grid;
  place-items: center;
  overflow: hidden;
}

.image-viewer__img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 3px;
  box-shadow: var(--shadow-card);
  transform-origin: center center;
  will-change: transform;
  transition: transform var(--motion-fast) var(--ease-out);
  background-color: var(--viewer-canvas-light);
  background-image:
    linear-gradient(45deg, var(--viewer-canvas-light-grid) 25%, transparent 25%),
    linear-gradient(-45deg, var(--viewer-canvas-light-grid) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--viewer-canvas-light-grid) 75%),
    linear-gradient(-45deg, transparent 75%, var(--viewer-canvas-light-grid) 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}

.image-viewer__stage[data-canvas-bg="dark"] .image-viewer__img {
  background-color: var(--viewer-canvas-dark);
  background-image:
    linear-gradient(45deg, var(--viewer-canvas-dark-grid) 25%, transparent 25%),
    linear-gradient(-45deg, var(--viewer-canvas-dark-grid) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--viewer-canvas-dark-grid) 75%),
    linear-gradient(-45deg, transparent 75%, var(--viewer-canvas-dark-grid) 75%);
}

.image-viewer__stage[data-dragging="true"] .image-viewer__img {
  transition: none;
}

.image-viewer__stage[data-loading="true"] .image-viewer__img {
  opacity: 0.25;
}

.image-viewer__status {
  position: absolute;
  inset: auto;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-0);
  color: var(--ink-2);
  font-size: var(--text-sm);
  box-shadow: var(--shadow-card);
}

.image-viewer__status[hidden] {
  display: none;
}

.image-viewer__error-link {
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.image-viewer__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  width: 38px;
  height: 52px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--rule-strong);
  border-radius: var(--ui-radius);
  background: var(--viewer-nav-bg);
  color: var(--ink);
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
  box-shadow: var(--shadow-card);
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    opacity var(--motion-fast) var(--ease-out);
}

.image-viewer__nav[hidden] {
  display: none;
}

.image-viewer__nav--prev {
  left: 14px;
}

.image-viewer__nav--next {
  right: 14px;
}

.image-viewer__nav:hover:not(:disabled) {
  background: var(--viewer-nav-bg-hover);
  border-color: var(--rule-hover);
}

.image-viewer__nav:disabled {
  opacity: 0.28;
  cursor: default;
  pointer-events: none;
}

.image-viewer__hint {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 14px;
  border-top: 1px solid var(--rule);
  background: var(--viewer-bar-bg);
  color: var(--ink-3);
  font-size: var(--text-2xs);
  flex-shrink: 0;
}

@media (prefers-reduced-motion: reduce) {
  .image-viewer__img {
    transition: none;
  }
}

@media (max-width: 760px) {
  .image-viewer__path,
  .image-viewer__hint {
    display: none;
  }
}

@media (max-width: 640px) {
  #image-viewer-dialog ui-dialog-content {
    width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    border: 0;
    border-radius: 0;
  }

  .image-viewer__bar {
    flex-wrap: wrap;
    padding: 8px 10px;
    gap: 8px;
  }

  .image-viewer__meta {
    flex-basis: calc(100% - 40px);
  }

  .image-viewer__tools {
    width: 100%;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .image-viewer__canvas {
    padding: 10px;
  }

  .image-viewer__nav {
    width: 32px;
    height: 44px;
    font-size: 20px;
  }
}

/* ---------- @ui-sdk/web refinements ---------- */

ui-button > button,
ui-button > a,
ui-drawer-trigger > button,
ui-drawer-close > button,
ui-dialog-trigger > button,
ui-dialog-close > button,
ui-menu-trigger > button,
ui-tooltip-trigger > a,
ui-tooltip-trigger > button {
  border-radius: var(--ui-radius);
  border-color: var(--rule-strong);
  font-weight: 500;
  letter-spacing: -0.005em;
  text-decoration: none;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out),
    scale var(--motion-fast) var(--ease-out);
}

ui-button > button:active:not(:disabled),
ui-button > a:active {
  scale: 0.985;
}

:is(
    ui-button > button,
    ui-button > a,
    ui-drawer-trigger > button,
    ui-drawer-close > button,
    ui-dialog-trigger > button,
    ui-dialog-close > button,
    ui-menu-trigger > button
  ):hover:not(:disabled):not([data-disabled]) {
  border-color: var(--rule-hover);
  background: var(--surface-1);
}

:is(
    ui-button > button,
    ui-button > a,
    ui-drawer-trigger > button,
    ui-drawer-close > button,
    ui-dialog-trigger > button,
    ui-dialog-close > button,
    ui-menu-trigger > button,
    ui-tooltip-trigger > a,
    ui-tooltip-trigger > button
  )[data-variant="ghost"] {
  border-color: transparent;
  background: transparent;
  color: var(--ink-2);
}

:is(
    ui-button > button,
    ui-button > a,
    ui-drawer-trigger > button,
    ui-drawer-close > button,
    ui-dialog-trigger > button,
    ui-dialog-close > button,
    ui-menu-trigger > button,
    ui-tooltip-trigger > a,
    ui-tooltip-trigger > button
  )[data-variant="ghost"]:hover:not(:disabled):not([data-disabled]) {
  border-color: transparent;
  background: var(--surface-2);
  color: var(--ink);
}

:is(
    ui-button > button,
    ui-button > a,
    ui-drawer-trigger > button,
    ui-drawer-close > button,
    ui-dialog-trigger > button,
    ui-dialog-close > button,
    ui-menu-trigger > button,
    ui-tooltip-trigger > a,
    ui-tooltip-trigger > button
  )[data-size="sm"] {
  height: 28px;
  padding-inline: 9px;
  font-size: var(--text-xs);
  gap: 5px;
}

.top-rail .icon-btn,
.dialog-head .icon-btn,
.bare-theme .icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border-color: var(--rule);
  background: transparent;
  color: var(--ink-2);
}

.top-rail .icon-btn:hover,
.dialog-head .icon-btn:hover,
.bare-theme .icon-btn:hover {
  border-color: var(--rule-strong);
  background: var(--surface-2);
  color: var(--ink);
}

.bare-theme {
  position: fixed;
  top: 12px;
  right: 16px;
  z-index: 30;
}

.rail-theme [data-slot="menu-content"] {
  min-width: 8.5rem;
}

.theme-icon {
  display: none;
  width: 14px;
  height: 14px;
}

:root:not([data-color-scheme]) .theme-icon[data-theme-icon="system"],
:root[data-color-scheme="system"] .theme-icon[data-theme-icon="system"],
:root[data-color-scheme="light"] .theme-icon[data-theme-icon="light"],
:root[data-color-scheme="dark"] .theme-icon[data-theme-icon="dark"] {
  display: block;
}

[data-slot="segmented-control"] {
  border-color: var(--rule);
  background: var(--surface-2);
}

[data-slot="segmented-control-item"] {
  height: 28px;
  padding-inline: 12px;
  font-size: var(--text-xs);
  color: var(--ink-2);
  transition: color var(--motion-fast) var(--ease-out);
}

[data-slot="segmented-control-item"]:is(:hover, [data-checked]) {
  color: var(--ink);
}

[data-slot="segmented-control-indicator"] {
  border-color: var(--rule);
  background: var(--surface-0);
  box-shadow: var(--shadow-chip);
  transition:
    top var(--motion-normal) var(--ease-out),
    left var(--motion-normal) var(--ease-out),
    width var(--motion-normal) var(--ease-out),
    height var(--motion-normal) var(--ease-out);
}

[data-slot="segmented-control-indicator"]:not([data-visible]) {
  display: none;
}

[data-slot="segmented-control-indicator"][data-activation-direction="none"] {
  transition: none;
}

[data-slot="collapsible-trigger"]::after {
  --ui-icon-size: 0.875rem;
  transition: rotate var(--motion-normal) var(--ease-out);
}

/* Precision popup & dialog micro-animations (drawer physics remain managed by @ui-sdk/web) */
[data-slot="dialog-backdrop"] {
  transition: opacity var(--motion-normal) var(--ease-out);
}

[data-slot="dialog-backdrop"]:is([data-starting-style], [data-ending-style]) {
  opacity: 0;
}

[data-slot="dialog-content"] {
  transition:
    opacity var(--motion-normal) var(--ease-out),
    translate var(--motion-normal) var(--ease-out),
    scale var(--motion-normal) var(--ease-out);
}

[data-slot="dialog-content"]:is([data-starting-style], [data-ending-style]) {
  opacity: 0;
  translate: 0 8px;
  scale: 0.98;
}

[data-slot="dialog-content"][data-ending-style] {
  transition-duration: var(--motion-fast);
}

[data-slot="menu-content"],
[data-slot="select-content"],
[data-slot="tooltip-content"] {
  transform-origin: var(--transform-origin);
  transition:
    opacity var(--motion-fast) var(--ease-out),
    scale var(--motion-fast) var(--ease-out);
}

[data-slot="menu-content"]:is([data-starting-style], [data-ending-style]),
[data-slot="select-content"]:is([data-starting-style], [data-ending-style]),
[data-slot="tooltip-content"]:is([data-starting-style], [data-ending-style]) {
  opacity: 0;
  scale: 0.97;
}

/* Unified crisp keyboard focus rings for custom navigation & controls */
:is(
    a.top-nav__link,
    a.group-nav__link,
    a.status-tab,
    a.rev-switcher__link,
    a.pagination__page,
    a.doc-toc__link,
    a.doc-row,
    a.detail-back-link,
    .icon-btn,
    .alert__dismiss,
    .excerpt__add-btn,
    .excerpt__comment-badge,
    .inline-thread__reply-btn
  ):focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}

a.top-nav__link:focus-visible,
a.status-tab:focus-visible,
a.doc-row:focus-visible {
  outline-offset: -2px;
}

.queue-item:has(.item-link:focus-visible) {
  outline: 2px solid var(--ink);
  outline-offset: -2px;
}

.queue-item .item-link:focus-visible {
  outline: none;
}

ui-button > button[data-variant="solid"],
ui-button > a[data-variant="solid"] {
  background: var(--ui-primary);
  border-color: var(--ui-primary);
  color: var(--ui-primary-foreground);
}

ui-button > button[data-variant="solid"]:hover:not(:disabled),
ui-button > a[data-variant="solid"]:hover {
  background: var(--ui-primary-hover);
  border-color: var(--ui-primary-hover);
}

ui-input > input,
ui-textarea > textarea,
ui-password-input > input {
  border-radius: var(--ui-radius);
  background: var(--surface-0);
  color: var(--ink);
  font-size: var(--text-base);
}

ui-textarea > textarea {
  line-height: 1.65;
  padding: 10px 12px;
}

.btn--full {
  width: 100%;
  justify-content: center;
}

.kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid var(--rule-strong);
  border-radius: 3px;
  background: var(--surface-1);
  color: var(--ink-2);
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  font-weight: 500;
  line-height: 1;
}

ui-button > [data-variant="solid"] .kbd {
  border-color: var(--kbd-on-solid-border);
  background: var(--kbd-on-solid-bg);
  color: var(--surface-0);
}

/* ---------- Tags & Semantic Signal Dots (Borderless) ---------- */

.tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ink-2);
  white-space: nowrap;
}

.tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--dot-muted);
}

.tag--open .tag__dot {
  background: var(--dot-open);
}

.tag--stale {
  color: var(--dot-danger);
}

.tag--stale .tag__dot {
  background: var(--dot-danger);
}

.tag--clarified .tag__dot {
  background: var(--dot-ok);
}

.tag--awaiting {
  color: var(--ink);
}

.tag--awaiting .tag__dot {
  background: var(--ink);
}

.tag--applied {
  color: var(--ink-3);
}

.tag--applied::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dot-ok);
  flex-shrink: 0;
}

.tag--sev-0 {
  background: var(--dot-danger);
  color: var(--surface-0);
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
}

.tag--sev-1 {
  color: var(--dot-danger);
  font-weight: 600;
}

.tag--sev-2 {
  color: var(--ink-2);
}

.tag--sev-3 {
  color: var(--ink-3);
}

.tag--id {
  font-family: var(--ui-font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  letter-spacing: -0.01em;
}

a.tag--id {
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--surface-2);
  text-decoration: none;
  transition: background 100ms ease, color 100ms ease;
}

a.tag--id:hover {
  background: var(--ink);
  color: var(--surface-0);
}

.tag--role {
  font-size: 11px;
  font-weight: 500;
  color: var(--ink-3);
  border: 1px solid var(--rule);
  border-radius: 3px;
  padding: 0 5px;
}

/* ---------- Alerts ---------- */

.alert {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border-radius: 0 var(--ui-radius) var(--ui-radius) 0;
  border: 1px solid var(--rule);
  border-left: 3px solid var(--ink);
  background: var(--surface-1);
  font-size: var(--text-sm);
  line-height: 1.55;
}

.alert--dismissible {
  flex-direction: row;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.alert--danger {
  background: var(--alert-danger-bg);
  border-left-color: var(--alert-danger-bar);
}

.alert--success {
  background: var(--alert-ok-bg);
  border-left-color: var(--alert-ok-bar);
}

.alert--accent {
  background: var(--surface-1);
  border-left-color: var(--ink);
}

.alert__content {
  min-width: 0;
  flex: 1;
}

.alert__content a,
.alert__description a {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.alert__title {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--ink);
}

.alert__description {
  margin: 0;
  color: var(--ink-2);
}

.alert__description p {
  margin: 0;
}

.alert__dismiss {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--ink-3);
  font-size: 18px;
  line-height: 1;
  padding: 0 4px;
  cursor: pointer;
}

.alert__dismiss:hover {
  color: var(--ink);
}

/* ---------- Master-Detail Triage Workbench ---------- */

.triage-shell {
  display: flex;
  flex-direction: column;
  height: calc(100dvh - var(--rail-height));
  overflow: hidden;
  background: var(--surface-0);
}

.triage-panes {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: var(--master-width) minmax(0, 1fr);
  overflow: hidden;
}

.triage-master {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-1);
  border-right: 1px solid var(--rule);
}

.master-head {
  flex-shrink: 0;
  padding: 2px 14px 10px;
  border-bottom: 1px solid var(--rule);
  display: flex;
  flex-direction: column;
  gap: 9px;
  background: var(--surface-1);
}

/* Full-width horizontal group strip below top rail */
.group-rail {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 7px 16px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--rule);
  max-height: 112px;
  overflow-y: auto;
}

.group-rail__sep {
  width: 1px;
  height: 14px;
  background: var(--rule-strong);
  margin: 0 2px;
  flex-shrink: 0;
}

.group-rail .group-nav__section {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--ink-3);
  letter-spacing: 0.02em;
  white-space: nowrap;
  flex-shrink: 0;
  padding: 0 2px;
}

.group-rail .group-nav__link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--rule);
  border-radius: 4px;
  background: var(--surface-0);
  font-size: var(--text-xs);
  line-height: 1.45;
  color: var(--ink-2);
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
  max-width: 100%;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.group-rail .group-nav__link:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.group-rail .group-nav__link[aria-current="true"] {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--surface-0);
}

.group-rail .group-nav__link[aria-current="true"] .group-nav__count,
.group-rail .group-nav__link[aria-current="true"] .group-nav__badge {
  color: var(--ink-inverse-muted);
}

.group-rail .group-nav__link[aria-current="true"] .group-nav__dot {
  background: var(--surface-0);
}

.group-nav__name {
  min-width: 0;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-nav__count,
.group-nav__badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.group-nav__badge.is-zero {
  opacity: 0.45;
}

.group-nav__badge--accent {
  color: var(--ink);
  font-weight: 600;
}

.group-nav__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink);
  flex-shrink: 0;
}

/* Status tabs */
.status-tabs {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--rule);
  margin: 0 -14px;
  padding: 0 10px;
}

.status-tabs__group--states {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.status-tabs__group--states::-webkit-scrollbar {
  display: none;
}

.status-tab {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 8px 0 9px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  white-space: nowrap;
  flex-shrink: 0;
  transition:
    color var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out);
}

.status-tab.is-zero {
  color: var(--ink-4);
}

.status-tab.is-zero .tab-count {
  color: var(--ink-4);
}

.status-tab:hover {
  color: var(--ink);
}

.status-tab[aria-current="true"] {
  color: var(--ink);
  border-bottom-color: var(--ink);
}

.tab-count {
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

/* Filter bar inside Master Queue */
.filter-bar {
  display: flex;
  align-items: center;
  gap: 6px;
}

.filter-bar__search {
  flex: 1;
  min-width: 0;
}

.filter-bar ui-input-group {
  height: 30px;
  font-size: var(--text-xs);
  background: var(--surface-0);
}

.filter-bar ui-input-group > svg {
  width: 14px;
  height: 14px;
  color: var(--ink-3);
}

.filter-bar ui-select {
  width: auto;
  min-width: 72px;
  flex-shrink: 0;
}

.filter-bar ui-select-trigger > button {
  height: 30px;
  font-size: 12px;
  padding: 0 8px;
  background: var(--surface-0);
}

.filter-bar__submit {
  display: none;
}

.filter-bar ui-button > a {
  height: 30px;
  padding-inline: 7px;
  font-size: 12px;
  flex-shrink: 0;
}

/* Queue List */
.master-list {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.queue-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.queue-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 14px 11px 16px;
  border-bottom: 1px solid var(--rule);
  transition: background 90ms ease;
}

.queue-item:hover {
  background: var(--surface-2);
}

.queue-item.is-selected {
  background: var(--surface-0);
  box-shadow: inset 3px 0 0 var(--ink);
}

.queue-item.is-selected:hover {
  background: var(--surface-0);
}

.queue-item.is-kbd-active {
  outline: 2px solid var(--ink);
  outline-offset: -2px;
}

.queue-item__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--ink-3);
  min-width: 0;
}

.queue-item__lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.queue-item__id {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--ink);
  letter-spacing: -0.01em;
}

.status-cell {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}

.queue-item .item-link {
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.45;
  color: var(--ink);
  text-decoration: none;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.queue-item .item-link::after {
  content: "";
  position: absolute;
  inset: 0;
}

.queue-item__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--ink-3);
  min-width: 0;
}

.queue-item__group {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-item__meta {
  font-size: var(--text-2xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.master-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--rule);
  background: var(--surface-1);
  font-size: var(--text-xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.master-foot__range {
  white-space: nowrap;
}

.pagination {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pagination ui-button > a,
.pagination ui-button > button {
  width: 24px;
  height: 24px;
  padding: 0;
  font-size: var(--text-sm);
  border-color: var(--rule);
}

.pagination__pages {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.pagination__page {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border-radius: 4px;
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  color: var(--ink-2);
  text-decoration: none;
}

.pagination__page:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.pagination__page[aria-current="page"] {
  background: var(--ink);
  color: var(--surface-0);
}

.pagination__ellipsis {
  padding: 0 3px;
  color: var(--ink-3);
}

.empty-state {
  padding: 40px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.empty-state p {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-2);
  max-width: 36ch;
  text-wrap: pretty;
}

/* ---------- Detail Stage (Right Pure White Reading & Decision Stage) ---------- */

.triage-detail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-0);
  overflow: hidden;
  transition: opacity var(--motion-fast) var(--ease-out);
}

.triage-detail.is-loading {
  opacity: 0.55;
}

.detail-strip {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 42px;
  padding: 0 28px;
  border-bottom: 1px solid var(--rule);
  background: var(--surface-0);
  font-size: var(--text-xs);
}

.detail-strip__left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.detail-back-link {
  display: none;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--rule);
  border-radius: 4px;
  font-size: var(--text-xs);
  font-weight: 500;
  text-decoration: none;
  color: var(--ink);
  white-space: nowrap;
}

.breadcrumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  color: var(--ink-3);
  font-size: var(--text-xs);
}

.breadcrumbs__link {
  color: var(--ink-3);
  text-decoration: none;
}

.breadcrumbs__link:hover {
  color: var(--ink);
  text-decoration: underline;
}

.breadcrumbs__separator {
  color: var(--rule-strong);
}

.pager {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.pager__position {
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
  white-space: nowrap;
}

.detail-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(360px, 26vw, 440px);
  overflow: hidden;
}

.detail-scroll {
  position: relative;
  min-height: 0;
  overflow-y: auto;
}

.detail-context {
  padding: 28px 36px 72px;
  background: var(--surface-0);
}

.detail-workbench {
  border-left: 1px solid var(--rule);
  background: var(--surface-1);
  padding: 24px 24px 64px;
}

.detail-workbench__inner {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.detail-workbench .decision-card {
  background: var(--surface-0);
  --table-scroll-bg: var(--surface-0);
}

.detail-workbench .decision-card.is-stale {
  background: var(--alert-danger-bg);
  --table-scroll-bg: var(--alert-danger-bg);
}

.detail-sheet {
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.detail-empty {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 48px 24px;
  background: var(--surface-0);
}

.detail-empty__inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  max-width: 34ch;
}

.detail-empty__mark {
  display: inline-grid;
  place-items: center;
  width: 36px;
  height: 36px;
  margin-bottom: 4px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  color: var(--ink-3);
  font-size: var(--text-base);
  font-weight: 600;
}

.detail-empty__title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: 600;
  color: var(--ink);
}

.detail-empty__hint {
  margin: 0;
  font-size: var(--text-xs);
  line-height: 1.55;
  text-wrap: pretty;
}

.item-head {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--rule);
}

.item-head h1 {
  margin: 0;
  font-size: var(--text-h1-item);
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--ink);
  text-wrap: balance;
}

.item-head__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: var(--text-xs);
  color: var(--ink-3);
}

.item-head__source {
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-2);
  text-decoration: underline;
  text-decoration-color: var(--rule-strong);
  text-underline-offset: 3px;
}

.item-head__source:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
}

.mobile-jump {
  display: none;
  flex-wrap: wrap;
  gap: 6px;
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-section + .detail-section {
  padding-top: 24px;
  border-top: 1px solid var(--rule);
}

.section-title {
  margin: 0;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* Swiss Definition List */
.fields,
.profile {
  margin: 0;
  display: grid;
  border-top: 1px solid var(--rule);
}

.fields {
  grid-template-columns: minmax(68px, max-content) minmax(0, 1fr);
}

.profile {
  grid-template-columns: 100px minmax(0, 1fr);
}

.fields dt,
.fields dd,
.profile dt,
.profile dd {
  margin: 0;
  padding: 9px 0;
  border-bottom: 1px solid var(--rule);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.fields dt,
.profile dt {
  color: var(--ink-3);
  font-weight: 500;
  padding-right: 16px;
}

.fields dd,
.profile dd {
  color: var(--ink);
  min-width: 0;
  overflow-wrap: anywhere;
}

.profile dd {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-block--review .fields {
  background: var(--surface-1);
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  padding: 2px 14px;
  margin-bottom: 6px;
}

.detail-block--review .fields dt:last-of-type,
.detail-block--review .fields dd:last-of-type {
  border-bottom: 0;
}

.section-head__doc {
  font-size: var(--text-xs);
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 1px solid var(--rule);
  padding-bottom: 1px;
  transition: color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out);
}

.section-head__doc:hover {
  color: var(--ink);
  border-bottom-color: var(--ink);
}

.links-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--text-xs);
  padding-top: 4px;
}

/* Editorial Prose */
.prose {
  font-size: var(--text-base);
  line-height: 1.72;
  letter-spacing: 0;
  color: var(--ink-body);
  overflow-wrap: anywhere;
}

.prose p {
  text-wrap: pretty;
}

.prose strong {
  color: var(--ink);
  font-weight: 600;
}

.prose > :first-child {
  margin-top: 0;
}

.prose > :last-child {
  margin-bottom: 0;
}

.prose h1,
.prose h2,
.prose h3,
.prose h4 {
  color: var(--ink);
  font-weight: 600;
  text-wrap: balance;
}

.prose h1 {
  margin: 0 0 18px;
  font-size: var(--text-h1-doc);
  line-height: 1.32;
  letter-spacing: -0.015em;
}

.prose h2 {
  margin: 30px 0 12px;
  font-size: var(--text-h2);
  line-height: 1.36;
  letter-spacing: -0.012em;
}

.prose h3 {
  margin: 24px 0 10px;
  font-size: var(--text-h3);
  font-weight: 600;
  line-height: 1.42;
  letter-spacing: -0.008em;
}

.prose h4 {
  margin: 18px 0 8px;
  font-size: var(--text-h4);
  font-weight: 600;
  line-height: 1.45;
  color: var(--ink-2);
}

.doc.prose {
  font-size: var(--text-reading);
  line-height: 1.8;
}

.doc h1 {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rule);
}

.doc h2 {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--rule);
}

.prose hr {
  margin: 24px 0;
  border: 0;
  border-top: 1px solid var(--rule);
}

.prose p,
.prose ul,
.prose ol,
.prose blockquote,
.prose pre,
.prose table,
.prose .doc-table-block {
  margin: 0 0 15px;
}

.prose p:has(+ ul),
.prose p:has(+ ol) {
  margin-bottom: 8px;
}

.prose li > p {
  margin: 0 0 8px;
}

.prose li > p:last-child {
  margin-bottom: 0;
}

.prose li > ul,
.prose li > ol {
  margin-top: 6px;
  margin-bottom: 6px;
}

.detail-block--review .prose,
.conclusion__body {
  font-size: var(--text-reading);
  line-height: 1.72;
}

.entry__body,
.inline-thread__body {
  font-size: var(--text-sm);
  line-height: 1.68;
}

.prose ul,
.prose ol {
  padding-left: 1.35em;
}

.prose li::marker {
  color: var(--ink-3);
}

.prose li + li {
  margin-top: 10px;
}

.prose a {
  color: var(--ink);
  text-decoration: underline;
  text-decoration-color: var(--rule-link);
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
  transition: text-decoration-color var(--motion-fast) var(--ease-out);
}

.prose a:hover {
  text-decoration-color: var(--ink);
}

.prose a.ref,
.fields a.ref,
.doc-related a.ref {
  display: inline-block;
  margin: 0 1px;
  padding: 0 5px;
  border: 1px solid var(--rule-strong);
  border-radius: 4px;
  background: var(--surface-0);
  box-shadow: 0 1px 0 var(--rule);
  font-family: var(--ui-font-mono);
  font-size: 0.84em;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.48;
  letter-spacing: 0;
  color: var(--ink);
  text-decoration: none;
  vertical-align: baseline;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.prose a.ref:hover,
.fields a.ref:hover,
.doc-related a.ref:hover {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--surface-0);
  box-shadow: none;
}

.prose a.asset-ref,
.fields a.asset-ref {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  margin: 0 2px;
  padding: 1px 5px 1px 7px;
  border: 1px solid var(--rule);
  border-radius: 4px;
  background: var(--surface-1);
  color: var(--ink);
  text-decoration: none;
  vertical-align: -1px;
  font-size: 0.9em;
  line-height: 1.45;
  transition: background 100ms ease, border-color 100ms ease;
}

.prose a.asset-ref:hover,
.fields a.asset-ref:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
}

.prose a.asset-ref code,
.fields a.asset-ref code {
  padding: 0;
  background: transparent;
  font-size: 0.92em;
  overflow-wrap: anywhere;
}

.asset-ref__badge {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  white-space: nowrap;
  height: 18px;
  padding: 0 5px;
  border: 1px solid var(--rule);
  border-radius: 3px;
  background: var(--surface-2);
  font-family: var(--ui-font-sans);
  font-size: var(--text-2xs);
  font-weight: 500;
  color: var(--ink-2);
  line-height: 1;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.prose a.asset-ref:hover .asset-ref__badge,
.fields a.asset-ref:hover .asset-ref__badge {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--surface-0);
}

.asset-preview {
  display: block;
  margin: 10px 0 4px;
}

.asset-image-link {
  display: inline-block;
  max-width: 100%;
  text-decoration: none;
  vertical-align: top;
  cursor: zoom-in;
}

.asset-preview .asset-image-link {
  padding: 8px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  transition: border-color 100ms ease;
}

.asset-preview .asset-image-link:hover {
  border-color: var(--rule-strong);
}

.asset-preview img {
  display: block;
  max-width: min(100%, 480px);
  max-height: 280px;
  width: auto;
  height: auto;
  border: 0;
  border-radius: 2px;
  background: var(--surface-0);
}

.prose code,
.fields dd code {
  font-size: 0.87em;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--surface-code);
  color: var(--ink-body);
}

.prose pre {
  padding: 14px 16px;
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  border: 1px solid var(--rule);
  overflow-x: auto;
  font-size: 13px;
  line-height: 1.6;
}

.prose pre code {
  padding: 0;
  background: transparent;
  font-size: inherit;
}

.prose blockquote {
  margin-left: 0;
  padding: 2px 0 2px 16px;
  border-left: 2px solid var(--rule-strong);
  color: var(--ink-2);
}

.doc-table-scroll {
  overflow-x: auto;
  max-width: 100%;
  background:
    linear-gradient(to right, var(--table-scroll-bg, var(--surface-0)) 20%, var(--scroll-fade-clear))
      left center / 24px 100% no-repeat local,
    linear-gradient(to left, var(--table-scroll-bg, var(--surface-0)) 20%, var(--scroll-fade-clear))
      right center / 24px 100% no-repeat local,
    radial-gradient(farthest-side at 0 50%, var(--scroll-fade-edge), transparent) left center / 10px
      100% no-repeat scroll,
    radial-gradient(farthest-side at 100% 50%, var(--scroll-fade-edge), transparent) right center /
      10px 100% no-repeat scroll;
}

.doc-table-scroll::-webkit-scrollbar-thumb {
  background-color: var(--scrollbar-thumb);
}

.doc-table-scroll > table {
  width: max-content;
  min-width: 100%;
  margin: 0;
}

.prose table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.prose th,
.prose td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--rule);
  text-align: left;
  vertical-align: top;
  overflow-wrap: break-word;
  word-break: normal;
}

.doc-table-scroll th {
  white-space: nowrap;
}

.doc-table-scroll td {
  max-width: 42ch;
}

.prose th {
  font-weight: 600;
  color: var(--ink-2);
  border-bottom-color: var(--rule-strong);
}

.prose img {
  max-width: 100%;
  height: auto;
  border-radius: var(--ui-radius);
  border: 1px solid var(--rule);
}

.prose img:not(a img),
.fields img:not(a img) {
  cursor: zoom-in;
}

/* Source Excerpts & GitHub PR-style Inline Comment Threads */
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.section-head__hint {
  font-size: var(--text-xs);
}

.excerpts {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.excerpt {
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  overflow: hidden;
  background: var(--surface-0);
}

.excerpt__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 12px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--rule);
  font-size: 12px;
}

.excerpt__file {
  font-family: var(--ui-font-mono);
  font-weight: 500;
  color: var(--ink-2);
  text-decoration: none;
}

.excerpt__file:hover {
  color: var(--ink);
  text-decoration: underline;
}

.excerpt__diff {
  font-size: var(--text-xs);
  color: var(--ink-3);
  text-decoration: underline;
  text-decoration-color: var(--rule-strong);
  text-underline-offset: 2px;
}

.excerpt__diff:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
}

.excerpt__gap {
  display: block;
  padding: 5px 12px;
  background: var(--surface-1);
  border-top: 1px solid var(--rule);
  border-bottom: 1px solid var(--rule);
  font-size: var(--text-xs);
  color: var(--ink-3);
  text-decoration: none;
}

.excerpt__gap:hover {
  color: var(--ink);
  background: var(--surface-2);
}

.excerpt__lines {
  margin: 0;
  padding: 6px 0;
  overflow-x: auto;
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  line-height: 1.65;
}

.excerpt__line {
  position: relative;
  display: grid;
  grid-template-columns: 24px 38px minmax(0, 1fr) auto;
  align-items: start;
  gap: 0 6px;
  padding: 2px 12px 2px 6px;
  transition: background var(--motion-fast) var(--ease-out);
}

.excerpt__line.has-comments {
  background: var(--surface-comment);
}

.excerpt__line:hover {
  background: var(--surface-1);
}

.excerpt__line.is-hit {
  background: var(--highlight);
  box-shadow: inset 3px 0 0 var(--highlight-bar);
}

.excerpt__line.is-hit:hover {
  background: var(--highlight-hover);
}

.excerpt__line.is-commenting,
.excerpt__line:has(+ .inline-thread:hover),
.excerpt__line:has(+ .inline-thread:focus-within) {
  background: var(--surface-3);
  box-shadow: inset 3px 0 0 var(--ink);
}

.excerpt__line.is-hit.is-commenting,
.excerpt__line.is-hit:has(+ .inline-thread:hover),
.excerpt__line.is-hit:has(+ .inline-thread:focus-within) {
  background: var(--highlight-active);
  box-shadow: inset 3px 0 0 var(--ink);
}

.excerpt__line.is-commenting .excerpt__number {
  color: var(--ink);
  font-weight: 600;
}

.excerpt__line.is-commenting .excerpt__add-btn {
  opacity: 1;
}

.excerpt__comment-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  margin-top: 1px;
  border: 0;
  border-radius: 999px;
  background: var(--ink);
  color: var(--surface-0);
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--motion-fast) var(--ease-out);
}

.excerpt__comment-badge:hover {
  background: var(--ui-primary-hover);
}

.excerpt__add-btn {
  width: 18px;
  height: 18px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: var(--ink);
  color: var(--surface-0);
  font-family: var(--ui-font-mono);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 90ms ease, background 90ms ease;
}

.excerpt__line:hover .excerpt__add-btn,
.excerpt__line:focus-within .excerpt__add-btn,
.excerpt__add-btn:focus-visible {
  opacity: 1;
}

.excerpt__add-btn:hover {
  background: var(--ui-primary-hover);
}

@media (hover: none) {
  .excerpt__add-btn {
    opacity: 1;
    background: transparent;
    color: var(--ink-3);
    border: 1px solid var(--rule);
  }

  .excerpt__line.is-commenting .excerpt__add-btn,
  .excerpt__add-btn:active {
    background: var(--ink);
    border-color: var(--ink);
    color: var(--surface-0);
  }

  .pager .kbd {
    display: none;
  }
}

.excerpt__number {
  padding-right: 10px;
  text-align: right;
  color: var(--line-number);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.excerpt__text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.inline-thread {
  position: relative;
  margin: 6px 12px 12px 80px;
  border: 1px solid var(--rule-strong);
  border-radius: var(--ui-radius);
  background: var(--surface-0);
  box-shadow: var(--shadow-card);
  font-family: var(--ui-font-sans);
  transition:
    border-color var(--motion-fast) var(--ease-out),
    box-shadow var(--motion-fast) var(--ease-out);
}

.inline-thread::before,
.inline-composer::before {
  content: "";
  position: absolute;
  top: -7px;
  bottom: -1px;
  left: -21px;
  width: 2px;
  border-radius: 0 0 1px 1px;
  background: var(--rule-strong);
  pointer-events: none;
  transition: background var(--motion-fast) var(--ease-out);
}

.inline-thread:hover,
.inline-thread:focus-within {
  border-color: var(--rule-hover);
  box-shadow: var(--shadow-card-hover);
}

.inline-thread:hover::before,
.inline-thread:focus-within::before,
.inline-composer::before {
  background: var(--ink);
}

.inline-thread__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--rule);
  border-radius: calc(var(--ui-radius) - 1px) calc(var(--ui-radius) - 1px) 0 0;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--ink-2);
}

.inline-thread__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.inline-thread__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-3);
  flex-shrink: 0;
  transition: background var(--motion-fast) var(--ease-out);
}

.inline-thread:hover .inline-thread__dot,
.inline-thread:focus-within .inline-thread__dot {
  background: var(--ink);
}

.inline-thread__count {
  font-size: var(--text-2xs);
  font-weight: 500;
  color: var(--ink-3);
}

.inline-thread__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.inline-thread__item {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr);
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--rule);
  transition: background var(--motion-fast) var(--ease-out);
}

.inline-thread__item:hover {
  background: var(--surface-1);
}

.inline-thread__item:last-child {
  border-bottom: 0;
}

.inline-thread__avatar {
  width: 22px;
  height: 22px;
  font-size: var(--text-2xs);
  background: var(--surface-2);
  color: var(--ink);
  border: 1px solid var(--rule);
}

.inline-thread__main {
  min-width: 0;
  overflow-wrap: anywhere;
}

.inline-thread__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  margin-bottom: 4px;
}

.inline-thread__foot {
  padding: 6px 14px;
  background: var(--surface-1);
  border-top: 1px solid var(--rule);
  border-radius: 0 0 calc(var(--ui-radius) - 1px) calc(var(--ui-radius) - 1px);
  transition: background var(--motion-fast) var(--ease-out);
}

.inline-thread__foot:hover {
  background: var(--surface-2);
}

.inline-thread__reply-btn {
  display: block;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 2px 0;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--ink-3);
  cursor: pointer;
}

.inline-thread__reply-btn:hover {
  color: var(--ink);
}

.inline-composer {
  position: relative;
  margin: 6px 12px 12px 80px;
  padding: 12px 14px;
  border: 1px solid var(--rule-strong);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  box-shadow: var(--shadow-card);
  font-family: var(--ui-font-sans);
}

.inline-thread .inline-composer {
  margin: 0;
  border: 0;
  border-top: 1px solid var(--rule);
  border-radius: 0 0 calc(var(--ui-radius) - 1px) calc(var(--ui-radius) - 1px);
  box-shadow: none;
}

.inline-thread .inline-composer::before {
  display: none;
}

.inline-thread .inline-composer__head {
  display: none;
}

.inline-composer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-2);
}

/* Authoritative Decision Section */
.decision-section {
  gap: 18px;
}

.decision-card {
  padding: 18px 20px;
  background: var(--surface-1);
  --table-scroll-bg: var(--surface-1);
  border: 1px solid var(--rule);
  border-left: 3px solid var(--ink);
  border-radius: 0 var(--ui-radius) var(--ui-radius) 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.decision-card.is-stale {
  border-left-color: var(--dot-danger);
  background: var(--alert-danger-bg);
  --table-scroll-bg: var(--alert-danger-bg);
}

.decision-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.conclusion__meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-3);
}

.conclusion__resolution {
  margin: 0;
  padding-top: 10px;
  border-top: 1px solid var(--rule);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.conclusion__awaiting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--ui-radius);
  background: var(--surface-2);
  border: 1px solid var(--rule);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.conclusion__awaiting a {
  font-weight: 500;
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.resolution-box {
  padding-top: 8px;
  border-top: 1px solid var(--rule);
}

.resolution-box__trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-2);
  cursor: pointer;
}

.resolution-box__trigger:hover {
  color: var(--ink);
}

.resolution-form {
  margin-top: 10px;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-wrap: wrap;
}

.resolution-form ui-field {
  flex: 1;
  min-width: 150px;
}

.decision-composer {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.readonly-note {
  margin: 0;
  padding: 12px 14px;
  border: 1px dashed var(--rule-strong);
  border-radius: var(--ui-radius);
  font-size: 13px;
  color: var(--ink-2);
}

/* Collapsible sections */
.section-collapsible__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  padding: 4px 0;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink-2);
  cursor: pointer;
}

.section-collapsible__trigger:hover {
  color: var(--ink);
}

.section-collapsible__body {
  padding-top: 12px;
}

/* Forms */
.form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field__label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.field__label-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.field__label-actions ui-button > a {
  height: 24px;
  padding-inline: 7px;
  font-size: 12px;
}

.field-hint {
  font-size: 12px;
  color: var(--ink-3);
}

.field-hint code {
  font-size: var(--text-2xs);
  background: var(--surface-2);
  padding: 0 4px;
  border-radius: 3px;
}

.field-action {
  font: inherit;
  font-size: 12px;
  color: var(--ink-2);
  text-decoration: underline;
  text-decoration-color: var(--rule-strong);
  text-underline-offset: 2px;
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
}

.field-action:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
}

.form-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.field__foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-top: 4px;
}

.clarify-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.clarify-actions__primary {
  flex: 1;
  min-width: 148px;
  display: flex;
}

.clarify-actions__primary > button {
  width: 100%;
  justify-content: center;
}

.form-actions__right {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-left: auto;
}

.char-count {
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.char-count.is-warn,
.char-count.is-near-limit {
  color: var(--dot-danger);
  font-weight: 600;
}

.draft-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.conflict-latest {
  margin-top: 8px;
  padding: 10px 12px;
  background: var(--surface-0);
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
}

.conflict-latest__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-2);
  margin-bottom: 6px;
}

/* Discussion & Timeline */
.discussion-group {
  gap: 10px;
}

.discussion-group__composer {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.entry {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 12px;
  padding: 14px 0;
  border-bottom: 1px solid var(--rule);
}

.entry:first-child {
  padding-top: 4px;
}

.entry:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.entry ui-avatar {
  width: 28px;
  height: 28px;
  font-size: 12px;
  background: var(--surface-2);
  color: var(--ink);
  border: 1px solid var(--rule);
}

.entry__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  margin-bottom: 6px;
}

.entry__author {
  font-weight: 600;
  color: var(--ink);
}

.entry__id {
  color: var(--ink-3);
  font-size: var(--text-xs);
}

.entry__actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.entry__retract-form {
  display: inline;
  margin: 0;
}

.entry__action-btn {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--ink-3);
  cursor: pointer;
}

.entry__action-btn:hover {
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.entry__action-btn--danger:hover {
  color: var(--dot-danger);
}

.entry__quote {
  display: block;
  margin: 0 0 8px;
  padding: 5px 9px;
  border-left: 2px solid var(--rule-strong, var(--rule));
  border-radius: 0 var(--ui-radius) var(--ui-radius) 0;
  background: var(--surface-2);
  color: var(--ink-2);
  font-size: var(--text-xs);
  line-height: 1.45;
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

a.entry__quote:hover {
  color: var(--ink);
  border-left-color: var(--ink);
}

.entry__quote.is-retracted {
  color: var(--ink-3);
  font-style: italic;
}

.entry--retracted {
  align-items: center;
  padding: 10px 0;
}

.entry__retracted-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--rule);
  justify-self: center;
}

.entry__retracted-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--text-xs);
}

.entry--prior > div {
  opacity: 0.78;
}

.entry.is-target-flash,
.inline-thread__item.is-target-flash {
  background: var(--surface-2);
  border-radius: var(--ui-radius);
  transition: background 0.3s ease;
}

.reply-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--ui-radius);
  border-left: 2px solid var(--ink);
  background: var(--surface-2);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.reply-banner[hidden] {
  display: none;
}

.reply-banner__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reply-banner__clear {
  flex: none;
  border: 0;
  background: transparent;
  color: var(--ink-3);
  font-size: 14px;
  line-height: 1;
  padding: 2px 4px;
  cursor: pointer;
}

.reply-banner__clear:hover {
  color: var(--ink);
}

.entry__deduped {
  margin: 0;
  font-size: var(--text-sm);
}

.entry__deduped a {
  text-decoration: underline;
}

/* ---------- Page Sheet (/docs & /account & errors) ---------- */

.page-sheet {
  max-width: 920px;
  margin: 0 auto;
  padding: 36px 28px 80px;
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.page-sheet--narrow {
  max-width: 740px;
}

.sheet-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--rule);
}

.sheet-head--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.sheet-head h1 {
  margin: 0;
  font-size: var(--text-h1-doc);
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.28;
  text-wrap: balance;
}

.sheet-head p {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-3);
}

.docs-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.doc-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--rule);
}

.doc-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 6px;
  border-bottom: 1px solid var(--rule);
  text-decoration: none;
  color: inherit;
  transition: background 100ms ease;
}

a.doc-row:hover {
  background: var(--surface-1);
}

.doc-tile__icon {
  width: 16px;
  height: 16px;
  color: var(--ink-3);
  flex-shrink: 0;
}

.doc-row__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.doc-tile__title {
  font-size: 14px;
  font-weight: 500;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-tile__path {
  font-size: 12px;
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-row__revs {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.rev-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border: 1px solid var(--rule);
  border-radius: 4px;
  background: var(--surface-1);
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-3);
  white-space: nowrap;
}

.rev-chip--changed {
  color: var(--ink-2);
  background: var(--surface-0);
  border-color: var(--rule-strong);
}

.doc-row__chevron {
  color: var(--ink-3);
  font-size: 16px;
  line-height: 1;
  flex-shrink: 0;
}

/* Assets grid */
.doc-grid.asset-grid--images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 14px;
}

.asset-tile--image {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-0);
}

.asset-tile__preview {
  display: grid;
  place-items: center;
  aspect-ratio: 16 / 10;
  background: var(--surface-1);
  border: 1px solid var(--rule);
  border-radius: 3px;
  overflow: hidden;
  cursor: zoom-in;
}

.asset-tile__thumb {
  width: 100%;
  height: 100%;
  object-fit: contain;
  padding: 6px;
}

.asset-tile__meta {
  font-size: var(--text-xs);
}

.asset-tile__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: auto;
  padding-top: 4px;
}

.asset-tile__badge-box {
  display: inline-grid;
  place-items: center;
  min-width: 38px;
  height: 28px;
  padding: 0 6px;
  border: 1px solid var(--rule);
  border-radius: 4px;
  background: var(--surface-1);
  font-family: var(--ui-font-mono);
  font-size: var(--text-2xs);
  font-weight: 600;
  color: var(--ink-2);
  flex-shrink: 0;
}

/* Account Settings Swiss Rows */
.settings-section {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 28px;
  padding-top: 24px;
  border-top: 1px solid var(--rule);
}

.settings-section:first-of-type {
  border-top: 0;
  padding-top: 0;
}

.settings-section__info {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.settings-section__info p {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--ink-3);
  line-height: 1.5;
}

.settings-section__content {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.settings-form {
  max-width: 420px;
}

/* ---------- Document Reader Shell (.doc-shell) ---------- */

.doc-shell {
  display: grid;
  grid-template-columns: var(--doc-sidebar-width) minmax(0, 1fr);
  min-height: calc(100dvh - var(--rail-height));
}

.doc-sidebar {
  position: sticky;
  top: var(--rail-height);
  height: calc(100dvh - var(--rail-height));
  overflow-y: auto;
  background: var(--surface-1);
  border-right: 1px solid var(--rule);
  padding: 16px 12px 24px;
}

.doc-sidebar .group-nav,
.drawer-scroll {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.doc-sidebar .group-nav__section,
.drawer-scroll .group-nav__section {
  margin: 14px 0 4px;
  padding: 0 8px;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink-3);
}

.doc-sidebar .group-nav__section:first-child,
.drawer-scroll .group-nav__section:first-child {
  margin-top: 0;
}

.doc-sidebar .group-nav__link,
.drawer-scroll .group-nav__link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  font-size: var(--text-sm);
  color: var(--ink-2);
  text-decoration: none;
  transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out);
}

.doc-sidebar .group-nav__text,
.drawer-scroll .group-nav__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-sidebar .group-nav__badge,
.drawer-scroll .group-nav__badge {
  flex-shrink: 0;
  font-size: var(--text-2xs);
  color: var(--ink-3);
}

.doc-sidebar .group-nav__link:hover,
.drawer-scroll .group-nav__link:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.doc-sidebar .group-nav__link[aria-current="true"],
.drawer-scroll .group-nav__link[aria-current="true"] {
  background: var(--surface-2);
  color: var(--ink);
  font-weight: 600;
  box-shadow: inset 2px 0 0 var(--ink);
}

.doc-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.doc-topbar {
  position: sticky;
  top: var(--rail-height);
  z-index: 20;
  padding: 0;
}

.doc-topbar__inner {
  width: 100%;
  max-width: 1140px;
  margin: 0 auto;
  padding: 6px 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.doc-topbar__left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  min-width: 0;
}

.doc-kind-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--rule);
  border-radius: 3px;
  background: var(--surface-1);
  font-size: var(--text-2xs);
  font-weight: 500;
  color: var(--ink-3);
  white-space: nowrap;
}

.doc-topbar__path {
  font-size: var(--text-xs);
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.doc-topbar__meta {
  font-size: var(--text-xs);
  color: var(--ink-3);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.doc-topbar__stat {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--ink-2);
  text-decoration: none;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  transition:
    background var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out),
    color var(--motion-fast) var(--ease-out);
}

.doc-topbar__stat:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.mobile-doc-drawer,
.mobile-toc-drawer {
  display: none;
}

.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--rule);
}

.doc-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rev-switcher {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--ui-radius);
  background: var(--surface-2);
  gap: 2px;
}

.rev-switcher__link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-2);
  text-decoration: none;
  white-space: nowrap;
}

.rev-switcher__link:hover {
  color: var(--ink);
}

.rev-switcher__link[aria-current="true"] {
  background: var(--surface-0);
  color: var(--ink);
  box-shadow: var(--shadow-chip);
}

.rev-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink);
  flex-shrink: 0;
}

.doc-workspace {
  width: 100%;
  max-width: 1140px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 76ch);
  justify-content: start;
  gap: 40px;
  padding: 32px 32px 80px;
}

.doc-workspace.docs-layout--with-toc {
  grid-template-columns: minmax(0, 76ch) 220px;
  justify-content: space-between;
}

.doc-workspace.doc-workspace--diff {
  grid-template-columns: minmax(0, 1fr);
}

.doc-canvas {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.rev-notice {
  padding: 9px 12px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

/* Document line numbers & highlight (anchored to .doc so all nesting depths align) */
.doc {
  position: relative;
  padding-left: 3.4rem;
}

.doc [data-line] {
  scroll-margin-top: calc(var(--rail-height) + 60px);
}

.doc [data-line]::before {
  content: attr(data-line);
  position: absolute;
  left: 0;
  width: 2.6rem;
  text-align: right;
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  line-height: calc(var(--text-reading) * 1.8);
  color: var(--line-number);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.doc h1[data-line]::before {
  line-height: calc(var(--text-h1-doc) * 1.32);
}

.doc h2[data-line]::before {
  line-height: calc(var(--text-h2) * 1.36);
}

.doc h3[data-line]::before {
  line-height: calc(var(--text-h3) * 1.42);
}

.doc h4[data-line]::before {
  line-height: calc(var(--text-h4) * 1.45);
}

.doc pre[data-line]::before {
  padding-top: 14px;
  line-height: calc(var(--text-sm) * 1.6);
}

.doc .doc-table-block[data-line]::before {
  padding-top: 8px;
  line-height: calc(var(--text-sm) * 1.55);
}

.doc ul[data-line]::before,
.doc ol[data-line]::before,
.doc blockquote[data-line]::before,
.doc table[data-line]::before,
.doc thead[data-line]::before,
.doc tbody[data-line]::before,
.doc tr[data-line]::before,
.doc li > p:first-child[data-line]::before {
  content: none;
}

.hl-anchor {
  display: inline-block;
  width: 0;
  height: 0;
  scroll-margin-top: calc(var(--rail-height) + 60px);
}

.doc .hl {
  background: var(--highlight);
  box-shadow: -4px 0 0 var(--highlight), 4px 0 0 var(--highlight), inset 3px 0 0 var(--highlight-bar);
  border-radius: 2px;
}

.doc li.hl {
  box-shadow: inset 3px 0 0 var(--highlight-bar);
  padding: 2px 8px 2px 10px;
  margin-left: 4px;
  border-radius: 0 3px 3px 0;
}

.doc li.hl + li.hl {
  margin-top: 4px;
}

/* Review item links & status chips inside review documents */
.prose a.doc-item-id {
  vertical-align: 1px;
  text-decoration: none;
}

.prose a.doc-item-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 10px;
  padding: 1px 7px;
  border: 1px solid var(--rule);
  border-radius: 999px;
  background: var(--surface-1);
  text-decoration: none;
  vertical-align: 1px;
  font-weight: 500;
  transition: background 100ms ease, border-color 100ms ease;
}

.prose a.doc-item-status:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
}

.doc-item-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin-left: 5px;
  vertical-align: middle;
  background: var(--dot-muted);
}

.doc-item-dot--open {
  background: var(--dot-open);
}

.doc-item-dot--clarified {
  background: var(--dot-ok);
}

.doc-item-dot--stale {
  background: var(--dot-danger);
}

/* Related review items backlink panel on source documents */
.doc-related {
  margin-top: 8px;
  padding-top: 24px;
  border-top: 1px solid var(--rule);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.doc-related__list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--rule);
}

.doc-related__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--rule);
  font-size: var(--text-sm);
}

.doc-related__title {
  flex: 1;
  min-width: 160px;
  color: var(--ink);
  font-weight: 500;
  text-decoration: none;
}

.doc-related__title:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.doc-related__meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-variant-numeric: tabular-nums;
}

/* Sticky Document TOC */
.doc-toc {
  position: sticky;
  top: calc(var(--rail-height) + 64px);
  align-self: start;
  max-height: calc(100dvh - var(--rail-height) - 88px);
  overflow-y: auto;
  border-left: 1px solid var(--rule);
  padding-left: 14px;
}

.doc-toc__title {
  margin: 0 0 8px;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink-3);
}

.doc-toc__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.doc-toc__link {
  position: relative;
  display: block;
  padding: 2px 0;
  font-size: var(--text-xs);
  line-height: 1.5;
  color: var(--ink-3);
  text-decoration: none;
  transition: color var(--motion-fast) var(--ease-out);
}

.doc-toc__link:hover {
  color: var(--ink);
}

.doc-toc__item--d0 > .doc-toc__link {
  color: var(--ink-2);
  font-weight: 500;
}

.doc-toc__item--d1 > .doc-toc__link {
  padding-left: 12px;
}

.doc-toc__item--d2 > .doc-toc__link {
  padding-left: 24px;
}

.doc-toc__link.is-active,
.doc-toc__link[aria-current="location"] {
  color: var(--ink);
  font-weight: 600;
}

.doc-toc .doc-toc__link.is-active::before,
.doc-toc .doc-toc__link[aria-current="location"]::before {
  content: "";
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: -15px;
  width: 2px;
  background: var(--ink);
}

.doc-toc__drawer-nav .doc-toc__link {
  padding-top: 6px;
  padding-bottom: 6px;
  font-size: var(--text-sm);
}

/* Unified Diff (matching src/render/diff.ts) */
.diff-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: var(--text-sm);
  color: var(--ink-2);
}

.diff-summary__label {
  font-weight: 600;
  color: var(--ink);
}

.diff-summary__stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.diff-stat--add {
  color: var(--dot-ok);
}

.diff-stat--del {
  color: var(--dot-danger);
}

.diff {
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  overflow: hidden;
  font-family: var(--ui-font-mono);
  font-size: var(--text-xs);
  line-height: 1.55;
  background: var(--surface-0);
}

.diff__row {
  display: grid;
  grid-template-columns: 44px 44px 20px minmax(0, 1fr);
}

.diff__num {
  padding: 1px 8px;
  text-align: right;
  color: var(--line-number);
  border-right: 1px solid var(--rule);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.diff__sign {
  text-align: center;
  user-select: none;
  color: var(--ink-3);
}

.diff__code {
  padding: 1px 10px 1px 2px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.diff__row--add {
  background: var(--diff-add-bg);
}

.diff__row--del {
  background: var(--diff-del-bg);
}

.diff__row--add .diff__sign {
  color: var(--dot-ok);
  font-weight: 600;
}

.diff__row--del .diff__sign {
  color: var(--dot-danger);
  font-weight: 600;
}

.diff__row--add .diff__num {
  background: var(--diff-add-gutter-bg);
  color: var(--diff-add-gutter-ink);
}

.diff__row--del .diff__num {
  background: var(--diff-del-gutter-bg);
  color: var(--diff-del-gutter-ink);
}

.diff__row--add ins {
  background: var(--diff-add-mark);
  text-decoration: none;
}

.diff__row--del del {
  background: var(--diff-del-mark);
  text-decoration: none;
}

.diff__fold {
  border-top: 1px solid var(--rule);
  border-bottom: 1px solid var(--rule);
}

.diff__fold:first-child {
  border-top: 0;
}

.diff__fold:last-child {
  border-bottom: 0;
}

.diff__fold[open] .diff__expand {
  border-bottom: 1px solid var(--rule);
}

.diff__expand {
  padding: 6px 12px;
  background: var(--surface-1);
  color: var(--ink-3);
  font-family: var(--ui-font-sans);
  font-size: var(--text-xs);
  cursor: pointer;
  transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out);
}

.diff__expand:hover {
  background: var(--surface-2);
  color: var(--ink);
}

/* ---------- Login Shell ---------- */

.login-shell {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 24px 16px;
  background: var(--surface-1);
}

.login-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-reading);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ink);
}

.login-card {
  width: 100%;
  max-width: 380px;
  background: var(--surface-0);
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  padding: 28px 26px;
  gap: 16px;
}

.login-head h1 {
  margin: 0;
  font-size: var(--text-h1-login);
  font-weight: 600;
  letter-spacing: -0.015em;
  text-wrap: balance;
}

.login-foot {
  margin: 4px 0 0;
  text-align: center;
}

/* ---------- Responsive Breakpoints ---------- */

@media (max-width: 1279px) {
  .detail-body {
    display: block;
    overflow-y: auto;
  }

  .detail-context,
  .detail-workbench {
    overflow: visible;
  }

  .detail-workbench {
    border-left: 0;
    border-top: 1px solid var(--rule);
    background: var(--surface-0);
    padding: 24px 36px 72px;
  }

  .detail-workbench__inner {
    max-width: 780px;
    margin: 0 auto;
  }

  .detail-workbench .decision-card {
    background: var(--surface-1);
    --table-scroll-bg: var(--surface-1);
  }
}

@media (max-width: 1160px) {
  .doc-workspace.docs-layout--with-toc {
    grid-template-columns: minmax(0, 76ch);
    justify-content: start;
  }

  .doc-toc {
    display: none;
  }

  .mobile-toc-drawer {
    display: inline-flex;
  }
}

@media (max-width: 960px) {
  .top-rail {
    padding: 0 12px;
  }

  .rail-progress {
    display: none;
  }

  .brand__title {
    max-width: 120px;
  }

  .user-menu__role {
    display: none;
  }

  /* Responsive single-pane Master-Detail toggle */
  html:has(body[data-page="list"]),
  html:has(body[data-page="item"]),
  body[data-page="list"],
  body[data-page="item"] {
    height: auto;
    overflow: visible;
  }

  .triage-shell {
    display: block;
    height: auto;
    overflow: visible;
  }

  .triage-panes {
    display: block;
    overflow: visible;
  }

  .group-rail {
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    max-height: none;
    padding: 8px 14px;
    gap: 6px;
    scroll-padding-inline: 14px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    mask-image: linear-gradient(to right, black calc(100% - 20px), transparent);
  }

  .group-rail::-webkit-scrollbar {
    display: none;
  }

  .group-rail .group-nav__link {
    min-height: 30px;
    padding: 4px 10px;
  }

  .group-rail .group-nav__name {
    max-width: 68vw;
  }

  .status-tabs__group--states {
    justify-content: flex-start;
    gap: 10px;
  }

  .triage-master {
    border-right: 0;
    min-height: calc(100dvh - var(--rail-height));
  }

  body[data-page="list"] .queue-item.is-selected {
    background: transparent;
    box-shadow: none;
  }

  body[data-page="list"] .queue-item.is-selected:hover {
    background: var(--surface-2);
  }

  body[data-page="list"] .triage-detail {
    display: none;
  }

  body[data-page="item"] .group-rail,
  body[data-page="item"] .triage-master {
    display: none;
  }

  .triage-detail {
    overflow: visible;
  }

  .detail-strip {
    position: sticky;
    top: var(--rail-height);
    z-index: 20;
    padding: 6px 12px;
    flex-wrap: nowrap;
  }

  .detail-strip .breadcrumbs {
    display: none;
  }

  .pager .kbd {
    display: none;
  }

  .detail-back-link {
    display: inline-flex;
  }

  .detail-body {
    overflow: visible;
  }

  .detail-context {
    padding: 20px 16px 28px;
  }

  .detail-workbench {
    padding: 20px 16px 64px;
  }

  .item-head h1 {
    font-size: var(--text-h1-login);
  }

  .mobile-jump {
    display: flex;
  }

  /* Document reader mobile */
  .doc-shell {
    grid-template-columns: minmax(0, 1fr);
  }

  .doc-sidebar {
    display: none;
  }

  .mobile-doc-drawer {
    display: inline-flex;
  }

  .doc-topbar {
    position: static;
  }

  .doc-topbar__inner {
    padding: 8px 16px;
  }

  .doc-workspace {
    padding: 20px 16px 64px;
  }

  .settings-section {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .fields dt {
    border-bottom: 0;
    padding-bottom: 2px;
  }

  .fields dd {
    padding-top: 0;
  }

  .shortcut-sections {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .brand__title,
  .top-rail__slash,
  .rail-export,
  .rail-shortcuts,
  .top-rail__sep {
    display: none;
  }

  .top-nav__link {
    padding: 0 7px;
    font-size: var(--text-sm);
  }

  .doc-topbar__path,
  .doc-topbar__meta,
  .doc-kind-tag {
    display: none;
  }

  .doc-topbar__inner {
    padding: 8px 12px;
    gap: 6px 8px;
  }

  .doc {
    padding-left: 2.3rem;
  }

  .doc [data-line]::before {
    width: 1.85rem;
    font-size: var(--text-2xs);
  }

  .excerpt__line {
    grid-template-columns: 20px 30px minmax(0, 1fr) auto;
    gap: 0 4px;
    padding: 2px 10px 2px 6px;
  }

  .inline-thread,
  .excerpt__lines > .inline-composer {
    margin-left: 56px;
    margin-right: 10px;
  }

  .inline-thread::before,
  .excerpt__lines > .inline-composer::before {
    left: -14px;
  }

  .diff__row {
    grid-template-columns: 32px 32px 16px minmax(0, 1fr);
  }

  .diff__num {
    padding: 1px 4px;
    font-size: var(--text-2xs);
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}

@page {
  margin: 14mm 14mm 16mm;
}

@media print {
  :root,
  :root[data-color-scheme] {
    color-scheme: light;
    --ink: oklch(0% 0 0);
    --ink-body: oklch(15% 0 0);
    --ink-2: oklch(28% 0 0);
    --ink-3: oklch(44% 0 0);
    --ink-4: oklch(52% 0 0);
    --surface-0: oklch(100% 0 0);
    --surface-1: oklch(100% 0 0);
    --surface-2: oklch(96% 0 0);
    --surface-3: oklch(94% 0 0);
    --surface-code: oklch(96% 0 0);
    --surface-comment: oklch(98% 0 0);
    --rule: oklch(85% 0 0);
    --rule-strong: oklch(68% 0 0);
    --rule-link: oklch(68% 0 0);
    --line-number: oklch(48% 0 0);
    --shadow-card: none;
    --shadow-card-hover: none;
    --shadow-chip: none;
    --ui-shadow: none;
    --ui-background: oklch(100% 0 0);
    --ui-foreground: oklch(0% 0 0);
    --ui-muted: oklch(96% 0 0);
    --ui-muted-foreground: oklch(44% 0 0);
    --ui-border: oklch(85% 0 0);
    --text-2xs: 8pt;
    --text-xs: 8.5pt;
    --text-sm: 9.5pt;
    --text-base: 10pt;
    --text-reading: 10.5pt;
  }

  .tag__dot,
  .tag--sev-0,
  .tag--applied::before,
  .doc-item-dot,
  .alert,
  .decision-card,
  .doc .hl,
  .excerpt__line.is-hit,
  .diff__row--add,
  .diff__row--del,
  .diff__row--add .diff__num,
  .diff__row--del .diff__num,
  .diff__row--add ins,
  .diff__row--del del {
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }

  .top-rail,
  .bare-theme,
  .skip-link,
  .group-rail,
  .detail-back-link,
  .pager,
  .mobile-jump,
  .master-head,
  .pagination,
  .doc-sidebar,
  .doc-toc,
  .mobile-doc-drawer,
  .mobile-toc-drawer,
  .doc-toolbar,
  .doc-callout,
  .alert--dismissible,
  .alert__dismiss,
  .section-head__hint,
  .excerpt__add-btn,
  .excerpt__comment-badge,
  .inline-composer,
  .inline-thread__foot,
  .resolution-box,
  .discussion-group__composer,
  .detail-block--clarify:has(form),
  .detail-workbench:not(:has(.decision-card, .readonly-note)),
  .asset-tile__actions,
  .doc-row__chevron,
  .settings-section--appearance,
  .settings-section:has(form),
  ui-dialog,
  ui-drawer,
  [data-slot="menu-content"],
  [data-slot="select-content"],
  [data-slot="tooltip-content"],
  .kbd {
    display: none;
  }

  html,
  body,
  html:has(body[data-page="list"]),
  html:has(body[data-page="item"]),
  body[data-page="list"],
  body[data-page="item"] {
    height: auto;
    min-height: 0;
    overflow: visible;
    background: var(--surface-0);
    color: var(--ink);
  }

  .triage-shell,
  .triage-panes,
  .triage-master,
  .master-list,
  .triage-detail,
  .detail-body,
  .detail-scroll,
  .detail-context,
  .detail-workbench,
  .doc-shell,
  .doc-main,
  .doc-workspace,
  .doc-workspace.docs-layout--with-toc,
  .doc-workspace.doc-workspace--diff {
    display: block;
    position: static;
    width: auto;
    max-width: none;
    height: auto;
    min-height: 0;
    max-height: none;
    overflow: visible;
    border: 0;
    background: transparent;
  }

  body[data-page="item"] .triage-master,
  body[data-page="list"] .triage-detail {
    display: none;
  }

  body[data-page="list"] .queue-item.is-selected {
    box-shadow: none;
    background: transparent;
  }

  body[data-page="list"] .queue-item .item-link {
    display: block;
    -webkit-line-clamp: unset;
    overflow: visible;
  }

  .detail-strip,
  .doc-topbar {
    position: static;
    min-height: 0;
    padding: 0 0 8px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--rule);
  }

  .doc-topbar__inner {
    padding: 0;
    max-width: none;
  }

  .detail-context {
    padding: 0;
  }

  .detail-sheet {
    max-width: none;
    gap: 18px;
  }

  .detail-workbench {
    padding: 18px 0 0;
    margin-top: 18px;
    border-top: 1px solid var(--rule);
  }

  .detail-workbench__inner {
    max-width: none;
    gap: 16px;
  }

  .prose a.ref,
  .fields a.ref,
  .doc-related a.ref {
    box-shadow: none;
  }

  .page-sheet,
  .page-sheet--narrow {
    max-width: none;
    padding: 0;
    gap: 18px;
  }

  .doc-workspace {
    padding: 12px 0 0;
  }

  .doc {
    padding-left: 2.8rem;
  }

  .doc [data-line]::before {
    width: 2.2rem;
  }

  .discussion-group__history ui-collapsible-panel,
  .discussion-group__history ui-collapsible-panel[hidden] {
    display: block;
    content-visibility: visible;
    height: auto;
    overflow: visible;
  }

  .discussion-group__history [data-slot="collapsible-trigger"]::after {
    display: none;
  }

  .doc-table-scroll {
    overflow: visible;
    background: none;
  }

  .doc-table-scroll > table {
    width: 100%;
  }

  .doc-table-scroll th {
    white-space: normal;
  }

  .doc-table-scroll td {
    max-width: none;
  }

  .prose thead {
    display: table-header-group;
  }

  .prose pre,
  .excerpt__lines {
    overflow: visible;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .excerpt__line {
    grid-template-columns: 36px minmax(0, 1fr);
    padding: 2px 8px;
  }

  .inline-thread {
    margin: 6px 10px 10px 44px;
    box-shadow: none;
  }

  .inline-thread::before {
    left: -12px;
  }

  .diff {
    overflow: visible;
  }

  h1,
  h2,
  h3,
  h4,
  .section-title,
  .item-head,
  .excerpt__head,
  .inline-thread__head {
    break-after: avoid;
    page-break-after: avoid;
  }

  .decision-card,
  .alert,
  .inline-thread__item,
  .entry,
  .queue-item,
  .doc-row,
  .doc-related__row,
  .asset-tile--image,
  .prose blockquote,
  .prose pre,
  .prose img,
  .prose tr,
  .diff__row {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  p,
  li {
    orphans: 3;
    widows: 3;
  }
}
`;

export interface Stylesheet {
  href: string;
  css: string;
}

export interface ClientScript {
  href: string;
  js: string;
}

function stylesheet(name: string, css: string): Stylesheet {
  const hash = createHash("sha256").update(css).digest("hex").slice(0, 12);
  return { href: `/assets/${name}.${hash}.css`, css };
}

function resolveClientBundle(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "web-client.js"),
    join(currentDir, "../../dist/web-client.js"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  return "";
}

function resolveUiSdkCss(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(currentDir, "ui-sdk.css"), join(currentDir, "../../dist/ui-sdk.css")];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  // Fallback for dev/test via tsx before a full build.
  return readFileSync(createRequire(import.meta.url).resolve("@ui-sdk/core/web.css"), "utf8");
}

export const STYLESHEETS: readonly Stylesheet[] = [
  stylesheet("ui-sdk", resolveUiSdkCss()),
  stylesheet("site", SITE_CSS),
];

const clientBundle = resolveClientBundle();
const clientHash = createHash("sha256").update(clientBundle).digest("hex").slice(0, 12);

export const CLIENT_SCRIPT: ClientScript = {
  href: `/assets/ui.${clientHash}.js`,
  js: clientBundle,
};
