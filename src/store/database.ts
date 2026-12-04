import { access, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { runMigrations } from "./migrations.js";

/** Opens the project database, creating the file and running pending migrations on first use. */
export async function openDatabase(path: string): Promise<Client> {
  await mkdir(dirname(path), { recursive: true });
  const client = createClient({ url: pathToFileURL(path).href });
  try {
    await client.execute("PRAGMA journal_mode = WAL");
    await client.execute("PRAGMA busy_timeout = 5000");
    await client.execute("PRAGMA foreign_keys = ON");
    await runMigrations(client);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

/**
 * Opens an existing database without creating a new file on disk.
 * Returns `undefined` when the file does not exist yet (for read-only CLI/MCP commands).
 */
export async function openDatabaseIfExists(path: string): Promise<Client | undefined> {
  try {
    await access(path);
  } catch {
    return undefined;
  }
  return openDatabase(path);
}

/** Creates a transient in-memory database with the full schema (zero disk footprint). */
export async function openInMemoryDatabase(): Promise<Client> {
  const client = createClient({ url: ":memory:" });
  try {
    await client.execute("PRAGMA foreign_keys = ON");
    await runMigrations(client);
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

export interface BackupResult {
  source: string;
  destination: string;
  bytes: number;
}

/**
 * Performs a WAL-safe online consistent SQLite backup using native `VACUUM INTO`, writing to a
 * sibling temp file first and atomically renaming into place.
 */
export async function backupDatabase(sourcePath: string, destPath: string): Promise<BackupResult> {
  const absSource = resolve(sourcePath);
  const absDest = resolve(destPath);
  if (absSource === absDest) {
    throw new Error("备份目标路径不能与源数据库相同");
  }
  const client = await openDatabaseIfExists(absSource);
  if (!client) {
    throw new Error(`源数据库文件不存在：${absSource}`);
  }
  await mkdir(dirname(absDest), { recursive: true });
  const tempPath = `${absDest}.tmp-${process.pid}-${Date.now()}`;
  try {
    await client.execute({ sql: "VACUUM INTO ?", args: [tempPath] });
    await rename(tempPath, absDest);
    const info = await stat(absDest);
    return { source: absSource, destination: absDest, bytes: info.size };
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    client.close();
  }
}
