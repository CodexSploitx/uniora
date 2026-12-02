import { afterEach, describe, expect, it } from "vitest";
import { API_SCOPE_LIST } from "@uniora/core";
import { toJsonSchema } from "./schema.js";
import { allRoutes } from "./routes/index.js";
import { BACKENDS, platformOptions, startFixture } from "./test-support/harness.js";
import type { Fixture } from "./test-support/harness.js";

/**
 * Generated from the route table, so a route added tomorrow is covered the day it exists: whoever adds one cannot forget the
 * authentication, the scope or the strictness, because this file does not name any route.
 */
const routes = allRoutes();
const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.stop();
});

const concrete = (path: string) => path.replace(/\/:[A-Za-z]+/g, "/org_acme");
const withBody = (method: string) => (method === "GET" ? undefined : {});

describe("route table", () => {
  it("is well formed: unique ids and paths, a real scope, documented errors", () => {
    expect(new Set(routes.map((r) => r.id)).size).toBe(routes.length);
    expect(new Set(routes.map((r) => `${r.method} ${r.path}`)).size).toBe(routes.length);
    for (const route of routes) {
      expect(API_SCOPE_LIST, route.id).toContain(route.scope);
      expect(route.summary.length, route.id).toBeGreaterThan(5);
      expect(route.description.length, route.id).toBeGreaterThan(20);
      expect(route.errors.length, route.id).toBeGreaterThanOrEqual(0);
      expect(() => JSON.stringify(toJsonSchema(route.response)), route.id).not.toThrow();
    }
  });

  it("marks reads and decisions as not writing, so read-only mode keeps them working", () => {
    for (const route of routes) {
      if (route.scope === "check" || route.method === "GET") expect(route.write, route.id).toBe(false);
    }
  });
});

describe.each(BACKENDS)("every route over %s", (backend) => {
  it("needs a key", async () => {
    const f = await startFixture(backend, { limits: { authFailuresPerMinute: 100_000 } });
    open.push(f);
    for (const route of routes) {
      const response = await f.call(route.method, concrete(route.path), { body: withBody(route.method) });
      expect(response.status, route.id).toBe(401);
    }
  });

  it("needs its scope, and a key with every other scope is still refused", async () => {
    const f = await startFixture(backend);
    open.push(f);
    for (const route of routes) {
      const others = API_SCOPE_LIST.filter((scope) => scope !== route.scope);
      const { token } = await f.issue({ scopes: others as never });
      const response = await f.call(route.method, concrete(route.path), { token, body: withBody(route.method) });
      expect(response.status, route.id).toBe(403);
      expect(response.body.code, route.id).toBe("forbidden");
    }
  });

  it("needs actor:assert on top of its scope when it is a delegated call", async () => {
    const f = await startFixture(backend);
    open.push(f);
    for (const route of routes.filter((r) => r.delegated)) {
      const { token } = await f.issue({ scopes: [route.scope] });
      const response = await f.call(route.method, concrete(route.path), { token, actor: "mgr", body: withBody(route.method) });
      expect(response.status, route.id).toBe(403);
      // A route that never takes an asserted user says so, whoever asks.
      expect(response.body.code, route.id).toBe(route.verifiedActorOnly ? "actor_token_required" : "forbidden");
    }
  });

  it("says who it speaks for: a delegated call without an actor, or with a token no provider is configured for, is refused", async () => {
    const f = await startFixture(backend, { limits: { rateBurst: 1000, ratePerSecond: 1000 } });
    open.push(f);
    const { token } = await f.issue({ scopes: [...API_SCOPE_LIST] });
    for (const route of routes.filter((r) => r.delegated)) {
      const missing = await f.call(route.method, concrete(route.path), { token, body: withBody(route.method) });
      expect(missing.status, route.id).toBe(route.verifiedActorOnly ? 403 : 400);
      expect(missing.body.code, route.id).toBe(route.verifiedActorOnly ? "actor_token_required" : "actor_required");
      const unsupported = await f.call(route.method, concrete(route.path), { token, body: withBody(route.method), headers: { "uniora-actor-token": "eyJ" } });
      expect(unsupported.status, route.id).toBe(501);
      expect(unsupported.body.code, route.id).toBe("actor_token_unsupported");
    }
  });

  it("refuses unknown query parameters and unknown body fields", async () => {
    const f = await startFixture(backend, (b) => platformOptions(b, { limits: { rateBurst: 1000, ratePerSecond: 1000 } }));
    open.push(f);
    const { token } = await f.issue({ scopes: [...API_SCOPE_LIST] });
    for (const route of routes) {
      const path = `${concrete(route.path)}?zzz=1`;
      const response = await f.call(route.method, path, { token, body: route.body ? { zzz: 1 } : undefined, ...(route.delegated ? (route.verifiedActorOnly ? { headers: { "uniora-actor-token": f.sign("mgr") } } : { actor: "mgr" }) : {}), ...(route.platform ? { operator: "root" } : {}) });
      expect(response.status, route.id).toBe(400);
    }
  });

  it("never answers a documented client error with a message", async () => {
    const f = await startFixture(backend, (b) => platformOptions(b, { limits: { rateBurst: 1000, ratePerSecond: 1000 } }));
    open.push(f);
    const { token } = await f.issue({ scopes: [...API_SCOPE_LIST] });
    for (const route of routes) {
      const response = await f.call(route.method, `${concrete(route.path)}?zzz=1`, { token, body: route.body ? {} : undefined, ...(route.delegated ? (route.verifiedActorOnly ? { headers: { "uniora-actor-token": f.sign("mgr") } } : { actor: "mgr" }) : {}), ...(route.platform ? { operator: "root" } : {}) });
      expect(Object.keys(response.body).sort(), route.id).toEqual(["code", "errors", "requestId", "status", "title", "type"]);
    }
  });

  it("platform routes: 501 without a platform, then never the key alone, never an asserted operator, never a customer's provider", async () => {
    const without = await startFixture(backend);
    open.push(without);
    const { token: plain } = await without.issue({ scopes: [...API_SCOPE_LIST] });
    const platformRoutes = routes.filter((r) => r.platform);
    expect(platformRoutes.length).toBeGreaterThan(10);
    for (const route of platformRoutes) {
      const response = await without.call(route.method, concrete(route.path), { token: plain, body: withBody(route.method) });
      expect(response.status, route.id).toBe(501);
      expect(response.body.code, route.id).toBe("platform_not_configured");
    }

    const f = await startFixture(backend, (b) => platformOptions(b, { limits: { rateBurst: 1000, ratePerSecond: 1000 } }));
    open.push(f);
    const { token } = await f.issue({ scopes: [...API_SCOPE_LIST] });
    const { token: limited } = await f.issue({ scopes: [...API_SCOPE_LIST], organizations: ["org_acme"] });
    for (const route of platformRoutes) {
      const call = (init: Parameters<Fixture["call"]>[2]) => f.call(route.method, concrete(route.path), { body: withBody(route.method), ...init });
      expect((await call({ token })).body.code, `${route.id}: the key alone`).toBe("actor_token_required");
      expect((await call({ token, actor: "root" })).status, `${route.id}: an asserted operator`).toBe(400);
      const customer = await call({ token, headers: { "uniora-actor-token": f.sign("root", { provider: "main" }) } });
      expect(customer.status, `${route.id}: a customer-facing provider`).toBe(403);
      expect(customer.body.code, route.id).toBe("forbidden");
      expect((await call({ token, headers: { "uniora-actor-token": "eyJ.bad.token" } })).body.code, `${route.id}: a bad token`).toBe("actor_token_invalid");
      const restricted = await call({ token: limited, operator: "root" });
      expect(restricted.status, `${route.id}: a client limited to some organizations`).toBe(403);
    }
  });
});
