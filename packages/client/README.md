# @uniora/client

The typed client of the [UNIORA](https://github.com/CodexSploitx/uniora) API (`@uniora/server`), for your backend.

```bash
npm install @uniora/client
```

```ts
import { createUnioraClient } from "@uniora/client";

const uniora = createUnioraClient({ baseUrl: process.env.UNIORA_URL!, apiKey: process.env.UNIORA_API_KEY! });
// or, with your own OAuth server (machineTokens): accessToken: () => getAccessToken()  // renewed for every attempt

const { allowed } = await uniora.decisions.check({ identity: { subject: user.id }, organizationId, permission: "vehicles.delete" });

// A change on behalf of the signed-in user: the server applies the anti-escalation rules to THEM.
await uniora.members.assignRole({ organizationId, membershipId, roleId }, { actor: { subject: session.userId } });
```

```ts
// Show a person, not an id: store who your users are (name, e-mail, avatar URL), e.g. right after verifying their session.
// Needs a client with the `profiles:write` scope and the organization list `*`. Up to 100 people per call, all or none.
await uniora.profiles.put({ profiles: [{ identity: { subject: session.userId }, displayName: "Ana Pérez", email: "ana@example.com", avatarUrl: "https://cdn.example.com/ana.png" }] });
// A field you leave out is kept, `null` clears it, the avatar must be an http(s) URL. Member reads then carry `profile`.
const { items } = await uniora.members.list({ organizationId, q: "Pérez" }); // `q` also matches the name or e-mail of the profile
```

```ts
// Delete an organization for good (a trusted job; needs the `organizations:delete` scope and the list `*`). `audit` has no default.
const result = await uniora.organizations.delete({ organizationId, confirmSlug: "acme", reason: "Customer asked for erasure", audit: "erase" });
// result.state is "deleted", or "deleting": send the same call again to continue. Read it later with uniora.organizations.deletion({ organizationId }).
```

To roll out a feature, use a backend key with `organizations:read` and `features:write` that covers every organization:

```ts
const pilot = await uniora.features.get({ featureKey: "advanced_reports" });
const updated = await uniora.features.setDefault({ featureKey: pilot.key, defaultEnabled: true }, { ifMatch: pilot.version });
```

The response contains the updated definition. A stale version returns HTTP 412. Re-read the catalog before making a new decision. See [Changing a feature default](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md#changing-a-feature-default).

- Every operation is a typed method, generated from the server's route table.
- Retries with backoff only where they cannot repeat a change; an `Idempotency-Key` is added for the calls that create something.
- Refuses to run in a browser, to send the key over plain `http:` (except to this machine) and to print the key.
- `createRemoteEngine(uniora)` is an `AuthorizationEngine` that asks the server, so the Express and Next guards work unchanged. It fails closed.

Guide: [the server](https://github.com/CodexSploitx/uniora/blob/main/guides/server.md) · [API reference](https://github.com/CodexSploitx/uniora/blob/main/guides/server-api.md).

License: [Apache-2.0](https://github.com/CodexSploitx/uniora/blob/main/LICENSE).
