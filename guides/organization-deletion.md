# Deleting an organization for good

An organization can be **archived** (everybody locked out, data kept) or **deleted**: its row and everything that hangs from it are
removed, and only a minimal record that it existed stays. Use it when a customer leaves and asks for their data to go, or when a
test tenant is no longer needed.

```ts
import { deleteOrganization } from "@uniora/core";

const result = await deleteOrganization(storage, {
  organizationId: "org-acme",
  confirmSlug: "acme",                                // the organization's current slug, typed back
  actor: { provider: "staff", subject: "agent-17" },  // who deletes (required, it is recorded)
  reason: "Customer asked for erasure, ticket 4821",  // required, 1 to 500 characters, kept in the tombstone
  audit: "retain",                                    // required, no default: "retain" or "erase" (see below)
});

result.state;    // "deleted"
result.deletion; // { id, createdAt, deletedAt, deletedBy, reason, audit, removed: { members: 1200, ... } }
```

**It performs no authorization of its own.** Call it from trusted server code: a job of yours, or through the platform scope
([Platform administrators](platform.md)). Never expose it to a request an end user can make without your own permission check.

## Ways to use it

| You are | Use | Who is accountable |
| --- | --- | --- |
| Embedded in your backend (a job, an admin tool) | `deleteOrganization(storage, input, options)` | the `actor` you pass |
| Embedded, with staff who hold platform roles | `platformService.deleteOrganization({ actor, ... })`: needs `platform.organizations.delete`, your `stepUp`, and writes `platform.organization_deletion_started` too | that staff member |
| Express or Next admin app | `platformCommand(service, { command: "deleteOrganization", resolve })` (Express) / `platformCommandRoute(service, { command: "deleteOrganization", ... })` (Next); the refusals come back as 4xx | the signed-in operator |
| Studio (the local admin UI) | **Delete organization** in the organization's header, and **Deleted organizations** for the records and any deletion left half way ([Studio](cli-and-studio.md#studio)) | the Studio operator |
| UNIORA as a separate server | `POST /v1/organizations/:id/delete` (scope `organizations:delete`, a trusted backend) or `POST /v1/platform/organizations/:id/delete` (the operator's own token and a second factor); `uniora.organizations.delete(...)` in `@uniora/client` | the API client, or the operator |

```ts
// Express admin app, behind your own platform authentication
adminApp.post("/admin/organizations/:organizationId/delete", platformCommand(platform, { command: "deleteOrganization", resolve }));
// body: { "confirmSlug": "acme", "reason": "Customer asked for erasure", "audit": "retain" }
```

```ts
// Over HTTP with @uniora/client (a client with the organizations:delete scope and every organization)
const result = await uniora.organizations.delete({ organizationId: "org_acme", confirmSlug: "acme", reason: "Customer asked for erasure", audit: "retain" });
// result.state is "deleted", or "deleting": send the same call again to continue. Read it with uniora.organizations.deletion({ organizationId }).
```

The server works for a part of its request time limit per call, so a large organization answers `deleting` and the same request continues it; the full story, the errors and how to adopt it are in [The server](server.md#deleting-an-organization-for-good).

## What is removed and what stays

Removed: the organization row, its members and their roles, invitations, teams and their memberships, roles, policies, features,
entitlements, support grants, the organization's own [API keys and webhook endpoints](integrations.md) (with the deliveries of those endpoints) and the organization's outbox events (with `erase`).
The keys and endpoints go with the organization row in the final transaction (they hang from it by foreign key): in PostgreSQL, an organization whose endpoints had 1,000,000 deliveries took about 1 s there, locking only its own rows.

Stays:

- **A tombstone** (`organizationDeletions.findDeleted(id)`): the id, when it was created and deleted, who deleted it, the reason, the audit choice and how many
  rows each area lost. It holds **no name and no slug**: those are the business's data.
- **The id is retired**: it can never be used for a new organization (`organization_id_retired`), so a late request, an old token or a stale
  event can never land in somebody else's organization. The slug is free again.
- **The audit trail**, according to `audit` (next section).
- What UNIORA does not own: identity profiles and links are global (a person can belong to other organizations), the operator's webhook endpoints (and the deliveries they already made about this organization's events) and API-client allowlists may still mention the id. Clean those in your own code if your rules require it.

## What happens to the audit trail: `retain` or `erase`

The audit log is append-only and hash-chained, so it cannot just lose rows or be rewritten. You choose, and there is no default on purpose:

| | `audit: "retain"` | `audit: "erase"` |
| --- | --- | --- |
| The organization's audit entries | Stay exactly as they were, with the id as the only link left | Removed, in batches |
| Its outbox events | Stay | Removed (except `organization.deleted`) |
| Final entry `organization.deleted` | In the organization's own trail | A global entry (it names no organization) |
| Use it when | You must keep evidence (finance, security, legal hold) | A privacy law or a contract says the data must go |

With `erase` the chain **still verifies**: each erased entry leaves behind only its position and hash (`uniora.audit_log_erasures`, append-only), which is
enough to link the entry before it with the entry after it, so no hash changes and every external anchor stays valid. Nothing is disabled or rewritten.
`auditLogs.verifyIntegrity()` reports `erased: { entries, unaccounted }`; `unaccounted` counts erasures no tombstone or deletion in progress vouches for, and
anything above 0 makes `ok` false, so somebody removing entries by hand is still caught. The newest entry of the log is never erased (the next one chains from it).

## How it goes, and why it is safe for big organizations

1. **Archive.** The organization is archived through the normal audited path (`organization.status_changed`): everybody is locked out at once, Owner included.
   From the moment the deletion starts, its status cannot change any more (`organization_deleting`), so it cannot be reactivated.
2. **Start.** A job record is written and `organization.deletion_started` is audited.
3. **Empty in batches.** Members, invitations, teams (leaves first), support grants, and with `erase` outbox events and audit entries are removed `batchSize` rows at a time,
   each batch in its own short transaction, so nothing holds a long lock and a business with millions of rows never blocks the others.
4. **Finish in ONE transaction.** The `organization.deleted` audit entry, the `organization.deleted` outbox event, the tombstone and the removal of the
   organization row (everything small hangs from it by foreign key) commit together or not at all.

It is **resumable and idempotent**. If the process dies, or `budgetMs` runs out, call it again with the same input; once it finished, calling it again answers
`deleted` with the same tombstone. Two workers racing on the same organization are fine.

```ts
const result = await deleteOrganization(storage, input, {
  batchSize: 5000,   // rows per batch: default 1000, at most 10000
  budgetMs: 20_000,  // stop starting batches after this long and answer { state: "deleting" } (behind an HTTP request or a job deadline)
  onProgress: ({ area, removed, deletion }) => console.log(area, removed, deletion.removed),
});
if (result.state === "deleting") {
  // Call again later with the same input, or let a janitor do it:
}
```

A janitor that finishes what a crash left half way does not need anybody to retype the confirmation:

```ts
import { resumeOrganizationDeletion } from "@uniora/core";

for (const job of await storage.organizationDeletions.searchInProgress({ limit: 100 })) {
  await resumeOrganizationDeletion(storage, job.organizationId, { budgetMs: 30_000 }); // runs as the person who started it
}
```

Measured on a laptop (batch size 5000): an organization with 1 million members, 1 million outbox events and 270 thousand audit entries is gone from
PostgreSQL in 40 s, the slowest batch taking 167 ms; the same shape on SQLite takes 14 s, the slowest batch 102 ms. See [Performance at scale](performance.md).

## Reading what happened

```ts
await storage.organizationDeletions.findInProgress("org-acme");   // the job, or null
await storage.organizationDeletions.findDeleted("org-acme");      // the tombstone, or null
await storage.organizationDeletions.searchDeleted({ limit: 50, after: last && { at: last.deletedAt, id: last.id } }); // newest first, keyset
await storage.organizationDeletions.searchInProgress({ limit: 50 });                                                    // oldest request first
```

## The database enforces the rules too

The organization table is guarded by triggers, in PostgreSQL and SQLite alike, so a script with SQL access cannot skip the process by accident:

- A row of `organizations` can only be deleted while its deletion is in progress (`organization_delete_refused`).
- The status of an organization being deleted cannot change.
- The id of a deleted organization cannot be inserted again.
- Tombstones and erasure records are append-only.
- An audit entry can be deleted only by retention's pruning, or when an erasure with its exact position and hash is recorded.
- An audit entry can still only name an organization that exists (this used to be a foreign key; it is a trigger now, with the same error), which is what lets the
  row go without touching the log.

## PostgreSQL: who may run an erasing deletion

`uniora.erase_organization_audit(organization_id, limit)` removes the audit entries of an organization whose deletion was started with `erase`. It is
`security definer`, refuses any other organization, and **EXECUTE is revoked from `public`**: grant it only to the role that runs deletions
([Hardening §4](hardening.md), [`least-privilege-roles.sql`](sql/least-privilege-roles.sql)). With `retain` no extra grant is needed.

```sql
grant execute on function uniora.erase_organization_audit(text, integer) to uniora_deleter;
```

## Errors

Over HTTP they are answered as `400` (`organization_confirmation_mismatch`, `organization_deletion_invalid`), `404` (`organization_not_found`, and `organization_deletion_not_found` for the read), `409` (`organization_deletion_conflict`, `organization_deleting`, `organization_not_archived`) and `412` (`organization_version_conflict`, with `If-Match`).

| Code | When |
| --- | --- |
| `organization_not_found` | The organization does not exist (and has no tombstone). |
| `organization_confirmation_mismatch` | `confirmSlug` is not the organization's current slug. Nothing was deleted. |
| `organization_deletion_invalid` | Missing or invalid `reason`, `audit`, `batchSize`, `organizationId` or actor. |
| `organization_deletion_conflict` | It is already being deleted with the other `audit` choice. |
| `organization_version_conflict` | `expectedVersion` was given and the organization changed since it was read. |
| `organization_not_archived` | Low-level `organizationDeletions.begin` on an organization that is not archived (`deleteOrganization` archives it first). |
| `organization_deleting` | `setStatus` on an organization being deleted. |
| `organization_not_deleting` | Low-level `purge` / `complete` on an organization with no deletion in progress. |
| `organization_id_retired` | `organizations.create` with the id of a deleted organization. |

## Writing your own storage

A custom backend implements `organizationDeletions` ([Writing your own storage backend](custom-backend.md)); the conformance suite
(`defineStorageConformance`) covers it, including the checks that need SQL (`deletionProbe`).
