import { registerShortcut } from "@ui-sdk/web";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;

export interface ViewerMetrics {
  baseWidth: number;
  baseHeight: number;
  stageWidth: number;
  stageHeight: number;
}

export interface ViewerTransform {
  scale: number;
  tx: number;
  ty: number;
}

export interface GalleryItem {
  src: string;
  canonicalKey: string;
  title: string;
  hasExplicitTitle: boolean;
  pathLabel?: string;
  downloadHref?: string;
}

interface DialogElement extends HTMLElement {
  open?: boolean;
  api?: { open(): void; close?(): void };
}

export function isPlainLeftClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.defaultPrevented
  );
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

export function clampPan(
  tx: number,
  ty: number,
  scale: number,
  metrics: ViewerMetrics,
): { tx: number; ty: number } {
  if (!Number.isFinite(scale) || scale <= 1) return { tx: 0, ty: 0 };
  const safeBaseW =
    Number.isFinite(metrics.baseWidth) && metrics.baseWidth > 0 ? metrics.baseWidth : 0;
  const safeBaseH =
    Number.isFinite(metrics.baseHeight) && metrics.baseHeight > 0 ? metrics.baseHeight : 0;
  const safeStageW =
    Number.isFinite(metrics.stageWidth) && metrics.stageWidth > 0 ? metrics.stageWidth : 0;
  const safeStageH =
    Number.isFinite(metrics.stageHeight) && metrics.stageHeight > 0 ? metrics.stageHeight : 0;
  const maxX = Math.max(0, (safeBaseW * scale - safeStageW) / 2);
  const maxY = Math.max(0, (safeBaseH * scale - safeStageH) / 2);
  const safeTx = Number.isFinite(tx) ? tx : 0;
  const safeTy = Number.isFinite(ty) ? ty : 0;
  return {
    tx: maxX > 0 ? Math.min(maxX, Math.max(-maxX, safeTx)) : 0,
    ty: maxY > 0 ? Math.min(maxY, Math.max(-maxY, safeTy)) : 0,
  };
}

export function zoomAtPoint(
  state: ViewerTransform,
  requestedScale: number,
  pointerOffsetX: number,
  pointerOffsetY: number,
  metrics: ViewerMetrics,
): ViewerTransform {
  const nextScale = clampZoom(requestedScale);
  const currentScale = state.scale > 0 && Number.isFinite(state.scale) ? state.scale : 1;
  if (nextScale <= 1) {
    return { scale: nextScale, tx: 0, ty: 0 };
  }
  const ratio = nextScale / currentScale;
  const cx = Number.isFinite(pointerOffsetX) ? pointerOffsetX : 0;
  const cy = Number.isFinite(pointerOffsetY) ? pointerOffsetY : 0;
  const rawTx = cx - (cx - state.tx) * ratio;
  const rawTy = cy - (cy - state.ty) * ratio;
  const clamped = clampPan(rawTx, rawTy, nextScale, metrics);
  return { scale: nextScale, tx: clamped.tx, ty: clamped.ty };
}

export function computeActualScale(
  naturalWidth: number,
  naturalHeight: number,
  baseWidth: number,
  baseHeight: number,
): number {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    !Number.isFinite(baseWidth) ||
    !Number.isFinite(baseHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    baseWidth <= 0 ||
    baseHeight <= 0
  ) {
    return 2;
  }
  const ratio = Math.max(naturalWidth / baseWidth, naturalHeight / baseHeight);
  if (!Number.isFinite(ratio) || ratio <= 1.05) return 2;
  return clampZoom(ratio);
}

function decodeBasename(pathname: string): string {
  const raw = pathname.split("/").pop() ?? "";
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseCandidate(el: Element, baseHref: string, origin: string): GalleryItem | undefined {
  let rawUrl = "";
  let explicitTitle = "";

  if (el.tagName === "A") {
    rawUrl = el.getAttribute("href")?.trim() ?? "";
    const dataTitle = (el as HTMLElement).dataset?.imageTitle?.trim() ?? "";
    const imgAlt = el.querySelector("img")?.getAttribute("alt")?.trim() ?? "";
    explicitTitle = dataTitle || imgAlt;
  } else if (el.tagName === "IMG") {
    if (el.closest("a")) return undefined;
    rawUrl = el.getAttribute("src")?.trim() ?? "";
    explicitTitle = el.getAttribute("alt")?.trim() ?? "";
  } else {
    return undefined;
  }

  if (!rawUrl) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl, baseHref);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "data:") {
    return undefined;
  }

  const canonicalKey = `${parsed.origin}${parsed.pathname}${parsed.search}`;
  const isLocalAsset = parsed.origin === origin && parsed.pathname === "/docs/asset";
  const assetPath = isLocalAsset ? (parsed.searchParams.get("path")?.trim() ?? "") : "";
  const fallbackName = assetPath
    ? (assetPath.split("/").pop() ?? "")
    : decodeBasename(parsed.pathname);

  let downloadHref: string | undefined;
  if (isLocalAsset && assetPath) {
    const dl = new URL(parsed.href);
    dl.hash = "";
    dl.searchParams.set("download", "1");
    downloadHref = `${dl.pathname}${dl.search}`;
  }

  return {
    src: isLocalAsset ? `${parsed.pathname}${parsed.search}` : parsed.href,
    canonicalKey,
    title: explicitTitle || fallbackName || "图片预览",
    hasExplicitTitle: Boolean(explicitTitle),
    ...(assetPath ? { pathLabel: assetPath } : {}),
    ...(downloadHref ? { downloadHref } : {}),
  };
}

export function collectGalleryItems(
  trigger: Element,
  doc: Document,
  win: Window | null,
): { items: GalleryItem[]; index: number } {
  const baseHref = win?.location?.href || "http://localhost/";
  const origin = win?.location?.origin || new URL(baseHref).origin;
  const clicked = parseCandidate(trigger, baseHref, origin);
  if (!clicked) return { items: [], index: -1 };

  const scope =
    trigger.closest(
      ".prose.doc, .detail-sheet, .asset-grid--images, .doc-sidebar, .drawer-scroll",
    ) ?? doc.body;
  const selector = scope?.matches(".prose, .fields")
    ? "a[data-image-viewer], img"
    : "a[data-image-viewer], .prose img, .fields img";
  const candidates = scope ? [...scope.querySelectorAll(selector)] : [trigger];

  const items: GalleryItem[] = [];
  const byKey = new Map<string, GalleryItem>();

  for (const el of candidates) {
    const item = parseCandidate(el, baseHref, origin);
    if (!item) continue;
    const existing = byKey.get(item.canonicalKey);
    if (existing) {
      if (!existing.hasExplicitTitle && item.hasExplicitTitle) {
        existing.title = item.title;
        existing.hasExplicitTitle = true;
      }
      continue;
    }
    byKey.set(item.canonicalKey, item);
    items.push(item);
  }

  let index = items.findIndex((item) => item.canonicalKey === clicked.canonicalKey);
  if (index < 0) {
    items.unshift(clicked);
    index = 0;
  }
  return { items, index };
}

export interface ImageViewerHandle {
  close(): void;
  dispose(): void;
}

export function initImageViewer(
  doc: Document,
  win: Window | null,
  signal: AbortSignal,
): ImageViewerHandle {
  const dialog = doc.querySelector<DialogElement>("#image-viewer-dialog");
  const contentEl = dialog?.querySelector<HTMLElement>("ui-dialog-content");
  const stageEl = dialog?.querySelector<HTMLElement>("[data-viewer-stage]");
  const imgEl = dialog?.querySelector<HTMLImageElement>("[data-viewer-img]");
  const titleEl = dialog?.querySelector<HTMLElement>("[data-viewer-title]");
  const pathEl = dialog?.querySelector<HTMLElement>("[data-viewer-path]");
  const counterEl = dialog?.querySelector<HTMLElement>("[data-viewer-counter]");
  const zoomOutBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-zoom-out]");
  const zoomResetBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-zoom-reset]");
  const zoomInBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-zoom-in]");
  const fitToggleBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-fit-toggle]");
  const bgToggleBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-bg-toggle]");
  const openLink = dialog?.querySelector<HTMLAnchorElement>("[data-viewer-open]");
  const downloadLink = dialog?.querySelector<HTMLAnchorElement>("[data-viewer-download]");
  const prevBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-prev]");
  const nextBtn = dialog?.querySelector<HTMLButtonElement>("[data-viewer-next]");
  const loadingEl = dialog?.querySelector<HTMLElement>("[data-viewer-loading]");
  const errorEl = dialog?.querySelector<HTMLElement>("[data-viewer-error]");
  const errorOpenLink = dialog?.querySelector<HTMLAnchorElement>("[data-viewer-error-open]");

  if (!dialog || !contentEl || !stageEl || !imgEl) {
    return { close: () => {}, dispose: () => {} };
  }

  const VIEWER_BG_KEY = "spec-clarify:viewer-bg";
  const preferredBg = (): "light" | "dark" => {
    try {
      const stored = win?.localStorage?.getItem(VIEWER_BG_KEY);
      if (stored === "light" || stored === "dark") return stored;
    } catch {
      // Ignore storage access errors.
    }
    const scheme = doc.documentElement?.dataset.colorScheme;
    if (scheme === "dark") return "dark";
    if (scheme === "light") return "light";
    return win?.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
  };

  let items: GalleryItem[] = [];
  let currentIndex = -1;
  let loadToken = 0;
  let transform: ViewerTransform = { scale: 1, tx: 0, ty: 0 };
  let canvasBg: "light" | "dark" = preferredBg();

  const activePointers = new Map<number, { x: number; y: number }>();
  let draggingPointerId: number | null = null;
  let dragMoved = false;
  let suppressStageClick = false;
  let lastPinchDistance = 0;

  const readMetrics = (): ViewerMetrics => {
    const stageRect = stageEl.getBoundingClientRect();
    const baseWidth = imgEl.offsetWidth || imgEl.clientWidth || 0;
    const baseHeight = imgEl.offsetHeight || imgEl.clientHeight || 0;
    return {
      baseWidth,
      baseHeight,
      stageWidth: stageRect.width || stageEl.clientWidth || 0,
      stageHeight: stageRect.height || stageEl.clientHeight || 0,
    };
  };

  const applyTransform = () => {
    imgEl.style.transform = `translate3d(${transform.tx}px, ${transform.ty}px, 0) scale(${transform.scale})`;
    const zoomed = transform.scale > 1.01;
    stageEl.dataset.zoomed = zoomed ? "true" : "false";
    if (zoomResetBtn) {
      zoomResetBtn.textContent = `${Math.round(transform.scale * 100)}%`;
    }
    if (zoomOutBtn) zoomOutBtn.disabled = transform.scale <= MIN_ZOOM + 0.001;
    if (zoomInBtn) zoomInBtn.disabled = transform.scale >= MAX_ZOOM - 0.001;
    if (fitToggleBtn) {
      fitToggleBtn.textContent = zoomed ? "适应" : "1:1";
    }
  };

  const resetTransform = () => {
    transform = { scale: 1, tx: 0, ty: 0 };
    applyTransform();
  };

  const setCanvasBg = (next: "light" | "dark", persist = false) => {
    canvasBg = next;
    stageEl.dataset.canvasBg = next;
    if (bgToggleBtn) {
      bgToggleBtn.textContent = next === "light" ? "浅色衬底" : "深色衬底";
    }
    if (persist) {
      try {
        win?.localStorage?.setItem(VIEWER_BG_KEY, next);
      } catch {
        // Ignore storage errors.
      }
    }
  };

  const updateNav = () => {
    const multi = items.length > 1;
    if (counterEl) {
      counterEl.hidden = !multi;
      counterEl.textContent = multi ? `${currentIndex + 1} / ${items.length}` : "";
    }
    if (prevBtn) {
      prevBtn.hidden = !multi;
      prevBtn.disabled = !multi || currentIndex <= 0;
    }
    if (nextBtn) {
      nextBtn.hidden = !multi;
      nextBtn.disabled = !multi || currentIndex >= items.length - 1;
    }
  };

  const showItem = (index: number) => {
    const item = items[index];
    if (!item) return;
    currentIndex = index;
    const token = ++loadToken;
    resetTransform();
    activePointers.clear();
    draggingPointerId = null;
    stageEl.dataset.dragging = "false";

    if (titleEl) titleEl.textContent = item.title || "图片预览";
    if (pathEl) {
      const showPath = Boolean(item.pathLabel && item.pathLabel !== item.title);
      pathEl.hidden = !showPath;
      pathEl.textContent = showPath ? (item.pathLabel ?? "") : "";
    }
    if (openLink) openLink.href = item.src;
    if (errorOpenLink) errorOpenLink.href = item.src;
    if (downloadLink) {
      if (item.downloadHref) {
        downloadLink.href = item.downloadHref;
        downloadLink.hidden = false;
      } else {
        downloadLink.hidden = true;
      }
    }

    updateNav();

    if (errorEl) errorEl.hidden = true;
    imgEl.hidden = false;
    imgEl.alt = item.title;

    const finishLoad = () => {
      if (token !== loadToken) return;
      if (loadingEl) loadingEl.hidden = true;
      stageEl.dataset.loading = "false";
    };

    const failLoad = () => {
      if (token !== loadToken) return;
      if (loadingEl) loadingEl.hidden = true;
      stageEl.dataset.loading = "false";
      imgEl.hidden = true;
      if (errorEl) errorEl.hidden = false;
    };

    imgEl.onload = finishLoad;
    imgEl.onerror = failLoad;

    if (loadingEl) loadingEl.hidden = false;
    stageEl.dataset.loading = "true";
    imgEl.src = item.src;

    if (imgEl.complete && imgEl.naturalWidth > 0) {
      finishLoad();
    }
  };

  const stepImage = (delta: -1 | 1) => {
    const next = currentIndex + delta;
    if (next < 0 || next >= items.length) return;
    showItem(next);
  };

  const zoomBy = (factor: number, offsetX = 0, offsetY = 0) => {
    transform = zoomAtPoint(transform, transform.scale * factor, offsetX, offsetY, readMetrics());
    applyTransform();
  };

  const toggleFitOrActual = (offsetX = 0, offsetY = 0) => {
    if (transform.scale > 1.05) {
      resetTransform();
      return;
    }
    const metrics = readMetrics();
    const target = computeActualScale(
      imgEl.naturalWidth,
      imgEl.naturalHeight,
      metrics.baseWidth,
      metrics.baseHeight,
    );
    transform = zoomAtPoint(transform, target, offsetX, offsetY, metrics);
    applyTransform();
  };

  const openViewer = (gallery: GalleryItem[], index: number) => {
    items = gallery;
    showItem(index);
    if (dialog.api?.open) dialog.api.open();
    else dialog.open = true;
  };

  const closeViewer = () => {
    if (!dialog.open) return;
    if (dialog.api?.close) dialog.api.close();
    else dialog.open = false;
  };

  setCanvasBg(canvasBg);
  applyTransform();

  // Document-level progressive enhancement delegation (works across Master-Detail swaps).
  doc.addEventListener(
    "click",
    (event) => {
      if (!isPlainLeftClick(event)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("#image-viewer-dialog")) return;

      let trigger: Element | null = target.closest<HTMLAnchorElement>("a[data-image-viewer]");
      if (!trigger) {
        const img = target.closest<HTMLImageElement>(".prose img, .fields img");
        if (img && !img.closest("a") && img.getAttribute("src")) {
          trigger = img;
        }
      }
      if (!trigger) return;

      const { items: gallery, index } = collectGalleryItems(trigger, doc, win);
      if (gallery.length === 0 || index < 0) return;

      const parentDrawer = trigger.closest("ui-drawer") as
        | (HTMLElement & { open?: boolean; api?: { close?: () => void } })
        | null;
      if (parentDrawer?.open) {
        if (parentDrawer.api?.close) parentDrawer.api.close();
        else parentDrawer.open = false;
      }

      event.preventDefault();
      openViewer(gallery, index);
    },
    { signal },
  );

  // Toolbar & navigation controls.
  zoomOutBtn?.addEventListener("click", () => zoomBy(1 / ZOOM_STEP), { signal });
  zoomInBtn?.addEventListener("click", () => zoomBy(ZOOM_STEP), { signal });
  zoomResetBtn?.addEventListener("click", () => resetTransform(), { signal });
  fitToggleBtn?.addEventListener("click", () => toggleFitOrActual(), { signal });
  bgToggleBtn?.addEventListener(
    "click",
    () => setCanvasBg(canvasBg === "light" ? "dark" : "light", true),
    { signal },
  );
  prevBtn?.addEventListener("click", () => stepImage(-1), { signal });
  nextBtn?.addEventListener("click", () => stepImage(1), { signal });

  // Wheel zoom anchored at pointer.
  stageEl.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const rect = stageEl.getBoundingClientRect();
      const offsetX = event.clientX - (rect.left + rect.width / 2);
      const offsetY = event.clientY - (rect.top + rect.height / 2);
      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      zoomBy(factor, offsetX, offsetY);
    },
    { passive: false, signal },
  );

  // Double-click image toggles fit <-> 1:1 (or 2x) at click location.
  imgEl.addEventListener(
    "dblclick",
    (event) => {
      event.preventDefault();
      const rect = stageEl.getBoundingClientRect();
      const offsetX = event.clientX - (rect.left + rect.width / 2);
      const offsetY = event.clientY - (rect.top + rect.height / 2);
      toggleFitOrActual(offsetX, offsetY);
    },
    { signal },
  );

  // Pointer drag-to-pan & two-finger pinch-to-zoom.
  const clearPointer = (pointerId: number) => {
    activePointers.delete(pointerId);
    if (activePointers.size < 2) {
      lastPinchDistance = 0;
    }
    if (activePointers.size === 1 && transform.scale > 1.01) {
      // Seamlessly hand off to single-finger pan when lifting one finger after a pinch.
      const remainingId = activePointers.keys().next().value;
      if (remainingId !== undefined) {
        draggingPointerId = remainingId;
        stageEl.dataset.dragging = "true";
        return;
      }
    }
    if (draggingPointerId === pointerId || activePointers.size === 0) {
      draggingPointerId = null;
      stageEl.dataset.dragging = "false";
    }
  };

  stageEl.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("button, a")) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;

      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activePointers.size === 1 && transform.scale > 1.01) {
        draggingPointerId = event.pointerId;
        dragMoved = false;
        stageEl.dataset.dragging = "true";
        stageEl.setPointerCapture?.(event.pointerId);
      } else if (activePointers.size === 2) {
        draggingPointerId = null;
        stageEl.dataset.dragging = "true";
        const [p1, p2] = [...activePointers.values()];
        if (p1 && p2) {
          lastPinchDistance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        }
      }
    },
    { signal },
  );

  stageEl.addEventListener(
    "pointermove",
    (event) => {
      const prev = activePointers.get(event.pointerId);
      if (!prev) return;
      const next = { x: event.clientX, y: event.clientY };

      if (activePointers.size === 2) {
        activePointers.set(event.pointerId, next);
        const [p1, p2] = [...activePointers.values()];
        if (p1 && p2) {
          const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          if (lastPinchDistance > 0 && dist > 0) {
            const rect = stageEl.getBoundingClientRect();
            const midX = (p1.x + p2.x) / 2 - (rect.left + rect.width / 2);
            const midY = (p1.y + p2.y) / 2 - (rect.top + rect.height / 2);
            zoomBy(dist / lastPinchDistance, midX, midY);
            dragMoved = true;
          }
          lastPinchDistance = dist;
        }
        return;
      }

      if (draggingPointerId === event.pointerId && transform.scale > 1.01) {
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        activePointers.set(event.pointerId, next);
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragMoved = true;
        const clamped = clampPan(
          transform.tx + dx,
          transform.ty + dy,
          transform.scale,
          readMetrics(),
        );
        transform = { scale: transform.scale, tx: clamped.tx, ty: clamped.ty };
        applyTransform();
      }
    },
    { signal },
  );

  stageEl.addEventListener(
    "pointerup",
    (event) => {
      if (dragMoved) suppressStageClick = true;
      clearPointer(event.pointerId);
    },
    { signal },
  );

  stageEl.addEventListener(
    "pointercancel",
    (event) => {
      clearPointer(event.pointerId);
    },
    { signal },
  );

  // Clicking empty area of the stage closes the viewer.
  stageEl.addEventListener(
    "click",
    (event) => {
      if (suppressStageClick) {
        suppressStageClick = false;
        return;
      }
      if (
        event.target === stageEl ||
        (event.target instanceof Element && event.target.classList.contains("image-viewer__canvas"))
      ) {
        closeViewer();
      }
    },
    { signal },
  );

  dialog.addEventListener(
    "openchange",
    (event) => {
      const detail = (event as CustomEvent<{ value?: boolean }>).detail;
      if (detail?.value === false) {
        activePointers.clear();
        draggingPointerId = null;
        stageEl.dataset.dragging = "false";
        resetTransform();
      }
    },
    { signal },
  );

  // Layer-scoped shortcuts: active only while the image viewer dialog is open.
  const layer = () => contentEl;
  const unregisters = [
    registerShortcut("arrowleft", () => stepImage(-1), { layer, description: "上一张图片" }),
    registerShortcut("arrowright", () => stepImage(1), { layer, description: "下一张图片" }),
    registerShortcut("=", () => zoomBy(ZOOM_STEP), { layer, description: "放大图片" }),
    registerShortcut("+", () => zoomBy(ZOOM_STEP), { layer, description: "放大图片" }),
    registerShortcut("-", () => zoomBy(1 / ZOOM_STEP), { layer, description: "缩小图片" }),
    registerShortcut("0", () => resetTransform(), { layer, description: "重置缩放" }),
    registerShortcut("1", () => toggleFitOrActual(), {
      layer,
      description: "切换原始尺寸与适应窗口",
    }),
  ];

  return {
    close: closeViewer,
    dispose: () => {
      for (const off of unregisters) off();
    },
  };
}
