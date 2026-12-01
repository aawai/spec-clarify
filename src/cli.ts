#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { parseCliArgs } from "./cli/args.js";
import { resolveSkillSourceDir } from "./cli/skill.js";
import { renderExport } from "./export.js";
import { buildMcpConfigJson } from "./init.js";
import { runStdioMcpServer } from "./mcp/server.js";
import { DEFAULT_CONFIG_FILE, loadProjectConfig, loadWorkspace } from "./project.js";
import { openDatabase } from "./store/database.js";
import { EntryStore } from "./store/entries.js";
import { resolvePackageVersion } from "./version.js";

async function main(argv: string[]) {
  const parsed = parseCliArgs(argv);
  const { values, positionals } = parsed;
  const [command, ...args] = positionals;

  // Machine-readable & protocol fast paths: never load Ink or React.
  if (values.version) {
    process.stdout.write(`${resolvePackageVersion()}\n`);
    return;
  }

  if (!values.help) {
    if (command === "skill" && args[0] === "path") {
      process.stdout.write(`${await resolveSkillSourceDir()}\n`);
      return;
    }

    if (command === "mcp") {
      const allowWrite = Boolean(values.write);
      if (values["print-config"]) {
        process.stdout.write(
          `${buildMcpConfigJson({
            allowWrite,
            config: values.config,
            absolute: Boolean(values.absolute),
            cliPath: fileURLToPath(import.meta.url),
          })}\n`,
        );
        return;
      }
      const config = await loadProjectConfig(values.config ?? DEFAULT_CONFIG_FILE);
      const client = await openDatabase(config.databasePath);
      try {
        await runStdioMcpServer({ config, entries: new EntryStore(client) }, undefined, {
          allowWrite,
        });
      } finally {
        client.close();
      }
      return;
    }

    if (command === "export" && !values.output) {
      const config = await loadProjectConfig(values.config ?? DEFAULT_CONFIG_FILE);
      const { review, reviews } = await loadWorkspace(config);
      const client = await openDatabase(config.databasePath);
      try {
        const entries = new EntryStore(client);
        const markdown = renderExport({
          title: config.title,
          sources: reviews.map((doc) => doc.path),
          review,
          entries: await entries.all(),
          activity: await entries.activity(),
          resolutions: await entries.allResolutions(),
          generatedAt: new Date(),
        });
        process.stdout.write(markdown);
      } finally {
        client.close();
      }
      return;
    }
  }

  const { runUiCommand } = await import("./cli/run.js");
  await runUiCommand(parsed);
}

main(process.argv.slice(2)).catch(async (error: unknown) => {
  try {
    const { renderCliError } = await import("./cli/run.js");
    renderCliError(error);
  } catch {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
});
