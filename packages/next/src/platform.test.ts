import { describe, expect, it } from "vitest";
import { bootstrapPlatform, createMemoryPlatformStorage, createMemoryStorage, createPlatformEngine, createPlatformService } from "@uniora/core";
import { PlatformDeniedError, assertPlatformCan, platformCommandRoute } from "./platform.js";

const root = { provider: "p", subject: "root" };
const intruder = { provider: "p", subject: "intruder" };

async function setup() {
  const storage = createMemoryStorage();
  const platform = createMemoryPlatformStorage({ auditLogs: storage.auditLogs });
  await bootstrapPlatform({ platform, admin: root });
  return { platform, service: createPlatformService({ platform, storage }) };
}

describe("platformCommandRoute / assertPlatformCan", () => {
  it("401 without a caller, 403 without platform power, 200 for an administrator", async () => {
    const { service } = await setup();
    const params = { key: "support", name: "Support", permissions: ["platform.audit.read"] };
    expect((await platformCommandRoute(service, { command: "createRole", caller: null, params })).status).toBe(401);
    const denied = await platformCommandRoute(service, { command: "createRole", caller: { actor: intruder }, params });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "forbidden", message: "You are not allowed to do that." });
    const ok = await platformCommandRoute(service, { command: "createRole", caller: { actor: root }, params });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ key: "support" });
  });

  it("deletes an organization through the command and answers its refusals as 4xx", async () => {
    const storage = createMemoryStorage();
    await storage.organizations.create({ id: "org-1", name: "Acme", slug: "acme" });
    const platform = createMemoryPlatformStorage({ auditLogs: storage.auditLogs });
    await bootstrapPlatform({ platform, admin: root });
    const service = createPlatformService({ platform, storage });
    const run = (caller: { actor: typeof root } | null, params: Record<string, unknown>) => platformCommandRoute(service, { command: "deleteOrganization", caller, params });
    const input = { organizationId: "org-1", confirmSlug: "acme", reason: "Customer left", audit: "erase" };
    expect((await run(null, input)).status).toBe(401);
    expect((await run({ actor: intruder }, input)).status).toBe(403);
    const wrong = await run({ actor: root }, { ...input, confirmSlug: "nope" });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: "organization_confirmation_mismatch" });
    const done = await run({ actor: root }, input);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ state: "deleted", deletion: { id: "org-1", audit: "erase" } });
  });

  it("assertPlatformCan fails closed", async () => {
    const { platform } = await setup();
    const engine = createPlatformEngine(platform);
    await expect(assertPlatformCan(engine, { identity: root, permission: "platform.x.y" })).resolves.toBeUndefined();
    await expect(assertPlatformCan(engine, { identity: intruder, permission: "platform.x.y" })).rejects.toBeInstanceOf(PlatformDeniedError);
    await expect(assertPlatformCan(engine, { identity: null, permission: "platform.x.y" })).rejects.toBeInstanceOf(PlatformDeniedError);
  });
});
