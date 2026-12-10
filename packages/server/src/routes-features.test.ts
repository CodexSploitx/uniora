import { afterEach, describe, expect, it } from "vitest";
import { BACKENDS, startFixture } from "./test-support/harness.js";
import type { BackendName, Fixture } from "./test-support/harness.js";

const fixtures: Fixture[] = [];
afterEach(async () => {
  while (fixtures.length > 0) await fixtures.pop()!.stop();
});

const catalog = "/v1/features/legacy_exports";

async function start(backend: BackendName) {
  const fixture = await startFixture(backend);
  fixtures.push(fixture);
  const credentials = await fixture.issue({ scopes: ["organizations:read", "features:write"] });
  const read = () => fixture.call("GET", catalog, { token: credentials.token });
  const update = (token: string | null, version: string | null, body: unknown = { defaultEnabled: true }) =>
    fixture.call("PATCH", `${catalog}/default`, { token, body, headers: version === null ? {} : { "if-match": version } });
  return { fixture, credentials, read, update };
}

describe.each(BACKENDS)("feature defaults over %s", (backend) => {
  it("uses the current ETag, audits the caller, and refuses a repeat with the old ETag", async () => {
    const { fixture, credentials, read, update } = await start(backend);
    const original = await read();
    expect(original.status).toBe(200);
    expect(original.headers.get("etag")).toBe(`"${original.body.version}"`);
    expect(original.body).toEqual({
      key: "legacy_exports", name: "Legacy exports", defaultEnabled: false, version: expect.any(Number),
      reason: "Retired on 2026-10-01; use the new export instead.", updatedAt: expect.any(String),
    });
    const updated = await update(credentials.token, original.headers.get("etag"));
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ key: "legacy_exports", name: "Legacy exports", defaultEnabled: true, version: expect.any(Number) });
    expect(updated.headers.get("etag")).toBe(`"${updated.body.version}"`);
    expect(updated.body.version).toBeGreaterThan(original.body.version);

    const retry = await update(credentials.token, original.headers.get("etag"), { defaultEnabled: false });
    expect(retry.status).toBe(412);
    expect(retry.body.code).toBe("feature_definition_version_conflict");
    expect((await read()).body).toEqual(updated.body);
    const entries = (await fixture.backend.storage.auditLogs.listRecent({ limit: 50 })).filter((entry) => entry.action === "feature.default_changed");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor: { provider: "uniora-api", subject: credentials.clientId },
      target: { type: "feature", id: "legacy_exports" },
      metadata: { defaultEnabled: true, version: updated.body.version, via: { apiClientId: credentials.clientId } },
    });
  });

  it("requires a deployment-wide write scope and a valid precondition", async () => {
    const { fixture, credentials, read, update } = await start(backend);
    const original = await read();
    const etag = original.headers.get("etag");
    const readOnly = await fixture.issue({ scopes: ["organizations:read"] });
    const restricted = await fixture.issue({ scopes: ["features:write"], organizations: ["org_acme"] });
    expect((await update(null, etag)).status).toBe(401);
    expect((await update(readOnly.token, etag)).status).toBe(403);
    expect((await update(restricted.token, etag)).status).toBe(403);
    expect((await update(credentials.token, null)).status).toBe(400);
    expect((await update(credentials.token, "*")).status).toBe(400);
    expect((await update(credentials.token, etag, { defaultEnabled: "yes" })).status).toBe(400);
    expect((await update(credentials.token, etag, { defaultEnabled: true, name: "No" })).status).toBe(400);
    expect((await fixture.call("GET", "/v1/features/missing", { token: credentials.token })).status).toBe(404);
    const missing = await fixture.call("PATCH", "/v1/features/missing/default", {
      token: credentials.token, headers: { "if-match": etag! }, body: { defaultEnabled: true },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("feature_unknown");
    expect((await read()).body).toEqual(original.body);
  });
});

it("keeps the existing catalog available when a custom backend has no guarded defaults", async () => {
  const fixture = await startFixture("memory", {}, ({ storage, credentials }) => {
    const features = { ...storage.features };
    delete features.findByKey;
    delete features.setDefault;
    return { storage: { ...storage, features }, credentials };
  });
  fixtures.push(fixture);
  const { token } = await fixture.issue({ scopes: ["organizations:read", "features:write"] });
  expect((await fixture.call("GET", "/v1/features", { token })).status).toBe(200);
  const get = await fixture.call("GET", catalog, { token });
  expect(get.status).toBe(501);
  expect(get.body.code).toBe("feature_defaults_unsupported");
  const patch = await fixture.call("PATCH", `${catalog}/default`, { token, headers: { "if-match": '"1"' }, body: { defaultEnabled: true } });
  expect(patch.status).toBe(501);
  expect(patch.body.code).toBe("feature_defaults_unsupported");
});
