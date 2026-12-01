import { randomUUID } from "node:crypto";
import { randomBase62 } from "../api/key.js";
import { createAuthorizationEngine } from "../authorization/engine.js";
import type { AuthorizationEngine, AuthorizationEngineOptions } from "../authorization/engine.js";
import type { Identity } from "../identity/types.js";
import type { OutboxEvent } from "../outbox/types.js";
import type { OutboxRepository } from "../outbox/repository.js";
import type { UnioraStorage } from "../storage/types.js";
import { MAX_WEBHOOK_SECRET_GRACE_SECONDS, assertWebhookId, normalizeWebhookEvents, DEFAULT_MAX_ORGANIZATION_WEBHOOK_ENDPOINTS, MAX_ORGANIZATION_WEBHOOK_ENDPOINTS_CAP } from "../webhook/repository.js";
import type { SearchWebhookDeliveriesOptions, SearchWebhookEndpointsOptions, WebhookStorage, WebhookTransaction } from "../webhook/repository.js";
import { WebhookError } from "../webhook/errors.js";
import { parseWebhookUrl } from "../webhook/network.js";
import type { WebhookUrlPolicy } from "../webhook/network.js";
import { generateWebhookSecret } from "../webhook/signature.js";
import type { WebhookDelivery, WebhookEndpoint } from "../webhook/types.js";
import type { EventCatalogRepository, EventDefinition, SearchEventsOptions } from "./catalog.js";
import { assertEventType } from "./catalog.js";
import { IntegrationError } from "./errors.js";
import { INTEGRATION_PERMISSIONS } from "./permissions.js";
import type { IntegrationPermissionKeys } from "./permissions.js";
import { assertIntegrationId, assertIntegrationIdentity } from "./repository.js";
import type { IntegrationActor } from "./service.js";

export interface OrganizationWebhookServiceOptions {
  /** The endpoints and deliveries (the same storage UNIORA's own dispatcher reads: one worker serves the operator and every organization). */
  webhooks: WebhookStorage;
  /** Where the events of your application are declared: an endpoint can only subscribe to those. */
  catalog: Pick<EventCatalogRepository, "findByType" | "search">;
  /** The organization storage: it answers who may do what, and which functions the organization has. */
  organizations: UnioraStorage;
  engine?: AuthorizationEngineOptions;
  permissions?: Partial<IntegrationPermissionKeys>;
  /** Same meaning as in `createIntegrationService`: without the function nothing is created or switched on; reading, switching off and deleting always work. */
  requiredFeature?: string;
  /**
   * Which URLs an organization may register. Defaults to the safe one: `https` and a public host. This is NOT the policy of UNIORA's
   * operator webhooks: what the operator allows its own receivers (a private network, plain http) is never inherited by a customer.
   * Hand the SAME policy to the dispatcher (`integrations.urlPolicy`), which checks again at every send.
   */
  urlPolicy?: WebhookUrlPolicy;
  limits?: {
    /** Endpoints one organization may hold. Default 10, at most 50. */
    maxEndpoints?: number;
  };
  now?: () => Date;
}

export interface CreatedOrganizationWebhookEndpoint {
  readonly endpoint: WebhookEndpoint;
  /** `whsec_…`. THE ONLY TIME IT IS SHOWN (or after a rotation): no read returns it. Never log it. */
  readonly secret: string;
}

/**
 * What the Owner of an organization (or whoever holds the permission) does with the organization's webhook endpoints, for the screens
 * of YOUR application. Every method names the actor and the organization; an endpoint of another organization answers exactly as one
 * that does not exist. Changes are audited in the organization's own log with the host of the URL, never the URL or the secret.
 */
export interface OrganizationWebhookService {
  createEndpoint(command: IntegrationActor & { url: string; events: readonly string[]; description?: string }): Promise<CreatedOrganizationWebhookEndpoint>;
  updateEndpoint(command: IntegrationActor & { endpointId: string; url?: string; events?: readonly string[]; description?: string | null; expectedVersion?: number }): Promise<WebhookEndpoint>;
  /** Deliveries wait while an endpoint is off and are sent when it is switched on again. */
  disableEndpoint(command: IntegrationActor & { endpointId: string; expectedVersion?: number }): Promise<WebhookEndpoint>;
  enableEndpoint(command: IntegrationActor & { endpointId: string; expectedVersion?: number }): Promise<WebhookEndpoint>;
  /** A new secret signs from now on; the old one keeps signing for `graceSeconds` (default 24 h, at most 7 days, `0` = stop at once). */
  rotateSecret(command: IntegrationActor & { endpointId: string; graceSeconds?: number }): Promise<CreatedOrganizationWebhookEndpoint>;
  deleteEndpoint(command: IntegrationActor & { endpointId: string }): Promise<void>;
  /** Puts a `dead` delivery of the endpoint back in the queue. */
  requeueDelivery(command: IntegrationActor & { endpointId: string; deliveryId: string }): Promise<WebhookDelivery>;
  /** Queues a signed `webhook.test` event for the endpoint, so the Owner can check the receiver. The server runs nothing the Owner wrote. */
  sendTest(command: IntegrationActor & { endpointId: string }): Promise<WebhookDelivery>;

  getEndpoint(command: IntegrationActor & { endpointId: string }): Promise<WebhookEndpoint | null>;
  /** Keyset-paged by `id` (`after`). */
  listEndpoints(command: IntegrationActor & Pick<SearchWebhookEndpointsOptions, "status" | "limit" | "after">): Promise<WebhookEndpoint[]>;
  /** The deliveries of one endpoint of the organization, newest first, keyset-paged by `seq` (`beforeSeq`). The stored error is already sanitized: never a response body. */
  listDeliveries(command: IntegrationActor & { endpointId: string } & Pick<SearchWebhookDeliveriesOptions, "status" | "eventType" | "limit" | "beforeSeq">): Promise<WebhookDelivery[]>;
  /** The events an endpoint can subscribe to, for the screen that creates one. Retired events carry `deprecatedAt`. */
  listEvents(command: IntegrationActor & Pick<SearchEventsOptions, "group" | "limit" | "after">): Promise<EventDefinition[]>;
}

const hostOf = (url: string): string => new URL(url).host;
/** A `webhook.test` is queued at most while this few deliveries wait for the endpoint: the test button cannot flood a receiver. */
const MAX_PENDING_FOR_TEST = 20;

export function createOrganizationWebhookService(options: OrganizationWebhookServiceOptions): OrganizationWebhookService {
  const { webhooks, catalog } = options;
  const permissions: IntegrationPermissionKeys = { ...INTEGRATION_PERMISSIONS, ...options.permissions };
  const now = options.now ?? (() => new Date());
  const engine: AuthorizationEngine = createAuthorizationEngine(options.organizations, options.engine);
  const maxEndpoints = options.limits?.maxEndpoints ?? DEFAULT_MAX_ORGANIZATION_WEBHOOK_ENDPOINTS;
  if (!Number.isInteger(maxEndpoints) || maxEndpoints < 1 || maxEndpoints > MAX_ORGANIZATION_WEBHOOK_ENDPOINTS_CAP) {
    throw new RangeError(`limits.maxEndpoints must be a whole number from 1 to ${MAX_ORGANIZATION_WEBHOOK_ENDPOINTS_CAP}.`);
  }

  async function require(input: IntegrationActor, permission: string, what: string): Promise<void> {
    assertIntegrationIdentity(input.actor, "actor");
    assertIntegrationId(input.organizationId, "organization id");
    if (!(await engine.can({ identity: input.actor, organizationId: input.organizationId, permission }))) {
      throw new IntegrationError(`You are not allowed to ${what} in this organization.`, "integration_forbidden");
    }
  }

  async function requireFeature(organizationId: string): Promise<void> {
    if (options.requiredFeature !== undefined && !(await options.organizations.features.isEnabled(organizationId, options.requiredFeature))) {
      throw new IntegrationError("Integrations are not enabled for this organization.", "integration_feature_disabled");
    }
  }

  /** The endpoint, only if it is this organization's: another's answers exactly like one that does not exist. */
  async function own(input: IntegrationActor & { endpointId: string }, reader: Pick<WebhookTransaction, "endpoints"> = webhooks): Promise<WebhookEndpoint> {
    assertWebhookId(input.endpointId, "endpoint id");
    const endpoint = await reader.endpoints.findById(input.endpointId);
    if (!endpoint || endpoint.organizationId !== input.organizationId) throw new WebhookError(`Webhook endpoint not found: ${input.endpointId}`, "webhook_endpoint_not_found");
    return endpoint;
  }

  /**
   * Every pattern must be about the application's catalog: an exact type that exists, a `group.*` prefix that covers at least one,
   * or `*` (all of the catalog, at the moment of each event). Patterns the endpoint already had are kept even if retired since.
   */
  async function checkEvents(events: readonly string[], already: readonly string[] = []): Promise<string[]> {
    const patterns = normalizeWebhookEvents(events);
    for (const pattern of patterns) {
      if (pattern === "*") continue;
      if (pattern.endsWith(".*")) {
        const prefix = pattern.slice(0, -1);
        const [first] = await catalog.search({ after: prefix, limit: 1 });
        if (!first || !first.type.startsWith(prefix)) throw new IntegrationError(`No event of the catalog starts with "${prefix}".`, "integration_event_unknown");
        continue;
      }
      assertEventType(pattern);
      const definition = await catalog.findByType(pattern);
      if (!definition) throw new IntegrationError(`The event "${pattern}" is not in the catalog.`, "integration_event_unknown");
      if (definition.deprecatedAt !== undefined && !already.includes(pattern)) {
        throw new IntegrationError(`The event "${pattern}" is retired and cannot be subscribed to again.`, "integration_event_unknown");
      }
    }
    return patterns;
  }

  async function audit(tx: WebhookTransaction, input: IntegrationActor, action: string, endpoint: { id: string }, metadata: Record<string, unknown>): Promise<void> {
    // The URL can carry a secret in its path: the trail names the host only.
    await tx.auditLogs.record({ id: randomUUID(), organizationId: input.organizationId, actor: input.actor, action, target: { type: "webhook_endpoint", id: endpoint.id }, metadata });
  }

  async function setStatus(command: IntegrationActor & { endpointId: string; expectedVersion?: number }, status: "enabled" | "disabled"): Promise<WebhookEndpoint> {
    await require(command, permissions.webhooksManage, "manage webhooks");
    if (status === "enabled") await requireFeature(command.organizationId);
    await own(command);
    return webhooks.transaction(async (tx) => {
      const endpoint = await tx.endpoints.setStatus(command.endpointId, status, {
        ...(status === "disabled" ? { reason: "disabled by the organization" } : {}),
        ...(command.expectedVersion !== undefined ? { expectedVersion: command.expectedVersion } : {}),
      });
      await audit(tx, command, status === "enabled" ? "webhook_endpoint.enabled" : "webhook_endpoint.disabled", endpoint, { version: endpoint.version });
      return endpoint;
    });
  }

  return {
    async createEndpoint(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      await requireFeature(command.organizationId);
      const url = parseWebhookUrl(command.url, options.urlPolicy).toString();
      const events = await checkEvents(command.events);
      const secret = generateWebhookSecret();
      const endpoint = await webhooks.transaction(async (tx) => {
        const created = await tx.endpoints.create({
          id: `whe_${randomBase62(16)}`,
          url,
          ...(command.description !== undefined ? { description: command.description } : {}),
          events,
          organizations: [command.organizationId],
          organizationId: command.organizationId,
          maxPerOrganization: maxEndpoints,
          secret,
          createdBy: command.actor,
        });
        await audit(tx, command, "webhook_endpoint.created", created, { host: hostOf(url), events });
        return created;
      });
      return { endpoint, secret };
    },

    async updateEndpoint(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      const before = await own(command);
      const url = command.url !== undefined ? parseWebhookUrl(command.url, options.urlPolicy).toString() : undefined;
      const events = command.events !== undefined ? await checkEvents(command.events, before.events) : undefined;
      if (url !== undefined || (events !== undefined && events.some((event) => !before.events.includes(event)))) await requireFeature(command.organizationId);
      return webhooks.transaction(async (tx) => {
        const endpoint = await tx.endpoints.update(command.endpointId, {
          ...(url !== undefined ? { url } : {}),
          ...(events !== undefined ? { events } : {}),
          ...(command.description !== undefined ? { description: command.description } : {}),
          ...(command.expectedVersion !== undefined ? { expectedVersion: command.expectedVersion } : {}),
        });
        await audit(tx, command, "webhook_endpoint.updated", endpoint, {
          changed: [url !== undefined && "url", events !== undefined && "events", command.description !== undefined && "description"].filter(Boolean),
          ...(url !== undefined ? { host: hostOf(url) } : {}),
          ...(events !== undefined ? { events: endpoint.events } : {}),
          version: endpoint.version,
        });
        return endpoint;
      });
    },

    disableEndpoint: (command) => setStatus(command, "disabled"),
    enableEndpoint: (command) => setStatus(command, "enabled"),

    async rotateSecret(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      await requireFeature(command.organizationId);
      await own(command);
      const grace = command.graceSeconds ?? 24 * 3600;
      if (!Number.isInteger(grace) || grace < 0 || grace > MAX_WEBHOOK_SECRET_GRACE_SECONDS) throw new WebhookError(`graceSeconds is an integer from 0 to ${MAX_WEBHOOK_SECRET_GRACE_SECONDS}.`);
      const secret = generateWebhookSecret();
      const endpoint = await webhooks.transaction(async (tx) => {
        const rotated = await tx.endpoints.rotateSecret(command.endpointId, { secret, ...(grace > 0 ? { previousValidUntil: new Date(now().getTime() + grace * 1000) } : {}) });
        await audit(tx, command, "webhook_endpoint.secret_rotated", rotated, { graceSeconds: grace, version: rotated.version });
        return rotated;
      });
      return { endpoint, secret };
    },

    async deleteEndpoint(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      await own(command);
      await webhooks.transaction(async (tx) => {
        const endpoint = await own(command, tx);
        await tx.endpoints.delete(command.endpointId);
        await audit(tx, command, "webhook_endpoint.deleted", endpoint, { host: hostOf(endpoint.url) });
      });
    },

    async requeueDelivery(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      await requireFeature(command.organizationId);
      await own(command);
      assertWebhookId(command.deliveryId, "delivery id");
      return webhooks.transaction(async (tx) => {
        const before = await tx.deliveries.findById(command.deliveryId);
        // A delivery of another endpoint answers like one that does not exist.
        if (!before || before.endpointId !== command.endpointId) throw new WebhookError(`Webhook delivery not found: ${command.deliveryId}`, "webhook_delivery_not_found");
        if (!(await tx.deliveries.requeue(command.deliveryId, now()))) throw new WebhookError("Only a dead delivery can be sent again.");
        await audit(tx, command, "webhook_delivery.requeued", { id: before.endpointId }, { deliveryId: before.id, eventId: before.eventId });
        return (await tx.deliveries.findById(command.deliveryId))!;
      });
    },

    async sendTest(command) {
      await require(command, permissions.webhooksManage, "manage webhooks");
      await requireFeature(command.organizationId);
      const endpoint = await own(command);
      if ((await webhooks.deliveries.count({ endpointId: endpoint.id, status: "pending", limit: MAX_PENDING_FOR_TEST })) >= MAX_PENDING_FOR_TEST) {
        throw new WebhookError("Too many deliveries are waiting for this endpoint: wait for them to be sent.");
      }
      const at = now();
      const eventId = `evt_test_${randomBase62(12)}`;
      const id = `${endpoint.id}:${eventId}`;
      await webhooks.deliveries.enqueue({ id, endpointId: endpoint.id, eventId, eventType: "webhook.test", organizationId: command.organizationId, eventCreatedAt: at, payload: { message: "This is a test event." } });
      return (await webhooks.deliveries.findById(id))!;
    },

    async getEndpoint(command) {
      await require(command, permissions.webhooksRead, "see webhooks");
      assertWebhookId(command.endpointId, "endpoint id");
      const endpoint = await webhooks.endpoints.findById(command.endpointId);
      return endpoint && endpoint.organizationId === command.organizationId ? endpoint : null;
    },

    async listEndpoints(command) {
      await require(command, permissions.webhooksRead, "see webhooks");
      return webhooks.endpoints.searchByOrganization(command.organizationId, {
        ...(command.status !== undefined ? { status: command.status } : {}),
        ...(command.limit !== undefined ? { limit: command.limit } : {}),
        ...(command.after !== undefined ? { after: command.after } : {}),
      });
    },

    async listDeliveries(command) {
      await require(command, permissions.webhooksRead, "see webhooks");
      await own(command);
      return webhooks.deliveries.search({
        endpointId: command.endpointId,
        ...(command.status !== undefined ? { status: command.status } : {}),
        ...(command.eventType !== undefined ? { eventType: command.eventType } : {}),
        ...(command.limit !== undefined ? { limit: command.limit } : {}),
        ...(command.beforeSeq !== undefined ? { beforeSeq: command.beforeSeq } : {}),
      });
    },

    async listEvents(command) {
      await require(command, permissions.webhooksRead, "see webhooks");
      return catalog.search({
        ...(command.group !== undefined ? { group: command.group } : {}),
        ...(command.limit !== undefined ? { limit: command.limit } : {}),
        ...(command.after !== undefined ? { after: command.after } : {}),
      });
    },
  };
}

/**
 * Records an event of YOUR application for an organization, so the endpoints of that organization that subscribed receive it. Call it
 * with the `outbox` of the SAME transaction that makes the change (`storage.transaction((tx) => publishOrganizationEvent(...tx.outbox))`):
 * if the change rolls back the event never existed, and if it commits the event is delivered at least once.
 *
 * The type must be in your catalog. A repeated `id` is refused (`outbox_event_exists`), so a retried request cannot send twice: derive
 * the id from something your application owns (the invoice id), not from the clock. The payload is at most 16 KB and is seen by the
 * workers and the receivers: no secrets.
 */
export async function publishOrganizationEvent(
  deps: { catalog: Pick<EventCatalogRepository, "findByType">; outbox: Pick<OutboxRepository, "enqueue"> },
  input: { organizationId: string; type: string; payload?: Record<string, unknown>; id?: string },
): Promise<OutboxEvent> {
  assertIntegrationId(input.organizationId, "organization id");
  assertEventType(input.type);
  if (!(await deps.catalog.findByType(input.type))) throw new IntegrationError(`The event "${input.type}" is not in the catalog.`, "integration_event_unknown");
  return deps.outbox.enqueue({
    id: input.id ?? `evt_${randomBase62(20)}`,
    type: input.type,
    organizationId: input.organizationId,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
  });
}
