import { randomUUID } from "node:crypto";
import { createAuthorizationEngine } from "../authorization/engine.js";
import type { AuthorizationEngine, AuthorizationEngineOptions } from "../authorization/engine.js";
import type { Identity } from "../identity/types.js";
import type { UnioraStorage } from "../storage/types.js";
import type { ScopeDefinition, SearchScopesOptions } from "./catalog.js";
import { IntegrationError } from "./errors.js";
import { generateOrganizationKey, assertOrganizationKeyPrefix } from "./key.js";
import { assertRateSetting } from "./limiter.js";
import type { RateSetting } from "./limiter.js";
import { INTEGRATION_PERMISSIONS } from "./permissions.js";
import type { IntegrationPermissionKeys } from "./permissions.js";
import {
  DEFAULT_MAX_ACTIVE_ORGANIZATION_KEYS,
  MAX_ORGANIZATION_KEYS_CAP,
  MAX_ORGANIZATION_KEY_GRACE_SECONDS,
  assertIntegrationId,
  assertIntegrationIdentity,
  assertOrganizationKeyRate,
  sanitizeOrganizationKeyScopes,
} from "./repository.js";
import type { IntegrationStorage, IntegrationTransaction, OrganizationKeyCursor, SearchOrganizationKeysOptions } from "./repository.js";
import { isOrganizationKeyActive } from "./types.js";
import type { OrganizationKey } from "./types.js";

export interface IntegrationServiceOptions {
  storage: IntegrationStorage;
  /** The organization storage: it answers who may do what, whether the organization is active and which functions it has. */
  organizations: UnioraStorage;
  /** Passed to the authorization engine the service builds. */
  engine?: AuthorizationEngineOptions;
  /** What your keys start with (`"acme_live_"`): your product's name, so secret scanners recognize your keys. Never UNIORA's. */
  keyPrefix: string;
  /** Replace any of the permission keys. */
  permissions?: Partial<IntegrationPermissionKeys>;
  /**
   * The function an organization must have for integrations (the one your plan sells: `"api_access"`). Without it, nothing is created,
   * rotated or widened, and keys stop authenticating if you also pass `isOrganizationAllowed` of this service to the authenticator.
   * Reading and revoking always work, so an organization can clean up after losing the function.
   */
  requiredFeature?: string;
  limits?: {
    /** Active keys per organization, a key in its rotation grace included. Default 10, at most 100. */
    maxActiveKeys?: number;
    /** What a rotation leaves the old key alive for when it is not told. Default 24 hours, at most 7 days. */
    defaultGraceSeconds?: number;
    /** The most a key may be given as its own rate limit; a larger request is refused. */
    maxRate?: RateSetting;
  };
  /** The clock, for tests. */
  now?: () => Date;
}

/** Everything the service does on someone's behalf names that someone (from YOUR authentication, never from a request body). */
export interface IntegrationActor {
  actor: Identity;
  organizationId: string;
}

export interface CreateOrganizationKeyCommand extends IntegrationActor {
  name: string;
  scopes: readonly string[];
  expiresAt?: Date;
  ratePerSecond?: number;
  rateBurst?: number;
}

export interface UpdateOrganizationKeyCommand extends IntegrationActor {
  keyId: string;
  name?: string;
  scopes?: readonly string[];
  ratePerSecond?: number | null;
  rateBurst?: number | null;
  expiresAt?: Date | null;
  expectedVersion?: number;
}

export interface CreatedOrganizationKey {
  readonly key: OrganizationKey;
  /**
   * The whole key. THE ONLY TIME IT EXISTS in a readable form: it is not stored (only its SHA-256 is), cannot be recovered and must
   * be shown to the person once. Never log it and never put it in an audit entry.
   */
  readonly token: string;
}

export interface RotatedOrganizationKey extends CreatedOrganizationKey {
  /** The key that was replaced, with its new expiry (or revoked, when the grace is 0). */
  readonly previous: OrganizationKey;
}

/** The cursor to ask for the page after `key`. */
export const organizationKeyCursor = (key: Pick<OrganizationKey, "createdAt" | "id">): OrganizationKeyCursor => ({ createdAt: key.createdAt, id: key.id });

/**
 * What the Owner of an organization (or whoever holds the permission) does with the API keys of the organization, for the API of YOUR
 * application. Every method names the actor and the organization; the engine decides whether the actor may, and every change is audited
 * in the organization's own log with who did it and never with a secret.
 */
export interface IntegrationService {
  createKey(command: CreateOrganizationKeyCommand): Promise<CreatedOrganizationKey>;
  updateKey(command: UpdateOrganizationKeyCommand): Promise<OrganizationKey>;
  /**
   * A new key with the same name, scopes and limit that works from now on; the old one keeps working for `graceSeconds` (default 24
   * hours, at most 7 days; `0` revokes it at once), so the new one can be deployed with no downtime. The old key counts as active
   * during the grace, and the organization may hold one key more than its limit while it lasts.
   */
  rotateKey(command: IntegrationActor & { keyId: string; graceSeconds?: number }): Promise<RotatedOrganizationKey>;
  /** Idempotent. Takes effect on the next request. */
  revokeKey(command: IntegrationActor & { keyId: string }): Promise<OrganizationKey>;
  getKey(command: IntegrationActor & { keyId: string }): Promise<OrganizationKey | null>;
  /** Newest first, keyset-paged (`organizationKeyCursor(lastKey)`). */
  listKeys(command: IntegrationActor & Pick<SearchOrganizationKeysOptions, "state" | "limit" | "after">): Promise<OrganizationKey[]>;
  /** The scopes a key of the organization can take, for the screen that creates one. Retired scopes are shown with `deprecatedAt`. */
  listScopes(command: IntegrationActor & Pick<SearchScopesOptions, "group" | "limit" | "after">): Promise<ScopeDefinition[]>;
  /** Whether integrations are open for the organization (the `requiredFeature`, when one is configured). Hand it to the authenticator. */
  isOrganizationAllowed(organizationId: string): Promise<boolean>;
}

export function createIntegrationService(options: IntegrationServiceOptions): IntegrationService {
  const { storage } = options;
  assertOrganizationKeyPrefix(options.keyPrefix);
  const permissions: IntegrationPermissionKeys = { ...INTEGRATION_PERMISSIONS, ...options.permissions };
  const now = options.now ?? (() => new Date());
  const engine: AuthorizationEngine = createAuthorizationEngine(options.organizations, options.engine);
  const maxActive = options.limits?.maxActiveKeys ?? DEFAULT_MAX_ACTIVE_ORGANIZATION_KEYS;
  if (!Number.isInteger(maxActive) || maxActive < 1 || maxActive > MAX_ORGANIZATION_KEYS_CAP) {
    throw new RangeError(`limits.maxActiveKeys must be a whole number from 1 to ${MAX_ORGANIZATION_KEYS_CAP}.`);
  }
  const defaultGrace = options.limits?.defaultGraceSeconds ?? 24 * 3600;
  if (!Number.isInteger(defaultGrace) || defaultGrace < 0 || defaultGrace > MAX_ORGANIZATION_KEY_GRACE_SECONDS) {
    throw new RangeError(`limits.defaultGraceSeconds must be a whole number from 0 to ${MAX_ORGANIZATION_KEY_GRACE_SECONDS}.`);
  }
  const maxRate = options.limits?.maxRate;
  if (maxRate) assertRateSetting(maxRate, "limits.maxRate");

  const forbidden = (what: string) => new IntegrationError(`You are not allowed to ${what} in this organization.`, "integration_forbidden");

  async function require(input: IntegrationActor, permission: string, what: string): Promise<void> {
    assertIntegrationIdentity(input.actor, "actor");
    assertIntegrationId(input.organizationId, "organization id");
    if (!(await engine.can({ identity: input.actor, organizationId: input.organizationId, permission }))) throw forbidden(what);
  }

  async function requireFeature(organizationId: string): Promise<void> {
    if (!(await isOrganizationAllowed(organizationId))) {
      throw new IntegrationError("Integrations are not enabled for this organization.", "integration_feature_disabled");
    }
  }

  async function isOrganizationAllowed(organizationId: string): Promise<boolean> {
    if (options.requiredFeature === undefined) return true;
    return options.organizations.features.isEnabled(organizationId, options.requiredFeature);
  }

  function checkRate(perSecond: number | null | undefined, burst: number | null | undefined): void {
    assertOrganizationKeyRate(perSecond, burst);
    if (maxRate && typeof perSecond === "number" && typeof burst === "number" && (perSecond > maxRate.perSecond || burst > maxRate.burst)) {
      throw new IntegrationError(`A key's own limit cannot exceed ${maxRate.perSecond} requests per second with a burst of ${maxRate.burst}.`, "organization_key_invalid");
    }
  }

  /**
   * The scopes must exist in the catalog. Those being `granting` now must not be retired, and each scope in `ceiling` that names a
   * `requiresPermission` needs the actor to hold it: whoever manages keys cannot hand out power they do not have.
   */
  async function checkScopes(actor: IntegrationActor, scopes: readonly string[], rules: { granting: readonly string[]; ceiling: readonly string[] }): Promise<void> {
    const definitions = new Map((await storage.scopes.findMany(scopes)).map((definition) => [definition.key, definition]));
    for (const scope of scopes) {
      const definition = definitions.get(scope);
      if (!definition) throw new IntegrationError(`The scope "${scope}" is not in the catalog.`, "integration_scope_unknown");
      if (rules.granting.includes(scope) && definition.deprecatedAt !== undefined) {
        throw new IntegrationError(`The scope "${scope}" is retired and cannot be given again.`, "integration_scope_deprecated");
      }
      if (rules.ceiling.includes(scope) && definition.requiresPermission !== undefined && !(await engine.can({ identity: actor.actor, organizationId: actor.organizationId, permission: definition.requiresPermission }))) {
        throw new IntegrationError(`You cannot give the scope "${scope}": it needs a permission you do not hold.`, "integration_scope_not_grantable");
      }
    }
  }

  async function ownKey(input: IntegrationActor & { keyId: string }, reader: IntegrationTransaction = storage): Promise<OrganizationKey> {
    assertIntegrationId(input.keyId, "key id");
    const key = await reader.organizationKeys.findById(input.keyId);
    // A key of another organization answers exactly like one that does not exist.
    if (!key || key.organizationId !== input.organizationId) throw new IntegrationError(`Key not found: ${input.keyId}`, "organization_key_not_found");
    return key;
  }

  async function audit(tx: IntegrationTransaction, input: IntegrationActor, action: string, key: OrganizationKey, metadata: Record<string, unknown>): Promise<void> {
    await tx.auditLogs.record({ id: randomUUID(), organizationId: input.organizationId, actor: input.actor, action, target: { type: "organization_key", id: key.id }, metadata: { hint: key.hint, ...metadata } });
  }

  return {
    isOrganizationAllowed,

    async createKey(command) {
      await require(command, permissions.apiKeysManage, "manage API keys");
      await requireFeature(command.organizationId);
      const scopes = sanitizeOrganizationKeyScopes(command.scopes);
      checkRate(command.ratePerSecond, command.rateBurst);
      await checkScopes(command, scopes, { granting: scopes, ceiling: scopes });
      const at = now();
      const generated = generateOrganizationKey(options.keyPrefix);
      const key = await storage.transaction(async (tx) => {
        const created = await tx.organizationKeys.create({
          id: generated.id,
          organizationId: command.organizationId,
          name: command.name,
          scopes,
          secretHash: generated.secretHash,
          hint: generated.hint,
          createdBy: command.actor,
          ...(command.expiresAt ? { expiresAt: command.expiresAt } : {}),
          ...(command.ratePerSecond !== undefined ? { ratePerSecond: command.ratePerSecond } : {}),
          ...(command.rateBurst !== undefined ? { rateBurst: command.rateBurst } : {}),
          maxActive,
          now: at,
        });
        await audit(tx, command, "organization_key.created", created, { name: created.name, scopes: created.scopes, ...(created.expiresAt ? { expiresAt: created.expiresAt.toISOString() } : {}) });
        return created;
      });
      return { key, token: generated.token };
    },

    async updateKey(command) {
      await require(command, permissions.apiKeysManage, "manage API keys");
      const scopes = command.scopes !== undefined ? sanitizeOrganizationKeyScopes(command.scopes) : undefined;
      if (command.ratePerSecond !== undefined || command.rateBurst !== undefined) checkRate(command.ratePerSecond, command.rateBurst);
      const before = await ownKey(command);
      if (scopes !== undefined) {
        const added = scopes.filter((scope) => !before.scopes.includes(scope));
        if (added.length > 0) await requireFeature(command.organizationId);
        await checkScopes(command, scopes, { granting: added, ceiling: added });
      }
      const at = now();
      return storage.transaction(async (tx) => {
        const key = await tx.organizationKeys.update(command.keyId, {
          ...(command.name !== undefined ? { name: command.name } : {}),
          ...(scopes !== undefined ? { scopes } : {}),
          ...(command.ratePerSecond !== undefined ? { ratePerSecond: command.ratePerSecond } : {}),
          ...(command.rateBurst !== undefined ? { rateBurst: command.rateBurst } : {}),
          ...(command.expiresAt !== undefined ? { expiresAt: command.expiresAt } : {}),
          ...(command.expectedVersion !== undefined ? { expectedVersion: command.expectedVersion } : {}),
          now: at,
        });
        await audit(tx, command, "organization_key.updated", key, {
          changed: [command.name !== undefined && "name", scopes !== undefined && "scopes", command.ratePerSecond !== undefined && "rate", command.expiresAt !== undefined && "expiresAt"].filter(Boolean),
          ...(scopes !== undefined ? { scopes: key.scopes } : {}),
          version: key.version,
        });
        return key;
      });
    },

    async rotateKey(command) {
      await require(command, permissions.apiKeysManage, "manage API keys");
      await requireFeature(command.organizationId);
      const grace = command.graceSeconds ?? defaultGrace;
      if (!Number.isInteger(grace) || grace < 0 || grace > MAX_ORGANIZATION_KEY_GRACE_SECONDS) {
        throw new IntegrationError(`graceSeconds is a whole number from 0 to ${MAX_ORGANIZATION_KEY_GRACE_SECONDS}.`, "organization_key_invalid");
      }
      const at = now();
      const old = await ownKey(command);
      if (!isOrganizationKeyActive(old, at)) throw new IntegrationError("Only an active key can be rotated.", "organization_key_invalid");
      // The new key carries the same power, so the actor needs the same ceiling as for a new key; a scope retired since stays (nothing new is given).
      await checkScopes(command, old.scopes, { granting: [], ceiling: old.scopes });
      const generated = generateOrganizationKey(options.keyPrefix);
      return storage.transaction(async (tx) => {
        const created = await tx.organizationKeys.create({
          id: generated.id,
          organizationId: command.organizationId,
          name: old.name,
          scopes: [...old.scopes],
          secretHash: generated.secretHash,
          hint: generated.hint,
          createdBy: command.actor,
          ...(old.expiresAt ? { expiresAt: old.expiresAt } : {}),
          ...(old.ratePerSecond !== undefined && old.rateBurst !== undefined ? { ratePerSecond: old.ratePerSecond, rateBurst: old.rateBurst } : {}),
          rotatedFromId: old.id,
          // The old key still counts during its grace, so the replacement may be one over the limit.
          maxActive: Math.min(maxActive + 1, MAX_ORGANIZATION_KEYS_CAP + 1),
          now: at,
        });
        let previous: OrganizationKey;
        if (grace === 0) {
          previous = await tx.organizationKeys.revoke(old.id, { by: command.actor, at });
        } else {
          const graceEnd = new Date(at.getTime() + grace * 1000);
          const expiresAt = old.expiresAt !== undefined && old.expiresAt.getTime() < graceEnd.getTime() ? old.expiresAt : graceEnd;
          previous = await tx.organizationKeys.update(old.id, { expiresAt, now: at });
        }
        await audit(tx, command, "organization_key.rotated", created, { previousKeyId: old.id, graceSeconds: grace, name: created.name, scopes: created.scopes });
        return { key: created, token: generated.token, previous };
      });
    },

    async revokeKey(command) {
      await require(command, permissions.apiKeysManage, "manage API keys");
      const before = await ownKey(command);
      const at = now();
      return storage.transaction(async (tx) => {
        const key = await tx.organizationKeys.revoke(before.id, { by: command.actor, at });
        // A repeated revoke changes nothing, so it leaves no second entry.
        if (before.revokedAt === undefined) await audit(tx, command, "organization_key.revoked", key, { name: key.name });
        return key;
      });
    },

    async getKey(command) {
      await require(command, permissions.apiKeysRead, "see API keys");
      try {
        return await ownKey(command);
      } catch (error) {
        if (error instanceof IntegrationError && error.code === "organization_key_not_found") return null;
        throw error;
      }
    },

    async listKeys(command) {
      await require(command, permissions.apiKeysRead, "see API keys");
      return storage.organizationKeys.search(command.organizationId, {
        now: now(),
        ...(command.state !== undefined ? { state: command.state } : {}),
        ...(command.limit !== undefined ? { limit: command.limit } : {}),
        ...(command.after !== undefined ? { after: command.after } : {}),
      });
    },

    async listScopes(command) {
      await require(command, permissions.apiKeysRead, "see API keys");
      return storage.scopes.search({
        ...(command.group !== undefined ? { group: command.group } : {}),
        ...(command.limit !== undefined ? { limit: command.limit } : {}),
        ...(command.after !== undefined ? { after: command.after } : {}),
      });
    },
  };
}
