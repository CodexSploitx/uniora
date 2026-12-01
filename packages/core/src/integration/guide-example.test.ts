// The code of guides/integrations.md, run. If you change one, change the other.
import { describe, expect, it } from "vitest";
import {
  createIntegrationService,
  createMemoryIntegrationStorage,
  createMemoryStorage,
  createOrganizationKeyAuthenticator,
  createOrganizationWithOwner,
  registerIntegrationPermissions,
} from "../index.js";

describe("guides/integrations.md: the minimal embedded example", () => {
  it("works as written", async () => {
    const storage = createMemoryStorage();
    const integrations = createMemoryIntegrationStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
    const owner = { provider: "auth", subject: "ana" };

    // 1. Once, at start-up: the permissions and YOUR catalog.
    await registerIntegrationPermissions(storage.permissions);
    await integrations.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
    await integrations.scopes.register({ key: "invoices:write", description: "Create and edit invoices", group: "Billing", sensitive: true, implies: ["invoices:read"] });
    await createOrganizationWithOwner(storage, { organizationId: "org_1", organizationName: "Acme", ownerRoleId: "role_owner", membershipId: "m_1", ownerIdentity: owner });

    // 2. The service the Owner's screen calls.
    const service = createIntegrationService({ storage: integrations, organizations: storage, keyPrefix: "acme_live_" });
    const { key, token } = await service.createKey({ organizationId: "org_1", actor: owner, name: "Accounting export", scopes: ["invoices:write"] });
    expect(token.startsWith("acme_live_")).toBe(true);
    expect(key.scopes).toEqual(["invoices:write"]);

    // 3. In YOUR API: who is calling, and may they do this?
    const authenticator = createOrganizationKeyAuthenticator({ storage: integrations, prefixes: ["acme_live_"], isOrganizationAllowed: service.isOrganizationAllowed });
    const principal = await authenticator.authenticateHeader(`Bearer ${token}`);
    expect(principal?.organizationId).toBe("org_1");
    expect(principal?.hasScope("invoices:read")).toBe(true); // implied by invoices:write
    expect(principal?.hasScope("reports:read")).toBe(false);
    expect(await authenticator.authenticateHeader("Bearer nope")).toBeNull();
  });
});
