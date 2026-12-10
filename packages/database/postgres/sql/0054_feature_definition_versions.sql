-- @uniora/postgres migration 0054_feature_definition_versions
-- Generated from src/migrations/0054_feature_definition_versions.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Global version allocation prevents a retired and re-registered key from accepting an old version.
-- The trigger also covers catalog writes from older UNIORA processes during a rolling upgrade.
-- Replaying the SQL when there is no migration ledger must preserve the sequence position.

alter table uniora.feature_definitions add column if not exists version bigint not null default 1;
create sequence if not exists uniora.feature_definition_version_seq as bigint start with 2 maxvalue 999999999999999;

create or replace function uniora.bump_feature_definition_version() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  new.version := nextval('uniora.feature_definition_version_seq');
  return new;
end
$$;

-- Existing catalog writers keep their table privileges. Only the trigger advances this sequence as its owner.
revoke all on function uniora.bump_feature_definition_version() from public;

drop trigger if exists uniora_feature_definition_version on uniora.feature_definitions;
create trigger uniora_feature_definition_version
before insert or update on uniora.feature_definitions
for each row execute function uniora.bump_feature_definition_version();
