import { createSeatService } from "@uniora/core";
import { ApiError, errors } from "../errors.js";
import { defineRoute } from "../route.js";
import { s } from "../schema.js";
import { IdentityInput, IdentityOutput, id } from "./common.js";
import { requireInvitations, runAccess, toJson } from "./delegated.js";

const org = id("The organization.", "org_acme");
const invitationId = id("The invitation.", "inv_1");
const orgParams = s.object({ organizationId: org });
const invitationParams = s.object({ organizationId: org, invitationId });

export const InvitationOut = s.object({
  id: s.string({ max: 200 }),
  organizationId: s.string({ max: 200 }),
  email: s.string({ max: 320, description: "Normalized: trimmed and lower-cased." }),
  roleIds: s.array(s.string({ max: 200 }), { max: 100 }),
  teamIds: s.array(s.string({ max: 200 }), { max: 20 }),
  invitedBy: IdentityOutput,
  status: s.enum(["pending", "accepted", "revoked", "expired"] as const, { description: "A `pending` invitation whose `expiresAt` has passed is already unusable." }),
  createdAt: s.date(),
  expiresAt: s.date(),
  acceptedAt: s.optional(s.date()),
  acceptedBy: s.optional(IdentityOutput),
  revokedAt: s.optional(s.date()),
  delivery: s.object({
    status: s.enum(["pending", "sent", "failed"] as const),
    attempts: s.int({ min: 0, max: 100_000 }),
    sends: s.int({ min: 0, max: 100_000 }),
    lastAttemptAt: s.optional(s.date()),
    sentAt: s.optional(s.date()),
    lastError: s.optional(s.string({ max: 1000, description: "Sanitized. Safe to show an operator." })),
  }),
});

const DeliveryOut = s.object({
  status: s.enum(["sent", "failed", "skipped"] as const),
  attempts: s.int({ min: 0, max: 100_000 }),
  error: s.optional(s.string({ max: 1000 })),
});

const InviteOut = s.object({
  invitation: InvitationOut,
  acceptUrl: s.optional(s.nullable(s.string({ max: 2000, description: "The secret link. Present only when the server is configured to return it (`includeAcceptUrl`), and only once: it cannot be recovered. `null` on a replay." }))),
  delivery: DeliveryOut,
  replayed: s.optional(s.bool({ description: "`true` when the `Idempotency-Key` was already used for this same request: nothing new was made or sent." })),
});

const SeatsOut = s.object({
  organizationId: s.string({ max: 200 }),
  entitlement: s.string({ max: 63, description: "The key of the entitlement whose limit is the number of seats (`invitations.seats.entitlement` in the server configuration)." }),
  limit: s.nullable(s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description: "How many seats the organization has. `null` is unlimited." })),
  source: s.enum(["override", "default"] as const, { description: "Whether the limit is this organization's own or the entitlement's default." }),
  members: s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description: "Memberships of the organization, whatever their status: a blocked or suspended member still holds a seat." }),
  invitations: s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description: "Invitations that can still be accepted: pending and not expired." }),
  used: s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description: "`members + invitations`." }),
  remaining: s.nullable(s.int({ min: 0, max: Number.MAX_SAFE_INTEGER, description: "`limit - used`, at least 0. `null` when unlimited." })),
  full: s.bool({ description: "No seat is free. An unlimited organization is never full." }),
  capped: s.bool({ description: "The counts stopped at a bound instead of reading every row (the limit plus one, or 100 000 when unlimited), so they are at least that many." }),
});

const RULES = ["access_self_change", "access_escalation", "access_target_stronger", "access_owner_protected"] as const;
const COMMON = [
  "actor_required",
  "identity_provider_required",
  "identity_provider_reserved",
  "actor_token_unsupported",
  "forbidden",
  "organization_not_found",
  "invitations_not_configured",
  ...RULES,
] as const;

const DELEGATED_NOTE =
  " A delegated call: it speaks for the end user in the `Uniora-Actor-Subject` header, needs the `actor:assert` scope as well, and succeeds only if that user may invite with those roles (`members.invite` and every permission of every role offered).";

export const invitationRoutes = [
  defineRoute({
    id: "invitations.create",
    method: "POST",
    path: "/v1/organizations/:organizationId/invitations",
    summary: "Invite someone by e-mail",
    description: `Creates the invitation and, if the server has a sender, e-mails the link. The Owner role can never be offered. When the server counts seats (\`invitations.seats\`), an organization with no free seat answers \`409 seats_exceeded\` and nothing is created or sent. Send an \`Idempotency-Key\` to make a retry safe: the same key with the same request creates and sends nothing and answers \`replayed: true\`; the same key with a different request is \`invitation_idempotency_conflict\`.${DELEGATED_NOTE}`,
    idempotent: true,
    scope: "invitations:write",
    delegated: true,
    status: 201,
    params: orgParams,
    body: s.object({
      email: s.string({ min: 3, max: 320, example: "ana@example.com" }),
      roleIds: s.array(id("A role of the organization."), { min: 1, max: 20 }),
      teamIds: s.optional(s.array(id("A team the invitee joins on accepting."), { max: 10 })),
      ttlMs: s.optional(s.int({ min: 1, max: 30 * 24 * 3600 * 1000, description: "Lifetime of this link in milliseconds (30 days at most)." })),
      locale: s.optional(s.string({ min: 2, max: 35, description: "Language hint for the e-mail." })),
      allowExistingMember: s.optional(s.bool()),
    }),
    response: InviteOut,
    organization: ({ params }) => params.organizationId,
    errors: [...COMMON, "invitation_already_member", "invitation_duplicate_pending", "invitation_idempotency_conflict", "invitation_rate_limited", "invitation_teams_forbidden", "invitation_bad_request", "seats_exceeded"],
    async handler(ctx, { params, body }) {
      requireInvitations(ctx);
      return (await runAccess(ctx, "inviteMember", params.organizationId, { ...body, ...(ctx.idempotencyKey !== undefined ? { idempotencyKey: ctx.idempotencyKey } : {}) })) as never;
    },
  }),

  defineRoute({
    id: "invitations.resend",
    method: "POST",
    path: "/v1/organizations/:organizationId/invitations/:invitationId/resend",
    summary: "Send an invitation again",
    description: `Issues a NEW link and sends again. A pending invitation keeps its id: its old link stops working and the expiry is extended. A revoked or expired invitation is left as it is (its link never works again) and a NEW invitation is created for the same address, roles and teams, with the caller as the inviter, so the answer carries a different \`invitation.id\`; it goes through every check of creating one (permission, reach over the roles, hourly limits, \`already_member\`, \`duplicate_pending\`, roles and teams that still exist, and a free seat when the server counts seats: \`409 seats_exceeded\`). A \`pending\` invitation that is already past its expiry takes a seat again when it is sent again, so it asks for one too. An accepted invitation answers \`409 invitation_already_accepted\`.${DELEGATED_NOTE}`,
    scope: "invitations:write",
    delegated: true,
    params: invitationParams,
    body: s.object({ locale: s.optional(s.string({ min: 2, max: 35 })), ttlMs: s.optional(s.int({ min: 1, max: 30 * 24 * 3600 * 1000 })) }),
    response: InviteOut,
    organization: ({ params }) => params.organizationId,
    errors: [
      ...COMMON,
      "invitation_not_found",
      "invitation_already_accepted",
      "invitation_already_member",
      "invitation_duplicate_pending",
      "invitation_rate_limited",
      "invitation_cooldown",
      "invitation_teams_forbidden",
      "invitation_bad_request",
      "seats_exceeded",
    ],
    async handler(ctx, { params, body }) {
      requireInvitations(ctx);
      return (await runAccess(ctx, "resendInvitation", params.organizationId, { invitationId: params.invitationId, ...body })) as never;
    },
  }),

  defineRoute({
    id: "invitations.revoke",
    method: "DELETE",
    path: "/v1/organizations/:organizationId/invitations/:invitationId",
    summary: "Revoke an invitation",
    description: `The link stops working. An invitation of another organization answers exactly like one that does not exist.${DELEGATED_NOTE}`,
    scope: "invitations:write",
    delegated: true,
    params: invitationParams,
    response: InvitationOut,
    organization: ({ params }) => params.organizationId,
    errors: [...COMMON, "invitation_not_found"],
    async handler(ctx, { params }) {
      requireInvitations(ctx);
      return (await runAccess(ctx, "revokeInvitation", params.organizationId, { invitationId: params.invitationId })) as never;
    },
  }),

  defineRoute({
    id: "invitations.seats",
    method: "GET",
    path: "/v1/organizations/:organizationId/seats",
    summary: "How many seats an organization has, and how many are taken",
    description:
      "Seats are counted, never stored: the memberships of the organization plus the invitations that can still be accepted (pending and not expired), against the limit of the entitlement the server was configured with (`invitations.seats`: an override for this organization, or the entitlement's default). Revoking an invitation, letting one expire or removing a member frees its seat by itself. Use it to show \"3 of 5 seats\" or to disable an invite button; the invitation routes decide for real, in the same transaction as the write. Without `invitations.seats` in the server configuration it answers `501 seats_not_configured`.",
    scope: "organizations:read",
    params: orgParams,
    response: SeatsOut,
    organization: ({ params }) => params.organizationId,
    errors: ["forbidden", "organization_not_found", "seats_not_configured"],
    async handler(ctx, { params }) {
      const entitlement = ctx.config.invitations?.seats?.entitlement;
      if (entitlement === undefined) throw errors.notImplemented("seats_not_configured");
      if (!(await ctx.config.storage.organizations.findById(params.organizationId))) throw errors.notFound("organization_not_found");
      return (await createSeatService({ storage: ctx.config.storage, entitlement, now: ctx.config.now }).status(params.organizationId)) as never;
    },
  }),

  defineRoute({
    id: "invitations.preview",
    method: "POST",
    path: "/v1/invitations/preview",
    summary: "What an accept page may show before sign-in",
    description:
      "Looks up an invitation by the secret token from its link. Every unusable token (unknown, expired, revoked, already used) answers the same `404 invalid_invitation`, so it cannot be used to probe which links exist. An application call: your server relays the token. It needs a client that may reach every organization, because the token, not the caller, names the organization.",
    scope: "invitations:write",
    allOrganizations: true,
    write: false,
    params: undefined,
    body: s.object({ token: s.string({ min: 16, max: 512, description: "The secret from the accept link." }) }),
    response: s.object({
      organizationName: s.string({ max: 255 }),
      email: s.string({ max: 320 }),
      roleNames: s.array(s.string({ max: 255 }), { max: 100 }),
      teamNames: s.array(s.string({ max: 255 }), { max: 20 }),
      expiresAt: s.date(),
    }),
    errors: ["invalid_invitation", "invitations_not_configured"],
    async handler(ctx, { body }) {
      const { invitations } = ctx.application();
      if (!invitations) throw errors.notImplemented("invitations_not_configured");
      const preview = await invitations.preview(body.token);
      if (!preview) throw errors.notFound("invalid_invitation");
      return preview as never;
    },
  }),

  defineRoute({
    id: "invitations.accept",
    method: "POST",
    path: "/v1/invitations/accept",
    summary: "Accept an invitation as the person who just signed in",
    description:
      "Needs the secret token AND an e-mail your auth provider has VERIFIED for `identity`, equal to the one invited: that is what stops a leaked link from being used by someone else's account. Pass only a provider-verified address, never one the user typed. UNIORA cannot verify it, so this is the one place your server vouches for the person. It re-checks, now, what the inviter may still give (`rolesSkipped`, `teamsSkipped`). Every way an accept can fail answers the same `400 invalid_invitation`. It needs a client that may reach every organization, because the token names the organization.",
    scope: "invitations:write",
    allOrganizations: true,
    body: s.object({
      token: s.string({ min: 16, max: 512, description: "The secret from the accept link." }),
      identity: IdentityInput,
      verifiedEmail: s.string({ min: 3, max: 320, description: "The address the auth provider verified for `identity`." }),
    }),
    response: s.object({
      invitation: InvitationOut,
      membershipId: s.string({ max: 200 }),
      roleIds: s.array(s.string({ max: 200 }), { max: 1000 }),
      rolesSkipped: s.array(s.string({ max: 200 }), { max: 100 }),
      alreadyMember: s.bool(),
      teamIds: s.array(s.string({ max: 200 }), { max: 20 }),
      teamsSkipped: s.array(s.string({ max: 200 }), { max: 20 }),
    }),
    errors: ["invalid_invitation", "invitation_rate_limited", "identity_provider_required", "identity_provider_reserved", "invitations_not_configured"],
    async handler(ctx, { body }) {
      const { invitations } = ctx.application();
      if (!invitations) throw errors.notImplemented("invitations_not_configured");
      const identity = ctx.resolveIdentity(body.identity, "identity");
      let accepted;
      try {
        accepted = await invitations.accept({ token: body.token, identity, verifiedEmail: body.verifiedEmail });
      } catch (error) {
        // The invitee is not signed in to anything of ours: every way a link can be unusable looks the same from outside.
        const reason = (error as { reason?: string }).reason;
        if ((error as { name?: string }).name === "InvitationError" && reason !== "rate_limited" && reason !== "cooldown" && reason !== "bad_request") throw new ApiError(400, "invalid_invitation", { cause: error });
        throw error;
      }
      const result = toJson(accepted) as {
        invitation: unknown;
        membership: { id: string; roleIds: string[] };
        rolesSkipped: string[];
        alreadyMember: boolean;
        teams: { teamId: string }[];
        teamsSkipped: string[];
      };
      return {
        invitation: result.invitation,
        membershipId: result.membership.id,
        roleIds: result.membership.roleIds,
        rolesSkipped: result.rolesSkipped,
        alreadyMember: result.alreadyMember,
        teamIds: result.teams.map((team) => team.teamId),
        teamsSkipped: result.teamsSkipped,
      } as never;
    },
  }),
];
