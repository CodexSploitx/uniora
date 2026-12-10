# The UNIORA API reference

> Generated from the route table of `@uniora/server` and from a run against a real server. Do not edit by hand:
> `UPDATE_DOCS=1 pnpm --filter @uniora/server test` regenerates it, and a test fails when it is out of date. Every example below
> was executed; the response shown is what the server answered. The machine-readable contract is [`openapi.json`](openapi.json).
> How to run the server and the flows end to end are in the [server guide](server.md).

## Conventions

- **Transport.** HTTPS and JSON. Send `Content-Type: application/json` on anything with a body. Paths live under `/v1`. Plain HTTP is only for a server on the same machine.
- **Authentication.** `Authorization: Bearer uniora_sk_…` on every call under `/v1`. A key belongs to an **API client**, which has **scopes** and a list of **organizations**; a call outside them is refused. Keys are created in Studio or with `uniora server keys create`: there is no route that creates or changes one. A server configured with `machineTokens` also accepts an OAuth 2.0 `client_credentials` access token from your own identity provider in the same header, standing for the API client its subject is mapped to (that client's scopes and organizations are the ceiling; the token's `scope` can only narrow them).
- **Application and delegated calls.** An application call is your backend asking as itself (decisions, reads, creating an organization). A **delegated** call changes things on behalf of an end user, and says who in one of two ways. **Verified**: the user's own token from your identity provider in `Uniora-Actor-Token`; the server checks it (issuer, audience, pinned algorithm, signature against the keys you configured, expiry) and the identity comes out of the token, so a leaked API key can only speak for users who hold a token right now. It needs the `actor:verified` scope. **Asserted**: `Uniora-Actor-Subject` (percent-encoded) and, if the server has no default label, `Uniora-Actor-Provider`; it needs `actor:assert`, and a key that holds it can name anybody, so a server can refuse it (`requireVerifiedActors`). Either way it succeeds only if that user may do it: a key can never do more than the user it speaks for. Never copy the actor from what the end user sent.
- **Platform calls.** `/v1/platform/...` administers the platform itself (staff roles and members, organization status, support access). It is the operator's own token in `Uniora-Actor-Token` (from a provider the server lists as a platform provider), the `platform:admin` scope on a client with every organization, and, for any change, a recent sign-in with a second factor in that token.
- **Identities.** `{ "subject": "…" }` is the user's id in your auth provider. `provider` is an opaque label you choose (it does not have to name your vendor); leave it out and the server's default label is used. The labels `uniora-api`, `uniora-studio`, `uniora-cli` and `uniora-platform` are reserved.
- **Versions.** Resources that change carry a `version`. It is also the `ETag` (quoted). Send it back as `If-Match` to refuse an edit made from a stale copy (`412`).
- **Idempotency.** Operations that create something accept `Idempotency-Key` (1–128 letters, digits and `._:-`). The same key with the same request answers the first result and does nothing again; the same key with a different request is refused. Keys are per API client.
- **Pagination.** Lists answer `{ "items": [...], "nextCursor": "…" | null }`. Pass `nextCursor` back as `cursor`. `limit` is at most 100. A cursor is opaque and only names a position.
- **Dates** are RFC 3339 in UTC.
- **Request ids.** Every answer has a `Request-Id` header and every error body a `requestId`; the detail of a failure is in the server's log under it.

## Errors <a id="errors"></a>

Errors are `application/problem+json` (RFC 9457):

```json
{
  "type": "urn:uniora:error:forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "requestId": "req_xxxxxxxxxxxxxxx1"
}
```

`code` is stable and only ever added: branch on it, never on `title`. **No internal message is ever returned**: a message can name an identity or an organization, and your backend may forward errors to a browser. A `403` never says why. On `400 invalid_request` the body also lists `errors: [{ "path", "code" }]`: where the input is wrong and why, never the value.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request`, `invalid_json`, `unexpected_body`, `invalid_cursor` | The request is not acceptable. Unknown fields are refused, not ignored. |
| 400 | `actor_required`, `actor_mismatch`, `identity_provider_required`, `identity_provider_reserved` | A delegated call without a usable actor, a question about someone other than the user in the token, or an identity with no provider label and no server default. |
| 401 | `unauthenticated` | No key, or one that is not valid: unknown, wrong, revoked, expired and disabled all answer the same. |
| 401 | `actor_token_invalid` | The end user's token is not acceptable: expired, wrong audience or issuer, bad signature, unknown key... all answer the same; the reason is in the server's log. |
| 403 | `actor_token_required` | The server only accepts verified end users and the call asserted one. |
| 403 | `forbidden` | The client lacks the scope, the end user lacks the permission, or the target is out of reach. Never says which. |
| 403 | `access_self_change`, `access_escalation`, `access_target_stronger`, `access_owner_protected` | One of the four anti-escalation rules stopped a user who had the permission. |
| 404 | `organization_not_found` and the `*_not_found` of each resource | An organization outside the client's list answers exactly like one that does not exist. |
| 409 | `*_exists`, `last_owner`, `idempotency_in_progress`… | A conflict with the current state. |
| 412 | `*_version_conflict` | `If-Match` named a version that is no longer current. |
| 413, 415 | `body_too_large`, `unsupported_media_type` | Bodies are at most 64 KB and must be JSON. |
| 422 | `idempotency_key_reused` | The key was used for a different request. |
| 429 | `rate_limited` | Too many requests, per key or per source after failed authentications. `Retry-After` says when. |
| 500 | `internal_error` | A bug or a failure of the server. Nothing was exposed; quote the `requestId`. |
| 501 | `actor_token_unsupported`, `invitations_not_configured`, `seats_not_configured`, `integrations_not_configured`, `organization_webhooks_not_configured` | Not available in this deployment (no identity provider configured, or no invitations, or no seat counting, or no integrations, or no webhooks for organizations). |
| 503 | `overloaded`, `timeout`, `unavailable`, `read_only`, `actor_token_unavailable` | The server cannot take this now. `Retry-After` when it knows. |

## Scopes

| Scope | Allows |
| --- | --- |
| `check` | Ask whether an identity may do something (can, authorize, access checks, snapshots). |
| `organizations:read` | Read organizations, members, roles, permissions, features, teams and policies. |
| `organizations:create` | Create an organization together with its first Owner. |
| `organizations:delete` | Delete an organization for good (its data goes; a tombstone stays). Irreversible: give it only to a trusted backend or job, with every organization. **Sensitive.** |
| `features:write` | Change global feature defaults for organizations without overrides. Requires a client with every organization. **Sensitive.** |
| `profiles:write` | Store the name, e-mail and avatar URL of the people of your application. A person's profile is the same in every organization, so it needs a client with every organization. |
| `members:write` | Assign and remove roles, block, suspend and remove members, on behalf of a user. **Sensitive.** |
| `roles:write` | Create, edit and delete roles and their permissions, on behalf of a user. **Sensitive.** |
| `teams:write` | Manage teams and their members, on behalf of a user. **Sensitive.** |
| `policies:write` | Manage an organization's policies, on behalf of a user. **Sensitive.** |
| `invitations:write` | Invite, resend and revoke invitations, on behalf of a user. **Sensitive.** |
| `integrations:read` | Read the integration catalog your application declared, and the API keys and webhook endpoints of an organization (never a secret), on behalf of a user. |
| `integrations:write` | Create, change, rotate and revoke an organization's API keys and manage its webhook endpoints, on behalf of a user who holds the permission in that organization. **Sensitive.** |
| `events:publish` | Record an event of your application for an organization, so the webhook endpoints that subscribed receive it. |
| `organization-keys:verify` | Check an organization's API key a customer sent you, and learn which organization and scopes it carries. |
| `audit:read` | Read an organization's audit log. |
| `actor:verified` | Act on behalf of an end user who presents a valid token from your identity provider. A leaked key alone cannot impersonate anyone. |
| `platform:admin` | Run PLATFORM administration (platform roles and members, organization status, support access) for a platform operator who presents a verified token with a recent multi-factor sign-in. Needs a client with every organization. **Sensitive.** |
| `actor:assert` | Act on behalf of an end user. A key with this scope can speak for ANY user of its organizations. **Sensitive.** |

## Operations

- **Decisions**
  - [`POST /v1/check`](#decisions-check): May this identity do this?
  - [`POST /v1/check:batch`](#decisions-checkbatch): Several questions about one identity in one round trip
  - [`POST /v1/authorize`](#decisions-authorize): The full decision, with the organization's policies
  - [`POST /v1/snapshots`](#decisions-snapshot): A bounded set of decisions for a UI, in one call
- **Organizations**
  - [`GET /v1/organizations`](#organizations-list): List organizations
  - [`GET /v1/organizations/:organizationId`](#organizations-get): Get an organization
  - [`GET /v1/organizations/:organizationId/features`](#organizations-features): What an organization has unlocked
  - [`POST /v1/organizations`](#organizations-create): Create an organization with its first Owner
  - [`POST /v1/organizations/:organizationId/delete`](#organizations-delete): Delete an organization for good
  - [`GET /v1/organizations/:organizationId/deletion`](#organizations-deletion): Read the deletion of an organization
  - [`GET /v1/organization-deletions`](#organizations-deletions): List deleted organizations or deletions in progress
- **Members**
  - [`GET /v1/organizations/:organizationId/members`](#members-list): List an organization's members
  - [`GET /v1/organizations/:organizationId/members/:membershipId`](#members-get): Get a member
  - [`PUT /v1/organizations/:organizationId/members/:membershipId/roles/:roleId`](#members-assignrole): Give a member a role
  - [`DELETE /v1/organizations/:organizationId/members/:membershipId/roles/:roleId`](#members-unassignrole): Take a role away from a member
  - [`POST /v1/organizations/:organizationId/members/:membershipId/block`](#members-block): Block a member
  - [`POST /v1/organizations/:organizationId/members/:membershipId/suspend`](#members-suspend): Suspend a member until a date
  - [`POST /v1/organizations/:organizationId/members/:membershipId/unblock`](#members-unblock): Lift a block or a suspension
  - [`DELETE /v1/organizations/:organizationId/members/:membershipId`](#members-remove): Remove a member from the organization
- **Roles**
  - [`GET /v1/organizations/:organizationId/roles`](#roles-list): List an organization's roles
  - [`GET /v1/organizations/:organizationId/roles/:roleId/permissions`](#roles-permissions): List the permissions a role grants
  - [`POST /v1/organizations/:organizationId/roles`](#roles-create): Create a role
  - [`PATCH /v1/organizations/:organizationId/roles/:roleId`](#roles-update): Rename a role or change its description
  - [`PUT /v1/organizations/:organizationId/roles/:roleId/permissions`](#roles-setpermissions): Make a role hold exactly these permissions
  - [`PUT /v1/organizations/:organizationId/roles/:roleId/permissions/:permissionKey`](#roles-grantpermission): Add one permission to a role
  - [`DELETE /v1/organizations/:organizationId/roles/:roleId/permissions/:permissionKey`](#roles-revokepermission): Take one permission away from a role
  - [`POST /v1/organizations/:organizationId/roles/:roleId/clone`](#roles-clone): Copy a role under a new name
  - [`DELETE /v1/organizations/:organizationId/roles/:roleId`](#roles-delete): Delete a role
- **Catalog**
  - [`GET /v1/permissions`](#permissions-list): The permission catalog
  - [`GET /v1/features`](#features-list): The feature catalog
  - [`GET /v1/features/:featureKey`](#features-get): Read a feature definition
  - [`PATCH /v1/features/:featureKey/default`](#features-setdefault): Change the default of a feature
- **Teams**
  - [`GET /v1/organizations/:organizationId/teams`](#teams-list): List an organization's teams
  - [`GET /v1/organizations/:organizationId/teams/:teamId`](#teams-get): Get a team
  - [`GET /v1/organizations/:organizationId/teams/:teamId/members`](#teams-members): List the members of a team
  - [`POST /v1/organizations/:organizationId/teams`](#teams-create): Create a team
  - [`PATCH /v1/organizations/:organizationId/teams/:teamId`](#teams-update): Edit a team
  - [`POST /v1/organizations/:organizationId/teams/:teamId/archive`](#teams-archive): Archive a team
  - [`POST /v1/organizations/:organizationId/teams/:teamId/restore`](#teams-restore): Restore an archived team
  - [`DELETE /v1/organizations/:organizationId/teams/:teamId`](#teams-delete): Delete a team
  - [`POST /v1/organizations/:organizationId/teams/:teamId/members`](#teams-addmember): Add a member to a team, or invite them
  - [`POST /v1/organizations/:organizationId/teams/:teamId/leave`](#teams-leave): The actor leaves a team, or declines an invitation
  - [`POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/accept`](#teammembers-accept): Accept a team invitation
  - [`DELETE /v1/organizations/:organizationId/team-memberships/:teamMembershipId`](#teammembers-remove): Remove someone from a team
  - [`POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/suspend`](#teammembers-suspend): Suspend a team membership
  - [`POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/reactivate`](#teammembers-reactivate): Lift a team suspension
  - [`PUT /v1/organizations/:organizationId/team-memberships/:teamMembershipId/responsibility`](#teammembers-setresponsibility): Set who looks after a team
  - [`PUT /v1/organizations/:organizationId/team-memberships/:teamMembershipId/roles/:roleId`](#teammembers-assignrole): Give a team member a role inside the team
  - [`DELETE /v1/organizations/:organizationId/team-memberships/:teamMembershipId/roles/:roleId`](#teammembers-unassignrole): Take a role away from a team member
  - [`POST /v1/organizations/:organizationId/team-moves`](#teammembers-move): Move a member from one team to another
- **Policies**
  - [`GET /v1/organizations/:organizationId/policies`](#policies-list): List an organization's policies
  - [`GET /v1/organizations/:organizationId/policies/:policyId`](#policies-get): Get a policy
  - [`GET /v1/organizations/:organizationId/policies/:policyId/revisions`](#policies-revisions): The history of a policy's definition
  - [`POST /v1/organizations/:organizationId/policies`](#policies-create): Create a policy as a draft
  - [`PATCH /v1/organizations/:organizationId/policies/:policyId`](#policies-update): Edit a policy
  - [`POST /v1/organizations/:organizationId/policies/:policyId/activate`](#policies-activate): Put a policy live
  - [`POST /v1/organizations/:organizationId/policies/:policyId/disable`](#policies-disable): Switch a policy off
  - [`POST /v1/organizations/:organizationId/policies/:policyId/retire`](#policies-retire): Retire a policy for good
  - [`DELETE /v1/organizations/:organizationId/policies/:policyId`](#policies-delete): Delete a draft
  - [`POST /v1/organizations/:organizationId/policy-validations`](#policies-validate): Check a definition without saving it
  - [`POST /v1/organizations/:organizationId/policy-simulations`](#policies-simulate): What would be decided?
- **Invitations**
  - [`POST /v1/organizations/:organizationId/invitations`](#invitations-create): Invite someone by e-mail
  - [`POST /v1/organizations/:organizationId/invitations/:invitationId/resend`](#invitations-resend): Send an invitation again
  - [`DELETE /v1/organizations/:organizationId/invitations/:invitationId`](#invitations-revoke): Revoke an invitation
  - [`GET /v1/organizations/:organizationId/seats`](#invitations-seats): How many seats an organization has, and how many are taken
  - [`POST /v1/invitations/preview`](#invitations-preview): What an accept page may show before sign-in
  - [`POST /v1/invitations/accept`](#invitations-accept): Accept an invitation as the person who just signed in
- **Integrations**
  - [`GET /v1/integration/scopes`](#integrations-scopes-list): List the scopes your application declared
  - [`GET /v1/integration/events`](#integrations-events-list): List the events your application declared
  - [`GET /v1/organizations/:organizationId/api-keys`](#organizationkeys-list): List an organization's API keys
  - [`POST /v1/organizations/:organizationId/api-keys`](#organizationkeys-create): Create an API key for an organization
  - [`GET /v1/organizations/:organizationId/api-keys/:keyId`](#organizationkeys-get): Read an API key of an organization
  - [`PATCH /v1/organizations/:organizationId/api-keys/:keyId`](#organizationkeys-update): Change an API key's name, scopes or expiry
  - [`POST /v1/organizations/:organizationId/api-keys/:keyId/rotate`](#organizationkeys-rotate): Replace an API key with a new one, without downtime
  - [`POST /v1/organizations/:organizationId/api-keys/:keyId/revoke`](#organizationkeys-revoke): Revoke an API key
  - [`POST /v1/organization-api-keys/verify`](#organizationkeys-verify): Check an API key that one of your customers sent you
  - [`POST /v1/organizations/:organizationId/events`](#events-publish): Record an event of your application for an organization
  - [`GET /v1/organizations/:organizationId/webhook-endpoints`](#webhookendpoints-list): List an organization's webhook endpoints
  - [`POST /v1/organizations/:organizationId/webhook-endpoints`](#webhookendpoints-create): Register a webhook endpoint for an organization
  - [`GET /v1/organizations/:organizationId/webhook-endpoints/:endpointId`](#webhookendpoints-get): Read a webhook endpoint of an organization
  - [`PATCH /v1/organizations/:organizationId/webhook-endpoints/:endpointId`](#webhookendpoints-update): Change a webhook endpoint's URL, events or description
  - [`POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/disable`](#webhookendpoints-disable): Switch a webhook endpoint off
  - [`POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/enable`](#webhookendpoints-enable): Switch a webhook endpoint on
  - [`POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/rotate-secret`](#webhookendpoints-rotatesecret): Give a webhook endpoint a new signing secret
  - [`DELETE /v1/organizations/:organizationId/webhook-endpoints/:endpointId`](#webhookendpoints-delete): Delete a webhook endpoint
  - [`POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/test`](#webhookendpoints-test): Send a test event to a webhook endpoint
  - [`GET /v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries`](#webhookendpoints-deliveries): List the deliveries of a webhook endpoint
  - [`POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries/:deliveryId/requeue`](#webhookendpoints-requeuedelivery): Send a failed delivery again
- **Platform**
  - [`GET /v1/platform/roles`](#platformroles-list): List platform roles
  - [`POST /v1/platform/roles`](#platformroles-create): Create a platform role
  - [`PATCH /v1/platform/roles/:roleId`](#platformroles-update): Edit a platform role
  - [`DELETE /v1/platform/roles/:roleId`](#platformroles-delete): Delete a platform role
  - [`GET /v1/platform/members`](#platformmembers-list): List platform members
  - [`POST /v1/platform/members`](#platformmembers-add): Add a platform member
  - [`POST /v1/platform/members/:memberId/suspend`](#platformmembers-suspend): Suspend a platform member
  - [`POST /v1/platform/members/:memberId/reactivate`](#platformmembers-reactivate): Reactivate a platform member
  - [`DELETE /v1/platform/members/:memberId`](#platformmembers-remove): Remove a platform member
  - [`PUT /v1/platform/members/:memberId/roles/:roleId`](#platformmembers-assignrole): Give a platform member a role
  - [`DELETE /v1/platform/members/:memberId/roles/:roleId`](#platformmembers-unassignrole): Take a role from a platform member
  - [`GET /v1/platform/organizations`](#platformorganizations-list): List every organization
  - [`PUT /v1/platform/organizations/:organizationId/status`](#platformorganizations-setstatus): Suspend, archive or reactivate an organization
  - [`POST /v1/platform/organizations/:organizationId/delete`](#platformorganizations-delete): Delete an organization for good
  - [`POST /v1/platform/support-grants`](#platformsupport-grant): Open support access to an organization
  - [`POST /v1/platform/support-grants/:grantId/revoke`](#platformsupport-revoke): End a support grant now
- **Audit log**
  - [`GET /v1/organizations/:organizationId/audit-log`](#audit-list): An organization's audit log

## Decisions

Ask whether a user may do something. Application calls: your backend asks about any user.

### `POST /v1/check`  <a id="decisions-check"></a>

**May this identity do this?** · operation `decisions.check`

Answers with the role-based decision of the engine: whether the identity holds the permission in the organization (and, if asked, whether the organization has the feature enabled). Anything the engine cannot justify is `false`; an unknown organization, a non-member and a malformed key all answer `false` the same way. Policies are not applied here: use `authorize` for that. Send the end user's token in `Uniora-Actor-Token` and the server verifies it: the question must then be about that person.

- **Scope:** `check`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `organizationId` | string (1–200 chars) | yes | The organization the question is about. |
| `permission` | string (1–200 chars) | no | The permission the identity needs. |
| `feature` | string (1–200 chars) | no | The feature the organization needs enabled. |
| `teamId` | string (1–200 chars) | no | Ask inside this team: it can only narrow the answer. |

Optionally send `Uniora-Actor-Token` (the user's own token): the server verifies it, the question must be about that user, and `authorize` takes the session facts from it.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `allowed` | boolean | `true` only when every part of the question holds. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `404` `organization_not_found`

**Example: May Ana read reports?**

```bash
curl -X POST "https://uniora.example.com/v1/check" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permission": "reports.read"
  }'
```

```ts
const result = await uniora.decisions.check(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permission: "reports.read",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": true
}
```

**Example: A member without the permission**

```bash
curl -X POST "https://uniora.example.com/v1/check" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "bob"
    },
    "organizationId": "org_acme",
    "permission": "reports.read"
  }'
```

```ts
const result = await uniora.decisions.check(
  {
    identity: { subject: "bob" },
    organizationId: "org_acme",
    permission: "reports.read",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": false
}
```

**Example: A malformed question is refused, not guessed**

```bash
curl -X POST "https://uniora.example.com/v1/check" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme"
  }'
```

```ts
await uniora.decisions.check({ identity: { subject: "ana" }, organizationId: "org_acme" });
```

```http
HTTP/1.1 400 Bad Request

{
  "type": "urn:uniora:error:invalid_request",
  "title": "Bad Request",
  "status": 400,
  "code": "invalid_request",
  "requestId": "req_xxxxxxxxxxxxxxx2",
  "errors": [
    {
      "path": "permission",
      "code": "required"
    }
  ]
}
```

### `POST /v1/check:batch`  <a id="decisions-checkbatch"></a>

**Several questions about one identity in one round trip** · operation `decisions.checkBatch`

Each check is evaluated independently, in the order given, and the answers come back in the same order. Use it to render a whole screen in one call. A malformed check answers `false` for that entry only. Send the end user's token in `Uniora-Actor-Token` and the server verifies it: the question must then be about that person.

- **Scope:** `check`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `organizationId` | string (1–200 chars) | yes | The organization the questions are about. |
| `checks` | array (≤ 1000) | yes | At most the server's batch limit (50 unless configured). |
| `checks[].permission` | string (1–200 chars) | no | The permission the identity needs. |
| `checks[].feature` | string (1–200 chars) | no | The feature the organization needs enabled. |
| `checks[].teamId` | string (1–200 chars) | no | Ask inside this team: it can only narrow the answer. |

Optionally send `Uniora-Actor-Token` (the user's own token): the server verifies it, the question must be about that user, and `authorize` takes the session facts from it.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `results` | array (≤ 1000) |  |
| `results[].allowed` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `404` `organization_not_found`

**Example: Several questions in one round trip**

```bash
curl -X POST "https://uniora.example.com/v1/check:batch" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "checks": [
      {
        "permission": "reports.read"
      },
      {
        "permission": "vehicles.delete"
      }
    ]
  }'
```

```ts
const result = await uniora.decisions.checkBatch(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    checks: [{ permission: "reports.read" }, { permission: "vehicles.delete" }],
  },
);
```

```http
HTTP/1.1 200 OK

{
  "results": [
    {
      "allowed": true
    },
    {
      "allowed": false
    }
  ]
}
```

### `POST /v1/authorize`  <a id="decisions-authorize"></a>

**The full decision, with the organization's policies** · operation `decisions.authorize`

Like `check`, and then the organization's policies are applied on top of the roles (they can only restrict). Pass what YOUR server knows: the resource, the signals about the request (`context`) and how the person authenticated (`session`). UNIORA cannot verify those, so never copy them from what the end user sent. The answer never throws: a failure while deciding is `allowed: false`. When the refusal comes only from policies that stronger or fresher authentication could satisfy, `stepUp` says so: send the person to your own sign-in flow and ask again. With a verified `Uniora-Actor-Token` the server takes the `session` from the token (`auth_time`, `amr`, `acr`) and refuses a `session` in the body: facts the user's own provider signed, instead of what your server says.

- **Scope:** `check`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `organizationId` | string (1–200 chars) | yes | The organization the question is about. |
| `permission` | string (1–200 chars) | yes | The permission the identity needs. |
| `teamId` | string (1–200 chars) | no | Ask inside this team: it can only narrow the answer. |
| `resource` | object | no | The thing the question is about. |
| `resource.type` | string (1–64 chars) | yes | What kind of resource (`vehicle`, `ticket`): policies are matched on it. |
| `resource.id` | string (1–200 chars) | yes | The resource's id in your database. |
| `resource.organizationId` | string (1–200 chars) | yes | The organization the resource belongs to, as YOUR database says. A mismatch is `cross_tenant_resource`. |
| `resource.teamIds` | array (≤ 50) | no |  |
| `resource.attributes` | object (free keys) | no | The values of the attributes the policies declare (`status`, `ownerIdentity`...). |
| `context` | object (free keys) | no | Signals about the request that your server verified (`{ "ipCountry": "ES" }`). Only the ones a policy declares are used. |
| `session` | object | no | How the person authenticated, as your server's authentication states it. |
| `session.authenticatedAt` | string (date-time) | no | When the person last proved who they are (a sign-in or a step-up), NOT when the session began. |
| `session.startedAt` | string (date-time) | no | When the session began. |
| `session.mfa` | boolean | no | Whether a second factor was used. |
| `session.assuranceLevel` | integer (0–100) | no |  |
| `session.methods` | array (≤ 16) | no |  |
| `requireApplicablePolicy` | boolean | no | A protected operation: with no applicable policy the answer is deny. |

Optionally send `Uniora-Actor-Token` (the user's own token): the server verifies it, the question must be about that user, and `authorize` takes the session facts from it.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `allowed` | boolean | Check this, not `decision`. |
| `decision` | `allow` \| `deny` \| `indeterminate` | Only `allow` lets the operation go on. |
| `reason` | `allowed` \| `malformed_input` \| `cross_tenant_resource` \| `organization_inactive` \| `membership_inactive` \| `permission_denied` \| `policy_denied` \| `policy_indeterminate` \| `no_applicable_policy` \| `evaluation_error` \| `policy_set_too_large` | Why. Stable codes; only ever added. |
| `via` | `membership` \| `support_grant`, may be absent | What granted the permission. |
| `policyRevision` | integer (0–…) or `null` | The revision of the organization's policy set that the decision used (`0` when it has no policies yet); `null` when the roles refused first, so no policy was consulted. Key any cache of decisions on it. |
| `stepUp` | object, may be absent | Present only when stronger or fresher authentication could change the answer. Do not echo the keys to the person. |
| `stepUp.policyKeys` | array (≤ 100) |  |
| `evaluatedAt` | string (date-time) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `404` `organization_not_found`

**Example: The full decision, with a resource of the organization**

```bash
curl -X POST "https://uniora.example.com/v1/authorize" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permission": "reports.read",
    "resource": {
      "type": "report",
      "id": "rep_42",
      "organizationId": "org_acme"
    }
  }'
```

```ts
const result = await uniora.decisions.authorize(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permission: "reports.read",
    resource: { type: "report", id: "rep_42", organizationId: "org_acme" },
  },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": true,
  "decision": "allow",
  "reason": "allowed",
  "via": "membership",
  "policyRevision": 0,
  "evaluatedAt": "2026-03-02T09:00:00.000Z"
}
```

**Example: A resource of ANOTHER organization is never allowed**

```bash
curl -X POST "https://uniora.example.com/v1/authorize" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permission": "reports.read",
    "resource": {
      "type": "report",
      "id": "rep_99",
      "organizationId": "org_globex"
    }
  }'
```

```ts
const result = await uniora.decisions.authorize(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permission: "reports.read",
    resource: { type: "report", id: "rep_99", organizationId: "org_globex" },
  },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": false,
  "decision": "deny",
  "reason": "cross_tenant_resource",
  "policyRevision": null,
  "evaluatedAt": "2026-03-02T09:01:00.000Z"
}
```

**Example: With the user's token the session comes from the token: recently signed in with a second factor**

```bash
curl -X POST "https://uniora.example.com/v1/authorize" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permission": "reports.read",
    "resource": {
      "type": "report",
      "id": "rep_42",
      "organizationId": "org_acme"
    }
  }'
```

```ts
const result = await uniora.decisions.authorize(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permission: "reports.read",
    resource: { type: "report", id: "rep_42", organizationId: "org_acme" },
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": false,
  "decision": "deny",
  "reason": "policy_denied",
  "via": "membership",
  "policyRevision": 4,
  "evaluatedAt": "2026-03-02T09:02:00.000Z"
}
```

**Example: From now on the policy decides**

```bash
curl -X POST "https://uniora.example.com/v1/authorize" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permission": "reports.read"
  }'
```

```ts
const result = await uniora.decisions.authorize(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permission: "reports.read",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": false,
  "decision": "deny",
  "reason": "policy_denied",
  "via": "membership",
  "policyRevision": 4,
  "evaluatedAt": "2026-03-02T09:03:00.000Z"
}
```

### `POST /v1/snapshots`  <a id="decisions-snapshot"></a>

**A bounded set of decisions for a UI, in one call** · operation `decisions.snapshot`

Resolves exactly the permissions and features listed, for one identity in one organization. It is bounded on purpose: this is not "everything this person can do" (which is not even defined for an Owner). A key you did not list is absent, and a consumer must treat an absent key as denied. Safe to hand to client-side UI after your own server authorizes the request. Send the end user's token in `Uniora-Actor-Token` and the server verifies it: the question must then be about that person.

- **Scope:** `check`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `organizationId` | string (1–200 chars) | yes | The organization the snapshot is about. |
| `permissions` | array (≤ 100) | no |  |
| `features` | array (≤ 100) | no |  |

Optionally send `Uniora-Actor-Token` (the user's own token): the server verifies it, the question must be about that user, and `authorize` takes the session facts from it.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `organizationId` | string (≤ 200 chars) |  |
| `permissions` | object (free keys) |  |
| `features` | object (free keys) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `404` `organization_not_found`

**Example: What a screen needs, in one call**

```bash
curl -X POST "https://uniora.example.com/v1/snapshots" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "organizationId": "org_acme",
    "permissions": [
      "reports.read",
      "vehicles.delete"
    ],
    "features": [
      "advanced_reports"
    ]
  }'
```

```ts
const result = await uniora.decisions.snapshot(
  {
    identity: { subject: "ana" },
    organizationId: "org_acme",
    permissions: ["reports.read", "vehicles.delete"],
    features: ["advanced_reports"],
  },
);
```

```http
HTTP/1.1 200 OK

{
  "organizationId": "org_acme",
  "permissions": {
    "reports.read": true,
    "vehicles.delete": false
  },
  "features": {
    "advanced_reports": false
  }
}
```

## Organizations

Read organizations, and create one with its first Owner.

### `GET /v1/organizations`  <a id="organizations-list"></a>

**List organizations** · operation `organizations.list`

Only the organizations this API client may access: all of them for a client with the `*` allowlist, otherwise exactly the ones on its list. Ordered by creation time.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |
| `status` | `active` \| `suspended` \| `archived` | no | (query) |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].slug` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars) |  |
| `items[].status` | `active` \| `suspended` \| `archived` | `suspended` and `archived` organizations are denied every decision. |
| `items[].createdAt` | string (date-time) |  |
| `items[].version` | integer (1–…) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`

**Example: The organizations this client may reach**

```bash
curl -X GET "https://uniora.example.com/v1/organizations?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.list({ limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "org_acme",
      "slug": "acme",
      "name": "Acme",
      "status": "active",
      "createdAt": "2026-03-02T09:04:00.000Z",
      "version": 1
    },
    {
      "id": "org_globex",
      "slug": "globex",
      "name": "Globex",
      "status": "active",
      "createdAt": "2026-03-02T09:05:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

**Example: A call with no key**

```bash
curl -X GET "https://uniora.example.com/v1/organizations"
```

```ts
await uniora.organizations.list();
```

```http
HTTP/1.1 401 Unauthorized

{
  "type": "urn:uniora:error:unauthenticated",
  "title": "Unauthorized",
  "status": 401,
  "code": "unauthenticated",
  "requestId": "req_xxxxxxxxxxxxxxx3"
}
```

### `GET /v1/organizations/:organizationId`  <a id="organizations-get"></a>

**Get an organization** · operation `organizations.get`

An organization outside this client's allowlist answers exactly like one that does not exist.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `status` | `active` \| `suspended` \| `archived` | `suspended` and `archived` organizations are denied every decision. |
| `createdAt` | string (date-time) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `organization_not_found`

**Example: One organization**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.get({ organizationId: "org_acme" });
```

```http
HTTP/1.1 200 OK

{
  "id": "org_acme",
  "slug": "acme",
  "name": "Acme",
  "status": "active",
  "createdAt": "2026-03-02T09:06:00.000Z",
  "version": 1
}
```

### `GET /v1/organizations/:organizationId/features`  <a id="organizations-features"></a>

**What an organization has unlocked** · operation `organizations.features`

The effective state of each feature (the override, else the default, and every parent on) and why. Paged by feature key.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].enabled` | boolean | What a check sees: the organization's override, else the default, and every parent on. |
| `items[].reason` | `enabled` \| `disabled` \| `default` \| `parent_disabled` |  |
| `items[].defaultEnabled` | boolean |  |
| `items[].parentKey` | string (≤ 200 chars), may be absent |  |
| `items[].blockedBy` | string (≤ 200 chars), may be absent |  |
| `items[].defaultReason` | string (≤ 500 chars), may be absent | For an organization without an override: why the feature was turned off everywhere (the kill switch's reason), when it was given. |
| `items[].defaultUpdatedAt` | string (date-time), may be absent | When the kill switch turned the default off, alongside `defaultReason`. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`
- `404` `organization_not_found`

**Example: Its features, as a check sees them**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/features?limit=5" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.features({ organizationId: "org_acme", limit: 5 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "key": "advanced_reports",
      "enabled": false,
      "reason": "default",
      "defaultEnabled": false
    },
    {
      "key": "legacy_exports",
      "enabled": false,
      "reason": "default",
      "defaultEnabled": false,
      "defaultReason": "Retired on 2026-10-01; use the new export instead.",
      "defaultUpdatedAt": "2026-03-02T09:07:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations`  <a id="organizations-create"></a>

**Create an organization with its first Owner** · operation `organizations.create`

The sign-up flow: the organization, its protected Owner role and the founder's membership are created together or not at all. `owner` is the person who signs up, as your auth provider knows them. The ids are generated by the server. Send an `Idempotency-Key` so a retry cannot create a second organization: the same key with the same request answers the first result with `replayed: true`; the same key with a different request is `422 idempotency_key_reused`. The new organization is outside the allowlist of any client that lists organizations, so only a client that may reach every organization can create one. `ownerProfile` (name, e-mail, avatar URL) stores who the owner is, like `PUT /v1/profiles`: it needs the `profiles:write` scope as well, and a client without it that sends one is refused.

- **Scope:** `organizations:create`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`Idempotency-Key`:** accepted, so a retry cannot repeat the change

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string (1–255 chars) | yes |  |
| `slug` | string (1–63 chars) | no | URL-safe handle, unique. Derived from the name when omitted. |
| `owner` | object | yes | Who the question is about. |
| `owner.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `owner.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `ownerProfile` | object | no | Who the owner is (name, e-mail, avatar URL), stored with them so Studio shows a person and not an id. Display data only. |
| `ownerProfile.displayName` | string (1–320 chars) or `null` | no | The person's name. Leave it out to keep what is stored; send `null` to clear it. |
| `ownerProfile.email` | string (1–320 chars) or `null` | no | The e-mail the auth provider reported (display data only). Leave it out to keep what is stored; send `null` to clear it. |
| `ownerProfile.avatarUrl` | string (1–2048 chars) or `null` | no | An `http(s)` URL of the picture: just the URL, never an image or any other kind of address. Leave it out to keep what is stored; send `null` to clear it. |

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `organization` | object |  |
| `organization.id` | string (≤ 200 chars) |  |
| `organization.slug` | string (≤ 200 chars) |  |
| `organization.name` | string (≤ 200 chars) |  |
| `organization.status` | `active` \| `suspended` \| `archived` | `suspended` and `archived` organizations are denied every decision. |
| `organization.createdAt` | string (date-time) |  |
| `organization.version` | integer (1–…) |  |
| `ownerRole` | object |  |
| `ownerRole.id` | string (≤ 200 chars) |  |
| `ownerRole.organizationId` | string (≤ 200 chars) |  |
| `ownerRole.key` | string (≤ 200 chars) |  |
| `ownerRole.name` | string (≤ 200 chars) |  |
| `ownerRole.isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `ownerRole.isSystem` | boolean |  |
| `ownerRole.description` | string (≤ 500 chars), may be absent |  |
| `ownerRole.version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `membership` | object |  |
| `membership.id` | string (≤ 200 chars) |  |
| `membership.organizationId` | string (≤ 200 chars) |  |
| `membership.identity` | object |  |
| `membership.identity.provider` | string (≤ 200 chars) |  |
| `membership.identity.subject` | string (≤ 500 chars) |  |
| `membership.roleIds` | array (≤ 1000) |  |
| `membership.status` | `active` \| `suspended` \| `blocked` |  |
| `membership.createdAt` | string (date-time) |  |
| `membership.updatedAt` | string (date-time) |  |
| `membership.lastActiveAt` | string (date-time), may be absent |  |
| `membership.invitedBy` | object, may be absent |  |
| `membership.invitedBy.provider` | string (≤ 200 chars) |  |
| `membership.invitedBy.subject` | string (≤ 500 chars) |  |
| `membership.profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `membership.profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `membership.profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `membership.profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `membership.blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `membership.blocked.at` | string (date-time) |  |
| `membership.blocked.until` | string (date-time), may be absent |  |
| `membership.version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `replayed` | boolean, may be absent | `true` when this is the answer to an earlier request with the same `Idempotency-Key`: nothing new was created. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `organization_slug_invalid`
- `409` `organization_slug_taken`
- `422` `idempotency_key_reused`

**Example: Sign-up: an organization with its first Owner**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Idempotency-Key: signup-7f3a' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Initech",
    "owner": {
      "subject": "founder-7"
    }
  }'
```

```ts
const result = await uniora.organizations.create(
  { name: "Initech", owner: { subject: "founder-7" } },
  { idempotencyKey: "signup-7f3a" },
);
```

```http
HTTP/1.1 201 Created

{
  "organization": {
    "id": "org_EXAMPLE0001_____________",
    "slug": "initech",
    "name": "Initech",
    "status": "active",
    "createdAt": "2026-03-02T09:08:00.000Z",
    "version": 1
  },
  "ownerRole": {
    "id": "role_EXAMPLE0002_____________",
    "organizationId": "org_EXAMPLE0001_____________",
    "key": "owner",
    "name": "Owner",
    "isOwnerRole": true,
    "isSystem": false,
    "version": 1
  },
  "membership": {
    "id": "mem_EXAMPLE0003_____________",
    "organizationId": "org_EXAMPLE0001_____________",
    "identity": {
      "provider": "main",
      "subject": "founder-7"
    },
    "roleIds": [
      "role_EXAMPLE0002_____________"
    ],
    "status": "active",
    "createdAt": "2026-03-02T09:09:00.000Z",
    "updatedAt": "2026-03-02T09:10:00.000Z",
    "version": 1
  }
}
```

**Example: The same request again answers the first result**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Idempotency-Key: signup-7f3a' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Initech",
    "owner": {
      "subject": "founder-7"
    }
  }'
```

```ts
const result = await uniora.organizations.create(
  { name: "Initech", owner: { subject: "founder-7" } },
  { idempotencyKey: "signup-7f3a" },
);
```

```http
HTTP/1.1 201 Created

{
  "organization": {
    "id": "org_EXAMPLE0001_____________",
    "slug": "initech",
    "name": "Initech",
    "status": "active",
    "createdAt": "2026-03-02T09:11:00.000Z",
    "version": 1
  },
  "ownerRole": {
    "id": "role_EXAMPLE0002_____________",
    "organizationId": "org_EXAMPLE0001_____________",
    "key": "owner",
    "name": "Owner",
    "isOwnerRole": true,
    "isSystem": false,
    "version": 1
  },
  "membership": {
    "id": "mem_EXAMPLE0003_____________",
    "organizationId": "org_EXAMPLE0001_____________",
    "identity": {
      "provider": "main",
      "subject": "founder-7"
    },
    "roleIds": [
      "role_EXAMPLE0002_____________"
    ],
    "status": "active",
    "createdAt": "2026-03-02T09:12:00.000Z",
    "updatedAt": "2026-03-02T09:13:00.000Z",
    "version": 1
  },
  "replayed": true
}
```

**Example: The same key for a different request is refused**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Idempotency-Key: signup-7f3a' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Initech Europe",
    "owner": {
      "subject": "founder-7"
    }
  }'
```

```ts
await uniora.organizations.create(
  { name: "Initech Europe", owner: { subject: "founder-7" } },
  { idempotencyKey: "signup-7f3a" },
);
```

```http
HTTP/1.1 422 Unprocessable Content

{
  "type": "urn:uniora:error:idempotency_key_reused",
  "title": "Unprocessable Content",
  "status": 422,
  "code": "idempotency_key_reused",
  "requestId": "req_xxxxxxxxxxxxxxx4"
}
```

**Example: Sign-up that also stores who the owner is**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Initech Labs",
    "owner": {
      "subject": "founder-8"
    },
    "ownerProfile": {
      "displayName": "Dana Lee",
      "email": "dana@initech.example"
    }
  }'
```

```ts
const result = await uniora.organizations.create(
  {
    name: "Initech Labs",
    owner: { subject: "founder-8" },
    ownerProfile: { displayName: "Dana Lee", email: "dana@initech.example" },
  },
);
```

```http
HTTP/1.1 201 Created

{
  "organization": {
    "id": "00000000-0000-4000-8000-000000000001",
    "slug": "initech-labs",
    "name": "Initech Labs",
    "status": "active",
    "createdAt": "2026-03-02T09:14:00.000Z",
    "version": 1
  },
  "ownerRole": {
    "id": "00000000-0000-4000-8000-000000000002",
    "organizationId": "00000000-0000-4000-8000-000000000001",
    "key": "owner",
    "name": "Owner",
    "isOwnerRole": true,
    "isSystem": false,
    "version": 1
  },
  "membership": {
    "id": "00000000-0000-4000-8000-000000000003",
    "organizationId": "00000000-0000-4000-8000-000000000001",
    "identity": {
      "provider": "main",
      "subject": "founder-8"
    },
    "roleIds": [
      "00000000-0000-4000-8000-000000000002"
    ],
    "status": "active",
    "createdAt": "2026-03-02T09:15:00.000Z",
    "updatedAt": "2026-03-02T09:16:00.000Z",
    "version": 1
  }
}
```

**Example: An organization that will be deleted**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Idempotency-Key: scratch-co' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Scratch Co",
    "slug": "scratch-co",
    "owner": {
      "subject": "founder-9"
    }
  }'
```

```ts
const result = await uniora.organizations.create(
  {
    name: "Scratch Co",
    slug: "scratch-co",
    owner: { subject: "founder-9" },
  },
  { idempotencyKey: "scratch-co" },
);
```

```http
HTTP/1.1 201 Created

{
  "organization": {
    "id": "org_EXAMPLE0004_____________",
    "slug": "scratch-co",
    "name": "Scratch Co",
    "status": "active",
    "createdAt": "2026-03-02T09:17:00.000Z",
    "version": 1
  },
  "ownerRole": {
    "id": "role_EXAMPLE0005_____________",
    "organizationId": "org_EXAMPLE0004_____________",
    "key": "owner",
    "name": "Owner",
    "isOwnerRole": true,
    "isSystem": false,
    "version": 1
  },
  "membership": {
    "id": "mem_EXAMPLE0006_____________",
    "organizationId": "org_EXAMPLE0004_____________",
    "identity": {
      "provider": "main",
      "subject": "founder-9"
    },
    "roleIds": [
      "role_EXAMPLE0005_____________"
    ],
    "status": "active",
    "createdAt": "2026-03-02T09:18:00.000Z",
    "updatedAt": "2026-03-02T09:19:00.000Z",
    "version": 1
  }
}
```

**Example: Another one, for the platform**

```bash
curl -X POST "https://uniora.example.com/v1/organizations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Idempotency-Key: globex-spare' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Globex Spare",
    "slug": "globex-spare",
    "owner": {
      "subject": "founder-10"
    }
  }'
```

```ts
const result = await uniora.organizations.create(
  {
    name: "Globex Spare",
    slug: "globex-spare",
    owner: { subject: "founder-10" },
  },
  { idempotencyKey: "globex-spare" },
);
```

```http
HTTP/1.1 201 Created

{
  "organization": {
    "id": "org_EXAMPLE0007_____________",
    "slug": "globex-spare",
    "name": "Globex Spare",
    "status": "active",
    "createdAt": "2026-03-02T09:20:00.000Z",
    "version": 1
  },
  "ownerRole": {
    "id": "role_EXAMPLE0008_____________",
    "organizationId": "org_EXAMPLE0007_____________",
    "key": "owner",
    "name": "Owner",
    "isOwnerRole": true,
    "isSystem": false,
    "version": 1
  },
  "membership": {
    "id": "mem_EXAMPLE0009_____________",
    "organizationId": "org_EXAMPLE0007_____________",
    "identity": {
      "provider": "main",
      "subject": "founder-10"
    },
    "roleIds": [
      "role_EXAMPLE0008_____________"
    ],
    "status": "active",
    "createdAt": "2026-03-02T09:21:00.000Z",
    "updatedAt": "2026-03-02T09:22:00.000Z",
    "version": 1
  }
}
```

### `POST /v1/organizations/:organizationId/delete`  <a id="organizations-delete"></a>

**Delete an organization for good** · operation `organizations.delete`

Archives the organization (everybody is locked out, and it can never be reactivated), removes it in short batches and leaves only a tombstone without name or slug; its id is never reused. `audit` is required: `retain` keeps the organization's audit entries, `erase` removes them while the hash chain keeps verifying. The call works for a part of the server's request time limit and then answers `state: "deleting"`: send the SAME request again to continue (it is idempotent, and answers `state: "deleted"` with the tombstone once finished). `If-Match` refuses a stale copy of the organization when the deletion starts. Deleting needs a client that may reach every organization. Nothing in this call authorizes the person behind it: it is for your own trusted backend or job, which decides who may delete.

- **Scope:** `organizations:delete`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `confirmSlug` | string (1–200 chars) | yes | The organization's CURRENT slug, typed back. A different one refuses the request and deletes nothing. |
| `reason` | string (1–500 chars) | yes | Why. Required; kept in the tombstone and in the audit log. |
| `audit` | `retain` \| `erase` | yes | What happens to the organization's audit trail. No default: `retain` keeps its entries exactly as they were, `erase` removes them without breaking the hash chain. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `state` | `deleting` \| `deleted` | `deleting`: archived for good and being emptied, call again with the same request to continue. `deleted`: it is gone and only this record remains. |
| `organizationId` | string (≤ 200 chars) |  |
| `requestedBy` | object |  |
| `requestedBy.provider` | string (≤ 200 chars) |  |
| `requestedBy.subject` | string (≤ 500 chars) |  |
| `reason` | string (≤ 500 chars) |  |
| `audit` | `retain` \| `erase` | What happens to the organization's audit trail: `retain` keeps it, `erase` removes it while the chain keeps verifying. |
| `requestedAt` | string (date-time), may be absent | When the deletion was requested. Present while `deleting`. |
| `createdAt` | string (date-time), may be absent | When the organization was created. Present once `deleted`. |
| `deletedAt` | string (date-time), may be absent | When it was deleted. Present once `deleted`. |
| `removed` | object | How many rows each batched area lost. Everything small (roles, policies, features, ...) goes with the organization row and is not counted. |
| `removed.members` | integer (0–…) | Memberships removed so far. |
| `removed.invitations` | integer (0–…) | Invitations removed so far. |
| `removed.teams` | integer (0–…) | Teams removed so far. |
| `removed.supportGrants` | integer (0–…) | Support grants removed so far. |
| `removed.outboxEvents` | integer (0–…) | Outbox events removed so far (only with `erase`). |
| `removed.auditEntries` | integer (0–…) | Audit entries erased so far (only with `erase`). |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `organization_confirmation_mismatch`
- `400` `organization_deletion_invalid`
- `404` `organization_not_found`
- `409` `organization_deletion_conflict`
- `412` `organization_version_conflict`

**Example: The slug must be typed back, or nothing is deleted**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_EXAMPLE0004_____________/delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "confirmSlug": "scratch",
    "reason": "Customer asked for erasure, ticket 4821",
    "audit": "erase"
  }'
```

```ts
await uniora.organizations.delete(
  {
    organizationId: "org_EXAMPLE0004_____________",
    confirmSlug: "scratch",
    reason: "Customer asked for erasure, ticket 4821",
    audit: "erase",
  },
);
```

```http
HTTP/1.1 400 Bad Request

{
  "type": "urn:uniora:error:organization_confirmation_mismatch",
  "title": "Bad Request",
  "status": 400,
  "code": "organization_confirmation_mismatch",
  "requestId": "req_xxxxxxxxxxxxxxx5"
}
```

**Example: Delete it for good, erasing its audit trail**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_EXAMPLE0004_____________/delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "confirmSlug": "scratch-co",
    "reason": "Customer asked for erasure, ticket 4821",
    "audit": "erase"
  }'
```

```ts
const result = await uniora.organizations.delete(
  {
    organizationId: "org_EXAMPLE0004_____________",
    confirmSlug: "scratch-co",
    reason: "Customer asked for erasure, ticket 4821",
    audit: "erase",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "state": "deleted",
  "organizationId": "org_EXAMPLE0004_____________",
  "requestedBy": {
    "provider": "uniora-api",
    "subject": "apc_EXAMPLE00001"
  },
  "reason": "Customer asked for erasure, ticket 4821",
  "audit": "erase",
  "createdAt": "2026-03-02T09:23:00.000Z",
  "deletedAt": "2026-03-02T09:24:00.000Z",
  "removed": {
    "members": 1,
    "invitations": 0,
    "teams": 0,
    "supportGrants": 0,
    "outboxEvents": 1,
    "auditEntries": 3
  }
}
```

**Example: Repeating it answers the same tombstone**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_EXAMPLE0004_____________/delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "confirmSlug": "scratch-co",
    "reason": "Customer asked for erasure, ticket 4821",
    "audit": "erase"
  }'
```

```ts
const result = await uniora.organizations.delete(
  {
    organizationId: "org_EXAMPLE0004_____________",
    confirmSlug: "scratch-co",
    reason: "Customer asked for erasure, ticket 4821",
    audit: "erase",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "state": "deleted",
  "organizationId": "org_EXAMPLE0004_____________",
  "requestedBy": {
    "provider": "uniora-api",
    "subject": "apc_EXAMPLE00001"
  },
  "reason": "Customer asked for erasure, ticket 4821",
  "audit": "erase",
  "createdAt": "2026-03-02T09:25:00.000Z",
  "deletedAt": "2026-03-02T09:26:00.000Z",
  "removed": {
    "members": 1,
    "invitations": 0,
    "teams": 0,
    "supportGrants": 0,
    "outboxEvents": 1,
    "auditEntries": 3
  }
}
```

### `GET /v1/organizations/:organizationId/deletion`  <a id="organizations-deletion"></a>

**Read the deletion of an organization** · operation `organizations.deletion`

The deletion in progress (`state: "deleting"`) or the tombstone of a finished one (`state: "deleted"`); `organization_deletion_not_found` when this organization was never deleted. Needs a client that may reach every organization, because a deleted organization is on nobody's allowlist.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `state` | `deleting` \| `deleted` | `deleting`: archived for good and being emptied, call again with the same request to continue. `deleted`: it is gone and only this record remains. |
| `organizationId` | string (≤ 200 chars) |  |
| `requestedBy` | object |  |
| `requestedBy.provider` | string (≤ 200 chars) |  |
| `requestedBy.subject` | string (≤ 500 chars) |  |
| `reason` | string (≤ 500 chars) |  |
| `audit` | `retain` \| `erase` | What happens to the organization's audit trail: `retain` keeps it, `erase` removes it while the chain keeps verifying. |
| `requestedAt` | string (date-time), may be absent | When the deletion was requested. Present while `deleting`. |
| `createdAt` | string (date-time), may be absent | When the organization was created. Present once `deleted`. |
| `deletedAt` | string (date-time), may be absent | When it was deleted. Present once `deleted`. |
| `removed` | object | How many rows each batched area lost. Everything small (roles, policies, features, ...) goes with the organization row and is not counted. |
| `removed.members` | integer (0–…) | Memberships removed so far. |
| `removed.invitations` | integer (0–…) | Invitations removed so far. |
| `removed.teams` | integer (0–…) | Teams removed so far. |
| `removed.supportGrants` | integer (0–…) | Support grants removed so far. |
| `removed.outboxEvents` | integer (0–…) | Outbox events removed so far (only with `erase`). |
| `removed.auditEntries` | integer (0–…) | Audit entries erased so far (only with `erase`). |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `organization_deletion_not_found`

**Example: Read the tombstone**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_EXAMPLE0004_____________/deletion" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.deletion(
  { organizationId: "org_EXAMPLE0004_____________" },
);
```

```http
HTTP/1.1 200 OK

{
  "state": "deleted",
  "organizationId": "org_EXAMPLE0004_____________",
  "requestedBy": {
    "provider": "uniora-api",
    "subject": "apc_EXAMPLE00001"
  },
  "reason": "Customer asked for erasure, ticket 4821",
  "audit": "erase",
  "createdAt": "2026-03-02T09:27:00.000Z",
  "deletedAt": "2026-03-02T09:28:00.000Z",
  "removed": {
    "members": 1,
    "invitations": 0,
    "teams": 0,
    "supportGrants": 0,
    "outboxEvents": 1,
    "auditEntries": 3
  }
}
```

**Example: An organization that was never deleted**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/deletion" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
await uniora.organizations.deletion({ organizationId: "org_acme" });
```

```http
HTTP/1.1 404 Not Found

{
  "type": "urn:uniora:error:organization_deletion_not_found",
  "title": "Not Found",
  "status": 404,
  "code": "organization_deletion_not_found",
  "requestId": "req_xxxxxxxxxxxxxxx6"
}
```

### `GET /v1/organization-deletions`  <a id="organizations-deletions"></a>

**List deleted organizations or deletions in progress** · operation `organizations.deletions`

`state=deleted` (the default) lists tombstones, newest first; `state=deleting` lists the deletions in progress, oldest request first, for a janitor that continues what a crash left half way (repeat the `organizations.delete` call of each). Keyset paged. Needs a client that may reach every organization.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `state` | `deleting` \| `deleted` | no | (query) Default `deleted`. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].state` | `deleting` \| `deleted` | `deleting`: archived for good and being emptied, call again with the same request to continue. `deleted`: it is gone and only this record remains. |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].requestedBy` | object |  |
| `items[].requestedBy.provider` | string (≤ 200 chars) |  |
| `items[].requestedBy.subject` | string (≤ 500 chars) |  |
| `items[].reason` | string (≤ 500 chars) |  |
| `items[].audit` | `retain` \| `erase` | What happens to the organization's audit trail: `retain` keeps it, `erase` removes it while the chain keeps verifying. |
| `items[].requestedAt` | string (date-time), may be absent | When the deletion was requested. Present while `deleting`. |
| `items[].createdAt` | string (date-time), may be absent | When the organization was created. Present once `deleted`. |
| `items[].deletedAt` | string (date-time), may be absent | When it was deleted. Present once `deleted`. |
| `items[].removed` | object | How many rows each batched area lost. Everything small (roles, policies, features, ...) goes with the organization row and is not counted. |
| `items[].removed.members` | integer (0–…) | Memberships removed so far. |
| `items[].removed.invitations` | integer (0–…) | Invitations removed so far. |
| `items[].removed.teams` | integer (0–…) | Teams removed so far. |
| `items[].removed.supportGrants` | integer (0–…) | Support grants removed so far. |
| `items[].removed.outboxEvents` | integer (0–…) | Outbox events removed so far (only with `erase`). |
| `items[].removed.auditEntries` | integer (0–…) | Audit entries erased so far (only with `erase`). |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`

**Example: The deleted organizations, newest first**

```bash
curl -X GET "https://uniora.example.com/v1/organization-deletions?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.deletions({ limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "state": "deleted",
      "organizationId": "org_EXAMPLE0004_____________",
      "requestedBy": {
        "provider": "uniora-api",
        "subject": "apc_EXAMPLE00001"
      },
      "reason": "Customer asked for erasure, ticket 4821",
      "audit": "erase",
      "createdAt": "2026-03-02T09:29:00.000Z",
      "deletedAt": "2026-03-02T09:30:00.000Z",
      "removed": {
        "members": 1,
        "invitations": 0,
        "teams": 0,
        "supportGrants": 0,
        "outboxEvents": 1,
        "auditEntries": 3
      }
    }
  ],
  "nextCursor": null
}
```

**Example: The deletions still in progress (a janitor continues them)**

```bash
curl -X GET "https://uniora.example.com/v1/organization-deletions?limit=10&state=deleting" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.organizations.deletions({ state: "deleting", limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [],
  "nextCursor": null
}
```

## Members

An organization's members, and what an end user may change about them.

### `GET /v1/organizations/:organizationId/members`  <a id="members-list"></a>

**List an organization's members** · operation `members.list`

Ordered by member id. `q` matches the identity's subject or provider, and the name or e-mail of the profile the application stored for the person. Each member carries its `profile` when there is one.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |
| `status` | `active` \| `suspended` \| `blocked` | no | (query) |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].identity` | object |  |
| `items[].identity.provider` | string (≤ 200 chars) |  |
| `items[].identity.subject` | string (≤ 500 chars) |  |
| `items[].roleIds` | array (≤ 1000) |  |
| `items[].status` | `active` \| `suspended` \| `blocked` |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].lastActiveAt` | string (date-time), may be absent |  |
| `items[].invitedBy` | object, may be absent |  |
| `items[].invitedBy.provider` | string (≤ 200 chars) |  |
| `items[].invitedBy.subject` | string (≤ 500 chars) |  |
| `items[].profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `items[].profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `items[].profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `items[].profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `items[].blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `items[].blocked.at` | string (date-time) |  |
| `items[].blocked.until` | string (date-time), may be absent |  |
| `items[].version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`
- `404` `organization_not_found`

**Example: Its members**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/members?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.members.list({ organizationId: "org_acme", limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "mem_ana",
      "organizationId": "org_acme",
      "identity": {
        "provider": "main",
        "subject": "ana"
      },
      "roleIds": [
        "role_viewer"
      ],
      "status": "active",
      "createdAt": "2026-03-02T09:31:00.000Z",
      "updatedAt": "2026-03-02T09:32:00.000Z",
      "profile": {
        "displayName": "Ana Pérez",
        "email": "ana@example.com",
        "avatarUrl": "https://cdn.example.com/avatars/ana.png"
      },
      "version": 1
    },
    {
      "id": "mem_bob",
      "organizationId": "org_acme",
      "identity": {
        "provider": "main",
        "subject": "bob"
      },
      "roleIds": [],
      "status": "active",
      "createdAt": "2026-03-02T09:33:00.000Z",
      "updatedAt": "2026-03-02T09:34:00.000Z",
      "profile": {
        "displayName": "Bob Ruiz"
      },
      "version": 1
    },
    {
      "id": "mem_mgr",
      "organizationId": "org_acme",
      "identity": {
        "provider": "main",
        "subject": "mgr"
      },
      "roleIds": [
        "role_manager"
      ],
      "status": "active",
      "createdAt": "2026-03-02T09:35:00.000Z",
      "updatedAt": "2026-03-02T09:36:00.000Z",
      "version": 1
    },
    {
      "id": "mem_owner",
      "organizationId": "org_acme",
      "identity": {
        "provider": "main",
        "subject": "owner"
      },
      "roleIds": [
        "role_owner"
      ],
      "status": "active",
      "createdAt": "2026-03-02T09:37:00.000Z",
      "updatedAt": "2026-03-02T09:38:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/organizations/:organizationId/members/:membershipId`  <a id="members-get"></a>

**Get a member** · operation `members.get`

A member of another organization answers exactly like one that does not exist. Carries its `profile` when the application stored one.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `membership_not_found`
- `404` `organization_not_found`

**Example: One member**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/members/mem_ana" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.members.get({ organizationId: "org_acme", membershipId: "mem_ana" });
```

```http
HTTP/1.1 200 OK

{
  "id": "mem_ana",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "ana"
  },
  "roleIds": [
    "role_viewer"
  ],
  "status": "active",
  "createdAt": "2026-03-02T09:39:00.000Z",
  "updatedAt": "2026-03-02T09:40:00.000Z",
  "profile": {
    "displayName": "Ana Pérez",
    "email": "ana@example.com",
    "avatarUrl": "https://cdn.example.com/avatars/ana.png"
  },
  "version": 1
}
```

### `PUT /v1/organizations/:organizationId/members/:membershipId/roles/:roleId`  <a id="members-assignrole"></a>

**Give a member a role** · operation `members.assignRole`

The actor can only give a role if they hold every permission in it, and never to themselves. Idempotent: giving a role the member already has changes nothing. Send `If-Match` with the member's version to refuse a stale edit. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `404` `role_not_found`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: A manager gives Bob a role**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.members.assignRole(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    roleId: "role_viewer",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [
    "role_viewer"
  ],
  "status": "active",
  "createdAt": "2026-03-02T09:41:00.000Z",
  "updatedAt": "2026-03-02T09:42:00.000Z",
  "version": 2
}
```

**Example: Nobody changes their own roles**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/members/mem_mgr/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
await uniora.members.assignRole(
  {
    organizationId: "org_acme",
    membershipId: "mem_mgr",
    roleId: "role_viewer",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:access_self_change",
  "title": "Forbidden",
  "status": 403,
  "code": "access_self_change",
  "requestId": "req_xxxxxxxxxxxxxxx7"
}
```

**Example: Someone without the permission gets a plain forbidden**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: ana'
```

```ts
await uniora.members.assignRole(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    roleId: "role_viewer",
  },
  { actor: { subject: "ana" } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "requestId": "req_xxxxxxxxxxxxxxx8"
}
```

### `DELETE /v1/organizations/:organizationId/members/:membershipId/roles/:roleId`  <a id="members-unassignrole"></a>

**Take a role away from a member** · operation `members.unassignRole`

The member keeps their other roles. The Owner role does not move through here. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `404` `role_not_found`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: Take the role away, if the member is still at the version we saw**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H 'If-Match: "2"'
```

```ts
const result = await uniora.members.unassignRole(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    roleId: "role_viewer",
  },
  { actor: { subject: "mgr" }, ifMatch: 2 },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "active",
  "createdAt": "2026-03-02T09:43:00.000Z",
  "updatedAt": "2026-03-02T09:44:00.000Z",
  "version": 3
}
```

### `POST /v1/organizations/:organizationId/members/:membershipId/block`  <a id="members-block"></a>

**Block a member** · operation `members.block`

A blocked member keeps their roles and history but is denied every check until unblocked. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: The same, but proving who speaks with the user's own token**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/block" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "left the company"
  }'
```

```ts
const result = await uniora.members.block(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    reason: "left the company",
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "blocked",
  "createdAt": "2026-03-02T09:45:00.000Z",
  "updatedAt": "2026-03-02T09:46:00.000Z",
  "blocked": {
    "at": "2026-03-02T09:47:00.000Z"
  },
  "version": 4
}
```

**Example: Block a member**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/block" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "left the company"
  }'
```

```ts
const result = await uniora.members.block(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    reason: "left the company",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "6"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "blocked",
  "createdAt": "2026-03-02T09:48:00.000Z",
  "updatedAt": "2026-03-02T09:49:00.000Z",
  "blocked": {
    "at": "2026-03-02T09:50:00.000Z"
  },
  "version": 6
}
```

### `POST /v1/organizations/:organizationId/members/:membershipId/suspend`  <a id="members-suspend"></a>

**Suspend a member until a date** · operation `members.suspend`

Like a block that ends by itself at `until`, with no job to run. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |
| `until` | string (date-time) | yes | When the suspension ends. Must be in the future. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `membership_block_until_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: Suspend a member until a date**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/suspend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "until": "2099-01-01T00:00:00.000Z",
    "reason": "on leave"
  }'
```

```ts
const result = await uniora.members.suspend(
  {
    organizationId: "org_acme",
    membershipId: "mem_bob",
    until: "2099-01-01T00:00:00.000Z",
    reason: "on leave",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "8"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "suspended",
  "createdAt": "2026-03-02T09:51:00.000Z",
  "updatedAt": "2026-03-02T09:52:00.000Z",
  "blocked": {
    "at": "2026-03-02T09:53:00.000Z",
    "until": "2099-01-01T00:00:00.000Z"
  },
  "version": 8
}
```

### `POST /v1/organizations/:organizationId/members/:membershipId/unblock`  <a id="members-unblock"></a>

**Lift a block or a suspension** · operation `members.unblock`

The member is evaluated normally again. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `status` | `active` \| `suspended` \| `blocked` |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `lastActiveAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `profile` | object, may be absent | Present when the application has stored one for this person (`PUT /v1/profiles`). |
| `profile.displayName` | string (≤ 320 chars), may be absent | The person's name. |
| `profile.email` | string (≤ 320 chars), may be absent | The e-mail the auth provider reported. Display data only: never proof of anything. |
| `profile.avatarUrl` | string (≤ 2048 chars), may be absent | An `http(s)` URL of the picture. |
| `blocked` | object, may be absent | Present while the member is blocked or suspended. |
| `blocked.at` | string (date-time) |  |
| `blocked.until` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: Lift it (token of someone without the permission is refused)**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/unblock" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
await uniora.members.unblock(
  { organizationId: "org_acme", membershipId: "mem_bob" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "requestId": "req_xxxxxxxxxxxxxxx9"
}
```

**Example: Lift it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/unblock" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.members.unblock(
  { organizationId: "org_acme", membershipId: "mem_bob" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "active",
  "createdAt": "2026-03-02T09:54:00.000Z",
  "updatedAt": "2026-03-02T09:55:00.000Z",
  "version": 5
}
```

**Example: Lift the block**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/unblock" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.members.unblock(
  { organizationId: "org_acme", membershipId: "mem_bob" },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "7"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "active",
  "createdAt": "2026-03-02T09:56:00.000Z",
  "updatedAt": "2026-03-02T09:57:00.000Z",
  "version": 7
}
```

**Example: Lift the suspension early**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/members/mem_bob/unblock" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.members.unblock(
  { organizationId: "org_acme", membershipId: "mem_bob" },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "9"

{
  "id": "mem_bob",
  "organizationId": "org_acme",
  "identity": {
    "provider": "main",
    "subject": "bob"
  },
  "roleIds": [],
  "status": "active",
  "createdAt": "2026-03-02T09:58:00.000Z",
  "updatedAt": "2026-03-02T09:59:00.000Z",
  "version": 9
}
```

### `DELETE /v1/organizations/:organizationId/members/:membershipId`  <a id="members-remove"></a>

**Remove a member from the organization** · operation `members.remove`

Their team memberships go with it. The last Owner cannot be removed. Leaving by one's own choice is not a delegated call. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `members:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | (in the path) The membership (not the user id): `members.list` shows both. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `removed` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `membership_not_found`
- `404` `organization_not_found`
- `409` `last_owner`
- `412` `membership_version_conflict`
- `501` `actor_token_unsupported`

**Example: Remove a member from the organization**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/members/00000000-0000-4000-8000-000000000004" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.members.remove(
  {
    organizationId: "org_acme",
    membershipId: "00000000-0000-4000-8000-000000000004",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "removed": true
}
```

## Roles

Roles and the permissions they hold.

### `GET /v1/organizations/:organizationId/roles`  <a id="roles-list"></a>

**List an organization's roles** · operation `roles.list`

Ordered by role key. `q` matches the name or the key. A role's permissions are listed by `roles.permissions`.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars) |  |
| `items[].isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `items[].isSystem` | boolean |  |
| `items[].description` | string (≤ 500 chars), may be absent |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`
- `404` `organization_not_found`

**Example: Its roles**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/roles?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.roles.list({ organizationId: "org_acme", limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "role_manager",
      "organizationId": "org_acme",
      "key": "manager",
      "name": "Manager",
      "isOwnerRole": false,
      "isSystem": false
    },
    {
      "id": "role_owner",
      "organizationId": "org_acme",
      "key": "owner",
      "name": "Owner",
      "isOwnerRole": true,
      "isSystem": false
    },
    {
      "id": "role_viewer",
      "organizationId": "org_acme",
      "key": "viewer",
      "name": "Viewer",
      "isOwnerRole": false,
      "isSystem": false
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/organizations/:organizationId/roles/:roleId/permissions`  <a id="roles-permissions"></a>

**List the permissions a role grants** · operation `roles.permissions`

Paged, because a role can hold thousands of permissions. Ordered by permission key.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars), may be absent |  |
| `items[].description` | string (≤ 1000 chars), may be absent |  |
| `items[].group` | string (≤ 200 chars), may be absent |  |
| `items[].implies` | array (≤ 100), may be absent |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`
- `404` `organization_not_found`
- `404` `role_not_found`

**Example: What a role grants**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/roles/role_viewer/permissions" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.roles.permissions(
  { organizationId: "org_acme", roleId: "role_viewer" },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "key": "reports.read"
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/roles`  <a id="roles-create"></a>

**Create a role** · operation `roles.create`

The actor can only put into the role permissions they hold themselves. The key is derived from the name unless given. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `name` | string (1–100 chars) | yes | Shown to people. |
| `key` | string (1–63 chars) | no | Stable and URL-safe, unique in the organization. Cannot change later. |
| `description` | string (1–500 chars) | no |  |
| `permissionKeys` | array (≤ 200) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `isSystem` | boolean |  |
| `description` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `role_name_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `permission_not_found`
- `409` `role_exists`
- `409` `role_key_exists`
- `501` `actor_token_unsupported`

**Example: A new role**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/roles" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Support agent",
    "permissionKeys": [
      "reports.read"
    ]
  }'
```

```ts
const result = await uniora.roles.create(
  {
    organizationId: "org_acme",
    name: "Support agent",
    permissionKeys: ["reports.read"],
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/permissions

{
  "id": "00000000-0000-4000-8000-000000000005",
  "organizationId": "org_acme",
  "key": "support-agent",
  "name": "Support agent",
  "isOwnerRole": false,
  "isSystem": false,
  "version": 1
}
```

### `PATCH /v1/organizations/:organizationId/roles/:roleId`  <a id="roles-update"></a>

**Rename a role or change its description** · operation `roles.update`

Send `description: null` to clear it. The key never changes. Send `If-Match` with the role's version to refuse a stale edit. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `name` | string (1–100 chars) | no |  |
| `description` | string (1–500 chars) or `null` | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `isSystem` | boolean |  |
| `description` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `role_name_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `role_not_found`
- `409` `role_exists`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Rename it**

```bash
curl -X PATCH "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Support",
    "description": "Answers tickets"
  }'
```

```ts
const result = await uniora.roles.update(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    name: "Support",
    description: "Answers tickets",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000005",
  "organizationId": "org_acme",
  "key": "support-agent",
  "name": "Support",
  "isOwnerRole": false,
  "isSystem": false,
  "description": "Answers tickets",
  "version": 2
}
```

### `PUT /v1/organizations/:organizationId/roles/:roleId/permissions`  <a id="roles-setpermissions"></a>

**Make a role hold exactly these permissions** · operation `roles.setPermissions`

Replaces the role's permissions. The actor must hold the role's current permissions and every new one. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `permissionKeys` | array (≤ 200) | yes |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `granted` | array (≤ 1000) |  |
| `revoked` | array (≤ 1000) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `permission_not_found`
- `404` `role_not_found`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Make it hold exactly these permissions**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/permissions" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "permissionKeys": [
      "reports.read",
      "members.block"
    ]
  }'
```

```ts
const result = await uniora.roles.setPermissions(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    permissionKeys: ["reports.read", "members.block"],
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "granted": [
    "members.block"
  ],
  "revoked": []
}
```

### `PUT /v1/organizations/:organizationId/roles/:roleId/permissions/:permissionKey`  <a id="roles-grantpermission"></a>

**Add one permission to a role** · operation `roles.grantPermission`

Idempotent. The actor must hold the permission themselves. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `permissionKey` | string (1–200 chars) | yes | (in the path) The permission key. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `isSystem` | boolean |  |
| `description` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `permission_not_found`
- `404` `role_not_found`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Add one permission**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/permissions/members.remove" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.roles.grantPermission(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    permissionKey: "members.remove",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "00000000-0000-4000-8000-000000000005",
  "organizationId": "org_acme",
  "key": "support-agent",
  "name": "Support",
  "isOwnerRole": false,
  "isSystem": false,
  "description": "Answers tickets",
  "version": 4
}
```

**Example: You cannot give what you do not hold**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/permissions/vehicles.delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
await uniora.roles.grantPermission(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    permissionKey: "vehicles.delete",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:access_escalation",
  "title": "Forbidden",
  "status": 403,
  "code": "access_escalation",
  "requestId": "req_xxxxxxxxxxxxxx1x"
}
```

### `DELETE /v1/organizations/:organizationId/roles/:roleId/permissions/:permissionKey`  <a id="roles-revokepermission"></a>

**Take one permission away from a role** · operation `roles.revokePermission`

Idempotent. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `permissionKey` | string (1–200 chars) | yes | (in the path) The permission key. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `isSystem` | boolean |  |
| `description` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `role_not_found`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Take one away**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/permissions/members.remove" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.roles.revokePermission(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    permissionKey: "members.remove",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "id": "00000000-0000-4000-8000-000000000005",
  "organizationId": "org_acme",
  "key": "support-agent",
  "name": "Support",
  "isOwnerRole": false,
  "isSystem": false,
  "description": "Answers tickets",
  "version": 5
}
```

### `POST /v1/organizations/:organizationId/roles/:roleId/clone`  <a id="roles-clone"></a>

**Copy a role under a new name** · operation `roles.clone`

The copy is never a system role and the Owner role cannot be cloned. The actor must hold every permission the role holds. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `name` | string (1–100 chars) | yes |  |
| `key` | string (1–63 chars) | no |  |
| `description` | string (1–500 chars) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `isOwnerRole` | boolean | The protected Owner role: it passes every permission check. |
| `isSystem` | boolean |  |
| `description` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `owner_role_protected`
- `400` `role_name_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `role_not_found`
- `409` `role_exists`
- `409` `role_key_exists`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Copy it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000005/clone" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Support EU"
  }'
```

```ts
const result = await uniora.roles.clone(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000005",
    name: "Support EU",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000006",
  "organizationId": "org_acme",
  "key": "support-eu",
  "name": "Support EU",
  "isOwnerRole": false,
  "isSystem": false,
  "description": "Answers tickets",
  "version": 1
}
```

### `DELETE /v1/organizations/:organizationId/roles/:roleId`  <a id="roles-delete"></a>

**Delete a role** · operation `roles.delete`

`members` says what happens to the people who still hold it: `detach` (default) takes it from them, `reject` refuses while anyone holds it, and `reassignTo` gives them another role of the same organization. The Owner role and system roles cannot be deleted. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it (the four anti-escalation rules apply to them).

- **Scope:** `roles:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `roleId` | string (1–200 chars) | yes | (in the path) The role. |
| `members` | `detach` \| `reject` | no | (query) What to do with the holders. |
| `reassignTo` | string (1–200 chars) | no | (query) Give the holders this role instead. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `deleted` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `owner_role_protected`
- `400` `role_system_protected`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `role_not_found`
- `409` `role_in_use`
- `412` `role_version_conflict`
- `501` `actor_token_unsupported`

**Example: Delete the copy**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/roles/00000000-0000-4000-8000-000000000006" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.roles.delete(
  {
    organizationId: "org_acme",
    roleId: "00000000-0000-4000-8000-000000000006",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "deleted": true
}
```

## Catalog

The permissions and features registered in the deployment.

### `GET /v1/permissions`  <a id="permissions-list"></a>

**The permission catalog** · operation `permissions.list`

Every permission the project has registered. The catalog is shared by all organizations; it holds definitions, not who has them.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars), may be absent |  |
| `items[].description` | string (≤ 1000 chars), may be absent |  |
| `items[].group` | string (≤ 200 chars), may be absent |  |
| `items[].implies` | array (≤ 100), may be absent |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`

**Example: The permissions of the deployment**

```bash
curl -X GET "https://uniora.example.com/v1/permissions?limit=5" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.permissions.list({ limit: 5 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "key": "api_keys.manage",
      "name": "Manage API keys",
      "description": "Create, change, rotate and revoke the API keys of the organization.",
      "group": "Integrations",
      "implies": [
        "api_keys.read"
      ]
    },
    {
      "key": "api_keys.read",
      "name": "See API keys",
      "description": "See the API keys of the organization and the scopes they can take.",
      "group": "Integrations"
    },
    {
      "key": "members.block"
    },
    {
      "key": "members.invite"
    },
    {
      "key": "members.remove"
    }
  ],
  "nextCursor": "EXAMPLE_OPAQUE_CURSOR"
}
```

### `GET /v1/features`  <a id="features-list"></a>

**The feature catalog** · operation `features.list`

Every feature the project has registered, with its default and parent. What an organization has unlocked is `organizations.features`.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars) |  |
| `items[].description` | string (≤ 1000 chars), may be absent |  |
| `items[].defaultEnabled` | boolean |  |
| `items[].parentKey` | string (≤ 200 chars), may be absent |  |
| `items[].reason` | string (≤ 500 chars), may be absent | Why the kill switch (`disableEverywhere`) turned the default off, when it was given. Absent otherwise. |
| `items[].updatedAt` | string (date-time), may be absent | When the kill switch last turned the default off. Absent if it never did or the default was subsequently turned back on. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`

**Example: The features of the deployment**

```bash
curl -X GET "https://uniora.example.com/v1/features?limit=5" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.features.list({ limit: 5 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "key": "advanced_reports",
      "name": "Advanced reports",
      "defaultEnabled": false
    },
    {
      "key": "legacy_exports",
      "name": "Legacy exports",
      "defaultEnabled": false,
      "reason": "Retired on 2026-10-01; use the new export instead.",
      "updatedAt": "2026-03-02T10:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/features/:featureKey`  <a id="features-get"></a>

**Read a feature definition** · operation `features.get`

Read the definition for an exact catalog key and its current version. Use its ETag as If-Match to update the default.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `featureKey` | string (1–200 chars) | yes | (in the path) The feature's exact catalog key. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `defaultEnabled` | boolean |  |
| `parentKey` | string (≤ 200 chars), may be absent |  |
| `reason` | string (≤ 500 chars), may be absent | Why the kill switch (`disableEverywhere`) turned the default off, when it was given. Absent otherwise. |
| `updatedAt` | string (date-time), may be absent | When the kill switch last turned the default off. Absent if it never did or the default was subsequently turned back on. |
| `version` | integer (1–999999999999999) | The feature definition's current version. Pass it as If-Match to change the default. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `feature_unknown`
- `501` `feature_defaults_unsupported`

**Example: Read the current definition before changing its default**

```bash
curl -X GET "https://uniora.example.com/v1/features/advanced_reports" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.features.get({ featureKey: "advanced_reports" });
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "key": "advanced_reports",
  "name": "Advanced reports",
  "defaultEnabled": false,
  "version": 4
}
```

### `PATCH /v1/features/:featureKey/default`  <a id="features-setdefault"></a>

**Change the default of a feature** · operation `features.setDefault`

Change what organizations without an override receive. Explicit overrides and the parent relationship stay intact. Turning the default on clears the kill-switch reason and date. The supplied version must still be current, even if the request sets the same value. Every successful write returns a new version and is audited.

- **Scope:** `features:write`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** required. Send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `featureKey` | string (1–200 chars) | yes | (in the path) The feature's exact catalog key. |
| `defaultEnabled` | boolean | yes | Whether organizations without an override get the feature, subject to its parent. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `defaultEnabled` | boolean |  |
| `parentKey` | string (≤ 200 chars), may be absent |  |
| `reason` | string (≤ 500 chars), may be absent | Why the kill switch (`disableEverywhere`) turned the default off, when it was given. Absent otherwise. |
| `updatedAt` | string (date-time), may be absent | When the kill switch last turned the default off. Absent if it never did or the default was subsequently turned back on. |
| `version` | integer (1–999999999999999) | The feature definition's current version. Pass it as If-Match to change the default. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `feature_unknown`
- `412` `feature_definition_version_conflict`
- `501` `feature_defaults_unsupported`

**Example: Turn the default on for organizations without an override**

```bash
curl -X PATCH "https://uniora.example.com/v1/features/advanced_reports/default" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'If-Match: "4"' \
  -H "Content-Type: application/json" \
  -d '{
    "defaultEnabled": true
  }'
```

```ts
const result = await uniora.features.setDefault(
  { featureKey: "advanced_reports", defaultEnabled: true },
  { ifMatch: 4 },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "key": "advanced_reports",
  "name": "Advanced reports",
  "defaultEnabled": true,
  "version": 5
}
```

## Teams

Teams, their tree and their members.

### `GET /v1/organizations/:organizationId/teams`  <a id="teams-list"></a>

**List an organization's teams** · operation `teams.list`

Ordered by id. `q` matches the name or the slug; `parentId` lists the direct sub-teams of a team.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |
| `status` | `active` \| `archived` | no | (query) |
| `parentId` | string (1–200 chars) | no | (query) Only the direct sub-teams of this team. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].slug` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 255 chars) |  |
| `items[].status` | `active` \| `archived` |  |
| `items[].parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `items[].externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `items[].metadata` | object (free keys) |  |
| `items[].settings` | object (free keys) |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].archived` | object, may be absent | Present while the team is archived. |
| `items[].archived.at` | string (date-time) |  |
| `items[].archived.by` | object |  |
| `items[].archived.by.provider` | string (≤ 200 chars) |  |
| `items[].archived.by.subject` | string (≤ 500 chars) |  |
| `items[].archived.reason` | string (≤ 500 chars), may be absent |  |
| `items[].version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `404` `organization_not_found`

**Example: List the sub-teams of a team**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/teams?limit=10&parentId=00000000-0000-4000-8000-000000000007" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.teams.list(
  {
    organizationId: "org_acme",
    parentId: "00000000-0000-4000-8000-000000000007",
    limit: 10,
  },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000008",
      "organizationId": "org_acme",
      "slug": "sants",
      "name": "Sants",
      "status": "active",
      "parentId": "00000000-0000-4000-8000-000000000007",
      "metadata": {},
      "settings": {},
      "createdAt": "2026-03-02T10:01:00.000Z",
      "updatedAt": "2026-03-02T10:02:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/organizations/:organizationId/teams/:teamId`  <a id="teams-get"></a>

**Get a team** · operation `teams.get`

A team of another organization answers exactly like one that does not exist.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 255 chars) |  |
| `status` | `active` \| `archived` |  |
| `parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `metadata` | object (free keys) |  |
| `settings` | object (free keys) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `archived` | object, may be absent | Present while the team is archived. |
| `archived.at` | string (date-time) |  |
| `archived.by` | object |  |
| `archived.by.provider` | string (≤ 200 chars) |  |
| `archived.by.subject` | string (≤ 500 chars) |  |
| `archived.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `organization_not_found`
- `404` `team_not_found`

**Example: Read a team**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.teams.get(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
  },
);
```

```http
HTTP/1.1 200 OK
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000007",
  "organizationId": "org_acme",
  "slug": "barcelona",
  "name": "Barcelona",
  "status": "active",
  "metadata": {
    "region": "ES"
  },
  "settings": {},
  "createdAt": "2026-03-02T10:03:00.000Z",
  "updatedAt": "2026-03-02T10:04:00.000Z",
  "version": 1
}
```

### `GET /v1/organizations/:organizationId/teams/:teamId/members`  <a id="teams-members"></a>

**List the members of a team** · operation `teams.members`

Team memberships, ordered by id. Filter by `status` or `responsibility`.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` | no | (query) |
| `responsibility` | `owner` \| `manager` \| `member` | no | (query) |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].teamId` | string (≤ 200 chars) |  |
| `items[].membershipId` | string (≤ 200 chars) | The organization membership. |
| `items[].status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `items[].responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `items[].roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].joinedAt` | string (date-time), may be absent |  |
| `items[].invitedBy` | object, may be absent |  |
| `items[].invitedBy.provider` | string (≤ 200 chars) |  |
| `items[].invitedBy.subject` | string (≤ 500 chars) |  |
| `items[].statusChange` | object, may be absent | The last status change. |
| `items[].statusChange.at` | string (date-time) |  |
| `items[].statusChange.by` | object |  |
| `items[].statusChange.by.provider` | string (≤ 200 chars) |  |
| `items[].statusChange.by.subject` | string (≤ 500 chars) |  |
| `items[].statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `items[].version` | integer (1–…) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `404` `organization_not_found`
- `404` `team_not_found`

**Example: List the active members of a team (the invited one is still pending)**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007/members?status=active" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.teams.members(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
    status: "active",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000009",
      "organizationId": "org_acme",
      "teamId": "00000000-0000-4000-8000-000000000007",
      "membershipId": "mem_ana",
      "status": "active",
      "responsibility": "member",
      "roleIds": [],
      "createdAt": "2026-03-02T10:05:00.000Z",
      "updatedAt": "2026-03-02T10:06:00.000Z",
      "joinedAt": "2026-03-02T10:07:00.000Z",
      "invitedBy": {
        "provider": "main",
        "subject": "mgr"
      },
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/teams`  <a id="teams-create"></a>

**Create a team** · operation `teams.create`

A team is context, not authority: belonging to it grants nothing by itself. Teams nest up to 8 levels with no cycles. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `name` | string (1–255 chars) | yes |  |
| `slug` | string (1–63 chars) | no | URL-safe, unique in the organization; derived from the name when omitted. |
| `externalId` | string (1–200 chars) | no | Your own id for the team in another system. |
| `parentId` | string (1–200 chars) | no | The team this one sits under. |
| `metadata` | object (free keys) | no |  |
| `settings` | object (free keys) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 255 chars) |  |
| `status` | `active` \| `archived` |  |
| `parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `metadata` | object (free keys) |  |
| `settings` | object (free keys) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `archived` | object, may be absent | Present while the team is archived. |
| `archived.at` | string (date-time) |  |
| `archived.by` | object |  |
| `archived.by.provider` | string (≤ 200 chars) |  |
| `archived.by.subject` | string (≤ 500 chars) |  |
| `archived.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `team_cycle`
- `400` `team_parent_invalid`
- `400` `team_too_deep`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `409` `team_exists`
- `409` `team_external_id_taken`
- `409` `team_slug_taken`
- `501` `actor_token_unsupported`

**Example: A team**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Barcelona",
    "metadata": {
      "region": "ES"
    }
  }'
```

```ts
const result = await uniora.teams.create(
  {
    organizationId: "org_acme",
    name: "Barcelona",
    metadata: { region: "ES" },
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007

{
  "id": "00000000-0000-4000-8000-000000000007",
  "organizationId": "org_acme",
  "slug": "barcelona",
  "name": "Barcelona",
  "status": "active",
  "metadata": {
    "region": "ES"
  },
  "settings": {},
  "createdAt": "2026-03-02T10:08:00.000Z",
  "updatedAt": "2026-03-02T10:09:00.000Z",
  "version": 1
}
```

**Example: A team under it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Sants",
    "parentId": "00000000-0000-4000-8000-000000000007"
  }'
```

```ts
const result = await uniora.teams.create(
  {
    organizationId: "org_acme",
    name: "Sants",
    parentId: "00000000-0000-4000-8000-000000000007",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000008

{
  "id": "00000000-0000-4000-8000-000000000008",
  "organizationId": "org_acme",
  "slug": "sants",
  "name": "Sants",
  "status": "active",
  "parentId": "00000000-0000-4000-8000-000000000007",
  "metadata": {},
  "settings": {},
  "createdAt": "2026-03-02T10:10:00.000Z",
  "updatedAt": "2026-03-02T10:11:00.000Z",
  "version": 1
}
```

**Example: Another top-level team**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Madrid"
  }'
```

```ts
const result = await uniora.teams.create(
  { organizationId: "org_acme", name: "Madrid" },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000010

{
  "id": "00000000-0000-4000-8000-000000000010",
  "organizationId": "org_acme",
  "slug": "madrid",
  "name": "Madrid",
  "status": "active",
  "metadata": {},
  "settings": {},
  "createdAt": "2026-03-02T10:12:00.000Z",
  "updatedAt": "2026-03-02T10:13:00.000Z",
  "version": 1
}
```

### `PATCH /v1/organizations/:organizationId/teams/:teamId`  <a id="teams-update"></a>

**Edit a team** · operation `teams.update`

Send only what changes. `null` clears `externalId` or moves the team to the top level (`parentId`). Send `If-Match` with the team's version to refuse a stale edit. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |
| `name` | string (1–255 chars) | no |  |
| `slug` | string (1–63 chars) | no |  |
| `externalId` | string (1–200 chars) or `null` | no |  |
| `parentId` | string (1–200 chars) or `null` | no | The new parent team. |
| `metadata` | object (free keys) | no |  |
| `settings` | object (free keys) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 255 chars) |  |
| `status` | `active` \| `archived` |  |
| `parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `metadata` | object (free keys) |  |
| `settings` | object (free keys) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `archived` | object, may be absent | Present while the team is archived. |
| `archived.at` | string (date-time) |  |
| `archived.by` | object |  |
| `archived.by.provider` | string (≤ 200 chars) |  |
| `archived.by.subject` | string (≤ 500 chars) |  |
| `archived.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `team_cycle`
- `400` `team_parent_invalid`
- `400` `team_too_deep`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_not_found`
- `409` `team_archived`
- `409` `team_external_id_taken`
- `409` `team_slug_taken`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Edit a team**

```bash
curl -X PATCH "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "externalId": "ERP-BCN-01"
  }'
```

```ts
const result = await uniora.teams.update(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
    externalId: "ERP-BCN-01",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000007",
  "organizationId": "org_acme",
  "slug": "barcelona",
  "name": "Barcelona",
  "status": "active",
  "externalId": "ERP-BCN-01",
  "metadata": {
    "region": "ES"
  },
  "settings": {},
  "createdAt": "2026-03-02T10:14:00.000Z",
  "updatedAt": "2026-03-02T10:15:00.000Z",
  "version": 2
}
```

### `POST /v1/organizations/:organizationId/teams/:teamId/archive`  <a id="teams-archive"></a>

**Archive a team** · operation `teams.archive`

An archived team keeps its history and accepts no changes until restored. Refused while it still has active sub-teams: archive those first (`team_has_children`). A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 255 chars) |  |
| `status` | `active` \| `archived` |  |
| `parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `metadata` | object (free keys) |  |
| `settings` | object (free keys) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `archived` | object, may be absent | Present while the team is archived. |
| `archived.at` | string (date-time) |  |
| `archived.by` | object |  |
| `archived.by.provider` | string (≤ 200 chars) |  |
| `archived.by.subject` | string (≤ 500 chars) |  |
| `archived.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_not_found`
- `409` `team_has_children`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Archive a team (sub-teams first)**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007/archive" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "closed"
  }'
```

```ts
await uniora.teams.archive(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
    reason: "closed",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 409 Conflict

{
  "type": "urn:uniora:error:team_has_children",
  "title": "Conflict",
  "status": 409,
  "code": "team_has_children",
  "requestId": "req_xxxxxxxxxxxxxx11"
}
```

**Example: Archive the sub-team**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000008/archive" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "closed"
  }'
```

```ts
const result = await uniora.teams.archive(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000008",
    reason: "closed",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000008",
  "organizationId": "org_acme",
  "slug": "sants",
  "name": "Sants",
  "status": "archived",
  "parentId": "00000000-0000-4000-8000-000000000007",
  "metadata": {},
  "settings": {},
  "createdAt": "2026-03-02T10:16:00.000Z",
  "updatedAt": "2026-03-02T10:17:00.000Z",
  "archived": {
    "at": "2026-03-02T10:18:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    },
    "reason": "closed"
  },
  "version": 2
}
```

**Example: Archive it again**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000008/archive" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const result = await uniora.teams.archive(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000008",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "00000000-0000-4000-8000-000000000008",
  "organizationId": "org_acme",
  "slug": "sants",
  "name": "Sants",
  "status": "archived",
  "parentId": "00000000-0000-4000-8000-000000000007",
  "metadata": {},
  "settings": {},
  "createdAt": "2026-03-02T10:19:00.000Z",
  "updatedAt": "2026-03-02T10:20:00.000Z",
  "archived": {
    "at": "2026-03-02T10:21:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    }
  },
  "version": 4
}
```

### `POST /v1/organizations/:organizationId/teams/:teamId/restore`  <a id="teams-restore"></a>

**Restore an archived team** · operation `teams.restore`

Brings the team back to normal operation. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 255 chars) |  |
| `status` | `active` \| `archived` |  |
| `parentId` | string (≤ 200 chars), may be absent | The team this one sits under. Organizational only: it grants and inherits nothing. |
| `externalId` | string (≤ 200 chars), may be absent | Your own id for the team in another system. |
| `metadata` | object (free keys) |  |
| `settings` | object (free keys) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `archived` | object, may be absent | Present while the team is archived. |
| `archived.at` | string (date-time) |  |
| `archived.by` | object |  |
| `archived.by.provider` | string (≤ 200 chars) |  |
| `archived.by.subject` | string (≤ 500 chars) |  |
| `archived.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_not_found`
- `409` `team_not_archived`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Restore it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000008/restore" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teams.restore(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000008",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "00000000-0000-4000-8000-000000000008",
  "organizationId": "org_acme",
  "slug": "sants",
  "name": "Sants",
  "status": "active",
  "parentId": "00000000-0000-4000-8000-000000000007",
  "metadata": {},
  "settings": {},
  "createdAt": "2026-03-02T10:22:00.000Z",
  "updatedAt": "2026-03-02T10:23:00.000Z",
  "version": 3
}
```

### `DELETE /v1/organizations/:organizationId/teams/:teamId`  <a id="teams-delete"></a>

**Delete a team** · operation `teams.delete`

Only an archived team can be deleted, and only once it has no sub-teams. Archiving alone keeps the history. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `deleted` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_not_found`
- `409` `team_has_children`
- `409` `team_not_archived`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Delete an archived team**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000008" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teams.delete(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000008",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "deleted": true
}
```

### `POST /v1/organizations/:organizationId/teams/:teamId/members`  <a id="teams-addmember"></a>

**Add a member to a team, or invite them** · operation `teams.addMember`

Needs `teams.members.add`, even for oneself. With `status: "pending"` the person must accept. The roles given apply only inside this team, and only if the actor holds every permission in them. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |
| `membershipId` | string (1–200 chars) | yes | The organization membership to add. |
| `status` | `pending` \| `active` | no |  |
| `responsibility` | `owner` \| `manager` \| `member` | no |  |
| `roleIds` | array (≤ 50) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `team_role_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_member_unknown`
- `404` `team_not_found`
- `409` `team_archived`
- `409` `team_membership_exists`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Add a member**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007/members" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "membershipId": "mem_ana"
  }'
```

```ts
const result = await uniora.teams.addMember(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
    membershipId: "mem_ana",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:24:00.000Z",
  "updatedAt": "2026-03-02T10:25:00.000Z",
  "joinedAt": "2026-03-02T10:26:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 1
}
```

**Example: Invite a member: they must accept**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000007/members" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "membershipId": "mem_bob",
    "status": "pending"
  }'
```

```ts
const result = await uniora.teams.addMember(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000007",
    membershipId: "mem_bob",
    status: "pending",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000011",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_bob",
  "status": "pending",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:27:00.000Z",
  "updatedAt": "2026-03-02T10:28:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 1
}
```

### `POST /v1/organizations/:organizationId/teams/:teamId/leave`  <a id="teams-leave"></a>

**The actor leaves a team, or declines an invitation** · operation `teams.leave`

Always allowed for oneself. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamId` | string (1–200 chars) | yes | (in the path) The team. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `404` `team_not_found`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: The actor leaves a team**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/teams/00000000-0000-4000-8000-000000000010/leave" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: ana'
```

```ts
const result = await uniora.teams.leave(
  {
    organizationId: "org_acme",
    teamId: "00000000-0000-4000-8000-000000000010",
  },
  { actor: { subject: "ana" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000012",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000010",
  "membershipId": "mem_ana",
  "status": "removed",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:29:00.000Z",
  "updatedAt": "2026-03-02T10:30:00.000Z",
  "joinedAt": "2026-03-02T10:31:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "statusChange": {
    "at": "2026-03-02T10:32:00.000Z",
    "by": {
      "provider": "main",
      "subject": "ana"
    },
    "reason": "left"
  },
  "version": 2
}
```

### `POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/accept`  <a id="teammembers-accept"></a>

**Accept a team invitation** · operation `teamMembers.accept`

Only the invited person can accept their own invitation. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: The invited person accepts**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000011/accept" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: bob'
```

```ts
const result = await uniora.teamMembers.accept(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000011",
  },
  { actor: { subject: "bob" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000011",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_bob",
  "status": "active",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:33:00.000Z",
  "updatedAt": "2026-03-02T10:34:00.000Z",
  "joinedAt": "2026-03-02T10:35:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "statusChange": {
    "at": "2026-03-02T10:36:00.000Z",
    "by": {
      "provider": "main",
      "subject": "bob"
    }
  },
  "version": 2
}
```

### `DELETE /v1/organizations/:organizationId/team-memberships/:teamMembershipId`  <a id="teammembers-remove"></a>

**Remove someone from a team** · operation `teamMembers.remove`

The row stays for the record and can be added again. Needs `teams.members.remove`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |
| `reason` | string (1–500 chars) | no | (query) Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: Remove someone from a team**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000011?reason=left+the+project" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teamMembers.remove(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000011",
    reason: "left the project",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "00000000-0000-4000-8000-000000000011",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_bob",
  "status": "removed",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:37:00.000Z",
  "updatedAt": "2026-03-02T10:38:00.000Z",
  "joinedAt": "2026-03-02T10:39:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "statusChange": {
    "at": "2026-03-02T10:40:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    },
    "reason": "left the project"
  },
  "version": 3
}
```

### `POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/suspend`  <a id="teammembers-suspend"></a>

**Suspend a team membership** · operation `teamMembers.suspend`

The relation exists but stops counting for now. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: Suspend a team membership**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000009/suspend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "on leave"
  }'
```

```ts
const result = await uniora.teamMembers.suspend(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000009",
    reason: "on leave",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "suspended",
  "responsibility": "manager",
  "roleIds": [],
  "createdAt": "2026-03-02T10:41:00.000Z",
  "updatedAt": "2026-03-02T10:42:00.000Z",
  "joinedAt": "2026-03-02T10:43:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "statusChange": {
    "at": "2026-03-02T10:44:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    },
    "reason": "on leave"
  },
  "version": 5
}
```

### `POST /v1/organizations/:organizationId/team-memberships/:teamMembershipId/reactivate`  <a id="teammembers-reactivate"></a>

**Lift a team suspension** · operation `teamMembers.reactivate`

Nobody lifts their own suspension. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: Lift it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000009/reactivate" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teamMembers.reactivate(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000009",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "6"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "manager",
  "roleIds": [],
  "createdAt": "2026-03-02T10:45:00.000Z",
  "updatedAt": "2026-03-02T10:46:00.000Z",
  "joinedAt": "2026-03-02T10:47:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "statusChange": {
    "at": "2026-03-02T10:48:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    }
  },
  "version": 6
}
```

### `PUT /v1/organizations/:organizationId/team-memberships/:teamMembershipId/responsibility`  <a id="teammembers-setresponsibility"></a>

**Set who looks after a team** · operation `teamMembers.setResponsibility`

A label (`owner`, `manager`, `member`), not a permission. Nobody changes their own. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |
| `responsibility` | `owner` \| `manager` \| `member` | yes |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: Set who looks after the team**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000009/responsibility" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "responsibility": "manager"
  }'
```

```ts
const result = await uniora.teamMembers.setResponsibility(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000009",
    responsibility: "manager",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "manager",
  "roleIds": [],
  "createdAt": "2026-03-02T10:49:00.000Z",
  "updatedAt": "2026-03-02T10:50:00.000Z",
  "joinedAt": "2026-03-02T10:51:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 2
}
```

### `PUT /v1/organizations/:organizationId/team-memberships/:teamMembershipId/roles/:roleId`  <a id="teammembers-assignrole"></a>

**Give a team member a role inside the team** · operation `teamMembers.assignRole`

Applies only inside this team. The actor must hold every permission of the role, and never changes their own. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |
| `roleId` | string (1–200 chars) | yes | (in the path) A role of the organization. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `team_role_invalid`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `403` `team_role_owner_protected`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: A role that applies only inside the team**

```bash
curl -X PUT "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000009/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teamMembers.assignRole(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000009",
    roleId: "role_viewer",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "manager",
  "roleIds": [
    "role_viewer"
  ],
  "createdAt": "2026-03-02T10:52:00.000Z",
  "updatedAt": "2026-03-02T10:53:00.000Z",
  "joinedAt": "2026-03-02T10:54:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 3
}
```

### `DELETE /v1/organizations/:organizationId/team-memberships/:teamMembershipId/roles/:roleId`  <a id="teammembers-unassignrole"></a>

**Take a role away from a team member** · operation `teamMembers.unassignRole`

Inside the team only. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `teamMembershipId` | string (1–200 chars) | yes | (in the path) The team membership (not the organization membership). |
| `roleId` | string (1–200 chars) | yes | (in the path) A role of the organization. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `409` `team_membership_transition_invalid`
- `501` `actor_token_unsupported`

**Example: Take it away**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/team-memberships/00000000-0000-4000-8000-000000000009/roles/role_viewer" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.teamMembers.unassignRole(
  {
    organizationId: "org_acme",
    teamMembershipId: "00000000-0000-4000-8000-000000000009",
    roleId: "role_viewer",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "00000000-0000-4000-8000-000000000009",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000007",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "manager",
  "roleIds": [],
  "createdAt": "2026-03-02T10:55:00.000Z",
  "updatedAt": "2026-03-02T10:56:00.000Z",
  "joinedAt": "2026-03-02T10:57:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 4
}
```

### `POST /v1/organizations/:organizationId/team-moves`  <a id="teammembers-move"></a>

**Move a member from one team to another** · operation `teamMembers.move`

Atomic: it needs `teams.members.remove` in the source team and `teams.members.add` in the destination. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may do it.

- **Scope:** `teams:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `membershipId` | string (1–200 chars) | yes | The organization membership that changes team. |
| `fromTeamId` | string (1–200 chars) | yes | The team. |
| `toTeamId` | string (1–200 chars) | yes | The team. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `teamId` | string (≤ 200 chars) |  |
| `membershipId` | string (≤ 200 chars) | The organization membership. |
| `status` | `pending` \| `active` \| `suspended` \| `removed` |  |
| `responsibility` | `owner` \| `manager` \| `member` | A label, not a permission. |
| `roleIds` | array (≤ 100) | Roles of the organization that apply only inside this team. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `joinedAt` | string (date-time), may be absent |  |
| `invitedBy` | object, may be absent |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent | The last status change. |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `team_membership_not_found`
- `404` `team_not_found`
- `409` `team_membership_exists`
- `412` `team_version_conflict`
- `501` `actor_token_unsupported`

**Example: Move a member to another team**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/team-moves" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "membershipId": "mem_ana",
    "fromTeamId": "00000000-0000-4000-8000-000000000007",
    "toTeamId": "00000000-0000-4000-8000-000000000010",
    "reason": "transfer"
  }'
```

```ts
const result = await uniora.teamMembers.move(
  {
    organizationId: "org_acme",
    membershipId: "mem_ana",
    fromTeamId: "00000000-0000-4000-8000-000000000007",
    toTeamId: "00000000-0000-4000-8000-000000000010",
    reason: "transfer",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000012",
  "organizationId": "org_acme",
  "teamId": "00000000-0000-4000-8000-000000000010",
  "membershipId": "mem_ana",
  "status": "active",
  "responsibility": "member",
  "roleIds": [],
  "createdAt": "2026-03-02T10:58:00.000Z",
  "updatedAt": "2026-03-02T10:59:00.000Z",
  "joinedAt": "2026-03-02T11:00:00.000Z",
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "version": 1
}
```

## Policies

Conditional rules that restrict what roles allow.

### `GET /v1/organizations/:organizationId/policies`  <a id="policies-list"></a>

**List an organization's policies** · operation `policies.list`

Ordered by id. `q` matches the key or the name. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `organizations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` | no | (query) |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` | no | (query) |
| `effect` | `deny` \| `require` | no | (query) |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `items[].name` | string (≤ 255 chars) |  |
| `items[].description` | string (≤ 1000 chars), may be absent |  |
| `items[].kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `items[].effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `items[].status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `items[].revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `items[].definition` | object (free keys) | The normalized definition. |
| `items[].definitionHash` | string (≤ 128 chars) |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].createdBy` | object |  |
| `items[].createdBy.provider` | string (≤ 200 chars) |  |
| `items[].createdBy.subject` | string (≤ 500 chars) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].statusChange` | object, may be absent |  |
| `items[].statusChange.at` | string (date-time) |  |
| `items[].statusChange.by` | object |  |
| `items[].statusChange.by.provider` | string (≤ 200 chars) |  |
| `items[].statusChange.by.subject` | string (≤ 500 chars) |  |
| `items[].statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `items[].activatedAt` | string (date-time), may be absent |  |
| `items[].version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `invalid_cursor`
- `403` `forbidden`
- `404` `organization_not_found`
- `501` `actor_token_unsupported`

**Example: List policies**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/policies?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.policies.list(
  { organizationId: "org_acme", limit: 10 },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000013",
      "organizationId": "org_acme",
      "key": "freeze-reports",
      "name": "Freeze reports",
      "description": "Nobody reads reports during the audit.",
      "kind": "access",
      "effect": "deny",
      "status": "draft",
      "revision": 1,
      "definition": {
        "actions": [
          "reports.read"
        ],
        "condition": {
          "eq": [
            {
              "ref": "subject.membershipStatus"
            },
            {
              "value": "active"
            }
          ]
        },
        "effect": "deny",
        "kind": "access"
      },
      "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
      "createdAt": "2026-03-02T11:01:00.000Z",
      "createdBy": {
        "provider": "main",
        "subject": "mgr"
      },
      "updatedAt": "2026-03-02T11:02:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/organizations/:organizationId/policies/:policyId`  <a id="policies-get"></a>

**Get a policy** · operation `policies.get`

A policy of another organization answers exactly like one that does not exist. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `organizations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Read a policy**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.policies.get(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "draft",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:03:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:04:00.000Z",
  "version": 1
}
```

### `GET /v1/organizations/:organizationId/policies/:policyId/revisions`  <a id="policies-revisions"></a>

**The history of a policy's definition** · operation `policies.revisions`

Newest first. Each revision is immutable; decisions record the revision they used. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `organizations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].policyId` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].revision` | integer (1–…) |  |
| `items[].definition` | object (free keys) | The definition at this revision. |
| `items[].definitionHash` | string (≤ 128 chars) |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].createdBy` | object |  |
| `items[].createdBy.provider` | string (≤ 200 chars) |  |
| `items[].createdBy.subject` | string (≤ 500 chars) |  |
| `items[].note` | string (≤ 500 chars), may be absent |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `invalid_cursor`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: The history of the definition**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013/revisions" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.policies.revisions(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "policyId": "00000000-0000-4000-8000-000000000013",
      "organizationId": "org_acme",
      "revision": 1,
      "definition": {
        "actions": [
          "reports.read"
        ],
        "condition": {
          "eq": [
            {
              "ref": "subject.membershipStatus"
            },
            {
              "value": "active"
            }
          ]
        },
        "effect": "deny",
        "kind": "access"
      },
      "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
      "createdAt": "2026-03-02T11:05:00.000Z",
      "createdBy": {
        "provider": "main",
        "subject": "mgr"
      }
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/policies`  <a id="policies-create"></a>

**Create a policy as a draft** · operation `policies.create`

A draft is never evaluated. Its id is generated by the server. Needs `policies.manage`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `key` | string (1–100 chars) | yes | Stable handle, unique in the organization for all time. |
| `name` | string (1–255 chars) | yes |  |
| `description` | string (1–1000 chars) | no |  |
| `definition` | object (free keys) | yes | The rule, in the policy language. `POST .../policy-validations` checks one without saving it. |
| `note` | string (1–500 chars) | no | A note kept with this revision of the definition. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `400` `policy_limit_reached`
- `400` `policy_retired`
- `400` `policy_separation_of_duties`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `409` `policy_key_taken`
- `409` `policy_transition_invalid`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: A draft policy: refuse reports while the membership is active**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policies" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "key": "freeze-reports",
    "name": "Freeze reports",
    "description": "Nobody reads reports during the audit.",
    "definition": {
      "kind": "access",
      "effect": "deny",
      "actions": [
        "reports.read"
      ],
      "condition": {
        "eq": [
          {
            "ref": "subject.membershipStatus"
          },
          {
            "value": "active"
          }
        ]
      }
    }
  }'
```

```ts
const result = await uniora.policies.create(
  {
    organizationId: "org_acme",
    key: "freeze-reports",
    name: "Freeze reports",
    description: "Nobody reads reports during the audit.",
    definition: {
      kind: "access",
      effect: "deny",
      actions: ["reports.read"],
      condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "active" }] },
    },
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "draft",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:06:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:07:00.000Z",
  "version": 1
}
```

**Example: Another draft**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policies" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "key": "scratch",
    "name": "Scratch",
    "definition": {
      "kind": "access",
      "effect": "deny",
      "actions": [
        "reports.read"
      ],
      "condition": {
        "eq": [
          {
            "ref": "subject.membershipStatus"
          },
          {
            "value": "blocked"
          }
        ]
      }
    }
  }'
```

```ts
const result = await uniora.policies.create(
  {
    organizationId: "org_acme",
    key: "scratch",
    name: "Scratch",
    definition: {
      kind: "access",
      effect: "deny",
      actions: ["reports.read"],
      condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "blocked" }] },
    },
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000014

{
  "id": "00000000-0000-4000-8000-000000000014",
  "organizationId": "org_acme",
  "key": "scratch",
  "name": "Scratch",
  "kind": "access",
  "effect": "deny",
  "status": "draft",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "blocked"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2",
  "createdAt": "2026-03-02T11:08:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:09:00.000Z",
  "version": 1
}
```

### `PATCH /v1/organizations/:organizationId/policies/:policyId`  <a id="policies-update"></a>

**Edit a policy** · operation `policies.update`

Metadata and, for a draft or disabled policy, the definition. Changing the definition of an ACTIVE policy also needs `policies.activate`. Send `If-Match` to refuse a stale edit. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |
| `name` | string (1–255 chars) | no |  |
| `description` | string (1–1000 chars) or `null` | no |  |
| `definition` | object (free keys) | no | The new rule. It becomes a new revision. |
| `note` | string (1–500 chars) | no | A note kept with this revision of the definition. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `400` `policy_retired`
- `400` `policy_separation_of_duties`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `409` `policy_transition_invalid`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Edit the draft**

```bash
curl -X PATCH "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Freeze reports during the audit",
    "note": "clearer name"
  }'
```

```ts
const result = await uniora.policies.update(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
    name: "Freeze reports during the audit",
    note: "clearer name",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports during the audit",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "draft",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:10:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:11:00.000Z",
  "version": 2
}
```

### `POST /v1/organizations/:organizationId/policies/:policyId/activate`  <a id="policies-activate"></a>

**Put a policy live** · operation `policies.activate`

From now on it is evaluated on every matching request. Needs `policies.activate`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `400` `policy_retired`
- `400` `policy_separation_of_duties`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `409` `policy_transition_invalid`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Put it live**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013/activate" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "audit starts"
  }'
```

```ts
const result = await uniora.policies.activate(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
    reason: "audit starts",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports during the audit",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "active",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:12:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:13:00.000Z",
  "statusChange": {
    "at": "2026-03-02T11:14:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    },
    "reason": "audit starts"
  },
  "activatedAt": "2026-03-02T11:15:00.000Z",
  "version": 3
}
```

### `POST /v1/organizations/:organizationId/policies/:policyId/disable`  <a id="policies-disable"></a>

**Switch a policy off** · operation `policies.disable`

It is no longer evaluated and can be activated again. Needs `policies.activate`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `400` `policy_retired`
- `400` `policy_separation_of_duties`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `409` `policy_transition_invalid`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Switch it off**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013/disable" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const result = await uniora.policies.disable(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports during the audit",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "disabled",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:16:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:17:00.000Z",
  "statusChange": {
    "at": "2026-03-02T11:18:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    }
  },
  "activatedAt": "2026-03-02T11:19:00.000Z",
  "version": 4
}
```

### `POST /v1/organizations/:organizationId/policies/:policyId/retire`  <a id="policies-retire"></a>

**Retire a policy for good** · operation `policies.retire`

It is no longer evaluated, kept for the record, and can never be activated again. Needs `policies.activate`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) | Stable handle, unique in the organization for all time. |
| `name` | string (≤ 255 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `kind` | `access` \| `resource` \| `scope` \| `feature` \| `contextual` \| `sensitive` |  |
| `effect` | `deny` \| `require` | A policy only restricts: `deny` refuses when the condition holds, `require` refuses unless it holds. |
| `status` | `draft` \| `active` \| `disabled` \| `retired` |  |
| `revision` | integer (1–…) | The revision of the definition. Decisions record it. |
| `definition` | object (free keys) | The normalized definition. |
| `definitionHash` | string (≤ 128 chars) |  |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `activatedAt` | string (date-time), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `400` `policy_retired`
- `400` `policy_separation_of_duties`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `409` `policy_transition_invalid`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Retire it for good**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000013/retire" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "audit over"
  }'
```

```ts
const result = await uniora.policies.retire(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000013",
    reason: "audit over",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "id": "00000000-0000-4000-8000-000000000013",
  "organizationId": "org_acme",
  "key": "freeze-reports",
  "name": "Freeze reports during the audit",
  "description": "Nobody reads reports during the audit.",
  "kind": "access",
  "effect": "deny",
  "status": "retired",
  "revision": 1,
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "createdAt": "2026-03-02T11:20:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "updatedAt": "2026-03-02T11:21:00.000Z",
  "statusChange": {
    "at": "2026-03-02T11:22:00.000Z",
    "by": {
      "provider": "main",
      "subject": "mgr"
    },
    "reason": "audit over"
  },
  "activatedAt": "2026-03-02T11:23:00.000Z",
  "version": 5
}
```

### `DELETE /v1/organizations/:organizationId/policies/:policyId`  <a id="policies-delete"></a>

**Delete a draft** · operation `policies.delete`

Only a policy that has never been active can be deleted; retire the others. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `policies:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `policyId` | string (1–200 chars) | yes | (in the path) The policy. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `deleted` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_not_draft`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `policy_not_found`
- `412` `policy_version_conflict`
- `501` `actor_token_unsupported`

**Example: Delete a draft**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/policies/00000000-0000-4000-8000-000000000014" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.policies.delete(
  {
    organizationId: "org_acme",
    policyId: "00000000-0000-4000-8000-000000000014",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "deleted": true
}
```

### `POST /v1/organizations/:organizationId/policy-validations`  <a id="policies-validate"></a>

**Check a definition without saving it** · operation `policies.validate`

Answers with the normalized definition, its hash and what it reads, or `policy_definition_invalid`. Writes nothing. Needs `policies.read`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `organizations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `definition` | object (free keys) | yes | The rule to check. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `definition` | object (free keys) | The normalized definition. |
| `hash` | string (≤ 128 chars) |  |
| `analysis` | any JSON |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `403` `forbidden`
- `404` `organization_not_found`
- `501` `actor_token_unsupported`

**Example: Check a definition without saving it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policy-validations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "definition": {
      "actions": [
        "reports.read"
      ],
      "condition": {
        "eq": [
          {
            "ref": "subject.membershipStatus"
          },
          {
            "value": "active"
          }
        ]
      },
      "effect": "deny",
      "kind": "access"
    }
  }'
```

```ts
const result = await uniora.policies.validate(
  {
    organizationId: "org_acme",
    definition: {
      actions: ["reports.read"],
      condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "active" }] },
      effect: "deny",
      kind: "access",
    },
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "definition": {
    "actions": [
      "reports.read"
    ],
    "condition": {
      "eq": [
        {
          "ref": "subject.membershipStatus"
        },
        {
          "value": "active"
        }
      ]
    },
    "effect": "deny",
    "kind": "access"
  },
  "hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
  "analysis": {
    "features": [],
    "permissions": [],
    "subjectRefs": [
      "subject.membershipStatus"
    ],
    "resourceRefs": [],
    "environmentRefs": [],
    "contextRefs": [],
    "sessionRefs": [],
    "nodes": 3,
    "depth": 1
  }
}
```

**Example: A definition the policy language refuses**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policy-validations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "definition": {
      "kind": "access"
    }
  }'
```

```ts
await uniora.policies.validate(
  { organizationId: "org_acme", definition: { kind: "access" } },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 400 Bad Request

{
  "type": "urn:uniora:error:policy_definition_invalid",
  "title": "Bad Request",
  "status": 400,
  "code": "policy_definition_invalid",
  "requestId": "req_xxxxxxxxxxxxxx12"
}
```

### `POST /v1/organizations/:organizationId/policy-simulations`  <a id="policies-simulate"></a>

**What would be decided?** · operation `policies.simulate`

Answers `authorize` for any member and any resource, optionally with a candidate definition in place of a stored one. Writes nothing. Needs `policies.read`. `identity` is the person the question is about, not the actor. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user holds the policy permission (`policies.read`, `policies.manage`, `policies.activate`). Policy administration is never subject to policies.

- **Scope:** `organizations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `permission` | string (1–200 chars) | yes |  |
| `teamId` | string (1–200 chars) | no | Ask inside this team. |
| `resource` | object | no | The thing the question is about. |
| `resource.type` | string (1–64 chars) | yes | What kind of resource (`vehicle`, `ticket`): policies are matched on it. |
| `resource.id` | string (1–200 chars) | yes | The resource's id in your database. |
| `resource.organizationId` | string (1–200 chars) | yes | The organization the resource belongs to, as YOUR database says. A mismatch is `cross_tenant_resource`. |
| `resource.teamIds` | array (≤ 50) | no |  |
| `resource.attributes` | object (free keys) | no | The values of the attributes the policies declare (`status`, `ownerIdentity`...). |
| `context` | object (free keys) | no | Signals about the request that your server verified (`{ "ipCountry": "ES" }`). Only the ones a policy declares are used. |
| `session` | object | no | How the person authenticated, as your server's authentication states it. |
| `session.authenticatedAt` | string (date-time) | no | When the person last proved who they are (a sign-in or a step-up), NOT when the session began. |
| `session.startedAt` | string (date-time) | no | When the session began. |
| `session.mfa` | boolean | no | Whether a second factor was used. |
| `session.assuranceLevel` | integer (0–100) | no |  |
| `session.methods` | array (≤ 16) | no |  |
| `at` | string (date-time) | no | Pretend it is this moment (for `environment.*` conditions). |
| `requireApplicablePolicy` | boolean | no |  |
| `candidate` | object | no |  |
| `candidate.policyId` | string (1–200 chars) | no | Replace this policy's definition. |
| `candidate.definition` | object (free keys) | yes | The definition to try. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `allowed` | boolean | Check this, not `decision`. |
| `decision` | `allow` \| `deny` \| `indeterminate` |  |
| `reason` | string (≤ 64 chars) | Why. Stable codes; only ever added. |
| `organizationId` | string (≤ 200 chars) |  |
| `permission` | string (≤ 200 chars) |  |
| `via` | `membership` \| `support_grant`, may be absent |  |
| `policyRevision` | integer (0–…) or `null` |  |
| `stepUp` | object, may be absent |  |
| `stepUp.policyKeys` | array (≤ 100) |  |
| `policies` | array (≤ 500) | Every policy that applied, with the revision and what it said. |
| `evaluatedAt` | string (date-time) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `policy_definition_invalid`
- `403` `forbidden`
- `404` `organization_not_found`
- `501` `actor_token_unsupported`

**Example: What would be decided with this definition?**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/policy-simulations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "identity": {
      "subject": "ana"
    },
    "permission": "reports.read",
    "candidate": {
      "definition": {
        "actions": [
          "reports.read"
        ],
        "condition": {
          "eq": [
            {
              "ref": "subject.membershipStatus"
            },
            {
              "value": "active"
            }
          ]
        },
        "effect": "deny",
        "kind": "access"
      }
    }
  }'
```

```ts
const result = await uniora.policies.simulate(
  {
    organizationId: "org_acme",
    identity: { subject: "ana" },
    permission: "reports.read",
    candidate: {
      definition: {
        actions: ["reports.read"],
        condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "active" }] },
        effect: "deny",
        kind: "access",
      },
    },
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "allowed": false,
  "decision": "deny",
  "reason": "policy_denied",
  "organizationId": "org_acme",
  "permission": "reports.read",
  "via": "membership",
  "policyRevision": 2,
  "policies": [
    {
      "policyId": "candidate",
      "key": "candidate",
      "kind": "access",
      "revision": 1,
      "definitionHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
      "effect": "deny",
      "result": "deny",
      "reason": "policy_denied"
    }
  ],
  "evaluatedAt": "2026-03-02T11:24:00.000Z"
}
```

## Invitations

Invite people, and the accept flow your server relays.

### `POST /v1/organizations/:organizationId/invitations`  <a id="invitations-create"></a>

**Invite someone by e-mail** · operation `invitations.create`

Creates the invitation and, if the server has a sender, e-mails the link. The Owner role can never be offered. When the server counts seats (`invitations.seats`), an organization with no free seat answers `409 seats_exceeded` and nothing is created or sent. Send an `Idempotency-Key` to make a retry safe: the same key with the same request creates and sends nothing and answers `replayed: true`; the same key with a different request is `invitation_idempotency_conflict`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may invite with those roles (`members.invite` and every permission of every role offered).

- **Scope:** `invitations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`Idempotency-Key`:** accepted, so a retry cannot repeat the change

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `email` | string (3–320 chars) | yes |  |
| `roleIds` | array (≤ 20) | yes |  |
| `teamIds` | array (≤ 10) | no |  |
| `ttlMs` | integer (1–2592000000) | no | Lifetime of this link in milliseconds (30 days at most). |
| `locale` | string (2–35 chars) | no | Language hint for the e-mail. |
| `allowExistingMember` | boolean | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `invitation` | object |  |
| `invitation.id` | string (≤ 200 chars) |  |
| `invitation.organizationId` | string (≤ 200 chars) |  |
| `invitation.email` | string (≤ 320 chars) | Normalized: trimmed and lower-cased. |
| `invitation.roleIds` | array (≤ 100) |  |
| `invitation.teamIds` | array (≤ 20) |  |
| `invitation.invitedBy` | object |  |
| `invitation.invitedBy.provider` | string (≤ 200 chars) |  |
| `invitation.invitedBy.subject` | string (≤ 500 chars) |  |
| `invitation.status` | `pending` \| `accepted` \| `revoked` \| `expired` | A `pending` invitation whose `expiresAt` has passed is already unusable. |
| `invitation.createdAt` | string (date-time) |  |
| `invitation.expiresAt` | string (date-time) |  |
| `invitation.acceptedAt` | string (date-time), may be absent |  |
| `invitation.acceptedBy` | object, may be absent |  |
| `invitation.acceptedBy.provider` | string (≤ 200 chars) |  |
| `invitation.acceptedBy.subject` | string (≤ 500 chars) |  |
| `invitation.revokedAt` | string (date-time), may be absent |  |
| `invitation.delivery` | object |  |
| `invitation.delivery.status` | `pending` \| `sent` \| `failed` |  |
| `invitation.delivery.attempts` | integer (0–100000) |  |
| `invitation.delivery.sends` | integer (0–100000) |  |
| `invitation.delivery.lastAttemptAt` | string (date-time), may be absent |  |
| `invitation.delivery.sentAt` | string (date-time), may be absent |  |
| `invitation.delivery.lastError` | string (≤ 1000 chars), may be absent | Sanitized. Safe to show an operator. |
| `acceptUrl` | string (≤ 2000 chars) or `null`, may be absent | The secret link. Present only when the server is configured to return it (`includeAcceptUrl`), and only once: it cannot be recovered. `null` on a replay. |
| `delivery` | object |  |
| `delivery.status` | `sent` \| `failed` \| `skipped` |  |
| `delivery.attempts` | integer (0–100000) |  |
| `delivery.error` | string (≤ 1000 chars), may be absent |  |
| `replayed` | boolean, may be absent | `true` when the `Idempotency-Key` was already used for this same request: nothing new was made or sent. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `invitation_bad_request`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `403` `invitation_teams_forbidden`
- `404` `organization_not_found`
- `409` `invitation_already_member`
- `409` `invitation_duplicate_pending`
- `409` `invitation_idempotency_conflict`
- `409` `seats_exceeded`
- `429` `invitation_rate_limited`
- `501` `actor_token_unsupported`
- `501` `invitations_not_configured`

**Example: Invite someone by e-mail**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/invitations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H 'Idempotency-Key: invite-new-person' \
  -H "Content-Type: application/json" \
  -d '{
    "email": "New.Person@example.com",
    "roleIds": [
      "role_viewer"
    ]
  }'
```

```ts
const result = await uniora.invitations.create(
  {
    organizationId: "org_acme",
    email: "New.Person@example.com",
    roleIds: ["role_viewer"],
  },
  { actor: { subject: "mgr" }, idempotencyKey: "invite-new-person" },
);
```

```http
HTTP/1.1 201 Created

{
  "invitation": {
    "id": "00000000-0000-4000-8000-000000000015",
    "organizationId": "org_acme",
    "email": "new.person@example.com",
    "roleIds": [
      "role_viewer"
    ],
    "teamIds": [],
    "invitedBy": {
      "provider": "main",
      "subject": "mgr"
    },
    "status": "pending",
    "createdAt": "2026-03-02T11:25:00.000Z",
    "expiresAt": "2026-03-02T11:26:00.000Z",
    "delivery": {
      "status": "pending",
      "attempts": 0,
      "sends": 0
    }
  },
  "acceptUrl": "https://app.test/invite/uinv_EXAMPLE_TOKEN_01___________________________",
  "delivery": {
    "status": "skipped",
    "attempts": 0
  }
}
```

**Example: Another invitation**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/invitations" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{
    "email": "second@example.com",
    "roleIds": [
      "role_viewer"
    ]
  }'
```

```ts
const result = await uniora.invitations.create(
  {
    organizationId: "org_acme",
    email: "second@example.com",
    roleIds: ["role_viewer"],
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 201 Created

{
  "invitation": {
    "id": "00000000-0000-4000-8000-000000000016",
    "organizationId": "org_acme",
    "email": "second@example.com",
    "roleIds": [
      "role_viewer"
    ],
    "teamIds": [],
    "invitedBy": {
      "provider": "main",
      "subject": "mgr"
    },
    "status": "pending",
    "createdAt": "2026-03-02T11:27:00.000Z",
    "expiresAt": "2026-03-02T11:28:00.000Z",
    "delivery": {
      "status": "pending",
      "attempts": 0,
      "sends": 0
    }
  },
  "acceptUrl": "https://app.test/invite/uinv_EXAMPLE_TOKEN_02___________________________",
  "delivery": {
    "status": "skipped",
    "attempts": 0
  }
}
```

### `POST /v1/organizations/:organizationId/invitations/:invitationId/resend`  <a id="invitations-resend"></a>

**Send an invitation again** · operation `invitations.resend`

Issues a NEW link and sends again. A pending invitation keeps its id: its old link stops working and the expiry is extended. A revoked or expired invitation is left as it is (its link never works again) and a NEW invitation is created for the same address, roles and teams, with the caller as the inviter, so the answer carries a different `invitation.id`; it goes through every check of creating one (permission, reach over the roles, hourly limits, `already_member`, `duplicate_pending`, roles and teams that still exist, and a free seat when the server counts seats: `409 seats_exceeded`). A `pending` invitation that is already past its expiry takes a seat again when it is sent again, so it asks for one too. An accepted invitation answers `409 invitation_already_accepted`. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may invite with those roles (`members.invite` and every permission of every role offered).

- **Scope:** `invitations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `invitationId` | string (1–200 chars) | yes | (in the path) The invitation. |
| `locale` | string (2–35 chars) | no |  |
| `ttlMs` | integer (1–2592000000) | no |  |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `invitation` | object |  |
| `invitation.id` | string (≤ 200 chars) |  |
| `invitation.organizationId` | string (≤ 200 chars) |  |
| `invitation.email` | string (≤ 320 chars) | Normalized: trimmed and lower-cased. |
| `invitation.roleIds` | array (≤ 100) |  |
| `invitation.teamIds` | array (≤ 20) |  |
| `invitation.invitedBy` | object |  |
| `invitation.invitedBy.provider` | string (≤ 200 chars) |  |
| `invitation.invitedBy.subject` | string (≤ 500 chars) |  |
| `invitation.status` | `pending` \| `accepted` \| `revoked` \| `expired` | A `pending` invitation whose `expiresAt` has passed is already unusable. |
| `invitation.createdAt` | string (date-time) |  |
| `invitation.expiresAt` | string (date-time) |  |
| `invitation.acceptedAt` | string (date-time), may be absent |  |
| `invitation.acceptedBy` | object, may be absent |  |
| `invitation.acceptedBy.provider` | string (≤ 200 chars) |  |
| `invitation.acceptedBy.subject` | string (≤ 500 chars) |  |
| `invitation.revokedAt` | string (date-time), may be absent |  |
| `invitation.delivery` | object |  |
| `invitation.delivery.status` | `pending` \| `sent` \| `failed` |  |
| `invitation.delivery.attempts` | integer (0–100000) |  |
| `invitation.delivery.sends` | integer (0–100000) |  |
| `invitation.delivery.lastAttemptAt` | string (date-time), may be absent |  |
| `invitation.delivery.sentAt` | string (date-time), may be absent |  |
| `invitation.delivery.lastError` | string (≤ 1000 chars), may be absent | Sanitized. Safe to show an operator. |
| `acceptUrl` | string (≤ 2000 chars) or `null`, may be absent | The secret link. Present only when the server is configured to return it (`includeAcceptUrl`), and only once: it cannot be recovered. `null` on a replay. |
| `delivery` | object |  |
| `delivery.status` | `sent` \| `failed` \| `skipped` |  |
| `delivery.attempts` | integer (0–100000) |  |
| `delivery.error` | string (≤ 1000 chars), may be absent |  |
| `replayed` | boolean, may be absent | `true` when the `Idempotency-Key` was already used for this same request: nothing new was made or sent. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `invitation_bad_request`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `403` `invitation_teams_forbidden`
- `404` `invitation_not_found`
- `404` `organization_not_found`
- `409` `invitation_already_accepted`
- `409` `invitation_already_member`
- `409` `invitation_duplicate_pending`
- `409` `seats_exceeded`
- `429` `invitation_cooldown`
- `429` `invitation_rate_limited`
- `501` `actor_token_unsupported`
- `501` `invitations_not_configured`

**Example: Send it again with a new link**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/invitations/00000000-0000-4000-8000-000000000016/resend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const result = await uniora.invitations.resend(
  {
    organizationId: "org_acme",
    invitationId: "00000000-0000-4000-8000-000000000016",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "invitation": {
    "id": "00000000-0000-4000-8000-000000000016",
    "organizationId": "org_acme",
    "email": "second@example.com",
    "roleIds": [
      "role_viewer"
    ],
    "teamIds": [],
    "invitedBy": {
      "provider": "main",
      "subject": "mgr"
    },
    "status": "pending",
    "createdAt": "2026-03-02T11:29:00.000Z",
    "expiresAt": "2026-03-02T11:30:00.000Z",
    "delivery": {
      "status": "pending",
      "attempts": 0,
      "sends": 0
    }
  },
  "acceptUrl": "https://app.test/invite/uinv_EXAMPLE_TOKEN_03___________________________",
  "delivery": {
    "status": "skipped",
    "attempts": 0
  }
}
```

**Example: Send the revoked one again: a new invitation, with a different id**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/invitations/00000000-0000-4000-8000-000000000016/resend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr' \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const result = await uniora.invitations.resend(
  {
    organizationId: "org_acme",
    invitationId: "00000000-0000-4000-8000-000000000016",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "invitation": {
    "id": "00000000-0000-4000-8000-000000000017",
    "organizationId": "org_acme",
    "email": "second@example.com",
    "roleIds": [
      "role_viewer"
    ],
    "teamIds": [],
    "invitedBy": {
      "provider": "main",
      "subject": "mgr"
    },
    "status": "pending",
    "createdAt": "2026-03-02T11:31:00.000Z",
    "expiresAt": "2026-03-02T11:32:00.000Z",
    "delivery": {
      "status": "pending",
      "attempts": 0,
      "sends": 0
    }
  },
  "acceptUrl": "https://app.test/invite/uinv_EXAMPLE_TOKEN_04___________________________",
  "delivery": {
    "status": "skipped",
    "attempts": 0
  }
}
```

### `DELETE /v1/organizations/:organizationId/invitations/:invitationId`  <a id="invitations-revoke"></a>

**Revoke an invitation** · operation `invitations.revoke`

The link stops working. An invitation of another organization answers exactly like one that does not exist. A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may invite with those roles (`members.invite` and every permission of every role offered).

- **Scope:** `invitations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `invitationId` | string (1–200 chars) | yes | (in the path) The invitation. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `email` | string (≤ 320 chars) | Normalized: trimmed and lower-cased. |
| `roleIds` | array (≤ 100) |  |
| `teamIds` | array (≤ 20) |  |
| `invitedBy` | object |  |
| `invitedBy.provider` | string (≤ 200 chars) |  |
| `invitedBy.subject` | string (≤ 500 chars) |  |
| `status` | `pending` \| `accepted` \| `revoked` \| `expired` | A `pending` invitation whose `expiresAt` has passed is already unusable. |
| `createdAt` | string (date-time) |  |
| `expiresAt` | string (date-time) |  |
| `acceptedAt` | string (date-time), may be absent |  |
| `acceptedBy` | object, may be absent |  |
| `acceptedBy.provider` | string (≤ 200 chars) |  |
| `acceptedBy.subject` | string (≤ 500 chars) |  |
| `revokedAt` | string (date-time), may be absent |  |
| `delivery` | object |  |
| `delivery.status` | `pending` \| `sent` \| `failed` |  |
| `delivery.attempts` | integer (0–100000) |  |
| `delivery.sends` | integer (0–100000) |  |
| `delivery.lastAttemptAt` | string (date-time), may be absent |  |
| `delivery.sentAt` | string (date-time), may be absent |  |
| `delivery.lastError` | string (≤ 1000 chars), may be absent | Sanitized. Safe to show an operator. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `403` `access_escalation`
- `403` `access_owner_protected`
- `403` `access_self_change`
- `403` `access_target_stronger`
- `403` `forbidden`
- `404` `invitation_not_found`
- `404` `organization_not_found`
- `501` `actor_token_unsupported`
- `501` `invitations_not_configured`

**Example: Revoke it**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/invitations/00000000-0000-4000-8000-000000000016" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: mgr'
```

```ts
const result = await uniora.invitations.revoke(
  {
    organizationId: "org_acme",
    invitationId: "00000000-0000-4000-8000-000000000016",
  },
  { actor: { subject: "mgr" } },
);
```

```http
HTTP/1.1 200 OK

{
  "id": "00000000-0000-4000-8000-000000000016",
  "organizationId": "org_acme",
  "email": "second@example.com",
  "roleIds": [
    "role_viewer"
  ],
  "teamIds": [],
  "invitedBy": {
    "provider": "main",
    "subject": "mgr"
  },
  "status": "revoked",
  "createdAt": "2026-03-02T11:33:00.000Z",
  "expiresAt": "2026-03-02T11:34:00.000Z",
  "revokedAt": "2026-03-02T11:35:00.000Z",
  "delivery": {
    "status": "pending",
    "attempts": 0,
    "sends": 0
  }
}
```

### `GET /v1/organizations/:organizationId/seats`  <a id="invitations-seats"></a>

**How many seats an organization has, and how many are taken** · operation `invitations.seats`

Seats are counted, never stored: the memberships of the organization plus the invitations that can still be accepted (pending and not expired), against the limit of the entitlement the server was configured with (`invitations.seats`: an override for this organization, or the entitlement's default). Revoking an invitation, letting one expire or removing a member frees its seat by itself. Use it to show "3 of 5 seats" or to disable an invite button; the invitation routes decide for real, in the same transaction as the write. Without `invitations.seats` in the server configuration it answers `501 seats_not_configured`.

- **Scope:** `organizations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `organizationId` | string (≤ 200 chars) |  |
| `entitlement` | string (≤ 63 chars) | The key of the entitlement whose limit is the number of seats (`invitations.seats.entitlement` in the server configuration). |
| `limit` | integer (0–…) or `null` | How many seats the organization has. `null` is unlimited. |
| `source` | `override` \| `default` | Whether the limit is this organization's own or the entitlement's default. |
| `members` | integer (0–…) | Memberships of the organization, whatever their status: a blocked or suspended member still holds a seat. |
| `invitations` | integer (0–…) | Invitations that can still be accepted: pending and not expired. |
| `used` | integer (0–…) | `members + invitations`. |
| `remaining` | integer (0–…) or `null` | `limit - used`, at least 0. `null` when unlimited. |
| `full` | boolean | No seat is free. An unlimited organization is never full. |
| `capped` | boolean | The counts stopped at a bound instead of reading every row (the limit plus one, or 100 000 when unlimited), so they are at least that many. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `403` `forbidden`
- `404` `organization_not_found`
- `501` `seats_not_configured`

**Example: How many seats Acme has, and how many are taken**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/seats" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.invitations.seats({ organizationId: "org_acme" });
```

```http
HTTP/1.1 200 OK

{
  "organizationId": "org_acme",
  "entitlement": "seats",
  "limit": 25,
  "source": "override",
  "members": 4,
  "invitations": 0,
  "used": 4,
  "remaining": 21,
  "full": false,
  "capped": false
}
```

### `POST /v1/invitations/preview`  <a id="invitations-preview"></a>

**What an accept page may show before sign-in** · operation `invitations.preview`

Looks up an invitation by the secret token from its link. Every unusable token (unknown, expired, revoked, already used) answers the same `404 invalid_invitation`, so it cannot be used to probe which links exist. An application call: your server relays the token. It needs a client that may reach every organization, because the token, not the caller, names the organization.

- **Scope:** `invitations:write`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `token` | string (16–512 chars) | yes | The secret from the accept link. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `organizationName` | string (≤ 255 chars) |  |
| `email` | string (≤ 320 chars) |  |
| `roleNames` | array (≤ 100) |  |
| `teamNames` | array (≤ 20) |  |
| `expiresAt` | string (date-time) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `404` `invalid_invitation`
- `501` `invitations_not_configured`

**Example: What the accept page may show before sign-in**

```bash
curl -X POST "https://uniora.example.com/v1/invitations/preview" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "token": "uinv_EXAMPLE_TOKEN_01___________________________"
  }'
```

```ts
const result = await uniora.invitations.preview(
  { token: "uinv_EXAMPLE_TOKEN_01___________________________" },
);
```

```http
HTTP/1.1 200 OK

{
  "organizationName": "Acme",
  "email": "new.person@example.com",
  "roleNames": [
    "Viewer"
  ],
  "teamNames": [],
  "expiresAt": "2026-03-02T11:36:00.000Z"
}
```

### `POST /v1/invitations/accept`  <a id="invitations-accept"></a>

**Accept an invitation as the person who just signed in** · operation `invitations.accept`

Needs the secret token AND an e-mail your auth provider has VERIFIED for `identity`, equal to the one invited: that is what stops a leaked link from being used by someone else's account. Pass only a provider-verified address, never one the user typed. UNIORA cannot verify it, so this is the one place your server vouches for the person. It re-checks, now, what the inviter may still give (`rolesSkipped`, `teamsSkipped`). Every way an accept can fail answers the same `400 invalid_invitation`. It needs a client that may reach every organization, because the token names the organization.

- **Scope:** `invitations:write`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `token` | string (16–512 chars) | yes | The secret from the accept link. |
| `identity` | object | yes | Who the question is about. |
| `identity.provider` | string (1–64 chars) | no | An opaque label for the auth system the subject belongs to (not necessarily its vendor name). Omit it to use the server's default label. |
| `identity.subject` | string (1–500 chars) | yes | The user's stable id in your auth provider. Never an e-mail address. |
| `verifiedEmail` | string (3–320 chars) | yes | The address the auth provider verified for `identity`. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `invitation` | object |  |
| `invitation.id` | string (≤ 200 chars) |  |
| `invitation.organizationId` | string (≤ 200 chars) |  |
| `invitation.email` | string (≤ 320 chars) | Normalized: trimmed and lower-cased. |
| `invitation.roleIds` | array (≤ 100) |  |
| `invitation.teamIds` | array (≤ 20) |  |
| `invitation.invitedBy` | object |  |
| `invitation.invitedBy.provider` | string (≤ 200 chars) |  |
| `invitation.invitedBy.subject` | string (≤ 500 chars) |  |
| `invitation.status` | `pending` \| `accepted` \| `revoked` \| `expired` | A `pending` invitation whose `expiresAt` has passed is already unusable. |
| `invitation.createdAt` | string (date-time) |  |
| `invitation.expiresAt` | string (date-time) |  |
| `invitation.acceptedAt` | string (date-time), may be absent |  |
| `invitation.acceptedBy` | object, may be absent |  |
| `invitation.acceptedBy.provider` | string (≤ 200 chars) |  |
| `invitation.acceptedBy.subject` | string (≤ 500 chars) |  |
| `invitation.revokedAt` | string (date-time), may be absent |  |
| `invitation.delivery` | object |  |
| `invitation.delivery.status` | `pending` \| `sent` \| `failed` |  |
| `invitation.delivery.attempts` | integer (0–100000) |  |
| `invitation.delivery.sends` | integer (0–100000) |  |
| `invitation.delivery.lastAttemptAt` | string (date-time), may be absent |  |
| `invitation.delivery.sentAt` | string (date-time), may be absent |  |
| `invitation.delivery.lastError` | string (≤ 1000 chars), may be absent | Sanitized. Safe to show an operator. |
| `membershipId` | string (≤ 200 chars) |  |
| `roleIds` | array (≤ 1000) |  |
| `rolesSkipped` | array (≤ 100) |  |
| `alreadyMember` | boolean |  |
| `teamIds` | array (≤ 20) |  |
| `teamsSkipped` | array (≤ 20) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `invalid_invitation`
- `429` `invitation_rate_limited`
- `501` `invitations_not_configured`

**Example: The person signs up and accepts**

```bash
curl -X POST "https://uniora.example.com/v1/invitations/accept" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "token": "uinv_EXAMPLE_TOKEN_01___________________________",
    "identity": {
      "subject": "newbie-1"
    },
    "verifiedEmail": "new.person@example.com"
  }'
```

```ts
const result = await uniora.invitations.accept(
  {
    token: "uinv_EXAMPLE_TOKEN_01___________________________",
    identity: { subject: "newbie-1" },
    verifiedEmail: "new.person@example.com",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "invitation": {
    "id": "00000000-0000-4000-8000-000000000015",
    "organizationId": "org_acme",
    "email": "new.person@example.com",
    "roleIds": [
      "role_viewer"
    ],
    "teamIds": [],
    "invitedBy": {
      "provider": "main",
      "subject": "mgr"
    },
    "status": "accepted",
    "createdAt": "2026-03-02T11:37:00.000Z",
    "expiresAt": "2026-03-02T11:38:00.000Z",
    "acceptedAt": "2026-03-02T11:39:00.000Z",
    "acceptedBy": {
      "provider": "main",
      "subject": "newbie-1"
    },
    "delivery": {
      "status": "pending",
      "attempts": 0,
      "sends": 0
    }
  },
  "membershipId": "00000000-0000-4000-8000-000000000004",
  "roleIds": [
    "role_viewer"
  ],
  "rolesSkipped": [],
  "alreadyMember": false,
  "teamIds": [],
  "teamsSkipped": []
}
```

## Integrations

The scopes and events your application declared for its organizations, the API keys the Owner of an organization gives to their own software, the webhook endpoints they register, and the events you record for them.

### `GET /v1/integration/scopes`  <a id="integrations-scopes-list"></a>

**List the scopes your application declared** · operation `integrations.scopes.list`

The catalog of scopes an organization's API key can hold (declared by your application with `integrations.scopes.register`, not through the API). Ordered by key.

- **Scope:** `integrations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum. |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `group` | string (1–100 chars) | no | (query) Only this group. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].key` | string (≤ 100 chars) |  |
| `items[].description` | string (≤ 300 chars) |  |
| `items[].group` | string (≤ 100 chars), may be absent |  |
| `items[].sensitive` | boolean | Informative: a screen may warn before giving it. |
| `items[].requiresPermission` | string (≤ 200 chars), may be absent | The ceiling: whoever gives this scope to a key must hold this permission in the organization. |
| `items[].implies` | array (≤ 20) | Scopes a key holding this one holds too. |
| `items[].deprecatedAt` | string (date-time), may be absent | Retired: it cannot be given again, and keys that already hold it keep it. |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `501` `integrations_not_configured`

**Example: The scopes your application declared**

```bash
curl -X GET "https://uniora.example.com/v1/integration/scopes?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.integrations.scopes({ limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "key": "invoices:read",
      "description": "Read invoices",
      "group": "Billing",
      "sensitive": false,
      "implies": [],
      "createdAt": "2026-03-02T11:40:00.000Z",
      "updatedAt": "2026-03-02T11:41:00.000Z"
    },
    {
      "key": "invoices:write",
      "description": "Create and edit invoices",
      "group": "Billing",
      "sensitive": true,
      "implies": [
        "invoices:read"
      ],
      "createdAt": "2026-03-02T11:42:00.000Z",
      "updatedAt": "2026-03-02T11:43:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/integration/events`  <a id="integrations-events-list"></a>

**List the events your application declared** · operation `integrations.events.list`

The event types an organization's webhook endpoint can subscribe to (declared by your application, not through the API). Ordered by type.

- **Scope:** `integrations:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum. |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `group` | string (1–100 chars) | no | (query) Only this group. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].type` | string (≤ 120 chars) |  |
| `items[].description` | string (≤ 300 chars) |  |
| `items[].group` | string (≤ 100 chars), may be absent |  |
| `items[].deprecatedAt` | string (date-time), may be absent |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `501` `integrations_not_configured`

**Example: The events your application declared**

```bash
curl -X GET "https://uniora.example.com/v1/integration/events?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.integrations.events({ limit: 10 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "type": "invoice.created",
      "description": "An invoice was created",
      "group": "Billing",
      "createdAt": "2026-03-02T11:44:00.000Z",
      "updatedAt": "2026-03-02T11:45:00.000Z"
    },
    {
      "type": "invoice.paid",
      "description": "An invoice was paid",
      "group": "Billing",
      "createdAt": "2026-03-02T11:46:00.000Z",
      "updatedAt": "2026-03-02T11:47:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### `GET /v1/organizations/:organizationId/api-keys`  <a id="organizationkeys-list"></a>

**List an organization's API keys** · operation `organizationKeys.list`

Newest first. Never a secret: only the `hint`. `state` is `active` (not revoked, not expired) or `inactive`. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum. |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `state` | `active` \| `inactive` | no | (query) |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 100 chars) |  |
| `items[].scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `items[].hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `items[].createdAt` | string (date-time) |  |
| `items[].createdBy` | object |  |
| `items[].createdBy.provider` | string (≤ 200 chars) |  |
| `items[].createdBy.subject` | string (≤ 500 chars) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].expiresAt` | string (date-time), may be absent |  |
| `items[].revokedAt` | string (date-time), may be absent |  |
| `items[].revokedBy` | object, may be absent |  |
| `items[].revokedBy.provider` | string (≤ 200 chars) |  |
| `items[].revokedBy.subject` | string (≤ 500 chars) |  |
| `items[].lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `items[].rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `items[].version` | integer (1–…) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `invalid_cursor`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: The keys of the organization (never the secret)**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/api-keys?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.organizationKeys.list(
  { organizationId: "org_acme", limit: 10 },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "EXAMPLEKEY000001",
      "organizationId": "org_acme",
      "name": "Accounting export",
      "scopes": [
        "invoices:write"
      ],
      "hint": "x9Kq",
      "createdAt": "2026-03-02T11:48:00.000Z",
      "createdBy": {
        "provider": "main",
        "subject": "owner"
      },
      "updatedAt": "2026-03-02T11:49:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/api-keys`  <a id="organizationkeys-create"></a>

**Create an API key for an organization** · operation `organizationKeys.create`

The key is bound to this organization and starts with your prefix. The answer carries it once as `token`: only its SHA-256 is stored. Every scope must be in your catalog, not retired, and a scope with a `requiresPermission` ceiling needs the user to hold that permission. The organization can have a limited number of active keys. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `name` | string (1–100 chars) | yes | What the key is for, for the person who looks at the list. |
| `scopes` | array (≤ 50) | yes | 1 to 50 scopes of your catalog. |
| `expiresAt` | string (date-time) | no | When it stops working. At most five years ahead; omit for no expiry. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `key` | object |  |
| `key.id` | string (≤ 200 chars) |  |
| `key.organizationId` | string (≤ 200 chars) |  |
| `key.name` | string (≤ 100 chars) |  |
| `key.scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `key.hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `key.createdAt` | string (date-time) |  |
| `key.createdBy` | object |  |
| `key.createdBy.provider` | string (≤ 200 chars) |  |
| `key.createdBy.subject` | string (≤ 500 chars) |  |
| `key.updatedAt` | string (date-time) |  |
| `key.expiresAt` | string (date-time), may be absent |  |
| `key.revokedAt` | string (date-time), may be absent |  |
| `key.revokedBy` | object, may be absent |  |
| `key.revokedBy.provider` | string (≤ 200 chars) |  |
| `key.revokedBy.subject` | string (≤ 500 chars) |  |
| `key.lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `key.rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `key.version` | integer (1–…) |  |
| `token` | string (≤ 200 chars) | THE WHOLE KEY. It is shown only in this answer and cannot be recovered: show it to the person once, never log it. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: The Owner gives their accounting software a key**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Accounting export",
    "scopes": [
      "invoices:write"
    ]
  }'
```

```ts
const result = await uniora.organizationKeys.create(
  {
    organizationId: "org_acme",
    name: "Accounting export",
    scopes: ["invoices:write"],
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/api-keys/EXAMPLEKEY000001

{
  "key": {
    "id": "EXAMPLEKEY000001",
    "organizationId": "org_acme",
    "name": "Accounting export",
    "scopes": [
      "invoices:write"
    ],
    "hint": "x9Kq",
    "createdAt": "2026-03-02T11:50:00.000Z",
    "createdBy": {
      "provider": "main",
      "subject": "owner"
    },
    "updatedAt": "2026-03-02T11:51:00.000Z",
    "version": 1
  },
  "token": "acme_live_EXAMPLEKEY000001_EXAMPLE_SECRET_000001_NEVER_SHOWN_AGAIN_"
}
```

**Example: A user who only asserts who they are is refused: this route needs their own token**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Subject: owner' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Forged",
    "scopes": [
      "invoices:read"
    ]
  }'
```

```ts
await uniora.organizationKeys.create(
  {
    organizationId: "org_acme",
    name: "Forged",
    scopes: ["invoices:read"],
  },
  { actor: { subject: "owner" } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:actor_token_required",
  "title": "Forbidden",
  "status": 403,
  "code": "actor_token_required",
  "requestId": "req_xxxxxxxxxxxxxx13"
}
```

**Example: Someone without the permission gets a plain forbidden**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Not mine",
    "scopes": [
      "invoices:read"
    ]
  }'
```

```ts
await uniora.organizationKeys.create(
  {
    organizationId: "org_acme",
    name: "Not mine",
    scopes: ["invoices:read"],
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "requestId": "req_xxxxxxxxxxxxxx14"
}
```

**Example: A scope that is not in your catalog is refused**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Payroll",
    "scopes": [
      "payroll:read"
    ]
  }'
```

```ts
await uniora.organizationKeys.create(
  {
    organizationId: "org_acme",
    name: "Payroll",
    scopes: ["payroll:read"],
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 404 Not Found

{
  "type": "urn:uniora:error:integration_scope_unknown",
  "title": "Not Found",
  "status": 404,
  "code": "integration_scope_unknown",
  "requestId": "req_xxxxxxxxxxxxxx15"
}
```

### `GET /v1/organizations/:organizationId/api-keys/:keyId`  <a id="organizationkeys-get"></a>

**Read an API key of an organization** · operation `organizationKeys.get`

A key of another organization answers `organization_key_not_found`, like one that does not exist. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `keyId` | string (1–200 chars) | yes | (in the path) The key (its public id, the 16 characters after your prefix). |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `name` | string (≤ 100 chars) |  |
| `scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `expiresAt` | string (date-time), may be absent |  |
| `revokedAt` | string (date-time), may be absent |  |
| `revokedBy` | object, may be absent |  |
| `revokedBy.provider` | string (≤ 200 chars) |  |
| `revokedBy.subject` | string (≤ 500 chars) |  |
| `lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: One key**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/api-keys/EXAMPLEKEY000001" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.organizationKeys.get(
  { organizationId: "org_acme", keyId: "EXAMPLEKEY000001" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "1"

{
  "id": "EXAMPLEKEY000001",
  "organizationId": "org_acme",
  "name": "Accounting export",
  "scopes": [
    "invoices:write"
  ],
  "hint": "x9Kq",
  "createdAt": "2026-03-02T11:52:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "updatedAt": "2026-03-02T11:53:00.000Z",
  "version": 1
}
```

### `PATCH /v1/organizations/:organizationId/api-keys/:keyId`  <a id="organizationkeys-update"></a>

**Change an API key's name, scopes or expiry** · operation `organizationKeys.update`

Only what is sent changes. Widening the scopes is checked like creating (catalog, ceiling); narrowing only needs the manage permission. `expiresAt: null` removes the expiry. A revoked key cannot be changed. Send `If-Match` with the version to refuse a stale edit. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `keyId` | string (1–200 chars) | yes | (in the path) The key (its public id, the 16 characters after your prefix). |
| `name` | string (1–100 chars) | no |  |
| `scopes` | array (≤ 50) | no | 1 to 50 scopes of your catalog. |
| `expiresAt` | string (date-time) or `null` | no | `null` removes the expiry. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `name` | string (≤ 100 chars) |  |
| `scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `expiresAt` | string (date-time), may be absent |  |
| `revokedAt` | string (date-time), may be absent |  |
| `revokedBy` | object, may be absent |  |
| `revokedBy.provider` | string (≤ 200 chars) |  |
| `revokedBy.subject` | string (≤ 500 chars) |  |
| `lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: Narrow it, if it is still at the version we saw**

```bash
curl -X PATCH "https://uniora.example.com/v1/organizations/org_acme/api-keys/EXAMPLEKEY000001" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'If-Match: "1"' \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Accounting (read only)",
    "scopes": [
      "invoices:read"
    ]
  }'
```

```ts
const result = await uniora.organizationKeys.update(
  {
    organizationId: "org_acme",
    keyId: "EXAMPLEKEY000001",
    name: "Accounting (read only)",
    scopes: ["invoices:read"],
  },
  { actor: { token: userToken }, ifMatch: 1 },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "EXAMPLEKEY000001",
  "organizationId": "org_acme",
  "name": "Accounting (read only)",
  "scopes": [
    "invoices:read"
  ],
  "hint": "x9Kq",
  "createdAt": "2026-03-02T11:54:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "updatedAt": "2026-03-02T11:55:00.000Z",
  "version": 2
}
```

### `POST /v1/organizations/:organizationId/api-keys/:keyId/rotate`  <a id="organizationkeys-rotate"></a>

**Replace an API key with a new one, without downtime** · operation `organizationKeys.rotate`

The new key has the same name, scopes and expiry rules and works from now on; the old one keeps working for `graceSeconds` (default 24 hours, at most 7 days; `0` revokes it at once). The old key counts as active during the grace, so the organization may hold one key more than its limit meanwhile. The new key is shown once as `token`. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `keyId` | string (1–200 chars) | yes | (in the path) The key (its public id, the 16 characters after your prefix). |
| `graceSeconds` | integer (0–604800) | no | How long the old key keeps working. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `key` | object |  |
| `key.id` | string (≤ 200 chars) |  |
| `key.organizationId` | string (≤ 200 chars) |  |
| `key.name` | string (≤ 100 chars) |  |
| `key.scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `key.hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `key.createdAt` | string (date-time) |  |
| `key.createdBy` | object |  |
| `key.createdBy.provider` | string (≤ 200 chars) |  |
| `key.createdBy.subject` | string (≤ 500 chars) |  |
| `key.updatedAt` | string (date-time) |  |
| `key.expiresAt` | string (date-time), may be absent |  |
| `key.revokedAt` | string (date-time), may be absent |  |
| `key.revokedBy` | object, may be absent |  |
| `key.revokedBy.provider` | string (≤ 200 chars) |  |
| `key.revokedBy.subject` | string (≤ 500 chars) |  |
| `key.lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `key.rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `key.version` | integer (1–…) |  |
| `token` | string (≤ 200 chars) | The new key, shown only here. |
| `previous` | object |  |
| `previous.id` | string (≤ 200 chars) |  |
| `previous.organizationId` | string (≤ 200 chars) |  |
| `previous.name` | string (≤ 100 chars) |  |
| `previous.scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `previous.hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `previous.createdAt` | string (date-time) |  |
| `previous.createdBy` | object |  |
| `previous.createdBy.provider` | string (≤ 200 chars) |  |
| `previous.createdBy.subject` | string (≤ 500 chars) |  |
| `previous.updatedAt` | string (date-time) |  |
| `previous.expiresAt` | string (date-time), may be absent |  |
| `previous.revokedAt` | string (date-time), may be absent |  |
| `previous.revokedBy` | object, may be absent |  |
| `previous.revokedBy.provider` | string (≤ 200 chars) |  |
| `previous.revokedBy.subject` | string (≤ 500 chars) |  |
| `previous.lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `previous.rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `previous.version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: Replace it; the old one works for a while longer**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys/EXAMPLEKEY000001/rotate" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "graceSeconds": 3600
  }'
```

```ts
const result = await uniora.organizationKeys.rotate(
  {
    organizationId: "org_acme",
    keyId: "EXAMPLEKEY000001",
    graceSeconds: 3600,
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 201 Created
Location: /v1/organizations/org_acme/api-keys/EXAMPLEKEY000002

{
  "key": {
    "id": "EXAMPLEKEY000002",
    "organizationId": "org_acme",
    "name": "Accounting (read only)",
    "scopes": [
      "invoices:read"
    ],
    "hint": "x9Kq",
    "createdAt": "2026-03-02T11:56:00.000Z",
    "createdBy": {
      "provider": "main",
      "subject": "owner"
    },
    "updatedAt": "2026-03-02T11:57:00.000Z",
    "rotatedFromId": "EXAMPLEKEY000001",
    "version": 1
  },
  "token": "acme_live_EXAMPLEKEY000002_EXAMPLE_SECRET_000002_NEVER_SHOWN_AGAIN_",
  "previous": {
    "id": "EXAMPLEKEY000001",
    "organizationId": "org_acme",
    "name": "Accounting (read only)",
    "scopes": [
      "invoices:read"
    ],
    "hint": "x9Kq",
    "createdAt": "2026-03-02T11:58:00.000Z",
    "createdBy": {
      "provider": "main",
      "subject": "owner"
    },
    "updatedAt": "2026-03-02T11:59:00.000Z",
    "expiresAt": "2026-03-02T12:00:00.000Z",
    "lastUsedAt": "2026-03-02T12:01:00.000Z",
    "version": 3
  }
}
```

### `POST /v1/organizations/:organizationId/api-keys/:keyId/revoke`  <a id="organizationkeys-revoke"></a>

**Revoke an API key** · operation `organizationKeys.revoke`

Idempotent: a revoked key is returned as it is. It stops working on the next request. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `keyId` | string (1–200 chars) | yes | (in the path) The key (its public id, the 16 characters after your prefix). |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `name` | string (≤ 100 chars) |  |
| `scopes` | array (≤ 50) | As given. The key also holds what these scopes imply. |
| `hint` | string (≤ 4 chars) | The last four characters of the key, to recognize it. The key itself is never shown again. |
| `createdAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `updatedAt` | string (date-time) |  |
| `expiresAt` | string (date-time), may be absent |  |
| `revokedAt` | string (date-time), may be absent |  |
| `revokedBy` | object, may be absent |  |
| `revokedBy.provider` | string (≤ 200 chars) |  |
| `revokedBy.subject` | string (≤ 500 chars) |  |
| `lastUsedAt` | string (date-time), may be absent | Refreshed at most every five minutes. |
| `rotatedFromId` | string (≤ 200 chars), may be absent | The key this one replaced. |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `integration_scope_deprecated`
- `400` `integration_scope_not_grantable`
- `400` `organization_key_invalid`
- `400` `organization_key_limit`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_scope_unknown`
- `404` `organization_key_not_found`
- `404` `organization_not_found`
- `412` `organization_key_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`

**Example: Revoke it**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/api-keys/EXAMPLEKEY000001/revoke" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.organizationKeys.revoke(
  { organizationId: "org_acme", keyId: "EXAMPLEKEY000001" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "EXAMPLEKEY000001",
  "organizationId": "org_acme",
  "name": "Accounting (read only)",
  "scopes": [
    "invoices:read"
  ],
  "hint": "x9Kq",
  "createdAt": "2026-03-02T12:02:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "updatedAt": "2026-03-02T12:03:00.000Z",
  "expiresAt": "2026-03-02T12:04:00.000Z",
  "revokedAt": "2026-03-02T12:05:00.000Z",
  "revokedBy": {
    "provider": "main",
    "subject": "owner"
  },
  "lastUsedAt": "2026-03-02T12:06:00.000Z",
  "version": 4
}
```

### `POST /v1/organization-api-keys/verify`  <a id="organizationkeys-verify"></a>

**Check an API key that one of your customers sent you** · operation `organizationKeys.verify`

For the application that keeps its own API behind UNIORA: send the key from the `Authorization` header of your customer's request and learn which organization it belongs to and what it may do. Always `200`: `valid: false` for anything wrong (malformed, unknown, wrong secret, revoked, expired, organization not active, integrations closed, or an organization this API client may not reach), with no hint of which. Use `organizationId` from the answer and nothing the customer's request says about it. Needs a client with the organization.

- **Scope:** `organization-keys:verify`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `key` | string (1–500 chars) | yes | The key exactly as the customer sent it (without `Bearer `). |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `valid` | boolean |  |
| `organizationId` | string (≤ 200 chars), may be absent |  |
| `keyId` | string (≤ 200 chars), may be absent |  |
| `scopes` | array (≤ 1000), may be absent | The scopes of the key plus everything they imply. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `501` `integrations_not_configured`

**Example: Your API checks the key a customer sent**

```bash
curl -X POST "https://uniora.example.com/v1/organization-api-keys/verify" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "key": "acme_live_EXAMPLEKEY000001_EXAMPLE_SECRET_000001_NEVER_SHOWN_AGAIN_"
  }'
```

```ts
const result = await uniora.organizationKeys.verify(
  {
    key: "acme_live_EXAMPLEKEY000001_EXAMPLE_SECRET_000001_NEVER_SHOWN_AGAIN_",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "valid": true,
  "organizationId": "org_acme",
  "keyId": "EXAMPLEKEYID0001",
  "scopes": [
    "invoices:read"
  ]
}
```

**Example: A wrong key is only `valid: false`, whatever is wrong**

```bash
curl -X POST "https://uniora.example.com/v1/organization-api-keys/verify" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "key": "acme_live_notAKeyOfAnyone"
  }'
```

```ts
const result = await uniora.organizationKeys.verify({ key: "acme_live_notAKeyOfAnyone" });
```

```http
HTTP/1.1 200 OK

{
  "valid": false
}
```

**Example: A revoked key stops working at once**

```bash
curl -X POST "https://uniora.example.com/v1/organization-api-keys/verify" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "key": "acme_live_EXAMPLEKEY000001_EXAMPLE_SECRET_000001_NEVER_SHOWN_AGAIN_"
  }'
```

```ts
const result = await uniora.organizationKeys.verify(
  {
    key: "acme_live_EXAMPLEKEY000001_EXAMPLE_SECRET_000001_NEVER_SHOWN_AGAIN_",
  },
);
```

```http
HTTP/1.1 200 OK

{
  "valid": false
}
```

### `POST /v1/organizations/:organizationId/events`  <a id="events-publish"></a>

**Record an event of your application for an organization** · operation `events.publish`

The webhook endpoints of that organization that subscribed receive it (signed, with retries). The type must be in your catalog. The `id` makes it idempotent: send the same id again and you get `event_exists` and nothing is sent twice, so derive it from something you own (the invoice id), not from the clock. The payload is at most 16 KB and is seen by the receivers: no secrets.

- **Scope:** `events:publish`
- **Kind:** application (your backend asks as itself)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `type` | string (3–120 chars) | yes | An event type of your catalog. |
| `id` | string (1–200 chars) | no | Your own id for the event, for idempotency. Generated when omitted. |
| `payload` | object (free keys) | no |  |

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `type` | string (≤ 120 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `createdAt` | string (date-time) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `integration_event_invalid`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `409` `event_exists`
- `501` `integrations_not_configured`

**Example: Record an event of your application for an organization**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/events" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "invoice.paid",
    "id": "evt_inv_1001",
    "payload": {
      "invoiceId": "inv_1001",
      "amount": 1200
    }
  }'
```

```ts
const result = await uniora.events.publish(
  {
    organizationId: "org_acme",
    type: "invoice.paid",
    id: "evt_inv_1001",
    payload: { invoiceId: "inv_1001", amount: 1200 },
  },
);
```

```http
HTTP/1.1 201 Created

{
  "id": "evt_inv_1001",
  "type": "invoice.paid",
  "organizationId": "org_acme",
  "createdAt": "2026-03-02T12:07:00.000Z"
}
```

**Example: The same id again: nothing is sent twice**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/events" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "invoice.paid",
    "id": "evt_inv_1001"
  }'
```

```ts
await uniora.events.publish(
  { organizationId: "org_acme", type: "invoice.paid", id: "evt_inv_1001" },
);
```

```http
HTTP/1.1 409 Conflict

{
  "type": "urn:uniora:error:event_exists",
  "title": "Conflict",
  "status": 409,
  "code": "event_exists",
  "requestId": "req_xxxxxxxxxxxxxx16"
}
```

**Example: An event type that is not in your catalog is refused**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/events" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "invoice.deleted"
  }'
```

```ts
await uniora.events.publish({ organizationId: "org_acme", type: "invoice.deleted" });
```

```http
HTTP/1.1 404 Not Found

{
  "type": "urn:uniora:error:integration_event_unknown",
  "title": "Not Found",
  "status": 404,
  "code": "integration_event_unknown",
  "requestId": "req_xxxxxxxxxxxxxx17"
}
```

### `GET /v1/organizations/:organizationId/webhook-endpoints`  <a id="webhookendpoints-list"></a>

**List an organization's webhook endpoints** · operation `webhookEndpoints.list`

Never a secret. Ordered by id. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `status` | `enabled` \| `disabled` | no | (query) |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars) |  |
| `items[].url` | string (≤ 2048 chars) |  |
| `items[].description` | string (≤ 300 chars), may be absent |  |
| `items[].events` | array (≤ 100) |  |
| `items[].status` | `enabled` \| `disabled` |  |
| `items[].disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `items[].disabledAt` | string (date-time), may be absent |  |
| `items[].consecutiveFailures` | integer (0–…) |  |
| `items[].lastSuccessAt` | string (date-time), may be absent |  |
| `items[].lastFailureAt` | string (date-time), may be absent |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].createdBy` | object |  |
| `items[].createdBy.provider` | string (≤ 200 chars) |  |
| `items[].createdBy.subject` | string (≤ 500 chars) |  |
| `items[].version` | integer (1–…) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `invalid_cursor`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: The endpoints of the organization (never a secret)**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.list(
  { organizationId: "org_acme", limit: 10 },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "whe_EXAMPLEENDPT01",
      "organizationId": "org_acme",
      "url": "https://hooks.customer.example.com/acme",
      "description": "Accounting system",
      "events": [
        "invoice.*"
      ],
      "status": "enabled",
      "consecutiveFailures": 0,
      "createdAt": "2026-03-02T12:08:00.000Z",
      "updatedAt": "2026-03-02T12:09:00.000Z",
      "createdBy": {
        "provider": "main",
        "subject": "owner"
      },
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints`  <a id="webhookendpoints-create"></a>

**Register a webhook endpoint for an organization** · operation `webhookEndpoints.create`

The endpoint receives the events of YOUR catalog (never UNIORA's own) that happen in this organization and only in it. The answer carries the signing `secret` once. An organization can hold a limited number of endpoints. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `url` | string (8–2048 chars) | yes | Where the events are sent. `https` and a public host: a private address, a name that resolves to one and a redirect are refused, and checked again at every send. |
| `events` | array (≤ 100) | yes | What it receives: an event type of your catalog (`invoice.paid`), a prefix (`invoice.*`) or everything (`*`). |
| `description` | string (1–300 chars) | no |  |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `endpoint` | object |  |
| `endpoint.id` | string (≤ 200 chars) |  |
| `endpoint.organizationId` | string (≤ 200 chars) |  |
| `endpoint.url` | string (≤ 2048 chars) |  |
| `endpoint.description` | string (≤ 300 chars), may be absent |  |
| `endpoint.events` | array (≤ 100) |  |
| `endpoint.status` | `enabled` \| `disabled` |  |
| `endpoint.disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `endpoint.disabledAt` | string (date-time), may be absent |  |
| `endpoint.consecutiveFailures` | integer (0–…) |  |
| `endpoint.lastSuccessAt` | string (date-time), may be absent |  |
| `endpoint.lastFailureAt` | string (date-time), may be absent |  |
| `endpoint.createdAt` | string (date-time) |  |
| `endpoint.updatedAt` | string (date-time) |  |
| `endpoint.createdBy` | object |  |
| `endpoint.createdBy.provider` | string (≤ 200 chars) |  |
| `endpoint.createdBy.subject` | string (≤ 500 chars) |  |
| `endpoint.version` | integer (1–…) |  |
| `secret` | string (≤ 200 chars) | `whsec_…`: the key the deliveries are signed with. SHOWN ONLY HERE (and after a rotation): hand it to the receiver, never log it. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: The Owner registers where their system wants to hear about invoices**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://hooks.customer.example.com/acme",
    "events": [
      "invoice.*"
    ],
    "description": "Accounting system"
  }'
```

```ts
const result = await uniora.webhookEndpoints.create(
  {
    organizationId: "org_acme",
    url: "https://hooks.customer.example.com/acme",
    events: ["invoice.*"],
    description: "Accounting system",
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"
Location: /v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01

{
  "endpoint": {
    "id": "whe_EXAMPLEENDPT01",
    "organizationId": "org_acme",
    "url": "https://hooks.customer.example.com/acme",
    "description": "Accounting system",
    "events": [
      "invoice.*"
    ],
    "status": "enabled",
    "consecutiveFailures": 0,
    "createdAt": "2026-03-02T12:10:00.000Z",
    "updatedAt": "2026-03-02T12:11:00.000Z",
    "createdBy": {
      "provider": "main",
      "subject": "owner"
    },
    "version": 1
  },
  "secret": "whsec_EXAMPLESECRET01AAAAAAAAAAAAAAAAAAAAAA="
}
```

**Example: Plain http is refused (a customer's URL must be https and public)**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "url": "http://hooks.customer.example.com/acme",
    "events": [
      "invoice.paid"
    ]
  }'
```

```ts
await uniora.webhookEndpoints.create(
  {
    organizationId: "org_acme",
    url: "http://hooks.customer.example.com/acme",
    events: ["invoice.paid"],
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 400 Bad Request

{
  "type": "urn:uniora:error:webhook_url_invalid",
  "title": "Bad Request",
  "status": 400,
  "code": "webhook_url_invalid",
  "requestId": "req_xxxxxxxxxxxxxx18"
}
```

**Example: An event that is not in your catalog is refused**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://hooks.customer.example.com/other",
    "events": [
      "payroll.run"
    ]
  }'
```

```ts
await uniora.webhookEndpoints.create(
  {
    organizationId: "org_acme",
    url: "https://hooks.customer.example.com/other",
    events: ["payroll.run"],
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 404 Not Found

{
  "type": "urn:uniora:error:integration_event_unknown",
  "title": "Not Found",
  "status": 404,
  "code": "integration_event_unknown",
  "requestId": "req_xxxxxxxxxxxxxx19"
}
```

### `GET /v1/organizations/:organizationId/webhook-endpoints/:endpointId`  <a id="webhookendpoints-get"></a>

**Read a webhook endpoint of an organization** · operation `webhookEndpoints.get`

An endpoint of another organization answers `webhook_endpoint_not_found`, like one that does not exist. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `url` | string (≤ 2048 chars) |  |
| `description` | string (≤ 300 chars), may be absent |  |
| `events` | array (≤ 100) |  |
| `status` | `enabled` \| `disabled` |  |
| `disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `disabledAt` | string (date-time), may be absent |  |
| `consecutiveFailures` | integer (0–…) |  |
| `lastSuccessAt` | string (date-time), may be absent |  |
| `lastFailureAt` | string (date-time), may be absent |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: One endpoint**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.get(
  { organizationId: "org_acme", endpointId: "whe_EXAMPLEENDPT01" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "1"

{
  "id": "whe_EXAMPLEENDPT01",
  "organizationId": "org_acme",
  "url": "https://hooks.customer.example.com/acme",
  "description": "Accounting system",
  "events": [
    "invoice.*"
  ],
  "status": "enabled",
  "consecutiveFailures": 0,
  "createdAt": "2026-03-02T12:12:00.000Z",
  "updatedAt": "2026-03-02T12:13:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "version": 1
}
```

### `PATCH /v1/organizations/:organizationId/webhook-endpoints/:endpointId`  <a id="webhookendpoints-update"></a>

**Change a webhook endpoint's URL, events or description** · operation `webhookEndpoints.update`

Only what is sent changes. A new URL is held to the same rules as a new endpoint. `description: null` clears it. Send `If-Match` with the version to refuse a stale edit. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |
| `url` | string (8–2048 chars) | no | Where the events are sent. `https` and a public host: a private address, a name that resolves to one and a redirect are refused, and checked again at every send. |
| `events` | array (≤ 100) | no | What it receives: an event type of your catalog (`invoice.paid`), a prefix (`invoice.*`) or everything (`*`). |
| `description` | string (1–300 chars) or `null` | no |  |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `url` | string (≤ 2048 chars) |  |
| `description` | string (≤ 300 chars), may be absent |  |
| `events` | array (≤ 100) |  |
| `status` | `enabled` \| `disabled` |  |
| `disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `disabledAt` | string (date-time), may be absent |  |
| `consecutiveFailures` | integer (0–…) |  |
| `lastSuccessAt` | string (date-time), may be absent |  |
| `lastFailureAt` | string (date-time), may be absent |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Change what it receives, if it is still at the version we saw**

```bash
curl -X PATCH "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'If-Match: "1"' \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "events": [
      "invoice.paid"
    ]
  }'
```

```ts
const result = await uniora.webhookEndpoints.update(
  {
    organizationId: "org_acme",
    endpointId: "whe_EXAMPLEENDPT01",
    events: ["invoice.paid"],
  },
  { actor: { token: userToken }, ifMatch: 1 },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "whe_EXAMPLEENDPT01",
  "organizationId": "org_acme",
  "url": "https://hooks.customer.example.com/acme",
  "description": "Accounting system",
  "events": [
    "invoice.paid"
  ],
  "status": "enabled",
  "consecutiveFailures": 0,
  "createdAt": "2026-03-02T12:14:00.000Z",
  "updatedAt": "2026-03-02T12:15:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "version": 2
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/disable`  <a id="webhookendpoints-disable"></a>

**Switch a webhook endpoint off** · operation `webhookEndpoints.disable`

Deliveries wait while it is off and are sent when it is switched on again. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `url` | string (≤ 2048 chars) |  |
| `description` | string (≤ 300 chars), may be absent |  |
| `events` | array (≤ 100) |  |
| `status` | `enabled` \| `disabled` |  |
| `disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `disabledAt` | string (date-time), may be absent |  |
| `consecutiveFailures` | integer (0–…) |  |
| `lastSuccessAt` | string (date-time), may be absent |  |
| `lastFailureAt` | string (date-time), may be absent |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Switch it off for a while**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/disable" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.disable(
  { organizationId: "org_acme", endpointId: "whe_EXAMPLEENDPT01" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "whe_EXAMPLEENDPT01",
  "organizationId": "org_acme",
  "url": "https://hooks.customer.example.com/acme",
  "description": "Accounting system",
  "events": [
    "invoice.paid"
  ],
  "status": "disabled",
  "disabledReason": "disabled by the organization",
  "disabledAt": "2026-03-02T12:16:00.000Z",
  "consecutiveFailures": 0,
  "createdAt": "2026-03-02T12:17:00.000Z",
  "updatedAt": "2026-03-02T12:18:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "version": 3
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/enable`  <a id="webhookendpoints-enable"></a>

**Switch a webhook endpoint on** · operation `webhookEndpoints.enable`

Also clears the failures and the reason it was switched off. What waited is sent now. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `url` | string (≤ 2048 chars) |  |
| `description` | string (≤ 300 chars), may be absent |  |
| `events` | array (≤ 100) |  |
| `status` | `enabled` \| `disabled` |  |
| `disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `disabledAt` | string (date-time), may be absent |  |
| `consecutiveFailures` | integer (0–…) |  |
| `lastSuccessAt` | string (date-time), may be absent |  |
| `lastFailureAt` | string (date-time), may be absent |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `createdBy` | object |  |
| `createdBy.provider` | string (≤ 200 chars) |  |
| `createdBy.subject` | string (≤ 500 chars) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Switch it on again**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/enable" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.enable(
  { organizationId: "org_acme", endpointId: "whe_EXAMPLEENDPT01" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "whe_EXAMPLEENDPT01",
  "organizationId": "org_acme",
  "url": "https://hooks.customer.example.com/acme",
  "description": "Accounting system",
  "events": [
    "invoice.paid"
  ],
  "status": "enabled",
  "consecutiveFailures": 0,
  "createdAt": "2026-03-02T12:19:00.000Z",
  "updatedAt": "2026-03-02T12:20:00.000Z",
  "createdBy": {
    "provider": "main",
    "subject": "owner"
  },
  "version": 4
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/rotate-secret`  <a id="webhookendpoints-rotatesecret"></a>

**Give a webhook endpoint a new signing secret** · operation `webhookEndpoints.rotateSecret`

The new secret signs from now on and is shown once; the old one keeps signing for `graceSeconds` (default 24 hours, at most 7 days, `0` stops it at once), so the receiver can switch without losing deliveries. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |
| `graceSeconds` | integer (0–604800) | no |  |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `endpoint` | object |  |
| `endpoint.id` | string (≤ 200 chars) |  |
| `endpoint.organizationId` | string (≤ 200 chars) |  |
| `endpoint.url` | string (≤ 2048 chars) |  |
| `endpoint.description` | string (≤ 300 chars), may be absent |  |
| `endpoint.events` | array (≤ 100) |  |
| `endpoint.status` | `enabled` \| `disabled` |  |
| `endpoint.disabledReason` | string (≤ 300 chars), may be absent | `too_many_failures` or `too_many_pending` when the worker switched it off. |
| `endpoint.disabledAt` | string (date-time), may be absent |  |
| `endpoint.consecutiveFailures` | integer (0–…) |  |
| `endpoint.lastSuccessAt` | string (date-time), may be absent |  |
| `endpoint.lastFailureAt` | string (date-time), may be absent |  |
| `endpoint.createdAt` | string (date-time) |  |
| `endpoint.updatedAt` | string (date-time) |  |
| `endpoint.createdBy` | object |  |
| `endpoint.createdBy.provider` | string (≤ 200 chars) |  |
| `endpoint.createdBy.subject` | string (≤ 500 chars) |  |
| `endpoint.version` | integer (1–…) |  |
| `secret` | string (≤ 200 chars) | `whsec_…`: the key the deliveries are signed with. SHOWN ONLY HERE (and after a rotation): hand it to the receiver, never log it. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: A new signing secret; the old one keeps signing for a while**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/rotate-secret" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "graceSeconds": 3600
  }'
```

```ts
const result = await uniora.webhookEndpoints.rotateSecret(
  {
    organizationId: "org_acme",
    endpointId: "whe_EXAMPLEENDPT01",
    graceSeconds: 3600,
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "endpoint": {
    "id": "whe_EXAMPLEENDPT01",
    "organizationId": "org_acme",
    "url": "https://hooks.customer.example.com/acme",
    "description": "Accounting system",
    "events": [
      "invoice.paid"
    ],
    "status": "enabled",
    "consecutiveFailures": 0,
    "createdAt": "2026-03-02T12:21:00.000Z",
    "updatedAt": "2026-03-02T12:22:00.000Z",
    "createdBy": {
      "provider": "main",
      "subject": "owner"
    },
    "version": 5
  },
  "secret": "whsec_EXAMPLESECRET02AAAAAAAAAAAAAAAAAAAAAA="
}
```

### `DELETE /v1/organizations/:organizationId/webhook-endpoints/:endpointId`  <a id="webhookendpoints-delete"></a>

**Delete a webhook endpoint** · operation `webhookEndpoints.delete`

Its deliveries go with it. Deleting what does not exist (or belongs to another organization) is `webhook_endpoint_not_found`. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `deleted` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Delete it**

```bash
curl -X DELETE "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.delete(
  { organizationId: "org_acme", endpointId: "whe_EXAMPLEENDPT01" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK

{
  "deleted": true
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/test`  <a id="webhookendpoints-test"></a>

**Send a test event to a webhook endpoint** · operation `webhookEndpoints.test`

Queues a signed `webhook.test` event so the person can check their receiver; the delivery is sent by the worker like any other and shows in the deliveries. Refused while too many deliveries wait. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 300 chars) |  |
| `seq` | integer (1–…) |  |
| `endpointId` | string (≤ 200 chars) |  |
| `eventId` | string (≤ 200 chars) | Also the `webhook-id` the receiver sees, the same on every retry. |
| `eventType` | string (≤ 120 chars) |  |
| `status` | `pending` \| `delivered` \| `dead` |  |
| `attempts` | integer (0–…) |  |
| `createdAt` | string (date-time) |  |
| `availableAt` | string (date-time) |  |
| `deliveredAt` | string (date-time), may be absent |  |
| `lastError` | string (≤ 500 chars), may be absent | Sanitized: never the receiver's response body. |
| `lastHttpStatus` | integer (0–999), may be absent |  |
| `lastDurationMs` | integer (0–…), may be absent |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Send a signed test event to check the receiver**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/test" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.test(
  { organizationId: "org_acme", endpointId: "whe_EXAMPLEENDPT01" },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 201 Created

{
  "id": "whe_EXAMPLEENDPT01:evt_test_EXAMPLE0001",
  "seq": 1,
  "endpointId": "whe_EXAMPLEENDPT01",
  "eventId": "evt_test_EXAMPLE0001",
  "eventType": "webhook.test",
  "status": "pending",
  "attempts": 0,
  "createdAt": "2026-03-02T12:23:00.000Z",
  "availableAt": "2026-03-02T12:24:00.000Z"
}
```

### `GET /v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries`  <a id="webhookendpoints-deliveries"></a>

**List the deliveries of a webhook endpoint** · operation `webhookEndpoints.deliveries`

Newest first. The stored error is sanitized: never the receiver's response body. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:read` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |
| `limit` | integer (1–1000) | no | (query) |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `status` | `pending` \| `delivered` \| `dead` | no | (query) |
| `eventType` | string (1–120 chars) | no | (query) |

Delegated calls also say who they speak for, in one of two ways: `Uniora-Actor-Token` (the user's own token from your identity provider, verified by the server) or `Uniora-Actor-Subject` (asserted, percent-encoded; with `Uniora-Actor-Provider` when your server has no default label).

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 300 chars) |  |
| `items[].seq` | integer (1–…) |  |
| `items[].endpointId` | string (≤ 200 chars) |  |
| `items[].eventId` | string (≤ 200 chars) | Also the `webhook-id` the receiver sees, the same on every retry. |
| `items[].eventType` | string (≤ 120 chars) |  |
| `items[].status` | `pending` \| `delivered` \| `dead` |  |
| `items[].attempts` | integer (0–…) |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].availableAt` | string (date-time) |  |
| `items[].deliveredAt` | string (date-time), may be absent |  |
| `items[].lastError` | string (≤ 500 chars), may be absent | Sanitized: never the receiver's response body. |
| `items[].lastHttpStatus` | integer (0–999), may be absent |  |
| `items[].lastDurationMs` | integer (0–…), may be absent |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `invalid_cursor`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: What was sent to it, newest first**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/deliveries?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
const result = await uniora.webhookEndpoints.deliveries(
  {
    organizationId: "org_acme",
    endpointId: "whe_EXAMPLEENDPT01",
    limit: 10,
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "whe_EXAMPLEENDPT01:evt_test_EXAMPLE0001",
      "seq": 1,
      "endpointId": "whe_EXAMPLEENDPT01",
      "eventId": "evt_test_EXAMPLE0001",
      "eventType": "webhook.test",
      "status": "pending",
      "attempts": 0,
      "createdAt": "2026-03-02T12:25:00.000Z",
      "availableAt": "2026-03-02T12:26:00.000Z"
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/organizations/:organizationId/webhook-endpoints/:endpointId/deliveries/:deliveryId/requeue`  <a id="webhookendpoints-requeuedelivery"></a>

**Send a failed delivery again** · operation `webhookEndpoints.requeueDelivery`

Only a `dead` delivery can be sent again; it goes back in the queue with its attempts reset. A delegated call: it speaks for the end user in `Uniora-Actor-Token` (their own token from your identity provider: an asserted `Uniora-Actor-Subject` is never enough for this route), and succeeds only if that user holds the permission in the organization.

- **Scope:** `integrations:write` and `actor:verified` (with a token) or `actor:assert` (asserted)
- **Kind:** delegated (speaks for an end user)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `endpointId` | string (1–200 chars) | yes | (in the path) The webhook endpoint. |
| `deliveryId` | string (1–200 chars) | yes | (in the path) The delivery. |

This delegated call speaks for the end user in `Uniora-Actor-Token`: their own token from your identity provider, verified by the server. An asserted `Uniora-Actor-Subject` is never enough for it (`403 actor_token_required`), because it hands out secrets or changes who can reach the organization.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 300 chars) |  |
| `seq` | integer (1–…) |  |
| `endpointId` | string (≤ 200 chars) |  |
| `eventId` | string (≤ 200 chars) | Also the `webhook-id` the receiver sees, the same on every retry. |
| `eventType` | string (≤ 120 chars) |  |
| `status` | `pending` \| `delivered` \| `dead` |  |
| `attempts` | integer (0–…) |  |
| `createdAt` | string (date-time) |  |
| `availableAt` | string (date-time) |  |
| `deliveredAt` | string (date-time), may be absent |  |
| `lastError` | string (≤ 500 chars), may be absent | Sanitized: never the receiver's response body. |
| `lastHttpStatus` | integer (0–999), may be absent |  |
| `lastDurationMs` | integer (0–…), may be absent |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `actor_required`
- `400` `identity_provider_required`
- `400` `identity_provider_reserved`
- `400` `integration_feature_disabled`
- `400` `webhook_endpoint_limit`
- `400` `webhook_events_invalid`
- `400` `webhook_invalid`
- `400` `webhook_url_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `integration_event_unknown`
- `404` `organization_not_found`
- `404` `webhook_delivery_not_found`
- `404` `webhook_endpoint_not_found`
- `412` `webhook_version_conflict`
- `501` `actor_token_unsupported`
- `501` `integrations_not_configured`
- `501` `organization_webhooks_not_configured`

**Example: Only a delivery that failed for good can be sent again**

```bash
curl -X POST "https://uniora.example.com/v1/organizations/org_acme/webhook-endpoints/whe_EXAMPLEENDPT01/deliveries/whe_EXAMPLEENDPT01%3Aevt_test_EXAMPLE0001/requeue" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the user'\''s token from your identity provider>'
```

```ts
await uniora.webhookEndpoints.requeueDelivery(
  {
    organizationId: "org_acme",
    endpointId: "whe_EXAMPLEENDPT01",
    deliveryId: "whe_EXAMPLEENDPT01:evt_test_EXAMPLE0001",
  },
  { actor: { token: userToken } },
);
```

```http
HTTP/1.1 400 Bad Request

{
  "type": "urn:uniora:error:webhook_invalid",
  "title": "Bad Request",
  "status": 400,
  "code": "webhook_invalid",
  "requestId": "req_xxxxxxxxxxxxxx2x"
}
```

## Platform

Administer the platform itself: staff roles and members, organization status and support access. The operator's own token and a recent second factor.

### `GET /v1/platform/roles`  <a id="platformroles-list"></a>

**List platform roles** · operation `platformRoles.list`

Ordered by id. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].key` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars) |  |
| `items[].description` | string (≤ 1000 chars), may be absent |  |
| `items[].permissions` | array (≤ 500) | `platform.*` keys. A trailing `.*` covers everything under that prefix. |
| `items[].isSystem` | boolean | Created by UNIORA itself (`platform_admin`); it cannot be edited, renamed or deleted. |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: The roles of the platform (the bootstrap made the administrator role)**

```bash
curl -X GET "https://uniora.example.com/v1/platform/roles?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformRoles.list({ limit: 10 }, { operatorToken: operatorToken });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000018",
      "key": "platform_admin",
      "name": "Platform Administrator",
      "description": "Full control of the platform. Held by the people who administer the whole project, never by organization roles.",
      "permissions": [
        "platform.*"
      ],
      "isSystem": true,
      "createdAt": "2026-03-02T12:27:00.000Z",
      "updatedAt": "2026-03-02T12:28:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/platform/roles`  <a id="platformroles-create"></a>

**Create a platform role** · operation `platformRoles.create`

A role holds `platform.*` permissions, only ones the operator holds themselves. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `key` | string (2–63 chars) | yes | Stable handle, unique across the platform. |
| `name` | string (1–200 chars) | yes |  |
| `description` | string (1–1000 chars) | no |  |
| `permissions` | array (≤ 100) | yes | `platform.*` keys. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `permissions` | array (≤ 500) | `platform.*` keys. A trailing `.*` covers everything under that prefix. |
| `isSystem` | boolean | Created by UNIORA itself (`platform_admin`); it cannot be edited, renamed or deleted. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `400` `platform_permission_invalid`
- `400` `platform_role_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `409` `platform_role_exists`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: A change without a second factor is refused**

```bash
curl -X POST "https://uniora.example.com/v1/platform/roles" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "key": "support",
    "name": "Support",
    "permissions": [
      "platform.organizations.read"
    ]
  }'
```

```ts
await uniora.platformRoles.create(
  {
    key: "support",
    name: "Support",
    permissions: ["platform.organizations.read"],
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 428 Precondition Required

{
  "type": "urn:uniora:error:platform_step_up_required",
  "title": "Precondition Required",
  "status": 428,
  "code": "platform_step_up_required",
  "requestId": "req_xxxxxxxxxxxxxx21"
}
```

**Example: A role for the support desk**

```bash
curl -X POST "https://uniora.example.com/v1/platform/roles" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "key": "support",
    "name": "Support",
    "permissions": [
      "platform.organizations.read",
      "platform.support.grant"
    ]
  }'
```

```ts
const result = await uniora.platformRoles.create(
  {
    key: "support",
    name: "Support",
    permissions: ["platform.organizations.read", "platform.support.grant"],
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000019",
  "key": "support",
  "name": "Support",
  "permissions": [
    "platform.organizations.read",
    "platform.support.grant"
  ],
  "isSystem": false,
  "createdAt": "2026-03-02T12:29:00.000Z",
  "updatedAt": "2026-03-02T12:30:00.000Z",
  "version": 1
}
```

### `PATCH /v1/platform/roles/:roleId`  <a id="platformroles-update"></a>

**Edit a platform role** · operation `platformRoles.update`

Send only what changes. Send `If-Match` with the role's version to refuse a stale edit. A system role cannot be edited. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `roleId` | string (1–200 chars) | yes | (in the path) A platform role. |
| `name` | string (1–200 chars) | no |  |
| `description` | string (1–1000 chars) or `null` | no |  |
| `permissions` | array (≤ 100) | no | The role will hold exactly these `platform.*` keys. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `key` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `description` | string (≤ 1000 chars), may be absent |  |
| `permissions` | array (≤ 500) | `platform.*` keys. A trailing `.*` covers everything under that prefix. |
| `isSystem` | boolean | Created by UNIORA itself (`platform_admin`); it cannot be edited, renamed or deleted. |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `400` `platform_permission_invalid`
- `400` `platform_role_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_role_not_found`
- `412` `platform_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Edit it**

```bash
curl -X PATCH "https://uniora.example.com/v1/platform/roles/00000000-0000-4000-8000-000000000019" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'If-Match: "1"' \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Support desk",
    "description": "Looks into customer problems"
  }'
```

```ts
const result = await uniora.platformRoles.update(
  {
    roleId: "00000000-0000-4000-8000-000000000019",
    name: "Support desk",
    description: "Looks into customer problems",
  },
  { operatorToken: operatorToken, ifMatch: 1 },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000019",
  "key": "support",
  "name": "Support desk",
  "description": "Looks into customer problems",
  "permissions": [
    "platform.organizations.read",
    "platform.support.grant"
  ],
  "isSystem": false,
  "createdAt": "2026-03-02T12:31:00.000Z",
  "updatedAt": "2026-03-02T12:32:00.000Z",
  "version": 2
}
```

### `DELETE /v1/platform/roles/:roleId`  <a id="platformroles-delete"></a>

**Delete a platform role** · operation `platformRoles.delete`

Not a system role, and not one a member still holds. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `roleId` | string (1–200 chars) | yes | (in the path) A platform role. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `deleted` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_role_not_found`
- `409` `platform_role_in_use`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Delete a role nobody holds**

```bash
curl -X DELETE "https://uniora.example.com/v1/platform/roles/00000000-0000-4000-8000-000000000019" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformRoles.delete(
  { roleId: "00000000-0000-4000-8000-000000000019" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "deleted": true
}
```

### `GET /v1/platform/members`  <a id="platformmembers-list"></a>

**List platform members** · operation `platformMembers.list`

The people who administer the platform, unrelated to any organization's members. Ordered by id. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `status` | `active` \| `suspended` | no | (query) |
| `roleId` | string (1–200 chars) | no | (query) Only members holding this role. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].identity` | object |  |
| `items[].identity.provider` | string (≤ 200 chars) |  |
| `items[].identity.subject` | string (≤ 500 chars) |  |
| `items[].status` | `active` \| `suspended` |  |
| `items[].roleIds` | array (≤ 100) |  |
| `items[].createdAt` | string (date-time) |  |
| `items[].updatedAt` | string (date-time) |  |
| `items[].addedBy` | object |  |
| `items[].addedBy.provider` | string (≤ 200 chars) |  |
| `items[].addedBy.subject` | string (≤ 500 chars) |  |
| `items[].statusChange` | object, may be absent |  |
| `items[].statusChange.at` | string (date-time) |  |
| `items[].statusChange.by` | object |  |
| `items[].statusChange.by.provider` | string (≤ 200 chars) |  |
| `items[].statusChange.by.subject` | string (≤ 500 chars) |  |
| `items[].statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `items[].version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: The people who administer the platform**

```bash
curl -X GET "https://uniora.example.com/v1/platform/members?limit=10" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformMembers.list({ limit: 10 }, { operatorToken: operatorToken });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000020",
      "identity": {
        "provider": "staff",
        "subject": "root"
      },
      "status": "active",
      "roleIds": [
        "00000000-0000-4000-8000-000000000018"
      ],
      "createdAt": "2026-03-02T12:33:00.000Z",
      "updatedAt": "2026-03-02T12:34:00.000Z",
      "addedBy": {
        "provider": "staff",
        "subject": "root"
      },
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `POST /v1/platform/members`  <a id="platformmembers-add"></a>

**Add a platform member** · operation `platformMembers.add`

`provider` is the label of one of the server's platform providers; omit it to use the operator's own. Nobody can add themselves. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `provider` | string (1–64 chars) | no | A platform provider label; defaults to the operator's. |
| `subject` | string (1–500 chars) | yes | The person's stable id in the staff identity provider. |
| `roleIds` | array (≤ 10) | yes |  |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `status` | `active` \| `suspended` |  |
| `roleIds` | array (≤ 100) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `addedBy` | object |  |
| `addedBy.provider` | string (≤ 200 chars) |  |
| `addedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `400` `platform_member_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_role_not_found`
- `409` `platform_member_exists`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Add a person of the staff provider**

```bash
curl -X POST "https://uniora.example.com/v1/platform/members" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "subject": "sam",
    "roleIds": [
      "00000000-0000-4000-8000-000000000019"
    ]
  }'
```

```ts
const result = await uniora.platformMembers.add(
  { subject: "sam", roleIds: ["00000000-0000-4000-8000-000000000019"] },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 201 Created
ETag: "1"

{
  "id": "00000000-0000-4000-8000-000000000021",
  "identity": {
    "provider": "staff",
    "subject": "sam"
  },
  "status": "active",
  "roleIds": [
    "00000000-0000-4000-8000-000000000019"
  ],
  "createdAt": "2026-03-02T12:35:00.000Z",
  "updatedAt": "2026-03-02T12:36:00.000Z",
  "addedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "version": 1
}
```

### `POST /v1/platform/members/:memberId/suspend`  <a id="platformmembers-suspend"></a>

**Suspend a platform member** · operation `platformMembers.suspend`

The member keeps their record and roles but is denied everything. The last active administrator cannot be suspended, and nobody suspends themselves. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `memberId` | string (1–200 chars) | yes | (in the path) A platform member. |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `status` | `active` \| `suspended` |  |
| `roleIds` | array (≤ 100) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `addedBy` | object |  |
| `addedBy.provider` | string (≤ 200 chars) |  |
| `addedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_member_not_found`
- `409` `platform_last_admin`
- `412` `platform_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Suspend them**

```bash
curl -X POST "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000021/suspend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'If-Match: "1"' \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "on leave"
  }'
```

```ts
const result = await uniora.platformMembers.suspend(
  { memberId: "00000000-0000-4000-8000-000000000021", reason: "on leave" },
  { operatorToken: operatorToken, ifMatch: 1 },
);
```

```http
HTTP/1.1 200 OK
ETag: "2"

{
  "id": "00000000-0000-4000-8000-000000000021",
  "identity": {
    "provider": "staff",
    "subject": "sam"
  },
  "status": "suspended",
  "roleIds": [
    "00000000-0000-4000-8000-000000000019"
  ],
  "createdAt": "2026-03-02T12:37:00.000Z",
  "updatedAt": "2026-03-02T12:38:00.000Z",
  "addedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "statusChange": {
    "at": "2026-03-02T12:39:00.000Z",
    "by": {
      "provider": "staff",
      "subject": "root"
    },
    "reason": "on leave"
  },
  "version": 2
}
```

**Example: Nobody suspends themselves**

```bash
curl -X POST "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000020/suspend" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
await uniora.platformMembers.suspend(
  { memberId: "00000000-0000-4000-8000-000000000020" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 403 Forbidden

{
  "type": "urn:uniora:error:forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "requestId": "req_xxxxxxxxxxxxxx22"
}
```

### `POST /v1/platform/members/:memberId/reactivate`  <a id="platformmembers-reactivate"></a>

**Reactivate a platform member** · operation `platformMembers.reactivate`

Lifts a suspension. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `memberId` | string (1–200 chars) | yes | (in the path) A platform member. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `status` | `active` \| `suspended` |  |
| `roleIds` | array (≤ 100) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `addedBy` | object |  |
| `addedBy.provider` | string (≤ 200 chars) |  |
| `addedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_member_not_found`
- `412` `platform_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Lift it**

```bash
curl -X POST "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000021/reactivate" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformMembers.reactivate(
  { memberId: "00000000-0000-4000-8000-000000000021" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK
ETag: "3"

{
  "id": "00000000-0000-4000-8000-000000000021",
  "identity": {
    "provider": "staff",
    "subject": "sam"
  },
  "status": "active",
  "roleIds": [
    "00000000-0000-4000-8000-000000000019"
  ],
  "createdAt": "2026-03-02T12:40:00.000Z",
  "updatedAt": "2026-03-02T12:41:00.000Z",
  "addedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "statusChange": {
    "at": "2026-03-02T12:42:00.000Z",
    "by": {
      "provider": "staff",
      "subject": "root"
    }
  },
  "version": 3
}
```

### `DELETE /v1/platform/members/:memberId`  <a id="platformmembers-remove"></a>

**Remove a platform member** · operation `platformMembers.remove`

The last active administrator cannot be removed, and nobody removes themselves. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `memberId` | string (1–200 chars) | yes | (in the path) A platform member. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `removed` | boolean |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_member_not_found`
- `409` `platform_last_admin`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Remove a person from the platform staff**

```bash
curl -X DELETE "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000021" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformMembers.remove(
  { memberId: "00000000-0000-4000-8000-000000000021" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "removed": true
}
```

### `PUT /v1/platform/members/:memberId/roles/:roleId`  <a id="platformmembers-assignrole"></a>

**Give a platform member a role** · operation `platformMembers.assignRole`

Only a role whose permissions the operator holds themselves, and never to themselves. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `memberId` | string (1–200 chars) | yes | (in the path) A platform member. |
| `roleId` | string (1–200 chars) | yes | (in the path) A platform role. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `status` | `active` \| `suspended` |  |
| `roleIds` | array (≤ 100) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `addedBy` | object |  |
| `addedBy.provider` | string (≤ 200 chars) |  |
| `addedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_member_not_found`
- `404` `platform_role_not_found`
- `412` `platform_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Give it back**

```bash
curl -X PUT "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000021/roles/00000000-0000-4000-8000-000000000019" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformMembers.assignRole(
  {
    memberId: "00000000-0000-4000-8000-000000000021",
    roleId: "00000000-0000-4000-8000-000000000019",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK
ETag: "5"

{
  "id": "00000000-0000-4000-8000-000000000021",
  "identity": {
    "provider": "staff",
    "subject": "sam"
  },
  "status": "active",
  "roleIds": [
    "00000000-0000-4000-8000-000000000019"
  ],
  "createdAt": "2026-03-02T12:43:00.000Z",
  "updatedAt": "2026-03-02T12:44:00.000Z",
  "addedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "statusChange": {
    "at": "2026-03-02T12:45:00.000Z",
    "by": {
      "provider": "staff",
      "subject": "root"
    }
  },
  "version": 5
}
```

### `DELETE /v1/platform/members/:memberId/roles/:roleId`  <a id="platformmembers-unassignrole"></a>

**Take a role from a platform member** · operation `platformMembers.unassignRole`

The last active administrator keeps the administrator role. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes
- **`ETag`:** the answer carries the version of the resource

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `memberId` | string (1–200 chars) | yes | (in the path) A platform member. |
| `roleId` | string (1–200 chars) | yes | (in the path) A platform role. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `identity` | object |  |
| `identity.provider` | string (≤ 200 chars) |  |
| `identity.subject` | string (≤ 500 chars) |  |
| `status` | `active` \| `suspended` |  |
| `roleIds` | array (≤ 100) |  |
| `createdAt` | string (date-time) |  |
| `updatedAt` | string (date-time) |  |
| `addedBy` | object |  |
| `addedBy.provider` | string (≤ 200 chars) |  |
| `addedBy.subject` | string (≤ 500 chars) |  |
| `statusChange` | object, may be absent |  |
| `statusChange.at` | string (date-time) |  |
| `statusChange.by` | object |  |
| `statusChange.by.provider` | string (≤ 200 chars) |  |
| `statusChange.by.subject` | string (≤ 500 chars) |  |
| `statusChange.reason` | string (≤ 500 chars), may be absent |  |
| `version` | integer (1–…) | Send it back as `If-Match` to refuse changes made from a stale copy. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_member_not_found`
- `404` `platform_role_not_found`
- `409` `platform_last_admin`
- `412` `platform_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Take the role away**

```bash
curl -X DELETE "https://uniora.example.com/v1/platform/members/00000000-0000-4000-8000-000000000021/roles/00000000-0000-4000-8000-000000000019" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformMembers.unassignRole(
  {
    memberId: "00000000-0000-4000-8000-000000000021",
    roleId: "00000000-0000-4000-8000-000000000019",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK
ETag: "4"

{
  "id": "00000000-0000-4000-8000-000000000021",
  "identity": {
    "provider": "staff",
    "subject": "sam"
  },
  "status": "active",
  "roleIds": [],
  "createdAt": "2026-03-02T12:46:00.000Z",
  "updatedAt": "2026-03-02T12:47:00.000Z",
  "addedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "statusChange": {
    "at": "2026-03-02T12:48:00.000Z",
    "by": {
      "provider": "staff",
      "subject": "root"
    }
  },
  "version": 4
}
```

### `GET /v1/platform/organizations`  <a id="platformorganizations-list"></a>

**List every organization** · operation `platformOrganizations.list`

All organizations of the installation, ordered by creation time. Needs `platform.organizations.read`. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** no
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |
| `q` | string (1–200 chars) | no | (query) Case-insensitive text to look for. |
| `status` | `active` \| `suspended` \| `archived` | no | (query) |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].slug` | string (≤ 200 chars) |  |
| `items[].name` | string (≤ 200 chars) |  |
| `items[].status` | `active` \| `suspended` \| `archived` | `suspended` and `archived` organizations are denied every decision. |
| `items[].createdAt` | string (date-time) |  |
| `items[].version` | integer (1–…) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Every organization of the installation**

```bash
curl -X GET "https://uniora.example.com/v1/platform/organizations?limit=10&q=acme" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformOrganizations.list(
  { q: "acme", limit: 10 },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "org_acme",
      "slug": "acme",
      "name": "Acme",
      "status": "active",
      "createdAt": "2026-03-02T12:49:00.000Z",
      "version": 1
    }
  ],
  "nextCursor": null
}
```

### `PUT /v1/platform/organizations/:organizationId/status`  <a id="platformorganizations-setstatus"></a>

**Suspend, archive or reactivate an organization** · operation `platformOrganizations.setStatus`

`suspended` and `archived` organizations are denied every decision. Also recorded in the organization's own audit trail. Needs `platform.organizations.manage`. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `status` | `active` \| `suspended` \| `archived` | yes |  |
| `reason` | string (1–500 chars) | no | Why. Kept in the audit log. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `slug` | string (≤ 200 chars) |  |
| `name` | string (≤ 200 chars) |  |
| `status` | `active` \| `suspended` \| `archived` | `suspended` and `archived` organizations are denied every decision. |
| `createdAt` | string (date-time) |  |
| `version` | integer (1–…) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_organization_not_found`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Suspend an organization**

```bash
curl -X PUT "https://uniora.example.com/v1/platform/organizations/org_acme/status" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "status": "suspended",
    "reason": "unpaid invoice"
  }'
```

```ts
const result = await uniora.platformOrganizations.setStatus(
  {
    organizationId: "org_acme",
    status: "suspended",
    reason: "unpaid invoice",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "id": "org_acme",
  "slug": "acme",
  "name": "Acme",
  "status": "suspended",
  "createdAt": "2026-03-02T12:50:00.000Z",
  "version": 2
}
```

**Example: Reactivate it**

```bash
curl -X PUT "https://uniora.example.com/v1/platform/organizations/org_acme/status" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "status": "active"
  }'
```

```ts
const result = await uniora.platformOrganizations.setStatus(
  { organizationId: "org_acme", status: "active" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "id": "org_acme",
  "slug": "acme",
  "name": "Acme",
  "status": "active",
  "createdAt": "2026-03-02T12:51:00.000Z",
  "version": 3
}
```

### `POST /v1/platform/organizations/:organizationId/delete`  <a id="platformorganizations-delete"></a>

**Delete an organization for good** · operation `platformOrganizations.delete`

Archives the organization, removes it in short batches and leaves only a tombstone without name or slug; its id is never reused. `audit` is required: `retain` keeps the organization's audit entries, `erase` removes them while the hash chain keeps verifying. The call works for a part of the server's request time limit and then answers `state: "deleting"`: send the SAME request again to continue (it is idempotent). `If-Match` refuses a stale copy of the organization when the deletion starts. Needs `platform.organizations.delete`, a permission of its own that `platform.organizations.manage` does not include. Recorded in the platform audit log (`platform.organization_deletion_started`) and in the organization's own trail. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)
- **`If-Match`:** send the version you last saw; a stale one is a `412` and nothing changes

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `confirmSlug` | string (1–200 chars) | yes | The organization's CURRENT slug, typed back. A different one refuses the request and deletes nothing. |
| `reason` | string (1–500 chars) | yes | Why. Required; kept in the tombstone and in the audit log. |
| `audit` | `retain` \| `erase` | yes | What happens to the organization's audit trail. No default: `retain` keeps its entries exactly as they were, `erase` removes them without breaking the hash chain. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `state` | `deleting` \| `deleted` | `deleting`: archived for good and being emptied, call again with the same request to continue. `deleted`: it is gone and only this record remains. |
| `organizationId` | string (≤ 200 chars) |  |
| `requestedBy` | object |  |
| `requestedBy.provider` | string (≤ 200 chars) |  |
| `requestedBy.subject` | string (≤ 500 chars) |  |
| `reason` | string (≤ 500 chars) |  |
| `audit` | `retain` \| `erase` | What happens to the organization's audit trail: `retain` keeps it, `erase` removes it while the chain keeps verifying. |
| `requestedAt` | string (date-time), may be absent | When the deletion was requested. Present while `deleting`. |
| `createdAt` | string (date-time), may be absent | When the organization was created. Present once `deleted`. |
| `deletedAt` | string (date-time), may be absent | When it was deleted. Present once `deleted`. |
| `removed` | object | How many rows each batched area lost. Everything small (roles, policies, features, ...) goes with the organization row and is not counted. |
| `removed.members` | integer (0–…) | Memberships removed so far. |
| `removed.invitations` | integer (0–…) | Invitations removed so far. |
| `removed.teams` | integer (0–…) | Teams removed so far. |
| `removed.supportGrants` | integer (0–…) | Support grants removed so far. |
| `removed.outboxEvents` | integer (0–…) | Outbox events removed so far (only with `erase`). |
| `removed.auditEntries` | integer (0–…) | Audit entries erased so far (only with `erase`). |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `organization_confirmation_mismatch`
- `400` `organization_deletion_invalid`
- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `organization_not_found`
- `404` `platform_organization_not_found`
- `409` `organization_deletion_conflict`
- `412` `organization_version_conflict`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: A change without a second factor is refused**

```bash
curl -X POST "https://uniora.example.com/v1/platform/organizations/org_EXAMPLE0007_____________/delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "confirmSlug": "globex-spare",
    "reason": "Trial ended, never converted",
    "audit": "retain"
  }'
```

```ts
await uniora.platformOrganizations.delete(
  {
    organizationId: "org_EXAMPLE0007_____________",
    confirmSlug: "globex-spare",
    reason: "Trial ended, never converted",
    audit: "retain",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 428 Precondition Required

{
  "type": "urn:uniora:error:platform_step_up_required",
  "title": "Precondition Required",
  "status": 428,
  "code": "platform_step_up_required",
  "requestId": "req_xxxxxxxxxxxxxx23"
}
```

**Example: A platform operator deletes it, keeping its audit trail**

```bash
curl -X POST "https://uniora.example.com/v1/platform/organizations/org_EXAMPLE0007_____________/delete" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "confirmSlug": "globex-spare",
    "reason": "Trial ended, never converted",
    "audit": "retain"
  }'
```

```ts
const result = await uniora.platformOrganizations.delete(
  {
    organizationId: "org_EXAMPLE0007_____________",
    confirmSlug: "globex-spare",
    reason: "Trial ended, never converted",
    audit: "retain",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "state": "deleted",
  "organizationId": "org_EXAMPLE0007_____________",
  "requestedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "reason": "Trial ended, never converted",
  "audit": "retain",
  "createdAt": "2026-03-02T12:52:00.000Z",
  "deletedAt": "2026-03-02T12:53:00.000Z",
  "removed": {
    "members": 1,
    "invitations": 0,
    "teams": 0,
    "supportGrants": 0,
    "outboxEvents": 0,
    "auditEntries": 0
  }
}
```

### `POST /v1/platform/support-grants`  <a id="platformsupport-grant"></a>

**Open support access to an organization** · operation `platformSupport.grant`

Opens a temporary, narrow, audited grant FOR THE OPERATOR in one organization: it carries an explicit list of permission keys and an expiry (in the future, at most 30 days), never the Owner role. Needs `platform.support.grant`. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | The organization to open. |
| `permissions` | array (≤ 50) | yes | Registered organization permission keys. |
| `reason` | string (1–500 chars) | yes | Why, in the operator's words. Kept in both audit trails. |
| `expiresAt` | string (date-time) | yes | When the grant ends: in the future and at most 30 days away. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `201`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `operator` | object |  |
| `operator.provider` | string (≤ 200 chars) |  |
| `operator.subject` | string (≤ 500 chars) |  |
| `grantedBy` | object |  |
| `grantedBy.provider` | string (≤ 200 chars) |  |
| `grantedBy.subject` | string (≤ 500 chars) |  |
| `reason` | string (≤ 500 chars) |  |
| `permissions` | array (≤ 50) |  |
| `createdAt` | string (date-time) |  |
| `expiresAt` | string (date-time) |  |
| `revokedAt` | string (date-time), may be absent |  |
| `revokedBy` | object, may be absent |  |
| `revokedBy.provider` | string (≤ 200 chars) |  |
| `revokedBy.subject` | string (≤ 500 chars) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `400` `support_grant_expiry_invalid`
- `400` `support_grant_permission_invalid`
- `400` `support_grant_reason_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `support_grant_organization_unknown`
- `409` `support_grant_exists`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: Open narrow, time-limited support access for the operator**

```bash
curl -X POST "https://uniora.example.com/v1/platform/support-grants" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>' \
  -H "Content-Type: application/json" \
  -d '{
    "organizationId": "org_acme",
    "permissions": [
      "reports.read"
    ],
    "reason": "Ticket 4821: reports do not load",
    "expiresAt": "2026-03-02T12:54:00.000Z"
  }'
```

```ts
const result = await uniora.platformSupport.grant(
  {
    organizationId: "org_acme",
    permissions: ["reports.read"],
    reason: "Ticket 4821: reports do not load",
    expiresAt: "2026-03-02T12:55:00.000Z",
  },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 201 Created

{
  "id": "00000000-0000-4000-8000-000000000022",
  "organizationId": "org_acme",
  "operator": {
    "provider": "staff",
    "subject": "root"
  },
  "grantedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "reason": "Ticket 4821: reports do not load",
  "permissions": [
    "reports.read"
  ],
  "createdAt": "2026-03-02T12:56:00.000Z",
  "expiresAt": "2026-03-02T12:57:00.000Z"
}
```

### `POST /v1/platform/support-grants/:grantId/revoke`  <a id="platformsupport-revoke"></a>

**End a support grant now** · operation `platformSupport.revoke`

Needs `platform.support.grant`. A PLATFORM call: it speaks for the operator in the `Uniora-Actor-Token` header (a token from one of the server's platform providers, never an asserted user), needs the `platform:admin` scope on a client with every organization, and succeeds only if that operator holds the platform permission. A change also needs a recent sign-in with a second factor in that token (`428 platform_step_up_required` otherwise).

- **Scope:** `platform:admin`
- **Kind:** platform (speaks for a platform operator, with their own token)
- **Changes data:** yes (refused with `503 read_only` while the server is read-only)
- **Client:** one that may reach every organization (`*`)

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `grantId` | string (1–200 chars) | yes | (in the path) A support grant. |

A platform call speaks for the operator in `Uniora-Actor-Token`: their own token from the staff identity provider. It is never asserted and never the key alone. A change also needs a recent sign-in with a second factor in that token (`auth_time`, `amr`), or it is a `428 platform_step_up_required` with `WWW-Authenticate: Bearer error="insufficient_user_authentication"`; reads never do.

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `id` | string (≤ 200 chars) |  |
| `organizationId` | string (≤ 200 chars) |  |
| `operator` | object |  |
| `operator.provider` | string (≤ 200 chars) |  |
| `operator.subject` | string (≤ 500 chars) |  |
| `grantedBy` | object |  |
| `grantedBy.provider` | string (≤ 200 chars) |  |
| `grantedBy.subject` | string (≤ 500 chars) |  |
| `reason` | string (≤ 500 chars) |  |
| `permissions` | array (≤ 50) |  |
| `createdAt` | string (date-time) |  |
| `expiresAt` | string (date-time) |  |
| `revokedAt` | string (date-time), may be absent |  |
| `revokedBy` | object, may be absent |  |
| `revokedBy.provider` | string (≤ 200 chars) |  |
| `revokedBy.subject` | string (≤ 500 chars) |  |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `platform_invalid`
- `401` `actor_token_invalid`
- `403` `actor_token_required`
- `403` `forbidden`
- `404` `platform_grant_not_found`
- `428` `platform_step_up_required`
- `501` `platform_not_configured`
- `503` `actor_token_unavailable`

**Example: End it now**

```bash
curl -X POST "https://uniora.example.com/v1/platform/support-grants/00000000-0000-4000-8000-000000000022/revoke" \
  -H "Authorization: Bearer $UNIORA_API_KEY" \
  -H 'Uniora-Actor-Token: <the operator'\''s token from your staff identity provider>'
```

```ts
const result = await uniora.platformSupport.revoke(
  { grantId: "00000000-0000-4000-8000-000000000022" },
  { operatorToken: operatorToken },
);
```

```http
HTTP/1.1 200 OK

{
  "id": "00000000-0000-4000-8000-000000000022",
  "organizationId": "org_acme",
  "operator": {
    "provider": "staff",
    "subject": "root"
  },
  "grantedBy": {
    "provider": "staff",
    "subject": "root"
  },
  "reason": "Ticket 4821: reports do not load",
  "permissions": [
    "reports.read"
  ],
  "createdAt": "2026-03-02T12:58:00.000Z",
  "expiresAt": "2026-03-02T12:59:00.000Z",
  "revokedAt": "2026-03-02T13:00:00.000Z",
  "revokedBy": {
    "provider": "staff",
    "subject": "root"
  }
}
```

## Audit log

The tamper-evident history of an organization.

### `GET /v1/organizations/:organizationId/audit-log`  <a id="audit-list"></a>

**An organization's audit log** · operation `audit.list`

Newest first. Paged with a keyset cursor, so new entries never make a page skip or repeat rows.

- **Scope:** `audit:read`
- **Kind:** application (your backend asks as itself)
- **Changes data:** no

**Request**

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `organizationId` | string (1–200 chars) | yes | (in the path) The organization. |
| `limit` | integer (1–1000) | no | (query) Items per page. At most the server's maximum (100 unless configured). |
| `cursor` | string (1–600 chars) | no | (query) The `nextCursor` of the previous page. |

**Response `200`**

| Field | Type | Description |
| --- | --- | --- |
| `items` | array (≤ 1000) |  |
| `items[].id` | string (≤ 200 chars) |  |
| `items[].organizationId` | string (≤ 200 chars), may be absent |  |
| `items[].actor` | object |  |
| `items[].actor.provider` | string (≤ 200 chars) |  |
| `items[].actor.subject` | string (≤ 500 chars) |  |
| `items[].action` | string (≤ 200 chars) |  |
| `items[].target` | object, may be absent |  |
| `items[].target.type` | string (≤ 200 chars) |  |
| `items[].target.id` | string (≤ 200 chars) |  |
| `items[].metadata` | any JSON, may be absent |  |
| `items[].createdAt` | string (date-time) |  |
| `nextCursor` | string (≤ 600 chars) or `null` | Pass it back as `cursor` for the next page; `null` on the last one. |

**Errors of this operation** (besides the ones every call can meet: see [Errors](#errors))

- `400` `invalid_cursor`
- `400` `invalid_request`
- `404` `organization_not_found`

**Example: The newest entries of the audit log**

```bash
curl -X GET "https://uniora.example.com/v1/organizations/org_acme/audit-log?limit=4" \
  -H "Authorization: Bearer $UNIORA_API_KEY"
```

```ts
const result = await uniora.audit.list({ organizationId: "org_acme", limit: 4 });
```

```http
HTTP/1.1 200 OK

{
  "items": [
    {
      "id": "00000000-0000-4000-8000-000000000023",
      "organizationId": "org_acme",
      "actor": {
        "provider": "main",
        "subject": "owner"
      },
      "action": "webhook_endpoint.deleted",
      "target": {
        "type": "webhook_endpoint",
        "id": "whe_EXAMPLEENDPT01"
      },
      "metadata": {
        "host": "hooks.customer.example.com",
        "via": {
          "apiClientId": "apc_EXAMPLE00001",
          "keyId": "EXAMPLEKEYID0001",
          "requestId": "req_xxxxxxxxxxxxxx24",
          "actorMode": "verified"
        }
      },
      "createdAt": "2026-03-02T13:01:00.000Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000000024",
      "organizationId": "org_acme",
      "actor": {
        "provider": "main",
        "subject": "owner"
      },
      "action": "webhook_endpoint.secret_rotated",
      "target": {
        "type": "webhook_endpoint",
        "id": "whe_EXAMPLEENDPT01"
      },
      "metadata": {
        "graceSeconds": 3600,
        "version": 5,
        "via": {
          "apiClientId": "apc_EXAMPLE00001",
          "keyId": "EXAMPLEKEYID0001",
          "requestId": "req_xxxxxxxxxxxxxx25",
          "actorMode": "verified"
        }
      },
      "createdAt": "2026-03-02T13:02:00.000Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000000025",
      "organizationId": "org_acme",
      "actor": {
        "provider": "main",
        "subject": "owner"
      },
      "action": "webhook_endpoint.enabled",
      "target": {
        "type": "webhook_endpoint",
        "id": "whe_EXAMPLEENDPT01"
      },
      "metadata": {
        "version": 4,
        "via": {
          "apiClientId": "apc_EXAMPLE00001",
          "keyId": "EXAMPLEKEYID0001",
          "requestId": "req_xxxxxxxxxxxxxx26",
          "actorMode": "verified"
        }
      },
      "createdAt": "2026-03-02T13:03:00.000Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000000026",
      "organizationId": "org_acme",
      "actor": {
        "provider": "main",
        "subject": "owner"
      },
      "action": "webhook_endpoint.disabled",
      "target": {
        "type": "webhook_endpoint",
        "id": "whe_EXAMPLEENDPT01"
      },
      "metadata": {
        "version": 3,
        "via": {
          "apiClientId": "apc_EXAMPLE00001",
          "keyId": "EXAMPLEKEYID0001",
          "requestId": "req_xxxxxxxxxxxxxx27",
          "actorMode": "verified"
        }
      },
      "createdAt": "2026-03-02T13:04:00.000Z"
    }
  ],
  "nextCursor": "EXAMPLE_OPAQUE_CURSOR"
}
```
