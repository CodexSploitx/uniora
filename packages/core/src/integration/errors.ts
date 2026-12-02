import { UnioraError } from "../shared/errors.js";

export type IntegrationErrorCode =
  | "integration_invalid"
  /** The actor does not hold the permission the operation needs (or is not an active member of an active organization). */
  | "integration_forbidden"
  /** The organization does not have the function `requiredFeature` names, so integrations are closed for it. */
  | "integration_feature_disabled"
  | "integration_organization_not_found"
  /** A scope key or an event type is malformed. */
  | "integration_scope_invalid"
  | "integration_event_invalid"
  | "integration_implication_invalid"
  | "integration_group_invalid"
  | "integration_catalog_limit"
  | "integration_scope_unknown"
  /** The scope is retired: it cannot be given again (keys that already hold it keep it until it is removed). */
  | "integration_scope_deprecated"
  /** The scope needs a permission the actor does not hold, so the actor cannot hand it out. */
  | "integration_scope_not_grantable"
  | "integration_event_unknown"
  /** Something still uses it: a key holds the scope, an endpoint listens to the event. */
  | "integration_in_use"
  /** Another scope still implies it. */
  | "integration_has_dependents"
  | "organization_key_invalid"
  | "organization_key_not_found"
  | "organization_key_limit"
  | "organization_key_version_conflict";

/** Anything wrong with the integration catalog and the API keys of an organization. Stable `code`s, only ever added. */
export class IntegrationError extends UnioraError {
  constructor(message: string, code: IntegrationErrorCode = "integration_invalid") {
    super(message, code);
    this.name = "IntegrationError";
  }
}
