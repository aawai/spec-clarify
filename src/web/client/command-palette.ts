interface CommandIndexItem {
  id: string;
  title: string;
  groupLabel: string;
  status: "open" | "clarified" | "stale";
  statusLabel: string;
  awaitingReply: boolean;
  applied: boolean;
  severity: string | null;
  href: string;
}

interface CommandIndexGroup {
  key: string;
  label: string;
  count: number;
  href: string;
}

interface CommandIndexDoc {
  path: string;
  title: string;
  isReview: boolean;
  href: string;
}

interface CommandIndexResponse {
  items: CommandIndexItem[];
  groups: CommandIndexGroup[];
  documents: CommandIndexDoc[];
}

interface OpenableDialog extends HTMLElement {
  open?: boolean;
  api?: { open(): void; close?(): void };
}

interface PaletteEntry {
  group: "待澄清项" | "分组" | "项目文档" | "快捷操作";
  id?: string;
  status?: "open" | "clarified" | "stale";
  title: string;
  meta: string;
  searchText: string;
  href?: string;
  action?: () => void;
}

export interface CommandPaletteOptions {
  signal: AbortSignal;
  announce: (message: string) => void;
  onNavigate?: (href: string) => boolean;
}

export interface CommandPaletteController {
  open(): void;
  close(): void;
  invalidate(): void;
}

export function initCommandPalette(
  doc: Document,
  win: Window | null,
  options: CommandPaletteOptions,
): CommandPaletteController {
  const dialog = doc.getElementById("command-palette") as OpenableDialog | null;
  if (!dialog) {
    return { open() {}, close() {}, invalidate() {} };
  }
  const input = dialog.querySelector<HTMLInputElement>("[data-command-input]");
  const listEl = dialog.querySelector<HTMLElement>("[data-command-list]");
  if (!input || !listEl) {
    return { open() {}, close() {}, invalidate() {} };
  }

  let indexCache: CommandIndexResponse | null = null;
  let loading = false;
  let activeEntries: PaletteEntry[] = [];
  let activeIndex = 0;

  const isMac = /Mac|iPhone|iPad|iPod/i.test(
    win?.navigator?.platform || win?.navigator?.userAgent || "",
  );
  if (!isMac) {
    for (const kbd of doc.querySelectorAll<HTMLElement>("[data-mod-k]")) {
      kbd.textContent = "Ctrl K";
    }
  }

  const close = () => {
    input.removeAttribute("aria-activedescendant");
    if (dialog.api?.close) dialog.api.close();
    else dialog.open = false;
  };

  const navigateTo = (href: string) => {
    close();
    if (options.onNavigate && options.onNavigate(href)) return;
    if (win) win.location.href = href;
  };

  const quickActions = (): PaletteEntry[] => [
    {
      group: "快捷操作",
      title: "查看待处理队列",
      meta: "待澄清项 · 待处理",
      searchText: "待处理 pending 队列 澄清",
      href: "/?status=pending",
    },
    {
      group: "快捷操作",
      title: "查看全部待澄清项",
      meta: "待澄清项 · 全部",
      searchText: "全部 all 列表 条目",
      href: "/?status=all",
    },
    {
      group: "快捷操作",
      title: "前往项目文档",
      meta: "/docs",
      searchText: "项目文档 docs 源文档 修订",
      href: "/docs",
    },
    {
      group: "快捷操作",
      title: "查看最近动态",
      meta: "/activity",
      searchText: "最近动态 activity 时间线",
      href: "/activity",
    },
    {
      group: "快捷操作",
      title: "导出全部澄清记录（Markdown）",
      meta: "/export.md",
      searchText: "导出 export markdown",
      href: "/export.md",
    },
    {
      group: "快捷操作",
      title: "导出全部澄清记录（JSON）",
      meta: "/export.json",
      searchText: "导出 export json",
      href: "/export.json",
    },
    {
      group: "快捷操作",
      title: "导出全部澄清记录（CSV）",
      meta: "/export.csv",
      searchText: "导出 export csv excel",
      href: "/export.csv",
    },
    {
      group: "快捷操作",
      title: "导出全部澄清记录（离线 HTML 报告）",
      meta: "/export.html",
      searchText: "导出 export html 离线报告 归档",
      href: "/export.html",
    },
    {
      group: "快捷操作",
      title: "切换浅色 / 深色主题",
      meta: "外观设置",
      searchText: "切换主题 深色 浅色 外观 theme dark light",
      action: () => {
        close();
        const toggle = doc.querySelector<HTMLButtonElement>("[data-theme-toggle]");
        if (toggle) {
          toggle.click();
          return;
        }
        const activeOpt = doc.querySelector<HTMLElement>('[data-theme-option][data-active="true"]');
        const nextTheme = activeOpt?.dataset.themeOption === "dark" ? "light" : "dark";
        doc.querySelector<HTMLElement>(`[data-theme-option="${nextTheme}"]`)?.click();
      },
    },
  ];

  const renderStatus = (text: string) => {
    input.removeAttribute("aria-activedescendant");
    listEl.replaceChildren();
    const empty = doc.createElement("div");
    empty.className = "command-palette__empty muted";
    empty.textContent = text;
    listEl.appendChild(empty);
  };

  const syncSelection = () => {
    const items = listEl.querySelectorAll<HTMLElement>("[data-command-option]");
    items.forEach((el, idx) => {
      const selected = idx === activeIndex;
      el.classList.toggle("is-active", selected);
      el.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) el.scrollIntoView?.({ block: "nearest" });
    });
    if (activeEntries.length > 0 && items[activeIndex]) {
      input.setAttribute("aria-activedescendant", `cmd-opt-${activeIndex}`);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  };

  const executeEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    if (entry.action) {
      entry.action();
      return;
    }
    if (entry.href) {
      navigateTo(entry.href);
    }
  };

  const buildFilteredEntries = (rawQuery: string): PaletteEntry[] => {
    const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (hay: string) => terms.every((t) => hay.includes(t));
    const entries: PaletteEntry[] = [];

    if (indexCache) {
      const matchedItems = indexCache.items.filter((item) => {
        const hay =
          `${item.id} ${item.title} ${item.groupLabel} ${item.statusLabel} ${item.severity ?? ""}`.toLowerCase();
        return matches(hay);
      });
      if (terms.length > 0) {
        const qExact = terms[0]!;
        matchedItems.sort((a, b) => {
          const aId = a.id.toLowerCase();
          const bId = b.id.toLowerCase();
          const aScore = aId === qExact ? 0 : aId.startsWith(qExact) ? 1 : 2;
          const bScore = bId === qExact ? 0 : bId.startsWith(qExact) ? 1 : 2;
          return aScore - bScore;
        });
      }
      for (const item of matchedItems.slice(0, 12)) {
        const suffix = [item.statusLabel];
        if (item.awaitingReply) suffix.push("待回复");
        if (item.applied) suffix.push("已落地");
        entries.push({
          group: "待澄清项",
          id: item.id,
          status: item.status,
          title: item.title,
          meta: `${item.groupLabel} · ${suffix.join(" · ")}`,
          searchText: "",
          href: item.href,
        });
      }

      for (const g of indexCache.groups) {
        if (!matches(`${g.label} ${g.key}`.toLowerCase())) continue;
        entries.push({
          group: "分组",
          title: g.label,
          meta: `${g.count} 条`,
          searchText: "",
          href: g.href,
        });
        if (entries.filter((e) => e.group === "分组").length >= 6) break;
      }

      for (const d of indexCache.documents) {
        if (!matches(`${d.title} ${d.path}`.toLowerCase())) continue;
        entries.push({
          group: "项目文档",
          title: d.title,
          meta: d.isReview ? `审核文档 · ${d.path}` : d.path,
          searchText: "",
          href: d.href,
        });
        if (entries.filter((e) => e.group === "项目文档").length >= 8) break;
      }
    }

    for (const act of quickActions()) {
      if (matches(`${act.title} ${act.meta} ${act.searchText}`.toLowerCase())) {
        entries.push(act);
      }
    }
    return entries;
  };

  const renderResults = () => {
    if (loading && !indexCache) {
      renderStatus("正在加载索引…");
      return;
    }
    activeEntries = buildFilteredEntries(input.value);
    activeIndex = 0;
    if (activeEntries.length === 0) {
      renderStatus("无匹配条目、文档或操作");
      return;
    }

    const frag = doc.createDocumentFragment();
    let lastGroup = "";
    activeEntries.forEach((entry, idx) => {
      if (entry.group !== lastGroup) {
        lastGroup = entry.group;
        const heading = doc.createElement("div");
        heading.className = "command-palette__group";
        heading.textContent = entry.group;
        frag.appendChild(heading);
      }
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.id = `cmd-opt-${idx}`;
      btn.className = idx === 0 ? "command-palette__item is-active" : "command-palette__item";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
      btn.dataset.commandOption = String(idx);

      const lead = doc.createElement("span");
      lead.className = "command-palette__lead";
      if (entry.status) {
        const dot = doc.createElement("span");
        dot.className = `tag__dot tag__dot--${entry.status}`;
        dot.setAttribute("aria-hidden", "true");
        lead.appendChild(dot);
      }
      if (entry.id) {
        const idSpan = doc.createElement("span");
        idSpan.className = "command-palette__id mono";
        idSpan.textContent = entry.id;
        lead.appendChild(idSpan);
      }
      const titleSpan = doc.createElement("span");
      titleSpan.className = "command-palette__title";
      titleSpan.textContent = entry.title;
      lead.appendChild(titleSpan);

      const metaSpan = doc.createElement("span");
      metaSpan.className = "command-palette__meta muted";
      metaSpan.textContent = entry.meta;

      btn.append(lead, metaSpan);
      btn.addEventListener("mouseenter", () => {
        activeIndex = idx;
        syncSelection();
      });
      btn.addEventListener("click", () => {
        executeEntry(entry);
      });
      frag.appendChild(btn);
    });

    listEl.replaceChildren(frag);
    input.setAttribute("aria-activedescendant", "cmd-opt-0");
  };

  const ensureIndex = async () => {
    if (indexCache || loading || !win?.fetch) return;
    loading = true;
    renderResults();
    try {
      const res = await win.fetch("/api/command-index", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: options.signal,
      });
      if (res.ok) {
        indexCache = (await res.json()) as CommandIndexResponse;
      }
    } catch {
      // Fall back to quick actions when offline or aborted.
    } finally {
      loading = false;
      renderResults();
    }
  };

  const open = () => {
    input.value = "";
    if (dialog.api?.open) dialog.api.open();
    else dialog.open = true;
    renderResults();
    void ensureIndex();
    queueMicrotask(() => {
      if (!options.signal.aborted) {
        input.focus();
        input.select();
      }
    });
  };

  for (const trigger of doc.querySelectorAll<HTMLElement>("[data-command-palette-trigger]")) {
    trigger.addEventListener("click", open, { signal: options.signal });
  }

  doc.addEventListener(
    "keydown",
    (event) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        if (dialog.open) close();
        else open();
      }
    },
    { signal: options.signal },
  );

  input.addEventListener(
    "input",
    () => {
      renderResults();
    },
    { signal: options.signal },
  );

  input.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "ArrowDown") {
        if (activeEntries.length === 0) return;
        event.preventDefault();
        activeIndex = (activeIndex + 1) % activeEntries.length;
        syncSelection();
      } else if (event.key === "ArrowUp") {
        if (activeEntries.length === 0) return;
        event.preventDefault();
        activeIndex = (activeIndex - 1 + activeEntries.length) % activeEntries.length;
        syncSelection();
      } else if (event.key === "Enter") {
        if (activeEntries.length === 0) return;
        event.preventDefault();
        executeEntry(activeEntries[activeIndex]);
      }
    },
    { signal: options.signal },
  );

  return {
    open,
    close,
    invalidate() {
      indexCache = null;
    },
  };
}
