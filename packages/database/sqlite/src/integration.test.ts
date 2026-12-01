import Database from "better-sqlite3";
import { defineIntegrationConformance, type IntegrationHarness } from "@uniora/storage-conformance";
import { applyMigrations } from "./migrate.js";
import { AUDIT_APPEND_ONLY_TRIGGERS } from "./migrations/0003_audit_log_integrity.js";
import { AUDIT_CHECKPOINT_TRIGGERS } from "./migrations/0007_audit_log_retention.js";
import { createSqliteIntegrationStorage } from "./integration-storage.js";
import { createSqliteStorage } from "./storage.js";

let db: Database.Database;

const harness: IntegrationHarness = {
  name: "@uniora/sqlite",
  async setup() {
    db = new Database(":memory:");
    applyMigrations(db);
  },
  async teardown() {
    db?.close();
  },
  async reset() {
    db.exec(`
      delete from uniora_organization_key_scopes;
      delete from uniora_organization_keys;
      delete from uniora_integration_scopes;
      delete from uniora_integration_events;
      delete from uniora_team_membership_roles;
      delete from uniora_team_memberships;
      delete from uniora_teams;
      delete from uniora_outbox;
      delete from uniora_support_grants;
      delete from uniora_entitlement_usage;
      delete from uniora_entitlement_limits;
      delete from uniora_entitlement_definitions;
      delete from uniora_invitation_roles;
      delete from uniora_invitations;
      delete from uniora_membership_roles;
      delete from uniora_role_permissions;
      delete from uniora_memberships;
      delete from uniora_roles;
      delete from uniora_features;
      update uniora_feature_definitions set parent_key = null;
      delete from uniora_feature_definitions;
      delete from uniora_permission_implications;
      delete from uniora_permissions;
      drop trigger if exists uniora_audit_logs_no_delete;
      drop trigger if exists uniora_audit_log_checkpoints_no_delete;
      delete from uniora_audit_log_checkpoints;
      delete from uniora_audit_logs;
      delete from uniora_identity_links;
      delete from uniora_identity_profiles;
      delete from uniora_organizations;
    `);
    db.exec(AUDIT_APPEND_ONLY_TRIGGERS);
    db.exec(AUDIT_CHECKPOINT_TRIGGERS);
  },
  organizations: () => createSqliteStorage(db),
  integration: () => createSqliteIntegrationStorage(db),
  probe: {
    async dumpIntegrationText() {
      const keys = db.prepare("select json_object('id', id, 'name', name, 'scopes', scopes, 'secret_hash', secret_hash, 'hint', hint) as t from uniora_organization_keys").all();
      return keys.map((row) => (row as { t: string }).t).join("\n");
    },
  },
};

defineIntegrationConformance(harness);
