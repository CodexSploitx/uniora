import { afterEach, describe, expect, it } from "vitest";
import { BACKENDS, IDP, integrationsOptions, startFixture } from "./test-support/harness.js";
import type { BackendName, Fixture } from "./test-support/harness.js";

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.stop();
});

const actorTokens = [{ provider: "main", issuer: IDP.main.issuer, audience: "uniora", algorithms: ["RS256"] as const, jwks: { keys: [IDP.main.key.publicJwk as never] } }];

async function start(name: BackendName, options: { webhooks?: boolean; integrations?: boolean } = {}) {
  const f = await startFixture(name, async (backend) => {
    const base = options.integrations === false ? {} : await integrationsOptions(backend);
    const { webhooks: _webhooks, ...withoutWebhooks } = base;
    return { actorTokens, ...(options.webhooks === false ? withoutWebhooks : base) };
  });
  open.push(f);
  const { token } = await f.issue();
  const as = (subject: string) => (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    f.call(method, path, { token, headers: { "uniora-actor-token": f.sign(subject), ...headers }, ...(body !== undefined ? { body } : {}) });
  return { f, token, call: (method: string, path: string, init: Parameters<Fixture["call"]>[2] = {}) => f.call(method, path, { token, ...init }), owner: as("owner"), mgr: as("mgr") };
}
const HOOKS = "/v1/organizations/org_acme/webhook-endpoints";
const URL_OK = "https://hooks.customer.example.com/acme";

describe.each(BACKENDS)("webhook endpoint routes over %s", (backend) => {
  it("registers, reads, edits, switches, rotates and deletes an endpoint, and shows the secret only twice", async () => {
    const { owner } = await start(backend);
    const created = await owner("POST", HOOKS, { url: URL_OK, events: ["invoice.*"], description: "Accounting" });
    expect(created.status).toBe(201);
    expect(created.body.secret.startsWith("whsec_")).toBe(true);
    expect(created.body.endpoint).toMatchObject({ organizationId: "org_acme", url: URL_OK, events: ["invoice.*"], status: "enabled", version: 1, createdBy: { subject: "owner" } });
    expect(created.headers.get("location")).toBe(`${HOOKS}/${created.body.endpoint.id}`);
    const id = created.body.endpoint.id as string;

    const read = await owner("GET", `${HOOKS}/${id}`);
    expect(read.headers.get("etag")).toBe('"1"');
    expect(read.text).not.toContain(created.body.secret);
    const listed = await owner("GET", HOOKS);
    expect(listed.body.items.map((e: { id: string }) => e.id)).toEqual([id]);
    expect(listed.text).not.toContain("whsec_");

    const edited = await owner("PATCH", `${HOOKS}/${id}`, { events: ["invoice.paid"], description: null }, { "if-match": '"1"' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ events: ["invoice.paid"], version: 2 });
    expect(edited.body.description).toBeUndefined();
    expect((await owner("PATCH", `${HOOKS}/${id}`, { description: "again" }, { "if-match": '"1"' })).status).toBe(412);

    expect((await owner("POST", `${HOOKS}/${id}/disable`)).body.status).toBe("disabled");
    expect((await owner("GET", `${HOOKS}?status=enabled`)).body.items).toEqual([]);
    expect((await owner("POST", `${HOOKS}/${id}/enable`)).body.status).toBe("enabled");

    const rotated = await owner("POST", `${HOOKS}/${id}/rotate-secret`, { graceSeconds: 60 });
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret).not.toBe(created.body.secret);

    expect((await owner("DELETE", `${HOOKS}/${id}`)).body).toEqual({ deleted: true });
    expect((await owner("GET", `${HOOKS}/${id}`)).body.code).toBe("webhook_endpoint_not_found");
  });

  it("queues a test delivery, lists the deliveries in pages and only requeues a dead one", async () => {
    const { owner } = await start(backend);
    const id = (await owner("POST", HOOKS, { url: URL_OK, events: ["*"] })).body.endpoint.id as string;
    const first = await owner("POST", `${HOOKS}/${id}/test`);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ endpointId: id, eventType: "webhook.test", status: "pending", attempts: 0 });
    await owner("POST", `${HOOKS}/${id}/test`);
    const page = await owner("GET", `${HOOKS}/${id}/deliveries?limit=1`);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.nextCursor).toEqual(expect.any(String));
    const next = await owner("GET", `${HOOKS}/${id}/deliveries?limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.items[0].seq).toBeLessThan(page.body.items[0].seq);
    expect((await owner("GET", `${HOOKS}/${id}/deliveries?cursor=nope`)).status).toBe(400);
    const requeue = await owner("POST", `${HOOKS}/${id}/deliveries/${encodeURIComponent(first.body.id)}/requeue`);
    expect(requeue.status).toBe(400);
    expect((await owner("POST", `${HOOKS}/${id}/deliveries/${encodeURIComponent("other:evt")}/requeue`)).body.code).toBe("webhook_delivery_not_found");
  });

  it("holds a customer's URL to the strict policy, and only lets it listen to your catalog", async () => {
    const { owner } = await start(backend);
    for (const url of ["http://hooks.customer.example.com/x", "https://127.0.0.1/x", "https://10.0.0.5/x", "https://user:pass@hooks.customer.example.com/x", "https://localhost/x"]) {
      const response = await owner("POST", HOOKS, { url, events: ["invoice.paid"] });
      expect(response.status, url).toBe(400);
      expect(response.body.code, url).toBe("webhook_url_invalid");
    }
    const unknown = await owner("POST", HOOKS, { url: URL_OK, events: ["payroll.run"] });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("integration_event_unknown");
    expect((await owner("POST", HOOKS, { url: URL_OK, events: [] })).status).toBe(400);
  });

  it("refuses an asserted user on the writes, a user without the permission, and another organization's endpoint", async () => {
    const { call, mgr, owner } = await start(backend);
    const asserted = await call("POST", HOOKS, { actor: "owner", body: { url: URL_OK, events: ["invoice.paid"] } });
    expect(asserted.body.code).toBe("actor_token_required");
    expect((await call("GET", HOOKS, { actor: "owner" })).status).toBe(200);
    expect((await mgr("POST", HOOKS, { url: URL_OK, events: ["invoice.paid"] })).body.code).toBe("forbidden");
    expect((await mgr("GET", HOOKS)).status).toBe(403);
    const id = (await owner("POST", HOOKS, { url: URL_OK, events: ["invoice.paid"] })).body.endpoint.id as string;
    const cross = await owner("GET", `/v1/organizations/org_globex/webhook-endpoints/${id}`);
    expect([403, 404]).toContain(cross.status);
  });

  it("answers 501 when the webhooks of organizations, or integrations, are not configured", async () => {
    const noHooks = await start(backend, { webhooks: false });
    expect((await noHooks.owner("GET", HOOKS)).body.code).toBe("organization_webhooks_not_configured");
    expect((await noHooks.owner("GET", HOOKS)).status).toBe(501);
    const none = await start(backend, { integrations: false });
    expect((await none.owner("GET", HOOKS)).body.code).toBe("integrations_not_configured");
  });
});
