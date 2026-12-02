import { beforeEach, describe, expect, it } from "vitest";
import {
  createMemoryIntegrationStorage,
  createMemoryStorage,
  createMemoryWebhookStorage,
  createOrganizationWebhookService,
  createOrganizationWithOwner,
  publishOrganizationEvent,
  registerIntegrationPermissions,
} from "../index.js";
import type { IntegrationStorage, OrganizationWebhookService, UnioraStorage, WebhookStorage } from "../index.js";

const owner = { provider: "auth", subject: "ana" };
const stranger = { provider: "auth", subject: "bob" };
const member = { provider: "auth", subject: "eve" };

let storage: UnioraStorage;
let integrations: IntegrationStorage;
let webhooks: WebhookStorage;
let service: OrganizationWebhookService;

async function build(extra: Partial<Parameters<typeof createOrganizationWebhookService>[0]> = {}) {
  storage = createMemoryStorage();
  integrations = createMemoryIntegrationStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
  webhooks = createMemoryWebhookStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
  await registerIntegrationPermissions(storage.permissions);
  await createOrganizationWithOwner(storage, { organizationId: "org_1", organizationName: "Acme", ownerRoleId: "role_owner", membershipId: "m_1", ownerIdentity: owner });
  await createOrganizationWithOwner(storage, { organizationId: "org_2", organizationName: "Other", ownerRoleId: "role_owner_2", membershipId: "m_2", ownerIdentity: stranger });
  await storage.roles.create({ id: "role_viewer", organizationId: "org_1", name: "Viewer", permissionKeys: ["webhooks.read"] });
  await storage.memberships.create({ id: "m_3", organizationId: "org_1", identity: member, roleIds: ["role_viewer"] });
  await integrations.events.register({ type: "invoice.paid", description: "An invoice was paid", group: "Billing" });
  await integrations.events.register({ type: "invoice.created", description: "An invoice was created", group: "Billing" });
  await integrations.events.register({ type: "report.ready", description: "A report is ready", group: "Reports" });
  service = createOrganizationWebhookService({ webhooks, catalog: integrations.events, organizations: storage, ...extra });
}

const as = (actor = owner, organizationId = "org_1") => ({ actor, organizationId });
const URL_OK = "https://hooks.example.com/acme?token=hunter2";

describe("createOrganizationWebhookService", () => {
  beforeEach(() => build());

  it("creates an endpoint of the organization that subscribes to the catalog, and shows the secret once", async () => {
    const { endpoint, secret } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.*", "report.ready"] });
    expect(endpoint).toMatchObject({ organizationId: "org_1", organizations: ["org_1"], events: ["invoice.*", "report.ready"], status: "enabled" });
    expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify(endpoint)).not.toContain(secret);
    expect(await service.getEndpoint({ ...as(), endpointId: endpoint.id })).toEqual(endpoint);
    expect((await service.listEndpoints(as())).map((e) => e.id)).toEqual([endpoint.id]);
    // Not among the operator's endpoints.
    expect(await webhooks.endpoints.search()).toEqual([]);
  });

  it("refuses events that are not in the catalog, a prefix that covers none, and a retired event", async () => {
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["member.blocked"] })).rejects.toMatchObject({ code: "integration_event_unknown" });
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["membership.*"] })).rejects.toMatchObject({ code: "integration_event_unknown" });
    await integrations.events.retire("report.ready");
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["report.ready"] })).rejects.toMatchObject({ code: "integration_event_unknown" });
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] })).resolves.toBeDefined();
  });

  it("keeps a subscription that was retired later, but does not let it be added again", async () => {
    const { endpoint } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["report.ready"] });
    await integrations.events.retire("report.ready");
    await expect(service.updateEndpoint({ ...as(), endpointId: endpoint.id, events: ["report.ready", "invoice.paid"] })).resolves.toMatchObject({ events: ["invoice.paid", "report.ready"] });
    await expect(service.updateEndpoint({ ...as(), endpointId: endpoint.id, events: ["invoice.paid"] })).resolves.toBeDefined();
    await expect(service.updateEndpoint({ ...as(), endpointId: endpoint.id, events: ["report.ready"] })).rejects.toMatchObject({ code: "integration_event_unknown" });
  });

  it("applies a strict URL policy to customers: https and public hosts only", async () => {
    for (const url of ["http://hooks.example.com/x", "https://127.0.0.1/x", "https://10.0.0.5/x", "https://localhost/x", "https://169.254.169.254/latest"]) {
      await expect(service.createEndpoint({ ...as(), url, events: ["invoice.paid"] }), url).rejects.toMatchObject({ code: "webhook_url_invalid" });
    }
    await expect(service.updateEndpoint({ ...as(), endpointId: (await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] })).endpoint.id, url: "https://192.168.1.1/x" })).rejects.toMatchObject({ code: "webhook_url_invalid" });
  });

  it("needs the manage permission to change and the read permission to look", async () => {
    await expect(service.createEndpoint({ ...as(member), url: URL_OK, events: ["invoice.paid"] })).rejects.toMatchObject({ code: "integration_forbidden" });
    await expect(service.createEndpoint({ ...as(stranger), url: URL_OK, events: ["invoice.paid"] })).rejects.toMatchObject({ code: "integration_forbidden" });
    const { endpoint } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] });
    await expect(service.listEndpoints(as(member))).resolves.toHaveLength(1);
    await expect(service.listEndpoints(as(stranger))).rejects.toMatchObject({ code: "integration_forbidden" });
    await expect(service.deleteEndpoint({ ...as(member), endpointId: endpoint.id })).rejects.toMatchObject({ code: "integration_forbidden" });
    await expect(service.listEvents(as(member))).resolves.toHaveLength(3);
  });

  it("answers an endpoint of another organization exactly like one that does not exist", async () => {
    const { endpoint } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] });
    const other = as(stranger, "org_2");
    await expect(service.getEndpoint({ ...other, endpointId: endpoint.id })).resolves.toBeNull();
    for (const call of [
      service.updateEndpoint({ ...other, endpointId: endpoint.id, events: ["invoice.paid"] }),
      service.disableEndpoint({ ...other, endpointId: endpoint.id }),
      service.rotateSecret({ ...other, endpointId: endpoint.id }),
      service.deleteEndpoint({ ...other, endpointId: endpoint.id }),
      service.sendTest({ ...other, endpointId: endpoint.id }),
      service.listDeliveries({ ...other, endpointId: endpoint.id }),
      service.requeueDelivery({ ...other, endpointId: endpoint.id, deliveryId: "x" }),
    ]) {
      await expect(call).rejects.toMatchObject({ code: "webhook_endpoint_not_found" });
    }
    expect(await service.listEndpoints(other)).toEqual([]);
    expect(await webhooks.endpoints.findById(endpoint.id)).not.toBeNull();
  });

  it("caps the endpoints of an organization", async () => {
    await build({ limits: { maxEndpoints: 2 } });
    await service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] });
    await service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] });
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] })).rejects.toMatchObject({ code: "webhook_endpoint_limit" });
    await expect(service.createEndpoint({ ...as(stranger, "org_2"), url: URL_OK, events: ["*"] })).resolves.toBeDefined();
    expect(() => createOrganizationWebhookService({ webhooks, catalog: integrations.events, organizations: storage, limits: { maxEndpoints: 51 } })).toThrow(RangeError);
  });

  it("closes creating and switching on when the required function is off, and still lets the organization clean up", async () => {
    await build({ requiredFeature: "api_access" });
    await storage.features.register({ key: "api_access", name: "API access" });
    await expect(service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] })).rejects.toMatchObject({ code: "integration_feature_disabled" });
    await storage.features.enable("org_1", "api_access");
    const { endpoint } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["*"] });
    await storage.features.disable("org_1", "api_access");
    await expect(service.enableEndpoint({ ...as(), endpointId: endpoint.id })).rejects.toMatchObject({ code: "integration_feature_disabled" });
    await expect(service.rotateSecret({ ...as(), endpointId: endpoint.id })).rejects.toMatchObject({ code: "integration_feature_disabled" });
    await expect(service.listEndpoints(as())).resolves.toHaveLength(1);
    await expect(service.disableEndpoint({ ...as(), endpointId: endpoint.id })).resolves.toMatchObject({ status: "disabled" });
    await expect(service.deleteEndpoint({ ...as(), endpointId: endpoint.id })).resolves.toBeUndefined();
  });

  it("rotates the secret with a grace period and audits in the organization's log without the URL or any secret", async () => {
    const { endpoint, secret } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] });
    const rotated = await service.rotateSecret({ ...as(), endpointId: endpoint.id, graceSeconds: 3600 });
    expect(rotated.secret).not.toBe(secret);
    expect(await webhooks.endpoints.signingSecrets(endpoint.id)).toEqual([rotated.secret, secret]);
    await expect(service.rotateSecret({ ...as(), endpointId: endpoint.id, graceSeconds: 99_999_999 })).rejects.toBeDefined();
    const logs = await storage.auditLogs.search({ organizationId: "org_1" });
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(["webhook_endpoint.created", "webhook_endpoint.secret_rotated"]));
    const text = JSON.stringify(logs);
    expect(text).toContain("hooks.example.com");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(rotated.secret);
  });

  it("queues a test event, and not an unlimited number of them", async () => {
    const { endpoint } = await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] });
    const test = await service.sendTest({ ...as(), endpointId: endpoint.id });
    expect(test).toMatchObject({ endpointId: endpoint.id, eventType: "webhook.test", organizationId: "org_1", status: "pending" });
    for (let i = 0; i < 19; i += 1) await service.sendTest({ ...as(), endpointId: endpoint.id });
    await expect(service.sendTest({ ...as(), endpointId: endpoint.id })).rejects.toMatchObject({ code: "webhook_invalid" });
    expect((await service.listDeliveries({ ...as(), endpointId: endpoint.id, limit: 5 })).length).toBe(5);
  });

  it("sends a dead delivery of the endpoint again, and nothing from another endpoint", async () => {
    const a = (await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] })).endpoint;
    const b = (await service.createEndpoint({ ...as(), url: URL_OK, events: ["invoice.paid"] })).endpoint;
    const delivery = await service.sendTest({ ...as(), endpointId: a.id });
    await webhooks.deliveries.claim({ now: new Date(Date.now() + 5000) });
    await webhooks.deliveries.fail(delivery.id, { error: "boom", retryAt: new Date(), maxAttempts: 1 });
    await expect(service.requeueDelivery({ ...as(), endpointId: b.id, deliveryId: delivery.id })).rejects.toMatchObject({ code: "webhook_delivery_not_found" });
    await expect(service.requeueDelivery({ ...as(), endpointId: a.id, deliveryId: delivery.id })).resolves.toMatchObject({ status: "pending", attempts: 0 });
  });
});

describe("publishOrganizationEvent", () => {
  beforeEach(() => build());

  it("records an event of the catalog for the organization, idempotently by id", async () => {
    const event = await publishOrganizationEvent({ catalog: integrations.events, outbox: storage.outbox }, { organizationId: "org_1", type: "invoice.paid", payload: { invoiceId: "inv_1" }, id: "evt_inv_1" });
    expect(event).toMatchObject({ id: "evt_inv_1", type: "invoice.paid", organizationId: "org_1", payload: { invoiceId: "inv_1" } });
    await expect(publishOrganizationEvent({ catalog: integrations.events, outbox: storage.outbox }, { organizationId: "org_1", type: "invoice.paid", id: "evt_inv_1" })).rejects.toMatchObject({ code: "outbox_event_exists" });
  });

  it("refuses a type that is not in the catalog, however well formed", async () => {
    await expect(publishOrganizationEvent({ catalog: integrations.events, outbox: storage.outbox }, { organizationId: "org_1", type: "member.blocked" })).rejects.toMatchObject({ code: "integration_event_unknown" });
    await expect(publishOrganizationEvent({ catalog: integrations.events, outbox: storage.outbox }, { organizationId: "org_1", type: "Not An Event" })).rejects.toMatchObject({ code: "integration_event_invalid" });
  });
});
