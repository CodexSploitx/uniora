# Errors

Every error UNIORA throws on purpose extends `UnioraError` and carries a stable, machine-readable `code`. Branch on the code, never on the English
`message` (which may be reworded). **Codes are only ever added, never renamed or repurposed.**

```ts
import { UnioraError } from "@uniora/core";

try {
  await storage.memberships.block(membershipId, { actor });
} catch (error) {
  if (error instanceof UnioraError && error.code === "last_owner") {
    return reply(409, "An organization must keep at least one active Owner.");
  }
  throw error; // anything else is a real bug or an outage
}
```

Each area has its own class, all subclasses of `UnioraError`: `OrganizationError`, `MembershipError`, `RoleError`, `PermissionError`, `FeatureError`,
`IdentityLinkError`, `InvitationError`, `AuditLogError`, `OutboxError`, `EntitlementError`, `SupportGrantError`, `TeamError`, `PlatformError`, `IntegrationError`. Across a framework boundary (Next.js can load a module twice)
compare `error.name` or `error.code` instead of `instanceof`.

Errors that are not `UnioraError`: `AuthorizationDeniedError` (`@uniora/next`, thrown by `assertCan`/`assertAccess`), `SmtpConfigError` (`@uniora/mailer-smtp`), `MigrationError`
and `SqliteUrlError` (storage packages), and `TypeError`/`RangeError` for programmer mistakes such as a missing option.

## Codes

### Organization

| Code | When |
| --- | --- |
| `organization_not_found` | The organization does not exist. |
| `organization_exists` | The id is already taken. |
| `organization_slug_taken` | Another organization has this slug. |
| `organization_name_invalid` / `organization_slug_invalid` | Empty, too long, wrong shape. |
| `organization_status_invalid` | Not `active`, `suspended` or `archived`. |
| `organization_update_empty` | `update` was called with neither a name nor a slug. |
| `feature_defaults_unsupported` | The custom storage backend does not support guarded catalog defaults. HTTP 501. |
| `feature_definition_version_conflict` | `setDefault` received a stale catalog definition version. Read the definition and review any intervening changes before retrying. HTTP 412. |
| `feature_version_conflict` | `enable` / `disable` was given an `expectedVersion` (0 = no override yet) and the feature override has changed since it was read. Nothing was changed: read it again and retry. |
| `membership_version_conflict` | `assignRole`, `unassignRole`, `block` or `unblock` was given an `expectedVersion` and the membership has changed since it was read. Nothing was changed: read it again and retry. |
| `organization_version_conflict` | `update` was given an `expectedVersion` and the organization has changed since it was read. Nothing was changed: read it again and retry. |
| `organization_invalid` | Any other invalid input. |
| `organization_not_archived` | `organizationDeletions.begin` on an organization that is not archived (`deleteOrganization` archives it first). |
| `organization_deleting` | `setStatus` on an organization whose deletion started: it can never be reactivated. |
| `organization_not_deleting` | `purge` / `complete` with no deletion in progress. |
| `organization_deletion_invalid` | `deleteOrganization` without a valid `reason` (1 to 500 characters), `audit` (`"retain"` or `"erase"`), `batchSize` or actor. |
| `organization_deletion_conflict` | The organization is already being deleted with the other `audit` choice. |
| `organization_confirmation_mismatch` | `confirmSlug` is not the organization's current slug; nothing was deleted. |
| `organization_id_retired` | `organizations.create` with the id of a deleted organization: ids are never reused. |

### Membership

| Code | When |
| --- | --- |
| `membership_not_found` | No such membership. |
| `membership_exists` | The identity already has a membership in this organization, or the id is taken. |
| `membership_blocked` | The operation is not allowed on a blocked member. |
| `role_not_found` / `role_wrong_organization` | The role does not exist, or belongs to another organization. |
| `owner_role_protected` | Tried to assign or unassign the Owner role with the regular methods. |
| `not_owner_role` | `assignOwnerRole` / `unassignOwnerRole` with a role that is not the Owner role. |
| `last_owner` | The change would leave the organization without an active Owner. |
| `identity_aliased` | The identity is linked as an alias of another one. |
| `identity_link_busy` | Too much concurrent identity linking; retry. |
| `membership_block_until_invalid` | The end date of a suspension is not a valid date, or is not in the future. |
| `membership_invalid` | Any other invalid input. |

### Role

| Code | When |
| --- | --- |
| `role_not_found` | No such role. |
| `role_exists` / `role_key_exists` | Name or key already used in the organization. |
| `role_name_invalid` / `role_key_invalid` / `role_description_invalid` | Empty, too long, wrong shape. |
| `role_key_reserved` | `owner` is reserved. |
| `role_permission_invalid` | A permission key is empty or not registered. Nothing was changed. |
| `owner_role_protected` / `owner_role_exists` | The Owner role can't be changed this way / the organization already has one. |
| `role_system_protected` | A system role can't be renamed or deleted. |
| `role_in_use` | `delete` with `members: "reject"` while someone holds the role. |
| `role_reassign_invalid` | `reassignTo` names a role that doesn't exist or belongs to another organization. |
| `role_update_empty` | `update` with nothing to change. |
| `role_version_conflict` | `update` or `setPermissions` was given an `expectedVersion` and the role has changed since it was read. Nothing was changed: read it again and retry. |
| `role_invalid` | Any other invalid input. |

### Permission

`permission_not_found`, `permission_in_use` (still granted to a role), `permission_has_dependents` (another permission implies it), `permission_name_invalid`,
`permission_key_invalid`, `permission_group_invalid`, `permission_implication_invalid` (unregistered target, self-reference, cycle, or too deep or too many), `permission_invalid`.

### Feature

`feature_unknown` (never registered), `feature_in_use` (still enabled somewhere), `feature_has_children`, `feature_name_invalid`, `feature_key_invalid`, `feature_parent_invalid`, `feature_invalid`.

### Identity link

`identity_link_self`, `identity_link_conflict` (ambiguous or hijack-like request), `identity_link_busy`, `identity_link_invalid`.

### Invitation

The code is `invitation_` plus the reason (`InvitationError.reason`):

| Code | HTTP via `invitationErrorToHttp` | Meaning |
| --- | --- | --- |
| `invitation_invalid` | 400 `invalid_invitation` | Unknown token, or one replaced by a resend. |
| `invitation_expired`, `invitation_revoked`, `invitation_already_accepted`, `invitation_email_mismatch`, `invitation_roles_unavailable` | 400 `invalid_invitation` | Deliberately indistinguishable to the caller. Log the real code on the server. |
| `invitation_already_accepted` from `resend` | 409 `already_accepted` (Express and Next commands, the HTTP server: `409 invitation_already_accepted`) | An administrator tried to send an invitation again that the person already accepted: they are a member, there is nothing to send. (On `accept` the same code stays the generic 400 above.) |
| `invitation_duplicate_pending` | 409 `duplicate_pending` | That address already has a pending invitation here (also when you `resend` a revoked or expired one and a newer one is pending). |
| `invitation_idempotency_conflict` | 409 `idempotency_conflict` | `invite` was given an `idempotencyKey` that an earlier invitation of this organization already used for a different request. |
| `invitation_already_member` | 409 `already_member` | `invite()` found that the address already belongs to a member (only when the service has `findIdentitiesByEmail`). |
| `invitation_rate_limited`, `invitation_cooldown` | 429 `rate_limited` | Too many invitations, or a resend too soon. |
| `invitation_teams_forbidden` | 403 `teams_forbidden` | `invite({ teamIds })` offered a team the inviter may not add people to (`teams.members.add`). |
| `invitation_bad_request` | 400 `bad_request` | Invalid e-mail, no roles, the Owner role, a role of another organization, a team that is missing, archived or of another organization. |

### Seats

`SeatError` (`createSeatService`, and `createInvitationService` with `seats`). It carries `limit` and `used` when the code is `seats_exceeded`.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `seats_exceeded` | 409 `seats_exceeded` (the HTTP server: `409 seats_exceeded`; Express and Next commands via `accessErrorToHttp`) | No seat is free: the invitation (or `withSeats` work) was refused and nothing was created. Also when you `resend` a revoked, expired or lapsed invitation. |
| `seats_entitlement_unknown` | 500 `internal_error` | The entitlement named in `seats` was never defined (`storage.entitlements.define`). A mistake in your setup, never the caller's, so it is not translated into a refusal. |
| `seats_invalid` | 400 | `withSeats` was asked for a number of seats that is not a whole number from 1 to 100 000. |

On the HTTP server, `GET /v1/organizations/:organizationId/seats` answers `501 seats_not_configured` when `invitations.seats` is not set.

### Audit log

`audit_actor_required`, `audit_action_invalid`, `audit_prune_invalid` (cut-off in the future, invalid date, or less than 30 days of retention).

### Outbox

`outbox_event_invalid`, `outbox_payload_invalid` (over 16 KiB or not JSON), `outbox_event_exists`, `outbox_claim_invalid`.

### Entitlement

`entitlement_unknown`, `entitlement_key_invalid`, `entitlement_name_invalid`, `entitlement_limit_invalid`, `entitlement_amount_invalid`, `entitlement_organization_unknown`,
`entitlement_invalid`. `consume` does **not** throw when a limit is reached: it returns `{ allowed: false, … }` (`entitlement_limit_exceeded` is reserved and not thrown today).

### Support grant

`support_grant_invalid`, `support_grant_exists`, `support_grant_reason_invalid`, `support_grant_permission_invalid`, `support_grant_expiry_invalid`, `support_grant_organization_unknown`.

### Team

`team_not_found` (also for a team of another organization), `team_exists`, `team_slug_taken`, `team_external_id_taken`, `team_name_invalid`, `team_slug_invalid`, `team_external_id_invalid`, `team_data_invalid`, `team_organization_unknown`, `team_update_empty`, `team_archived`, `team_not_archived`, `team_version_conflict`, `team_invalid`, `team_parent_invalid` (missing, archived or foreign parent), `team_cycle`, `team_too_deep` (more than 8 levels), `team_has_children` (archiving a team with active sub-teams or deleting one with any).
Team memberships: `team_membership_not_found`, `team_membership_exists`, `team_membership_invalid`, `team_membership_transition_invalid`, `team_membership_version_conflict`, `team_member_unknown` (the organization membership does not exist in that organization), `team_role_invalid`, `team_role_owner_protected`, `team_accept_forbidden`, `team_forbidden` (the team service refused the actor), `team_authorization_required` (a team write reached the storage without a valid `TeamAuthorization`).

### Platform

`PlatformError`s, raised by `createPlatformService` and by the platform storages (see [Platform administrators](./platform.md)): `platform_invalid`, `platform_forbidden`, `platform_step_up_required`, `platform_authorization_required`, `platform_already_initialized`, `platform_not_initialized`, `platform_permission_invalid`, `platform_role_invalid`, `platform_role_exists`, `platform_role_not_found`, `platform_role_system` (a system role cannot be changed or deleted), `platform_role_in_use` (deleting a role that a platform member still holds), `platform_member_invalid`, `platform_member_exists`, `platform_member_not_found`, `platform_grant_not_found`, `platform_organization_not_found`, `platform_last_admin`, `platform_self_change`, `platform_escalation`, `platform_version_conflict`, `platform_support_unavailable`.

`platformErrorToHttp` maps the conflicts (`platform_role_exists`, `platform_member_exists`, `platform_role_in_use`, `platform_version_conflict`, `platform_last_admin`, `platform_already_initialized`) to `409`, the unknown ones to `404`, the refusals (`platform_forbidden`, `platform_escalation`, `platform_self_change`, `platform_role_system`) to a plain `403`, `platform_step_up_required` to `428`, and the wiring errors (`platform_authorization_required`, `platform_support_unavailable`, `platform_not_initialized`) to `500`; anything that is not a `PlatformError` returns `null` and is a real failure to let propagate. A refusal of the same rule is the same `code` on memory, SQLite and PostgreSQL: the storages translate what the database reports (a trigger, or a foreign key that stopped the delete) and never let the driver's own error, with its table and constraint names, reach the caller.

### Access (who may change whom)

Raised by `createAccessAdminService` and by the invitation service when `access` is on (see [Access administration](./access-admin.md)). All are `AccessError`s.

- `access_forbidden`: the actor lacks the permission the operation needs (e.g. `members.roles.manage`). Not audited.
- `access_self_change`: the actor tried to change their own roles, status or membership (also through another linked identity).
- `access_escalation`: the role would give permissions the actor does not hold (also for an invitation).
- `access_target_stronger`: the target holds permissions the actor does not (e.g. an Owner).
- `access_owner_protected`: the Owner role was involved outside `assignOwnerRole`.
- `access_authorization_required`: a write reached a guarded storage without a valid, single-use `AccessAuthorization` (missing, replayed, expired, or for another operation, target, organization or actor). A programming error.
- `access_storage_not_guarded`: the service was given a storage that is not wrapped with `createGuardedStorage` (pass `allowUnguardedStorage` to opt out).
- `access_invalid`: malformed input.

The rule refusals (`access_self_change`, `access_escalation`, `access_target_stronger`, `access_owner_protected`) are recorded in the audit log as `access.change_refused`. `accessErrorToHttp` maps `access_forbidden` to a plain `403`, the four rule refusals to a `403` with a `reason`, unknown members and roles to `404`, conflicts to `409`, `access_invalid` to `400`, and `access_authorization_required` / `access_storage_not_guarded` to `500` (a wiring bug, not the caller's).

## Denials are not errors

`engine.can` and `engine.access.check` **return `false`**; they don't throw. A malformed key, unknown organization, missing membership or a database
hiccup in your own code can't be confused with "allowed". The framework helpers turn `false` into `403` (Express, `authorizeRoute`) or `AuthorizationDeniedError` (`assertCan`).

### Integrations

`IntegrationError`, from [Integrations](integrations.md).

| Code | When |
| --- | --- |
| `integration_invalid` | Malformed input (a name, a description, a key prefix, a `requiresPermission`, an id). |
| `integration_forbidden` | The actor does not hold `api_keys.manage` / `api_keys.read` in that organization, or is not an active member of an active one. |
| `integration_feature_disabled` | The organization lacks the function `requiredFeature` names: nothing is created, rotated or widened. |
| `integration_organization_not_found` | The storage has no such organization. |
| `integration_scope_invalid` / `integration_event_invalid` / `integration_group_invalid` | A scope (`resource:action`), event type (`a.b`) or group has the wrong shape. |
| `integration_implication_invalid` | A scope implies one that is not registered, itself, a cycle, or the chain is too deep or too long. |
| `integration_catalog_limit` | More than 1000 scopes or 1000 events. |
| `integration_scope_unknown` / `integration_event_unknown` | The scope or event is not in the catalog. |
| `integration_scope_deprecated` | The scope is retired and cannot be given again. |
| `integration_scope_not_grantable` | The scope needs a permission the actor does not hold (the ceiling). |
| `integration_in_use` / `integration_has_dependents` | Something still holds, or implies, what you tried to remove. |
| `event_exists` (HTTP `409`) | `POST /v1/organizations/:id/events` with an `id` that was already recorded: nothing is sent twice. |
| `integrations_not_configured` (HTTP `501`) | The server runs without `integrations`. |
| `organization_webhooks_not_configured` (HTTP `501`) | The server has `integrations` but not `webhooks.integrations`, so the webhook endpoints of organizations are off. |
| `actor_token_required` (HTTP `403`) | The key routes need the user's own token in `Uniora-Actor-Token`; an asserted user is never enough. |
| `organization_key_invalid` | Bad scopes (none, more than 50), rate, expiry or grace, a revoked or expired key that cannot be changed or rotated. |
| `organization_key_not_found` | No such key in that organization (a key of another organization answers the same). |
| `organization_key_limit` | The organization already holds its maximum of active keys. |
| `organization_key_version_conflict` | `expectedVersion` is stale: read the key again and retry. |
