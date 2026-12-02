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
import type { SqliteExecutor } from "../executor.js";
import { jsonList, parseList } from "../json.js";
import { isForeignKeyViolation, isUniqueViolation } from "../sqlite-errors.js";

interface KeyRow {
  id: string;
  organization_id: string;
  name: string;
  scopes: string;
  secret_hash: string;
  hint: string;
  created_at: string;
  created_by_provider: string;
  created_by_subject: string;
  updated_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by_provider: string | null;
  revoked_by_subject: string | null;
  last_used_at: string | null;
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
  scopes: parseList(row.scopes).sort(),
  hint: row.hint,
  createdAt: new Date(row.created_at),
  createdBy: { provider: row.created_by_provider, subject: row.created_by_subject },
  updatedAt: new Date(row.updated_at),
  ...(row.expires_at ? { expiresAt: new Date(row.expires_at) } : {}),
  ...(row.revoked_at && row.revoked_by_provider !== null && row.revoked_by_subject !== null
    ? { revokedAt: new Date(row.revoked_at), revokedBy: { provider: row.revoked_by_provider, subject: row.revoked_by_subject } }
    : {}),
  ...(row.last_used_at ? { lastUsedAt: new Date(row.last_used_at) } : {}),
  ...(row.rate_per_second !== null && row.rate_burst !== null ? { ratePerSecond: row.rate_per_second, rateBurst: row.rate_burst } : {}),
  ...(row.rotated_from_id !== null ? { rotatedFromId: row.rotated_from_id } : {}),
  version: row.version,
});
const toRecord = (row: KeyRow): OrganizationKeyRecord => ({ ...toKey(row), secretHash: row.secret_hash });

export function createOrganizationKeyRepository(db: SqliteExecutor): OrganizationKeyRepository {
  const byId = async (id: string): Promise<KeyRow | undefined> => (await db.query<KeyRow>(`select ${COLUMNS} from uniora_organization_keys where id = ?1`, [id])).rows[0];
  // ISO strings compare chronologically, which is what `expires_at > ?` relies on.
  const active = "revoked_at is null and (expires_at is null or expires_at > ?2)";

  async function syncScopes(keyId: string, scopes: readonly string[]): Promise<void> {
    await db.query("delete from uniora_organization_key_scopes where key_id = ?1", [keyId]);
    await db.query("insert into uniora_organization_key_scopes (key_id, scope) select ?1, value from json_each(?2)", [keyId, jsonList(scopes)]);
  }

  return {
    async create(input: CreateOrganizationKeyInput) {
      const valid = assertValidCreateOrganizationKey(input);
      return db.atomic(async () => {
        if ((await db.query("select 1 from uniora_organizations where id = ?1", [input.organizationId])).rowCount === 0) {
          throw new IntegrationError(`Organization not found: ${input.organizationId}`, "integration_organization_not_found");
        }
        if (input.rotatedFromId !== undefined) {
          const previous = await db.query("select 1 from uniora_organization_keys where id = ?1 and organization_id = ?2", [input.rotatedFromId, input.organizationId]);
          if (previous.rowCount === 0) throw new IntegrationError("A key can only replace a key of its own organization.", "organization_key_invalid");
        }
        const count = await db.query<{ n: number }>(`select count(*) as n from uniora_organization_keys where organization_id = ?1 and ${active}`, [input.organizationId, input.now]);
        if (Number(count.rows[0]!.n) >= input.maxActive) {
          throw new IntegrationError(`An organization can have at most ${input.maxActive} active keys: revoke one first.`, "organization_key_limit");
        }
        try {
          const result = await db.query<KeyRow>(
            `insert into uniora_organization_keys
               (id, organization_id, name, scopes, secret_hash, hint, created_at, created_by_provider, created_by_subject, updated_at, expires_at, rate_per_second, rate_burst, rotated_from_id)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?7, ?10, ?11, ?12, ?13) returning ${COLUMNS}`,
            [
              input.id,
              input.organizationId,
              valid.name,
              jsonList(valid.scopes),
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
          await syncScopes(input.id, valid.scopes);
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
      return db.atomic(async () => {
        const current = await byId(id);
        if (!current) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
        if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
          throw new IntegrationError("The key changed since it was read.", "organization_key_version_conflict");
        }
        if (current.revoked_at !== null) throw new IntegrationError("A revoked key cannot be changed.", "organization_key_invalid");
        const rate = input.ratePerSecond !== undefined;
        const expiry = input.expiresAt !== undefined;
        const result = await db.query<KeyRow>(
          `update uniora_organization_keys set
             name = coalesce(?2, name),
             scopes = coalesce(?3, scopes),
             rate_per_second = case when ?4 then ?5 else rate_per_second end,
             rate_burst = case when ?4 then ?6 else rate_burst end,
             expires_at = case when ?7 then ?8 else expires_at end,
             updated_at = ?9, version = version + 1
           where id = ?1 returning ${COLUMNS}`,
          [id, valid.name ?? null, valid.scopes !== undefined ? jsonList(valid.scopes) : null, rate, rate ? input.ratePerSecond : null, rate ? input.rateBurst : null, expiry, expiry ? input.expiresAt : null, input.now],
        );
        if (valid.scopes !== undefined) await syncScopes(id, valid.scopes);
        return toKey(result.rows[0]!);
      });
    },

    async revoke(id: string, input: { by: { provider: string; subject: string }; at: Date }) {
      assertIntegrationIdentity(input.by, "revoker");
      const updated = await db.query<KeyRow>(
        `update uniora_organization_keys set revoked_at = ?2, revoked_by_provider = ?3, revoked_by_subject = ?4, updated_at = ?2, version = version + 1
         where id = ?1 and revoked_at is null returning ${COLUMNS}`,
        [id, input.at, input.by.provider, input.by.subject],
      );
      if (updated.rows[0]) return toKey(updated.rows[0]);
      const existing = await byId(id);
      if (!existing) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
      return toKey(existing);
    },

    async findById(id: string) {
      const row = await byId(id);
      return row ? toKey(row) : null;
    },

    async findForAuthentication(id: string): Promise<OrganizationKeyAuthRecord | null> {
      // ONE read: the key by its primary key and its organization by its own.
      const result = await db.query<KeyRow & { organization_status: OrganizationStatus | null }>(
        `select ${K}, o.status as organization_status from uniora_organization_keys k left join uniora_organizations o on o.id = k.organization_id where k.id = ?1`,
        [id],
      );
      const row = result.rows[0];
      return row ? { record: toRecord(row), organizationStatus: row.organization_status ?? undefined } : null;
    },

    async search(organizationId: string, options: SearchOrganizationKeysOptions = {}) {
      assertIntegrationId(organizationId, "organization id");
      const now = options.now ?? new Date();
      const result = await db.query<KeyRow>(
        `select ${COLUMNS} from uniora_organization_keys
         where organization_id = ?1
           and (?2 is null or (?2 = 'active') = (revoked_at is null and (expires_at is null or expires_at > ?3)))
           and (?4 is null or (created_at, id) < (?4, ?5))
         order by created_at desc, id desc limit ?6`,
        [organizationId, options.state ?? null, now, options.after?.createdAt ?? null, options.after?.id ?? null, clampOrganizationKeyPage(options.limit)],
      );
      return result.rows.map(toKey);
    },

    async countActive(organizationId: string, now: Date) {
      const result = await db.query<{ n: number }>(`select count(*) as n from uniora_organization_keys where organization_id = ?1 and ${active}`, [organizationId, now]);
      return Number(result.rows[0]!.n);
    },

    async countHoldingScope(scope: string) {
      const result = await db.query<{ n: number }>("select count(*) as n from uniora_organization_key_scopes where scope = ?1", [scope]);
      return Number(result.rows[0]!.n);
    },

    async touch(id: string, at: Date, minIntervalMs: number) {
      // Compared as instants, not as text: both are ISO strings with milliseconds.
      await db.query(
        `update uniora_organization_keys set last_used_at = ?2
         where id = ?1 and (last_used_at is null or (julianday(?2) - julianday(last_used_at)) * 86400000.0 >= ?3)`,
        [id, at, minIntervalMs],
      );
    },
  };
}
