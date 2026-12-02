import type {
  EventCatalogRepository,
  EventDefinition,
  RegisterEventInput,
  RegisterScopeInput,
  ScopeCatalogRepository,
  ScopeDefinition,
  SearchEventsOptions,
  SearchScopesOptions,
} from "@uniora/core";
import {
  IntegrationError,
  MAX_INTEGRATION_EVENTS,
  MAX_INTEGRATION_SCOPES,
  assertEventType,
  assertScopeKey,
  assertValidRegisterEvent,
  assertValidRegisterScope,
  assertValidScopeImplications,
  clampCatalogPage,
  scopesImplying,
} from "@uniora/core";
import type { SqliteExecutor } from "../executor.js";
import { jsonList, parseList } from "../json.js";

interface ScopeRow {
  key: string;
  description: string;
  group_name: string | null;
  sensitive: number;
  requires_permission: string | null;
  implies: string;
  deprecated_at: string | null;
  created_at: string;
  updated_at: string;
}
const SCOPE_COLUMNS = "key, description, group_name, sensitive, requires_permission, implies, deprecated_at, created_at, updated_at";
const toScope = (row: ScopeRow): ScopeDefinition => ({
  key: row.key,
  description: row.description,
  ...(row.group_name !== null ? { group: row.group_name } : {}),
  sensitive: row.sensitive === 1,
  ...(row.requires_permission !== null ? { requiresPermission: row.requires_permission } : {}),
  implies: parseList(row.implies).sort(),
  ...(row.deprecated_at ? { deprecatedAt: new Date(row.deprecated_at) } : {}),
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

export function createScopeCatalogRepository(db: SqliteExecutor): ScopeCatalogRepository {
  const graph = async (): Promise<Map<string, string[]>> => {
    const result = await db.query<{ key: string; implies: string }>("select key, implies from uniora_integration_scopes");
    return new Map(result.rows.map((row) => [row.key, parseList(row.implies)]));
  };

  return {
    async register(input: RegisterScopeInput) {
      const valid = assertValidRegisterScope(input);
      return db.atomic(async () => {
        const existing = await db.query("select 1 from uniora_integration_scopes where key = ?1", [valid.key]);
        if (existing.rowCount === 0) {
          const total = await db.query<{ n: number }>("select count(*) as n from uniora_integration_scopes");
          if (Number(total.rows[0]!.n) >= MAX_INTEGRATION_SCOPES) {
            throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_SCOPES} scopes.`, "integration_catalog_limit");
          }
        }
        assertValidScopeImplications(await graph(), valid.key, valid.implies);
        const result = await db.query<ScopeRow>(
          `insert into uniora_integration_scopes (key, description, group_name, sensitive, requires_permission, implies, created_at, updated_at)
           values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
           on conflict (key) do update set
             description = excluded.description, group_name = excluded.group_name, sensitive = excluded.sensitive,
             requires_permission = excluded.requires_permission, implies = excluded.implies,
             deprecated_at = null, updated_at = excluded.updated_at
           returning ${SCOPE_COLUMNS}`,
          [valid.key, valid.description, valid.group ?? null, valid.sensitive, valid.requiresPermission ?? null, jsonList(valid.implies), new Date()],
        );
        return toScope(result.rows[0]!);
      });
    },

    async retire(key: string) {
      assertScopeKey(key);
      const now = new Date();
      const result = await db.query<ScopeRow>(
        `update uniora_integration_scopes set
           updated_at = case when deprecated_at is null then ?2 else updated_at end,
           deprecated_at = coalesce(deprecated_at, ?2)
         where key = ?1 returning ${SCOPE_COLUMNS}`,
        [key, now],
      );
      if (!result.rows[0]) throw new IntegrationError(`Unknown scope "${key}".`, "integration_scope_unknown");
      return toScope(result.rows[0]);
    },

    async unregister(key: string) {
      assertScopeKey(key);
      return db.atomic(async () => {
        if ((await db.query("select 1 from uniora_integration_scopes where key = ?1", [key])).rowCount === 0) return false;
        const dependents = scopesImplying(await graph(), key);
        if (dependents.length > 0) throw new IntegrationError(`The scope "${key}" is still implied by ${dependents.join(", ")}.`, "integration_has_dependents");
        if ((await db.query("select 1 from uniora_organization_key_scopes where scope = ?1 limit 1", [key])).rowCount > 0) {
          throw new IntegrationError(`A key still holds the scope "${key}".`, "integration_in_use");
        }
        await db.query("delete from uniora_integration_scopes where key = ?1", [key]);
        return true;
      });
    },

    async findByKey(key: string) {
      const result = await db.query<ScopeRow>(`select ${SCOPE_COLUMNS} from uniora_integration_scopes where key = ?1`, [key]);
      return result.rows[0] ? toScope(result.rows[0]) : null;
    },

    async findMany(keys: readonly string[]) {
      if (keys.length > 100) throw new IntegrationError("Ask for at most 100 scopes at once.", "integration_invalid");
      if (keys.length === 0) return [];
      const result = await db.query<ScopeRow>(`select ${SCOPE_COLUMNS} from uniora_integration_scopes where key in (select value from json_each(?1)) order by key`, [jsonList(keys)]);
      return result.rows.map(toScope);
    },

    async search(options: SearchScopesOptions = {}) {
      const result = await db.query<ScopeRow>(
        `select ${SCOPE_COLUMNS} from uniora_integration_scopes
         where (?1 is null or group_name = ?1) and (?2 is null or key > ?2)
         order by key limit ?3`,
        [options.group ?? null, options.after ?? null, clampCatalogPage(options.limit)],
      );
      return result.rows.map(toScope);
    },

    async count(options: Pick<SearchScopesOptions, "group"> = {}) {
      const result = await db.query<{ n: number }>("select count(*) as n from uniora_integration_scopes where (?1 is null or group_name = ?1)", [options.group ?? null]);
      return Number(result.rows[0]!.n);
    },

    implicationGraph: graph,
  };
}

interface EventRow {
  type: string;
  description: string;
  group_name: string | null;
  deprecated_at: string | null;
  created_at: string;
  updated_at: string;
}
const EVENT_COLUMNS = "type, description, group_name, deprecated_at, created_at, updated_at";
const toEvent = (row: EventRow): EventDefinition => ({
  type: row.type,
  description: row.description,
  ...(row.group_name !== null ? { group: row.group_name } : {}),
  ...(row.deprecated_at ? { deprecatedAt: new Date(row.deprecated_at) } : {}),
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

export function createEventCatalogRepository(db: SqliteExecutor): EventCatalogRepository {
  return {
    async register(input: RegisterEventInput) {
      const valid = assertValidRegisterEvent(input);
      return db.atomic(async () => {
        if ((await db.query("select 1 from uniora_integration_events where type = ?1", [valid.type])).rowCount === 0) {
          const total = await db.query<{ n: number }>("select count(*) as n from uniora_integration_events");
          if (Number(total.rows[0]!.n) >= MAX_INTEGRATION_EVENTS) {
            throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_EVENTS} events.`, "integration_catalog_limit");
          }
        }
        const result = await db.query<EventRow>(
          `insert into uniora_integration_events (type, description, group_name, created_at, updated_at) values (?1, ?2, ?3, ?4, ?4)
           on conflict (type) do update set description = excluded.description, group_name = excluded.group_name, deprecated_at = null, updated_at = excluded.updated_at
           returning ${EVENT_COLUMNS}`,
          [valid.type, valid.description, valid.group ?? null, new Date()],
        );
        return toEvent(result.rows[0]!);
      });
    },

    async retire(type: string) {
      assertEventType(type);
      const result = await db.query<EventRow>(
        `update uniora_integration_events set
           updated_at = case when deprecated_at is null then ?2 else updated_at end,
           deprecated_at = coalesce(deprecated_at, ?2)
         where type = ?1 returning ${EVENT_COLUMNS}`,
        [type, new Date()],
      );
      if (!result.rows[0]) throw new IntegrationError(`Unknown event "${type}".`, "integration_event_unknown");
      return toEvent(result.rows[0]);
    },

    async unregister(type: string) {
      assertEventType(type);
      return (await db.query("delete from uniora_integration_events where type = ?1", [type])).rowCount > 0;
    },

    async findByType(type: string) {
      const result = await db.query<EventRow>(`select ${EVENT_COLUMNS} from uniora_integration_events where type = ?1`, [type]);
      return result.rows[0] ? toEvent(result.rows[0]) : null;
    },

    async search(options: SearchEventsOptions = {}) {
      const result = await db.query<EventRow>(
        `select ${EVENT_COLUMNS} from uniora_integration_events
         where (?1 is null or group_name = ?1) and (?2 is null or type > ?2)
         order by type limit ?3`,
        [options.group ?? null, options.after ?? null, clampCatalogPage(options.limit)],
      );
      return result.rows.map(toEvent);
    },

    async count(options: Pick<SearchEventsOptions, "group"> = {}) {
      const result = await db.query<{ n: number }>("select count(*) as n from uniora_integration_events where (?1 is null or group_name = ?1)", [options.group ?? null]);
      return Number(result.rows[0]!.n);
    },
  };
}
