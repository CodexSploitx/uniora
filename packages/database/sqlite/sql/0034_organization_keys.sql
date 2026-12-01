-- @uniora/sqlite migration 0034_organization_keys
-- Generated from src/migrations/0034_organization_keys.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- API keys that belong to ONE organization, for the application's own API (same model as `@uniora/postgres`'s
-- `0050_organization_keys`). Only the SHA-256 of the secret is stored (`secret_hash`), never the secret.
--
-- - `organization_id` is fixed for the life of the key and cascades.
-- - `scopes` is a JSON array of what the Owner chose; `uniora_organization_key_scopes` has one row per (key, scope) so "which keys hold
--   this scope" is an index lookup, not a scan. The repository keeps both in step inside one transaction.
-- - A key is active while `revoked_at` is null and `expires_at` has not passed (ISO strings compare chronologically). The cap per
--   organization is decided by the repository inside a `begin immediate` transaction, with the insert.

create table if not exists uniora_organization_keys (
  id text primary key check (length(id) = 16 and id not glob '*[^0-9A-Za-z]*'),
  organization_id text not null references uniora_organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  scopes text not null check (json_valid(scopes) and json_type(scopes) = 'array' and json_array_length(scopes) between 1 and 50),
  secret_hash text not null check (length(secret_hash) = 64 and secret_hash not glob '*[^0-9a-f]*'),
  hint text not null check (length(hint) = 4),
  created_at text not null,
  created_by_provider text not null check (length(created_by_provider) between 1 and 200),
  created_by_subject text not null check (length(created_by_subject) between 1 and 500),
  updated_at text not null,
  expires_at text,
  revoked_at text,
  revoked_by_provider text,
  revoked_by_subject text,
  last_used_at text,
  rate_per_second real check (rate_per_second is null or rate_per_second between 0.001 and 1000000),
  rate_burst integer check (rate_burst is null or rate_burst between 1 and 1000000),
  rotated_from_id text references uniora_organization_keys (id) on delete set null,
  version integer not null default 1 check (version >= 1),
  check ((revoked_at is null) = (revoked_by_provider is null and revoked_by_subject is null)),
  check ((rate_per_second is null) = (rate_burst is null))
);
create index if not exists uniora_organization_keys_org_idx on uniora_organization_keys (organization_id, created_at desc, id desc);
create index if not exists uniora_organization_keys_org_active_idx on uniora_organization_keys (organization_id) where revoked_at is null;

create table if not exists uniora_organization_key_scopes (
  key_id text not null references uniora_organization_keys (id) on delete cascade,
  scope text not null,
  primary key (key_id, scope)
) without rowid;
create index if not exists uniora_organization_key_scopes_scope_idx on uniora_organization_key_scopes (scope);
