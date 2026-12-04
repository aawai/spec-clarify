const DEV_RELOAD_CHANNEL = "spec-clarify-dev-reload";
const DEV_RELOAD_LOCK = "spec-clarify-dev-reload";
const BEFOREUNLOAD_RECONNECT_MS = 2500;

interface DevReloadWindow extends Window {
  EventSource?: typeof EventSource;
  BroadcastChannel?: typeof BroadcastChannel;
}

export function initDevReload(doc: Document, win: Window, signal: AbortSignal): void {
  const bootId = doc.body?.dataset.devReload;
  const devWin = win as DevReloadWindow;
  const EventSourceCtor =
    devWin.EventSource ?? (typeof EventSource === "function" ? EventSource : undefined);
  if (!bootId || typeof EventSourceCtor !== "function") return;

  const BroadcastChannelCtor =
    devWin.BroadcastChannel ??
    (typeof BroadcastChannel === "function" ? BroadcastChannel : undefined);
  const locks = win.navigator?.locks;

  let source: EventSource | null = null;
  let channel: BroadcastChannel | null =
    typeof BroadcastChannelCtor === "function"
      ? new BroadcastChannelCtor(DEV_RELOAD_CHANNEL)
      : null;
  let lockAbort: AbortController | null = null;
  let releaseLock: (() => void) | null = null;
  let reconnectTimer: number | null = null;
  let connecting = false;
  let reloading = false;

  const useLeaderLock = Boolean(locks && typeof locks.request === "function" && channel);

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      win.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const closeSource = () => {
    source?.close();
    source = null;
  };

  const disconnect = () => {
    clearReconnectTimer();
    closeSource();
    lockAbort?.abort();
    lockAbort = null;
    const release = releaseLock;
    releaseLock = null;
    release?.();
    connecting = false;
  };

  const triggerReload = () => {
    if (reloading || signal.aborted) return;
    reloading = true;
    disconnect();
    win.location.reload();
  };

  const handleBootId = (incoming: unknown, broadcast: boolean) => {
    if (typeof incoming !== "string" || !incoming) return;
    if (broadcast && channel) {
      try {
        channel.postMessage({ bootId: incoming });
      } catch {
        // Ignore postMessage errors if channel is already closed.
      }
    }
    if (incoming !== bootId) {
      triggerReload();
    }
  };

  const openSource = () => {
    if (signal.aborted || reloading || source) return;
    const next = new EventSourceCtor("/__dev/events");
    source = next;
    next.addEventListener("message", (event) => {
      handleBootId((event as MessageEvent).data, true);
    });
  };

  const connect = () => {
    if (signal.aborted || reloading || connecting) return;
    if (useLeaderLock && locks) {
      connecting = true;
      const abortCtrl = new AbortController();
      lockAbort = abortCtrl;
      void locks
        .request(DEV_RELOAD_LOCK, { signal: abortCtrl.signal }, () => {
          if (abortCtrl.signal.aborted || signal.aborted || reloading) return;
          openSource();
          return new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
        })
        .catch(() => {
          // Aborting a queued lock request rejects with AbortError.
        });
      return;
    }
    if (doc.visibilityState === "hidden") return;
    connecting = true;
    openSource();
  };

  if (channel) {
    channel.addEventListener(
      "message",
      (event) => {
        const data = (event as MessageEvent).data as { bootId?: unknown } | null;
        handleBootId(data?.bootId, false);
      },
      { signal },
    );
  }

  win.addEventListener(
    "beforeunload",
    () => {
      disconnect();
      if (!signal.aborted && !reloading) {
        reconnectTimer = win.setTimeout(() => {
          reconnectTimer = null;
          if (!signal.aborted && !reloading) connect();
        }, BEFOREUNLOAD_RECONNECT_MS);
      }
    },
    { signal },
  );

  win.addEventListener(
    "pagehide",
    () => {
      disconnect();
    },
    { signal },
  );

  win.addEventListener(
    "pageshow",
    (event) => {
      if ((event as PageTransitionEvent).persisted) {
        connect();
      }
    },
    { signal },
  );

  if (!useLeaderLock) {
    doc.addEventListener(
      "visibilitychange",
      () => {
        if (doc.visibilityState === "hidden") disconnect();
        else connect();
      },
      { signal },
    );
  }

  signal.addEventListener(
    "abort",
    () => {
      disconnect();
      channel?.close();
      channel = null;
    },
    { once: true },
  );

  connect();
}
