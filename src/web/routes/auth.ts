import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import {
  hashPassword,
  hashSessionToken,
  MIN_PASSWORD_LENGTH,
  newSessionToken,
  SESSION_TTL_MS,
  verifyPassword,
} from "../../auth.js";
import { buildHttpMcpConfig, deriveMcpServerName } from "../../init.js";
import { handleMcpHttpRequest } from "../../mcp/server.js";
import { allowedScopesForRole, parseTokenScopes, TOKEN_SCOPE_LABELS } from "../../store/tokens.js";
import { canClarify, canComment, ROLE_LABELS } from "../../store/users.js";
import {
  CreateTokenForm,
  LoginForm,
  MAX_MCP_BODY_BYTES,
  PasswordForm,
  ProfileForm,
  safeNext,
  session,
  SESSION_COOKIE,
  summarizeUserAgent,
  text,
  type AppServices,
  type Env,
} from "../context.js";
import { formatRetryMinutes, resolveClientIp, resolvePublicOrigin } from "../security.js";
import { CLIENT_SCRIPT, FONT_FILES, STYLESHEETS } from "../style.js";
import { alert, parseColorScheme, THEME_COOKIE, type Html } from "../view.js";

/** Registers public endpoints (MCP, healthz, assets, login) and the session guard + account routes. */
export function registerPreCsrfRoutes(app: Hono<Env>, services: AppServices): void {
  const {
    options,
    config,
    entries,
    users,
    tokens,
    workspaceCache,
    mcpAuthLimiter,
    trustProxy,
    webhooks,
  } = services;
  const mcpToken = options.mcpToken?.trim() || undefined;
  if (!mcpToken && !tokens) return;

  const expectedDigest = mcpToken ? createHash("sha256").update(mcpToken).digest() : undefined;
  app.all("/mcp", async (c) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, { Allow: "POST, DELETE, OPTIONS" });
    }
    const clientIp = resolveClientIp(c, trustProxy);
    const rateCheck = mcpAuthLimiter.check(clientIp);
    if (!rateCheck.allowed) {
      const retrySec = Math.max(1, Math.ceil(rateCheck.retryAfterMs / 1000));
      return c.json(
        { jsonrpc: "2.0", error: { code: -32002, message: "Too Many Requests" }, id: null },
        429,
        { "Retry-After": String(retrySec) },
      );
    }
    const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
    const bearer = match?.[1];
    if (!bearer) {
      mcpAuthLimiter.recordFailure(clientIp);
      return c.json(
        { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null },
        401,
        { "WWW-Authenticate": "Bearer" },
      );
    }

    const patAuth = tokens ? await tokens.authenticate(bearer) : undefined;
    let legacyMatch = false;
    if (!patAuth && expectedDigest) {
      const givenDigest = createHash("sha256").update(bearer).digest();
      legacyMatch = timingSafeEqual(givenDigest, expectedDigest);
    }
    if (!patAuth && !legacyMatch) {
      mcpAuthLimiter.recordFailure(clientIp);
      return c.json(
        { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null },
        401,
        { "WWW-Authenticate": "Bearer" },
      );
    }
    mcpAuthLimiter.reset(clientIp);
    const declaredLength = Number(c.req.header("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_MCP_BODY_BYTES) {
      return c.json(
        { jsonrpc: "2.0", error: { code: -32600, message: "Request body too large" }, id: null },
        413,
      );
    }
    let rawRequest = c.req.raw;
    if (c.req.method === "POST") {
      const buf = await c.req.raw.arrayBuffer();
      if (buf.byteLength > MAX_MCP_BODY_BYTES) {
        return c.json(
          { jsonrpc: "2.0", error: { code: -32600, message: "Request body too large" }, id: null },
          413,
        );
      }
      rawRequest = new Request(c.req.raw.url, {
        method: c.req.raw.method,
        headers: c.req.raw.headers,
        body: buf,
      });
    }
    return await handleMcpHttpRequest(
      { config, entries, users, workspaceCache, webhooks },
      rawRequest,
      patAuth
        ? {
            transport: "http",
            allowWrite: patAuth.effectiveScopes.resolve,
            allowResolve: patAuth.effectiveScopes.resolve,
            allowComment: patAuth.effectiveScopes.comment,
            auth: {
              mode: "pat",
              user: patAuth.user,
              scopes: patAuth.token.scopes,
            },
          }
        : {
            // Legacy static --mcp-token is strictly read-only compatibility mode.
            transport: "http",
            allowWrite: false,
            allowResolve: false,
            allowComment: false,
            auth: {
              mode: "legacy_token",
              scopes: ["read"],
            },
          },
    );
  });
}

export function registerAuthAndAccountRoutes(app: Hono<Env>, services: AppServices): void {
  const {
    options,
    config,
    entries,
    users,
    tokens,
    trustProxy,
    loginUserLimiter,
    loginIpLimiter,
    passwordLimiter,
    receipts,
    dummyHash,
    devReloadId,
    page,
  } = services;

  app.get("/healthz", (c) => c.json({ ok: true }, 200, { "Cache-Control": "no-store" }));

  for (const sheet of STYLESHEETS) {
    app.get(sheet.href, (c) =>
      c.body(sheet.css, 200, {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "public, max-age=31536000, immutable",
      }),
    );
  }
  app.get("/assets/fonts/:file", async (c) => {
    const filePath = FONT_FILES.get(c.req.param("file"));
    if (!filePath) return c.notFound();
    const bytes = await readFile(filePath);
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": "font/woff2",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
  });
  app.get(CLIENT_SCRIPT.href, (c) =>
    c.body(CLIENT_SCRIPT.js, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    }),
  );

  const loginPage = async (
    c: Context<Env>,
    next: string,
    error?: string,
    username = "",
    statusCode?: 200 | 401 | 429,
  ) => {
    const emptyUsers = (await users.count()) === 0;
    return c.html(
      page(
        c,
        "登录",
        undefined,
        html`<div class="login-shell">
          <div class="login-brand">
            <span class="brand__mark" aria-hidden="true">SC</span>
            <span>${config.title}</span>
          </div>
          <form method="post" action="/login" class="form login-card">
            <div class="login-head">
              <p class="login-head__kicker mono">SPEC-CLARIFY / WORKSPACE</p>
              <h1>登录</h1>
            </div>
            ${
              emptyUsers
                ? alert(
                    "accent",
                    "尚未创建管理员账号",
                    html`请先在服务端执行
                      <code>npx spec-clarify user add admin --name 管理员 --role admin</code>
                      初始化首个账号后登录。`,
                  )
                : ""
            }
            ${error ? alert("danger", error) : ""}
            <input type="hidden" name="next" value="${next}" />
            <ui-field name="username">
              <ui-field-label>用户名</ui-field-label>
              <ui-input>
                <input
                  name="username"
                  value="${username}"
                  required
                  maxlength="128"
                  autocomplete="username"
                  ${username ? "" : "autofocus"}
                />
              </ui-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-field name="password">
              <ui-field-label>密码</ui-field-label>
              <ui-password-input name="password" required>
                <input
                  type="password"
                  name="password"
                  required
                  maxlength="200"
                  autocomplete="current-password"
                  ${username ? "autofocus" : ""}
                />
                <ui-password-input-toggle>
                  <button type="button" aria-label="显示密码"></button>
                </ui-password-input-toggle>
              </ui-password-input>
              <ui-field-error></ui-field-error>
            </ui-field>
            <ui-button>
              <button type="submit" data-variant="solid" class="btn--full">登录</button>
            </ui-button>
            <p class="field-hint login-foot">忘记密码请联系管理员</p>
          </form>
        </div>`,
        { hideHeader: true },
      ),
      statusCode ?? (error ? 401 : 200),
    );
  };

  app.get("/login", async (c) => {
    const nextTarget = safeNext(c.req.query("next"));
    const existingToken = getCookie(c, SESSION_COOKIE);
    if (existingToken) {
      const signedIn = await users.sessionUser(hashSessionToken(existingToken));
      if (signedIn) return c.redirect(nextTarget, 303);
    }
    return loginPage(c, nextTarget);
  });

  app.post("/login", async (c) => {
    const submitted = await c.req.parseBody();
    const next = safeNext(text(submitted, "next"));
    const parsed = LoginForm.safeParse(submitted);
    if (!parsed.success) return loginPage(c, next, "请输入有效的用户名和密码");
    const { username, password } = parsed.data;
    const clientIp = resolveClientIp(c, trustProxy);
    const userKey = `${clientIp}|${username.toLowerCase()}`;
    const now = Date.now();
    const ipCheck = loginIpLimiter.check(clientIp, now);
    const userCheck = loginUserLimiter.check(userKey, now);
    if (!ipCheck.allowed || !userCheck.allowed) {
      const retryAfterMs = Math.max(
        ipCheck.allowed ? 0 : ipCheck.retryAfterMs,
        userCheck.allowed ? 0 : userCheck.retryAfterMs,
      );
      c.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
      return loginPage(
        c,
        next,
        `登录失败次数过多，请在约 ${formatRetryMinutes(retryAfterMs)} 分钟后重试`,
        username,
        429,
      );
    }
    const user = await users.byUsername(username);
    const valid = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
    if (!user || !valid || user.disabled) {
      loginIpLimiter.recordFailure(clientIp, now);
      loginUserLimiter.recordFailure(userKey, now);
      return loginPage(c, next, "用户名、密码错误，或账号已停用", username);
    }
    loginUserLimiter.reset(userKey);
    const token = newSessionToken();
    await users.createSession(
      user.id,
      hashSessionToken(token),
      new Date(now + SESSION_TTL_MS),
      new Date(now),
      c.req.header("user-agent") ?? "",
    );
    setCookie(c, SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: options.secureCookies ?? false,
      maxAge: SESSION_TTL_MS / 1000,
    });
    return c.redirect(next, 303);
  });

  // Every route below requires a signed-in, enabled user.
  app.use(async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const sessionHash = token ? hashSessionToken(token) : undefined;
    const user = sessionHash ? await users.sessionUser(sessionHash) : undefined;
    if (!user || !sessionHash) {
      const target = c.req.method === "GET" ? c.req.path + new URL(c.req.url).search : "/";
      return c.redirect(`/login?${new URLSearchParams({ next: target })}`, 303);
    }
    c.set("session", { user, hash: sessionHash });
    await next();
  });

  if (devReloadId) {
    app.get("/__dev/events", (c) => {
      const encoder = new TextEncoder();
      let timer: ReturnType<typeof setInterval> | undefined;
      let onAbort: (() => void) | undefined;
      const clearTimer = () => {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const cleanup = () => {
            clearTimer();
            if (onAbort) {
              c.req.raw.signal.removeEventListener("abort", onAbort);
              onAbort = undefined;
            }
            try {
              controller.close();
            } catch {
              // Stream already closed.
            }
          };
          if (c.req.raw.signal.aborted) {
            cleanup();
            return;
          }
          controller.enqueue(encoder.encode(`retry: 300\ndata: ${devReloadId}\n\n`));
          timer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              clearTimer();
            }
          }, 25_000);
          timer.unref?.();
          onAbort = cleanup;
          c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          clearTimer();
          if (onAbort) {
            c.req.raw.signal.removeEventListener("abort", onAbort);
            onAbort = undefined;
          }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    });
  }

  app.get("/api/version", async (c) => {
    const snapshot = await entries.versionSnapshot();
    return c.json(snapshot, 200, { "Cache-Control": "no-store" });
  });

  app.post("/logout", async (c) => {
    await users.deleteSession(session(c).hash);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    receipts.delete(session(c).hash);
    return c.redirect("/login", 303);
  });

  const formatShort = (iso?: string) => (iso ? iso.slice(0, 16).replace("T", " ") : "从未");

  interface AccountNotices {
    profile?: Html;
    password?: Html;
    sessions?: Html;
    tokens?: Html;
  }

  const accountPage = async (
    c: Context<Env>,
    notices: AccountNotices = {},
    httpStatus: 200 | 422 | 429 = 200,
  ) => {
    const { user: sessionUser, hash: currentHash } = session(c);
    const freshUser = (await users.byId(sessionUser.id)) ?? sessionUser;
    const colorScheme = parseColorScheme(getCookie(c, THEME_COOKIE));
    const [activeSessions, userTokens] = await Promise.all([
      users.listSessions(freshUser.id),
      tokens ? tokens.listForUser(freshUser.id) : Promise.resolve([]),
    ]);
    const roleHint = canClarify(freshUser.role)
      ? "可提交澄清、评论与落地回执"
      : canComment(freshUser.role)
        ? "可发表评论与落地回执"
        : "只读浏览（不可提交澄清或评论）";
    const allowedScopes = allowedScopesForRole(freshUser.role);
    const otherSessionCount = activeSessions.filter((s) => s.tokenHash !== currentHash).length;
    const mcpEndpointUrl = `${resolvePublicOrigin(c, trustProxy)}/mcp`;

    return c.html(
      page(
        c,
        "账号",
        "account",
        html`<div class="page-sheet page-sheet--narrow">
          <div class="sheet-head">
            <h1>账号</h1>
          </div>
          <section class="settings-section">
            <div class="settings-section__info">
              <h2 class="section-title">基本信息</h2>
              <p class="muted">显示名称会展示在澄清、评论与认领记录中。</p>
            </div>
            <div class="settings-section__content">
              <dl class="profile">
                <dt>用户名</dt>
                <dd class="mono">${freshUser.username}</dd>
                <dt>角色</dt>
                <dd>
                  <span class="tag tag--role">${ROLE_LABELS[freshUser.role]}</span>
                  <span class="muted">${roleHint}</span>
                </dd>
              </dl>
              <form method="post" action="/account/profile" class="form settings-form">
                ${notices.profile ?? ""}
                <ui-field name="displayName">
                  <ui-field-label>显示名称</ui-field-label>
                  <ui-input>
                    <input
                      name="displayName"
                      value="${freshUser.displayName}"
                      required
                      maxlength="60"
                    />
                  </ui-input>
                  <ui-field-error></ui-field-error>
                </ui-field>
                <div class="form-actions">
                  <ui-button>
                    <button type="submit" data-variant="outline" data-size="sm">保存名称</button>
                  </ui-button>
                </div>
              </form>
            </div>
          </section>
          <section class="settings-section settings-section--appearance">
            <div class="settings-section__info">
              <h2 class="section-title">外观</h2>
              <p class="muted">切换浅色、深色或跟随系统主题，偏好保存在当前浏览器。</p>
            </div>
            <div class="settings-section__content">
              <ui-field>
                <ui-field-label>主题模式</ui-field-label>
                <ui-segmented-control
                  name="color-scheme"
                  default-value="${colorScheme}"
                  data-theme-control
                >
                  <ui-segmented-control-indicator></ui-segmented-control-indicator>
                  <ui-segmented-control-item value="system">跟随系统</ui-segmented-control-item>
                  <ui-segmented-control-item value="light">浅色</ui-segmented-control-item>
                  <ui-segmented-control-item value="dark">深色</ui-segmented-control-item>
                </ui-segmented-control>
              </ui-field>
            </div>
          </section>
          <section class="settings-section">
            <div class="settings-section__info">
              <h2 class="section-title">修改密码</h2>
              <p class="muted">修改后其他设备的登录会话将失效。</p>
            </div>
            <div class="settings-section__content">
              <form method="post" action="/account/password" class="form settings-form">
                ${notices.password ?? ""}
                <ui-field name="current">
                  <ui-field-label>当前密码</ui-field-label>
                  <ui-password-input name="current" required>
                    <input
                      type="password"
                      name="current"
                      required
                      maxlength="200"
                      autocomplete="current-password"
                    />
                    <ui-password-input-toggle>
                      <button type="button" aria-label="显示当前密码"></button>
                    </ui-password-input-toggle>
                  </ui-password-input>
                  <ui-field-error></ui-field-error>
                </ui-field>
                <ui-field name="password">
                  <ui-field-label>新密码</ui-field-label>
                  <ui-password-input name="password" required>
                    <input
                      type="password"
                      name="password"
                      required
                      minlength="${MIN_PASSWORD_LENGTH}"
                      maxlength="200"
                      autocomplete="new-password"
                    />
                    <ui-password-input-toggle>
                      <button type="button" aria-label="显示新密码"></button>
                    </ui-password-input-toggle>
                  </ui-password-input>
                  <ui-field-description>至少 ${MIN_PASSWORD_LENGTH} 位</ui-field-description>
                  <ui-field-error></ui-field-error>
                </ui-field>
                <ui-field name="confirm">
                  <ui-field-label>确认新密码</ui-field-label>
                  <ui-password-input name="confirm" required>
                    <input
                      type="password"
                      name="confirm"
                      required
                      maxlength="200"
                      autocomplete="new-password"
                    />
                    <ui-password-input-toggle>
                      <button type="button" aria-label="显示确认新密码"></button>
                    </ui-password-input-toggle>
                  </ui-password-input>
                  <ui-field-error></ui-field-error>
                </ui-field>
                <div class="form-actions">
                  <ui-button>
                    <button
                      type="submit"
                      data-variant="solid"
                      data-agent-confirm="修改账号密码并注销其他设备会话"
                    >
                      修改密码
                    </button>
                  </ui-button>
                </div>
              </form>
            </div>
          </section>
          <section class="settings-section">
            <div class="settings-section__info">
              <h2 class="section-title">活跃会话（${activeSessions.length}）</h2>
              <p class="muted">查看当前登录中的浏览器设备，可随时下线其他设备。</p>
            </div>
            <div class="settings-section__content">
              ${notices.sessions ?? ""}
              <ul class="session-list">
                ${activeSessions.map((s) => {
                  const isCurrent = s.tokenHash === currentHash;
                  return html`<li class="session-item">
                    <div class="session-item__meta">
                      <strong>${summarizeUserAgent(s.userAgent)}</strong>
                      ${
                        isCurrent
                          ? html`<span class="tag tag--clarified"
                              ><span class="tag__dot" aria-hidden="true"></span>当前设备</span
                            >`
                          : ""
                      }
                      <div class="muted mono session-item__times">
                        登录 ${formatShort(s.createdAt)} · 最近活跃 ${formatShort(s.lastSeenAt)}
                      </div>
                    </div>
                    ${
                      !isCurrent
                        ? html`<form method="post" action="/account/sessions/revoke">
                            <input type="hidden" name="tokenHash" value="${s.tokenHash}" />
                            <ui-button>
                              <button type="submit" data-variant="ghost" data-size="sm">
                                下线
                              </button>
                            </ui-button>
                          </form>`
                        : ""
                    }
                  </li>`;
                })}
              </ul>
              ${
                otherSessionCount > 0
                  ? html`<form
                      method="post"
                      action="/account/sessions/revoke-others"
                      class="form-actions"
                    >
                      <ui-button>
                        <button
                          type="submit"
                          data-variant="outline"
                          data-size="sm"
                          data-confirm="确定注销其余 ${otherSessionCount} 个设备的登录会话？"
                        >
                          注销其他设备会话（${otherSessionCount}）
                        </button>
                      </ui-button>
                    </form>`
                  : ""
              }
            </div>
          </section>
          ${
            tokens
              ? html`<section class="settings-section">
                  <div class="settings-section__info">
                    <h2 class="section-title">个人访问令牌（MCP PAT）</h2>
                    <p class="muted">
                      供远程 MCP 客户端按账号权限访问，端点地址为
                      <code class="mono">${mcpEndpointUrl}</code>。
                    </p>
                  </div>
                  <div class="settings-section__content">
                    ${notices.tokens ?? ""}
                    <form method="post" action="/account/tokens" class="form settings-form">
                      <ui-field name="name">
                        <ui-field-label>令牌名称</ui-field-label>
                        <ui-input>
                          <input
                            name="name"
                            required
                            maxlength="80"
                            placeholder="如 Cursor / Claude Desktop"
                          />
                        </ui-input>
                      </ui-field>
                      <fieldset class="scope-fieldset">
                        <legend class="scope-fieldset__legend">权限范围</legend>
                        <div class="scope-checks">
                          ${allowedScopes.map(
                            (scope) =>
                              html`<label class="scope-check">
                                <input
                                  type="checkbox"
                                  name="scopes"
                                  value="${scope}"
                                  ${scope === "read" ? "checked" : ""}
                                />
                                <span>${TOKEN_SCOPE_LABELS[scope]}（${scope}）</span>
                              </label>`,
                          )}
                        </div>
                      </fieldset>
                      <ui-field name="expiresDays">
                        <ui-field-label>有效期（天，可选）</ui-field-label>
                        <ui-input>
                          <input
                            type="number"
                            name="expiresDays"
                            min="1"
                            max="3650"
                            placeholder="留空表示永不过期"
                          />
                        </ui-input>
                      </ui-field>
                      <div class="form-actions">
                        <ui-button>
                          <button type="submit" data-variant="solid">生成访问令牌</button>
                        </ui-button>
                      </div>
                    </form>
                    ${
                      userTokens.length > 0
                        ? html`<ul class="token-list">
                            ${userTokens.map((t) => {
                              const expired = Boolean(
                                t.expiresAt && Date.parse(t.expiresAt) <= Date.now(),
                              );
                              return html`<li class="token-item">
                                <div class="token-item__meta">
                                  <strong>${t.name}</strong>
                                  <span class="mono muted">#${t.id}</span>
                                  ${
                                    t.revokedAt
                                      ? html`<span class="tag tag--muted"
                                          ><span class="tag__dot" aria-hidden="true"></span
                                          >已吊销</span
                                        >`
                                      : expired
                                        ? html`<span class="tag tag--stale"
                                            ><span class="tag__dot" aria-hidden="true"></span
                                            >已过期</span
                                          >`
                                        : html`<span class="tag tag--clarified"
                                            ><span class="tag__dot" aria-hidden="true"></span
                                            >有效</span
                                          >`
                                  }
                                  <div class="token-item__scopes">
                                    ${t.scopes.map(
                                      (s) =>
                                        html`<span class="tag tag--role"
                                          >${TOKEN_SCOPE_LABELS[s]}</span
                                        >`,
                                    )}
                                  </div>
                                  <div class="muted mono session-item__times">
                                    创建 ${formatShort(t.createdAt)} · 最近使用
                                    ${formatShort(t.lastUsedAt)}${
                                      t.expiresAt ? ` · 过期 ${formatShort(t.expiresAt)}` : ""
                                    }
                                  </div>
                                </div>
                                ${
                                  !t.revokedAt
                                    ? html`<form
                                        method="post"
                                        action="/account/tokens/${t.id}/revoke"
                                      >
                                        <ui-button>
                                          <button
                                            type="submit"
                                            data-variant="ghost"
                                            data-size="sm"
                                            data-confirm="确定吊销令牌「${t.name}」？"
                                          >
                                            吊销
                                          </button>
                                        </ui-button>
                                      </form>`
                                    : ""
                                }
                              </li>`;
                            })}
                          </ul>`
                        : html`<p class="muted">尚未创建个人访问令牌。</p>`
                    }
                  </div>
                </section>`
              : ""
          }
        </div>`,
        { pageKind: "account" },
      ),
      httpStatus,
    );
  };

  app.get("/account", (c) => {
    const notices: AccountNotices = {};
    if (c.req.query("changed")) {
      notices.password = alert(
        "success",
        "密码已更新",
        "其他设备登录会话与个人访问令牌（PAT）已全部失效。",
      );
    }
    if (c.req.query("profile")) notices.profile = alert("success", "显示名称已更新");
    if (c.req.query("sessions")) notices.sessions = alert("success", "已更新登录会话");
    if (c.req.query("tokenRevoked")) notices.tokens = alert("success", "访问令牌已吊销");
    return accountPage(c, notices);
  });

  app.post("/account/profile", async (c) => {
    const parsed = ProfileForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return accountPage(
        c,
        { profile: alert("danger", parsed.error.issues.map((i) => i.message).join("；")) },
        422,
      );
    }
    await users.setDisplayName(session(c).user.id, parsed.data.displayName);
    return c.redirect("/account?profile=1", 303);
  });

  app.post("/account/sessions/revoke", async (c) => {
    const body = await c.req.parseBody();
    const tokenHash = text(body, "tokenHash");
    const current = session(c);
    if (tokenHash && tokenHash !== current.hash) {
      await users.deleteUserSession(current.user.id, tokenHash);
    }
    return c.redirect("/account?sessions=1", 303);
  });

  app.post("/account/sessions/revoke-others", async (c) => {
    const current = session(c);
    await users.deleteOtherSessions(current.user.id, current.hash);
    return c.redirect("/account?sessions=1", 303);
  });

  app.post("/account/tokens", async (c) => {
    if (!tokens) return c.text("未启用个人访问令牌功能", 404);
    const body = await c.req.parseBody({ all: true });
    const parsed = CreateTokenForm.safeParse({
      name: Array.isArray(body.name) ? body.name[0] : body.name,
      expiresDays: Array.isArray(body.expiresDays) ? body.expiresDays[0] : body.expiresDays,
    });
    if (!parsed.success) {
      return accountPage(
        c,
        { tokens: alert("danger", parsed.error.issues.map((i) => i.message).join("；")) },
        422,
      );
    }
    const rawScopes = Array.isArray(body.scopes)
      ? body.scopes.filter((v): v is string => typeof v === "string")
      : typeof body.scopes === "string"
        ? [body.scopes]
        : ["read"];
    const currentUser = session(c).user;
    let scopes;
    try {
      scopes = parseTokenScopes(rawScopes, currentUser.role);
    } catch (error) {
      return accountPage(
        c,
        { tokens: alert("danger", error instanceof Error ? error.message : "权限范围无效") },
        422,
      );
    }
    const expiresAt = parsed.data.expiresDays
      ? new Date(Date.now() + parsed.data.expiresDays * 86_400_000)
      : undefined;
    const created = await tokens.create({
      userId: currentUser.id,
      name: parsed.data.name,
      scopes,
      expiresAt,
    });
    const mcpEndpointUrl = `${resolvePublicOrigin(c, trustProxy)}/mcp`;
    const serverName = deriveMcpServerName(config.root);
    const standardSnippet = buildHttpMcpConfig({
      httpUrl: mcpEndpointUrl,
      token: created.token,
      format: "standard",
      serverName,
    });
    const vscodeSnippet = buildHttpMcpConfig({
      httpUrl: mcpEndpointUrl,
      token: created.token,
      format: "vscode",
      serverName,
    });
    const codexSnippet = buildHttpMcpConfig({
      httpUrl: mcpEndpointUrl,
      token: created.token,
      format: "codex",
      serverName,
    });
    const antigravitySnippet = buildHttpMcpConfig({
      httpUrl: mcpEndpointUrl,
      token: created.token,
      format: "antigravity",
      serverName,
    });
    return accountPage(
      c,
      {
        tokens: alert(
          "success",
          `已生成令牌「${created.record.name}」`,
          html`<p>明文令牌仅展示一次，请立即保存；切勿将含明文令牌的配置提交到 Git 仓库。</p>
            <div class="secret-reveal-row">
              <p class="secret-reveal mono" id="pat-secret-value" data-secret-value>
                ${created.token}
              </p>
              <ui-button>
                <button
                  type="button"
                  data-variant="outline"
                  data-size="sm"
                  data-copy-target="pat-secret-value"
                >
                  复制令牌
                </button>
              </ui-button>
            </div>
            <div class="pat-config">
              <div class="pat-config__head">
                <span class="pat-config__label">MCP 客户端配置（Claude Code / Cursor 通用）</span>
                <ui-button>
                  <button
                    type="button"
                    data-variant="outline"
                    data-size="sm"
                    data-copy-target="pat-snippet-standard"
                  >
                    复制配置
                  </button>
                </ui-button>
              </div>
              <pre
                class="pat-config__pre mono"
              ><code id="pat-snippet-standard">${standardSnippet}</code></pre>
              <details class="pat-config__more">
                <summary class="pat-config__summary">
                  其他客户端配置（VS Code / Codex CLI / Gemini CLI · Antigravity）
                </summary>
                <div class="pat-config__group">
                  <div class="pat-config__head">
                    <span class="pat-config__label">VS Code（.vscode/mcp.json）</span>
                    <ui-button>
                      <button
                        type="button"
                        data-variant="outline"
                        data-size="sm"
                        data-copy-target="pat-snippet-vscode"
                      >
                        复制
                      </button>
                    </ui-button>
                  </div>
                  <pre
                    class="pat-config__pre mono"
                  ><code id="pat-snippet-vscode">${vscodeSnippet}</code></pre>
                </div>
                <div class="pat-config__group">
                  <div class="pat-config__head">
                    <span class="pat-config__label">Codex CLI（~/.codex/config.toml）</span>
                    <ui-button>
                      <button
                        type="button"
                        data-variant="outline"
                        data-size="sm"
                        data-copy-target="pat-snippet-codex"
                      >
                        复制
                      </button>
                    </ui-button>
                  </div>
                  <pre
                    class="pat-config__pre mono"
                  ><code id="pat-snippet-codex">${codexSnippet}</code></pre>
                </div>
                <div class="pat-config__group">
                  <div class="pat-config__head">
                    <span class="pat-config__label">Gemini CLI / Antigravity</span>
                    <ui-button>
                      <button
                        type="button"
                        data-variant="outline"
                        data-size="sm"
                        data-copy-target="pat-snippet-antigravity"
                      >
                        复制
                      </button>
                    </ui-button>
                  </div>
                  <pre
                    class="pat-config__pre mono"
                  ><code id="pat-snippet-antigravity">${antigravitySnippet}</code></pre>
                </div>
              </details>
            </div>`,
        ),
      },
      200,
    );
  });

  app.post("/account/tokens/:id/revoke", async (c) => {
    if (!tokens) return c.text("未启用个人访问令牌功能", 404);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) return c.text("无效的令牌 ID", 400);
    await tokens.revoke(id, { userId: session(c).user.id, isAdmin: false });
    return c.redirect("/account?tokenRevoked=1", 303);
  });

  app.post("/account/password", async (c) => {
    const parsed = PasswordForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return accountPage(
        c,
        { password: alert("danger", parsed.error.issues.map((issue) => issue.message).join("；")) },
        422,
      );
    }
    const { user: currentUser, hash: currentHash } = session(c);
    const pwdKey = `pwd:${currentUser.id}`;
    const now = Date.now();
    const rateCheck = passwordLimiter.check(pwdKey, now);
    if (!rateCheck.allowed) {
      c.header("Retry-After", String(Math.max(1, Math.ceil(rateCheck.retryAfterMs / 1000))));
      return accountPage(
        c,
        {
          password: alert(
            "danger",
            `当前密码验证失败次数过多，请在约 ${formatRetryMinutes(rateCheck.retryAfterMs)} 分钟后重试`,
          ),
        },
        429,
      );
    }
    const user = await users.byId(currentUser.id);
    if (!user || !(await verifyPassword(parsed.data.current, user.passwordHash))) {
      passwordLimiter.recordFailure(pwdKey, now);
      return accountPage(c, { password: alert("danger", "当前密码错误") }, 422);
    }
    passwordLimiter.reset(pwdKey);
    await users.setPassword(user.id, await hashPassword(parsed.data.password), currentHash);
    return c.redirect("/account?changed=1", 303);
  });
}
