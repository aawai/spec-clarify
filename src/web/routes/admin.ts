import type { Context, Hono } from "hono";
import { html } from "hono/html";
import { generatePassword, hashPassword } from "../../auth.js";
import { TOKEN_SCOPE_LABELS } from "../../store/tokens.js";
import { isAdmin, ROLE_LABELS, ROLES, validateUsername, type Role } from "../../store/users.js";
import {
  AdminCreateUserForm,
  AdminUpdateUserForm,
  session,
  type AppServices,
  type Env,
} from "../context.js";
import { alert, type Html } from "../view.js";

function formatShortTime(iso?: string): string {
  if (!iso) return "从未";
  return iso.slice(0, 16).replace("T", " ");
}

function adminTabs(active: "users" | "tokens", hasTokens: boolean): Html {
  return html`<nav class="page-tabs" aria-label="管理后台导航">
    <a class="page-tab" href="/admin/users" ${active === "users" ? html`aria-current="page"` : ""}
      >成员管理</a
    >
    ${
      hasTokens
        ? html`<a
            class="page-tab"
            href="/admin/tokens"
            ${active === "tokens" ? html`aria-current="page"` : ""}
            >访问令牌</a
          >`
        : ""
    }
  </nav>`;
}

/** Registers admin-only user and token management routes (`/admin/users`, `/admin/tokens`). */
export function registerAdminRoutes(app: Hono<Env>, services: AppServices): void {
  const { users, tokens, page, message } = services;

  const requireAdmin = (c: Context<Env>) => {
    const current = session(c).user;
    if (!isAdmin(current.role)) {
      return message(c, 403, "仅管理员可访问", "当前账号没有管理后台访问权限。", {
        href: "/",
        label: "返回待澄清项",
      });
    }
    return undefined;
  };

  const renderUsersPage = async (
    c: Context<Env>,
    notice?: Html,
    httpStatus: 200 | 400 | 404 | 409 | 422 = 200,
  ) => {
    const allUsers = await users.list();
    const activeAdmins = allUsers.filter((u) => u.role === "admin" && !u.disabled).length;
    const current = session(c).user;
    return c.html(
      page(
        c,
        "管理后台 · 成员管理",
        "admin",
        html`<div class="page-sheet">
          <header class="sheet-header">
            <div class="sheet-head">
              <h1>管理后台</h1>
              <p>管理团队账号、角色权限与个人访问令牌。</p>
            </div>
            ${adminTabs("users", Boolean(tokens))}
          </header>
          ${notice ?? ""}
          <section class="admin-panel">
            <div class="admin-panel__head">
              <h2 class="panel-title">新建成员账号</h2>
              <p class="panel-desc">
                系统将自动生成初始强密码并仅在此页面展示一次，请立即转交成员并在登录后修改。
              </p>
            </div>
            <form method="post" action="/admin/users" class="admin-create-form">
              <ui-field name="username">
                <ui-field-label>用户名</ui-field-label>
                <ui-input>
                  <input
                    name="username"
                    required
                    minlength="2"
                    maxlength="64"
                    placeholder="如 alice"
                    autocomplete="off"
                  />
                </ui-input>
              </ui-field>
              <ui-field name="displayName">
                <ui-field-label>显示名称</ui-field-label>
                <ui-input>
                  <input name="displayName" required maxlength="60" placeholder="如 张三" />
                </ui-input>
              </ui-field>
              <ui-field name="role">
                <ui-field-label>角色</ui-field-label>
                <ui-select name="role" default-value="engineer">
                  <ui-select-trigger>
                    <button type="button"><ui-select-value></ui-select-value></button>
                  </ui-select-trigger>
                  <ui-select-content>
                    ${ROLES.map(
                      (role) =>
                        html`<ui-select-item value="${role}">
                          ${ROLE_LABELS[role]}<ui-select-item-indicator></ui-select-item-indicator>
                        </ui-select-item>`,
                    )}
                  </ui-select-content>
                </ui-select>
              </ui-field>
              <div class="admin-create-form__submit">
                <ui-button>
                  <button type="submit" data-variant="solid">创建账号</button>
                </ui-button>
              </div>
            </form>
          </section>

          <section class="admin-panel">
            <h2 class="panel-title">已有成员（${allUsers.length}）</h2>
            <div class="admin-table-wrap">
              <table class="admin-table">
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>显示名称与角色</th>
                    <th>状态</th>
                    <th>最近登录</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${allUsers.map((member) => {
                    const isSelf = member.id === current.id;
                    const isLastAdmin =
                      member.role === "admin" && !member.disabled && activeAdmins <= 1;
                    const disableBlocked = !member.disabled && isLastAdmin;
                    return html`<tr
                      data-admin-user-id="${member.id}"
                      ${member.disabled ? html`class="is-disabled"` : ""}
                    >
                      <td>
                        <span class="mono">${member.username}</span>
                        ${isSelf ? html`<span class="tag tag--role">当前</span>` : ""}
                      </td>
                      <td>
                        <form
                          method="post"
                          action="/admin/users/${member.id}/update"
                          class="admin-inline-form"
                        >
                          <input
                            type="text"
                            name="displayName"
                            value="${member.displayName}"
                            required
                            maxlength="60"
                            aria-label="成员 ${member.username} 显示名称"
                            class="admin-inline-input"
                          />
                          <span class="admin-select-wrap">
                            <select
                              name="role"
                              class="admin-select"
                              aria-label="成员 ${member.username} 角色"
                            >
                              ${ROLES.map(
                                (role: Role) =>
                                  html`<option
                                    value="${role}"
                                    ${role === member.role ? "selected" : ""}
                                  >
                                    ${ROLE_LABELS[role]}
                                  </option>`,
                              )}
                            </select>
                            <svg
                              class="admin-select__chevron"
                              viewBox="0 0 16 16"
                              width="12"
                              height="12"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.5"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M4 6l4 4 4-4" />
                            </svg>
                          </span>
                          <ui-button>
                            <button type="submit" data-variant="outline" data-size="sm">
                              保存
                            </button>
                          </ui-button>
                        </form>
                      </td>
                      <td>
                        ${
                          member.disabled
                            ? html`<span class="tag tag--muted"
                                ><span class="tag__dot" aria-hidden="true"></span>已停用</span
                              >`
                            : html`<span class="tag tag--clarified"
                                ><span class="tag__dot" aria-hidden="true"></span>正常</span
                              >`
                        }
                      </td>
                      <td class="mono muted">${formatShortTime(member.lastLoginAt)}</td>
                      <td>
                        <div class="admin-row-actions">
                          <form method="post" action="/admin/users/${member.id}/reset-password">
                            <ui-button>
                              <button
                                type="submit"
                                data-variant="ghost"
                                data-size="sm"
                                data-confirm="重置 ${member.username} 的密码并注销其全部登录会话？"
                              >
                                重置密码
                              </button>
                            </ui-button>
                          </form>
                          <form method="post" action="/admin/users/${member.id}/toggle">
                            <input
                              type="hidden"
                              name="disabled"
                              value="${member.disabled ? "0" : "1"}"
                            />
                            <ui-button ${disableBlocked ? "disabled" : ""}>
                              <button
                                type="submit"
                                data-variant="ghost"
                                data-size="sm"
                                ${member.disabled ? "" : html`class="btn--danger-ghost"`}
                                ${disableBlocked ? html`disabled title="至少保留一名启用中的管理员"` : ""}
                                ${
                                  !member.disabled && !isLastAdmin
                                    ? html`data-confirm="停用 ${member.username}
                                      后将立即终止其全部登录会话与令牌访问，确认继续？"`
                                    : ""
                                }
                              >
                                ${member.disabled ? "启用" : "停用"}
                              </button>
                            </ui-button>
                          </form>
                        </div>
                      </td>
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>`,
        { pageKind: "admin" },
      ),
      httpStatus,
    );
  };

  app.get("/admin/users", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const noticeKey = c.req.query("notice");
    const notice =
      noticeKey === "updated"
        ? alert("success", "成员信息已更新")
        : noticeKey === "disabled"
          ? alert("success", "账号已停用，其会话与令牌已失效")
          : noticeKey === "enabled"
            ? alert("success", "账号已重新启用")
            : undefined;
    return renderUsersPage(c, notice);
  });

  app.post("/admin/users", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const parsed = AdminCreateUserForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return renderUsersPage(
        c,
        alert("danger", parsed.error.issues.map((i) => i.message).join("；")),
        422,
      );
    }
    let username: string;
    try {
      username = validateUsername(parsed.data.username);
    } catch (error) {
      return renderUsersPage(
        c,
        alert("danger", error instanceof Error ? error.message : "用户名无效"),
        422,
      );
    }
    const existing = await users.byUsername(username);
    if (existing) {
      return renderUsersPage(c, alert("danger", `用户名 "${username}" 已存在`), 409);
    }
    const password = generatePassword();
    const created = await users.create({
      username,
      displayName: parsed.data.displayName,
      role: parsed.data.role,
      passwordHash: await hashPassword(password),
    });
    return renderUsersPage(
      c,
      alert(
        "success",
        `已创建账号 ${created.username}（${ROLE_LABELS[created.role]}）`,
        html`<p>初始密码仅展示一次，请妥善保存并转交成员：</p>
          <p class="secret-reveal mono" data-secret-value>${password}</p>`,
      ),
      200,
    );
  });

  app.post("/admin/users/:id/update", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1)
      return renderUsersPage(c, alert("danger", "无效的账号 ID"), 400);
    const target = await users.byId(id);
    if (!target) return renderUsersPage(c, alert("danger", "目标账号不存在"), 404);
    const parsed = AdminUpdateUserForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return renderUsersPage(
        c,
        alert("danger", parsed.error.issues.map((i) => i.message).join("；")),
        422,
      );
    }
    if (target.role === "admin" && !target.disabled && parsed.data.role !== "admin") {
      if ((await users.countActiveAdmins()) <= 1) {
        return renderUsersPage(
          c,
          alert("danger", "至少保留一名启用中的管理员，不能降级最后一个管理员账号"),
          409,
        );
      }
    }
    await users.setDisplayName(target.id, parsed.data.displayName);
    await users.setRole(target.id, parsed.data.role);
    return c.redirect("/admin/users?notice=updated", 303);
  });

  app.post("/admin/users/:id/toggle", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1)
      return renderUsersPage(c, alert("danger", "无效的账号 ID"), 400);
    const target = await users.byId(id);
    if (!target) return renderUsersPage(c, alert("danger", "目标账号不存在"), 404);
    const body = await c.req.parseBody();
    const disable = body.disabled === "1";
    if (disable && target.role === "admin" && !target.disabled) {
      if ((await users.countActiveAdmins()) <= 1) {
        return renderUsersPage(
          c,
          alert("danger", "至少保留一名启用中的管理员，不能停用最后一个管理员账号"),
          409,
        );
      }
    }
    await users.setDisabled(target.id, disable);
    return c.redirect(`/admin/users?notice=${disable ? "disabled" : "enabled"}`, 303);
  });

  app.post("/admin/users/:id/reset-password", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1)
      return renderUsersPage(c, alert("danger", "无效的账号 ID"), 400);
    const target = await users.byId(id);
    if (!target) return renderUsersPage(c, alert("danger", "目标账号不存在"), 404);
    const current = session(c);
    const nextPassword = generatePassword();
    await users.setPassword(
      target.id,
      await hashPassword(nextPassword),
      target.id === current.user.id ? current.hash : undefined,
    );
    return renderUsersPage(
      c,
      alert(
        "success",
        `已重置 ${target.username} 的密码`,
        html`<p>新密码仅展示一次，原其他设备会话与个人访问令牌（PAT）已全部失效：</p>
          <p class="secret-reveal mono" data-secret-value>${nextPassword}</p>`,
      ),
      200,
    );
  });

  app.get("/admin/tokens", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    if (!tokens) {
      return message(c, 404, "未启用令牌存储", "当前实例未配置个人访问令牌存储。", {
        href: "/admin/users",
        label: "返回成员管理",
      });
    }
    const allTokens = await tokens.listAll();
    const notice = c.req.query("revoked") ? alert("success", "令牌已吊销") : undefined;
    return c.html(
      page(
        c,
        "管理后台 · 访问令牌",
        "admin",
        html`<div class="page-sheet">
          <header class="sheet-header">
            <div class="sheet-head">
              <h1>管理后台</h1>
              <p>审计全项目个人访问令牌（PAT），可随时吊销泄露或闲置令牌。</p>
            </div>
            ${adminTabs("tokens", true)}
          </header>
          ${notice ?? ""}
          <section class="admin-panel">
            <h2 class="panel-title">全部个人访问令牌（${allTokens.length}）</h2>
            ${
              allTokens.length === 0
                ? html`<p class="panel-desc">暂无个人访问令牌。成员可在「账号」页或 CLI 创建。</p>`
                : html`<div class="admin-table-wrap">
                    <table class="admin-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>所属成员</th>
                          <th>名称</th>
                          <th>权限范围</th>
                          <th>最近使用</th>
                          <th>状态</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${allTokens.map((t) => {
                          const expired = Boolean(
                            t.expiresAt && Date.parse(t.expiresAt) <= Date.now(),
                          );
                          const statusTag = t.revokedAt
                            ? html`<span class="tag tag--muted"
                                ><span class="tag__dot" aria-hidden="true"></span>已吊销</span
                              >`
                            : t.owner.disabled
                              ? html`<span class="tag tag--muted"
                                  ><span class="tag__dot" aria-hidden="true"></span
                                  >所属账号停用</span
                                >`
                              : expired
                                ? html`<span class="tag tag--stale"
                                    ><span class="tag__dot" aria-hidden="true"></span>已过期</span
                                  >`
                                : html`<span class="tag tag--clarified"
                                    ><span class="tag__dot" aria-hidden="true"></span>有效</span
                                  >`;
                          return html`<tr>
                            <td class="mono">#${t.id}</td>
                            <td>
                              ${t.owner.displayName}
                              <span class="mono muted">(${t.owner.username})</span>
                              <span class="tag tag--role">${ROLE_LABELS[t.owner.role]}</span>
                            </td>
                            <td>${t.name}</td>
                            <td>
                              ${t.scopes.map(
                                (s) =>
                                  html`<span class="tag tag--role"
                                    >${TOKEN_SCOPE_LABELS[s]}</span
                                  > `,
                              )}
                            </td>
                            <td class="mono muted">${formatShortTime(t.lastUsedAt)}</td>
                            <td>${statusTag}</td>
                            <td>
                              ${
                                !t.revokedAt
                                  ? html`<form method="post" action="/admin/tokens/${t.id}/revoke">
                                      <ui-button>
                                        <button
                                          type="submit"
                                          data-variant="ghost"
                                          data-size="sm"
                                          class="btn--danger-ghost"
                                          data-confirm="吊销令牌「${t.name}」后对应 MCP 客户端将立即失去访问权限，确认吊销？"
                                        >
                                          吊销
                                        </button>
                                      </ui-button>
                                    </form>`
                                  : html`<span class="muted">—</span>`
                              }
                            </td>
                          </tr>`;
                        })}
                      </tbody>
                    </table>
                  </div>`
            }
          </section>
        </div>`,
        { pageKind: "admin" },
      ),
    );
  });

  app.post("/admin/tokens/:id/revoke", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    if (!tokens) return c.text("令牌功能未启用", 404);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) return c.text("无效的令牌 ID", 400);
    await tokens.revoke(id, { userId: session(c).user.id, isAdmin: true });
    return c.redirect("/admin/tokens?revoked=1", 303);
  });
}
