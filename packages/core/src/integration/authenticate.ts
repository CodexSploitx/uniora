import { randomBase62 } from "../api/key.js";
import { bearerToken, hashApiKeySecret, verifyApiKeySecret } from "../api/key.js";
import { parseOrganizationKey } from "./key.js";
import type { IntegrationStorage } from "./repository.js";
import { isOrganizationKeyActive } from "./types.js";
import type { OrganizationKeyPrincipal } from "./types.js";

/** `lastUsedAt` is refreshed at most this often per key, so authenticating does not write on every request. */
export const ORGANIZATION_KEY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
/** How long a process remembers the scope implications of the catalog. */
export const SCOPE_GRAPH_TTL_MS = 60 * 1000;

export interface OrganizationKeyAuthenticatorOptions {
  storage: Pick<IntegrationStorage, "organizationKeys" | "scopes">;
  /** The prefixes your keys carry (`["acme_live_"]`; list several to accept an old one while you change it). */
  prefixes: readonly string[];
  /**
   * Whether the organization may use integrations right now (the function your plan sells, say). Asked only after the key itself
   * proved valid. A key of an organization for which it answers `false` authenticates as nobody.
   */
  isOrganizationAllowed?: (organizationId: string) => Promise<boolean>;
  now?: () => Date;
  /** Default: five minutes. */
  touchIntervalMs?: number;
}

export interface OrganizationKeyAuthenticator {
  /** Who a request is, from its `Authorization: Bearer <key>` header, or `null`. */
  authenticateHeader(authorizationHeader: unknown): Promise<OrganizationKeyPrincipal | null>;
  /** The same, from the bare key (a `verify` endpoint receives it in a body). */
  authenticate(token: unknown): Promise<OrganizationKeyPrincipal | null>;
}

// Compared against when the key id is unknown, so an unknown id costs the same as a wrong secret.
const DECOY_HASH = hashApiKeySecret(`uniora organization key decoy: ${randomBase62(16)}`);

/** The scopes plus everything they imply (transitively), sorted. */
export function expandScopes(graph: ReadonlyMap<string, readonly string[]>, scopes: readonly string[]): string[] {
  const found = new Set(scopes);
  const stack = [...scopes];
  while (stack.length > 0) {
    for (const implied of graph.get(stack.pop()!) ?? []) {
      if (!found.has(implied)) {
        found.add(implied);
        stack.push(implied);
      }
    }
  }
  return [...found].sort();
}

/**
 * Authenticates the API keys of the organizations for YOUR API.
 *
 * `null` is deliberately one answer for every reason (no header, malformed, wrong prefix or checksum, unknown id, wrong secret,
 * revoked, expired, organization suspended or archived or gone, integrations closed for it): the caller learns nothing about which,
 * and you must answer all of them with the same `401`. A storage failure is NOT `null`: it throws, so an outage is never mistaken for
 * "not authenticated" nor, worse, for "authenticated". The comparison is constant-time with respect to the secret, there is no cache,
 * so a revoked key stops working on the very next request, and it costs ONE indexed read (the key and its organization together).
 *
 * Use `principal.organizationId` and nothing else to decide which organization's data the call touches: never an id the request names.
 */
export function createOrganizationKeyAuthenticator(options: OrganizationKeyAuthenticatorOptions): OrganizationKeyAuthenticator {
  const { storage } = options;
  const clock = options.now ?? (() => new Date());
  const interval = options.touchIntervalMs ?? ORGANIZATION_KEY_TOUCH_INTERVAL_MS;
  if (options.prefixes.length === 0) throw new RangeError("createOrganizationKeyAuthenticator needs at least one key prefix.");

  let graph: { at: number; value: Map<string, string[]> } | undefined;
  async function scopeGraph(at: Date): Promise<Map<string, string[]>> {
    if (graph && at.getTime() - graph.at < SCOPE_GRAPH_TTL_MS && at.getTime() >= graph.at) return graph.value;
    graph = { at: at.getTime(), value: await storage.scopes.implicationGraph() };
    return graph.value;
  }

  async function authenticate(token: unknown): Promise<OrganizationKeyPrincipal | null> {
    const parsed = parseOrganizationKey(token, options.prefixes);
    if (!parsed) return null;

    const at = clock();
    const found = await storage.organizationKeys.findForAuthentication(parsed.id);
    const secretMatches = verifyApiKeySecret(parsed.secret, found?.record.secretHash ?? DECOY_HASH);
    if (!found || !secretMatches || !isOrganizationKeyActive(found.record, at)) return null;
    if (found.organizationStatus !== "active") return null;
    if (options.isOrganizationAllowed && !(await options.isOrganizationAllowed(found.record.organizationId))) return null;

    const { record } = found;
    if (record.lastUsedAt === undefined || at.getTime() - record.lastUsedAt.getTime() >= interval) {
      // Bookkeeping must never decide the answer: a failed write here does not fail an otherwise valid request.
      await storage.organizationKeys.touch(record.id, at, interval).catch(() => undefined);
    }

    const { secretHash: _secretHash, ...key } = record;
    const scopes = expandScopes(await scopeGraph(at), key.scopes);
    const held = new Set(scopes);
    return { organizationId: key.organizationId, key, scopes, hasScope: (scope) => held.has(scope) };
  }

  return {
    authenticate,
    authenticateHeader: (header) => authenticate(bearerToken(header)),
  };
}
