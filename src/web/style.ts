import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_CSS = `@layer ui-sdk;

:root {
  color-scheme: light;
  --bg-canvas: oklch(97.6% 0.003 245);
  --bg-rail: oklch(95.4% 0.005 245);
  --ui-background: oklch(100% 0 0);
  --ui-foreground: oklch(18.5% 0.014 250);
  --ui-muted: oklch(94.6% 0.005 245);
  --ui-muted-foreground: oklch(43.5% 0.015 250);
  --ui-border: oklch(88.5% 0.008 245);
  --ui-input: oklch(62% 0.012 245);
  --ui-primary: oklch(38% 0.125 258);
  --ui-primary-foreground: oklch(100% 0 0);
  --ui-destructive: oklch(46% 0.185 24);
  --ui-ring: oklch(42% 0.14 258 / 0.28);
  --ui-ring-border: oklch(38% 0.125 258);
  --ui-overlay: oklch(18% 0.015 250 / 0.42);
  --ui-shadow:
    0 1px 2px oklch(18% 0.015 250 / 0.06),
    0 10px 28px -8px oklch(18% 0.015 250 / 0.16);
  --ui-radius: 6px;
  --ui-spacing: 0.25rem;
  --ui-font-size: 0.875rem;
  --ui-line-height: 1.55;
  --ui-font-sans:
    -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC",
    "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;
  --ui-font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;

  --header-height: 52px;
  --highlight: oklch(95.5% 0.075 95);
  --highlight-bar: oklch(72% 0.15 78);
  --line-number: oklch(47% 0.014 250);

  --tone-open-fg: oklch(40% 0.12 62);
  --tone-open-bg: oklch(96% 0.032 78);
  --tone-open-border: oklch(84% 0.07 75);
  --tone-open-dot: oklch(60% 0.155 62);

  --tone-clarified-fg: oklch(36% 0.11 154);
  --tone-clarified-bg: oklch(95.5% 0.028 154);
  --tone-clarified-border: oklch(83% 0.065 154);
  --tone-clarified-dot: oklch(52% 0.14 154);

  --tone-stale-fg: oklch(43% 0.175 24);
  --tone-stale-bg: oklch(95.5% 0.032 24);
  --tone-stale-border: oklch(82% 0.08 24);
  --tone-stale-dot: oklch(54% 0.195 24);

  --tone-awaiting-fg: oklch(38% 0.13 258);
  --tone-awaiting-bg: oklch(95.5% 0.028 258);
  --tone-awaiting-border: oklch(82% 0.065 258);
  --tone-awaiting-dot: oklch(48% 0.15 258);

  --tone-applied-fg: oklch(36% 0.015 250);
  --tone-applied-bg: oklch(94.5% 0.006 250);
  --tone-applied-border: oklch(84% 0.01 250);

  --sev-0-fg: oklch(100% 0 0);
  --sev-0-bg: oklch(44% 0.185 24);
  --sev-0-border: oklch(44% 0.185 24);
}

*, *::before, *::after { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--bg-canvas);
  color: var(--ui-foreground);
  font-family: var(--ui-font-sans);
  font-size: 0.875rem;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

a {
  color: var(--ui-primary);
  text-decoration: none;
  text-underline-offset: 0.2em;
}
a:hover { text-decoration: underline; }

:is(.prose, .fields, .doc, .page-head p, .alert, .field-hint, .entry__deduped, .item-head__meta, .list-footer, .doc-callout) a:not([data-slot="button"]):not(.tag) {
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.2em;
  text-decoration-color: color-mix(in oklab, currentColor 45%, transparent);
}
:is(.prose, .fields, .doc, .page-head p, .alert, .field-hint, .entry__deduped, .item-head__meta, .list-footer, .doc-callout) a:not([data-slot="button"]):not(.tag):hover {
  text-decoration-color: currentColor;
}

h1, h2, h3 { color: var(--ui-foreground); margin: 0; }
:focus-visible { outline: 2px solid var(--ui-ring-border); outline-offset: 2px; }
::selection { background: oklch(42% 0.14 258 / 0.16); color: var(--ui-foreground); }

.muted { color: var(--ui-muted-foreground); }
.mono { font-family: var(--ui-font-mono); }
.nowrap { white-space: nowrap; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.skip-link {
  position: fixed;
  left: -9999px;
  top: 8px;
  z-index: 40;
  padding: 8px 14px;
  border-radius: var(--ui-radius);
  background: var(--ui-primary);
  color: var(--ui-primary-foreground);
  font-weight: 600;
  font-size: 0.8125rem;
}
.skip-link:focus { left: 16px; text-decoration: none; }

.kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid color-mix(in oklab, currentColor 28%, transparent);
  background: color-mix(in oklab, currentColor 8%, transparent);
  color: inherit;
  font-family: var(--ui-font-mono);
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1;
}

/* ui-sdk component refinements */
[data-slot="button"],
[data-slot="dialog-trigger"],
[data-slot="dialog-close"],
[data-slot="drawer-trigger"],
[data-slot="drawer-close"] {
  height: 34px;
  padding-inline: 12px;
  font-size: 0.8125rem;
  font-weight: 500;
  border-radius: var(--ui-radius);
  border-color: var(--ui-input);
  text-decoration: none;
  transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out;
}
a[data-slot="button"]:hover { text-decoration: none; }
[data-slot="button"][data-variant="solid"] {
  background: var(--ui-primary);
  border-color: var(--ui-primary);
  color: var(--ui-primary-foreground);
}
[data-slot="button"][data-variant="solid"]:hover:not([data-disabled]) {
  background: oklch(32% 0.13 258);
  border-color: oklch(32% 0.13 258);
}
[data-slot="button"][data-variant="ghost"],
[data-slot="dialog-trigger"][data-variant="ghost"] {
  border-color: transparent;
  background: transparent;
  color: var(--ui-muted-foreground);
}
[data-slot="button"][data-variant="ghost"]:hover:not([data-disabled]),
[data-slot="dialog-trigger"][data-variant="ghost"]:hover:not([data-disabled]) {
  background: var(--ui-muted);
  color: var(--ui-foreground);
}
[data-slot="button"][data-size="sm"] {
  height: 30px;
  padding-inline: 10px;
  font-size: 0.8125rem;
}
.btn--full { width: 100%; }

[data-slot="field"] {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
[data-slot="field-label"] {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--ui-foreground);
}
[data-slot="field-description"] {
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
  line-height: 1.5;
}
[data-slot="field-error"] {
  font-size: 0.8125rem;
  color: var(--ui-destructive);
}

[data-slot="input"],
[data-slot="password-input"],
[data-slot="input-group"],
[data-slot="select-trigger"] {
  height: 36px;
  border-radius: var(--ui-radius);
  border-color: var(--ui-input);
  background: var(--ui-background);
  font-size: 0.875rem;
}
[data-slot="input-group"] {
  width: 100%;
  padding-inline: 10px 4px;
}
[data-slot="input-group"] [data-slot="input"] {
  height: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  outline: none;
}
[data-slot="input-group"] > svg {
  color: var(--ui-muted-foreground);
  width: 15px;
  height: 15px;
}
[data-slot="textarea"] {
  width: 100%;
  min-height: 104px;
  max-height: 360px;
  padding: 10px 12px;
  border-radius: var(--ui-radius);
  border-color: var(--ui-input);
  background: var(--ui-background);
  font-size: 0.875rem;
  line-height: 1.6;
}
.clarify-textarea { min-height: 152px; }

[data-slot="select-content"] {
  min-width: max(var(--anchor-width, 160px), 160px);
  padding: 4px;
  border-radius: var(--ui-radius);
  border: 1px solid var(--ui-border);
  background: var(--ui-background);
  box-shadow: var(--ui-shadow);
}
[data-slot="select-item"] {
  padding: 6px 10px;
  border-radius: 4px;
  font-size: 0.8125rem;
}
[data-slot="select-item"][data-highlighted] {
  background: var(--bg-rail);
  color: var(--ui-foreground);
}

[data-slot="progress"] {
  min-width: 0;
  gap: 5px 8px;
}
[data-slot="progress-label"] {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--ui-foreground);
}
[data-slot="progress-value"] {
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
  font-variant-numeric: tabular-nums;
}
[data-slot="progress-track"] {
  height: 6px;
  border-radius: 999px;
  background: var(--ui-border);
}
[data-slot="progress-indicator"] {
  border-radius: 999px;
  background: var(--tone-clarified-dot);
}
.progress-bar--sm [data-slot="progress-track"] { height: 3px; }
.progress-bar__awaiting {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  border-radius: inherit;
  background: var(--tone-awaiting-dot);
}

[data-slot="collapsible-panel"] {
  color: var(--ui-foreground);
  font-size: 0.875rem;
}
.section-collapsible__trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 44px;
  padding: 12px 20px;
  font-size: 1rem;
  font-weight: 600;
  color: var(--ui-foreground);
  border-radius: var(--ui-radius);
  transition: background-color 150ms ease-out;
}
.section-collapsible__trigger:hover { background: var(--bg-canvas); }
.section-collapsible__trigger::after {
  transition: transform 150ms ease-out;
}
.section-collapsible__trigger[data-open]::after,
.section-collapsible__trigger[aria-expanded="true"]::after {
  transform: rotate(180deg);
}
.section-collapsible__body { padding: 0 20px 20px; }

[data-slot="avatar"] {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
  color: var(--ui-foreground);
  font-size: 0.8125rem;
  font-weight: 600;
}
.entry--clarification [data-slot="avatar"] {
  background: var(--tone-awaiting-bg);
  border-color: var(--tone-awaiting-border);
  color: var(--tone-awaiting-fg);
}

[data-slot="tooltip-content"] {
  max-width: 280px;
  padding: 6px 10px;
  border-radius: var(--ui-radius);
  background: var(--ui-foreground);
  color: var(--ui-background);
  font-size: 0.8125rem;
  line-height: 1.45;
  box-shadow: var(--ui-shadow);
}

[data-slot="dialog-content"] {
  width: min(460px, calc(100vw - 32px));
  padding: 20px 24px;
  border-radius: 8px;
  border: 1px solid var(--ui-border);
  background: var(--ui-background);
  box-shadow: var(--ui-shadow);
}
[data-slot="dialog-title"] {
  font-size: 1rem;
  font-weight: 600;
  color: var(--ui-foreground);
}
[data-slot="dialog-description"] {
  margin-top: 4px;
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
}

[data-slot="drawer-content"] {
  background: var(--ui-background);
  border-right: 1px solid var(--ui-border);
  width: min(320px, 86vw);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.drawer-scroll {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* App shell */
.app-header {
  position: sticky;
  top: 0;
  z-index: 20;
  min-height: var(--header-height);
  background: var(--ui-background);
  border-bottom: 1px solid var(--ui-border);
}
.app-header__inner {
  max-width: 1440px;
  min-height: var(--header-height);
  margin: 0 auto;
  padding: 0 24px;
  display: flex;
  align-items: center;
  gap: 18px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 650;
  font-size: 0.9375rem;
  letter-spacing: -0.015em;
  color: var(--ui-foreground);
}
.brand:hover { text-decoration: none; }
.brand__mark {
  display: inline-grid;
  place-items: center;
  height: 26px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--ui-foreground);
  color: var(--ui-background);
  font-family: var(--ui-font-mono);
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.header-sep { height: 20px; }
.app-nav {
  display: flex;
  align-self: stretch;
  gap: 20px;
  flex: 1;
}
.app-nav__link {
  display: inline-flex;
  align-items: center;
  padding: 0 2px;
  border-bottom: 2px solid transparent;
  color: var(--ui-muted-foreground);
  font-size: 0.875rem;
  font-weight: 500;
  white-space: nowrap;
  transition: color 150ms ease-out, border-color 150ms ease-out;
}
.app-nav__link:hover { color: var(--ui-foreground); text-decoration: none; }
.app-nav__link[aria-current="page"] {
  color: var(--ui-foreground);
  font-weight: 600;
  border-bottom-color: var(--ui-primary);
}
.user-menu {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.user-menu form { margin: 0; }
.user-menu__account[aria-current="page"] {
  background: var(--bg-rail);
  border-color: var(--ui-border);
  color: var(--ui-foreground);
  font-weight: 600;
}
.icon-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  font-family: var(--ui-font-mono);
  font-weight: 600;
}
.shortcut-list {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px 16px;
  margin: 16px 0;
  align-items: center;
  font-size: 0.8125rem;
}
.shortcut-list dt { display: flex; gap: 4px; }
.shortcut-list dd { margin: 0; color: var(--ui-foreground); }
.dialog-foot { display: flex; justify-content: flex-end; margin-top: 8px; }

.app-main {
  max-width: 1440px;
  margin: 0 auto;
  padding: 20px 24px 72px;
}

/* Shared panels, alerts, tags */
.panel {
  background: var(--ui-background);
  border: 1px solid var(--ui-border);
  border-radius: 8px;
}
.panel--padded { padding: 20px 24px; }
.panel--collapsible { padding: 0; }

.section-title {
  margin: 0 0 14px;
  font-size: 1rem;
  line-height: 1.4;
  font-weight: 600;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.alert {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 16px;
  margin-bottom: 16px;
  border-radius: var(--ui-radius);
  border: 1px solid var(--ui-border);
  border-left-width: 3px;
  background: var(--ui-background);
  font-size: 0.875rem;
}
.form .alert { margin-bottom: 0; }
.alert--accent {
  border-left-color: var(--ui-primary);
  background: var(--tone-awaiting-bg);
  border-color: var(--tone-awaiting-border);
  border-left-color: var(--ui-primary);
}
.alert--danger {
  background: var(--tone-stale-bg);
  border-color: var(--tone-stale-border);
  border-left-color: var(--ui-destructive);
}
.alert--success {
  background: var(--tone-clarified-bg);
  border-color: var(--tone-clarified-border);
  border-left-color: var(--tone-clarified-dot);
}
.alert__title { margin: 0; font-weight: 600; color: var(--ui-foreground); }
.alert__description { color: var(--ui-foreground); font-size: 0.8125rem; line-height: 1.55; }
.alert__description p { margin: 0; }

.empty-state {
  padding: 48px 20px;
  text-align: center;
  color: var(--ui-muted-foreground);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.empty-state p { margin: 0; }

.tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid transparent;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}
.tag--open { background: var(--tone-open-bg); color: var(--tone-open-fg); border-color: var(--tone-open-border); }
.tag--open .tag__dot { background: var(--tone-open-dot); }
.tag--clarified { background: var(--tone-clarified-bg); color: var(--tone-clarified-fg); border-color: var(--tone-clarified-border); }
.tag--clarified .tag__dot { background: var(--tone-clarified-dot); }
.tag--stale { background: var(--tone-stale-bg); color: var(--tone-stale-fg); border-color: var(--tone-stale-border); }
.tag--stale .tag__dot { background: var(--tone-stale-dot); }
.tag--awaiting { background: var(--tone-awaiting-bg); color: var(--tone-awaiting-fg); border-color: var(--tone-awaiting-border); }
.tag--awaiting .tag__dot { background: var(--tone-awaiting-dot); }
.tag--applied { background: var(--tone-applied-bg); color: var(--tone-applied-fg); border-color: var(--tone-applied-border); }
.tag--sev-0 { background: var(--sev-0-bg); color: var(--sev-0-fg); border-color: var(--sev-0-border); }
.tag--sev-1 { background: var(--tone-stale-bg); color: var(--tone-stale-fg); border-color: var(--tone-stale-border); }
.tag--sev-2 { background: var(--tone-open-bg); color: var(--tone-open-fg); border-color: var(--tone-open-border); }
.tag--sev-3 { background: var(--tone-applied-bg); color: var(--tone-applied-fg); border-color: var(--tone-applied-border); }
.tag--id {
  font-family: var(--ui-font-mono);
  background: var(--bg-rail);
  color: var(--ui-foreground);
  border-color: var(--ui-border);
}
a.tag--id { color: var(--ui-primary); background: var(--tone-awaiting-bg); border-color: var(--tone-awaiting-border); }
a.tag--id:hover { text-decoration: none; background: oklch(91% 0.045 258); }
.tag--role {
  background: var(--bg-rail);
  color: var(--ui-muted-foreground);
  border-color: var(--ui-border);
  font-weight: 500;
}

/* Page header */
.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 28px;
  margin-bottom: 18px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--ui-border);
}
.page-head h1 {
  margin: 0 0 4px;
  font-size: 1.5rem;
  line-height: 1.25;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.page-head p { margin: 0; font-size: 0.8125rem; }
.overall {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
  flex: 0 1 auto;
}
.overall__progress { width: 240px; }

/* List page */
.list-layout {
  display: grid;
  grid-template-columns: 256px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.group-nav {
  position: sticky;
  top: calc(var(--header-height) + 16px);
  max-height: calc(100vh - var(--header-height) - 32px);
  overflow-y: auto;
  padding: 10px;
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.group-nav__section {
  padding: 10px 10px 4px;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--ui-muted-foreground);
}
.group-nav__link {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 5px 8px;
  padding: 7px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  color: var(--ui-foreground);
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
  transition: background-color 150ms ease-out, border-color 150ms ease-out;
}
.group-nav__link:hover {
  background: var(--ui-background);
  text-decoration: none;
}
.group-nav__link[aria-current="true"] {
  background: var(--ui-background);
  border-color: var(--ui-input);
  color: var(--ui-foreground);
  font-weight: 600;
}
.group-nav__counts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.group-nav__badge {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--tone-open-bg);
  border: 1px solid var(--tone-open-border);
  color: var(--tone-open-fg);
  font-size: 0.75rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.group-nav__badge--accent {
  background: var(--tone-awaiting-bg);
  border-color: var(--tone-awaiting-border);
  color: var(--tone-awaiting-fg);
}
.group-nav__badge.is-zero {
  background: var(--ui-background);
  border-color: var(--ui-border);
  color: var(--ui-muted-foreground);
  font-weight: 500;
}
.group-nav__count {
  font-size: 0.75rem;
  color: var(--ui-muted-foreground);
  font-variant-numeric: tabular-nums;
}
.group-nav__link [data-slot="progress"] { grid-column: 1 / -1; }

.mobile-drawer-bar { display: none; }
.mobile-drawer-trigger {
  width: 100%;
  justify-content: space-between;
  height: 40px;
  padding-inline: 12px;
  background: var(--ui-background);
  border-color: var(--ui-border);
}
.mobile-drawer-meta {
  color: var(--ui-muted-foreground);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.status-bar { display: flex; flex-direction: column; gap: 6px; }
.status-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 14px;
  border-bottom: 1px solid var(--ui-border);
}
.status-tabs__group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 14px;
}
.status-tabs__group--views .status-tab { font-weight: 600; }
.status-tabs__sep { height: 16px; }
.status-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 2px;
  border-bottom: 2px solid transparent;
  color: var(--ui-muted-foreground);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  transition: color 150ms ease-out, border-color 150ms ease-out;
}
.status-tab:hover { color: var(--ui-foreground); text-decoration: none; }
.status-tab[aria-current="true"] {
  color: var(--ui-foreground);
  font-weight: 600;
  border-bottom-color: var(--ui-primary);
}
.tab-count {
  font-size: 0.75rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--ui-muted-foreground);
}
.status-hint { margin: 0; font-size: 0.8125rem; line-height: 1.5; }

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 12px 0;
}
.filter-bar__severity { width: auto; min-width: 144px; flex: 0 0 auto; }
.filter-bar__search { width: auto; flex: 1 1 240px; max-width: 380px; }
.result-count {
  margin-left: auto;
  color: var(--ui-muted-foreground);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
}

.items {
  background: var(--ui-background);
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  overflow: clip;
}
.items-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
.items-table thead th {
  position: sticky;
  top: var(--header-height);
  z-index: 2;
  padding: 9px 12px;
  text-align: left;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--ui-muted-foreground);
  background: var(--bg-rail);
  border-bottom: 1px solid var(--ui-border);
  white-space: nowrap;
}
.items-table tbody tr {
  position: relative;
  border-bottom: 1px solid var(--ui-border);
  transition: background-color 140ms ease-out;
}
.items-table tbody tr:last-child { border-bottom: 0; }
.items-table tbody tr:hover { background: var(--bg-canvas); }
.items-table tbody tr:has(.item-link:focus-visible) {
  background: var(--tone-awaiting-bg);
  outline: 2px solid var(--ui-ring-border);
  outline-offset: -2px;
}
.items-table td {
  padding: 11px 12px;
  vertical-align: top;
}
.items-table .col-id { width: 68px; white-space: nowrap; font-weight: 600; color: var(--ui-foreground); }
.items-table .col-title { width: auto; }
.items-table .col-chip { width: 80px; white-space: nowrap; }
.items-table .col-status { width: 174px; }
.items-table .col-num { width: 58px; text-align: right; font-variant-numeric: tabular-nums; }
.items-table .col-time { width: 136px; white-space: nowrap; font-size: 0.8125rem; font-variant-numeric: tabular-nums; }

.item-link {
  color: var(--ui-foreground);
  font-weight: 500;
  font-size: 0.875rem;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.item-link::after { content: ""; position: absolute; inset: 0; }
.item-link:hover { text-decoration: none; }
.item-link:focus-visible { outline: none; }
.items-table tbody tr:hover .item-link,
.items-table tbody tr:has(.item-link:focus-visible) .item-link { color: var(--ui-primary); }
.item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-top: 3px;
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
}
.item-severity-mobile { display: none; }
.status-cell { display: flex; flex-wrap: nowrap; align-items: center; gap: 5px; }

.list-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  margin-top: 12px;
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
}
.list-footer__range { font-variant-numeric: tabular-nums; }
.pagination { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.pagination__pages { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.pagination__page {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--ui-radius);
  border: 1px solid transparent;
  color: var(--ui-foreground);
  font-variant-numeric: tabular-nums;
  font-size: 0.8125rem;
}
.pagination__page:hover { background: var(--bg-rail); text-decoration: none; }
.pagination__page[aria-current="page"] {
  background: var(--ui-primary);
  color: var(--ui-primary-foreground);
  font-weight: 600;
}
.pagination__ellipsis { padding: 0 4px; color: var(--ui-muted-foreground); }

/* Detail page */
.detail-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
}
.breadcrumbs__link { color: var(--ui-muted-foreground); }
.breadcrumbs__link:hover { color: var(--ui-foreground); }
.breadcrumbs__separator { color: var(--ui-input); }
.pager { display: flex; align-items: center; gap: 6px; }
.pager__position {
  color: var(--ui-muted-foreground);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  padding: 0 6px;
}

.item-head {
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--ui-border);
}
.item-head h1 {
  margin: 0 0 10px;
  font-size: 1.5rem;
  line-height: 1.3;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.item-head__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
}
.mobile-jump { display: none; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }

.detail-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(380px, 432px);
  gap: 24px;
  align-items: start;
}
.detail-main, .detail-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.detail-side {
  position: sticky;
  top: calc(var(--header-height) + 16px);
  max-height: calc(100vh - var(--header-height) - 32px);
  overflow-y: auto;
  padding: 2px;
  margin: -2px;
}
#clarify, #comment, #current-clarification, #sources {
  scroll-margin-top: calc(var(--header-height) + 16px);
}

.fields {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 8px 18px;
  margin: 0 0 16px;
  padding: 12px 14px;
  border-radius: var(--ui-radius);
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
  font-size: 0.875rem;
}
.fields dt { color: var(--ui-muted-foreground); font-weight: 600; }
.fields dd { margin: 0; }
.links-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
  font-size: 0.8125rem;
}
a.ref { white-space: nowrap; }

.excerpts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
  align-items: start;
  gap: 12px;
}
.excerpt {
  min-width: 0;
  border-radius: var(--ui-radius);
  border: 1px solid var(--ui-border);
  overflow: hidden;
  background: var(--ui-background);
}
.excerpt__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  padding: 8px 12px;
  font-size: 0.8125rem;
  background: var(--bg-rail);
  border-bottom: 1px solid var(--ui-border);
}
.excerpt__file { overflow-wrap: anywhere; font-weight: 600; }
.excerpt__diff { font-size: 0.8125rem; white-space: nowrap; }
.excerpt__lines { padding: 4px 0; }
.excerpt__line {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  padding: 2px 0;
  font-size: 0.8125rem;
  line-height: 1.65;
}
.excerpt__line.is-hit {
  background: var(--highlight);
  box-shadow: inset 3px 0 0 var(--highlight-bar);
}
.excerpt__number {
  padding: 0 10px 0 8px;
  text-align: right;
  color: var(--line-number);
  border-right: 1px solid var(--ui-border);
  font-family: var(--ui-font-mono);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.excerpt__line.is-hit .excerpt__number { color: var(--ui-foreground); font-weight: 600; }
.excerpt__text {
  padding: 0 12px;
  font-family: var(--ui-font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.excerpt__gap {
  display: block;
  padding: 5px 12px;
  font-size: 0.8125rem;
  background: var(--bg-rail);
  border-top: 1px solid var(--ui-border);
  border-bottom: 1px solid var(--ui-border);
  text-align: center;
}

.conclusion {
  border-top: 3px solid var(--tone-clarified-dot);
}
.conclusion.is-stale {
  border-top-color: var(--ui-destructive);
}
.conclusion__body, .entry__body { overflow-wrap: anywhere; }
.conclusion__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  font-size: 0.8125rem;
  color: var(--ui-muted-foreground);
}
.conclusion__resolution { margin: 8px 0 0; font-size: 0.8125rem; }
.resolution-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
}
.resolution-form [data-slot="field"] { flex: 1 1 160px; min-width: 0; }
.resolution-form [data-slot="input"] { height: 32px; font-size: 0.8125rem; }

.timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.entry {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 12px;
  padding: 14px 0;
  border-top: 1px solid var(--ui-border);
  scroll-margin-top: calc(var(--header-height) + 16px);
}
.entry:first-child { border-top: 0; padding-top: 2px; }
.entry:target { background: var(--highlight); border-radius: 6px; padding-inline: 8px; }
.entry__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-bottom: 6px;
  font-size: 0.8125rem;
}
.entry__author { font-weight: 600; color: var(--ui-foreground); }
.entry__deduped { margin: 0; font-size: 0.8125rem; }
.entry--clarification .entry__body {
  padding: 10px 12px;
  border-radius: var(--ui-radius);
  background: var(--bg-rail);
  border-left: 2px solid var(--ui-primary);
}

.form { display: flex; flex-direction: column; gap: 14px; }
.field__label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}
.field-hint { font-size: 0.8125rem; color: var(--ui-muted-foreground); line-height: 1.5; }
.clarify-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.clarify-actions__primary > button {
  flex: 1 1 160px;
}
.form-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
}
.conflict-latest {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--tone-stale-border);
  border-radius: var(--ui-radius);
  background: var(--ui-background);
}
.conflict-latest__label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--tone-stale-fg);
  margin-bottom: 4px;
}
.conflict-latest__body { font-size: 0.8125rem; }
.readonly-note { margin: 0; font-size: 0.875rem; color: var(--ui-muted-foreground); }

/* Sign-in and account pages */
.narrow { max-width: 420px; margin: 28px auto 0; }
.narrow h1 {
  margin: 0 0 16px;
  font-size: 1.375rem;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.login-shell {
  max-width: 400px;
  margin: clamp(40px, 11vh, 108px) auto 0;
}
.login-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
  font-size: 0.9375rem;
  font-weight: 650;
  color: var(--ui-foreground);
}
.login-head { margin-bottom: 4px; }
.login-head h1 { margin: 0; font-size: 1.5rem; font-weight: 650; letter-spacing: -0.02em; }
.profile {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  gap: 8px 14px;
  margin: 0;
  font-size: 0.875rem;
}
.profile dt { color: var(--ui-muted-foreground); font-weight: 500; }
.profile dd { margin: 0; }

/* Document pages */
.docs-section { margin-top: 24px; }
.docs-section:first-of-type { margin-top: 0; }
.docs-layout {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.doc-card { padding: 24px 32px 32px; }
.doc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(268px, 1fr));
  gap: 14px;
}
.doc-tile {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 18px;
  color: var(--ui-foreground);
  transition: border-color 150ms ease-out, background-color 150ms ease-out;
}
.doc-tile:hover {
  text-decoration: none;
  border-color: var(--ui-primary);
  background: var(--bg-canvas);
}
.doc-tile__title { font-weight: 600; font-size: 0.9375rem; color: var(--ui-foreground); }
.doc-tile__path { font-size: 0.8125rem; color: var(--ui-muted-foreground); overflow-wrap: anywhere; }
.doc-tile__revs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding-top: 8px; }

.asset-tile {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  color: var(--ui-foreground);
}
.asset-tile__preview {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 112px;
  border-radius: var(--ui-radius);
  overflow: hidden;
  border: 1px solid var(--ui-border);
  background: var(--bg-rail);
}
.asset-tile__thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.asset-tile__file-badge {
  font-family: var(--ui-font-mono);
  font-size: 0.9375rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--ui-muted-foreground);
}
.asset-tile__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
}
.asset-tile__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: auto;
  padding-top: 6px;
}

/* Document revisions and diff viewer */
.rev-switcher {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px;
  margin: 14px 0 16px;
  border-radius: var(--ui-radius);
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
}
.rev-switcher__link {
  padding: 5px 10px;
  border-radius: 4px;
  color: var(--ui-muted-foreground);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 140ms ease-out, color 140ms ease-out;
}
.rev-switcher__link:hover { color: var(--ui-foreground); text-decoration: none; }
.rev-switcher__link[aria-current="true"] {
  background: var(--ui-background);
  color: var(--ui-foreground);
  font-weight: 600;
  box-shadow: 0 1px 2px oklch(18% 0.015 250 / 0.08);
}
.rev-notice {
  margin-bottom: 14px;
  padding: 8px 12px;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  background: var(--bg-rail);
  color: var(--ui-muted-foreground);
  font-size: 0.8125rem;
}
.doc-callout { max-width: calc(76ch + 56px); }

.diff {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  overflow: hidden;
  background: var(--ui-background);
  font-family: var(--ui-font-mono);
  font-size: 0.8125rem;
  line-height: 1.65;
}
.diff__row {
  display: grid;
  grid-template-columns: 46px 46px 26px minmax(0, 1fr);
  padding: 2px 0;
}
.diff__row--add { background: oklch(96.2% 0.032 150); }
.diff__row--del { background: oklch(96.2% 0.032 22); }
.diff__num {
  padding: 0 10px 0 6px;
  text-align: right;
  color: var(--line-number);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  user-select: none;
  border-right: 1px solid var(--ui-border);
}
.diff__sign { text-align: center; color: var(--ui-muted-foreground); user-select: none; }
.diff__row--add .diff__sign { color: var(--tone-clarified-fg); font-weight: 700; }
.diff__row--del .diff__sign { color: var(--tone-stale-fg); font-weight: 700; }
.diff__code { padding: 0 12px 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
.diff__code del { background: oklch(88% 0.095 22); text-decoration: none; border-radius: 2px; }
.diff__code ins { background: oklch(88% 0.09 150); text-decoration: none; border-radius: 2px; }
.diff__fold { border-top: 1px solid var(--ui-border); border-bottom: 1px solid var(--ui-border); }
.diff__fold:first-child { border-top: 0; }
.diff__fold:last-child { border-bottom: 0; }
.diff__expand {
  cursor: pointer;
  padding: 6px 12px;
  background: var(--bg-rail);
  color: var(--ui-muted-foreground);
  font-family: var(--ui-font-sans);
  font-size: 0.8125rem;
  font-weight: 500;
}
.diff__expand:hover { color: var(--ui-foreground); }
.diff__fold[open] > .diff__expand { border-bottom: 1px solid var(--ui-border); }

/* Prose & source document */
.prose { overflow-wrap: anywhere; }
.prose > :first-child { margin-top: 0; }
.prose > :last-child { margin-bottom: 0; }
.prose :is(h1, h2, h3, h4, h5, h6) { margin: 1.4em 0 0.5em; font-weight: 600; line-height: 1.4; }
.prose h1 { font-size: 1.375rem; }
.prose h2 { font-size: 1.125rem; padding-bottom: 6px; border-bottom: 1px solid var(--ui-border); }
.prose h3 { font-size: 1rem; }
.prose :is(h4, h5, h6) { font-size: 0.875rem; }
.prose :is(p, ul, ol, table, blockquote, pre) { margin: 0.65em 0; }
.prose ul { list-style: disc; padding-left: 1.6em; }
.prose ol { list-style: decimal; padding-left: 1.6em; }
.prose li + li { margin-top: 0.25em; }
.prose code {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
  font-size: 0.9em;
}
.prose pre {
  padding: 12px 16px;
  border-radius: var(--ui-radius);
  background: var(--bg-rail);
  border: 1px solid var(--ui-border);
  overflow-x: auto;
}
.prose pre code { padding: 0; background: none; border: 0; }
.prose blockquote {
  padding-left: 12px;
  border-left: 3px solid var(--ui-input);
  color: var(--ui-muted-foreground);
}
.prose hr { border: 0; border-top: 1px solid var(--ui-border); margin: 1.5em 0; }
.prose table {
  border-collapse: collapse;
  display: block;
  max-width: 100%;
  overflow-x: auto;
  font-size: 0.8125rem;
}
.prose :is(th, td) {
  border: 1px solid var(--ui-border);
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
}
.prose th { background: var(--bg-rail); font-weight: 600; }
.prose img, .fields img {
  max-width: 100%;
  height: auto;
  border-radius: var(--ui-radius);
  border: 1px solid var(--ui-border);
}
a.asset-ref {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
  text-decoration: none;
}
a.asset-ref:hover code { background: var(--tone-awaiting-bg); border-color: var(--tone-awaiting-border); }
a.asset-ref:hover .asset-ref__badge { background: var(--ui-primary); color: var(--ui-primary-foreground); }
.asset-ref__badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--tone-awaiting-bg);
  color: var(--tone-awaiting-fg);
  border: 1px solid var(--tone-awaiting-border);
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.asset-preview { display: block; margin: 10px 0 4px; }
a.asset-image-link { display: inline-block; max-width: 100%; text-decoration: none; }
a.asset-image-link:hover img { border-color: var(--ui-primary); }
.prose td .asset-preview img { max-height: 240px; }

.doc { max-width: 76ch; padding-left: 56px; position: relative; }
.doc::before {
  content: "";
  position: absolute;
  left: 44px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--ui-border);
}
.doc > [data-line] { position: relative; }
.doc > [data-line]::before {
  content: attr(data-line);
  position: absolute;
  left: -56px;
  width: 36px;
  text-align: right;
  color: var(--line-number);
  font-size: 0.75rem;
  font-family: var(--ui-font-mono);
  font-variant-numeric: tabular-nums;
  line-height: 1.9;
}
.doc tr[data-line] > :first-child { position: relative; }
.doc .hl, .doc tr.hl > * { background: var(--highlight); }
.doc .hl:not(table, tr) {
  border-radius: 4px;
  padding-inline: 8px;
  margin-inline: -8px;
  box-shadow: inset 3px 0 0 var(--highlight-bar);
}
.doc :target { scroll-margin-top: calc(var(--header-height) + 24px); }

@media (max-width: 1100px) {
  .detail-layout { grid-template-columns: minmax(0, 1fr); }
  .detail-side { position: static; max-height: none; overflow: visible; padding: 0; margin: 0; }
  .mobile-jump { display: flex; }
  #clarify, #comment, #current-clarification, #sources { scroll-margin-top: 16px; }
}

@media (max-width: 900px) {
  .app-header { position: static; }
  .app-header__inner { gap: 0 10px; padding: 0 16px; flex-wrap: wrap; min-height: auto; }
  .brand { order: 1; min-height: 46px; margin-right: auto; min-width: 0; }
  .header-sep, .header-shortcuts { display: none; }
  .user-menu { order: 2; margin-left: 0; gap: 4px; min-height: 46px; }
  .app-nav {
    order: 3;
    flex: 1 1 100%;
    min-height: 40px;
    gap: 18px;
    border-top: 1px solid var(--ui-border);
  }
  .list-layout, .docs-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .group-nav--desktop { display: none; }
  .mobile-drawer-bar { display: block; }
  .items-table thead th { top: 0; }
  .items-table .col-time, .items-table .col-num { display: none; }
}

@media (max-width: 640px) {
  .app-main { padding: 14px 16px 56px; }
  .page-head { gap: 10px; margin-bottom: 12px; padding-bottom: 12px; }
  .page-head h1 { font-size: 1.25rem; }
  .overall { width: 100%; gap: 10px; }
  .overall__progress { flex: 1 1 180px; width: auto; }
  .user-menu__role, .user-menu__export, .list-footer__export, .status-tabs__sep { display: none; }
  .kbd { display: none; }
  .filter-bar__severity { width: 100%; }
  .filter-bar__search { flex: 1 1 100%; max-width: none; }

  /* Responsive mobile item rows: break narrow 3-column table into full-width readable rows */
  .items-table thead { display: none; }
  .items-table, .items-table tbody { display: block; width: 100%; }
  .items-table tbody tr {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 6px 8px;
    padding: 12px 14px;
  }
  .items-table td { display: block; padding: 0; width: auto; }
  .items-table .col-id {
    grid-column: 1;
    grid-row: 1;
    width: auto;
    font-size: 0.8125rem;
    align-self: center;
  }
  .items-table .col-status {
    grid-column: 2;
    grid-row: 1;
    width: auto;
    justify-self: end;
  }
  .items-table .col-title {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  .items-table .col-chip { display: none; }
  .item-link {
    font-size: 0.9375rem;
    -webkit-line-clamp: 3;
  }
  .item-severity-mobile { display: inline-flex; }
  .status-cell { flex-wrap: wrap; justify-content: flex-end; }

  .doc-card { padding: 18px 16px; }
  .doc { padding-left: 36px; }
  .doc::before { left: 28px; }
  .doc > [data-line]::before { left: -36px; width: 22px; font-size: 0.75rem; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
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

const clientJs = resolveClientBundle();
const clientHash = createHash("sha256").update(clientJs).digest("hex").slice(0, 12);

export const CLIENT_SCRIPT: ClientScript = {
  href: `/assets/ui.${clientHash}.js`,
  js: clientJs,
};
