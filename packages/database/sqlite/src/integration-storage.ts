import type { Database } from "better-sqlite3";
import type { IntegrationStorage, IntegrationTransaction } from "@uniora/core";
import { createExecutor } from "./executor.js";
import { createAuditLogRepository } from "./repositories/audit-log.js";
import { createEventCatalogRepository, createScopeCatalogRepository } from "./repositories/integration-catalog.js";
import { createOrganizationKeyRepository } from "./repositories/organization-keys.js";

/**
 * SQLite implementation of `IntegrationStorage` over a `better-sqlite3` connection you own: the catalog (migration 0033), the API
 * keys of the organizations (migration 0034, only the SHA-256 of a key's secret) and the audit log for the entries it writes. Run
 * `applyMigrations(db)` first. Build it over the same connection as `createSqliteStorage`: a key points at an organization.
 */
export function createSqliteIntegrationStorage(db: Database): IntegrationStorage {
  const executor = createExecutor(db);
  const scope: IntegrationTransaction = {
    scopes: createScopeCatalogRepository(executor),
    events: createEventCatalogRepository(executor),
    organizationKeys: createOrganizationKeyRepository(executor),
    auditLogs: createAuditLogRepository(executor),
  };
  return {
    ...scope,
    transaction<T>(callback: (tx: IntegrationTransaction) => Promise<T>): Promise<T> {
      return executor.atomic(() => callback(scope));
    },
  };
}
