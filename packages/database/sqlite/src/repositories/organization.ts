import type {
  CreateOrganizationInput,
  Organization,
  OrganizationRepository,
  OrganizationStatus,
  SearchOrganizationsOptions,
  SetOrganizationStatusInput,
  UpdateOrganizationInput,
} from "@uniora/core";
import {
  OrganizationError,
  assertAuditInput,
  assertExpectedVersion,
  assertOrganizationStatus,
  assertValidSlug,
  featureRequirements,
  resolveOrganizationSlug,
  sanitizeOrganizationName,
  sanitizeStatusReason,
} from "@uniora/core";
import type { SqliteExecutor } from "../executor.js";
import { loadDefinitions } from "./feature.js";
import { jsonList } from "../json.js";
import { toLikePattern } from "../like.js";
import { searchCandidates } from "../search.js";
import { isUniqueViolation, raisedMessage, violatedExactly } from "../sqlite-errors.js";

const isRetiredId = (error: unknown): boolean => raisedMessage(error)?.startsWith("organization_id_retired") === true;
const isDeleting = (error: unknown): boolean => raisedMessage(error)?.startsWith("organization_deleting") === true;

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  status: OrganizationStatus;
  status_changed_at: string | null;
  status_changed_by_provider: string | null;
  status_changed_by_subject: string | null;
  status_reason: string | null;
  version: number;
}

const COLUMNS =
  "id, name, slug, created_at, status, status_changed_at, status_changed_by_provider, status_changed_by_subject, status_reason, version";

function toOrganization(row: OrganizationRow): Organization {
  const changed =
    row.status_changed_at !== null && row.status_changed_by_provider !== null && row.status_changed_by_subject !== null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    createdAt: new Date(row.created_at),
    status: row.status,
    version: row.version,
    ...(changed
      ? {
          statusChange: {
            at: new Date(row.status_changed_at!),
            by: { provider: row.status_changed_by_provider!, subject: row.status_changed_by_subject! },
            ...(row.status_reason !== null ? { reason: row.status_reason } : {}),
          },
        }
      : {}),
  };
}

/**
 * SQL condition (over the alias `o`) for `search({ feature })`: the feature is effectively on, or off. An organization
 * has it on when every feature of its chain that is off by default has an explicit "on" override and no chain feature
 * has an explicit "off" one (the same rule as `summarizeUsage`). An unregistered key or a broken chain is on nowhere.
 */
async function featureCondition(
  db: SqliteExecutor,
  feature: { key: string; enabled?: boolean } | undefined,
  firstParam: number,
): Promise<{ sql: string; params: unknown[] }> {
  if (!feature) return { sql: "1", params: [] };
  const wantOn = feature.enabled ?? true;
  const catalog = new Map((await loadDefinitions(db)).map((definition) => [definition.key, definition]));
  const { chain, requiredOn, complete } = featureRequirements(catalog, feature.key);
  if (!complete) return { sql: wantOn ? "0" : "1", params: [] };
  const on = `((select count(*) from uniora_features f where f.organization_id = o.id and f.enabled = 1 and f.key in (select value from json_each(?${firstParam}))) = ?${firstParam + 2}
      and not exists (select 1 from uniora_features f where f.organization_id = o.id and f.enabled = 0 and f.key in (select value from json_each(?${firstParam + 1}))))`;
  return { sql: wantOn ? on : `not ${on}`, params: [jsonList(requiredOn), jsonList(chain), requiredOn.length] };
}

/** `null` when no status filter was given; otherwise the validated list as JSON for `json_each`. */
function statusFilter(status: OrganizationStatus | OrganizationStatus[] | undefined): string | null {
  return status === undefined ? null : jsonList((Array.isArray(status) ? status : [status]).map(assertOrganizationStatus));
}

export function createOrganizationRepository(db: SqliteExecutor): OrganizationRepository {
  return {
    async create(input: CreateOrganizationInput) {
      const name = sanitizeOrganizationName(input.name);
      const slug = resolveOrganizationSlug(name, input.slug);

      try {
        const result = await db.query<OrganizationRow>(
          `insert into uniora_organizations (id, name, slug) values (?1, ?2, ?3) returning ${COLUMNS}`,
          [input.id, name, slug],
        );
        return toOrganization(result.rows[0]!);
      } catch (error) {
        if (isRetiredId(error)) {
          throw new OrganizationError(`The id "${input.id}" belonged to a deleted organization and is never reused.`, "organization_id_retired");
        }
        if (isUniqueViolation(error)) {
          if (violatedExactly(error, ["uniora_organizations.id"])) {
            throw new OrganizationError(`An organization with id "${input.id}" already exists.`);
          }
          throw new OrganizationError(
            input.slug !== undefined
              ? `An organization with slug "${slug}" already exists.`
              : `Could not derive a unique slug from this organization name — "${slug}" is already taken. Pass an explicit \`slug\`.`,
          );
        }
        throw error;
      }
    },

    async findById(id: string) {
      const result = await db.query<OrganizationRow>(
        `select ${COLUMNS} from uniora_organizations where id = ?1`,
        [id],
      );
      return result.rows[0] ? toOrganization(result.rows[0]) : null;
    },

    async rename(id: string, name: string) {
      const sanitized = sanitizeOrganizationName(name);
      const result = await db.query<OrganizationRow>(
        `update uniora_organizations set name = ?2, version = version + (case when name is not ?2 then 1 else 0 end) where id = ?1 returning ${COLUMNS}`,
        [id, sanitized],
      );
      return result.rows[0] ? toOrganization(result.rows[0]) : null;
    },

    async update(id: string, input: UpdateOrganizationInput) {
      if (input.name === undefined && input.slug === undefined) {
        throw new OrganizationError("Pass a name and/or a slug to update.", "organization_update_empty");
      }
      const name = input.name === undefined ? null : sanitizeOrganizationName(input.name);
      const slug = input.slug === undefined ? null : assertValidSlug(input.slug);
      const expectedVersion = assertExpectedVersion(input.expectedVersion) ?? null;
      try {
        const result = await db.query<OrganizationRow>(
          `update uniora_organizations set name = coalesce(?2, name), slug = coalesce(?3, slug),
             version = version + (case when name is not coalesce(?2, name) or slug is not coalesce(?3, slug) then 1 else 0 end)
           where id = ?1 and (?4 is null or version = ?4) returning ${COLUMNS}`,
          [id, name, slug, expectedVersion],
        );
        if (result.rows[0]) return toOrganization(result.rows[0]);
        // No row: either there is no such organization or it is at another version.
        if (expectedVersion !== null && (await db.query(`select 1 from uniora_organizations where id = ?1`, [id])).rows.length > 0) {
          throw new OrganizationError("The organization changed since it was read.", "organization_version_conflict");
        }
        return null;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new OrganizationError(`An organization with slug "${slug}" already exists.`, "organization_slug_taken");
        }
        throw error;
      }
    },

    async setStatus(id: string, input: SetOrganizationStatusInput) {
      const status = assertOrganizationStatus(input.status);
      const reason = sanitizeStatusReason(input.reason);
      assertAuditInput({ actor: input.actor, action: "organization.status_changed" });
      // One statement: the row only changes when the status does, so a repeat never rewrites who/when/why.
      const changed = await db
        .query<OrganizationRow>(
          `update uniora_organizations
           set status = ?2, status_changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
               status_changed_by_provider = ?3, status_changed_by_subject = ?4, status_reason = ?5, version = version + 1
           where id = ?1 and status <> ?2
           returning ${COLUMNS}`,
          [id, status, input.actor.provider, input.actor.subject, reason ?? null],
        )
        .catch((error: unknown) => {
          if (isDeleting(error)) throw new OrganizationError("This organization is being deleted and cannot change status.", "organization_deleting");
          throw error;
        });
      if (changed.rows[0]) return toOrganization(changed.rows[0]);
      const current = await db.query<OrganizationRow>(`select ${COLUMNS} from uniora_organizations where id = ?1`, [id]);
      return current.rows[0] ? toOrganization(current.rows[0]) : null;
    },

    async findByIds(ids: string[]) {
      if (ids.length === 0) return [];
      const result = await db.query<OrganizationRow>(
        `select ${COLUMNS} from uniora_organizations where id in (select value from json_each(?1))`,
        [jsonList(ids)],
      );
      return result.rows.map(toOrganization);
    },

    async list() {
      const result = await db.query<OrganizationRow>(
        `select ${COLUMNS} from uniora_organizations order by created_at asc, id asc`,
      );
      return result.rows.map(toOrganization);
    },

    async search(options?: SearchOrganizationsOptions) {
      const query = options?.query?.trim();
      const pattern = query ? toLikePattern(query) : null;
      const after = options?.after;
      const candidates = await searchCandidates(db, "uniora_organizations_search", query);
      const condition = await featureCondition(db, options?.feature, 7);
      const result = await db.query<OrganizationRow>(
        `select ${COLUMNS}
         from uniora_organizations o
         where (?1 is null or uniora_ilike(o.name, ?1) or uniora_ilike(o.slug, ?1))
           and (?2 is null or (o.created_at, o.id) > (?2, ?3))
           and (?5 is null or o.status in (select value from json_each(?5)))
           and (?6 is null or o.rowid in (select value from json_each(?6)))
           and ${condition.sql}
         order by o.created_at asc, o.id asc
         limit coalesce(?4, -1)`,
        [pattern, after?.createdAt ?? null, after?.id ?? null, options?.limit ?? null, statusFilter(options?.status), candidates, ...condition.params],
      );
      return result.rows.map(toOrganization);
    },

    async count(options?: Pick<SearchOrganizationsOptions, "query" | "status" | "feature"> & { limit?: number }) {
      const query = options?.query?.trim();
      const pattern = query ? toLikePattern(query) : null;
      const candidates = await searchCandidates(db, "uniora_organizations_search", query);
      const condition = await featureCondition(db, options?.feature, 5);
      const result = await db.query<{ count: number }>(
        `select count(*) as count
         from (
           select 1
           from uniora_organizations o
           where (?1 is null or uniora_ilike(o.name, ?1) or uniora_ilike(o.slug, ?1))
             and (?2 is null or o.status in (select value from json_each(?2)))
             and (?3 is null or o.rowid in (select value from json_each(?3)))
             and ${condition.sql}
           limit coalesce(?4, -1)
         )`,
        [pattern, statusFilter(options?.status), candidates, options?.limit ?? null, ...condition.params],
      );
      return Number(result.rows[0]!.count);
    },
  };
}
