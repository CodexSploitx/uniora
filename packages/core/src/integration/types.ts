import type { Identity } from "../identity/types.js";
import type { OrganizationStatus } from "../organization/types.js";

/**
 * An API key that belongs to ONE organization, made by a member of it, for the application's own API. What it may do is a list of
 * scopes of the application's catalog. The secret is shown once, when the key is created, and is not stored: only its SHA-256 is.
 */
export interface OrganizationKey {
  /** The public part of the key, safe to log and display; it is also embedded in the key itself. */
  readonly id: string;
  /** The organization it belongs to and the only one it can ever act in. Fixed for the life of the key. */
  readonly organizationId: string;
  /** Free text for people ("Accounting export"); not unique. */
  readonly name: string;
  /** What the Owner chose. What a key can really do also includes what these scopes imply (see `OrganizationKeyPrincipal.scopes`). */
  readonly scopes: readonly string[];
  /** The last four characters of the secret, to tell keys apart in a list. */
  readonly hint: string;
  readonly createdAt: Date;
  readonly createdBy: Identity;
  readonly updatedAt: Date;
  readonly expiresAt?: Date;
  readonly revokedAt?: Date;
  readonly revokedBy?: Identity;
  /** Approximate: it is refreshed at most every few minutes to avoid a write per request. */
  readonly lastUsedAt?: Date;
  /** This key's own rate limit; absent = the application's default. Never above the application's maximum. */
  readonly ratePerSecond?: number;
  readonly rateBurst?: number;
  /** The key this one replaced when it was rotated. */
  readonly rotatedFromId?: string;
  /** Starts at 1 and goes up on every change; pass it back as `expectedVersion` to refuse edits made from a stale copy. */
  readonly version: number;
}

/** A key as the storage hands it to authentication: the public view plus the digest to compare against. */
export interface OrganizationKeyRecord extends OrganizationKey {
  readonly secretHash: string;
}

/** What authentication needs in ONE read: the key and the state of its organization. */
export interface OrganizationKeyAuthRecord {
  readonly record: OrganizationKeyRecord;
  /** `undefined` when the organization no longer exists. */
  readonly organizationStatus: OrganizationStatus | undefined;
}

/** Who a request authenticated as. The organization comes from the key's record, never from the request: use it and nothing else. */
export interface OrganizationKeyPrincipal {
  readonly organizationId: string;
  readonly key: OrganizationKey;
  /** The scopes of the key plus everything they imply, sorted. */
  readonly scopes: readonly string[];
  hasScope(scope: string): boolean;
}

export function isOrganizationKeyActive(key: Pick<OrganizationKey, "revokedAt" | "expiresAt">, now: Date): boolean {
  return key.revokedAt === undefined && (key.expiresAt === undefined || key.expiresAt.getTime() > now.getTime());
}
