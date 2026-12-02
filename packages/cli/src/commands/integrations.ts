import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registerIntegrationPermissions } from "@uniora/core";
import type { IntegrationStorage, RegisterEventInput, RegisterScopeInput } from "@uniora/core";
import { UsageError, type OptionSpec } from "../cli/args.js";
import { JSON_SPEC, type CommonOptions } from "../cli/common.js";
import { emit, failReport, type Report } from "../cli/output.js";
import { loadConfig } from "../config/loader.js";
import { openDriver } from "../database/open.js";

export const INTEGRATIONS_SPEC: OptionSpec = { ...JSON_SPEC, "retire-missing": "boolean" };

export interface IntegrationsOptions extends CommonOptions {
  /** `sync`: retira lo que el archivo ya no declara (nunca borra: las claves que lo tengan lo conservan). */
  readonly retireMissing?: boolean;
}

export function integrationsOptionsFromFlags(flags: Record<string, unknown>, common: CommonOptions): IntegrationsOptions {
  return { ...common, ...(flags["retire-missing"] === true ? { retireMissing: true } : {}) };
}

interface CatalogFile {
  readonly scopes: RegisterScopeInput[];
  readonly events: RegisterEventInput[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** El archivo del catálogo: `{ "scopes": [{ key, description, group?, sensitive?, implies?, requiresPermission? }], "events": [{ type, description, group? }] }`. La forma fina la valida el núcleo al registrar. */
export function parseCatalogFile(text: string, source: string): CatalogFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UsageError(`${source} no es JSON válido.`);
  }
  if (!isRecord(parsed)) throw new UsageError(`${source}: debe ser un objeto con "scopes" y "events".`);
  for (const key of Object.keys(parsed)) if (key !== "scopes" && key !== "events") throw new UsageError(`${source}: "${key}" no existe (solo "scopes" y "events").`);
  const scopes = parsed.scopes ?? [];
  const events = parsed.events ?? [];
  if (!Array.isArray(scopes) || !Array.isArray(events)) throw new UsageError(`${source}: "scopes" y "events" son listas.`);
  const known = { scopes: new Set(["key", "description", "group", "sensitive", "implies", "requiresPermission"]), events: new Set(["type", "description", "group"]) };
  for (const [name, list, fields] of [["scopes", scopes, known.scopes], ["events", events, known.events]] as const) {
    list.forEach((item, index) => {
      if (!isRecord(item)) throw new UsageError(`${source}: ${name}[${index}] debe ser un objeto.`);
      const unknown = Object.keys(item).find((key) => !fields.has(key));
      if (unknown !== undefined) throw new UsageError(`${source}: ${name}[${index}].${unknown} no existe.`);
    });
  }
  return { scopes: scopes as RegisterScopeInput[], events: events as RegisterEventInput[] };
}

/** Los scopes se registran después de los que implican: `implies` debe apuntar a algo que ya existe. Un ciclo lo rechaza el núcleo. */
export function orderByImplication(scopes: readonly RegisterScopeInput[]): RegisterScopeInput[] {
  const byKey = new Map(scopes.map((scope) => [scope.key, scope]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  const out: RegisterScopeInput[] = [];
  const visit = (scope: RegisterScopeInput): void => {
    if (done.has(scope.key) || visiting.has(scope.key)) return;
    visiting.add(scope.key);
    for (const key of scope.implies ?? []) {
      const dependency = byKey.get(key);
      if (dependency) visit(dependency);
    }
    visiting.delete(scope.key);
    done.add(scope.key);
    out.push(scope);
  };
  scopes.forEach(visit);
  return out;
}

async function listAll<T>(page: (after: string | undefined) => Promise<T[]>, keyOf: (item: T) => string): Promise<T[]> {
  const all: T[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await page(after);
    all.push(...rows);
    if (rows.length < 200) return all;
    after = keyOf(rows.at(-1)!);
  }
}

async function sync(integrations: IntegrationStorage, file: CatalogFile, retireMissing: boolean): Promise<{ scopes: number; events: number; retiredScopes: string[]; retiredEvents: string[] }> {
  for (const scope of orderByImplication(file.scopes)) await integrations.scopes.register(scope);
  for (const event of file.events) await integrations.events.register(event);
  const retiredScopes: string[] = [];
  const retiredEvents: string[] = [];
  if (retireMissing) {
    const keep = new Set(file.scopes.map((scope) => scope.key));
    for (const scope of await listAll((after) => integrations.scopes.search({ limit: 200, ...(after !== undefined ? { after } : {}) }), (item) => item.key)) {
      if (!keep.has(scope.key) && scope.deprecatedAt === undefined) {
        await integrations.scopes.retire(scope.key);
        retiredScopes.push(scope.key);
      }
    }
    const keepEvents = new Set(file.events.map((event) => event.type));
    for (const event of await listAll((after) => integrations.events.search({ limit: 200, ...(after !== undefined ? { after } : {}) }), (item) => item.type)) {
      if (!keepEvents.has(event.type) && event.deprecatedAt === undefined) {
        await integrations.events.retire(event.type);
        retiredEvents.push(event.type);
      }
    }
  }
  return { scopes: file.scopes.length, events: file.events.length, retiredScopes, retiredEvents };
}

/**
 * `uniora integrations sync <archivo.json>` declara el catálogo de TU aplicación (scopes y eventos) y registra los permisos
 * `api_keys.*` y `webhooks.*`; es idempotente, así que se corre en cada despliegue. El catálogo no se escribe por la API HTTP a propósito.
 * `uniora integrations list` lo muestra.
 */
export async function runIntegrations(positionals: readonly string[], cwd: string = process.cwd(), options: IntegrationsOptions = {}): Promise<void> {
  const json = options.json === true;
  const [sub, fileArg] = positionals;
  if (sub !== "sync" && sub !== "list") throw new UsageError(`Uso: uniora integrations <sync <archivo.json>|list>${sub ? ` ("${sub}" no existe)` : ""}.`);
  if (sub === "sync" && fileArg === undefined) throw new UsageError("integrations sync necesita el archivo del catálogo: uniora integrations sync integrations.json.");
  if (sub === "list" && fileArg !== undefined) throw new UsageError("integrations list no recibe argumentos.");
  if (sub !== "sync" && options.retireMissing) throw new UsageError("--retire-missing solo se usa con integrations sync.");
  const command = `integrations ${sub}`;

  let file: CatalogFile | undefined;
  if (sub === "sync") {
    const path = resolve(cwd, fileArg!);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new UsageError(`No puedo leer ${fileArg}.`);
    }
    file = parseCatalogFile(text, fileArg!);
  }

  let config;
  try {
    config = await loadConfig(cwd, options);
  } catch (error) {
    emit(failReport(command, "Configuración", error), json);
    return;
  }
  // Se mira primero con una conexión que no puede crear nada; solo `sync` abre otra con escritura, y solo con las migraciones al día.
  let report: Report;
  let target: string | undefined;
  try {
    const looking = await openDriver(config.database, cwd, "inspect");
    let status;
    let listing: Report | undefined;
    try {
      target = looking.target;
      status = await looking.migrationStatus();
      if (status.pending.length === 0 && status.modified.length === 0 && sub === "list") {
        const integrations = looking.integrationStorage();
        const scopes = await listAll((after) => integrations.scopes.search({ limit: 200, ...(after !== undefined ? { after } : {}) }), (item) => item.key);
        const events = await listAll((after) => integrations.events.search({ limit: 200, ...(after !== undefined ? { after } : {}) }), (item) => item.type);
        listing = {
          command,
          checks: [{ name: "Catálogo", severity: "ok", message: `${scopes.length} scope(s) y ${events.length} evento(s)` }],
          data: { target, scopes: scopes.map((s) => ({ key: s.key, group: s.group ?? null, sensitive: s.sensitive, implies: s.implies, requiresPermission: s.requiresPermission ?? null, retired: s.deprecatedAt !== undefined })), events: events.map((e) => ({ type: e.type, group: e.group ?? null, retired: e.deprecatedAt !== undefined })) },
        };
      }
    } finally {
      await looking.close();
    }
    if (status.pending.length > 0 || status.modified.length > 0) {
      report = { command, checks: [{ name: "Migraciones", severity: "fail", message: 'la base no está al día: corre "uniora migrate" primero' }], data: { target } };
    } else if (listing) {
      report = listing;
    } else {
      const writer = await openDriver(config.database, cwd, "write");
      try {
        await registerIntegrationPermissions(writer.storage().permissions, config.server?.integrations?.permissions ?? {});
        const result = await sync(writer.integrationStorage(), file!, options.retireMissing === true);
        const retired = [...result.retiredScopes, ...result.retiredEvents];
        report = { command, checks: [{ name: "Catálogo", severity: "ok", message: `${result.scopes} scope(s) y ${result.events} evento(s) declarados${retired.length > 0 ? ` · retirados: ${retired.join(", ")}` : ""}` }], data: { target, ...result } };
      } finally {
        await writer.close();
      }
    }
  } catch (error) {
    report = { command, checks: [{ name: "Catálogo", severity: "fail", message: error instanceof Error ? error.message : String(error) }], data: { target } };
  }
  emit(report, json);
}
