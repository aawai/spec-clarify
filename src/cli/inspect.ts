import { checkWorkspace, type CheckOptions, type CheckResult } from "../check.js";
import {
  diffDocument,
  getItems,
  listDocuments,
  listItems,
  type DiffDocumentResult,
  type GetItemResult,
  type ListDocumentsResult,
  type ListItemsInput,
  type ListItemsResult,
  type McpContext,
} from "../mcp/query.js";
import {
  loadProjectConfig,
  loadWorkspace,
  type ProjectConfig,
  type Workspace,
} from "../project.js";
import { openDatabaseIfExists, openInMemoryDatabase } from "../store/database.js";
import { EntryStore } from "../store/entries.js";

async function withReadOnlyMcpContext<T>(
  configPath: string,
  fn: (ctx: McpContext) => Promise<T>,
): Promise<T> {
  const config = await loadProjectConfig(configPath);
  const client =
    (await openDatabaseIfExists(config.databasePath)) ?? (await openInMemoryDatabase());
  try {
    return await fn({ config, entries: new EntryStore(client) });
  } finally {
    client.close();
  }
}

export async function runStatusQuery(configPath: string): Promise<ListItemsResult> {
  return withReadOnlyMcpContext(configPath, (ctx) =>
    listItems(ctx, { status: "all", limit: 1, offset: 0 }),
  );
}

export async function runListQuery(
  configPath: string,
  input: ListItemsInput,
): Promise<ListItemsResult> {
  return withReadOnlyMcpContext(configPath, (ctx) => listItems(ctx, input));
}

export async function runShowQuery(
  configPath: string,
  ids: string[],
): Promise<{ items: GetItemResult[]; notFound: string[] }> {
  return withReadOnlyMcpContext(configPath, async (ctx) => {
    const res = await getItems(ctx, ids);
    return { items: res.items, notFound: res.missingIds };
  });
}

export async function runDiffQuery(
  configPath: string,
  options: { path?: string; rev?: string; base?: string },
): Promise<{ diff?: DiffDocumentResult; documents?: ListDocumentsResult }> {
  return withReadOnlyMcpContext(configPath, async (ctx) => {
    if (!options.path) {
      const documents = await listDocuments(ctx, { rev: options.rev, changedOnly: false });
      return { documents };
    }
    const targetRev = options.rev ?? ctx.config.revisions.at(-1)?.id;
    if (!targetRev) {
      const documents = await listDocuments(ctx, {});
      return { documents };
    }
    const diff = await diffDocument(ctx, {
      path: options.path,
      rev: targetRev,
      baseRev: options.base,
    });
    return { diff };
  });
}

export async function runCheckWorkspace(
  configPath: string,
  options: { prd?: boolean; withDb?: boolean },
): Promise<{
  config: ProjectConfig;
  workspace: Workspace;
  result: CheckResult;
  dbExists: boolean;
}> {
  const config = await loadProjectConfig(configPath);
  const workspace = await loadWorkspace(config);
  let dbExists = false;
  let dbActivity: CheckOptions["dbActivity"];
  if (options.withDb) {
    const client = await openDatabaseIfExists(config.databasePath);
    if (client) {
      dbExists = true;
      try {
        const entries = new EntryStore(client);
        dbActivity = await entries.activity();
      } finally {
        client.close();
      }
    }
  }
  const result = checkWorkspace(config, workspace, { prd: options.prd, dbActivity });
  return { config, workspace, result, dbExists };
}
