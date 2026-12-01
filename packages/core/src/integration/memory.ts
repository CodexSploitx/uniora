import type { AuditLogRepository } from "../audit-log/repository.js";
import type { OrganizationRepository } from "../organization/repository.js";
import { createMemoryStorage } from "../storage/memory.js";
import {
  MAX_INTEGRATION_EVENTS,
  MAX_INTEGRATION_SCOPES,
  assertEventType,
  assertScopeKey,
  assertValidRegisterEvent,
  assertValidRegisterScope,
  assertValidScopeImplications,
  clampCatalogPage,
  scopesImplying,
} from "./catalog.js";
import type { EventCatalogRepository, EventDefinition, ScopeCatalogRepository, ScopeDefinition } from "./catalog.js";
import { IntegrationError } from "./errors.js";
import {
  assertIntegrationId,
  assertIntegrationIdentity,
  assertValidCreateOrganizationKey,
  assertValidUpdateOrganizationKey,
  clampOrganizationKeyPage,
} from "./repository.js";
import type { IntegrationStorage, IntegrationTransaction, OrganizationKeyRepository } from "./repository.js";
import { isOrganizationKeyActive } from "./types.js";
import type { OrganizationKey, OrganizationKeyRecord } from "./types.js";

const clone = <T>(value: T): T => structuredClone(value);
const publicKey = ({ secretHash: _secretHash, ...key }: OrganizationKeyRecord): OrganizationKey => clone(key);
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MemoryIntegrationStorageOptions {
  /** Where audit entries go. Pass `storage.auditLogs` of the `UnioraStorage` you use so both share one trail. */
  auditLogs?: AuditLogRepository;
  /**
   * The organizations of your `UnioraStorage`: a key can only be created for one that exists, and authentication refuses a key whose
   * organization is not `active`. Without it every organization id is accepted and treated as active (tests of this module alone).
   */
  organizations?: Pick<OrganizationRepository, "findById">;
}

/** In-memory `IntegrationStorage` for tests and prototypes. It enforces the same rules as the database backends. */
export function createMemoryIntegrationStorage(options: MemoryIntegrationStorageOptions = {}): IntegrationStorage {
  const auditLogs = options.auditLogs ?? createMemoryStorage().auditLogs;
  const scopeRows = new Map<string, Mutable<ScopeDefinition>>();
  const eventRows = new Map<string, Mutable<EventDefinition>>();
  const keyRows = new Map<string, OrganizationKeyRecord>();

  const scopes: ScopeCatalogRepository = {
    async register(input) {
      const valid = assertValidRegisterScope(input);
      if (!scopeRows.has(valid.key) && scopeRows.size >= MAX_INTEGRATION_SCOPES) {
        throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_SCOPES} scopes.`, "integration_catalog_limit");
      }
      assertValidScopeImplications(await scopes.implicationGraph(), valid.key, valid.implies);
      const now = new Date();
      const previous = scopeRows.get(valid.key);
      const row: Mutable<ScopeDefinition> = {
        key: valid.key,
        description: valid.description,
        ...(valid.group !== undefined ? { group: valid.group } : {}),
        sensitive: valid.sensitive,
        ...(valid.requiresPermission !== undefined ? { requiresPermission: valid.requiresPermission } : {}),
        implies: valid.implies,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      scopeRows.set(valid.key, row);
      return clone(row);
    },

    async retire(key) {
      assertScopeKey(key);
      const row = scopeRows.get(key);
      if (!row) throw new IntegrationError(`Unknown scope "${key}".`, "integration_scope_unknown");
      if (row.deprecatedAt === undefined) {
        row.deprecatedAt = new Date();
        row.updatedAt = row.deprecatedAt;
      }
      return clone(row);
    },

    async unregister(key) {
      assertScopeKey(key);
      if (!scopeRows.has(key)) return false;
      const dependents = scopesImplying(new Map([...scopeRows].map(([k, v]) => [k, v.implies])), key);
      if (dependents.length > 0) throw new IntegrationError(`The scope "${key}" is still implied by ${dependents.join(", ")}.`, "integration_has_dependents");
      if ([...keyRows.values()].some((record) => record.scopes.includes(key))) throw new IntegrationError(`A key still holds the scope "${key}".`, "integration_in_use");
      scopeRows.delete(key);
      return true;
    },

    async findByKey(key) {
      const row = scopeRows.get(key);
      return row ? clone(row) : null;
    },

    async findMany(keys) {
      if (keys.length > 100) throw new IntegrationError("Ask for at most 100 scopes at once.", "integration_invalid");
      return keys.flatMap((key) => {
        const row = scopeRows.get(key);
        return row ? [clone(row)] : [];
      });
    },

    async search(searchOptions = {}) {
      return [...scopeRows.values()]
        .filter((row) => (searchOptions.group === undefined || row.group === searchOptions.group) && (searchOptions.after === undefined || row.key > searchOptions.after))
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .slice(0, clampCatalogPage(searchOptions.limit))
        .map(clone);
    },

    async count(countOptions = {}) {
      return [...scopeRows.values()].filter((row) => countOptions.group === undefined || row.group === countOptions.group).length;
    },

    async implicationGraph() {
      return new Map([...scopeRows].map(([key, row]) => [key, [...row.implies]]));
    },
  };

  const events: EventCatalogRepository = {
    async register(input) {
      const valid = assertValidRegisterEvent(input);
      if (!eventRows.has(valid.type) && eventRows.size >= MAX_INTEGRATION_EVENTS) {
        throw new IntegrationError(`An application can declare at most ${MAX_INTEGRATION_EVENTS} events.`, "integration_catalog_limit");
      }
      const now = new Date();
      const previous = eventRows.get(valid.type);
      const row: Mutable<EventDefinition> = {
        type: valid.type,
        description: valid.description,
        ...(valid.group !== undefined ? { group: valid.group } : {}),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      eventRows.set(valid.type, row);
      return clone(row);
    },

    async retire(type) {
      assertEventType(type);
      const row = eventRows.get(type);
      if (!row) throw new IntegrationError(`Unknown event "${type}".`, "integration_event_unknown");
      if (row.deprecatedAt === undefined) {
        row.deprecatedAt = new Date();
        row.updatedAt = row.deprecatedAt;
      }
      return clone(row);
    },

    async unregister(type) {
      assertEventType(type);
      return eventRows.delete(type);
    },

    async findByType(type) {
      const row = eventRows.get(type);
      return row ? clone(row) : null;
    },

    async search(searchOptions = {}) {
      return [...eventRows.values()]
        .filter((row) => (searchOptions.group === undefined || row.group === searchOptions.group) && (searchOptions.after === undefined || row.type > searchOptions.after))
        .sort((a, b) => (a.type < b.type ? -1 : 1))
        .slice(0, clampCatalogPage(searchOptions.limit))
        .map(clone);
    },

    async count(countOptions = {}) {
      return [...eventRows.values()].filter((row) => countOptions.group === undefined || row.group === countOptions.group).length;
    },
  };

  async function organizationExists(id: string): Promise<boolean> {
    return options.organizations ? (await options.organizations.findById(id)) !== null : true;
  }

  const organizationKeys: OrganizationKeyRepository = {
    async create(input) {
      const valid = assertValidCreateOrganizationKey(input);
      if (!(await organizationExists(input.organizationId))) throw new IntegrationError(`Organization not found: ${input.organizationId}`, "integration_organization_not_found");
      if (keyRows.has(input.id)) throw new IntegrationError(`A key with id "${input.id}" already exists.`, "organization_key_invalid");
      if (input.rotatedFromId !== undefined && keyRows.get(input.rotatedFromId)?.organizationId !== input.organizationId) {
        throw new IntegrationError("A key can only replace a key of its own organization.", "organization_key_invalid");
      }
      const active = [...keyRows.values()].filter((key) => key.organizationId === input.organizationId && isOrganizationKeyActive(key, input.now)).length;
      if (active >= input.maxActive) {
        throw new IntegrationError(`An organization can have at most ${input.maxActive} active keys: revoke one first.`, "organization_key_limit");
      }
      const record: OrganizationKeyRecord = {
        id: input.id,
        organizationId: input.organizationId,
        name: valid.name,
        scopes: valid.scopes,
        hint: input.hint,
        createdAt: input.now,
        createdBy: { ...input.createdBy },
        updatedAt: input.now,
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        ...(input.ratePerSecond !== undefined ? { ratePerSecond: input.ratePerSecond } : {}),
        ...(input.rateBurst !== undefined ? { rateBurst: input.rateBurst } : {}),
        ...(input.rotatedFromId !== undefined ? { rotatedFromId: input.rotatedFromId } : {}),
        version: 1,
        secretHash: input.secretHash,
      };
      keyRows.set(record.id, record);
      return publicKey(record);
    },

    async update(id, input) {
      const valid = assertValidUpdateOrganizationKey(input);
      const record = keyRows.get(id);
      if (!record) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
      if (input.expectedVersion !== undefined && input.expectedVersion !== record.version) {
        throw new IntegrationError("The key changed since it was read.", "organization_key_version_conflict");
      }
      if (record.revokedAt !== undefined) throw new IntegrationError("A revoked key cannot be changed.", "organization_key_invalid");
      const next: Mutable<OrganizationKeyRecord> = { ...record };
      if (valid.name !== undefined) next.name = valid.name;
      if (valid.scopes !== undefined) next.scopes = valid.scopes;
      if (input.ratePerSecond !== undefined) {
        if (input.ratePerSecond === null) {
          delete next.ratePerSecond;
          delete next.rateBurst;
        } else {
          next.ratePerSecond = input.ratePerSecond;
          next.rateBurst = input.rateBurst as number;
        }
      }
      if (input.expiresAt !== undefined) {
        if (input.expiresAt === null) delete next.expiresAt;
        else next.expiresAt = input.expiresAt;
      }
      next.updatedAt = input.now;
      next.version = record.version + 1;
      keyRows.set(id, next);
      return publicKey(next);
    },

    async revoke(id, input) {
      assertIntegrationIdentity(input.by, "revoker");
      const record = keyRows.get(id);
      if (!record) throw new IntegrationError(`Key not found: ${id}`, "organization_key_not_found");
      if (record.revokedAt === undefined) {
        keyRows.set(id, { ...record, revokedAt: input.at, revokedBy: { ...input.by }, updatedAt: input.at, version: record.version + 1 });
      }
      return publicKey(keyRows.get(id)!);
    },

    async findById(id) {
      const record = keyRows.get(id);
      return record ? publicKey(record) : null;
    },

    async findForAuthentication(id) {
      const record = keyRows.get(id);
      if (!record) return null;
      const organization = options.organizations ? await options.organizations.findById(record.organizationId) : { status: "active" as const };
      return { record: clone(record), organizationStatus: organization?.status };
    },

    async search(organizationId, searchOptions = {}) {
      assertIntegrationId(organizationId, "organization id");
      const now = searchOptions.now ?? new Date();
      const after = searchOptions.after;
      return [...keyRows.values()]
        .filter((key) => key.organizationId === organizationId)
        .filter((key) => searchOptions.state === undefined || isOrganizationKeyActive(key, now) === (searchOptions.state === "active"))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .filter((key) => !after || key.createdAt.getTime() < after.createdAt.getTime() || (key.createdAt.getTime() === after.createdAt.getTime() && key.id < after.id))
        .slice(0, clampOrganizationKeyPage(searchOptions.limit))
        .map(publicKey);
    },

    async countActive(organizationId, now) {
      return [...keyRows.values()].filter((key) => key.organizationId === organizationId && isOrganizationKeyActive(key, now)).length;
    },

    async countHoldingScope(scope) {
      return [...keyRows.values()].filter((key) => key.scopes.includes(scope)).length;
    },

    async touch(id, at, minIntervalMs) {
      const record = keyRows.get(id);
      if (!record) return;
      if (record.lastUsedAt === undefined || at.getTime() - record.lastUsedAt.getTime() >= minIntervalMs) keyRows.set(id, { ...record, lastUsedAt: at });
    },
  };

  // A chain serialises transactions so check-then-write sequences cannot interleave, like the lock of the database backends.
  let queue: Promise<unknown> = Promise.resolve();
  const scope: IntegrationTransaction = { scopes, events, organizationKeys, auditLogs };

  return {
    ...scope,
    transaction<T>(callback: (tx: IntegrationTransaction) => Promise<T>): Promise<T> {
      const run = queue.then(async () => {
        const before = { scopes: structuredClone([...scopeRows]), events: structuredClone([...eventRows]), keys: structuredClone([...keyRows]) };
        try {
          return await callback(scope);
        } catch (error) {
          // Like a database rollback: nothing the callback wrote survives a failure.
          scopeRows.clear();
          for (const [key, value] of before.scopes) scopeRows.set(key, value);
          eventRows.clear();
          for (const [key, value] of before.events) eventRows.set(key, value);
          keyRows.clear();
          for (const [key, value] of before.keys) keyRows.set(key, value);
          throw error;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
