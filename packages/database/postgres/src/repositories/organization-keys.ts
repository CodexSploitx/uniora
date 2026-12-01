import type { Pool } from "pg";
import type {
  CreateOrganizationKeyInput,
  OrganizationKey,
  OrganizationKeyAuthRecord,
  OrganizationKeyRecord,
  OrganizationKeyRepository,
  OrganizationStatus,
  SearchOrganizationKeysOptions,
  UpdateOrganizationKeyInput,
} from "@uniora/core";
import {
  IntegrationError,
  assertIntegrationId,
  assertIntegrationIdentity,
  assertValidCreateOrganizationKey,
  assertValidUpdateOrganizationKey,
  clampOrganizationKeyPage,
} from "@uniora/core";
import type { Queryable } from "../queryable.js";
import { isForeignKeyViolation, isUniqueViolation } from "../pg-errors.js";

const S = "uniora_api";

/** At the top level a write opens its own short transaction, so the advisory lock lasts for the whole check-then-write. */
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

interface KeyRow {
  id: string;
  organization_id: string;
  name: string;
  scopes: string[];
  secret_hash: string;
  hint: string;
  created_at: Date;
  created_by_provider: string;
  created_by_subject: string;
  updated_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  revoked_by_provider: string | null;
  revoked_by_subject: string | null;
  last_used_at: Date | null;
  rate_per_second: number | null;
  rate_burst: number | null;
  rotated_from_id: string | null;
  version: number;
}
const COLUMNS =
  "id, organization_id, name, scopes, secret_hash, hint, created_at, created_by_provider, created_by_subject, updated_at, expires_at, revoked_at, revoked_by_provider, revoked_by_subject, last_used_at, rate_per_second, rate_burst, rotated_from_id, version";
const K = COLUMNS.split(", ").map((column) => `k.${column}`).join(", ");

const toKey = (row: KeyRow): OrganizationKey => ({
  id: row.id,
  organizationId: row.organization_id,
  name: row.name,
  scopes: [...row.scopes].sort(),
  hint: row.hint,
  createdAt: row.created_at,
  createdBy: { provider: row.created_by_provider, subject: row.created_by_subject },
  updatedAt: row.updated_at,
  ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
  ...(row.revoked_at && row.revoked_by_provider !== null && row.revoked_by_subject !== null
    ? { revokedAt: row.revoked_at, revokedBy: { provider: row.revoked_by_provider, subject: row.revoked_by_subject } }
    : {}),
  ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
  ...(row.rate_per_second !== null && row.rate_burst !== null ? { ratePerSecond: row.rate_per_second, rateBurst: row.rate_burst } : {}),
  ...(row.rotated_from_id !== null ? { rotatedFromId: row.rotated_from_id } : {}),
  version: row.version,
});
const toRecord = (row: KeyRow): OrganizationKeyRecord => ({ ...toKey(row), secretHash: row.secret_hash });

const ACTIVE = "revoked_at is null and (expires_at is null or expires_at > $NOW)";

export function createOrganizationKeyRepository(db: Queryable, pool?: Pool): OrganizationKeyRepository {
  const run = transactional(db, pool);

  return {
    async create(input: CreateOrganizationKeyInput) {
      const valid = assertValidCreateOrganizationKey(input);
      return run(async (q) => {
        // One organization's key creations are serialised; every statement after the lock sees what the previous holder committed,
        // so the count below cannot be stale and two concurrent creations cannot both slip under the cap.
        await q.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`uniora:organization_keys:${input.organizationId}`]);
        if ((await q.query("select 1 from uniora.organizations where id = $1", [input.organizationId])).rowCount === 0) {
          throw new IntegrationError(`Organization not found: ${input.organizationId}`, "integration_organization_not_found");
        }
        if (input.rotatedFromId !== undefined) {
          const previous = await q.query("select 1 from uniora_api.organization_keys where id = $1 and organization_id = $2", [input.rotatedFromId, input.organizationId]);
          if (previous.rowCount === 0) throw new IntegrationError("A key can only replace a key of its own organization.", "organization_key_invalid");
        }
        const active = await q.query<{ n: string }>(`select count(*)::text as n from ${S}.organization_keys where organization_id = $1 and ${ACTIVE.replace("$NOW", "$2")}`, [input.organizationId, input.now]);
        if (Number(active.rows[0]!.n) >= input.maxActive) {
          throw new IntegrationError(`An organization can have at most ${input.maxActive} active keys: revoke one first.`, "organization_key_limit");
        }
        try {
          const result = await q.query<KeyRow>(
            `insert into ${S}.organization_keys
               (id, organization_id, name, scopes, secret_hash, hint, created_at, created_by_provider, created_by_subject, updated_at, expires_at, rate_per_second, rate_burst, rotated_from_id)
             values ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9, $7, $10, $11, $12, $13) returning ${COLUMNS}`,
            [
              input.id,
              input.organizationId,
              valid.name,
              valid.scopes,
              input.secretHash,
              input.hint,
              input.now,
              input.createdBy.provider,
              input.createdBy.subject,
              input.expiresAt ?? null,
              input.ratePerSecond ?? null,
              input.rateBurst ?? null,
              input.rotatedFromId ?? null,
            ],
          );
          return toKey(result.rows[0]!);
        } catch (error) {
          if (isUniqueViolation(error)) throw new IntegrationError(`A key with id "${input.id}" already exists.`, "organization_key_invalid");
          if (isForeignKeyViolation(error)) throw new IntegrationError(`Organization not found: ${input.organizationId}`, "integration_organization_not_found");
          throw error;
        }
      });
    },

    async update(id: string, input: UpdateOrganizationKeyInput) {
      const valid = assertValidUpdateOrganizationKey(input);
      assertIntegrationId(id, "key id");
      return run(async (q) => {
        const found = await q.query<KeyRow>(`select ${COLUMNS} from ${S}.organization_keys where id = $1 for update`, [id]);
        const current = found.rows[0];
        if (!current) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
        if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
          throw new IntegrationError("The key changed since it was read.", "organization_key_version_conflict");
        }
        if (current.revoked_at !== null) throw new IntegrationError("A revoked key cannot be changed.", "organization_key_invalid");
        const rate = input.ratePerSecond !== undefined;
        const expiry = input.expiresAt !== undefined;
        const result = await q.query<KeyRow>(
          `update ${S}.organization_keys set
             name = coalesce($2, name),
             scopes = coalesce($3::text[], scopes),
             rate_per_second = case when $4::boolean then $5::double precision else rate_per_second end,
             rate_burst = case when $4::boolean then $6::integer else rate_burst end,
             expires_at = case when $7::boolean then $8::timestamptz else expires_at end,
             updated_at = $9, version = version + 1
           where id = $1 returning ${COLUMNS}`,
          [id, valid.name ?? null, valid.scopes ?? null, rate, rate ? input.ratePerSecond : null, rate ? input.rateBurst : null, expiry, expiry ? input.expiresAt : null, input.now],
        );
        return toKey(result.rows[0]!);
      });
    },

    async revoke(id: string, input: { by: { provider: string; subject: string }; at: Date }) {
      assertIntegrationIdentity(input.by, "revoker");
      const updated = await db.query<KeyRow>(
        `update ${S}.organization_keys set revoked_at = $2, revoked_by_provider = $3, revoked_by_subject = $4, updated_at = $2, version = version + 1
         where id = $1 and revoked_at is null returning ${COLUMNS}`,
        [id, input.at, input.by.provider, input.by.subject],
      );
      if (updated.rows[0]) return toKey(updated.rows[0]);
      const existing = await db.query<KeyRow>(`select ${COLUMNS} from ${S}.organization_keys where id = $1`, [id]);
      if (!existing.rows[0]) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
      return toKey(existing.rows[0]);
    },

    async findById(id: string) {
      const result = await db.query<KeyRow>(`select ${COLUMNS} from ${S}.organization_keys where id = $1`, [id]);
      return result.rows[0] ? toKey(result.rows[0]) : null;
    },

    async findForAuthentication(id: string): Promise<OrganizationKeyAuthRecord | null> {
      // ONE read: the key by its primary key and its organization by its own.
      const result = await db.query<KeyRow & { organization_status: OrganizationStatus | null }>(
        `select ${K}, o.status as organization_status from ${S}.organization_keys k left join uniora.organizations o on o.id = k.organization_id where k.id = $1`,
        [id],
      );
      const row = result.rows[0];
      return row ? { record: toRecord(row), organizationStatus: row.organization_status ?? undefined } : null;
    },

    async search(organizationId: string, options: SearchOrganizationKeysOptions = {}) {
      assertIntegrationId(organizationId, "organization id");
      const now = options.now ?? new Date();
      const result = await db.query<KeyRow>(
        `select ${COLUMNS} from ${S}.organization_keys
         where organization_id = $1
           and ($2::text is null or ($2 = 'active') = (revoked_at is null and (expires_at is null or expires_at > $3)))
           and ($4::timestamptz is null or (created_at, id) < ($4, $5))
         order by created_at desc, id desc limit $6`,
        [organizationId, options.state ?? null, now, options.after?.createdAt ?? null, options.after?.id ?? null, clampOrganizationKeyPage(options.limit)],
      );
      return result.rows.map(toKey);
    },

    async countActive(organizationId: string, now: Date) {
      const result = await db.query<{ n: string }>(`select count(*)::text as n from ${S}.organization_keys where organization_id = $1 and ${ACTIVE.replace("$NOW", "$2")}`, [organizationId, now]);
      return Number(result.rows[0]!.n);
    },

    async countHoldingScope(scope: string) {
      const result = await db.query<{ n: string }>(`select count(*)::text as n from ${S}.organization_keys where scopes @> array[$1]::text[]`, [scope]);
      return Number(result.rows[0]!.n);
    },

    async touch(id: string, at: Date, minIntervalMs: number) {
      await db.query(
        `update ${S}.organization_keys set last_used_at = $2
         where id = $1 and (last_used_at is null or last_used_at <= $2::timestamptz - make_interval(secs => $3::double precision / 1000.0))`,
        [id, at, minIntervalMs],
      );
    },
  };
}
