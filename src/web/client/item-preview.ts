export interface ItemPreviewPayload {
  id: string;
  href: string;
  fallbackTitle: string;
}

interface ItemSummaryResponse {
  id: string;
  title: string;
  groupLabel: string;
  status: "open" | "clarified" | "stale";
  statusLabel: string;
  awaitingReply: boolean;
  applied: boolean;
  severity: string | null;
  assigneeName: string | null;
  hasClarification: boolean;
  clarificationAuthor: string | null;
  excerpt: string;
  href: string;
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

function isItemPreviewPayload(value: unknown): value is ItemPreviewPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ItemPreviewPayload>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.href === "string"
  );
}

export interface ItemPreviewController {
  enhance(root: ParentNode): void;
  close(): void;
  invalidate(id?: string): void;
  dispose(): void;
}

export function initItemPreview(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
): ItemPreviewController {
  const card = doc.getElementById("item-preview-card") as HoverCardElement | null;
  if (!card) {
    return { enhance() {}, close() {}, invalidate() {}, dispose() {} };
  }

  const idEl = card.querySelector<HTMLElement>("[data-item-preview-id]");
  const statusEl = card.querySelector<HTMLElement>("[data-item-preview-status]");
  const sevEl = card.querySelector<HTMLElement>("[data-item-preview-sev]");
  const openLinkEl = card.querySelector<HTMLAnchorElement>("[data-item-preview-open]");
  const bodyEl = card.querySelector<HTMLElement>("[data-item-preview-body]");

  const cache = new Map<string, ItemSummaryResponse>();
  let activeFetch: AbortController | null = null;
  let loadingTimer: number | null = null;
  let activeId: string | null = null;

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

  const writeCache = (id: string, data: ItemSummaryResponse) => {
    cache.delete(id);
    cache.set(id, data);
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  const setStatusMessage = (text: string, isLoading = false) => {
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    const status = doc.createElement("div");
    status.className = isLoading ? "ref-preview__status is-loading" : "ref-preview__status";
    status.textContent = text;
    bodyEl.appendChild(status);
  };

  const renderData = (data: ItemSummaryResponse) => {
    if (idEl) idEl.textContent = data.id;
    if (statusEl) {
      statusEl.replaceChildren();
      const dot = doc.createElement("span");
      dot.className = `tag__dot tag__dot--${data.status}`;
      dot.setAttribute("aria-hidden", "true");
      const suffixes: string[] = [];
      if (data.awaitingReply) suffixes.push("待回复");
      if (data.applied) suffixes.push("已落地");
      const suffixText = suffixes.length ? ` · ${suffixes.join(" · ")}` : "";
      statusEl.append(dot, doc.createTextNode(`${data.statusLabel}${suffixText}`));
    }
    if (sevEl) {
      if (data.severity) {
        sevEl.textContent = data.severity;
        sevEl.hidden = false;
      } else {
        sevEl.textContent = "";
        sevEl.hidden = true;
      }
    }
    if (openLinkEl) openLinkEl.href = data.href;
    if (!bodyEl) return;

    const frag = doc.createDocumentFragment();
    const title = doc.createElement("div");
    title.className = "item-preview__title";
    title.textContent = data.title;
    frag.appendChild(title);

    const meta = doc.createElement("div");
    meta.className = "item-preview__sub muted";
    const metaParts = [data.groupLabel];
    if (data.assigneeName) metaParts.push(`负责：${data.assigneeName}`);
    if (data.hasClarification && data.clarificationAuthor) {
      metaParts.push(`澄清：${data.clarificationAuthor}`);
    }
    meta.textContent = metaParts.join(" · ");
    frag.appendChild(meta);

    if (data.excerpt) {
      const excerpt = doc.createElement("p");
      excerpt.className = "item-preview__excerpt";
      const prefix = data.hasClarification ? "当前澄清：" : "审核意见：";
      excerpt.textContent = `${prefix}${data.excerpt}`;
      frag.appendChild(excerpt);
    }

    bodyEl.replaceChildren(frag);
  };

  const loadPayload = async (payload: ItemPreviewPayload) => {
    activeId = payload.id;
    abortFetch();

    const cached = cache.get(payload.id);
    if (cached) {
      renderData(cached);
      return;
    }

    if (idEl) idEl.textContent = payload.id;
    if (statusEl) statusEl.textContent = "";
    if (sevEl) {
      sevEl.textContent = "";
      sevEl.hidden = true;
    }
    if (openLinkEl) openLinkEl.href = payload.href;

    if (!win?.fetch) {
      setStatusMessage("当前环境不支持条目预览");
      return;
    }

    const controller = new AbortController();
    activeFetch = controller;
    loadingTimer = win.setTimeout(() => {
      loadingTimer = null;
      if (!controller.signal.aborted && activeId === payload.id) {
        setStatusMessage("正在加载条目摘要…", true);
      }
    }, LOADING_DELAY_MS);

    try {
      const res = await win.fetch(`/items/${encodeURIComponent(payload.id)}/summary`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      clearLoadingTimer();
      if (controller.signal.aborted || activeId !== payload.id) return;
      if (!res.ok) {
        setStatusMessage("无法加载条目摘要");
        return;
      }
      const data = (await res.json()) as ItemSummaryResponse;
      if (controller.signal.aborted || activeId !== payload.id) return;
      writeCache(payload.id, data);
      renderData(data);
    } catch {
      clearLoadingTimer();
      if (controller.signal.aborted || activeId !== payload.id) return;
      setStatusMessage("无法加载条目摘要");
    }
  };

  card.addEventListener(
    "payloadchange",
    (event) => {
      const payload = (event as CustomEvent<{ value?: unknown }>).detail?.value;
      if (isItemPreviewPayload(payload)) {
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
        activeId = null;
        return;
      }
      const payload = card.api?.getPayload?.();
      if (isItemPreviewPayload(payload) && payload.id !== activeId) {
        void loadPayload(payload);
      }
    },
    { signal },
  );

  const enhance = (root: ParentNode) => {
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[data-item-preview]")) {
      if (anchor.dataset.itemPreviewEnhanced === "1" || anchor.closest("ui-hover-card-trigger")) {
        continue;
      }
      const id = anchor.dataset.itemPreview?.trim();
      const href = anchor.getAttribute("href")?.trim();
      if (!id || !href) continue;
      const parent = anchor.parentNode;
      if (!parent) continue;

      const existingTitle = anchor.getAttribute("title");
      if (existingTitle) {
        anchor.dataset.itemTitle = existingTitle;
        anchor.removeAttribute("title");
      }
      anchor.dataset.itemPreviewEnhanced = "1";

      const next = anchor.nextSibling;
      const trigger = doc.createElement("ui-hover-card-trigger") as HoverCardTriggerElement;
      trigger.setAttribute("for", "item-preview-card");
      trigger.payload = {
        id,
        href,
        fallbackTitle: existingTitle ?? id,
      } satisfies ItemPreviewPayload;
      trigger.appendChild(anchor);
      parent.insertBefore(trigger, next);
    }
  };

  const close = () => {
    abortFetch();
    activeId = null;
    if (card.api?.close) card.api.close();
    else card.open = false;
  };

  const invalidate = (id?: string) => {
    if (id) cache.delete(id);
    else cache.clear();
  };

  const dispose = () => {
    abortFetch();
    activeId = null;
  };

  return { enhance, close, invalidate, dispose };
}
