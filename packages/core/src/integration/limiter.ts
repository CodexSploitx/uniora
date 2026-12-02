import type { RateLimitRepository } from "../api/rate-limit.js";
import { IntegrationError } from "./errors.js";
import { assertOrganizationKeyRate } from "./repository.js";
import type { OrganizationKey } from "./types.js";

export interface RateSetting {
  /** Steady refill, requests per second. */
  readonly perSecond: number;
  /** Bucket size: the most a quiet key can send at once. */
  readonly burst: number;
}

export interface RateDecision {
  readonly allowed: boolean;
  /** Requests left in the bucket after this one. */
  readonly remaining: number;
  readonly limit: number;
  /** Seconds until one more request would be allowed (0 when allowed). */
  readonly retryAfterSeconds: number;
}

export interface OrganizationKeyLimiterOptions {
  /** The shared buckets (`ApiCredentialStorage.rateLimits`): every instance of your API draws from one budget per key. */
  rateLimits: RateLimitRepository;
  /** What a key without a limit of its own gets. */
  default: RateSetting;
  /** The most any key may be given, whatever its own setting says (the plan's ceiling). Defaults to `default`'s double. */
  max?: RateSetting;
  /** What a process that cannot reach the shared store uses instead; a store failure is never "no limit". Default: the key's own rate, per process. */
  onError?: (error: unknown) => void;
  now?: () => number;
}

/** The rate a key really gets: its own, else the default, never above the maximum. */
export function effectiveRate(key: Pick<OrganizationKey, "ratePerSecond" | "rateBurst">, defaults: RateSetting, max: RateSetting = { perSecond: defaults.perSecond * 2, burst: defaults.burst * 2 }): RateSetting {
  const own = key.ratePerSecond !== undefined && key.rateBurst !== undefined ? { perSecond: key.ratePerSecond, burst: key.rateBurst } : defaults;
  return { perSecond: Math.min(own.perSecond, max.perSecond), burst: Math.min(own.burst, max.burst) };
}

const LEASE_TTL_MS = 2_000;
const MAX_ENTRIES = 10_000;
const ERROR_REPORT_EVERY_MS = 30_000;

/**
 * The rate limit of the keys of the organizations: one token bucket per key, kept in the shared store so that every instance of your
 * API draws from the same budget. An instance does not ask for every request: it takes a LEASE of a tenth of the burst and spends it
 * on its own, and tokens not spent within two seconds are dropped. If the store fails, the process limits the key by itself (at the
 * key's rate, so a database hiccup never means "no limit"). It is a limit, not a ledger: across instances the total can be a few
 * tokens above the rate while leases are in flight.
 */
export interface OrganizationKeyLimiter {
  take(key: Pick<OrganizationKey, "id" | "ratePerSecond" | "rateBurst">): Promise<RateDecision>;
}

export function createOrganizationKeyLimiter(options: OrganizationKeyLimiterOptions): OrganizationKeyLimiter {
  const now = options.now ?? Date.now;
  assertOrganizationKeyRate(options.default.perSecond, options.default.burst);
  if (options.max) assertOrganizationKeyRate(options.max.perSecond, options.max.burst);
  const held = new Map<string, { tokens: number; expiresAt: number; emptyUntil: number }>();
  const pending = new Map<string, Promise<void>>();
  const local = new Map<string, { tokens: number; at: number }>();
  let lastReport = 0;

  const bucketKey = (keyId: string) => `ok_${keyId}`;

  function takeLocal(id: string, rate: RateSetting): RateDecision {
    const at = now();
    const bucket = local.get(id) ?? { tokens: rate.burst, at };
    local.delete(id);
    bucket.tokens = Math.min(rate.burst, bucket.tokens + ((at - bucket.at) / 1000) * rate.perSecond);
    bucket.at = at;
    const allowed = bucket.tokens >= 1;
    if (allowed) bucket.tokens -= 1;
    local.set(id, bucket);
    while (local.size > MAX_ENTRIES) local.delete(local.keys().next().value as string);
    return { allowed, remaining: Math.floor(bucket.tokens), limit: rate.burst, retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((1 - bucket.tokens) / rate.perSecond)) };
  }

  function refill(id: string, rate: RateSetting): Promise<void> {
    let inflight = pending.get(id);
    if (!inflight) {
      inflight = options.rateLimits
        .lease({ key: bucketKey(id), perSecond: rate.perSecond, burst: rate.burst, amount: Math.max(1, Math.ceil(rate.burst / 10)) })
        .then((granted) => {
          held.delete(id);
          held.set(id, { tokens: granted, expiresAt: now() + LEASE_TTL_MS, emptyUntil: granted > 0 ? 0 : now() + Math.max(100, 1000 / rate.perSecond) });
          while (held.size > MAX_ENTRIES) held.delete(held.keys().next().value as string);
        })
        .finally(() => {
          pending.delete(id);
        });
      pending.set(id, inflight);
    }
    return inflight;
  }

  return {
    async take(key) {
      const rate = effectiveRate(key, options.default, options.max);
      const id = key.id;
      for (let attempt = 0; attempt < 2; attempt++) {
        const entry = held.get(id);
        if (entry && entry.expiresAt > now() && entry.tokens >= 1) {
          entry.tokens -= 1;
          return { allowed: true, remaining: Math.floor(entry.tokens), limit: rate.burst, retryAfterSeconds: 0 };
        }
        // A bucket that was empty a moment ago is not asked again until a token could have come back.
        if (entry && entry.tokens < 1 && entry.emptyUntil > now()) break;
        try {
          await refill(id, rate);
        } catch (error) {
          const at = now();
          if (at - lastReport >= ERROR_REPORT_EVERY_MS) {
            lastReport = at;
            options.onError?.(error);
          }
          return takeLocal(id, rate);
        }
      }
      return { allowed: false, remaining: 0, limit: rate.burst, retryAfterSeconds: Math.max(1, Math.ceil(1 / rate.perSecond)) };
    },
  };
}

/** Throws unless `rate` is a sane setting: used for the options of the service, so a typo fails at start-up. */
export function assertRateSetting(rate: RateSetting, what: string): void {
  try {
    assertOrganizationKeyRate(rate.perSecond, rate.burst);
  } catch (error) {
    if (error instanceof IntegrationError) throw new RangeError(`${what}: ${error.message}`);
    throw error;
  }
}
