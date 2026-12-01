import { afterEach, describe, expect, it } from "vitest";
import { BACKENDS, platformOptions, startFixture } from "./test-support/harness.js";
import type { BackendName, Fixture } from "./test-support/harness.js";

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.stop();
});
async function start(name: BackendName) {
  const f = await startFixture(name, (backend) => platformOptions(backend));
  open.push(f);
  const issued = await f.issue();
  const call = (method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; token?: string | null; operator?: string } = {}) => f.call(method, path, { token: issued.token, ...init });
  return { f, ...issued, call };
}
const request = (slug: string, extra: Record<string, unknown> = {}) => ({ confirmSlug: slug, reason: "Customer asked for erasure, ticket 4821", audit: "erase", ...extra });

describe.each(BACKENDS)("organization deletion over %s", (backend) => {
  async function seedOrganization(call: Awaited<ReturnType<typeof start>>["call"], f: Fixture, slug: string, members = 3) {
    const created = await call("POST", "/v1/organizations", { body: { name: slug, slug, owner: { subject: `owner-${slug}` } } });
    expect(created.status).toBe(201);
    const id = created.body.organization.id as string;
    for (let i = 0; i < members; i += 1) {
      await f.backend.storage.memberships.create({ id: `${slug}-m${i}`, organizationId: id, identity: { provider: "main", subject: `${slug}-user-${i}` }, roleIds: [] });
    }
    return id;
  }

  it("deletes for good, leaves a tombstone without name or slug, and answers the same again", async () => {
    const { f, clientId, call } = await start(backend);
    const id = await seedOrganization(call, f, "scratch-co");
    const other = await seedOrganization(call, f, "survivor");

    const wrong = await call("POST", `/v1/organizations/${id}/delete`, { body: request("scratch") });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe("organization_confirmation_mismatch");
    expect((await call("GET", `/v1/organizations/${id}`)).status).toBe(200);

    const done = await call("POST", `/v1/organizations/${id}/delete`, { body: request("scratch-co") });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      state: "deleted",
      organizationId: id,
      audit: "erase",
      reason: "Customer asked for erasure, ticket 4821",
      requestedBy: { provider: "uniora-api", subject: clientId },
      removed: { members: 4 },
    });
    expect(done.text).not.toContain("scratch-co");
    expect((await call("GET", `/v1/organizations/${id}`)).status).toBe(404);
    expect((await call("GET", `/v1/organizations/${other}`)).status).toBe(200);
    expect((await f.backend.storage.memberships.search({ organizationId: other })).length).toBe(4);

    // Again: the same tombstone, nothing changes.
    const again = await call("POST", `/v1/organizations/${id}/delete`, { body: request("scratch-co") });
    expect(again.status).toBe(200);
    expect(again.body.deletedAt).toBe(done.body.deletedAt);

    const read = await call("GET", `/v1/organizations/${id}/deletion`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ state: "deleted", organizationId: id });
    expect((await call("GET", `/v1/organizations/${other}/deletion`)).status).toBe(404);

    // The chain still verifies through the entries that were erased.
    const report = await f.backend.storage.auditLogs.verifyIntegrity();
    expect(report.ok).toBe(true);
    expect(report.erased?.unaccounted).toBe(0);
    // The final entry names the API client and the deleted organization's id.
    const entries = await f.backend.storage.auditLogs.search({ action: "organization.deleted" });
    expect(entries[0]).toMatchObject({ actor: { provider: "uniora-api", subject: clientId }, target: { type: "organization", id } });
  });

  it("lists tombstones newest first and deletions in progress, keyset paged", async () => {
    const { f, call } = await start(backend);
    const ids: string[] = [];
    for (const slug of ["one", "two", "three"]) {
      const id = await seedOrganization(call, f, slug, 1);
      ids.push(id);
      expect((await call("POST", `/v1/organizations/${id}/delete`, { body: request(slug, { audit: "retain" }) })).status).toBe(200);
    }
    const first = await call("GET", "/v1/organization-deletions?limit=2");
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).not.toBeNull();
    const second = await call("GET", `/v1/organization-deletions?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    expect([...first.body.items, ...second.body.items].map((item: { organizationId: string }) => item.organizationId).sort()).toEqual([...ids].sort());
    expect((await call("GET", "/v1/organization-deletions?state=deleting")).body.items).toEqual([]);
    expect((await call("GET", "/v1/organization-deletions?cursor=nonsense")).status).toBe(400);
  });

  it("continues a deletion that was left half way when the same request is sent again", async () => {
    const { f, call } = await start(backend);
    const id = await seedOrganization(call, f, "halfway", 5);
    // A crash after the first batch: the job exists, some members are gone.
    await f.backend.storage.organizations.setStatus(id, { status: "archived", actor: { provider: "p", subject: "s" } });
    await f.backend.storage.organizationDeletions.begin({ organizationId: id, actor: { provider: "p", subject: "s" }, reason: "half way", audit: "retain" });
    await f.backend.storage.organizationDeletions.purge(id, { limit: 2 });
    const progress = await call("GET", "/v1/organization-deletions?state=deleting");
    expect(progress.body.items).toEqual([expect.objectContaining({ state: "deleting", organizationId: id, removed: expect.objectContaining({ members: 2 }) })]);
    expect((await call("GET", `/v1/organizations/${id}/deletion`)).body.state).toBe("deleting");

    // Another audit choice half way is refused; the same one finishes it.
    const conflict = await call("POST", `/v1/organizations/${id}/delete`, { body: request("halfway") });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("organization_deletion_conflict");
    const done = await call("POST", `/v1/organizations/${id}/delete`, { body: request("halfway", { audit: "retain" }) });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ state: "deleted", audit: "retain", removed: { members: 6 } });
  });

  it("refuses what it must: no key, a key without the scope, a client limited to some organizations, bad input, a stale version", async () => {
    const { f, call } = await start(backend);
    const id = await seedOrganization(call, f, "guarded", 1);
    const path = `/v1/organizations/${id}/delete`;
    expect((await call("POST", path, { token: null, body: request("guarded") })).status).toBe(401);

    const noScope = await f.issue({ scopes: ["check", "organizations:read", "organizations:create"] });
    const refused = await f.call("POST", path, { token: noScope.token, body: request("guarded") });
    expect(refused.status).toBe(403);
    expect((await f.call("GET", `/v1/organizations/${id}/deletion`, { token: noScope.token })).status).toBe(404);

    const limited = await f.issue({ organizations: [id] });
    expect((await f.call("POST", path, { token: limited.token, body: request("guarded") })).status).toBe(403);
    expect((await f.call("GET", "/v1/organization-deletions", { token: limited.token })).status).toBe(403);

    for (const body of [{ confirmSlug: "guarded", reason: "x" }, request("guarded", { audit: "maybe" }), request("guarded", { reason: "" }), request("guarded", { extra: true }), {}]) {
      const response = await call("POST", path, { body });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("POST", "/v1/organizations/ghost/delete", { body: request("ghost") })).status).toBe(404);
    const stale = await call("POST", path, { body: request("guarded"), headers: { "if-match": '"99"' } });
    expect(stale.status).toBe(412);
    // None of that deleted anything.
    expect((await call("GET", `/v1/organizations/${id}`)).status).toBe(200);
    expect((await call("POST", path, { body: request("guarded"), headers: { "if-match": '"1"' } })).status).toBe(200);
  });

  it("a platform operator deletes with their own permission and a second factor, and it is recorded in both trails", async () => {
    const { f, call } = await start(backend);
    const id = await seedOrganization(call, f, "platform-victim", 2);
    const path = `/v1/platform/organizations/${id}/delete`;
    const body = request("platform-victim", { audit: "retain" });

    // A support operator who may manage organizations (suspend, archive) but not delete them.
    const role = await call("POST", "/v1/platform/roles", { operator: "root", body: { key: "ops", name: "Ops", permissions: ["platform.organizations.read", "platform.organizations.manage"] } });
    expect(role.status).toBe(201);
    expect((await call("POST", "/v1/platform/members", { operator: "root", body: { subject: "sam", roleIds: [role.body.id] } })).status).toBe(201);
    const forbidden = await call("POST", path, { operator: "sam", body });
    expect(forbidden.status).toBe(403);
    expect((await call("GET", `/v1/organizations/${id}`)).status).toBe(200);

    const weak = await f.call("POST", path, { token: (await f.issue()).token, operator: { subject: "root", claims: { amr: ["pwd"] } }, body });
    expect(weak.status).toBe(428);
    const noOperator = await call("POST", path, { body }); // the key alone is never an operator
    expect(noOperator.status).toBe(403);
    expect(noOperator.body.code).toBe("actor_token_required");

    const done = await call("POST", path, { operator: "root", body });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ state: "deleted", organizationId: id, audit: "retain", requestedBy: { provider: "staff", subject: "root" } });
    expect((await call("GET", `/v1/organizations/${id}`)).status).toBe(404);

    const platformTrail = await f.backend.platform.auditLogs.search({ action: "platform.organization_deletion_started" });
    expect(platformTrail).toHaveLength(1);
    expect(platformTrail[0]).toMatchObject({ actor: { provider: "staff", subject: "root" }, target: { type: "organization", id } });
    // retain: the organization's own trail stays, with the final entry in it.
    const own = await f.backend.storage.auditLogs.search({ organizationId: id, action: "organization.deleted" });
    expect(own).toHaveLength(1);

    const wrong = await call("POST", `/v1/platform/organizations/${id}/delete`, { operator: "root", body: request("other") });
    expect(wrong.status).toBe(200); // already deleted: the tombstone, whatever the confirmation says
  });
});
