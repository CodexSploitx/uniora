import { plainRepo } from "../access/guard.js";
import type { AnyRepo } from "../access/guard.js";
import type { AuditLogRepository } from "../audit-log/repository.js";
import type { IntegrationStorage, IntegrationTransaction } from "../integration/repository.js";
import type { PlatformStorage, PlatformTransaction } from "../platform/repository.js";
import type { WebhookStorage, WebhookTransaction } from "../webhook/repository.js";
import type { UnioraStorage, UnioraTransaction } from "./types.js";

function stampScope<T extends { readonly auditLogs: AuditLogRepository }>(scope: T, stamped: Readonly<Record<string, unknown>>): T {
  const logs = plainRepo(scope.auditLogs as unknown as AnyRepo);
  const record = scope.auditLogs.record.bind(scope.auditLogs);
  logs.record = ((input: Parameters<typeof record>[0]) => record({ ...input, metadata: { ...input.metadata, via: stamped } })) as AnyRepo[string];
  return { ...plainRepo(scope as unknown as AnyRepo), auditLogs: logs } as unknown as T;
}

/**
 * Stamps every audit entry written through `storage` (directly or inside a transaction) with `metadata.via = via`, in the same
 * transaction as the change, so it lives inside the hash chain like the rest of the entry.
 *
 * It is for a layer that acts on behalf of someone else and must say so in a way the person it speaks for cannot touch: the API
 * server records `{ apiClientId, keyId, requestId }` here, so an entry whose `actor` is an end user also says which API client
 * relayed it. `via` is reserved: whatever an operation put under that key is replaced, never merged, so nothing that comes
 * from a request can forge it.
 */
export function createAuditContextStorage(storage: UnioraStorage, via: Readonly<Record<string, unknown>>): UnioraStorage {
  const stamped = Object.freeze({ ...via });
  return {
    ...stampScope<UnioraStorage | UnioraTransaction>(storage, stamped),
    transaction: <T>(callback: (tx: UnioraTransaction) => Promise<T>) => storage.transaction((tx) => callback(stampScope(tx, stamped))),
  } as UnioraStorage;
}

/** The same for the platform scope: every platform audit entry says which API client relayed the operator's call. */
export function createPlatformAuditContext(platform: PlatformStorage, via: Readonly<Record<string, unknown>>): PlatformStorage {
  const stamped = Object.freeze({ ...via });
  return {
    ...stampScope<PlatformStorage | PlatformTransaction>(platform, stamped),
    transaction: <T>(callback: (tx: PlatformTransaction) => Promise<T>) => platform.transaction((tx) => callback(stampScope(tx, stamped))),
  } as PlatformStorage;
}

/** The same for the integration scope (the catalog and the organization keys): every entry says which API client relayed the call. */
export function createIntegrationAuditContext(integrations: IntegrationStorage, via: Readonly<Record<string, unknown>>): IntegrationStorage {
  const stamped = Object.freeze({ ...via });
  return {
    ...stampScope<IntegrationStorage | IntegrationTransaction>(integrations, stamped),
    transaction: <T>(callback: (tx: IntegrationTransaction) => Promise<T>) => integrations.transaction((tx) => callback(stampScope(tx, stamped))),
  } as IntegrationStorage;
}

/** The same for the webhook scope. */
export function createWebhookAuditContext(webhooks: WebhookStorage, via: Readonly<Record<string, unknown>>): WebhookStorage {
  const stamped = Object.freeze({ ...via });
  return {
    ...stampScope<WebhookStorage | WebhookTransaction>(webhooks, stamped),
    transaction: <T>(callback: (tx: WebhookTransaction) => Promise<T>) => webhooks.transaction((tx) => callback(stampScope(tx, stamped))),
  } as WebhookStorage;
}
