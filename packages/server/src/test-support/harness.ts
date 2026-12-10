import Database from "better-sqlite3";
import {
  bootstrapPlatform,
  createApiCredentialService,
  createMemoryApiCredentialStorage,
  createMemoryIntegrationStorage,
  createMemoryPlatformStorage,
  createMemoryWebhookStorage,
  createMemoryStorage,
  createOrganizationWithOwner,
  registerIntegrationPermissions,
} from "@uniora/core";
import type { ApiCredentialStorage, ApiScope, IntegrationStorage, PlatformStorage, UnioraStorage, WebhookStorage } from "@uniora/core";
import { Pool } from "pg";
import { applyMigrations as applyPostgresMigrations, createPostgresApiCredentialStorage, createPostgresIntegrationStorage, createPostgresPlatformStorage, createPostgresStorage, createPostgresWebhookStorage } from "@uniora/postgres";
import { applyMigrations, createSqliteApiCredentialStorage, createSqliteIntegrationStorage, createSqlitePlatformStorage, createSqliteStorage, createSqliteWebhookStorage } from "@uniora/sqlite";
import { createJsonLogger, createUnioraServer, silentLogger } from "../index.js";
import type { LogEntry, RunningServer, UnioraServerOptions } from "../index.js";
import { nowSeconds, signJwt, testKey } from "./jwt.js";

export const OPERATOR = { provider: "uniora-studio", subject: "tests" };
export const ALL_SCOPES: ApiScope[] = [
  "check",
  "organizations:read",
  "organizations:create",
  "organizations:delete",
  "profiles:write",
  "features:write",
  "members:write",
  "roles:write",
  "teams:write",
  "policies:write",
  "invitations:write",
  "audit:read",
  "actor:verified",
  "actor:assert",
  "platform:admin",
  "integrations:read",
  "integrations:write",
  "events:publish",
  "organization-keys:verify",
];

export type BackendName = "memory" | "sqlite" | "postgres";

/** The backends the suites run on: Postgres too when `TEST_DATABASE_URL` points at a database that may be truncated. */
export const BACKENDS: readonly BackendName[] = process.env.TEST_DATABASE_URL ? ["memory", "sqlite", "postgres"] : ["memory", "sqlite"];

let pool: Pool | undefined;
let migrated = false;
export async function closePools(): Promise<void> {
  const current = pool;
  pool = undefined;
  migrated = false;
  await current?.end();
}

export interface Backend {
  readonly storage: UnioraStorage;
  readonly credentials: ApiCredentialStorage;
  readonly platform: PlatformStorage;
  readonly webhooks: WebhookStorage;
  readonly integrations: IntegrationStorage;
  close(): void;
}

export async function createBackend(name: BackendName): Promise<Backend> {
  if (name === "postgres") {
    pool ??= new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    if (!migrated) {
      await applyPostgresMigrations(pool);
      migrated = true;
    }
    const tables = await pool.query<{ name: string }>(
      "select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname in ('uniora', 'uniora_api', 'uniora_platform', 'uniora_webhooks') and tablename <> 'schema_migrations'",
    );
    if (tables.rows.length > 0) await pool.query(`truncate table ${tables.rows.map((row) => row.name).join(", ")} cascade`);
    return { storage: createPostgresStorage(pool), credentials: createPostgresApiCredentialStorage(pool), platform: createPostgresPlatformStorage(pool), webhooks: createPostgresWebhookStorage(pool), integrations: createPostgresIntegrationStorage(pool), close() {} };
  }
  if (name === "memory") {
    const storage = createMemoryStorage();
    return { storage, credentials: createMemoryApiCredentialStorage(), platform: createMemoryPlatformStorage({ auditLogs: storage.auditLogs }), webhooks: createMemoryWebhookStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations }), integrations: createMemoryIntegrationStorage({ auditLogs: storage.auditLogs, organizations: storage.organizations }), close() {} };
  }
  const db = new Database(":memory:");
  applyMigrations(db);
  return { storage: createSqliteStorage(db), credentials: createSqliteApiCredentialStorage(db), platform: createSqlitePlatformStorage(db), webhooks: createSqliteWebhookStorage(db), integrations: createSqliteIntegrationStorage(db), close: () => db.close() };
}

/** An organization "acme" with an owner, a viewer role with `reports.read` and two members, and one more organization "globex". */
export async function seed(storage: UnioraStorage): Promise<void> {
  for (const key of ["reports.read", "vehicles.delete", "members.roles.manage", "members.invite", "members.block", "members.remove", "roles.manage", "teams.manage", "teams.members.add", "teams.members.remove", "teams.members.manage", "policies.read", "policies.manage", "policies.activate"]) {
    await storage.permissions.register({ key });
  }
  // A feature the operator switched off for everyone, with the reason organizations are told.
  await storage.features.register({ key: "legacy_exports", name: "Legacy exports", defaultEnabled: true });
  await storage.features.disableEverywhere("legacy_exports", { reason: "Retired on 2026-10-01; use the new export instead." });
  await createOrganizationWithOwner(storage, {
    organizationId: "org_acme",
    organizationName: "Acme",
    ownerRoleId: "role_owner",
    membershipId: "mem_owner",
    ownerIdentity: { provider: "main", subject: "owner" },
  });
  await storage.roles.create({ id: "role_viewer", organizationId: "org_acme", name: "Viewer", permissionKeys: ["reports.read"] });
  await storage.roles.create({
    id: "role_manager",
    organizationId: "org_acme",
    name: "Manager",
    permissionKeys: ["members.roles.manage", "members.invite", "members.block", "members.remove", "roles.manage", "reports.read", "teams.manage", "teams.members.add", "teams.members.remove", "teams.members.manage", "policies.read", "policies.manage", "policies.activate"],
  });
  await storage.memberships.create({ id: "mem_mgr", organizationId: "org_acme", identity: { provider: "main", subject: "mgr" }, roleIds: ["role_manager"] });
  await storage.memberships.create({ id: "mem_ana", organizationId: "org_acme", identity: { provider: "main", subject: "ana" }, roleIds: ["role_viewer"] });
  await storage.memberships.create({ id: "mem_bob", organizationId: "org_acme", identity: { provider: "main", subject: "bob" } });
  // The seats of an organization: Acme has room for 25 people (its own limit), any other organization follows the default (unlimited).
  await storage.entitlements.define({ key: "seats", name: "Seats", defaultLimit: null });
  await storage.entitlements.setLimit("org_acme", "seats", 25);
  await createOrganizationWithOwner(storage, {
    organizationId: "org_globex",
    organizationName: "Globex",
    ownerRoleId: "role_globex_owner",
    membershipId: "mem_globex_owner",
    ownerIdentity: { provider: "main", subject: "globex-owner" },
  });
}

export interface Fixture {
  readonly backend: Backend;
  readonly server: RunningServer;
  readonly logs: LogEntry[];
  /** Creates a client and a key; returns the key to send as `Authorization: Bearer`. */
  issue(input?: { name?: string; scopes?: ApiScope[]; organizations?: "*" | string[]; id?: string }): Promise<{ token: string; clientId: string; keyId: string }>;
  /** A signed token of the staff identity provider (`staff`) for `subject`, or of the customer-facing one (`main`). */
  sign(subject: string, options?: { provider?: "staff" | "main" | "machine"; claims?: Record<string, unknown> }): string;
  call(method: string, path: string, init?: { token?: string | null; body?: unknown; raw?: string; headers?: Record<string, string>; actor?: string; operator?: string | { subject: string; claims?: Record<string, unknown> } }): Promise<{ status: number; body: any; headers: Headers; text: string }>;
  stop(): Promise<void>;
}

let counter = 0;

/** The two identity providers the platform tests use: customers' (`main`) and staff's (`staff`), each with its own issuer and key. */
export const IDP = {
  main: { key: testKey("rsa", "main-key-1"), issuer: "https://idp.example.com/" },
  staff: { key: testKey("rsa", "staff-key-1"), issuer: "https://staff.example.com/" },
  machine: { key: testKey("rsa", "machine-key-1"), issuer: "https://machines.example.com/" },
} as const;

/** The API client the test machine stands for, with a fixed id so the server can be configured before the client exists. */
export const MACHINE_CLIENT_ID = "apc_machineclient001";
export const MACHINE_SUBJECT = "m2m-billing-app";
export const STAFF_ROOT = { provider: "staff", subject: "root" };

/** Both providers configured, the platform on, and `root` bootstrapped as its first administrator. Pass it as `options` of `startFixture`. */
export async function platformOptions(backend: Backend, extra: Partial<UnioraServerOptions> = {}): Promise<Partial<UnioraServerOptions>> {
  await bootstrapPlatform({ platform: backend.platform, admin: STAFF_ROOT });
  return {
    actorTokens: [
      { provider: "main", issuer: IDP.main.issuer, audience: "uniora", algorithms: ["RS256"], jwks: { keys: [IDP.main.key.publicJwk as never] } },
      { provider: "staff", issuer: IDP.staff.issuer, audience: "uniora", algorithms: ["RS256"], jwks: { keys: [IDP.staff.key.publicJwk as never] }, acrLevels: { "urn:mfa": 2 } },
    ],
    platform: { storage: backend.platform, providers: ["staff"], supportGrantablePermissions: ["reports.read", "members.block"] },
    ...extra,
  };
}

export async function startFixture(
  name: BackendName,
  options: Partial<UnioraServerOptions> | ((backend: Backend) => Promise<Partial<UnioraServerOptions>>) = {},
  wrap?: (backend: Backend) => Pick<UnioraServerOptions, "storage" | "credentials">,
): Promise<Fixture> {
  const backend = await createBackend(name);
  await seed(backend.storage);
  const resolved = typeof options === "function" ? await options(backend) : options;
  const logs: LogEntry[] = [];
  const service = createApiCredentialService({ storage: backend.credentials });
  const server = createUnioraServer({
    ...(wrap ? wrap(backend) : { storage: backend.storage, credentials: backend.credentials }),
    defaultProvider: "main",
    invitations: { acceptUrl: (token: string) => `https://app.test/invite/${token}`, includeAcceptUrl: true, seats: { entitlement: "seats" } },
    logger: createJsonLogger({ minLevel: "debug", write: (line) => void logs.push(JSON.parse(line) as LogEntry) }),
    ...resolved,
  });
  const running = await server.listen({ port: 0 });

  const issue: Fixture["issue"] = async (input = {}) => {
    const client = await service.createClient({
      actor: OPERATOR,
      name: input.name ?? `client-${++counter}`,
      scopes: input.scopes ?? ALL_SCOPES,
      organizations: input.organizations ?? "*",
      ...(input.id ? { id: input.id } : {}),
    });
    const created = await service.createKey({ actor: OPERATOR, clientId: client.id });
    return { token: created.token, clientId: client.id, keyId: created.key.id };
  };

  const sign: Fixture["sign"] = (subject, signOptions = {}) => {
    const idp = IDP[signOptions.provider ?? "main"];
    return signJwt(
      { iss: idp.issuer, aud: signOptions.provider === "machine" ? "uniora-api" : "uniora", sub: subject, iat: nowSeconds() - 5, exp: nowSeconds() + 300, ...signOptions.claims },
      idp.key.privateKey,
      { alg: "RS256", kid: idp.key.publicJwk.kid as string },
    );
  };

  const call: Fixture["call"] = async (method, path, init = {}) => {
    const headers: Record<string, string> = { ...init.headers };
    if (init.token !== null && init.token !== undefined) headers.authorization = `Bearer ${init.token}`;
    if (init.actor !== undefined) headers["uniora-actor-subject"] = encodeURIComponent(init.actor);
    if (init.operator !== undefined) {
      const who = typeof init.operator === "string" ? { subject: init.operator } : init.operator;
      headers["uniora-actor-token"] = sign(who.subject, { provider: "staff", claims: { auth_time: nowSeconds() - 30, amr: ["pwd", "mfa"], ...who.claims } });
    }
    let body: string | undefined;
    if (init.raw !== undefined) body = init.raw;
    else if (init.body !== undefined) body = JSON.stringify(init.body);
    if (body !== undefined && !("content-type" in headers)) headers["content-type"] = "application/json";
    const response = await fetch(`${running.url}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed, headers: response.headers, text };
  };

  return {
    backend,
    server: running,
    logs,
    issue,
    sign,
    call,
    async stop() {
      await running.close(1000);
      backend.close();
    },
  };
}

export { silentLogger };

/** The customer's OAuth server as a machine-token provider: `m2m-billing-app` is the API client `MACHINE_CLIENT_ID`. */
export function machineOptions(extra: Partial<UnioraServerOptions> = {}): Partial<UnioraServerOptions> {
  return {
    machineTokens: [
      {
        provider: "machines",
        issuer: IDP.machine.issuer,
        audience: "uniora-api",
        algorithms: ["RS256"],
        jwks: { keys: [IDP.machine.key.publicJwk as never] },
        clients: { [MACHINE_SUBJECT]: MACHINE_CLIENT_ID },
        allowUnscopedTokens: true,
      },
    ],
    ...extra,
  };
}

/** The integrations of an application: its catalog (two scopes, two events), the four permissions registered, keys that start with `acme_live_`. Pass it (awaited) as `options` of `startFixture`. */
export async function integrationsOptions(backend: Backend, extra: Partial<NonNullable<UnioraServerOptions["integrations"]>> = {}, more: Partial<UnioraServerOptions> = {}): Promise<Partial<UnioraServerOptions>> {
  await registerIntegrationPermissions(backend.storage.permissions);
  await backend.integrations.scopes.register({ key: "invoices:read", description: "Read invoices", group: "Billing" });
  await backend.integrations.scopes.register({ key: "invoices:write", description: "Create and edit invoices", group: "Billing", sensitive: true, implies: ["invoices:read"] });
  await backend.integrations.events.register({ type: "invoice.paid", description: "An invoice was paid", group: "Billing" });
  await backend.integrations.events.register({ type: "invoice.created", description: "An invoice was created", group: "Billing" });
  // The endpoints of organizations: the worker is switched off so a test or an example never calls out.
  return { integrations: { storage: backend.integrations, keyPrefix: "acme_live_", ...extra }, webhooks: { storage: backend.webhooks, run: false, integrations: { catalog: backend.integrations.events } }, ...more };
}
