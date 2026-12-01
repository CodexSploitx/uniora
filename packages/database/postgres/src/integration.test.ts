import type { Pool } from "pg";
import { defineIntegrationConformance, type IntegrationHarness } from "@uniora/storage-conformance";
import { createTestPool } from "./test-pool.js";
import { applyMigrations } from "./migrate.js";
import { createPostgresIntegrationStorage } from "./integration-storage.js";
import { createPostgresStorage } from "./storage.js";

let pool: Pool;

const harness: IntegrationHarness = {
  name: "@uniora/postgres",
  async setup() {
    pool = createTestPool();
    await applyMigrations(pool);
  },
  async teardown() {
    await pool?.end();
  },
  async reset() {
    await pool.query("truncate table uniora_api.organization_keys, uniora.integration_scopes, uniora.integration_events cascade");
    await pool.query(
      `truncate table uniora.invitation_roles, uniora.invitations, uniora.membership_roles, uniora.role_permissions, uniora.memberships,
              uniora.roles, uniora.features, uniora.feature_definitions, uniora.permissions,
              uniora.audit_logs, uniora.audit_log_checkpoints, uniora.identity_links, uniora.identity_profiles, uniora.outbox, uniora.entitlement_definitions, uniora.support_grants, uniora.organizations cascade`,
    );
  },
  organizations: () => createPostgresStorage(pool),
  integration: () => createPostgresIntegrationStorage(pool),
  probe: {
    async dumpIntegrationText() {
      const keys = await pool.query("select row_to_json(k)::text as t from uniora_api.organization_keys k");
      return keys.rows.map((row: { t: string }) => row.t).join("\n");
    },
  },
};

defineIntegrationConformance(harness);
