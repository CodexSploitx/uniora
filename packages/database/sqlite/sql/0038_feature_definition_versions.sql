-- @uniora/sqlite migration 0038_feature_definition_versions
-- Generated from src/migrations/0038_feature_definition_versions.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- The counter survives deletion of a definition. Triggers keep versioning active for older writers too.
-- Write methods read the definition after the trigger runs: SQLite RETURNING sees pre-trigger values.

alter table uniora_feature_definitions add column version integer not null default 1;
create table uniora_feature_definition_version_counter (
  id integer primary key check (id = 1),
  value integer not null check (value between 1 and 999999999999999)
);
insert into uniora_feature_definition_version_counter (id, value) values (1, 1);

create trigger uniora_feature_definition_version_insert
after insert on uniora_feature_definitions
begin
  update uniora_feature_definition_version_counter set value = value + 1 where id = 1;
  update uniora_feature_definitions
  set version = (select value from uniora_feature_definition_version_counter where id = 1)
  where key = new.key;
end;

create trigger uniora_feature_definition_version_update
after update of key, name, description, default_enabled, parent_key, default_reason, default_updated_at on uniora_feature_definitions
begin
  update uniora_feature_definition_version_counter set value = value + 1 where id = 1;
  update uniora_feature_definitions
  set version = (select value from uniora_feature_definition_version_counter where id = 1)
  where key = new.key;
end;
