/**
 * What an API client may call. A scope grants one family of routes; the route table of `@uniora/server` names exactly one
 * scope per route, and a test fails if a route names none. `actor:assert` is separate on purpose: it lets a client speak
 * for an end user, which is the most sensitive power a key can hold.
 */
export const API_SCOPES = {
  check: { description: "Ask whether an identity may do something (can, authorize, access checks, snapshots).", sensitive: false },
  "organizations:read": { description: "Read organizations, members, roles, permissions, features, teams and policies.", sensitive: false },
  "organizations:create": { description: "Create an organization together with its first Owner.", sensitive: false },
  "organizations:delete": { description: "Delete an organization for good (its data goes; a tombstone stays). Irreversible: give it only to a trusted backend or job, with every organization.", sensitive: true },
  "features:write": { description: "Change global feature defaults for organizations without overrides. Requires a client with every organization.", sensitive: true },
  "profiles:write": { description: "Store the name, e-mail and avatar URL of the people of your application. A person's profile is the same in every organization, so it needs a client with every organization.", sensitive: false },
  "members:write": { description: "Assign and remove roles, block, suspend and remove members, on behalf of a user.", sensitive: true },
  "roles:write": { description: "Create, edit and delete roles and their permissions, on behalf of a user.", sensitive: true },
  "teams:write": { description: "Manage teams and their members, on behalf of a user.", sensitive: true },
  "policies:write": { description: "Manage an organization's policies, on behalf of a user.", sensitive: true },
  "invitations:write": { description: "Invite, resend and revoke invitations, on behalf of a user.", sensitive: true },
  "integrations:read": { description: "Read the integration catalog your application declared, and the API keys and webhook endpoints of an organization (never a secret), on behalf of a user.", sensitive: false },
  "integrations:write": { description: "Create, change, rotate and revoke an organization's API keys and manage its webhook endpoints, on behalf of a user who holds the permission in that organization.", sensitive: true },
  "events:publish": { description: "Record an event of your application for an organization, so the webhook endpoints that subscribed receive it.", sensitive: false },
  "organization-keys:verify": { description: "Check an organization's API key a customer sent you, and learn which organization and scopes it carries.", sensitive: false },
  "audit:read": { description: "Read an organization's audit log.", sensitive: false },
  "actor:verified": { description: "Act on behalf of an end user who presents a valid token from your identity provider. A leaked key alone cannot impersonate anyone.", sensitive: false },
  "platform:admin": { description: "Run PLATFORM administration (platform roles and members, organization status, support access) for a platform operator who presents a verified token with a recent multi-factor sign-in. Needs a client with every organization.", sensitive: true },
  "actor:assert": { description: "Act on behalf of an end user. A key with this scope can speak for ANY user of its organizations.", sensitive: true },
} as const;

export type ApiScope = keyof typeof API_SCOPES;
export const API_SCOPE_LIST = Object.keys(API_SCOPES) as readonly ApiScope[];

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === "string" && Object.hasOwn(API_SCOPES, value);
}

/** Identity providers UNIORA uses for its own principals in the audit log. An end user can never be one of these. */
export const RESERVED_IDENTITY_PROVIDERS = ["uniora-api", "uniora-studio", "uniora-cli", "uniora-platform"] as const;

export function isReservedIdentityProvider(provider: string): boolean {
  // Case-insensitive: "UNIORA-API" must not look like an internal principal in the audit log.
  return (RESERVED_IDENTITY_PROVIDERS as readonly string[]).includes(provider.toLowerCase());
}
