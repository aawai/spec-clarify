import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_CSS = `@layer ui-sdk;

:root {
  color-scheme: light;

  /* Architectural Monochrome Palette (Vercel / Swiss Grid Precision) */
  --ink: oklch(11% 0 0);
  --ink-2: oklch(34% 0 0);
  --ink-3: oklch(48% 0 0);
  --surface-0: oklch(100% 0 0);
  --surface-1: oklch(98.4% 0 0);
  --surface-2: oklch(95.4% 0 0);
  --rule: oklch(91% 0 0);
  --rule-strong: oklch(80% 0 0);

  /* @ui-sdk/core token bridge */
  --ui-background: var(--surface-0);
  --ui-foreground: var(--ink);
  --ui-muted: var(--surface-2);
  --ui-muted-foreground: var(--ink-3);
  --ui-border: var(--rule);
  --ui-input: oklch(72% 0 0);
  --ui-input-hover: oklch(46% 0 0);
  --ui-primary: oklch(11% 0 0);
  --ui-primary-hover: oklch(24% 0 0);
  --ui-primary-foreground: oklch(100% 0 0);
  --ui-destructive: oklch(46% 0.21 25);
  --ui-ring: oklch(11% 0 0 / 0.14);
  --ui-ring-border: oklch(11% 0 0);
  --ui-overlay: oklch(11% 0 0 / 0.42);
  --ui-shadow:
    0 4px 12px oklch(11% 0 0 / 0.08),
    0 18px 40px -12px oklch(11% 0 0 / 0.18);
  --ui-radius: 5px;
  --ui-spacing: 0.25rem;
  --ui-font-size: 0.875rem;
  --ui-line-height: 1.55;
  --ui-font-sans:
    -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC",
    "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;
  --ui-font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;

  /* Restrained semantic signal dots only */
  --dot-danger: oklch(52% 0.21 25);
  --dot-open: oklch(66% 0.165 65);
  --dot-ok: oklch(50% 0.14 152);
  --dot-muted: oklch(52% 0 0);

  /* Alert / highlight surfaces */
  --alert-danger-bg: oklch(97.5% 0.015 24);
  --alert-danger-bar: oklch(52% 0.21 25);
  --alert-ok-bg: oklch(97.6% 0.014 152);
  --alert-ok-bar: oklch(48% 0.14 152);

  --highlight: oklch(96.5% 0.055 92);
  --highlight-bar: oklch(66% 0.16 70);
  --line-number: oklch(52% 0 0);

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
    scrollbar-color: oklch(11% 0 0 / 0.18) transparent;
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
  background-color: oklch(11% 0 0 / 0.18);
}

::-webkit-scrollbar-thumb:hover {
  background-color: oklch(11% 0 0 / 0.36);
}

html {
  background: var(--surface-0);
  color: var(--ink);
  font-family: var(--ui-font-sans);
  font-size: 16px;
  line-height: 1.55;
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
  font-size: 11px;
  font-weight: 700;
  letter-spacing: -0.02em;
  flex-shrink: 0;
}

.brand__title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.015em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
}

.top-rail__slash {
  color: var(--rule-strong);
  font-size: 14px;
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
  font-size: 13.5px;
  font-weight: 500;
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 120ms ease, border-color 120ms ease;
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
  font-size: 12px;
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rail-progress ui-progress-label {
  color: var(--ink-3);
  font-size: 12px;
  font-weight: 500;
}

.rail-progress ui-progress-value {
  font-family: var(--ui-font-mono);
  font-size: 11.5px;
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
  background: oklch(74% 0 0);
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
  border-radius: var(--ui-radius);
  color: var(--ink-2);
  font-size: 12.5px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: background 100ms ease, color 100ms ease;
}

.rail-action:hover {
  background: var(--surface-2);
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
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
}

.icon-btn:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.user-menu__role {
  margin-left: 4px;
  font-size: 11.5px;
  color: var(--ink-3);
  font-weight: 400;
}

.rail-logout-form {
  margin: 0;
  display: inline-flex;
}

.top-rail ui-button > a,
.top-rail ui-button > button {
  border-color: transparent;
  background: transparent;
  color: var(--ink-2);
}

.top-rail ui-button > a:hover,
.top-rail ui-button > button:hover {
  background: var(--surface-2);
  color: var(--ink);
}

/* Shortcuts Dialog */
.dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.dialog-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 18px;
  padding-top: 12px;
  border-top: 1px solid var(--rule);
}

.shortcut-sections {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}

.shortcut-group__title {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-3);
}

.shortcut-list {
  margin: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 12px;
  align-items: center;
  font-size: 13px;
}

.shortcut-list dt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.shortcut-list dd {
  margin: 0;
  color: var(--ink-2);
}

/* ---------- @ui-sdk/web refinements ---------- */

ui-button > button,
ui-button > a {
  border-radius: var(--ui-radius);
  font-weight: 500;
  letter-spacing: -0.005em;
  text-decoration: none;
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
  font-size: 14px;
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
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
}

ui-button > [data-variant="solid"] .kbd {
  border-color: oklch(100% 0 0 / 0.28);
  background: oklch(100% 0 0 / 0.14);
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
  font-size: 13.5px;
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
  font-size: 13.5px;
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
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-3);
  letter-spacing: 0.03em;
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
  font-size: 12px;
  line-height: 1.45;
  color: var(--ink-2);
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
  max-width: 100%;
  transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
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
  color: oklch(86% 0 0);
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
  font-size: 11px;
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
  padding: 0 12px;
}

.status-tabs__group--states {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 6px;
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
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  white-space: nowrap;
  flex-shrink: 0;
  transition: color 100ms ease, border-color 100ms ease;
}

.status-tab.is-zero {
  color: oklch(62% 0 0);
}

.status-tab.is-zero .tab-count {
  color: oklch(68% 0 0);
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
  font-size: 10.5px;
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
  font-size: 12.5px;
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
  font-size: 11.5px;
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
  font-size: 12px;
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
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.42;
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
  font-size: 11.5px;
  color: var(--ink-3);
  min-width: 0;
}

.queue-item__group {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-item__meta {
  font-size: 11px;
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
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--rule);
  background: var(--surface-1);
  font-size: 11.5px;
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
  font-size: 11.5px;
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
  font-size: 13.5px;
  color: var(--ink-2);
  max-width: 36ch;
}

/* ---------- Detail Stage (Right Pure White Reading & Decision Stage) ---------- */

.triage-detail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface-0);
  overflow: hidden;
  transition: opacity 100ms ease;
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
  font-size: 12.5px;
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
  font-size: 12px;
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
  font-size: 12.5px;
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
  font-size: 11.5px;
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
}

.detail-workbench .decision-card.is-stale {
  background: var(--alert-danger-bg);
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
  font-size: 1.75rem;
  font-weight: 650;
  line-height: 1.28;
  letter-spacing: -0.025em;
  color: var(--ink);
}

.item-head__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 12.5px;
  color: var(--ink-3);
}

.item-head__source {
  font-family: var(--ui-font-mono);
  font-size: 12px;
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
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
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
  grid-template-columns: 116px minmax(0, 1fr);
  border-top: 1px solid var(--rule);
}

.fields dt,
.fields dd,
.profile dt,
.profile dd {
  margin: 0;
  padding: 9px 0;
  border-bottom: 1px solid var(--rule);
  font-size: 13.5px;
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
  font-size: 12px;
  color: var(--ink-3);
  text-decoration: none;
  border-bottom: 1px solid var(--rule);
  padding-bottom: 1px;
  transition: color 100ms ease, border-color 100ms ease;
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
  font-size: 12.5px;
  padding-top: 4px;
}

/* Editorial Prose */
.prose {
  font-size: 14px;
  line-height: 1.85;
  letter-spacing: 0.015em;
  color: oklch(22% 0 0);
  overflow-wrap: anywhere;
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

.prose p,
.prose ul,
.prose ol,
.prose blockquote,
.prose pre,
.prose table {
  margin: 0 0 16px;
}

.detail-block--review .prose > p,
.detail-block--review .prose > ul,
.detail-block--review .prose > ol,
.detail-block--review .prose > blockquote,
.detail-block--review .prose > h1,
.detail-block--review .prose > h2,
.detail-block--review .prose > h3,
.detail-block--review .prose > h4 {
  max-width: 660px;
}

.conclusion__body,
.entry__body,
.inline-thread__body {
  font-size: 13.5px;
  line-height: 1.75;
}

.prose ul,
.prose ol {
  padding-left: 1.45em;
}

.prose li + li {
  margin-top: 8px;
}

.prose a {
  color: var(--ink);
  text-decoration: underline;
  text-decoration-color: oklch(72% 0 0);
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
  transition: text-decoration-color 100ms ease;
}

.prose a:hover {
  text-decoration-color: var(--ink);
}

.prose a.ref,
.fields a.ref {
  display: inline-block;
  margin: 0 1px;
  padding: 0 5px;
  border: 1px solid var(--rule);
  border-radius: 3px;
  background: var(--surface-1);
  font-family: var(--ui-font-mono);
  font-size: 0.85em;
  line-height: 1.5;
  letter-spacing: 0;
  color: var(--ink-2);
  text-decoration: none;
  vertical-align: baseline;
  transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
}

.prose a.ref:hover,
.fields a.ref:hover {
  background: var(--surface-2);
  border-color: var(--rule-strong);
  color: var(--ink);
}

.prose code {
  font-size: 0.86em;
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--surface-2);
  color: var(--ink);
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

.prose table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}

.prose th,
.prose td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--rule);
  text-align: left;
  vertical-align: top;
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

/* Source Excerpts & GitHub PR-style Inline Comment Threads */
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.section-head__hint {
  font-size: 11.5px;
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
  font-size: 11.5px;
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
  font-size: 11.5px;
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
  font-size: 12.5px;
  line-height: 1.65;
}

.excerpt__line {
  position: relative;
  display: grid;
  grid-template-columns: 24px 38px minmax(0, 1fr) auto;
  align-items: start;
  gap: 0 6px;
  padding: 2px 12px 2px 6px;
  transition: background 80ms ease;
}

.excerpt__line.has-comments {
  background: oklch(97.8% 0 0);
}

.excerpt__line:hover {
  background: var(--surface-1);
}

.excerpt__line.is-hit {
  background: var(--highlight);
  box-shadow: inset 3px 0 0 var(--highlight-bar);
}

.excerpt__line.is-hit:hover {
  background: oklch(95% 0.06 90);
}

.excerpt__line.is-commenting,
.excerpt__line:has(+ .inline-thread:hover),
.excerpt__line:has(+ .inline-thread:focus-within) {
  background: oklch(94.2% 0 0);
  box-shadow: inset 3px 0 0 var(--ink);
}

.excerpt__line.is-hit.is-commenting,
.excerpt__line.is-hit:has(+ .inline-thread:hover),
.excerpt__line.is-hit:has(+ .inline-thread:focus-within) {
  background: oklch(93.8% 0.072 88);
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
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 90ms ease;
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
    opacity: 0.72;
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
  margin: 6px 12px 12px 30px;
  border: 1px solid var(--rule-strong);
  border-left: 3px solid var(--ink);
  border-radius: 0 var(--ui-radius) var(--ui-radius) 0;
  background: var(--surface-0);
  box-shadow: 0 2px 10px oklch(11% 0 0 / 0.06);
  font-family: var(--ui-font-sans);
  overflow: hidden;
  transition: border-color 100ms ease, box-shadow 100ms ease;
}

.inline-thread:hover {
  border-color: oklch(68% 0 0);
  box-shadow: 0 3px 12px oklch(11% 0 0 / 0.08);
}

.inline-thread__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px;
  background: var(--surface-1);
  border-bottom: 1px solid var(--rule);
  font-size: 11.5px;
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
  background: var(--ink);
  flex-shrink: 0;
}

.inline-thread__count {
  font-size: 11px;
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
  transition: background 90ms ease, box-shadow 90ms ease;
}

.inline-thread__item:hover {
  background: oklch(94.8% 0 0);
  box-shadow: inset 2px 0 0 var(--ink);
}

.inline-thread__item:last-child {
  border-bottom: 0;
}

.inline-thread__avatar {
  width: 22px;
  height: 22px;
  font-size: 11px;
  background: var(--surface-2);
  color: var(--ink);
  border: 1px solid var(--rule);
}

.inline-thread__main {
  min-width: 0;
}

.inline-thread__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 12px;
  margin-bottom: 4px;
}

.inline-thread__body {
  font-size: 13.5px;
  line-height: 1.65;
}

.inline-thread__foot {
  padding: 6px 14px;
  background: var(--surface-1);
  border-top: 1px solid var(--rule);
  transition: background 90ms ease;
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
  font-size: 12px;
  color: var(--ink-3);
  cursor: pointer;
}

.inline-thread__reply-btn:hover {
  color: var(--ink);
}

.inline-composer {
  margin: 6px 12px 10px 30px;
  padding: 12px 14px;
  border: 1px solid var(--rule-strong);
  border-left: 3px solid var(--ink);
  border-radius: 0 var(--ui-radius) var(--ui-radius) 0;
  background: var(--surface-1);
  font-family: var(--ui-font-sans);
}

.inline-thread .inline-composer {
  margin: 0;
  border: 0;
  border-top: 1px solid var(--rule);
  border-radius: 0;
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
  font-size: 12px;
  color: var(--ink-3);
}

.conclusion__resolution {
  margin: 0;
  padding-top: 10px;
  border-top: 1px solid var(--rule);
  font-size: 12.5px;
}

.resolution-box {
  padding-top: 8px;
  border-top: 1px solid var(--rule);
}

.resolution-box__trigger {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-2);
  text-decoration: underline;
  text-decoration-color: var(--rule-strong);
  text-underline-offset: 3px;
  cursor: pointer;
}

.resolution-box__trigger:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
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
  min-width: 220px;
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
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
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

.field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.field-hint {
  font-size: 12px;
  color: var(--ink-3);
}

.field-hint code {
  font-size: 11.5px;
  background: var(--surface-2);
  padding: 0 4px;
  border-radius: 3px;
}

.field-action,
.inline-action-btn {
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

.field-action:hover,
.inline-action-btn:hover {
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

.form-actions__right {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-left: auto;
}

.char-count {
  font-family: var(--ui-font-mono);
  font-size: 11.5px;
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
  font-size: 12px;
  margin-bottom: 6px;
}

.entry__author {
  font-weight: 600;
  color: var(--ink);
}

.entry__body {
  font-size: 14.5px;
}

.entry__deduped {
  margin: 0;
  font-size: 13px;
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

.sheet-head h1 {
  margin: 0;
  font-size: 1.625rem;
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.25;
}

.sheet-head p {
  margin: 0;
  font-size: 13.5px;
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
  gap: 8px;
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
}

.asset-tile__thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.asset-tile__meta {
  font-size: 11.5px;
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
  font-size: 10.5px;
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
  font-size: 12.5px;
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
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-3);
}

.doc-sidebar .group-nav__section:first-child,
.drawer-scroll .group-nav__section:first-child {
  margin-top: 0;
}

.doc-sidebar .group-nav__link,
.drawer-scroll .group-nav__link {
  display: block;
  padding: 6px 8px;
  border-radius: 4px;
  font-size: 13px;
  color: var(--ink-2);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-sidebar .group-nav__link:hover,
.drawer-scroll .group-nav__link:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.doc-sidebar .group-nav__link[aria-current="true"],
.drawer-scroll .group-nav__link[aria-current="true"] {
  background: var(--ink);
  color: var(--surface-0);
  font-weight: 500;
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
}

.doc-topbar__left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.mobile-doc-drawer {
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
  box-shadow: 0 1px 2px oklch(11% 0 0 / 0.08);
}

.rev-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink);
}

.doc-workspace {
  display: grid;
  grid-template-columns: minmax(0, 76ch);
  justify-content: center;
  gap: 40px;
  padding: 32px 32px 80px;
}

.doc-workspace.docs-layout--with-toc {
  grid-template-columns: minmax(0, 76ch) 200px;
}

.doc-canvas {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.rev-notice {
  padding: 9px 12px;
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  background: var(--surface-1);
  font-size: 12.5px;
  color: var(--ink-2);
}

.doc-meta-hint {
  margin: 0;
  font-size: 12.5px;
}

/* Document line numbers & highlight (preserve list-item geometry) */
.doc {
  position: relative;
  padding-left: 3.4rem;
}

.doc [data-line] {
  position: relative;
  scroll-margin-top: calc(var(--rail-height) + 60px);
}

.doc [data-line]::before {
  content: attr(data-line);
  position: absolute;
  left: -3.4rem;
  width: 2.6rem;
  text-align: right;
  font-family: var(--ui-font-mono);
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--line-number);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.doc ul[data-line]::before,
.doc ol[data-line]::before {
  content: none;
}

.doc li[data-line]::before {
  left: -4.85rem;
}

.doc .hl {
  background: var(--highlight);
  box-shadow: -4px 0 0 var(--highlight), 4px 0 0 var(--highlight), inset 3px 0 0 var(--highlight-bar);
  border-radius: 2px;
}

.doc li.hl {
  box-shadow: inset 3px 0 0 var(--highlight-bar);
  padding-left: 6px;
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
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-3);
}

.doc-toc__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.doc-toc__link {
  display: block;
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--ink-3);
  text-decoration: none;
}

.doc-toc__link:hover {
  color: var(--ink);
}

.doc-toc__item--l3 .doc-toc__link {
  padding-left: 10px;
}

.doc-toc__item--l4 .doc-toc__link {
  padding-left: 20px;
}

/* Unified Diff (matching src/render/diff.ts) */
.diff-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 13px;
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
  font-size: 12px;
  font-weight: 600;
}

.diff-stat--add {
  color: var(--dot-ok);
}

.diff-stat--del {
  color: var(--dot-danger);
}

.diff-summary__hint {
  margin-left: auto;
  font-size: 12px;
}

.diff {
  border: 1px solid var(--rule);
  border-radius: var(--ui-radius);
  overflow: hidden;
  font-family: var(--ui-font-mono);
  font-size: 12.5px;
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
  background: oklch(96% 0.03 150);
}

.diff__row--del {
  background: oklch(96% 0.025 22);
}

.diff__row--add ins {
  background: oklch(88% 0.075 150);
  text-decoration: none;
}

.diff__row--del del {
  background: oklch(88% 0.065 22);
  text-decoration: none;
}

.diff__fold {
  border-top: 1px solid var(--rule);
  border-bottom: 1px solid var(--rule);
}

.diff__expand {
  padding: 6px 12px;
  background: var(--surface-1);
  color: var(--ink-3);
  font-family: var(--ui-font-sans);
  font-size: 12px;
  cursor: pointer;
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
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.015em;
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
  font-size: 1.375rem;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.login-subtitle {
  margin: -8px 0 2px;
  font-size: 13px;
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
  }
}

@media (max-width: 1160px) {
  .doc-workspace.docs-layout--with-toc {
    grid-template-columns: minmax(0, 76ch);
  }

  .doc-toc {
    display: none;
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
    padding: 8px 14px;
    flex-wrap: wrap;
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
    font-size: 1.425rem;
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
    font-size: 13px;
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

const uiSdkCoreRoot = dirname(createRequire(import.meta.url).resolve("@ui-sdk/core/package.json"));

export const STYLESHEETS: readonly Stylesheet[] = [
  stylesheet("ui-sdk", readFileSync(join(uiSdkCoreRoot, "dist/web.css"), "utf8")),
  stylesheet("site", SITE_CSS),
];

const clientBundle = resolveClientBundle();
const clientHash = createHash("sha256").update(clientBundle).digest("hex").slice(0, 12);

export const CLIENT_SCRIPT: ClientScript = {
  href: `/assets/ui.${clientHash}.js`,
  js: clientBundle,
};
