import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStorage, createOrganizationWithOwner, type UnioraStorage } from "@uniora/core";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getT: async () => ({ locale: "en", t: (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ""}` }),
}));
vi.mock("@/lib/env", () => ({ getStudioEnv: () => ({ operator: "tester" }) }));

const state = vi.hoisted(() => ({ storage: null as unknown as UnioraStorage }));
vi.mock("@/lib/db", () => ({ getStorage: () => state.storage }));

const session = vi.hoisted(() => ({ requireWrite: vi.fn(async () => {}) }));
vi.mock("@/lib/session", async () => {
  class StudioAuthError extends Error {}
  class StudioReadOnlyError extends Error {}
  return { StudioAuthError, StudioReadOnlyError, requireWrite: session.requireWrite };
});

import { continueOrganizationDeletion, deleteOrganization } from "./organizations";

async function seed(slug = "acme") {
  await createOrganizationWithOwner(state.storage, {
    organizationId: "org-acme",
    organizationName: "Acme",
    organizationSlug: slug,
    ownerRoleId: "role-owner",
    membershipId: "mem-ana",
    ownerIdentity: { provider: "main", subject: "ana" },
  });
}

beforeEach(() => {
  state.storage = createMemoryStorage();
  session.requireWrite.mockReset();
  session.requireWrite.mockResolvedValue(undefined);
});

const valid = { organizationId: "org-acme", confirmSlug: "acme", reason: "Customer asked for erasure", audit: "retain" as const };

describe("deleteOrganization action", () => {
  it("deletes for good as the Studio operator and leaves a tombstone without name or slug", async () => {
    await seed();
    const result = await deleteOrganization(valid);
    expect(result).toMatchObject({ ok: true, data: { state: "deleted" } });
    expect(await state.storage.organizations.findById("org-acme")).toBeNull();
    const tombstone = await state.storage.organizationDeletions.findDeleted("org-acme");
    expect(tombstone).toMatchObject({ id: "org-acme", reason: "Customer asked for erasure", audit: "retain", deletedBy: { provider: "uniora-studio", subject: "tester" } });
    expect(JSON.stringify(tombstone)).not.toMatch(/Acme|"acme"/);
  });

  it("refuses a wrong slug and changes nothing", async () => {
    await seed();
    const result = await deleteOrganization({ ...valid, confirmSlug: "other" });
    expect(result).toMatchObject({ ok: false });
    expect(await state.storage.organizations.findById("org-acme")).not.toBeNull();
    expect(await state.storage.organizationDeletions.findInProgress("org-acme")).toBeNull();
  });

  it("has no default for the audit choice and requires a reason", async () => {
    await seed();
    expect(await deleteOrganization({ ...valid, audit: undefined as never })).toMatchObject({ ok: false });
    expect(await deleteOrganization({ ...valid, audit: "keep" as never })).toMatchObject({ ok: false });
    expect(await deleteOrganization({ ...valid, reason: "   " })).toMatchObject({ ok: false });
    expect(await deleteOrganization(undefined as never)).toMatchObject({ ok: false });
    expect(await state.storage.organizations.findById("org-acme")).not.toBeNull();
  });

  it("refuses in read-only mode without touching the organization", async () => {
    await seed();
    const { StudioReadOnlyError } = await import("@/lib/session");
    session.requireWrite.mockRejectedValue(new StudioReadOnlyError());
    expect(await deleteOrganization(valid)).toMatchObject({ ok: false, error: "errors.readOnly" });
    expect((await state.storage.organizations.findById("org-acme"))!.status).toBe("active");
  });

  it("answers an unknown organization with an error, never a throw", async () => {
    expect(await deleteOrganization({ ...valid, organizationId: "org-missing" })).toMatchObject({ ok: false });
  });
});

describe("continueOrganizationDeletion action", () => {
  it("finishes a deletion that was left half way", async () => {
    await seed();
    await state.storage.organizations.setStatus("org-acme", { status: "archived", actor: { provider: "test", subject: "setup" } });
    await state.storage.organizationDeletions.begin({ organizationId: "org-acme", actor: { provider: "uniora-studio", subject: "tester" }, reason: "left half way", audit: "retain" });
    const result = await continueOrganizationDeletion({ organizationId: "org-acme" });
    expect(result).toMatchObject({ ok: true, data: { state: "deleted" } });
    expect(await state.storage.organizationDeletions.findDeleted("org-acme")).toMatchObject({ reason: "left half way" });
  });

  it("refuses an organization with no deletion in progress", async () => {
    await seed();
    expect(await continueOrganizationDeletion({ organizationId: "org-acme" })).toMatchObject({ ok: false });
    expect(await continueOrganizationDeletion(undefined as never)).toMatchObject({ ok: false });
  });
});
