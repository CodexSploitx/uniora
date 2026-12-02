import type { UnioraStorage, UnioraTransaction } from "../storage/types.js";
import { EntitlementError, assertValidEntitlementKey } from "../entitlement/repository.js";
import type { EntitlementLimitSource } from "../entitlement/types.js";
import { UnioraError } from "../shared/errors.js";

export type SeatErrorCode = "seats_exceeded" | "seats_entitlement_unknown" | "seats_invalid";

/**
 * An organization has no free seat (`seats_exceeded`), the entitlement that holds the limit is not defined
 * (`seats_entitlement_unknown`: a wiring mistake of the host, never the caller's) or the request itself is malformed (`seats_invalid`).
 */
export class SeatError extends UnioraError {
  constructor(
    message: string,
    code: SeatErrorCode = "seats_invalid",
    /** The organization's limit (`seats_exceeded` only). */
    readonly limit?: number,
    /** Seats taken when the request was refused. At least this many when `capped`. */
    readonly used?: number,
  ) {
    super(message, code);
    this.name = "SeatError";
  }
}

/** Wires seats to an entitlement: its limit (its override for the organization, or its default) is the number of seats. */
export interface SeatsOptions {
  /**
   * Key of the entitlement whose limit is the number of seats (for example `seats`). It must be defined
   * (`storage.entitlements.define({ key: "seats", defaultLimit: 5 })`); a limit of `null` is unlimited. Only the LIMIT is read from it:
   * UNIORA never stores usage for seats, it counts them (members plus invitations that can still be accepted), so the figure can't drift.
   */
  entitlement: string;
}

/** How many seats an organization has, and how many are taken. */
export interface SeatUsage {
  readonly organizationId: string;
  readonly entitlement: string;
  /** `null` is unlimited. */
  readonly limit: number | null;
  readonly source: EntitlementLimitSource;
  /** Memberships of the organization, whatever their status (a blocked or suspended member still holds a seat). */
  readonly members: number;
  /** Invitations that can still be accepted: `pending` and not expired. */
  readonly invitations: number;
  /** `members + invitations`. */
  readonly used: number;
  /** `limit - used`, at least 0; `null` when unlimited. */
  readonly remaining: number | null;
  /** No seat is free (`remaining === 0`); an unlimited organization is never full. */
  readonly full: boolean;
  /** The counts stopped at a bound (`limit + 1`, or 100 000 when unlimited) instead of reading every row: they are at least that many. */
  readonly capped: boolean;
}

/** How far to count an organization with no limit: a figure to show, not one to decide on. */
export const UNLIMITED_SEAT_COUNT_CAP = 100_000;

/** The advisory lock every seat-taking write of one organization holds, so two of them can't both see the last free seat. */
export function seatLockKey(organizationId: string): string {
  return `uniora:seats:${organizationId}`;
}

type SeatReader = Pick<UnioraTransaction, "entitlements" | "memberships" | "invitations">;

async function limitOf(tx: SeatReader, organizationId: string, entitlement: string, at: Date) {
  try {
    return await tx.entitlements.get(organizationId, entitlement, { now: at });
  } catch (error) {
    if (error instanceof EntitlementError && error.code === "entitlement_unknown") {
      throw new SeatError(`The entitlement "${entitlement}" that holds the number of seats is not defined.`, "seats_entitlement_unknown");
    }
    throw error;
  }
}

/** Counts the seats of one organization. Reads only; take `seatLockKey` first if the answer decides a write. */
export async function readSeatUsage(tx: SeatReader, organizationId: string, entitlement: string, at: Date): Promise<SeatUsage> {
  const standing = await limitOf(tx, organizationId, entitlement, at);
  const limit = standing.limit;
  const cap = (limit ?? UNLIMITED_SEAT_COUNT_CAP) + 1;
  const members = await tx.memberships.count({ organizationId, limit: cap });
  const invitations = await tx.invitations.count(organizationId, { usableAt: at, limit: cap });
  const used = members + invitations;
  return {
    organizationId,
    entitlement,
    limit,
    source: standing.source,
    members,
    invitations,
    used,
    remaining: limit === null ? null : Math.max(limit - used, 0),
    full: limit !== null && used >= limit,
    capped: members >= cap || invitations >= cap,
  };
}

/**
 * Throws `SeatError("seats_exceeded")` unless `wanted` more seats fit under the limit. Counts only as far as it has to (the limit, not
 * the table), so its cost is bounded by the number of seats the organization may have. Call it with `seatLockKey` held, inside the
 * transaction that takes the seat.
 */
export async function assertSeatRoom(tx: SeatReader, organizationId: string, entitlement: string, at: Date, wanted = 1): Promise<void> {
  const { limit } = await limitOf(tx, organizationId, entitlement, at);
  if (limit === null) return;
  // `Math.max(…, 1)`: a limit of 0 must not read as "no bound" in a backend that treats 0 as absent.
  const members = await tx.memberships.count({ organizationId, limit: Math.max(limit, 1) });
  if (members + wanted <= limit) {
    // Everything counted up to `limit - members` can still leave room; one more than that cannot.
    const invitations = await tx.invitations.count(organizationId, { usableAt: at, limit: limit - members });
    if (members + invitations + wanted <= limit) return;
    throw exceeded(limit, members + invitations);
  }
  throw exceeded(limit, members);
}

function exceeded(limit: number, used: number): SeatError {
  return new SeatError(
    limit === 0 ? "This organization has no seats." : `This organization has used all of its ${limit} seats.`,
    "seats_exceeded",
    limit,
    used,
  );
}

export interface SeatServiceOptions extends SeatsOptions {
  storage: UnioraStorage;
  /** Clock, injectable for tests. */
  now?: () => Date;
}

export interface TakeSeatsOptions {
  /** How many seats the work needs. Default 1. */
  seats?: number;
}

/**
 * Seats of an organization, for whoever adds members themselves (an import, a sign-up flow, an admin screen of the host) and for
 * screens that show "3 of 5 seats". The invitation service has its own tie to the same count (`seats` option); this is the same
 * rule for everything else.
 *
 * The count is never stored: it is the memberships of the organization plus the invitations that can still be accepted, read in the
 * same transaction as the write, so removing a member, revoking an invitation or letting one expire frees its seat by itself.
 */
export interface SeatService {
  /** What the organization has and what is taken. */
  status(organizationId: string): Promise<SeatUsage>;
  /**
   * Runs `work` in a storage transaction in which `seats` (default 1) seats are free, after taking the organization's seat lock, so
   * two callers can't both take the last one. Whatever `work` writes (typically `tx.memberships.create(...)`) commits with the check.
   * Refuses with `SeatError("seats_exceeded")` and runs nothing when they don't fit.
   */
  withSeats<T>(organizationId: string, work: (tx: UnioraTransaction) => Promise<T>, options?: TakeSeatsOptions): Promise<T>;
}

export function createSeatService(options: SeatServiceOptions): SeatService {
  const { storage } = options;
  const entitlement = assertValidEntitlementKey(options.entitlement);
  const now = options.now ?? (() => new Date());
  return {
    status: (organizationId) => storage.transaction((tx) => readSeatUsage(tx, organizationId, entitlement, now())),
    withSeats: async (organizationId, work, takeOptions) => {
      const wanted = takeOptions?.seats ?? 1;
      if (!Number.isSafeInteger(wanted) || wanted < 1 || wanted > 100_000) {
        throw new SeatError("seats must be a whole number between 1 and 100000.");
      }
      return storage.transaction(async (tx) => {
        await tx.lock?.(seatLockKey(organizationId));
        await assertSeatRoom(tx, organizationId, entitlement, now(), wanted);
        return work(tx);
      });
    },
  };
}
