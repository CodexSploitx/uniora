export interface IdentityView {
  provider: string;
  subject: string;
}

export interface ActivityItem {
  id: string;
  /** Absent for a GLOBAL entry (e.g. `identity_link.created`) — not scoped to any single organization. */
  organizationId?: string;
  organizationName?: string;
  action: string;
  actor: IdentityView;
  target?: { type: string; id: string };
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface OrgSummary {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  status: "active" | "suspended" | "archived";
  memberCount: number;
  roleCount: number;
  enabledFeatureCount: number;
}

export interface RoleRef {
  id: string;
  name: string;
  isOwnerRole: boolean;
}

/** What a screen shows about a person, as the host's auth provider reported it (stored by UNIORA). All optional: not every provider gives all three. */
export interface ProfileView {
  displayName?: string;
  email?: string;
  /** Just a URL, never an object. */
  avatarUrl?: string;
}

/** A member with its roles already resolved to names (never raw role ids the client would have to look up). */
export interface MemberRow {
  id: string;
  identity: IdentityView;
  /** The stored name, e-mail and avatar, when the host has reported them; absent until the person is next seen by the app. */
  profile?: ProfileView;
  /** A short preview only (Owner first, then alphabetical) — never every role a member holds. */
  roles: RoleRef[];
  /** How many roles the member holds in total (`roles.length` may be smaller). */
  roleCount: number;
  /** `suspended` is a block with an end date; once it passes the member reads `active` again by itself. */
  status: "active" | "suspended" | "blocked";
  createdAt: string;
  /** Last time the application reported the member as active, when it does. */
  lastActiveAt?: string;
  /** Set on the global members page, where rows come from many organizations. */
  organization?: { id: string; name: string };
}

/** A role as listed for an organization — counts only, never its permission list. */
export interface RoleRow {
  id: string;
  key: string;
  name: string;
  isOwnerRole: boolean;
  permissionCount: number;
  memberCount: number;
}

export interface MemberHeader {
  id: string;
  identity: IdentityView;
  profile?: ProfileView;
  organization: { id: string; name: string };
  /** Holds the protected Owner role: full access by design (a flag, not a list). */
  isOwner: boolean;
  roleCount: number;
  /** Effective permissions; for an Owner, the size of the whole catalog. */
  permissionCount: number;
  /** Features enabled for the member's organization (features are per organization, not per member). */
  featureCount: number;
  /** A few of the identity's OTHER memberships (other organizations), plus how many exist. */
  otherOrganizations: { membershipId: string; organization: { id: string; name: string } }[];
  otherOrganizationsTotal: number;
}

/** An effective permission and WHY the member has it: a preview of the held roles that grant it. */
export interface MemberPermissionRow {
  key: string;
  name?: string;
  description?: string;
  via: { roles: RoleRef[]; total: number };
}

export interface RolePermissionRow {
  key: string;
  name?: string;
  description?: string;
  granted: boolean;
}

export interface OrgHeader {
  organization: { id: string; slug: string; name: string; createdAt: string; status: "active" | "suspended" | "archived"; statusReason?: string };
  memberCount: number;
  roleCount: number;
  featuresEnabled: number;
  featuresTotal: number;
}

export interface PermissionView {
  key: string;
  name?: string;
  description?: string;
  grantedRoleCount: number;
}

export interface FeatureView {
  key: string;
  name: string;
  description?: string;
  /** On for every organization that has no override of its own. */
  defaultEnabled: boolean;
  /** How many organizations have it enabled. */
  enabledCount: number;
  /** A few of those organizations, for a "used by…" preview (never the full list). */
  sampleOrganizations: { id: string; name: string }[];
}

export interface OrgFeatureToggle {
  key: string;
  name: string;
  description?: string;
  enabled: boolean;
}

export interface OverviewData {
  /** Only the first few organizations (a preview), never the whole table. */
  organizations: OrgSummary[];
  organizationCount: number;
  permissionCount: number;
  featureCount: number;
  memberCount: number;
  roleCount: number;
  recentActivity: ActivityItem[];
}

export type InvitationViewStatus = "pending" | "accepted" | "revoked" | "expired";

/** An invitation as Studio lists it. Never carries the token or the link (neither is stored). */
export interface InvitationRow {
  id: string;
  email: string;
  /** `pending` past its expiry is shown as `expired`. */
  status: InvitationViewStatus;
  roles: RoleRef[];
  /** Teams offered with the invitation (the invitee joins them as a plain member on accepting). */
  teams: { id: string; name: string }[];
  invitedBy: IdentityView;
  createdAt: string;
  expiresAt: string;
  delivery: { status: "pending" | "sent" | "failed"; sends: number; lastError?: string };
}

/** A team as Studio lists it: counts and the parent's name only, never its members or data. */
export interface TeamRow {
  id: string;
  name: string;
  slug: string;
  status: "active" | "archived";
  externalId?: string;
  parent?: { id: string; name: string };
  /** Active members of the team. */
  memberCount: number;
  childCount: number;
}

/** A policy as Studio lists it: the summary only, never the definition. */
export interface PolicyRow {
  id: string;
  key: string;
  name: string;
  kind: "access" | "resource" | "scope" | "feature" | "contextual" | "sensitive";
  effect: "deny" | "require";
  status: "draft" | "active" | "disabled" | "retired";
  revision: number;
  updatedAt: string;
}

export interface PolicyRevisionRow {
  revision: number;
  createdAt: string;
  createdBy: { provider: string; subject: string };
  note?: string;
  /** First characters of the SHA-256 of the canonical definition. */
  hash: string;
}

export interface TeamMemberRow {
  /** The team membership id. */
  id: string;
  membershipId: string;
  identity: IdentityView;
  status: "pending" | "active" | "suspended" | "removed";
  responsibility: "owner" | "manager" | "member";
  roles: RoleRef[];
}

export interface PlatformMemberRow {
  id: string;
  identity: IdentityView;
  status: "active" | "suspended";
  roles: { id: string; name: string; isSystem: boolean }[];
  createdAt: string;
  statusReason?: string;
}

export interface PlatformRoleRow {
  id: string;
  key: string;
  name: string;
  description?: string;
  isSystem: boolean;
  permissions: string[];
}

export interface ApiKeyRow {
  id: string;
  /** The last characters of the key, so an operator can tell keys apart. Never the secret, never its hash. */
  hint: string;
  status: "active" | "revoked" | "expired";
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
}

export interface ApiClientRow {
  id: string;
  name: string;
  status: "active" | "disabled";
  scopes: string[];
  /** `"*"` = every organization. */
  organizations: "*" | string[];
  keys: ApiKeyRow[];
  createdAt: string;
  version: number;
}

export interface ApiClientsPage {
  /** False when the credential tables do not exist yet (`uniora migrate` has not run since the upgrade). */
  available: boolean;
  clients: ApiClientRow[];
  nextCursor: string | null;
}

export interface WebhookDeliveryRow {
  id: string;
  eventType: string;
  organizationId?: string;
  status: "pending" | "delivered" | "dead";
  attempts: number;
  createdAt: string;
  /** The sanitized failure of the last attempt: never the URL, never the receiver's answer. */
  lastError?: string;
  lastHttpStatus?: number;
}

export interface WebhookEndpointRow {
  id: string;
  /** Shown to the operator who registered it; it can carry a secret in its path, so it is not repeated in logs or toasts. */
  url: string;
  description?: string;
  events: string[];
  /** `"*"` = every organization. */
  organizations: "*" | string[];
  status: "enabled" | "disabled";
  disabledReason?: string;
  consecutiveFailures: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  createdAt: string;
  version: number;
  pending: number;
  dead: number;
  recent: WebhookDeliveryRow[];
}

export interface WebhooksPage {
  /** False when the webhook tables do not exist yet (`uniora migrate` has not run since the upgrade). */
  available: boolean;
  endpoints: WebhookEndpointRow[];
  nextCursor: string | null;
}

export interface OrgKeyRow {
  id: string;
  name: string;
  scopes: string[];
  hint: string;
  state: "active" | "expired" | "revoked";
  createdAt: string;
  createdBy: { provider: string; subject: string };
  expiresAt?: string;
  revokedAt?: string;
  lastUsedAt?: string;
}

export interface OrgEndpointRow {
  id: string;
  /** Only the host: the full URL can carry a secret in its path and Studio shows it to nobody. */
  host: string;
  description?: string;
  events: string[];
  status: "enabled" | "disabled";
  disabledReason?: string;
  consecutiveFailures: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  createdAt: string;
  pending: number;
  dead: number;
}

export interface OrgIntegrationsPage {
  /** False when the integration tables do not exist yet (`uniora migrate` has not run since the upgrade). */
  available: boolean;
  keys: OrgKeyRow[];
  keysNextCursor: string | null;
  activeKeys: number;
  endpoints: OrgEndpointRow[];
  endpointsNextCursor: string | null;
  endpointsTotal: number;
}

export interface IntegrationCatalogPage {
  available: boolean;
  scopes: { key: string; description: string; group?: string; sensitive: boolean; implies: string[]; requiresPermission?: string; retired: boolean }[];
  scopesNextCursor: string | null;
  events: { type: string; description: string; group?: string; retired: boolean }[];
  eventsNextCursor: string | null;
}
