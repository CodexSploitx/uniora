import type { Identity } from "../identity/types.js";
import { OrganizationError } from "./slug.js";

/**
 * What happens to the audit trail of an organization that is deleted. There is no default: whoever deletes chooses.
 *
 * - `retain`: the entries stay exactly as they are (same hashes, same positions). They keep naming the organization by
 *   its id, now only an opaque reference to the deletion record. Cheap, and the right choice when the trail must be kept.
 * - `erase`: the entries of the organization are removed from the log. Only their position and hash stay (in an
 *   append-only record), so the chain still verifies and external anchors stay valid. The organization leaves no
 *   actor, action, target or metadata behind.
 */
export const ORGANIZATION_DELETION_AUDIT_MODES = ["retain", "erase"] as const;
export type OrganizationDeletionAudit = (typeof ORGANIZATION_DELETION_AUDIT_MODES)[number];

/** The areas removed in bounded batches. Everything else (roles, policies, features, ...) is small and goes with the organization itself. */
export const ORGANIZATION_DELETION_AREAS = ["members", "invitations", "teams", "supportGrants", "outboxEvents", "auditEntries"] as const;
export type OrganizationDeletionArea = (typeof ORGANIZATION_DELETION_AREAS)[number];

/** How many rows each batched area has lost so far. Always has every area (0 when nothing was removed). */
export type OrganizationDeletionCounts = Record<OrganizationDeletionArea, number>;

export function emptyDeletionCounts(): OrganizationDeletionCounts {
  return { members: 0, invitations: 0, teams: 0, supportGrants: 0, outboxEvents: 0, auditEntries: 0 };
}

export const MAX_DELETION_REASON_LENGTH = 500;
export const DEFAULT_DELETION_BATCH_SIZE = 1000;
export const MAX_DELETION_BATCH_SIZE = 10_000;

/** An organization on its way out: archived for good and being emptied in batches. */
export interface OrganizationDeletion {
  organizationId: string;
  requestedBy: Identity;
  reason: string;
  audit: OrganizationDeletionAudit;
  requestedAt: Date;
  /** What the batches removed so far. */
  removed: OrganizationDeletionCounts;
}

/**
 * The minimal record that stays after an organization is deleted (a tombstone). It deliberately holds NO name and NO slug:
 * those are the business's data. It answers "did this organization exist, who deleted it, when and why".
 */
export interface DeletedOrganization {
  id: string;
  /** When the organization was created. */
  createdAt: Date;
  deletedAt: Date;
  deletedBy: Identity;
  reason: string;
  audit: OrganizationDeletionAudit;
  removed: OrganizationDeletionCounts;
}

/** Keyset cursor for the listings of in-progress and finished deletions: strictly after this position. */
export interface OrganizationDeletionCursor {
  at: Date;
  id: string;
}

export interface BeginOrganizationDeletionInput {
  organizationId: string;
  actor: Identity;
  reason: string;
  audit: OrganizationDeletionAudit;
}

export interface PurgeOrganizationResult {
  /** The area this batch worked on, or `null` when there was nothing left to remove. */
  area: OrganizationDeletionArea | null;
  /** Rows removed by this batch. */
  removed: number;
  /** `true` when every batched area is empty: the organization can be completed. */
  done: boolean;
}

/**
 * The storage side of deleting an organization. `deleteOrganization` drives it; call these directly only to build your own
 * driver (a background worker, for instance).
 *
 * **Performs no authorization of its own**, like `OrganizationRepository.setStatus`: the caller decides who may delete.
 */
export interface OrganizationDeletionRepository {
  /**
   * Starts (or, if it already started, returns, with `created: false`) the deletion of an organization. The organization must be `archived`
   * (`organization_not_archived` otherwise) and stays so until it is gone: from here `setStatus` refuses to change it
   * (`organization_deleting`). Asking again with another `audit` is `organization_deletion_conflict`. Unknown organization:
   * `organization_not_found`.
   */
  begin(input: BeginOrganizationDeletionInput): Promise<{ deletion: OrganizationDeletion; created: boolean }>;
  /**
   * Removes up to `limit` rows from the first area that still has any (see `ORGANIZATION_DELETION_AREAS`; `outboxEvents`
   * and `auditEntries` are only touched when the deletion is `erase`), in one short transaction, and adds them to the
   * counts. Safe to call repeatedly and from several workers. Fails with `organization_not_deleting` when there is no
   * deletion in progress.
   */
  purge(organizationId: string, options: { limit: number }): Promise<PurgeOrganizationResult>;
  /**
   * Finishes the deletion in ONE transaction: removes whatever is left of the organization (everything that hangs from
   * it goes along), with `erase` also the last audit entries and outbox events (never the `organization.deleted` event),
   * writes the tombstone and returns it. Call it inside `storage.transaction`, after recording the final audit entry and
   * enqueuing the event, so all of it commits or none of it does.
   */
  complete(organizationId: string): Promise<DeletedOrganization>;
  /** The deletion in progress, or `null`. */
  findInProgress(organizationId: string): Promise<OrganizationDeletion | null>;
  /** The tombstone of a deleted organization, or `null`. */
  findDeleted(organizationId: string): Promise<DeletedOrganization | null>;
  /** Deletions in progress, oldest request first, paged by keyset. A janitor uses this to resume what a crash left half way. */
  searchInProgress(options?: { limit?: number; after?: OrganizationDeletionCursor }): Promise<OrganizationDeletion[]>;
  /** Deleted organizations, newest deletion first, paged by keyset (`after` is the last row of the previous page). */
  searchDeleted(options?: { limit?: number; after?: OrganizationDeletionCursor }): Promise<DeletedOrganization[]>;
}

/** `reason` as stored: trimmed, 1 to 500 characters. Throws `organization_deletion_invalid`. */
export function sanitizeDeletionReason(reason: unknown): string {
  if (typeof reason !== "string" || reason.trim() === "") {
    throw new OrganizationError("Say why the organization is being deleted (1 to 500 characters).", "organization_deletion_invalid");
  }
  const trimmed = reason.trim();
  if (trimmed.length > MAX_DELETION_REASON_LENGTH) {
    throw new OrganizationError(`The reason cannot exceed ${MAX_DELETION_REASON_LENGTH} characters.`, "organization_deletion_invalid");
  }
  return trimmed;
}

export function assertDeletionAudit(value: unknown): OrganizationDeletionAudit {
  if (typeof value !== "string" || !(ORGANIZATION_DELETION_AUDIT_MODES as readonly string[]).includes(value)) {
    throw new OrganizationError(
      `Choose what happens to the audit trail: "retain" or "erase" (got ${JSON.stringify(value)}).`,
      "organization_deletion_invalid",
    );
  }
  return value as OrganizationDeletionAudit;
}

export function assertDeletionBatchSize(value: unknown): number {
  if (value === undefined) return DEFAULT_DELETION_BATCH_SIZE;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_DELETION_BATCH_SIZE) {
    throw new OrganizationError(`batchSize must be a whole number from 1 to ${MAX_DELETION_BATCH_SIZE}.`, "organization_deletion_invalid");
  }
  return value;
}
