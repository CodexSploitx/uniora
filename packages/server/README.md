# @uniora/server

[UNIORA](https://github.com/CodexSploitx/uniora) as its own self-hosted HTTP service. Organizations, roles, permissions, teams, policies and invitations live in a dedicated server with its own database; your backends call it with an API key and your auth provider stays in your project. UNIORA only receives the id of the user your provider gave you.

```bash
npm install @uniora/cli                                   # the easiest way to run it
npx uniora migrate
npx uniora server clients create --name backend --scopes check,organizations:read --orgs '*'
npx uniora server keys create --client backend            # printed once
npx uniora server start --default-provider main
```

```ts
import { createUnioraServer } from "@uniora/server";

const server = createUnioraServer({ storage, credentials, defaultProvider: "main" });
await server.listen({ host: "127.0.0.1", port: 8787 }); // off loopback it needs TLS or a declared TLS proxy
```

- **Authenticated, scoped and bounded**: API keys (SHA-256 at rest, constant-time, never cached), scopes per route, an organization list per client, rate limits, concurrency caps, body and time limits, failed-authentication throttling.
- **Strict in, shaped out**: unknown fields are refused, responses carry only what their schema declares, errors are `application/problem+json` with a stable `code` and never an internal message.
- **Who the people are**: `PUT /v1/profiles` stores the name, e-mail and avatar URL of your users (scope `profiles:write`, a client with every organization; up to 100 per call, all or none) and member reads carry them, so Studio and your screens show a person and not an id. See [Profiles](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md#profiles-show-a-person-not-an-id).
- **Deleting an organization**: `POST /v1/organizations/:id/delete` (scope `organizations:delete`, a trusted backend with every organization) and, for a named operator with a second factor, `POST /v1/platform/organizations/:id/delete`. Batched and resumable (repeat the same request when it answers `deleting`), it leaves a tombstone without name or slug and you choose `audit: "retain"` or `"erase"`. See [Deleting an organization](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md#deleting-an-organization-for-good).
- **Feature defaults**. Read a definition at `GET /v1/features/:featureKey` and pass its ETag as `If-Match` to `PATCH /v1/features/:featureKey/default`. Requires a trusted backend with `features:write` and every organization. Run `uniora migrate` before upgrading the server. [Changing a feature default](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md#changing-a-feature-default).
- **Seats**: `invitations.seats` counts members plus invitations that can still be accepted against an entitlement's limit; invitations answer `409 seats_exceeded` when none is free, and `GET /v1/organizations/:id/seats` shows what is taken ([guide](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md#seats-for-invitations)).
- **Delegated calls**: changes of power run as the end user (`Uniora-Actor-*` headers, `actor:assert` scope), so the anti-escalation rules apply to them; every audit entry says which API client relayed it.
- **Who is calling, and for whom**: API keys, or the access tokens of your own OAuth 2.0 server (`machineTokens`); an end user proven by their own token (`actorTokens`, `Uniora-Actor-Token`: a leaked key cannot impersonate anybody) with the session facts policies need; platform administration under `/v1/platform` with the operator's token and a recent second factor.
- **Keys for your customers' organizations**: the Owner of an organization creates API keys with scopes of *your* product (`invoices:read`), rotates and revokes them; your API turns a key into `{ organizationId, scopes }` with one call (`POST /v1/organization-api-keys/verify`). Key routes need the user's own token. See [Integrations](https://github.com/CodexSploitx/uniora/blob/main/guides/integrations.md#over-http-the-uniora-server).
- **Events out**: signed, retried webhooks from the outbox, with an SSRF guard and secrets that rotate with a grace period (`uniora webhooks ...`); an optional rate limit shared by all instances.
- **One contract**: the routes, the [OpenAPI document](https://github.com/CodexSploitx/uniora/blob/main/guides/openapi.json), the [reference](https://github.com/CodexSploitx/uniora/blob/main/guides/server-api.md) (every example executed) and the typed `@uniora/client` are generated from the same table.

Guides: [the server](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md) · [API reference](https://github.com/CodexSploitx/uniora/blob/main/guides/server-api.md).

License: [Apache-2.0](https://github.com/CodexSploitx/uniora/blob/main/LICENSE).
