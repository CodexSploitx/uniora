import type { DeletedOrganization, OrganizationDeletion, OrganizationDeletionAudit, OrganizationDeletionCursor } from "@uniora/core";
import { ORGANIZATION_DELETION_AUDIT_MODES, deleteOrganization } from "@uniora/core";
import { errors } from "../errors.js";
import type { RouteContext } from "../route.js";
import { defineRoute } from "../route.js";
import { s } from "../schema.js";
import { IdentityOutput, PageQuery, decodeCursor, id, pageOf, pageSize, toPage } from "./common.js";

const orgParam = s.object({ organizationId: id("The organization.", "org_acme") });
const count = (description: string) => s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description });

export const DeletionOut = s.object(
  {
    state: s.enum(["deleting", "deleted"] as const, { description: "`deleting`: archived for good and being emptied, call again with the same request to continue. `deleted`: it is gone and only this record remains." }),
    organizationId: s.string({ max: 200 }),
    requestedBy: IdentityOutput,
    reason: s.string({ max: 500 }),
    audit: s.enum(ORGANIZATION_DELETION_AUDIT_MODES, { description: "What happens to the organization's audit trail: `retain` keeps it, `erase` removes it while the chain keeps verifying." }),
    requestedAt: s.optional(s.date({ description: "When the deletion was requested. Present while `deleting`." })),
    createdAt: s.optional(s.date({ description: "When the organization was created. Present once `deleted`." })),
    deletedAt: s.optional(s.date({ description: "When it was deleted. Present once `deleted`." })),
    removed: s.object(
      {
        members: count("Memberships removed so far."),
        invitations: count("Invitations removed so far."),
        teams: count("Teams removed so far."),
        supportGrants: count("Support grants removed so far."),
        outboxEvents: count("Outbox events removed so far (only with `erase`)."),
        auditEntries: count("Audit entries erased so far (only with `erase`)."),
      },
      { description: "How many rows each batched area lost. Everything small (roles, policies, features, ...) goes with the organization row and is not counted." },
    ),
  },
  { description: "A deletion in progress, or the tombstone of a finished one. It never carries the organization's name or slug." },
);

type Deletion = OrganizationDeletion | DeletedOrganization;
const isTombstone = (value: Deletion): value is DeletedOrganization => "deletedAt" in value;

/** The one shape a deletion is answered with, from the domain object (dates) or from a platform command's JSON (strings). */
export function toDeletionOut(deletion: Deletion) {
  const common = { reason: deletion.reason, audit: deletion.audit, removed: deletion.removed };
  if (isTombstone(deletion)) {
    return { state: "deleted" as const, organizationId: deletion.id, requestedBy: deletion.deletedBy, ...common, createdAt: deletion.createdAt, deletedAt: deletion.deletedAt };
  }
  return { state: "deleting" as const, organizationId: deletion.organizationId, requestedBy: deletion.requestedBy, ...common, requestedAt: deletion.requestedAt };
}

/** A request ends at `requestTimeoutMs`: leave room for the last batch and the final transaction, and let the caller continue with the same request. */
export const deletionBudgetMs = (ctx: RouteContext): number => Math.max(250, Math.floor(ctx.config.limits.requestTimeoutMs * 0.6));

export const DELETION_BODY = s.object({
  confirmSlug: s.string({ min: 1, max: 200, description: "The organization's CURRENT slug, typed back. A different one refuses the request and deletes nothing.", example: "acme-motors" }),
  reason: s.string({ min: 1, max: 500, description: "Why. Required; kept in the tombstone and in the audit log.", example: "Customer asked for erasure, ticket 4821" }),
  audit: s.enum(ORGANIZATION_DELETION_AUDIT_MODES, { description: "What happens to the organization's audit trail. No default: `retain` keeps its entries exactly as they were, `erase` removes them without breaking the hash chain." }),
});

const momentCursor = (value: unknown): OrganizationDeletionCursor | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { at, id: cursorId } = value as { at?: unknown; id?: unknown };
  if (typeof at !== "string" || typeof cursorId !== "string" || cursorId.length === 0 || cursorId.length > 200) return undefined;
  const time = Date.parse(at);
  return Number.isFinite(time) ? { at: new Date(time), id: cursorId } : undefined;
};

const NOTE =
  " Deleting needs a client that may reach every organization. Nothing in this call authorizes the person behind it: it is for your own trusted backend or job, which decides who may delete.";

export const deletionRoutes = [
  defineRoute({
    id: "organizations.delete",
    method: "POST",
    path: "/v1/organizations/:organizationId/delete",
    summary: "Delete an organization for good",
    description: `Archives the organization (everybody is locked out, and it can never be reactivated), removes it in short batches and leaves only a tombstone without name or slug; its id is never reused. \`audit\` is required: \`retain\` keeps the organization's audit entries, \`erase\` removes them while the hash chain keeps verifying. The call works for a part of the server's request time limit and then answers \`state: "deleting"\`: send the SAME request again to continue (it is idempotent, and answers \`state: "deleted"\` with the tombstone once finished). \`If-Match\` refuses a stale copy of the organization when the deletion starts.${NOTE}`,
    scope: "organizations:delete",
    allOrganizations: true,
    write: true,
    ifMatch: true,
    params: orgParam,
    body: DELETION_BODY,
    response: DeletionOut,
    errors: ["organization_not_found", "organization_confirmation_mismatch", "organization_deletion_invalid", "organization_deletion_conflict", "organization_version_conflict"],
    async handler(ctx, { params, body }) {
      const app = ctx.application();
      const result = await deleteOrganization(
        app.storage,
        { organizationId: params.organizationId, confirmSlug: body.confirmSlug, actor: app.principal, reason: body.reason, audit: body.audit as OrganizationDeletionAudit, ...(ctx.ifMatch !== undefined ? { expectedVersion: ctx.ifMatch } : {}) },
        { budgetMs: deletionBudgetMs(ctx) },
      );
      return toDeletionOut(result.deletion);
    },
  }),

  defineRoute({
    id: "organizations.deletion",
    method: "GET",
    path: "/v1/organizations/:organizationId/deletion",
    summary: "Read the deletion of an organization",
    description: `The deletion in progress (\`state: "deleting"\`) or the tombstone of a finished one (\`state: "deleted"\`); \`organization_deletion_not_found\` when this organization was never deleted. Needs a client that may reach every organization, because a deleted organization is on nobody's allowlist.`,
    scope: "organizations:read",
    allOrganizations: true,
    params: orgParam,
    response: DeletionOut,
    errors: ["organization_deletion_not_found"],
    async handler(ctx, { params }) {
      const { organizationDeletions } = ctx.config.storage;
      const found = (await organizationDeletions.findInProgress(params.organizationId)) ?? (await organizationDeletions.findDeleted(params.organizationId));
      if (!found) throw errors.notFound("organization_deletion_not_found");
      return toDeletionOut(found);
    },
  }),

  defineRoute({
    id: "organizations.deletions",
    method: "GET",
    path: "/v1/organization-deletions",
    summary: "List deleted organizations or deletions in progress",
    description: `\`state=deleted\` (the default) lists tombstones, newest first; \`state=deleting\` lists the deletions in progress, oldest request first, for a janitor that continues what a crash left half way (repeat the \`organizations.delete\` call of each). Keyset paged. Needs a client that may reach every organization.`,
    scope: "organizations:read",
    allOrganizations: true,
    query: s.object({ limit: PageQuery.limit, cursor: PageQuery.cursor, state: s.optional(s.enum(["deleting", "deleted"] as const, { description: "Default `deleted`." })) }),
    response: pageOf(DeletionOut),
    errors: ["invalid_cursor"],
    async handler(ctx, { query }) {
      const limit = pageSize(ctx, query.limit);
      const after = decodeCursor(query.cursor, momentCursor);
      const { organizationDeletions } = ctx.config.storage;
      if (query.state === "deleting") {
        const rows = await organizationDeletions.searchInProgress({ limit: limit + 1, ...(after ? { after } : {}) });
        const page = toPage(rows, limit, (last) => ({ at: last.requestedAt.toISOString(), id: last.organizationId }));
        return { items: page.items.map(toDeletionOut), nextCursor: page.nextCursor };
      }
      const rows = await organizationDeletions.searchDeleted({ limit: limit + 1, ...(after ? { after } : {}) });
      const page = toPage(rows, limit, (last) => ({ at: last.deletedAt.toISOString(), id: last.id }));
      return { items: page.items.map(toDeletionOut), nextCursor: page.nextCursor };
    },
  }),
];
