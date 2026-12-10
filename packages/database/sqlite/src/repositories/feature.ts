import type {
  EffectiveFeature,
  Feature,
  FeatureChangeMeta,
  FeatureDefinition,
  FeatureToggleOptions,
  FeatureUsage,
  RegisterFeatureInput,
  SearchFeaturesOptions,
  VersionedFeatureDefinition,
  VersionedFeatureRepository,
} from "@uniora/core";
import {
  FeatureError,
  assertExpectedVersion,
  assertFeatureDefaultInput,
  assertEffectiveManyInput,
  assertValidFeatureParent,
  featureRequirements,
  resolveEffectiveFeatures,
  resolveFeatureKey,
  sanitizeFeatureChangeReason,
  sanitizeFeatureName,
} from "@uniora/core";
import type { SqliteExecutor } from "../executor.js";
import { jsonList } from "../json.js";
import { toLikePattern } from "../like.js";

interface FeatureRow {
  organization_id: string;
  key: string;
  enabled: number;
  updated_at: string | null;
  updated_by_provider: string | null;
  updated_by_subject: string | null;
  reason: string | null;
  version: number;
}

interface FeatureDefinitionRow {
  key: string;
  version: number;
  name: string;
  description: string | null;
  default_enabled: number;
  parent_key: string | null;
  default_reason: string | null;
  default_updated_at: string | null;
}

const DEFINITION_COLUMNS = "key, name, description, default_enabled, parent_key, default_reason, default_updated_at, version";
const OVERRIDE_COLUMNS = "organization_id, key, enabled, updated_at, updated_by_provider, updated_by_subject, reason, version";

function toFeature(row: FeatureRow): Feature {
  return {
    organizationId: row.organization_id,
    key: row.key,
    enabled: row.enabled === 1,
    version: row.version,
    ...(row.updated_at ? { updatedAt: new Date(row.updated_at) } : {}),
    ...(row.updated_by_provider !== null && row.updated_by_subject !== null
      ? { updatedBy: { provider: row.updated_by_provider, subject: row.updated_by_subject } }
      : {}),
    ...(row.reason !== null ? { reason: row.reason } : {}),
  };
}

function toFeatureDefinition(row: FeatureDefinitionRow): VersionedFeatureDefinition {
  return {
    key: row.key,
    version: row.version,
    name: row.name,
    description: row.description ?? undefined,
    defaultEnabled: row.default_enabled === 1,
    ...(row.parent_key !== null ? { parentKey: row.parent_key } : {}),
    ...(row.default_reason !== null ? { reason: row.default_reason } : {}),
    ...(row.default_updated_at !== null ? { updatedAt: new Date(row.default_updated_at) } : {}),
  };
}

const unknownFeature = (key: string): FeatureError =>
  new FeatureError(`Feature "${key}" is not registered. Call features.register() first.`, "feature_unknown");

export async function loadDefinitions(db: SqliteExecutor): Promise<FeatureDefinition[]> {
  const result = await db.query<FeatureDefinitionRow>(`select ${DEFINITION_COLUMNS} from uniora_feature_definitions order by key asc`);
  return result.rows.map(toFeatureDefinition);
}

async function loadOverrides(db: SqliteExecutor, organizationIds: string[]): Promise<Feature[]> {
  if (organizationIds.length === 0) return [];
  const result = await db.query<FeatureRow>(
    `select ${OVERRIDE_COLUMNS} from uniora_features where organization_id in (select value from json_each(?1))`,
    [jsonList(organizationIds)],
  );
  return result.rows.map(toFeature);
}

async function effectiveFor(db: SqliteExecutor, organizationId: string): Promise<EffectiveFeature[]> {
  const [definitions, overrides] = await Promise.all([loadDefinitions(db), loadOverrides(db, [organizationId])]);
  return resolveEffectiveFeatures(definitions, overrides);
}

/** Writes the overrides as ONE all-or-nothing unit, after checking that every key is registered. */
async function applyOverrides(
  db: SqliteExecutor,
  organizationId: string,
  entries: ReadonlyArray<readonly [string, boolean]>,
  meta?: FeatureChangeMeta,
  expectedVersion: number | null = null,
): Promise<void> {
  if (entries.length === 0) return;
  const reason = sanitizeFeatureChangeReason(meta?.reason) ?? null;
  // uniora_features has two foreign keys (organization -> organizations, key -> feature_definitions) and SQLite
  // reports neither by name, so "not registered" is decided by looking, inside the same atomic unit as the write —
  // never by guessing which FK failed. An invalid organizationId propagates raw, as elsewhere in this package.
  await db.atomic(async () => {
    for (const [key] of entries) {
      const registered = await db.query(`select 1 from uniora_feature_definitions where key = ?1`, [key]);
      if (registered.rowCount === 0) throw unknownFeature(key);
    }
    if (expectedVersion !== null) {
      // One writer at a time inside `atomic`, so reading the version first can't interleave with another writer.
      const current = await db.query<{ version: number }>(
        `select version from uniora_features where organization_id = ?1 and key = ?2`,
        [organizationId, entries[0]![0]],
      );
      if ((current.rows[0]?.version ?? 0) !== expectedVersion) {
        throw new FeatureError("The feature override changed since it was read.", "feature_version_conflict");
      }
    }
    for (const [key, enabled] of entries) {
      await db.query(
        `insert into uniora_features (organization_id, key, enabled, updated_at, updated_by_provider, updated_by_subject, reason)
         values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?4, ?5, ?6)
         on conflict (organization_id, key) do update set
           enabled = excluded.enabled, updated_at = excluded.updated_at,
           updated_by_provider = excluded.updated_by_provider, updated_by_subject = excluded.updated_by_subject,
           reason = excluded.reason, version = uniora_features.version + 1`,
        [organizationId, key, enabled, meta?.actor?.provider ?? null, meta?.actor?.subject ?? null, reason],
      );
    }
  });
}

export function createFeatureRepository(db: SqliteExecutor): VersionedFeatureRepository {
  const repository: VersionedFeatureRepository = {
    async register(input: RegisterFeatureInput) {
      const name = sanitizeFeatureName(input.name);
      const key = resolveFeatureKey(name, input.key);
      return db.atomic(async () => {
        if (input.parentKey !== undefined) {
          const catalog = await loadDefinitions(db);
          assertValidFeatureParent(new Map(catalog.map((definition) => [definition.key, definition])), key, input.parentKey);
        }
        await db.query(
          `insert into uniora_feature_definitions (key, name, description, default_enabled, parent_key)
           values (?1, ?2, ?3, ?4, ?5)
           on conflict (key) do update set
             name = excluded.name, description = excluded.description,
             default_enabled = excluded.default_enabled, parent_key = excluded.parent_key,
             -- The kill switch's reason survives an app re-registering its catalog; turning the default back on clears it.
             default_reason = case when excluded.default_enabled then null else uniora_feature_definitions.default_reason end,
             default_updated_at = case when excluded.default_enabled then null else uniora_feature_definitions.default_updated_at end`,
          [key, name, input.description ?? null, input.defaultEnabled === true, input.parentKey ?? null],
        );
        return (await repository.findByKey(key))!;
      });
    },

    async setDefault(key, defaultEnabled, options) {
      const expectedVersion = assertFeatureDefaultInput(defaultEnabled, options);
      return db.atomic(async () => {
        const changed = await db.query(
          `update uniora_feature_definitions
           set default_enabled = ?2,
               default_reason = case when ?2 then null else default_reason end,
               default_updated_at = case when ?2 then null else default_updated_at end
           where key = ?1 and version = ?3`,
          [key, defaultEnabled, expectedVersion],
        );
        const definition = await repository.findByKey(key);
        if (!definition) throw unknownFeature(key);
        if (changed.rowCount === 0) {
          throw new FeatureError("The feature definition changed since it was read.", "feature_definition_version_conflict");
        }
        return definition;
      });
    },

    async findByKey(key) {
      const result = await db.query<FeatureDefinitionRow>(
        `select ${DEFINITION_COLUMNS} from uniora_feature_definitions where key = ?1`,
        [key],
      );
      return result.rows[0] && toFeatureDefinition(result.rows[0]);
    },

    async search(options?: SearchFeaturesOptions) {
      const query = options?.query?.trim();
      const result = await db.query<FeatureDefinitionRow>(
        `select ${DEFINITION_COLUMNS}
         from uniora_feature_definitions
         where (?1 is null or uniora_ilike(key, ?1) or uniora_ilike(name, ?1))
           and (?2 is null or key > ?2)
         order by key asc`,
        [query ? toLikePattern(query) : null, options?.after ?? null],
      );
      let definitions = result.rows.map(toFeatureDefinition);
      // "Effectively enabled in X" is resolved against the catalog (small) in code, so the rule has one definition.
      if (options?.enabledIn !== undefined) {
        const on = new Set((await effectiveFor(db, options.enabledIn)).filter((feature) => feature.enabled).map((feature) => feature.key));
        definitions = definitions.filter((definition) => on.has(definition.key));
      }
      return options?.limit !== undefined ? definitions.slice(0, options.limit) : definitions;
    },

    async count(options?: { query?: string; enabledIn?: string }) {
      const query = options?.query?.trim();
      if (options?.enabledIn === undefined) {
        const result = await db.query<{ count: number }>(
          `select count(*) as count from uniora_feature_definitions where (?1 is null or uniora_ilike(key, ?1) or uniora_ilike(name, ?1))`,
          [query ? toLikePattern(query) : null],
        );
        return Number(result.rows[0]!.count);
      }
      return (await repository.search({ query: options.query, enabledIn: options.enabledIn })).length;
    },

    async enabledKeys(organizationId: string, keys: string[]) {
      if (keys.length === 0) return [];
      const wanted = new Set(keys);
      return (await effectiveFor(db, organizationId)).filter((feature) => feature.enabled && wanted.has(feature.key)).map((feature) => feature.key);
    },

    async countEnabledByOrganization(organizationIds: string[]) {
      const counts: Record<string, number> = Object.fromEntries(organizationIds.map((id) => [id, 0]));
      if (organizationIds.length === 0) return counts;
      const [definitions, overrides] = await Promise.all([loadDefinitions(db), loadOverrides(db, organizationIds)]);
      for (const organizationId of organizationIds) {
        const own = overrides.filter((row) => row.organizationId === organizationId);
        counts[organizationId] = resolveEffectiveFeatures(definitions, own).filter((feature) => feature.enabled).length;
      }
      return counts;
    },

    async summarizeUsage(keys: string[], sampleSize: number) {
      const usage: Record<string, FeatureUsage> = Object.fromEntries(
        keys.map((key) => [key, { enabledCount: 0, sampleOrganizationIds: [] as string[] }]),
      );
      if (keys.length === 0) return usage;

      const catalog = new Map((await loadDefinitions(db)).map((definition) => [definition.key, definition]));
      for (const key of keys) {
        const { chain, requiredOn, complete } = featureRequirements(catalog, key);
        if (!complete) continue;
        // An organization has the feature effectively on when every chain feature that is off by default has an
        // explicit "on" override, and no chain feature has an explicit "off" one.
        const where = `where (select count(*) from uniora_features f
                              where f.organization_id = o.id and f.enabled = 1 and f.key in (select value from json_each(?1))) = ?3
                         and not exists (select 1 from uniora_features f
                                         where f.organization_id = o.id and f.enabled = 0 and f.key in (select value from json_each(?2)))`;
        const params = [jsonList(requiredOn), jsonList(chain), requiredOn.length];
        const total = await db.query<{ count: number }>(`select count(*) as count from uniora_organizations o ${where}`, params);
        const enabledCount = Number(total.rows[0]!.count);
        const sample =
          enabledCount > 0 && sampleSize > 0
            ? await db.query<{ id: string }>(`select o.id from uniora_organizations o ${where} order by o.id limit ?4`, [...params, sampleSize])
            : undefined;
        usage[key] = { enabledCount, sampleOrganizationIds: sample?.rows.map((row) => row.id) ?? [] };
      }
      return usage;
    },

    async listCatalog() {
      return loadDefinitions(db);
    },

    async enable(organizationId: string, key: string, meta?: FeatureToggleOptions) {
      await applyOverrides(db, organizationId, [[key, true]], meta, assertExpectedVersion(meta?.expectedVersion, 0) ?? null);
    },

    async disable(organizationId: string, key: string, meta?: FeatureToggleOptions) {
      await applyOverrides(db, organizationId, [[key, false]], meta, assertExpectedVersion(meta?.expectedVersion, 0) ?? null);
    },

    async setMany(organizationId: string, changes: Record<string, boolean>, meta?: FeatureChangeMeta) {
      await applyOverrides(db, organizationId, Object.entries(changes), meta);
    },

    async disableEverywhere(key: string, meta?: FeatureChangeMeta) {
      const reason = sanitizeFeatureChangeReason(meta?.reason) ?? null;
      // The default flips and every override is switched off in ONE all-or-nothing unit (the kill switch can't be half done).
      return db.atomic(async () => {
        const definition = await db.query<FeatureDefinitionRow>(`select ${DEFINITION_COLUMNS} from uniora_feature_definitions where key = ?1`, [key]);
        if (definition.rows.length === 0) throw unknownFeature(key);
        const disabled = await db.query(
          `update uniora_features set enabled = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), version = version + 1,
             updated_by_provider = ?2, updated_by_subject = ?3, reason = ?4
           where key = ?1 and enabled = 1`,
          [key, meta?.actor?.provider ?? null, meta?.actor?.subject ?? null, reason],
        );
        await db.query(
          `update uniora_feature_definitions
           set default_enabled = 0, default_reason = ?2, default_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           where key = ?1`,
          [key, reason],
        );
        return { disabledOverrides: disabled.rowCount, defaultWasEnabled: definition.rows[0]!.default_enabled === 1 };
      });
    },

    async isEnabled(organizationId: string, key: string) {
      return (await effectiveFor(db, organizationId)).some((feature) => feature.key === key && feature.enabled);
    },

    async listEffective(organizationId: string, options?: { keys?: string[] }) {
      const all = await effectiveFor(db, organizationId);
      return options?.keys ? all.filter((feature) => options.keys!.includes(feature.key)) : all;
    },

    async listEffectiveMany(organizationIds: string[], options?: { keys?: string[] }) {
      assertEffectiveManyInput(organizationIds);
      const unique = [...new Set(organizationIds)];
      const result: Record<string, EffectiveFeature[]> = {};
      if (unique.length === 0) return result;
      const [definitions, overrides] = await Promise.all([loadDefinitions(db), loadOverrides(db, unique)]);
      const byOrganization = new Map<string, Feature[]>();
      for (const row of overrides) byOrganization.set(row.organizationId, [...(byOrganization.get(row.organizationId) ?? []), row]);
      for (const organizationId of unique) {
        const all = resolveEffectiveFeatures(definitions, byOrganization.get(organizationId) ?? []);
        result[organizationId] = options?.keys ? all.filter((feature) => options.keys!.includes(feature.key)) : all;
      }
      return result;
    },

    async listByOrganization(organizationId: string) {
      return loadOverrides(db, [organizationId]);
    },

    async unregister(key: string) {
      // Same atomic WHERE-guarded DELETE pattern as PermissionRepository.unregister: "not enabled anywhere" and
      // "nothing depends on it" are decided in the same statement as the delete. "Enabled" means an explicit "on"
      // override, or the feature being on by default for at least one organization that has no "off" override.
      const result = await db.query(
        `delete from uniora_feature_definitions
         where key = ?1
           and not exists (select 1 from uniora_feature_definitions c where c.parent_key = ?1)
           and not exists (select 1 from uniora_features f where f.key = ?1 and f.enabled = 1)
           and not (default_enabled = 1 and exists (
             select 1 from uniora_organizations o
             where not exists (select 1 from uniora_features f where f.organization_id = o.id and f.key = ?1 and f.enabled = 0)
           ))`,
        [key],
      );
      if (result.rowCount > 0) return;

      const state = await db.query<{ has_children: number }>(
        `select exists (select 1 from uniora_feature_definitions c where c.parent_key = ?1) as has_children
         from uniora_feature_definitions where key = ?1`,
        [key],
      );
      if (state.rows.length === 0) throw new FeatureError(`Feature "${key}" is not registered.`, "feature_unknown");
      if (state.rows[0]!.has_children === 1) {
        throw new FeatureError(
          `Cannot unregister feature "${key}": other features depend on it. Unregister or detach them first.`,
          "feature_has_children",
        );
      }
      throw new FeatureError(
        `Cannot unregister feature "${key}": it is still enabled for at least one organization. Disable it everywhere first.`,
        "feature_in_use",
      );
    },
  };
  return repository;
}
