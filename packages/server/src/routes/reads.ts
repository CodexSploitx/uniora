import type { Identity, Membership, Organization, OrganizationCursor, OrganizationStatus, UnioraStorage } from "@uniora/core";
import { createAuditedStorage, MAX_PROFILE_BATCH } from "@uniora/core";
import { ApiError, errors } from "../errors.js";
import type { RouteContext } from "../route.js";
import { defineRoute } from "../route.js";
import { s } from "../schema.js";
import { MEMBER_STATUSES, MemberOut, ORG_STATUSES, OrganizationOut, RoleOut } from "./schemas.js";
import { IdentityOutput, PageQuery, decodeCursor, id, pageOf, pageSize, toPage } from "./common.js";

/** The members as listed, each with the profile the application stored for them (one query for the whole page; none stored = no `profile`). */
async function withProfiles(storage: UnioraStorage, members: Membership[]): Promise<Array<Membership & { profile?: { displayName?: string; email?: string; avatarUrl?: string } }>> {
  if (members.length === 0) return members;
  const stored = await storage.profiles.findMany(members.map((member) => member.identity).slice(0, MAX_PROFILE_BATCH));
  const byIdentity = new Map(stored.map((entry) => [JSON.stringify([entry.identity.provider, entry.identity.subject]), entry]));
  return members.map((member) => {
    const entry = byIdentity.get(JSON.stringify([member.identity.provider, member.identity.subject]));
    if (!entry) return member;
    return {
      ...member,
      profile: {
        ...(entry.displayName !== undefined ? { displayName: entry.displayName } : {}),
        ...(entry.email !== undefined ? { email: entry.email } : {}),
        ...(entry.avatarUrl !== undefined ? { avatarUrl: entry.avatarUrl } : {}),
      },
    };
  });
}

/** The identities whose stored name or e-mail contains `query`, so a text search finds a person by name and not only by id. */
async function profileMatches(storage: UnioraStorage, query: string | undefined): Promise<Identity[] | undefined> {
  if (query === undefined) return undefined;
  const found = await storage.profiles.search({ query });
  return found.length > 0 ? found.map((entry) => entry.identity) : undefined;
}

const PermissionOut = s.object({
  key: s.string({ max: 200 }),
  name: s.optional(s.string({ max: 200 })),
  description: s.optional(s.string({ max: 1000 })),
  group: s.optional(s.string({ max: 200 })),
  implies: s.optional(s.array(s.string({ max: 200 }), { max: 100 })),
});

const FeatureFields = {
  key: s.string({ max: 200 }),
  name: s.string({ max: 200 }),
  description: s.optional(s.string({ max: 1000 })),
  defaultEnabled: s.bool(),
  parentKey: s.optional(s.string({ max: 200 })),
  reason: s.optional(s.string({ max: 500, description: "Why the kill switch (`disableEverywhere`) turned the default off, when it was given. Absent otherwise." })),
  updatedAt: s.optional(s.date({ description: "When the kill switch last turned the default off. Absent if it never did or the default was subsequently turned back on." })),
};
const featureVersion = s.int({ min: 1, max: 999_999_999_999_999, description: "The feature definition's current version. Pass it as If-Match to change the default.", example: 3 });
const FeatureOut = s.object(FeatureFields);
const VersionedFeatureOut = s.object({ ...FeatureFields, version: featureVersion });
const featureParam = s.object({ featureKey: id("The feature's exact catalog key.", "advanced_reports") });

const EffectiveFeatureOut = s.object({
  key: s.string({ max: 200 }),
  enabled: s.bool({ description: "What a check sees: the organization's override, else the default, and every parent on." }),
  reason: s.enum(["enabled", "disabled", "default", "parent_disabled"] as const),
  defaultEnabled: s.bool(),
  parentKey: s.optional(s.string({ max: 200 })),
  blockedBy: s.optional(s.string({ max: 200 })),
  defaultReason: s.optional(s.string({ max: 500, description: "For an organization without an override: why the feature was turned off everywhere (the kill switch's reason), when it was given." })),
  defaultUpdatedAt: s.optional(s.date({ description: "When the kill switch turned the default off, alongside `defaultReason`." })),
});

const AuditEntryOut = s.object({
  id: s.string({ max: 200 }),
  organizationId: s.optional(s.string({ max: 200 })),
  actor: IdentityOutput,
  action: s.string({ max: 200 }),
  target: s.optional(s.object({ type: s.string({ max: 200 }), id: s.string({ max: 200 }) })),
  metadata: s.optional(s.json({ maxDepth: 6, maxNodes: 1000, maxString: 4000 })),
  createdAt: s.date(),
});

const orgParam = s.object({ organizationId: id("The organization.", "org_acme") });
const listQuery = s.object(PageQuery);

/** The organization, or a 404 that looks exactly like "no such organization". The allowlist was already enforced before the handler ran. */
async function requireOrganization(ctx: RouteContext, organizationId: string): Promise<Organization> {
  const organization = await ctx.config.storage.organizations.findById(organizationId);
  if (!organization) throw errors.notFound("organization_not_found");
  return organization;
}

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const stringCursor = (value: unknown): string | undefined => (typeof value === "object" && value !== null && isString((value as { after?: unknown }).after) ? (value as { after: string }).after : undefined);
const momentCursor = (value: unknown): OrganizationCursor | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { createdAt, id: cursorId } = value as { createdAt?: unknown; id?: unknown };
  if (typeof createdAt !== "string" || !isString(cursorId)) return undefined;
  const time = Date.parse(createdAt);
  return Number.isFinite(time) ? { createdAt: new Date(time), id: cursorId } : undefined;
};

const NO_PARAMS_ERRORS = ["invalid_request", "invalid_cursor"] as const;

export const readRoutes = [
  defineRoute({
    id: "organizations.list",
    method: "GET",
    path: "/v1/organizations",
    summary: "List organizations",
    description:
      "Only the organizations this API client may access: all of them for a client with the `*` allowlist, otherwise exactly the ones on its list. Ordered by creation time.",
    scope: "organizations:read",
    query: s.object({ ...PageQuery, status: s.optional(s.enum(ORG_STATUSES)) }),
    response: pageOf(OrganizationOut),
    errors: NO_PARAMS_ERRORS,
    async handler(ctx, { query }) {
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, momentCursor);
      const allowed = ctx.principal.client.organizations;
      let rows: Organization[];
      if (allowed === "*") {
        rows = await ctx.config.storage.organizations.search({
          limit: limit + 1,
          ...(after ? { after } : {}),
          ...(query.q !== undefined ? { query: query.q } : {}),
          ...(query.status !== undefined ? { status: query.status as OrganizationStatus } : {}),
        });
      } else {
        const needle = query.q?.toLowerCase();
        const found = await ctx.config.storage.organizations.findByIds([...allowed]);
        rows = found
          .filter((organization) => (query.status === undefined || organization.status === query.status) && (needle === undefined || organization.name.toLowerCase().includes(needle) || organization.slug.toLowerCase().includes(needle)))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
          .filter((organization) => !after || organization.createdAt.getTime() > after.createdAt.getTime() || (organization.createdAt.getTime() === after.createdAt.getTime() && organization.id > after.id))
          .slice(0, limit + 1);
      }
      return toPage(rows, limit, (last) => ({ createdAt: last.createdAt.toISOString(), id: last.id }));
    },
  }),

  defineRoute({
    id: "organizations.get",
    method: "GET",
    path: "/v1/organizations/:organizationId",
    summary: "Get an organization",
    description: "An organization outside this client's allowlist answers exactly like one that does not exist.",
    scope: "organizations:read",
    params: orgParam,
    response: OrganizationOut,
    organization: ({ params }) => params.organizationId,
    errors: ["organization_not_found"],
    handler: (ctx, { params }) => requireOrganization(ctx, params.organizationId),
  }),

  defineRoute({
    id: "members.list",
    method: "GET",
    path: "/v1/organizations/:organizationId/members",
    summary: "List an organization's members",
    description: "Ordered by member id. `q` matches the identity's subject or provider, and the name or e-mail of the profile the application stored for the person. Each member carries its `profile` when there is one.",
    scope: "organizations:read",
    params: orgParam,
    query: s.object({ ...PageQuery, status: s.optional(s.enum(MEMBER_STATUSES)) }),
    response: pageOf(MemberOut),
    organization: ({ params }) => params.organizationId,
    errors: [...NO_PARAMS_ERRORS, "organization_not_found"],
    async handler(ctx, { params, query }) {
      await requireOrganization(ctx, params.organizationId);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const orIdentities = await profileMatches(ctx.config.storage, query.q);
      const rows = await ctx.config.storage.memberships.search({
        organizationId: params.organizationId,
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
        ...(orIdentities !== undefined ? { orIdentities } : {}),
        ...(query.status !== undefined ? { status: query.status } : {}),
      });
      const page = toPage(rows, limit, (last) => ({ after: last.id }));
      return { ...page, items: await withProfiles(ctx.config.storage, page.items) };
    },
  }),

  defineRoute({
    id: "members.get",
    method: "GET",
    path: "/v1/organizations/:organizationId/members/:membershipId",
    summary: "Get a member",
    description: "A member of another organization answers exactly like one that does not exist. Carries its `profile` when the application stored one.",
    scope: "organizations:read",
    params: s.object({ organizationId: id("The organization.", "org_acme"), membershipId: id("The membership.", "mem_42") }),
    response: MemberOut,
    organization: ({ params }) => params.organizationId,
    errors: ["organization_not_found", "membership_not_found"],
    async handler(ctx, { params }) {
      await requireOrganization(ctx, params.organizationId);
      const member = await ctx.config.storage.memberships.findById(params.membershipId);
      if (!member || member.organizationId !== params.organizationId) throw errors.notFound("membership_not_found");
      return (await withProfiles(ctx.config.storage, [member]))[0]!;
    },
  }),

  defineRoute({
    id: "roles.list",
    method: "GET",
    path: "/v1/organizations/:organizationId/roles",
    summary: "List an organization's roles",
    description: "Ordered by role key. `q` matches the name or the key. A role's permissions are listed by `roles.permissions`.",
    scope: "organizations:read",
    params: orgParam,
    query: listQuery,
    response: pageOf(RoleOut),
    organization: ({ params }) => params.organizationId,
    errors: [...NO_PARAMS_ERRORS, "organization_not_found"],
    async handler(ctx, { params, query }) {
      await requireOrganization(ctx, params.organizationId);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const rows = await ctx.config.storage.roles.search({
        organizationId: params.organizationId,
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
      });
      return toPage(rows, limit, (last) => ({ after: last.key }));
    },
  }),

  defineRoute({
    id: "roles.permissions",
    method: "GET",
    path: "/v1/organizations/:organizationId/roles/:roleId/permissions",
    summary: "List the permissions a role grants",
    description: "Paged, because a role can hold thousands of permissions. Ordered by permission key.",
    scope: "organizations:read",
    params: s.object({ organizationId: id("The organization.", "org_acme"), roleId: id("The role.", "role_sales") }),
    query: listQuery,
    response: pageOf(PermissionOut),
    organization: ({ params }) => params.organizationId,
    errors: [...NO_PARAMS_ERRORS, "organization_not_found", "role_not_found"],
    async handler(ctx, { params, query }) {
      await requireOrganization(ctx, params.organizationId);
      const [role] = await ctx.config.storage.roles.findSummariesByIds([params.roleId]);
      if (!role || role.organizationId !== params.organizationId) throw errors.notFound("role_not_found");
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const rows = await ctx.config.storage.permissions.search({
        grantedToRole: params.roleId,
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
      });
      return toPage(rows, limit, (last) => ({ after: last.key }));
    },
  }),

  defineRoute({
    id: "permissions.list",
    method: "GET",
    path: "/v1/permissions",
    summary: "The permission catalog",
    description: "Every permission the project has registered. The catalog is shared by all organizations; it holds definitions, not who has them.",
    scope: "organizations:read",
    query: listQuery,
    response: pageOf(PermissionOut),
    errors: NO_PARAMS_ERRORS,
    async handler(ctx, { query }) {
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const rows = await ctx.config.storage.permissions.search({
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
      });
      return toPage(rows, limit, (last) => ({ after: last.key }));
    },
  }),

  defineRoute({
    id: "features.list",
    method: "GET",
    path: "/v1/features",
    summary: "The feature catalog",
    description: "Every feature the project has registered, with its default and parent. What an organization has unlocked is `organizations.features`.",
    scope: "organizations:read",
    query: listQuery,
    response: pageOf(FeatureOut),
    errors: NO_PARAMS_ERRORS,
    async handler(ctx, { query }) {
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const rows = await ctx.config.storage.features.search({
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
      });
      return toPage(rows, limit, (last) => ({ after: last.key }));
    },
  }),

  defineRoute({
    id: "features.get",
    method: "GET",
    path: "/v1/features/:featureKey",
    summary: "Read a feature definition",
    description: "Read the definition for an exact catalog key and its current version. Use its ETag as If-Match to update the default.",
    scope: "organizations:read",
    params: featureParam,
    response: VersionedFeatureOut,
    etag: true,
    errors: ["feature_unknown", "feature_defaults_unsupported"],
    async handler(ctx, { params }) {
      const { features } = ctx.config.storage;
      if (!features.findByKey) throw errors.notImplemented("feature_defaults_unsupported");
      const feature = await features.findByKey(params.featureKey);
      if (!feature) throw errors.notFound("feature_unknown");
      ctx.setHeader("ETag", `"${feature.version}"`);
      return feature;
    },
  }),

  defineRoute({
    id: "features.setDefault",
    method: "PATCH",
    path: "/v1/features/:featureKey/default",
    summary: "Change the default of a feature",
    description: "Change what organizations without an override receive. Explicit overrides and the parent relationship stay intact. Turning the default on clears the kill-switch reason and date. The supplied version must still be current, even if the request sets the same value. Every successful write returns a new version and is audited.",
    scope: "features:write",
    write: true,
    allOrganizations: true,
    ifMatch: "required",
    etag: true,
    params: featureParam,
    body: s.object({ defaultEnabled: s.bool({ description: "Whether organizations without an override get the feature, subject to its parent.", example: true }) }),
    response: VersionedFeatureOut,
    errors: ["feature_unknown", "feature_definition_version_conflict", "feature_defaults_unsupported"],
    async handler(ctx, { params, body }) {
      const app = ctx.application();
      const storage = createAuditedStorage(app.storage, { actor: app.principal });
      if (!storage.features.setDefault) throw errors.notImplemented("feature_defaults_unsupported");
      const feature = await storage.features.setDefault(params.featureKey, body.defaultEnabled, { expectedVersion: ctx.ifMatch! });
      ctx.setHeader("ETag", `"${feature.version}"`);
      return feature;
    },
  }),

  defineRoute({
    id: "organizations.features",
    method: "GET",
    path: "/v1/organizations/:organizationId/features",
    summary: "What an organization has unlocked",
    description: "The effective state of each feature (the override, else the default, and every parent on) and why. Paged by feature key.",
    scope: "organizations:read",
    params: orgParam,
    query: listQuery,
    response: pageOf(EffectiveFeatureOut),
    organization: ({ params }) => params.organizationId,
    errors: [...NO_PARAMS_ERRORS, "organization_not_found"],
    async handler(ctx, { params, query }) {
      await requireOrganization(ctx, params.organizationId);
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, stringCursor);
      const definitions = await ctx.config.storage.features.search({
        limit: limit + 1,
        ...(after !== undefined ? { after } : {}),
        ...(query.q !== undefined ? { query: query.q } : {}),
      });
      const keys = definitions.slice(0, limit).map((definition) => definition.key);
      const effective = keys.length > 0 ? await ctx.config.storage.features.listEffective(params.organizationId, { keys }) : [];
      const byKey = new Map(effective.map((feature) => [feature.key, feature]));
      const rows = definitions.map((definition) => {
        const feature = byKey.get(definition.key);
        if (!feature && definitions.indexOf(definition) < limit) throw new ApiError(500, "internal_error", { detail: `no effective state for feature ${definition.key}` });
        return feature ?? { key: definition.key, enabled: false, reason: "default" as const, defaultEnabled: definition.defaultEnabled };
      });
      return toPage(rows, limit, (last) => ({ after: last.key }));
    },
  }),

  defineRoute({
    id: "audit.list",
    method: "GET",
    path: "/v1/organizations/:organizationId/audit-log",
    summary: "An organization's audit log",
    description: "Newest first. Paged with a keyset cursor, so new entries never make a page skip or repeat rows.",
    scope: "audit:read",
    params: orgParam,
    query: s.object({ limit: PageQuery.limit, cursor: PageQuery.cursor }),
    response: pageOf(AuditEntryOut),
    organization: ({ params }) => params.organizationId,
    errors: [...NO_PARAMS_ERRORS, "organization_not_found"],
    async handler(ctx, { params, query }) {
      await requireOrganization(ctx, params.organizationId);
      const limit = pageSize(ctx, query.limit);
      const before = decodeCursor(query.cursor, momentCursor);
      const rows = await ctx.config.storage.auditLogs.listByOrganization(params.organizationId, { limit: limit + 1, ...(before ? { before } : {}) });
      return toPage(rows, limit, (last) => ({ createdAt: last.createdAt.toISOString(), id: last.id }));
    },
  }),
];
