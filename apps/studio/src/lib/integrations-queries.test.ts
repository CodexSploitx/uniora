import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIntegrationService, createMemoryIntegrationStorage, createMemoryStorage, createMemoryWebhookStorage, createOrganizationWebhookService, createOrganizationWithOwner, registerIntegrationPermissions } from "@uniora/core";
import type { IntegrationStorage, WebhookStorage } from "@uniora/core";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ integrations: null as unknown as IntegrationStorage, webhooks: null as unknown as WebhookStorage }));
vi.mock("@/lib/db", () => ({
  databaseSchemaExists: async () => true,
  getApiCredentialStorage: () => ({}),
  getPlatformStorage: () => ({}),
  getStorage: () => ({}),
  getWebhookStorage: () => state.webhooks,
  getIntegrationStorage: () => state.integrations,
}));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => {}) }));

import { getIntegrationCatalogPage, getOrgIntegrationsPage } from "./queries";

const owner = { provider: "auth", subject: "ana" };

beforeEach(async () => {
  const storage = createMemoryStorage();
  state.integrations = createMemoryIntegrationStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
  state.webhooks = createMemoryWebhookStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
  await registerIntegrationPermissions(storage.permissions);
  await state.integrations.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
  await state.integrations.scopes.register({ key: "invoices:write", description: "Write invoices", sensitive: true, implies: ["invoices:read"] });
  await state.integrations.events.register({ type: "invoice.paid", description: "Paid", group: "Billing" });
  await createOrganizationWithOwner(storage, { organizationId: "org_1", organizationName: "Acme", ownerRoleId: "role_owner", membershipId: "m_1", ownerIdentity: owner });
  const keys = createIntegrationService({ storage: state.integrations, organizations: storage, keyPrefix: "acme_live_", limits: { maxActiveKeys: 100 } });
  for (let index = 0; index < 22; index++) await keys.createKey({ organizationId: "org_1", actor: owner, name: `key ${index}`, scopes: ["invoices:read"] });
  const hooks = createOrganizationWebhookService({ webhooks: state.webhooks, catalog: state.integrations.events, organizations: storage });
  await hooks.createEndpoint({ organizationId: "org_1", actor: owner, url: "https://hooks.customer.com/very/secret/path?token=abc", events: ["invoice.*"] });
});

describe("Studio integration queries", () => {
  it("shows an organization's keys newest first in pages, without a secret", async () => {
    const first = await getOrgIntegrationsPage("org_1");
    expect(first.available).toBe(true);
    expect(first.keys).toHaveLength(20);
    expect(first.activeKeys).toBe(22);
    expect(first.keysNextCursor).toEqual(expect.any(String));
    expect(first.keys[0]).toMatchObject({ state: "active", scopes: ["invoices:read"], createdBy: { subject: "ana" } });
    expect(first.keys[0]!.hint).toHaveLength(4);
    const second = await getOrgIntegrationsPage("org_1", { keysCursor: first.keysNextCursor! });
    expect(second.keys).toHaveLength(2);
    expect(second.keysNextCursor).toBeNull();
    expect(new Set([...first.keys, ...second.keys].map((key) => key.id)).size).toBe(22);
    expect(JSON.stringify(first)).not.toMatch(/acme_live_/);
  });

  it("shows an endpoint by its host only: the path and the query can carry a secret", async () => {
    const page = await getOrgIntegrationsPage("org_1");
    expect(page.endpointsTotal).toBe(1);
    expect(page.endpoints[0]).toMatchObject({ host: "hooks.customer.com", events: ["invoice.*"], status: "enabled", pending: 0, dead: 0 });
    expect(JSON.stringify(page)).not.toContain("secret/path");
    expect(JSON.stringify(page)).not.toContain("token=abc");
    expect(JSON.stringify(page)).not.toContain("whsec_");
    // Another organization sees none of it.
    const other = await getOrgIntegrationsPage("org_2");
    expect(other.keys).toEqual([]);
    expect(other.endpoints).toEqual([]);
  });

  it("lists the catalog the application declared, with what is retired", async () => {
    await state.integrations.events.retire("invoice.paid");
    const catalog = await getIntegrationCatalogPage();
    expect(catalog.scopes.map((scope) => scope.key)).toEqual(["invoices:read", "invoices:write"]);
    expect(catalog.scopes[1]).toMatchObject({ sensitive: true, implies: ["invoices:read"], retired: false });
    expect(catalog.events).toEqual([expect.objectContaining({ type: "invoice.paid", retired: true })]);
  });

  it("says the feature is not set up when the tables do not exist, and rethrows anything else", async () => {
    const real = state.integrations;
    state.integrations = { ...real, organizationKeys: { ...real.organizationKeys, search: async () => { throw new Error("no such table: organization_keys"); } } } as IntegrationStorage;
    expect((await getOrgIntegrationsPage("org_1")).available).toBe(false);
    state.integrations = { ...real, organizationKeys: { ...real.organizationKeys, search: async () => { throw new Error("connection refused"); } } } as IntegrationStorage;
    await expect(getOrgIntegrationsPage("org_1")).rejects.toThrow("connection refused");
  });
});
