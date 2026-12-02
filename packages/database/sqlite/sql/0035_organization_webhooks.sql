-- @uniora/sqlite migration 0035_organization_webhooks
-- Generated from src/migrations/0035_organization_webhooks.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Webhook endpoints that belong to ONE organization (same model as `@uniora/postgres`'s `0051_organization_webhooks`), in the same
-- table and with the same delivery worker as the operator's. Additive: every existing row keeps `organization_id` null.
--
-- - `organization_id`: null for an operator endpoint. Not null: it receives that organization's events and no other, and goes away
--   with the organization. SQLite cannot add a `check` to an existing table, so two triggers refuse a row whose organization list is
--   not exactly `[organization_id]` (the repository checks it too).
-- - The operator's listings and its cap of 100 only look at `organization_id is null` (partial indexes); the organization's own
--   listings and the fan-out of an event read `(organization_id, id)`.
-- - `uniora_webhook_deliveries_pending_idx`: "how many deliveries of this endpoint are waiting" is an index lookup that stops at the cap.

alter table uniora_webhook_endpoints add column organization_id text references uniora_organizations (id) on delete cascade;

create trigger if not exists uniora_webhook_endpoints_organization_insert before insert on uniora_webhook_endpoints
when new.organization_id is not null and (new.all_organizations <> 0 or new.organization_ids <> json_array(new.organization_id))
begin
  select raise(abort, 'an endpoint of an organization receives the events of that organization only');
end;

create trigger if not exists uniora_webhook_endpoints_organization_update before update on uniora_webhook_endpoints
when new.organization_id is not null and (new.all_organizations <> 0 or new.organization_ids <> json_array(new.organization_id))
  or old.organization_id is not new.organization_id
begin
  select raise(abort, 'the organization of an endpoint cannot be changed');
end;

create index if not exists uniora_webhook_endpoints_organization_idx on uniora_webhook_endpoints (organization_id, id) where organization_id is not null;
create index if not exists uniora_webhook_endpoints_operator_idx on uniora_webhook_endpoints (id) where organization_id is null;
create index if not exists uniora_webhook_endpoints_operator_status_idx on uniora_webhook_endpoints (status, id) where organization_id is null;
create index if not exists uniora_webhook_deliveries_pending_idx on uniora_webhook_deliveries (endpoint_id) where status = 'pending';
