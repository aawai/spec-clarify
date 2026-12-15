import type { Hono } from "hono";
import { html } from "hono/html";
import { z } from "zod";
import { parseAnchoredComment } from "../../render/excerpt.js";
import { RESOLUTION_LABELS } from "../../store/entries.js";
import { ROLE_LABELS, ROLES, type Role } from "../../store/users.js";
import { PAGE_SIZE, pageNumbers, type AppServices, type Env } from "../context.js";
import { emptyState, timeTag } from "../view.js";

export type ActivityEventType =
  | "clarification"
  | "comment"
  | "retraction"
  | "ack"
  | "resolution"
  | "assignment";

const EVENT_TYPE_LABELS: Record<ActivityEventType, string> = {
  clarification: "澄清",
  comment: "评论",
  retraction: "撤回",
  ack: "已答复",
  resolution: "落地回执",
  assignment: "认领",
};

const EVENT_TYPES = Object.keys(EVENT_TYPE_LABELS) as ActivityEventType[];

const ActivityQuery = z.object({
  type: z
    .enum(["all", ...EVENT_TYPES] as ["all", ...ActivityEventType[]])
    .optional()
    .catch(undefined),
  role: z
    .enum(["all", ...ROLES] as ["all", ...Role[]])
    .optional()
    .catch(undefined),
  actor: z.string().trim().optional(),
  page: z.string().optional(),
});

interface ActivityEvent {
  type: ActivityEventType;
  sortId: number;
  time: string;
  itemId: string;
  actorName: string;
  actorUsername?: string;
  role?: Role;
  summary: string;
  snippet?: string;
  hash: string;
}

function stripMarkdownSyntax(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[^\n]*\n?|\n?```$/g, " "))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*(?:>\s*)+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, "$1$2");
}

function excerptSnippet(body: string, maxLen = 140): string {
  const parsed = parseAnchoredComment(body);
  const compact = stripMarkdownSyntax(parsed ? parsed.body : body)
    .replace(/\s+/g, " ")
    .trim();
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

export function registerActivityRoutes(app: Hono<Env>, services: AppServices): void {
  const { entries, getWorkspace, page, plain } = services;

  app.get("/activity", async (c) => {
    const [workspace, allEntries, allResolutions, allAcks, allAssignments] = await Promise.all([
      getWorkspace(),
      entries.all(),
      entries.allResolutions(),
      entries.allDiscussionAcks(),
      entries.allAssignments(),
    ]);

    const parsed = ActivityQuery.safeParse(c.req.query());
    const q = parsed.success ? parsed.data : {};
    const typeFilter = q.type && q.type !== "all" ? q.type : undefined;
    const roleFilter = q.role && q.role !== "all" ? q.role : undefined;
    const actorFilter = q.actor?.trim() || undefined;
    const rawPage = q.page && /^\d+$/.test(q.page) ? Number(q.page) : 1;

    const itemById = new Map(workspace.review.items.map((item) => [item.id, item]));
    const events: ActivityEvent[] = [];

    for (const entry of allEntries) {
      if (entry.retracted) {
        const self = entry.retracted.by.id === entry.author.id;
        events.push({
          type: "retraction",
          sortId: entry.id,
          time: entry.retracted.createdAt,
          itemId: entry.itemId,
          actorName: entry.retracted.by.displayName,
          actorUsername: entry.retracted.by.username,
          role: entry.retracted.by.role,
          summary: self
            ? `撤回了评论 #${entry.id}`
            : `强制撤回了 ${entry.author.displayName} 的评论 #${entry.id}`,
          hash: `#entry-${entry.id}`,
        });
        continue;
      }
      events.push({
        type: entry.kind,
        sortId: entry.id,
        time: entry.createdAt,
        itemId: entry.itemId,
        actorName: entry.author.displayName,
        actorUsername: entry.author.username,
        role: entry.author.role,
        summary:
          entry.kind === "clarification"
            ? `提交了澄清 #${entry.id}`
            : entry.anchor
              ? `在 ${entry.anchor.docPath}:${entry.anchor.lineNumber} 发表了行内评论 #${entry.id}`
              : `发表了评论 #${entry.id}`,
        snippet: excerptSnippet(entry.body),
        hash: entry.kind === "clarification" ? "#current-clarification" : `#entry-${entry.id}`,
      });
    }

    for (const ack of allAcks) {
      events.push({
        type: "ack",
        sortId: ack.id,
        time: ack.createdAt,
        itemId: ack.itemId,
        actorName: ack.by.displayName,
        actorUsername: ack.by.username,
        role: ack.by.role,
        summary: `标记追问 #${ack.afterEntryId} 已答复（结论不变）`,
        snippet: ack.note || undefined,
        hash: `#ack-${ack.id}`,
      });
    }

    for (const res of allResolutions) {
      events.push({
        type: "resolution",
        sortId: res.id,
        time: res.createdAt,
        itemId: res.itemId,
        actorName: res.actor,
        actorUsername: res.by?.username,
        role: res.by?.role,
        summary: `${RESOLUTION_LABELS[res.action]}（针对澄清 #${res.clarificationId}）`,
        snippet: res.note || undefined,
        hash: "#current-clarification",
      });
    }

    for (const assign of allAssignments) {
      const summary = assign.assignee
        ? assign.assignee.id === assign.assignedBy.id
          ? "认领了条目"
          : `将条目指派给 ${assign.assignee.displayName}`
        : "释放了条目认领";
      events.push({
        type: "assignment",
        sortId: assign.id,
        time: assign.createdAt,
        itemId: assign.itemId,
        actorName: assign.assignedBy.displayName,
        actorUsername: assign.assignedBy.username,
        role: assign.assignedBy.role,
        summary,
        hash: "",
      });
    }

    events.sort((a, b) => b.time.localeCompare(a.time) || b.sortId - a.sortId);

    const typeScope = events.filter((ev) => {
      if (roleFilter && ev.role !== roleFilter) return false;
      if (actorFilter) {
        const needle = actorFilter.toLowerCase();
        const matchesActor =
          ev.actorName.toLowerCase().includes(needle) ||
          (ev.actorUsername?.toLowerCase().includes(needle) ?? false);
        if (!matchesActor) return false;
      }
      return true;
    });
    const filtered = typeFilter ? typeScope.filter((ev) => ev.type === typeFilter) : typeScope;

    const totalEvents = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalEvents / PAGE_SIZE));
    const currentPage = Math.min(Math.max(1, rawPage), totalPages);
    const start = (currentPage - 1) * PAGE_SIZE;
    const paged = filtered.slice(start, start + PAGE_SIZE);
    const displayStart = totalEvents ? start + 1 : 0;
    const displayEnd = start + paged.length;

    const buildHref = (overrides: {
      type?: string;
      role?: string;
      actor?: string;
      page?: number;
    }) => {
      const params = new URLSearchParams();
      const nextType = overrides.type !== undefined ? overrides.type : typeFilter;
      const nextRole = overrides.role !== undefined ? overrides.role : roleFilter;
      const nextActor = overrides.actor !== undefined ? overrides.actor : actorFilter;
      const nextPage = overrides.page !== undefined ? overrides.page : currentPage;
      if (nextType && nextType !== "all") params.set("type", nextType);
      if (nextRole && nextRole !== "all") params.set("role", nextRole);
      if (nextActor) params.set("actor", nextActor);
      if (nextPage > 1) params.set("page", String(nextPage));
      const search = params.toString();
      return search ? `/activity?${search}` : "/activity";
    };

    const hasFilter = Boolean(typeFilter || roleFilter || actorFilter);

    return c.html(
      page(
        c,
        "最近动态",
        "activity",
        html`<div class="page-sheet activity-sheet">
          <header class="sheet-header">
            <div class="sheet-head sheet-head--row">
              <div>
                <h1>最近动态</h1>
                <p>全项目澄清、评论、撤回、已答复、落地回执与认领时间线（共 ${totalEvents} 条）</p>
              </div>
              <ui-button>
                <a data-size="sm" href="/">返回待澄清项</a>
              </ui-button>
            </div>
            <nav class="page-tabs" aria-label="动态类型筛选">
              <a
                class="page-tab"
                href="${buildHref({ type: "all", page: 1 })}"
                ${!typeFilter ? html`aria-current="true"` : ""}
                >全部<span class="tab-count">${typeScope.length}</span></a
              >
              ${EVENT_TYPES.map((t) => {
                const count = typeScope.filter((e) => e.type === t).length;
                return html`<a
                  class="page-tab${count === 0 && typeFilter !== t ? " is-zero" : ""}"
                  href="${buildHref({ type: t, page: 1 })}"
                  ${typeFilter === t ? html`aria-current="true"` : ""}
                  >${EVENT_TYPE_LABELS[t]}<span class="tab-count">${count}</span></a
                >`;
              })}
            </nav>
          </header>
          <div class="activity-content">
            <form
              method="get"
              action="/activity"
              class="activity-filter-form"
              data-active-query="${actorFilter ? "1" : "0"}"
            >
              ${typeFilter ? html`<input type="hidden" name="type" value="${typeFilter}" />` : ""}
              <ui-field class="activity-filter-form__actor">
                <ui-field-label class="sr-only">成员筛选</ui-field-label>
                <ui-input-group data-autosubmit-clear>
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <ui-input>
                    <input
                      type="search"
                      name="actor"
                      value="${actorFilter ?? ""}"
                      placeholder="按成员名或用户名筛选"
                    />
                  </ui-input>
                  <ui-input-clear>
                    <button type="button" aria-label="清空成员筛选">
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        aria-hidden="true"
                      >
                        <path d="M18 6 6 18M6 6l12 12" />
                      </svg>
                    </button>
                  </ui-input-clear>
                </ui-input-group>
              </ui-field>
              <ui-field class="activity-filter-form__role">
                <ui-field-label class="sr-only">角色筛选</ui-field-label>
                <ui-select
                  name="role"
                  default-value="${roleFilter ?? "all"}"
                  data-autosubmit-select
                >
                  <ui-select-trigger>
                    <button type="button"><ui-select-value></ui-select-value></button>
                  </ui-select-trigger>
                  <ui-select-content>
                    <ui-select-item value="all">
                      全部角色<ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>
                    ${ROLES.map(
                      (r) =>
                        html`<ui-select-item value="${r}">
                          ${ROLE_LABELS[r]}<ui-select-item-indicator></ui-select-item-indicator>
                        </ui-select-item>`,
                    )}
                  </ui-select-content>
                </ui-select>
              </ui-field>
              <ui-button>
                <button type="submit">筛选</button>
              </ui-button>
              ${
                hasFilter
                  ? html`<ui-button>
                      <a data-variant="ghost" href="/activity">清除筛选</a>
                    </ui-button>`
                  : ""
              }
            </form>
            ${
              paged.length > 0
                ? html`<ol class="activity-feed">
                      ${paged.map((ev) => {
                        const item = itemById.get(ev.itemId);
                        return html`<li class="activity-item activity-item--${ev.type}">
                          <div class="activity-item__head">
                            <span class="tag tag--activity tag--activity-${ev.type}"
                              >${EVENT_TYPE_LABELS[ev.type]}</span
                            >
                            <span class="activity-item__actor">${ev.actorName}</span>
                            ${ev.role ? html`<span class="tag tag--role">${ROLE_LABELS[ev.role]}</span>` : ""}
                            <span class="activity-item__summary muted">${ev.summary}</span>
                            ${timeTag(ev.time, { className: "activity-item__time mono muted" })}
                          </div>
                          <div class="activity-item__target">
                            ${
                              item
                                ? html`<a
                                    class="activity-item__link"
                                    href="/items/${encodeURIComponent(item.id)}${ev.hash}"
                                  >
                                    <span class="tag tag--id">${item.id}</span>
                                    <span>${plain(item.title)}</span>
                                  </a>`
                                : html`<span class="tag tag--id">${ev.itemId}</span>
                                    <span class="muted">（已从审核文档移除）</span>`
                            }
                          </div>
                          ${ev.snippet ? html`<p class="activity-item__snippet">${ev.snippet}</p>` : ""}
                        </li>`;
                      })}
                    </ol>
                    ${
                      totalPages > 1
                        ? html`<div class="activity-foot">
                            <span>第 ${displayStart}–${displayEnd} 条，共 ${totalEvents} 条</span>
                            <nav class="pagination activity-pagination" aria-label="分页">
                              ${
                                currentPage > 1
                                  ? html`<ui-button>
                                      <a
                                        data-size="sm"
                                        href="${buildHref({ page: currentPage - 1 })}"
                                        title="上一页"
                                        >‹</a
                                      >
                                    </ui-button>`
                                  : html`<ui-button disabled>
                                      <button type="button" data-size="sm" aria-label="上一页">
                                        ‹
                                      </button>
                                    </ui-button>`
                              }
                              <div class="pagination__pages">
                                ${pageNumbers(currentPage, totalPages).map((entry) =>
                                  entry === "ellipsis"
                                    ? html`<span class="pagination__ellipsis" aria-hidden="true"
                                        >…</span
                                      >`
                                    : html`<a
                                        class="pagination__page"
                                        href="${buildHref({ page: entry })}"
                                        ${entry === currentPage ? html`aria-current="page"` : ""}
                                        >${entry}</a
                                      >`,
                                )}
                              </div>
                              ${
                                currentPage < totalPages
                                  ? html`<ui-button>
                                      <a
                                        data-size="sm"
                                        href="${buildHref({ page: currentPage + 1 })}"
                                        title="下一页"
                                        >›</a
                                      >
                                    </ui-button>`
                                  : html`<ui-button disabled>
                                      <button type="button" data-size="sm" aria-label="下一页">
                                        ›
                                      </button>
                                    </ui-button>`
                              }
                            </nav>
                          </div>`
                        : ""
                    }`
                : emptyState(
                    hasFilter ? "当前筛选下暂无动态" : "暂无记录动态",
                    hasFilter
                      ? { href: "/activity", label: "清除筛选" }
                      : { href: "/", label: "前往待澄清项" },
                  )
            }
          </div>
        </div>`,
        { pageKind: "activity" },
      ),
    );
  });
}
