import type { AuditLogRepository } from "../audit-log/repository.js";
import type { Identity } from "../identity/types.js";
import { IntegrationError } from "./errors.js";
import type { EventCatalogRepository, ScopeCatalogRepository } from "./catalog.js";
import { assertScopeKey, sanitizeIntegrationText } from "./catalog.js";
import type { OrganizationKey, OrganizationKeyAuthRecord } from "./types.js";

export { IntegrationError } from "./errors.js";
export type { IntegrationErrorCode } from "./errors.js";

export const MAX_ORGANIZATION_KEY_NAME_LENGTH = 100;
export const MAX_ORGANIZATION_KEY_SCOPES = 50;
/** The default for how many keys an organization can have active at once (a key in its rotation grace counts). */
export const DEFAULT_MAX_ACTIVE_ORGANIZATION_KEYS = 10;
export const MAX_ORGANIZATION_KEYS_CAP = 100;
/** A key may expire, but not in the far future: a "temporary" key that outlives the project is not temporary. */
export const MAX_ORGANIZATION_KEY_LIFETIME_MS = 5 * 365 * 24 * 60 * 60 * 1000;
/** The previous key keeps working for at most this long after a rotation. */
export const MAX_ORGANIZATION_KEY_GRACE_SECONDS = 7 * 24 * 3600;

export interface CreateOrganizationKeyInput {
  id: string;
  organizationId: string;
  name: string;
  scopes: readonly string[];
  /** SHA-256 of the secret. */
  secretHash: string;
  hint: string;
  createdBy: Identity;
  expiresAt?: Date;
  ratePerSecond?: number;
  rateBurst?: number;
  rotatedFromId?: string;
  /** The most active keys the organization may hold: decided atomically with the insert, so two concurrent creations cannot both slip under it. */
  maxActive: number;
  /** The moment of creation; also the moment the active-key cap is evaluated at. */
  now: Date;
}

export interface UpdateOrganizationKeyInput {
  name?: string;
  scopes?: readonly string[];
  /** `null` removes the key's own limit (the default applies again). */
  ratePerSecond?: number | null;
  rateBurst?: number | null;
  /** `null` removes the expiry. */
  expiresAt?: Date | null;
  expectedVersion?: number;
  /** When the change happens: the expiry is checked against it. */
  now: Date;
}

/** Newest first: the cursor is the `(createdAt, id)` of the last key of the previous page. */
export interface OrganizationKeyCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface SearchOrganizationKeysOptions {
  /** `active`: not revoked and not expired at `now`. `inactive`: the opposite. Omitted: all. */
  state?: "active" | "inactive";
  now?: Date;
  limit?: number;
  after?: OrganizationKeyCursor;
}

export interface OrganizationKeyRepository {
  /**
   * `integration_organization_not_found` for an unknown organization; `organization_key_limit` when it already holds `maxActive`
   * active keys. A scope is only checked for its SHAPE here; the service checks it against the catalog.
   */
  create(input: CreateOrganizationKeyInput): Promise<OrganizationKey>;
  /** `organization_key_not_found`; `organization_key_version_conflict` when `expectedVersion` is stale. A revoked key cannot be changed. */
  update(id: string, input: UpdateOrganizationKeyInput): Promise<OrganizationKey>;
  /** Idempotent: a key that is already revoked is returned as it is. `organization_key_not_found` for an unknown id. */
  revoke(id: string, input: { by: Identity; at: Date }): Promise<OrganizationKey>;
  findById(id: string): Promise<OrganizationKey | null>;
  /** The key with its digest and the state of its organization, FOR AUTHENTICATION ONLY (one indexed read). */
  findForAuthentication(id: string): Promise<OrganizationKeyAuthRecord | null>;
  /** Newest first, keyset-paged by `(createdAt, id)`. */
  search(organizationId: string, options?: SearchOrganizationKeysOptions): Promise<OrganizationKey[]>;
  /** Active keys of the organization at `now`. */
  countActive(organizationId: string, now: Date): Promise<number>;
  /** How many keys hold exactly this scope (revoked and expired ones included: it counts what is stored). */
  countHoldingScope(scope: string): Promise<number>;
  /** Sets `lastUsedAt` unless it was already set within `minIntervalMs` before `at`. Never throws for a missing key. */
  touch(id: string, at: Date, minIntervalMs: number): Promise<void>;
}

export interface IntegrationTransaction {
  readonly scopes: ScopeCatalogRepository;
  readonly events: EventCatalogRepository;
  readonly organizationKeys: OrganizationKeyRepository;
  readonly auditLogs: AuditLogRepository;
}

/**
 * The integration catalog and the API keys of the organizations. A SEPARATE object from `UnioraStorage` on purpose (like the API
 * credentials and the webhooks): a custom storage backend keeps working without it, and the key digests live in their own tables.
 */
export interface IntegrationStorage extends IntegrationTransaction {
  transaction<T>(callback: (tx: IntegrationTransaction) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Validation shared by every backend, so they refuse exactly the same things.

export function assertIntegrationId(id: unknown, what: string): asserts id is string {
  if (typeof id !== "string" || id.trim() === "" || id.length > 200) {
    throw new IntegrationError(`The ${what} must be a non-empty string of at most 200 characters.`, "integration_invalid");
  }
}

export function assertIntegrationIdentity(identity: unknown, what: string): asserts identity is Identity {
  const value = identity as Partial<Identity> | null;
  if (!value || typeof value.provider !== "string" || typeof value.subject !== "string" || value.provider.trim() === "" || value.subject.trim() === "" || value.provider.length > 200 || value.subject.length > 500) {
    throw new IntegrationError(`The ${what} must have a provider and a subject.`, "integration_invalid");
  }
}

export function sanitizeOrganizationKeyName(name: unknown): string {
  return sanitizeIntegrationText(name, "key name", MAX_ORGANIZATION_KEY_NAME_LENGTH, "integration_invalid");
}

/** Deduplicated and sorted. The shape only: whether the scopes exist is the service's check, against the catalog. */
export function sanitizeOrganizationKeyScopes(scopes: unknown): string[] {
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > MAX_ORGANIZATION_KEY_SCOPES) {
    throw new IntegrationError(`A key needs 1 to ${MAX_ORGANIZATION_KEY_SCOPES} scopes.`, "organization_key_invalid");
  }
  for (const scope of scopes) assertScopeKey(scope);
  return [...new Set(scopes as string[])].sort();
}

export function assertOrganizationKeyRate(perSecond: unknown, burst: unknown): void {
  const given = (value: unknown) => value !== undefined && value !== null;
  if (given(perSecond) !== given(burst)) throw new IntegrationError("Give the rate (perSecond) and the burst together, or neither.", "organization_key_invalid");
  if (!given(perSecond)) return;
  if (typeof perSecond !== "number" || !Number.isFinite(perSecond) || perSecond < 0.001 || perSecond > 1_000_000) {
    throw new IntegrationError("ratePerSecond is a number from 0.001 to 1000000.", "organization_key_invalid");
  }
  if (typeof burst !== "number" || !Number.isInteger(burst) || burst < 1 || burst > 1_000_000) {
    throw new IntegrationError("rateBurst is a whole number from 1 to 1000000.", "organization_key_invalid");
  }
}

export function assertOrganizationKeyVersion(version: unknown): asserts version is number | undefined {
  if (version !== undefined && (!Number.isInteger(version) || (version as number) < 1)) {
    throw new IntegrationError("expectedVersion must be a positive integer.", "integration_invalid");
  }
}

export function assertOrganizationKeyExpiry(expiresAt: Date, now: Date): void {
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) throw new IntegrationError("The expiry must be a valid date.", "organization_key_invalid");
  const lifetime = expiresAt.getTime() - now.getTime();
  if (!(lifetime > 0)) throw new IntegrationError("The expiry must be in the future.", "organization_key_invalid");
  if (lifetime > MAX_ORGANIZATION_KEY_LIFETIME_MS) throw new IntegrationError("A key may not live more than five years.", "organization_key_invalid");
}

export function assertValidCreateOrganizationKey(input: CreateOrganizationKeyInput): { name: string; scopes: string[] } {
  assertIntegrationId(input.id, "key id");
  assertIntegrationId(input.organizationId, "organization id");
  assertIntegrationIdentity(input.createdBy, "creator");
  if (!/^[0-9a-f]{64}$/.test(input.secretHash)) throw new IntegrationError("The secret hash must be a SHA-256 hex digest.", "organization_key_invalid");
  if (typeof input.hint !== "string" || input.hint.length !== 4) throw new IntegrationError("The hint must be four characters.", "organization_key_invalid");
  if (!Number.isInteger(input.maxActive) || input.maxActive < 1 || input.maxActive > MAX_ORGANIZATION_KEYS_CAP + 1) {
    throw new IntegrationError(`maxActive must be a whole number from 1 to ${MAX_ORGANIZATION_KEYS_CAP + 1}.`, "integration_invalid");
  }
  assertOrganizationKeyRate(input.ratePerSecond, input.rateBurst);
  if (input.expiresAt !== undefined) assertOrganizationKeyExpiry(input.expiresAt, input.now);
  return { name: sanitizeOrganizationKeyName(input.name), scopes: sanitizeOrganizationKeyScopes(input.scopes) };
}

export function assertValidUpdateOrganizationKey(input: UpdateOrganizationKeyInput): { name?: string; scopes?: string[] } {
  assertOrganizationKeyVersion(input.expectedVersion);
  const keys = ["name", "scopes", "ratePerSecond", "rateBurst", "expiresAt"] as const;
  if (!keys.some((key) => input[key] !== undefined)) throw new IntegrationError("Nothing to update.", "organization_key_invalid");
  if (input.ratePerSecond !== undefined || input.rateBurst !== undefined) {
    if ((input.ratePerSecond === null) !== (input.rateBurst === null)) throw new IntegrationError("Give the rate (perSecond) and the burst together, or neither.", "organization_key_invalid");
    assertOrganizationKeyRate(input.ratePerSecond, input.rateBurst);
  }
  if (input.expiresAt instanceof Date) assertOrganizationKeyExpiry(input.expiresAt, input.now);
  return {
    ...(input.name !== undefined ? { name: sanitizeOrganizationKeyName(input.name) } : {}),
    ...(input.scopes !== undefined ? { scopes: sanitizeOrganizationKeyScopes(input.scopes) } : {}),
  };
}

export function clampOrganizationKeyPage(limit: number | undefined): number {
  return Math.min(Math.max(Math.trunc(limit ?? 50), 1), 200);
}
