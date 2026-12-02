# Integrations: API keys and scopes for each organization

Your product may sell "access by API" to each customer: the Owner of an organization creates keys for their own systems, the keys carry
permissions of **your** domain (`invoices:read`, not `members:write`), and later they register webhooks that receive the events of their
business. UNIORA already has the hard parts for its own use (hashed keys, rotation, rate limits, signing, SSRF defence); this module gives
them to **your** application and to **each organization**.

This page covers the API keys and the catalog. Webhooks per organization and the HTTP routes are added by the next steps of the same
feature and extend this page. The keys and the catalog are stored by the in-memory storage (tests) or by SQLite and PostgreSQL (below).

## How it fits together

| Piece | What it is |
| --- | --- |
| **Catalog** | The scopes (`invoices:read`) and events (`invoice.paid`) *your application* declares. UNIORA stores them, validates every key against them and shows them to your screens. |
| **Organization key** | A key that belongs to **one** organization (never a list), with scopes from your catalog, a rate limit of its own, an optional expiry, and your prefix (`acme_live_…`) so secret scanners recognize it. |
| **`createIntegrationService`** | What the Owner's screen calls: create, edit, rotate, revoke, list. It asks the authorization engine, audits in the organization's own log and never stores the secret. |
| **`createOrganizationKeyAuthenticator`** | What *your API* calls to turn `Authorization: Bearer <key>` into `{ organizationId, scopes }`. |

These keys are **not** UNIORA API keys: they have another prefix and other tables, UNIORA's own API never accepts them, and your API
never accepts UNIORA's. A key of an organization can never touch another one: the organization comes from the key's record.

## Requirements

- `@uniora/core` with this module (see the CHANGELOG), and an organization storage (`UnioraStorage`) that has the organizations, roles and members.
- A key prefix that is yours: lowercase, ends in `_`, never starts with `uniora` (`acme_`, `acme_live_`).
- The permissions `api_keys.manage` and `api_keys.read` in your catalog (`registerIntegrationPermissions`); the Owner holds them by being the Owner.
- Optional: a function of the organization that opens integrations (`requiredFeature: "api_access"`), the way you sell them.

## A minimal example (embedded)

```ts
import {
  createIntegrationService,
  createMemoryIntegrationStorage,
  createMemoryStorage,
  createOrganizationKeyAuthenticator,
  createOrganizationWithOwner,
  registerIntegrationPermissions,
} from "@uniora/core";

const storage = createMemoryStorage();
const integrations = createMemoryIntegrationStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
const owner = { provider: "auth", subject: "ana" };

// 1. Once, at start-up: the permissions and YOUR catalog.
await registerIntegrationPermissions(storage.permissions);
await integrations.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
await integrations.scopes.register({ key: "invoices:write", description: "Create and edit invoices", group: "Billing", sensitive: true, implies: ["invoices:read"] });
await createOrganizationWithOwner(storage, { organizationId: "org_1", organizationName: "Acme", ownerRoleId: "role_owner", membershipId: "m_1", ownerIdentity: owner });

// 2. The service the Owner's screen calls.
const service = createIntegrationService({ storage: integrations, organizations: storage, keyPrefix: "acme_live_" });
const { key, token } = await service.createKey({ organizationId: "org_1", actor: owner, name: "Accounting export", scopes: ["invoices:write"] });
// `token` is "acme_live_…": show it ONCE. Only its SHA-256 is stored. `key` is what lists show (id, hint, scopes, lastUsedAt…).

// 3. In YOUR API: who is calling, and may they do this?
const authenticator = createOrganizationKeyAuthenticator({ storage: integrations, prefixes: ["acme_live_"], isOrganizationAllowed: service.isOrganizationAllowed });
const principal = await authenticator.authenticateHeader(request.headers.authorization);
if (!principal) return reply(401);
if (!principal.hasScope("invoices:read")) return reply(403);
const invoices = await loadInvoices(principal.organizationId); // never an organization id taken from the request
```

## Storing it in SQLite or PostgreSQL

The integration storage is a separate object from `UnioraStorage` (like the API credentials), so a custom storage backend keeps working without it.
Run `uniora migrate` first (PostgreSQL `0049`–`0050`, SQLite `0033`–`0034`: new tables only, nothing existing changes).

```ts
import { createPostgresIntegrationStorage, createPostgresStorage } from "@uniora/postgres";
// SQLite: createSqliteIntegrationStorage(db) and createSqliteStorage(db) from "@uniora/sqlite"

const storage = createPostgresStorage(pool);
const integrations = createPostgresIntegrationStorage(pool); // pass the Pool, not a client: each write opens its own short transaction
```

- **The cap is exact.** Creating a key takes a per-organization lock (`pg_advisory_xact_lock` in PostgreSQL, `begin immediate` in SQLite), counts and inserts in one transaction: two concurrent creations cannot both slip under `maxActive`. Registering a scope or an event is serialised the same way, so the 1,000-item cap and the implication graph (no cycles) are also checked against what was committed.
- **Everything is paged and indexed.** `keys.search` is keyset-paged by `(created_at, id)` over `(organization_id, created_at desc, id desc)`; authenticating a key is one read by primary key joined to the organization; "which keys hold this scope" uses a GIN index (PostgreSQL) or a junction table (SQLite), so retiring a scope never scans the keys. See [Performance](performance.md).
- **Least privilege.** Your API only needs to read keys, read the organization's status and update `last_used_at`; see `guides/sql/least-privilege-roles.sql`.

## What the catalog does

```ts
await integrations.scopes.register({
  key: "invoices:write",
  description: "Create and edit invoices",
  group: "Billing",
  sensitive: true,                    // a screen can warn; it grants and blocks nothing by itself
  requiresPermission: "billing.manage", // the ceiling: see below
  implies: ["invoices:read"],         // holding write holds read
});
await integrations.events.register({ type: "invoice.paid", description: "An invoice was paid", group: "Billing" });
```

- Registering is an **idempotent upsert**, like `features.register`: pass every field each time (omitting `implies` clears it). Call it at start-up.
- A scope is `resource:action` in lowercase (`invoices:lines:write` is fine). An event type is lowercase words joined by dots. Up to 1000 of each.
- `implies` follows the rules of permission implications: the implied scopes must exist, no cycles, at most 20 per scope and 8 levels. The implications are applied **when a key is authenticated** (cached for a minute), so removing one narrows every key at the next refresh.
- `retire` makes a scope impossible to give again; keys that hold it keep it. `unregister` only works when no key holds it and no other scope implies it.

## The rules that surprise

- **The ceiling.** A scope with `requiresPermission` can only be given by someone who holds that permission *in that organization*. Without it, whoever manages keys could hand out power they do not have. It applies when creating a key, when widening one, and when rotating one (the new key carries the same power). Taking scopes away needs nothing more than managing keys.
- **Managing needs a permission, not a role.** `api_keys.manage` (implies `api_keys.read`). A member who is suspended, blocked or in a suspended organization cannot, and a key of another organization answers exactly like one that does not exist.
- **The key is the organization's, not the person's.** If the member who created it leaves, it keeps working until someone revokes it; the list shows who created it.
- **One answer for every failure.** `authenticate` returns `null` for no header, malformed, wrong prefix or checksum, unknown id, wrong secret, revoked, expired, organization not `active`, or integrations closed for the organization. Answer all of them with the same `401`. A storage failure *throws*: an outage is never "not authenticated" nor "authenticated".
- **Revoking is immediate.** There is no cache of keys: the next request fails. `lastUsedAt` is approximate (refreshed at most every five minutes).
- **Rotation without downtime.** `rotateKey({ keyId, graceSeconds })` creates a successor with the same name, scopes and limit; the old key keeps working for the grace (24 h by default, at most 7 days, `0` revokes it at once). During the grace the organization may hold one key more than its limit.
- **Limits.** 10 active keys per organization by default (`limits.maxActiveKeys`, at most 100); a key's own rate limit can be capped with `limits.maxRate`; an expiry is at most five years away. The cap is decided atomically with the insert.
- **A function can close integrations.** With `requiredFeature`, nothing is created, rotated or widened and keys stop authenticating while the organization lacks it; reading and revoking always work so it can clean up.
- **Rate limit per key.** `createOrganizationKeyLimiter({ rateLimits, default, max })` takes one token per request from a bucket per key that every instance of your API shares (it leases a tenth of the burst at a time). If the shared store fails it limits per process, never "no limit".

## Errors

All of them are `IntegrationError` with a stable `code` (see [Errors](errors.md#integrations)). The ones people see:
`integration_forbidden` (403), `integration_feature_disabled`, `integration_scope_unknown`, `integration_scope_deprecated`,
`integration_scope_not_grantable` (the ceiling), `organization_key_limit` (revoke one first), `organization_key_not_found`,
`organization_key_version_conflict` (read it again and retry), `organization_key_invalid` (bad scopes, rate or expiry).

## Adopting it in a project that already has its own keys

1. Update every `@uniora/*` package, run `uniora migrate` (no migration is needed for the in-memory storage; the database storages bring theirs).
2. Declare your catalog at start-up and call `registerIntegrationPermissions`.
3. Move your authentication to `createOrganizationKeyAuthenticator`. Keys you already issued keep working if you import them with the same SHA-256 of the secret and you configure their prefix; otherwise issue new ones and rotate with a grace.
4. Point your screen at `createIntegrationService`; keep your own screen, UNIORA draws none.
