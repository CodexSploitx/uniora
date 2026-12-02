import type { Pool } from "pg";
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
import type { Queryable } from "../queryable.js";

/** Same helper as the other repositories: at the top level a write opens its own short transaction, so the advisory lock lasts for the whole check-then-write. */
function transactional(db: Queryable, pool: Pool | undefined) {
  return async function run<T>(work: (q: Queryable) => Promise<T>): Promise<T> {
    if (!pool) return work(db);
    const client = await pool.connect();
    try {
      await client.query("begin");
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
}

/** Serialises the registration of scopes (resp. events): the cap and the implication graph are checked against what the previous holder committed. */
const lock = (q: Queryable, name: "scopes" | "events") => q.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`uniora:integration_${name}`]);

interface ScopeRow {
  key: string;
  description: string;
  group_name: string | null;
  sensitive: boolean;
  requires_permission: string | null;
  implies: string[];
  deprecated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
const SCOPE_COLUMNS = "key, description, group_name, sensitive, requires_permission, implies, deprecated_at, created_at, updated_at";
const toScope = (row: ScopeRow): ScopeDefinition => ({
  key: row.key,
  description: row.description,
  ...(row.group_name !== null ? { group: row.group_name } : {}),
  sensitive: row.sensitive,
  ...(row.requires_permission !== null ? { requiresPermission: row.requires_permission } : {}),
  implies: [...row.implies].sort(),
  ...(row.deprecated_at ? { deprecatedAt: row.deprecated_at } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function createScopeCatalogRepository(db: Queryable, pool?: Pool): ScopeCatalogRepository {
  const run = transactional(db, pool);
  const graphOf = async (q: Queryable): Promise<Map<string, string[]>> => {
    const result = await q.query<{ key: string; implies: string[] }>("select key, implies from uniora.integration_scopes");
    return new Map(result.rows.map((row) => [row.key, row.implies]));
  };

  return {
    async register(input: RegisterScopeInput) {
      const valid = assertValidRegisterScope(input);
      return run(async (q) => {
        await lock(q, "scopes");
        const existing = await q.query("select 1 from uniora.integration_scopes where key = $1", [valid.key]);
        if (existing.rowCount === 0) {
          const total = await q.query<{ n: string }>("select count(*)::text as n from uniora.integration_scopes");
          if (Number(total.rows[0]!.n) >= MAX_INTEGRATION_SCOPES) {
            throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_SCOPES} scopes.`, "integration_catalog_limit");
          }
        }
        assertValidScopeImplications(await graphOf(q), valid.key, valid.implies);
        const result = await q.query<ScopeRow>(
          `insert into uniora.integration_scopes (key, description, group_name, sensitive, requires_permission, implies)
           values ($1, $2, $3, $4, $5, $6::text[])
           on conflict (key) do update set
             description = excluded.description, group_name = excluded.group_name, sensitive = excluded.sensitive,
             requires_permission = excluded.requires_permission, implies = excluded.implies,
             deprecated_at = null, updated_at = date_trunc('milliseconds', now())
           returning ${SCOPE_COLUMNS}`,
          [valid.key, valid.description, valid.group ?? null, valid.sensitive, valid.requiresPermission ?? null, valid.implies],
        );
        return toScope(result.rows[0]!);
      });
    },

    async retire(key: string) {
      assertScopeKey(key);
      const result = await db.query<ScopeRow>(
        `update uniora.integration_scopes set deprecated_at = coalesce(deprecated_at, date_trunc('milliseconds', now())),
           updated_at = case when deprecated_at is null then date_trunc('milliseconds', now()) else updated_at end
         where key = $1 returning ${SCOPE_COLUMNS}`,
        [key],
      );
      if (!result.rows[0]) throw new IntegrationError(`Unknown scope "${key}".`, "integration_scope_unknown");
      return toScope(result.rows[0]);
    },

    async unregister(key: string) {
      assertScopeKey(key);
      return run(async (q) => {
        await lock(q, "scopes");
        if ((await q.query("select 1 from uniora.integration_scopes where key = $1", [key])).rowCount === 0) return false;
        const dependents = scopesImplying(await graphOf(q), key);
        if (dependents.length > 0) throw new IntegrationError(`The scope "${key}" is still implied by ${dependents.join(", ")}.`, "integration_has_dependents");
        const held = await q.query("select 1 from uniora_api.organization_keys where scopes @> array[$1]::text[] limit 1", [key]);
        if ((held.rowCount ?? 0) > 0) throw new IntegrationError(`A key still holds the scope "${key}".`, "integration_in_use");
        await q.query("delete from uniora.integration_scopes where key = $1", [key]);
        return true;
      });
    },

    async findByKey(key: string) {
      const result = await db.query<ScopeRow>(`select ${SCOPE_COLUMNS} from uniora.integration_scopes where key = $1`, [key]);
      return result.rows[0] ? toScope(result.rows[0]) : null;
    },

    async findMany(keys: readonly string[]) {
      if (keys.length > 100) throw new IntegrationError("Ask for at most 100 scopes at once.", "integration_invalid");
      if (keys.length === 0) return [];
      const result = await db.query<ScopeRow>(`select ${SCOPE_COLUMNS} from uniora.integration_scopes where key = any($1::text[]) order by key`, [[...keys]]);
      return result.rows.map(toScope);
    },

    async search(options: SearchScopesOptions = {}) {
      const result = await db.query<ScopeRow>(
        `select ${SCOPE_COLUMNS} from uniora.integration_scopes
         where ($1::text is null or group_name = $1) and ($2::text is null or key > $2)
         order by key limit $3`,
        [options.group ?? null, options.after ?? null, clampCatalogPage(options.limit)],
      );
      return result.rows.map(toScope);
    },

    async count(options: Pick<SearchScopesOptions, "group"> = {}) {
      const result = await db.query<{ n: string }>("select count(*)::text as n from uniora.integration_scopes where ($1::text is null or group_name = $1)", [options.group ?? null]);
      return Number(result.rows[0]!.n);
    },

    async implicationGraph() {
      return graphOf(db);
    },
  };
}

interface EventRow {
  type: string;
  description: string;
  group_name: string | null;
  deprecated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
const EVENT_COLUMNS = "type, description, group_name, deprecated_at, created_at, updated_at";
const toEvent = (row: EventRow): EventDefinition => ({
  type: row.type,
  description: row.description,
  ...(row.group_name !== null ? { group: row.group_name } : {}),
  ...(row.deprecated_at ? { deprecatedAt: row.deprecated_at } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function createEventCatalogRepository(db: Queryable, pool?: Pool): EventCatalogRepository {
  const run = transactional(db, pool);
  return {
    async register(input: RegisterEventInput) {
      const valid = assertValidRegisterEvent(input);
      return run(async (q) => {
        await lock(q, "events");
        if ((await q.query("select 1 from uniora.integration_events where type = $1", [valid.type])).rowCount === 0) {
          const total = await q.query<{ n: string }>("select count(*)::text as n from uniora.integration_events");
          if (Number(total.rows[0]!.n) >= MAX_INTEGRATION_EVENTS) {
            throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_EVENTS} events.`, "integration_catalog_limit");
          }
        }
        const result = await q.query<EventRow>(
          `insert into uniora.integration_events (type, description, group_name) values ($1, $2, $3)
           on conflict (type) do update set description = excluded.description, group_name = excluded.group_name,
             deprecated_at = null, updated_at = date_trunc('milliseconds', now())
           returning ${EVENT_COLUMNS}`,
          [valid.type, valid.description, valid.group ?? null],
        );
        return toEvent(result.rows[0]!);
      });
    },

    async retire(type: string) {
      assertEventType(type);
      const result = await db.query<EventRow>(
        `update uniora.integration_events set deprecated_at = coalesce(deprecated_at, date_trunc('milliseconds', now())),
           updated_at = case when deprecated_at is null then date_trunc('milliseconds', now()) else updated_at end
         where type = $1 returning ${EVENT_COLUMNS}`,
        [type],
      );
      if (!result.rows[0]) throw new IntegrationError(`Unknown event "${type}".`, "integration_event_unknown");
      return toEvent(result.rows[0]);
    },

    async unregister(type: string) {
      assertEventType(type);
      const result = await db.query("delete from uniora.integration_events where type = $1", [type]);
      return (result.rowCount ?? 0) > 0;
    },

    async findByType(type: string) {
      const result = await db.query<EventRow>(`select ${EVENT_COLUMNS} from uniora.integration_events where type = $1`, [type]);
      return result.rows[0] ? toEvent(result.rows[0]) : null;
    },

    async search(options: SearchEventsOptions = {}) {
      const result = await db.query<EventRow>(
        `select ${EVENT_COLUMNS} from uniora.integration_events
         where ($1::text is null or group_name = $1) and ($2::text is null or type > $2)
         order by type limit $3`,
        [options.group ?? null, options.after ?? null, clampCatalogPage(options.limit)],
      );
      return result.rows.map(toEvent);
    },

    async count(options: Pick<SearchEventsOptions, "group"> = {}) {
      const result = await db.query<{ n: string }>("select count(*)::text as n from uniora.integration_events where ($1::text is null or group_name = $1)", [options.group ?? null]);
      return Number(result.rows[0]!.n);
    },
  };
}
