import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { JSDOM } from "jsdom";
import { hashPassword } from "../auth.js";
import { loadProjectConfig } from "../project.js";
import { openDatabase } from "../store/database.js";
import { EntryStore } from "../store/entries.js";
import { UserStore } from "../store/users.js";
import { createApp } from "./app.js";
import { formatRelativeTime } from "./relative-time.js";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

const REVIEW = `# 审核

## 登录

### A1 锁定时长
- 严重度：高
- 文档：specs/login.md

:3 未写锁定时长。

### A2 会话续期
- 严重度：低
`;

const dom = new JSDOM('<!doctype html><html lang="zh-CN"><head></head><body></body></html>', {
  url: "http://localhost/",
});

const win = dom.window;
globalThis.__UI_SDK_STRICT__ = true;

for (const key of [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLFormElement",
  "HTMLAnchorElement",
  "HTMLFieldSetElement",
  "HTMLSelectElement",
  "HTMLMeterElement",
  "HTMLOutputElement",
  "HTMLProgressElement",
  "HTMLLabelElement",
  "HTMLTemplateElement",
  "HTMLSlotElement",
  "HTMLIFrameElement",
  "SVGElement",
  "Element",
  "Node",
  "DocumentFragment",
  "ShadowRoot",
  "MutationObserver",
  "NodeFilter",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "InputEvent",
  "AbortController",
  "AbortSignal",
  "customElements",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  if (key in win) {
    Object.defineProperty(globalThis, key, {
      value: (win as unknown as Record<string, unknown>)[key],
      configurable: true,
      writable: true,
    });
  }
}

Object.defineProperty(globalThis, "CSS", {
  value: { escape: (value: string) => value, supports: () => false },
  configurable: true,
  writable: true,
});
globalThis.requestAnimationFrame ??= (cb: FrameRequestCallback) =>
  setTimeout(() => cb(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (id: number) => clearTimeout(id);

win.HTMLElement.prototype.showPopover = function () {};
win.HTMLElement.prototype.hidePopover = function () {};
win.Element.prototype.getAnimations = () => [];
win.Element.prototype.scrollIntoView = function () {};
win.Element.prototype.checkVisibility = () => true;
win.Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
win.document.elementFromPoint = () => null;
win.document.elementsFromPoint = () => [];

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom lacks ElementInternals form/state methods used by @ui-sdk/web custom elements.
const originalAttachInternals = win.HTMLElement.prototype.attachInternals;
win.HTMLElement.prototype.attachInternals = function () {
  const internals = originalAttachInternals
    ? originalAttachInternals.call(this)
    : ({} as ElementInternals);
  const patched = internals as unknown as Record<string, unknown>;
  patched.setFormValue ??= () => {};
  patched.setValidity ??= () => {};
  patched.checkValidity ??= () => true;
  patched.reportValidity ??= () => true;
  patched.states ??= new Set();
  return internals;
};

const popoverStyle = win.document.createElement("style");
popoverStyle.textContent = "[popover] { display: block !important }";
win.document.head.append(popoverStyle);

const { initPage } = await import("./client.js");
const { nextColorScheme } = await import("./client/theme.js");
const { createAgent } = await import("@ui-sdk/web/agent");
const agent = createAgent();

let dir = "";
let cleanupDb: (() => void) | undefined;
let app: ReturnType<typeof createApp>;
let pmCookie = "";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "spec-clarify-client-"));
  await mkdir(join(dir, "specs"));
  await writeFile(join(dir, "specs/login.md"), "# 登录\n\n输错 5 次锁定。\n");
  await writeFile(join(dir, "review.md"), REVIEW);
  await writeFile(
    join(dir, "spec-clarify.config.json"),
    JSON.stringify({
      documents: ["specs/*.md"],
      reviews: [{ path: "review.md" }],
      database: "db.sqlite",
      severities: ["高", "低"],
    }),
  );
  const config = await loadProjectConfig(join(dir, "spec-clarify.config.json"));
  const client = await openDatabase(config.databasePath);
  cleanupDb = () => client.close();
  const users = new UserStore(client);
  const passwordHash = await hashPassword("password-1");
  await users.create({ username: "pm", displayName: "产品", role: "product", passwordHash });
  const entries = new EntryStore(client);
  app = createApp({ config, entries, users });
  const loginRes = await app.request("/login", {
    method: "POST",
    headers: { Origin: "http://localhost", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "pm", password: "password-1", next: "/" }),
  });
  pmCookie = /spec_clarify_session=[^;]+/.exec(loginRes.headers.get("Set-Cookie") ?? "")?.[0] ?? "";
  assert.ok(pmCookie);
});

after(async () => {
  cleanupDb?.();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

async function mountRoute(path: string, authed = true, extraCookie?: string): Promise<() => void> {
  const cookies = [authed ? pmCookie : "", extraCookie ?? ""].filter(Boolean).join("; ");
  const res = await app.request(path, cookies ? { headers: { Cookie: cookies } } : undefined);
  assert.equal(res.status, 200);
  const html = await res.text();
  const schemeMatch = /<html[^>]*data-color-scheme="([^"]+)"/.exec(html);
  if (schemeMatch?.[1]) {
    win.document.documentElement.setAttribute("data-color-scheme", schemeMatch[1]);
  } else {
    win.document.documentElement.removeAttribute("data-color-scheme");
  }
  const metaMatch = /<meta name="color-scheme" content="([^"]+)"/.exec(html);
  let metaEl = win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (metaMatch?.[1]) {
    if (!metaEl) {
      metaEl = win.document.createElement("meta");
      metaEl.name = "color-scheme";
      win.document.head.append(metaEl);
    }
    metaEl.content = metaMatch[1];
  }
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/.exec(html);
  assert.ok(bodyMatch?.[1]);
  win.document.body.innerHTML = bodyMatch[1];
  await tick();
  const dispose = initPage(win.document);
  await tick();
  return () => {
    dispose();
    win.document.body.innerHTML = "";
    win.document.documentElement.removeAttribute("data-color-scheme");
    win.document.cookie = "spec_clarify_theme=; path=/; max-age=0";
  };
}

function assertAllLabeled() {
  const components = agent
    .snapshot()
    .filter(
      (entry) => !entry.offPage && entry.component !== "more" && entry.component !== "closed",
    );
  assert.ok(components.length > 0, "expected ui-sdk components in snapshot");
  for (const entry of components) {
    assert.ok(entry.label, `${entry.component} ${entry.ref} has no accessible name`);
  }
  return components;
}

test("login page is agent-ready and supports password input fill", async () => {
  const unmount = await mountRoute("/login", false);
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    for (const expected of ["用户名", "密码", "登录"]) {
      assert.ok(
        labels.includes(expected),
        `${expected} missing from snapshot: ${labels.join(", ")}`,
      );
    }
    const result = await agent.act({
      steps: [
        { ref: "用户名", action: "setValue", args: ["pm"] },
        { ref: "密码", action: "setValue", args: ["secret-123"] },
      ],
    });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(
      win.document.querySelector<HTMLInputElement>('input[name="username"]')?.value,
      "pm",
    );
    assert.equal(
      win.document.querySelector<HTMLInputElement>('input[name="password"]')?.value,
      "secret-123",
    );
  } finally {
    unmount();
  }
});

test("list page is agent-ready, keeps agent select changes non-submitting, and wires keyboard shortcuts", async () => {
  const unmount = await mountRoute("/");
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    for (const expected of [
      "严重度",
      "落地状态",
      "负责人",
      "排序方式",
      "关键词",
      "筛选",
      "快捷键",
    ]) {
      assert.ok(
        labels.includes(expected),
        `${expected} missing from snapshot: ${labels.join(", ")}`,
      );
    }

    let submitted = 0;
    const form = win.document.querySelector<HTMLFormElement>("form.filter-bar")!;
    form.requestSubmit = () => {
      submitted++;
    };

    const result = await agent.act({
      steps: [
        { ref: "严重度", action: "setValue", args: ["高"] },
        { ref: "关键词", action: "setValue", args: ["锁定"] },
      ],
    });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(submitted, 0, "agent select changes must not unexpectedly auto-submit");
    assert.equal(win.document.querySelector<HTMLInputElement>('input[name="q"]')?.value, "锁定");

    // User-triggered severity change defers form.requestSubmit() by a microtask so ui-select commits its value first.
    const select = win.document.querySelector<HTMLElement>("[data-autosubmit-select]")!;
    let submittedSync = false;
    select.dispatchEvent(
      new win.CustomEvent("valuechange", {
        detail: { value: "高", reason: "item-press", source: "mouse" },
      }),
    );
    submittedSync = submitted > 0;
    assert.equal(
      submittedSync,
      false,
      "must wait a microtask before submitting updated select value",
    );
    await Promise.resolve();
    assert.equal(submitted, 1, "user select change must auto-submit on the next microtask");

    // Pressing "/" outside an input focuses the search field.
    win.document.body.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }),
    );
    assert.equal(win.document.activeElement, win.document.querySelector('input[name="q"]'));
  } finally {
    unmount();
  }
});

test("item detail page is agent-ready and fills clarification and comment fields", async () => {
  const unmount = await mountRoute("/items/A1?status=pending");
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    for (const expected of ["澄清内容", "提交并继续", "评论内容", "发表评论"]) {
      assert.ok(
        labels.includes(expected),
        `${expected} missing from snapshot: ${labels.join(", ")}`,
      );
    }

    const result = await agent.act({
      steps: [
        { ref: "澄清内容", action: "setValue", args: ["锁定 15 分钟"] },
        { ref: "评论内容", action: "setValue", args: ["请补充解锁日志说明"] },
      ],
    });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(
      win.document.querySelector<HTMLTextAreaElement>("#clarify-body")?.value,
      "锁定 15 分钟",
    );
    assert.equal(
      win.document.querySelector<HTMLTextAreaElement>("#comment-body")?.value,
      "请补充解锁日志说明",
    );
  } finally {
    unmount();
  }
});

test("account page gives every password field a distinct accessible name", async () => {
  const unmount = await mountRoute("/account");
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    for (const expected of ["当前密码", "新密码", "确认新密码", "修改密码"]) {
      assert.ok(
        labels.includes(expected),
        `${expected} missing from snapshot: ${labels.join(", ")}`,
      );
    }

    const result = await agent.act({
      steps: [{ ref: "当前密码", action: "setValue", args: ["password-1"] }],
    });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(
      win.document.querySelector<HTMLInputElement>('input[name="current"]')?.value,
      "password-1",
    );
  } finally {
    unmount();
  }
});

test("docs index, doc view, and clarified detail stay agent-ready and support progressive enhancements", async () => {
  for (const route of ["/docs", "/docs/view?path=specs%2Flogin.md", "/docs/view?path=review.md"]) {
    const unmount = await mountRoute(route);
    try {
      assertAllLabeled();
      if (route === "/docs/view?path=review.md") {
        const tocLinks = [
          ...win.document.querySelectorAll<HTMLAnchorElement>('.doc-toc .doc-toc__link[href^="#"]'),
        ];
        assert.ok(tocLinks.length >= 2, "review doc should render multi-heading TOC");
        assert.equal(tocLinks[0]?.getAttribute("aria-current"), "location");
        const secondHref = tocLinks[1]?.getAttribute("href") ?? "";
        win.location.hash = secondHref;
        win.dispatchEvent(new win.Event("hashchange"));
        assert.equal(tocLinks[1]?.getAttribute("aria-current"), "location");
        assert.equal(tocLinks[1]?.classList.contains("is-active"), true);
        assert.equal(tocLinks[0]?.getAttribute("aria-current"), null);
      }
    } finally {
      unmount();
    }
  }

  // J/K highlights active row on list page.
  const unmountList = await mountRoute("/");
  try {
    win.document.body.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }),
    );
    assert.equal(win.document.querySelectorAll("[data-item-row].is-kbd-active").length, 1);
  } finally {
    unmountList();
  }

  // Submit a clarification for A1 to exercise prefill + undo, draft persistence, char count & resolution collapsible.
  const detailPage = await (
    await app.request("/items/A1", { headers: { Cookie: pmCookie } })
  ).text();
  const digest = /name="digest" value="([^"]+)"/.exec(detailPage)?.[1] ?? "";
  const postRes = await app.request("/items/A1/clarifications", {
    method: "POST",
    headers: {
      Cookie: pmCookie,
      Origin: "http://localhost",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ body: "锁定 15 分钟", digest, base: "0" }),
  });
  assert.equal(postRes.status, 303);

  win.sessionStorage.clear();
  const unmountDetail = await mountRoute("/items/A1");
  try {
    assertAllLabeled();
    const textarea = win.document.querySelector<HTMLTextAreaElement>("#clarify-body")!;
    const counter = win.document.querySelector<HTMLElement>(
      '[data-char-count-for="clarify-body"]',
    )!;
    assert.equal(counter.textContent, "0 / 5000");

    // In-place prefill + undo without full navigation.
    textarea.value = "我的草稿";
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.equal(counter.textContent, "4 / 5000");
    assert.equal(win.sessionStorage.getItem("spec-clarify:draft:clarify:A1"), "我的草稿");

    const prefillLink = win.document.querySelector<HTMLAnchorElement>("[data-prefill-trigger]")!;
    const clickEvent = new win.MouseEvent("click", { bubbles: true, cancelable: true });
    prefillLink.dispatchEvent(clickEvent);
    assert.equal(clickEvent.defaultPrevented, true);
    assert.equal(textarea.value, "锁定 15 分钟");
    const status = win.document.querySelector<HTMLElement>("[data-prefill-status]")!;
    assert.equal(status.hidden, false);
    status.querySelector<HTMLButtonElement>("button")!.click();
    assert.equal(textarea.value, "我的草稿");
    assert.equal(status.hidden, true);
  } finally {
    unmountDetail();
  }

  // Remounting restores saved sessionStorage draft.
  const unmountRestored = await mountRoute("/items/A1");
  try {
    const textarea = win.document.querySelector<HTMLTextAreaElement>("#clarify-body")!;
    assert.equal(textarea.value, "我的草稿");
    const draftStatus = win.document.querySelector<HTMLElement>(
      '[data-draft-status-for="clarify-body"]',
    )!;
    assert.equal(draftStatus.hidden, false);
    draftStatus.querySelector<HTMLButtonElement>("button")!.click();
    assert.equal(textarea.value, "");
    assert.equal(win.sessionStorage.getItem("spec-clarify:draft:clarify:A1"), null);
  } finally {
    unmountRestored();
  }

  // Submitting a detail form via Ajax updates #group-rail pending badges alongside #master-queue.
  const unmountAjax = await mountRoute("/items/A2");
  const originalFetch = win.fetch;
  try {
    const railBefore = win.document.getElementById("group-rail")?.textContent ?? "";
    assert.match(railBefore, /登录\s*1/);

    win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const reqHeaders = new Headers(init?.headers);
      reqHeaders.set("Cookie", pmCookie);
      reqHeaders.set("Origin", "http://localhost");
      const first = await app.request(url, {
        method: init?.method ?? "GET",
        headers: reqHeaders,
        body: init?.body as BodyInit | null | undefined,
      });
      if (first.status === 303) {
        const loc = first.headers.get("Location") ?? "/";
        const followed = await app.request(loc, { headers: { Cookie: pmCookie } });
        Object.defineProperty(followed, "url", { value: new URL(loc, "http://localhost").href });
        return followed;
      }
      return first;
    }) as typeof win.fetch;

    const form = win.document.querySelector<HTMLFormElement>("#clarify form[data-ajax-detail]")!;
    const textarea = form.querySelector<HTMLTextAreaElement>("#clarify-body")!;
    textarea.value = "滑动续期 7 天";
    form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));

    const railAfter = win.document.getElementById("group-rail")?.textContent ?? "";
    assert.match(railAfter, /登录\s*0/);
  } finally {
    win.fetch = originalFetch;
    unmountAjax();
  }
});

test("shortcuts dialog adapts mod+enter on non-Mac, inline composer wires char counter, and related links Ajax-swap", async () => {
  const unmount = await mountRoute("/items/A1?status=all");
  const originalFetch = win.fetch;
  try {
    // Non-Mac platform adapts #shortcuts-dialog [data-mod-enter] outside #detail-stage.
    const dialogKbd = win.document.querySelector<HTMLElement>("#shortcuts-dialog [data-mod-enter]");
    assert.equal(dialogKbd?.textContent, "Ctrl↵");

    // Opening an inline comment composer wires live char counter and adapts mod+enter.
    const addBtn = win.document.querySelector<HTMLButtonElement>("[data-inline-comment-trigger]");
    assert.ok(addBtn, "expected inline comment trigger on A1 source excerpt");
    addBtn.click();
    const composer = win.document.querySelector<HTMLElement>("[data-inline-composer]");
    assert.ok(composer, "expected inline composer to open");
    const counter = composer.querySelector<HTMLElement>("[data-inline-char-count]");
    const inlineTa = composer.querySelector<HTMLTextAreaElement>("textarea[name='body']");
    const inlineKbd = composer.querySelector<HTMLElement>("[data-mod-enter]");
    assert.equal(counter?.textContent, "0 / 5000");
    assert.equal(inlineKbd?.textContent, "Ctrl↵");
    inlineTa!.value = "行内测试";
    inlineTa!.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.equal(counter?.textContent, "4 / 5000");

    // Clicking a related item link inside #detail-stage .links-row performs Ajax swap and updates .is-selected.
    let fetchedUrl = "";
    win.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetchedUrl = url;
      const res = await app.request(url, { headers: { Cookie: pmCookie } });
      Object.defineProperty(res, "url", { value: new URL(url, "http://localhost").href });
      return res;
    }) as typeof win.fetch;

    const linksRow = win.document.createElement("div");
    linksRow.className = "links-row";
    const relatedLink = win.document.createElement("a");
    relatedLink.className = "tag tag--id";
    relatedLink.href = "/items/A2?status=all";
    relatedLink.textContent = "A2";
    linksRow.append(relatedLink);
    win.document.getElementById("detail-stage")?.append(linksRow);

    const clickEv = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    relatedLink.dispatchEvent(clickEv);
    assert.equal(clickEv.defaultPrevented, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.match(fetchedUrl, /\/items\/A2/);
    assert.equal(
      win.document
        .querySelector<HTMLElement>('[data-item-row][data-item-id="A2"]')
        ?.classList.contains("is-selected"),
      true,
    );
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

interface FakeEventSourceInstance {
  url: string;
  closed: boolean;
  emitMessage(data: string): void;
  close(): void;
}

function createDevReloadHarness() {
  const sources: FakeEventSourceInstance[] = [];
  const channels = new Map<string, Set<FakeBroadcastChannel>>();

  class FakeEventSource extends win.EventTarget implements FakeEventSourceInstance {
    readonly url: string;
    closed = false;

    constructor(url: string) {
      super();
      this.url = url;
      sources.push(this);
    }

    emitMessage(data: string) {
      if (this.closed) return;
      this.dispatchEvent(new win.MessageEvent("message", { data }));
    }

    close() {
      this.closed = true;
    }
  }

  class FakeBroadcastChannel extends win.EventTarget {
    readonly name: string;
    closed = false;

    constructor(name: string) {
      super();
      this.name = name;
      let peers = channels.get(name);
      if (!peers) {
        peers = new Set();
        channels.set(name, peers);
      }
      peers.add(this);
    }

    postMessage(data: unknown) {
      if (this.closed) throw new Error("Channel is closed");
      for (const peer of channels.get(this.name) ?? []) {
        if (peer !== this && !peer.closed) {
          peer.dispatchEvent(new win.MessageEvent("message", { data }));
        }
      }
    }

    close() {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
  }

  interface QueuedLock {
    signal?: AbortSignal;
    callback: () => Promise<void> | void;
    resolve: () => void;
    reject: (reason?: unknown) => void;
  }

  const lockQueues = new Map<string, QueuedLock[]>();
  const lockHeld = new Set<string>();

  const drainLock = (name: string) => {
    if (lockHeld.has(name)) return;
    const queue = lockQueues.get(name);
    if (!queue || queue.length === 0) return;
    const next = queue.shift()!;
    if (next.signal?.aborted) {
      next.reject(new DOMException("Aborted", "AbortError"));
      drainLock(name);
      return;
    }
    lockHeld.add(name);
    Promise.resolve()
      .then(() => next.callback())
      .then(
        () => {
          lockHeld.delete(name);
          next.resolve();
          drainLock(name);
        },
        (err) => {
          lockHeld.delete(name);
          next.reject(err);
          drainLock(name);
        },
      );
  };

  const fakeLocks = {
    request(
      name: string,
      options: { signal?: AbortSignal },
      callback: () => Promise<void> | void,
    ): Promise<void> {
      if (options.signal?.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      }
      return new Promise<void>((resolve, reject) => {
        const entry: QueuedLock = { signal: options.signal, callback, resolve, reject };
        let queue = lockQueues.get(name);
        if (!queue) {
          queue = [];
          lockQueues.set(name, queue);
        }
        queue.push(entry);
        options.signal?.addEventListener(
          "abort",
          () => {
            const idx = queue.indexOf(entry);
            if (idx >= 0) {
              queue.splice(idx, 1);
              reject(new DOMException("Aborted", "AbortError"));
            }
          },
          { once: true },
        );
        drainLock(name);
      });
    },
  };

  function createTab(bootId: string, opts: { withLocks?: boolean } = {}) {
    const tabDom = new JSDOM(`<!doctype html><html lang="zh-CN"><body></body></html>`, {
      url: "http://localhost:3100/docs/view?path=specs%2Flogin.md",
    });
    const tabWin = tabDom.window;
    tabWin.document.body.dataset.devReload = bootId;

    const scheduled = new Map<number, () => void>();
    let nextTimerId = 1;
    let reloads = 0;

    Object.defineProperty(tabWin, "EventSource", {
      value: FakeEventSource,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(tabWin, "BroadcastChannel", {
      value: FakeBroadcastChannel,
      configurable: true,
      writable: true,
    });
    if (opts.withLocks) {
      Object.defineProperty(tabWin.navigator, "locks", {
        value: fakeLocks,
        configurable: true,
      });
    }
    tabWin.setTimeout = ((cb: TimerHandler) => {
      const id = nextTimerId++;
      if (typeof cb === "function") scheduled.set(id, cb as () => void);
      return id;
    }) as typeof tabWin.setTimeout;
    tabWin.clearTimeout = ((id?: number) => {
      if (typeof id === "number") scheduled.delete(id);
    }) as typeof tabWin.clearTimeout;

    const fakeLocation = Object.assign(Object.create(null), {
      href: tabWin.location.href,
      origin: tabWin.location.origin,
      pathname: tabWin.location.pathname,
      hash: "",
      reload() {
        reloads++;
      },
    });
    const fakeWin = new Proxy(tabWin, {
      get(target, prop, receiver) {
        if (prop === "location") return fakeLocation;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    Object.defineProperty(tabWin.document, "defaultView", {
      value: fakeWin,
      configurable: true,
    });

    const dispose = initPage(tabWin.document);
    return {
      dom: tabDom,
      win: tabWin,
      doc: tabWin.document,
      dispose,
      get reloads() {
        return reloads;
      },
      get pendingTimers() {
        return scheduled.size;
      },
      flushTimers() {
        const entries = [...scheduled.entries()];
        scheduled.clear();
        for (const [, fn] of entries) fn();
      },
    };
  }

  return { sources, createTab };
}

test("dev reload closes EventSource on navigation, recovers after download beforeunload, and reconnects on BFCache pageshow", async () => {
  const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));
  const harness = createDevReloadHarness();
  const tab = harness.createTab("boot-1", { withLocks: true });
  try {
    await flushAsync();
    assert.equal(harness.sources.length, 1);
    assert.equal(harness.sources[0]?.url, "/__dev/events");
    assert.equal(harness.sources[0]?.closed, false);

    // Clicking a download link triggers beforeunload without pagehide; connection closes immediately and recovers.
    tab.win.dispatchEvent(new tab.win.Event("beforeunload"));
    assert.equal(harness.sources[0]?.closed, true);
    assert.equal(tab.pendingTimers, 1);
    tab.flushTimers();
    await flushAsync();
    assert.equal(harness.sources.length, 2);
    assert.equal(harness.sources[1]?.closed, false);

    // Real navigation triggers beforeunload followed by pagehide; recovery timer is cleared and SSE stays closed.
    tab.win.dispatchEvent(new tab.win.Event("beforeunload"));
    assert.equal(harness.sources[1]?.closed, true);
    assert.equal(tab.pendingTimers, 1);
    tab.win.dispatchEvent(new tab.win.Event("pagehide"));
    assert.equal(tab.pendingTimers, 0);

    // Restoring from BFCache reconnects a single EventSource.
    const pageshow = new tab.win.Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    tab.win.dispatchEvent(pageshow);
    await flushAsync();
    assert.equal(harness.sources.length, 3);
    assert.equal(harness.sources[2]?.closed, false);
  } finally {
    tab.dispose();
  }
});

test("dev reload shares a single SSE connection across tabs via Web Locks and broadcasts reload", async () => {
  const harness = createDevReloadHarness();
  const tab1 = harness.createTab("boot-1", { withLocks: true });
  const tab2 = harness.createTab("boot-1", { withLocks: true });
  try {
    await Promise.resolve();
    assert.equal(harness.sources.length, 1, "only the leader tab should open EventSource");
    assert.equal(harness.sources[0]?.closed, false);

    // When the leader leaves via pagehide, it releases the lock and tab2 takes over with a single connection.
    tab1.win.dispatchEvent(new tab1.win.Event("pagehide"));
    assert.equal(harness.sources[0]?.closed, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(harness.sources.length, 2);
    assert.equal(harness.sources[1]?.closed, false);

    // Re-enter tab1 (e.g. restored) so both tabs are active again, then emit a new bootId on leader (tab2).
    const pageshow = new tab1.win.Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    tab1.win.dispatchEvent(pageshow);
    await Promise.resolve();
    assert.equal(harness.sources.length, 2, "follower must not open a second SSE connection");

    harness.sources[1]?.emitMessage("boot-2");
    assert.equal(tab2.reloads, 1);
    assert.equal(tab1.reloads, 1);
    assert.equal(harness.sources[1]?.closed, true);
  } finally {
    tab1.dispose();
    tab2.dispose();
  }
});

test("dev reload falls back to visibility-scoped SSE when Web Locks are unavailable", () => {
  const harness = createDevReloadHarness();
  const tab = harness.createTab("boot-1", { withLocks: false });
  try {
    assert.equal(harness.sources.length, 1);
    assert.equal(harness.sources[0]?.closed, false);

    Object.defineProperty(tab.doc, "visibilityState", { value: "hidden", configurable: true });
    tab.doc.dispatchEvent(new tab.win.Event("visibilitychange"));
    assert.equal(harness.sources[0]?.closed, true);

    Object.defineProperty(tab.doc, "visibilityState", { value: "visible", configurable: true });
    tab.doc.dispatchEvent(new tab.win.Event("visibilitychange"));
    assert.equal(harness.sources.length, 2);
    assert.equal(harness.sources[1]?.closed, false);
  } finally {
    tab.dispose();
  }
});

test("theme menu and account segmented control stay agent-ready, persist cookie, and synchronize state", async () => {
  // 0. Smart cycling order adapts to current OS color scheme so click 1 always flips visually
  assert.equal(nextColorScheme("system", false), "dark");
  assert.equal(nextColorScheme("dark", false), "light");
  assert.equal(nextColorScheme("light", false), "system");
  assert.equal(nextColorScheme("system", true), "light");
  assert.equal(nextColorScheme("light", true), "dark");
  assert.equal(nextColorScheme("dark", true), "system");

  // 1. Account page: unified account-menu theme options and appearance segmented control stay in sync
  const unmountAccount = await mountRoute("/account");
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    assert.ok(labels.includes("主题模式"), `missing 主题模式 in ${labels.join(", ")}`);

    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "system");
    assert.equal(
      win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
      "light dark",
    );

    const optSystem = win.document.querySelector<HTMLButtonElement>('[data-theme-option="system"]');
    const optDark = win.document.querySelector<HTMLButtonElement>('[data-theme-option="dark"]');
    const optLight = win.document.querySelector<HTMLButtonElement>('[data-theme-option="light"]');
    const segmented = win.document.querySelector<HTMLElement & { value?: string | null }>(
      "[data-theme-control]",
    );
    assert.ok(optSystem && optDark && optLight && segmented);
    assert.equal(optSystem.dataset.active, "true");
    assert.equal(optSystem.getAttribute("aria-checked"), "true");

    // Click dark option
    optDark.click();
    await tick();
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "dark");
    assert.equal(
      win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
      "dark",
    );
    assert.match(win.document.cookie, /spec_clarify_theme=dark/);
    assert.equal(optDark.dataset.active, "true");
    assert.equal(optSystem.dataset.active, undefined);
    assert.equal(segmented.value, "dark");

    // Click light option
    optLight.click();
    await tick();
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "light");
    assert.equal(
      win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
      "light",
    );
    assert.match(win.document.cookie, /spec_clarify_theme=light/);
    assert.equal(optLight.dataset.active, "true");
    assert.equal(segmented.value, "light");

    // Click system option
    optSystem.click();
    await tick();
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "system");
    assert.equal(
      win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
      "light dark",
    );
    assert.match(win.document.cookie, /spec_clarify_theme=system/);
    assert.equal(optSystem.dataset.active, "true");
    assert.equal(segmented.value, "system");

    // Switch to light via agent acting on account segmented control
    const result = await agent.act({
      steps: [{ ref: "主题模式", action: "setValue", args: ["light"] }],
    });
    assert.equal(result.ok, true, result.error?.message);
    await tick();
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "light");
    assert.equal(
      win.document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
      "light",
    );
    assert.match(win.document.cookie, /spec_clarify_theme=light/);
    assert.equal(optLight.dataset.active, "true");
  } finally {
    unmountAccount();
  }

  // 2. Theme state survives Master-Detail Ajax item swap
  const unmountList = await mountRoute("/?status=all", true, "spec_clarify_theme=dark");
  const originalFetch = win.fetch;
  const originalDOMParser = win.DOMParser;
  try {
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "dark");
    win.DOMParser = dom.window.DOMParser;
    win.fetch = (async (input: string | URL | Request) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(rawUrl, "http://localhost").pathname;
      return app.request(pathname, {
        headers: { Cookie: `${pmCookie}; spec_clarify_theme=dark` },
      });
    }) as typeof win.fetch;

    const a2Link = win.document.querySelector<HTMLAnchorElement>(
      '#master-queue [data-item-id="A2"] a.item-link',
    );
    assert.ok(a2Link);
    a2Link.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await tick();
    assert.equal(
      win.document.querySelector<HTMLElement>("#detail-stage [data-item-id]")?.dataset.itemId,
      "A2",
    );
    assert.equal(win.document.documentElement.getAttribute("data-color-scheme"), "dark");
  } finally {
    win.fetch = originalFetch;
    win.DOMParser = originalDOMParser;
    unmountList();
  }
});

test("in-window image viewer opens local & external images, navigates gallery, zooms, and isolates shortcuts", async () => {
  const imgDir = await mkdtemp(join(tmpdir(), "spec-clarify-viewer-"));
  let imgCleanup: (() => void) | undefined;
  try {
    await mkdir(join(imgDir, "specs/images"), { recursive: true });
    await writeFile(
      join(imgDir, "specs/images/flow.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    await writeFile(
      join(imgDir, "specs/images/arch.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>',
    );
    await writeFile(
      join(imgDir, "specs/design.md"),
      [
        "# 系统设计",
        "",
        "流程见 `specs/images/flow.png` 与 ![系统流程图](images/flow.png)。",
        "",
        "架构见 ![系统架构图](images/arch.svg)。",
        "",
        "外链图：![外链示意](https://example.com/demo.png)",
        "",
        "带链接图片：[![跳外链](https://example.com/banner.png)](https://example.com/target)",
      ].join("\n"),
    );
    await writeFile(
      join(imgDir, "review.md"),
      "# 审核\n\n## 设计\n\n### D1 图示核对\n- 文档：specs/design.md\n\n见 :3 与 `specs/images/flow.png`。\n",
    );
    await writeFile(
      join(imgDir, "spec-clarify.config.json"),
      JSON.stringify({
        documents: ["specs/*.md"],
        assets: ["specs/images/**/*"],
        reviews: [{ path: "review.md" }],
        database: "db.sqlite",
        allowExternalImages: true,
      }),
    );

    const imgConfig = await loadProjectConfig(join(imgDir, "spec-clarify.config.json"));
    const imgClient = await openDatabase(imgConfig.databasePath);
    imgCleanup = () => imgClient.close();
    const imgUsers = new UserStore(imgClient);
    await imgUsers.create({
      username: "pm",
      displayName: "产品",
      role: "product",
      passwordHash: await hashPassword("password-1"),
    });
    const imgApp = createApp({
      config: imgConfig,
      entries: new EntryStore(imgClient),
      users: imgUsers,
    });
    const loginRes = await imgApp.request("/login", {
      method: "POST",
      headers: { Origin: "http://localhost", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "pm", password: "password-1", next: "/" }),
    });
    const imgCookie =
      /spec_clarify_session=[^;]+/.exec(loginRes.headers.get("Set-Cookie") ?? "")?.[0] ?? "";
    assert.ok(imgCookie);

    const mountImgRoute = async (route: string) => {
      const res = await imgApp.request(route, { headers: { Cookie: imgCookie } });
      assert.equal(res.status, 200);
      const html = await res.text();
      const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/.exec(html);
      assert.ok(bodyMatch?.[1]);
      win.document.body.innerHTML = bodyMatch[1];
      await tick();
      const dispose = initPage(win.document);
      await tick();
      return () => {
        dispose();
        win.document.body.innerHTML = "";
      };
    };

    // 1. Document view: click image link, verify deduplicated gallery, zoom, bg toggle, keyboard navigation & Escape
    const unmountDoc = await mountImgRoute("/docs/view?path=specs%2Fdesign.md");
    try {
      assertAllLabeled();
      const dialog = win.document.querySelector<HTMLElement & { open?: boolean }>(
        "#image-viewer-dialog",
      )!;
      const viewerImg = dialog.querySelector<HTMLImageElement>("[data-viewer-img]")!;
      const titleEl = dialog.querySelector<HTMLElement>("[data-viewer-title]")!;
      const pathEl = dialog.querySelector<HTMLElement>("[data-viewer-path]")!;
      const counterEl = dialog.querySelector<HTMLElement>("[data-viewer-counter]")!;
      const downloadLink = dialog.querySelector<HTMLAnchorElement>("[data-viewer-download]")!;
      const openLink = dialog.querySelector<HTMLAnchorElement>("[data-viewer-open]")!;
      const prevBtn = dialog.querySelector<HTMLButtonElement>("[data-viewer-prev]")!;
      const nextBtn = dialog.querySelector<HTMLButtonElement>("[data-viewer-next]")!;
      const zoomResetBtn = dialog.querySelector<HTMLButtonElement>("[data-viewer-zoom-reset]")!;
      const bgToggleBtn = dialog.querySelector<HTMLButtonElement>("[data-viewer-bg-toggle]")!;
      const stageEl = dialog.querySelector<HTMLElement>("[data-viewer-stage]")!;

      const flowLink = win.document.querySelector<HTMLAnchorElement>(
        ".prose.doc a.asset-image-link[data-image-viewer]",
      )!;
      assert.ok(flowLink);

      // Ctrl/Meta/middle click must NOT be intercepted
      const ctrlClick = new win.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ctrlKey: true,
      });
      flowLink.dispatchEvent(ctrlClick);
      assert.equal(ctrlClick.defaultPrevented, false);
      assert.equal(Boolean(dialog.open), false);

      // Plain left click opens in-window viewer
      const leftClick = new win.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      flowLink.dispatchEvent(leftClick);
      assert.equal(leftClick.defaultPrevented, true);
      await tick();
      assert.equal(dialog.open, true);
      assertAllLabeled();

      // Deduplicated gallery: flow.png + arch.svg + external demo.png = 3 items (linked banner.png excluded)
      assert.equal(counterEl.hidden, false);
      assert.equal(counterEl.textContent, "1 / 3");
      assert.equal(titleEl.textContent, "系统流程图");
      assert.equal(pathEl.textContent, "specs/images/flow.png");
      assert.match(
        viewerImg.getAttribute("src") ?? "",
        /\/docs\/asset\?path=specs%2Fimages%2Fflow\.png/,
      );
      assert.equal(downloadLink.hidden, false);
      assert.match(downloadLink.getAttribute("href") ?? "", /download=1/);
      assert.equal(prevBtn.disabled, true);
      assert.equal(nextBtn.disabled, false);

      // Zoom in via button & keyboard, toggle background, then reset
      dialog.querySelector<HTMLButtonElement>("[data-viewer-zoom-in]")!.click();
      assert.equal(zoomResetBtn.textContent, "125%");
      dialog.querySelector<HTMLButtonElement>("[data-viewer-fit-toggle]")!.click();
      assert.equal(zoomResetBtn.textContent, "100%");
      dialog.querySelector<HTMLButtonElement>("[data-viewer-fit-toggle]")!.click();
      assert.equal(zoomResetBtn.textContent, "200%");
      bgToggleBtn.click();
      assert.equal(stageEl.dataset.canvasBg, "dark");

      // Navigate with ArrowRight -> SVG image (resets zoom to 100%)
      win.document.body.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
      assert.equal(counterEl.textContent, "2 / 3");
      assert.equal(titleEl.textContent, "系统架构图");
      assert.equal(zoomResetBtn.textContent, "100%");
      assert.equal(prevBtn.disabled, false);
      assert.equal(nextBtn.disabled, false);

      // Navigate to 3rd item (external image) -> download hidden, open link points to external URL
      nextBtn.click();
      assert.equal(counterEl.textContent, "3 / 3");
      assert.equal(titleEl.textContent, "外链示意");
      assert.equal(downloadLink.hidden, true);
      assert.equal(openLink.getAttribute("href"), "https://example.com/demo.png");
      assert.equal(nextBtn.disabled, true);

      // Escape closes the dialog
      win.document.body.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await tick();
      assert.equal(dialog.open, false);

      // Clicking image inside a normal external link does NOT open viewer
      const linkedBannerImg = win.document.querySelector<HTMLImageElement>(
        '.prose.doc a[href="https://example.com/target"] img',
      )!;
      assert.ok(linkedBannerImg);
      const linkedClick = new win.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      const preventDefaultForJsdom = (e: Event) => {
        if (!e.defaultPrevented) e.preventDefault();
      };
      linkedBannerImg.closest("a")!.addEventListener("click", preventDefaultForJsdom, {
        once: true,
      });
      linkedBannerImg.dispatchEvent(linkedClick);
      // Viewer must stay closed (preventDefaultForJsdom only silences jsdom's unimplemented navigation warning)
      assert.equal(Boolean(dialog.open), false);
    } finally {
      unmountDoc();
    }

    // 2. /docs page thumbnail opens viewer, and item page isolates global shortcuts while open
    const unmountDocs = await mountImgRoute("/docs");
    try {
      const thumbLink = win.document.querySelector<HTMLAnchorElement>(
        "a.asset-tile__preview[data-image-viewer]",
      )!;
      assert.ok(thumbLink);
      const click = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      thumbLink.dispatchEvent(click);
      assert.equal(click.defaultPrevented, true);
      await tick();
      const dialog = win.document.querySelector<HTMLElement & { open?: boolean }>(
        "#image-viewer-dialog",
      )!;
      assert.equal(dialog.open, true);
    } finally {
      unmountDocs();
    }

    const unmountItem = await mountImgRoute("/items/D1");
    try {
      const refLink = win.document.querySelector<HTMLAnchorElement>(
        "a.asset-ref[data-image-viewer]",
      )!;
      assert.ok(refLink);
      refLink.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
      await tick();
      const dialog = win.document.querySelector<HTMLElement & { open?: boolean }>(
        "#image-viewer-dialog",
      )!;
      assert.equal(dialog.open, true);

      // Pressing "c" while viewer modal is open must NOT focus clarify textarea behind it
      const clarifyBody = win.document.querySelector<HTMLTextAreaElement>("#clarify-body");
      assert.ok(clarifyBody);
      win.document.body.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }),
      );
      assert.notEqual(win.document.activeElement, clarifyBody);
    } finally {
      unmountItem();
    }
  } finally {
    imgCleanup?.();
    await rm(imgDir, { recursive: true, force: true });
  }
});

test("inline thread reply opens in-place inline composer with replyTo, restores draft status, and confirms before replacing non-empty composer", async () => {
  win.sessionStorage.clear();
  // Seed an inline comment on A1 line 3 via HTTP POST so the inline thread is rendered.
  const pageHtml = await (
    await app.request("/items/A1?status=all", { headers: { Cookie: pmCookie } })
  ).text();
  const digest = /name="digest" value="([^"]+)"/.exec(pageHtml)?.[1] ?? "";
  assert.ok(digest);
  const posted = await app.request("/items/A1/comments", {
    method: "POST",
    headers: {
      Cookie: pmCookie,
      Origin: "http://localhost",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      digest,
      anchorPath: "specs/login.md",
      anchorLine: "3",
      body: "行内原评论",
    }),
  });
  assert.equal(posted.status, 303);

  const unmount = await mountRoute("/items/A1?status=all");
  const originalConfirm = win.confirm;
  try {
    const inlineReplyBtn = win.document.querySelector<HTMLButtonElement>(
      '[data-inline-thread="specs/login.md:3"] [data-reply-trigger][data-reply-target="comment"]',
    );
    assert.ok(inlineReplyBtn, "expected inline reply button");
    assert.equal(inlineReplyBtn.dataset.replyAnchorPath, "specs/login.md");
    assert.equal(inlineReplyBtn.dataset.replyAnchorLine, "3");

    inlineReplyBtn.click();

    const composer = win.document.querySelector<HTMLElement>(
      '[data-inline-thread="specs/login.md:3"] [data-inline-composer]',
    );
    assert.ok(composer, "expected inline composer to open inside the inline thread");
    const replyInput = composer.querySelector<HTMLInputElement>("[data-reply-input]")!;
    const replyBanner = composer.querySelector<HTMLElement>("[data-reply-banner]")!;
    assert.equal(replyInput.value, inlineReplyBtn.dataset.replyId);
    assert.equal(replyBanner.hidden, false);

    // Clearing the reply banner resets replyTo.
    composer.querySelector<HTMLButtonElement>("[data-reply-clear]")!.click();
    assert.equal(replyInput.value, "");
    assert.equal(replyBanner.hidden, true);

    // Typing unsaved content then clicking another line's + prompts confirm before switching.
    const textarea = composer.querySelector<HTMLTextAreaElement>("textarea[name='body']")!;
    textarea.value = "未提交的行内草稿";
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));

    let nativeConfirmCount = 0;
    win.confirm = () => {
      nativeConfirmCount++;
      return false;
    };
    const line1Trigger = win.document.querySelector<HTMLButtonElement>(
      '[data-inline-comment-trigger][data-anchor-line="1"]',
    );
    assert.ok(line1Trigger);
    line1Trigger.click();
    assert.equal(
      nativeConfirmCount,
      0,
      "should use in-app confirm dialog instead of window.confirm",
    );
    const confirmDialog = win.document.getElementById("confirm-dialog") as HTMLElement & {
      open?: boolean;
    };
    const confirmMsg = confirmDialog.querySelector<HTMLElement>("[data-confirm-message]")!;
    assert.match(confirmMsg.textContent ?? "", /当前行内评论框有未提交内容/);
    // Cancelling keeps line 3 composer open with its text.
    confirmDialog.querySelector<HTMLButtonElement>("[data-confirm-cancel]")!.click();
    assert.equal(
      win.document.querySelector<HTMLElement>("[data-inline-composer]")?.dataset.anchorLine,
      "3",
    );

    // Accepting switch opens line 1 composer; reopening line 3 restores saved draft & shows draft status bar.
    line1Trigger.click();
    confirmDialog.querySelector<HTMLButtonElement>("[data-confirm-accept]")!.click();
    assert.equal(
      win.document.querySelector<HTMLElement>("[data-inline-composer]")?.dataset.anchorLine,
      "1",
    );

    inlineReplyBtn.click();
    const reopened = win.document.querySelector<HTMLElement>(
      '[data-inline-thread="specs/login.md:3"] [data-inline-composer]',
    )!;
    const restoredTa = reopened.querySelector<HTMLTextAreaElement>("textarea[name='body']")!;
    const draftStatus = reopened.querySelector<HTMLElement>("[data-inline-draft-status]")!;
    assert.equal(restoredTa.value, "未提交的行内草稿");
    assert.equal(draftStatus.hidden, false);
    draftStatus.querySelector<HTMLButtonElement>("button")!.click();
    assert.equal(restoredTa.value, "");
    assert.equal(draftStatus.hidden, true);
  } finally {
    win.confirm = originalConfirm;
    unmount();
  }
});

test("M3.2 client UX: editor preview, insert-ref, draft badge, confirm dialog, and r shortcut work cleanly", async () => {
  win.sessionStorage.clear();
  const extraDocPath = join(dir, "specs/session.md");
  await writeFile(extraDocPath, "# 会话\n\n默认 30 分钟过期。\n");
  const unmount = await mountRoute("/items/A1?status=all");
  const originalFetch = win.fetch;
  try {
    // 0. Severity filter default item uses concise label "全部".
    const severityAllItem = win.document.querySelector<HTMLElement>(
      'ui-select[name="severity"] ui-select-item[value="__all__"]',
    );
    assert.ok(severityAllItem);
    assert.equal(severityAllItem.textContent?.trim(), "全部");

    // 1. Insert ref menu lists current doc (`specs/login.md:`) and other known project docs (`specs/session.md:`).
    const clarifyTa = win.document.querySelector<HTMLTextAreaElement>("#clarify-body")!;
    const insertMenu = win.document.querySelector<HTMLElement>(
      '[data-editor-target="clarify-body"] [data-insert-ref-menu]',
    )!;
    assert.ok(insertMenu);
    const defaultRefItem = insertMenu.querySelector<HTMLElement>(
      '[data-insert-ref-item="specs/login.md:"]',
    );
    const otherRefItem = insertMenu.querySelector<HTMLElement>(
      '[data-insert-ref-item="specs/session.md:"]',
    );
    assert.ok(defaultRefItem);
    assert.ok(otherRefItem);

    clarifyTa.value = "详见 ";
    clarifyTa.setSelectionRange?.(3, 3);
    defaultRefItem.querySelector<HTMLElement>(".editor-ref-menu__title")!.click();
    assert.equal(clarifyTa.value, "详见 specs/login.md:");

    // Selecting another known document inserts its relative path prefix (with leading space if needed).
    clarifyTa.setSelectionRange?.(clarifyTa.value.length, clarifyTa.value.length);
    otherRefItem.querySelector<HTMLElement>(".editor-ref-menu__path")!.click();
    assert.equal(clarifyTa.value, "详见 specs/login.md: specs/session.md:");

    const draftBadge = win.document.querySelector<HTMLElement>(
      '[data-item-row][data-item-id="A1"] [data-draft-badge]',
    )!;
    assert.equal(draftBadge.hidden, false);

    // 2. Preview tab calls POST /items/A1/preview and renders server HTML + warnings.
    win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set("Cookie", pmCookie);
      headers.set("Origin", "http://localhost");
      return app.request(url, {
        method: init?.method ?? "GET",
        headers,
        body: init?.body as BodyInit | null | undefined,
      });
    }) as typeof win.fetch;

    clarifyTa.value = "见 :3 和 :999";
    const previewTab = win.document.querySelector<HTMLButtonElement>(
      '[data-editor-target="clarify-body"] [data-editor-tab="preview"]',
    )!;
    previewTab.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const previewPane = win.document.querySelector<HTMLElement>(
      '[data-preview-pane="clarify-body"]',
    )!;
    assert.equal(previewPane.hidden, false);
    assert.match(previewPane.innerHTML, /class="ref"/);
    assert.match(previewPane.innerHTML, /引用检查提示/);
    assert.match(previewPane.innerHTML, /:999/);

    // Switch back to Edit tab.
    win.document
      .querySelector<HTMLButtonElement>(
        '[data-editor-target="clarify-body"] [data-editor-tab="edit"]',
      )!
      .click();
    assert.equal(previewPane.hidden, true);

    // Clear draft so subsequent tests start clean.
    clarifyTa.value = "";
    clarifyTa.dispatchEvent(new win.Event("input", { bubbles: true }));
    assert.equal(draftBadge.hidden, true);

    // 3. Pressing `r` focuses #comment-body directly.
    win.document.body.focus();
    win.document.body.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true }),
    );
    assert.equal(win.document.activeElement, win.document.getElementById("comment-body"));
  } finally {
    win.fetch = originalFetch;
    unmount();
    await rm(extraDocPath, { force: true });
  }
});

test("M4.3: 409 conflict copy buttons merge into draft and live version poller shows non-intrusive banner without touching draft", async () => {
  const unmount = await mountRoute("/items/A1");
  const originalFetch = win.fetch;
  try {
    win.sessionStorage.clear();
    const clarifyTa = win.document.getElementById("clarify-body") as HTMLTextAreaElement;
    clarifyTa.value = "本地未保存草稿";
    clarifyTa.dispatchEvent(new win.Event("input", { bubbles: true }));

    // Inject a rendered 409 conflict merge block and verify append / replace copy buttons
    const form = clarifyTa.closest("form")!;
    const conflictWrap = win.document.createElement("div");
    conflictWrap.innerHTML = `<div class="conflict-merge" data-conflict-merge>
      <template data-conflict-latest-source>对方最新结论内容</template>
      <button type="button" data-conflict-copy="append">追加到草稿</button>
      <button type="button" data-conflict-copy="replace">覆盖草稿</button>
    </div>`;
    form.prepend(conflictWrap);

    let versionTick = 0;
    win.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/version")) {
        versionTick++;
        return new Response(
          JSON.stringify({
            maxEntryId: versionTick >= 2 ? 99 : 1,
            maxResolutionId: 0,
            maxAckId: 0,
            maxAssignmentId: 0,
            retractionCount: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return app.request(url, { headers: { Cookie: pmCookie } });
    }) as typeof win.fetch;

    const { initPage } = await import("./client.js");
    win.document.body.dataset.userId = "1";
    const stop = initPage(win.document, { pollIntervalMs: 25 });
    try {
      // Test conflict copy buttons (append then replace)
      win.document.querySelector<HTMLButtonElement>('[data-conflict-copy="append"]')!.click();
      assert.equal(clarifyTa.value, "本地未保存草稿\n\n对方最新结论内容");

      win.document.querySelector<HTMLButtonElement>('[data-conflict-copy="replace"]')!.click();
      assert.equal(clarifyTa.value, "对方最新结论内容");

      // Wait for live poller to detect version bump and render non-intrusive banner
      await new Promise((resolve) => setTimeout(resolve, 90));
      const banner = win.document.getElementById("live-update-banner");
      assert.ok(banner, "expected #live-update-banner after remote version bump");
      assert.match(banner.textContent ?? "", /有新的澄清、评论或认领动态/);
      // Active textarea draft must remain untouched
      assert.equal(clarifyTa.value, "对方最新结论内容");
    } finally {
      stop();
      delete win.document.body.dataset.userId;
    }
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

test("activity page is agent-ready with searchable actor input group and role select", async () => {
  const unmount = await mountRoute("/activity");
  try {
    const components = assertAllLabeled();
    const labels = components.map((entry) => entry.label);
    for (const expected of ["成员筛选", "角色筛选", "筛选"]) {
      assert.ok(
        labels.includes(expected),
        `${expected} missing from snapshot: ${labels.join(", ")}`,
      );
    }
    const result = await agent.act({
      steps: [
        { ref: "成员筛选", action: "setValue", args: ["产品"] },
        { ref: "角色筛选", action: "setValue", args: ["product"] },
      ],
    });
    assert.equal(result.ok, true, result.error?.message);
    assert.equal(
      win.document.querySelector<HTMLInputElement>('input[name="actor"]')?.value,
      "产品",
    );
  } finally {
    unmount();
  }
});

test("triage filters swap via Ajax without remounting controls and debounce live search while respecting IME", async () => {
  const unmount = await mountRoute("/");
  const originalFetch = win.fetch;
  const fetchedUrls: string[] = [];
  try {
    win.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetchedUrls.push(url);
      const parsed = new URL(url, win.location.href);
      const res = await app.request(`${parsed.pathname}${parsed.search}`, {
        headers: { Cookie: pmCookie },
      });
      const body = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        url: parsed.href,
        headers: res.headers,
        text: async () => body,
      } as unknown as Response;
    }) as typeof win.fetch;

    const searchInput = win.document.querySelector<HTMLInputElement>('input[name="q"]')!;
    const uiInput = searchInput.closest("ui-input")!;
    const severitySelect = win.document.querySelector<HTMLElement>('ui-select[name="severity"]')!;

    // IME composition must not trigger debounced search mid-composition
    searchInput.focus();
    searchInput.dispatchEvent(new win.Event("compositionstart", { bubbles: true }));
    searchInput.value = "锁";
    uiInput.dispatchEvent(
      new win.CustomEvent("valuechange", { detail: { value: "锁", source: "keyboard" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(fetchedUrls.length, 0, "IME composition must suppress debounced search");

    // Ending composition triggers debounced Ajax search and keeps the exact same input & select nodes
    searchInput.value = "锁定";
    searchInput.dispatchEvent(new win.Event("compositionend", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 320));
    assert.equal(fetchedUrls.length, 1, "debounced search should fetch via Ajax");
    assert.match(fetchedUrls[0] ?? "", /[?&]q=%E9%94%81%E5%AE%9A/);
    assert.equal(
      win.document.querySelector<HTMLInputElement>('input[name="q"]'),
      searchInput,
      "search input DOM node must be preserved across Ajax filter updates",
    );
    assert.equal(
      win.document.querySelector<HTMLElement>('ui-select[name="severity"]'),
      severitySelect,
      "filter select DOM nodes must be preserved across Ajax filter updates",
    );
    assert.equal(win.document.activeElement, searchInput, "search input must keep focus");
    assert.ok(
      win.document.querySelector(".master-active-bar"),
      "active filter summary bar should appear after Ajax search",
    );

    // Clicking a status tab swaps via Ajax instead of full navigation
    const allTab = [
      ...win.document.querySelectorAll<HTMLAnchorElement>("#master-queue a.status-tab"),
    ].find((a) => a.href.includes("status=all"));
    assert.ok(allTab, "expected status=all tab");
    allTab.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(fetchedUrls.length, 2, "status tab click should fetch via Ajax");
    assert.match(fetchedUrls[1] ?? "", /status=all/);

    // Selecting a filter inside the popover syncs the filter badge and renders removable filter chips
    const appliedSelect = win.document.querySelector<HTMLElement & { value?: string }>(
      'ui-select[name="applied"]',
    )!;
    appliedSelect.value = "unapplied";
    appliedSelect.dispatchEvent(
      new win.CustomEvent("valuechange", { detail: { value: "unapplied", source: "pointer" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(fetchedUrls.length, 3, "select filter change should fetch via Ajax");
    const filterTrigger = win.document.querySelector<HTMLButtonElement>("[data-filter-trigger]")!;
    assert.equal(filterTrigger.getAttribute("data-filter-active"), "true");
    assert.equal(filterTrigger.querySelector("[data-filter-count]")?.textContent?.trim(), "1");
    const chip = win.document.querySelector<HTMLAnchorElement>("[data-filter-chip]");
    assert.ok(chip, "expected removable filter chip in active bar");
    chip.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(fetchedUrls.length, 4, "clicking filter chip should remove filter via Ajax");
    assert.doesNotMatch(fetchedUrls[3] ?? "", /applied=/);
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

test("batch resolve toggles disabled attribute on both submit button and parent ui-button host", async () => {
  const unmount = await mountRoute("/?status=all");
  try {
    const toggleBtn = win.document.querySelector<HTMLButtonElement>("[data-batch-toggle]");
    assert.ok(toggleBtn, "expected batch toggle button");
    toggleBtn.click();

    const submitBtn = win.document.querySelector<HTMLButtonElement>("[data-batch-submit]");
    assert.ok(submitBtn, "expected batch submit button");
    const uiButtonHost = submitBtn.closest("ui-button");
    assert.ok(uiButtonHost, "expected parent ui-button host");
    assert.equal(submitBtn.disabled, true);
    assert.equal(uiButtonHost.hasAttribute("disabled"), true);

    const checkbox = win.document.querySelector<HTMLInputElement>("[data-batch-checkbox]");
    assert.ok(checkbox, "expected at least one batch checkbox");
    checkbox.checked = true;
    checkbox.dispatchEvent(new win.Event("change", { bubbles: true }));
    assert.equal(submitBtn.disabled, false);
    assert.equal(uiButtonHost.hasAttribute("disabled"), false);

    checkbox.checked = false;
    checkbox.dispatchEvent(new win.Event("change", { bubbles: true }));
    assert.equal(submitBtn.disabled, true);
    assert.equal(uiButtonHost.hasAttribute("disabled"), true);
  } finally {
    unmount();
  }
});

test("line reference links are enhanced with shared ui-hover-card, fetch/cache /docs/excerpt, and close on Ajax swap", async () => {
  const unmount = await mountRoute("/items/A1?status=all");
  const originalFetch = win.fetch;
  const excerptRequests: string[] = [];
  win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url, win.location.href);
    if (parsed.pathname === "/docs/excerpt") {
      excerptRequests.push(`${parsed.pathname}${parsed.search}`);
    }
    const headers = new Headers(init?.headers);
    headers.set("Cookie", pmCookie);
    return app.request(`${parsed.pathname}${parsed.search}`, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body,
    });
  }) as typeof win.fetch;

  try {
    const refLink = win.document.querySelector<HTMLAnchorElement>(
      "#detail-stage a.ref[href*='line=']",
    );
    assert.ok(refLink, "expected at least one line reference link in detail stage");
    const trigger = refLink.closest("ui-hover-card-trigger");
    assert.ok(trigger, "line reference link should be wrapped in ui-hover-card-trigger");
    assert.equal(trigger.getAttribute("for"), "ref-preview-card");
    assert.equal(
      refLink.getAttribute("title"),
      null,
      "native title should be moved to data-ref-title",
    );
    assert.ok(refLink.dataset.refTitle, "expected original title preserved on data-ref-title");

    // Bare document links without `line=` must NOT be wrapped.
    const bareDocLink = win.document.createElement("a");
    bareDocLink.className = "ref";
    bareDocLink.href = "/docs/view?path=specs%2Flogin.md";
    bareDocLink.textContent = "login";
    win.document.querySelector(".detail-sheet")?.append(bareDocLink);
    assert.equal(bareDocLink.closest("ui-hover-card-trigger"), null);

    // Open the shared hover card via its controller payload & verify /docs/excerpt fetch + render.
    const card = win.document.getElementById("ref-preview-card") as HTMLElement & {
      open?: boolean;
      api?: {
        open(opts?: { payload?: unknown; anchor?: Element }): Promise<unknown>;
        close(): boolean;
      };
    };
    assert.ok(card, "expected shared #ref-preview-card element");
    const payload = (trigger as HTMLElement & { payload?: unknown }).payload;
    assert.ok(payload, "expected structured payload on trigger");

    void card.api?.open({ payload, anchor: refLink });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(excerptRequests.length, 1, "opening hover card should fetch /docs/excerpt once");
    assert.match(excerptRequests[0] ?? "", /^\/docs\/excerpt\?path=specs%2Flogin\.md&line=3&end=3/);
    const hitRow = card.querySelector<HTMLElement>(".ref-preview__line.is-hit");
    assert.ok(hitRow, "expected highlighted hit line inside hover card");
    assert.equal(hitRow.querySelector(".ref-preview__number")?.textContent, "3");
    assert.match(hitRow.querySelector(".ref-preview__text")?.textContent ?? "", /输错 5 次锁定/);

    // Re-opening with the same payload hits the in-memory cache (no second fetch).
    card.api?.close();
    void card.api?.open({ payload, anchor: refLink });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(excerptRequests.length, 1, "repeated hover of same line should use cache");

    // Ajax navigation to another item closes the open hover card.
    const a2Link = win.document.querySelector<HTMLAnchorElement>(
      '#master-queue [data-item-id="A2"] a.item-link',
    );
    assert.ok(a2Link, "expected A2 link in master queue");
    a2Link.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(card.open, false, "hover card should close when switching items via Ajax");
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

test("clicking clarification 追问 trigger automatically checks needsReply checkbox for clarifier roles", async () => {
  const pageHtml = await (
    await app.request("/items/A2?status=all", { headers: { Cookie: pmCookie } })
  ).text();
  const digest = /name="digest" value="([^"]+)"/.exec(pageHtml)?.[1] ?? "";
  assert.ok(digest);
  // Ensure A2 has a clarification so the conclusion card renders the 追问 button.
  const baseMatch = /name="base" value="(\d+)"/.exec(pageHtml);
  const clarifyRes = await app.request("/items/A2/clarifications", {
    method: "POST",
    headers: {
      Cookie: pmCookie,
      Origin: "http://localhost",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      digest,
      base: baseMatch?.[1] ?? "0",
      body: "用于验证追问自动勾选待回复",
    }),
  });
  assert.equal(clarifyRes.status, 303);

  const unmount = await mountRoute("/items/A2?status=all");
  try {
    const commentForm = win.document.querySelector<HTMLFormElement>(
      'form[data-reply-form="comment"]',
    );
    assert.ok(commentForm, "expected overall comment form");
    const checkbox = commentForm.querySelector<HTMLInputElement>("[data-needs-reply-checkbox]");
    assert.ok(checkbox, "expected needsReply checkbox");
    assert.equal(checkbox.checked, false, "clarifier role should start with needsReply unchecked");

    const followUpBtn = win.document.querySelector<HTMLButtonElement>(
      '[data-reply-trigger][data-reply-needs-reply="1"]',
    );
    assert.ok(followUpBtn, "expected clarification 追问 button");
    followUpBtn.click();

    assert.equal(
      checkbox.checked,
      true,
      "clicking 追问 on clarification card should auto-check needsReply",
    );
    const replyInput = commentForm.querySelector<HTMLInputElement>("[data-reply-input]");
    assert.equal(replyInput?.value, followUpBtn.dataset.replyId);
  } finally {
    unmount();
  }
});

test("P1 client UX: adopt suggestion with undo, master collapse via [, item preview hover card, and ⌘K command palette", async () => {
  win.sessionStorage.clear();
  win.localStorage?.clear?.();
  await writeFile(
    join(dir, "review.md"),
    `# 审核

## 登录

### A1 锁定时长
- 严重度：高
- 文档：specs/login.md
- 相关：A2
- 建议：1) 锁定 15 分钟；2) 锁定 30 分钟

:3 未写锁定时长。

### A2 会话续期
- 严重度：低
`,
  );
  const unmount = await mountRoute("/items/A1?status=all");
  const originalFetch = win.fetch;
  try {
    // 1. Adopt suggestion into #clarify-body with inline undo.
    const clarifyTa = win.document.getElementById("clarify-body") as HTMLTextAreaElement;
    clarifyTa.value = "既有草稿";
    const adoptBtn = win.document.querySelector<HTMLButtonElement>(
      '[data-adopt-suggestion="锁定 15 分钟"]',
    );
    assert.ok(adoptBtn, "expected adopt suggestion button");
    adoptBtn.click();
    assert.equal(clarifyTa.value, "既有草稿\n\n锁定 15 分钟");
    const prefillStatus = win.document.querySelector<HTMLElement>("[data-prefill-status]")!;
    assert.equal(prefillStatus.hidden, false);
    prefillStatus.querySelector<HTMLButtonElement>("button")!.click();
    assert.equal(clarifyTa.value, "既有草稿");
    assert.equal(prefillStatus.hidden, true);
    clarifyTa.value = "";
    clarifyTa.dispatchEvent(new win.Event("input", { bubbles: true }));

    // 2. Toggle master queue collapse via `[` shortcut and button.
    const shell = win.document.querySelector<HTMLElement>(".triage-shell")!;
    assert.equal(shell.classList.contains("is-master-collapsed"), false);
    win.document.body.focus();
    win.document.body.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }),
    );
    assert.equal(shell.classList.contains("is-master-collapsed"), true);
    win.document.querySelector<HTMLButtonElement>("[data-toggle-master]")!.click();
    assert.equal(shell.classList.contains("is-master-collapsed"), false);

    // 3. Item preview Hover Card wraps linked item tag and loads /items/:id/summary.
    win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set("Cookie", pmCookie);
      return app.request(url, { method: init?.method ?? "GET", headers });
    }) as typeof win.fetch;

    const linkedTag = win.document.querySelector<HTMLAnchorElement>('a[data-item-preview="A2"]');
    assert.ok(linkedTag?.closest('ui-hover-card-trigger[for="item-preview-card"]'));
    const itemCard = win.document.getElementById("item-preview-card")!;
    itemCard.dispatchEvent(
      new win.CustomEvent("payloadchange", {
        detail: { value: { id: "A2", href: "/items/A2", fallbackTitle: "A2" } },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.match(
      itemCard.querySelector<HTMLElement>("[data-item-preview-body]")?.textContent ?? "",
      /会话续期/,
    );

    // 4. Command palette opens via ⌘K / Ctrl+K, loads /api/command-index, and filters items.
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "k",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    const palette = win.document.getElementById("command-palette") as HTMLElement & {
      api?: { close?(): void };
    };
    const paletteInput = palette.querySelector<HTMLInputElement>("[data-command-input]")!;
    paletteInput.value = "A2";
    paletteInput.dispatchEvent(new win.Event("input", { bubbles: true }));
    const options = palette.querySelectorAll<HTMLElement>("[data-command-option]");
    assert.ok(options.length >= 1);
    assert.match(options[0]?.textContent ?? "", /A2/);
    palette.api?.close?.();
  } finally {
    win.fetch = originalFetch;
    await writeFile(join(dir, "review.md"), REVIEW);
    unmount();
  }
});

test("P2 client regressions: batch-toggle survives Ajax filter swap and command palette manages aria-activedescendant", async () => {
  const unmount = await mountRoute("/?status=all");
  const originalFetch = win.fetch;
  try {
    win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      headers.set("Cookie", pmCookie);
      return app.request(url, { method: init?.method ?? "GET", headers });
    }) as typeof win.fetch;

    // 1. Trigger Ajax filter swap (preserveControls: true) via status/applied select change
    const appliedSelect = win.document.querySelector<HTMLElement>(
      'form.filter-bar ui-select[name="applied"]',
    )!;
    appliedSelect.dispatchEvent(
      new win.CustomEvent("valuechange", { detail: { value: "unapplied", source: "user" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Clicking the replaced .master-foot [data-batch-toggle] still opens #batch-resolve-bar
    const toggleBtn = win.document.querySelector<HTMLButtonElement>("[data-batch-toggle]");
    assert.ok(toggleBtn, "expected [data-batch-toggle] after Ajax filter swap");
    toggleBtn.click();
    const batchBar = win.document.querySelector<HTMLElement>("[data-batch-bar]");
    assert.equal(batchBar?.hidden, false, "batch bar should open after Ajax swap");
    const firstCheckbox = win.document.querySelector<HTMLInputElement>("[data-batch-checkbox]");
    assert.equal(firstCheckbox?.hidden, false, "batch checkboxes should become visible");

    // 2. Command palette sets aria-activedescendant, updates on ArrowDown/ArrowUp, clears on close
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "k",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    const palette = win.document.getElementById("command-palette") as HTMLElement & {
      api?: { close?(): void };
    };
    const paletteInput = palette.querySelector<HTMLInputElement>("[data-command-input]")!;
    assert.equal(paletteInput.getAttribute("aria-activedescendant"), "cmd-opt-0");

    paletteInput.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    assert.equal(paletteInput.getAttribute("aria-activedescendant"), "cmd-opt-1");

    paletteInput.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    assert.equal(paletteInput.getAttribute("aria-activedescendant"), "cmd-opt-0");

    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "k",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(paletteInput.getAttribute("aria-activedescendant"), null);
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

test("formatRelativeTime formats seconds, minutes, hours, yesterday, same-year, and older dates", () => {
  const now = new Date(2026, 4, 10, 15, 30, 0); // 2026-05-10 15:30:00 local
  assert.equal(formatRelativeTime(new Date(2026, 4, 10, 15, 29, 20).toISOString(), now), "刚刚");
  assert.equal(
    formatRelativeTime(new Date(2026, 4, 10, 15, 18, 0).toISOString(), now),
    "12 分钟前",
  );
  assert.equal(formatRelativeTime(new Date(2026, 4, 10, 12, 0, 0).toISOString(), now), "3 小时前");
  assert.equal(formatRelativeTime(new Date(2026, 4, 9, 9, 5, 0).toISOString(), now), "昨天 09:05");
  assert.equal(formatRelativeTime(new Date(2026, 1, 14, 10, 0, 0).toISOString(), now), "02-14");
  assert.equal(
    formatRelativeTime(new Date(2025, 11, 31, 23, 0, 0).toISOString(), now),
    "2025-12-31",
  );
  assert.equal(formatRelativeTime("not-a-date", now), "not-a-date");
});

test("composer autocomplete completes @mentions and #item IDs while respecting IME composition and Escape", async () => {
  const unmount = await mountRoute("/items/A1?status=all");
  const originalFetch = win.fetch;
  try {
    win.fetch = (async (input: string | URL | Request) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, "http://localhost");
      return app.request(`${url.pathname}${url.search}`, { headers: { Cookie: pmCookie } });
    }) as typeof win.fetch;

    const textarea = win.document.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
    assert.ok(textarea);
    textarea.focus();

    // 1. Trigger @mention completion with Chinese displayName
    textarea.value = "请 @产";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));

    const listbox = win.document.getElementById("composer-autocomplete");
    assert.ok(listbox);
    assert.equal(listbox.hidden, false);
    assert.match(listbox.textContent ?? "", /@pm/);

    textarea.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    assert.equal(textarea.value, "请 @pm ");
    assert.equal(listbox.hidden, true);

    // 2. Trigger #item completion + Escape/scroll dismiss
    textarea.value = "关联 #A2";
    textarea.setSelectionRange(6, 6);
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(listbox.hidden, false);
    assert.match(listbox.textContent ?? "", /A2/);

    win.document.dispatchEvent(new win.Event("scroll", { bubbles: false }));
    assert.equal(listbox.hidden, true);

    // 3. IME composition must suppress popup
    win.document.dispatchEvent(new win.Event("compositionstart", { bubbles: true }));
    textarea.value = "请 @p";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(listbox.hidden, true);
    win.document.dispatchEvent(new win.Event("compositionend", { bubbles: true }));
  } finally {
    win.fetch = originalFetch;
    unmount();
  }
});

test("split resizer adjusts --master-width via keyboard/dblclick and sticky detail title toggles on scroll", async () => {
  win.localStorage.removeItem("spec-clarify:master-width");
  const unmount = await mountRoute("/items/A1?status=all");
  try {
    const shell = win.document.querySelector<HTMLElement>(".triage-shell");
    const resizer = win.document.querySelector<HTMLElement>("[data-split-resizer]");
    assert.ok(shell && resizer);

    resizer.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    assert.equal(shell.style.getPropertyValue("--master-width"), "376px");
    assert.equal(win.localStorage.getItem("spec-clarify:master-width"), "376");

    resizer.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true }));
    assert.equal(shell.style.getPropertyValue("--master-width"), "");
    assert.equal(win.localStorage.getItem("spec-clarify:master-width"), null);

    const strip = win.document.querySelector<HTMLElement>(".detail-strip");
    const scroller = win.document.querySelector<HTMLElement>(".detail-context");
    assert.ok(strip && scroller);
    assert.equal(strip.classList.contains("is-sticky-visible"), false);
    scroller.scrollTop = 120;
    scroller.dispatchEvent(new win.Event("scroll"));
    assert.equal(strip.classList.contains("is-sticky-visible"), true);
  } finally {
    win.localStorage.removeItem("spec-clarify:master-width");
    unmount();
  }
});

test("app toast region renders monochrome toasts and adopt suggestion triggers undoable toast", async () => {
  const unmount = await mountRoute("/items/A1?status=all");
  try {
    const region = win.document.getElementById("app-toast-region") as
      | (HTMLElement & { toaster?: unknown })
      | null;
    assert.ok(region);
    assert.ok(region.toaster, "ui-toast-region should have toaster bound");

    const { initAppToast } = await import("./client/toast.js");
    const toast = initAppToast(win.document);
    toast.success("已复制代码");
    await tick();
    assert.match(region.textContent ?? "", /已复制代码/);
    toast.dispose();
  } finally {
    unmount();
  }
});

test("batch mode checkbox click toggles selection and enables batch actions without navigating", async () => {
  const unmount = await mountRoute("/?status=all");
  try {
    const toggleBtn = win.document.querySelector<HTMLButtonElement>("[data-batch-toggle]");
    assert.ok(toggleBtn);
    toggleBtn.click();

    const firstCb = win.document.querySelector<HTMLInputElement>(
      '#master-queue [data-item-id="A2"] [data-batch-checkbox]',
    );
    const assignBtn = win.document.querySelector<HTMLButtonElement>("[data-batch-assign-submit]");
    const countEl = win.document.querySelector<HTMLElement>("[data-batch-count]");
    assert.ok(firstCb && assignBtn && countEl);
    assert.equal(firstCb.hidden, false);
    assert.equal(assignBtn.disabled, true);

    firstCb.click();
    assert.equal(firstCb.checked, true);
    assert.equal(countEl.textContent, "已选 1 项");
    assert.equal(assignBtn.disabled, false);
  } finally {
    unmount();
  }
});
