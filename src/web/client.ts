import "@ui-sdk/web/avatar";
import "@ui-sdk/web/button";
import "@ui-sdk/web/collapsible";
import "@ui-sdk/web/dialog";
import "@ui-sdk/web/drawer";
import "@ui-sdk/web/field";
import "@ui-sdk/web/hover-card";
import "@ui-sdk/web/input";
import "@ui-sdk/web/menu";
import "@ui-sdk/web/password-input";
import "@ui-sdk/web/popover";
import "@ui-sdk/web/preferences";
import "@ui-sdk/web/segmented-control";
import "@ui-sdk/web/select";
import "@ui-sdk/web/separator";
import "@ui-sdk/web/textarea";
import "@ui-sdk/web/tooltip";
import { registerShortcut } from "@ui-sdk/web";
import { createAgent, registerTools } from "@ui-sdk/web/agent";
import { initCommandPalette } from "./client/command-palette.js";
import { initComposerAutocomplete } from "./client/composer-autocomplete.js";
import { initDevReload } from "./client/dev-reload.js";
import {
  clearAllDrafts,
  listDraftItemIds,
  readDraft,
  readDraftReply,
  scopedDraftKey,
  writeDraft,
  writeDraftReply,
} from "./client/drafts.js";
import { initItemPreview } from "./client/item-preview.js";
import { startLiveVersionPoller } from "./client/live-poll.js";
import { initRefPreview } from "./client/ref-preview.js";
import { initSplitPane } from "./client/split-pane.js";
import { initColorScheme } from "./client/theme.js";
import { initAppToast } from "./client/toast.js";
import { initDocToc, openCollapsibleForHash, safeDecodeHash } from "./client/toc.js";
import { initImageViewer, isPlainLeftClick } from "./image-viewer.js";
import { formatRelativeTime } from "./relative-time.js";

interface ChangeDetail {
  value?: unknown;
  reason?: string;
  source?: string;
}

interface OpenableElement extends HTMLElement {
  open?: boolean;
  api?: { open(): void; close?(): void };
}

function adaptModEnter(root: ParentNode, win: Window | null) {
  const platform = win?.navigator?.platform || win?.navigator?.userAgent || "";
  if (!/Mac|iPhone|iPad|iPod/i.test(platform)) {
    for (const kbd of root.querySelectorAll<HTMLElement>("[data-mod-enter]")) {
      kbd.textContent = "Ctrl↵";
    }
  }
}

function syncSelectedRow(doc: Document, itemId: string | undefined, scroll = false) {
  const rows = doc.querySelectorAll<HTMLElement>("[data-item-row]");
  for (const row of rows) {
    const matched = Boolean(itemId && row.dataset.itemId === itemId);
    row.classList.toggle("is-selected", matched);
    const link = row.querySelector<HTMLAnchorElement>("a.item-link");
    if (link) {
      if (matched) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    if (scroll && matched) {
      row.scrollIntoView?.({ block: "nearest" });
    }
  }
}

function wireCharCounter(field: HTMLTextAreaElement, counter: HTMLElement, signal: AbortSignal) {
  const max = field.maxLength > 0 ? field.maxLength : 0;
  const updateCount = () => {
    const len = field.value.length;
    counter.textContent = max > 0 ? `${len} / ${max}` : String(len);
    const near = max > 0 && len >= max * 0.9;
    counter.classList.toggle("is-warn", near);
    counter.classList.toggle("is-near-limit", near);
  };
  updateCount();
  field.addEventListener("input", updateCount, { signal });
}

export function initPage(
  doc: Document = document,
  options?: { pollIntervalMs?: number },
): () => void {
  const events = new AbortController();
  const { signal } = events;
  const unregisters: Array<() => void> = [];
  const win = doc.defaultView;
  const announce = (msg: string) => {
    const el = doc.getElementById("sr-announcer");
    if (!el || !msg) return;
    el.textContent = "";
    queueMicrotask(() => {
      if (!signal.aborted) el.textContent = msg;
    });
  };

  const stopTheme = initColorScheme(doc, win, signal, announce);
  const toast = initAppToast(doc);
  const imageViewer = initImageViewer(doc, win, signal);
  const refPreview = initRefPreview(doc, win, signal);
  const itemPreview = initItemPreview(doc, win, signal);
  const autocomplete = initComposerAutocomplete(doc, win, signal);
  const stopSplitPane = initSplitPane(doc, win, signal);
  unregisters.push(() => toast.dispose());
  unregisters.push(() => imageViewer.dispose());
  unregisters.push(() => refPreview.dispose());
  unregisters.push(() => itemPreview.dispose());
  unregisters.push(() => autocomplete.dispose());
  unregisters.push(stopSplitPane);

  const MASTER_COLLAPSE_KEY = "spec-clarify:master-collapsed";
  const applyMasterCollapsed = (collapsed: boolean, persist = false) => {
    const shell = doc.querySelector<HTMLElement>(".triage-shell");
    if (!shell) return;
    shell.classList.toggle("is-master-collapsed", collapsed);
    for (const btn of doc.querySelectorAll<HTMLButtonElement>("[data-toggle-master]")) {
      btn.setAttribute("aria-pressed", collapsed ? "true" : "false");
      btn.setAttribute("aria-label", collapsed ? "展开左侧队列" : "收起左侧队列");
    }
    if (persist) {
      try {
        win?.localStorage?.setItem(MASTER_COLLAPSE_KEY, collapsed ? "1" : "0");
      } catch {
        // Ignore storage errors in restricted environments.
      }
    }
  };
  const readMasterCollapsed = (): boolean => {
    try {
      return win?.localStorage?.getItem(MASTER_COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  };
  applyMasterCollapsed(readMasterCollapsed(), false);

  let detailEvents: AbortController | null = null;
  let swapAbort: AbortController | null = null;
  let livePoller: { resetBaseline: () => void } | null = null;

  const stripReceiptParams = () => {
    if (!win?.history?.replaceState) return;
    try {
      const current = new URL(win.location.href);
      if (!current.searchParams.has("receipt") && !current.searchParams.has("batchReceipt")) return;
      current.searchParams.delete("receipt");
      current.searchParams.delete("batchReceipt");
      const clean = `${current.pathname}${current.search}${current.hash}`;
      win.history.replaceState(win.history.state, "", clean);
    } catch {
      // Ignore invalid URL environments.
    }
  };

  const syncDraftBadges = () => {
    const draftIds = listDraftItemIds(win, doc);
    for (const row of doc.querySelectorAll<HTMLElement>("[data-item-row]")) {
      const badge = row.querySelector<HTMLElement>("[data-draft-badge]");
      if (!badge) continue;
      const itemId = row.dataset.itemId ?? "";
      badge.hidden = !itemId || !draftIds.has(itemId);
    }
  };

  let pendingConfirmAction: (() => void) | null = null;
  let pendingConfirmCancel: (() => void) | null = null;
  const confirmDialogEl = doc.getElementById("confirm-dialog") as OpenableElement | null;
  const confirmMsgEl = confirmDialogEl?.querySelector<HTMLElement>("[data-confirm-message]");
  const confirmAcceptBtn =
    confirmDialogEl?.querySelector<HTMLButtonElement>("[data-confirm-accept]");
  confirmAcceptBtn?.addEventListener(
    "click",
    () => {
      const action = pendingConfirmAction;
      pendingConfirmAction = null;
      pendingConfirmCancel = null;
      if (confirmDialogEl?.api?.close) confirmDialogEl.api.close();
      else if (confirmDialogEl) confirmDialogEl.open = false;
      action?.();
    },
    { signal },
  );
  confirmDialogEl?.addEventListener(
    "openchange",
    (event) => {
      const open = Boolean((event as CustomEvent<{ value?: boolean }>).detail?.value);
      if (!open && pendingConfirmCancel) {
        const cancel = pendingConfirmCancel;
        pendingConfirmAction = null;
        pendingConfirmCancel = null;
        cancel();
      }
    },
    { signal },
  );

  const askConfirm = (message: string, onAccept: () => void, onCancel?: () => void) => {
    if (confirmDialogEl && confirmMsgEl && confirmAcceptBtn) {
      confirmMsgEl.textContent = message;
      pendingConfirmAction = onAccept;
      pendingConfirmCancel = onCancel ?? null;
      if (confirmDialogEl.api?.open) confirmDialogEl.api.open();
      else confirmDialogEl.open = true;
      return;
    }
    if (!win || win.confirm(message)) onAccept();
    else onCancel?.();
  };

  let masterListEvents: AbortController | null = null;
  let searchDebounceTimer: number | null = null;

  const clearSearchDebounce = () => {
    if (searchDebounceTimer !== null) {
      win?.clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
  };

  const buildFilterFormUrl = (form: HTMLFormElement, baseUrl: string): string => {
    const params = new URLSearchParams();
    for (const hidden of form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]')) {
      const val = hidden.value.trim();
      if (hidden.name && val) params.set(hidden.name, val);
    }
    const qInput = form.querySelector<HTMLInputElement>('input[name="q"]');
    const q = qInput?.value.trim() ?? "";
    if (q) params.set("q", q);
    for (const fieldName of ["severity", "applied", "assignee", "involvement"]) {
      const select = form.querySelector<HTMLElement>(`ui-select[name="${fieldName}"]`);
      const value =
        select && "value" in select
          ? String(select.value ?? "")
          : (select?.getAttribute("default-value") ?? "");
      if (value && value !== "__all__") params.set(fieldName, value);
    }
    const sortSelect = form.querySelector<HTMLElement>('ui-select[name="sort"]');
    const sortVal =
      sortSelect && "value" in sortSelect
        ? String(sortSelect.value ?? "")
        : (sortSelect?.getAttribute("default-value") ?? "");
    if (sortVal && sortVal !== "default") params.set("sort", sortVal);
    const qs = params.toString();
    return new URL(qs ? `/?${qs}` : "/", baseUrl).href;
  };

  const syncBatchControls = (root: ParentNode) => {
    const batchCountEl = root.querySelector<HTMLElement>("[data-batch-count]");
    const batchSubmitBtn = root.querySelector<HTMLButtonElement>("[data-batch-submit]");
    const batchAssignBtn = root.querySelector<HTMLButtonElement>("[data-batch-assign-submit]");
    const checkboxes = [...root.querySelectorAll<HTMLInputElement>("[data-batch-checkbox]")];
    const checkedBoxes = checkboxes.filter((cb) => cb.checked);
    const checked = checkedBoxes.length;
    const eligibleChecked = checkedBoxes.filter((cb) => cb.dataset.resolveEligible === "1").length;
    if (batchCountEl) batchCountEl.textContent = `已选 ${checked} 项`;
    if (batchAssignBtn) {
      batchAssignBtn.disabled = checked === 0;
      batchAssignBtn.closest("ui-button")?.toggleAttribute("disabled", checked === 0);
    }
    if (batchSubmitBtn) {
      batchSubmitBtn.disabled = eligibleChecked === 0;
      batchSubmitBtn.closest("ui-button")?.toggleAttribute("disabled", eligibleChecked === 0);
      batchSubmitBtn.textContent =
        eligibleChecked > 0 ? `批量标记已落地（${eligibleChecked}）` : "批量标记已落地";
    }
  };

  const wireBatchListCheckboxes = (root: ParentNode) => {
    masterListEvents?.abort();
    masterListEvents = new AbortController();
    const listSignal = masterListEvents.signal;
    const batchBar = root.querySelector<HTMLElement>("[data-batch-bar]");
    const checkboxes = [...root.querySelectorAll<HTMLInputElement>("[data-batch-checkbox]")];
    const isBatchOpen = Boolean(batchBar && !batchBar.hidden);
    const updateCount = () => syncBatchControls(root);
    for (const cb of checkboxes) {
      cb.hidden = !isBatchOpen;
      cb.addEventListener("click", (event) => event.stopPropagation(), { signal: listSignal });
      cb.addEventListener("change", updateCount, { signal: listSignal });
    }
    updateCount();
  };

  const wireMasterControls = (root: ParentNode, ctrlSignal: AbortSignal) => {
    ctrlSignal.addEventListener("abort", clearSearchDebounce, { once: true });

    for (const select of root.querySelectorAll<HTMLElement>("[data-autosubmit-select]")) {
      select.addEventListener(
        "valuechange",
        (event) => {
          const detail = (event as CustomEvent<ChangeDetail>).detail;
          if (detail?.source === "agent" || detail?.source === "programmatic") return;
          const form = select.closest("form");
          if (!form) return;
          // @ui-sdk/web dispatches `valuechange` before committing the new value to ElementInternals;
          // defer submission by one microtask so FormData includes the newly selected value.
          queueMicrotask(() => {
            if (!ctrlSignal.aborted && form.isConnected) form.requestSubmit();
          });
        },
        { signal: ctrlSignal },
      );
    }

    for (const group of root.querySelectorAll<HTMLElement>("[data-autosubmit-clear]")) {
      const input = group.querySelector("ui-input");
      const nativeInput = group.querySelector<HTMLInputElement>('input[name="q"]');
      const form = group.closest<HTMLFormElement>('form[action="/"]');
      if (!input) continue;

      let composing = false;
      let lastQuery = nativeInput?.value.trim() ?? "";

      const scheduleDebouncedSearch = () => {
        if (!form || !nativeInput || !win) return;
        clearSearchDebounce();
        searchDebounceTimer = win.setTimeout(() => {
          searchDebounceTimer = null;
          if (ctrlSignal.aborted || !form.isConnected || composing) return;
          const nextQuery = nativeInput.value.trim();
          if (nextQuery === lastQuery) return;
          lastQuery = nextQuery;
          form.dataset.debounceSubmit = "1";
          form.requestSubmit();
        }, 250);
      };

      if (nativeInput) {
        nativeInput.addEventListener(
          "compositionstart",
          () => {
            composing = true;
            clearSearchDebounce();
          },
          { signal: ctrlSignal },
        );
        nativeInput.addEventListener(
          "compositionend",
          () => {
            composing = false;
            scheduleDebouncedSearch();
          },
          { signal: ctrlSignal },
        );
      }

      input.addEventListener(
        "valuechange",
        (event) => {
          const detail = (event as CustomEvent<ChangeDetail>).detail;
          if (detail?.source === "agent" || detail?.source === "programmatic") return;
          if (detail?.reason === "clear-press") {
            clearSearchDebounce();
            lastQuery = "";
            if (form?.dataset.activeQuery !== "1") return;
            queueMicrotask(() => {
              if (!ctrlSignal.aborted && form.isConnected) form.requestSubmit();
            });
            return;
          }
          if (!composing) scheduleDebouncedSearch();
        },
        { signal: ctrlSignal },
      );
    }

    for (const form of root.querySelectorAll<HTMLFormElement>('form[action="/"]')) {
      form.addEventListener(
        "submit",
        (event) => {
          clearSearchDebounce();
          const fromDebounce = form.dataset.debounceSubmit === "1";
          delete form.dataset.debounceSubmit;
          if (win && canAjaxSwap()) {
            event.preventDefault();
            const targetUrl = buildFilterFormUrl(form, win.location.href);
            void swapFromUrl(targetUrl, {
              push: !fromDebounce,
              updateMaster: true,
              preserveControls: true,
              preserveDetailIfSame: true,
            });
            return;
          }
          for (const fieldName of ["severity", "applied", "assignee", "involvement"]) {
            const select = form.querySelector<HTMLElement>(`ui-select[name="${fieldName}"]`);
            const value = select && "value" in select ? String(select.value ?? "") : "";
            if (value === "__all__") {
              select?.removeAttribute("name");
            }
          }
          const sortSelect = form.querySelector<HTMLElement>('ui-select[name="sort"]');
          const sortVal = sortSelect && "value" in sortSelect ? String(sortSelect.value ?? "") : "";
          if (sortVal === "default") {
            sortSelect?.removeAttribute("name");
          }
        },
        { signal: ctrlSignal },
      );
    }

    // Batch actions (assign + resolve) in master queue.
    const checkboxes = () => [...root.querySelectorAll<HTMLInputElement>("[data-batch-checkbox]")];
    const updateBatchCount = () => syncBatchControls(root);
    const setBatchMode = (open: boolean) => {
      const currentBar = root.querySelector<HTMLElement>("[data-batch-bar]");
      if (currentBar) currentBar.hidden = !open;
      for (const cb of checkboxes()) {
        cb.hidden = !open;
        if (!open) cb.checked = false;
      }
      for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-batch-toggle]")) {
        btn.setAttribute("aria-expanded", open ? "true" : "false");
      }
      updateBatchCount();
    };
    root.addEventListener(
      "click",
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest("[data-batch-toggle]")) {
          const currentBar = root.querySelector<HTMLElement>("[data-batch-bar]");
          const nextOpen = Boolean(currentBar?.hidden);
          setBatchMode(nextOpen);
          return;
        }
        if (target.closest("[data-batch-select-all]")) {
          for (const cb of checkboxes()) cb.checked = true;
          updateBatchCount();
          return;
        }
        if (target.closest("[data-batch-clear]")) {
          for (const cb of checkboxes()) cb.checked = false;
          updateBatchCount();
        }
      },
      { signal: ctrlSignal },
    );
    wireBatchListCheckboxes(root);
    for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-dismiss-alert]")) {
      btn.addEventListener("click", () => btn.closest(".alert")?.remove(), { signal: ctrlSignal });
    }

    syncDraftBadges();
  };

  // Delegated group rail quick filter (when > 8 groups) survives Ajax #group-rail swaps.
  doc.addEventListener(
    "input",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || !target.hasAttribute("data-group-filter")) {
        return;
      }
      const needle = target.value.trim().toLowerCase();
      for (const link of doc.querySelectorAll<HTMLElement>("[data-group-link]")) {
        const label = link.dataset.groupLabel ?? "";
        link.hidden = Boolean(needle && label !== "全部" && !label.includes(needle));
      }
    },
    { signal },
  );

  doc.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (
        form instanceof HTMLFormElement &&
        new URL(form.action, win?.location.href ?? "http://localhost").pathname === "/logout"
      ) {
        clearAllDrafts(win);
      }
    },
    { signal },
  );

  let masterEvents: AbortController | null = null;
  const rebindMaster = () => {
    masterEvents?.abort();
    masterEvents = new AbortController();
    const queue = doc.getElementById("master-queue");
    if (queue) wireMasterControls(queue, masterEvents.signal);
    else wireMasterControls(doc, masterEvents.signal);
  };

  const showInlineAjaxError = (message: string) => {
    const stage = doc.getElementById("detail-stage");
    if (!stage) return;
    stage.classList.remove("is-loading");
    stage.querySelector("[data-ajax-error]")?.remove();
    const banner = doc.createElement("div");
    banner.setAttribute("role", "alert");
    banner.dataset.ajaxError = "1";
    banner.className = "alert alert--danger";
    banner.textContent = message;
    stage.prepend(banner);
    banner.scrollIntoView?.({ block: "nearest" });
  };

  const syncMasterRowFromNextDoc = (nextDoc: Document, itemId: string | undefined) => {
    if (!itemId) return;
    const rows = doc.querySelectorAll<HTMLElement>("#master-queue [data-item-row]");
    const nextRows = nextDoc.querySelectorAll<HTMLElement>("#master-queue [data-item-row]");
    const currentRow = [...rows].find((el) => el.dataset.itemId === itemId);
    const nextRow = [...nextRows].find((el) => el.dataset.itemId === itemId);
    if (currentRow && nextRow) {
      const wasChecked = Boolean(
        currentRow.querySelector<HTMLInputElement>("[data-batch-checkbox]")?.checked,
      );
      currentRow.innerHTML = nextRow.innerHTML;
      const nextCheckbox = currentRow.querySelector<HTMLInputElement>("[data-batch-checkbox]");
      if (nextCheckbox && wasChecked) nextCheckbox.checked = true;
      const queue = doc.getElementById("master-queue");
      if (queue) wireBatchListCheckboxes(queue);
    }
  };

  const syncMasterQueuePreservingControls = (currentQueue: HTMLElement, nextQueue: HTMLElement) => {
    const currentTabs = currentQueue.querySelector<HTMLElement>(".status-tabs");
    const nextTabs = nextQueue.querySelector<HTMLElement>(".status-tabs");
    if (currentTabs && nextTabs) currentTabs.innerHTML = nextTabs.innerHTML;

    const currentForm = currentQueue.querySelector<HTMLFormElement>("form.filter-bar");
    const nextForm = nextQueue.querySelector<HTMLFormElement>("form.filter-bar");
    if (currentForm && nextForm) {
      currentForm.dataset.activeQuery = nextForm.dataset.activeQuery ?? "0";
      for (const fieldName of ["severity", "applied", "assignee", "involvement", "sort"]) {
        const curSelect = currentForm.querySelector<HTMLElement>(`ui-select[name="${fieldName}"]`);
        const nxtSelect = nextForm.querySelector<HTMLElement>(`ui-select[name="${fieldName}"]`);
        if (!curSelect || !nxtSelect) continue;
        const curField = curSelect.closest<HTMLElement>(".filter-bar__control");
        const nxtField = nxtSelect.closest<HTMLElement>(".filter-bar__control");
        if (curField && nxtField) {
          if (nxtField.hasAttribute("data-filter-active")) {
            curField.setAttribute("data-filter-active", "true");
          } else {
            curField.removeAttribute("data-filter-active");
          }
        }
        for (const nxtItem of nxtSelect.querySelectorAll<HTMLElement>("ui-select-item")) {
          const val = nxtItem.getAttribute("value");
          if (val === null) continue;
          const curItem = [...curSelect.querySelectorAll<HTMLElement>("ui-select-item")].find(
            (el) => el.getAttribute("value") === val,
          );
          if (!curItem) continue;
          const nxtText = [...nxtItem.childNodes]
            .filter((node) => node.nodeType === 3)
            .map((node) => node.textContent ?? "")
            .join("");
          const curTextNode = [...curItem.childNodes].find((node) => node.nodeType === 3);
          if (curTextNode && nxtText) curTextNode.textContent = nxtText;
        }
      }
      const curFilterBtn = currentForm.querySelector<HTMLButtonElement>("[data-filter-trigger]");
      const nxtFilterBtn = nextForm.querySelector<HTMLButtonElement>("[data-filter-trigger]");
      if (curFilterBtn && nxtFilterBtn) {
        if (nxtFilterBtn.hasAttribute("data-filter-active")) {
          curFilterBtn.setAttribute("data-filter-active", "true");
        } else {
          curFilterBtn.removeAttribute("data-filter-active");
        }
        curFilterBtn.title = nxtFilterBtn.title;
        curFilterBtn.setAttribute("aria-label", nxtFilterBtn.getAttribute("aria-label") ?? "");
        const curCount = curFilterBtn.querySelector<HTMLElement>("[data-filter-count]");
        const nxtCount = nxtFilterBtn.querySelector<HTMLElement>("[data-filter-count]");
        if (curCount && nxtCount) {
          curCount.textContent = nxtCount.textContent;
          curCount.hidden = nxtCount.hidden;
        }
      }
      const curFilterReset = currentForm.querySelector<HTMLAnchorElement>("[data-filter-reset]");
      const nxtFilterReset = nextForm.querySelector<HTMLAnchorElement>("[data-filter-reset]");
      if (curFilterReset && nxtFilterReset) {
        curFilterReset.href = nxtFilterReset.href;
        curFilterReset.hidden = nxtFilterReset.hidden;
      }
      const curSortBtn = currentForm.querySelector<HTMLButtonElement>("[data-sort-trigger]");
      const nxtSortBtn = nextForm.querySelector<HTMLButtonElement>("[data-sort-trigger]");
      if (curSortBtn && nxtSortBtn) {
        curSortBtn.title = nxtSortBtn.title;
        curSortBtn.setAttribute("aria-label", nxtSortBtn.getAttribute("aria-label") ?? "");
      }
    }

    const currentActiveBar = currentQueue.querySelector<HTMLElement>(".master-active-bar");
    const nextActiveBar = nextQueue.querySelector<HTMLElement>(".master-active-bar");
    if (nextActiveBar) {
      if (currentActiveBar) {
        currentActiveBar.innerHTML = nextActiveBar.innerHTML;
      } else {
        const cloned = doc.importNode(nextActiveBar, true);
        currentForm?.insertAdjacentElement("afterend", cloned);
      }
    } else {
      currentActiveBar?.remove();
    }

    const currentBatchBar = currentQueue.querySelector<HTMLElement>("[data-batch-bar]");
    const nextBatchBar = nextQueue.querySelector<HTMLElement>("[data-batch-bar]");
    const wasBatchOpen = Boolean(currentBatchBar && !currentBatchBar.hidden);
    if (nextBatchBar) {
      if (currentBatchBar) {
        currentBatchBar.innerHTML = nextBatchBar.innerHTML;
        currentBatchBar.hidden = !wasBatchOpen;
      } else {
        const clonedBar = doc.importNode(nextBatchBar, true);
        clonedBar.hidden = !wasBatchOpen;
        currentQueue.querySelector(".master-list")?.insertAdjacentElement("beforebegin", clonedBar);
      }
    } else {
      currentBatchBar?.remove();
    }

    const currentList = currentQueue.querySelector<HTMLElement>(".master-list");
    const nextList = nextQueue.querySelector<HTMLElement>(".master-list");
    if (currentList && nextList) {
      currentList.innerHTML = nextList.innerHTML;
      currentList.scrollTop = 0;
      currentList.classList.remove("is-loading");
    }

    const currentFoot = currentQueue.querySelector<HTMLElement>(".master-foot");
    const nextFoot = nextQueue.querySelector<HTMLElement>(".master-foot");
    if (nextFoot) {
      if (currentFoot) {
        currentFoot.innerHTML = nextFoot.innerHTML;
      } else {
        currentQueue.appendChild(doc.importNode(nextFoot, true));
      }
    } else {
      currentFoot?.remove();
    }

    const isBatchOpenNow = Boolean(
      currentQueue.querySelector<HTMLElement>("[data-batch-bar]") &&
      !currentQueue.querySelector<HTMLElement>("[data-batch-bar]")?.hidden,
    );
    for (const btn of currentQueue.querySelectorAll<HTMLButtonElement>("[data-batch-toggle]")) {
      btn.setAttribute("aria-expanded", isBatchOpenNow ? "true" : "false");
    }

    wireBatchListCheckboxes(currentQueue);
  };

  const applyParsedResponse = (
    nextDoc: Document,
    targetUrl: string,
    opts: {
      updateMaster: boolean;
      push: boolean;
      allowNavigateFallback?: boolean;
      preserveControls?: boolean;
      preserveDetailIfSame?: boolean;
    },
  ) => {
    const currentStage = doc.getElementById("detail-stage");
    const nextStage = nextDoc.getElementById("detail-stage");
    if (!currentStage || !nextStage) {
      if (opts.allowNavigateFallback === false) {
        const nextMain = nextDoc.querySelector("main.app-stage, main.app-main");
        const currentMain = doc.querySelector("main.app-stage, main.app-main");
        if (currentMain && nextMain) {
          currentMain.innerHTML = nextMain.innerHTML;
          if (nextDoc.title) doc.title = nextDoc.title;
        } else {
          showInlineAjaxError("请求失败，请刷新页面后重试（草稿已保留）");
        }
        currentStage?.classList.remove("is-loading");
        return;
      }
      if (win) win.location.href = targetUrl;
      return;
    }

    if (opts.updateMaster) {
      const currentQueue = doc.getElementById("master-queue");
      const nextQueue = nextDoc.getElementById("master-queue");
      if (currentQueue && nextQueue) {
        if (opts.preserveControls) {
          syncMasterQueuePreservingControls(currentQueue, nextQueue);
        } else {
          const prevScroll =
            currentQueue.querySelector<HTMLElement>(".master-list")?.scrollTop ?? 0;
          currentQueue.innerHTML = nextQueue.innerHTML;
          const nextList = currentQueue.querySelector<HTMLElement>(".master-list");
          if (nextList) nextList.scrollTop = opts.preserveDetailIfSame ? 0 : prevScroll;
          rebindMaster();
        }
      }
      const currentGroupRail = doc.getElementById("group-rail");
      const nextGroupRail = nextDoc.getElementById("group-rail");
      if (currentGroupRail && nextGroupRail) {
        const prevScrollLeft = currentGroupRail.scrollLeft;
        const prevScrollTop = currentGroupRail.scrollTop;
        const prevGroupFilter =
          currentGroupRail.querySelector<HTMLInputElement>("[data-group-filter]")?.value ?? "";
        currentGroupRail.innerHTML = nextGroupRail.innerHTML;
        currentGroupRail.scrollLeft = prevScrollLeft;
        currentGroupRail.scrollTop = prevScrollTop;
        if (prevGroupFilter) {
          const restoredInput =
            currentGroupRail.querySelector<HTMLInputElement>("[data-group-filter]");
          if (restoredInput) {
            restoredInput.value = prevGroupFilter;
            const needle = prevGroupFilter.trim().toLowerCase();
            for (const link of currentGroupRail.querySelectorAll<HTMLElement>(
              "[data-group-link]",
            )) {
              const label = link.dataset.groupLabel ?? "";
              link.hidden = Boolean(needle && label !== "全部" && !label.includes(needle));
            }
          }
        }
      }
    }

    const currentActiveId =
      currentStage.querySelector<HTMLElement>("[data-item-id]")?.dataset.itemId;
    const nextActiveId = nextStage.querySelector<HTMLElement>("[data-item-id]")?.dataset.itemId;
    const keepDetail = Boolean(
      opts.preserveDetailIfSame && currentActiveId && currentActiveId === nextActiveId,
    );

    const commitStageSwap = () => {
      if (signal.aborted) return;
      if (keepDetail) {
        const currentPager = currentStage.querySelector<HTMLElement>(".pager");
        const nextPager = nextStage.querySelector<HTMLElement>(".pager");
        if (currentPager && nextPager) {
          currentPager.innerHTML = nextPager.innerHTML;
        }
        currentStage.classList.remove("is-loading");
      } else {
        currentStage.innerHTML = nextStage.innerHTML;
        currentStage.classList.remove("is-loading");
      }

      const nextPageKind = nextDoc.body?.dataset.page;
      if (nextPageKind && doc.body) {
        doc.body.dataset.page = nextPageKind;
      }

      if (nextDoc.title) doc.title = nextDoc.title;

      const activeItemId =
        currentStage.querySelector<HTMLElement>("[data-item-id]")?.dataset.itemId;
      if (!opts.updateMaster) {
        syncMasterRowFromNextDoc(nextDoc, activeItemId);
      }
      syncSelectedRow(doc, activeItemId, true);

      if (win?.history) {
        if (opts.push) win.history.pushState({ url: targetUrl }, "", targetUrl);
        else win.history.replaceState({ url: targetUrl }, "", targetUrl);
        stripReceiptParams();
      }

      if (!keepDetail) {
        rebindDetail();
      }
      syncDraftBadges();

      if (!keepDetail) {
        const parsedUrl = win ? new URL(targetUrl, win.location.href) : null;
        if (parsedUrl?.hash) {
          openCollapsibleForHash(doc, parsedUrl.hash);
          const hashId = safeDecodeHash(parsedUrl.hash);
          const hashTarget = hashId ? doc.getElementById(hashId) : null;
          hashTarget?.scrollIntoView({ block: "nearest" });
        } else {
          for (const scroller of currentStage.querySelectorAll<HTMLElement>(
            ".detail-body, .detail-scroll",
          )) {
            scroller.scrollTop = 0;
          }
          if (win && win.scrollY > 0 && typeof win.scrollTo === "function") {
            try {
              win.scrollTo(0, 0);
            } catch {
              // Ignore non-browser environments (e.g. jsdom).
            }
          }
        }
        const heading = currentStage.querySelector<HTMLElement>(".item-head h1");
        if (heading && opts.push && !opts.preserveControls) {
          heading.setAttribute("tabindex", "-1");
          heading.focus({ preventScroll: true });
        }
      }
      if (activeItemId) {
        announce(`已切换至条目 ${activeItemId}`);
      }
    };

    const reducedMotion = win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
    const docWithVT = doc as Document & {
      startViewTransition?: (cb: () => void) => unknown;
    };
    if (!keepDetail && !reducedMotion && typeof docWithVT.startViewTransition === "function") {
      docWithVT.startViewTransition(commitStageSwap);
    } else {
      commitStageSwap();
    }
  };

  const canAjaxSwap = () =>
    Boolean(
      win &&
      typeof win.fetch === "function" &&
      typeof win.DOMParser === "function" &&
      doc.getElementById("detail-stage") &&
      doc.getElementById("master-queue"),
    );

  const swapFromUrl = async (
    url: string,
    opts: {
      push: boolean;
      optimisticId?: string;
      updateMaster?: boolean;
      preserveControls?: boolean;
      preserveDetailIfSame?: boolean;
    },
  ) => {
    imageViewer.close();
    refPreview.close();
    itemPreview.close();
    if (!win || !canAjaxSwap()) {
      if (win) win.location.href = url;
      return;
    }
    swapAbort?.abort();
    const controller = new AbortController();
    swapAbort = controller;

    const stage = doc.getElementById("detail-stage");
    const masterList = doc.querySelector<HTMLElement>("#master-queue .master-list");
    if (opts.updateMaster) {
      masterList?.classList.add("is-loading");
    } else {
      stage?.classList.add("is-loading");
    }
    if (opts.optimisticId) syncSelectedRow(doc, opts.optimisticId);

    try {
      const response = await win.fetch(url, {
        credentials: "same-origin",
        headers: { Accept: "text/html" },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const finalUrl = response.url || url;
      if (new URL(finalUrl, win.location.href).pathname === "/login" || response.status >= 500) {
        win.location.href = finalUrl;
        return;
      }
      const htmlText = await response.text();
      if (controller.signal.aborted) return;
      const nextDoc = new win.DOMParser().parseFromString(htmlText, "text/html");
      applyParsedResponse(nextDoc, finalUrl, {
        updateMaster: Boolean(opts.updateMaster),
        push: opts.push,
        preserveControls: opts.preserveControls,
        preserveDetailIfSame: opts.preserveDetailIfSame,
      });
    } catch {
      if (controller.signal.aborted) return;
      stage?.classList.remove("is-loading");
      masterList?.classList.remove("is-loading");
      win.location.href = url;
    }
  };

  const submitDetailFormAjax = async (form: HTMLFormElement, submitter: HTMLElement | null) => {
    if (!win || !canAjaxSwap()) return;
    swapAbort?.abort();
    const controller = new AbortController();
    swapAbort = controller;
    const stage = doc.getElementById("detail-stage");
    stage?.classList.add("is-loading");

    const formData = new win.FormData(form);
    if (submitter instanceof HTMLButtonElement && submitter.name && !formData.has(submitter.name)) {
      formData.append(submitter.name, submitter.value);
    }
    const body = new URLSearchParams();
    for (const [k, v] of formData.entries()) {
      if (typeof v === "string") body.append(k, v);
    }

    try {
      const response = await win.fetch(form.action, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
        },
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const finalUrl = response.url || win.location.href;
      if (new URL(finalUrl, win.location.href).pathname === "/login") {
        win.location.href = finalUrl;
        return;
      }
      const htmlText = await response.text();
      if (controller.signal.aborted) return;
      if (response.status >= 500 || response.status === 403) {
        delete form.dataset.submitting;
        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("text/html")) {
          const errDoc = new win.DOMParser().parseFromString(htmlText, "text/html");
          applyParsedResponse(errDoc, win.location.href, {
            updateMaster: false,
            push: false,
            allowNavigateFallback: false,
          });
        } else {
          showInlineAjaxError(
            response.status === 403
              ? "请求被拒绝（权限不足或校验失效），请刷新页面后重试（草稿已保留）"
              : "服务暂时不可用，请稍后重试（草稿已保留）",
          );
        }
        return;
      }
      if (response.ok) {
        for (const field of form.querySelectorAll<HTMLTextAreaElement>(
          "textarea[data-draft-key]",
        )) {
          if (field.dataset.draftKey) {
            writeDraft(win, scopedDraftKey(doc, field.dataset.draftKey), "");
          }
        }
      }
      const nextDoc = new win.DOMParser().parseFromString(htmlText, "text/html");
      applyParsedResponse(nextDoc, finalUrl, {
        updateMaster: response.ok || response.status === 409,
        push: response.ok && finalUrl !== win.location.href,
        allowNavigateFallback: false,
      });
      if (response.ok) {
        livePoller?.resetBaseline();
        itemPreview.invalidate();
        commandPalette.invalidate();
        autocomplete.invalidate();
      }
    } catch {
      if (controller.signal.aborted) return;
      delete form.dataset.submitting;
      showInlineAjaxError("网络连接失败，请检查网络后重试（草稿已保留）");
    }
  };

  const enhanceRichContent = (root: ParentNode, scopeSignal: AbortSignal) => {
    for (const block of root.querySelectorAll<HTMLElement>("[data-code-block]")) {
      if (block.querySelector("[data-copy-code]")) continue;
      const codeEl = block.querySelector("pre code");
      if (!codeEl) continue;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "code-block__copy";
      btn.setAttribute("data-copy-code", "");
      btn.setAttribute("aria-label", "复制代码块");
      btn.textContent = "复制";
      btn.addEventListener(
        "click",
        async () => {
          const text = codeEl.textContent ?? "";
          try {
            if (!win?.navigator?.clipboard?.writeText) throw new Error("clipboard unavailable");
            await win.navigator.clipboard.writeText(text);
            btn.textContent = "已复制";
            btn.dataset.copied = "true";
            toast.success("已复制代码");
            announce("已复制代码到剪贴板");
            win.setTimeout(() => {
              if (!scopeSignal.aborted) {
                btn.textContent = "复制";
                delete btn.dataset.copied;
              }
            }, 1500);
          } catch {
            toast.error("无法访问剪贴板，请手动复制");
          }
        },
        { signal: scopeSignal },
      );
      block.appendChild(btn);
    }

    for (const scroller of root.querySelectorAll<HTMLElement>(".doc-table-scroll")) {
      const syncTableShadows = () => {
        const hasOverflow = scroller.scrollWidth > scroller.clientWidth + 1;
        if (!hasOverflow) {
          delete scroller.dataset.scrollLeft;
          delete scroller.dataset.scrollRight;
          return;
        }
        if (scroller.scrollLeft > 1) scroller.dataset.scrollLeft = "1";
        else delete scroller.dataset.scrollLeft;
        if (scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1) {
          scroller.dataset.scrollRight = "1";
        } else {
          delete scroller.dataset.scrollRight;
        }
      };
      syncTableShadows();
      scroller.addEventListener("scroll", syncTableShadows, { signal: scopeSignal, passive: true });
      if (win && typeof win.ResizeObserver === "function") {
        const ro = new win.ResizeObserver(syncTableShadows);
        ro.observe(scroller);
        scopeSignal.addEventListener("abort", () => ro.disconnect(), { once: true });
      }
    }
  };

  const wireDetailScope = (scope: ParentNode, scopeSignal: AbortSignal) => {
    enhanceRichContent(scope, scopeSignal);
    adaptModEnter(scope, win);
    refPreview.enhance(scope);
    itemPreview.enhance(scope);

    // Sync master-queue collapse button state after Ajax detail swaps.
    const isCollapsed = Boolean(
      doc.querySelector<HTMLElement>(".triage-shell.is-master-collapsed"),
    );
    for (const btn of scope.querySelectorAll<HTMLButtonElement>("[data-toggle-master]")) {
      btn.setAttribute("aria-pressed", isCollapsed ? "true" : "false");
      btn.setAttribute("aria-label", isCollapsed ? "展开左侧队列" : "收起左侧队列");
      btn.addEventListener(
        "click",
        () => {
          const nextCollapsed = !doc.querySelector<HTMLElement>(
            ".triage-shell.is-master-collapsed",
          );
          applyMasterCollapsed(nextCollapsed, true);
          announce(nextCollapsed ? "已收起左侧队列" : "已展开左侧队列");
        },
        { signal: scopeSignal },
      );
    }

    // One-click "采纳" suggestion option into #clarify-body with inline undo.
    for (const adoptBtn of scope.querySelectorAll<HTMLButtonElement>("[data-adopt-suggestion]")) {
      adoptBtn.addEventListener(
        "click",
        () => {
          const suggestion = adoptBtn.dataset.adoptSuggestion?.trim() ?? "";
          const textarea = doc.getElementById("clarify-body");
          if (!suggestion || !(textarea instanceof HTMLTextAreaElement)) return;
          const collapsible = textarea.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          const previousValue = textarea.value;
          const trimmed = textarea.value.trim();
          textarea.value = trimmed ? `${textarea.value.trimEnd()}\n\n${suggestion}` : suggestion;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          textarea.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
          textarea.focus();
          const statusEl = doc.querySelector<HTMLElement>("[data-prefill-status]");
          const undoAdopt = () => {
            textarea.value = previousValue;
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            if (statusEl) statusEl.hidden = true;
            textarea.focus();
          };
          if (statusEl) {
            statusEl.textContent = "已采纳建议 · ";
            const undoBtn = doc.createElement("button");
            undoBtn.type = "button";
            undoBtn.className = "field-action";
            undoBtn.textContent = "撤销";
            undoBtn.addEventListener("click", undoAdopt, { signal: scopeSignal });
            statusEl.append(undoBtn);
            statusEl.hidden = false;
          }
          toast.info("已填入建议内容", {
            action: { label: "撤销", onAction: undoAdopt },
          });
          announce("已将建议填入澄清输入框");
        },
        { signal: scopeSignal },
      );
    }

    for (const textarea of scope.querySelectorAll<HTMLElement>("ui-textarea[data-submit-button]")) {
      textarea.addEventListener(
        "submit",
        (event) => {
          const targetId = textarea.dataset.submitButton;
          const submitter = targetId ? doc.getElementById(targetId) : null;
          const form = textarea.closest("form");
          if (!form || !(submitter instanceof HTMLButtonElement)) return;
          event.preventDefault();
          form.requestSubmit(submitter);
        },
        { signal: scopeSignal },
      );
    }

    // Live character counters for textareas with maxlength.
    for (const counter of scope.querySelectorAll<HTMLElement>("[data-char-count-for]")) {
      const targetId = counter.dataset.charCountFor;
      const field = targetId ? doc.getElementById(targetId) : null;
      if (!(field instanceof HTMLTextAreaElement)) continue;
      wireCharCounter(field, counter, scopeSignal);
    }

    // Local draft persistence via sessionStorage (scoped by signed-in user ID), including replyTo.
    for (const field of scope.querySelectorAll<HTMLTextAreaElement>("textarea[data-draft-key]")) {
      const rawKey = field.dataset.draftKey;
      if (!rawKey) continue;
      const key = scopedDraftKey(doc, rawKey);
      const statusEl = field.id
        ? doc.querySelector<HTMLElement>(`[data-draft-status-for="${field.id}"]`)
        : null;
      const parentForm = field.closest<HTMLFormElement>("form");
      if (!field.value && field.dataset.serverValue !== "1") {
        const saved = readDraft(win, key);
        if (saved) {
          field.value = saved;
          field.dispatchEvent(new Event("input", { bubbles: true }));
          const savedReply = readDraftReply(win, key);
          if (savedReply && parentForm) {
            const replyInput = parentForm.querySelector<HTMLInputElement>("[data-reply-input]");
            const replyBanner = parentForm.querySelector<HTMLElement>("[data-reply-banner]");
            const replyBannerText = parentForm.querySelector<HTMLElement>(
              "[data-reply-banner-text]",
            );
            if (replyInput && !replyInput.value) {
              replyInput.value = savedReply.id;
              if (replyBannerText) {
                replyBannerText.textContent = `正在回复 ${savedReply.label}${savedReply.snippet ? `：${savedReply.snippet}` : ""}`;
              }
              if (replyBanner) replyBanner.hidden = false;
            }
          }
          if (statusEl) {
            statusEl.textContent = "已恢复本地草稿 · ";
            const clearBtn = doc.createElement("button");
            clearBtn.type = "button";
            clearBtn.className = "field-action";
            clearBtn.textContent = "清除";
            clearBtn.addEventListener(
              "click",
              () => {
                field.value = "";
                writeDraft(win, key, "");
                field.dispatchEvent(new Event("input", { bubbles: true }));
                syncDraftBadges();
                statusEl.hidden = true;
                field.focus();
              },
              { signal: scopeSignal },
            );
            statusEl.append(clearBtn);
            statusEl.hidden = false;
          }
        }
      }
      field.addEventListener(
        "input",
        () => {
          writeDraft(win, key, field.value);
          syncDraftBadges();
        },
        { signal: scopeSignal },
      );
    }

    // Markdown editor Edit/Preview tabs (server-rendered preview via POST /items/:id/preview) + insert ref.
    for (const toolbar of scope.querySelectorAll<HTMLElement>("[data-editor-toolbar]")) {
      const targetId = toolbar.dataset.editorTarget;
      const previewUrl = toolbar.dataset.previewUrl;
      const textarea = targetId ? doc.getElementById(targetId) : null;
      const previewPane = targetId
        ? scope.querySelector<HTMLElement>(`[data-preview-pane="${CSS.escape(targetId)}"]`)
        : null;
      if (!(textarea instanceof HTMLTextAreaElement) || !previewPane) continue;
      const textareaHost = textarea.closest<HTMLElement>("ui-textarea") ?? textarea;
      const editTab = toolbar.querySelector<HTMLButtonElement>('[data-editor-tab="edit"]');
      const previewTab = toolbar.querySelector<HTMLButtonElement>('[data-editor-tab="preview"]');

      const setMode = async (mode: "edit" | "preview") => {
        editTab?.setAttribute("aria-selected", mode === "edit" ? "true" : "false");
        previewTab?.setAttribute("aria-selected", mode === "preview" ? "true" : "false");
        if (mode === "edit") {
          textareaHost.hidden = false;
          previewPane.hidden = true;
          textarea.focus();
          return;
        }
        textareaHost.hidden = true;
        previewPane.hidden = false;
        if (!textarea.value.trim()) {
          previewPane.innerHTML = `<p class="muted">暂无内容可预览</p>`;
          return;
        }
        if (!win?.fetch || !previewUrl) return;
        previewPane.innerHTML = `<p class="muted">正在生成预览…</p>`;
        try {
          const res = await win.fetch(previewUrl, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ body: textarea.value }),
            signal: scopeSignal,
          });
          if (!res.ok) {
            previewPane.innerHTML = `<p class="muted">预览加载失败（HTTP ${res.status}）</p>`;
            return;
          }
          const data = (await res.json()) as { html?: string; warnings?: string[] };
          const warningBlock =
            data.warnings && data.warnings.length > 0
              ? `<div class="alert alert--accent editor-preview__warnings" role="status"><p class="alert__title">引用检查提示</p><ul>${data.warnings.map((w) => `<li>${w.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</li>`).join("")}</ul></div>`
              : "";
          previewPane.innerHTML = `${warningBlock}${data.html || '<p class="muted">暂无内容可预览</p>'}`;
          refPreview.enhance(previewPane);
        } catch {
          if (!scopeSignal.aborted) {
            previewPane.innerHTML = `<p class="muted">预览请求失败，请检查网络连接</p>`;
          }
        }
      };

      editTab?.addEventListener("click", () => void setMode("edit"), { signal: scopeSignal });
      previewTab?.addEventListener("click", () => void setMode("preview"), { signal: scopeSignal });

      const insertRefSnippet = (snippet: string) => {
        if (!snippet) return;
        if (textareaHost.hidden) void setMode("edit");
        const startPos = textarea.selectionStart ?? textarea.value.length;
        const endPos = textarea.selectionEnd ?? textarea.value.length;
        const before = textarea.value.slice(0, startPos);
        const after = textarea.value.slice(endPos);
        const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
        const inserted = `${needsLeadingSpace ? " " : ""}${snippet}`;
        textarea.value = `${before}${inserted}${after}`;
        const nextCursor = startPos + inserted.length;
        textarea.setSelectionRange?.(nextCursor, nextCursor);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.focus();
        // ui-menu restores focus to its trigger on close; refocus textarea on next microtask.
        queueMicrotask(() => {
          if (scopeSignal.aborted || !textarea.isConnected) return;
          textarea.focus();
          textarea.setSelectionRange?.(nextCursor, nextCursor);
        });
      };

      const insertMenu = toolbar.querySelector<HTMLElement>("[data-insert-ref-menu]");
      insertMenu?.addEventListener(
        "action",
        (event) => {
          const snippet = String((event as CustomEvent<ChangeDetail>).detail?.value ?? "");
          insertRefSnippet(snippet);
        },
        { signal: scopeSignal },
      );

      const insertBtn = toolbar.querySelector<HTMLButtonElement>("[data-insert-ref]");
      insertBtn?.addEventListener(
        "click",
        () => {
          insertRefSnippet(insertBtn.dataset.insertRef ?? "");
        },
        { signal: scopeSignal },
      );
    }

    for (const assignRadio of scope.querySelectorAll<HTMLElement>("[data-assign-radio]")) {
      assignRadio.addEventListener(
        "valuechange",
        (event) => {
          const detail = (event as CustomEvent<ChangeDetail>).detail;
          if (detail?.source === "programmatic") return;
          const form = assignRadio.closest<HTMLFormElement>("form[data-assign-form]");
          const input = form?.querySelector<HTMLInputElement>("[data-assign-input]");
          if (!form || !input) return;
          const nextValue = typeof detail?.value === "string" ? detail.value : "";
          if (input.value === nextValue) return;
          input.value = nextValue;
          queueMicrotask(() => {
            if (!scopeSignal.aborted && form.isConnected) form.requestSubmit();
          });
        },
        { signal: scopeSignal },
      );
    }

    // Client-side in-place "载入上一版正文" with inline undo (falls back to ?prefill=1 without JS).
    for (const trigger of scope.querySelectorAll<HTMLAnchorElement>("[data-prefill-trigger]")) {
      trigger.addEventListener(
        "click",
        (event) => {
          const template = doc.getElementById("clarify-prefill-source");
          const textarea = doc.getElementById("clarify-body");
          if (
            !(template instanceof HTMLTemplateElement) ||
            !(textarea instanceof HTMLTextAreaElement)
          ) {
            return;
          }
          const sourceText = template.content.textContent ?? "";
          if (!sourceText) return;
          event.preventDefault();
          const collapsible = textarea.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          const previousValue = textarea.value;
          textarea.value = sourceText;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          textarea.focus();
          const statusEl = doc.querySelector<HTMLElement>("[data-prefill-status]");
          if (statusEl) {
            statusEl.textContent = "已载入上一版正文 · ";
            const undoBtn = doc.createElement("button");
            undoBtn.type = "button";
            undoBtn.className = "field-action";
            undoBtn.textContent = "撤销";
            undoBtn.addEventListener(
              "click",
              () => {
                textarea.value = previousValue;
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
                statusEl.hidden = true;
                textarea.focus();
              },
              { signal: scopeSignal },
            );
            statusEl.append(undoBtn);
            statusEl.hidden = false;
          }
        },
        { signal: scopeSignal },
      );
    }

    const attachFormSubmit = (form: HTMLFormElement) => {
      form.addEventListener(
        "submit",
        (event) => {
          if (form.dataset.submitting === "1") {
            event.preventDefault();
            return;
          }
          const submitEvent = event as SubmitEvent;
          const submitter = submitEvent.submitter ?? null;
          const confirmMsg =
            form.dataset.confirm ||
            (submitter instanceof HTMLElement ? submitter.dataset.confirm : undefined);
          if (confirmMsg && form.dataset.confirmed !== "1") {
            event.preventDefault();
            askConfirm(confirmMsg, () => {
              form.dataset.confirmed = "1";
              form.requestSubmit(submitter instanceof HTMLElement ? submitter : undefined);
            });
            return;
          }
          delete form.dataset.confirmed;
          form.dataset.submitting = "1";
          if (form.hasAttribute("data-ajax-detail") && canAjaxSwap()) {
            event.preventDefault();
            const submitEvent = event as SubmitEvent;
            void submitDetailFormAjax(form, submitEvent.submitter ?? null);
            return;
          }
        },
        { signal: scopeSignal },
      );
    };

    // Form submit: Ajax swap for detail forms in Master-Detail mode, plus double-submit guard.
    for (const form of scope.querySelectorAll<HTMLFormElement>("form")) {
      attachFormSubmit(form);
    }

    // Inline line-comment composer in source excerpts (GitHub PR-style).
    const clearCommentingLines = () => {
      for (const activeLine of scope.querySelectorAll<HTMLElement>(
        ".excerpt__line.is-commenting",
      )) {
        activeLine.classList.remove("is-commenting");
      }
    };

    const closeInlineComposers = () => {
      clearCommentingLines();
      for (const existing of scope.querySelectorAll<HTMLElement>("[data-inline-composer]")) {
        const thread = existing.closest<HTMLElement>("[data-inline-thread]");
        const foot = thread?.querySelector<HTMLElement>(".inline-thread__foot");
        if (foot) foot.hidden = false;
        existing.remove();
      }
    };

    const wireReplyClear = (root: ParentNode) => {
      for (const clearBtn of root.querySelectorAll<HTMLButtonElement>("[data-reply-clear]")) {
        clearBtn.addEventListener(
          "click",
          () => {
            const form = clearBtn.closest("form");
            const input = form?.querySelector<HTMLInputElement>("[data-reply-input]");
            const banner = form?.querySelector<HTMLElement>("[data-reply-banner]");
            if (input) input.value = "";
            if (banner) banner.hidden = true;
            const ta = form?.querySelector<HTMLTextAreaElement>("textarea[data-draft-key]");
            if (ta?.dataset.draftKey) {
              writeDraftReply(win, scopedDraftKey(doc, ta.dataset.draftKey), undefined);
            }
          },
          { signal: scopeSignal },
        );
      }
    };

    const setReplyTarget = (
      targetForm: HTMLFormElement,
      reply: { id: string; label: string; snippet: string },
    ) => {
      const input = targetForm.querySelector<HTMLInputElement>("[data-reply-input]");
      const banner = targetForm.querySelector<HTMLElement>("[data-reply-banner]");
      const bannerText = targetForm.querySelector<HTMLElement>("[data-reply-banner-text]");
      if (input) input.value = reply.id;
      if (bannerText) {
        bannerText.textContent = `正在回复 ${reply.label}${reply.snippet ? `：${reply.snippet}` : ""}`;
      }
      if (banner) banner.hidden = false;
      const ta = targetForm.querySelector<HTMLTextAreaElement>("textarea[data-draft-key]");
      if (ta?.dataset.draftKey) {
        writeDraftReply(win, scopedDraftKey(doc, ta.dataset.draftKey), reply);
      }
    };

    const wireInlineComposer = (composer: HTMLElement, returnFocusTo?: HTMLElement | null) => {
      adaptModEnter(composer, win);
      wireReplyClear(composer);
      const inlineField = composer.querySelector<HTMLTextAreaElement>("textarea[name='body']");
      const inlineCounter = composer.querySelector<HTMLElement>("[data-inline-char-count]");
      if (inlineField && inlineCounter) {
        wireCharCounter(inlineField, inlineCounter, scopeSignal);
      }
      const close = () => {
        clearCommentingLines();
        const thread = composer.closest<HTMLElement>("[data-inline-thread]");
        const foot = thread?.querySelector<HTMLElement>(".inline-thread__foot");
        if (foot) foot.hidden = false;
        composer.remove();
        returnFocusTo?.focus();
      };
      for (const cancelBtn of composer.querySelectorAll<HTMLElement>(
        "[data-inline-comment-cancel]",
      )) {
        cancelBtn.addEventListener("click", close, { signal: scopeSignal });
      }
      composer.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        },
        { signal: scopeSignal },
      );
    };

    for (const existing of scope.querySelectorAll<HTMLElement>("[data-inline-composer]")) {
      wireInlineComposer(existing);
    }

    const openInlineComposer = (opts: {
      anchorPath: string;
      anchorLine: string;
      returnFocusTo?: HTMLElement | null;
      reply?: { id: string; label: string; snippet: string };
      needsReply?: boolean;
    }) => {
      const { anchorPath, anchorLine, returnFocusTo, reply, needsReply } = opts;
      const alreadyOpen = scope.querySelector<HTMLElement>(
        `[data-inline-composer][data-anchor-path="${CSS.escape(anchorPath)}"][data-anchor-line="${CSS.escape(anchorLine)}"]`,
      );
      if (alreadyOpen) {
        if (reply || needsReply) {
          const form = alreadyOpen.querySelector<HTMLFormElement>("form");
          if (form && reply) setReplyTarget(form, reply);
          if (form && needsReply) {
            const checkbox = form.querySelector<HTMLInputElement>("[data-needs-reply-checkbox]");
            if (checkbox) checkbox.checked = true;
          }
        }
        const openTextarea = alreadyOpen.querySelector<HTMLTextAreaElement>("textarea");
        openTextarea?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        openTextarea?.focus();
        return;
      }

      const mountInlineComposer = () => {
        const template = doc.getElementById("inline-comment-template");
        if (!(template instanceof HTMLTemplateElement)) return;
        closeInlineComposers();

        const fragment = template.content.cloneNode(true) as DocumentFragment;
        const composer = fragment.querySelector<HTMLElement>("[data-inline-composer]");
        if (!composer) return;

        composer.dataset.anchorPath = anchorPath;
        composer.dataset.anchorLine = anchorLine;
        const lineLabel = composer.querySelector<HTMLElement>("[data-inline-line-label]");
        if (lineLabel) lineLabel.textContent = anchorLine;
        const pathInput = composer.querySelector<HTMLInputElement>('input[name="anchorPath"]');
        if (pathInput) pathInput.value = anchorPath;
        const lineInput = composer.querySelector<HTMLInputElement>('input[name="anchorLine"]');
        if (lineInput) lineInput.value = anchorLine;

        const form = composer.querySelector<HTMLFormElement>("form");
        if (form && reply) setReplyTarget(form, reply);
        if (form && needsReply) {
          const checkbox = form.querySelector<HTMLInputElement>("[data-needs-reply-checkbox]");
          if (checkbox) checkbox.checked = true;
        }

        const itemId =
          doc.querySelector<HTMLElement>(".detail-sheet[data-item-id]")?.dataset.itemId ?? "";
        const textarea = composer.querySelector<HTMLTextAreaElement>("textarea[name='body']");
        const draftStatusEl = composer.querySelector<HTMLElement>("[data-inline-draft-status]");
        if (textarea && itemId) {
          const draftKey = `comment:${itemId}:${anchorPath}:${anchorLine}`;
          textarea.dataset.draftKey = draftKey;
          const scopedKey = scopedDraftKey(doc, draftKey);
          const saved = readDraft(win, scopedKey);
          if (saved) {
            textarea.value = saved;
            if (draftStatusEl) {
              draftStatusEl.textContent = "已恢复本地草稿 · ";
              const clearBtn = doc.createElement("button");
              clearBtn.type = "button";
              clearBtn.className = "field-action";
              clearBtn.textContent = "清除";
              clearBtn.addEventListener(
                "click",
                () => {
                  textarea.value = "";
                  writeDraft(win, scopedKey, "");
                  textarea.dispatchEvent(new Event("input", { bubbles: true }));
                  draftStatusEl.hidden = true;
                  textarea.focus();
                },
                { signal: scopeSignal },
              );
              draftStatusEl.append(clearBtn);
              draftStatusEl.hidden = false;
            }
          }
          textarea.addEventListener(
            "input",
            () => {
              writeDraft(win, scopedKey, textarea.value);
            },
            { signal: scopeSignal },
          );
        }

        const excerptEl = scope.querySelector<HTMLElement>(
          `[data-excerpt-path="${CSS.escape(anchorPath)}"]`,
        );
        const lineEl = excerptEl?.querySelector<HTMLElement>(
          `[data-excerpt-line="${CSS.escape(anchorLine)}"]`,
        );
        lineEl?.classList.add("is-commenting");

        const anchorKey = `${anchorPath}:${anchorLine}`;
        const thread = scope.querySelector<HTMLElement>(
          `[data-inline-thread="${CSS.escape(anchorKey)}"]`,
        );
        if (thread) {
          const foot = thread.querySelector<HTMLElement>(".inline-thread__foot");
          if (foot) foot.hidden = true;
          thread.append(composer);
        } else {
          if (!lineEl) return;
          lineEl.insertAdjacentElement("afterend", composer);
        }

        if (form) attachFormSubmit(form);
        wireInlineComposer(composer, returnFocusTo);
        textarea?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        textarea?.focus();
      };

      const openOther = scope.querySelector<HTMLElement>("[data-inline-composer]");
      if (openOther) {
        const openField = openOther.querySelector<HTMLTextAreaElement>("textarea[name='body']");
        const openText = openField?.value.trim() ?? "";
        if (openText) {
          askConfirm(
            "当前行内评论框有未提交内容（草稿已本地暂存），确认切换到另一行？",
            () => {
              mountInlineComposer();
            },
            () => {
              openField?.focus();
            },
          );
          return;
        }
      }

      mountInlineComposer();
    };

    const scopeEl = scope instanceof Element ? scope : doc.body;
    scopeEl?.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const trigger = target.closest<HTMLButtonElement>("[data-inline-comment-trigger]");
        if (!trigger) return;
        const anchorPath = trigger.dataset.anchorPath;
        const anchorLine = trigger.dataset.anchorLine;
        if (!anchorPath || !anchorLine) return;
        openInlineComposer({ anchorPath, anchorLine, returnFocusTo: trigger });
      },
      { signal: scopeSignal },
    );

    // Reply-to-entry triggers, clear buttons, and entry jump links.
    wireReplyClear(scope);

    for (const replyTrigger of scope.querySelectorAll<HTMLButtonElement>("[data-reply-trigger]")) {
      replyTrigger.addEventListener(
        "click",
        () => {
          const targetKind = replyTrigger.dataset.replyTarget ?? "comment";
          const replyId = replyTrigger.dataset.replyId ?? "";
          if (!replyId) return;
          const label = replyTrigger.dataset.replyLabel ?? `#${replyId}`;
          const snippet = replyTrigger.dataset.replySnippet ?? "";
          const replyAnchorPath = replyTrigger.dataset.replyAnchorPath;
          const replyAnchorLine = replyTrigger.dataset.replyAnchorLine;
          const replyNeedsReply = replyTrigger.dataset.replyNeedsReply === "1";
          if (targetKind === "comment" && replyAnchorPath && replyAnchorLine) {
            openInlineComposer({
              anchorPath: replyAnchorPath,
              anchorLine: replyAnchorLine,
              returnFocusTo: replyTrigger,
              reply: { id: replyId, label, snippet },
              needsReply: replyNeedsReply,
            });
            return;
          }
          const targetForm = doc.querySelector<HTMLFormElement>(
            `form[data-reply-form="${CSS.escape(targetKind)}"]`,
          );
          if (!targetForm) return;
          const collapsible = targetForm.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          setReplyTarget(targetForm, { id: replyId, label, snippet });
          if (replyNeedsReply) {
            const checkbox = targetForm.querySelector<HTMLInputElement>(
              "[data-needs-reply-checkbox]",
            );
            if (checkbox) checkbox.checked = true;
          }
          const textarea = targetForm.querySelector<HTMLTextAreaElement>("textarea[name='body']");
          if (textarea) {
            textarea.scrollIntoView({ block: "nearest", behavior: "smooth" });
            textarea.focus();
          }
        },
        { signal: scopeSignal },
      );
    }

    for (const jumpLink of scope.querySelectorAll<HTMLAnchorElement>("[data-entry-jump]")) {
      jumpLink.addEventListener(
        "click",
        (event) => {
          const href = jumpLink.getAttribute("href") ?? "";
          if (!href.startsWith("#") || href.length <= 1) return;
          const targetEl = doc.getElementById(href.slice(1));
          if (!targetEl) return;
          event.preventDefault();
          const collapsible = targetEl.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          targetEl.scrollIntoView({ block: "center", behavior: "smooth" });
          targetEl.classList.remove("is-target-flash");
          void targetEl.offsetWidth;
          targetEl.classList.add("is-target-flash");
          win?.setTimeout(() => targetEl.classList.remove("is-target-flash"), 1600);
        },
        { signal: scopeSignal },
      );
    }

    // Dismissible receipt alerts.
    for (const btn of scope.querySelectorAll<HTMLButtonElement>("[data-dismiss-alert]")) {
      btn.addEventListener(
        "click",
        () => {
          btn.closest(".alert")?.remove();
        },
        { signal: scopeSignal },
      );
    }

    // One-click copy buttons (e.g. PAT token and MCP config snippets).
    for (const btn of scope.querySelectorAll<HTMLButtonElement>("[data-copy-target]")) {
      btn.addEventListener(
        "click",
        async () => {
          const targetId = btn.dataset.copyTarget;
          if (!targetId) return;
          const targetEl = doc.getElementById(targetId);
          const content = targetEl?.textContent?.trim();
          if (!content) return;
          const originalLabel = btn.dataset.copyLabel ?? btn.textContent?.trim() ?? "复制";
          btn.dataset.copyLabel = originalLabel;
          try {
            if (!win?.navigator?.clipboard?.writeText) {
              throw new Error("clipboard unavailable");
            }
            await win.navigator.clipboard.writeText(content);
            btn.textContent = "已复制";
            toast.success("已复制到剪贴板");
            announce("已复制到剪贴板");
            win.setTimeout(() => {
              if (!signal.aborted) btn.textContent = originalLabel;
            }, 1500);
          } catch {
            if (targetEl && win?.getSelection) {
              const range = doc.createRange();
              range.selectNodeContents(targetEl);
              const selection = win.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
              announce("已选中文本，请手动复制");
            }
          }
        },
        { signal: scopeSignal },
      );
    }

    // 409 side-by-side conflict merge helper buttons ("追加到草稿" / "覆盖草稿").
    for (const btn of scope.querySelectorAll<HTMLButtonElement>("[data-conflict-copy]")) {
      btn.addEventListener(
        "click",
        () => {
          const mode = btn.dataset.conflictCopy;
          const mergeBox = btn.closest<HTMLElement>("[data-conflict-merge]");
          const template = mergeBox?.querySelector<HTMLTemplateElement>(
            "template[data-conflict-latest-source]",
          );
          const textarea = doc.getElementById("clarify-body");
          if (!template || !(textarea instanceof HTMLTextAreaElement)) return;
          const latestText = template.content.textContent ?? "";
          if (!latestText) return;
          if (mode === "replace") {
            textarea.value = latestText;
          } else {
            const existing = textarea.value.trim();
            textarea.value = existing ? `${textarea.value.trimEnd()}\n\n${latestText}` : latestText;
          }
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          textarea.focus();
          announce(mode === "replace" ? "已用最新澄清内容替换草稿" : "已将最新澄清内容追加到草稿");
        },
        { signal: scopeSignal },
      );
    }
  };

  const bindDetailStickyTitle = (root: ParentNode, scopeSignal: AbortSignal) => {
    const strip = root.querySelector<HTMLElement>(".detail-strip");
    const sticky = strip?.querySelector<HTMLElement>("[data-detail-sticky]");
    const heading = root.querySelector<HTMLElement>(".item-head h1");
    if (!strip || !sticky || !heading) return;

    const setVisible = (visible: boolean) => {
      strip.classList.toggle("is-sticky-visible", visible);
      sticky.setAttribute("aria-hidden", visible ? "false" : "true");
    };
    setVisible(false);

    const scroller = root.querySelector<HTMLElement>(".detail-context");
    const isMobile = win?.matchMedia?.("(max-width: 960px)")?.matches === true;
    const isIndependentScroller = Boolean(
      scroller && !isMobile && win && win.getComputedStyle(scroller).overflowY !== "visible",
    );
    if (win && typeof win.IntersectionObserver === "function") {
      const observer = new win.IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          const rootTop = entry.rootBounds?.top ?? 0;
          setVisible(!entry.isIntersecting && entry.boundingClientRect.top < rootTop + 8);
        },
        {
          root: isIndependentScroller ? scroller : null,
          rootMargin: isIndependentScroller ? "0px" : "-88px 0px 0px 0px",
          threshold: 0,
        },
      );
      observer.observe(heading);
      scopeSignal.addEventListener("abort", () => observer.disconnect(), { once: true });
      return;
    }

    if (scroller) {
      const onScroll = () => setVisible(scroller.scrollTop > 48);
      scroller.addEventListener("scroll", onScroll, { signal: scopeSignal, passive: true });
    }
    if (!isIndependentScroller && win) {
      const onWinScroll = () => setVisible((win.scrollY || 0) > 48);
      win.addEventListener("scroll", onWinScroll, { signal: scopeSignal, passive: true });
    }
  };

  const rebindDetail = () => {
    detailEvents?.abort();
    detailEvents = new AbortController();
    const stage = doc.getElementById("detail-stage");
    wireDetailScope(stage ?? doc, detailEvents.signal);
    bindDetailStickyTitle(stage ?? doc, detailEvents.signal);
  };

  const commandPalette = initCommandPalette(doc, win, {
    signal,
    announce,
    onNavigate: (href) => {
      if (!win || !canAjaxSwap()) return false;
      const dest = new URL(href, win.location.href);
      if (dest.origin !== win.location.origin) return false;
      if (dest.pathname === "/" || dest.pathname.startsWith("/items/")) {
        void swapFromUrl(dest.href, {
          push: true,
          updateMaster: dest.pathname === "/",
          preserveDetailIfSame: dest.pathname === "/",
        });
        return true;
      }
      return false;
    },
  });

  if (doc.querySelector(".triage-shell")) {
    unregisters.push(
      registerShortcut(
        "[",
        () => {
          if (win?.matchMedia?.("(max-width: 960px)")?.matches) return;
          const nextCollapsed = !doc.querySelector<HTMLElement>(
            ".triage-shell.is-master-collapsed",
          );
          applyMasterCollapsed(nextCollapsed, true);
          announce(nextCollapsed ? "已收起左侧队列" : "已展开左侧队列");
        },
        { description: "收起或展开左侧队列" },
      ),
    );
  }

  adaptModEnter(doc, win);
  rebindMaster();
  rebindDetail();
  if (!doc.getElementById("detail-stage")) {
    enhanceRichContent(doc, signal);
  }

  // Keep the active group chip visible when the horizontal group strip overflows (e.g. mobile).
  const groupRail = doc.getElementById("group-rail");
  if (groupRail && groupRail.scrollWidth > groupRail.clientWidth) {
    const activeGroup = groupRail.querySelector<HTMLElement>(
      '.group-nav__link[aria-current="true"]',
    );
    activeGroup?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }

  // Master-Detail instant item & filter navigation on click (queue rows, tabs, group rail, pagination, detail pager, related items & receipts).
  doc.addEventListener(
    "click",
    (event) => {
      if (!canAjaxSwap() || !isPlainLeftClick(event)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!win) return;

      const filterAnchor = target.closest<HTMLAnchorElement>(
        '#group-rail a.group-nav__link, #master-queue a.status-tab, #master-queue .master-active-bar a[href="/"], #master-queue .master-active-bar a[data-filter-chip], #master-queue a[data-filter-reset], #master-queue .pagination a, #master-queue .empty-state a[href^="/"], #detail-stage .empty-state a[href^="/"]',
      );
      if (filterAnchor && filterAnchor.target !== "_blank") {
        const dest = new URL(filterAnchor.href, win.location.href);
        if (dest.origin === win.location.origin && dest.pathname === "/") {
          event.preventDefault();
          void swapFromUrl(dest.href, {
            push: true,
            updateMaster: true,
            preserveDetailIfSame: true,
          });
          return;
        }
      }

      const anchor = target.closest<HTMLAnchorElement>(
        "#master-queue a.item-link, #detail-stage .pager a[href^='/items/'], #detail-stage .links-row a[href^='/items/'], #detail-stage .alert a[href^='/items/']",
      );
      if (!anchor || anchor.target === "_blank") return;
      const dest = new URL(anchor.href, win.location.href);
      if (dest.origin !== win.location.origin) return;
      event.preventDefault();
      const rowId = anchor.closest<HTMLElement>("[data-item-row]")?.dataset.itemId;
      void swapFromUrl(dest.href, { push: true, optimisticId: rowId });
    },
    { signal },
  );

  // Global keyboard shortcuts (query live DOM so they stay valid after Master-Detail swaps).
  if (doc.querySelector('[data-shortcut-target="search"]')) {
    unregisters.push(
      registerShortcut(
        "/",
        () => {
          const searchInput = doc.querySelector<HTMLInputElement>(
            '[data-shortcut-target="search"]',
          );
          searchInput?.focus();
          searchInput?.select();
        },
        { description: "聚焦搜索框" },
      ),
    );
    doc.addEventListener(
      "keydown",
      (event) => {
        const target = event.target;
        if (
          target instanceof HTMLInputElement &&
          target.dataset.shortcutTarget === "search" &&
          event.key === "Escape" &&
          !target.value
        ) {
          target.blur();
        }
      },
      { signal },
    );
  }

  const isMobileListHiddenDetail = () =>
    doc.body?.dataset.page === "list" && Boolean(win?.matchMedia?.("(max-width: 900px)")?.matches);

  if (doc.querySelector("#clarify-body, #comment-body, #detail-stage")) {
    unregisters.push(
      registerShortcut(
        "c",
        () => {
          if (isMobileListHiddenDetail()) return;
          const clarifyInput =
            doc.querySelector<HTMLTextAreaElement>("#clarify-body") ??
            doc.querySelector<HTMLTextAreaElement>("#comment-body");
          if (!clarifyInput) return;
          const collapsible = clarifyInput.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          clarifyInput.focus();
        },
        { description: "聚焦澄清或评论框" },
      ),
      registerShortcut(
        "r",
        () => {
          if (isMobileListHiddenDetail()) return;
          const commentInput = doc.querySelector<HTMLTextAreaElement>("#comment-body");
          if (!commentInput) return;
          const collapsible = commentInput.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          commentInput.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
          commentInput.focus();
        },
        { description: "聚焦评论框" },
      ),
    );
  }

  if (doc.querySelector('a[data-shortcut-target="prev"], #detail-stage')) {
    unregisters.push(
      registerShortcut(
        "p",
        () => {
          if (isMobileListHiddenDetail()) return;
          doc.querySelector<HTMLAnchorElement>('a[data-shortcut-target="prev"]')?.click();
        },
        { description: "上一条" },
      ),
    );
  }

  if (doc.querySelector('a[data-shortcut-target="next"], #detail-stage')) {
    unregisters.push(
      registerShortcut(
        "n",
        () => {
          if (isMobileListHiddenDetail()) return;
          doc.querySelector<HTMLAnchorElement>('a[data-shortcut-target="next"]')?.click();
        },
        { description: "下一条" },
      ),
    );
  }

  const itemLinks = () => [...doc.querySelectorAll<HTMLAnchorElement>(".item-link")];
  if (itemLinks().length > 0) {
    const setActiveRow = (link: HTMLAnchorElement | undefined) => {
      for (const row of doc.querySelectorAll<HTMLElement>("[data-item-row].is-kbd-active")) {
        row.classList.remove("is-kbd-active");
      }
      const row = link?.closest<HTMLElement>("[data-item-row]");
      if (row) {
        row.classList.add("is-kbd-active");
        row.scrollIntoView({ block: "nearest" });
      }
    };
    const moveRow = (delta: 1 | -1) => {
      const links = itemLinks();
      if (links.length === 0) return;
      const current = links.indexOf(doc.activeElement as HTMLAnchorElement);
      if (delta > 0 && current === links.length - 1) {
        const nextPage = doc.querySelector<HTMLAnchorElement>('.pagination a[title="下一页"]');
        if (nextPage) {
          nextPage.click();
          return;
        }
      }
      if (delta < 0 && current === 0) {
        const prevPage = doc.querySelector<HTMLAnchorElement>('.pagination a[title="上一页"]');
        if (prevPage) {
          prevPage.click();
          return;
        }
      }
      const nextIndex =
        current < 0
          ? delta > 0
            ? 0
            : links.length - 1
          : Math.max(0, Math.min(links.length - 1, current + delta));
      const target = links[nextIndex];
      target?.focus();
      setActiveRow(target);
    };
    unregisters.push(
      registerShortcut("j", () => moveRow(1), { repeat: true, description: "列表下一条" }),
      registerShortcut("k", () => moveRow(-1), { repeat: true, description: "列表上一条" }),
    );
    doc.addEventListener(
      "pointerdown",
      () => {
        setActiveRow(undefined);
      },
      { signal },
    );
  }

  const shortcutsDialog = doc.querySelector<OpenableElement>("#shortcuts-dialog");
  if (shortcutsDialog) {
    unregisters.push(
      registerShortcut(
        "shift+/",
        () => {
          shortcutsDialog.api?.open();
        },
        { description: "显示快捷键" },
      ),
    );
    for (const trigger of doc.querySelectorAll<HTMLElement>("[data-open-shortcuts]")) {
      const openDialog = () => shortcutsDialog.api?.open();
      trigger.addEventListener("click", openDialog, { signal });
      trigger.addEventListener("select", openDialog, { signal });
    }
  }

  for (const trigger of doc.querySelectorAll<HTMLElement>("[data-logout-trigger]")) {
    const submitLogout = () => {
      const form = doc.getElementById("rail-logout-form");
      if (!(form instanceof HTMLFormElement)) return;
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.submit();
    };
    trigger.addEventListener("click", submitLogout, { signal });
    trigger.addEventListener("select", submitLogout, { signal });
  }

  if (win) {
    stripReceiptParams();
    initDevReload(doc, win, signal);
    initDocToc(doc, win, signal);

    const refreshRelativeTimes = () => {
      const now = new Date();
      for (const el of doc.querySelectorAll<HTMLElement>("time[data-relative-time]")) {
        const iso = el.dataset.relativeTime;
        if (!iso) continue;
        const next = formatRelativeTime(iso, now, el.dataset.absTime);
        if (el.textContent !== next) el.textContent = next;
      }
    };
    const relTimer = win.setInterval(refreshRelativeTimes, 60_000);
    signal.addEventListener("abort", () => win.clearInterval(relTimer), { once: true });

    // Diff toolbar progressive enhancements (hunk navigation & expand/collapse all folds).
    const diffRoot = doc.querySelector<HTMLElement>(".diff");
    const diffToolbar = doc.querySelector<HTMLElement>("[data-diff-toolbar]");
    if (diffRoot && diffToolbar) {
      const hunks = [...diffRoot.querySelectorAll<HTMLElement>("[data-diff-hunk]")];
      let hunkIdx = -1;
      const counter = diffToolbar.querySelector<HTMLElement>("[data-diff-hunk-counter]");
      const updateCounter = () => {
        if (!counter) return;
        counter.textContent =
          hunks.length > 0
            ? hunkIdx >= 0
              ? `${hunkIdx + 1} / ${hunks.length} 处变更`
              : `共 ${hunks.length} 处变更`
            : "无变更";
      };
      const jumpHunk = (delta: 1 | -1) => {
        if (hunks.length === 0) return;
        hunkIdx =
          hunkIdx < 0
            ? delta > 0
              ? 0
              : hunks.length - 1
            : (hunkIdx + delta + hunks.length) % hunks.length;
        const target = hunks[hunkIdx];
        target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        updateCounter();
      };
      updateCounter();
      diffToolbar
        .querySelector<HTMLButtonElement>("[data-diff-prev]")
        ?.addEventListener("click", () => jumpHunk(-1), { signal });
      diffToolbar
        .querySelector<HTMLButtonElement>("[data-diff-next]")
        ?.addEventListener("click", () => jumpHunk(1), { signal });
      diffToolbar.querySelector<HTMLButtonElement>("[data-diff-expand-all]")?.addEventListener(
        "click",
        () => {
          for (const details of diffRoot.querySelectorAll<HTMLDetailsElement>(
            "details.diff__fold",
          )) {
            details.open = true;
          }
        },
        { signal },
      );
      diffToolbar.querySelector<HTMLButtonElement>("[data-diff-collapse-all]")?.addEventListener(
        "click",
        () => {
          for (const details of diffRoot.querySelectorAll<HTMLDetailsElement>(
            "details.diff__fold",
          )) {
            details.open = false;
          }
        },
        { signal },
      );
    }

    // Warn before leaving the page when any draft textarea has unsaved input.
    win.addEventListener(
      "beforeunload",
      (event) => {
        if (doc.querySelector('form[data-submitting="1"]')) return;
        const hasUnsaved = [
          ...doc.querySelectorAll<HTMLTextAreaElement>("textarea[data-draft-key]"),
        ].some((ta) => ta.value.trim().length > 0);
        if (hasUnsaved) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      { signal },
    );

    // Restore mobile master list scroll position when returning from item detail.
    const LIST_SCROLL_KEY = "spec-clarify:list-scroll";
    const masterListEl = doc.querySelector<HTMLElement>(".master-list");
    if (masterListEl && doc.body?.dataset.page === "list") {
      try {
        const savedScroll = Number(win.sessionStorage?.getItem(LIST_SCROLL_KEY) ?? "0");
        if (savedScroll > 0) masterListEl.scrollTop = savedScroll;
      } catch {
        // Ignore storage errors.
      }
      masterListEl.addEventListener(
        "scroll",
        () => {
          try {
            win.sessionStorage?.setItem(LIST_SCROLL_KEY, String(masterListEl.scrollTop));
          } catch {
            // Ignore storage errors.
          }
        },
        { passive: true, signal },
      );
    }

    if (
      doc.getElementById("master-queue") &&
      doc.body?.dataset.userId &&
      !doc.body.dataset.devReload &&
      typeof win.fetch === "function"
    ) {
      livePoller = startLiveVersionPoller(doc, win, {
        intervalMs: options?.pollIntervalMs,
        signal,
        onRefresh: () => {
          if (canAjaxSwap()) {
            void swapFromUrl(win.location.href, { push: false });
          } else {
            win.location.reload();
          }
        },
      });
    }

    openCollapsibleForHash(doc, win.location.hash);
    win.addEventListener("hashchange", () => openCollapsibleForHash(doc, win.location.hash), {
      signal,
    });
    win.addEventListener(
      "popstate",
      () => {
        imageViewer.close();
        if (canAjaxSwap()) {
          void swapFromUrl(win.location.href, { push: false, updateMaster: true });
        }
      },
      { signal },
    );
    win.addEventListener(
      "pageshow",
      () => {
        for (const form of doc.querySelectorAll<HTMLFormElement>("form[data-submitting]")) {
          delete form.dataset.submitting;
        }
      },
      { signal },
    );
  }

  return () => {
    stopTheme();
    clearSearchDebounce();
    events.abort();
    masterEvents?.abort();
    masterListEvents?.abort();
    detailEvents?.abort();
    swapAbort?.abort();
    for (const off of unregisters) off();
  };
}

if (typeof document !== "undefined" && document.querySelector("script[data-spec-clarify-client]")) {
  const start = () => {
    initPage(document);
    const agent = createAgent();
    registerTools(agent, { allow: (step) => !step.confirm });
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}
