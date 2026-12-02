import { afterEach, describe, expect, it } from "vitest";
import { BACKENDS, startFixture } from "./test-support/harness.js";
import type { BackendName, Fixture } from "./test-support/harness.js";

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()!.stop();
});
async function start(name: BackendName, options?: Parameters<typeof startFixture>[1]) {
  const f = await startFixture(name, options);
  open.push(f);
  const { token } = await f.issue();
  const call = (method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; actor?: string; token?: string } = {}) => f.call(method, path, { token, ...init });
  return { f, token, call };
}
const ORG = "/v1/organizations/org_acme";
const tokenOf = (acceptUrl: string) => acceptUrl.split("/").at(-1)!;

describe.each(BACKENDS)("invitation routes over %s", (backend) => {
  it("invites, previews, accepts, and gives the roles the inviter could give", async () => {
    const { f, call } = await start(backend);
    const invited = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "New.Person@Example.com", roleIds: ["role_viewer"] } });
    expect(invited.status).toBe(201);
    expect(invited.body.invitation).toMatchObject({ email: "new.person@example.com", roleIds: ["role_viewer"], status: "pending", invitedBy: { subject: "mgr" } });
    expect(invited.body.delivery).toMatchObject({ status: "skipped" });
    const token = tokenOf(invited.body.acceptUrl);

    const preview = await call("POST", "/v1/invitations/preview", { body: { token } });
    expect(preview.body).toMatchObject({ organizationName: "Acme", email: "new.person@example.com", roleNames: ["Viewer"] });

    const wrongEmail = await call("POST", "/v1/invitations/accept", { body: { token, identity: { subject: "newbie" }, verifiedEmail: "someone.else@example.com" } });
    expect(wrongEmail.status).toBe(400);
    expect(wrongEmail.body.code).toBe("invalid_invitation");

    const accepted = await call("POST", "/v1/invitations/accept", { body: { token, identity: { subject: "newbie" }, verifiedEmail: "new.person@example.com" } });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ roleIds: ["role_viewer"], rolesSkipped: [], alreadyMember: false, invitation: { status: "accepted" } });

    const check = await f.call("POST", "/v1/check", { token: (await f.issue()).token, body: { identity: { subject: "newbie" }, organizationId: "org_acme", permission: "reports.read" } });
    expect(check.body.allowed).toBe(true);

    // The link works once: now it is the same dead end as any unknown token.
    const again = await call("POST", "/v1/invitations/accept", { body: { token, identity: { subject: "newbie" }, verifiedEmail: "new.person@example.com" } });
    expect(again.body.code).toBe("invalid_invitation");
    const unknown = await call("POST", "/v1/invitations/preview", { body: { token: "x".repeat(43) } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("invalid_invitation");
  });

  it("applies the anti-escalation rules to the inviter", async () => {
    const { call } = await start(backend);
    expect((await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "a@example.com", roleIds: ["role_owner"] } })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", `${ORG}/invitations`, { actor: "ana", body: { email: "a@example.com", roleIds: ["role_viewer"] } })).body.code).toBe("forbidden");
  });

  it("makes a retry safe with an Idempotency-Key", async () => {
    const { call } = await start(backend);
    const body = { email: "retry@example.com", roleIds: ["role_viewer"] };
    const first = await call("POST", `${ORG}/invitations`, { actor: "mgr", body, headers: { "idempotency-key": "signup-42" } });
    const second = await call("POST", `${ORG}/invitations`, { actor: "mgr", body, headers: { "idempotency-key": "signup-42" } });
    expect(second.body.replayed).toBe(true);
    expect(second.body.acceptUrl).toBeNull();
    expect(second.body.invitation.id).toBe(first.body.invitation.id);
    const different = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { ...body, email: "other@example.com" }, headers: { "idempotency-key": "signup-42" } });
    expect(different.status).toBe(409);
    expect(different.body.code).toBe("invitation_idempotency_conflict");
    expect((await call("POST", `${ORG}/invitations`, { actor: "mgr", body, headers: { "idempotency-key": "bad key!" } })).status).toBe(400);
  });

  it("resends with a new link that kills the old one, and revokes", async () => {
    const { call } = await start(backend);
    const invited = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "r@example.com", roleIds: ["role_viewer"] } });
    const id = invited.body.invitation.id as string;
    const resent = await call("POST", `${ORG}/invitations/${id}/resend`, { actor: "mgr", body: {} });
    expect(resent.status).toBe(200);
    const newToken = tokenOf(resent.body.acceptUrl);
    expect((await call("POST", "/v1/invitations/preview", { body: { token: tokenOf(invited.body.acceptUrl) } })).status).toBe(404);
    expect((await call("POST", "/v1/invitations/preview", { body: { token: newToken } })).status).toBe(200);

    const revoked = await call("DELETE", `${ORG}/invitations/${id}`, { actor: "mgr" });
    expect(revoked.body.status).toBe("revoked");
    expect((await call("POST", "/v1/invitations/preview", { body: { token: newToken } })).status).toBe(404);
    const cross = await call("DELETE", `/v1/organizations/org_globex/invitations/${id}`, { actor: "mgr" });
    expect(cross.status).toBe(404);
    expect(cross.body.code).toBe("invitation_not_found");
  });

  it("sends a revoked invitation again as a new invitation, and says clearly when it cannot", async () => {
    const { call } = await start(backend);
    const invited = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "back@example.com", roleIds: ["role_viewer"] } });
    const id = invited.body.invitation.id as string;
    expect((await call("DELETE", `${ORG}/invitations/${id}`, { actor: "mgr" })).body.status).toBe("revoked");

    const resent = await call("POST", `${ORG}/invitations/${id}/resend`, { actor: "mgr", body: {} });
    expect(resent.status).toBe(200);
    expect(resent.body.invitation).toMatchObject({ email: "back@example.com", roleIds: ["role_viewer"], status: "pending", invitedBy: { subject: "mgr" } });
    expect(resent.body.invitation.id).not.toBe(id);
    // The old link stays dead, the new one works.
    expect((await call("POST", "/v1/invitations/preview", { body: { token: tokenOf(invited.body.acceptUrl) } })).status).toBe(404);
    const token = tokenOf(resent.body.acceptUrl);
    expect((await call("POST", "/v1/invitations/preview", { body: { token } })).status).toBe(200);

    // A second resend of the revoked one would be a second pending invitation for the address.
    const duplicate = await call("POST", `${ORG}/invitations/${id}/resend`, { actor: "mgr", body: {} });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("invitation_duplicate_pending");

    // Same gate as inviting.
    await call("DELETE", `${ORG}/invitations/${resent.body.invitation.id}`, { actor: "mgr" });
    expect((await call("POST", `${ORG}/invitations/${id}/resend`, { actor: "ana", body: {} })).body.code).toBe("forbidden");

    // An accepted invitation is a member already: a distinct, typed answer.
    const fresh = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "done@example.com", roleIds: ["role_viewer"] } });
    await call("POST", "/v1/invitations/accept", { body: { token: tokenOf(fresh.body.acceptUrl), identity: { subject: "done" }, verifiedEmail: "done@example.com" } });
    const accepted = await call("POST", `${ORG}/invitations/${fresh.body.invitation.id}/resend`, { actor: "mgr", body: {} });
    expect(accepted.status).toBe(409);
    expect(accepted.body.code).toBe("invitation_already_accepted");
  });

  it("does not return the secret link unless the server is told to", async () => {
    const { call } = await start(backend, { invitations: { acceptUrl: (t: string) => `https://app.test/invite/${t}` } });
    const invited = await call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "q@example.com", roleIds: ["role_viewer"] } });
    expect(invited.status).toBe(201);
    expect(invited.body.acceptUrl).toBeUndefined();
    expect(invited.text).not.toContain("app.test/invite");
  });

  it("answers 501 when invitations are not configured, and keeps the public routes to clients that reach every organization", async () => {
    const plain = await start(backend, { invitations: undefined });
    expect((await plain.call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email: "a@example.com", roleIds: ["role_viewer"] } })).body.code).toBe("invitations_not_configured");
    expect((await plain.call("POST", "/v1/invitations/preview", { body: { token: "x".repeat(43) } })).status).toBe(501);

    const { f, call } = await start(backend);
    const limited = (await f.issue({ organizations: ["org_acme"] })).token;
    for (const path of ["/v1/invitations/preview", "/v1/invitations/accept"]) {
      const response = await call("POST", path, { token: limited, body: { token: "x".repeat(43), identity: { subject: "z" }, verifiedEmail: "z@example.com" } });
      expect(response.status, path).toBe(403);
    }
  });
});

describe.each(BACKENDS)("seats over %s", (backend) => {
  const invite = (call: Awaited<ReturnType<typeof start>>["call"], email: string) => call("POST", `${ORG}/invitations`, { actor: "mgr", body: { email, roleIds: ["role_viewer"] } });
  const withLimit = (limit: number | null) => async (b: Parameters<Extract<NonNullable<Parameters<typeof startFixture>[1]>, Function>>[0]) => {
    await b.storage.entitlements.setLimit("org_acme", "seats", limit);
    return {};
  };

  it("shows what is taken, refuses an invitation when no seat is free and frees seats by itself", async () => {
    // Acme holds four members (owner, manager, Ana and Bob): a limit of 6 leaves two seats.
    const { call } = await start(backend, withLimit(6));
    expect((await call("GET", `${ORG}/seats`)).body).toEqual({
      organizationId: "org_acme",
      entitlement: "seats",
      limit: 6,
      source: "override",
      members: 4,
      invitations: 0,
      used: 4,
      remaining: 2,
      full: false,
      capped: false,
    });

    const ana = await invite(call, "one@example.com");
    expect(ana.status).toBe(201);
    expect((await invite(call, "two@example.com")).status).toBe(201);
    const refused = await invite(call, "three@example.com");
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("seats_exceeded");
    expect((await call("GET", `${ORG}/seats`)).body).toMatchObject({ invitations: 2, used: 6, remaining: 0, full: true });

    // Sending a revoked invitation again creates a new one, which needs a seat; revoking frees the seat.
    await call("DELETE", `${ORG}/invitations/${ana.body.invitation.id}`, { actor: "mgr" });
    expect((await call("GET", `${ORG}/seats`)).body).toMatchObject({ invitations: 1, remaining: 1, full: false });
    expect((await invite(call, "three@example.com")).status).toBe(201);
    const again = await call("POST", `${ORG}/invitations/${ana.body.invitation.id}/resend`, { actor: "mgr", body: {} });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("seats_exceeded");

    // Removing a member frees the seat as well.
    expect((await call("DELETE", `${ORG}/members/mem_bob`, { actor: "mgr" })).status).toBe(200);
    expect((await call("POST", `${ORG}/invitations/${ana.body.invitation.id}/resend`, { actor: "mgr", body: {} })).status).toBe(200);
  });

  it("never counts an unlimited organization as full, and answers 404 / 403 / 401 like every read", async () => {
    const { f, call } = await start(backend);
    expect((await call("GET", "/v1/organizations/org_globex/seats")).body).toMatchObject({ limit: null, source: "default", members: 1, remaining: null, full: false });
    expect((await call("GET", "/v1/organizations/org_ghost/seats")).body.code).toBe("organization_not_found");
    const limited = (await f.issue({ organizations: ["org_globex"] })).token;
    expect((await call("GET", `${ORG}/seats`, { token: limited })).body.code).toBe("organization_not_found");
    const noScope = (await f.issue({ scopes: ["invitations:write"] })).token;
    expect((await call("GET", `${ORG}/seats`, { token: noScope })).status).toBe(403);
    expect((await f.call("GET", `${ORG}/seats`, { token: null })).status).toBe(401);
  });

  it("answers 501 when the server does not count seats, and still invites", async () => {
    const { call } = await start(backend, { invitations: { acceptUrl: (t: string) => `https://app.test/invite/${t}`, includeAcceptUrl: true } });
    const response = await call("GET", `${ORG}/seats`);
    expect(response.status).toBe(501);
    expect(response.body.code).toBe("seats_not_configured");
    expect((await invite(call, "free@example.com")).status).toBe(201);
  });

  it("answers 500, never a refusal in the caller's name, when the entitlement the server counts with was never defined", async () => {
    const { call } = await start(backend, async (b) => {
      await b.storage.entitlements.undefine("seats");
      return {};
    });
    expect((await invite(call, "a@example.com")).status).toBe(500);
    expect((await call("GET", `${ORG}/seats`)).status).toBe(500);
  });
});
