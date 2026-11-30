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
  "navigator",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLFormElement",
  "HTMLAnchorElement",
  "HTMLFieldSetElement",
  "HTMLSelectElement",
  "HTMLLabelElement",
  "HTMLTemplateElement",
  "SVGElement",
  "Element",
  "Node",
  "DocumentFragment",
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

async function mountRoute(path: string, authed = true): Promise<() => void> {
  const res = await app.request(path, authed ? { headers: { Cookie: pmCookie } } : undefined);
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
    for (const expected of ["严重度", "关键词", "筛选", "快捷键"]) {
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
    for (const expected of ["澄清内容", "提交并下一条", "评论内容", "发表评论"]) {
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
  for (const route of ["/docs", "/docs/view?path=specs%2Flogin.md"]) {
    const unmount = await mountRoute(route);
    try {
      assertAllLabeled();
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
