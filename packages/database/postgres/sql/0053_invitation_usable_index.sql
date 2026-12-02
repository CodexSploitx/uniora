-- @uniora/postgres migration 0053_invitation_usable_index
-- Generated from src/migrations/0053_invitation_usable_index.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Counting the seats an organization has handed out (`createInvitationService({ seats })`, `createSeatService`) asks "how many
-- invitations of this organization can still be accepted?": `pending` and not yet expired. The existing indexes cannot answer that
-- without reading every invitation the organization ever made (accepted, revoked, expired), so this partial index holds only the
-- pending ones, ordered by expiry. Additive. Same model as `@uniora/sqlite`'s `0037_invitation_usable_index`.

create index if not exists invitations_org_pending_expires_idx
  on uniora.invitations (organization_id, expires_at)
  where status = 'pending';
