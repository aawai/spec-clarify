const MASTER_WIDTH_KEY = "spec-clarify:master-width";
const MIN_MASTER_WIDTH = 280;
const MAX_MASTER_WIDTH = 520;
const DEFAULT_MASTER_WIDTH = 360;
const KEY_STEP = 16;

function clampWidth(width: number): number {
  return Math.max(MIN_MASTER_WIDTH, Math.min(MAX_MASTER_WIDTH, Math.round(width)));
}

export function initSplitPane(doc: Document, win: Window | null, signal: AbortSignal): () => void {
  const getShell = () => doc.querySelector<HTMLElement>(".triage-shell");
  const getResizer = () => doc.querySelector<HTMLElement>("[data-split-resizer]");

  const applyWidth = (width: number | null, persist: boolean) => {
    const shell = getShell();
    const resizer = getResizer();
    if (!shell) return;
    if (width === null) {
      shell.style.removeProperty("--master-width");
      resizer?.setAttribute("aria-valuenow", String(DEFAULT_MASTER_WIDTH));
      if (persist) {
        try {
          win?.localStorage?.removeItem(MASTER_WIDTH_KEY);
        } catch {
          // Ignore storage errors in restricted contexts.
        }
      }
      return;
    }
    const clamped = clampWidth(width);
    shell.style.setProperty("--master-width", `${clamped}px`);
    resizer?.setAttribute("aria-valuenow", String(clamped));
    if (persist) {
      try {
        win?.localStorage?.setItem(MASTER_WIDTH_KEY, String(clamped));
      } catch {
        // Ignore storage errors in restricted contexts.
      }
    }
  };

  try {
    const saved = win?.localStorage?.getItem(MASTER_WIDTH_KEY);
    if (saved && /^\d+$/.test(saved)) {
      applyWidth(Number(saved), false);
    }
  } catch {
    // Ignore storage errors.
  }

  let dragState: { startX: number; startWidth: number; pointerId?: number } | null = null;

  const stopDrag = (persist: boolean) => {
    if (!dragState) return;
    const shell = getShell();
    const resizer = getResizer();
    resizer?.classList.remove("is-dragging");
    doc.body.classList.remove("is-resizing-split");
    if (persist && shell) {
      const current = Number.parseInt(shell.style.getPropertyValue("--master-width"), 10);
      if (Number.isFinite(current)) applyWidth(current, true);
    }
    dragState = null;
  };

  doc.addEventListener(
    "pointerdown",
    (e) => {
      const target =
        e.target instanceof Element ? e.target.closest<HTMLElement>("[data-split-resizer]") : null;
      if (!target || e.button !== 0) return;
      const shell = getShell();
      const master = doc.getElementById("master-queue");
      if (!shell || !master || shell.classList.contains("is-master-collapsed")) return;
      e.preventDefault();
      const currentWidth =
        master.getBoundingClientRect().width ||
        Number.parseInt(shell.style.getPropertyValue("--master-width"), 10) ||
        DEFAULT_MASTER_WIDTH;
      dragState = { startX: e.clientX, startWidth: currentWidth, pointerId: e.pointerId };
      target.classList.add("is-dragging");
      doc.body.classList.add("is-resizing-split");
      if (typeof target.setPointerCapture === "function") {
        try {
          target.setPointerCapture(e.pointerId);
        } catch {
          // Ignore in synthetic test environments.
        }
      }
    },
    { signal },
  );

  doc.addEventListener(
    "pointermove",
    (e) => {
      if (!dragState) return;
      const next = dragState.startWidth + (e.clientX - dragState.startX);
      applyWidth(next, false);
    },
    { signal },
  );

  doc.addEventListener("pointerup", () => stopDrag(true), { signal });
  doc.addEventListener("pointercancel", () => stopDrag(false), { signal });

  doc.addEventListener(
    "dblclick",
    (e) => {
      const target = e.target instanceof Element ? e.target.closest("[data-split-resizer]") : null;
      if (!target) return;
      applyWidth(null, true);
    },
    { signal },
  );

  doc.addEventListener(
    "keydown",
    (e) => {
      const target =
        e.target instanceof Element ? e.target.closest<HTMLElement>("[data-split-resizer]") : null;
      if (!target) return;
      const shell = getShell();
      const current =
        Number.parseInt(shell?.style.getPropertyValue("--master-width") ?? "", 10) ||
        doc.getElementById("master-queue")?.getBoundingClientRect().width ||
        DEFAULT_MASTER_WIDTH;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        applyWidth(current - KEY_STEP, true);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        applyWidth(current + KEY_STEP, true);
      } else if (e.key === "Home") {
        e.preventDefault();
        applyWidth(MIN_MASTER_WIDTH, true);
      } else if (e.key === "End") {
        e.preventDefault();
        applyWidth(MAX_MASTER_WIDTH, true);
      }
    },
    { signal },
  );

  return () => stopDrag(false);
}
