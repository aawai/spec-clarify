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

export function initPage(doc: Document = document): () => void {
  const events = new AbortController();
  const { signal } = events;
  const unregisters: Array<() => void> = [];

  for (const select of doc.querySelectorAll<HTMLElement>("[data-autosubmit-select]")) {
    select.addEventListener(
      "valuechange",
      (event) => {
        const detail = (event as CustomEvent<ChangeDetail>).detail;
        if (detail?.source === "agent" || detail?.source === "programmatic") return;
        const form = select.closest("form");
        if (form) form.requestSubmit();
      },
      { signal },
    );
  }

  for (const group of doc.querySelectorAll<HTMLElement>("[data-autosubmit-clear]")) {
    const input = group.querySelector("ui-input");
    if (!input) continue;
    input.addEventListener(
      "valuechange",
      (event) => {
        const detail = (event as CustomEvent<ChangeDetail>).detail;
        if (detail?.reason !== "clear-press") return;
        const form = group.closest("form");
        if (form?.dataset.activeQuery === "1") form.requestSubmit();
      },
      { signal },
    );
  }

  for (const textarea of doc.querySelectorAll<HTMLElement>("ui-textarea[data-submit-button]")) {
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
      { signal },
    );
  }

  const searchInput = doc.querySelector<HTMLInputElement>('[data-shortcut-target="search"]');
  if (searchInput) {
    unregisters.push(
      registerShortcut(
        "/",
        () => {
          searchInput.focus();
          searchInput.select();
        },
        { description: "聚焦搜索框" },
      ),
    );
  }

  const clarifyInput =
    doc.querySelector<HTMLTextAreaElement>("#clarify-body") ??
    doc.querySelector<HTMLTextAreaElement>("#comment-body");
  if (clarifyInput) {
    unregisters.push(
      registerShortcut(
        "c",
        () => {
          const collapsible = clarifyInput.closest("ui-collapsible") as OpenableElement | null;
          if (collapsible && !collapsible.open) collapsible.api?.open();
          clarifyInput.focus();
        },
        { description: "聚焦澄清或评论输入框" },
      ),
    );
  }

  const prevLink = doc.querySelector<HTMLAnchorElement>('a[data-shortcut-target="prev"]');
  if (prevLink) {
    unregisters.push(
      registerShortcut("p", () => prevLink.click(), { description: "上一条 / 上一页" }),
    );
  }

  const nextLink = doc.querySelector<HTMLAnchorElement>('a[data-shortcut-target="next"]');
  if (nextLink) {
    unregisters.push(
      registerShortcut("n", () => nextLink.click(), { description: "下一条 / 下一页" }),
    );
  }

  const itemLinks = () => [...doc.querySelectorAll<HTMLAnchorElement>(".item-link")];
  if (itemLinks().length > 0) {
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
      links[nextIndex]?.focus();
    };
    unregisters.push(
      registerShortcut("j", () => moveRow(1), { repeat: true, description: "列表下一条" }),
      registerShortcut("k", () => moveRow(-1), { repeat: true, description: "列表上一条" }),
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
        { description: "打开快捷键说明" },
      ),
    );
  }

  const win = doc.defaultView;
  if (win) {
    openCollapsibleForHash(doc, win.location.hash);
    win.addEventListener("hashchange", () => openCollapsibleForHash(doc, win.location.hash), {
      signal,
    });
  }

  return () => {
    events.abort();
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
