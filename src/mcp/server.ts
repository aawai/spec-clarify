import type { Readable, Writable } from "node:stream";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { SourceError, WorkspaceCache } from "../project.js";
import type { TokenScope } from "../store/tokens.js";
import { canClarify, type User } from "../store/users.js";
import { resolvePackageVersion } from "../version.js";
import {
  ackDiscussion,
  addComment,
  assignItem,
  diffDocument,
  getAsset,
  getDocument,
  getItem,
  getItems,
  getProjectInfo,
  listActivity,
  listAssets,
  listDocuments,
  listItems,
  QueryError,
  resolveItems,
  retractComment,
  searchDocuments,
  type McpContext,
  type QueryErrorCode,
} from "./query.js";

const SERVER_INFO = {
  name: "spec-clarify",
  version: resolvePackageVersion(),
};

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

function jsonResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function errorResult(error: unknown) {
  let code: QueryErrorCode = "INTERNAL";
  let retryable = false;
  let message: string;
  if (error instanceof QueryError) {
    code = error.code;
    retryable = error.retryable;
    message = error.message;
  } else if (error instanceof SourceError) {
    code = "SOURCE_ERROR";
    retryable = true;
    message = error.message;
  } else {
    message = error instanceof Error ? error.message : String(error);
  }
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ code, message, retryable }, null, 2),
      },
    ],
  };
}

async function runTool(fn: () => Promise<unknown>) {
  try {
    return jsonResult(await fn());
  } catch (error) {
    return errorResult(error);
  }
}

export interface McpAuthInfo {
  mode: "stdio" | "pat" | "legacy_token";
  user?: User;
  scopes?: TokenScope[];
}

export interface CreateMcpServerOptions {
  /** Backward-compatible flag enabling `resolve_items`. */
  allowWrite?: boolean;
  /** Explicit flag enabling `resolve_items` (defaults to `allowWrite`). */
  allowResolve?: boolean;
  /** Enables `add_comment` (requires `auth.user` with non-viewer role). */
  allowComment?: boolean;
  /** Transport mode exposed via `get_project_info`. */
  transport?: "stdio" | "http";
  /** Caller authentication identity and scope metadata. */
  auth?: McpAuthInfo;
}

export function createMcpServer(ctx: McpContext, options: CreateMcpServerOptions = {}): McpServer {
  const cachedCtx: McpContext = ctx.workspaceCache
    ? ctx
    : { ...ctx, workspaceCache: new WorkspaceCache(ctx.config) };
  const allowResolve = Boolean(options.allowResolve ?? options.allowWrite);
  const boundUser = options.auth?.user;
  const allowComment = Boolean(options.allowComment && boundUser);
  const transport = options.transport ?? "stdio";
  const authMode = options.auth?.mode ?? "stdio";
  const authMeta = {
    mode: authMode,
    ...(boundUser
      ? {
          user: {
            username: boundUser.username,
            displayName: boundUser.displayName,
            role: boundUser.role,
          },
        }
      : {}),
    ...(options.auth?.scopes ? { scopes: options.auth.scopes } : {}),
  };
  const capabilities = { read: true, comment: allowComment, resolve: allowResolve };

  const writeHints: string[] = [];
  if (allowResolve) writeHints.push("resolve_items（标记或取消已落地）");
  if (allowComment) {
    writeHints.push("add_comment（发表评论或行内追问）");
    writeHints.push("assign_item（认领/指派/释放）");
    writeHints.push("retract_comment（撤回评论）");
    if (boundUser && canClarify(boundUser.role)) {
      writeHints.push("ack_discussion（标记讨论已答复）");
    }
  }

  const server = new McpServer(SERVER_INFO, {
    instructions: writeHints.length
      ? `查询 spec-clarify 项目的审核条目、澄清结论、讨论记录、源文档、资源与修订变更，并支持 ${writeHints.join("、")}。获取已澄清待落地批次请调用 list_items(status="clarified", applied=false)；批量读取条目可用 get_items；落地前须核对完整正文、原文对照及 awaitingReply 未决追问；回执时传入 latestClarification.id 作为 clarificationId 并逐项检查 results[].ok。`
      : '只读查询 spec-clarify 项目的审核条目、澄清结论、讨论记录、源文档、资源与修订变更。获取已澄清待落地批次请调用 list_items(status="clarified", applied=false)；批量读取条目可用 get_items；落地前须核对完整正文、原文对照及 awaitingReply 未决追问。',
  });

  server.registerTool(
    "list_items",
    {
      title: "查询审核条目与澄清状态",
      description:
        "按状态、分组、严重度、负责人或关键词筛选审核条目，返回项目统计、分组进度与各条目的最新澄清摘要。",
      inputSchema: {
        status: z
          .enum(["all", "pending", "open", "clarified", "stale", "awaiting"])
          .optional()
          .describe(
            "状态筛选：all（全部）、pending（未澄清/需复核/待回复）、open（未澄清）、clarified（已澄清）、stale（需复核）、awaiting（待回复）",
          ),
        applied: z
          .boolean()
          .optional()
          .describe(
            "按已落地状态筛选（省略 status 时默认 all，open/stale 条目的 applied 亦为 false；获取已澄清待落地批次须同时传 status=clarified 与 applied=false）",
          ),
        afterClarificationId: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("仅返回最新澄清 ID 大于该值的条目，用于增量拉取"),
        group: z.string().optional().describe("按分组 key、完整分组标题或短分组名（label）筛选"),
        severity: z.string().optional().describe("按严重度筛选；传入 none 表示筛选无严重度的条目"),
        assignee: z
          .string()
          .optional()
          .describe("按负责人筛选：传入用户名、mine（当前 PAT 账号）或 unassigned（未认领）"),
        involvement: z
          .enum(["mentioned", "participated"])
          .optional()
          .describe(
            "按与当前账号的相关度筛选：mentioned（评论/澄清中 @ 提到当前用户）或 participated（参与讨论/负责/落地）",
          ),
        q: z.string().optional().describe("按编号、标题、正文、字段、评论或澄清内容多关键词筛选"),
        sort: z
          .enum(["default", "severity", "activity", "comments", "document"])
          .optional()
          .describe("排序方式：default / severity / activity / comments / document"),
        hasComments: z.boolean().optional().describe("按是否存在未撤回评论筛选"),
        updatedAfter: z.string().optional().describe("仅返回最近活动时间晚于该 ISO 时间戳的条目"),
        includeBody: z.boolean().optional().describe("是否返回 fields 与 body（默认 false）"),
        limit: z.number().int().min(1).max(500).optional().describe("返回条数上限（默认 100）"),
        offset: z.number().int().min(0).optional().describe("分页偏移量（默认 0）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runTool(() => listItems(cachedCtx, { ...args, currentUsername: boundUser?.username })),
  );

  server.registerTool(
    "get_item",
    {
      title: "获取单个审核条目详情",
      description:
        "获取指定编号条目的完整审核意见、澄清与评论历史、关联条目、反向引用及源文档原文对照片段。",
      inputSchema: {
        id: z.string().min(1).describe("条目编号，例如 L1、T2"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ id }) => runTool(() => getItem(cachedCtx, id)),
  );

  server.registerTool(
    "get_items",
    {
      title: "批量获取多个审核条目详情",
      description:
        "在单次工作区加载中批量获取最多 50 个条目的完整详情、澄清历史与原文对照，避免多次调用 get_item。",
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1).max(50).describe("条目编号列表（1–50 个）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    ({ ids }) => runTool(() => getItems(cachedCtx, ids)),
  );

  server.registerTool(
    "get_project_info",
    {
      title: "获取项目元信息与当前鉴权能力",
      description:
        "返回项目标题、严重度配置、文档/资源/修订版数量、整体澄清统计，以及当前 MCP 通道的鉴权身份与可用写入能力。",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    () =>
      runTool(() =>
        getProjectInfo(cachedCtx, {
          transport,
          auth: authMeta,
          capabilities,
        }),
      ),
  );

  server.registerTool(
    "list_documents",
    {
      title: "列出项目文档与修订版变更摘要",
      description: "列出全部源文档、审核文档及各修订版（revisions）的增删行数统计。",
      inputSchema: {
        rev: z.string().optional().describe("查看文档在指定修订版中的状态"),
        changedOnly: z
          .boolean()
          .optional()
          .describe("仅返回有变更（或指定修订版中新增/修改/删除）的文档"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => runTool(() => listDocuments(cachedCtx, args)),
  );

  server.registerTool(
    "get_document",
    {
      title: "读取源文档或修订版原文",
      description:
        "读取指定文档的 Markdown 内容（带行号）；指定 rev 且文件未修改时自动回退至上一修订版或基线，超长时按字节上限自动截断并给出续读行号。",
      inputSchema: {
        path: z.string().min(1).describe("文档路径、修订路径或唯一短文件名（如 specs/login.md）"),
        rev: z.string().optional().describe("修订版 ID，或传入 baseline 查看基线原文"),
        startLine: z.number().int().min(1).optional().describe("起始行号（1-based，默认 1）"),
        endLine: z.number().int().min(1).optional().describe("结束行号（1-based，默认末尾）"),
        withLineNumbers: z.boolean().optional().describe("是否在每行前附带行号（默认 true）"),
        maxBytes: z
          .number()
          .int()
          .min(256)
          .max(512 * 1024)
          .optional()
          .describe("返回内容最大字节数（默认 65536）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => runTool(() => getDocument(cachedCtx, args)),
  );

  server.registerTool(
    "diff_document",
    {
      title: "对比源文档修订版本差异",
      description:
        "输出指定文档修订版的纯文本 Unified Diff；默认对比上一修订版或基线，可通过 baseRev 指定基准版本。",
      inputSchema: {
        path: z.string().min(1).describe("文档路径或唯一短文件名"),
        rev: z.string().min(1).describe("目标修订版 ID"),
        baseRev: z
          .string()
          .optional()
          .describe("基准版本 ID（baseline 表示基线；省略则对比上一版本）"),
        contextLines: z
          .number()
          .int()
          .min(0)
          .max(50)
          .optional()
          .describe("每个变更块保留的上下文行数（默认 3）"),
        maxBytes: z
          .number()
          .int()
          .min(256)
          .max(512 * 1024)
          .optional()
          .describe("Diff 最大输出字节数（默认 65536）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => runTool(() => diffDocument(cachedCtx, args)),
  );

  server.registerTool(
    "search_documents",
    {
      title: "全文检索源文档内容",
      description:
        "在全部源文档（或指定修订版）中按多关键词搜索匹配行及前后上下文，返回文档路径与行号。",
      inputSchema: {
        q: z.string().min(1).describe("搜索关键词（空格分隔多个词表示同时匹配）"),
        rev: z.string().optional().describe("可选修订版 ID（默认 baseline）"),
        limit: z.number().int().min(1).max(200).optional().describe("最大匹配条数（默认 50）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => runTool(() => searchDocuments(cachedCtx, args)),
  );

  server.registerTool(
    "list_assets",
    {
      title: "列出项目本地图片与附件资源",
      description: "列出工作区中已收录的图片、PDF 及其他本地附件的路径、类型与大小。",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    () => runTool(() => listAssets(cachedCtx)),
  );

  server.registerTool(
    "get_asset",
    {
      title: "读取项目资源元信息与图片内容",
      description:
        "读取指定本地资源的元信息；若为不超过 1 MiB 的图片且 includeImageData 不为 false，则同时返回 MCP image 内容块供多模态模型直接查看。",
      inputSchema: {
        path: z.string().min(1).describe("资源路径（如 assets/flow.png）"),
        includeImageData: z
          .boolean()
          .optional()
          .describe("图片资源是否内联返回 base64 图像块（默认 true）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const result = await getAsset(cachedCtx, args);
        const content: Array<
          { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
        > = [{ type: "text", text: JSON.stringify(result.metadata, null, 2) }];
        if (result.image) {
          content.push({
            type: "image",
            data: result.image.data,
            mimeType: result.image.mimeType,
          });
        }
        return { content };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "list_activity",
    {
      title: "获取全项目最近动态流",
      description:
        "按时间倒序返回全项目的澄清、评论、撤回、讨论已答复、落地回执与认领事件；推荐使用响应中的 nextCursor 作为下次 cursor 精确增量拉取（亦兼容 afterEntryId）。",
      inputSchema: {
        cursor: z
          .string()
          .min(1)
          .optional()
          .describe("上次响应返回的 nextCursor，精确增量拉取所有类型的新事件"),
        afterEntryId: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("兼容旧版游标：仅返回该 entry ID 之后的新事件（推荐改用 cursor）"),
        limit: z.number().int().min(1).max(200).optional().describe("返回事件数上限（默认 50）"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => runTool(() => listActivity(cachedCtx, args)),
  );

  if (allowComment && boundUser) {
    server.registerTool(
      "add_comment",
      {
        title: "在审核条目下发表评论或行内追问",
        description:
          "以当前绑定的账号身份在指定条目下追加一条评论（支持单层 replyToId 回复与源文档行内锚点 anchor）；绝不写入或覆盖正式澄清结论。",
        inputSchema: {
          itemId: z.string().min(1).describe("条目编号，例如 L1"),
          body: z.string().min(1).max(5000).describe("评论正文（支持 Markdown 与 文件:行号）"),
          replyToId: z.number().int().min(1).optional().describe("可选：回复同条目下已有记录的 ID"),
          anchor: z
            .object({
              path: z.string().min(1).describe("源文档路径或唯一短文件名"),
              line: z.number().int().min(1).describe("目标行号（1-based）"),
            })
            .optional()
            .describe("可选：锚定到源文档具体行号的行内评论"),
          needsReply: z
            .boolean()
            .optional()
            .describe(
              "可选：是否将该评论标记为「待回复」追问（默认：engineer 为 true，product/admin 为 false）",
            ),
        },
        annotations: WRITE_ANNOTATIONS,
      },
      (args) => runTool(() => addComment(cachedCtx, args, boundUser)),
    );

    server.registerTool(
      "assign_item",
      {
        title: "认领、指派或释放审核条目",
        description:
          "将指定条目认领给自己（省略 assignee 或传 mine）、指派给指定用户名，或传 null 释放认领。",
        inputSchema: {
          itemId: z.string().min(1).describe("条目编号，例如 L1"),
          assignee: z
            .string()
            .nullable()
            .optional()
            .describe("目标用户名；省略或传 mine 表示认领给自己；传 null 表示释放认领"),
        },
        annotations: WRITE_ANNOTATIONS,
      },
      (args) => runTool(() => assignItem(cachedCtx, args, boundUser)),
    );

    server.registerTool(
      "retract_comment",
      {
        title: "撤回已发表的评论",
        description:
          "撤回指定条目下的评论记录；遵循与 Web 一致的权限（作者仅可撤回末尾评论，管理员可强制撤回），正式澄清不可撤回。",
        inputSchema: {
          itemId: z.string().min(1).describe("条目编号，例如 L1"),
          entryId: z.number().int().min(1).describe("待撤回的评论 ID"),
        },
        annotations: WRITE_ANNOTATIONS,
      },
      (args) => runTool(() => retractComment(cachedCtx, args, boundUser)),
    );

    if (canClarify(boundUser.role)) {
      server.registerTool(
        "ack_discussion",
        {
          title: "标记讨论追问已答复（结论不变）",
          description:
            "仅产品或管理员可用：当最新评论/追问已在讨论中澄清且无需修改原澄清结论时，标记该追问已答复并清除待回复状态。",
          inputSchema: {
            itemId: z.string().min(1).describe("条目编号，例如 L1"),
            afterEntryId: z
              .number()
              .int()
              .min(1)
              .optional()
              .describe("乐观并发校验：预期对应的最新追问 ID（省略时自动取当前最新追问）"),
            note: z.string().max(500).optional().describe("可选附注说明"),
          },
          annotations: WRITE_ANNOTATIONS,
        },
        (args) => runTool(() => ackDiscussion(cachedCtx, args, boundUser)),
      );
    }
  }

  if (allowResolve) {
    server.registerTool(
      "resolve_items",
      {
        title: "标记审核条目澄清已落地或取消已落地",
        description:
          "将条目最新澄清标记为已落地（applied）或取消已落地（reopened）。建议传入 latestClarification.id 作为 clarificationId 以防并发覆盖；传入 atomic=true 可在单事务中全成功或全回滚。",
        inputSchema: {
          items: z
            .array(
              z.object({
                id: z.string().min(1).describe("条目编号，例如 L1"),
                clarificationId: z
                  .number()
                  .int()
                  .min(1)
                  .optional()
                  .describe(
                    "预期处理的澄清 ID（latestClarification.id），不一致时拒绝写入并报告冲突",
                  ),
                note: z.string().max(1000).optional().describe("条目落地说明（选填）"),
              }),
            )
            .min(1)
            .max(100)
            .describe("待标记的条目列表"),
          action: z
            .enum(["applied", "reopened"])
            .optional()
            .describe("操作类型：applied（已落地，默认）或 reopened（取消已落地）"),
          actor: z
            .string()
            .max(100)
            .optional()
            .describe("处理方标识（PAT 模式下自动锁定为令牌所属账号显示名，stdio 默认 ai）"),
          note: z.string().max(1000).optional().describe("默认落地说明（单条未指定时使用）"),
          atomic: z
            .boolean()
            .optional()
            .describe("是否以单事务原子执行：任一条目冲突时整批回滚（默认 false）"),
        },
        annotations: WRITE_ANNOTATIONS,
      },
      (args) =>
        runTool(() =>
          resolveItems(
            cachedCtx,
            args,
            boundUser
              ? { boundActor: boundUser.displayName, boundUserId: boundUser.id }
              : undefined,
          ),
        ),
    );
  }

  // Read-only MCP Resources
  server.registerResource(
    "project-overview",
    "spec-clarify://project",
    {
      title: "项目概览与澄清进度统计",
      description: "返回当前项目的元信息、严重度配置、文档数量与各状态进度统计（JSON）",
      mimeType: "application/json",
    },
    async (uri) => {
      const info = await getProjectInfo(cachedCtx, {
        transport,
        auth: authMeta,
        capabilities,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(info, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "review-item",
    new ResourceTemplate("spec-clarify://items/{id}", {
      list: async () => {
        const list = await listItems(cachedCtx, { status: "all", limit: 500 });
        return {
          resources: list.items.map((item) => ({
            uri: `spec-clarify://items/${encodeURIComponent(item.id)}`,
            name: `${item.id} ${item.title}`,
            description: `${item.groupTitle} · ${item.statusLabel}${item.applied ? " · 已落地" : ""}`,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "审核条目完整详情",
      description: "读取指定编号审核条目的完整意见、澄清与评论历史、原文对照与 staleDiff（JSON）",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const rawId = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const id = decodeURIComponent(rawId ?? "");
      const detail = await getItem(cachedCtx, id);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(detail, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "workspace-document",
    new ResourceTemplate("spec-clarify://docs/{+path}", {
      list: async () => {
        const docs = await listDocuments(cachedCtx, {});
        return {
          resources: docs.documents.map((doc) => ({
            uri: `spec-clarify://docs/${doc.path}`,
            name: doc.title,
            description: `${doc.path}（${doc.lineCount} 行）`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "项目源文档与审核文档原文",
      description: "读取项目内指定路径的 Markdown 文档原文（带行号）",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawPath = Array.isArray(variables.path) ? variables.path[0] : variables.path;
      const docPath = decodeURIComponent(rawPath ?? "");
      const doc = await getDocument(cachedCtx, { path: docPath, withLineNumbers: true });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: doc.content,
          },
        ],
      };
    },
  );

  // Standard Workflow MCP Prompts
  server.registerPrompt(
    "review-answers",
    {
      title: "产品澄清复核（四层检查）",
      description:
        "引导按四层检查框架复核产品已澄清条目，结合 staleDiff 与待回复追问识别隐性遗漏或冲突。",
      argsSchema: {
        group: z.string().optional().describe("可选：限定复核的分组名或分组 key"),
        itemIds: z.string().optional().describe("可选：逗号分隔的指定条目编号（如 B1,L1）"),
      },
    },
    async ({ group, itemIds }) => {
      const scopeHint = itemIds
        ? `请优先通过 get_items 读取以下条目：${itemIds}。`
        : group
          ? `请调用 list_items(group="${group}", status="clarified", applied=false) 拉取待复核条目，再通过 get_items 批量获取详情。`
          : '请调用 list_items(status="clarified", applied=false) 拉取已澄清待落地条目，同时关注 status="stale" 条目的 staleDiff。';
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                "请对当前 spec-clarify 项目中的产品澄清结论执行四层复核：",
                scopeHint,
                "逐条核查以下 4 个维度：",
                "1. 完整度：是否逐一回答了审核条目中列出的所有待确认问题，是否存在答非所问或遗漏子问；",
                "2. 一致性：澄清结论是否与源文档原文（excerpts）、关联条目（related / backlinks）或其他已澄清条目冲突；",
                "3. 可落地性：边界条件、异常态、字段口径或时序是否足够明确，研发能否无歧义实施；",
                "4. 变更复核：若条目处于 stale 状态，请结合 staleDiff 判断原题是“措辞微调（可维持原结论）”还是“实质改题（需产品重新澄清）”。",
                "若发现问题，请先向用户汇报并建议通过 add_comment(needsReply=true) 提出行内或条目追问；绝不替产品编造或修改澄清结论。",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "apply-batch",
    {
      title: "拉取已澄清待落地批次并回填",
      description: "拉取已澄清且未落地的条目批次，核对原文对照与未决追问后规划并执行回填。",
      argsSchema: {
        group: z.string().optional().describe("可选：限定落地的分组名或分组 key"),
      },
    },
    async ({ group }) => {
      const listCall = group
        ? `list_items(status="clarified", applied=false, group="${group}")`
        : 'list_items(status="clarified", applied=false)';
      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                `请先调用 ${listCall} 获取所有已澄清但尚未落地的条目，并用 get_items 批量拉取完整详情。`,
                "执行要求：",
                "1. 若条目存在 awaitingReply=true 的未决追问，暂停落地并向用户说明；",
                "2. 如多人并行协作且具备写权限，可先用 assign_item 认领本批次条目防撞车；",
                "3. 严格依据 latestClarification.body 与 excerpts 修改对应源文档或代码，并运行项目校验；",
                "4. 全部改动确认无误后，调用 resolve_items（传入每条的 latestClarification.id 作为 clarificationId，建议 atomic=true）记录落地回执与改动位置。",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "triage-summary",
    {
      title: "项目澄清进展与阻塞摘要",
      description:
        "汇总当前项目整体澄清进度、高优阻塞项、需复核项与待回复追问，生成可直接发送给团队的进展简报。",
      argsSchema: {
        group: z.string().optional().describe("可选：仅汇总指定分组"),
      },
    },
    async ({ group }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `请调用 get_project_info 与 list_items(${group ? `group="${group}", ` : ""}status="pending", sort="severity") 及 list_activity(limit=20)，`,
              "整理一份简洁的中文进展简报，包含：",
              "1. 总体进度（已澄清 / 未澄清 / 需复核 / 待回复 / 已落地 / 待落地）；",
              "2. 高优先级未决阻塞项清单（附编号、严重度、负责人与当前卡点）；",
              "3. 近期关键动态与下一步行动建议。",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}

export async function runStdioMcpServer(
  ctx: McpContext,
  streams?: { stdin?: Readable; stdout?: Writable },
  options?: CreateMcpServerOptions,
): Promise<void> {
  const stdin = streams?.stdin ?? process.stdin;
  const stdout = streams?.stdout ?? process.stdout;
  const server = createMcpServer(ctx, { transport: "stdio", ...options });
  const transport = new StdioServerTransport(stdin, stdout);
  await server.connect(transport);
  const { promise, resolve } = Promise.withResolvers<void>();
  let settled = false;
  const finish = (closeServer: boolean) => {
    if (settled) return;
    settled = true;
    stdin.off("end", onSignal);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (closeServer) void server.close().finally(resolve);
    else resolve();
  };
  const onSignal = () => finish(true);
  transport.onclose = () => finish(false);
  stdin.once("end", onSignal);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  await promise;
}

export async function handleMcpHttpRequest(
  ctx: McpContext,
  req: Request,
  options?: CreateMcpServerOptions,
): Promise<Response> {
  if (req.method === "GET") {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method Not Allowed: use POST /mcp" },
        id: null,
      }),
      {
        status: 405,
        headers: {
          Allow: "POST, DELETE",
          "Content-Type": "application/json",
        },
      },
    );
  }

  const server = createMcpServer(ctx, { transport: "http", ...options });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}
