import { describe, expect, it } from "vitest";
import {
  OrganizationError,
  createAuditedStorage,
  createInvitationService,
  createOrganizationWithOwner,
  createTrustedTeamStorage,
  deleteOrganization,
  resumeOrganizationDeletion,
} from "@uniora/core";
import type { DeleteOrganizationInput, Identity, UnioraStorage } from "@uniora/core";

const root: Identity = { provider: "auth", subject: "root" };
const ops: Identity = { provider: "auth", subject: "ops" };

/** Raw access for the few assertions that must look underneath the repositories. Optional: the in-memory storage has no SQL. */
export interface DeletionProbe {
  /** A plain `DELETE` of the organization row, as any SQL client could issue it. `"rejected"` if the database refuses. */
  attemptRawOrganizationDelete(organizationId: string): Promise<"rejected" | "applied">;
  /** A plain `UPDATE` that moves the organization back to `active`. `"rejected"` if the database refuses. */
  attemptRawReactivate(organizationId: string): Promise<"rejected" | "applied">;
  /** A plain `INSERT` of an audit entry that names an organization that does not exist. `"rejected"` if refused. */
  attemptAuditForUnknownOrganization(): Promise<"rejected" | "applied">;
  /** A plain `DELETE` of an audit entry with no erasure record behind it. `"rejected"` if refused. */
  attemptAuditDelete(id: string): Promise<"rejected" | "applied">;
  /** A plain `UPDATE` of a tombstone. `"rejected"` if refused. */
  attemptTombstoneUpdate(organizationId: string): Promise<"rejected" | "applied">;
  /** Removes an audit entry the way a privileged attacker would (protections off, then on), leaving an erasure record no deletion vouches for. */
  tamperEraseAuditEntry(id: string): Promise<void>;
  /** How many rows of the organization's own tables still name it. */
  countOrganizationRows(organizationId: string): Promise<number>;
}

export interface DeletionHarness {
  storage(): UnioraStorage;
  readonly deletionProbe?: DeletionProbe;
}

const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "ok",
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

interface Seeded {
  id: string;
  slug: string;
}

/** A small business: an Owner, a few members, roles, a feature, a limit, a team, an invitation and a support grant, all with audit entries and outbox events. */
async function seedBusiness(storage: UnioraStorage, id: string, members = 3): Promise<Seeded> {
  const slug = `acme-${id}`;
  if (!(await storage.permissions.findByKey("reports.read"))) await storage.permissions.register({ key: "reports.read" });
  if ((await storage.features.search({ query: "agenda" })).every((definition) => definition.key !== "agenda")) await storage.features.register({ key: "agenda", name: "Agenda" });
  if ((await storage.entitlements.listDefinitions()).every((definition) => definition.key !== "seats")) {
    await storage.entitlements.define({ key: "seats", period: "lifetime", defaultLimit: 5 });
  }
  await createOrganizationWithOwner(storage, {
    organizationId: id,
    organizationName: `Acme ${id}`,
    organizationSlug: slug,
    ownerRoleId: `${id}-owner`,
    membershipId: `${id}-m0`,
    ownerIdentity: { provider: "auth", subject: `${id}-owner` },
  });
  const audited = createAuditedStorage(storage, { actor: root, outbox: true });
  const trusted = createTrustedTeamStorage(audited, { actor: root, reason: "seeding the deletion suite" });
  const viewer = await audited.roles.create({ id: `${id}-viewer`, organizationId: id, name: "Viewer", permissionKeys: ["reports.read"] });
  const created = [];
  for (let index = 1; index <= members; index++) {
    created.push(await audited.memberships.create({ id: `${id}-m${index}`, organizationId: id, identity: { provider: "auth", subject: `${id}-u${index}` }, roleIds: [viewer.id] }));
  }
  await audited.features.enable(id, "agenda");
  await audited.entitlements.setLimit(id, "seats", 9);
  const team = await trusted.teams.create({ id: `${id}-team`, organizationId: id, name: "Madrid" });
  if (created[0]) await trusted.teamMemberships.add({ id: `${id}-tm`, organizationId: id, teamId: team.id, membershipId: created[0].id });
  await audited.supportGrants.create({
    id: `${id}-grant`,
    organizationId: id,
    operator: ops,
    grantedBy: root,
    reason: "ticket 1",
    permissions: ["reports.read"],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const invitations = createInvitationService({ storage, acceptUrl: (token) => `https://app.test/invite/${token}` });
  await invitations.invite({ organizationId: id, email: `new@${id}.example.com`, roleIds: [viewer.id], invitedBy: { provider: "auth", subject: `${id}-owner` } });
  return { id, slug };
}

const input = (seeded: Seeded, overrides: Partial<DeleteOrganizationInput> = {}): DeleteOrganizationInput => ({
  organizationId: seeded.id,
  confirmSlug: seeded.slug,
  actor: ops,
  reason: "  trial ended without a licence  ",
  audit: "retain",
  ...overrides,
});

/** Deleting an organization for good: the same rules, batches and tombstone on every adapter. */
export function defineOrganizationDeletionConformance(harness: DeletionHarness): void {
  describe("deleting an organization", () => {
    it("removes the organization and everything that hangs from it, and leaves a tombstone without name or slug", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 4);
      const kept = await seedBusiness(storage, "org-b", 2);

      const result = await deleteOrganization(storage, input(doomed, { audit: "retain" }), { batchSize: 2 });

      expect(result.state).toBe("deleted");
      if (result.state !== "deleted") return;
      expect(result.deletion).toMatchObject({ id: "org-a", deletedBy: ops, reason: "trial ended without a licence", audit: "retain" });
      expect(result.deletion.removed).toMatchObject({ members: 5, invitations: 1, teams: 1, supportGrants: 1, auditEntries: 0, outboxEvents: 0 });
      expect(JSON.stringify(result.deletion)).not.toContain("Acme");
      expect(JSON.stringify(result.deletion)).not.toContain(doomed.slug);

      expect(await storage.organizations.findById("org-a")).toBeNull();
      expect(await storage.memberships.findById("org-a-m1")).toBeNull();
      expect((await storage.roles.findByIds(["org-a-viewer"])).length).toBe(0);
      expect(await storage.teams.findById("org-a", "org-a-team")).toBeNull();
      expect(await storage.supportGrants.findById("org-a-grant")).toBeNull();
      expect(await storage.invitations.search("org-a")).toEqual([]);
      expect(await storage.organizationDeletions.findInProgress("org-a")).toBeNull();
      expect(await storage.organizationDeletions.findDeleted("org-a")).toMatchObject({ id: "org-a" });
      if (harness.deletionProbe) expect(await harness.deletionProbe.countOrganizationRows("org-a")).toBe(0);

      // The other business is untouched.
      expect(await storage.organizations.findById("org-b")).toMatchObject({ slug: kept.slug, status: "active" });
      expect((await storage.memberships.search({ organizationId: "org-b" })).length).toBe(3);
      expect((await storage.roles.findByIds(["org-b-viewer"])).length).toBe(1);
    });

    it("frees the slug, never reuses the id, and refuses to create over a tombstone", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 1);
      await deleteOrganization(storage, input(doomed));
      await expect(storage.organizations.create({ id: "org-a", name: "Again" })).rejects.toMatchObject({ code: "organization_id_retired" });
      const reborn = await storage.organizations.create({ id: "org-new", name: "Acme", slug: doomed.slug });
      expect(reborn.slug).toBe(doomed.slug);
    });

    it("retain keeps the trail exactly as it was, adds the entries about the deletion and the chain still verifies", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 2);
      const before = await storage.auditLogs.listByOrganization("org-a");
      const { head } = await storage.auditLogs.verifyIntegrity();
      expect(before.length).toBeGreaterThan(5);

      await deleteOrganization(storage, input(doomed, { audit: "retain" }));

      const after = await storage.auditLogs.listByOrganization("org-a");
      const ids = new Set(after.map((entry) => entry.id));
      for (const entry of before) expect(ids.has(entry.id), entry.action).toBe(true);
      const actions = after.map((entry) => entry.action);
      expect(actions).toContain("organization.deletion_started");
      expect(actions).toContain("organization.deleted");
      expect(actions).toContain("organization.status_changed");
      const report = await storage.auditLogs.verifyIntegrity({ anchor: head! });
      expect(report).toMatchObject({ ok: true, anchor: "valid" });
      expect(report.erased).toBeUndefined();
    });

    it("erase removes the whole trail of the organization, keeps the chain verifiable and the anchors valid", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 3);
      // An anchor taken while the organization's own entries were the newest: its position will be erased.
      const early = await storage.auditLogs.verifyIntegrity();
      expect(early.ok).toBe(true);
      const anchor = early.head!;
      const anchored = await storage.auditLogs.listByOrganization("org-a");
      expect(anchored.length).toBeGreaterThan(5);
      await seedBusiness(storage, "org-b", 1);
      const keptEntries = await storage.auditLogs.listByOrganization("org-b");

      const result = await deleteOrganization(storage, input(doomed, { audit: "erase" }), { batchSize: 3 });

      expect(result.state).toBe("deleted");
      if (result.state !== "deleted") return;
      expect(result.deletion.audit).toBe("erase");
      expect(result.deletion.removed.auditEntries).toBeGreaterThanOrEqual(anchored.length);
      expect(await storage.auditLogs.listByOrganization("org-a")).toEqual([]);
      expect(await storage.auditLogs.search({ organizationId: "org-a" })).toEqual([]);
      // Nothing left that names the organization: not its members, not its slug.
      const everything = await storage.auditLogs.search({});
      for (const entry of everything) {
        expect(JSON.stringify(entry), entry.action).not.toContain("org-a-m");
        expect(JSON.stringify(entry), entry.action).not.toContain(doomed.slug);
      }
      // The proof of the deletion is a global entry; the other business keeps its trail.
      const proof = everything.filter((entry) => entry.action === "organization.deleted");
      expect(proof).toHaveLength(1);
      expect(proof[0]).toMatchObject({ actor: ops, target: { type: "organization", id: "org-a" } });
      expect(proof[0]!.organizationId).toBeUndefined();
      const keptAfter = await storage.auditLogs.listByOrganization("org-b");
      expect(keptAfter.map((entry) => entry.id)).toEqual(keptEntries.map((entry) => entry.id));

      // The anchor of an entry that no longer exists still checks out: the chain kept its hash.
      const report = await storage.auditLogs.verifyIntegrity({ anchor });
      expect(report).toMatchObject({ ok: true, anchor: "valid" });
      expect(report.erased).toEqual({ entries: result.deletion.removed.auditEntries, unaccounted: 0 });
      const remaining = new Set(everything.map((entry) => entry.id));
      for (const entry of anchored) expect(remaining.has(entry.id), entry.action).toBe(false);
    });

    it("erase also drops the outbox events of the organization, except the one that announces its deletion", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 2);
      const other = await seedBusiness(storage, "org-b", 1);
      const before = await storage.outbox.count({ organizationId: "org-a" });
      expect(before).toBeGreaterThan(3);
      const otherCount = await storage.outbox.count({ organizationId: other.id });

      const result = await deleteOrganization(storage, input(doomed, { audit: "erase" }));
      expect(result.state).toBe("deleted");
      const remaining = await storage.outbox.search({ organizationId: "org-a", limit: 100 });
      expect(remaining.map((event) => event.type)).toEqual(["organization.deleted"]);
      expect(JSON.stringify(remaining[0]!.payload)).not.toContain("org-a-m");
      expect(await storage.outbox.count({ organizationId: other.id })).toBe(otherCount);
    });

    it("retain leaves the outbox alone and announces the deletion", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 1);
      const before = await storage.outbox.count({ organizationId: "org-a" });
      await deleteOrganization(storage, input(doomed, { audit: "retain" }));
      const events = await storage.outbox.search({ organizationId: "org-a", limit: 200 });
      expect(events.length).toBe(before + 1);
      expect(events.at(-1)).toMatchObject({ type: "organization.deleted", organizationId: "org-a" });
    });

    it("archives the organization first and refuses any way back once the deletion started", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 6);
      // A deadline of 0 ms stops after the first batch: the organization is half emptied.
      const half = await deleteOrganization(storage, input(doomed), { batchSize: 1, budgetMs: 0 });
      expect(half.state).toBe("deleting");
      const archived = await storage.organizations.findById("org-a");
      expect(archived?.status).toBe("archived");
      expect(archived?.statusChange?.reason).toContain("Being deleted");
      expect(await codeOf(storage.organizations.setStatus("org-a", { status: "active", actor: ops }))).toBe("organization_deleting");
      expect(await codeOf(storage.organizations.setStatus("org-a", { status: "suspended", actor: ops }))).toBe("organization_deleting");
      // Saying it again is not a change.
      expect((await storage.organizations.setStatus("org-a", { status: "archived", actor: ops }))?.status).toBe("archived");
      if (harness.deletionProbe) expect(await harness.deletionProbe.attemptRawReactivate("org-a")).toBe("rejected");
      expect((await storage.organizationDeletions.searchInProgress()).map((job) => job.organizationId)).toEqual(["org-a"]);
    });

    it("resumes where it stopped, with the same input or without one, and counts every row once", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 20);
      const progress: number[] = [];
      let state = (await deleteOrganization(storage, input(doomed, { audit: "erase" }), { batchSize: 3, budgetMs: 0, onProgress: ({ removed }) => progress.push(removed) })).state;
      expect(state).toBe("deleting");
      const started = await storage.organizationDeletions.findInProgress("org-a");
      expect(started?.removed.members).toBe(3);
      // Anyone can pick it up again: the janitor path needs no confirmation and runs as the person who started it.
      const resumed = await resumeOrganizationDeletion(storage, "org-a", { batchSize: 7 });
      expect(resumed?.state).toBe("deleted");
      if (resumed?.state !== "deleted") return;
      expect(resumed.deletion.deletedBy).toEqual(ops);
      expect(resumed.deletion.removed.members).toBe(21);
      state = (await deleteOrganization(storage, input(doomed, { audit: "erase" }))).state;
      expect(state).toBe("deleted");
      expect(await resumeOrganizationDeletion(storage, "never-existed")).toBeNull();
    });

    it("is idempotent once finished: asking again answers with the same tombstone", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 1);
      const first = await deleteOrganization(storage, input(doomed));
      const again = await deleteOrganization(storage, input(doomed));
      expect(again).toEqual(first);
      expect((await storage.organizationDeletions.searchDeleted()).map((row) => row.id)).toEqual(["org-a"]);
    });

    it("asks for the slug back, a reason and an audit choice, and checks the version when one is given", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 1);
      expect(await codeOf(deleteOrganization(storage, input(doomed, { confirmSlug: "nope" })))).toBe("organization_confirmation_mismatch");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { confirmSlug: undefined as never })))).toBe("organization_confirmation_mismatch");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { reason: "   " })))).toBe("organization_deletion_invalid");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { reason: "x".repeat(501) })))).toBe("organization_deletion_invalid");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { audit: undefined as never })))).toBe("organization_deletion_invalid");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { audit: "keep" as never })))).toBe("organization_deletion_invalid");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { actor: { provider: "", subject: "" } })))).toBe("audit_actor_required");
      expect(await codeOf(deleteOrganization(storage, input(doomed, { expectedVersion: 99 })))).toBe("organization_version_conflict");
      expect(await codeOf(deleteOrganization(storage, input({ id: "ghost", slug: "ghost" })))).toBe("organization_not_found");
      // Nothing happened to it.
      expect(await storage.organizations.findById("org-a")).toMatchObject({ status: "active", version: 1 });
      expect(await storage.organizationDeletions.findInProgress("org-a")).toBeNull();
    });

    it("cannot switch the audit choice half way", async () => {
      const storage = harness.storage();
      const doomed = await seedBusiness(storage, "org-a", 4);
      await deleteOrganization(storage, input(doomed, { audit: "retain" }), { batchSize: 1, budgetMs: 0 });
      expect(await codeOf(deleteOrganization(storage, input(doomed, { audit: "erase" })))).toBe("organization_deletion_conflict");
      expect((await deleteOrganization(storage, input(doomed, { audit: "retain" }))).state).toBe("deleted");
    });

    it("the repository only starts a deletion on an archived organization that exists", async () => {
      const storage = harness.storage();
      await seedBusiness(storage, "org-a", 1);
      const begin = (organizationId: string) => storage.organizationDeletions.begin({ organizationId, actor: ops, reason: "r", audit: "retain" });
      expect(await codeOf(begin("org-a"))).toBe("organization_not_archived");
      expect(await codeOf(begin("ghost"))).toBe("organization_not_found");
      expect(await codeOf(storage.organizationDeletions.purge("org-a", { limit: 10 }))).toBe("organization_not_deleting");
      expect(await codeOf(storage.organizationDeletions.complete("org-a"))).toBe("organization_not_deleting");
      await storage.organizations.setStatus("org-a", { status: "archived", actor: ops });
      const first = await begin("org-a");
      expect(first.created).toBe(true);
      expect((await begin("org-a")).created).toBe(false);
      expect(await codeOf(storage.organizationDeletions.begin({ organizationId: "org-a", actor: ops, reason: "r", audit: "erase" }))).toBe("organization_deletion_conflict");
    });

    it("pages deleted organizations newest first, with a keyset cursor", async () => {
      const storage = harness.storage();
      for (const id of ["org-a", "org-b", "org-c"]) {
        const seeded = await seedBusiness(storage, id, 0);
        await deleteOrganization(storage, input(seeded));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const first = await storage.organizationDeletions.searchDeleted({ limit: 2 });
      expect(first.map((row) => row.id)).toEqual(["org-c", "org-b"]);
      const last = first.at(-1)!;
      const second = await storage.organizationDeletions.searchDeleted({ limit: 2, after: { at: last.deletedAt, id: last.id } });
      expect(second.map((row) => row.id)).toEqual(["org-a"]);
    });

    it("deletes an organization that has nothing but its row", async () => {
      const storage = harness.storage();
      await storage.organizations.create({ id: "bare", name: "Bare", slug: "bare" });
      const result = await deleteOrganization(storage, { organizationId: "bare", confirmSlug: "bare", actor: ops, reason: "test", audit: "erase" });
      expect(result.state).toBe("deleted");
      expect(await storage.organizations.findById("bare")).toBeNull();
    });

    const probe = harness.deletionProbe;
    describe.skipIf(!probe)("what the database itself refuses", () => {
      it("will not delete an organization row that is not being deleted, nor change a tombstone", async () => {
        const storage = harness.storage();
        const doomed = await seedBusiness(storage, "org-a", 1);
        expect(await probe!.attemptRawOrganizationDelete("org-a")).toBe("rejected");
        await deleteOrganization(storage, input(doomed));
        expect(await probe!.attemptTombstoneUpdate("org-a")).toBe("rejected");
        expect(await storage.organizationDeletions.findDeleted("org-a")).toMatchObject({ reason: "trial ended without a licence" });
      });

      it("still rejects an audit entry for an organization that does not exist, now that nothing but a trigger checks it", async () => {
        expect(await probe!.attemptAuditForUnknownOrganization()).toBe("rejected");
        const storage = harness.storage();
        const doomed = await seedBusiness(storage, "org-a", 1);
        await deleteOrganization(storage, input(doomed, { audit: "retain" }));
        // The organization is gone: nobody can add to its trail any more, even though its old entries stay.
        await expect(storage.auditLogs.record({ id: "late", organizationId: "org-a", actor: ops, action: "membership.created" })).rejects.toBeDefined();
      });

      it("still refuses to delete or edit an audit entry by hand", async () => {
        const storage = harness.storage();
        const doomed = await seedBusiness(storage, "org-a", 1);
        const [entry] = await storage.auditLogs.listByOrganization("org-a", { limit: 1 });
        expect(await probe!.attemptAuditDelete(entry!.id)).toBe("rejected");
        await deleteOrganization(storage, input(doomed, { audit: "erase" }));
        const other = await seedBusiness(storage, "org-b", 1);
        const [kept] = await storage.auditLogs.listByOrganization(other.id, { limit: 1 });
        expect(await probe!.attemptAuditDelete(kept!.id)).toBe("rejected");
      });

      it("notices entries erased outside a deletion: the chain still links, but the erasure is unaccounted for and the report fails", async () => {
        const storage = harness.storage();
        await seedBusiness(storage, "org-a", 2);
        const [, middle] = await storage.auditLogs.listByOrganization("org-a", { limit: 5 });
        expect((await storage.auditLogs.verifyIntegrity()).ok).toBe(true);
        await probe!.tamperEraseAuditEntry(middle!.id);
        const report = await storage.auditLogs.verifyIntegrity();
        expect(report.ok).toBe(false);
        expect(report.erased).toEqual({ entries: 1, unaccounted: 1 });
        expect(report.broken).toBeUndefined();
      });
    });
  });

  it("OrganizationError keeps its stable codes", () => {
    expect(new OrganizationError("x", "organization_deleting").code).toBe("organization_deleting");
  });
}
