import { describe, expect, it } from "vitest";
import { SeatError, createInvitationService, createOrganizationWithOwner, createSeatService } from "@uniora/core";
import type { StorageHarness } from "./harness.js";

const owner = { provider: "supabase", subject: "owner" };
const HOUR = 60 * 60 * 1000;

/**
 * Seats: how many people an organization may hold, counted as members plus invitations that can still be accepted, read in
 * the same transaction as the write and under the organization's seat lock. The same rule on every adapter, concurrency included.
 */
export function defineSeatConformance(harness: StorageHarness): void {
  describe("seats", () => {
    async function seed(limit: number | null = 4) {
      const storage = harness.storage();
      await createOrganizationWithOwner(storage, {
        organizationId: "org-1",
        organizationName: "Acme",
        ownerRoleId: "role-owner",
        membershipId: "m-owner",
        ownerIdentity: owner,
      });
      await storage.roles.create({ id: "role-editor", organizationId: "org-1", name: "Editor" });
      await storage.entitlements.define({ key: "seats", name: "Seats", defaultLimit: limit });
      return storage;
    }

    /** A clock the test moves, so an invitation can expire without waiting. */
    function clock(start = new Date("2026-06-01T10:00:00Z")) {
      let current = start;
      return { now: () => current, advance: (ms: number) => void (current = new Date(current.getTime() + ms)) };
    }

    function inviteService(storage: ReturnType<StorageHarness["storage"]>, now?: () => Date) {
      return createInvitationService({
        storage,
        acceptUrl: (token) => `https://app.test/invite/${token}`,
        seats: { entitlement: "seats" },
        ...(now ? { now } : {}),
      });
    }

    const invite = (service: ReturnType<typeof inviteService>, email: string, extra: { ttlMs?: number } = {}) =>
      service.invite({ organizationId: "org-1", email, roleIds: ["role-editor"], invitedBy: owner, ...extra });

    it("filters invitations that can still be accepted (usableAt) in search and count, with paging", async () => {
      const storage = await seed();
      const at = new Date("2026-06-01T10:00:00Z");
      const make = (n: number, expiresAt: Date) => ({
        id: `inv-${n}`,
        organizationId: "org-1",
        email: `u${n}@example.com`,
        roleIds: ["role-editor"],
        tokenHash: `hash-${n}`,
        invitedBy: owner,
        createdAt: new Date(Date.UTC(2026, 4, n)),
        expiresAt,
      });
      await storage.invitations.create(make(1, new Date(at.getTime() + HOUR)));
      await storage.invitations.create(make(2, new Date(at.getTime() - 1))); // pending, but past its expiry
      await storage.invitations.create(make(3, new Date(at.getTime() + 2 * HOUR)));
      await storage.invitations.create(make(4, new Date(at.getTime() + HOUR)));
      await storage.invitations.revoke("inv-4", at);
      await storage.invitations.create(make(5, new Date(at.getTime()))); // expires exactly now: not usable

      expect(await storage.invitations.count("org-1")).toBe(5);
      expect(await storage.invitations.count("org-1", { usableAt: at })).toBe(2);
      expect((await storage.invitations.search("org-1", { usableAt: at })).map((i) => i.id)).toEqual(["inv-3", "inv-1"]);
      expect((await storage.invitations.search("org-1", { usableAt: at, limit: 1, after: "inv-3" })).map((i) => i.id)).toEqual(["inv-1"]);
      expect(await storage.invitations.count("org-1", { usableAt: at, limit: 1 })).toBe(1);
      expect(await storage.invitations.count("org-1", { usableAt: at, status: "pending" })).toBe(2);
      expect(await storage.invitations.count("org-1", { usableAt: at, status: "revoked" })).toBe(0);
      expect(await storage.invitations.count("org-1", { usableAt: at, query: "u3" })).toBe(1);
      expect(await storage.invitations.count("org-1", { usableAt: new Date(at.getTime() + 90 * 60 * 1000) })).toBe(1);
      expect(await storage.invitations.count("other", { usableAt: at })).toBe(0);
    });

    it("refuses an invitation when no seat is free, creating and sending nothing", async () => {
      const storage = await seed(3); // the owner holds one
      const service = inviteService(storage);
      await invite(service, "ana@example.com");
      await invite(service, "ben@example.com");
      const refused = await invite(service, "cy@example.com").catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SeatError);
      expect(refused).toMatchObject({ code: "seats_exceeded", limit: 3, used: 3 });
      expect(await storage.invitations.count("org-1")).toBe(2);
      expect(await harness.probe.countAuditEntries("invitation.created")).toBe(2);
    });

    it("frees the seat of a revoked invitation, of one that expired, and of a member who is removed", async () => {
      const storage = await seed(3);
      const time = clock();
      const service = inviteService(storage, time.now);
      const ana = await invite(service, "ana@example.com", { ttlMs: HOUR });
      await invite(service, "ben@example.com");
      await expect(invite(service, "cy@example.com")).rejects.toMatchObject({ code: "seats_exceeded" });

      await service.revoke({ organizationId: "org-1", invitationId: ana.invitation.id, actor: owner });
      await invite(service, "cy@example.com", { ttlMs: HOUR }); // took the revoked seat
      await expect(invite(service, "dee@example.com")).rejects.toMatchObject({ code: "seats_exceeded" });

      // Nobody touches the invitation: it is still `pending` in the table, yet its seat is free once it is past its expiry.
      time.advance(2 * HOUR);
      expect((await storage.invitations.findById((await storage.invitations.search("org-1", { query: "cy@" }))[0]!.id))?.status).toBe("pending");
      const dee = await invite(service, "dee@example.com");

      // Accepting turns an invitation into a member: the count doesn't move.
      const accepted = await service.accept({ token: dee.acceptUrl.split("/invite/")[1]!, identity: { provider: "supabase", subject: "dee" }, verifiedEmail: "dee@example.com" });
      await expect(invite(service, "eve@example.com")).rejects.toMatchObject({ code: "seats_exceeded" });

      // However a member leaves, the seat comes back: no release call anywhere.
      await storage.memberships.delete(accepted.membership.id);
      await invite(service, "eve@example.com");
    });

    it("sending a revoked or expired invitation again needs a seat, because it creates a new invitation", async () => {
      const storage = await seed(3);
      const time = clock();
      const service = inviteService(storage, time.now);
      const ana = await invite(service, "ana@example.com");
      const ben = await invite(service, "ben@example.com", { ttlMs: HOUR });
      await service.revoke({ organizationId: "org-1", invitationId: ana.invitation.id, actor: owner });
      await invite(service, "cy@example.com"); // takes the seat ana's invitation freed
      await expect(service.resend({ organizationId: "org-1", invitationId: ana.invitation.id, actor: owner })).rejects.toMatchObject({ code: "seats_exceeded" });

      // `ben` is pending but past its expiry: its seat is free, and sending it again takes one back.
      time.advance(2 * HOUR);
      const filled = await invite(service, "dee@example.com");
      await expect(service.resend({ organizationId: "org-1", invitationId: ben.invitation.id, actor: owner })).rejects.toMatchObject({ code: "seats_exceeded" });
      expect((await storage.invitations.findById(ben.invitation.id))?.expiresAt.getTime()).toBeLessThan(time.now().getTime());

      await service.revoke({ organizationId: "org-1", invitationId: filled.invitation.id, actor: owner });
      const again = await service.resend({ organizationId: "org-1", invitationId: ben.invitation.id, actor: owner });
      expect(again.invitation.status).toBe("pending");
      expect(await storage.invitations.count("org-1", { usableAt: time.now() })).toBe(2);
    });

    it("a pending invitation that is still usable is sent again without taking another seat", async () => {
      const storage = await seed(2);
      const time = clock();
      const service = inviteService(storage, time.now);
      const ana = await invite(service, "ana@example.com");
      time.advance(2 * 60 * 1000);
      const resent = await service.resend({ organizationId: "org-1", invitationId: ana.invitation.id, actor: owner });
      expect(resent.invitation.id).toBe(ana.invitation.id);
      expect(await storage.invitations.count("org-1", { usableAt: time.now() })).toBe(1);
    });

    it("never lets concurrent invitations pass the limit, even from two services at once", async () => {
      const storage = await seed(5); // the owner holds one: four are free
      const first = inviteService(storage);
      const second = inviteService(storage);
      const results = await Promise.allSettled(
        Array.from({ length: 16 }, (_, n) => invite(n % 2 === 0 ? first : second, `user${n}@example.com`)),
      );
      const refused = results.filter((r) => r.status === "rejected");
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
      expect(refused).toHaveLength(12);
      for (const r of refused) expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "seats_exceeded" });
      expect(await storage.invitations.count("org-1", { usableAt: new Date() })).toBe(4);
    });

    it("never lets invitations and members added with withSeats pass the limit together", async () => {
      const storage = await seed(5);
      const service = inviteService(storage);
      const seats = createSeatService({ storage, entitlement: "seats" });
      const add = (n: number) =>
        seats.withSeats("org-1", (tx) => tx.memberships.create({ id: `m-${n}`, organizationId: "org-1", identity: { provider: "supabase", subject: `u${n}` }, roleIds: [] }));
      const results = await Promise.allSettled(
        Array.from({ length: 14 }, (_, n) => (n % 2 === 0 ? invite(service, `user${n}@example.com`) : add(n))),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(4);
      const status = await seats.status("org-1");
      expect(status).toMatchObject({ limit: 5, used: 5, remaining: 0, full: true });
      expect(status.members + status.invitations).toBe(5);
    });

    it("reads the limit from the organization's override, and lowering it keeps what exists but refuses more", async () => {
      const storage = await seed(2);
      const service = inviteService(storage);
      await invite(service, "ana@example.com");
      await expect(invite(service, "ben@example.com")).rejects.toMatchObject({ code: "seats_exceeded" });
      await storage.entitlements.setLimit("org-1", "seats", 10);
      await invite(service, "ben@example.com");
      await storage.entitlements.setLimit("org-1", "seats", 1); // below what is taken
      await expect(invite(service, "cy@example.com")).rejects.toMatchObject({ code: "seats_exceeded", limit: 1 });
      expect(await storage.invitations.count("org-1", { usableAt: new Date() })).toBe(2);
      await storage.entitlements.setLimit("org-1", "seats", null); // unlimited
      await invite(service, "cy@example.com");
      await storage.entitlements.clearLimit("org-1", "seats");
      await expect(invite(service, "dee@example.com")).rejects.toMatchObject({ code: "seats_exceeded" });
    });

    it("a limit of 0 means no seats at all, and an undefined entitlement refuses instead of allowing", async () => {
      const storage = await seed(0);
      await expect(invite(inviteService(storage), "ana@example.com")).rejects.toMatchObject({ code: "seats_exceeded", limit: 0 });
      await storage.entitlements.undefine("seats");
      await expect(invite(inviteService(storage), "ana@example.com")).rejects.toMatchObject({ code: "seats_entitlement_unknown" });
    });

    it("reports what is taken, and counts blocked members and an unlimited organization without reading everything", async () => {
      const storage = await seed(5);
      const seats = createSeatService({ storage, entitlement: "seats" });
      await seats.withSeats("org-1", (tx) => tx.memberships.create({ id: "m-ana", organizationId: "org-1", identity: { provider: "supabase", subject: "ana" }, roleIds: [] }));
      await storage.memberships.block("m-ana", { actor: owner });
      await invite(inviteService(storage), "ben@example.com");
      expect(await seats.status("org-1")).toMatchObject({
        entitlement: "seats",
        limit: 5,
        source: "default",
        members: 2, // the blocked member still holds a seat
        invitations: 1,
        used: 3,
        remaining: 2,
        full: false,
        capped: false,
      });
      await storage.entitlements.setLimit("org-1", "seats", null);
      expect(await seats.status("org-1")).toMatchObject({ limit: null, source: "override", used: 3, remaining: null, full: false });
      await expect(seats.withSeats("org-1", async () => "ok", { seats: 0 })).rejects.toMatchObject({ code: "seats_invalid" });
    });
  });
}
