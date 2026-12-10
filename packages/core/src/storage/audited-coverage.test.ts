import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, createAuditedStorage, isStandardAuditAction } from "../index.js";
import { createMemoryStorage } from "./memory.js";
import { createTrustedTeamStorage } from "../team/trusted.js";
import { createTrustedPolicyStorage } from "../policy/trusted.js";

const actor = { provider: "p", subject: "operator" };

/** Methods that only read (or are deliberately not audited). Anything else a repository exposes must be audited. */
const READ_ONLY = /^(find|list|search|count|is[A-Z]|enabledKeys$|summarizeUsage$|granting|granted|get|resolve|verify|impliedBy$|expand$|activePermissions$|ancestors$|descendants$|revisions$|activeSet$|setRevision$|activeTeamIds$|pathIds$)/;
/** Deliberately not audited: a heartbeat, not a change. */
const NOT_AUDITED = new Set(["memberships.recordActivity", "entitlements.consume", "entitlements.release"]);
/** Audited by their own service/repository rather than by the wrapper (they already record themselves). */
const SELF_AUDITING = new Set(["auditLogs", "invitations", "identityLinks"]);

describe("createAuditedStorage: every mutation is audited, with standard names", () => {
  it("wraps every mutating method of every repository (a new mutator can't slip through unaudited)", () => {
    const raw = createMemoryStorage();
    const audited = createAuditedStorage(raw, { actor });
    const unwrapped: string[] = [];
    for (const repository of ["organizations", "memberships", "roles", "permissions", "features", "entitlements", "supportGrants", "teams", "teamMemberships", "policies"] as const) {
      for (const method of Object.keys(raw[repository])) {
        const name = `${repository}.${method}`;
        if (READ_ONLY.test(method) || NOT_AUDITED.has(name)) continue;
        if ((audited[repository] as Record<string, unknown>)[method] === (raw[repository] as Record<string, unknown>)[method]) unwrapped.push(name);
      }
    }
    expect(unwrapped).toEqual([]);
    expect([...SELF_AUDITING]).toEqual(["auditLogs", "invitations", "identityLinks"]);
  });

  it("only records action names from the standard catalog, each with the actor", async () => {
    const raw = createMemoryStorage();
    const auditedStorage = createAuditedStorage(raw, { actor });
    const audited = createTrustedPolicyStorage(createTrustedTeamStorage(auditedStorage, { actor, reason: "audit coverage test" }), { actor, reason: "audit coverage test" });
    await audited.organizations.create({ id: "org", name: "Acme" });
    await audited.organizations.rename("org", "Acme 2");
    await audited.organizations.update("org", { name: "Acme 3", slug: "acme-3" });
    await audited.organizations.setStatus("org", { status: "suspended", actor, reason: "unpaid" });
    await audited.organizations.setStatus("org", { status: "active", actor });
    await audited.permissions.register({ key: "reports.read" });
    const soon = new Date(Date.now() + 3600 * 1000);
    await audited.supportGrants.create({ id: "g1", organizationId: "org", operator: { provider: "p", subject: "ops" }, grantedBy: actor, reason: "ticket 1", permissions: ["reports.read"], expiresAt: soon });
    await audited.supportGrants.revoke("g1", { by: actor });
    await audited.supportGrants.revoke("g1", { by: actor });
    const barcelona = await audited.teams.create({ id: "t1", organizationId: "org", name: "Barcelona", externalId: "branch_348" });
    await audited.teams.update("org", barcelona.id, { name: "Barcelona 2", metadata: { type: "branch" } });
    await audited.teams.archive("org", barcelona.id, { actor, reason: "closed" });
    await audited.teams.restore("org", barcelona.id, { actor });
    await audited.teams.archive("org", barcelona.id, { actor });
    await audited.teams.delete("org", barcelona.id);
    await audited.entitlements.define({ key: "seats", period: "lifetime", defaultLimit: 3 });
    await audited.entitlements.setLimit("org", "seats", 10);
    await audited.entitlements.clearLimit("org", "seats");
    await audited.entitlements.define({ key: "gone" });
    await audited.entitlements.undefine("gone");
    await audited.features.register({ key: "agenda", name: "Agenda" });
    await audited.features.register({ key: "agenda_chat", name: "Chat", parentKey: "agenda" });
    await audited.features.enable("org", "agenda");
    await audited.features.disable("org", "agenda");
    await audited.features.setMany("org", { agenda: true });
    await audited.features.disableEverywhere("agenda");
    const stopped = await auditedStorage.features.findByKey("agenda");
    await auditedStorage.features.setDefault("agenda", true, { expectedVersion: stopped!.version });
    const owner = await audited.roles.createOwnerRole({ id: "owner", organizationId: "org" });
    const staff = await audited.roles.create({ id: "staff", organizationId: "org", name: "Staff" });
    await audited.roles.grantPermission(staff.id, "reports.read");
    await audited.roles.revokePermission(staff.id, "reports.read");
    await audited.roles.rename(staff.id, "Staff 2");
    await audited.roles.update(staff.id, { description: "Front desk" });
    await audited.roles.setPermissions(staff.id, ["reports.read"]);
    const copy = await audited.roles.clone(staff.id, { id: "copy", name: "Staff copy" });
    await audited.roles.delete(copy.id, { members: "reject" });
    const a = await audited.memberships.create({ id: "m-a", organizationId: "org", identity: { provider: "p", subject: "a" } });
    const b = await audited.memberships.create({ id: "m-b", organizationId: "org", identity: { provider: "p", subject: "b" } });
    const madrid = await audited.teams.create({ id: "t2", organizationId: "org", name: "Madrid" });
    const invited = await audited.teamMemberships.add({ id: "tm-a", organizationId: "org", teamId: madrid.id, membershipId: a.id, status: "pending" });
    await audited.teamMemberships.accept("org", invited.id, { actor: { provider: "p", subject: "a" } });
    await audited.teamMemberships.setStatus("org", invited.id, "suspended", { actor });
    await audited.teamMemberships.setStatus("org", invited.id, "active", { actor });
    await audited.teamMemberships.setResponsibility("org", invited.id, "manager");
    await audited.teamMemberships.setResponsibility("org", invited.id, "owner");
    await audited.teamMemberships.assignRole("org", invited.id, staff.id);
    await audited.teamMemberships.unassignRole("org", invited.id, staff.id);
    await audited.teamMemberships.setStatus("org", invited.id, "removed", { actor });
    await audited.teamMemberships.add({ id: "tm-a2", organizationId: "org", teamId: madrid.id, membershipId: a.id });
    await audited.teamMemberships.add({ id: "tm-b", organizationId: "org", teamId: madrid.id, membershipId: b.id });
    await audited.memberships.assignOwnerRole(a.id, owner.id);
    await audited.memberships.assignOwnerRole(b.id, owner.id);
    await audited.memberships.assignRole(a.id, staff.id);
    await audited.memberships.unassignRole(a.id, staff.id);
    await audited.memberships.block(b.id, { actor });
    await audited.memberships.unblock(b.id, { actor });
    await audited.memberships.suspend(b.id, { actor, until: new Date(Date.now() + 60_000) });
    await audited.memberships.unblock(b.id, { actor });
    await audited.memberships.unassignOwnerRole(b.id, owner.id);
    await audited.memberships.delete(b.id);
    await audited.roles.delete(staff.id);
    await audited.features.unregister("agenda_chat");
    await audited.features.unregister("agenda");
    await audited.permissions.unregister("reports.read");
    const rule = { kind: "access", effect: "deny", actions: ["reports.read"], condition: { not: { exists: "subject.teamIds" } } };
    await audited.policies.create({ id: "p1", organizationId: "org", key: "needs-team", name: "Needs a team", definition: rule, createdBy: actor });
    await audited.policies.update("org", "p1", { actor, name: "Needs a team (renamed)" });
    await audited.policies.update("org", "p1", { actor, definition: { ...rule, denyReason: "no_team" }, note: "explain it" });
    await audited.policies.activate("org", "p1", { actor });
    await audited.policies.disable("org", "p1", { actor, reason: "testing" });
    await audited.policies.activate("org", "p1", { actor });
    await audited.policies.retire("org", "p1", { actor, reason: "obsolete" });
    await audited.policies.create({ id: "p2", organizationId: "org", key: "scratch", name: "Scratch", definition: rule, createdBy: actor });
    await audited.policies.delete("org", "p2");

    const entries = await raw.auditLogs.search();
    expect(entries.length).toBeGreaterThanOrEqual(20);
    for (const entry of entries) {
      expect(isStandardAuditAction(entry.action), entry.action).toBe(true);
      expect(entry.actor).toEqual(actor);
    }
    // Every standard action the wrapper can emit was exercised at least once, none is orphaned from the catalog.
    const emitted = new Set(entries.map((entry) => entry.action));
    for (const action of AUDIT_ACTIONS) {
      if (action.startsWith("platform.") || action.startsWith("api_") || action.startsWith("access.") || action.startsWith("invitation.") || action.startsWith("identity_link.") || action === "membership.left" || action.startsWith("policy.decision_") || action === "audit_log.pruned" || action === "organization.ownership_transferred" || action === "organization.deletion_started" || action === "organization.deleted") continue; // the last two are written by deleteOrganization, not by the wrapper
      expect(emitted.has(action), `${action} is in the catalog but never emitted`).toBe(true);
    }
  });
});

describe("AuditLogRepository.search (memory)", () => {
  it("filters by action, prefix, actor, target and time like the SQL backends", async () => {
    const storage = createMemoryStorage();
    await storage.organizations.create({ id: "org", name: "Acme" });
    const other = { provider: "p", subject: "other" };
    await storage.auditLogs.record({ id: "1", organizationId: "org", actor, action: "membership.blocked", target: { type: "membership", id: "m" } });
    await storage.auditLogs.record({ id: "2", organizationId: "org", actor: other, action: "feature.disabled", target: { type: "feature", id: "f" } });
    expect((await storage.auditLogs.search({ actionPrefix: "membership." })).map((e) => e.id)).toEqual(["1"]);
    expect((await storage.auditLogs.search({ actor: other })).map((e) => e.id)).toEqual(["2"]);
    expect((await storage.auditLogs.search({ target: { type: "feature" } })).map((e) => e.id)).toEqual(["2"]);
    expect(await storage.auditLogs.search({ until: new Date(0) })).toEqual([]);
    await expect(storage.auditLogs.record({ id: "3", actor: { provider: "", subject: "" }, action: "x.y" })).rejects.toMatchObject({ code: "audit_actor_required" });
  });
});
