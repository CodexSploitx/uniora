import type { Identity } from "../identity/types.js";
import { randomId } from "../invitation/token.js";
import { createAuditedStorage } from "../storage/audited.js";
import type { UnioraStorage } from "../storage/types.js";
import { assertAuditInput } from "../audit-log/repository.js";
import { assertExpectedVersion } from "../shared/version.js";
import { MAX_STATUS_REASON_LENGTH } from "./status.js";
import { OrganizationError } from "./slug.js";
import {
  assertDeletionAudit,
  assertDeletionBatchSize,
  sanitizeDeletionReason,
} from "./deletion.js";
import type {
  DeletedOrganization,
  OrganizationDeletion,
  OrganizationDeletionArea,
  OrganizationDeletionAudit,
} from "./deletion.js";

export interface DeleteOrganizationInput {
  organizationId: string;
  /**
   * The organization's current slug, typed back. It must match exactly (`organization_confirmation_mismatch`): the same
   * guard as the "type the name to delete" box of any admin console, so a wrong id never wipes the wrong business.
   */
  confirmSlug: string;
  /** Who is deleting. Required: it goes to the organization's trail, the tombstone and the final event. */
  actor: Identity;
  /** Why, 1 to 500 characters. Kept in the tombstone. */
  reason: string;
  /** What happens to the audit trail. No default on purpose: see `OrganizationDeletionAudit`. */
  audit: OrganizationDeletionAudit;
  /** Refuse (`organization_version_conflict`) if the organization changed since this version was read. */
  expectedVersion?: number;
}

export interface DeleteOrganizationOptions {
  /** Rows removed per short transaction. Default 1000, at most 10000. */
  batchSize?: number;
  /**
   * Stop starting batches after this many milliseconds and answer `{ state: "deleting" }`; call again (same input) to
   * continue. Without it the call runs until the organization is gone. Use it behind an HTTP request or a job with a deadline.
   */
  budgetMs?: number;
  /** Called after every batch, to show progress. Must not throw. */
  onProgress?: (progress: { area: OrganizationDeletionArea | null; removed: number; deletion: OrganizationDeletion }) => void;
}

export type DeleteOrganizationResult =
  /** It is gone: only the tombstone remains. */
  | { state: "deleted"; deletion: DeletedOrganization }
  /** Time ran out: archived for good and partly emptied. Call again to continue. */
  | { state: "deleting"; deletion: OrganizationDeletion };

const notFound = (id: string) => new OrganizationError(`Organization not found: ${id}`, "organization_not_found");

/**
 * Deletes an organization for good, including its row. Anything that hangs from it goes with it (members and their roles,
 * invitations, teams, policies, features, entitlements, support grants...). What stays is a minimal tombstone (who, when,
 * why, how many rows; never the name or the slug) and, with `audit: "retain"`, the audit trail. See
 * `OrganizationDeletionAudit`.
 *
 * How it goes: the organization is archived (everybody is locked out at once, and it can never be reactivated), then emptied
 * in short batches (so a business with millions of rows holds no long lock), and finally removed together with its tombstone
 * and the `organization.deleted` audit entry and outbox event in ONE transaction. It is resumable and idempotent: if the
 * process dies half way, or `budgetMs` runs out, call it again with the same input; once it finished, calling it again answers
 * `deleted` with the tombstone.
 *
 * **Performs no authorization of its own.** The caller (a platform operator through `createPlatformService`, or a job of yours)
 * decides who may do this. People: never expose this to a request an end user can make without your own permission check.
 *
 * Errors (`OrganizationError`): `organization_not_found`, `organization_confirmation_mismatch`, `organization_version_conflict`,
 * `organization_deletion_invalid`, `organization_deletion_conflict` (it is already being deleted with the other `audit` choice).
 */
export async function deleteOrganization(
  storage: UnioraStorage,
  input: DeleteOrganizationInput,
  options: DeleteOrganizationOptions = {},
): Promise<DeleteOrganizationResult> {
  const reason = sanitizeDeletionReason(input.reason);
  const audit = assertDeletionAudit(input.audit);
  assertDeletionBatchSize(options.batchSize);
  assertAuditInput({ actor: input.actor, action: "organization.deleted" });
  const expectedVersion = assertExpectedVersion(input.expectedVersion);
  const id = input.organizationId;
  if (typeof id !== "string" || id === "") throw new OrganizationError("organizationId is required.", "organization_deletion_invalid");
  if (typeof input.confirmSlug !== "string") throw new OrganizationError("confirmSlug is required.", "organization_confirmation_mismatch");

  const { organizations, organizationDeletions } = storage;
  const organization = await organizations.findById(id);
  if (!organization) {
    // Already gone: repeating the call is a success, not an error.
    const finished = await organizationDeletions.findDeleted(id);
    if (finished) return { state: "deleted", deletion: finished };
    throw notFound(id);
  }
  if (organization.slug !== input.confirmSlug) {
    throw new OrganizationError("The slug you typed does not match this organization, so nothing was deleted.", "organization_confirmation_mismatch");
  }

  let job = await organizationDeletions.findInProgress(id);
  if (job && job.audit !== audit) {
    throw new OrganizationError(
      `This organization is already being deleted with audit "${job.audit}"; it cannot change to "${audit}" half way.`,
      "organization_deletion_conflict",
    );
  }
  if (!job) {
    if (expectedVersion !== undefined && organization.version !== expectedVersion) {
      throw new OrganizationError("The organization changed since it was read.", "organization_version_conflict");
    }
    if (organization.status !== "archived") {
      // Archived first, with the normal audited path: from this moment nobody, Owner included, can act in it.
      const note = `Being deleted: ${reason}`.slice(0, MAX_STATUS_REASON_LENGTH);
      await createAuditedStorage(storage, { actor: input.actor }).organizations.setStatus(id, { status: "archived", actor: input.actor, reason: note });
    }
    job = await storage.transaction(async (tx) => {
      const begun = await tx.organizationDeletions.begin({ organizationId: id, actor: input.actor, reason, audit });
      if (begun.created) {
        await tx.auditLogs.record({
          id: `audit:${randomId()}`,
          organizationId: id,
          actor: input.actor,
          action: "organization.deletion_started",
          target: { type: "organization", id },
          metadata: { reason, audit },
        });
      }
      return begun.deletion;
    });
  }
  return drive(storage, job, options);
}

/**
 * Continues a deletion that was left half way (a crash, a deadline) without anybody having to retype the confirmation: it runs
 * as the person who started it. For a janitor job over `organizationDeletions.searchInProgress`. `null` if there is none in
 * progress for this organization (it may have finished already).
 */
export async function resumeOrganizationDeletion(
  storage: UnioraStorage,
  organizationId: string,
  options: DeleteOrganizationOptions = {},
): Promise<DeleteOrganizationResult | null> {
  assertDeletionBatchSize(options.batchSize);
  const job = await storage.organizationDeletions.findInProgress(organizationId);
  if (!job) {
    const finished = await storage.organizationDeletions.findDeleted(organizationId);
    return finished ? { state: "deleted", deletion: finished } : null;
  }
  return drive(storage, job, options);
}

async function drive(storage: UnioraStorage, job: OrganizationDeletion, options: DeleteOrganizationOptions): Promise<DeleteOrganizationResult> {
  const id = job.organizationId;
  const batchSize = assertDeletionBatchSize(options.batchSize);
  const deadline = options.budgetMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + options.budgetMs;

  for (;;) {
    const step = await storage.organizationDeletions.purge(id, { limit: batchSize });
    if (options.onProgress) {
      const current = (await storage.organizationDeletions.findInProgress(id)) ?? job;
      options.onProgress({ area: step.area, removed: step.removed, deletion: current });
    }
    if (step.done) break;
    if (Date.now() >= deadline) {
      const current = await storage.organizationDeletions.findInProgress(id);
      if (current) return { state: "deleting", deletion: current };
      break; // somebody else finished it meanwhile
    }
  }

  try {
    const deletion = await storage.transaction(async (tx) => {
      const current = await tx.organizationDeletions.findInProgress(id);
      if (!current) throw new OrganizationError(`Organization ${id} is not being deleted.`, "organization_not_deleting");
      const target = { type: "organization", id };
      const metadata = { reason: current.reason, audit: current.audit };
      await tx.auditLogs.record({
        id: `audit:${randomId()}`,
        // Retained: the entry belongs to the organization's own trail. Erased: nothing may name the organization any more, so
        // the proof of the deletion is a global entry (the target still says which one it was: the tombstone says the same).
        ...(current.audit === "retain" ? { organizationId: id } : {}),
        actor: current.requestedBy,
        action: "organization.deleted",
        target,
        metadata,
      });
      await tx.outbox.enqueue({
        id: `evt:${randomId()}`,
        type: "organization.deleted",
        organizationId: id,
        payload: { actor: { provider: current.requestedBy.provider, subject: current.requestedBy.subject }, target, metadata },
      });
      return tx.organizationDeletions.complete(id);
    });
    return { state: "deleted", deletion };
  } catch (error) {
    // Two drivers raced and the other one finished first: the result is the same, so report it.
    if (error instanceof OrganizationError && error.code === "organization_not_deleting") {
      const finished = await storage.organizationDeletions.findDeleted(id);
      if (finished) return { state: "deleted", deletion: finished };
    }
    throw error;
  }
}
