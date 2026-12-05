export interface RefPreviewPayload {
  path: string;
  line: number;
  end: number;
  rev?: string;
  href: string;
  fallbackTitle: string;
}

interface RefExcerptLine {
  number: number;
  html: string;
  hit: boolean;
}

interface RefExcerptResponse {
  path: string;
  activePath?: string;
  title: string;
  rev?: string;
  revLabel?: string;
  start: number;
  end: number;
  lineCount: number;
  href: string;
  removed?: boolean;
  omitted?: { from: number; to: number; count: number };
  lines: RefExcerptLine[];
}

interface HoverCardElement extends HTMLElement {
  open?: boolean;
  api?: {
    close?(): boolean;
    getPayload?(): unknown;
  };
}

interface HoverCardTriggerElement extends HTMLElement {
  payload?: unknown;
}

const MAX_CACHE_ENTRIES = 100;
const LOADING_DELAY_MS = 120;

export function parseRefLink(
  anchor: HTMLAnchorElement,
  baseUrl: string,
): RefPreviewPayload | undefined {
  const rawHref = anchor.getAttribute("href")?.trim();
  if (!rawHref) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawHref, baseUrl);
  } catch {
    return undefined;
  }
  if (parsed.pathname !== "/docs/view") return undefined;
  const path = parsed.searchParams.get("path")?.trim() ?? "";
  const rawLine = parsed.searchParams.get("line");
  if (!path || !rawLine || !/^\d+$/.test(rawLine)) return undefined;
  const line = Number(rawLine);
  if (!Number.isSafeInteger(line) || line < 1) return undefined;
  const rawEnd = parsed.searchParams.get("end");
  const parsedEnd = rawEnd && /^\d+$/.test(rawEnd) ? Number(rawEnd) : line;
  const end = Number.isSafeInteger(parsedEnd) && parsedEnd >= line ? parsedEnd : line;
  const rev = parsed.searchParams.get("rev")?.trim() || undefined;
  const fallbackTitle =
    anchor.dataset.refTitle?.trim() ||
    anchor.getAttribute("title")?.trim() ||
    path.split("/").pop() ||
    path;

  return {
    path,
    line,
    end,
    ...(rev ? { rev } : {}),
    href: `${parsed.pathname}${parsed.search}${parsed.hash}`,
    fallbackTitle,
  };
}

function isRefPreviewPayload(value: unknown): value is RefPreviewPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RefPreviewPayload>;
  return (
    typeof candidate.path === "string" &&
    candidate.path.length > 0 &&
    typeof candidate.line === "number" &&
    candidate.line >= 1 &&
    typeof candidate.end === "number" &&
    candidate.end >= candidate.line &&
    typeof candidate.href === "string"
  );
}

function formatLineRange(start: number, end: number): string {
  return end > start ? `第 ${start}–${end} 行` : `第 ${start} 行`;
}

function cacheKeyOf(payload: RefPreviewPayload): string {
  return `${payload.path}\0${payload.rev ?? ""}\0${payload.line}\0${payload.end}`;
}

export interface RefPreviewController {
  enhance(root: ParentNode): void;
  close(): void;
  dispose(): void;
}

export function initRefPreview(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
): RefPreviewController {
  const card = doc.getElementById("ref-preview-card") as HoverCardElement | null;
  if (!card) {
    return { enhance() {}, close() {}, dispose() {} };
  }

  const titleEl = card.querySelector<HTMLElement>("[data-ref-preview-title]");
  const revEl = card.querySelector<HTMLElement>("[data-ref-preview-rev]");
  const rangeEl = card.querySelector<HTMLElement>("[data-ref-preview-range]");
  const openLinkEl = card.querySelector<HTMLAnchorElement>("[data-ref-preview-open]");
  const bodyEl = card.querySelector<HTMLElement>("[data-ref-preview-body]");

  const cache = new Map<string, RefExcerptResponse>();
  let activeFetch: AbortController | null = null;
  let loadingTimer: number | null = null;
  let activeKey: string | null = null;

  const clearLoadingTimer = () => {
    if (loadingTimer !== null) {
      win?.clearTimeout(loadingTimer);
      loadingTimer = null;
    }
  };

  const abortFetch = () => {
    clearLoadingTimer();
    activeFetch?.abort();
    activeFetch = null;
  };

  const writeCache = (key: string, data: RefExcerptResponse) => {
    cache.delete(key);
    cache.set(key, data);
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const setStatus = (text: string, isLoading = false) => {
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    const status = doc.createElement("div");
    status.className = isLoading ? "ref-preview__status is-loading" : "ref-preview__status";
    status.textContent = text;
    bodyEl.appendChild(status);
  };

  const setHeader = (opts: {
    title: string;
    revLabel?: string;
    start: number;
    end: number;
    href: string;
  }) => {
    if (titleEl) titleEl.textContent = opts.title;
    if (revEl) {
      if (opts.revLabel) {
        revEl.textContent = opts.revLabel;
        revEl.hidden = false;
      } else {
        revEl.textContent = "";
        revEl.hidden = true;
      }
    }
    if (rangeEl) rangeEl.textContent = formatLineRange(opts.start, opts.end);
    if (openLinkEl) openLinkEl.href = opts.href;
  };

  const renderData = (data: RefExcerptResponse) => {
    setHeader({
      title: data.title,
      revLabel: data.revLabel,
      start: data.start,
      end: data.end,
      href: data.href,
    });
    if (!bodyEl) return;
    if (data.removed) {
      setStatus("该文档在当前修订版中已移除");
      return;
    }
    if (data.lines.length === 0) {
      setStatus("暂无可展示的原文内容");
      return;
    }
    const frag = doc.createDocumentFragment();
    let insertedGap = false;
    for (let i = 0; i < data.lines.length; i++) {
      const line = data.lines[i]!;
      const prev = data.lines[i - 1];
      if (!insertedGap && data.omitted && prev && line.number - prev.number > 1) {
        const gap = doc.createElement("div");
        gap.className = "ref-preview__gap";
        gap.textContent = `已省略中间 ${data.omitted.count} 行（第 ${data.omitted.from}–${data.omitted.to} 行）`;
        frag.appendChild(gap);
        insertedGap = true;
      }
      const row = doc.createElement("div");
      row.className = line.hit ? "ref-preview__line is-hit" : "ref-preview__line";

      const num = doc.createElement("span");
      num.className = "ref-preview__number";
      num.textContent = String(line.number);

      const content = doc.createElement("span");
      content.className = "ref-preview__text";
      content.innerHTML = line.html;

      row.append(num, content);
      frag.appendChild(row);
    }
    bodyEl.replaceChildren(frag);
    bodyEl.scrollTop = 0;
  };

  const loadPayload = async (payload: RefPreviewPayload) => {
    const key = cacheKeyOf(payload);
    activeKey = key;
    abortFetch();

    const cached = cache.get(key);
    if (cached) {
      renderData(cached);
      return;
    }

    setHeader({
      title: payload.path.split("/").pop() || payload.path,
      revLabel: payload.rev,
      start: payload.line,
      end: payload.end,
      href: payload.href,
    });

    if (!win?.fetch) {
      setStatus("当前环境不支持原文预览");
      return;
    }

    const controller = new AbortController();
    activeFetch = controller;
    loadingTimer = win.setTimeout(() => {
      loadingTimer = null;
      if (!controller.signal.aborted && activeKey === key) {
        setStatus("正在加载原文…", true);
      }
    }, LOADING_DELAY_MS);

    const params = new URLSearchParams({
      path: payload.path,
      line: String(payload.line),
      end: String(payload.end),
    });
    if (payload.rev) params.set("rev", payload.rev);

    try {
      const response = await win.fetch(`/docs/excerpt?${params.toString()}`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      clearLoadingTimer();
      if (controller.signal.aborted || activeKey !== key) return;
      if (!response.ok) {
        setStatus("无法加载原文预览");
        return;
      }
      const data = (await response.json()) as RefExcerptResponse;
      if (controller.signal.aborted || activeKey !== key) return;
      writeCache(key, data);
      renderData(data);
    } catch {
      clearLoadingTimer();
      if (controller.signal.aborted || activeKey !== key) return;
      setStatus("无法加载原文预览");
    }
  };

  card.addEventListener(
    "payloadchange",
    (event) => {
      const payload = (event as CustomEvent<{ value?: unknown }>).detail?.value;
      if (isRefPreviewPayload(payload)) {
        void loadPayload(payload);
      }
    },
    { signal },
  );

  card.addEventListener(
    "openchange",
    (event) => {
      const open = Boolean((event as CustomEvent<{ value?: boolean }>).detail?.value);
      if (!open) {
        abortFetch();
        activeKey = null;
        return;
      }
      const payload = card.api?.getPayload?.();
      if (isRefPreviewPayload(payload) && cacheKeyOf(payload) !== activeKey) {
        void loadPayload(payload);
      }
    },
    { signal },
  );

  const enhance = (root: ParentNode) => {
    const baseUrl = win?.location?.href || "http://localhost/";
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a.ref")) {
      if (anchor.dataset.refEnhanced === "1" || anchor.closest("ui-hover-card-trigger")) {
        continue;
      }
      const payload = parseRefLink(anchor, baseUrl);
      if (!payload) continue;
      const parent = anchor.parentNode;
      if (!parent) continue;

      const existingTitle = anchor.getAttribute("title");
      if (existingTitle) {
        anchor.dataset.refTitle = existingTitle;
        anchor.removeAttribute("title");
      }
      anchor.dataset.refEnhanced = "1";

      const next = anchor.nextSibling;
      const trigger = doc.createElement("ui-hover-card-trigger") as HoverCardTriggerElement;
      trigger.setAttribute("for", "ref-preview-card");
      trigger.payload = payload;
      trigger.appendChild(anchor);
      parent.insertBefore(trigger, next);
    }
  };

  const close = () => {
    abortFetch();
    activeKey = null;
    if (card.api?.close) card.api.close();
    else card.open = false;
  };

  const dispose = () => {
    abortFetch();
    activeKey = null;
  };

  return { enhance, close, dispose };
}
