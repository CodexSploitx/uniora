import { afterEach, describe, expect, it } from "vitest";
import { BACKENDS, IDP, integrationsOptions, startFixture } from "./test-support/harness.js";
import type { BackendName, Fixture } from "./test-support/harness.js";

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.stop();
});

const actorTokens = [{ provider: "main", issuer: IDP.main.issuer, audience: "uniora", algorithms: ["RS256"] as const, jwks: { keys: [IDP.main.key.publicJwk as never] } }];

async function start(name: BackendName, options: { configured?: boolean } = {}) {
  const f = await startFixture(name, async (backend) => ({ actorTokens, ...(options.configured === false ? {} : await integrationsOptions(backend)) }));
  open.push(f);
  const { token } = await f.issue();
  /** A call that proves who speaks (the user's own token): what a screen's backend does. */
  const as = (subject: string) => (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    f.call(method, path, { token, headers: { "uniora-actor-token": f.sign(subject), ...headers }, ...(body !== undefined ? { body } : {}) });
  const call = (method: string, path: string, init: Parameters<Fixture["call"]>[2] = {}) => f.call(method, path, { token, ...init });
  return { f, token, call, owner: as("owner"), mgr: as("mgr") };
}
const KEYS = "/v1/organizations/org_acme/api-keys";

describe.each(BACKENDS)("integration routes over %s", (backend) => {
  it("lists the catalog the application declared, in pages", async () => {
    const { call } = await start(backend);
    const first = await call("GET", "/v1/integration/scopes?limit=1");
    expect(first.status).toBe(200);
    expect(first.body.items).toEqual([expect.objectContaining({ key: "invoices:read", group: "Billing", sensitive: false, implies: [] })]);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await call("GET", `/v1/integration/scopes?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    expect(second.body.items).toEqual([expect.objectContaining({ key: "invoices:write", sensitive: true, implies: ["invoices:read"] })]);
    expect(second.body.nextCursor).toBeNull();
    const events = await call("GET", "/v1/integration/events?group=Billing");
    expect(events.body.items.map((e: { type: string }) => e.type)).toEqual(["invoice.created", "invoice.paid"]);
    expect((await call("GET", "/v1/integration/events?cursor=not-a-cursor")).status).toBe(400);
  });

  it("creates, reads, edits, rotates and revokes a key, and shows the secret once", async () => {
    const { call, owner } = await start(backend);
    const created = await owner("POST", KEYS, { name: "Accounting export", scopes: ["invoices:write"] });
    expect(created.status).toBe(201);
    expect(created.body.token.startsWith("acme_live_")).toBe(true);
    expect(created.body.key).toMatchObject({ organizationId: "org_acme", name: "Accounting export", scopes: ["invoices:write"], version: 1, createdBy: { subject: "owner" } });
    expect(created.body.key.hint).toHaveLength(4);
    expect(created.headers.get("location")).toBe(`${KEYS}/${created.body.key.id}`);
    const id = created.body.key.id as string;

    // The secret is in no later answer.
    const read = await owner("GET", `${KEYS}/${id}`);
    expect(read.status).toBe(200);
    expect(read.headers.get("etag")).toBe('"1"');
    expect(read.text).not.toContain(created.body.token);
    const listed = await owner("GET", KEYS);
    expect(listed.body.items.map((k: { id: string }) => k.id)).toEqual([id]);
    expect(listed.text).not.toContain(created.body.token);
    expect((await owner("GET", `${KEYS}?state=inactive`)).body.items).toEqual([]);

    const edited = await owner("PATCH", `${KEYS}/${id}`, { name: "Accounting", scopes: ["invoices:read"] }, { "if-match": '"1"' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ name: "Accounting", scopes: ["invoices:read"], version: 2 });
    const stale = await owner("PATCH", `${KEYS}/${id}`, { name: "Again" }, { "if-match": '"1"' });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe("organization_key_version_conflict");

    const rotated = await owner("POST", `${KEYS}/${id}/rotate`, { graceSeconds: 60 });
    expect(rotated.status).toBe(201);
    expect(rotated.body.token).not.toBe(created.body.token);
    expect(rotated.body.key.rotatedFromId).toBe(id);
    expect(rotated.body.previous.id).toBe(id);

    // Both work during the grace; once revoked, the old one does not.
    const verify = (key: string) => call("POST", "/v1/organization-api-keys/verify", { body: { key } });
    expect((await verify(created.body.token)).body).toMatchObject({ valid: true, organizationId: "org_acme", scopes: ["invoices:read"] });
    expect((await verify(rotated.body.token)).body.valid).toBe(true);
    const revoked = await owner("POST", `${KEYS}/${id}/revoke`);
    expect(revoked.body.revokedAt).toEqual(expect.any(String));
    expect((await owner("POST", `${KEYS}/${id}/revoke`)).status).toBe(200);
    expect((await verify(created.body.token)).body).toEqual({ valid: false });
  });

  it("answers the same `valid: false` to every wrong key and to an organization the client may not reach", async () => {
    const { f, call, owner } = await start(backend);
    const created = await owner("POST", KEYS, { name: "k", scopes: ["invoices:read"] });
    const verify = (token: string, key: string) => f.call("POST", "/v1/organization-api-keys/verify", { token, body: { key } });
    const { token } = await f.issue({ organizations: ["org_globex"] });
    const bodies = [
      (await verify(token, created.body.token)).body,
      (await call("POST", "/v1/organization-api-keys/verify", { body: { key: "acme_live_nope" } })).body,
      (await call("POST", "/v1/organization-api-keys/verify", { body: { key: "other_live_x" } })).body,
      (await call("POST", "/v1/organization-api-keys/verify", { body: { key: created.body.token.slice(0, -1) + (created.body.token.endsWith("a") ? "b" : "a") } })).body,
    ];
    for (const body of bodies) expect(body).toEqual({ valid: false });
    expect((await call("POST", "/v1/organization-api-keys/verify", { body: { key: created.body.token } })).body.valid).toBe(true);
    // Without the scope it is refused like any route.
    const noScope = (await f.issue({ scopes: ["check"] })).token;
    expect((await verify(noScope, created.body.token)).status).toBe(403);
  });

  it("refuses an asserted user on the writes, and a user without the permission", async () => {
    const { call, mgr, owner } = await start(backend);
    const asserted = await call("POST", KEYS, { actor: "owner", body: { name: "k", scopes: ["invoices:read"] } });
    expect(asserted.status).toBe(403);
    expect(asserted.body.code).toBe("actor_token_required");
    // A read may be asserted, as everywhere.
    expect((await call("GET", KEYS, { actor: "owner" })).status).toBe(200);

    const forbidden = await mgr("POST", KEYS, { name: "k", scopes: ["invoices:read"] });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe("forbidden");
    expect((await mgr("GET", KEYS)).status).toBe(403);
    expect((await owner("GET", KEYS)).status).toBe(200);
  });

  it("checks the input and keeps one organization's keys out of another's path", async () => {
    const { owner } = await start(backend);
    expect((await owner("POST", KEYS, { name: "k", scopes: [] })).status).toBe(400);
    expect((await owner("POST", KEYS, { scopes: ["invoices:read"] })).status).toBe(400);
    const unknown = await owner("POST", KEYS, { name: "k", scopes: ["payroll:read"] });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("integration_scope_unknown");
    const created = await owner("POST", KEYS, { name: "k", scopes: ["invoices:read"] });
    const cross = await owner("GET", `/v1/organizations/org_globex/api-keys/${created.body.key.id}`);
    expect([403, 404]).toContain(cross.status);
    expect((await owner("GET", `${KEYS}/k3Jd9s0Qw8Lm2Zx1`)).body.code).toBe("organization_key_not_found");
  });

  it("records an event once per id, only of a declared type, and only for an organization that exists", async () => {
    const { call } = await start(backend);
    const body = { type: "invoice.paid", id: "evt_inv_1001", payload: { invoiceId: "inv_1001" } };
    const first = await call("POST", "/v1/organizations/org_acme/events", { body });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ id: "evt_inv_1001", type: "invoice.paid", organizationId: "org_acme" });
    const again = await call("POST", "/v1/organizations/org_acme/events", { body });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("event_exists");
    const unknown = await call("POST", "/v1/organizations/org_acme/events", { body: { type: "invoice.deleted" } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("integration_event_unknown");
    expect((await call("POST", "/v1/organizations/org_missing/events", { body: { type: "invoice.paid" } })).body.code).toBe("organization_not_found");
    const generated = await call("POST", "/v1/organizations/org_acme/events", { body: { type: "invoice.created" } });
    expect(generated.body.id).toMatch(/^evt_/);
  });

  it("answers 501 when integrations are not configured", async () => {
    const { call, owner } = await start(backend, { configured: false });
    for (const [method, path, body] of [
      ["GET", "/v1/integration/scopes", undefined],
      ["GET", "/v1/integration/events", undefined],
      ["POST", "/v1/organization-api-keys/verify", { key: "x" }],
      ["POST", "/v1/organizations/org_acme/events", { type: "invoice.paid" }],
    ] as const) {
      const response = await call(method, path, body !== undefined ? { body } : {});
      expect(response.status, path).toBe(501);
      expect(response.body.code).toBe("integrations_not_configured");
    }
    expect((await owner("GET", KEYS)).body.code).toBe("integrations_not_configured");
  });
});
