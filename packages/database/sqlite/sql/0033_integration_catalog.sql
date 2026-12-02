-- @uniora/sqlite migration 0033_integration_catalog
-- Generated from src/migrations/0033_integration_catalog.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- The integration catalog (same model as `@uniora/postgres`'s `0049_integration_catalog`): the scopes and events an APPLICATION
-- declares for its own API (`invoices:read`, `invoice.paid`), which the API keys and webhooks of its organizations are checked against.
-- Not tenant data and no secret. Application-sized (at most 1000 of each, enforced by the repository inside a `begin immediate`
-- transaction), so reading the whole implication graph is cheap. `implies` is a JSON array of scope keys.

create table if not exists uniora_integration_scopes (
  key text primary key check (length(key) between 3 and 100),
  description text not null check (length(description) between 1 and 300),
  group_name text check (group_name is null or length(group_name) between 1 and 100),
  sensitive integer not null default 0 check (sensitive in (0, 1)),
  requires_permission text check (requires_permission is null or length(requires_permission) between 3 and 150),
  implies text not null default '[]' check (json_valid(implies) and json_type(implies) = 'array' and json_array_length(implies) <= 20),
  deprecated_at text,
  created_at text not null,
  updated_at text not null
);
create index if not exists uniora_integration_scopes_group_idx on uniora_integration_scopes (group_name, key);

create table if not exists uniora_integration_events (
  type text primary key check (length(type) between 1 and 120),
  description text not null check (length(description) between 1 and 300),
  group_name text check (group_name is null or length(group_name) between 1 and 100),
  deprecated_at text,
  created_at text not null,
  updated_at text not null
);
create index if not exists uniora_integration_events_group_idx on uniora_integration_events (group_name, type);
