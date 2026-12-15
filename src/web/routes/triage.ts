import type { Context, Hono } from "hono";
import { html, raw } from "hono/html";
import { contentDisposition } from "../../assets.js";
import { newSessionToken } from "../../auth.js";
import { itemState, STATUS_LABELS } from "../../clarification.js";
import {
  buildExportFilename,
  createExportImageResolver,
  formatTime,
  renderExport,
  renderExportCsv,
  renderExportHtml,
  renderExportJson,
  type ExportFilter,
  type ExportFormat,
} from "../../export.js";
import type { Workspace } from "../../project.js";
import {
  buildSearchContextMap,
  normalizeAppliedFilter,
  sortReviewItems,
  type ItemSearchContext,
} from "../../query-filter.js";
import { renderDiffHtml } from "../../render/diff.js";
import { splitNumberedField } from "../../render/field-list.js";
import {
  buildExcerpts,
  extractAnchorContext,
  formatAnchoredComment,
  parseAnchoredComment,
  relocateAnchor,
  type DocRef,
} from "../../render/excerpt.js";
import { docHref, type RefEnv } from "../../render/markdown.js";
import { formatItemSnapshot, type ReviewGroup, type ReviewItem } from "../../review/model.js";
import {
  commentNeedsReply,
  ENTRY_LABELS,
  type DiscussionAck,
  type Entry,
  type EntryAnchor,
  type EntryKind,
  type ItemActivity,
} from "../../store/entries.js";
import { canClarify, canComment, canResolve, ROLE_LABELS, type User } from "../../store/users.js";
import {
  ALL_SEVERITY,
  AssignForm,
  BatchResolveForm,
  DiscussionAckForm,
  EntryForm,
  filterSearch,
  groupSections,
  hasActiveFilter,
  LIST_STATUS_LABELS,
  matchesFilter,
  MAX_RECEIPTS,
  nextInFilter,
  NO_SEVERITY,
  PAGE_SIZE,
  pageNumbers,
  parseFilter,
  PreviewForm,
  ReconfirmForm,
  ResolutionForm,
  session,
  SORT_LABELS,
  SORT_ORDERS,
  STATUS_DESCRIPTIONS,
  text,
  type AppServices,
  type Env,
  type FormState,
  type ListFilter,
  type ListStatus,
} from "../context.js";
import {
  alert,
  appliedChip,
  awaitingChip,
  emptyState,
  queueAppliedFlag,
  queueAwaitingFlag,
  staleChip,
  statusChip,
  timeTag,
  type Html,
} from "../view.js";
import {
  renderExcerptsView,
  type InlineCommentItem,
  type InlineReplyContext,
} from "../views/excerpts.js";
import { resolvePublicOrigin } from "../security.js";

export function registerTriageRoutes(app: Hono<Env>, services: AppServices): void {
  const {
    config,
    entries,
    users,
    getWorkspace,
    reviewMd,
    entryMd,
    receipts,
    batchReceipts,
    trustProxy,
    webhooks,
    getExcerptCache,
    documentLabel,
    groupLabel,
    page,
    message,
    inline,
    plain,
    compactDocumentFor,
    refEnv,
    severity,
  } = services;

  const itemUrl = (c: Context<Env>, id: string) =>
    `${resolvePublicOrigin(c, trustProxy)}/items/${encodeURIComponent(id)}`;

  interface TriageOptions {
    pageKind: "list" | "item";
    selectedId?: string;
    form?: FormState;
    httpStatus?: 200 | 409 | 422;
    workspace?: Workspace;
  }

  const renderTriage = async (c: Context<Env>, opts: TriageOptions) => {
    const workspace = opts.workspace ?? (await getWorkspace());
    const { review } = workspace;
    const { user } = session(c);
    const filter = parseFilter(c);
    const [activity, allEntries, enabledUsers] = await Promise.all([
      entries.activity(),
      entries.all(),
      users.list().then((list) => list.filter((u) => !u.disabled)),
    ]);
    const searchContexts = buildSearchContextMap(allEntries);
    const activeFilter = hasActiveFilter(filter, user);
    const states = new Map(
      review.items.map((item) => [item.id, itemState(item, activity.get(item.id))]),
    );
    const state = (item: ReviewItem) =>
      states.get(item.id) ?? { status: "open" as const, awaitingReply: false, applied: false };

    const ordered = sortReviewItems(review.items, {
      sort: filter.sort,
      status: filter.status,
      severities: config.severities,
      activity,
      searchContexts,
    });
    const matchesWith = (item: ReviewItem, f: ListFilter) =>
      matchesFilter(
        item,
        state(item),
        f,
        activity.get(item.id),
        searchContexts?.get(item.id),
        user.username,
      );
    const items = ordered.filter((item) => matchesWith(item, filter));
    // Status tab counts honour every filter except the status itself.
    const statusScope = review.items.filter((item) =>
      matchesWith(item, { ...filter, status: undefined }),
    );
    // Applied chip counts honour every filter except applied itself.
    const appliedScope = review.items.filter((item) =>
      matchesWith(item, { ...filter, applied: undefined }),
    );
    // Assignee chip counts honour every filter except assignee itself.
    const assigneeScope = review.items.filter((item) =>
      matchesWith(item, { ...filter, assignee: undefined }),
    );
    // Involvement chip counts honour every filter except involvement itself.
    const involvementScope = review.items.filter((item) =>
      matchesWith(item, { ...filter, involvement: undefined }),
    );
    const clarified = (list: ReviewItem[]) =>
      list.filter((item) => state(item).status === "clarified").length;

    const totalItems = items.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
    const currentPage = Math.min(filter.page ?? 1, totalPages);
    const pageStart = (currentPage - 1) * PAGE_SIZE;
    const pagedItems = items.slice(pageStart, pageStart + PAGE_SIZE);
    const displayStart = totalItems ? pageStart + 1 : 0;
    const displayEnd = pageStart + pagedItems.length;
    const pageFilter: ListFilter = { ...filter, page: currentPage > 1 ? currentPage : undefined };
    const itemSearch = filterSearch(pageFilter);

    const listOnlyMobile = opts.pageKind === "list" && c.req.query("view") === "list";
    let selectedItem: ReviewItem | undefined;
    let selectedIndex = -1;
    if (opts.pageKind === "item") {
      selectedIndex = ordered.findIndex((candidate) => candidate.id === opts.selectedId);
      selectedItem = ordered[selectedIndex];
      if (!selectedItem) {
        return message(c, 404, "条目不存在", `审核文档中无编号「${opts.selectedId ?? ""}」`, {
          href: "/",
          label: "返回列表",
        });
      }
    } else if (!listOnlyMobile && pagedItems[0]) {
      selectedItem = pagedItems[0];
      selectedIndex = ordered.indexOf(selectedItem);
    }

    const batchReceiptToken = c.req.query("batchReceipt");
    const rawBatchReceipt = batchReceiptToken ? batchReceipts.get(batchReceiptToken) : undefined;
    const batchReceipt =
      rawBatchReceipt &&
      rawBatchReceipt.sessionHash === session(c).hash &&
      rawBatchReceipt.expires > Date.now()
        ? rawBatchReceipt
        : undefined;
    if (batchReceipt && batchReceiptToken) batchReceipts.delete(batchReceiptToken);

    const hasSecondaryFilter = Boolean(
      filter.applied || filter.severity || filter.assignee || filter.involvement || filter.q,
    );
    const groupLink = (group: ReviewGroup | undefined) => {
      const groupItems = group ? review.items.filter((item) => item.group === group) : review.items;
      const done = clarified(groupItems);
      const unresolvedCount = groupItems.filter((item) => {
        const currentStatus = state(item).status;
        return currentStatus === "open" || currentStatus === "stale";
      }).length;
      const pendingCount = groupItems.filter((item) =>
        matchesFilter(item, state(item), { status: "pending" }),
      ).length;
      const filteredCount = hasSecondaryFilter
        ? groupItems.filter((item) => matchesWith(item, { ...filter, group: undefined })).length
        : undefined;
      const current = group?.key === filter.group;
      const awaitingOnly = pendingCount > 0 && unresolvedCount === 0;
      const badgeClass =
        pendingCount === 0
          ? "group-nav__badge is-zero"
          : awaitingOnly
            ? "group-nav__badge group-nav__badge--accent"
            : "group-nav__badge";
      const label = group ? group.label : "全部";
      const badgeTitle = awaitingOnly
        ? `待回复 ${pendingCount} · 已澄清 ${done}/${groupItems.length}`
        : `待处理 ${pendingCount} · 已澄清 ${done}/${groupItems.length}`;
      const linkTitle =
        filteredCount !== undefined
          ? `${group ? group.label : "全部分组"} · 当前筛选 ${filteredCount} · ${badgeTitle}`
          : `${group ? group.label : "全部分组"} · ${badgeTitle}`;
      return html`<a
        class="group-nav__link"
        data-group-link
        data-group-label="${label.toLowerCase()}"
        href="/${filterSearch(filter, { group: group?.key, page: undefined })}"
        title="${linkTitle}"
        ${current ? html`aria-current="true"` : ""}
      >
        <span class="group-nav__name">${label}</span>
        ${
          !group
            ? ""
            : filteredCount !== undefined
              ? html`<span class="group-nav__count">${filteredCount}/${groupItems.length}</span>`
              : filter.status === "pending"
                ? html`<span class="${badgeClass}"
                    >${awaitingOnly ? html`<span class="group-nav__dot" aria-hidden="true"></span>` : ""}${pendingCount}</span
                  >`
                : html`<span class="group-nav__count">${done}/${groupItems.length}</span>`
        }
      </a>`;
    };

    const statusTab = (value: ListStatus, label: string) => {
      const count = statusScope.filter((item) =>
        matchesFilter(item, state(item), { status: value }),
      ).length;
      const isCurrent = value === filter.status;
      return html`<a
        class="status-tab${count === 0 && !isCurrent ? " is-zero" : ""}"
        href="/${filterSearch(filter, { status: value, page: undefined })}"
        title="${STATUS_DESCRIPTIONS[value]}"
        ${isCurrent ? html`aria-current="true"` : ""}
      >
        ${label}<span class="tab-count">${count}</span>
      </a>`;
    };

    const appliedAllCount = appliedScope.length;
    const unappliedCount = appliedScope.filter((item) => !state(item).applied).length;
    const appliedCount = appliedScope.filter((item) => state(item).applied).length;
    const appliedValue = filter.applied ?? ALL_SEVERITY;
    const appliedSelect = html`<ui-field
      class="filter-bar__control filter-popover__field"
      ${filter.applied ? html`data-filter-active="true"` : ""}
    >
      <ui-field-label class="filter-popover__label">落地状态</ui-field-label>
      <ui-select name="applied" default-value="${appliedValue}" data-autosubmit-select>
        <ui-select-trigger>
          <button type="button" title="按落地状态筛选">
            <ui-select-value></ui-select-value>
          </button>
        </ui-select-trigger>
        <ui-select-content>
          <ui-select-item value="${ALL_SEVERITY}" label="全部">
            全部（${appliedAllCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="unapplied" label="未落地">
            未落地（${unappliedCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="applied" label="已落地">
            已落地（${appliedCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
        </ui-select-content>
      </ui-select>
    </ui-field>`;

    const assigneeCount = (value: string) =>
      assigneeScope.filter((item) =>
        matchesFilter(
          item,
          state(item),
          { assignee: value },
          activity.get(item.id),
          searchContexts?.get(item.id),
          user.username,
        ),
      ).length;
    const assigneeAllCount = assigneeScope.length;
    const mineCount = assigneeCount("mine");
    const unassignedCount = assigneeCount("unassigned");
    const memberAssigneeOptions = enabledUsers.filter(
      (member) => member.username !== user.username,
    );
    const memberByUsername = new Map(enabledUsers.map((member) => [member.username, member]));
    const assigneeValue = filter.assignee ?? ALL_SEVERITY;
    const hasCustomAssignee = Boolean(
      filter.assignee &&
      filter.assignee !== "mine" &&
      filter.assignee !== "unassigned" &&
      !memberAssigneeOptions.some((member) => member.username === filter.assignee),
    );
    const assigneeSelect = html`<ui-field
      class="filter-bar__control filter-popover__field"
      ${filter.assignee ? html`data-filter-active="true"` : ""}
    >
      <ui-field-label class="filter-popover__label">负责人</ui-field-label>
      <ui-select name="assignee" default-value="${assigneeValue}" data-autosubmit-select>
        <ui-select-trigger>
          <button type="button" title="按负责人筛选">
            <ui-select-value></ui-select-value>
          </button>
        </ui-select-trigger>
        <ui-select-content>
          <ui-select-item value="${ALL_SEVERITY}" label="全部">
            全部（${assigneeAllCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="mine" label="我负责">
            我负责（${mineCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="unassigned" label="未认领">
            未认领（${unassignedCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          ${memberAssigneeOptions.map(
            (member) =>
              html`<ui-select-item value="${member.username}" label="${member.displayName}">
                ${member.displayName}（${assigneeCount(member.username)}）
                <ui-select-item-indicator></ui-select-item-indicator>
              </ui-select-item>`,
          )}
          ${
            hasCustomAssignee
              ? html`<ui-select-item value="${filter.assignee!}" label="${filter.assignee!}">
                  负责人：${filter.assignee!}
                  <ui-select-item-indicator></ui-select-item-indicator>
                </ui-select-item>`
              : ""
          }
        </ui-select-content>
      </ui-select>
    </ui-field>`;

    const sortValue = filter.sort ?? "default";
    const sortTitle = `排序：${SORT_LABELS[sortValue]}`;
    const sortSelect = html`<ui-field
      class="filter-bar__control filter-bar__sort"
      ${filter.sort ? html`data-filter-active="true"` : ""}
    >
      <ui-field-label class="sr-only">排序方式</ui-field-label>
      <ui-select name="sort" default-value="${sortValue}" data-autosubmit-select>
        <ui-select-trigger>
          <button
            type="button"
            class="filter-icon-btn filter-icon-btn--sort"
            title="${sortTitle}"
            aria-label="${sortTitle}"
            data-sort-trigger
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M5 3.5v9M5 3.5 3 5.5M5 3.5l2 2M11 12.5v-9M11 12.5l-2-2M11 12.5l2-2" />
            </svg>
            <ui-select-value class="sr-only"></ui-select-value>
          </button>
        </ui-select-trigger>
        <ui-select-content>
          ${SORT_ORDERS.map(
            (order) =>
              html`<ui-select-item value="${order}" label="${SORT_LABELS[order]}">
                ${SORT_LABELS[order]}
                <ui-select-item-indicator></ui-select-item-indicator>
              </ui-select-item>`,
          )}
        </ui-select-content>
      </ui-select>
    </ui-field>`;

    const presentSeverities = new Set(review.items.map((item) => item.severity));
    const severityOptions = [
      ...config.severities.filter((value) => presentSeverities.has(value)),
      ...[...presentSeverities]
        .filter(
          (value): value is string => Boolean(value) && !config.severities.includes(value ?? ""),
        )
        .sort(),
    ];
    const severityValue = filter.severity ?? ALL_SEVERITY;
    const severitySelect = severityOptions.length
      ? html`<ui-field
          class="filter-bar__control filter-bar__severity filter-popover__field"
          ${filter.severity ? html`data-filter-active="true"` : ""}
        >
          <ui-field-label class="filter-popover__label">严重度</ui-field-label>
          <ui-select name="severity" default-value="${severityValue}" data-autosubmit-select>
            <ui-select-trigger>
              <button type="button" title="按严重度筛选">
                <ui-select-value></ui-select-value>
              </button>
            </ui-select-trigger>
            <ui-select-content>
              <ui-select-item value="${ALL_SEVERITY}" label="全部">
                全部
                <ui-select-item-indicator></ui-select-item-indicator>
              </ui-select-item>
              ${severityOptions.map(
                (value) =>
                  html`<ui-select-item value="${value}">
                    ${value}
                    <ui-select-item-indicator></ui-select-item-indicator>
                  </ui-select-item>`,
              )}
              ${
                presentSeverities.has(undefined)
                  ? html`<ui-select-item value="${NO_SEVERITY}">
                      无严重度
                      <ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>`
                  : ""
              }
            </ui-select-content>
          </ui-select>
        </ui-field>`
      : "";

    const involvementCount = (value: "mentioned" | "participated") =>
      involvementScope.filter((item) =>
        matchesFilter(
          item,
          state(item),
          { involvement: value },
          activity.get(item.id),
          searchContexts.get(item.id),
          user.username,
        ),
      ).length;
    const mentionedCount = involvementCount("mentioned");
    const participatedCount = involvementCount("participated");
    const involvementValue = filter.involvement ?? ALL_SEVERITY;
    const involvementSelect = html`<ui-field
      class="filter-bar__control filter-popover__field"
      ${filter.involvement ? html`data-filter-active="true"` : ""}
    >
      <ui-field-label class="filter-popover__label">与我相关</ui-field-label>
      <ui-select name="involvement" default-value="${involvementValue}" data-autosubmit-select>
        <ui-select-trigger>
          <button type="button" title="按参与度或 @提及 筛选">
            <ui-select-value></ui-select-value>
          </button>
        </ui-select-trigger>
        <ui-select-content>
          <ui-select-item value="${ALL_SEVERITY}" label="全部">
            全部（${involvementScope.length}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="mentioned" label="提到我">
            提到我（${mentionedCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
          <ui-select-item value="participated" label="我参与">
            我参与（${participatedCount}）
            <ui-select-item-indicator></ui-select-item-indicator>
          </ui-select-item>
        </ui-select-content>
      </ui-select>
    </ui-field>`;

    const activePopoverFilterCount = [
      filter.severity,
      filter.applied,
      filter.assignee,
      filter.involvement,
    ].filter(Boolean).length;
    const filterResetHref = `/${filterSearch(filter, {
      severity: undefined,
      applied: undefined,
      assignee: undefined,
      involvement: undefined,
      page: undefined,
    })}`;
    const filterTriggerLabel =
      activePopoverFilterCount > 0 ? `筛选条件（已选 ${activePopoverFilterCount} 项）` : "筛选条件";
    const filterPopover = html`<ui-popover class="filter-popover" side="bottom" align="end">
      <ui-popover-trigger>
        <button
          type="button"
          class="filter-icon-btn"
          title="${filterTriggerLabel}"
          aria-label="${filterTriggerLabel}"
          data-filter-trigger
          ${activePopoverFilterCount > 0 ? html`data-filter-active="true"` : ""}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M2.5 3.5h11l-4.2 4.8v4.2l-2.6-1.3V8.3L2.5 3.5Z" />
          </svg>
          <span
            class="filter-icon-btn__count"
            data-filter-count
            ${activePopoverFilterCount === 0 ? "hidden" : ""}
            >${activePopoverFilterCount > 0 ? activePopoverFilterCount : ""}</span
          >
        </button>
      </ui-popover-trigger>
      <ui-popover-content class="filter-popover__content">
        <div class="filter-popover__head">
          <ui-popover-title class="filter-popover__title">筛选条件</ui-popover-title>
          <a
            class="field-action"
            href="${filterResetHref}"
            data-filter-reset
            ${activePopoverFilterCount === 0 ? "hidden" : ""}
            >重置</a
          >
        </div>
        <div class="filter-popover__fields">
          ${severitySelect} ${appliedSelect} ${assigneeSelect} ${involvementSelect}
        </div>
      </ui-popover-content>
    </ui-popover>`;

    const activeFilterChips: Array<{ label: string; href: string; removeLabel: string }> = [];
    if (filter.severity) {
      const label = filter.severity === NO_SEVERITY ? "无严重度" : filter.severity;
      activeFilterChips.push({
        label,
        href: `/${filterSearch(filter, { severity: undefined, page: undefined })}`,
        removeLabel: `移除严重度筛选：${label}`,
      });
    }
    if (filter.applied) {
      const label = filter.applied === "applied" ? "已落地" : "未落地";
      activeFilterChips.push({
        label,
        href: `/${filterSearch(filter, { applied: undefined, page: undefined })}`,
        removeLabel: `移除落地筛选：${label}`,
      });
    }
    if (filter.assignee) {
      const matchedMember = memberByUsername.get(filter.assignee);
      const label =
        filter.assignee === "mine"
          ? "我负责"
          : filter.assignee === "unassigned"
            ? "未认领"
            : `负责：${matchedMember ? matchedMember.displayName : filter.assignee}`;
      activeFilterChips.push({
        label,
        href: `/${filterSearch(filter, { assignee: undefined, page: undefined })}`,
        removeLabel: `移除负责人筛选：${label}`,
      });
    }
    if (filter.involvement) {
      const label = filter.involvement === "mentioned" ? "提到我" : "我参与";
      activeFilterChips.push({
        label,
        href: `/${filterSearch(filter, { involvement: undefined, page: undefined })}`,
        removeLabel: `移除参与度筛选：${label}`,
      });
    }
    if (filter.sort) {
      const label = SORT_LABELS[filter.sort];
      activeFilterChips.push({
        label,
        href: `/${filterSearch(filter, { sort: undefined, page: undefined })}`,
        removeLabel: `恢复默认排序`,
      });
    }

    const allowBatch = canComment(user.role) && pagedItems.length > 0;
    const allowResolve = canResolve(user.role);
    const batchEligibleItems = allowResolve
      ? pagedItems.filter((item) => {
          const s = state(item);
          return (
            s.status === "clarified" &&
            !s.applied &&
            Boolean(activity.get(item.id)?.latestClarification)
          );
        })
      : [];

    const queueList = totalItems
      ? html`<ul class="queue-list">
          ${pagedItems.map((item) => {
            const itemActivity = activity.get(item.id);
            const { status, awaitingReply, applied } = state(item);
            const isSelected = selectedItem?.id === item.id;
            const latestClarId = itemActivity?.latestClarification?.id;
            const batchEligible =
              allowResolve && status === "clarified" && !applied && latestClarId !== undefined;
            const assignee = itemActivity?.latestAssignment?.assignee;
            return html`<li
              class="queue-item${isSelected ? " is-selected" : ""}"
              data-item-row
              data-item-id="${item.id}"
            >
              <div class="queue-item__top">
                <span class="queue-item__lead">
                  ${
                    allowBatch
                      ? html`<input
                          type="checkbox"
                          class="batch-check"
                          form="batch-resolve-form"
                          name="item"
                          value="${batchEligible ? `${item.id}:${latestClarId}` : item.id}"
                          aria-label="选择 ${item.id} 批量操作"
                          data-batch-checkbox
                          data-resolve-eligible="${batchEligible ? "1" : "0"}"
                          hidden
                        />`
                      : ""
                  }
                  <span class="queue-item__id mono">${item.id}</span>
                  ${item.severity ? severity(item.severity) : ""}
                  <span class="tag tag--draft" data-draft-badge hidden>草稿</span>
                </span>
                <span class="status-cell">
                  ${statusChip(status)} ${awaitingReply ? queueAwaitingFlag() : ""}
                  ${applied ? queueAppliedFlag() : ""}
                </span>
              </div>
              <a
                class="item-link"
                href="/items/${encodeURIComponent(item.id)}${itemSearch}"
                ${isSelected ? html`aria-current="true"` : ""}
                >${plain(item.title)}</a
              >
              ${
                !filter.group || (itemActivity && itemActivity.entryCount > 0) || assignee
                  ? html`<div class="queue-item__foot">
                      <span class="queue-item__origin">
                        ${
                          !filter.group
                            ? html`<span class="queue-item__group"
                                >${groupLabel(workspace, item.group.title, item.group)}</span
                              >`
                            : ""
                        }
                        ${
                          assignee
                            ? html`<span class="tag tag--assignee" title="当前负责人"
                                >${assignee.displayName}</span
                              >`
                            : ""
                        }
                      </span>
                      ${
                        itemActivity && itemActivity.entryCount > 0
                          ? html`<span class="queue-item__meta mono"
                              >${itemActivity.entryCount} 条 ·
                              ${timeTag(itemActivity.lastActivity)}</span
                            >`
                          : ""
                      }
                    </div>`
                  : ""
              }
            </li>`;
          })}
        </ul>`
      : activeFilter
        ? emptyState(
            "当前筛选条件下无匹配条目",
            { href: "/", label: "清除筛选" },
            "可以放宽状态、分组或关键词后再试。",
          )
        : review.items.length
          ? html`<div class="zero-inbox" data-zero-inbox>
              <p class="zero-inbox__kicker mono">ALL CLEAR · 清零完成</p>
              <h2 class="zero-inbox__title">当前所有审核条目均已澄清</h2>
              <p class="zero-inbox__desc">暂无待处理项，可导出归档纪要或回看全部历史记录。</p>
              <dl class="zero-inbox__stats">
                <div>
                  <dt>总条目</dt>
                  <dd class="mono">${review.items.length}</dd>
                </div>
                <div>
                  <dt>已澄清</dt>
                  <dd class="mono">${clarified(review.items)}</dd>
                </div>
                <div>
                  <dt>已落地</dt>
                  <dd class="mono">${review.items.filter((it) => state(it).applied).length}</dd>
                </div>
              </dl>
              <div class="zero-inbox__actions">
                <ui-button>
                  <a data-variant="solid" data-size="sm" href="/?status=all">查看全部条目</a>
                </ui-button>
                <ui-button>
                  <a data-size="sm" href="/export.html" data-zero-inbox-export>导出离线报告</a>
                </ui-button>
              </div>
            </div>`
          : emptyState("审核文档中暂无条目", undefined, "请在配置的审核文档中添加条目后刷新。");

    const sections = groupSections(review.groups);
    const groupFilterInput =
      review.groups.length > 8
        ? html`<input
            type="search"
            class="group-rail__search"
            placeholder="筛选分组…"
            aria-label="筛选分组"
            data-group-filter
          />`
        : "";
    const groupNavInner = html`${groupFilterInput}${groupLink(undefined)}
    ${sections.map((section) =>
      sections.length > 1
        ? html`<span class="group-rail__sep" aria-hidden="true"></span>
            <span class="group-nav__section">
              ${section.groups[0] ? groupLabel(workspace, section.title, section.groups[0]) : section.title}
            </span>
            ${section.groups.map(groupLink)}`
        : section.groups.map(groupLink),
    )}`;

    const pageHref = (targetPage: number) =>
      `/${filterSearch(filter, { page: targetPage > 1 ? targetPage : undefined })}`;
    const listFooter = totalItems
      ? html`<div class="master-foot">
          <span class="master-foot__range"
            >第 ${displayStart}–${displayEnd} 条，共 ${totalItems} 条</span
          >
          ${
            allowBatch
              ? html`<button
                  type="button"
                  class="field-action batch-toggle-btn"
                  data-batch-toggle
                  aria-expanded="false"
                >
                  批量操作
                </button>`
              : ""
          }
          ${
            totalPages > 1
              ? html`<nav class="pagination" aria-label="分页">
                  ${
                    currentPage > 1
                      ? html`<ui-button>
                          <a data-size="sm" href="${pageHref(currentPage - 1)}" title="上一页">‹</a>
                        </ui-button>`
                      : html`<ui-button disabled>
                          <button type="button" data-size="sm" aria-label="上一页">‹</button>
                        </ui-button>`
                  }
                  <div class="pagination__pages">
                    ${pageNumbers(currentPage, totalPages).map((entry) =>
                      entry === "ellipsis"
                        ? html`<span class="pagination__ellipsis" aria-hidden="true">…</span>`
                        : html`<a
                            class="pagination__page"
                            href="${pageHref(entry)}"
                            ${entry === currentPage ? html`aria-current="page"` : ""}
                            >${entry}</a
                          >`,
                    )}
                  </div>
                  ${
                    currentPage < totalPages
                      ? html`<ui-button>
                          <a data-size="sm" href="${pageHref(currentPage + 1)}" title="下一页">›</a>
                        </ui-button>`
                      : html`<ui-button disabled>
                          <button type="button" data-size="sm" aria-label="下一页">›</button>
                        </ui-button>`
                  }
                </nav>`
              : ""
          }
        </div>`
      : "";

    const batchBarHtml = allowBatch
      ? html`<div id="batch-resolve-bar" class="batch-bar" data-batch-bar hidden>
          <form
            id="batch-resolve-form"
            method="post"
            action="/items/batch-resolve${itemSearch}"
            class="batch-bar__form"
          >
            <div class="batch-bar__head">
              <span class="batch-bar__count" data-batch-count>已选 0 项</span>
              <div class="batch-bar__links">
                <button type="button" class="field-action" data-batch-select-all>全选本页</button>
                <button type="button" class="field-action" data-batch-clear>清空</button>
                <button type="button" class="field-action" data-batch-toggle>退出</button>
              </div>
            </div>
            <div class="batch-bar__controls">
              <ui-field class="batch-bar__assign">
                <ui-field-label class="sr-only">批量指派负责人</ui-field-label>
                <ui-select name="assigneeId" default-value="${user.id}">
                  <ui-select-trigger>
                    <button type="button" title="选择批量指派目标">
                      <ui-select-value></ui-select-value>
                    </button>
                  </ui-select-trigger>
                  <ui-select-content>
                    <ui-select-item value="${user.id}" label="认领给我（${user.displayName}）">
                      认领给我（${user.displayName}）
                      <ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>
                    <ui-select-item value="none" label="释放认领">
                      释放认领（未认领）
                      <ui-select-item-indicator></ui-select-item-indicator>
                    </ui-select-item>
                    ${memberAssigneeOptions.map(
                      (member) =>
                        html`<ui-select-item value="${member.id}" label="${member.displayName}">
                          ${member.displayName}
                          <ui-select-item-indicator></ui-select-item-indicator>
                        </ui-select-item>`,
                    )}
                  </ui-select-content>
                </ui-select>
              </ui-field>
              <ui-button disabled>
                <button
                  type="submit"
                  formaction="/items/batch-assign${itemSearch}"
                  data-size="sm"
                  data-batch-assign-submit
                  disabled
                >
                  批量指派
                </button>
              </ui-button>
            </div>
            ${
              allowResolve && batchEligibleItems.length > 0
                ? html`<div class="batch-bar__controls">
                    <ui-input class="batch-bar__note">
                      <input
                        type="text"
                        name="note"
                        maxlength="1000"
                        aria-label="统一落地说明"
                        placeholder="统一落地说明（选填，如提交号或文档路径）"
                      />
                    </ui-input>
                    <ui-button disabled>
                      <button
                        type="submit"
                        data-variant="solid"
                        data-size="sm"
                        data-batch-submit
                        data-agent-confirm="批量将选中条目当前澄清标记为已落地"
                        disabled
                      >
                        批量标记已落地
                      </button>
                    </ui-button>
                  </div>`
                : ""
            }
          </form>
        </div>`
      : "";

    const batchReceiptSummary = batchReceipt
      ? batchReceipt.action === "assigned"
        ? `已批量指派给 ${batchReceipt.assigneeLabel ?? "指定成员"} ${batchReceipt.succeeded.length} 条`
        : batchReceipt.action === "unassigned"
          ? `已批量释放认领 ${batchReceipt.succeeded.length} 条`
          : `已批量${batchReceipt.action === "applied" ? "标记已落地" : "取消已落地"} ${batchReceipt.succeeded.length} 条`
      : "";
    const batchAlertHtml =
      opts.form?.kind === "batch"
        ? alert("danger", "批量操作失败", opts.form.error)
        : batchReceipt
          ? html`<div
              class="alert alert--${batchReceipt.failed.length > 0 ? "accent" : "success"} alert--dismissible batch-receipt"
              role="status"
            >
              <div class="alert__content">
                ${batchReceiptSummary}${
                  batchReceipt.failed.length > 0
                    ? `；${batchReceipt.failed.length} 条跳过：${batchReceipt.failed.map((f) => `${f.id}（${f.reason}）`).join("、")}`
                    : ""
                }
              </div>
              <button type="button" class="alert__dismiss" data-dismiss-alert aria-label="关闭提示">
                ×
              </button>
            </div>`
          : "";

    const detail = selectedItem
      ? await renderDetailPane({
          c,
          workspace,
          activity,
          searchContexts,
          enabledUsers,
          filter: pageFilter,
          items: ordered,
          item: selectedItem,
          index: selectedIndex,
          form: opts.form?.kind === "batch" ? undefined : opts.form,
          httpStatus: opts.httpStatus ?? 200,
        })
      : {
          skipLink: "" as Html,
          stageHtml: html`<div class="detail-empty">
            <div class="detail-empty__inner">
              <span class="detail-empty__mark mono" aria-hidden="true">0</span>
              <p class="detail-empty__title">
                ${
                  activeFilter
                    ? "当前筛选下暂无条目"
                    : review.items.length
                      ? "当前分类已全部处理"
                      : "暂无审核条目"
                }
              </p>
              <p class="detail-empty__hint muted">
                ${
                  activeFilter
                    ? "调整分组、状态或关键词，或清除筛选以查看全部条目。"
                    : review.items.length
                      ? "可切换至「全部」回顾既有结论，或前往项目文档查看原文。"
                      : "在配置关联的审核文档中添加条目后刷新页面即可。"
                }
              </p>
            </div>
          </div>`,
        };

    const triageHtml = html`${detail.skipLink}
      <div class="triage-shell">
        ${
          review.groups.length > 0
            ? html`<nav id="group-rail" class="group-rail group-nav" aria-label="分组筛选">
                ${groupNavInner}
              </nav>`
            : ""
        }
        <div class="triage-panes">
          <aside id="master-queue" class="triage-master">
            <div class="master-head">
              <nav class="status-tabs" aria-label="状态">
                <span
                  class="status-tabs__group status-tabs__group--states"
                  role="group"
                  aria-label="状态筛选"
                >
                  ${statusTab("pending", LIST_STATUS_LABELS.pending)}
                  ${statusTab("open", LIST_STATUS_LABELS.open)}
                  ${statusTab("stale", LIST_STATUS_LABELS.stale)}
                  ${statusTab("awaiting", LIST_STATUS_LABELS.awaiting)}
                  ${statusTab("clarified", LIST_STATUS_LABELS.clarified)}
                  ${statusTab("all", LIST_STATUS_LABELS.all)}
                </span>
              </nav>
              <form
                class="filter-bar"
                method="get"
                action="/"
                role="search"
                data-active-query="${filter.q ? "1" : "0"}"
              >
                ${filter.group ? html`<input type="hidden" name="group" value="${filter.group}" />` : ""}
                ${filter.status ? html`<input type="hidden" name="status" value="${filter.status}" />` : ""}
                <ui-field class="filter-bar__search">
                  <ui-field-label class="sr-only">关键词</ui-field-label>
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
                        name="q"
                        value="${filter.q ?? ""}"
                        placeholder="搜索编号、正文或成员"
                        accesskey="q"
                        data-shortcut-target="search"
                      />
                    </ui-input>
                    <kbd class="filter-bar__kbd" aria-hidden="true">/</kbd>
                    <ui-input-clear>
                      <button type="button" aria-label="清空搜索">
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
                <div class="filter-bar__controls">
                  ${filterPopover} ${sortSelect}
                  <ui-button class="filter-bar__submit">
                    <button type="submit" data-size="sm" class="filter-bar__submit">筛选</button>
                  </ui-button>
                </div>
              </form>
              ${
                activeFilter
                  ? html`<div class="master-active-bar">
                      ${
                        activeFilterChips.length > 0
                          ? html`<div class="filter-chips" aria-label="已选筛选条件">
                              ${activeFilterChips.map(
                                (chip) =>
                                  html`<a
                                    class="filter-chip"
                                    href="${chip.href}"
                                    data-filter-chip
                                    aria-label="${chip.removeLabel}"
                                    title="${chip.removeLabel}"
                                  >
                                    <span>${chip.label}</span>
                                    <span class="filter-chip__x" aria-hidden="true">×</span>
                                  </a>`,
                              )}
                            </div>`
                          : ""
                      }
                      <div class="master-active-bar__meta">
                        <span>筛选命中 ${totalItems} 条</span>
                        <span class="master-active-bar__actions">
                          <a
                            class="field-action"
                            href="/export.md${filterSearch({ ...filter, page: undefined, sort: undefined })}"
                            title="以 Markdown 导出当前筛选命中的条目子集"
                            >导出筛选</a
                          >
                          <a
                            class="field-action"
                            href="/export.json${filterSearch({ ...filter, page: undefined, sort: undefined })}"
                            title="以 JSON 导出当前筛选命中的条目子集"
                            >JSON</a
                          >
                          <a
                            class="field-action"
                            href="/export.csv${filterSearch({ ...filter, page: undefined, sort: undefined })}"
                            title="以 CSV 导出当前筛选命中的条目子集"
                            >CSV</a
                          >
                          <a
                            class="field-action"
                            href="/export.html${filterSearch({ ...filter, page: undefined, sort: undefined })}"
                            title="以离线 HTML 报告导出当前筛选命中的条目子集"
                            >HTML</a
                          >
                          <a class="field-action" href="/">清除筛选</a>
                        </span>
                      </div>
                    </div>`
                  : ""
              }
            </div>
            ${batchAlertHtml} ${batchBarHtml}
            <div class="master-list">${queueList}</div>
            ${listFooter}
          </aside>
          <div
            class="split-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整列表栏宽度"
            aria-valuemin="280"
            aria-valuemax="520"
            aria-valuenow="360"
            tabindex="0"
            data-split-resizer
            title="拖拽调整队列宽度（双击重置）"
          ></div>
          <section id="detail-stage" class="triage-detail">${detail.stageHtml}</section>
        </div>
      </div>`;

    return c.html(
      page(
        c,
        opts.pageKind === "item" && selectedItem ? selectedItem.id : "待澄清项",
        "items",
        triageHtml,
        { pageKind: opts.pageKind },
      ),
      opts.httpStatus ?? 200,
    );
  };

  app.get("/", (c) => renderTriage(c, { pageKind: "list" }));

  interface DetailPaneParams {
    c: Context<Env>;
    workspace: Workspace;
    activity: Map<string, ItemActivity>;
    searchContexts?: Map<string, ItemSearchContext>;
    enabledUsers: User[];
    filter: ListFilter;
    items: ReviewItem[];
    item: ReviewItem;
    index: number;
    form?: FormState;
    httpStatus: 200 | 409 | 422;
  }

  const renderDetailPane = async ({
    c,
    workspace,
    activity,
    searchContexts,
    enabledUsers,
    filter,
    items,
    item,
    index,
    form,
    httpStatus,
  }: DetailPaneParams): Promise<{ skipLink: Html; stageHtml: Html }> => {
    const { user } = session(c);
    const allowComment = canComment(user.role);
    const allowResolve = canResolve(user.role);
    const search = filterSearch(filter);
    const receiptToken = c.req.query("receipt");
    const receipt = receiptToken ? receipts.get(receiptToken) : undefined;
    const showReceipt =
      !form &&
      receipt &&
      receipt.sessionHash === session(c).hash &&
      receipt.target === item.id &&
      receipt.expires > Date.now();
    if (showReceipt && receiptToken) receipts.delete(receiptToken);
    const [history, discussionAcks] = await Promise.all([
      entries.entriesFor(item.id),
      entries.discussionAcksFor(item.id),
    ]);
    const clarifications = history.filter((entry) => entry.kind === "clarification");
    const clarification = clarifications.at(-1);
    const prevClarification = clarifications.length >= 2 ? clarifications.at(-2) : undefined;
    const clarificationVersionById = new Map(
      clarifications.map((entry, idx) => [entry.id, idx + 1]),
    );
    const itemActivity = activity.get(item.id);
    const { status, awaitingReply, applied } = itemState(item, itemActivity);
    const latestResolution = itemActivity?.latestResolution;
    const answeredThrough = Math.max(
      clarification?.id ?? 0,
      discussionAcks.at(-1)?.afterEntryId ?? 0,
    );
    const isAwaitingComment = (entry: Entry) =>
      entry.kind === "comment" &&
      !entry.retracted &&
      commentNeedsReply(entry) &&
      entry.id > answeredThrough;
    // Review text is rendered before the page so the references it links can be excerpted.
    const compactDocPath = compactDocumentFor(workspace, item);
    const compactDoc = compactDocPath ? workspace.resolve(compactDocPath) : undefined;
    const refs: DocRef[] = [];
    const mentions = new Map(
      enabledUsers.map((member) => [member.username.toLowerCase(), member.displayName]),
    );
    const env: RefEnv = { ...refEnv(workspace, item), refs, mentions };
    const SUGGESTION_FIELD_RE = /^(建议|推荐|suggestion|recommendation)$/i;
    const renderFieldValue = (label: string, value: string): Html => {
      const adoptable = canClarify(user.role) && SUGGESTION_FIELD_RE.test(label.trim());
      const split = splitNumberedField(value);
      if (!split) {
        if (!adoptable) return inline(value, env);
        return html`<span class="field-value--adoptable">
          <span class="field-value__body">${inline(value, env)}</span>
          <button
            type="button"
            class="field-adopt-btn"
            data-adopt-suggestion="${value}"
            title="采纳此建议填入澄清框"
          >
            采纳
          </button>
        </span>`;
      }
      return html`${split.lead ? html`<p class="field-list__lead">${inline(split.lead, env)}</p>` : ""}
        <ol class="field-list">
          ${split.items.map(
            (entry) =>
              html`<li class="field-list__item${adoptable ? " field-list__item--adoptable" : ""}">
                <span class="field-list__index mono">${entry.marker}</span>
                <span class="field-list__text">${inline(entry.text, env)}</span>
                ${
                  adoptable
                    ? html`<button
                        type="button"
                        class="field-adopt-btn"
                        data-adopt-suggestion="${entry.text}"
                        title="采纳此建议填入澄清框"
                      >
                        采纳
                      </button>`
                    : ""
                }
              </li>`,
          )}
        </ol>`;
    };
    const fields = item.fields.map((field) => ({
      label: field.label,
      value: renderFieldValue(field.label, field.value),
    }));
    const reviewBody = item.body ? raw(reviewMd.render(item.body, env)) : undefined;
    const excerpts = buildExcerpts(
      refs,
      (path) => workspace.resolve(path)?.source,
      getExcerptCache(workspace),
    );
    const backlinks = items
      .filter((other) => other.related.includes(item.id))
      .map((other) => other.id);

    // Paging walks the filtered list in review order; the current item may have left the filter
    // (e.g. just clarified while viewing "未澄清"), so neighbours are found by review position.
    const inFilter = (candidate: ReviewItem) =>
      matchesFilter(
        candidate,
        itemState(candidate, activity.get(candidate.id)),
        filter,
        activity.get(candidate.id),
        searchContexts?.get(candidate.id),
        user.username,
      );
    const matching = items.filter(inFilter);
    const previous = items.slice(0, index).filter(inFilter).at(-1);
    const nextOutcome = nextInFilter(items, index, filter, activity, searchContexts, user.username);
    const next = nextOutcome?.item;
    const position = matching.indexOf(item);

    const prefill = c.req.query("prefill") === "1";
    const matchingPosById = new Map(matching.map((candidate, idx) => [candidate.id, idx]));
    const itemHref = (target: string) => {
      const targetPos = matchingPosById.get(target);
      if (targetPos !== undefined) {
        const targetPage = Math.floor(targetPos / PAGE_SIZE) + 1;
        const targetSearch = filterSearch(filter, {
          page: targetPage > 1 ? targetPage : undefined,
        });
        return `/items/${encodeURIComponent(target)}${targetSearch}`;
      }
      return `/items/${encodeURIComponent(target)}${search}`;
    };
    const prefillParams = new URLSearchParams(search.slice(1));
    prefillParams.set("prefill", "1");
    const prefillHref = `/items/${encodeURIComponent(item.id)}?${prefillParams}#clarify`;
    const pagerButton = (
      target: ReviewItem | undefined,
      label: string,
      shortcut: string,
      shortcutTarget: "prev" | "next",
    ) =>
      target
        ? html`<ui-button>
            <a
              data-size="sm"
              href="${itemHref(target.id)}"
              accesskey="${shortcut}"
              data-shortcut-target="${shortcutTarget}"
              >${label} <kbd class="kbd" aria-hidden="true">${shortcut.toUpperCase()}</kbd></a
            >
          </ui-button>`
        : html`<ui-button disabled>
            <button type="button" data-size="sm">${label}</button>
          </ui-button>`;
    const itemById = new Map(workspace.review.items.map((candidate) => [candidate.id, candidate]));
    const idLinks = (ids: string[]) =>
      ids.map((relatedId) => {
        const relatedItem = itemById.get(relatedId);
        const relatedState = relatedItem
          ? itemState(relatedItem, activity.get(relatedId))
          : undefined;
        const titleAttr = relatedItem ? `${relatedId} · ${relatedItem.title}` : relatedId;
        return html`<a
          class="tag tag--id tag--id-linked"
          href="${itemHref(relatedId)}"
          title="${titleAttr}"
          data-item-preview="${relatedId}"
          >${relatedState ? html`<span class="tag__dot tag__dot--${relatedState.status}" aria-hidden="true"></span>` : ""}${relatedId}</a
        >`;
      });

    const historyById = new Map(history.map((entry) => [entry.id, entry]));
    const latestActiveEntryId = history.reduce(
      (max, entry) => (!entry.retracted && entry.id > max ? entry.id : max),
      0,
    );
    const commentsByAnchor = new Map<string, InlineCommentItem[]>();
    const driftedAnchors = new Map<number, { path: string; line: number }>();
    const excerptLineKeys = new Set<string>();
    for (const ex of excerpts) {
      for (const win of ex.windows) {
        for (const l of win.lines) excerptLineKeys.add(`${ex.path}:${l.number}`);
      }
    }
    const inlineRenderedIds = new Set<number>();
    for (const entry of history) {
      if (entry.kind !== "comment" || entry.retracted) continue;
      if (entry.anchor) {
        const anchorDoc = workspace.resolve(entry.anchor.docPath);
        const relocated = anchorDoc
          ? relocateAnchor(entry.anchor, anchorDoc.source)
          : ({ status: "drifted", originalLine: entry.anchor.lineNumber } as const);
        if (relocated.status === "drifted") {
          driftedAnchors.set(entry.id, {
            path: entry.anchor.docPath,
            line: entry.anchor.lineNumber,
          });
          continue;
        }
        const parsedAnchor = parseAnchoredComment(entry.body) ?? {
          path: entry.anchor.docPath,
          line: relocated.line,
          body: entry.body,
        };
        const key = `${entry.anchor.docPath}:${relocated.line}`;
        const list = commentsByAnchor.get(key) ?? [];
        list.push({
          entry,
          parsed: { ...parsedAnchor, path: entry.anchor.docPath, line: relocated.line },
          relocation:
            relocated.status === "relocated"
              ? { from: relocated.originalLine, to: relocated.line }
              : undefined,
          awaiting: isAwaitingComment(entry),
        });
        commentsByAnchor.set(key, list);
        if (excerptLineKeys.has(key)) inlineRenderedIds.add(entry.id);
        continue;
      }
      const parsedAnchor = parseAnchoredComment(entry.body);
      if (!parsedAnchor) continue;
      const key = `${parsedAnchor.path}:${parsedAnchor.line}`;
      const list = commentsByAnchor.get(key) ?? [];
      list.push({ entry, parsed: parsedAnchor, awaiting: isAwaitingComment(entry) });
      commentsByAnchor.set(key, list);
      if (excerptLineKeys.has(key)) inlineRenderedIds.add(entry.id);
    }

    const entryAnchorId = (entryId: number) =>
      inlineRenderedIds.has(entryId) ? `inline-entry-${entryId}` : `entry-${entryId}`;
    const entrySnippet = (body: string, maxLen = 48) => {
      const parsed = parseAnchoredComment(body);
      const compact = (parsed ? parsed.body : body).replace(/\s+/g, " ").trim();
      return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
    };
    const renderReplyQuote = (entry: Entry) => {
      if (entry.replyToId === undefined) return "";
      const target = historyById.get(entry.replyToId);
      if (!target) {
        return html`<div class="entry__quote is-retracted">↩ 回复 #${entry.replyToId}</div>`;
      }
      if (target.retracted) {
        return html`<div class="entry__quote is-retracted">
          ↩ 回复 ${target.author.displayName}（#${target.id} · 已撤回）
        </div>`;
      }
      const quoteText = `↩ 回复 ${target.author.displayName}（${ENTRY_LABELS[target.kind]} #${target.id}）：${entrySnippet(target.body)}`;
      return html`<a class="entry__quote" href="#${entryAnchorId(target.id)}" data-entry-jump>
        ${quoteText}
      </a>`;
    };
    const renderEntryActions = (entry: Entry, inlineContext?: InlineReplyContext) => {
      if (entry.retracted || !allowComment) return "";
      const hasSubsequent = latestActiveEntryId > entry.id;
      const canRetract =
        entry.kind === "comment" &&
        (user.role === "admin" || (entry.author.id === user.id && !hasSubsequent));
      const isForceRetract = canRetract && user.role === "admin" && hasSubsequent;
      const label = `${entry.author.displayName}（${ENTRY_LABELS[entry.kind]} #${entry.id}）`;
      const snippet = entrySnippet(entry.body);
      const retractAction = `/items/${encodeURIComponent(item.id)}/comments/${entry.id}/retract${search}`;
      return html`<span class="entry__actions">
        <button
          type="button"
          class="entry__action-btn"
          data-reply-trigger
          data-reply-target="comment"
          data-reply-id="${entry.id}"
          data-reply-label="${label}"
          data-reply-snippet="${snippet}"
          ${inlineContext ? html`data-reply-anchor-path="${inlineContext.path}"` : ""}
          ${inlineContext ? html`data-reply-anchor-line="${inlineContext.line}"` : ""}
        >
          回复
        </button>
        ${
          canClarify(user.role) && entry.kind === "comment"
            ? html`<button
                type="button"
                class="entry__action-btn"
                data-reply-trigger
                data-reply-target="clarify"
                data-reply-id="${entry.id}"
                data-reply-label="${label}"
                data-reply-snippet="${snippet}"
              >
                回复并澄清
              </button>`
            : ""
        }
        ${
          canRetract
            ? html`<form
                method="post"
                action="${retractAction}"
                class="entry__retract-form"
                data-ajax-detail
                data-confirm="${
                  isForceRetract
                    ? `该评论后已有新记录，仅撤回本条评论 #${entry.id}，不会影响后续澄清或评论。确认强制撤回？`
                    : `确认撤回评论 #${entry.id}？撤回后正文将隐藏，时间线保留撤回记录。`
                }"
              >
                <button
                  type="submit"
                  class="entry__action-btn entry__action-btn--danger"
                  data-agent-confirm="${isForceRetract ? `强制撤回评论 #${entry.id}` : `撤回评论 #${entry.id}`}"
                >
                  ${isForceRetract ? "强制撤回" : "撤回"}
                </button>
              </form>`
            : ""
        }
      </span>`;
    };

    const isCurrentClarification = (entry: Entry) => entry.id === clarification?.id;
    const awaitingComments = history.filter(isAwaitingComment);
    const latestAwaitingComment = awaitingComments.at(-1);
    const clarifyOpen =
      !clarification ||
      form?.kind === "clarification" ||
      status === "stale" ||
      awaitingReply ||
      prefill;
    const visibleHistory = history.filter((entry) => !inlineRenderedIds.has(entry.id));
    type TimelineEvent =
      | { kind: "entry"; time: string; id: number; entry: Entry }
      | { kind: "ack"; time: string; id: number; ack: DiscussionAck };
    const timelineEvents: TimelineEvent[] = [
      ...visibleHistory.map((entry) => ({
        kind: "entry" as const,
        time: entry.createdAt,
        id: entry.id,
        entry,
      })),
      ...discussionAcks.map((ack) => ({
        kind: "ack" as const,
        time: ack.createdAt,
        id: ack.id,
        ack,
      })),
    ].sort((a, b) => {
      const cmp = a.time.localeCompare(b.time);
      if (cmp !== 0) return cmp;
      if (a.kind !== b.kind) return a.kind === "entry" ? -1 : 1;
      return a.id - b.id;
    });
    const hasUnanchoredComment = visibleHistory.some(
      (entry) => entry.kind === "comment" && !entry.retracted,
    );
    const hasUnanchoredAwaiting =
      awaitingReply && visibleHistory.some((entry) => isAwaitingComment(entry));
    const historyOpen =
      form?.kind === "retract" ||
      form?.kind === "ack" ||
      hasUnanchoredAwaiting ||
      hasUnanchoredComment ||
      timelineEvents.length > 1;

    const ackView = (ack: DiscussionAck) =>
      html`<li id="ack-${ack.id}" class="entry entry--ack">
        <span class="entry__ack-dot" aria-hidden="true"></span>
        <div class="entry__ack-line muted">
          <span class="entry__author">${ack.by.displayName}</span>
          <span class="tag tag--role">${ROLE_LABELS[ack.by.role]}</span>
          标记已答复（结论不变 · 针对追问
          <a href="#${entryAnchorId(ack.afterEntryId)}" data-entry-jump>#${ack.afterEntryId}</a>）
          ${ack.note ? html`· ${ack.note}` : ""} · ${timeTag(ack.createdAt, { className: "mono" })}
        </div>
      </li>`;

    const entryView = (entry: Entry) => {
      if (entry.retracted) {
        const selfRetracted = entry.retracted.by.id === entry.author.id;
        return html`<li id="entry-${entry.id}" class="entry entry--retracted">
          <span class="entry__retracted-dot" aria-hidden="true"></span>
          <div class="entry__retracted-line muted">
            <span class="entry__id mono">#${entry.id}</span>
            ${
              selfRetracted
                ? `${entry.author.displayName} 撤回了一条评论`
                : `${entry.author.displayName} 的评论已由 ${entry.retracted.by.displayName} 撤回`
            }
            · ${timeTag(entry.retracted.createdAt, { className: "mono" })}
          </div>
        </li>`;
      }
      const awaiting = isAwaitingComment(entry);
      const isPriorComment =
        entry.kind === "comment" && Boolean(clarification) && entry.id < clarification!.id;
      const drifted = driftedAnchors.get(entry.id);
      return html`<li
        id="entry-${entry.id}"
        class="entry entry--${entry.kind}${awaiting ? " entry--awaiting" : ""}${isPriorComment ? " entry--prior" : ""}"
      >
        <ui-avatar aria-hidden="true">
          <ui-avatar-fallback>${Array.from(entry.author.displayName)[0] ?? ""}</ui-avatar-fallback>
        </ui-avatar>
        <div>
          <div class="entry__meta">
            <span class="entry__id mono">#${entry.id}</span>
            ${
              entry.kind === "clarification" && clarifications.length >= 2
                ? html`<span class="tag tag--version mono"
                    >v${clarificationVersionById.get(entry.id) ?? 1}</span
                  >`
                : ""
            }
            <span class="entry__author">${entry.author.displayName}</span>
            <span class="tag tag--role">${ROLE_LABELS[entry.author.role]}</span>
            <span class="muted">${ENTRY_LABELS[entry.kind]}</span>
            ${awaiting ? awaitingChip() : ""} ${timeTag(entry.createdAt, { className: "muted" })}
            ${
              drifted
                ? html`<span class="tag tag--drifted mono"
                    >原锚定行 ${drifted.path}:${drifted.line} 已变动</span
                  >`
                : ""
            }
            ${entry.itemDigest !== item.digest ? staleChip("基于历史版本") : ""}
            ${renderEntryActions(entry)}
          </div>
          ${renderReplyQuote(entry)}
          ${
            isCurrentClarification(entry)
              ? html`<p class="muted entry__deduped">
                  当前生效澄清（见「<a href="#current-clarification">当前澄清</a>」）
                </p>`
              : html`<div class="prose entry__body">${raw(entryMd.render(entry.body, env))}</div>`
          }
        </div>
      </li>`;
    };

    const errorFor = (kind: FormState["kind"]) => {
      if (form?.kind !== kind) return "";
      const errorTitle = httpStatus === 409 ? "提交冲突" : "输入无效";
      if (kind === "clarification" && httpStatus === 409 && form.conflictLatest) {
        const latest = form.conflictLatest;
        return alert(
          "danger",
          errorTitle,
          html`<p>${form.error}</p>
            <div class="conflict-merge" data-conflict-merge>
              <div class="conflict-merge__pane conflict-merge__pane--latest">
                <div class="conflict-merge__head">
                  <span class="conflict-latest__label">
                    最新结论 #${latest.id} ·
                    ${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）
                  </span>
                  <span class="conflict-merge__actions">
                    <button
                      type="button"
                      class="field-action"
                      data-conflict-copy="append"
                      title="将对方最新澄清追加到下方草稿末尾"
                    >
                      追加到草稿
                    </button>
                    <button
                      type="button"
                      class="field-action"
                      data-conflict-copy="replace"
                      title="用对方最新澄清替换下方草稿"
                    >
                      覆盖草稿
                    </button>
                  </span>
                </div>
                <template data-conflict-latest-source>${latest.body}</template>
                <div class="prose conflict-latest__body">
                  ${raw(entryMd.render(latest.body, env))}
                </div>
              </div>
              <div class="conflict-merge__pane conflict-merge__pane--draft">
                <div class="conflict-merge__head">
                  <span class="conflict-latest__label">你的草稿（已保留）</span>
                </div>
                <pre class="conflict-merge__draft">${form.body}</pre>
              </div>
            </div>
            <p class="conflict-merge__hint muted">
              下方表单已自动更新为最新基准版本 #${latest.id}，合并调整后点击提交即可保存新版本。
            </p>`,
        );
      }
      if (kind === "resolution" && form.conflictLatest) {
        const latest = form.conflictLatest;
        return alert(
          "danger",
          errorTitle,
          html`<p>${form.error}</p>
            <div class="conflict-latest">
              <div class="conflict-latest__label">
                ${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）最新澄清：
              </div>
              <div class="prose conflict-latest__body">
                ${raw(entryMd.render(latest.body, env))}
              </div>
            </div>`,
        );
      }
      return alert("danger", errorTitle, form.error);
    };
    const anchorMatchesExcerpt = Boolean(
      form?.kind === "comment" &&
      form.anchor &&
      excerpts.some(
        (ex) =>
          ex.path === form.anchor!.path &&
          ex.windows.some((win) => win.lines.some((l) => l.number === form.anchor!.line)),
      ),
    );
    const commentError =
      form?.kind === "comment" && !anchorMatchesExcerpt ? errorFor("comment") : "";
    const inlineCommentError = anchorMatchesExcerpt ? errorFor("comment") : "";
    const valueFor = (kind: FormState["kind"]) => {
      if (form?.kind === kind && !(kind === "comment" && anchorMatchesExcerpt)) return form.body;
      if (kind === "clarification" && prefill && clarification) return clarification.body;
      return "";
    };
    const action = (kind: string) => `/items/${encodeURIComponent(item.id)}/${kind}${search}`;
    const replyTargetFor = (kind: "clarification" | "comment") => {
      if (form?.kind !== kind || form.replyTo === undefined) return undefined;
      const target = historyById.get(form.replyTo);
      return target && !target.retracted ? target : undefined;
    };
    const renderReplyBanner = (target: Entry | undefined) =>
      html`<div class="reply-banner" data-reply-banner ${target ? "" : "hidden"}>
        <span class="reply-banner__text" data-reply-banner-text>
          ${
            target
              ? `正在回复 ${target.author.displayName}（${ENTRY_LABELS[target.kind]} #${target.id}）：${entrySnippet(target.body)}`
              : ""
          }
        </span>
        <button type="button" class="reply-banner__clear" data-reply-clear aria-label="取消回复">
          ×
        </button>
      </div>`;
    const clarifyReplyTarget = replyTargetFor("clarification");
    const commentReplyTarget = !anchorMatchesExcerpt ? replyTargetFor("comment") : undefined;
    const inlineReplyTarget = anchorMatchesExcerpt ? replyTargetFor("comment") : undefined;
    const inlineReplySnippet = inlineReplyTarget ? entrySnippet(inlineReplyTarget.body) : undefined;
    const renderAckDiscussionForm = () => {
      if (!canClarify(user.role) || !latestAwaitingComment) return "";
      const multiConfirm =
        awaitingComments.length > 1
          ? `将同时消除当前澄清后的全部 ${awaitingComments.length} 条待回复追问，确认结论不变？`
          : "";
      return html`<form
        method="post"
        action="${action("discussion-acks")}"
        class="ack-discussion-form"
        data-ajax-detail
        data-confirm="${multiConfirm}"
      >
        <input type="hidden" name="afterEntryId" value="${latestAwaitingComment.id}" />
        <ui-button>
          <button
            type="submit"
            data-size="sm"
            data-variant="ghost"
            data-agent-confirm="标记当前追问已答复（结论不变）"
          >
            ${
              awaitingComments.length > 1
                ? `全部标为已答复（${awaitingComments.length} 条 · 结论不变）`
                : "标记已答复（结论不变）"
            }
          </button>
        </ui-button>
      </form>`;
    };

    const defaultDocName = item.defaultDocument ?? item.group.defaultDocument;
    const defaultDoc = defaultDocName ? workspace.resolve(defaultDocName) : undefined;
    const reviewPaths = new Set(config.reviews.map((r) => r.path));
    const knownSourceDocs = workspace.documents.filter((doc) => !reviewPaths.has(doc.path));
    interface RefInsertOption {
      prefix: string;
      label: string;
      hint: string;
      isCurrent?: boolean;
    }
    const refOptions: RefInsertOption[] = [];
    const seenRefPaths = new Set<string>();
    if (defaultDoc) {
      seenRefPaths.add(defaultDoc.path);
      refOptions.push({
        prefix: `${defaultDoc.path}:`,
        label: documentLabel(workspace, defaultDoc.path),
        hint: `${defaultDoc.path}:`,
        isCurrent: true,
      });
    } else if (defaultDocName) {
      refOptions.push({
        prefix: `${defaultDocName}:`,
        label: defaultDocName,
        hint: `${defaultDocName}:`,
        isCurrent: true,
      });
    } else if (compactDoc && !reviewPaths.has(compactDoc.path)) {
      seenRefPaths.add(compactDoc.path);
      refOptions.push({
        prefix: `${compactDoc.path}:`,
        label: documentLabel(workspace, compactDoc.path),
        hint: `${compactDoc.path}:`,
        isCurrent: true,
      });
    }
    for (const doc of knownSourceDocs) {
      if (seenRefPaths.has(doc.path)) continue;
      seenRefPaths.add(doc.path);
      refOptions.push({
        prefix: `${doc.path}:`,
        label: documentLabel(workspace, doc.path),
        hint: `${doc.path}:`,
      });
    }
    const menuChevron = html`<svg
      class="menu-chevron"
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 6.25 8 9.75l3.5-3.5" />
    </svg>`;
    const previewEndpoint = `/items/${encodeURIComponent(item.id)}/preview`;
    const renderEditorToolbar = (textareaId: string) =>
      html`<div
        class="editor-toolbar"
        data-editor-toolbar
        data-editor-target="${textareaId}"
        data-preview-url="${previewEndpoint}"
      >
        <div class="editor-tabs" role="tablist" aria-label="编辑与预览">
          <button
            type="button"
            role="tab"
            class="editor-tab"
            data-editor-tab="edit"
            aria-selected="true"
          >
            编辑
          </button>
          <button
            type="button"
            role="tab"
            class="editor-tab"
            data-editor-tab="preview"
            aria-selected="false"
          >
            预览
          </button>
        </div>
        ${
          refOptions.length > 0
            ? html`<ui-menu class="editor-ref-menu" data-insert-ref-menu>
                <ui-menu-trigger>
                  <button
                    type="button"
                    class="editor-toolbar__btn editor-ref-menu__trigger"
                    title="选择文档并插入行号引用"
                  >
                    插入引用${menuChevron}
                  </button>
                </ui-menu-trigger>
                <ui-menu-content side="bottom" align="end" hidden>
                  <ui-menu-group-label>选择引用文档（选后输入行号）</ui-menu-group-label>
                  ${refOptions.map(
                    (opt) =>
                      html`<ui-menu-item
                        value="${opt.prefix}"
                        class="editor-ref-menu__item"
                        data-insert-ref-item="${opt.prefix}"
                      >
                        <span class="editor-ref-menu__row">
                          <span class="editor-ref-menu__title">${opt.label}</span>
                          ${opt.isCurrent ? html`<span class="editor-ref-menu__badge">当前</span>` : ""}
                        </span>
                        <span class="editor-ref-menu__path mono">${opt.hint}</span>
                      </ui-menu-item>`,
                  )}
                </ui-menu-content>
              </ui-menu>`
            : ""
        }
      </div>`;

    const clarifyFormInner = html`<form
      method="post"
      action="${action("clarifications")}"
      class="form"
      data-ajax-detail
      data-reply-form="clarify"
    >
      ${errorFor("clarification")}
      <input type="hidden" name="digest" value="${item.digest}" />
      <input type="hidden" name="base" value="${clarification?.id ?? 0}" />
      <input
        type="hidden"
        name="replyTo"
        value="${clarifyReplyTarget ? String(clarifyReplyTarget.id) : ""}"
        data-reply-input
      />
      ${renderReplyBanner(clarifyReplyTarget)}
      ${clarification ? html`<template id="clarify-prefill-source">${clarification.body}</template>` : ""}
      <ui-field name="body">
        <ui-field-label class="sr-only">澄清内容</ui-field-label>
        ${
          clarification
            ? html`<div class="field__label-row">
                ${
                  prefill && form?.kind !== "clarification"
                    ? html`<span class="field-hint"
                        >已载入上一版正文 · <a href="${itemHref(item.id)}#clarify">撤销</a></span
                      >`
                    : html`<span class="field__label-actions">
                        <span class="prefill-status field-hint" data-prefill-status hidden></span>
                        <ui-button>
                          <a
                            data-variant="ghost"
                            data-size="sm"
                            href="${prefillHref}"
                            data-prefill-trigger
                            >载入上一版正文</a
                          >
                        </ui-button>
                      </span>`
                }
              </div>`
            : html`<span class="prefill-status field-hint" data-prefill-status hidden></span>`
        }
        ${renderEditorToolbar("clarify-body")}
        <span class="draft-status field-hint" data-draft-status-for="clarify-body" hidden></span>
        <ui-textarea
          auto-resize
          submit-shortcut="mod+enter"
          ${next ? html`data-submit-button="clarify-next"` : ""}
        >
          <textarea
            id="clarify-body"
            class="clarify-textarea"
            name="body"
            rows="6"
            required
            maxlength="5000"
            accesskey="c"
            data-draft-key="clarify:${item.id}"
            data-server-value="${form?.kind === "clarification" || prefill ? "1" : "0"}"
            placeholder="输入澄清结论、依据及待修订文档位置"
          >
${valueFor("clarification")}</textarea>
        </ui-textarea>
        <div class="editor-preview prose" data-preview-pane="clarify-body" hidden></div>
        <div class="field__foot">
          <ui-field-description>
            支持 Markdown 与 <code>文件:行号</code> · 记录只追加留存
          </ui-field-description>
          <span class="char-count" data-char-count-for="clarify-body" aria-live="off"></span>
        </div>
        <ui-field-error></ui-field-error>
      </ui-field>
      ${
        next
          ? html`<div class="clarify-actions">
              <ui-button class="clarify-actions__primary">
                <button
                  id="clarify-next"
                  type="submit"
                  name="after"
                  value="next"
                  data-variant="solid"
                  accesskey="s"
                  data-agent-confirm="${clarification ? "更新澄清记录（不可撤回）" : "提交澄清记录（不可撤回）"}"
                >
                  ${clarification ? "更新并继续" : "提交并继续"}
                  <kbd class="kbd" data-mod-enter aria-hidden="true">⌘↵</kbd>
                </button>
              </ui-button>
              <ui-button>
                <button
                  type="submit"
                  data-agent-confirm="${clarification ? "更新澄清记录（不可撤回）" : "提交澄清记录（不可撤回）"}"
                >
                  ${clarification ? "更新澄清" : "提交澄清"}
                </button>
              </ui-button>
            </div>`
          : html`<ui-button>
              <button
                type="submit"
                data-variant="solid"
                class="btn--full"
                data-agent-confirm="${clarification ? "更新澄清记录（不可撤回）" : "提交澄清记录（不可撤回）"}"
              >
                ${clarification ? "更新澄清" : "提交澄清"}
              </button>
            </ui-button>`
      }
    </form>`;

    const clarifyForm = canClarify(user.role)
      ? clarification
        ? html`<ui-collapsible
            id="clarify"
            class="decision-composer decision-composer--collapsible detail-block--clarify"
            ${clarifyOpen ? "default-open" : ""}
          >
            <ui-collapsible-trigger>
              <button
                type="button"
                class="section-collapsible__trigger"
                aria-expanded="${clarifyOpen ? "true" : "false"}"
              >
                更新澄清
              </button>
            </ui-collapsible-trigger>
            <ui-collapsible-panel keep-mounted ${clarifyOpen ? "" : "hidden"}>
              <div class="section-collapsible__body">${clarifyFormInner}</div>
            </ui-collapsible-panel>
          </ui-collapsible>`
        : html`<section id="clarify" class="decision-composer detail-block--clarify">
            <h2 class="section-title">提交澄清</h2>
            ${clarifyFormInner}
          </section>`
      : clarification
        ? ""
        : html`<section
            ${!allowComment ? html`id="comment"` : ""}
            class="decision-composer detail-block--clarify"
          >
            <p class="readonly-note">
              ${
                allowComment
                  ? "待产品或管理员澄清"
                  : "待产品或管理员澄清；当前为只读账号，仅可浏览审核意见与讨论记录"
              }
            </p>
          </section>`;

    const defaultCommentNeedsReply = !canClarify(user.role);
    const commentNeedsReplyChecked =
      form?.kind === "comment" && !anchorMatchesExcerpt && form.needsReply !== undefined
        ? form.needsReply
        : defaultCommentNeedsReply;
    const commentFormInner = html`<form
      method="post"
      action="${action("comments")}"
      class="form"
      data-ajax-detail
      data-reply-form="comment"
    >
      ${commentError}
      <input type="hidden" name="digest" value="${item.digest}" />
      <input
        type="hidden"
        name="replyTo"
        value="${commentReplyTarget ? String(commentReplyTarget.id) : ""}"
        data-reply-input
      />
      ${renderReplyBanner(commentReplyTarget)}
      <ui-field name="body">
        <ui-field-label class="sr-only">评论内容</ui-field-label>
        ${renderEditorToolbar("comment-body")}
        <span class="draft-status field-hint" data-draft-status-for="comment-body" hidden></span>
        <ui-textarea auto-resize submit-shortcut="mod+enter">
          <textarea
            id="comment-body"
            name="body"
            ${!canClarify(user.role) ? html`accesskey="c"` : ""}
            rows="3"
            required
            maxlength="5000"
            data-draft-key="comment:${item.id}"
            data-server-value="${form?.kind === "comment" && !anchorMatchesExcerpt ? "1" : "0"}"
            placeholder="${
              canClarify(user.role)
                ? "输入补充说明或回复讨论（勾选「标记为待回复」可发起追问）"
                : "输入评论或追问（默认标记「待回复」，可取消勾选）"
            }"
          >
${valueFor("comment")}</textarea>
        </ui-textarea>
        <div class="editor-preview prose" data-preview-pane="comment-body" hidden></div>
        <ui-field-error></ui-field-error>
      </ui-field>
      <div class="form-actions">
        <div class="form-actions__meta">
          <input type="hidden" name="needsReplyPresent" value="1" />
          <label class="comment-followup-check">
            <input
              type="checkbox"
              name="needsReply"
              value="1"
              data-needs-reply-checkbox
              ${commentNeedsReplyChecked ? "checked" : ""}
            />
            <span>标记为待回复</span>
          </label>
          <span class="field-hint">支持 Markdown 与 <code>文件:行号</code></span>
        </div>
        <div class="form-actions__right">
          <span class="char-count" data-char-count-for="comment-body" aria-live="off"></span>
          <ui-button>
            <button type="submit">发表评论</button>
          </ui-button>
        </div>
      </div>
    </form>`;

    const commentSectionHtml = !allowComment
      ? !canClarify(user.role) && !clarification
        ? ""
        : html`<section id="comment" class="discussion-group__composer">
            <p class="readonly-note">当前为只读账号，仅可浏览审核意见与讨论记录</p>
          </section>`
      : excerpts.length > 0
        ? html`<ui-collapsible
            id="comment"
            class="discussion-group__composer discussion-group__composer--collapsible"
            default-open
          >
            <ui-collapsible-trigger>
              <button type="button" class="section-collapsible__trigger" aria-expanded="true">
                整体评论
              </button>
            </ui-collapsible-trigger>
            <ui-collapsible-panel keep-mounted>
              <div class="section-collapsible__body">${commentFormInner}</div>
            </ui-collapsible-panel>
          </ui-collapsible>`
        : html`<section id="comment" class="discussion-group__composer">
            <h2 class="section-title">评论</h2>
            ${commentFormInner}
          </section>`;

    const skipLink =
      canClarify(user.role) && clarifyOpen
        ? html`<a class="skip-link" href="#clarify-body">跳至澄清输入框</a>`
        : allowComment && !canClarify(user.role)
          ? html`<a class="skip-link" href="#comment-body">跳至评论输入框</a>`
          : html``;

    const currentAssignee = itemActivity?.latestAssignment?.assignee;
    const isAssignedToMe = currentAssignee?.id === user.id;
    const assignBarHtml = html`<div class="assign-bar" data-assign-bar>
      <span class="assign-bar__label muted">负责人</span>
      ${
        currentAssignee
          ? html`<span class="tag tag--assignee"
              >${currentAssignee.displayName}（${ROLE_LABELS[currentAssignee.role]}）</span
            >`
          : html`<span class="muted">未认领</span>`
      }
      ${
        allowComment
          ? html`<form
                method="post"
                action="${action("assign")}"
                class="assign-bar__quick"
                data-ajax-detail
              >
                <input
                  type="hidden"
                  name="assigneeId"
                  value="${isAssignedToMe ? "" : String(user.id)}"
                />
                <button type="submit" class="field-action">
                  ${isAssignedToMe ? "释放认领" : "认领"}
                </button>
              </form>
              ${
                enabledUsers.length > 1
                  ? html`<form
                      method="post"
                      action="${action("assign")}"
                      class="assign-bar__delegate"
                      data-ajax-detail
                      data-assign-form
                    >
                      <input
                        type="hidden"
                        name="assigneeId"
                        value="${currentAssignee ? String(currentAssignee.id) : ""}"
                        data-assign-input
                      />
                      <ui-menu class="assign-menu" data-assign-menu>
                        <ui-menu-trigger>
                          <button
                            type="button"
                            class="field-action assign-menu__trigger"
                            aria-label="指派负责人"
                          >
                            <span>指派</span>${menuChevron}
                          </button>
                        </ui-menu-trigger>
                        <ui-menu-content side="bottom" align="start" hidden>
                          <ui-menu-radio-group
                            name="assignee-picker"
                            default-value="${currentAssignee ? String(currentAssignee.id) : ""}"
                            data-assign-radio
                          >
                            <ui-menu-group-label>指派负责人</ui-menu-group-label>
                            <ui-menu-radio-item value="" close-on-select>
                              <ui-menu-item-indicator></ui-menu-item-indicator>
                              未认领
                            </ui-menu-radio-item>
                            ${enabledUsers.map(
                              (member) =>
                                html`<ui-menu-radio-item value="${member.id}" close-on-select>
                                  <ui-menu-item-indicator></ui-menu-item-indicator>
                                  ${member.displayName}（${ROLE_LABELS[member.role]}）
                                </ui-menu-radio-item>`,
                            )}
                          </ui-menu-radio-group>
                        </ui-menu-content>
                      </ui-menu>
                    </form>`
                  : ""
              }`
          : ""
      }
    </div>`;

    const stageHtml = html`<div class="detail-strip">
        <div class="detail-strip__left">
          <button
            type="button"
            class="icon-btn master-collapse-btn"
            data-variant="ghost"
            data-toggle-master
            aria-pressed="false"
            aria-label="收起左侧队列"
            title="收起/展开左侧队列（[）"
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
              <path d="M6 2.5v11" />
            </svg>
          </button>
          <a class="detail-back-link" href="/${search}">← 返回列表</a>
          <nav class="breadcrumbs" aria-label="面包屑导航">
            <span class="breadcrumbs__item"
              ><a class="breadcrumbs__link" href="/${search}">待澄清项</a></span
            >
            <span class="breadcrumbs__separator" aria-hidden="true">/</span>
            <span class="breadcrumbs__item"
              ><a
                class="breadcrumbs__link"
                href="/${filterSearch(filter, { group: item.group.key, page: undefined })}"
                >${groupLabel(workspace, item.group.title, item.group)}</a
              ></span
            >
            <span class="breadcrumbs__separator" aria-hidden="true">/</span>
            <span class="breadcrumbs__item mono">${item.id}</span>
          </nav>
          <div class="detail-strip__sticky" data-detail-sticky aria-hidden="true">
            <span class="tag tag--id">${item.id}</span>
            ${statusChip(status)}
            <span class="detail-strip__sticky-title">${plain(item.title)}</span>
          </div>
        </div>
        <nav class="pager" aria-label="翻页">
          ${pagerButton(previous, "‹ 上一条", "p", "prev")}
          <span class="pager__position">
            ${position >= 0 ? `${position + 1} / ${matching.length}` : `不在筛选内（共 ${matching.length} 条）`}
          </span>
          ${pagerButton(next, "下一条 ›", "n", "next")}
        </nav>
      </div>
      <div class="detail-body">
        <div class="detail-scroll detail-context">
          <article class="detail-sheet" data-item-id="${item.id}">
            <header class="item-head">
              <div class="item-head__meta">
                <span class="tag tag--id">${item.id}</span>
                ${statusChip(status)} ${awaitingReply ? awaitingChip() : ""}
                ${applied ? appliedChip() : ""} ${item.severity ? severity(item.severity) : ""}
                <a
                  class="item-head__source"
                  href="${docHref(item.group.source, item.line, item.endLine)}"
                  >${documentLabel(workspace, item.group.source)} 第 ${item.line} 行</a
                >
              </div>
              <h1>${plain(item.title)}</h1>
              ${assignBarHtml}
            </header>
            <div class="mobile-jump">
              ${
                canClarify(user.role)
                  ? clarifyOpen
                    ? html`<ui-button>
                        <a data-variant="outline" data-size="sm" href="#clarify"
                          >${clarification ? "更新澄清 ↓" : "提交澄清 ↓"}</a
                        >
                      </ui-button>`
                    : html`<ui-button>
                        <a data-size="sm" href="#current-clarification">当前澄清 ↓</a>
                      </ui-button>`
                  : clarification
                    ? html`<ui-button>
                        <a data-size="sm" href="#current-clarification">当前澄清 ↓</a>
                      </ui-button>`
                    : ""
              }
              <ui-button>
                <a data-size="sm" href="#comment">评论 ↓</a>
              </ui-button>
              ${
                excerpts.length
                  ? html`<ui-button>
                      <a data-size="sm" href="#sources">原文对照 ↓</a>
                    </ui-button>`
                  : ""
              }
            </div>
            ${
              status === "stale"
                ? html`<div class="stale-review-block">
                    ${alert(
                      "danger",
                      "条目内容已变更，需复核",
                      canClarify(user.role)
                        ? clarification
                          ? html`<p>
                                审核文档已更新，请核对最新内容后重新提交澄清（可「<a
                                  href="${prefillHref}"
                                  data-prefill-trigger
                                  >载入上一版正文</a
                                >」对照修订）
                              </p>
                              <form
                                method="post"
                                action="${action("clarifications")}"
                                class="stale-reconfirm-form"
                                data-ajax-detail
                              >
                                <input type="hidden" name="digest" value="${item.digest}" />
                                <input type="hidden" name="base" value="${clarification.id}" />
                                <input type="hidden" name="keepPrevious" value="1" />
                                <ui-button>
                                  <button
                                    type="submit"
                                    data-size="sm"
                                    data-agent-confirm="确认维持原澄清结论（追加一条新确认记录，不可撤回）"
                                  >
                                    核对无实质变更 · 维持原结论
                                  </button>
                                </ui-button>
                              </form>`
                          : "审核文档已更新，请核对最新内容后重新提交澄清"
                        : "审核文档已更新，当前澄清基于历史版本，待产品或管理员复核确认",
                    )}
                    ${
                      clarification?.itemSnapshot !== undefined
                        ? html`<ui-collapsible class="stale-diff" default-open>
                            <ui-collapsible-trigger>
                              <button
                                type="button"
                                class="section-collapsible__trigger stale-diff__trigger"
                                aria-expanded="true"
                              >
                                条目内容变更对照（上次澄清时 vs 当前版本）
                              </button>
                            </ui-collapsible-trigger>
                            <ui-collapsible-panel keep-mounted>
                              <div class="stale-diff__body">
                                ${raw(
                                  renderDiffHtml(
                                    clarification.itemSnapshot,
                                    formatItemSnapshot(item),
                                  ),
                                )}
                              </div>
                            </ui-collapsible-panel>
                          </ui-collapsible>`
                        : clarification
                          ? html`<p class="stale-diff__legacy muted">
                              历史澄清未记录条目快照，请对照当前审核意见复核
                            </p>`
                          : ""
                    }
                  </div>`
                : ""
            }
            ${
              showReceipt
                ? html`<div class="alert alert--success alert--dismissible" role="status">
                    <div class="alert__content">
                      ${
                        receipt.previous === item.id
                          ? html`澄清已保存，当前筛选已无后续条目 ·
                              <a
                                href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}"
                                >查看记录</a
                              >`
                          : receipt.wrapped
                            ? html`澄清已保存，已回到队列开头继续处理 ·
                                <a
                                  href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}"
                                  >查看上一条</a
                                >`
                            : html`澄清已保存，已跳转下一条 ·
                                <a
                                  href="/items/${encodeURIComponent(receipt.previous)}${search}#entry-${receipt.entryId}"
                                  >查看上一条</a
                                >`
                      }
                    </div>
                    <button
                      type="button"
                      class="alert__dismiss"
                      data-dismiss-alert
                      aria-label="关闭提示"
                    >
                      ×
                    </button>
                  </div>`
                : ""
            }
            <section class="detail-section detail-block--review">
              <div class="section-head">
                <h2 class="section-title">审核意见</h2>
                ${
                  compactDoc
                    ? html`<a
                        class="section-head__doc"
                        href="${compactDoc.revision ? docHref(compactDoc.revision.basePath, undefined, undefined, compactDoc.revision.id) : docHref(compactDoc.path)}"
                        title="${compactDoc.path}"
                        >${documentLabel(workspace, compactDoc.path)}</a
                      >`
                    : ""
                }
              </div>
              ${
                fields.length
                  ? html`<dl class="fields">
                      ${fields.map(
                        (field) =>
                          html`<dt>${field.label}</dt>
                            <dd>${field.value}</dd>`,
                      )}
                    </dl>`
                  : ""
              }
              ${reviewBody ? html`<div class="prose">${reviewBody}</div>` : ""}
              ${item.related.length ? html`<div class="links-row"><span class="muted">相关条目</span>${idLinks(item.related)}</div>` : ""}
              ${backlinks.length ? html`<div class="links-row"><span class="muted">反向引用</span>${idLinks(backlinks)}</div>` : ""}
            </section>
            ${
              excerpts.length
                ? renderExcerptsView({
                    documentLabel,
                    excerpts,
                    workspace,
                    item,
                    commentAction: action("comments"),
                    commentsByAnchor,
                    renderCommentBody: (body) => raw(entryMd.render(body, env)),
                    renderInlineQuote: renderReplyQuote,
                    renderInlineActions: renderEntryActions,
                    inlineReplyTarget,
                    inlineReplySnippet,
                    canComment: allowComment,
                    defaultNeedsReply: defaultCommentNeedsReply,
                    form,
                    inlineError: inlineCommentError,
                  })
                : ""
            }
            ${
              timelineEvents.length > 0 || canClarify(user.role)
                ? html`<div class="detail-section discussion-group detail-block--discussion">
                    ${errorFor("retract")}
                    ${
                      timelineEvents.length > 0
                        ? html`<ui-collapsible
                            class="discussion-group__history"
                            ${historyOpen ? "default-open" : ""}
                          >
                            <ui-collapsible-trigger>
                              <button
                                type="button"
                                class="section-collapsible__trigger"
                                aria-expanded="${historyOpen ? "true" : "false"}"
                              >
                                处理记录（${timelineEvents.length}）
                              </button>
                            </ui-collapsible-trigger>
                            <ui-collapsible-panel
                              keep-mounted
                              hidden-until-found
                              ${historyOpen ? "" : html`hidden="until-found"`}
                            >
                              <div class="section-collapsible__body">
                                <ol class="timeline">
                                  ${timelineEvents.map((ev) =>
                                    ev.kind === "entry" ? entryView(ev.entry) : ackView(ev.ack),
                                  )}
                                </ol>
                              </div>
                            </ui-collapsible-panel>
                          </ui-collapsible>`
                        : ""
                    }
                    ${canClarify(user.role) ? commentSectionHtml : ""}
                  </div>`
                : ""
            }
          </article>
        </div>
        <aside class="detail-scroll detail-workbench" aria-label="澄清">
          <div class="detail-workbench__inner">
            <div class="detail-section decision-section">
              ${
                clarification
                  ? html`<section
                      id="current-clarification"
                      class="decision-card conclusion detail-block--conclusion ${status === "stale" ? "is-stale" : ""}"
                    >
                      <div class="decision-card__head">
                        <h2 class="section-title">
                          当前澄清 ${status === "stale" ? statusChip(status) : ""}
                        </h2>
                        <div class="conclusion__meta">
                          <span class="entry__id mono">#${clarification.id}</span>
                          <span>${clarification.author.displayName}</span>
                          <span class="tag tag--role"
                            >${ROLE_LABELS[clarification.author.role]}</span
                          >
                          ${timeTag(clarification.createdAt, { className: "mono" })}
                          ${
                            allowComment
                              ? html`<button
                                  type="button"
                                  class="entry__action-btn"
                                  data-reply-trigger
                                  data-reply-target="comment"
                                  data-reply-id="${clarification.id}"
                                  data-reply-label="${clarification.author.displayName}（澄清 #${clarification.id}）"
                                  data-reply-snippet="${entrySnippet(clarification.body)}"
                                  data-reply-needs-reply="1"
                                >
                                  追问
                                </button>`
                              : ""
                          }
                        </div>
                      </div>
                      ${renderReplyQuote(clarification)}
                      <div class="prose conclusion__body">
                        ${raw(entryMd.render(clarification.body, env))}
                      </div>
                      ${
                        prevClarification
                          ? html`<ui-collapsible class="clarify-diff">
                              <ui-collapsible-trigger>
                                <button
                                  type="button"
                                  class="section-collapsible__trigger clarify-diff__trigger"
                                  aria-expanded="false"
                                >
                                  与上一版澄清对比（#${prevClarification.id} →
                                  #${clarification.id}）
                                </button>
                              </ui-collapsible-trigger>
                              <ui-collapsible-panel keep-mounted hidden>
                                <div class="clarify-diff__body">
                                  ${raw(renderDiffHtml(prevClarification.body, clarification.body))}
                                </div>
                              </ui-collapsible-panel>
                            </ui-collapsible>`
                          : ""
                      }
                      ${
                        awaitingComments.length > 0
                          ? html`<div class="conclusion__awaiting">
                              <span>当前澄清后有 ${awaitingComments.length} 条新追问</span>
                              <span class="conclusion__awaiting-actions">
                                <a href="#${entryAnchorId(awaitingComments[0]!.id)}" data-entry-jump
                                  >查看追问<span
                                    class="conclusion__awaiting-arrow"
                                    aria-hidden="true"
                                  ></span
                                ></a>
                                ${renderAckDiscussionForm()}
                              </span>
                            </div>`
                          : ""
                      }
                      ${errorFor("ack")}
                      ${
                        latestResolution && latestResolution.clarificationId === clarification.id
                          ? html`<p class="conclusion__resolution muted">
                              ${latestResolution.action === "applied" ? "已落地" : "已取消落地"}：${latestResolution.actor}
                              ·
                              ${timeTag(latestResolution.createdAt)}${latestResolution.note ? `（${latestResolution.note}）` : ""}
                            </p>`
                          : ""
                      }
                      ${
                        status === "clarified" && allowResolve
                          ? html`<ui-collapsible
                              class="resolution-box"
                              ${form?.kind === "resolution" ? "default-open" : ""}
                            >
                              <ui-collapsible-trigger>
                                <button
                                  type="button"
                                  class="resolution-box__trigger"
                                  aria-expanded="${form?.kind === "resolution" ? "true" : "false"}"
                                >
                                  ${applied ? "取消已落地" : "标记已落地"}
                                </button>
                              </ui-collapsible-trigger>
                              <ui-collapsible-panel
                                keep-mounted
                                ${form?.kind === "resolution" ? "" : "hidden"}
                              >
                                <form
                                  method="post"
                                  action="${action("resolutions")}"
                                  class="resolution-form"
                                  data-ajax-detail
                                >
                                  ${errorFor("resolution")}
                                  <input
                                    type="hidden"
                                    name="clarificationId"
                                    value="${clarification.id}"
                                  />
                                  <input
                                    type="hidden"
                                    name="action"
                                    value="${applied ? "reopened" : "applied"}"
                                  />
                                  <ui-field name="note">
                                    <ui-field-label class="sr-only"
                                      >${applied ? "取消原因" : "落地说明"}</ui-field-label
                                    >
                                    <ui-input>
                                      <input
                                        type="text"
                                        name="note"
                                        maxlength="1000"
                                        value="${valueFor("resolution")}"
                                        placeholder="${applied ? "取消原因（选填）" : "落地说明（选填，如文档路径或提交号）"}"
                                      />
                                    </ui-input>
                                  </ui-field>
                                  <ui-button>
                                    <button
                                      type="submit"
                                      data-size="sm"
                                      data-agent-confirm="${applied ? "取消条目已落地标记" : "将条目当前澄清标记为已落地"}"
                                    >
                                      ${applied ? "确认取消" : "确认落地"}
                                    </button>
                                  </ui-button>
                                </form>
                              </ui-collapsible-panel>
                            </ui-collapsible>`
                          : errorFor("resolution")
                      }
                    </section>`
                  : html`${errorFor("resolution")}${errorFor("ack")}${
                      awaitingComments.length > 0 && canClarify(user.role)
                        ? html`<div class="conclusion__awaiting">
                            <span>当前有 ${awaitingComments.length} 条待回复追问</span>
                            <span class="conclusion__awaiting-actions">
                              <a href="#${entryAnchorId(awaitingComments[0]!.id)}" data-entry-jump
                                >查看追问<span
                                  class="conclusion__awaiting-arrow"
                                  aria-hidden="true"
                                ></span
                              ></a>
                              ${renderAckDiscussionForm()}
                            </span>
                          </div>`
                        : ""
                    }`
              }
              ${clarifyForm}
            </div>
            ${
              !canClarify(user.role)
                ? html`<div class="detail-section detail-workbench__comment">
                    ${commentSectionHtml}
                  </div>`
                : ""
            }
          </div>
        </aside>
      </div>`;

    return { skipLink, stageHtml };
  };

  const renderItem = (
    c: Context<Env>,
    id: string,
    form?: FormState,
    httpStatus: 200 | 409 | 422 = 200,
    workspace?: Workspace,
  ) => renderTriage(c, { pageKind: "item", selectedId: id, form, httpStatus, workspace });

  app.get("/items/:id/summary", async (c) => {
    const id = c.req.param("id") ?? "";
    const [workspace, activity] = await Promise.all([getWorkspace(), entries.activity()]);
    const target = workspace.review.items.find((candidate) => candidate.id === id);
    if (!target) {
      return c.json({ error: "条目不存在" }, 404);
    }
    const itemActivity = activity.get(target.id);
    const s = itemState(target, itemActivity);
    const latestClar = itemActivity?.latestClarification;
    const rawExcerpt = latestClar?.body ?? target.body ?? "";
    const compact = rawExcerpt
      .replace(/```[\s\S]*?```/g, " [代码] ")
      .replace(/\s+/g, " ")
      .trim();
    const excerpt = compact.length > 160 ? `${compact.slice(0, 160)}…` : compact;
    c.header("Cache-Control", "private, no-cache");
    return c.json({
      id: target.id,
      title: target.title,
      groupLabel: groupLabel(workspace, target.group.title, target.group),
      status: s.status,
      statusLabel: STATUS_LABELS[s.status],
      awaitingReply: s.awaitingReply,
      applied: s.applied,
      severity: target.severity ?? null,
      assigneeName: itemActivity?.latestAssignment?.assignee?.displayName ?? null,
      hasClarification: Boolean(latestClar),
      clarificationAuthor: latestClar?.author.displayName ?? null,
      excerpt,
      href: `/items/${encodeURIComponent(target.id)}`,
    });
  });

  app.get("/api/command-index", async (c) => {
    const [workspace, activity, allUsers] = await Promise.all([
      getWorkspace(),
      entries.activity(),
      users.list(),
    ]);
    const reviewPaths = new Set(config.reviews.map((r) => r.path));
    const items = workspace.review.items.map((candidate) => {
      const s = itemState(candidate, activity.get(candidate.id));
      return {
        id: candidate.id,
        title: candidate.title,
        groupLabel: groupLabel(workspace, candidate.group.title, candidate.group),
        status: s.status,
        statusLabel: STATUS_LABELS[s.status],
        awaitingReply: s.awaitingReply,
        applied: s.applied,
        severity: candidate.severity ?? null,
        href: `/items/${encodeURIComponent(candidate.id)}`,
      };
    });
    const groups = workspace.review.groups.map((g) => ({
      key: g.key,
      label: groupLabel(workspace, g.title, g),
      count: workspace.review.items.filter((candidate) => candidate.group === g).length,
      href: `/?group=${encodeURIComponent(g.key)}`,
    }));
    const documents = workspace.documents.map((doc) => ({
      path: doc.path,
      title: documentLabel(workspace, doc.path),
      isReview: reviewPaths.has(doc.path),
      href: doc.addedInRevision
        ? docHref(doc.path, undefined, undefined, doc.addedInRevision)
        : docHref(doc.path),
    }));
    const activeUsers = allUsers
      .filter((u) => !u.disabled)
      .map((u) => ({ username: u.username, displayName: u.displayName }))
      .sort(
        (a, b) =>
          a.displayName.localeCompare(b.displayName, "zh-CN") ||
          a.username.localeCompare(b.username),
      );
    c.header("Cache-Control", "private, no-cache");
    return c.json({ items, groups, documents, users: activeUsers });
  });

  app.get("/items/:id", (c) => renderItem(c, c.req.param("id")));

  const submit = (kind: EntryKind) => async (c: Context<Env>) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    if (kind === "clarification" && !canClarify(user.role)) {
      return message(c, 403, "无操作权限", "仅产品或管理员可提交澄清", {
        href: `/items/${encodeURIComponent(id)}`,
        label: "返回条目",
      });
    }
    if (kind === "comment" && !canComment(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可发表评论", {
        href: `/items/${encodeURIComponent(id)}`,
        label: "返回条目",
      });
    }
    const submitted = await c.req.parseBody();
    const rawAnchorPath = text(submitted, "anchorPath").trim();
    const rawAnchorLine = Number(text(submitted, "anchorLine"));
    const submittedAnchor =
      kind === "comment" && rawAnchorPath && Number.isInteger(rawAnchorLine) && rawAnchorLine >= 1
        ? { path: rawAnchorPath, line: rawAnchorLine }
        : undefined;
    const rawReplyTo = Number(text(submitted, "replyTo").trim());
    const submittedReplyTo =
      Number.isInteger(rawReplyTo) && rawReplyTo >= 1 ? rawReplyTo : undefined;
    const rawNeedsReply = text(submitted, "needsReply");
    const submittedNeedsReply =
      kind === "comment"
        ? rawNeedsReply === "1" || rawNeedsReply === "true" || rawNeedsReply === "on"
          ? true
          : rawNeedsReply === "0" || rawNeedsReply === "false"
            ? false
            : text(submitted, "needsReplyPresent") === "1"
              ? false
              : undefined
        : undefined;
    let loadedWorkspace: Workspace | undefined;
    const fail = (error: string, status: 409 | 422, conflictLatest?: Entry) =>
      renderItem(
        c,
        id,
        {
          kind,
          error,
          body: text(submitted, "body"),
          conflictLatest,
          anchor: submittedAnchor,
          replyTo: submittedReplyTo,
          needsReply: submittedNeedsReply,
        },
        status,
        loadedWorkspace,
      );
    const isKeepPrevious = kind === "clarification" && text(submitted, "keepPrevious") === "1";
    let formDigest: string;
    let formBase: number | undefined;
    let formAfter: "next" | undefined;
    let formAnchorPath: string | undefined;
    let formAnchorLine: number | undefined;
    let formReplyTo: number | undefined;
    let formNeedsReply: boolean | undefined;
    let formBody = "";

    if (isKeepPrevious) {
      const parsed = ReconfirmForm.safeParse(submitted);
      if (!parsed.success) {
        return fail(parsed.error.issues.map((issue) => issue.message).join("；"), 422);
      }
      formDigest = parsed.data.digest;
      formBase = parsed.data.base;
      formAfter = parsed.data.after;
    } else {
      const parsed = EntryForm.safeParse(submitted);
      if (!parsed.success) {
        return fail(parsed.error.issues.map((issue) => issue.message).join("；"), 422);
      }
      if (kind === "clarification" && parsed.data.base === undefined) {
        return fail("缺少基准澄清版本，请刷新后重试", 422);
      }
      formDigest = parsed.data.digest;
      formBase = parsed.data.base;
      formAfter = parsed.data.after;
      formAnchorPath = parsed.data.anchorPath;
      formAnchorLine = parsed.data.anchorLine;
      formReplyTo = parsed.data.replyTo;
      formNeedsReply =
        parsed.data.needsReply !== undefined
          ? parsed.data.needsReply
          : parsed.data.needsReplyPresent === "1"
            ? false
            : undefined;
      formBody = parsed.data.body;
    }

    const filter = parseFilter(c);
    const needSearchContext = Boolean(filter.q || filter.sort === "comments" || filter.involvement);
    const [workspace, currentActivity, allEntriesForSort] = await Promise.all([
      getWorkspace(),
      entries.activity(),
      needSearchContext ? entries.all() : Promise.resolve(undefined),
    ]);
    loadedWorkspace = workspace;
    const searchContextsForSort = allEntriesForSort
      ? buildSearchContextMap(allEntriesForSort)
      : undefined;
    const reviewItems = workspace.review.items;
    const items = sortReviewItems(reviewItems, {
      sort: filter.sort,
      status: filter.status,
      severities: config.severities,
      activity: currentActivity,
      searchContexts: searchContextsForSort,
    });
    const index = items.findIndex((candidate) => candidate.id === id);
    const item = items[index];
    if (!item) return renderItem(c, id);
    if (kind === "clarification" && formDigest !== item.digest) {
      return fail("条目内容已变更，请核对最新描述后重新提交（草稿已保留）", 409);
    }

    let entryBody = formBody;
    let isInlineComment = false;
    let entryAnchor: EntryAnchor | undefined;

    if (isKeepPrevious) {
      const existingEntries = await entries.entriesFor(item.id);
      const latestClarification = existingEntries
        .filter((candidate) => candidate.kind === "clarification")
        .at(-1);
      if (!latestClarification) {
        return fail("当前条目尚无历史澄清结论，无法维持原结论", 422);
      }
      if (latestClarification.id !== formBase) {
        return fail(
          `${latestClarification.author.displayName}（${ROLE_LABELS[latestClarification.author.role]}）已于 ${formatTime(latestClarification.createdAt)} 更新澄清，请参考下方最新内容后确认提交`,
          409,
          latestClarification,
        );
      }
      entryBody = latestClarification.body;
    } else if (
      kind === "comment" &&
      (formAnchorPath !== undefined || formAnchorLine !== undefined)
    ) {
      if (!formAnchorPath || !formAnchorLine) {
        return fail("行内评论缺少有效的文档路径或行号，请刷新后重试", 422);
      }
      const targetDoc = workspace.resolve(formAnchorPath);
      if (!targetDoc || formAnchorLine > targetDoc.lineCount) {
        return fail("所选行号无效或超出文档范围，请刷新后重试", 422);
      }
      entryBody = formatAnchoredComment(targetDoc.path, formAnchorLine, formBody);
      const anchorCtx = extractAnchorContext(targetDoc.source, formAnchorLine);
      if (anchorCtx) {
        entryAnchor = {
          docPath: targetDoc.path,
          lineNumber: formAnchorLine,
          ...anchorCtx,
        };
      }
      isInlineComment = true;
    }

    if (formReplyTo !== undefined) {
      const existingEntries = await entries.entriesFor(item.id);
      const replyTarget = existingEntries.find((candidate) => candidate.id === formReplyTo);
      if (!replyTarget || replyTarget.retracted) {
        return fail("所回复的记录不存在或已撤回，请取消回复后重试", 422);
      }
    }

    const result = await entries.add({
      itemId: item.id,
      kind,
      userId: user.id,
      body: entryBody,
      itemDigest: formDigest,
      itemSnapshot: kind === "clarification" ? formatItemSnapshot(item) : undefined,
      anchor: entryAnchor,
      baseClarificationId: kind === "clarification" ? formBase : undefined,
      replyToId: formReplyTo,
      needsReply: kind === "comment" ? formNeedsReply : undefined,
    });
    if (!result.ok) {
      const { latest } = result;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新澄清，请参考下方最新内容后确认提交（草稿已保留）`,
        409,
        latest,
      );
    }
    if (kind === "clarification") {
      webhooks.dispatch({
        event: "clarification",
        item: { id: item.id, title: item.title, group: item.group.title },
        actor: { username: user.username, displayName: user.displayName, role: user.role },
        summary: entryBody.slice(0, 200),
        url: itemUrl(c, item.id),
      });
    } else if (commentNeedsReply(result.entry)) {
      webhooks.dispatch({
        event: "question",
        item: { id: item.id, title: item.title, group: item.group.title },
        actor: { username: user.username, displayName: user.displayName, role: user.role },
        summary: entryBody.slice(0, 200),
        url: itemUrl(c, item.id),
      });
    }
    if (kind === "clarification" && formAfter === "next") {
      const [updatedActivity, updatedAllEntries] = await Promise.all([
        entries.activity(),
        needSearchContext ? entries.all() : Promise.resolve(undefined),
      ]);
      const updatedSearchContexts = updatedAllEntries
        ? buildSearchContextMap(updatedAllEntries)
        : undefined;
      const nextOutcome = nextInFilter(
        items,
        index,
        filter,
        updatedActivity,
        updatedSearchContexts,
        user.username,
      );
      const target = nextOutcome?.item.id ?? item.id;
      const token = newSessionToken();
      const now = Date.now();
      for (const [key, receipt] of receipts) if (receipt.expires <= now) receipts.delete(key);
      while (receipts.size >= MAX_RECEIPTS) {
        const oldest = receipts.keys().next().value;
        if (oldest !== undefined) receipts.delete(oldest);
        else break;
      }
      receipts.set(token, {
        token,
        sessionHash: session(c).hash,
        target,
        previous: item.id,
        entryId: result.entry.id,
        wrapped: nextOutcome?.wrapped,
        expires: now + 10 * 60 * 1000,
      });
      const updatedMatching = items.filter((candidate) =>
        matchesFilter(
          candidate,
          itemState(candidate, updatedActivity.get(candidate.id)),
          filter,
          updatedActivity.get(candidate.id),
          updatedSearchContexts?.get(candidate.id),
          user.username,
        ),
      );
      const targetIdx = updatedMatching.findIndex((candidate) => candidate.id === target);
      const targetPage = targetIdx >= 0 ? Math.floor(targetIdx / PAGE_SIZE) + 1 : filter.page;
      const params = new URLSearchParams(
        filterSearch(filter, { page: targetPage && targetPage > 1 ? targetPage : undefined }).slice(
          1,
        ),
      );
      params.set("receipt", token);
      return c.redirect(`/items/${encodeURIComponent(target)}?${params}`, 303);
    }
    const anchorHash =
      kind === "clarification"
        ? "#current-clarification"
        : isInlineComment
          ? `#inline-entry-${result.entry.id}`
          : `#entry-${result.entry.id}`;
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}${anchorHash}`,
      303,
    );
  };
  app.post("/items/batch-resolve", async (c) => {
    const { user } = session(c);
    if (!canResolve(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可批量标记落地", {
        href: "/",
        label: "返回待澄清项",
      });
    }
    const filter = parseFilter(c);
    const rawBody = await c.req.parseBody({ all: true });
    const parsed = BatchResolveForm.safeParse({
      action: typeof rawBody.action === "string" ? rawBody.action : undefined,
      note: typeof rawBody.note === "string" ? rawBody.note : undefined,
    });
    if (!parsed.success) {
      return renderTriage(c, {
        pageKind: "list",
        form: {
          kind: "batch",
          error: parsed.error.issues[0]?.message ?? "批量操作参数无效",
          body: "",
        },
        httpStatus: 422,
      });
    }
    const rawItems = rawBody.item;
    const itemTokens = (Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [])
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
    if (itemTokens.length === 0) {
      return renderTriage(c, {
        pageKind: "list",
        form: { kind: "batch", error: "请先勾选至少一条待落地的条目", body: "" },
        httpStatus: 422,
      });
    }

    const workspace = await getWorkspace();
    const activity = await entries.activity();
    const itemById = new Map(workspace.review.items.map((candidate) => [candidate.id, candidate]));
    const succeeded: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];

    for (const token of itemTokens) {
      const sep = token.lastIndexOf(":");
      const itemId = sep > 0 ? token.slice(0, sep).trim() : token;
      const clarIdRaw = sep > 0 ? Number(token.slice(sep + 1)) : undefined;
      const clarificationId =
        clarIdRaw !== undefined && Number.isInteger(clarIdRaw) && clarIdRaw >= 1
          ? clarIdRaw
          : undefined;
      const reviewItem = itemById.get(itemId);
      if (!reviewItem) {
        failed.push({ id: itemId, reason: "条目不存在" });
        continue;
      }
      const currentState = itemState(reviewItem, activity.get(reviewItem.id));
      if (parsed.data.action === "applied" && currentState.applied) {
        failed.push({ id: reviewItem.id, reason: "已标记落地" });
        continue;
      }
      const outcome = await entries.resolve({
        itemId: reviewItem.id,
        action: parsed.data.action,
        actor: user.displayName,
        userId: user.id,
        note: parsed.data.note,
        clarificationId,
        itemDigest: reviewItem.digest,
      });
      if (outcome.ok) {
        succeeded.push(reviewItem.id);
        webhooks.dispatch({
          event: "resolution",
          item: { id: reviewItem.id, title: reviewItem.title, group: reviewItem.group.title },
          actor: { username: user.username, displayName: user.displayName, role: user.role },
          summary: `${parsed.data.action === "applied" ? "已落地" : "取消已落地"}${parsed.data.note ? `：${parsed.data.note}` : ""}`,
          url: itemUrl(c, reviewItem.id),
        });
      } else if (outcome.reason === "no_clarification") {
        failed.push({ id: reviewItem.id, reason: "尚未澄清" });
      } else if (outcome.reason === "stale_item") {
        failed.push({ id: reviewItem.id, reason: "内容已变更需复核" });
      } else {
        failed.push({ id: reviewItem.id, reason: `已有新版澄清 #${outcome.latest.id}` });
      }
    }

    if (succeeded.length === 0 && failed.length > 0) {
      return renderTriage(c, {
        pageKind: "list",
        workspace,
        form: {
          kind: "batch",
          error: `选中的 ${failed.length} 条均未能标记：${failed.map((f) => `${f.id}（${f.reason}）`).join("、")}`,
          body: "",
        },
        httpStatus: 409,
      });
    }

    const token = newSessionToken();
    const now = Date.now();
    for (const [key, receipt] of batchReceipts)
      if (receipt.expires <= now) batchReceipts.delete(key);
    while (batchReceipts.size >= MAX_RECEIPTS) {
      const oldest = batchReceipts.keys().next().value;
      if (oldest !== undefined) batchReceipts.delete(oldest);
      else break;
    }
    batchReceipts.set(token, {
      token,
      sessionHash: session(c).hash,
      action: parsed.data.action,
      succeeded,
      failed,
      expires: now + 10 * 60 * 1000,
    });
    const params = new URLSearchParams(filterSearch(filter).slice(1));
    params.set("batchReceipt", token);
    return c.redirect(`/?${params}`, 303);
  });

  app.post("/items/batch-assign", async (c) => {
    const { user } = session(c);
    if (!canComment(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可批量指派或认领条目", {
        href: "/",
        label: "返回待澄清项",
      });
    }
    const filter = parseFilter(c);
    const rawBody = await c.req.parseBody({ all: true });
    const rawAssigneeId = typeof rawBody.assigneeId === "string" ? rawBody.assigneeId.trim() : "";
    let assigneeId: number | null;
    if (rawAssigneeId === "me") {
      assigneeId = user.id;
    } else {
      const parsedAssign = AssignForm.safeParse({ assigneeId: rawAssigneeId });
      if (!parsedAssign.success) {
        return renderTriage(c, {
          pageKind: "list",
          form: {
            kind: "batch",
            error: parsedAssign.error.issues[0]?.message ?? "指派参数无效",
            body: "",
          },
          httpStatus: 422,
        });
      }
      assigneeId = parsedAssign.data.assigneeId;
    }

    let targetUser: User | undefined;
    if (assigneeId !== null) {
      targetUser = await users.byId(assigneeId);
      if (!targetUser || targetUser.disabled) {
        return renderTriage(c, {
          pageKind: "list",
          form: { kind: "batch", error: "指派的成员不存在或已停用", body: "" },
          httpStatus: 422,
        });
      }
    }

    const rawItems = rawBody.item;
    const itemTokens = (Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [])
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
    if (itemTokens.length === 0) {
      return renderTriage(c, {
        pageKind: "list",
        form: { kind: "batch", error: "请先勾选至少一条要指派的条目", body: "" },
        httpStatus: 422,
      });
    }

    const workspace = await getWorkspace();
    const itemById = new Map(workspace.review.items.map((candidate) => [candidate.id, candidate]));
    const seen = new Set<string>();
    const succeeded: string[] = [];
    const failed: Array<{ id: string; reason: string }> = [];

    for (const token of itemTokens) {
      const sep = token.lastIndexOf(":");
      const itemId = sep > 0 ? token.slice(0, sep).trim() : token;
      if (!itemId || seen.has(itemId)) continue;
      seen.add(itemId);
      const reviewItem = itemById.get(itemId);
      if (!reviewItem) {
        failed.push({ id: itemId, reason: "条目不存在" });
        continue;
      }
      await entries.assignItem({
        itemId: reviewItem.id,
        assigneeUserId: assigneeId,
        assignedByUserId: user.id,
      });
      succeeded.push(reviewItem.id);
      webhooks.dispatch({
        event: "assignment",
        item: { id: reviewItem.id, title: reviewItem.title, group: reviewItem.group.title },
        actor: { username: user.username, displayName: user.displayName, role: user.role },
        summary: targetUser ? `指派给 ${targetUser.displayName}` : "释放认领",
        url: itemUrl(c, reviewItem.id),
      });
    }

    if (succeeded.length === 0 && failed.length > 0) {
      return renderTriage(c, {
        pageKind: "list",
        workspace,
        form: {
          kind: "batch",
          error: `选中的 ${failed.length} 条均未能指派：${failed.map((f) => `${f.id}（${f.reason}）`).join("、")}`,
          body: "",
        },
        httpStatus: 409,
      });
    }

    const token = newSessionToken();
    const now = Date.now();
    for (const [key, receipt] of batchReceipts)
      if (receipt.expires <= now) batchReceipts.delete(key);
    while (batchReceipts.size >= MAX_RECEIPTS) {
      const oldest = batchReceipts.keys().next().value;
      if (oldest !== undefined) batchReceipts.delete(oldest);
      else break;
    }
    batchReceipts.set(token, {
      token,
      sessionHash: session(c).hash,
      action: assigneeId === null ? "unassigned" : "assigned",
      assigneeLabel: targetUser?.displayName,
      succeeded,
      failed,
      expires: now + 10 * 60 * 1000,
    });
    const params = new URLSearchParams(filterSearch(filter).slice(1));
    params.set("batchReceipt", token);
    return c.redirect(`/?${params}`, 303);
  });

  app.post("/items/:id/preview", async (c) => {
    const id = c.req.param("id") ?? "";
    const [workspace, enabledUsers] = await Promise.all([
      getWorkspace(),
      users.list().then((list) => list.filter((u) => !u.disabled)),
    ]);
    const item = workspace.review.items.find((candidate) => candidate.id === id);
    if (!item) return c.json({ error: "条目不存在" }, 404);
    const rawBody = await c.req.parseBody();
    const parsed = PreviewForm.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "内容无效" }, 422);
    }
    const body = parsed.data.body;
    const mentions = new Map(
      enabledUsers.map((member) => [member.username.toLowerCase(), member.displayName]),
    );
    const env: RefEnv = { ...refEnv(workspace, item), mentions };
    const renderedHtml = body.trim() ? entryMd.render(body, env) : "";
    const warnings: string[] = [];
    const seenWarnings = new Set<string>();
    const addWarning = (msg: string) => {
      if (!seenWarnings.has(msg)) {
        seenWarnings.add(msg);
        warnings.push(msg);
      }
    };
    // Check `path:line` and bare `:line` tokens outside fenced/inline code for out-of-range or unknown docs.
    const stripped = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]+`/g, "");
    const refPattern =
      /(?:^|[\s（(【[，,、；;：:"'])((?:@\/)?[^\s:：()（）[\]【】"'<>`]+\.md)?[:：](\d+)(?:[-–—](\d+))?/gu;
    const defaultDocName = item.defaultDocument ?? item.group.defaultDocument;
    for (const match of stripped.matchAll(refPattern)) {
      const rawDoc = match[1];
      const start = Number(match[2]);
      const end = match[3] ? Number(match[3]) : start;
      if (!rawDoc) {
        if (!defaultDocName) {
          addWarning(`裸行号引用 :${start} 未指定默认文档`);
          continue;
        }
        const doc = workspace.resolve(defaultDocName);
        if (doc && (start < 1 || end > doc.lineCount || end < start)) {
          addWarning(
            `${doc.path}:${start}${end !== start ? `-${end}` : ""} 超出文档行数（共 ${doc.lineCount} 行）`,
          );
        }
        continue;
      }
      const doc = workspace.resolve(rawDoc);
      if (!doc) {
        addWarning(`未找到文档引用「${rawDoc}」`);
      } else if (start < 1 || end > doc.lineCount || end < start) {
        addWarning(
          `${rawDoc}:${start}${end !== start ? `-${end}` : ""} 超出文档行数（共 ${doc.lineCount} 行）`,
        );
      }
    }
    return c.json({ html: renderedHtml, warnings });
  });

  app.post("/items/:id/clarifications", submit("clarification"));
  app.post("/items/:id/comments", submit("comment"));
  app.post("/items/:id/discussion-acks", async (c) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    const filter = parseFilter(c);
    if (!canClarify(user.role)) {
      return message(c, 403, "无操作权限", "仅产品或管理员可标记讨论已答复", {
        href: `/items/${encodeURIComponent(id)}${filterSearch(filter)}`,
        label: "返回条目",
      });
    }
    const rawBody = await c.req.parseBody();
    const note = text(rawBody, "note");
    const fail = (error: string, httpStatus: 409 | 422) =>
      renderItem(c, id, { kind: "ack", error, body: note }, httpStatus);
    const parsed = DiscussionAckForm.safeParse(rawBody);
    if (!parsed.success) {
      return fail(parsed.error.issues[0]?.message ?? "输入无效，请刷新后重试", 422);
    }
    const reviewItems = (await getWorkspace()).review.items;
    const item = reviewItems.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);

    const outcome = await entries.ackDiscussion({
      itemId: item.id,
      userId: user.id,
      afterEntryId: parsed.data.afterEntryId,
      note: parsed.data.note,
    });
    if (!outcome.ok) {
      if (outcome.reason === "no_question") {
        return fail("当前没有待回复的追问", 409);
      }
      return fail("有新的追问到达，请查看最新评论后再标记已答复", 409);
    }
    webhooks.dispatch({
      event: "discussion_ack",
      item: { id: item.id, title: item.title, group: item.group.title },
      actor: { username: user.username, displayName: user.displayName, role: user.role },
      summary: parsed.data.note
        ? `标记已答复（针对 #${parsed.data.afterEntryId}）：${parsed.data.note}`
        : `标记已答复（针对 #${parsed.data.afterEntryId}）`,
      url: itemUrl(c, item.id),
    });
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}#ack-${outcome.ack.id}`,
      303,
    );
  });
  app.post("/items/:id/assign", async (c) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    const filter = parseFilter(c);
    if (!canComment(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可认领或指派条目", {
        href: `/items/${encodeURIComponent(id)}${filterSearch(filter)}`,
        label: "返回条目",
      });
    }
    const workspace = await getWorkspace();
    const item = workspace.review.items.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);
    const parsed = AssignForm.safeParse(await c.req.parseBody());
    if (!parsed.success) {
      return message(c, 404, "指派参数无效", parsed.error.issues[0]?.message ?? "参数无效", {
        href: `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}`,
        label: "返回条目",
      });
    }
    let assignedTarget: User | undefined;
    if (parsed.data.assigneeId !== null) {
      const target = await users.byId(parsed.data.assigneeId);
      if (!target || target.disabled) {
        return message(c, 404, "目标成员不可用", "指派的成员不存在或已停用。", {
          href: `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}`,
          label: "返回条目",
        });
      }
      assignedTarget = target;
    }
    await entries.assignItem({
      itemId: item.id,
      assigneeUserId: parsed.data.assigneeId,
      assignedByUserId: user.id,
    });
    webhooks.dispatch({
      event: "assignment",
      item: { id: item.id, title: item.title, group: item.group.title },
      actor: { username: user.username, displayName: user.displayName, role: user.role },
      summary: assignedTarget ? `指派给 ${assignedTarget.displayName}` : "释放认领",
      url: itemUrl(c, item.id),
    });
    return c.redirect(`/items/${encodeURIComponent(item.id)}${filterSearch(filter)}`, 303);
  });

  app.post("/items/:id/comments/:entryId/retract", async (c) => {
    const id = c.req.param("id") ?? "";
    const entryId = Number(c.req.param("entryId"));
    const { user } = session(c);
    const filter = parseFilter(c);
    if (!canComment(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可撤回评论", {
        href: `/items/${encodeURIComponent(id)}${filterSearch(filter)}`,
        label: "返回条目",
      });
    }
    const fail = (error: string, httpStatus: 409 | 422) =>
      renderItem(c, id, { kind: "retract", error, body: "" }, httpStatus);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return fail("评论编号无效", 422);
    }
    const reviewItems = (await getWorkspace()).review.items;
    const item = reviewItems.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);

    const outcome = await entries.retractComment({
      itemId: item.id,
      entryId,
      userId: user.id,
      userRole: user.role,
    });
    if (!outcome.ok) {
      if (outcome.reason === "forbidden") {
        return message(c, 403, "无操作权限", "仅评论作者或管理员可撤回该评论", {
          href: `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}`,
          label: "返回条目",
        });
      }
      if (outcome.reason === "not_found") return fail("未找到指定评论", 422);
      if (outcome.reason === "not_comment") return fail("仅评论支持撤回，澄清记录不可撤回", 422);
      if (outcome.reason === "already_retracted") return fail("该评论已撤回", 409);
      return fail("该评论后已有新澄清或评论，无法撤回（如需处理请联系管理员）", 409);
    }
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(filter)}#entry-${entryId}`,
      303,
    );
  });
  app.post("/items/:id/resolutions", async (c) => {
    const id = c.req.param("id") ?? "";
    const { user } = session(c);
    if (!canResolve(user.role)) {
      return message(c, 403, "无操作权限", "只读账号不可标记落地状态", {
        href: `/items/${encodeURIComponent(id)}${filterSearch(parseFilter(c))}`,
        label: "返回条目",
      });
    }
    const rawBody = await c.req.parseBody();
    const note = text(rawBody, "note");
    const fail = (error: string, httpStatus: 409 | 422, conflictLatest?: Entry) =>
      renderItem(c, id, { kind: "resolution", error, body: note, conflictLatest }, httpStatus);
    const parsed = ResolutionForm.safeParse(rawBody);
    if (!parsed.success) {
      return fail(parsed.error.issues[0]?.message ?? "输入无效，请检查后重试", 422);
    }
    const reviewItems = (await getWorkspace()).review.items;
    const item = reviewItems.find((candidate) => candidate.id === id);
    if (!item) return renderItem(c, id);
    const outcome = await entries.resolve({
      itemId: item.id,
      action: parsed.data.action,
      actor: user.displayName,
      userId: user.id,
      note: parsed.data.note,
      clarificationId: parsed.data.clarificationId,
      itemDigest: item.digest,
    });
    if (!outcome.ok) {
      if (outcome.reason === "no_clarification") {
        return fail("条目尚未澄清，无法标记落地", 409);
      }
      if (outcome.reason === "stale_item") {
        return fail("条目内容已变更（需复核），请待重新确认澄清后再操作", 409);
      }
      const { latest } = outcome;
      return fail(
        `${latest.author.displayName}（${ROLE_LABELS[latest.author.role]}）已于 ${formatTime(latest.createdAt)} 更新澄清，请核对最新内容后再操作`,
        409,
        latest,
      );
    }
    webhooks.dispatch({
      event: "resolution",
      item: { id: item.id, title: item.title, group: item.group.title },
      actor: { username: user.username, displayName: user.displayName, role: user.role },
      summary: `${parsed.data.action === "applied" ? "已落地" : "取消已落地"}${parsed.data.note ? `：${parsed.data.note}` : ""}`,
      url: itemUrl(c, item.id),
    });
    return c.redirect(
      `/items/${encodeURIComponent(item.id)}${filterSearch(parseFilter(c))}#current-clarification`,
      303,
    );
  });

  const handleExport = (format: ExportFormat) => async (c: Context<Env>) => {
    const { user } = session(c);
    const workspace = await getWorkspace();
    const { review, reviews } = workspace;
    const [all, activity, resolutions, discussionAcks, assignments] = await Promise.all([
      entries.all(),
      entries.activity(),
      entries.allResolutions(),
      entries.allDiscussionAcks(),
      entries.allAssignments(),
    ]);
    const rawGroup = c.req.query("group")?.trim() || undefined;
    const rawStatus = c.req.query("status")?.trim() || undefined;
    const rawApplied = c.req.query("applied")?.trim() || undefined;
    const rawSeverity = c.req.query("severity")?.trim() || undefined;
    const rawAssignee = c.req.query("assignee")?.trim() || undefined;
    const rawInvolvement = c.req.query("involvement")?.trim() || undefined;
    const rawQ = c.req.query("q")?.trim() || undefined;
    const selfContained = c.req.query("mode") === "full";
    const validStatus =
      rawStatus &&
      (["open", "clarified", "stale", "awaiting", "pending", "all"] as const).includes(
        rawStatus as "open" | "clarified" | "stale" | "awaiting" | "pending" | "all",
      )
        ? (rawStatus as ExportFilter["status"])
        : undefined;
    const appliedBool =
      rawApplied === "applied" || rawApplied === "true"
        ? true
        : rawApplied === "unapplied" || rawApplied === "false"
          ? false
          : undefined;
    const severityVal = rawSeverity && rawSeverity !== ALL_SEVERITY ? rawSeverity : undefined;
    const assigneeVal = rawAssignee && rawAssignee !== ALL_SEVERITY ? rawAssignee : undefined;
    const involvementVal =
      rawInvolvement === "mentioned" || rawInvolvement === "participated"
        ? rawInvolvement
        : undefined;
    const hasFilter = Boolean(
      rawGroup ||
      (validStatus && validStatus !== "all") ||
      appliedBool !== undefined ||
      severityVal ||
      assigneeVal ||
      involvementVal ||
      rawQ,
    );
    const exportFilter: ExportFilter | undefined = hasFilter
      ? {
          group: rawGroup,
          status: validStatus,
          applied: normalizeAppliedFilter(appliedBool),
          severity: severityVal,
          assignee: assigneeVal,
          involvement: involvementVal,
          currentUsername: user.username,
          q: rawQ,
        }
      : undefined;

    const exportInput = {
      title: config.title,
      sources: reviews.map((doc) => doc.path),
      review,
      entries: all,
      activity,
      resolutions,
      discussionAcks,
      assignments,
      generatedAt: new Date(),
      filter: exportFilter,
      selfContained,
      severities: config.severities,
    };

    const { filename, asciiFallback } = buildExportFilename({
      title: config.title,
      format,
      generatedAt: exportInput.generatedAt,
      filtered: hasFilter,
      selfContained,
    });
    const disposition = contentDisposition("attachment", filename, asciiFallback);
    if (format === "json") {
      return c.body(renderExportJson(exportInput), 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": disposition,
      });
    }
    if (format === "csv") {
      return c.body(renderExportCsv(exportInput), 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": disposition,
      });
    }
    if (format === "html") {
      const resolveImageDataUri = await createExportImageResolver(
        config.root,
        workspace,
        exportInput,
      );
      return c.body(renderExportHtml({ ...exportInput, resolveImageDataUri }), 200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": disposition,
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
      });
    }
    return c.body(renderExport(exportInput), 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": disposition,
    });
  };

  app.get("/export.md", handleExport("md"));
  app.get("/export.json", handleExport("json"));
  app.get("/export.csv", handleExport("csv"));
  app.get("/export.html", handleExport("html"));
}
