/**
 * The examples of the API reference, as a story that runs against a real server. Each step names an operation, the input a caller
 * would pass (path, query and body flattened, exactly as `@uniora/client` takes them), who it speaks for when it is a delegated
 * call, and the status it must answer. The runner executes the steps in order; the reference shows what the server REALLY
 * answered, so an example cannot go stale: if the API changes, this fails or the generated document differs.
 */
export interface Context {
  /** The body of the last answer of an operation. */
  last(operation: string): any;
  /** The body of the answer to a step that was marked `save: name` (for ids the server made up). */
  saved(name: string): any;
}

export interface Step {
  readonly operation: string;
  /** What the example shows, in a few words. */
  readonly title: string;
  readonly input?: Record<string, unknown> | ((context: Context) => Record<string, unknown>);
  /** The end user a delegated call speaks for, asserted. */
  readonly actor?: string;
  /** The end user a call speaks for, proven by a token from the identity provider (the runner signs one). */
  readonly verifiedAs?: string;
  /** The platform operator a call speaks for: the runner signs a token of the staff provider with a fresh second-factor sign-in. */
  readonly operator?: string;
  /** Claims added to that token (`auth_time`, `amr`...). */
  readonly tokenClaims?: Record<string, unknown>;
  readonly ifMatch?: (context: Context) => number;
  readonly idempotencyKey?: string;
  /** Which key makes the call. Default: the one with every scope. */
  readonly as?: "anonymous";
  readonly expect: number;
  /** Keep this answer under a name, for later steps (`context.saved(name)`). */
  readonly save?: string;
  /** Shown in the reference. */
  readonly primary?: boolean;
}

const ORG = "org_acme";
const ana = { subject: "ana" };

const step = (operation: string, title: string, input: Step["input"], expect = 200, extra: Partial<Step> = {}): Step => ({ operation, title, input, expect, ...extra });
const as = (actor: string) => ({ actor });
const operator = (name: string, tokenClaims?: Record<string, unknown>) => ({ operator: name, ...(tokenClaims ? { tokenClaims } : {}) });
const verified = (verifiedAs: string, tokenClaims?: Record<string, unknown>) => ({ verifiedAs, ...(tokenClaims ? { tokenClaims } : {}) });

export const STEPS: readonly Step[] = [
  // Decisions
  step("decisions.check", "May Ana read reports?", { identity: ana, organizationId: ORG, permission: "reports.read" }),
  step("decisions.check", "A member without the permission", { identity: { subject: "bob" }, organizationId: ORG, permission: "reports.read" }),
  step("decisions.check", "A malformed question is refused, not guessed", { identity: ana, organizationId: ORG }, 400),
  step("decisions.checkBatch", "Several questions in one round trip", {
    identity: ana,
    organizationId: ORG,
    checks: [{ permission: "reports.read" }, { permission: "vehicles.delete" }],
  }),
  step("decisions.authorize", "The full decision, with a resource of the organization", {
    identity: ana,
    organizationId: ORG,
    permission: "reports.read",
    resource: { type: "report", id: "rep_42", organizationId: ORG },
  }),
  step("decisions.authorize", "A resource of ANOTHER organization is never allowed", {
    identity: ana,
    organizationId: ORG,
    permission: "reports.read",
    resource: { type: "report", id: "rep_99", organizationId: "org_globex" },
  }),
  step("decisions.snapshot", "What a screen needs, in one call", { identity: ana, organizationId: ORG, permissions: ["reports.read", "vehicles.delete"], features: ["advanced_reports"] }),

  // Profiles: who the people are, so a screen shows a name and a picture and not just an id
  step(
    "profiles.put",
    "Store who your users are (name, e-mail and avatar URL)",
    {
      profiles: [
        { identity: ana, displayName: "Ana Pérez", email: "ana@example.com", avatarUrl: "https://cdn.example.com/avatars/ana.png" },
        { identity: { subject: "bob" }, displayName: "Bob Ruiz", email: "bob@example.com" },
      ],
    },
  ),
  step("profiles.put", "A field left out is kept; `null` clears it", { profiles: [{ identity: { subject: "bob" }, email: null }] }),
  step("profiles.put", "An avatar must be an http(s) URL, nothing else", { profiles: [{ identity: ana, avatarUrl: "javascript:alert(1)" }] }, 400),

  // Reads
  step("organizations.list", "The organizations this client may reach", { limit: 10 }),
  step("organizations.get", "One organization", { organizationId: ORG }),
  step("organizations.features", "Its features, as a check sees them", { organizationId: ORG, limit: 5 }),
  step("members.list", "Its members", { organizationId: ORG, limit: 10 }),
  step("members.get", "One member", { organizationId: ORG, membershipId: "mem_ana" }),
  step("roles.list", "Its roles", { organizationId: ORG, limit: 10 }),
  step("roles.permissions", "What a role grants", { organizationId: ORG, roleId: "role_viewer" }),
  step("permissions.list", "The permissions of the deployment", { limit: 5 }),
  step("features.list", "The features of the deployment", { limit: 5 }),
  step("features.get", "Read the current definition before changing its default", { featureKey: "advanced_reports" }),
  step("features.setDefault", "Turn the default on for organizations without an override", { featureKey: "advanced_reports", defaultEnabled: true }, 200, {
    ifMatch: (c) => c.last("features.get").version,
  }),

  // Provisioning
  step("organizations.create", "Sign-up: an organization with its first Owner", { name: "Initech", owner: { subject: "founder-7" } }, 201, { idempotencyKey: "signup-7f3a" }),
  step("organizations.create", "The same request again answers the first result", { name: "Initech", owner: { subject: "founder-7" } }, 201, { idempotencyKey: "signup-7f3a" }),
  step("organizations.create", "The same key for a different request is refused", { name: "Initech Europe", owner: { subject: "founder-7" } }, 422, { idempotencyKey: "signup-7f3a" }),

  // Members and roles (delegated)
  step("members.assignRole", "A manager gives Bob a role", { organizationId: ORG, membershipId: "mem_bob", roleId: "role_viewer" }, 200, as("mgr")),
  step("members.assignRole", "Nobody changes their own roles", { organizationId: ORG, membershipId: "mem_mgr", roleId: "role_viewer" }, 403, as("mgr")),
  step("members.assignRole", "Someone without the permission gets a plain forbidden", { organizationId: ORG, membershipId: "mem_bob", roleId: "role_viewer" }, 403, as("ana")),
  step("members.unassignRole", "Take the role away, if the member is still at the version we saw", { organizationId: ORG, membershipId: "mem_bob", roleId: "role_viewer" }, 200, {
    ...as("mgr"),
    ifMatch: (c) => c.last("members.assignRole").version,
  }),
  step("members.block", "The same, but proving who speaks with the user's own token", { organizationId: ORG, membershipId: "mem_bob", reason: "left the company" }, 200, verified("mgr")),
  step("members.unblock", "Lift it (token of someone without the permission is refused)", { organizationId: ORG, membershipId: "mem_bob" }, 403, verified("ana")),
  step("members.unblock", "Lift it", { organizationId: ORG, membershipId: "mem_bob" }, 200, verified("mgr")),
  step("members.block", "Block a member", { organizationId: ORG, membershipId: "mem_bob", reason: "left the company" }, 200, as("mgr")),
  step("members.unblock", "Lift the block", { organizationId: ORG, membershipId: "mem_bob" }, 200, as("mgr")),
  step("members.suspend", "Suspend a member until a date", { organizationId: ORG, membershipId: "mem_bob", until: "2099-01-01T00:00:00.000Z", reason: "on leave" }, 200, as("mgr")),
  step("members.unblock", "Lift the suspension early", { organizationId: ORG, membershipId: "mem_bob" }, 200, as("mgr")),
  step("roles.create", "A new role", { organizationId: ORG, name: "Support agent", permissionKeys: ["reports.read"] }, 201, { ...as("mgr"), save: "support" }),
  step("roles.update", "Rename it", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, name: "Support", description: "Answers tickets" }), 200, as("mgr")),
  step("roles.setPermissions", "Make it hold exactly these permissions", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, permissionKeys: ["reports.read", "members.block"] }), 200, as("mgr")),
  step("roles.grantPermission", "Add one permission", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, permissionKey: "members.remove" }), 200, as("mgr")),
  step("roles.grantPermission", "You cannot give what you do not hold", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, permissionKey: "vehicles.delete" }), 403, as("mgr")),
  step("roles.revokePermission", "Take one away", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, permissionKey: "members.remove" }), 200, as("mgr")),
  step("roles.clone", "Copy it", (c) => ({ organizationId: ORG, roleId: c.saved("support").id, name: "Support EU" }), 201, { ...as("mgr"), save: "supportEu" }),
  step("roles.delete", "Delete the copy", (c) => ({ organizationId: ORG, roleId: c.saved("supportEu").id }), 200, as("mgr")),

  // Teams
  step("teams.create", "A team", { organizationId: ORG, name: "Barcelona", metadata: { region: "ES" } }, 201, { ...as("mgr"), save: "bcn" }),
  step("teams.create", "A team under it", (c) => ({ organizationId: ORG, name: "Sants", parentId: c.saved("bcn").id }), 201, { ...as("mgr"), save: "sants" }),
  step("teams.create", "Another top-level team", { organizationId: ORG, name: "Madrid" }, 201, { ...as("mgr"), save: "mad" }),
  step("teams.get", "Read a team", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id })),
  step("teams.list", "List the sub-teams of a team", (c) => ({ organizationId: ORG, parentId: c.saved("bcn").id, limit: 10 })),
  step("teams.update", "Edit a team", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id, externalId: "ERP-BCN-01" }), 200, as("mgr")),
  step("teams.addMember", "Add a member", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id, membershipId: "mem_ana" }), 201, { ...as("mgr"), save: "tmAna" }),
  step("teams.addMember", "Invite a member: they must accept", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id, membershipId: "mem_bob", status: "pending" }), 201, { ...as("mgr"), save: "tmBob" }),
  step("teams.members", "List the active members of a team (the invited one is still pending)", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id, status: "active" })),
  step("teamMembers.accept", "The invited person accepts", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmBob").id }), 200, as("bob")),
  step("teamMembers.setResponsibility", "Set who looks after the team", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmAna").id, responsibility: "manager" }), 200, as("mgr")),
  step("teamMembers.assignRole", "A role that applies only inside the team", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmAna").id, roleId: "role_viewer" }), 200, as("mgr")),
  step("teamMembers.unassignRole", "Take it away", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmAna").id, roleId: "role_viewer" }), 200, as("mgr")),
  step("teamMembers.suspend", "Suspend a team membership", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmAna").id, reason: "on leave" }), 200, as("mgr")),
  step("teamMembers.reactivate", "Lift it", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmAna").id }), 200, as("mgr")),
  step("teamMembers.move", "Move a member to another team", (c) => ({ organizationId: ORG, membershipId: "mem_ana", fromTeamId: c.saved("bcn").id, toTeamId: c.saved("mad").id, reason: "transfer" }), 201, as("mgr")),
  step("teamMembers.remove", "Remove someone from a team", (c) => ({ organizationId: ORG, teamMembershipId: c.saved("tmBob").id, reason: "left the project" }), 200, as("mgr")),
  step("teams.leave", "The actor leaves a team", (c) => ({ organizationId: ORG, teamId: c.saved("mad").id }), 200, as("ana")),
  step("teams.archive", "Archive a team (sub-teams first)", (c) => ({ organizationId: ORG, teamId: c.saved("bcn").id, reason: "closed" }), 409, as("mgr")),
  step("teams.archive", "Archive the sub-team", (c) => ({ organizationId: ORG, teamId: c.saved("sants").id, reason: "closed" }), 200, as("mgr")),
  step("teams.restore", "Restore it", (c) => ({ organizationId: ORG, teamId: c.saved("sants").id }), 200, as("mgr")),
  step("teams.archive", "Archive it again", (c) => ({ organizationId: ORG, teamId: c.saved("sants").id }), 200, as("mgr")),
  step("teams.delete", "Delete an archived team", (c) => ({ organizationId: ORG, teamId: c.saved("sants").id }), 200, as("mgr")),

  // Policies
  step(
    "policies.create",
    "A draft policy: refuse reports while the membership is active",
    {
      organizationId: ORG,
      key: "freeze-reports",
      name: "Freeze reports",
      description: "Nobody reads reports during the audit.",
      definition: { kind: "access", effect: "deny", actions: ["reports.read"], condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "active" }] } },
    },
    201,
    as("mgr"),
  ),
  step("policies.validate", "Check a definition without saving it", (c) => ({ organizationId: ORG, definition: c.last("policies.create").definition }), 200, as("mgr")),
  step("policies.validate", "A definition the policy language refuses", { organizationId: ORG, definition: { kind: "access" } }, 400, as("mgr")),
  step("policies.simulate", "What would be decided with this definition?", (c) => ({ organizationId: ORG, identity: ana, permission: "reports.read", candidate: { definition: c.last("policies.create").definition } }), 200, as("mgr")),
  step("policies.get", "Read a policy", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id }), 200, as("mgr")),
  step("policies.list", "List policies", { organizationId: ORG, limit: 10 }, 200, as("mgr")),
  step("policies.update", "Edit the draft", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id, name: "Freeze reports during the audit", note: "clearer name" }), 200, as("mgr")),
  step("policies.activate", "Put it live", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id, reason: "audit starts" }), 200, as("mgr")),
  step("decisions.authorize", "With the user's token the session comes from the token: recently signed in with a second factor", { identity: ana, organizationId: ORG, permission: "reports.read", resource: { type: "report", id: "rep_42", organizationId: ORG } }, 200, verified("ana", { auth_time: 1_700_000_000, amr: ["pwd", "mfa"] })),
  step("decisions.authorize", "From now on the policy decides", { identity: ana, organizationId: ORG, permission: "reports.read" }),
  step("policies.revisions", "The history of the definition", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id }), 200, as("mgr")),
  step("policies.disable", "Switch it off", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id }), 200, as("mgr")),
  step("policies.retire", "Retire it for good", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id, reason: "audit over" }), 200, as("mgr")),
  step(
    "policies.create",
    "Another draft",
    { organizationId: ORG, key: "scratch", name: "Scratch", definition: { kind: "access", effect: "deny", actions: ["reports.read"], condition: { eq: [{ ref: "subject.membershipStatus" }, { value: "blocked" }] } } },
    201,
    as("mgr"),
  ),
  step("policies.delete", "Delete a draft", (c) => ({ organizationId: ORG, policyId: c.last("policies.create").id }), 200, as("mgr")),

  // Invitations
  step("invitations.seats", "How many seats Acme has, and how many are taken", { organizationId: ORG }),
  step("invitations.create", "Invite someone by e-mail", { organizationId: ORG, email: "New.Person@example.com", roleIds: ["role_viewer"] }, 201, { ...as("mgr"), idempotencyKey: "invite-new-person" }),
  step("invitations.preview", "What the accept page may show before sign-in", (c) => ({ token: String(c.last("invitations.create").acceptUrl).split("/").at(-1)! })),
  step("invitations.accept", "The person signs up and accepts", (c) => ({ token: String(c.last("invitations.create").acceptUrl).split("/").at(-1)!, identity: { subject: "newbie-1" }, verifiedEmail: "new.person@example.com" })),
  step("invitations.create", "Another invitation", { organizationId: ORG, email: "second@example.com", roleIds: ["role_viewer"] }, 201, as("mgr")),
  step("invitations.resend", "Send it again with a new link", (c) => ({ organizationId: ORG, invitationId: c.last("invitations.create").invitation.id }), 200, as("mgr")),
  step("invitations.revoke", "Revoke it", (c) => ({ organizationId: ORG, invitationId: c.last("invitations.create").invitation.id }), 200, as("mgr")),
  step("invitations.resend", "Send the revoked one again: a new invitation, with a different id", (c) => ({ organizationId: ORG, invitationId: c.last("invitations.create").invitation.id }), 200, as("mgr")),

  step("members.remove", "Remove a member from the organization", (c) => ({ organizationId: ORG, membershipId: c.last("invitations.accept").membershipId }), 200, as("mgr")),

  // Integrations: the keys and events of the organizations of YOUR application. The catalog is declared by the application itself, never through the API.
  step("integrations.scopes.list", "The scopes your application declared", { limit: 10 }),
  step("integrations.events.list", "The events your application declared", { limit: 10 }),
  step("organizationKeys.create", "The Owner gives their accounting software a key", { organizationId: ORG, name: "Accounting export", scopes: ["invoices:write"] }, 201, { ...verified("owner"), save: "orgKey" }),
  step("organizationKeys.create", "A user who only asserts who they are is refused: this route needs their own token", { organizationId: ORG, name: "Forged", scopes: ["invoices:read"] }, 403, as("owner")),
  step("organizationKeys.create", "Someone without the permission gets a plain forbidden", { organizationId: ORG, name: "Not mine", scopes: ["invoices:read"] }, 403, verified("mgr")),
  step("organizationKeys.create", "A scope that is not in your catalog is refused", { organizationId: ORG, name: "Payroll", scopes: ["payroll:read"] }, 404, verified("owner")),
  step("organizationKeys.list", "The keys of the organization (never the secret)", { organizationId: ORG, limit: 10 }, 200, verified("owner")),
  step("organizationKeys.get", "One key", (c) => ({ organizationId: ORG, keyId: c.saved("orgKey").key.id }), 200, verified("owner")),
  step("organizationKeys.update", "Narrow it, if it is still at the version we saw", (c) => ({ organizationId: ORG, keyId: c.saved("orgKey").key.id, name: "Accounting (read only)", scopes: ["invoices:read"] }), 200, {
    ...verified("owner"),
    ifMatch: (c) => c.saved("orgKey").key.version,
  }),
  step("organizationKeys.verify", "Your API checks the key a customer sent", (c) => ({ key: c.saved("orgKey").token })),
  step("organizationKeys.verify", "A wrong key is only `valid: false`, whatever is wrong", { key: "acme_live_notAKeyOfAnyone" }),
  step("organizationKeys.rotate", "Replace it; the old one works for a while longer", (c) => ({ organizationId: ORG, keyId: c.saved("orgKey").key.id, graceSeconds: 3600 }), 201, verified("owner")),
  step("organizationKeys.revoke", "Revoke it", (c) => ({ organizationId: ORG, keyId: c.saved("orgKey").key.id }), 200, verified("owner")),
  step("organizationKeys.verify", "A revoked key stops working at once", (c) => ({ key: c.saved("orgKey").token })),
  step("events.publish", "Record an event of your application for an organization", { organizationId: ORG, type: "invoice.paid", id: "evt_inv_1001", payload: { invoiceId: "inv_1001", amount: 1200 } }, 201),
  step("events.publish", "The same id again: nothing is sent twice", { organizationId: ORG, type: "invoice.paid", id: "evt_inv_1001" }, 409),
  step("events.publish", "An event type that is not in your catalog is refused", { organizationId: ORG, type: "invoice.deleted" }, 404),

  step("webhookEndpoints.create", "The Owner registers where their system wants to hear about invoices", { organizationId: ORG, url: "https://hooks.customer.example.com/acme", events: ["invoice.*"], description: "Accounting system" }, 201, { ...verified("owner"), save: "endpoint" }),
  step("webhookEndpoints.create", "Plain http is refused (a customer's URL must be https and public)", { organizationId: ORG, url: "http://hooks.customer.example.com/acme", events: ["invoice.paid"] }, 400, verified("owner")),
  step("webhookEndpoints.create", "An event that is not in your catalog is refused", { organizationId: ORG, url: "https://hooks.customer.example.com/other", events: ["payroll.run"] }, 404, verified("owner")),
  step("webhookEndpoints.list", "The endpoints of the organization (never a secret)", { organizationId: ORG, limit: 10 }, 200, verified("owner")),
  step("webhookEndpoints.get", "One endpoint", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id }), 200, verified("owner")),
  step("webhookEndpoints.update", "Change what it receives, if it is still at the version we saw", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id, events: ["invoice.paid"] }), 200, {
    ...verified("owner"),
    ifMatch: (c) => c.saved("endpoint").endpoint.version,
  }),
  step("webhookEndpoints.test", "Send a signed test event to check the receiver", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id }), 201, { ...verified("owner"), save: "testDelivery" }),
  step("webhookEndpoints.deliveries", "What was sent to it, newest first", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id, limit: 10 }), 200, verified("owner")),
  step("webhookEndpoints.requeueDelivery", "Only a delivery that failed for good can be sent again", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id, deliveryId: c.saved("testDelivery").id }), 400, verified("owner")),
  step("webhookEndpoints.disable", "Switch it off for a while", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id }), 200, verified("owner")),
  step("webhookEndpoints.enable", "Switch it on again", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id }), 200, verified("owner")),
  step("webhookEndpoints.rotateSecret", "A new signing secret; the old one keeps signing for a while", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id, graceSeconds: 3600 }), 200, verified("owner")),
  step("webhookEndpoints.delete", "Delete it", (c) => ({ organizationId: ORG, endpointId: c.saved("endpoint").endpoint.id }), 200, verified("owner")),

  // The audit log, after all of it
  step("audit.list", "The newest entries of the audit log", { organizationId: ORG, limit: 4 }),

  // Platform: the operator's own token, a recent second factor for every change
  step("platformRoles.list", "The roles of the platform (the bootstrap made the administrator role)", { limit: 10 }, 200, operator("root")),
  step("platformMembers.list", "The people who administer the platform", { limit: 10 }, 200, operator("root")),
  step("platformRoles.create", "A change without a second factor is refused", { key: "support", name: "Support", permissions: ["platform.organizations.read"] }, 428, operator("root", { amr: ["pwd"] })),
  step("platformRoles.create", "A role for the support desk", { key: "support", name: "Support", permissions: ["platform.organizations.read", "platform.support.grant"] }, 201, { ...operator("root"), save: "supportRole" }),
  step("platformRoles.update", "Edit it", (c) => ({ roleId: c.saved("supportRole").id, name: "Support desk", description: "Looks into customer problems" }), 200, { ...operator("root"), ifMatch: (c) => c.saved("supportRole").version }),
  step("platformMembers.add", "Add a person of the staff provider", (c) => ({ subject: "sam", roleIds: [c.saved("supportRole").id] }), 201, { ...operator("root"), save: "sam" }),
  step("platformMembers.suspend", "Suspend them", (c) => ({ memberId: c.saved("sam").id, reason: "on leave" }), 200, { ...operator("root"), ifMatch: (c) => c.saved("sam").version }),
  step("platformMembers.reactivate", "Lift it", (c) => ({ memberId: c.saved("sam").id }), 200, operator("root")),
  step("platformMembers.suspend", "Nobody suspends themselves", (c) => ({ memberId: c.last("platformMembers.list").items[0].id }), 403, operator("root")),
  step("platformMembers.unassignRole", "Take the role away", (c) => ({ memberId: c.saved("sam").id, roleId: c.saved("supportRole").id }), 200, operator("root")),
  step("platformMembers.assignRole", "Give it back", (c) => ({ memberId: c.saved("sam").id, roleId: c.saved("supportRole").id }), 200, operator("root")),
  step("platformOrganizations.list", "Every organization of the installation", { q: "acme", limit: 10 }, 200, operator("root")),
  step("platformOrganizations.setStatus", "Suspend an organization", { organizationId: ORG, status: "suspended", reason: "unpaid invoice" }, 200, operator("root")),
  step("platformOrganizations.setStatus", "Reactivate it", { organizationId: ORG, status: "active" }, 200, operator("root")),
  step("platformSupport.grant", "Open narrow, time-limited support access for the operator", () => ({ organizationId: ORG, permissions: ["reports.read"], reason: "Ticket 4821: reports do not load", expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString() }), 201, { ...operator("root"), save: "grant" }),
  step("platformSupport.revoke", "End it now", (c) => ({ grantId: c.saved("grant").id }), 200, operator("root")),
  step("platformMembers.remove", "Remove a person from the platform staff", (c) => ({ memberId: c.saved("sam").id }), 200, operator("root")),
  step("platformRoles.delete", "Delete a role nobody holds", (c) => ({ roleId: c.saved("supportRole").id }), 200, operator("root")),

  // Sign-up that also stores who the owner is (last, so the ids of every earlier example stay as they were)
  step("organizations.create", "Sign-up that also stores who the owner is", { name: "Initech Labs", owner: { subject: "founder-8" }, ownerProfile: { displayName: "Dana Lee", email: "dana@initech.example" } }, 201),

  // Deleting an organization for good (organizations made here only to be deleted; the Idempotency-Key keeps their ids stable)
  step("organizations.create", "An organization that will be deleted", { name: "Scratch Co", slug: "scratch-co", owner: { subject: "founder-9" } }, 201, { idempotencyKey: "scratch-co", save: "scratch" }),
  step("organizations.delete", "The slug must be typed back, or nothing is deleted", (c) => ({ organizationId: c.saved("scratch").organization.id, confirmSlug: "scratch", reason: "Customer asked for erasure, ticket 4821", audit: "erase" }), 400),
  step("organizations.delete", "Delete it for good, erasing its audit trail", (c) => ({ organizationId: c.saved("scratch").organization.id, confirmSlug: "scratch-co", reason: "Customer asked for erasure, ticket 4821", audit: "erase" }), 200, { save: "deleted" }),
  step("organizations.delete", "Repeating it answers the same tombstone", (c) => ({ organizationId: c.saved("scratch").organization.id, confirmSlug: "scratch-co", reason: "Customer asked for erasure, ticket 4821", audit: "erase" }), 200),
  step("organizations.deletion", "Read the tombstone", (c) => ({ organizationId: c.saved("scratch").organization.id }), 200),
  step("organizations.deletion", "An organization that was never deleted", { organizationId: ORG }, 404),
  step("organizations.deletions", "The deleted organizations, newest first", { limit: 10 }, 200),
  step("organizations.deletions", "The deletions still in progress (a janitor continues them)", { state: "deleting", limit: 10 }, 200),
  step("organizations.create", "Another one, for the platform", { name: "Globex Spare", slug: "globex-spare", owner: { subject: "founder-10" } }, 201, { idempotencyKey: "globex-spare", save: "spare" }),
  step("platformOrganizations.delete", "A change without a second factor is refused", (c) => ({ organizationId: c.saved("spare").organization.id, confirmSlug: "globex-spare", reason: "Trial ended, never converted", audit: "retain" }), 428, operator("root", { amr: ["pwd"] })),
  step("platformOrganizations.delete", "A platform operator deletes it, keeping its audit trail", (c) => ({ organizationId: c.saved("spare").organization.id, confirmSlug: "globex-spare", reason: "Trial ended, never converted", audit: "retain" }), 200, operator("root")),

  // What every call can meet
  step("organizations.list", "A call with no key", {}, 401, { as: "anonymous" }),
];

export { ORG };
