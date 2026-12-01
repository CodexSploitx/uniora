import type { PermissionRepository } from "../permission/repository.js";

/**
 * The permissions of an ORGANIZATION that the integration service asks the authorization engine about. The Owner holds them by being
 * the Owner; give them to other roles to let more people manage integrations; override any of them with
 * `createIntegrationService({ permissions })`. Managing implies reading.
 */
export const INTEGRATION_PERMISSIONS = {
  /** Create, change, rotate and revoke the API keys of the organization. */
  apiKeysManage: "api_keys.manage",
  /** See the keys of the organization (never their secrets) and the scopes they can take. */
  apiKeysRead: "api_keys.read",
  /** Create, change, rotate the secret of, disable and delete the webhook endpoints of the organization, and send again what failed. */
  webhooksManage: "webhooks.manage",
  /** See the webhook endpoints, their deliveries and the events they can subscribe to. */
  webhooksRead: "webhooks.read",
} as const;

export type IntegrationPermissionKeys = { [K in keyof typeof INTEGRATION_PERMISSIONS]: string };

/**
 * Registers the four permissions in your catalog (an idempotent upsert, so it is safe at every start-up). With
 * `ownerRequiresRegisteredPermission` on, the Owner can only use them after this.
 */
export async function registerIntegrationPermissions(permissions: Pick<PermissionRepository, "register">, keys: Partial<IntegrationPermissionKeys> = {}): Promise<void> {
  const k: IntegrationPermissionKeys = { ...INTEGRATION_PERMISSIONS, ...keys };
  const group = "Integrations";
  await permissions.register({ key: k.apiKeysRead, name: "See API keys", description: "See the API keys of the organization and the scopes they can take.", group });
  await permissions.register({ key: k.apiKeysManage, name: "Manage API keys", description: "Create, change, rotate and revoke the API keys of the organization.", group, implies: [k.apiKeysRead] });
  await permissions.register({ key: k.webhooksRead, name: "See webhooks", description: "See the webhook endpoints of the organization, their deliveries and the events they can listen to.", group });
  await permissions.register({ key: k.webhooksManage, name: "Manage webhooks", description: "Create, change and delete the webhook endpoints of the organization.", group, implies: [k.webhooksRead] });
}
