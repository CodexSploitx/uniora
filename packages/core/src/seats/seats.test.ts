import { describe, expect, it } from "vitest";
import { createMemoryStorage } from "../storage/memory.js";
import { createOrganizationWithOwner } from "../organization/create-with-owner.js";
import { createInvitationService } from "../invitation/service.js";
import { SeatError, createSeatService, readSeatUsage } from "./service.js";

const owner = { provider: "test", subject: "owner" };

async function seed(limit: number | null) {
  const storage = createMemoryStorage();
  await createOrganizationWithOwner(storage, { organizationId: "org-1", organizationName: "Acme", ownerRoleId: "r-owner", membershipId: "m-owner", ownerIdentity: owner });
  await storage.roles.create({ id: "r-editor", organizationId: "org-1", name: "Editor" });
  await storage.entitlements.define({ key: "seats", defaultLimit: limit });
  return storage;
}

const invitations = (storage: Awaited<ReturnType<typeof seed>>) =>
  createInvitationService({ storage, acceptUrl: (token) => `https://app.test/${token}`, seats: { entitlement: "seats" } });

describe("seats (in memory)", () => {
  it("serializes concurrent invitations and members added with withSeats: the limit is never passed", async () => {
    const storage = await seed(6);
    const first = invitations(storage);
    const second = invitations(storage);
    const seats = createSeatService({ storage, entitlement: "seats" });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, n) =>
        n % 3 === 0
          ? seats.withSeats("org-1", (tx) => tx.memberships.create({ id: `m-${n}`, organizationId: "org-1", identity: { provider: "test", subject: `u${n}` }, roleIds: [] }))
          : (n % 2 ? first : second).invite({ organizationId: "org-1", email: `u${n}@example.com`, roleIds: ["r-editor"], invitedBy: owner }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(SeatError);
    const usage = await seats.status("org-1");
    expect(usage).toMatchObject({ limit: 6, used: 6, remaining: 0, full: true });
  });

  it("runs nothing when the seats do not fit, whether one or several are asked", async () => {
    const storage = await seed(2);
    const seats = createSeatService({ storage, entitlement: "seats" });
    let ran = false;
    await seats.withSeats("org-1", async (tx) => void (await tx.memberships.create({ id: "m-1", organizationId: "org-1", identity: { provider: "test", subject: "a" }, roleIds: [] })));
    await expect(seats.withSeats("org-1", async () => void (ran = true))).rejects.toMatchObject({ code: "seats_exceeded", limit: 2, used: 2 });
    expect(ran).toBe(false);
    await expect(seats.withSeats("org-1", async () => "x", { seats: 2 })).rejects.toBeInstanceOf(SeatError);
  });

  it("validates the entitlement key when the service is built, and the seat count of a request", async () => {
    const storage = await seed(3);
    expect(() => createSeatService({ storage, entitlement: "Not A Key" })).toThrow();
    expect(() => createInvitationService({ storage, acceptUrl: () => "", seats: { entitlement: "" } })).toThrow();
    await expect(createSeatService({ storage, entitlement: "seats" }).withSeats("org-1", async () => 1, { seats: 1.5 })).rejects.toMatchObject({ code: "seats_invalid" });
  });

  it("reports an unlimited organization without a remaining figure and without a cap", async () => {
    const storage = await seed(null);
    const usage = await storage.transaction((tx) => readSeatUsage(tx, "org-1", "seats", new Date()));
    expect(usage).toMatchObject({ limit: null, members: 1, invitations: 0, used: 1, remaining: null, full: false, capped: false });
  });
});
