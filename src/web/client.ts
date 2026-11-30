import "@ui-sdk/web/avatar";
import "@ui-sdk/web/button";
import "@ui-sdk/web/collapsible";
import "@ui-sdk/web/dialog";
import "@ui-sdk/web/drawer";
import "@ui-sdk/web/field";
import "@ui-sdk/web/input";
import "@ui-sdk/web/password-input";
import "@ui-sdk/web/progress";
import "@ui-sdk/web/select";
import "@ui-sdk/web/separator";
import "@ui-sdk/web/textarea";
import "@ui-sdk/web/tooltip";
import { registerShortcut } from "@ui-sdk/web";
import { createAgent, registerTools } from "@ui-sdk/web/agent";

interface ChangeDetail {
  value?: unknown;
  reason?: string;
  source?: string;
}

interface OpenableElement extends HTMLElement {
  open?: boolean;
  api?: { open(): void };
}

const DRAFT_PREFIX = "spec-clarify:draft:";

function readDraft(win: Window | null, key: string): string {
  try {
    return win?.sessionStorage?.getItem(`${DRAFT_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(win: Window | null, key: string, value: string) {
  try {
    const storage = win?.sessionStorage;
    if (!storage) return;
    if (value) storage.setItem(`${DRAFT_PREFIX}${key}`, value);
    else storage.removeItem(`${DRAFT_PREFIX}${key}`);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function openCollapsibleForHash(doc: Document, hash: string) {
  if (!hash || hash.length < 2) return;
  const id = decodeURIComponent(hash.slice(1));
  const target = doc.getElementById(id);
  if (!target) return;
  const collapsible = target.closest("ui-collapsible") as OpenableElement | null;
  if (collapsible && !collapsible.open) {
    collapsible.api?.open();
    target.scrollIntoView({ block: "nearest" });
  }
}

function adaptModEnter(root: ParentNode, win: Window | null) {
  const platform = win?.navigator?.platform || win?.navigator?.userAgent || "";
  if (!/Mac|iPhone|iPad|iPod/i.test(platform)) {
    for (const kbd of root.querySelectorAll<HTMLElement>("[data-mod-enter]")) {
      kbd.textContent = "Ctrl↵";
    }
  }
}

function isPlainLeftClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.defaultPrevented
  );
}

function syncSelectedRow(doc: Document, itemId: string | undefined) {
  const rows = doc.querySelectorAll<HTMLElement>("[data-item-row]");
  for (const row of rows) {
    const matched = Boolean(itemId && row.dataset.itemId === itemId);
    row.classList.toggle("is-selected", matched);
    const link = row.querySelector<HTMLAnchorElement>("a.item-link");
    if (link) {
      if (matched) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }
}

export function initPage(doc: Document = document): () => void {
  const events = new AbortController();
  const { signal } = events;
  const unregisters: Array<() => void> = [];
  const win = doc.defaultView;

  let detailEvents: AbortController | null = null;
  let swapAbort: AbortController | null = null;

  const wireMasterControls = (root: ParentNode, ctrlSignal: AbortSignal) => {
    for (const select of root.querySelectorAll<HTMLElement>("[data-autosubmit-select]")) {
      select.addEventListener(
        "valuechange",
        (event) => {
          const detail = (event as CustomEvent<ChangeDetail>).detail;
          if (detail?.source === "agent" || detail?.source === "programmatic") return;
          const form = select.closest("form");
          if (!form) return;
          // @ui-sdk/web dispatches `valuechange` before committing the new value to ElementInternals;
          // defer submission by one microtask so FormData includes the newly selected severity.
          queueMicrotask(() => {
            if (!ctrlSignal.aborted && form.isConnected) form.requestSubmit();
          });
        },
        { signal: ctrlSignal },
      );
    }

    for (const group of root.querySelectorAll<HTMLElement>("[data-autosubmit-clear]")) {
      const input = group.querySelector("ui-input");
      if (!input) continue;
      input.addEventListener(
        "valuechange",
        (event) => {
          const detail = (event as CustomEvent<ChangeDetail>).detail;
          if (detail?.reason !== "clear-press") return;
          const form = group.closest("form");
          if (form?.dataset.activeQuery !== "1") return;
          queueMicrotask(() => {
            if (!ctrlSignal.aborted && form.isConnected) form.requestSubmit();
          });
        },
        { signal: ctrlSignal },
      );
    }
  };

  let masterEvents: AbortController | null = null;
  const rebindMaster = () => {
    masterEvents?.abort();
    masterEvents = new AbortController();
    const queue = doc.getElementById("master-queue");
    if (queue) wireMasterControls(queue, masterEvents.signal);
    else wireMasterControls(doc, masterEvents.signal);
  };

  const applyParsedResponse = (
    nextDoc: Document,
    targetUrl: string,
    opts: { updateMaster: boolean; push: boolean },
  ) => {
    const currentStage = doc.getElementById("detail-stage");
    const nextStage = nextDoc.getElementById("detail-stage");
    if (!currentStage || !nextStage) {
      if (win) win.location.href = targetUrl;
      return;
    }

    if (opts.updateMaster) {
      const currentQueue = doc.getElementById("master-queue");
      const nextQueue = nextDoc.getElementById("master-queue");
      if (currentQueue && nextQueue) {
        const prevScroll = currentQueue.querySelector<HTMLElement>(".master-list")?.scrollTop ?? 0;
        currentQueue.innerHTML = nextQueue.innerHTML;
        const nextList = currentQueue.querySelector<HTMLElement>(".master-list");
        if (nextList) nextList.scrollTop = prevScroll;
        rebindMaster();
      }
      const currentProgress = doc.getElementById("top-progress");
      const nextProgress = nextDoc.getElementById("top-progress");
      if (currentProgress && nextProgress) {
        currentProgress.innerHTML = nextProgress.innerHTML;
      }
      const currentGroupRail = doc.getElementById("group-rail");
      const nextGroupRail = nextDoc.getElementById("group-rail");
      if (currentGroupRail && nextGroupRail) {
        const prevScrollLeft = currentGroupRail.scrollLeft;
        currentGroupRail.innerHTML = nextGroupRail.innerHTML;
        currentGroupRail.scrollLeft = prevScrollLeft;
      }
    }

    currentStage.innerHTML = nextStage.innerHTML;
    currentStage.classList.remove("is-loading");

    const nextPageKind = nextDoc.body?.dataset.page;
    if (nextPageKind && doc.body) {
      doc.body.dataset.page = nextPageKind;
    }

    if (nextDoc.title) doc.title = nextDoc.title;

    const activeItemId = currentStage.querySelector<HTMLElement>("[data-item-id]")?.dataset.itemId;
    syncSelectedRow(doc, activeItemId);

    if (win?.history) {
      if (opts.push) win.history.pushState({ url: targetUrl }, "", targetUrl);
      else win.history.replaceState({ url: targetUrl }, "", targetUrl);
    }

    rebindDetail();

    const parsedUrl = win ? new URL(targetUrl, win.location.href) : null;
    if (parsedUrl?.hash) {
      openCollapsibleForHash(doc, parsedUrl.hash);
      const hashTarget = doc.getElementById(decodeURIComponent(parsedUrl.hash.slice(1)));
      hashTarget?.scrollIntoView({ block: "nearest" });
    } else {
      for (const scroller of currentStage.querySelectorAll<HTMLElement>(
        ".detail-body, .detail-scroll",
      )) {
        scroller.scrollTop = 0;
      }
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

  const swapFromUrl = async (url: string, opts: { push: boolean; optimisticId?: string }) => {
    if (!win || !canAjaxSwap()) {
      if (win) win.location.href = url;
      return;
    }
    swapAbort?.abort();
    const controller = new AbortController();
    swapAbort = controller;

    const stage = doc.getElementById("detail-stage");
    stage?.classList.add("is-loading");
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
      applyParsedResponse(nextDoc, finalUrl, { updateMaster: false, push: opts.push });
    } catch {
      if (controller.signal.aborted) return;
      stage?.classList.remove("is-loading");
      win.location.href = url;
    }
  };

  const submitDetailFormAjax = async (form: HTMLFormElement, submitter: HTMLElement | null) => {
    if (!win || !canAjaxSwap()) return;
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
      });
      const finalUrl = response.url || win.location.href;
      if (new URL(finalUrl, win.location.href).pathname === "/login" || response.status >= 500) {
        win.location.href = finalUrl;
        return;
      }
      if (response.ok) {
        for (const field of form.querySelectorAll<HTMLTextAreaElement>(
          "textarea[data-draft-key]",
        )) {
          if (field.dataset.draftKey) writeDraft(win, field.dataset.draftKey, "");
        }
      }
      const htmlText = await response.text();
      const nextDoc = new win.DOMParser().parseFromString(htmlText, "text/html");
      applyParsedResponse(nextDoc, finalUrl, {
        updateMaster: response.ok,
        push: response.ok && finalUrl !== win.location.href,
      });
    } catch {
      delete form.dataset.submitting;
      stage?.classList.remove("is-loading");
      form.submit();
    }
  };

  const wireDetailScope = (scope: ParentNode, scopeSignal: AbortSignal) => {
    adaptModEnter(scope, win);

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
      const max = field.maxLength > 0 ? field.maxLength : 0;
      const updateCount = () => {
        const len = field.value.length;
        counter.textContent = max > 0 ? `${len} / ${max}` : String(len);
        const near = max > 0 && len >= max * 0.9;
        counter.classList.toggle("is-warn", near);
        counter.classList.toggle("is-near-limit", near);
      };
      updateCount();
      field.addEventListener("input", updateCount, { signal: scopeSignal });
    }

    // Local draft persistence via sessionStorage.
    for (const field of scope.querySelectorAll<HTMLTextAreaElement>("textarea[data-draft-key]")) {
      const key = field.dataset.draftKey;
      if (!key) continue;
      const statusEl = field.id
        ? doc.querySelector<HTMLElement>(`[data-draft-status-for="${field.id}"]`)
        : null;
      if (!field.value && field.dataset.serverValue !== "1") {
        const saved = readDraft(win, key);
        if (saved) {
          field.value = saved;
          field.dispatchEvent(new Event("input", { bubbles: true }));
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
          form.dataset.submitting = "1";
          if (form.hasAttribute("data-ajax-detail") && canAjaxSwap()) {
            event.preventDefault();
            const submitEvent = event as SubmitEvent;
            void submitDetailFormAjax(form, submitEvent.submitter ?? null);
            return;
          }
          for (const field of form.querySelectorAll<HTMLTextAreaElement>(
            "textarea[data-draft-key]",
          )) {
            if (field.dataset.draftKey) writeDraft(win, field.dataset.draftKey, "");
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

    const wireInlineComposer = (composer: HTMLElement, returnFocusTo?: HTMLElement | null) => {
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

        const alreadyOpen = scope.querySelector<HTMLElement>(
          `[data-inline-composer][data-anchor-path="${CSS.escape(anchorPath)}"][data-anchor-line="${CSS.escape(anchorLine)}"]`,
        );
        if (alreadyOpen) {
          alreadyOpen.querySelector<HTMLTextAreaElement>("textarea")?.focus();
          return;
        }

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

        const itemId =
          doc.querySelector<HTMLElement>(".detail-sheet[data-item-id]")?.dataset.itemId ?? "";
        const textarea = composer.querySelector<HTMLTextAreaElement>("textarea[name='body']");
        if (textarea && itemId) {
          const draftKey = `comment:${itemId}:${anchorPath}:${anchorLine}`;
          textarea.dataset.draftKey = draftKey;
          const saved = readDraft(win, draftKey);
          if (saved) textarea.value = saved;
          textarea.addEventListener(
            "input",
            () => {
              writeDraft(win, draftKey, textarea.value);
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

        const form = composer.querySelector<HTMLFormElement>("form");
        if (form) attachFormSubmit(form);
        wireInlineComposer(composer, trigger);
        textarea?.focus();
      },
      { signal: scopeSignal },
    );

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
  };

  const rebindDetail = () => {
    detailEvents?.abort();
    detailEvents = new AbortController();
    const stage = doc.getElementById("detail-stage");
    wireDetailScope(stage ?? doc, detailEvents.signal);
  };

  rebindMaster();
  rebindDetail();

  // Keep the active group chip visible when the horizontal group strip overflows (e.g. mobile).
  const groupRail = doc.getElementById("group-rail");
  if (groupRail && groupRail.scrollWidth > groupRail.clientWidth) {
    const activeGroup = groupRail.querySelector<HTMLElement>(
      '.group-nav__link[aria-current="true"]',
    );
    activeGroup?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }

  // Master-Detail instant item navigation on click (queue rows & detail pager).
  doc.addEventListener(
    "click",
    (event) => {
      if (!canAjaxSwap() || !isPlainLeftClick(event)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>(
        "#master-queue a.item-link, #detail-stage .pager a[href^='/items/']",
      );
      if (!anchor || anchor.target === "_blank") return;
      if (!win) return;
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

  if (doc.querySelector("#clarify-body, #comment-body, #detail-stage")) {
    unregisters.push(
      registerShortcut(
        "c",
        () => {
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
    );
  }

  if (doc.querySelector('a[data-shortcut-target="prev"], #detail-stage')) {
    unregisters.push(
      registerShortcut(
        "p",
        () => {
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
  }

  if (win) {
    initDevReload(doc, win, signal);
    openCollapsibleForHash(doc, win.location.hash);
    win.addEventListener("hashchange", () => openCollapsibleForHash(doc, win.location.hash), {
      signal,
    });
    win.addEventListener(
      "popstate",
      () => {
        if (canAjaxSwap()) {
          void swapFromUrl(win.location.href, { push: false });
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
    events.abort();
    masterEvents?.abort();
    detailEvents?.abort();
    swapAbort?.abort();
    for (const off of unregisters) off();
  };
}

function initDevReload(doc: Document, win: Window, signal: AbortSignal): void {
  const bootId = doc.body?.dataset.devReload;
  if (!bootId || typeof EventSource !== "function") return;
  const source = new EventSource("/__dev/events");
  source.addEventListener("message", (event) => {
    if (typeof event.data === "string" && event.data && event.data !== bootId) {
      source.close();
      win.location.reload();
    }
  });
  signal.addEventListener("abort", () => source.close(), { once: true });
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
