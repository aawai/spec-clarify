import { createColorScheme, createCookieStorage, type ColorSchemeValue } from "@ui-sdk/core";

interface ChangeDetail {
  value?: unknown;
}

interface PreferencesHostElement extends HTMLElement {
  preferences?: readonly unknown[];
}

interface ValueControlElement extends HTMLElement {
  value?: string | null;
}

const THEME_COOKIE = "spec_clarify_theme";

const THEME_LABELS: Record<ColorSchemeValue, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};

function parseColorSchemeValue(value: unknown): ColorSchemeValue | undefined {
  return value === "system" || value === "light" || value === "dark" ? value : undefined;
}

export function nextColorScheme(current: ColorSchemeValue, prefersDark: boolean): ColorSchemeValue {
  if (prefersDark) {
    return current === "system" ? "light" : current === "light" ? "dark" : "system";
  }
  return current === "system" ? "dark" : current === "dark" ? "light" : "system";
}

export function initColorScheme(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
  announce?: (msg: string) => void,
): () => void {
  const defaultValue = parseColorSchemeValue(doc.documentElement.dataset.colorScheme) ?? "system";
  const colorScheme = createColorScheme({
    defaultValue,
    global: true,
    storage: createCookieStorage(THEME_COOKIE, { path: "/", sameSite: "lax" }),
    ...(win ? { view: win } : {}),
  });

  const prefsHost = doc.querySelector<PreferencesHostElement>(
    "ui-preferences[data-color-scheme-host]",
  );
  if (prefsHost) prefsHost.preferences = [colorScheme];

  const controls = [...doc.querySelectorAll<ValueControlElement>("[data-theme-control]")];
  const toggles = [...doc.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")];
  const options = [...doc.querySelectorAll<HTMLElement>("[data-theme-option]")];
  const mediaQuery = win?.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  const prefersDark = () => mediaQuery?.matches === true;

  const syncThemeUi = (value: ColorSchemeValue) => {
    if (!prefsHost) {
      doc.documentElement.setAttribute("data-color-scheme", value);
    }
    doc
      .querySelector('meta[name="color-scheme"]')
      ?.setAttribute("content", value === "system" ? "light dark" : value);
    for (const control of controls) {
      if (control.value !== value) control.value = value;
    }
    const next = nextColorScheme(value, prefersDark());
    const title = `外观：${THEME_LABELS[value]}（点击切换${THEME_LABELS[next]}）`;
    for (const toggle of toggles) {
      toggle.dataset.themeCurrent = value;
      toggle.title = title;
    }
    for (const opt of options) {
      const active = opt.dataset.themeOption === value;
      opt.setAttribute("aria-checked", active ? "true" : "false");
      if (active) opt.dataset.active = "true";
      else delete opt.dataset.active;
    }
  };

  const stopSub = colorScheme.subscribe((state) => syncThemeUi(state.value));
  syncThemeUi(colorScheme.get().value);

  for (const control of controls) {
    control.addEventListener(
      "valuechange",
      (event) => {
        const next = parseColorSchemeValue((event as CustomEvent<ChangeDetail>).detail?.value);
        if (next) colorScheme.set(next, { reason: "item-press" });
      },
      { signal },
    );
  }

  for (const toggle of toggles) {
    toggle.addEventListener(
      "click",
      () => {
        const next = nextColorScheme(colorScheme.get().value, prefersDark());
        colorScheme.set(next, { reason: "item-press" });
        announce?.(`外观主题已切换为${THEME_LABELS[next]}`);
      },
      { signal },
    );
  }

  for (const opt of options) {
    const activateOption = () => {
      const next = parseColorSchemeValue(opt.dataset.themeOption);
      if (!next) return;
      colorScheme.set(next, { reason: "item-press" });
      announce?.(`外观主题已切换为${THEME_LABELS[next]}`);
    };
    opt.addEventListener("click", activateOption, { signal });
    opt.addEventListener("select", activateOption, { signal });
  }

  mediaQuery?.addEventListener?.("change", () => syncThemeUi(colorScheme.get().value), { signal });

  return () => {
    stopSub();
    if (prefsHost) prefsHost.preferences = [];
  };
}
