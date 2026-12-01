-- @uniora/postgres migration 0050_organization_keys
-- Generated from src/migrations/0050_organization_keys.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- API keys that belong to ONE organization, for the application's own API. They live in `uniora_api` next to UNIORA's own API
-- credentials, because they are the same kind of secret: only the SHA-256 of the secret is stored (`secret_hash`), never the secret.
-- Give the role that serves your API a read on this table (and `update` of `last_used_at`) and nothing else (see
-- guides/sql/least-privilege-roles.sql): authentication reads the key together with its organization's `status`.
--
-- - `organization_id` is fixed for the life of the key and cascades, so the day an organization can be deleted its keys go with it.
-- - `scopes` are the scopes the Owner chose (what they imply is resolved when the key authenticates); a GIN index answers "which keys hold
--   this scope" without reading the table.
-- - A key is active while `revoked_at` is null and `expires_at` has not passed; the cap per organization is decided by the repository
--   under an advisory lock, in the same transaction as the insert.
-- - `rotated_from_id` names the key this one replaced.

create table if not exists uniora_api.organization_keys (
  id text primary key check (id ~ '^[0-9A-Za-z]{16}$'),
  organization_id text not null references uniora.organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  scopes text[] not null check (cardinality(scopes) between 1 and 50),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (length(hint) = 4),
  created_at timestamptz(3) not null default date_trunc('milliseconds', now()),
  created_by_provider text not null check (length(created_by_provider) between 1 and 200),
  created_by_subject text not null check (length(created_by_subject) between 1 and 500),
  updated_at timestamptz(3) not null default date_trunc('milliseconds', now()),
  expires_at timestamptz(3),
  revoked_at timestamptz(3),
  revoked_by_provider text,
  revoked_by_subject text,
  last_used_at timestamptz(3),
  rate_per_second double precision check (rate_per_second is null or rate_per_second between 0.001 and 1000000),
  rate_burst integer check (rate_burst is null or rate_burst between 1 and 1000000),
  rotated_from_id text references uniora_api.organization_keys (id) on delete set null,
  version integer not null default 1 check (version >= 1),
  check ((revoked_at is null) = (revoked_by_provider is null and revoked_by_subject is null)),
  check ((rate_per_second is null) = (rate_burst is null))
);
create index if not exists organization_keys_org_idx on uniora_api.organization_keys (organization_id, created_at desc, id desc);
create index if not exists organization_keys_org_active_idx on uniora_api.organization_keys (organization_id) where revoked_at is null;
create index if not exists organization_keys_scopes_idx on uniora_api.organization_keys using gin (scopes);
