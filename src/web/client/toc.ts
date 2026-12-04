interface OpenableElement extends HTMLElement {
  open?: boolean;
  api?: { open(): void; close?(): void };
}

export function safeDecodeHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function openCollapsibleForHash(doc: Document, hash: string): void {
  if (!hash || hash.length < 2) return;
  const id = safeDecodeHash(hash);
  if (!id) return;
  const target = doc.getElementById(id);
  if (!target) return;
  const collapsible = target.closest("ui-collapsible") as OpenableElement | null;
  if (collapsible && !collapsible.open) {
    collapsible.api?.open();
    target.scrollIntoView({ block: "nearest" });
  }
}

export function initDocToc(doc: Document, win: Window, signal: AbortSignal): void {
  const allLinks = [...doc.querySelectorAll<HTMLAnchorElement>('.doc-toc__link[href^="#"]')];
  if (allLinks.length === 0) return;

  const linksById = new Map<string, HTMLAnchorElement[]>();
  const targets: Array<{ id: string; el: HTMLElement }> = [];
  for (const link of allLinks) {
    const rawHref = link.getAttribute("href") ?? "";
    if (rawHref.length < 2) continue;
    const id = safeDecodeHash(rawHref);
    if (!id) continue;
    let group = linksById.get(id);
    if (!group) {
      group = [];
      linksById.set(id, group);
      const target = doc.getElementById(id);
      if (target) targets.push({ id, el: target });
    }
    group.push(link);
  }
  if (targets.length === 0) return;

  let activeId = "";
  const setActive = (nextId: string) => {
    if (!nextId || nextId === activeId) return;
    activeId = nextId;
    for (const [id, group] of linksById) {
      const matched = id === nextId;
      for (const link of group) {
        link.classList.toggle("is-active", matched);
        if (matched) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
    }
  };

  const syncFromScroll = () => {
    const scrollY = win.scrollY ?? 0;
    if (scrollY <= 1) {
      setActive(targets[0]?.id ?? "");
      return;
    }
    const scrollHeight = doc.documentElement?.scrollHeight ?? 0;
    const innerHeight = win.innerHeight ?? 0;
    if (scrollHeight > 0 && innerHeight > 0 && scrollY + innerHeight >= scrollHeight - 24) {
      setActive(targets.at(-1)?.id ?? "");
      return;
    }
    const threshold = 128;
    let current = targets[0]?.id ?? "";
    for (const { id, el } of targets) {
      if (el.getBoundingClientRect().top <= threshold) current = id;
      else break;
    }
    setActive(current);
  };

  const syncFromHash = () => {
    const hash = win.location.hash;
    if (hash.length > 1) {
      const id = safeDecodeHash(hash);
      if (linksById.has(id)) {
        setActive(id);
        return;
      }
    }
    syncFromScroll();
  };

  let rafId: number | null = null;
  const scheduleScrollSync = () => {
    if (rafId !== null) return;
    if (typeof win.requestAnimationFrame === "function") {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        if (!signal.aborted) syncFromScroll();
      });
    } else {
      syncFromScroll();
    }
  };

  win.addEventListener("scroll", scheduleScrollSync, { passive: true, signal });
  win.addEventListener("hashchange", syncFromHash, { signal });
  signal.addEventListener(
    "abort",
    () => {
      if (rafId !== null && typeof win.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    { once: true },
  );

  const tocDrawer = doc.querySelector<OpenableElement>("[data-doc-toc-drawer]");
  if (tocDrawer) {
    tocDrawer.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const link = target.closest<HTMLAnchorElement>('.doc-toc__link[href^="#"]');
        if (!link) return;
        const rawHref = link.getAttribute("href") ?? "";
        const hashId = safeDecodeHash(rawHref);
        if (hashId) setActive(hashId);
        tocDrawer.api?.close?.();
      },
      { signal },
    );
  }

  syncFromHash();
}
