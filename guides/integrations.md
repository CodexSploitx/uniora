# Integrations: API keys and scopes for each organization

Your product may sell "access by API" to each customer: the Owner of an organization creates keys for their own systems, the keys carry
permissions of **your** domain (`invoices:read`, not `members:write`), and later they register webhooks that receive the events of their
business. UNIORA already has the hard parts for its own use (hashed keys, rotation, rate limits, signing, SSRF defence); this module gives
them to **your** application and to **each organization**.

This page covers the API keys, the catalog and the webhooks of an organization, **embedded** (`@uniora/core`) and **as a service** (the HTTP
API of `@uniora/server`, [below](#over-http-the-uniora-server)). The keys and the catalog are stored by the in-memory storage (tests) or by SQLite and PostgreSQL.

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

## Webhooks of an organization

The same Owner can register **webhook endpoints**: URLs of the customer's own systems that receive the events *your application* declared
(`invoice.paid`), signed with [Standard Webhooks](https://www.standardwebhooks.com/). It reuses what UNIORA already has for the operator's
webhooks (the signature and `verifyWebhook`, retries with backoff, the secret rotation with a grace period, the SSRF protection and the same
delivery worker), with two differences that matter: an endpoint belongs to **one** organization and only ever receives *that organization's*
events, and its URL is held to a **stricter policy** than yours.

```ts
import {
  createMemoryWebhookStorage,
  createOrganizationWebhookService,
  publishOrganizationEvent,
  registerIntegrationPermissions,
} from "@uniora/core";
// Databases: createPostgresWebhookStorage(pool) / createSqliteWebhookStorage(db), after `uniora migrate` (PostgreSQL 0051, SQLite 0035).

const webhooks = createMemoryWebhookStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations });
const tenantWebhooks = createOrganizationWebhookService({ webhooks, catalog: integrations.events, organizations: storage });

// The Owner's screen: register where to send, and which events.
const { endpoint, secret } = await tenantWebhooks.createEndpoint({
  organizationId: "org_1",
  actor: owner,
  url: "https://hooks.customer.com/acme",
  events: ["invoice.*"], // an exact type, a prefix (`group.*`) or `*`: always of YOUR catalog
});
// `secret` (whsec_…) is shown ONCE; the Owner configures it in their receiver and verifies with `verifyWebhook`.

// Your application, where the thing happens: record the event in the SAME transaction as the change.
await publishOrganizationEvent({ catalog: integrations.events, outbox: storage.outbox }, { organizationId: "org_1", type: "invoice.paid", id: "evt_inv_1001", payload: { invoiceId: "inv_1001" } });
```

Something has to send what was recorded: the **dispatcher** of `@uniora/server` (inside `uniora server start`, or `createWebhookDispatcher` in your own worker). Turn on the organizations' side
by giving it your catalog; everything else is the same as for the operator's webhooks ([Webhooks](server.md#webhooks)):

```ts
createWebhookDispatcher({
  webhooks,
  outbox: storage.outbox,
  userAgent: "acme-webhooks/1", // what your customers' receivers see; the default is `uniora-webhooks/1`
  integrations: { catalog: integrations.events /*, urlPolicy, maxPendingPerEndpoint: 1000, fairShare: 5 */ },
});
```

- **Only your catalog.** An event reaches an organization's endpoint only if its type is in your catalog *and* it carries that organization's id. UNIORA's own events (`member.blocked`) never go to a customer unless you register them on purpose. `publishOrganizationEvent` refuses a type that is not in the catalog.
- **A stricter URL policy.** A customer's endpoint must be `https` and point to a public host (no `localhost`, private ranges, link-local or cloud metadata addresses), is checked when it is saved, edited and **at every send** against the address it really connects to, and redirects are never followed. What you allow your *own* receivers (`urlPolicy` of the dispatcher: a private network for development) is **not inherited** by a customer. Set `urlPolicy` of the service **and** `integrations.urlPolicy` of the dispatcher to the same, only if you must loosen it.
- **A noisy neighbor cannot starve the others.** At most 10 endpoints per organization (`limits.maxEndpoints`, at most 50); at most 1000 deliveries waiting per endpoint, past which nothing more is queued and the endpoint is switched off with the reason `too_many_pending` (its owner sees it and switches it on again); the usual switch-off after many failures in a row; and a **fair claim**: the worker takes at most 5 deliveries of the same endpoint per round, so a thousand slow ones from one customer do not hold up everyone else.
- **Visibility for the Owner.** `listEndpoints`, `listDeliveries` (paged; the stored error is a short sanitized text, never the receiver's answer), `requeueDelivery` (only a dead one), `rotateSecret`, `disableEndpoint`/`enableEndpoint`, `sendTest` (queues a signed `webhook.test` event: nobody runs anything on your server) and `listEvents` (the catalog, for the screen that subscribes). Permissions: `webhooks.manage` (implies `webhooks.read`), held by the Owner.
- **Same rules as keys.** `requiredFeature` closes creating and switching on (reading, switching off and deleting always work); another organization's endpoint answers `webhook_endpoint_not_found`; every change is audited in the organization's own log with the host of the URL, never the URL or a secret.
- The endpoint, its deliveries and its secret belong to the organization and go away with it.

## Over HTTP: the UNIORA server

When UNIORA runs as its own service, your backend does the same through the HTTP API (reference: [server-api.md](server-api.md#integrations)). **The catalog is never written through the API**: your application declares its scopes and events at start-up (`integrations.scopes.register`, `integrations.events.register`, as above), because a catalog that a key can edit is a way to grant oneself power.

**Turn it on** (once, in the process that runs the server):

```ts
const integrations = createPostgresIntegrationStorage(pool); // or SQLite; run `uniora migrate` first
await registerIntegrationPermissions(storage.permissions);
await integrations.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
await integrations.events.register({ type: "invoice.paid", description: "An invoice was paid", group: "Billing" });

createUnioraServer({
  /* storage, credentials, actorTokens… */
  integrations: { storage: integrations, keyPrefix: "acme_live_" }, // + requiredFeature, limits, acceptedPrefixes
});
```

Without `integrations` every route below answers `501 integrations_not_configured`. The API client your backend uses needs the scopes it calls:

| Scope | For |
| --- | --- |
| `integrations:read` | The catalog, and listing and reading an organization's keys (on behalf of a user). |
| `integrations:write` | Creating, editing, rotating and revoking keys (on behalf of a user). Sensitive. |
| `organization-keys:verify` | `POST /v1/organization-api-keys/verify`, for your own API. |
| `events:publish` | `POST /v1/organizations/:id/events`. |

**What your product does**

1. *The Owner's screen* calls the key routes **with the Owner's own token** in `Uniora-Actor-Token` (your identity provider's token for them). These routes never accept an asserted `Uniora-Actor-Subject` (`403 actor_token_required`): they hand out secrets, so a leaked API key must not be able to speak for any user. The user must hold `api_keys.manage` (or `api_keys.read` to list) in that organization.

```bash
curl -X POST https://uniora.internal/v1/organizations/org_acme/api-keys \
  -H "Authorization: Bearer $UNIORA_KEY" -H "Uniora-Actor-Token: $USER_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "Accounting export", "scopes": ["invoices:write"] }'
# 201 -> { "key": { "id": "…", "hint": "x9Kq", … }, "token": "acme_live_…" }   show `token` once, it cannot be recovered
```

2. *Your public API* receives `Authorization: Bearer acme_live_…` from the customer's system and asks UNIORA who it is:

```bash
curl -X POST https://uniora.internal/v1/organization-api-keys/verify \
  -H "Authorization: Bearer $UNIORA_KEY" -H "Content-Type: application/json" \
  -d '{ "key": "acme_live_…" }'
# 200 -> { "valid": true, "organizationId": "org_acme", "keyId": "…", "scopes": ["invoices:read", "invoices:write"] }
# 200 -> { "valid": false }      for anything wrong, with no hint of what
```

   Use `organizationId` from the answer and nothing the customer's request says about it. It is always `200`, so a wrong key is not a retry loop; cache an answer for seconds, never longer (a revoked key must stop soon). An API client limited to some organizations gets `valid: false` for the others, exactly like a key that does not exist. The per-key rate limit is not applied by this route: apply your own to the key id.

3. *Your backend* records the events your webhooks send (`POST /v1/organizations/:id/events` with `type`, an optional payload of at most 16 KB and an `id` of yours: the same id twice is `409 event_exists`, so a retried job sends nothing twice).

4. *The Owner's screen, again*, registers where their system wants to hear about your events: `POST /v1/organizations/:id/webhook-endpoints` (also list, read, edit, switch on and off, rotate the secret, delete, send a test, list the deliveries and send a dead one again), always with the user's own token. The answer carries the `whsec_…` signing secret once; the receiver verifies each delivery with the [Standard Webhooks](https://www.standardwebhooks.com/) signature, as for the operator's webhooks.

```ts
createUnioraServer({
  /* … */
  integrations: { storage: integrations, keyPrefix: "acme_live_", maxWebhookEndpoints: 10 },
  // the endpoints of organizations need the webhook storage and your catalog; the policy is what a customer's URL may point at
  webhooks: { storage: webhookStorage, integrations: { catalog: integrations.events } },
});
```

```bash
curl -X POST https://uniora.internal/v1/organizations/org_acme/webhook-endpoints \
  -H "Authorization: Bearer $UNIORA_KEY" -H "Uniora-Actor-Token: $USER_TOKEN" -H "Content-Type: application/json" \
  -d '{ "url": "https://hooks.customer.com/acme", "events": ["invoice.*"] }'
# 201 -> { "endpoint": { "id": "whe_…", "status": "enabled", … }, "secret": "whsec_…" }   show `secret` once
```

   Without `webhooks.integrations` these routes answer `501 organization_webhooks_not_configured` (the keys keep working). The URL must be `https` with a public host (never the operator's `urlPolicy`), it is checked again at every send, and an endpoint can only subscribe to events of your catalog. The delivery worker runs in the server (`webhooks.run`, default) or elsewhere (`uniora webhooks run`); it needs the same `webhooks.integrations`.

The `requiredFeature` and the limits are the same as the embedded ones; the **rate fields of a key are not in the HTTP API yet** (a key made over HTTP takes the default rate): set them with the embedded service.

## With the CLI and Studio

`uniora server start` serves everything above from the `server` section of `uniora.config.mjs`:

```js
export default {
  database: { provider: "postgresql", url: process.env.DATABASE_URL },
  server: {
    defaultProvider: "main",
    actorTokens: [/* your identity provider: the key routes need the user's own token */],
    integrations: { keyPrefix: "acme_live_", maxWebhookEndpoints: 10 }, // + acceptedPrefixes, requiredFeature, limits, permissions
    webhooks: {}, // needed for the webhook endpoints of organizations; `run: false` when `uniora webhooks run` does the sending
  },
};
```

The catalog is declared with a file you keep in your repository and `uniora integrations sync` (run it on every deploy; it is idempotent and also registers the four permissions):

```json
{
  "scopes": [
    { "key": "invoices:read", "description": "Read invoices", "group": "Billing" },
    { "key": "invoices:write", "description": "Create and edit invoices", "group": "Billing", "sensitive": true, "implies": ["invoices:read"] }
  ],
  "events": [{ "type": "invoice.paid", "description": "An invoice was paid", "group": "Billing" }]
}
```

```bash
npx uniora migrate
npx uniora integrations sync integrations.json            # declares; --retire-missing also retires what the file dropped (never deletes)
npx uniora integrations list
npx uniora server start
```

`uniora webhooks run` reads the same `server.integrations` to send the events of organizations. For local development only, `integrations.webhookUrlPolicy: { allowInsecureHttp: true, allowPrivateNetworks: true }` lets a customer's endpoint point at `localhost`; both together are refused in production.

**Studio** (`npx uniora studio`) shows what is declared (**Integrations**, read only) and, in each organization, an **Integrations** tab with its keys (hint, scopes, state, last use) and webhook endpoints (host, state, waiting and failed deliveries). It never shows a secret or a full URL, and it does not create or revoke anything: the Owner does that through your application.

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
For webhooks also `webhook_endpoint_not_found`, `webhook_endpoint_limit` (the organization already has its endpoints), `webhook_url_invalid` (not `https` or not a public host), `webhook_events_invalid` and `integration_event_unknown` (an event that is not in your catalog).

## Adopting it in a project that already has its own keys

1. Update every `@uniora/*` package, run `uniora migrate` (no migration is needed for the in-memory storage; the database storages bring theirs).
2. Declare your catalog at start-up and call `registerIntegrationPermissions`.
3. Move your authentication to `createOrganizationKeyAuthenticator`. Keys you already issued keep working if you import them with the same SHA-256 of the secret and you configure their prefix; otherwise issue new ones and rotate with a grace.
4. Point your screen at `createIntegrationService` (embedded) or at the key routes above (service); keep your own screen, UNIORA draws none.
