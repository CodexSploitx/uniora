import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { deleteOrganization } from "@uniora/core";
import { applyMigrations } from "./migrate.js";
import { createSqliteStorage } from "./storage.js";

const secret = `whsec_${"A".repeat(44)}`;
const actor = { provider: "staff", subject: "agent-1" };

it("deleting an organization takes its API keys, its webhook endpoints and their deliveries with it, and nobody else's", async () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = on");
  applyMigrations(db);
  const storage = createSqliteStorage(db);
  for (const id of ["org-a", "org-b"]) await storage.organizations.create({ id, name: id, slug: id });

  const now = "2026-01-01T00:00:00.000Z";
  const key = (id: string, org: string) => {
    db.prepare(`insert into uniora_organization_keys (id, organization_id, name, scopes, secret_hash, hint, created_at, created_by_provider, created_by_subject, updated_at)
                values (?, ?, 'k', '["check"]', ?, 'abcd', ?, 'p', 's', ?)`).run(id, org, "a".repeat(64), now, now);
    db.prepare("insert into uniora_organization_key_scopes (key_id, scope) values (?, 'check')").run(id);
  };
  const endpoint = (id: string, org: string) => {
    db.prepare(`insert into uniora_webhook_endpoints (id, url, events, all_organizations, organization_ids, secret, created_at, created_by_provider, created_by_subject, updated_at, organization_id)
                values (?, 'https://x.test/h', '["a.b"]', 0, ?, ?, ?, 'p', 's', ?, ?)`).run(id, JSON.stringify([org]), secret, now, now, org);
    db.prepare(`insert into uniora_webhook_deliveries (id, endpoint_id, event_id, event_type, organization_id, event_created_at, status, available_at, created_at)
                values (?, ?, 'e1', 'a.b', ?, ?, 'delivered', ?, ?)`).run(`${id}:e1`, id, org, now, now, now);
  };
  key("AAAAAAAAAAAAAAAA", "org-a");
  key("BBBBBBBBBBBBBBBB", "org-b");
  endpoint("ep-a", "org-a");
  endpoint("ep-b", "org-b");

  const result = await deleteOrganization(storage, { organizationId: "org-a", confirmSlug: "org-a", actor, reason: "gone", audit: "retain" });
  expect(result.state).toBe("deleted");

  const count = (table: string) => (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
  expect(count("uniora_organization_keys")).toBe(1);
  expect(count("uniora_organization_key_scopes")).toBe(1);
  expect(count("uniora_webhook_endpoints")).toBe(1);
  expect(count("uniora_webhook_deliveries")).toBe(1);
  expect((db.prepare("select organization_id as o from uniora_webhook_endpoints").get() as { o: string }).o).toBe("org-b");
  db.close();
});
