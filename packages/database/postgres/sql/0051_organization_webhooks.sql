-- @uniora/postgres migration 0051_organization_webhooks
-- Generated from src/migrations/0051_organization_webhooks.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Webhook endpoints that belong to ONE organization (registered by its Owner), in the same table and with the same delivery
-- worker as the operator's. Additive: every existing row keeps `organization_id` null and behaves exactly as before.
--
-- - `organization_id`: null for an operator endpoint. Not null: the endpoint receives that organization's events and no other (the
--   `check` ties it to `organization_ids = {organization_id}`), and it goes away with the organization (`on delete cascade`).
-- - The operator's listings and the cap of 100 only look at `organization_id is null` (partial indexes keep them small however many
--   organization endpoints exist); the organization's own listings and the fan-out of an event read `(organization_id, id)`.
-- - `webhook_deliveries_pending_idx` makes "how many deliveries of this endpoint are waiting" an index lookup that stops at the cap.

alter table uniora_webhooks.endpoints add column if not exists organization_id text references uniora.organizations (id) on delete cascade;

do $$ begin
  alter table uniora_webhooks.endpoints add constraint webhook_endpoints_organization_check
    check (organization_id is null or (not all_organizations and organization_ids = array[organization_id]));
exception when duplicate_object then null;
end $$;

create index if not exists webhook_endpoints_organization_idx on uniora_webhooks.endpoints (organization_id, id) where organization_id is not null;
create index if not exists webhook_endpoints_operator_idx on uniora_webhooks.endpoints (id) where organization_id is null;
create index if not exists webhook_endpoints_operator_status_idx on uniora_webhooks.endpoints (status, id) where organization_id is null;
create index if not exists webhook_deliveries_pending_idx on uniora_webhooks.deliveries (endpoint_id) where status = 'pending';
