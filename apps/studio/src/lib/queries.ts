import "server-only";
import type { AuditLogEntry, Organization, Policy } from "@uniora/core";
import { createApiCredentialService } from "@uniora/core";
import { databaseSchemaExists, getApiCredentialStorage, getPlatformStorage, getIntegrationStorage, getStorage, getWebhookStorage } from "@/lib/db";
import { countLimit } from "@/lib/limits";
import { requireSession } from "@/lib/session";
import { cachedTotal } from "@/lib/totals-cache";
import type {
  OrgEndpointRow,
  ActivityItem,
  ApiClientsPage,
  IntegrationCatalogPage,
  OrgIntegrationsPage,
  WebhookEndpointRow,
  WebhooksPage,
  FeatureView,
  InvitationRow,
  MemberHeader,
  MemberPermissionRow,
  MemberRow,
  ProfileView,
  OrgFeatureToggle,
  OrgHeader,
  OrgSummary,
  OverviewData,
  PlatformMemberRow,
  PolicyRevisionRow,
  PolicyRow,
  PlatformRoleRow,
  PermissionView,
  RolePermissionRow,
  RoleRef,
  RoleRow,
  TeamMemberRow,
  TeamRow,
} from "@/lib/types";

/** Data Access Layer: every read verifies the Studio session itself. */

// Once the schema exists it stays for the life of this process — only a
// positive answer is cached, so a missing schema is re-checked on every
// request (and the "run uniora migrate" guidance disappears as soon as it's
// applied). Saves one query per navigation across the whole app.
let schemaKnownReady = false;

export async function isSchemaReady(): Promise<boolean> {
  await requireSession();
  if (schemaKnownReady) return true;
  schemaKnownReady = await databaseSchemaExists();
  return schemaKnownReady;
}

/** Whole-table totals are cached for a few seconds (see `cachedTotal`): a count of millions of rows is never on the request path twice. */
const TOTALS_TTL_MS = 120_000;
const totalOrganizations = (): Promise<number> =>
  cachedTotal("organizations", TOTALS_TTL_MS, () => getStorage().organizations.count(), {
    fallback: () => getStorage().organizations.count({ limit: countLimit() }),
  });
const totalMembers = (): Promise<number> =>
  cachedTotal("memberships", TOTALS_TTL_MS, () => getStorage().memberships.count(), {
    fallback: () => getStorage().memberships.count({ limit: countLimit() }),
  });

function toActivity(entry: AuditLogEntry, organizationName: string | undefined): ActivityItem {
  return {
    id: entry.id,
    organizationId: entry.organizationId,
    organizationName,
    action: entry.action,
    actor: { provider: entry.actor.provider, subject: entry.actor.subject },
    target: entry.target ? { type: entry.target.type, id: entry.target.id } : undefined,
    metadata: entry.metadata ? { ...entry.metadata } : undefined,
    createdAt: entry.createdAt.toISOString(),
  };
}

/**
 * Turns audit entries into view items, resolving each distinct organization
 * name with ONE batched `findByIds` (never a lookup per entry). A GLOBAL
 * entry (`entry.organizationId === undefined`, e.g. `identity_link.created`
 * — docs/security-pentest-2026-09-24.md Hallazgo 5) never appears inside one
 * organization's own activity log (`listByOrganization` never returns it),
 * only in the cross-organization `/activity` view — there it renders with no
 * organization name/link.
 */
async function toActivityItems(entries: AuditLogEntry[]): Promise<ActivityItem[]> {
  const organizationIds = [...new Set(entries.flatMap((entry) => (entry.organizationId ? [entry.organizationId] : [])))];
  const organizations = await getStorage().organizations.findByIds(organizationIds);
  const nameById = new Map(organizations.map((organization) => [organization.id, organization.name]));
  return entries.map((entry) => toActivity(entry, entry.organizationId ? nameById.get(entry.organizationId) : undefined));
}

/**
 * Summarizes a batch of organizations (members / roles / enabled features)
 * with THREE grouped queries in total — one per counter, each covering every
 * organization in the batch — never three queries per organization.
 */
async function summarizeMany(organizations: Organization[]): Promise<OrgSummary[]> {
  const storage = getStorage();
  const ids = organizations.map((organization) => organization.id);
  const [members, roles, enabledFeatures] = await Promise.all([
    storage.memberships.countByOrganization(ids, { limit: countLimit() }),
    storage.roles.countByOrganization(ids, { limit: countLimit() }),
    storage.features.countEnabledByOrganization(ids),
  ]);
  return organizations.map((organization) => ({
    id: organization.id,
    slug: organization.slug,
    name: organization.name,
    createdAt: organization.createdAt.toISOString(),
    status: organization.status,
    memberCount: members[organization.id] ?? 0,
    roleCount: roles[organization.id] ?? 0,
    enabledFeatureCount: enabledFeatures[organization.id] ?? 0,
  }));
}

export interface OrganizationsPage {
  items: OrgSummary[];
  nextCursor: string | null;
  /** Total organizations matching the current search query (or all, if none). */
  total: number;
}

const ORGANIZATIONS_PAGE_SIZE = 24;

function encodeOrganizationCursor(organization: { createdAt: Date; id: string }): string {
  return `${organization.createdAt.toISOString()}_${organization.id}`;
}

function decodeOrganizationCursor(cursor: string): { createdAt: Date; id: string } | undefined {
  const separator = cursor.indexOf("_");
  if (separator === -1) return undefined;
  const createdAt = new Date(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) return undefined;
  return { createdAt, id };
}

/**
 * Paginated, optionally search-filtered listing for the `/organizations`
 * page — never loads every organization at once. Pages with a keyset
 * cursor (`OrganizationRepository.search`), never `offset`, for the same
 * reason as `getActivityPage`: organizations keep being created underneath
 * any given page. Each returned organization is still summarized
 * (members/roles/features counts), but only for this page's rows, not the
 * whole table.
 */
export async function getOrganizationsPage(options?: { query?: string; cursor?: string; status?: OrgSummary["status"] }): Promise<OrganizationsPage> {
  await requireSession();
  const storage = getStorage();
  const query = options?.query?.trim() || undefined;
  const after = options?.cursor ? decodeOrganizationCursor(options.cursor) : undefined;
  const status = options?.status;

  const [rows, total] = await Promise.all([
    storage.organizations.search({ limit: ORGANIZATIONS_PAGE_SIZE + 1, after, query, status }),
    storage.organizations.count({ query, status, limit: countLimit(Boolean(query || status)) }),
  ]);
  const hasMore = rows.length > ORGANIZATIONS_PAGE_SIZE;
  const page = hasMore ? rows.slice(0, ORGANIZATIONS_PAGE_SIZE) : rows;

  return {
    items: await summarizeMany(page),
    nextCursor: hasMore ? encodeOrganizationCursor(page[page.length - 1]!) : null,
    total,
  };
}

/**
 * Lightweight organization list for the app shell's sidebar (badge count +
 * "Jump to organization" shortcuts) — runs on every navigation, so unlike
 * the Overview/`/organizations` summaries it must never load the whole table.
 */
export async function getSidebarOrganizations(): Promise<{ items: { id: string; name: string }[]; total: number }> {
  await requireSession();
  const storage = getStorage();
  const [rows, total] = await Promise.all([storage.organizations.search({ limit: 12 }), totalOrganizations()]);
  return { items: rows.map(({ id, name }) => ({ id, name })), total };
}

/**
 * Overview data — every figure is an aggregate or a bounded page, so cost
 * does not grow with the number of organizations: totals come from `count()`
 * queries, the organization list is only the first `organizationLimit`
 * (summarized in batch), and recent activity is the newest entries overall.
 */
export async function getOverview(organizationLimit: number): Promise<OverviewData> {
  await requireSession();
  const storage = getStorage();
  const [organizationRows, organizationCount, memberCount, roleCount, permissionCount, featureCount, recentEntries] =
    await Promise.all([
      storage.organizations.search({ limit: organizationLimit }),
      totalOrganizations(),
      totalMembers(),
      cachedTotal("roles", TOTALS_TTL_MS, () => storage.roles.count()),
      cachedTotal("permissions", TOTALS_TTL_MS, () => storage.permissions.count()),
      cachedTotal("features", TOTALS_TTL_MS, () => storage.features.count()),
      storage.auditLogs.listRecent({ limit: 8 }),
    ]);

  const [organizations, recentActivity] = await Promise.all([summarizeMany(organizationRows), toActivityItems(recentEntries)]);

  return { organizations, organizationCount, permissionCount, featureCount, memberCount, roleCount, recentActivity };
}

// ---------------------------------------------------------------------------
// Organization detail. Every tab is loaded on its own, one bounded page at a
// time, and written as if the organization held thousands of members, roles,
// permissions, features and audit entries: nothing here ever loads "all of"
// anything, and lists are keyset-paged (never offset) with counts from
// count() queries.
// ---------------------------------------------------------------------------

const MEMBERS_PAGE_SIZE = 25;
const ROLES_PAGE_SIZE = 20;
const INVITATIONS_PAGE_SIZE = 20;
const ROLE_PERMISSIONS_PAGE_SIZE = 30;
const ORG_FEATURES_PAGE_SIZE = 25;
const ORG_ACTIVITY_PAGE_SIZE = 25;
const MAX_QUERY_LENGTH = 100;
const MAX_CURSOR_LENGTH = 256;

const cleanQuery = (query?: string): string | undefined => query?.trim().slice(0, MAX_QUERY_LENGTH) || undefined;
const cleanCursor = (cursor?: string): string | undefined =>
  cursor && cursor.length <= MAX_CURSOR_LENGTH ? cursor : undefined;

/** Splits one over-fetched row off a page: `limit + 1` rows are requested only to learn whether another page exists. */
function splitPage<T>(rows: T[], limit: number): { page: T[]; hasMore: boolean } {
  const hasMore = rows.length > limit;
  return { page: hasMore ? rows.slice(0, limit) : rows, hasMore };
}

export async function getOrgHeader(id: string): Promise<OrgHeader | null> {
  await requireSession();
  const storage = getStorage();
  const organization = await storage.organizations.findById(id);
  if (!organization) return null;

  const [memberCount, roleCount, featuresEnabled, featuresTotal] = await Promise.all([
    storage.memberships.count({ organizationId: id, limit: countLimit() }),
    storage.roles.count({ organizationId: id }),
    storage.features.count({ enabledIn: id }),
    storage.features.count(),
  ]);
  return {
    organization: {
      id: organization.id,
      slug: organization.slug,
      name: organization.name,
      createdAt: organization.createdAt.toISOString(),
      status: organization.status,
      statusReason: organization.statusChange?.reason,
    },
    memberCount,
    roleCount,
    featuresEnabled,
    featuresTotal,
  };
}

/** Roles shown inline per member; the rest live behind a "+N more" popover loaded on demand. */
const ROLES_PREVIEW = 3;

const toMemberRow = (listing: {
  id: string;
  identity: { provider: string; subject: string };
  roleCount: number;
  roles: { id: string; name: string; isOwnerRole: boolean }[];
  status: MemberRow["status"];
  createdAt: Date;
  lastActiveAt?: Date;
}): MemberRow => ({
  id: listing.id,
  status: listing.status,
  createdAt: listing.createdAt.toISOString(),
  lastActiveAt: listing.lastActiveAt?.toISOString(),
  identity: { provider: listing.identity.provider, subject: listing.identity.subject },
  roleCount: listing.roleCount,
  roles: listing.roles.map((role) => ({ id: role.id, name: role.name, isOwnerRole: role.isOwnerRole })),
});

/**
 * The people whose stored name or e-mail contains `query`, so the members search finds "Carla" and not only the provider's id.
 * Best effort like `withProfiles`: no migration yet or a failing read means the search is by id only, as before.
 */
async function profileMatches(storage: ReturnType<typeof getStorage>, query: string | undefined) {
  if (!query) return undefined;
  try {
    const found = await storage.profiles.search({ query });
    return found.length > 0 ? found.map((entry) => entry.identity) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The stored profile of each listed person, in ONE query for the page. Best effort: a database that has not run the profiles
 * migration yet, or a failing read, leaves the rows as they were (identity only) instead of breaking the members screen.
 */
async function withProfiles<T extends { identity: { provider: string; subject: string } }>(
  storage: ReturnType<typeof getStorage>,
  rows: T[],
): Promise<Array<T & { profile?: ProfileView }>> {
  if (rows.length === 0) return rows;
  try {
    const stored = await storage.profiles.findMany(rows.map((row) => row.identity));
    const byIdentity = new Map(stored.map((entry) => [JSON.stringify([entry.identity.provider, entry.identity.subject]), entry]));
    return rows.map((row) => {
      const entry = byIdentity.get(JSON.stringify([row.identity.provider, row.identity.subject]));
      if (!entry) return row;
      const profile: ProfileView = {
        ...(entry.displayName !== undefined ? { displayName: entry.displayName } : {}),
        ...(entry.email !== undefined ? { email: entry.email } : {}),
        ...(entry.avatarUrl !== undefined ? { avatarUrl: entry.avatarUrl } : {}),
      };
      return { ...row, profile };
    });
  } catch {
    return rows;
  }
}

export interface OrgMembersPage {
  items: MemberRow[];
  nextCursor: string | null;
  total: number;
  /** Members holding the Owner role — lets the UI flag the last owner without loading every member. */
  ownerRoleId?: string;
  ownerCount: number;
}

export async function getOrgMembersPage(
  organizationId: string,
  options?: { query?: string; cursor?: string; status?: MemberRow["status"] },
): Promise<OrgMembersPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const status = options?.status;
  const orIdentities = await profileMatches(storage, query);
  const [rows, total] = await Promise.all([
    storage.memberships.searchListing({
      organizationId,
      limit: MEMBERS_PAGE_SIZE + 1,
      after: cleanCursor(options?.cursor),
      query,
      ...(orIdentities ? { orIdentities } : {}),
      status,
      rolesPerMember: ROLES_PREVIEW,
    }),
    storage.memberships.count({ organizationId, query, ...(orIdentities ? { orIdentities } : {}), status, limit: countLimit(Boolean(query || status)) }),
  ]);
  const { page, hasMore } = splitPage(rows, MEMBERS_PAGE_SIZE);
  // The Owner role always sorts first in a member's preview, so it is visible whenever they hold it.
  const ownerRoleId = page.flatMap((member) => member.roles).find((role) => role.isOwnerRole)?.id;
  const ownerCount = ownerRoleId ? ((await storage.memberships.countByRole([ownerRoleId]))[ownerRoleId] ?? 0) : 0;

  return {
    items: await withProfiles(storage, page.map(toMemberRow)),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
    total,
    ownerRoleId,
    ownerCount,
  };
}

export interface MembersPage {
  items: MemberRow[];
  nextCursor: string | null;
  total: number;
}

/** Members across EVERY organization (the global `/members` page): one bounded, keyset-paged, searchable page. */
export async function getMembersPage(options?: { query?: string; cursor?: string; status?: MemberRow["status"] }): Promise<MembersPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const status = options?.status;
  const orIdentities = await profileMatches(storage, query);
  const [rows, total] = await Promise.all([
    storage.memberships.searchListing({
      limit: MEMBERS_PAGE_SIZE + 1,
      after: cleanCursor(options?.cursor),
      query,
      ...(orIdentities ? { orIdentities } : {}),
      status,
      rolesPerMember: ROLES_PREVIEW,
    }),
    query || status ? storage.memberships.count({ query, ...(orIdentities ? { orIdentities } : {}), status, limit: countLimit(true) }) : totalMembers(),
  ]);
  const { page, hasMore } = splitPage(rows, MEMBERS_PAGE_SIZE);
  const organizations = await storage.organizations.findByIds([...new Set(page.map((membership) => membership.organizationId))]);
  const organizationById = new Map(organizations.map((organization) => [organization.id, { id: organization.id, name: organization.name }]));
  const items = await withProfiles(
    storage,
    page.map((membership) => ({
      ...toMemberRow(membership),
      organization: organizationById.get(membership.organizationId),
    })),
  );

  return { items, nextCursor: hasMore ? page[page.length - 1]!.id : null, total };
}

export interface OrgRolesPage {
  items: RoleRow[];
  nextCursor: string | null;
  total: number;
}

export async function getOrgRolesPage(
  organizationId: string,
  options?: { query?: string; cursor?: string },
): Promise<OrgRolesPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const [rows, total] = await Promise.all([
    storage.roles.search({ organizationId, limit: ROLES_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query }),
    storage.roles.count({ organizationId, query }),
  ]);
  const { page, hasMore } = splitPage(rows, ROLES_PAGE_SIZE);
  const ids = page.map((role) => role.id);
  const [permissionCounts, memberCounts] = await Promise.all([
    storage.roles.countPermissions(ids),
    storage.memberships.countByRole(ids),
  ]);

  return {
    items: page.map((role) => ({
      id: role.id,
      key: role.key,
      name: role.name,
      isOwnerRole: role.isOwnerRole,
      permissionCount: permissionCounts[role.id] ?? 0,
      memberCount: memberCounts[role.id] ?? 0,
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export interface RolePermissionsPage {
  role: RoleRow;
  items: RolePermissionRow[];
  nextCursor: string | null;
  /** Permissions matching the current filters (search / "granted only"). */
  total: number;
}

/**
 * One role's permissions: a bounded page of the permission catalog, each row
 * annotated with whether THIS role has it (`grantedPermissionKeys` for the
 * page's keys only). This replaces the old roles × permissions grid, which
 * cannot exist at scale — it is that grid's column for a single role, paged.
 */
export async function getRolePermissionsPage(
  organizationId: string,
  roleId: string,
  options?: { query?: string; cursor?: string; grantedOnly?: boolean },
): Promise<RolePermissionsPage | null> {
  await requireSession();
  const storage = getStorage();
  const [summary] = await storage.roles.findSummariesByIds([roleId]);
  // A role id from another organization is treated as "not found" — never shown or editable here.
  if (!summary || summary.organizationId !== organizationId) return null;

  const [permissionCounts, memberCounts] = await Promise.all([
    storage.roles.countPermissions([roleId]),
    storage.memberships.countByRole([roleId]),
  ]);
  const role: RoleRow = {
    id: summary.id,
    key: summary.key,
    name: summary.name,
    isOwnerRole: summary.isOwnerRole,
    permissionCount: permissionCounts[roleId] ?? 0,
    memberCount: memberCounts[roleId] ?? 0,
  };
  // The Owner role has full access by design (a flag, not a list): nothing to page or edit.
  if (summary.isOwnerRole) return { role, items: [], nextCursor: null, total: 0 };

  const query = cleanQuery(options?.query);
  const grantedToRole = options?.grantedOnly ? roleId : undefined;
  const [rows, total] = await Promise.all([
    storage.permissions.search({ limit: ROLE_PERMISSIONS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query, grantedToRole }),
    storage.permissions.count({ query, grantedToRole }),
  ]);
  const { page, hasMore } = splitPage(rows, ROLE_PERMISSIONS_PAGE_SIZE);
  const granted = new Set(await storage.roles.grantedPermissionKeys(roleId, page.map((permission) => permission.key)));

  return {
    role,
    items: page.map((permission) => ({
      key: permission.key,
      name: permission.name,
      description: permission.description,
      granted: granted.has(permission.key),
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export interface OrgFeaturesPage {
  items: OrgFeatureToggle[];
  nextCursor: string | null;
  total: number;
}

export async function getOrgFeaturesPage(
  organizationId: string,
  options?: { query?: string; cursor?: string; enabledOnly?: boolean },
): Promise<OrgFeaturesPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const enabledIn = options?.enabledOnly ? organizationId : undefined;
  const [rows, total] = await Promise.all([
    storage.features.search({ limit: ORG_FEATURES_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query, enabledIn }),
    storage.features.count({ query, enabledIn }),
  ]);
  const { page, hasMore } = splitPage(rows, ORG_FEATURES_PAGE_SIZE);
  const enabled = new Set(await storage.features.enabledKeys(organizationId, page.map((definition) => definition.key)));

  return {
    items: page.map((definition) => ({
      key: definition.key,
      name: definition.name,
      description: definition.description,
      enabled: enabled.has(definition.key),
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

// ---------------------------------------------------------------------------
// Member detail (`/members/[id]`): one membership = one identity in ONE
// organization. Same rule as the organization detail: bounded, keyset-paged,
// searchable pages — a member may hold hundreds of roles / thousands of
// effective permissions.
// ---------------------------------------------------------------------------

const MEMBER_ROLES_PAGE_SIZE = 20;
const MEMBER_PERMISSIONS_PAGE_SIZE = 30;
const MEMBER_FEATURES_PAGE_SIZE = 25;
const OTHER_ORGANIZATIONS_PREVIEW = 5;
const PERMISSION_VIA_PREVIEW = 3;

export async function getMemberHeader(membershipId: string): Promise<MemberHeader | null> {
  await requireSession();
  const storage = getStorage();
  const member = await storage.memberships.findById(membershipId);
  if (!member) return null;

  const organizationId = member.organizationId;
  const [organization, roleCount, ownerRoles, featureCount, others, othersTotal] = await Promise.all([
    storage.organizations.findById(organizationId),
    storage.roles.count({ organizationId, heldBy: membershipId }),
    storage.roles.count({ organizationId, heldBy: membershipId, isOwnerRole: true }),
    storage.features.count({ enabledIn: organizationId }),
    storage.memberships.search({ identity: member.identity, limit: OTHER_ORGANIZATIONS_PREVIEW + 1 }),
    storage.memberships.count({ identity: member.identity, limit: countLimit() }),
  ]);
  if (!organization) return null;

  const isOwner = ownerRoles > 0;
  const permissionCount = isOwner
    ? await storage.permissions.count()
    : await storage.permissions.count({ grantedToMember: membershipId });

  const otherMemberships = others.filter((other) => other.id !== membershipId).slice(0, OTHER_ORGANIZATIONS_PREVIEW);
  const otherOrganizations = await storage.organizations.findByIds([...new Set(otherMemberships.map((other) => other.organizationId))]);
  const nameById = new Map(otherOrganizations.map((org) => [org.id, org.name]));

  const [withProfile] = await withProfiles(storage, [{ identity: { provider: member.identity.provider, subject: member.identity.subject } }]);

  return {
    id: member.id,
    identity: { provider: member.identity.provider, subject: member.identity.subject },
    ...(withProfile?.profile ? { profile: withProfile.profile } : {}),
    organization: { id: organization.id, name: organization.name },
    isOwner,
    roleCount,
    permissionCount,
    featureCount,
    otherOrganizations: otherMemberships.flatMap((other) => {
      const name = nameById.get(other.organizationId);
      return name === undefined ? [] : [{ membershipId: other.id, organization: { id: other.organizationId, name } }];
    }),
    otherOrganizationsTotal: Math.max(0, othersTotal - 1),
  };
}

export async function getMemberRolesPage(
  organizationId: string,
  membershipId: string,
  options?: { query?: string; cursor?: string },
): Promise<OrgRolesPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const [rows, total] = await Promise.all([
    storage.roles.search({ organizationId, heldBy: membershipId, limit: MEMBER_ROLES_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query }),
    storage.roles.count({ organizationId, heldBy: membershipId, query }),
  ]);
  const { page, hasMore } = splitPage(rows, MEMBER_ROLES_PAGE_SIZE);
  const ids = page.map((role) => role.id);
  const [permissionCounts, memberCounts] = await Promise.all([
    storage.roles.countPermissions(ids),
    storage.memberships.countByRole(ids),
  ]);
  return {
    items: page.map((role) => ({
      id: role.id,
      key: role.key,
      name: role.name,
      isOwnerRole: role.isOwnerRole,
      permissionCount: permissionCounts[role.id] ?? 0,
      memberCount: memberCounts[role.id] ?? 0,
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export interface MemberPermissionsPage {
  items: MemberPermissionRow[];
  nextCursor: string | null;
  total: number;
}

/** The member's effective permissions (union over ALL held roles), each with the roles that grant it. */
export async function getMemberPermissionsPage(
  membershipId: string,
  options?: { query?: string; cursor?: string },
): Promise<MemberPermissionsPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const [rows, total] = await Promise.all([
    storage.permissions.search({ limit: MEMBER_PERMISSIONS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query, grantedToMember: membershipId }),
    storage.permissions.count({ query, grantedToMember: membershipId }),
  ]);
  const { page, hasMore } = splitPage(rows, MEMBER_PERMISSIONS_PAGE_SIZE);
  const granting = await storage.roles.grantingRoles(
    membershipId,
    page.map((permission) => permission.key),
    PERMISSION_VIA_PREVIEW,
  );
  return {
    items: page.map((permission) => ({
      key: permission.key,
      name: permission.name,
      description: permission.description,
      via: {
        total: granting[permission.key]?.total ?? 0,
        roles: (granting[permission.key]?.roles ?? []).map((role) => ({ id: role.id, name: role.name, isOwnerRole: role.isOwnerRole })),
      },
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export async function getMemberFeaturesPage(
  organizationId: string,
  options?: { query?: string; cursor?: string },
): Promise<OrgFeaturesPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const [rows, total] = await Promise.all([
    storage.features.search({ limit: MEMBER_FEATURES_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query, enabledIn: organizationId }),
    storage.features.count({ query, enabledIn: organizationId }),
  ]);
  const { page, hasMore } = splitPage(rows, MEMBER_FEATURES_PAGE_SIZE);
  return {
    items: page.map((definition) => ({ key: definition.key, name: definition.name, description: definition.description, enabled: true })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export async function getOrgActivityPage(organizationId: string, organizationName: string, cursor?: string): Promise<ActivityPage> {
  await requireSession();
  const before = cleanCursor(cursor) ? decodeCursor(cursor as string) : undefined;
  const entries = await getStorage().auditLogs.listByOrganization(organizationId, { limit: ORG_ACTIVITY_PAGE_SIZE + 1, before });
  const { page, hasMore } = splitPage(entries, ORG_ACTIVITY_PAGE_SIZE);
  return {
    items: page.map((entry) => toActivity(entry, organizationName)),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1] as AuditLogEntry) : null,
  };
}

/** Role picker lookup (typeahead): a handful of roles of ONE organization matching `query`, optionally only those a member does NOT hold yet. */
export async function searchOrgRoles(organizationId: string, query?: string, notHeldBy?: string): Promise<RoleRef[]> {
  await requireSession();
  const roles = await getStorage().roles.search({ organizationId, limit: 10, query: cleanQuery(query), notHeldBy });
  return roles.map((role) => ({ id: role.id, name: role.name, isOwnerRole: role.isOwnerRole }));
}

const MEMBER_ROLES_POPOVER_SIZE = 20;

/**
 * "All roles of this member" (the "+N more" popover): a bounded, searchable
 * page of the roles ONE membership holds, plus how many match. The membership
 * must belong to `organizationId` — a mismatched pair returns nothing.
 */
export async function lookupMemberRoles(
  organizationId: string,
  membershipId: string,
  query?: string,
): Promise<{ roles: RoleRef[]; total: number }> {
  await requireSession();
  const storage = getStorage();
  const member = await storage.memberships.findById(membershipId);
  if (!member || member.organizationId !== organizationId) return { roles: [], total: 0 };
  const cleaned = cleanQuery(query);
  const [roles, total] = await Promise.all([
    storage.roles.search({ organizationId, heldBy: membershipId, limit: MEMBER_ROLES_POPOVER_SIZE, query: cleaned }),
    storage.roles.count({ organizationId, heldBy: membershipId, query: cleaned }),
  ]);
  return { roles: roles.map((role) => ({ id: role.id, name: role.name, isOwnerRole: role.isOwnerRole })), total };
}

export interface ActivityPage {
  items: ActivityItem[];
  /** Opaque keyset cursor for the next page, or `null` if this was the last one. */
  nextCursor: string | null;
}

const ACTIVITY_PAGE_SIZE = 50;

function encodeCursor(entry: AuditLogEntry): string {
  return `${entry.createdAt.toISOString()}_${entry.id}`;
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | undefined {
  const separator = cursor.indexOf("_");
  if (separator === -1) return undefined;
  const createdAt = new Date(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) return undefined;
  return { createdAt, id };
}

/**
 * The global activity feed (every organization, not just the 8-entry
 * preview on Overview or one organization's own tab) — paginated with a
 * keyset cursor (`AuditLogRepository.listRecent`), never `offset`, so pages
 * stay correct even as new entries keep being appended underneath it.
 */
export async function getActivityPage(cursor?: string): Promise<ActivityPage> {
  await requireSession();
  const storage = getStorage();
  const before = cursor ? decodeCursor(cursor) : undefined;

  // Ask for one extra row, only to know whether a next page exists —
  // never returned to the caller.
  const entries = await storage.auditLogs.listRecent({ limit: ACTIVITY_PAGE_SIZE + 1, before });
  const hasMore = entries.length > ACTIVITY_PAGE_SIZE;
  const page = hasMore ? entries.slice(0, ACTIVITY_PAGE_SIZE) : entries;

  return {
    items: await toActivityItems(page),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1] as AuditLogEntry) : null,
  };
}

export interface PermissionsPage {
  items: PermissionView[];
  /** `key` of the last item when more remain, else `null` (permission keys are the keyset cursor). */
  nextCursor: string | null;
  /** Total permissions matching the current search query (or all, if none). */
  total: number;
}

const PERMISSIONS_PAGE_SIZE = 50;

/**
 * Paginated, optionally search-filtered permission catalog for `/permissions`
 * — never loads the whole catalog. Keyset paging on `key` (the primary key,
 * so the cursor is exact). "Granted to N roles" is computed for this page's
 * keys only, with a single grouped query (`countRoleGrants`) instead of
 * walking every organization's roles.
 */
export async function getPermissionsPage(options?: { query?: string; cursor?: string }): Promise<PermissionsPage> {
  await requireSession();
  const storage = getStorage();
  const query = options?.query?.trim() || undefined;
  const after = options?.cursor && options.cursor.length <= MAX_CURSOR_LENGTH ? options.cursor : undefined;

  const [rows, total] = await Promise.all([
    storage.permissions.search({ limit: PERMISSIONS_PAGE_SIZE + 1, after, query }),
    storage.permissions.count({ query }),
  ]);
  const hasMore = rows.length > PERMISSIONS_PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PERMISSIONS_PAGE_SIZE) : rows;
  const grants = await storage.permissions.countRoleGrants(page.map((permission) => permission.key));

  return {
    items: page.map((permission) => ({
      key: permission.key,
      name: permission.name,
      description: permission.description,
      grantedRoleCount: grants[permission.key] ?? 0,
    })),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
  };
}

export interface FeaturesPage {
  items: FeatureView[];
  nextCursor: string | null;
  /** Total features matching the current search query (or all, if none). */
  total: number;
  /** Total organizations — the denominator of each feature's adoption. */
  totalOrganizations: number;
}

const FEATURES_PAGE_SIZE = 25;
const FEATURE_SAMPLE_SIZE = 3;

/**
 * Paginated, optionally search-filtered feature catalog for `/features` —
 * never loads the whole catalog nor walks every organization. Keyset paging
 * on `key`; per-feature adoption (how many organizations, plus a few of
 * them) comes from one grouped query for the page's keys
 * (`summarizeUsage`), and the sampled organization names from one batched
 * `findByIds` — three round-trips total regardless of catalog or tenant size.
 */
export async function getFeaturesPage(options?: { query?: string; cursor?: string }): Promise<FeaturesPage> {
  await requireSession();
  const storage = getStorage();
  const query = options?.query?.trim() || undefined;
  const after = options?.cursor && options.cursor.length <= MAX_CURSOR_LENGTH ? options.cursor : undefined;

  const [rows, total, organizationTotal] = await Promise.all([
    storage.features.search({ limit: FEATURES_PAGE_SIZE + 1, after, query }),
    storage.features.count({ query }),
    totalOrganizations(),
  ]);
  const hasMore = rows.length > FEATURES_PAGE_SIZE;
  const page = hasMore ? rows.slice(0, FEATURES_PAGE_SIZE) : rows;

  const usage = await storage.features.summarizeUsage(
    page.map((definition) => definition.key),
    FEATURE_SAMPLE_SIZE,
  );
  const sampleIds = [...new Set(Object.values(usage).flatMap((entry) => entry.sampleOrganizationIds))];
  const nameById = new Map((await storage.organizations.findByIds(sampleIds)).map((org) => [org.id, org.name]));

  return {
    items: page.map((definition) => {
      const entry = usage[definition.key];
      return {
        key: definition.key,
        name: definition.name,
        description: definition.description,
        defaultEnabled: definition.defaultEnabled,
        enabledCount: entry?.enabledCount ?? 0,
        sampleOrganizations: (entry?.sampleOrganizationIds ?? []).flatMap((id) => {
          const name = nameById.get(id);
          return name === undefined ? [] : [{ id, name }];
        }),
      };
    }),
    nextCursor: hasMore ? page[page.length - 1]!.key : null,
    total,
    totalOrganizations: organizationTotal,
  };
}

export interface OrgInvitationsPage {
  items: InvitationRow[];
  nextCursor: string | null;
}

/** An organization's invitations, newest first, one bounded keyset page. */
export async function getOrgInvitationsPage(organizationId: string, options?: { cursor?: string }): Promise<OrgInvitationsPage> {
  await requireSession();
  const storage = getStorage();
  const rows = await storage.invitations.search(organizationId, {
    limit: INVITATIONS_PAGE_SIZE + 1,
    after: cleanCursor(options?.cursor),
  });
  const { page, hasMore } = splitPage(rows, INVITATIONS_PAGE_SIZE);
  const roles = await storage.roles.findSummariesByIds([...new Set(page.flatMap((invitation) => invitation.roleIds))]);
  const roleById = new Map(roles.map((role) => [role.id, { id: role.id, name: role.name, isOwnerRole: role.isOwnerRole }]));
  const teamIds = [...new Set(page.flatMap((invitation) => invitation.teamIds))];
  const teamById = new Map(
    (await Promise.all(teamIds.map((id) => storage.teams.findById(organizationId, id)))).flatMap((team) => (team ? [[team.id, team.name] as const] : [])),
  );
  const now = Date.now();
  return {
    items: page.map((invitation) => ({
      id: invitation.id,
      teams: invitation.teamIds.flatMap((id) => (teamById.has(id) ? [{ id, name: teamById.get(id)! }] : [])),
      email: invitation.email,
      status: invitation.status === "pending" && invitation.expiresAt.getTime() <= now ? "expired" : invitation.status,
      roles: invitation.roleIds.flatMap((id) => roleById.get(id) ?? []),
      invitedBy: { provider: invitation.invitedBy.provider, subject: invitation.invitedBy.subject },
      createdAt: invitation.createdAt.toISOString(),
      expiresAt: invitation.expiresAt.toISOString(),
      delivery: { status: invitation.delivery.status, sends: invitation.delivery.sends, lastError: invitation.delivery.lastError },
    })),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
  };
}

const TEAMS_PAGE_SIZE = 20;
const TEAM_MEMBERS_PAGE_SIZE = 25;
const TEAM_CHILDREN_PREVIEW = 12;

export interface OrgTeamsPage {
  items: TeamRow[];
  nextCursor: string | null;
  total: number;
}

/** A bounded, searchable page of an organization's top-level teams (or every team matching a search) with member counts. */
export async function getOrgTeamsPage(organizationId: string, options?: { query?: string; cursor?: string }): Promise<OrgTeamsPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  // Without a search the list is the top of the tree (a team's sub-teams open from its detail); a search looks at every team.
  const topLevel = query ? {} : { parentId: null };
  const [rows, total] = await Promise.all([
    storage.teams.search({ organizationId, limit: TEAMS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor), query, ...topLevel }),
    storage.teams.count({ organizationId, query, ...topLevel }),
  ]);
  const { page, hasMore } = splitPage(rows, TEAMS_PAGE_SIZE);
  const parentIds = [...new Set(page.flatMap((team) => (team.parentId ? [team.parentId] : [])))];
  const [parents, memberCounts, childCounts] = await Promise.all([
    Promise.all(parentIds.map((id) => storage.teams.findById(organizationId, id))),
    Promise.all(page.map((team) => storage.teamMemberships.count({ organizationId, teamId: team.id, status: "active" }))),
    Promise.all(page.map((team) => storage.teams.count({ organizationId, parentId: team.id }))),
  ]);
  const parentName = new Map(parents.flatMap((team) => (team ? [[team.id, team.name] as const] : [])));
  return {
    items: page.map((team, index) => ({
      id: team.id,
      name: team.name,
      slug: team.slug,
      status: team.status,
      ...(team.externalId !== undefined ? { externalId: team.externalId } : {}),
      ...(team.parentId !== undefined ? { parent: { id: team.parentId, name: parentName.get(team.parentId) ?? team.parentId } } : {}),
      memberCount: memberCounts[index] ?? 0,
      childCount: childCounts[index] ?? 0,
    })),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
    total,
  };
}

export interface TeamDetailPage {
  team: TeamRow;
  /** Top-level team first, the team itself excluded. */
  ancestors: { id: string; name: string }[];
  /** The first direct sub-teams (a page-sized preview; `team.childCount` is the total). */
  children: { id: string; name: string; status: "active" | "archived" }[];
  members: TeamMemberRow[];
  membersTotal: number;
  membersNextCursor: string | null;
}

export async function getTeamDetail(organizationId: string, teamId: string, options?: { cursor?: string }): Promise<TeamDetailPage | null> {
  await requireSession();
  const storage = getStorage();
  const team = await storage.teams.findById(organizationId, teamId);
  if (!team) return null;
  const [ancestors, rows, membersTotal, activeMembers, children, childRows] = await Promise.all([
    storage.teams.ancestors(organizationId, teamId),
    storage.teamMemberships.search({ organizationId, teamId, limit: TEAM_MEMBERS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor) }),
    storage.teamMemberships.count({ organizationId, teamId }),
    storage.teamMemberships.count({ organizationId, teamId, status: "active" }),
    storage.teams.count({ organizationId, parentId: teamId }),
    storage.teams.search({ organizationId, parentId: teamId, limit: TEAM_CHILDREN_PREVIEW }),
  ]);
  const { page, hasMore } = splitPage(rows, TEAM_MEMBERS_PAGE_SIZE);
  const memberships = await Promise.all(page.map((row) => storage.memberships.findById(row.membershipId)));
  const roleIds = [...new Set(page.flatMap((row) => row.roleIds))];
  const roleSummaries = roleIds.length > 0 ? await storage.roles.findSummariesByIds(roleIds) : [];
  const roleById = new Map(roleSummaries.map((role) => [role.id, role]));
  const members: TeamMemberRow[] = page.flatMap((row, index) => {
    const membership = memberships[index];
    if (!membership) return [];
    return [
      {
        id: row.id,
        membershipId: row.membershipId,
        identity: { provider: membership.identity.provider, subject: membership.identity.subject },
        status: row.status,
        responsibility: row.responsibility,
        roles: row.roleIds.flatMap((id) => {
          const role = roleById.get(id);
          return role ? [{ id: role.id, name: role.name, isOwnerRole: role.isOwnerRole }] : [];
        }),
      },
    ];
  });
  return {
    team: {
      id: team.id,
      name: team.name,
      slug: team.slug,
      status: team.status,
      ...(team.externalId !== undefined ? { externalId: team.externalId } : {}),
      ...(ancestors.length > 0 ? { parent: { id: ancestors[ancestors.length - 1]!.id, name: ancestors[ancestors.length - 1]!.name } } : {}),
      memberCount: activeMembers,
      childCount: children,
    },
    ancestors: ancestors.map((ancestor) => ({ id: ancestor.id, name: ancestor.name })),
    children: childRows.map((child) => ({ id: child.id, name: child.name, status: child.status })),
    members,
    membersTotal,
    membersNextCursor: hasMore ? page[page.length - 1]!.id : null,
  };
}

// ---------------------------------------------------------------------------
// Policies (read only). A policy is authored through the policy service of the host application (Studio is an operator
// tool without that application's roles); here an operator can see what is enforced in an organization and why.
// ---------------------------------------------------------------------------

const POLICIES_PAGE_SIZE = 20;
const POLICY_REVISIONS_PAGE_SIZE = 10;

const toPolicyRow = (policy: Policy): PolicyRow => ({
  id: policy.id,
  key: policy.key,
  name: policy.name,
  kind: policy.kind,
  effect: policy.effect,
  status: policy.status,
  revision: policy.revision,
  updatedAt: policy.updatedAt.toISOString(),
});

export interface OrgPoliciesPage {
  items: PolicyRow[];
  nextCursor: string | null;
  /** An organization has at most 1000 policies, so this is exact. */
  total: number;
}

export async function getOrgPoliciesPage(
  organizationId: string,
  options?: { query?: string; cursor?: string; status?: PolicyRow["status"] },
): Promise<OrgPoliciesPage> {
  await requireSession();
  const storage = getStorage();
  const query = cleanQuery(options?.query);
  const filter = { organizationId, query, ...(options?.status ? { status: options.status } : {}) };
  const [rows, total] = await Promise.all([
    storage.policies.search({ ...filter, limit: POLICIES_PAGE_SIZE + 1, after: cleanCursor(options?.cursor) }),
    storage.policies.count(filter),
  ]);
  const { page, hasMore } = splitPage(rows, POLICIES_PAGE_SIZE);
  return { items: page.map(toPolicyRow), nextCursor: hasMore ? page[page.length - 1]!.id : null, total };
}

export interface PolicyDetailPage {
  policy: PolicyRow & {
    description?: string;
    version: number;
    hash: string;
    createdAt: string;
    createdBy: { provider: string; subject: string };
    activatedAt?: string;
    statusChange?: { at: string; by: { provider: string; subject: string }; reason?: string };
    definition: unknown;
  };
  revisions: PolicyRevisionRow[];
  revisionsNextBefore: number | null;
}

export async function getPolicyDetail(organizationId: string, policyId: string, options?: { before?: number }): Promise<PolicyDetailPage | null> {
  await requireSession();
  const storage = getStorage();
  const policy = await storage.policies.findById(organizationId, policyId);
  if (!policy) return null;
  const before = options?.before !== undefined && Number.isInteger(options.before) && options.before > 0 ? options.before : undefined;
  const rows = await storage.policies.revisions(organizationId, policyId, { limit: POLICY_REVISIONS_PAGE_SIZE + 1, ...(before !== undefined ? { before } : {}) });
  const { page, hasMore } = splitPage(rows, POLICY_REVISIONS_PAGE_SIZE);
  return {
    policy: {
      ...toPolicyRow(policy),
      ...(policy.description !== undefined ? { description: policy.description } : {}),
      version: policy.version,
      hash: policy.definitionHash,
      createdAt: policy.createdAt.toISOString(),
      createdBy: { provider: policy.createdBy.provider, subject: policy.createdBy.subject },
      ...(policy.activatedAt ? { activatedAt: policy.activatedAt.toISOString() } : {}),
      ...(policy.statusChange
        ? {
            statusChange: {
              at: policy.statusChange.at.toISOString(),
              by: { provider: policy.statusChange.by.provider, subject: policy.statusChange.by.subject },
              ...(policy.statusChange.reason ? { reason: policy.statusChange.reason } : {}),
            },
          }
        : {}),
      definition: policy.definition,
    },
    revisions: page.map((row) => ({
      revision: row.revision,
      createdAt: row.createdAt.toISOString(),
      createdBy: { provider: row.createdBy.provider, subject: row.createdBy.subject },
      ...(row.note ? { note: row.note } : {}),
      hash: row.definitionHash.slice(0, 12),
    })),
    revisionsNextBefore: hasMore ? page[page.length - 1]!.revision : null,
  };
}

// ---------------------------------------------------------------------------
// Platform scope (read only). Its tables are separate from the organizations'; Studio lists who administers the platform
// and with which roles, as bounded keyset pages. Changing any of it needs a platform actor, so Studio never writes here.
// ---------------------------------------------------------------------------

const PLATFORM_MEMBERS_PAGE_SIZE = 25;
const PLATFORM_ROLES_LIMIT = 50;

export interface PlatformPage {
  /** False when the platform tables do not exist yet (database not migrated far enough). */
  available: boolean;
  members: PlatformMemberRow[];
  membersNextCursor: string | null;
  membersTotal: number;
  roles: PlatformRoleRow[];
  rolesTruncated: boolean;
}

export async function getPlatformPage(options?: { cursor?: string; status?: PlatformMemberRow["status"] }): Promise<PlatformPage> {
  await requireSession();
  const platform = getPlatformStorage();
  const status = options?.status;
  try {
    const [rows, membersTotal, roleRows] = await Promise.all([
      platform.platformMembers.search({ status, limit: PLATFORM_MEMBERS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor) }),
      platform.platformMembers.count({ status }),
      platform.platformRoles.search({ limit: PLATFORM_ROLES_LIMIT + 1 }),
    ]);
    const { page, hasMore } = splitPage(rows, PLATFORM_MEMBERS_PAGE_SIZE);
    const roleIds = [...new Set(page.flatMap((member) => member.roleIds))];
    const memberRoles = roleIds.length > 0 ? await platform.platformRoles.findByIds(roleIds) : [];
    const roleById = new Map(memberRoles.map((role) => [role.id, role]));
    const { page: rolePage, hasMore: rolesTruncated } = splitPage(roleRows, PLATFORM_ROLES_LIMIT);
    return {
      available: true,
      members: page.map((member) => ({
        id: member.id,
        identity: { provider: member.identity.provider, subject: member.identity.subject },
        status: member.status,
        roles: member.roleIds.flatMap((id) => {
          const role = roleById.get(id);
          return role ? [{ id: role.id, name: role.name, isSystem: role.isSystem }] : [];
        }),
        createdAt: member.createdAt.toISOString(),
        statusReason: member.statusChange?.reason,
      })),
      membersNextCursor: hasMore ? page[page.length - 1]!.id : null,
      membersTotal,
      roles: rolePage.map((role) => ({
        id: role.id,
        key: role.key,
        name: role.name,
        description: role.description,
        isSystem: role.isSystem,
        permissions: role.permissions,
      })),
      rolesTruncated,
    };
  } catch (error) {
    // A database that predates the platform scope has no such tables: say so instead of failing the page. Anything else is a real error.
    if (!(error instanceof Error) || !/no such table|does not exist|no such schema/i.test(error.message)) throw error;
    return { available: false, members: [], membersNextCursor: null, membersTotal: 0, roles: [], rolesTruncated: false };
  }
}

const API_CLIENTS_PAGE_SIZE = 25;

export async function getApiClientsPage(options?: { cursor?: string }): Promise<ApiClientsPage> {
  await requireSession();
  try {
    const service = createApiCredentialService({ storage: getApiCredentialStorage() });
    const rows = await service.listClients({ limit: API_CLIENTS_PAGE_SIZE + 1, after: cleanCursor(options?.cursor) });
    const { page, hasMore } = splitPage(rows, API_CLIENTS_PAGE_SIZE);
    const now = Date.now();
    return {
      available: true,
      clients: page.map((client) => ({
        id: client.id,
        name: client.name,
        status: client.status,
        scopes: client.scopes,
        organizations: client.organizations,
        createdAt: client.createdAt.toISOString(),
        version: client.version,
        // Only what an operator needs to tell keys apart: never the digest, which the listing does not even load.
        keys: client.keys.map((key) => ({
          id: key.id,
          hint: key.hint,
          status: key.revokedAt ? "revoked" : key.expiresAt && key.expiresAt.getTime() <= now ? "expired" : "active",
          createdAt: key.createdAt.toISOString(),
          ...(key.expiresAt ? { expiresAt: key.expiresAt.toISOString() } : {}),
          ...(key.lastUsedAt ? { lastUsedAt: key.lastUsedAt.toISOString() } : {}),
        })),
      })),
      nextCursor: hasMore ? page[page.length - 1]!.id : null,
    };
  } catch (error) {
    // A database that predates the API server has no such tables: say so instead of failing the page. Anything else is a real error.
    if (!(error instanceof Error) || !/no such table|does not exist|no such schema/i.test(error.message)) throw error;
    return { available: false, clients: [], nextCursor: null };
  }
}

const WEBHOOKS_PAGE_SIZE = 25;

export async function getWebhooksPage(options?: { cursor?: string }): Promise<WebhooksPage> {
  await requireSession();
  try {
    const storage = getWebhookStorage();
    const rows = await storage.endpoints.search({ limit: WEBHOOKS_PAGE_SIZE + 1, ...(cleanCursor(options?.cursor) ? { after: cleanCursor(options?.cursor)! } : {}) });
    const { page, hasMore } = splitPage(rows, WEBHOOKS_PAGE_SIZE);
    const endpoints = await Promise.all(
      page.map(async (endpoint): Promise<WebhookEndpointRow> => {
        const [pending, dead, recent] = await Promise.all([
          storage.deliveries.count({ endpointId: endpoint.id, status: "pending" }),
          storage.deliveries.count({ endpointId: endpoint.id, status: "dead" }),
          storage.deliveries.search({ endpointId: endpoint.id, limit: 5 }),
        ]);
        return {
          id: endpoint.id,
          url: endpoint.url,
          ...(endpoint.description !== undefined ? { description: endpoint.description } : {}),
          events: [...endpoint.events],
          organizations: endpoint.organizations === "*" ? "*" : [...endpoint.organizations],
          status: endpoint.status,
          ...(endpoint.disabledReason !== undefined ? { disabledReason: endpoint.disabledReason } : {}),
          consecutiveFailures: endpoint.consecutiveFailures,
          ...(endpoint.lastSuccessAt ? { lastSuccessAt: endpoint.lastSuccessAt.toISOString() } : {}),
          ...(endpoint.lastFailureAt ? { lastFailureAt: endpoint.lastFailureAt.toISOString() } : {}),
          createdAt: endpoint.createdAt.toISOString(),
          version: endpoint.version,
          pending,
          dead,
          recent: recent.map((delivery) => ({
            id: delivery.id,
            eventType: delivery.eventType,
            ...(delivery.organizationId !== undefined ? { organizationId: delivery.organizationId } : {}),
            status: delivery.status,
            attempts: delivery.attempts,
            createdAt: delivery.createdAt.toISOString(),
            ...(delivery.lastError !== undefined ? { lastError: delivery.lastError } : {}),
            ...(delivery.lastHttpStatus !== undefined ? { lastHttpStatus: delivery.lastHttpStatus } : {}),
          })),
        };
      }),
    );
    return { available: true, endpoints, nextCursor: hasMore ? page[page.length - 1]!.id : null };
  } catch (error) {
    // A database that predates webhooks has no such tables: say so instead of failing the page. Anything else is a real error.
    if (!(error instanceof Error) || !/no such table|does not exist|no such schema/i.test(error.message)) throw error;
    return { available: false, endpoints: [], nextCursor: null };
  }
}

/** What `/deleted-organizations` shows: the tombstones (newest first, keyset paged) and, on the first page, the deletions still in progress. */
export interface DeletedOrganizationsPage {
  deleted: DeletedOrganizationRow[];
  inProgress: DeletionInProgressRow[];
  nextCursor: string | null;
}
export interface DeletedOrganizationRow {
  id: string;
  createdAt: string;
  deletedAt: string;
  deletedBy: string;
  reason: string;
  audit: "retain" | "erase";
  removed: number;
}
export interface DeletionInProgressRow {
  id: string;
  requestedAt: string;
  requestedBy: string;
  reason: string;
  audit: "retain" | "erase";
  removed: number;
}

const DELETED_PAGE_SIZE = 25;
const IN_PROGRESS_LIMIT = 50;
const sumRemoved = (counts: Record<string, number>) => Object.values(counts).reduce((sum, value) => sum + value, 0);

export async function getDeletedOrganizationsPage(options?: { cursor?: string }): Promise<DeletedOrganizationsPage> {
  await requireSession();
  const { organizationDeletions } = getStorage();
  const after = options?.cursor ? decodeCursor(options.cursor) : undefined;
  const [rows, progress] = await Promise.all([
    organizationDeletions.searchDeleted({ limit: DELETED_PAGE_SIZE + 1, ...(after ? { after: { at: after.createdAt, id: after.id } } : {}) }),
    after ? Promise.resolve([]) : organizationDeletions.searchInProgress({ limit: IN_PROGRESS_LIMIT }),
  ]);
  const hasMore = rows.length > DELETED_PAGE_SIZE;
  const page = hasMore ? rows.slice(0, DELETED_PAGE_SIZE) : rows;
  const last = page[page.length - 1];
  return {
    deleted: page.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      deletedAt: row.deletedAt.toISOString(),
      deletedBy: `${row.deletedBy.provider}:${row.deletedBy.subject}`,
      reason: row.reason,
      audit: row.audit,
      removed: sumRemoved(row.removed),
    })),
    inProgress: progress.map((row) => ({
      id: row.organizationId,
      requestedAt: row.requestedAt.toISOString(),
      requestedBy: `${row.requestedBy.provider}:${row.requestedBy.subject}`,
      reason: row.reason,
      audit: row.audit,
      removed: sumRemoved(row.removed),
    })),
    nextCursor: hasMore && last ? `${last.deletedAt.toISOString()}_${last.id}` : null,
  };
}

const ORG_KEYS_PAGE_SIZE = 20;
const ORG_ENDPOINTS_PAGE_SIZE = 20;
const CATALOG_PAGE_SIZE = 50;

/** A key cursor is `<createdAt ISO>|<id>`: Studio's own, validated on the way back in. */
function parseKeyCursor(cursor?: string): { createdAt: Date; id: string } | undefined {
  const clean = cleanCursor(cursor);
  const at = clean?.indexOf("|") ?? -1;
  if (!clean || at < 1) return undefined;
  const createdAt = new Date(clean.slice(0, at));
  const id = clean.slice(at + 1);
  return Number.isNaN(createdAt.getTime()) || id === "" ? undefined : { createdAt, id };
}

const UNAVAILABLE = /no such table|does not exist|no such schema/i;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "?";
  }
}

/** The API keys and the webhook endpoints of ONE organization, read only: never a secret, and a URL only as its host. */
export async function getOrgIntegrationsPage(organizationId: string, options?: { keysCursor?: string; endpointsCursor?: string }): Promise<OrgIntegrationsPage> {
  await requireSession();
  const empty: OrgIntegrationsPage = { available: false, keys: [], keysNextCursor: null, activeKeys: 0, endpoints: [], endpointsNextCursor: null, endpointsTotal: 0 };
  try {
    const integrations = getIntegrationStorage();
    const webhooks = getWebhookStorage();
    const now = new Date();
    const [keyRows, activeKeys, endpointRows, endpointsTotal] = await Promise.all([
      integrations.organizationKeys.search(organizationId, { limit: ORG_KEYS_PAGE_SIZE + 1, now, ...(parseKeyCursor(options?.keysCursor) ? { after: parseKeyCursor(options?.keysCursor)! } : {}) }),
      integrations.organizationKeys.countActive(organizationId, now),
      webhooks.endpoints.searchByOrganization(organizationId, { limit: ORG_ENDPOINTS_PAGE_SIZE + 1, ...(cleanCursor(options?.endpointsCursor) ? { after: cleanCursor(options?.endpointsCursor)! } : {}) }),
      webhooks.endpoints.countByOrganization(organizationId),
    ]);
    const keys = splitPage(keyRows, ORG_KEYS_PAGE_SIZE);
    const endpoints = splitPage(endpointRows, ORG_ENDPOINTS_PAGE_SIZE);
    const endpointItems = await Promise.all(
      endpoints.page.map(async (endpoint): Promise<OrgEndpointRow> => {
        const [pending, dead] = await Promise.all([webhooks.deliveries.count({ endpointId: endpoint.id, status: "pending", limit: 1000 }), webhooks.deliveries.count({ endpointId: endpoint.id, status: "dead", limit: 1000 })]);
        return {
          id: endpoint.id,
          host: hostOf(endpoint.url),
          ...(endpoint.description !== undefined ? { description: endpoint.description } : {}),
          events: [...endpoint.events],
          status: endpoint.status,
          ...(endpoint.disabledReason !== undefined ? { disabledReason: endpoint.disabledReason } : {}),
          consecutiveFailures: endpoint.consecutiveFailures,
          ...(endpoint.lastSuccessAt ? { lastSuccessAt: endpoint.lastSuccessAt.toISOString() } : {}),
          ...(endpoint.lastFailureAt ? { lastFailureAt: endpoint.lastFailureAt.toISOString() } : {}),
          createdAt: endpoint.createdAt.toISOString(),
          pending,
          dead,
        };
      }),
    );
    const last = keys.page.at(-1);
    return {
      available: true,
      keys: keys.page.map((key) => ({
        id: key.id,
        name: key.name,
        scopes: [...key.scopes],
        hint: key.hint,
        state: key.revokedAt ? "revoked" : key.expiresAt && key.expiresAt.getTime() <= now.getTime() ? "expired" : "active",
        createdAt: key.createdAt.toISOString(),
        createdBy: { provider: key.createdBy.provider, subject: key.createdBy.subject },
        ...(key.expiresAt ? { expiresAt: key.expiresAt.toISOString() } : {}),
        ...(key.revokedAt ? { revokedAt: key.revokedAt.toISOString() } : {}),
        ...(key.lastUsedAt ? { lastUsedAt: key.lastUsedAt.toISOString() } : {}),
      })),
      keysNextCursor: keys.hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
      activeKeys,
      endpoints: endpointItems,
      endpointsNextCursor: endpoints.hasMore ? endpoints.page[endpoints.page.length - 1]!.id : null,
      endpointsTotal,
    };
  } catch (error) {
    if (!(error instanceof Error) || !UNAVAILABLE.test(error.message)) throw error;
    return empty;
  }
}

/** What the application declared: the scopes a key can hold and the events an endpoint can listen to. Read only: it is declared by code, never by a screen. */
export async function getIntegrationCatalogPage(options?: { scopesCursor?: string; eventsCursor?: string }): Promise<IntegrationCatalogPage> {
  await requireSession();
  try {
    const integrations = getIntegrationStorage();
    const [scopeRows, eventRows] = await Promise.all([
      integrations.scopes.search({ limit: CATALOG_PAGE_SIZE + 1, ...(cleanCursor(options?.scopesCursor) ? { after: cleanCursor(options?.scopesCursor)! } : {}) }),
      integrations.events.search({ limit: CATALOG_PAGE_SIZE + 1, ...(cleanCursor(options?.eventsCursor) ? { after: cleanCursor(options?.eventsCursor)! } : {}) }),
    ]);
    const scopes = splitPage(scopeRows, CATALOG_PAGE_SIZE);
    const events = splitPage(eventRows, CATALOG_PAGE_SIZE);
    return {
      available: true,
      scopes: scopes.page.map((scope) => ({
        key: scope.key,
        description: scope.description,
        ...(scope.group !== undefined ? { group: scope.group } : {}),
        sensitive: scope.sensitive,
        implies: [...scope.implies],
        ...(scope.requiresPermission !== undefined ? { requiresPermission: scope.requiresPermission } : {}),
        retired: scope.deprecatedAt !== undefined,
      })),
      scopesNextCursor: scopes.hasMore ? scopes.page[scopes.page.length - 1]!.key : null,
      events: events.page.map((event) => ({ type: event.type, description: event.description, ...(event.group !== undefined ? { group: event.group } : {}), retired: event.deprecatedAt !== undefined })),
      eventsNextCursor: events.hasMore ? events.page[events.page.length - 1]!.type : null,
    };
  } catch (error) {
    if (!(error instanceof Error) || !UNAVAILABLE.test(error.message)) throw error;
    return { available: false, scopes: [], scopesNextCursor: null, events: [], eventsNextCursor: null };
  }
}
