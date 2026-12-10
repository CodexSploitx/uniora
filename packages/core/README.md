# @uniora/core

The framework-independent heart of [UNIORA](https://github.com/CodexSploitx/uniora): organizations with a protected Owner, custom roles, permissions, features, audit logs, identity linking, invitations and the deny-by-default `AuthorizationEngine`. It has no dependency on any framework or database driver; storage comes from `@uniora/postgres` or `@uniora/sqlite` (or `createMemoryStorage()` for tests).

```bash
npm install @uniora/core @uniora/sqlite better-sqlite3   # or @uniora/postgres pg
```

```ts
import { createAuthorizationEngine, createOrganizationWithOwner } from "@uniora/core";
import { applyMigrations, createSqliteStorage, openSqliteDatabase } from "@uniora/sqlite";

const db = openSqliteDatabase("app.db");
applyMigrations(db);
const storage = createSqliteStorage(db);

// Every organization is born with exactly one protected Owner.
await createOrganizationWithOwner(storage, {
  organizationId: crypto.randomUUID(),
  organizationName: "Acme Motors",
  ownerRoleId: crypto.randomUUID(),
  membershipId: crypto.randomUUID(),
  ownerIdentity: { provider: "supabase", subject: userId },
});

const engine = createAuthorizationEngine(storage, { ownerRequiresRegisteredPermission: true });
const allowed = await engine.can({ identity, organizationId, permission: "vehicles.delete" }); // deny by default
const unlocked = await engine.access.check({ identity, organizationId, permission: "assistant.use", feature: "ai_assistant" });
```

## What is in the box

| Area | Entry points |
| --- | --- |
| Authorization | `createAuthorizationEngine` (`can`, `access.check`, `onDecision`), `computeAuthorizationSnapshot` |
| Organizations | `createOrganizationWithOwner`, `storage.organizations` |
| Members and ownership | `storage.memberships`, `transferOwnership`, `leaveOrganization` (the last Owner can never leave) |
| Roles, permissions, features | `storage.roles`, `storage.permissions`, `storage.features`, `retireFeature` (remove a feature from the catalog in one idempotent call) |
| Invitations | `createInvitationService` (`invite`, `resend`, `revoke`, `preview`, `accept`; `seats` ties them to an entitlement), `invitationErrorToHttp` |
| Seats | `createSeatService` (`status`, `withSeats`), `SeatError`: members plus invitations that can still be accepted, counted against an entitlement's limit |
| Deleting an organization | `deleteOrganization` (batched, resumable; you choose `retain` or `erase` for its audit trail), `resumeOrganizationDeletion`, `storage.organizationDeletions` ([guide](https://github.com/CodexSploitx/uniora/blob/main/guides/organization-deletion.md)) |
| Audit | `storage.auditLogs`, `createAuditedStorage`, `auditLogs.verifyIntegrity()` (append-only, hash-chained) |
| Integrations | `createIntegrationService`, `createOrganizationKeyAuthenticator`, `createOrganizationKeyLimiter`, `createOrganizationWebhookService`, `publishOrganizationEvent`: the scopes and events your app declares, the API keys of each organization and the webhook endpoints they register (see [guides/integrations.md](../../guides/integrations.md)) |
| Identity | `Identity`, `storage.identityLinks` (migrate providers without losing anything) |
| Browser | `@uniora/core/validation`: the pure name, slug and key helpers, with no `node:*` import (see below) |

To roll out a registered feature while keeping explicit organization overrides, read its definition with `storage.features.findByKey(key)` and pass its version to `storage.features.setDefault(key, true, { expectedVersion })`. A concurrent kill switch invalidates that version. See [Changing a feature default](https://github.com/CodexSploitx/uniora/blob/main/guides/core-reference.md#changing-a-feature-default).

## Things to know

- **Browser code imports `@uniora/core/validation`, not the root.** The root entry point includes server-only parts (`node:crypto`, `node:net`), which a client bundle cannot read (`UnhandledSchemeError` in `next dev` with webpack). The subpath exports only the pure helpers (`sanitizeOrganizationName`, `resolveOrganizationSlug`, `assertValidRoleKey`, …), the same functions the server runs. Validating in the browser is a convenience; the server stays the authority. See [the reference](https://github.com/CodexSploitx/uniora/blob/main/guides/core-reference.md#browser-code-uniorecorevalidation).
- **Authorization is yours at the edges.** The invitation service, `assignRole`, `transferOwnership` and friends do not authorize their caller: guard them with `engine.can` (we suggest `members.invite`, `roles.assign`, `organization.transfer_ownership`).
- Owner can't be granted by `assignRole` or by an invitation; use `assignOwnerRole` or `transferOwnership`.
- See the [hardening guide](https://github.com/CodexSploitx/uniora/blob/main/guides/hardening.md) before going to production.

Documentation: [Core reference](https://github.com/CodexSploitx/uniora/blob/main/guides/core-reference.md) and the [full index](https://github.com/CodexSploitx/uniora/blob/main/guides/README.md).

License: [Apache-2.0](https://github.com/CodexSploitx/uniora/blob/main/LICENSE).
