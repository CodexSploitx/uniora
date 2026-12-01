"use server";

import {
  createOrganizationWithOwner,
  deleteOrganization as deleteOrganizationFully,
  resumeOrganizationDeletion,
  OrganizationError,
  type DeleteOrganizationResult,
  type UnioraStorage,
} from "@uniora/core";
import { audit, guarded, mutate, mutateInOrg, newId, studioActor, text, type ActionResult } from "@/actions/mutate";
import { getStorage } from "@/lib/db";
import { clearCachedTotals } from "@/lib/totals-cache";
import { StudioError } from "@/lib/validate";

export interface CreateOrganizationArgs {
  name: string;
  slug?: string;
  ownerProvider: string;
  ownerSubject: string;
}

export async function createOrganization(args: CreateOrganizationArgs): Promise<ActionResult<{ id: string }>> {
  return mutate(["/", "/organizations"], async (tx) => {
    const organizationId = newId();
    const name = text(args?.name, "field.organizationName", { max: 255 });
    const slug = text(args?.slug, "field.slug", { max: 63, optional: true });
    const provider = text(args?.ownerProvider, "field.ownerProvider", { max: 64 });
    const subject = text(args?.ownerSubject, "field.ownerSubject", { max: 255 });

    // `createOrganizationWithOwner` opens its own transaction; reuse this one
    // so the organization, its Owner and the audit entry commit together.
    const nested = { ...tx, transaction: (callback) => callback(tx) } as UnioraStorage;
    const { organization } = await createOrganizationWithOwner(nested, {
      organizationId,
      organizationName: name,
      organizationSlug: slug,
      ownerRoleId: newId(),
      membershipId: newId(),
      ownerIdentity: { provider, subject },
    });
    await audit(tx, organization.id, "organization.created", { type: "organization", id: organization.id }, {
      name: organization.name,
      slug: organization.slug,
      owner: { provider, subject },
    });
    return { id: organization.id };
  });
}

export async function renameOrganization(args: { organizationId: string; name: string }): Promise<ActionResult> {
  return mutateInOrg(
    args?.organizationId,
    (organizationId) => ["/", "/organizations", `/organizations/${organizationId}`],
    async (tx, organizationId) => {
      const name = text(args?.name, "field.organizationName", { max: 255 });
      const previous = await tx.organizations.findById(organizationId);
      const updated = await tx.organizations.rename(organizationId, name);
      if (!previous || !updated) throw new OrganizationError("Organization not found.");
      await audit(tx, organizationId, "organization.renamed", { type: "organization", id: organizationId }, {
        from: previous.name,
        to: updated.name,
      });
    },
  );
}

export async function setOrganizationStatus(args: {
  organizationId: string;
  status: "active" | "suspended" | "archived";
  reason?: string;
}): Promise<ActionResult> {
  return mutateInOrg(args?.organizationId, (id) => [`/organizations/${id}`, "/organizations", "/"], async (tx, organizationId) => {
    if (args.status !== "active" && args.status !== "suspended" && args.status !== "archived") throw new StudioError("errors.unexpected");
    const reason = text(args.reason, "field.reason", { max: 500, optional: true });
    const updated = await tx.organizations.setStatus(organizationId, { status: args.status, actor: studioActor(), reason });
    if (!updated) throw new StudioError("errors.memberGone");
  });
}

/** What Studio tells the person after a deletion step: finished, or how far it got (they press again to continue). */
export interface DeletionOutcome {
  state: "deleted" | "deleting";
  /** Rows removed so far across every batched area. */
  removed: number;
}

/** Studio works for this long per click; a bigger organization answers `deleting` and the same button continues it. */
const DELETION_BUDGET_MS = 20_000;

const outcome = (result: DeleteOrganizationResult): DeletionOutcome => ({
  state: result.state,
  removed: Object.values(result.deletion.removed).reduce((sum, value) => sum + value, 0),
});

/**
 * Deletes an organization for good as the Studio operator (see `deleteOrganization`). The slug is typed back and checked by Core, `audit`
 * has no default, and the call is resumable: when the budget runs out the answer is `deleting` and pressing the button again continues.
 */
export async function deleteOrganization(args: {
  organizationId: string;
  confirmSlug: string;
  reason: string;
  audit: "retain" | "erase";
}): Promise<ActionResult<DeletionOutcome>> {
  return guarded(["/", "/organizations", "/deleted-organizations"], async () => {
    const organizationId = text(args?.organizationId, "field.organization", { max: 128 });
    const confirmSlug = text(args?.confirmSlug, "field.slug", { max: 200 });
    const reason = text(args?.reason, "field.reason", { max: 500 });
    if (args.audit !== "retain" && args.audit !== "erase") throw new StudioError("errors.unexpected");
    const result = await deleteOrganizationFully(getStorage(), { organizationId, confirmSlug, actor: studioActor(), reason, audit: args.audit }, { budgetMs: DELETION_BUDGET_MS });
    clearCachedTotals();
    return outcome(result);
  });
}

/** Continues a deletion left half way (a crash, a closed tab) as the person who started it. */
export async function continueOrganizationDeletion(args: { organizationId: string }): Promise<ActionResult<DeletionOutcome>> {
  return guarded(["/", "/organizations", "/deleted-organizations"], async () => {
    const organizationId = text(args?.organizationId, "field.organization", { max: 128 });
    const result = await resumeOrganizationDeletion(getStorage(), organizationId, { budgetMs: DELETION_BUDGET_MS });
    if (!result) throw new StudioError("errors.memberGone");
    clearCachedTotals();
    return outcome(result);
  });
}
