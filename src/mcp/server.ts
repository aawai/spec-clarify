import type { Readable, Writable } from "node:stream";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { SourceError, WorkspaceCache } from "../project.js";
import type { TokenScope } from "../store/tokens.js";
import type { User } from "../store/users.js";
import { resolvePackageVersion } from "../version.js";
import {
  addComment,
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
  if (allowComment) writeHints.push("add_comment（发表评论或行内追问）");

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
        q: z.string().optional().describe("按编号、标题、正文、字段、评论或澄清内容多关键词筛选"),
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
        "按时间倒序返回全项目的澄清、评论、撤回、讨论已答复与落地回执事件，支持 afterEntryId 增量拉取。",
      inputSchema: {
        afterEntryId: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("仅返回 entry ID 大于该值的澄清/评论事件"),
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
            boundUser ? { boundActor: boundUser.displayName } : undefined,
          ),
        ),
    );
  }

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
