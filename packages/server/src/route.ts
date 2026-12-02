import type { UnioraStorage, AccessAdminService, IntegrationService, IntegrationStorage, OrganizationWebhookService, OrganizationKeyAuthenticator, ApiPrincipal, ApiScope, AuthorizationEngine, Identity, InvitationService, PlatformService, PolicyService, TeamService } from "@uniora/core";
import type { VerifiedActor } from "./actor-token.js";
import type { ResolvedConfig } from "./config.js";
import type { Infer, Issue, ObjectSchema, Schema } from "./schema.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * What a delegated handler works with: the services, built for THIS request over a storage that refuses unauthorized changes
 * of power and stamps every audit entry with `via` (the API client, the key and the request id). They act as `actor`.
 */
export interface ApplicationContext {
  /** The API client as an actor in the audit log: `{ provider: "uniora-api", subject: <clientId> }`. */
  readonly principal: Identity;
  /** The operator's storage under the access guard and the audit context. Founding flows (`createOrganizationWithOwner`) are the only writes that may use it directly. */
  readonly storage: UnioraStorage;
  /** `undefined` until the operator configures `invitations`. */
  readonly invitations: InvitationService | undefined;
  /** `undefined` until the operator configures `integrations`: the catalog and the organizations' keys, with every audit entry stamped with `via`. */
  readonly integrations: { readonly storage: IntegrationStorage; readonly authenticator: OrganizationKeyAuthenticator } | undefined;
}

/** What a platform route uses: the operator proven by their own token, and the platform service that acts as them. */
export interface PlatformContext {
  readonly actor: Identity;
  readonly service: PlatformService;
  /** The provider labels whose operators may administer the platform. */
  readonly providers: ReadonlySet<string>;
}

export interface DelegatedContext extends ApplicationContext {
  readonly actor: Identity;
  readonly access: AccessAdminService;
  readonly teams: TeamService;
  readonly policies: PolicyService;
  /** The Owner's keys, acting as `actor`. `undefined` until the operator configures `integrations`. */
  readonly keys: IntegrationService | undefined;
  /** The Owner's webhook endpoints, acting as `actor`. `undefined` until `integrations` AND `webhooks.integrations` are configured. */
  readonly webhookEndpoints: OrganizationWebhookService | undefined;
}

/** What a handler may use. Note what is NOT here: no credential storage, no way to create or change an API client or key. */
export interface RouteContext {
  readonly requestId: string;
  readonly principal: ApiPrincipal;
  /** The configuration WITHOUT the credential storage: a route can never mint, change or read an API key. */
  readonly config: Omit<ResolvedConfig, "credentials">;
  readonly engine: AuthorizationEngine;
  readonly now: () => Date;
  /** `{ provider?, subject }` as a caller sent it, completed with the configured default provider. Throws 400 when it cannot. */
  resolveIdentity(input: { provider?: string | undefined; subject: string }, path: string): Identity;
  /** The end user proven by a verified `Uniora-Actor-Token`, with the facts it states about how they signed in. `undefined` when the call carried none. */
  readonly verifiedActor: VerifiedActor | undefined;
  /** Services for an application call (no end user): the API client acts as itself. */
  application(): ApplicationContext;
  /** Only on a `platform` route: the operator (from their verified token) and the platform service. A bug anywhere else (500). */
  platform(): PlatformContext;
  /** Only on a `delegated` route: the end user the call speaks for and the services that act as them. Anywhere else it is a bug (500). */
  delegated(): DelegatedContext;
  /** The `Idempotency-Key` header (1 to 128 letters, digits and `._:-`), or `undefined`. A malformed one is a 400 before the handler runs. */
  readonly idempotencyKey: string | undefined;
  /** The `If-Match` header as a version number, or `undefined` when it was not sent. A malformed one is a 400 before the handler runs. */
  readonly ifMatch: number | undefined;
  /** Adds a response header (`ETag`, `Location`). Nothing else may be set. */
  setHeader(name: "ETag" | "Location", value: string): void;
}

type InputOf<S> = [S] extends [undefined] ? undefined : Infer<S>;
/** The value a handler must return for the response schema `R`. The conditional defers evaluation until `R` is known (without it, inference walks the whole `Schema` union and gives up). */
type Out<R> = R extends Schema ? Infer<R> : never;

export interface RouteInput<Pa, Q, B> {
  readonly params: InputOf<Pa>;
  readonly query: InputOf<Q>;
  readonly body: InputOf<B>;
}

export interface RouteSpec<Pa extends ObjectSchema | undefined = undefined, Q extends ObjectSchema | undefined = undefined, B extends ObjectSchema | undefined = undefined, R extends Schema = Schema> {
  /** Stable identifier (`checks.check`): used in logs, the OpenAPI `operationId` and the documentation. */
  readonly id: string;
  readonly method: HttpMethod;
  /** `/v1/organizations/:organizationId/members`. A segment starting with `:` is a parameter; anything else is literal. */
  readonly path: string;
  readonly summary: string;
  readonly description: string;
  /** The one scope a client needs. A route with no scope cannot be declared. */
  readonly scope: ApiScope;
  readonly params?: Pa;
  readonly query?: Q;
  readonly body?: B;
  readonly response: R;
  /** HTTP status of a success (default 200). */
  readonly status?: 200 | 201 | 204;
  /** Which organization the call is about, so the key's allowlist can be enforced before the handler runs. `undefined` = not organization-scoped. */
  readonly organization?: (input: NoInfer<RouteInput<Pa, Q, B>>) => string | undefined;
  /** Rules a schema cannot say ("at least one of permission/feature"). */
  readonly refine?: (input: NoInfer<RouteInput<Pa, Q, B>>) => Issue[];
  /** Changes data: refused with 503 `read_only` when the server is in read-only mode. */
  readonly write?: boolean;
  /**
   * A call on behalf of an end user, who travels in the `Uniora-Actor-*` headers (never in the body). It needs the `actor:assert`
   * scope on top of the route's own, and the services then apply their rules to that user: a key cannot do more than the user it
   * speaks for.
   */
  readonly delegated?: boolean;
  /**
   * With `delegated`: ALWAYS the end user's own verified `Uniora-Actor-Token`, even when `requireVerifiedActors` is off and the key holds
   * `actor:assert`. For routes that mint credentials (API keys, webhook endpoints): a leaked key that can speak for anybody must not be able to create one.
   */
  readonly verifiedActorOnly?: boolean;
  /**
   * PLATFORM administration (staff roles and members, organization status, support access). Always the operator's own verified token
   * (`Uniora-Actor-Token` from one of `platform.providers`): never asserted, never the key alone. Needs a client with every organization.
   * Every change is also subject to the step-up rule (a recent second factor in that token).
   */
  readonly platform?: boolean;
  /**
   * Accepts `Uniora-Actor-Token`: the end user's own token from your identity provider, verified by the server. The identity the call
   * asks about must then be the one in the token. (Delegated routes always accept it; this is for the application routes that can
   * profit from knowing the person is who they say, like `authorize`, which also takes the session facts from it.)
   */
  readonly actorToken?: boolean;
  /** Accepts `If-Match` (the version the caller last saw) and refuses a stale one with 412. Any other route refuses the header. */
  readonly ifMatch?: boolean;
  /** Answers with the `ETag` of the resource it returns (its version). */
  readonly etag?: boolean;
  /** Accepts `Idempotency-Key`: a retry with the same key cannot repeat the change. Any other route refuses the header. */
  readonly idempotent?: boolean;
  /**
   * The call is about something the route cannot name an organization for (the token of an invitation, the creation of a new
   * organization), so a client restricted to some organizations cannot be allowed to make it: only a client with `"*"` can.
   */
  readonly allOrganizations?: boolean;
  /** Every error `code` this route can answer besides the ones every route can (`unauthenticated`, `forbidden`, `rate_limited`, ...). */
  readonly errors: readonly string[];
  readonly handler: (ctx: RouteContext, input: NoInfer<RouteInput<Pa, Q, B>>) => Promise<Out<NoInfer<R>>>;
}

/** A route with its types erased, as the pipeline runs it. */
export interface Route {
  readonly id: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly description: string;
  readonly scope: ApiScope;
  readonly params: ObjectSchema | undefined;
  readonly query: ObjectSchema | undefined;
  readonly body: ObjectSchema | undefined;
  readonly response: Schema;
  readonly status: 200 | 201 | 204;
  readonly write: boolean;
  readonly delegated: boolean;
  readonly verifiedActorOnly: boolean;
  readonly platform: boolean;
  readonly actorToken: boolean;
  readonly ifMatch: boolean;
  readonly etag: boolean;
  readonly idempotent: boolean;
  readonly allOrganizations: boolean;
  readonly errors: readonly string[];
  readonly organization: ((input: never) => string | undefined) | undefined;
  readonly refine: ((input: never) => Issue[]) | undefined;
  readonly handler: (ctx: RouteContext, input: never) => Promise<unknown>;
  readonly pattern: RegExp;
  readonly paramNames: readonly string[];
}

const SEGMENT_PARAM = /^:([A-Za-z][A-Za-z0-9]*)$/;
const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A route is a typed definition; this checks it for the mistakes a type cannot catch and erases the types. */
export function defineRoute<Pa extends ObjectSchema | undefined = undefined, Q extends ObjectSchema | undefined = undefined, B extends ObjectSchema | undefined = undefined, R extends Schema = Schema>(
  spec: RouteSpec<Pa, Q, B, R>,
): Route {
  if (!spec.path.startsWith("/v1/")) throw new Error(`Route ${spec.id}: paths live under /v1/.`);
  if (!spec.scope) throw new Error(`Route ${spec.id}: every route names exactly one scope.`);
  if (spec.verifiedActorOnly && !spec.delegated) throw new Error(`Route ${spec.id}: verifiedActorOnly needs delegated.`);
  if (spec.platform && (spec.delegated || spec.actorToken)) throw new Error(`Route ${spec.id}: a platform route is neither delegated nor takes the optional token.`);
  if (spec.platform && !spec.allOrganizations) throw new Error(`Route ${spec.id}: a platform route needs allOrganizations (only a client with every organization may administer the platform).`);
  if (spec.method === "GET" && spec.body) throw new Error(`Route ${spec.id}: a GET has no body.`);
  const names: string[] = [];
  const pattern = spec.path
    .split("/")
    .map((segment) => {
      const match = SEGMENT_PARAM.exec(segment);
      if (!match) return escapeRegex(segment);
      names.push(match[1]!);
      return "([^/]+)";
    })
    .join("/");
  const declared = Object.keys(spec.params?.shape ?? {}).sort();
  if (JSON.stringify(declared) !== JSON.stringify([...names].sort())) {
    throw new Error(`Route ${spec.id}: the path parameters (${names.join(", ")}) and the params schema (${declared.join(", ")}) differ.`);
  }
  return {
    id: spec.id,
    method: spec.method,
    path: spec.path,
    summary: spec.summary,
    description: spec.description,
    scope: spec.scope,
    params: spec.params,
    query: spec.query,
    body: spec.body,
    response: spec.response,
    status: spec.status ?? 200,
    write: spec.write ?? spec.method !== "GET",
    delegated: spec.delegated ?? false,
    verifiedActorOnly: spec.verifiedActorOnly ?? false,
    platform: spec.platform ?? false,
    actorToken: spec.actorToken ?? false,
    ifMatch: spec.ifMatch ?? false,
    etag: spec.etag ?? false,
    idempotent: spec.idempotent ?? false,
    allOrganizations: spec.allOrganizations ?? false,
    errors: spec.errors,
    organization: spec.organization as Route["organization"],
    refine: spec.refine as Route["refine"],
    handler: spec.handler as Route["handler"],
    pattern: new RegExp(`^${pattern}$`),
    paramNames: names,
  };
}

export type RouteMatch =
  | { readonly kind: "match"; readonly route: Route; readonly rawParams: Record<string, string> }
  | { readonly kind: "method"; readonly allow: readonly HttpMethod[] }
  | { readonly kind: "none" };

export function matchRoute(routes: readonly Route[], method: string, pathname: string): RouteMatch {
  const allow: HttpMethod[] = [];
  for (const route of routes) {
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    if (route.method !== method) {
      allow.push(route.method);
      continue;
    }
    const rawParams: Record<string, string> = {};
    route.paramNames.forEach((name, index) => {
      rawParams[name] = match[index + 1]!;
    });
    return { kind: "match", route, rawParams };
  }
  return allow.length > 0 ? { kind: "method", allow } : { kind: "none" };
}
