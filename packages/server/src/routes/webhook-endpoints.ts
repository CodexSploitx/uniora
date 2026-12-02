import type { WebhookDelivery, WebhookEndpoint } from "@uniora/core";
import { errors } from "../errors.js";
import type { RouteContext } from "../route.js";
import { defineRoute } from "../route.js";
import { s } from "../schema.js";
import { IdentityOutput, decodeCursor, id, pageOf, pageSize, toPage } from "./common.js";
import { etag, versioned, withEtag } from "./delegated.js";

const org = id("The organization.", "org_acme");
const orgParams = s.object({ organizationId: org });
const endpointId = id("The webhook endpoint.", "whe_3f9a1c2d4e5b6a7c8d9e0f1a");
const endpointParams = s.object({ organizationId: org, endpointId });
const deliveryParams = s.object({ organizationId: org, endpointId, deliveryId: id("The delivery.", "whe_3f9a1c2d4e5b6a7c8d9e0f1a:evt_inv_1001") });

const COMMON = ["actor_required", "identity_provider_required", "identity_provider_reserved", "actor_token_unsupported", "actor_token_required", "forbidden", "organization_not_found", "integrations_not_configured", "organization_webhooks_not_configured"] as const;
const ENDPOINT_ERRORS = [...COMMON, "webhook_endpoint_not_found", "webhook_url_invalid", "webhook_events_invalid", "webhook_endpoint_limit", "webhook_version_conflict", "webhook_invalid", "integration_event_unknown", "integration_feature_disabled"] as const;

const DELEGATED_NOTE =
  " A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.";

const url = s.string({ min: 8, max: 2048, description: "Where the events are sent. `https` and a public host: a private address, a name that resolves to one and a redirect are refused, and checked again at every send.", example: "https://hooks.customer.example.com/acme" });
const events = s.array(s.string({ min: 1, max: 120, example: "invoice.*" }), { min: 1, max: 100, description: "What it receives: an event type of your catalog (`invoice.paid`), a prefix (`invoice.*`) or everything (`*`)." });

export const WebhookEndpointOut = s.object({
  id: s.string({ max: 200 }),
  organizationId: s.string({ max: 200 }),
  url: s.string({ max: 2048 }),
  description: s.optional(s.string({ max: 300 })),
  events: s.array(s.string({ max: 120 }), { max: 100 }),
  status: s.enum(["enabled", "disabled"] as const),
  disabledReason: s.optional(s.string({ max: 300, description: "`too_many_failures` or `too_many_pending` when the worker switched it off." })),
  disabledAt: s.optional(s.date()),
  consecutiveFailures: s.int({ min: 0, max: Number.MAX_SAFE_INTEGER }),
  lastSuccessAt: s.optional(s.date()),
  lastFailureAt: s.optional(s.date()),
  createdAt: s.date(),
  updatedAt: s.date(),
  createdBy: IdentityOutput,
  version: s.int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
});

export const WebhookDeliveryOut = s.object({
  id: s.string({ max: 300 }),
  seq: s.int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  endpointId: s.string({ max: 200 }),
  eventId: s.string({ max: 200, description: "Also the `webhook-id` the receiver sees, the same on every retry." }),
  eventType: s.string({ max: 120 }),
  status: s.enum(["pending", "delivered", "dead"] as const),
  attempts: s.int({ min: 0, max: Number.MAX_SAFE_INTEGER }),
  createdAt: s.date(),
  availableAt: s.date(),
  deliveredAt: s.optional(s.date()),
  lastError: s.optional(s.string({ max: 500, description: "Sanitized: never the receiver's response body." })),
  lastHttpStatus: s.optional(s.int({ min: 0, max: 999 })),
  lastDurationMs: s.optional(s.int({ min: 0, max: Number.MAX_SAFE_INTEGER })),
});

const CreatedEndpointOut = s.object({
  endpoint: WebhookEndpointOut,
  secret: s.string({ max: 200, description: "`whsec_…`: the key the deliveries are signed with. SHOWN ONLY HERE (and after a rotation): hand it to the receiver, never log it." }),
});

function endpoints(ctx: RouteContext) {
  const delegated = ctx.delegated();
  if (!ctx.config.integrations) throw errors.notImplemented("integrations_not_configured");
  if (!delegated.webhookEndpoints) throw errors.notImplemented("organization_webhooks_not_configured");
  return { service: delegated.webhookEndpoints, actor: delegated.actor };
}

const idCursor = (value: unknown): string | undefined => (typeof value === "object" && value !== null && typeof (value as { after?: unknown }).after === "string" && (value as { after: string }).after.length <= 200 ? (value as { after: string }).after : undefined);
const seqCursor = (value: unknown): number | undefined => {
  const before = (value as { before?: unknown } | null)?.before;
  return typeof before === "number" && Number.isSafeInteger(before) && before > 0 ? before : undefined;
};

export const webhookEndpointRoutes = [
  defineRoute({
    id: "webhookEndpoints.list",
    method: "GET",
    path: "/v1/organizations/:organizationId/webhook-endpoints",
    summary: "List an organization's webhook endpoints",
    description: `Never a secret. Ordered by id.${DELEGATED_NOTE}`,
    scope: "integrations:read",
    delegated: true,
    params: orgParams,
    query: s.object({
      limit: s.optional(s.int({ min: 1, max: 1000, example: 25 })),
      cursor: s.optional(s.string({ min: 1, max: 600, description: "The `nextCursor` of the previous page." })),
      status: s.optional(s.enum(["enabled", "disabled"] as const)),
    }),
    response: pageOf(WebhookEndpointOut),
    organization: ({ params }) => params.organizationId,
    errors: [...ENDPOINT_ERRORS, "invalid_cursor"],
    async handler(ctx, { params, query }) {
      const { service, actor } = endpoints(ctx);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, idCursor);
      const rows = await service.listEndpoints({ actor, organizationId: params.organizationId, limit: limit + 1, ...(after !== undefined ? { after } : {}), ...(query.status !== undefined ? { status: query.status } : {}) });
      return toPage<WebhookEndpoint>(rows, limit, (last) => ({ after: last.id })) as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.create",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints",
    summary: "Register a webhook endpoint for an organization",
    description: `The endpoint receives the events of YOUR catalog (never UNIORA's own) that happen in this organization and only in it. The answer carries the signing \`secret\` once. An organization can hold a limited number of endpoints.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    etag: true,
    status: 201,
    params: orgParams,
    body: s.object({ url, events, description: s.optional(s.string({ min: 1, max: 300, example: "Accounting system" })) }),
    response: CreatedEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = endpoints(ctx);
      const created = await service.createEndpoint({ actor, organizationId: params.organizationId, url: body.url, events: body.events, ...(body.description !== undefined ? { description: body.description } : {}) });
      ctx.setHeader("Location", `/v1/organizations/${encodeURIComponent(params.organizationId)}/webhook-endpoints/${encodeURIComponent(created.endpoint.id)}`);
      ctx.setHeader("ETag", etag(created.endpoint.version));
      return created as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.get",
    method: "GET",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId",
    summary: "Read a webhook endpoint of an organization",
    description: `An endpoint of another organization answers \`webhook_endpoint_not_found\`, like one that does not exist.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:read",
    delegated: true,
    params: endpointParams,
    response: WebhookEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      const endpoint = await service.getEndpoint({ actor, organizationId: params.organizationId, endpointId: params.endpointId });
      if (!endpoint) throw errors.notFound("webhook_endpoint_not_found");
      return withEtag(ctx, endpoint);
    },
  }),

  defineRoute({
    id: "webhookEndpoints.update",
    method: "PATCH",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId",
    summary: "Change a webhook endpoint's URL, events or description",
    description: `Only what is sent changes. A new URL is held to the same rules as a new endpoint. \`description: null\` clears it. Send \`If-Match\` with the version to refuse a stale edit.${DELEGATED_NOTE}`,
    ifMatch: true,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: endpointParams,
    body: s.object({ url: s.optional(url), events: s.optional(events), description: s.optional(s.nullable(s.string({ min: 1, max: 300 }))) }),
    response: WebhookEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = endpoints(ctx);
      const endpoint = await service.updateEndpoint({
        actor,
        organizationId: params.organizationId,
        endpointId: params.endpointId,
        ...(body.url !== undefined ? { url: body.url } : {}),
        ...(body.events !== undefined ? { events: body.events } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...versioned(ctx),
      });
      return withEtag(ctx, endpoint);
    },
  }),

  defineRoute({
    id: "webhookEndpoints.disable",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/disable",
    summary: "Switch a webhook endpoint off",
    description: `Deliveries wait while it is off and are sent when it is switched on again.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: endpointParams,
    response: WebhookEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      return withEtag(ctx, await service.disableEndpoint({ actor, organizationId: params.organizationId, endpointId: params.endpointId }));
    },
  }),

  defineRoute({
    id: "webhookEndpoints.enable",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/enable",
    summary: "Switch a webhook endpoint on",
    description: `Also clears the failures and the reason it was switched off. What waited is sent now.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: endpointParams,
    response: WebhookEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      return withEtag(ctx, await service.enableEndpoint({ actor, organizationId: params.organizationId, endpointId: params.endpointId }));
    },
  }),

  defineRoute({
    id: "webhookEndpoints.rotateSecret",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/rotate-secret",
    summary: "Give a webhook endpoint a new signing secret",
    description: `The new secret signs from now on and is shown once; the old one keeps signing for \`graceSeconds\` (default 24 hours, at most 7 days, \`0\` stops it at once), so the receiver can switch without losing deliveries.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: endpointParams,
    body: s.object({ graceSeconds: s.optional(s.int({ min: 0, max: 7 * 24 * 3600, example: 86400 })) }),
    response: CreatedEndpointOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = endpoints(ctx);
      const rotated = await service.rotateSecret({ actor, organizationId: params.organizationId, endpointId: params.endpointId, ...(body.graceSeconds !== undefined ? { graceSeconds: body.graceSeconds } : {}) });
      ctx.setHeader("ETag", etag(rotated.endpoint.version));
      return rotated as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.delete",
    method: "DELETE",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId",
    summary: "Delete a webhook endpoint",
    description: `Its deliveries go with it. Deleting what does not exist (or belongs to another organization) is \`webhook_endpoint_not_found\`.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: endpointParams,
    response: s.object({ deleted: s.bool() }),
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      await service.deleteEndpoint({ actor, organizationId: params.organizationId, endpointId: params.endpointId });
      return { deleted: true } as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.test",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/test",
    summary: "Send a test event to a webhook endpoint",
    description: `Queues a signed \`webhook.test\` event so the person can check their receiver; the delivery is sent by the worker like any other and shows in the deliveries. Refused while too many deliveries wait.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    status: 201,
    params: endpointParams,
    response: WebhookDeliveryOut,
    organization: ({ params }) => params.organizationId,
    errors: ENDPOINT_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      return (await service.sendTest({ actor, organizationId: params.organizationId, endpointId: params.endpointId })) as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.deliveries",
    method: "GET",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries",
    summary: "List the deliveries of a webhook endpoint",
    description: `Newest first. The stored error is sanitized: never the receiver's response body.${DELEGATED_NOTE}`,
    scope: "integrations:read",
    delegated: true,
    params: endpointParams,
    query: s.object({
      limit: s.optional(s.int({ min: 1, max: 1000, example: 25 })),
      cursor: s.optional(s.string({ min: 1, max: 600, description: "The `nextCursor` of the previous page." })),
      status: s.optional(s.enum(["pending", "delivered", "dead"] as const)),
      eventType: s.optional(s.string({ min: 1, max: 120, example: "invoice.paid" })),
    }),
    response: pageOf(WebhookDeliveryOut),
    organization: ({ params }) => params.organizationId,
    errors: [...ENDPOINT_ERRORS, "invalid_cursor"],
    async handler(ctx, { params, query }) {
      const { service, actor } = endpoints(ctx);
      const limit = pageSize(ctx, query.limit);
      const before = decodeCursor(query.cursor, seqCursor);
      const rows = await service.listDeliveries({
        actor,
        organizationId: params.organizationId,
        endpointId: params.endpointId,
        limit: limit + 1,
        ...(before !== undefined ? { beforeSeq: before } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
        ...(query.eventType !== undefined ? { eventType: query.eventType } : {}),
      });
      return toPage<WebhookDelivery>(rows, limit, (last) => ({ before: last.seq })) as never;
    },
  }),

  defineRoute({
    id: "webhookEndpoints.requeueDelivery",
    method: "POST",
    path: "/v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries/:deliveryId/requeue",
    summary: "Send a failed delivery again",
    description: `Only a \`dead\` delivery can be sent again; it goes back in the queue with its attempts reset.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: deliveryParams,
    response: WebhookDeliveryOut,
    organization: ({ params }) => params.organizationId,
    errors: [...ENDPOINT_ERRORS, "webhook_delivery_not_found"],
    async handler(ctx, { params }) {
      const { service, actor } = endpoints(ctx);
      return (await service.requeueDelivery({ actor, organizationId: params.organizationId, endpointId: params.endpointId, deliveryId: params.deliveryId })) as never;
    },
  }),
];
