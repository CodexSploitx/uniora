import { assertValidImplications, impliedByClosure, sanitizeImplies } from "../permission/implications.js";
import { assertValidPermissionKey } from "../permission/key.js";
import { PermissionError } from "../permission/repository.js";
import { IntegrationError } from "./errors.js";

/** The most scopes and the most events one application can declare: the catalog is application-sized, never tenant-sized. */
export const MAX_INTEGRATION_SCOPES = 1000;
export const MAX_INTEGRATION_EVENTS = 1000;
export const MAX_INTEGRATION_KEY_LENGTH = 100;
export const MAX_INTEGRATION_EVENT_LENGTH = 120;
export const MAX_INTEGRATION_DESCRIPTION_LENGTH = 300;
export const MAX_INTEGRATION_GROUP_LENGTH = 100;
export const MAX_IMPLIED_SCOPES = 20;
export const MAX_SCOPE_IMPLICATION_DEPTH = 8;

/** `resource:action`, lowercase words, digits and `_`, two or more segments (`invoices:read`, `invoices:lines:write`). */
const SCOPE_PATTERN = /^[a-z][a-z0-9_]*(?::[a-z0-9_]+)+$/;
/** The same shape as an outbox event type, without wildcards: `invoice.paid`. */
const EVENT_PATTERN = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;

/** A permission of the application's API that an API key can hold (`invoices:read`). */
export interface ScopeDefinition {
  readonly key: string;
  readonly description: string;
  readonly group?: string;
  /** Shown as dangerous by a screen that lets people pick scopes. It grants nothing and blocks nothing by itself. */
  readonly sensitive: boolean;
  /**
   * The permission of the ORGANIZATION that a member must hold to give this scope to a key (the ceiling): without it, whoever
   * manages keys could hand out power they do not have themselves.
   */
  readonly requiresPermission?: string;
  /** Scopes it grants as well (`invoices:write` implies `invoices:read`). */
  readonly implies: readonly string[];
  /** Set when it was retired: it cannot be given again; keys that already hold it keep it. */
  readonly deprecatedAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RegisterScopeInput {
  key: string;
  description: string;
  group?: string;
  sensitive?: boolean;
  requiresPermission?: string;
  implies?: readonly string[];
}

/** An event of the application that an organization may subscribe a webhook to (`invoice.paid`). */
export interface EventDefinition {
  readonly type: string;
  readonly description: string;
  readonly group?: string;
  readonly deprecatedAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RegisterEventInput {
  type: string;
  description: string;
  group?: string;
}

export interface SearchScopesOptions {
  group?: string;
  limit?: number;
  /** Keyset cursor: the `key` of the last scope of the previous page; results are ordered by `key`. */
  after?: string;
}

export interface SearchEventsOptions {
  group?: string;
  limit?: number;
  /** Keyset cursor: the `type` of the last event of the previous page; results are ordered by `type`. */
  after?: string;
}

export interface ScopeCatalogRepository {
  /**
   * Creates or replaces a definition (an idempotent upsert, like `features.register`: pass every field each time; omitting `implies`
   * clears it, and registering a retired scope brings it back). `integration_implication_invalid` for an unknown, self-referencing,
   * cyclic or too deep implication; `integration_catalog_limit` past 1000.
   */
  register(input: RegisterScopeInput): Promise<ScopeDefinition>;
  /** Marks it retired, idempotently. `integration_scope_unknown` when it does not exist. */
  retire(key: string): Promise<ScopeDefinition>;
  /**
   * Removes the definition. `integration_in_use` while a key holds the scope; `integration_has_dependents` while another scope implies it.
   * `false` when it was not there.
   */
  unregister(key: string): Promise<boolean>;
  findByKey(key: string): Promise<ScopeDefinition | null>;
  /** The definitions of these keys that exist (at most 100 keys). */
  findMany(keys: readonly string[]): Promise<ScopeDefinition[]>;
  /** Ordered by `key`, keyset-paged. */
  search(options?: SearchScopesOptions): Promise<ScopeDefinition[]>;
  count(options?: Pick<SearchScopesOptions, "group">): Promise<number>;
  /** Every scope and what it implies directly. Bounded by `MAX_INTEGRATION_SCOPES`, so it is cheap enough to cache for a minute. */
  implicationGraph(): Promise<Map<string, string[]>>;
}

export interface EventCatalogRepository {
  /** An idempotent upsert; registering a retired event brings it back. `integration_catalog_limit` past 1000. */
  register(input: RegisterEventInput): Promise<EventDefinition>;
  retire(type: string): Promise<EventDefinition>;
  /** `integration_in_use` while a webhook endpoint listens to exactly this event. `false` when it was not there. */
  unregister(type: string): Promise<boolean>;
  findByType(type: string): Promise<EventDefinition | null>;
  search(options?: SearchEventsOptions): Promise<EventDefinition[]>;
  count(options?: Pick<SearchEventsOptions, "group">): Promise<number>;
}

export function isScopeKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_INTEGRATION_KEY_LENGTH && SCOPE_PATTERN.test(value);
}

export function assertScopeKey(value: unknown): asserts value is string {
  if (!isScopeKey(value)) {
    throw new IntegrationError(
      `A scope looks like resource:action (lowercase letters, digits and _, two or more segments, at most ${MAX_INTEGRATION_KEY_LENGTH} characters).`,
      "integration_scope_invalid",
    );
  }
}

export function isEventType(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_INTEGRATION_EVENT_LENGTH && EVENT_PATTERN.test(value);
}

export function assertEventType(value: unknown): asserts value is string {
  if (!isEventType(value)) {
    throw new IntegrationError(
      `An event type is lowercase words joined by dots, such as invoice.paid (at most ${MAX_INTEGRATION_EVENT_LENGTH} characters).`,
      "integration_event_invalid",
    );
  }
}

/** Trims and folds whitespace; refuses control and invisible formatting characters, and empty or oversized text. */
export function sanitizeIntegrationText(value: unknown, what: string, max: number, code: "integration_invalid" | "integration_group_invalid" = "integration_invalid"): string {
  if (typeof value !== "string") throw new IntegrationError(`The ${what} must be text.`, code);
  const given = value.trim();
  const folded = given.replace(/\s+/g, " ");
  if (folded === "" || folded.length > max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(folded)) {
    throw new IntegrationError(`The ${what} must be 1 to ${max} characters, without control or invisible formatting characters.`, code);
  }
  return folded;
}

export function sanitizeIntegrationGroup(group: unknown): string | undefined {
  if (group === undefined) return undefined;
  const trimmed = typeof group === "string" ? group.trim() : group;
  if (trimmed === "") return undefined;
  return sanitizeIntegrationText(group, "group", MAX_INTEGRATION_GROUP_LENGTH, "integration_group_invalid");
}

/** Everything `ScopeCatalogRepository.register` checks about the input itself, shared by every backend. */
export function assertValidRegisterScope(input: RegisterScopeInput): {
  key: string;
  description: string;
  group: string | undefined;
  sensitive: boolean;
  requiresPermission: string | undefined;
  implies: string[];
} {
  assertScopeKey(input.key);
  let requiresPermission: string | undefined;
  if (input.requiresPermission !== undefined) {
    try {
      requiresPermission = assertValidPermissionKey(input.requiresPermission);
    } catch (error) {
      if (error instanceof PermissionError) throw new IntegrationError(`requiresPermission: ${error.message}`, "integration_invalid");
      throw error;
    }
  }
  let implies: string[];
  try {
    implies = sanitizeImplies(input.implies === undefined ? undefined : [...input.implies]);
  } catch (error) {
    if (error instanceof PermissionError) throw new IntegrationError("`implies` must be a list of scope keys, at most 20.", "integration_implication_invalid");
    throw error;
  }
  for (const implied of implies) assertScopeKey(implied);
  return {
    key: input.key,
    description: sanitizeIntegrationText(input.description, "description", MAX_INTEGRATION_DESCRIPTION_LENGTH),
    group: sanitizeIntegrationGroup(input.group),
    sensitive: input.sensitive === true,
    requiresPermission,
    implies,
  };
}

export function assertValidRegisterEvent(input: RegisterEventInput): { type: string; description: string; group: string | undefined } {
  assertEventType(input.type);
  return {
    type: input.type,
    description: sanitizeIntegrationText(input.description, "description", MAX_INTEGRATION_DESCRIPTION_LENGTH),
    group: sanitizeIntegrationGroup(input.group),
  };
}

/** Whether registering `key` with `implies` keeps the scope graph sound (known targets, no cycle, bounded depth). */
export function assertValidScopeImplications(graph: ReadonlyMap<string, readonly string[]>, key: string, implies: readonly string[]): void {
  try {
    assertValidImplications(graph, key, implies);
  } catch (error) {
    if (error instanceof PermissionError) throw new IntegrationError(error.message.replace(/ermission/g, "cope"), "integration_implication_invalid");
    throw error;
  }
}

/** Every scope that implies `key`, directly or not. */
export const scopesImplying = impliedByClosure;

export function clampCatalogPage(limit: number | undefined): number {
  return Math.min(Math.max(Math.trunc(limit ?? 50), 1), 200);
}
