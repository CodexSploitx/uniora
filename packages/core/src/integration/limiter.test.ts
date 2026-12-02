import { describe, expect, it } from "vitest";
import { createMemoryApiCredentialStorage } from "../api/memory.js";
import { createOrganizationKeyLimiter, effectiveRate } from "./limiter.js";

describe("effectiveRate", () => {
  it("uses the key's own rate, else the default, never above the maximum", () => {
    const defaults = { perSecond: 10, burst: 20 };
    expect(effectiveRate({}, defaults)).toEqual({ perSecond: 10, burst: 20 });
    expect(effectiveRate({ ratePerSecond: 5, rateBurst: 8 }, defaults)).toEqual({ perSecond: 5, burst: 8 });
    expect(effectiveRate({ ratePerSecond: 500, rateBurst: 900 }, defaults, { perSecond: 50, burst: 100 })).toEqual({ perSecond: 50, burst: 100 });
    // Without a maximum, a key may be given up to twice the default.
    expect(effectiveRate({ ratePerSecond: 500, rateBurst: 900 }, defaults)).toEqual({ perSecond: 20, burst: 40 });
  });
});

describe("the limiter of organization keys", () => {
  it("gives each key its own budget out of the shared store, and refuses once it is spent", async () => {
    const { rateLimits } = createMemoryApiCredentialStorage();
    const limiter = createOrganizationKeyLimiter({ rateLimits, default: { perSecond: 100, burst: 10 } });
    const a = { id: "keyAAAAAAAAAAAAA", ratePerSecond: 100, rateBurst: 10 };
    const b = { id: "keyBBBBBBBBBBBBB" };
    let allowed = 0;
    for (let index = 0; index < 30; index++) if ((await limiter.take(a)).allowed) allowed += 1;
    expect(allowed).toBeGreaterThanOrEqual(10);
    expect(allowed).toBeLessThanOrEqual(11); // the store refills a little while the loop runs
    const refused = await limiter.take(a);
    expect(refused).toMatchObject({ allowed: false, remaining: 0, limit: 10 });
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    // Another key is untouched.
    expect((await limiter.take(b)).allowed).toBe(true);
    // Time gives tokens back.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((await limiter.take(a)).allowed).toBe(true);
  });

  it("falls back to a limit of its own when the store fails: an outage is never 'no limit'", async () => {
    const errors: unknown[] = [];
    const limiter = createOrganizationKeyLimiter({
      rateLimits: { lease: () => Promise.reject(new Error("db down")) },
      default: { perSecond: 1, burst: 3 },
      onError: (error) => errors.push(error),
      now: () => 1_000_000,
    });
    const results = [];
    for (let index = 0; index < 5; index++) results.push((await limiter.take({ id: "keyCCCCCCCCCCCCC" })).allowed);
    expect(results).toEqual([true, true, true, false, false]);
    expect(errors).toHaveLength(1);
  });
});
