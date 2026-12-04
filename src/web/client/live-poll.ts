export interface LiveVersionSnapshot {
  maxEntryId: number;
  maxResolutionId: number;
  maxAckId: number;
  maxAssignmentId: number;
  retractionCount: number;
}

export interface LivePollerOptions {
  intervalMs?: number;
  onRefresh?: () => void;
  signal: AbortSignal;
}

function versionSignature(snap: LiveVersionSnapshot): string {
  return `${snap.maxEntryId}:${snap.maxResolutionId}:${snap.maxAckId}:${snap.maxAssignmentId}:${snap.retractionCount}`;
}

/**
 * Non-intrusive visibility-aware polling of `GET /api/version`.
 * Shows a dismissible top banner when remote activity arrives, without disturbing active drafts.
 */
export function startLiveVersionPoller(
  doc: Document,
  win: Window,
  options: LivePollerOptions,
): { resetBaseline: () => void } {
  const intervalMs = options.intervalMs ?? 30_000;
  let baseline: string | undefined;
  let timer: number | undefined;
  let stopped = false;

  const showBanner = () => {
    const existing = doc.getElementById("live-update-banner");
    if (existing) {
      existing.hidden = false;
      return;
    }
    const host = doc.querySelector<HTMLElement>(".triage-shell") ?? doc.querySelector("main");
    if (!host) return;
    const banner = doc.createElement("div");
    banner.id = "live-update-banner";
    banner.className = "live-update-banner";
    banner.setAttribute("role", "status");

    const textEl = doc.createElement("span");
    textEl.className = "live-update-banner__text";
    textEl.textContent = "有新的澄清、评论或认领动态";

    const actions = doc.createElement("span");
    actions.className = "live-update-banner__actions";

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "field-action live-update-banner__refresh";
    refreshBtn.dataset.liveRefresh = "1";
    refreshBtn.textContent = "刷新视图";
    refreshBtn.addEventListener(
      "click",
      () => {
        banner.remove();
        baseline = undefined;
        if (options.onRefresh) options.onRefresh();
        else win.location.reload();
      },
      { signal: options.signal },
    );

    const dismissBtn = doc.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "alert__dismiss";
    dismissBtn.setAttribute("aria-label", "忽略动态提醒");
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener(
      "click",
      () => {
        banner.remove();
      },
      { signal: options.signal },
    );

    actions.append(refreshBtn, dismissBtn);
    banner.append(textEl, actions);
    host.prepend(banner);
  };

  const checkOnce = async () => {
    if (stopped || options.signal.aborted) return;
    if (doc.visibilityState === "hidden") return;
    try {
      const res = await win.fetch("/api/version", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: options.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<LiveVersionSnapshot>;
      if (typeof data.maxEntryId !== "number") return;
      const sig = versionSignature({
        maxEntryId: data.maxEntryId,
        maxResolutionId: Number(data.maxResolutionId ?? 0),
        maxAckId: Number(data.maxAckId ?? 0),
        maxAssignmentId: Number(data.maxAssignmentId ?? 0),
        retractionCount: Number(data.retractionCount ?? 0),
      });
      if (baseline === undefined) {
        baseline = sig;
        return;
      }
      if (sig !== baseline) {
        baseline = sig;
        showBanner();
      }
    } catch {
      // Ignore transient network errors or aborted fetches.
    }
  };

  const startTimer = () => {
    if (stopped || timer !== undefined) return;
    timer = win.setInterval(() => {
      void checkOnce();
    }, intervalMs);
  };

  const stopTimer = () => {
    if (timer !== undefined) {
      win.clearInterval(timer);
      timer = undefined;
    }
  };

  void checkOnce();
  startTimer();

  doc.addEventListener(
    "visibilitychange",
    () => {
      if (doc.visibilityState === "hidden") {
        stopTimer();
      } else {
        void checkOnce();
        startTimer();
      }
    },
    { signal: options.signal },
  );

  options.signal.addEventListener(
    "abort",
    () => {
      stopped = true;
      stopTimer();
    },
    { once: true },
  );

  return {
    resetBaseline() {
      baseline = undefined;
      doc.getElementById("live-update-banner")?.remove();
      void checkOnce();
    },
  };
}
