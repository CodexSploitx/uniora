import "server-only";
import { existsSync } from "node:fs";
import { Pool } from "pg";
import type { Database as SqliteDatabase } from "better-sqlite3";
import type { ApiCredentialStorage, IntegrationStorage, PlatformStorage, UnioraStorage, WebhookStorage } from "@uniora/core";
import { createPostgresApiCredentialStorage, createPostgresIntegrationStorage, createPostgresPlatformStorage, createPostgresStorage, createPostgresWebhookStorage } from "@uniora/postgres";
import { createSqliteApiCredentialStorage, createSqliteIntegrationStorage, createSqlitePlatformStorage, createSqliteStorage, createSqliteWebhookStorage, hasUnioraSchema, openSqliteDatabase, sqlitePathFromUrl } from "@uniora/sqlite";
import { getStudioEnv } from "@/lib/env";

const globalForStudio = globalThis as unknown as {
  __unioraStudioPool?: Pool;
  __unioraStudioSqlite?: SqliteDatabase;
  __unioraStudioStorage?: UnioraStorage;
  __unioraStudioPlatform?: PlatformStorage;
  __unioraStudioApiCredentials?: ApiCredentialStorage;
  __unioraStudioWebhooks?: WebhookStorage;
  __unioraStudioIntegrations?: IntegrationStorage;
};

function getPool(): Pool {
  if (!globalForStudio.__unioraStudioPool) {
    globalForStudio.__unioraStudioPool = new Pool({ connectionString: getStudioEnv().databaseUrl, max: 5 });
  }
  return globalForStudio.__unioraStudioPool;
}

/**
 * The SQLite connection, opened on first use. It never creates the file (Studio
 * must not conjure an empty database just because it was opened before `uniora
 * migrate` ran) and never changes its journal mode. In `--read-only` mode the
 * connection itself is read-only, so even a bug in an action couldn't write.
 */
function getSqlite(): SqliteDatabase {
  if (!globalForStudio.__unioraStudioSqlite) {
    const env = getStudioEnv();
    globalForStudio.__unioraStudioSqlite = openSqliteDatabase(sqlitePathFromUrl(env.databaseUrl), {
      fileMustExist: true,
      readonly: env.readOnly,
    });
  }
  return globalForStudio.__unioraStudioSqlite;
}

export function getStorage(): UnioraStorage {
  if (!globalForStudio.__unioraStudioStorage) {
    globalForStudio.__unioraStudioStorage =
      getStudioEnv().databaseProvider === "sqlite" ? createSqliteStorage(getSqlite()) : createPostgresStorage(getPool());
  }
  return globalForStudio.__unioraStudioStorage;
}

/** The platform scope's own storage (separate tables). Studio only reads it: platform changes need platform actors. */
export function getPlatformStorage(): PlatformStorage {
  if (!globalForStudio.__unioraStudioPlatform) {
    globalForStudio.__unioraStudioPlatform =
      getStudioEnv().databaseProvider === "sqlite" ? createSqlitePlatformStorage(getSqlite()) : createPostgresPlatformStorage(getPool());
  }
  return globalForStudio.__unioraStudioPlatform;
}

/** The API credentials (clients and keys of the standalone API server): own tables, own storage, never mixed with the organization data. */
export function getApiCredentialStorage(): ApiCredentialStorage {
  if (!globalForStudio.__unioraStudioApiCredentials) {
    globalForStudio.__unioraStudioApiCredentials =
      getStudioEnv().databaseProvider === "sqlite" ? createSqliteApiCredentialStorage(getSqlite()) : createPostgresApiCredentialStorage(getPool());
  }
  return globalForStudio.__unioraStudioApiCredentials;
}

/** The webhook endpoints and their deliveries: own tables, because the endpoint rows hold the signing secrets. */
export function getWebhookStorage(): WebhookStorage {
  if (!globalForStudio.__unioraStudioWebhooks) {
    globalForStudio.__unioraStudioWebhooks = getStudioEnv().databaseProvider === "sqlite" ? createSqliteWebhookStorage(getSqlite()) : createPostgresWebhookStorage(getPool());
  }
  return globalForStudio.__unioraStudioWebhooks;
}

/** The catalog of the application and the API keys of its organizations: own tables (the key digests live there). Studio only reads them. */
export function getIntegrationStorage(): IntegrationStorage {
  if (!globalForStudio.__unioraStudioIntegrations) {
    globalForStudio.__unioraStudioIntegrations = getStudioEnv().databaseProvider === "sqlite" ? createSqliteIntegrationStorage(getSqlite()) : createPostgresIntegrationStorage(getPool());
  }
  return globalForStudio.__unioraStudioIntegrations;
}

/**
 * Whether UNIORA's tables exist yet — Studio's "run `npx uniora migrate`
 * first" gate. Read-only for both engines: a missing SQLite file simply answers
 * `false` (it is never created here).
 */
export async function databaseSchemaExists(): Promise<boolean> {
  const env = getStudioEnv();
  if (env.databaseProvider === "sqlite") {
    if (!existsSync(sqlitePathFromUrl(env.databaseUrl))) return false;
    return hasUnioraSchema(getSqlite());
  }
  const result = await getPool().query("select 1 from information_schema.schemata where schema_name = 'uniora'");
  return (result.rowCount ?? 0) > 0;
}
