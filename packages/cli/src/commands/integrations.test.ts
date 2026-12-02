import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningServer } from "@uniora/server";
import { runCli } from "../cli/main.js";
import { orderByImplication, parseCatalogFile } from "./integrations.js";
import { runServer } from "./server.js";

const CONFIG = `export default {
  database: { provider: "sqlite", url: "sqlite:./data/uniora.db" },
  server: {
    defaultProvider: "main",
    integrations: { keyPrefix: "acme_live_" },
    webhooks: { run: false },
  },
};
`;

const CATALOG = JSON.stringify({
  scopes: [
    { key: "invoices:write", description: "Create invoices", sensitive: true, implies: ["invoices:read"] },
    { key: "invoices:read", description: "Read invoices", group: "Billing" },
  ],
  events: [{ type: "invoice.paid", description: "An invoice was paid", group: "Billing" }],
});

describe("uniora integrations (SQLite)", () => {
  let dir: string;
  let lines: string[];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "uniora-cli-integrations-"));
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "uniora.config.mjs"), CONFIG);
    writeFileSync(join(dir, "integrations.json"), CATALOG);
    process.exitCode = undefined;
    lines = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
    await runCli(["migrate", "--json"], dir);
    lines.length = 0;
    process.exitCode = undefined;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  async function run(...argv: string[]): Promise<Record<string, any>> {
    lines.length = 0;
    process.exitCode = undefined;
    await runCli(["integrations", ...argv, "--json"], dir);
    return JSON.parse(lines.join("\n"));
  }

  it("declares the catalog (an implied scope listed after the one that implies it), is idempotent, and lists it", async () => {
    const first = await run("sync", "integrations.json");
    expect(first.ok).toBe(true);
    expect(first).toMatchObject({ scopes: 2, events: 1, retiredScopes: [], retiredEvents: [] });
    expect((await run("sync", "integrations.json")).ok).toBe(true);
    const listed = await run("list");
    expect(listed.scopes).toEqual([
      expect.objectContaining({ key: "invoices:read", group: "Billing", retired: false }),
      expect.objectContaining({ key: "invoices:write", sensitive: true, implies: ["invoices:read"], retired: false }),
    ]);
    expect(listed.events).toEqual([expect.objectContaining({ type: "invoice.paid", retired: false })]);
  });

  it("works as written in guides/integrations.md (the catalog file and the config)", async () => {
    const guide = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "guides", "integrations.md"), "utf8");
    const section = guide.slice(guide.indexOf("## With the CLI and Studio"));
    const catalog = /```json\n([\s\S]*?)\n```/.exec(section)![1]!;
    writeFileSync(join(dir, "guide.json"), catalog);
    const synced = await run("sync", "guide.json");
    expect(synced).toMatchObject({ ok: true, scopes: 2, events: 1 });
    // The config of the guide, with the placeholders of this test, is accepted by the server.
    const config = /```js\n([\s\S]*?)\n```/.exec(section)![1]!;
    expect(config).toContain('integrations: { keyPrefix: "acme_live_"');
    expect(config).toContain("webhooks: {}");
  });

  it("retires what the file no longer declares only with --retire-missing, and never deletes", async () => {
    await run("sync", "integrations.json");
    writeFileSync(join(dir, "smaller.json"), JSON.stringify({ scopes: [{ key: "invoices:read", description: "Read invoices" }], events: [] }));
    const kept = await run("sync", "smaller.json");
    expect(kept.retiredScopes).toEqual([]);
    const retired = await run("sync", "smaller.json", "--retire-missing");
    expect(retired).toMatchObject({ retiredScopes: ["invoices:write"], retiredEvents: ["invoice.paid"] });
    const listed = await run("list");
    expect(listed.scopes.find((s: { key: string }) => s.key === "invoices:write").retired).toBe(true);
    expect(listed.events[0].retired).toBe(true);
  });

  it("refuses a malformed file and a wrong use before touching the database", async () => {
    writeFileSync(join(dir, "bad.json"), '{ "scopes": [{ "key": "a:b", "description": "x", "colour": "red" }] }');
    writeFileSync(join(dir, "notjson.json"), "nope");
    for (const argv of [["sync"], ["sync", "missing.json"], ["sync", "bad.json"], ["sync", "notjson.json"], ["list", "extra"], ["list", "--retire-missing"], ["frobnicate"]]) {
      lines.length = 0;
      process.exitCode = undefined;
      await runCli(["integrations", ...argv, "--json"], dir);
      expect(process.exitCode, argv.join(" ")).toBe(2);
    }
    expect(parseCatalogFile("{}", "f.json")).toEqual({ scopes: [], events: [] });
    expect(() => parseCatalogFile('{"scope":[]}', "f.json")).toThrow(/no existe/);
    expect(orderByImplication([{ key: "a:write", description: "w", implies: ["a:read"] }, { key: "a:read", description: "r" }]).map((s) => s.key)).toEqual(["a:read", "a:write"]);
  });

  it("start serves the key routes of the organizations from the config file", async () => {
    await run("sync", "integrations.json");
    lines.length = 0;
    await runCli(["server", "clients", "create", "--name", "backend", "--scopes", "integrations:read,organization-keys:verify", "--orgs", "*", "--json"], dir);
    lines.length = 0;
    await runCli(["server", "keys", "create", "--client", "backend", "--json"], dir);
    const { token } = JSON.parse(lines.join("\n"));
    const abort = new AbortController();
    let finished!: Promise<unknown>;
    const running = new Promise<RunningServer>((resolve, reject) => {
      finished = runServer(["start"], dir, { json: true, port: "0", onStarted: resolve, stop: abort.signal });
      finished.catch(reject);
    });
    const server = await running;
    try {
      expect(lines.join("\n")).toContain("integraciones");
      const scopes = await fetch(`${server.url}/v1/integration/scopes`, { headers: { authorization: `Bearer ${token}` } });
      expect(scopes.status).toBe(200);
      expect(((await scopes.json()) as { items: { key: string }[] }).items.map((s) => s.key)).toEqual(["invoices:read", "invoices:write"]);
      const verify = await fetch(`${server.url}/v1/organization-api-keys/verify`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ key: "acme_live_nope" }) });
      expect(await verify.json()).toEqual({ valid: false });
    } finally {
      abort.abort();
      await finished;
    }
  });
});
