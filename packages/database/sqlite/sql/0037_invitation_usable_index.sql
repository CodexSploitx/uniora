-- @uniora/sqlite migration 0037_invitation_usable_index
-- Generated from src/migrations/0037_invitation_usable_index.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Counting the seats an organization has handed out (`createInvitationService({ seats })`, `createSeatService`) asks "how many
-- invitations of this organization can still be accepted?": `pending` and not yet expired. This partial index holds only the
-- pending ones, ordered by expiry, so the answer never reads the accepted, revoked or expired history. Additive. Same model as
-- `@uniora/postgres`'s `0053_invitation_usable_index`.

create index if not exists uniora_invitations_org_pending_expires_idx
  on uniora_invitations (organization_id, expires_at)
  where status = 'pending';
