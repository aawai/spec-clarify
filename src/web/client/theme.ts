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

function parseColorSchemeValue(value: unknown): ColorSchemeValue | undefined {
  return value === "system" || value === "light" || value === "dark" ? value : undefined;
}

export function initColorScheme(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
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

  const controls = [
    ...doc.querySelectorAll<ValueControlElement>("[data-theme-menu], [data-theme-control]"),
  ];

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

  return () => {
    stopSub();
    if (prefsHost) prefsHost.preferences = [];
  };
}
