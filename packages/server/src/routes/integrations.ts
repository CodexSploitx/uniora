import { randomBase62 } from "@uniora/core";
import type { EventDefinition, OrganizationKey, ScopeDefinition } from "@uniora/core";
import { clientMayAccessOrganization, organizationKeyCursor, publishOrganizationEvent } from "@uniora/core";
import { errors } from "../errors.js";
import type { RouteContext } from "../route.js";
import { defineRoute } from "../route.js";
import { s } from "../schema.js";
import { IdentityOutput, decodeCursor, encodeCursor, id, pageOf, pageSize, toPage } from "./common.js";
import { etag, versioned, withEtag } from "./delegated.js";

const org = id("The organization.", "org_acme");
const orgParams = s.object({ organizationId: org });
const keyParams = s.object({ organizationId: org, keyId: id("The key (its public id, the 16 characters after your prefix).", "k3Jd9s0Qw8Lm2Zx1") });

const COMMON = ["actor_required", "identity_provider_required", "identity_provider_reserved", "actor_token_unsupported", "actor_token_required", "forbidden", "organization_not_found", "integrations_not_configured"] as const;
const KEY_ERRORS = [...COMMON, "organization_key_not_found", "organization_key_invalid", "organization_key_limit", "organization_key_version_conflict", "integration_scope_unknown", "integration_scope_deprecated", "integration_scope_not_grantable", "integration_feature_disabled"] as const;

const DELEGATED_NOTE =
  " A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.";

const scopeKey = s.string({ min: 3, max: 100, description: "A scope of your catalog (`resource:action`).", example: "invoices:read" });

export const ScopeOut = s.object({
  key: s.string({ max: 100, example: "invoices:write" }),
  description: s.string({ max: 300 }),
  group: s.optional(s.string({ max: 100 })),
  sensitive: s.bool({ description: "Informative: a screen may warn before giving it." }),
  requiresPermission: s.optional(s.string({ max: 200, description: "The ceiling: whoever gives this scope to a key must hold this permission in the organization." })),
  implies: s.array(s.string({ max: 100 }), { max: 20, description: "Scopes a key holding this one holds too." }),
  deprecatedAt: s.optional(s.date({ description: "Retired: it cannot be given again, and keys that already hold it keep it." })),
  createdAt: s.date(),
  updatedAt: s.date(),
});

export const EventOut = s.object({
  type: s.string({ max: 120, example: "invoice.paid" }),
  description: s.string({ max: 300 }),
  group: s.optional(s.string({ max: 100 })),
  deprecatedAt: s.optional(s.date()),
  createdAt: s.date(),
  updatedAt: s.date(),
});

export const OrganizationKeyOut = s.object({
  id: s.string({ max: 200 }),
  organizationId: s.string({ max: 200 }),
  name: s.string({ max: 100 }),
  scopes: s.array(s.string({ max: 100 }), { max: 50, description: "As given. The key also holds what these scopes imply." }),
  hint: s.string({ max: 4, description: "The last four characters of the key, to recognize it. The key itself is never shown again." }),
  createdAt: s.date(),
  createdBy: IdentityOutput,
  updatedAt: s.date(),
  expiresAt: s.optional(s.date()),
  revokedAt: s.optional(s.date()),
  revokedBy: s.optional(IdentityOutput),
  lastUsedAt: s.optional(s.date({ description: "Refreshed at most every five minutes." })),
  rotatedFromId: s.optional(s.string({ max: 200, description: "The key this one replaced." })),
  version: s.int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
});

const CreatedKeyOut = s.object({
  key: OrganizationKeyOut,
  token: s.string({ max: 200, description: "THE WHOLE KEY. It is shown only in this answer and cannot be recovered: show it to the person once, never log it." }),
});

const RotatedKeyOut = s.object({
  key: OrganizationKeyOut,
  token: s.string({ max: 200, description: "The new key, shown only here." }),
  previous: OrganizationKeyOut,
});

const scopesBody = s.array(scopeKey, { min: 1, max: 50, description: "1 to 50 scopes of your catalog." });

function requireIntegrations(ctx: RouteContext): void {
  if (!ctx.config.integrations) throw errors.notImplemented("integrations_not_configured");
}

function keys(ctx: RouteContext) {
  const service = ctx.delegated().keys;
  if (!service) throw errors.notImplemented("integrations_not_configured");
  return { service, actor: ctx.delegated().actor };
}

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const afterString = (value: unknown): string | undefined => (typeof value === "object" && value !== null && isString((value as { after?: unknown }).after) ? (value as { after: string }).after : undefined);
const keyCursor = (value: unknown): { createdAt: Date; id: string } | undefined => {
  const v = value as { at?: unknown; id?: unknown } | null;
  if (typeof v !== "object" || v === null || typeof v.at !== "string" || !isString(v.id)) return undefined;
  const at = new Date(v.at);
  return Number.isNaN(at.getTime()) ? undefined : { createdAt: at, id: v.id };
};

const CatalogQuery = {
  limit: s.optional(s.int({ min: 1, max: 1000, description: "Items per page. At most the server's maximum.", example: 25 })),
  cursor: s.optional(s.string({ min: 1, max: 600, description: "The `nextCursor` of the previous page." })),
  group: s.optional(s.string({ min: 1, max: 100, description: "Only this group." })),
} as const;

export const integrationRoutes = [
  defineRoute({
    id: "integrations.scopes.list",
    method: "GET",
    path: "/v1/integration/scopes",
    summary: "List the scopes your application declared",
    description: "The catalog of scopes an organization's API key can hold (declared by your application with `integrations.scopes.register`, not through the API). Ordered by key.",
    scope: "integrations:read",
    query: s.object(CatalogQuery),
    response: pageOf(ScopeOut),
    errors: ["invalid_cursor", "integrations_not_configured"],
    async handler(ctx, { query }) {
      requireIntegrations(ctx);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, afterString);
      const rows = await ctx.application().integrations!.storage.scopes.search({ limit: limit + 1, ...(after !== undefined ? { after } : {}), ...(query.group !== undefined ? { group: query.group } : {}) });
      return toPage<ScopeDefinition>(rows, limit, (last) => ({ after: last.key })) as never;
    },
  }),

  defineRoute({
    id: "integrations.events.list",
    method: "GET",
    path: "/v1/integration/events",
    summary: "List the events your application declared",
    description: "The event types an organization's webhook endpoint can subscribe to (declared by your application, not through the API). Ordered by type.",
    scope: "integrations:read",
    query: s.object(CatalogQuery),
    response: pageOf(EventOut),
    errors: ["invalid_cursor", "integrations_not_configured"],
    async handler(ctx, { query }) {
      requireIntegrations(ctx);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, afterString);
      const rows = await ctx.application().integrations!.storage.events.search({ limit: limit + 1, ...(after !== undefined ? { after } : {}), ...(query.group !== undefined ? { group: query.group } : {}) });
      return toPage<EventDefinition>(rows, limit, (last) => ({ after: last.type })) as never;
    },
  }),

  defineRoute({
    id: "organizationKeys.list",
    method: "GET",
    path: "/v1/organizations/:organizationId/api-keys",
    summary: "List an organization's API keys",
    description: `Newest first. Never a secret: only the \`hint\`. \`state\` is \`active\` (not revoked, not expired) or \`inactive\`.${DELEGATED_NOTE}`,
    scope: "integrations:read",
    delegated: true,
    params: orgParams,
    query: s.object({ limit: CatalogQuery.limit, cursor: CatalogQuery.cursor, state: s.optional(s.enum(["active", "inactive"] as const)) }),
    response: pageOf(OrganizationKeyOut),
    organization: ({ params }) => params.organizationId,
    errors: [...KEY_ERRORS, "invalid_cursor"],
    async handler(ctx, { params, query }) {
      const { service, actor } = keys(ctx);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, keyCursor);
      const rows = await service.listKeys({ actor, organizationId: params.organizationId, limit: limit + 1, ...(after !== undefined ? { after } : {}), ...(query.state !== undefined ? { state: query.state } : {}) });
      return toPage<OrganizationKey>(rows, limit, (last) => {
        const cursor = organizationKeyCursor(last);
        return { at: cursor.createdAt.toISOString(), id: cursor.id };
      }) as never;
    },
  }),

  defineRoute({
    id: "organizationKeys.create",
    method: "POST",
    path: "/v1/organizations/:organizationId/api-keys",
    summary: "Create an API key for an organization",
    description: `The key is bound to this organization and starts with your prefix. The answer carries it once as \`token\`: only its SHA-256 is stored. Every scope must be in your catalog, not retired, and a scope with a \`requiresPermission\` ceiling needs the user to hold that permission. The organization can have a limited number of active keys.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    ifMatch: false,
    etag: true,
    status: 201,
    params: orgParams,
    body: s.object({
      name: s.string({ min: 1, max: 100, description: "What the key is for, for the person who looks at the list.", example: "Accounting export" }),
      scopes: scopesBody,
      expiresAt: s.optional(s.date({ description: "When it stops working. At most five years ahead; omit for no expiry." })),
    }),
    response: CreatedKeyOut,
    organization: ({ params }) => params.organizationId,
    errors: KEY_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = keys(ctx);
      const created = await service.createKey({ actor, organizationId: params.organizationId, name: body.name, scopes: body.scopes, ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}) });
      ctx.setHeader("Location", `/v1/organizations/${encodeURIComponent(params.organizationId)}/api-keys/${encodeURIComponent(created.key.id)}`);
      ctx.setHeader("ETag", etag(created.key.version));
      return created as never;
    },
  }),

  defineRoute({
    id: "organizationKeys.get",
    method: "GET",
    path: "/v1/organizations/:organizationId/api-keys/:keyId",
    summary: "Read an API key of an organization",
    description: `A key of another organization answers \`organization_key_not_found\`, like one that does not exist.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:read",
    delegated: true,
    params: keyParams,
    response: OrganizationKeyOut,
    organization: ({ params }) => params.organizationId,
    errors: KEY_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = keys(ctx);
      const key = await service.getKey({ actor, organizationId: params.organizationId, keyId: params.keyId });
      if (!key) throw errors.notFound("organization_key_not_found");
      return withEtag(ctx, key);
    },
  }),

  defineRoute({
    id: "organizationKeys.update",
    method: "PATCH",
    path: "/v1/organizations/:organizationId/api-keys/:keyId",
    summary: "Change an API key's name, scopes or expiry",
    description: `Only what is sent changes. Widening the scopes is checked like creating (catalog, ceiling); narrowing only needs the manage permission. \`expiresAt: null\` removes the expiry. A revoked key cannot be changed. Send \`If-Match\` with the version to refuse a stale edit.${DELEGATED_NOTE}`,
    ifMatch: true,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: keyParams,
    body: s.object({
      name: s.optional(s.string({ min: 1, max: 100 })),
      scopes: s.optional(scopesBody),
      expiresAt: s.optional(s.nullable(s.date({ description: "`null` removes the expiry." }))),
    }),
    response: OrganizationKeyOut,
    organization: ({ params }) => params.organizationId,
    errors: KEY_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = keys(ctx);
      const key = await service.updateKey({
        actor,
        organizationId: params.organizationId,
        keyId: params.keyId,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.scopes !== undefined ? { scopes: body.scopes } : {}),
        ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
        ...versioned(ctx),
      });
      return withEtag(ctx, key);
    },
  }),

  defineRoute({
    id: "organizationKeys.rotate",
    method: "POST",
    path: "/v1/organizations/:organizationId/api-keys/:keyId/rotate",
    summary: "Replace an API key with a new one, without downtime",
    description: `The new key has the same name, scopes and expiry rules and works from now on; the old one keeps working for \`graceSeconds\` (default 24 hours, at most 7 days; \`0\` revokes it at once). The old key counts as active during the grace, so the organization may hold one key more than its limit meanwhile. The new key is shown once as \`token\`.${DELEGATED_NOTE}`,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    status: 201,
    params: keyParams,
    body: s.object({ graceSeconds: s.optional(s.int({ min: 0, max: 7 * 24 * 3600, description: "How long the old key keeps working.", example: 86400 })) }),
    response: RotatedKeyOut,
    organization: ({ params }) => params.organizationId,
    errors: KEY_ERRORS,
    async handler(ctx, { params, body }) {
      const { service, actor } = keys(ctx);
      const rotated = await service.rotateKey({ actor, organizationId: params.organizationId, keyId: params.keyId, ...(body.graceSeconds !== undefined ? { graceSeconds: body.graceSeconds } : {}) });
      ctx.setHeader("Location", `/v1/organizations/${encodeURIComponent(params.organizationId)}/api-keys/${encodeURIComponent(rotated.key.id)}`);
      return rotated as never;
    },
  }),

  defineRoute({
    id: "organizationKeys.revoke",
    method: "POST",
    path: "/v1/organizations/:organizationId/api-keys/:keyId/revoke",
    summary: "Revoke an API key",
    description: `Idempotent: a revoked key is returned as it is. It stops working on the next request.${DELEGATED_NOTE}`,
    etag: true,
    scope: "integrations:write",
    delegated: true,
    verifiedActorOnly: true,
    params: keyParams,
    response: OrganizationKeyOut,
    organization: ({ params }) => params.organizationId,
    errors: KEY_ERRORS,
    async handler(ctx, { params }) {
      const { service, actor } = keys(ctx);
      return withEtag(ctx, await service.revokeKey({ actor, organizationId: params.organizationId, keyId: params.keyId }));
    },
  }),

  defineRoute({
    id: "organizationKeys.verify",
    method: "POST",
    path: "/v1/organization-api-keys/verify",
    summary: "Check an API key that one of your customers sent you",
    description:
      "For the application that keeps its own API behind UNIORA: send the key from the `Authorization` header of your customer's request and learn which organization it belongs to and what it may do. " +
      "Always `200`: `valid: false` for anything wrong (malformed, unknown, wrong secret, revoked, expired, organization not active, integrations closed, or an organization this API client may not reach), with no hint of which. " +
      "Use `organizationId` from the answer and nothing the customer's request says about it. Needs a client with the organization.",
    scope: "organization-keys:verify",
    body: s.object({ key: s.string({ min: 1, max: 500, description: "The key exactly as the customer sent it (without `Bearer `).", example: "acme_live_k3Jd9s0Qw8Lm2Zx1_…" }) }),
    response: s.object({
      valid: s.bool(),
      organizationId: s.optional(s.string({ max: 200 })),
      keyId: s.optional(s.string({ max: 200 })),
      scopes: s.optional(s.array(s.string({ max: 100 }), { max: 1000, description: "The scopes of the key plus everything they imply." })),
    }),
    errors: ["integrations_not_configured"],
    async handler(ctx, { body }) {
      requireIntegrations(ctx);
      const principal = await ctx.application().integrations!.authenticator.authenticate(body.key);
      // An organization this API client may not reach is answered exactly like a key that does not exist.
      if (!principal || !clientMayAccessOrganization(ctx.principal.client, principal.organizationId)) return { valid: false } as never;
      return { valid: true, organizationId: principal.organizationId, keyId: principal.key.id, scopes: [...principal.scopes] } as never;
    },
  }),

  defineRoute({
    id: "events.publish",
    method: "POST",
    path: "/v1/organizations/:organizationId/events",
    summary: "Record an event of your application for an organization",
    description:
      "The webhook endpoints of that organization that subscribed receive it (signed, with retries). The type must be in your catalog. The `id` makes it idempotent: send the same id again and you get `event_exists` and nothing is sent twice, so derive it from something you own (the invoice id), not from the clock. The payload is at most 16 KB and is seen by the receivers: no secrets.",
    scope: "events:publish",
    status: 201,
    params: orgParams,
    body: s.object({
      type: s.string({ min: 3, max: 120, description: "An event type of your catalog.", example: "invoice.paid" }),
      id: s.optional(s.string({ min: 1, max: 200, description: "Your own id for the event, for idempotency. Generated when omitted.", example: "evt_inv_1001" })),
      payload: s.optional(s.record(s.json({ maxDepth: 4, maxNodes: 500, maxString: 2000 }), { maxKeys: 100, keyPattern: /^[^\u0000-\u001f]{1,100}$/ })),
    }),
    response: s.object({ id: s.string({ max: 200 }), type: s.string({ max: 120 }), organizationId: s.string({ max: 200 }), createdAt: s.date() }),
    organization: ({ params }) => params.organizationId,
    errors: ["integrations_not_configured", "organization_not_found", "integration_event_unknown", "integration_event_invalid", "event_exists"],
    async handler(ctx, { params, body }) {
      requireIntegrations(ctx);
      if (!(await ctx.config.storage.organizations.findById(params.organizationId))) throw errors.notFound("organization_not_found");
      const { storage, integrations } = { storage: ctx.application().storage, integrations: ctx.application().integrations! };
      // The catalog lookup and the outbox write; the id repeats as `event_exists` (409) so a retry is harmless.
      const event = await publishOrganizationEvent(
        { catalog: integrations.storage.events, outbox: storage.outbox },
        { organizationId: params.organizationId, type: body.type, id: body.id ?? `evt_${randomBase62(20)}`, ...(body.payload !== undefined ? { payload: body.payload } : {}) },
      ).catch((error: unknown) => {
        if ((error as { code?: string }).code === "outbox_event_exists") throw errors.conflict("event_exists");
        throw error;
      });
      return event as never;
    },
  }),
];
