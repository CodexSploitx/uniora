import type { Pool } from "pg";
import type { IntegrationStorage, IntegrationTransaction } from "@uniora/core";
import type { Queryable } from "./queryable.js";
import { createAuditLogRepository } from "./repositories/audit-log.js";
import { createEventCatalogRepository, createScopeCatalogRepository } from "./repositories/integration-catalog.js";
import { createOrganizationKeyRepository } from "./repositories/organization-keys.js";

function scopeOf(db: Queryable, pool?: Pool): IntegrationTransaction {
  return {
    scopes: createScopeCatalogRepository(db, pool),
    events: createEventCatalogRepository(db, pool),
    organizationKeys: createOrganizationKeyRepository(db, pool),
    auditLogs: createAuditLogRepository(db),
  };
}

/**
 * PostgreSQL implementation of `IntegrationStorage`: the catalog of `uniora` (migration 0049, `integration_scopes` and
 * `integration_events`), the API keys of the organizations in `uniora_api` (migration 0050) and the audit log for the entries it
 * writes. It only ever stores the SHA-256 of a key's secret. Run `applyMigrations(pool)` first.
 */
export function createPostgresIntegrationStorage(pool: Pool): IntegrationStorage {
  const bound = scopeOf(pool, pool);
  return {
    ...bound,
    async transaction<T>(callback: (tx: IntegrationTransaction) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("begin isolation level read committed");
        const result = await callback(scopeOf(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
