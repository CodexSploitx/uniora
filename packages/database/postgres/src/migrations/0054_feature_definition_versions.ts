/**
 * Global version allocation prevents a retired and re-registered key from accepting an old version.
 * The trigger also covers catalog writes from older UNIORA processes during a rolling upgrade.
 */
export const MIGRATION_0054_FEATURE_DEFINITION_VERSIONS = `
alter table uniora.feature_definitions add column version bigint not null default 1;
create sequence uniora.feature_definition_version_seq as bigint start with 2 maxvalue 999999999999999;

create function uniora.bump_feature_definition_version() returns trigger
language plpgsql as $$
begin
  new.version := nextval('uniora.feature_definition_version_seq');
  return new;
end
$$;

create trigger uniora_feature_definition_version
before insert or update on uniora.feature_definitions
for each row execute function uniora.bump_feature_definition_version();
`;
