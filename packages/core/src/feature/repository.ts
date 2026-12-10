import { UnioraError, inferErrorCode } from "../shared/errors.js";
import type { FeatureErrorCode } from "../shared/errors.js";
import type { EffectiveFeature, Feature, FeatureChangeMeta, FeatureDefinition, VersionedFeatureDefinition } from "./types.js";

export class FeatureError extends UnioraError {
  constructor(message: string, code?: FeatureErrorCode) {
    super(message, code ?? inferErrorCode("feature", message));
    this.name = "FeatureError";
  }
}

/** Options of `enable` / `disable`: who and why (`FeatureChangeMeta`), plus the optimistic-concurrency guard. */
export interface FeatureToggleOptions extends FeatureChangeMeta {
  /**
   * Apply only if the override is still at this `version` (see `Feature.version`; `0` means "the organization has no
   * override yet"); otherwise the call fails with `feature_version_conflict` and nothing changes. Omitted: last write wins.
   */
  expectedVersion?: number;
}

export interface SetFeatureDefaultOptions {
  /** Apply only if this is still the definition's version. */
  expectedVersion: number;
}

export interface RegisterFeatureInput {
  /**
   * Stable, URL-safe handle, unique across the whole catalog (global,
   * like `Permission.key` — a feature isn't scoped to one organization).
   * Optional — derived from `name` when omitted (see `resolveFeatureKey`).
   */
  key?: string;
  name: string;
  description?: string;
  /**
   * Whether organizations WITHOUT an override get the feature. Defaults to `false`. Re-registering is a
   * full upsert, so omitting it on a later `register` resets it to `false` — pass it every time.
   */
  defaultEnabled?: boolean;
  /**
   * Key of an already-registered feature this one depends on (effective = own state AND parent's).
   * Rejected (`FeatureError`, `feature_parent_invalid`) if it is unknown, is the feature itself, would close a
   * cycle, or would make the chain deeper than `MAX_FEATURE_DEPTH`. Re-registering without it detaches the feature.
   */
  parentKey?: string;
}

export interface SearchFeaturesOptions {
  limit?: number;
  /** Keyset cursor — only features whose `key` sorts strictly after this one are returned. */
  after?: string;
  /** Case-insensitive substring match against `key` or `name`. Empty/omitted matches everything. */
  query?: string;
  /** Only features EFFECTIVELY enabled for this organization (override or default, and every parent on). */
  enabledIn?: string;
}

export interface DisableEverywhereResult {
  /** Overrides that were on and are now off. */
  disabledOverrides: number;
  /** `true` if the feature was on by default for organizations without an override — the default is now off. */
  defaultWasEnabled: boolean;
}

export interface FeatureUsage {
  /** Organizations where the feature is currently enabled. */
  enabledCount: number;
  /** Up to `sampleSize` of those organization ids, in a stable order — for a "used by…" preview. */
  sampleOrganizationIds: string[];
}

interface FeatureDefaultRepository {
  /** Looks up a definition by its exact key, including its current version. */
  findByKey(key: string): Promise<VersionedFeatureDefinition | undefined>;
  /**
   * Changes the default for organizations without overrides. Explicit overrides and catalog metadata are preserved.
   * Turning the default on clears the kill-switch reason and date. Every accepted write advances the version.
   * Rejects unknown keys and stale versions (`feature_unknown`, `feature_definition_version_conflict`).
   */
  setDefault(key: string, defaultEnabled: boolean, options: SetFeatureDefaultOptions): Promise<VersionedFeatureDefinition>;
}

/** A backend with an exact definition lookup and guarded default changes. */
export interface VersionedFeatureRepository extends FeatureRepository {
  register(input: RegisterFeatureInput): Promise<VersionedFeatureDefinition>;
  findByKey: FeatureDefaultRepository["findByKey"];
  setDefault: FeatureDefaultRepository["setDefault"];
}

export interface FeatureRepository extends Partial<FeatureDefaultRepository> {
  /**
   * Creates or updates a catalog entry — idempotent upsert, same contract
   * as `PermissionRepository.register` (re-registering the same `key`
   * with new `name`/`description` updates it, it never throws on an
   * existing key). `name` is sanitized and `key` resolved/validated the
   * same way as `Organization.slug`/`Role.key` (see `resolveFeatureKey`).
   */
  register(input: RegisterFeatureInput): Promise<FeatureDefinition>;
  /** Whole catalog, unpaginated — internal aggregation only. UIs should use `search`. */
  listCatalog(): Promise<FeatureDefinition[]>;
  /** Paginated, optionally filtered catalog (keyset on `key`, never `offset`). */
  search(options?: SearchFeaturesOptions): Promise<FeatureDefinition[]>;
  /** Total catalog entries matching `query` (or all, if omitted). */
  count(options?: { query?: string; enabledIn?: string }): Promise<number>;
  /**
   * For each given feature key: how many organizations have it enabled plus
   * a small sample of those organization ids. One call for a whole page —
   * never one lookup per feature or per organization. Keys enabled nowhere
   * are present with `{ enabledCount: 0, sampleOrganizationIds: [] }`.
   */
  /**
   * Which of `keys` are EFFECTIVELY enabled for `organizationId` (override, else the feature's default,
   * and every parent on) — one call for a whole page of features.
   */
  enabledKeys(organizationId: string, keys: string[]): Promise<string[]>;
  /**
   * Effectively enabled features per organization for a batch of organization ids, in
   * one call. Every requested id is present (`0` when none enabled).
   */
  countEnabledByOrganization(organizationIds: string[]): Promise<Record<string, number>>;
  summarizeUsage(keys: string[], sampleSize: number): Promise<Record<string, FeatureUsage>>;
  /**
   * Turns the feature on for one organization (an explicit override). Rejects (`FeatureError`,
   * `feature_unknown`, fail-closed) if `key` was never registered via `register()`. `meta` records who did it
   * and why on the override (`updatedAt` is always recorded).
   */
  enable(organizationId: string, key: string, meta?: FeatureToggleOptions): Promise<void>;
  /** Same as `enable`, for turning it off. Rejects (`feature_unknown`) if `key` was never registered. */
  disable(organizationId: string, key: string, meta?: FeatureToggleOptions): Promise<void>;
  /**
   * Applies several on/off changes to one organization atomically: either every key is applied or — if any
   * is unregistered — none is (`feature_unknown`). The same `meta` is recorded on each.
   */
  setMany(organizationId: string, changes: Record<string, boolean>, meta?: FeatureChangeMeta): Promise<void>;
  /**
   * Kill switch: turns the feature off in EVERY organization — all overrides that were on are switched off
   * and the feature's default becomes off, so organizations without an override are covered too. To bring
   * it back, use `setDefault` and/or `enable` it per organization.
   * Rejects (`feature_unknown`) for an unregistered key.
   */
  disableEverywhere(key: string, meta?: FeatureChangeMeta): Promise<DisableEverywhereResult>;
  /**
   * The effective answer for one feature: the organization's override if it has one, else the feature's
   * `defaultEnabled`; and `false` whenever a parent is off. Unknown keys are `false` (fail-closed).
   */
  isEnabled(organizationId: string, key: string): Promise<boolean>;
  /**
   * The whole catalog resolved for one organization, with the reason each feature is on or off
   * (`enabled`, `disabled`, `default`, `parent_disabled`) — one call for a settings screen.
   * Optionally restricted to `keys`.
   */
  listEffective(organizationId: string, options?: { keys?: string[] }): Promise<EffectiveFeature[]>;
  /**
   * `listEffective` for MANY organizations in one call (at most 500 ids; `feature_invalid` beyond that): a map from
   * every requested organization id to its resolved features, optionally restricted to `keys`. Use it for an admin
   * table ("which of these 50 organizations has Chat and Files on?") instead of one call per organization.
   */
  listEffectiveMany(organizationIds: string[], options?: { keys?: string[] }): Promise<Record<string, EffectiveFeature[]>>;
  /** The organization's explicit overrides only (rows), not the effective state — use `listEffective` for that. */
  listByOrganization(organizationId: string): Promise<Feature[]>;
  /**
   * Removes a catalog entry. Rejects (`FeatureError`) if `key` was never
   * registered (`feature_unknown`), if another feature names it as parent (`feature_has_children`), or if it is
   * currently enabled for at least one organization (`feature_in_use`) — the caller must disable it everywhere
   * first (`disableEverywhere`). Same
   * cross-tenant safety rationale as `PermissionRepository.unregister`
   * (uniora-security-engineering skill §59). Per-organization toggles left
   * disabled for this key are removed as part of the same operation.
   */
  unregister(key: string): Promise<void>;
}

/** Validates the input to the guarded catalog write for every backend. */
export function assertFeatureDefaultInput(defaultEnabled: boolean, options: SetFeatureDefaultOptions): number {
  const version = options?.expectedVersion;
  if (typeof defaultEnabled !== "boolean" || !Number.isSafeInteger(version) || version < 1) {
    throw new FeatureError("setDefault requires a boolean and a positive expectedVersion.", "feature_invalid");
  }
  return version;
}

/** The most organizations `listEffectiveMany` resolves in one call. */
export const MAX_EFFECTIVE_MANY = 500;

/** Throws `FeatureError` (`feature_invalid`) when `listEffectiveMany` is asked for too many organizations. */
export function assertEffectiveManyInput(organizationIds: string[]): void {
  if (!Array.isArray(organizationIds)) throw new FeatureError("organizationIds must be a list.", "feature_invalid");
  if (organizationIds.length > MAX_EFFECTIVE_MANY) {
    throw new FeatureError(`At most ${MAX_EFFECTIVE_MANY} organizations per call.`, "feature_invalid");
  }
}

/** Trims and caps the free-text `reason` of a change; `undefined` when empty. */
export function sanitizeFeatureChangeReason(reason: string | undefined): string | undefined {
  const trimmed = reason?.trim();
  return trimmed ? trimmed.slice(0, 500) : undefined;
}
