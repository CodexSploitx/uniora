-- @uniora/postgres migration 0049_integration_catalog
-- Generated from src/migrations/0049_integration_catalog.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- The integration catalog: the scopes and the events that an APPLICATION declares for its own API (`invoices:read`, `invoice.paid`),
-- which the API keys and the webhooks of its organizations are checked against. It is not tenant data and holds no secret, so it lives
-- next to the features and permissions in `uniora`. It is application-sized (at most 1000 of each, enforced by the repository under an
-- advisory lock), so reading the whole implication graph is cheap.
--
-- - `integration_scopes`: `key` is `resource:action`. `implies` lists the scopes a scope grants as well (the repository keeps the graph
--   sound: known targets, no cycle, bounded depth). `requires_permission` is the permission of the ORGANIZATION that a member must hold
--   to give the scope to a key. `deprecated_at` is set when the scope is retired.
-- - `integration_events`: `type` is lowercase words joined by dots.

create table if not exists uniora.integration_scopes (
  key text primary key check (length(key) between 3 and 100),
  description text not null check (length(description) between 1 and 300),
  group_name text check (group_name is null or length(group_name) between 1 and 100),
  sensitive boolean not null default false,
  requires_permission text check (requires_permission is null or length(requires_permission) between 3 and 150),
  implies text[] not null default '{}' check (cardinality(implies) <= 20),
  deprecated_at timestamptz(3),
  created_at timestamptz(3) not null default date_trunc('milliseconds', now()),
  updated_at timestamptz(3) not null default date_trunc('milliseconds', now())
);
create index if not exists integration_scopes_group_idx on uniora.integration_scopes (group_name, key);

create table if not exists uniora.integration_events (
  type text primary key check (length(type) between 1 and 120),
  description text not null check (length(description) between 1 and 300),
  group_name text check (group_name is null or length(group_name) between 1 and 100),
  deprecated_at timestamptz(3),
  created_at timestamptz(3) not null default date_trunc('milliseconds', now()),
  updated_at timestamptz(3) not null default date_trunc('milliseconds', now())
);
create index if not exists integration_events_group_idx on uniora.integration_events (group_name, type);
