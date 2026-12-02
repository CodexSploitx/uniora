import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deleteOrganization } from "@uniora/core";
import { applyMigrations } from "./migrate.js";
import { createPostgresStorage } from "./storage.js";
import { createTestPool } from "./test-pool.js";

const secret = `whsec_${"A".repeat(43)}=`;
const actor = { provider: "staff", subject: "agent-1" };
let pool: Pool;

beforeAll(async () => {
  pool = createTestPool();
  await applyMigrations(pool);
});
afterAll(async () => {
  await pool?.end();
});

it("deleting an organization takes its API keys, its webhook endpoints and their deliveries with it, and nobody else's", async () => {
  await pool.query("truncate table uniora_webhooks.deliveries, uniora_webhooks.endpoints, uniora_api.organization_keys cascade");
  await pool.query("truncate table uniora.audit_logs, uniora.audit_log_checkpoints, uniora.audit_log_erasures, uniora.deleted_organizations, uniora.organization_deletions, uniora.outbox, uniora.organizations cascade");
  const storage = createPostgresStorage(pool);
  for (const id of ["org-a", "org-b"]) await storage.organizations.create({ id, name: id, slug: id });

  const key = (id: string, org: string) =>
    pool.query(
      `insert into uniora_api.organization_keys (id, organization_id, name, scopes, secret_hash, hint, created_by_provider, created_by_subject) values ($1, $2, 'k', '{check}', $3, 'abcd', 'p', 's')`,
      [id, org, "a".repeat(64)],
    );
  const endpoint = async (id: string, org: string) => {
    await pool.query(
      `insert into uniora_webhooks.endpoints (id, url, events, all_organizations, organization_ids, secret, created_by_provider, created_by_subject, organization_id)
       values ($1, 'https://x.test/h', '{a.b}', false, $2, $3, 'p', 's', $4)`,
      [id, [org], secret, org],
    );
    await pool.query(
      `insert into uniora_webhooks.deliveries (id, endpoint_id, event_id, event_type, organization_id, event_created_at, status, available_at) values ($1, $2, 'e1', 'a.b', $3, now(), 'delivered', now())`,
      [`${id}:e1`, id, org],
    );
  };
  await key("AAAAAAAAAAAAAAAA", "org-a");
  await key("BBBBBBBBBBBBBBBB", "org-b");
  await endpoint("ep-a", "org-a");
  await endpoint("ep-b", "org-b");

  const result = await deleteOrganization(storage, { organizationId: "org-a", confirmSlug: "org-a", actor, reason: "gone", audit: "retain" });
  expect(result.state).toBe("deleted");

  const count = async (table: string) => Number((await pool.query(`select count(*) as n from ${table}`)).rows[0].n);
  expect(await count("uniora_api.organization_keys")).toBe(1);
  expect(await count("uniora_webhooks.endpoints")).toBe(1);
  expect(await count("uniora_webhooks.deliveries")).toBe(1);
  expect((await pool.query("select organization_id as o from uniora_webhooks.endpoints")).rows[0].o).toBe("org-b");
});
