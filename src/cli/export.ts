import {
  createExportImageResolver,
  renderExportCsvWithMeta,
  renderExportHtmlWithMeta,
  renderExportJsonWithMeta,
  renderExportWithMeta,
  type ExportFilter,
  type ExportFormat,
  type ExportResult,
  type FormattedExportResult,
} from "../export.js";
import { loadProjectConfig, loadWorkspace } from "../project.js";
import { openDatabaseIfExists } from "../store/database.js";
import { EntryStore } from "../store/entries.js";

export interface ExportProjectOptions {
  filter?: ExportFilter;
  format?: ExportFormat;
  selfContained?: boolean;
}

/** Loads workspace and optional SQLite store without creating an empty database file, then renders export. */
export async function exportProject(
  configPath: string,
  options: ExportProjectOptions = {},
): Promise<FormattedExportResult> {
  const format: ExportFormat = options.format ?? "md";
  const config = await loadProjectConfig(configPath);
  const workspace = await loadWorkspace(config);
  const { review, reviews } = workspace;
  const client = await openDatabaseIfExists(config.databasePath);
  try {
    const entries = client ? new EntryStore(client) : undefined;
    const input = {
      title: config.title,
      sources: reviews.map((doc) => doc.path),
      review,
      entries: entries ? await entries.all() : [],
      activity: entries ? await entries.activity() : new Map(),
      resolutions: entries ? await entries.allResolutions() : [],
      discussionAcks: entries ? await entries.allDiscussionAcks() : [],
      assignments: entries ? await entries.allAssignments() : [],
      generatedAt: new Date(),
      filter: options.filter,
      selfContained: options.selfContained,
      severities: config.severities,
    };
    if (format === "json") return renderExportJsonWithMeta(input);
    if (format === "csv") return renderExportCsvWithMeta(input);
    if (format === "html") {
      const resolveImageDataUri = await createExportImageResolver(config.root, workspace, input);
      return renderExportHtmlWithMeta({ ...input, resolveImageDataUri });
    }
    const res = renderExportWithMeta(input);
    return { content: res.markdown, format: "md", itemCount: res.itemCount };
  } finally {
    client?.close();
  }
}

/** Backwards-compatible Markdown export helper. */
export async function exportProjectMarkdown(
  configPath: string,
  filter?: ExportFilter,
  selfContained?: boolean,
): Promise<ExportResult> {
  const res = await exportProject(configPath, { format: "md", filter, selfContained });
  return { markdown: res.content, itemCount: res.itemCount };
}
