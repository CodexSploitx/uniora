<div align="center">

<a href="https://codexsploitx.github.io/uniora/"><img src="site/assets/og.png" alt="UNIORA" width="760"></a>

# UNIORA

**Universal Organization & Authorization**

Organizations, teams, roles, permissions and feature flags — for any auth provider, on your own database.

[![GitHub stars](https://img.shields.io/github/stars/CodexSploitx/uniora?style=social)](https://github.com/CodexSploitx/uniora)
![status](https://img.shields.io/badge/status-early%20development-orange)
[![npm](https://img.shields.io/npm/v/@uniora/core?label=%40uniora%2Fcore&color=efb100)](https://www.npmjs.com/org/uniora)
![license](https://img.shields.io/badge/license-Apache--2.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)
![pnpm](https://img.shields.io/badge/monorepo-pnpm%20workspaces-yellow)

[Español](README.es.md) · [Website](https://codexsploitx.github.io/uniora/) · [Documentation](guides/README.md)

</div>

---

Your auth provider answers **"who is this user?"**. It shouldn't have to also answer **"what organization are they in, and what can they do there?"** — that's a different problem, and one you'll want to own regardless of which auth provider you pick, or move to next year.

**UNIORA is the layer that sits between the two.** It's not an auth provider — it plugs into the one you already use (Supabase, Clerk, Auth0, Better Auth) — and it's not a SaaS: the organizations, memberships, roles, permissions and audit logs it manages live in **your own database**, not ours.

```text
Auth Provider                    UNIORA
     │                              │
"Who are you?"          "What organization? What can you do?
                          What does your organization have enabled?"
     │                              │
     └──────────────┬───────────────┘
                     ▼
               ALLOW / DENY
```

## Why

- **Provider-agnostic.** Swap Supabase for Clerk, or add Auth0 alongside it, without rewriting your authorization logic. `IdentityLinkRepository` even lets a user migrate providers without losing their org, roles or permissions.
- **Your database, your rules.** No central UNIORA service holds your data. Everything lives in Postgres (or SQLite, for local and single-node setups), under a dedicated `uniora.*` schema (`uniora_*` tables in SQLite) that won't collide with your app's own tables.
- **Deny-by-default.** The `AuthorizationEngine` never grants access it can't confidently justify — unknown permission, missing membership, wrong organization: always `DENY`, never a silent fallback to `ALLOW`.
- **Organizations can't be orphaned.** Every organization is born with a protected Owner, and `MembershipRepository` refuses to unassign the Owner role or delete a membership if it's the last one holding it — enforced with a real database constraint, not just application code.
- **Organizations *and* entitlements.** Permissions answer "what can this user do"; features answer "what has this organization unlocked." Two different questions, modeled separately, so you don't have to fake one with the other.
- **Framework-independent core.** `@uniora/core` has zero dependency on Next.js, Express, or any specific database driver — adapters plug in around it.

## Two ways to run UNIORA

The same engine, rules and data model. Choose how it reaches your code:

| | Embedded library | Standalone server |
| --- | --- | --- |
| **Runs** | Inside your backend process | As a separate service you operate |
| **You call it with** | `uniora.can()` | HTTPS and an API key (`POST /v1/check`), or the typed `@uniora/client` |
| **Network hop** | None | One request per decision |
| **Languages** | TypeScript and Node.js | Any language over REST ([OpenAPI](guides/openapi.json)) |
| **Data** | Your database, in a dedicated `uniora.*` schema | Its own dedicated database |
| **Access control** | Your application code | API clients with scopes and organization lists |
| **Start** | `npm install @uniora/core` | `npx uniora server start` |
| **Guide** | [Getting started](guides/getting-started.md) | [The server](guides/server.md) |

There is no UNIORA cloud. In both modes you run it and you own the data.

## What is included

- **Organizations, members, roles and permissions.** Custom roles per organization, a permission catalog with groups and implications, a protected Owner, blocked and suspended members.
- **Teams.** A hierarchy with responsibilities. A team gives context, never access ([guide](guides/teams.md)).
- **Policies.** Conditional rules on top of permissions: resource attributes, team scope and hierarchy, time and request context, and step-up (recent MFA). Simulate before you publish ([guide](guides/policies.md)).
- **Features and quotas.** What each organization has unlocked, and how many seats or reports it may use, with invitations and members counted against the seats for you ([guide](guides/entitlements.md), [seats](guides/invitations.md#seats-this-plan-has-5-people)).
- **Invitations.** Single-use links, e-mail delivery with retries, resend and revoke ([guide](guides/invitations.md)).
- **Who the people are.** Name, e-mail and avatar URL of each member, stored next to the membership so Studio shows a person and not an id. Every identity adapter reads them from its provider, a one-line sync keeps them current (embedded in Express and Next, or `profiles.put` over the API), and members can be found by name or e-mail ([embedded](guides/core-reference.md#members-with-profiles), [server](guides/server.md#profiles-show-a-person-not-an-id)).
- **API keys and webhooks for your customers' organizations.** The Owner of each organization creates keys with scopes of *your* product, rotates and revokes them, and registers webhook endpoints for your events; embedded or over HTTP ([guide](guides/integrations.md)).
- **Delegated administration.** Let team leads invite and assign roles without privilege escalation ([guide](guides/access-admin.md)).
- **Audit log.** Append-only and hash-chained, with an integrity check ([guide](guides/audit-log.md)).
- **Deleting an organization.** For good, in batches that hold no long lock, resumable, leaving a tombstone without name or slug and an explicit choice for the audit trail (`retain`, or `erase` with a chain that still verifies) ([guide](guides/organization-deletion.md), [over the API](guides/server.md#deleting-an-organization-for-good)).
- **Webhooks and outbox.** Events written in the same transaction as the change, then delivered signed, with retries ([outbox](guides/outbox.md)).
- **Platform administrators and support grants.** Staff power kept outside any organization, and temporary, audited access to a customer's data ([platform](guides/platform.md), [support grants](guides/support-grants.md)).
- **PostgreSQL row-level security.** SQL functions that give your own tables the same answers as the engine: membership, permissions, features and teams ([guide](guides/rls.md)).
- **Tooling.** A CLI with a migration ledger, a typed client, and Studio, a local admin UI. Measured on 5,000,000 memberships ([performance](guides/performance.md)).

## UNIORA Studio

A local-first admin UI over your own database. Run it with `npx uniora studio`. It listens on `127.0.0.1` only, is unlocked by a random per-launch token and sends data nowhere. Every change it makes is audited, and `--read-only` makes it a safe viewer. Screenshots show a demo database.

<p align="center"><a href="assets/readme/en/overview.webp"><img src="assets/readme/en/overview.webp" alt="UNIORA Studio overview" width="900"></a></p>

<table>
<tr>
<td width="50%"><a href="assets/readme/en/members.webp"><img src="assets/readme/en/members.webp" alt="Members"></a><br><sub><b>Members</b>. Identities from any provider with their roles. The protected Owner cannot be removed.</sub></td>
<td width="50%"><a href="assets/readme/en/roles.webp"><img src="assets/readme/en/roles.webp" alt="Roles and permissions"></a><br><sub><b>Roles and permissions</b>. A permission checklist per role, per organization.</sub></td>
</tr>
<tr>
<td width="50%"><a href="assets/readme/en/teams.webp"><img src="assets/readme/en/teams.webp" alt="Teams"></a><br><sub><b>Teams</b>. A hierarchy with responsibilities. A team is context, not authority.</sub></td>
<td width="50%"><a href="assets/readme/en/policies.webp"><img src="assets/readme/en/policies.webp" alt="Policies"></a><br><sub><b>Policies</b>. Conditional rules with revision history. Read-only in Studio.</sub></td>
</tr>
<tr>
<td width="50%"><a href="assets/readme/en/invitations.webp"><img src="assets/readme/en/invitations.webp" alt="Invitations"></a><br><sub><b>Invitations</b>. Invite, resend and revoke. Links are single-use.</sub></td>
<td width="50%"><a href="assets/readme/en/features.webp"><img src="assets/readme/en/features.webp" alt="Features"></a><br><sub><b>Features</b>. Which organizations have each feature unlocked.</sub></td>
</tr>
<tr>
<td width="50%"><a href="assets/readme/en/api-clients.webp"><img src="assets/readme/en/api-clients.webp" alt="API clients"></a><br><sub><b>API clients</b>. Scoped clients and keys for the standalone server. A key is shown once.</sub></td>
<td width="50%"><a href="assets/readme/en/webhooks.webp"><img src="assets/readme/en/webhooks.webp" alt="Webhooks"></a><br><sub><b>Webhooks</b>. Signed events with retries and secret rotation.</sub></td>
</tr>
<tr>
<td width="50%"><a href="assets/readme/en/platform.webp"><img src="assets/readme/en/platform.webp" alt="Platform"></a><br><sub><b>Platform</b>. Who administers the platform, apart from any organization. Read-only in Studio.</sub></td>
<td width="50%"><a href="assets/readme/en/activity.webp"><img src="assets/readme/en/activity.webp" alt="Audit log"></a><br><sub><b>Audit log</b>. Every change across organizations, newest first.</sub></td>
</tr>
</table>

<details>
<summary>More screens</summary>

<p><b>Organizations</b></p>
<img src="assets/readme/en/organizations.webp" alt="Studio organizations list" width="700">

<p><b>Permission catalog</b>. The global list of actions your app can check, and how many roles hold each.</p>
<img src="assets/readme/en/permissions.webp" alt="Studio permission catalog" width="700">

<p><b>Features per organization</b>. Switch features on and off for one organization.</p>
<img src="assets/readme/en/org-features.webp" alt="Studio organization features" width="700">

</details>

## Quick look

```ts
import { createAuthorizationEngine, createMemoryStorage } from "@uniora/core";
// swap createMemoryStorage() for @uniora/postgres (or @uniora/sqlite) in production

const storage = createMemoryStorage();
const uniora = createAuthorizationEngine(storage);

const canDeleteVehicle = await uniora.can({
  identity: { provider: "supabase", subject: userId },
  organizationId: orgId,
  permission: "vehicles.delete",
});

// Combined permission + feature-entitlement check
const canUseAI = await uniora.access.check({
  identity: { provider: "supabase", subject: userId },
  organizationId: orgId,
  permission: "assistant.use",
  feature: "ai_assistant",
});
```

Every organization is born with exactly one protected **Owner** — created atomically alongside the organization, never as an afterthought:

```ts
import { createOrganizationWithOwner } from "@uniora/core";

const { organization, membership } = await createOrganizationWithOwner(storage, {
  organizationId: orgId,
  organizationName: "Acme Motors",
  // organizationSlug is optional — derived from the name when omitted
  // ("Acme Motors" -> "acme-motors"), validated and enforced unique either way.
  ownerRoleId: crypto.randomUUID(),
  membershipId: crypto.randomUUID(),
  ownerIdentity: { provider: "supabase", subject: userId },
});
// membership's owner now passes every uniora.can(...) check for this organization,
// regardless of permissionKeys — see @uniora/core's docs for why.
```

Resolving `identity` from a real session is one call to the matching adapter:

```ts
import { resolveIdentity } from "@uniora/supabase"; // or @uniora/clerk, @uniora/auth0, @uniora/better-auth

const identity = await resolveIdentity(supabaseClient, accessToken); // Identity | null
```

Identity adapters only ever answer "who is this?" — never "what can they do?". That decision always belongs to the `AuthorizationEngine`.

Server computes a bounded `AuthorizationSnapshot`, client UI just reads it — `@uniora/react` never talks to your database:

```ts
// server (e.g. a Server Component, an API route)
import { computeAuthorizationSnapshot } from "@uniora/core";

const snapshot = await computeAuthorizationSnapshot(engine, storage.features, {
  identity,
  organizationId,
  permissions: ["vehicles.create"],
  features: ["advanced_reports"],
});
```

```tsx
// client
import { UnioraProvider, Can, Feature } from "@uniora/react";

<UnioraProvider snapshot={snapshot}>
  <Can permission="vehicles.create">
    <CreateVehicleButton />
  </Can>
  <Feature feature="advanced_reports">
    <AdvancedReportsPanel />
  </Feature>
</UnioraProvider>
```

`<Can>`/`<Feature>`/`useCan`/`useFeature` are UX only and deliberately headless (no design system baked in) — hiding a button is never a substitute for the server independently authorizing the real operation. See `apps/playground` for a full working example built on shadcn/ui + ReUI.

For Next.js specifically, `@uniora/next` wires the pieces above into the App Router's own patterns — no hard dependency on the `next` package itself, just `react.cache()` for request-scoped memoization and the standard `Response`/`Request` APIs:

```ts
// server — Server Action or Route Handler
import { assertCan, authorizeRoute } from "@uniora/next";

// throws AuthorizationDeniedError — for a Server Action
await assertCan(engine, { identity, organizationId, permission: "vehicles.delete" });

// returns a ready-to-return Response | null — for a Route Handler
const denied = await authorizeRoute(engine, { identity, organizationId, permission: "vehicles.delete" });
if (denied) return denied;
```

For Express, `@uniora/express` is a route middleware — again with no dependency on the `express` package itself. It answers `401` when you can't tell who the caller is and `403` when the engine denies, and any error (yours, the engine's, the database's) goes to `next(err)`: a failure can never let a request through. It does not rely on Express 5's async-error handling, so it suits Express 4 too.

```ts
import { requirePermission, requireFeature } from "@uniora/express";

app.delete(
  "/orgs/:orgId/vehicles/:id",
  requirePermission(engine, "vehicles.delete", {
    // identity: whatever your auth middleware resolved (via @uniora/supabase, @uniora/clerk, ...)
    resolve: (req) => req.identity && { identity: req.identity, organizationId: req.params.orgId },
  }),
  deleteVehicle,
);
// requireFeature(engine, "ai_assistant", { resolve }) checks what the organization has unlocked;
// authorize(engine, { permission, feature, resolve }) checks both.
```

## Documentation

Full documentation lives in [`guides/`](guides/README.md):
[Getting started](guides/getting-started.md) · [Concepts](guides/concepts.md) · [Core reference](guides/core-reference.md) · [Storage](guides/storage.md) · [Identity adapters](guides/identity-adapters.md) · [Express, Next.js and React](guides/frameworks.md) · [Invitations](guides/invitations.md) · [Audit log](guides/audit-log.md) · [CLI, Studio and configuration](guides/cli-and-studio.md) · [Errors](guides/errors.md) · [Hardening](guides/hardening.md).

## Packages

| Package | What it does |
| --- | --- |
| [`@uniora/core`](packages/core) | Framework-independent domain model: Organizations (with a protected Owner role, created atomically), Custom Roles, Permissions, Features, Audit Logs, cross-provider Identity Linking, Invitations (single-use tokens, delivery engine with retries), and the deny-by-default `AuthorizationEngine`. |
| [`@uniora/postgres`](packages/database/postgres) | PostgreSQL storage adapter (dedicated `uniora.*` schema) + migrations. |
| [`@uniora/sqlite`](packages/database/sqlite) | SQLite storage adapter over [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) (`uniora_*` tables) + migrations. |
| [`@uniora/mailer-smtp`](packages/mailer-smtp) | SMTP sender for invitations: configured from `UNIORA_SMTP_*` in `.env`, with professional multilingual e-mail templates. |
| [`@uniora/supabase`](packages/adapters/supabase) | Identity adapter for Supabase Auth. |
| [`@uniora/clerk`](packages/adapters/clerk) | Identity adapter for Clerk. |
| [`@uniora/better-auth`](packages/adapters/better-auth) | Identity adapter for Better Auth. |
| [`@uniora/auth0`](packages/adapters/auth0) | Identity adapter for Auth0. |
| [`@uniora/react`](packages/react) | Headless React helpers (`<Can>`, `<Feature>`, `useCan`, `useFeature`) over a server-computed `AuthorizationSnapshot`. |
| [`@uniora/next`](packages/next) | Next.js glue: request-scoped memoization (`react.cache()`) plus `assertCan`/`assertAccess`/`authorizeRoute` guards for Server Actions and Route Handlers and the invitation route helpers. |
| [`@uniora/express`](packages/express) | Express middleware (`requirePermission`, `requireFeature`, `authorize`): deny-by-default route guards that answer 401/403 and fail closed on any error, plus the invitation preview/accept routes. |
| [`@uniora/server`](packages/server) | UNIORA as its own self-hosted HTTP API: API keys with scopes and organization lists, decisions, delegated changes on behalf of an end user, sign-up, invitations; documented endpoint by endpoint ([guide](guides/server.md)). |
| [`@uniora/client`](packages/client) | The typed client of that API for your backend, with retries and a remote `AuthorizationEngine` for the Express and Next guards. |
| [`@uniora/cli`](packages/cli) | `npx uniora init / check / migrate / doctor / studio` — with a migration ledger, `--json` output and CI-friendly exit codes. |
| [`@uniora/studio`](apps/studio) | UNIORA Studio: a local-first admin UI (Next.js + shadcn/ui + ReUI) to browse and manage organizations, members, roles, permissions, features and the audit log. Launched with `npx uniora studio`. |

### Inviting people to an organization

UNIORA owns the invitation flow — a single-use token (only its SHA-256 is stored), role(s), expiry, resend/revoke, accept, rate limits and an audit trail — and hands delivery to a pluggable `InvitationSender`. Use `@uniora/mailer-smtp` for a ready-made SMTP sender with professional, multilingual (en/es/pt/fr/de/it), dark-mode-aware templates, or write your own sender for Resend, SES, a queue...

```ts
import { createInvitationService } from "@uniora/core";
import { createSmtpInvitationSenderFromEnv } from "@uniora/mailer-smtp";

const invitations = createInvitationService({
  storage,
  acceptUrl: (token) => `https://app.example.com/invite/${token}`,
  sender: createSmtpInvitationSenderFromEnv(), // reads UNIORA_SMTP_* from .env, fails fast if incomplete
});

// Authorize first (e.g. engine.can(... "members.invite")) — the service does not.
const { acceptUrl, delivery } = await invitations.invite({
  organizationId, email: "ana@example.com", roleIds: [editorRoleId], invitedBy: identity, locale: "en",
});

// On your /invite/[token] page, after the person signs in:
const { membership } = await invitations.accept({ token, identity, verifiedEmail: user.email }); // provider-verified e-mail only
```

Delivery never fails the request: transient SMTP errors are retried with jittered backoff and each attempt has a timeout; the outcome is recorded on the invitation and a failed one can be `resend`-ed (which issues a new link and invalidates the old one; a revoked or expired invitation can be sent again too, as a new invitation for the same address and roles). The Owner role can't be granted by invitation. Without a sender the invitation is still created and the link is returned for you to deliver. `resend` and `revoke` take `{ organizationId, invitationId, actor }` and treat another organization's invitation as missing; `accept` needs a provider-verified address (`toVerifiedEmail` in each identity adapter).

The two public pages of the flow come ready-made. In Express (`@uniora/express`):

```ts
import { acceptInvitation, invitationPreview } from "@uniora/express";

app.get("/invite/:token", invitationPreview(invitations, { token: (req) => req.params.token }));
app.post("/invite/:token/accept", acceptInvitation(invitations, {
  token: (req) => req.params.token,
  resolve: async (req) => req.user && { identity: req.identity, verifiedEmail: req.user.verifiedEmail },
}));
```

In Next.js, `previewInvitationRoute(invitations, token)` and `acceptInvitationRoute(invitations, { token, caller })` (`@uniora/next`) return a `Response` for your Route Handlers. Every way an accept can fail answers the same generic `400 invalid_invitation`, so the endpoint can't be used to probe which links or e-mails exist. Studio has an **Invitations** tab to invite, resend and revoke (set `UNIORA_INVITE_URL`), and `npx uniora doctor` validates your `UNIORA_SMTP_*`.

Ownership has two audited, atomic helpers: `transferOwnership(storage, { organizationId, fromMembershipId, toMembershipId, actor })` and `leaveOrganization(storage, { organizationId, identity })` (the last Owner can never leave). Neither authorizes its caller: guard them yourself.

**Hardening:** the audit log is append-only and hash-chained (`auditLogs.verifyIntegrity()`, `npx uniora doctor`), and the engine can report every decision through `onDecision`. See [guides/hardening.md](guides/hardening.md) for the controls that live outside the code (database roles, anchoring the audit head, release settings).

```bash
# .env
UNIORA_SMTP_HOST=smtp.example.com
UNIORA_SMTP_PORT=587
UNIORA_SMTP_USER=...
UNIORA_SMTP_PASS=...
UNIORA_SMTP_FROM="Acme <no-reply@acme.com>"
```

### Using SQLite

`@uniora/sqlite` implements the same `UnioraStorage` as `@uniora/postgres` — and is held to the same behavioural test suite, including the concurrency and security regressions — for local development, tests, and small self-hosted or single-node apps.

```bash
npm install @uniora/sqlite better-sqlite3
npm install -D @types/better-sqlite3   # TypeScript only
```

```ts
import Database from "better-sqlite3";
import { applyMigrations, createSqliteStorage } from "@uniora/sqlite";

const db = new Database("app.db");
db.pragma("journal_mode = WAL"); // recommended for a file shared by several processes
applyMigrations(db);             // synchronous and idempotent — safe on every start
const storage = createSqliteStorage(db);
```

Things worth knowing:

- **Bring one connection per process.** The adapter serializes every operation on it and runs each multi-statement operation (last-Owner guard, identity linking, ...) in a `begin immediate` transaction, so another process on the same file waits its turn instead of racing it. Foreign keys are switched on — and verified — for the connection.
- Timestamps are ISO-8601 text with millisecond precision, and `ILIKE`-style searches fold Unicode case, matching the Postgres adapter.
- The CLI and Studio work with SQLite too — see [CLI](#cli).

## Getting started

Requires Node.js, [pnpm](https://pnpm.io), and Docker (for a local Postgres).

```bash
git clone https://github.com/CodexSploitx/uniora.git
cd uniora
pnpm install

docker compose up -d        # Postgres on localhost:55432
cp .env.example .env        # set DATABASE_URL if you changed the defaults

pnpm build       # build every package
pnpm typecheck   # typecheck the whole monorepo
pnpm test        # run every test suite, including real Postgres and SQLite integration tests
```

## CLI

Install it in your project (this puts the `uniora` command on your `PATH` for `npx`):

```bash
npm install --save-dev @uniora/cli
```

or run it once without installing anything: `npx @uniora/cli init`. (Use the scoped name for that one-off form — a bare `npx uniora` outside a project that already has `@uniora/cli` installed would resolve to a *different* npm package.)

```bash
npx uniora init      # scaffold uniora.config.mjs + .env.example (--provider sqlite for a SQLite project)
npx uniora check     # validate config and the database connection
npx uniora migrate   # apply pending uniora.* migrations (tracked in a ledger, additive, never destructive)
npx uniora doctor    # deeper diagnostics: Node, .gitignore, config, DB, engine version, migrations, owners, Studio
npx uniora studio    # open UNIORA Studio locally (--read-only, --port N, --no-open)
```

Built to run in CI as well as on your laptop:

```bash
npx uniora migrate --status --env production   # exits 1 if migrations are pending or were edited after applying
npx uniora migrate --dry-run                   # what would `migrate` do? touches nothing
npx uniora doctor --json | jq '.checks[] | select(.severity != "ok")'
```

**PostgreSQL or SQLite.** `database.provider` in `uniora.config.mjs` picks the engine, and `database.url` is a connection string for `"postgresql"` or `sqlite:<path>` for `"sqlite"` (relative to your project, or absolute):

```js
export default defineConfig({
  database: { provider: "sqlite", url: process.env.DATABASE_URL }, // DATABASE_URL=sqlite:./uniora.db
});
```

With SQLite, the read-only commands (`check`, `doctor`, `migrate --status`/`--dry-run`) open the file read-only and never create or alter it — a missing file is reported, not conjured; only `migrate` creates it (and switches it to WAL). `init --provider sqlite` also adds `uniora.db*` to `.gitignore`, since the file holds your authorization data. Studio shows which engine it is on and works the same way, including `--read-only` (the SQLite connection itself is then read-only).

Every command accepts `--config <file>`, `--env <name>` (loads `.env.<name>` — and only that, never silently falling back to your dev `.env`) and `--json` (a single JSON object on stdout, never containing your connection string). Exit codes: `0` ok · `1` something failed · `2` bad usage. `npx uniora <command> --help` for details.

**UNIORA Studio** is a local admin UI over your own database — a roles-and-permissions editor, members, per-organization features, a global permission/feature catalog and an append-only activity log. It only listens on `127.0.0.1`, is unlocked by a random per-launch token, and never sends data anywhere. Every change it makes is audited; `--read-only` turns it into a safe viewer.

## Design principles

- **Server-side authorization is the only real authorization.** Client components (`<Can>`, `<Feature>`) are UX sugar, never a security boundary.
- **Explicit over implicit.** Every organization-scoped operation verifies real membership — `userId + organizationId` is never treated as sufficient on its own.
- **No hard dependency on third-party SDKs.** Identity adapters define a minimal structural contract; your app supplies the real, already-configured client.
- **Additive migrations.** Nothing UNIORA runs against your database is destructive by default.

## Status

UNIORA is stable (`1.x`) and ready for production. Published on npm under the [`@uniora`](https://www.npmjs.com/org/uniora) scope. It follows [SemVer](https://semver.org): within `1.x` the HTTP API, the embedded API and the database migrations only change in a backward-compatible way, and anything that breaks waits for `2.0` and is announced in the [CHANGELOG](CHANGELOG.md). It keeps improving: see the [roadmap](guides/roadmap.md).

## Contributing

Issues and pull requests are welcome — this is early-stage, so open a discussion first for anything beyond a small fix. See [CONTRIBUTING.md](CONTRIBUTING.md), the [roadmap](guides/roadmap.md), the [changelog](CHANGELOG.md) and [SECURITY.md](SECURITY.md) (report vulnerabilities privately). A runnable app lives in [`examples/express-sqlite`](examples/express-sqlite).

## License

UNIORA is **open source** under the [Apache License 2.0](LICENSE) — an [OSI-approved](https://opensource.org/license/apache-2-0) license.

- **You can** use, modify and redistribute it, for any purpose — personal, internal or commercial, including a paid SaaS or a product built on UNIORA — with an express patent grant from every contributor.
- **You must** keep the license text and the [`NOTICE`](NOTICE) file when you redistribute it, and say which files you changed.
- **You can't** use the UNIORA name or logo as your own, and it comes with no warranty.

That's a plain-language summary; the [`LICENSE`](LICENSE) file is the only thing that governs.
<!-- PR watch test: harmless one-line change to verify external PR detection. -->
<!-- PR watch test: second harmless commit. -->
<!-- PR watch test: third harmless commit. -->
