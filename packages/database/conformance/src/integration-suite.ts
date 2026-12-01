import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createIntegrationService,
  createOrganizationKeyAuthenticator,
  createOrganizationWithOwner,
  generateOrganizationKey,
  organizationKeyCursor,
  parseOrganizationKey,
  registerIntegrationPermissions,
} from "@uniora/core";
import type { Identity, IntegrationServiceOptions, IntegrationStorage, UnioraStorage } from "@uniora/core";

const owner: Identity = { provider: "auth", subject: "owner" };
const keymgr: Identity = { provider: "auth", subject: "keymgr" }; // holds api_keys.manage, not billing.manage
const viewer: Identity = { provider: "auth", subject: "viewer" }; // holds api_keys.read only
const nobody: Identity = { provider: "auth", subject: "nobody" }; // a member without roles
const stranger: Identity = { provider: "auth", subject: "stranger" }; // Owner of org-2, not a member of org-1
const operator: Identity = { provider: "uniora-studio", subject: "local-admin" };

const PREFIX = "acme_live_";
const T0 = new Date("2026-01-01T00:00:00.000Z");

/** How the integration conformance suite drives one adapter. */
export interface IntegrationHarness {
  readonly name: string;
  setup(): Promise<void>;
  teardown(): Promise<void>;
  /** Empties the organization data and the integration tables. */
  reset(): Promise<void>;
  /** The organizations, roles and members (the integration storage must be built over the same database). */
  organizations(): UnioraStorage;
  integration(): IntegrationStorage;
  /** Raw access, for the few assertions that must look under the repositories. Optional: the in-memory backend has no tables. */
  probe?: {
    /** Every text value stored in the integration tables, joined: used to prove a secret is nowhere in it. */
    dumpIntegrationText(): Promise<string>;
  };
}

const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "ok",
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

/** The behaviour every `IntegrationStorage` adapter must reproduce. Real database, never mocks (except the clock). */
export function defineIntegrationConformance(harness: IntegrationHarness): void {
  describe(`${harness.name} — IntegrationStorage conformance`, () => {
    beforeAll(() => harness.setup());
    afterAll(() => harness.teardown());
    beforeEach(() => harness.reset());

    async function world(extra: Partial<IntegrationServiceOptions> = {}) {
      const organizations = harness.organizations();
      const storage = harness.integration();
      const clock = { now: T0 };
      await organizations.permissions.register({ key: "billing.manage" });
      await registerIntegrationPermissions(organizations.permissions);
      await createOrganizationWithOwner(organizations, { organizationId: "org-1", organizationName: "Acme", ownerRoleId: "role-owner", membershipId: "m-owner", ownerIdentity: owner });
      await createOrganizationWithOwner(organizations, { organizationId: "org-2", organizationName: "Other", ownerRoleId: "role-owner-2", membershipId: "m-owner-2", ownerIdentity: stranger });
      await organizations.roles.create({ id: "role-keymgr", organizationId: "org-1", name: "Key manager", permissionKeys: ["api_keys.manage"] });
      await organizations.roles.create({ id: "role-viewer", organizationId: "org-1", name: "Viewer", permissionKeys: ["api_keys.read"] });
      await organizations.memberships.create({ id: "m-keymgr", organizationId: "org-1", identity: keymgr, roleIds: ["role-keymgr"] });
      await organizations.memberships.create({ id: "m-viewer", organizationId: "org-1", identity: viewer, roleIds: ["role-viewer"] });
      await organizations.memberships.create({ id: "m-nobody", organizationId: "org-1", identity: nobody, roleIds: [] });

      await storage.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
      await storage.scopes.register({ key: "invoices:write", description: "Change invoices", group: "Billing", sensitive: true, requiresPermission: "billing.manage", implies: ["invoices:read"] });
      await storage.scopes.register({ key: "reports:read", description: "Read reports", group: "Reports" });

      const service = createIntegrationService({ storage, organizations, keyPrefix: PREFIX, now: () => clock.now, ...extra });
      const authenticator = createOrganizationKeyAuthenticator({
        storage,
        prefixes: [PREFIX],
        now: () => clock.now,
        isOrganizationAllowed: service.isOrganizationAllowed,
        touchIntervalMs: 1000,
      });
      const at = (ms: number) => {
        clock.now = new Date(T0.getTime() + ms);
      };
      return { organizations, storage, service, authenticator, clock, at };
    }

    const asOwner = { organizationId: "org-1", actor: owner };

    describe("the catalog", () => {
      it("registers, replaces and finds scopes and events, paged by keyset", async () => {
        const { storage } = await world();
        const again = await storage.scopes.register({ key: "reports:read", description: "Read all reports", group: "Reports", sensitive: false });
        expect(again).toMatchObject({ key: "reports:read", description: "Read all reports", group: "Reports", sensitive: false, implies: [] });
        expect(await storage.scopes.findByKey("nope:read")).toBeNull();
        expect(await storage.scopes.count()).toBe(3);
        expect(await storage.scopes.count({ group: "Billing" })).toBe(2);
        const first = await storage.scopes.search({ limit: 2 });
        expect(first.map((s) => s.key)).toEqual(["invoices:read", "invoices:write"]);
        expect((await storage.scopes.search({ limit: 2, after: first[1]!.key })).map((s) => s.key)).toEqual(["reports:read"]);
        expect((await storage.scopes.findMany(["reports:read", "nope:read"])).map((s) => s.key)).toEqual(["reports:read"]);

        await storage.events.register({ type: "invoice.paid", description: "An invoice was paid", group: "Billing" });
        await storage.events.register({ type: "invoice.created", description: "An invoice was created" });
        expect((await storage.events.search()).map((e) => e.type)).toEqual(["invoice.created", "invoice.paid"]);
        expect(await storage.events.count({ group: "Billing" })).toBe(1);
        expect(await storage.events.findByType("invoice.paid")).toMatchObject({ type: "invoice.paid", group: "Billing" });
      });

      it("refuses what is malformed, with stable codes", async () => {
        const { storage } = await world();
        await expect(codeOf(storage.scopes.register({ key: "Invoices", description: "x" }))).resolves.toBe("integration_scope_invalid");
        await expect(codeOf(storage.scopes.register({ key: "invoices:read", description: "  " }))).resolves.toBe("integration_invalid");
        await expect(codeOf(storage.scopes.register({ key: "a:b", description: "x", requiresPermission: "Bad" }))).resolves.toBe("integration_invalid");
        await expect(codeOf(storage.events.register({ type: "Invoice Paid", description: "x" }))).resolves.toBe("integration_event_invalid");
        await expect(codeOf(storage.events.register({ type: "invoice.*", description: "x" }))).resolves.toBe("integration_event_invalid");
      });

      it("keeps the implications sound: known targets, no cycle, and it follows what implies what", async () => {
        const { storage } = await world();
        await expect(codeOf(storage.scopes.register({ key: "a:b", description: "x", implies: ["ghost:read"] }))).resolves.toBe("integration_implication_invalid");
        await expect(codeOf(storage.scopes.register({ key: "a:b", description: "x", implies: ["a:b"] }))).resolves.toBe("integration_implication_invalid");
        await expect(codeOf(storage.scopes.register({ key: "invoices:read", description: "x", implies: ["invoices:write"] }))).resolves.toBe("integration_implication_invalid");
        expect(await storage.scopes.implicationGraph()).toEqual(
          new Map([
            ["invoices:read", []],
            ["invoices:write", ["invoices:read"]],
            ["reports:read", []],
          ]),
        );
      });

      it("retires a scope, and removes one only when nothing needs it", async () => {
        const { storage, service } = await world();
        await expect(codeOf(storage.scopes.unregister("invoices:read"))).resolves.toBe("integration_has_dependents");
        await service.createKey({ ...asOwner, name: "Reports", scopes: ["reports:read"] });
        await expect(codeOf(storage.scopes.unregister("reports:read"))).resolves.toBe("integration_in_use");
        expect(await storage.scopes.unregister("nope:read")).toBe(false);

        const retired = await storage.scopes.retire("reports:read");
        expect(retired.deprecatedAt).toBeInstanceOf(Date);
        await expect(codeOf(storage.scopes.retire("nope:read"))).resolves.toBe("integration_scope_unknown");
        await expect(codeOf(service.createKey({ ...asOwner, name: "Again", scopes: ["reports:read"] }))).resolves.toBe("integration_scope_deprecated");
        // Registering it again brings it back.
        expect((await storage.scopes.register({ key: "reports:read", description: "Read reports" })).deprecatedAt).toBeUndefined();

        await storage.scopes.register({ key: "temp:read", description: "temporary" });
        expect(await storage.scopes.unregister("temp:read")).toBe(true);
        expect(await storage.scopes.findByKey("temp:read")).toBeNull();
      });
    });

    describe("creating keys", () => {
      it("returns the key once, in the application's format, and stores only its digest", async () => {
        const { service, storage, authenticator } = await world();
        const { key, token } = await service.createKey({ ...asOwner, name: "  Accounting   export ", scopes: ["reports:read", "invoices:read", "reports:read"], ratePerSecond: 5, rateBurst: 20 });

        expect(token.startsWith(PREFIX)).toBe(true);
        expect(parseOrganizationKey(token, [PREFIX])).toMatchObject({ id: key.id });
        expect(key).toMatchObject({ organizationId: "org-1", name: "Accounting export", scopes: ["invoices:read", "reports:read"], createdBy: owner, ratePerSecond: 5, rateBurst: 20, version: 1 });
        expect(key.hint).toBe(token.split("_").slice(-2)[0]!.slice(-4));
        expect(JSON.stringify(await storage.organizationKeys.findById(key.id))).not.toContain(token);
        expect(await authenticator.authenticate(token)).toMatchObject({ organizationId: "org-1" });
        if (harness.probe) {
          const dump = await harness.probe.dumpIntegrationText();
          expect(dump).not.toContain(token);
          expect(dump).not.toContain(parseOrganizationKey(token, [PREFIX])!.secret);
        }
      });

      it("audits every change in the organization's own log, never with a secret", async () => {
        const { service, organizations } = await world();
        const { key, token } = await service.createKey({ ...asOwner, name: "Export", scopes: ["reports:read"] });
        await service.updateKey({ ...asOwner, keyId: key.id, name: "Export v2" });
        await service.revokeKey({ ...asOwner, keyId: key.id });
        await service.revokeKey({ ...asOwner, keyId: key.id });
        const entries = (await organizations.auditLogs.listByOrganization("org-1", { limit: 50 })).filter((entry) => entry.action.startsWith("organization_key."));
        expect(entries.map((entry) => entry.action).sort()).toEqual(["organization_key.created", "organization_key.revoked", "organization_key.updated"]);
        expect(entries.every((entry) => entry.actor.subject === "owner" && entry.target?.id === key.id)).toBe(true);
        const text = JSON.stringify(entries);
        expect(text).not.toContain(token);
        expect(text).not.toContain(parseOrganizationKey(token, [PREFIX])!.secret);
      });

      it("refuses invalid input and unknown scopes", async () => {
        const { service } = await world({ limits: { maxRate: { perSecond: 10, burst: 50 } } });
        const base = { ...asOwner, name: "x", scopes: ["reports:read"] };
        await expect(codeOf(service.createKey({ ...base, name: "  " }))).resolves.toBe("integration_invalid");
        await expect(codeOf(service.createKey({ ...base, scopes: [] }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.createKey({ ...base, scopes: ["Bad"] }))).resolves.toBe("integration_scope_invalid");
        await expect(codeOf(service.createKey({ ...base, scopes: ["ghost:read"] }))).resolves.toBe("integration_scope_unknown");
        await expect(codeOf(service.createKey({ ...base, expiresAt: new Date(T0.getTime() - 1) }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.createKey({ ...base, expiresAt: new Date(T0.getTime() + 6 * 365 * 24 * 3600 * 1000) }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.createKey({ ...base, ratePerSecond: 5 }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.createKey({ ...base, ratePerSecond: 11, rateBurst: 10 }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.createKey({ ...base, ratePerSecond: 10, rateBurst: 50 }))).resolves.toBe("ok");
      });

      it("caps the active keys of an organization, atomically, and a revoked key frees its place", async () => {
        const { service } = await world({ limits: { maxActiveKeys: 2 } });
        const first = await service.createKey({ ...asOwner, name: "one", scopes: ["reports:read"] });
        await service.createKey({ ...asOwner, name: "two", scopes: ["reports:read"] });
        await expect(codeOf(service.createKey({ ...asOwner, name: "three", scopes: ["reports:read"] }))).resolves.toBe("organization_key_limit");
        // The other organization has its own budget.
        await expect(codeOf(service.createKey({ organizationId: "org-2", actor: stranger, name: "other", scopes: ["reports:read"] }))).resolves.toBe("ok");
        await service.revokeKey({ ...asOwner, keyId: first.key.id });
        await expect(codeOf(service.createKey({ ...asOwner, name: "three", scopes: ["reports:read"] }))).resolves.toBe("ok");

        const racers = await Promise.all(Array.from({ length: 4 }, (_, index) => codeOf(service.createKey({ organizationId: "org-2", actor: stranger, name: `race ${index}`, scopes: ["reports:read"] }))));
        expect(racers.filter((code) => code === "ok")).toHaveLength(1); // org-2 already held one
      });
    });

    describe("who may manage keys", () => {
      it("needs the permission, in this organization, as an active member", async () => {
        const { service } = await world();
        const make = (actor: Identity, organizationId = "org-1") => service.createKey({ organizationId, actor, name: "k", scopes: ["reports:read"] });
        await expect(codeOf(make(keymgr))).resolves.toBe("ok");
        await expect(codeOf(make(viewer))).resolves.toBe("integration_forbidden");
        await expect(codeOf(make(nobody))).resolves.toBe("integration_forbidden");
        await expect(codeOf(make(stranger))).resolves.toBe("integration_forbidden");
        await expect(codeOf(make(keymgr, "org-2"))).resolves.toBe("integration_forbidden");
        await expect(codeOf(make(owner))).resolves.toBe("ok");
      });

      it("lets a reader list and read but not change, and managing implies reading", async () => {
        const { service } = await world();
        const { key } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] });
        expect((await service.listKeys({ organizationId: "org-1", actor: viewer })).map((k) => k.id)).toEqual([key.id]);
        expect((await service.getKey({ organizationId: "org-1", actor: viewer, keyId: key.id }))?.id).toBe(key.id);
        expect((await service.listKeys({ organizationId: "org-1", actor: keymgr })).length).toBe(1);
        await expect(codeOf(service.revokeKey({ organizationId: "org-1", actor: viewer, keyId: key.id }))).resolves.toBe("integration_forbidden");
        await expect(codeOf(service.listKeys({ organizationId: "org-1", actor: nobody }))).resolves.toBe("integration_forbidden");
        expect((await service.listScopes({ organizationId: "org-1", actor: viewer, group: "Billing" })).map((s) => s.key)).toEqual(["invoices:read", "invoices:write"]);
      });

      it("does not let anybody hand out a scope whose permission they do not hold", async () => {
        const { service } = await world();
        const write = { name: "Billing sync", scopes: ["invoices:write"] };
        await expect(codeOf(service.createKey({ organizationId: "org-1", actor: keymgr, ...write }))).resolves.toBe("integration_scope_not_grantable");
        const made = await service.createKey({ ...asOwner, ...write });
        // ...nor widen a key with it, nor copy a key that holds it.
        const small = await service.createKey({ organizationId: "org-1", actor: keymgr, name: "small", scopes: ["invoices:read"] });
        await expect(codeOf(service.updateKey({ organizationId: "org-1", actor: keymgr, keyId: small.key.id, scopes: ["invoices:read", "invoices:write"] }))).resolves.toBe("integration_scope_not_grantable");
        await expect(codeOf(service.rotateKey({ organizationId: "org-1", actor: keymgr, keyId: made.key.id }))).resolves.toBe("integration_scope_not_grantable");
        // Taking power away needs nothing more than managing.
        await expect(codeOf(service.updateKey({ organizationId: "org-1", actor: keymgr, keyId: made.key.id, scopes: ["invoices:read"] }))).resolves.toBe("ok");
      });

      it("answers a key of another organization exactly like one that does not exist", async () => {
        const { service } = await world();
        const other = await service.createKey({ organizationId: "org-2", actor: stranger, name: "theirs", scopes: ["reports:read"] });
        const mine = (keyId: string) => ({ ...asOwner, keyId });
        await expect(codeOf(service.revokeKey(mine(other.key.id)))).resolves.toBe("organization_key_not_found");
        await expect(codeOf(service.updateKey({ ...mine(other.key.id), name: "mine now" }))).resolves.toBe("organization_key_not_found");
        await expect(codeOf(service.rotateKey(mine(other.key.id)))).resolves.toBe("organization_key_not_found");
        await expect(codeOf(service.revokeKey(mine("nope")))).resolves.toBe("organization_key_not_found");
        expect(await service.getKey(mine(other.key.id))).toBeNull();
        expect((await service.listKeys(asOwner)).length).toBe(0);
      });

      it("closes creation, rotation and widening when the organization lacks the function, but keeps reading and revoking", async () => {
        const { service, organizations, authenticator } = await world({ requiredFeature: "api_access" });
        await organizations.features.register({ key: "api_access", name: "API access" });
        await expect(codeOf(service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] }))).resolves.toBe("integration_feature_disabled");
        await organizations.features.enable("org-1", "api_access");
        const { key, token } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] });
        expect(await authenticator.authenticate(token)).not.toBeNull();

        await organizations.features.disable("org-1", "api_access");
        expect(await authenticator.authenticate(token)).toBeNull();
        await expect(codeOf(service.rotateKey({ ...asOwner, keyId: key.id }))).resolves.toBe("integration_feature_disabled");
        await expect(codeOf(service.updateKey({ ...asOwner, keyId: key.id, scopes: ["reports:read", "invoices:read"] }))).resolves.toBe("integration_feature_disabled");
        await expect(codeOf(service.updateKey({ ...asOwner, keyId: key.id, name: "renamed" }))).resolves.toBe("ok");
        expect((await service.listKeys(asOwner)).length).toBe(1);
        await expect(codeOf(service.revokeKey({ ...asOwner, keyId: key.id }))).resolves.toBe("ok");
      });
    });

    describe("authenticating", () => {
      it("answers with the organization of the key and the scopes it implies", async () => {
        const { service, authenticator } = await world();
        const { key, token } = await service.createKey({ ...asOwner, name: "k", scopes: ["invoices:write"] });
        const principal = await authenticator.authenticateHeader(`Bearer ${token}`);
        expect(principal).toMatchObject({ organizationId: "org-1", scopes: ["invoices:read", "invoices:write"] });
        expect(principal?.key.id).toBe(key.id);
        expect(principal?.hasScope("invoices:read")).toBe(true);
        expect(principal?.hasScope("reports:read")).toBe(false);
        expect(JSON.stringify(principal)).not.toContain(token);
      });

      it("is one answer for every reason it cannot", async () => {
        const { service, authenticator, organizations, at } = await world();
        const { key, token } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"], expiresAt: new Date(T0.getTime() + 3600_000) });
                const flip = (text: string) => text.slice(0, -1) + (text.endsWith("A") ? "B" : "A");

        expect(await authenticator.authenticate(undefined)).toBeNull();
        expect(await authenticator.authenticate("")).toBeNull();
        expect(await authenticator.authenticate(flip(token))).toBeNull(); // checksum
        expect(await authenticator.authenticate(token.replace(PREFIX, "uniora_sk_"))).toBeNull(); // a UNIORA key is not an organization key
        expect(await authenticator.authenticateHeader(`Basic ${token}`)).toBeNull();
        expect(await authenticator.authenticateHeader(token)).toBeNull();
        expect(await authenticator.authenticate(`${token} `)).toBeNull();
        // A well-formed key that nobody issued (unknown id):
        expect(await authenticator.authenticate(generateOrganizationKey(PREFIX).token)).toBeNull();
        expect(await authenticator.authenticate(token)).not.toBeNull();

        await organizations.organizations.setStatus("org-1", { status: "suspended", actor: operator });
        expect(await authenticator.authenticate(token)).toBeNull();
        await organizations.organizations.setStatus("org-1", { status: "active", actor: operator });
        expect(await authenticator.authenticate(token)).not.toBeNull();
        await organizations.organizations.setStatus("org-1", { status: "archived", actor: operator });
        expect(await authenticator.authenticate(token)).toBeNull();
        await organizations.organizations.setStatus("org-1", { status: "active", actor: operator });

        at(3600_000 + 1);
        expect(await authenticator.authenticate(token)).toBeNull(); // expired
        at(0);
        expect(await authenticator.authenticate(token)).not.toBeNull();
        await service.revokeKey({ ...asOwner, keyId: key.id });
        expect(await authenticator.authenticate(token)).toBeNull(); // revoked: the very next request
      });

      it("does not let a key written for a prefix that is not configured through", async () => {
        const { service, storage, at } = await world();
        const { token } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] });
        const other = createOrganizationKeyAuthenticator({ storage, prefixes: ["other_"], now: () => new Date(T0.getTime()) });
        expect(await other.authenticate(token)).toBeNull();
        const both = createOrganizationKeyAuthenticator({ storage, prefixes: ["other_", PREFIX], now: () => new Date(T0.getTime()) });
        expect(await both.authenticate(token)).not.toBeNull();
        at(0);
      });

      it("refreshes lastUsedAt without making it part of the answer", async () => {
        const { service, authenticator, storage, at } = await world();
        const { key, token } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] });
        expect((await storage.organizationKeys.findById(key.id))?.lastUsedAt).toBeUndefined();
        at(5000);
        await authenticator.authenticate(token);
        expect((await storage.organizationKeys.findById(key.id))?.lastUsedAt?.getTime()).toBe(T0.getTime() + 5000);
        at(5500); // inside the touch interval: no second write
        await authenticator.authenticate(token);
        expect((await storage.organizationKeys.findById(key.id))?.lastUsedAt?.getTime()).toBe(T0.getTime() + 5000);
      });
    });

    describe("changing and rotating", () => {
      it("edits name, scopes, rate and expiry, and refuses a stale version", async () => {
        const { service } = await world();
        const { key } = await service.createKey({ ...asOwner, name: "k", scopes: ["reports:read"] });
        const renamed = await service.updateKey({ ...asOwner, keyId: key.id, name: "Renamed", ratePerSecond: 3, rateBurst: 9, expectedVersion: 1 });
        expect(renamed).toMatchObject({ name: "Renamed", ratePerSecond: 3, rateBurst: 9, version: 2 });
        await expect(codeOf(service.updateKey({ ...asOwner, keyId: key.id, name: "Late", expectedVersion: 1 }))).resolves.toBe("organization_key_version_conflict");
        const cleared = await service.updateKey({ ...asOwner, keyId: key.id, ratePerSecond: null, rateBurst: null, expiresAt: new Date(T0.getTime() + 86_400_000) });
        expect(cleared.ratePerSecond).toBeUndefined();
        expect(cleared.expiresAt?.getTime()).toBe(T0.getTime() + 86_400_000);
        expect((await service.updateKey({ ...asOwner, keyId: key.id, expiresAt: null })).expiresAt).toBeUndefined();
        await expect(codeOf(service.updateKey({ ...asOwner, keyId: key.id }))).resolves.toBe("organization_key_invalid");
        await service.revokeKey({ ...asOwner, keyId: key.id });
        await expect(codeOf(service.updateKey({ ...asOwner, keyId: key.id, name: "Dead" }))).resolves.toBe("organization_key_invalid");
      });

      it("rotates with no downtime: both keys work during the grace, and only the new one after it", async () => {
        const { service, authenticator, at } = await world({ limits: { maxActiveKeys: 1 } });
        const old = await service.createKey({ ...asOwner, name: "Prod", scopes: ["reports:read"], ratePerSecond: 4, rateBurst: 8 });
        const rotated = await service.rotateKey({ ...asOwner, keyId: old.key.id, graceSeconds: 3600 });

        expect(rotated.key).toMatchObject({ name: "Prod", scopes: ["reports:read"], ratePerSecond: 4, rateBurst: 8, rotatedFromId: old.key.id });
        expect(rotated.key.id).not.toBe(old.key.id);
        expect(rotated.previous.expiresAt?.getTime()).toBe(T0.getTime() + 3600_000);
        expect(await authenticator.authenticate(old.token)).not.toBeNull();
        expect(await authenticator.authenticate(rotated.token)).not.toBeNull();
        at(3600_000 + 1);
        expect(await authenticator.authenticate(old.token)).toBeNull();
        expect(await authenticator.authenticate(rotated.token)).not.toBeNull();
        await expect(codeOf(service.rotateKey({ ...asOwner, keyId: old.key.id }))).resolves.toBe("organization_key_invalid"); // it is no longer active
      });

      it("revokes the old key at once with a grace of zero, and refuses an absurd grace", async () => {
        const { service, authenticator } = await world();
        const old = await service.createKey({ ...asOwner, name: "Prod", scopes: ["reports:read"] });
        await expect(codeOf(service.rotateKey({ ...asOwner, keyId: old.key.id, graceSeconds: 8 * 24 * 3600 }))).resolves.toBe("organization_key_invalid");
        await expect(codeOf(service.rotateKey({ ...asOwner, keyId: old.key.id, graceSeconds: -1 }))).resolves.toBe("organization_key_invalid");
        const rotated = await service.rotateKey({ ...asOwner, keyId: old.key.id, graceSeconds: 0 });
        expect(rotated.previous.revokedAt).toBeInstanceOf(Date);
        expect(await authenticator.authenticate(old.token)).toBeNull();
        expect(await authenticator.authenticate(rotated.token)).not.toBeNull();
      });
    });

    describe("listing", () => {
      it("pages newest first by keyset and filters by state", async () => {
        const { service, at } = await world({ limits: { maxActiveKeys: 20 } });
        const made: string[] = [];
        for (let index = 0; index < 5; index++) {
          at(index * 1000);
          made.push((await service.createKey({ ...asOwner, name: `key ${index}`, scopes: ["reports:read"] })).key.id);
        }
        at(10_000);
        await service.revokeKey({ ...asOwner, keyId: made[0]! });

        const page1 = await service.listKeys({ ...asOwner, limit: 2 });
        expect(page1.map((key) => key.name)).toEqual(["key 4", "key 3"]);
        const page2 = await service.listKeys({ ...asOwner, limit: 2, after: organizationKeyCursor(page1[1]!) });
        expect(page2.map((key) => key.name)).toEqual(["key 2", "key 1"]);
        const page3 = await service.listKeys({ ...asOwner, limit: 2, after: organizationKeyCursor(page2[1]!) });
        expect(page3.map((key) => key.name)).toEqual(["key 0"]);
        expect((await service.listKeys({ ...asOwner, state: "active" })).length).toBe(4);
        expect((await service.listKeys({ ...asOwner, state: "inactive" })).map((key) => key.name)).toEqual(["key 0"]);
      });
    });
  });
}
