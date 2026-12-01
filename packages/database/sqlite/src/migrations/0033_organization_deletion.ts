/**
 * Deleting an organization for good (same model as `@uniora/postgres`'s `0049_organization_deletion`).
 *
 * Until now an organization could only be archived: `uniora_audit_logs.organization_id` was a foreign key without cascade on an
 * append-only, hash-chained table, so the organization row could never go. This migration keeps that table exactly as it was
 * (same rows, same `rowid` positions, same hashes, same indexes and triggers) and changes only three things around it:
 *
 * - The foreign key is gone (SQLite cannot drop one, so the table is rebuilt copying every row WITH its `rowid`, which is the
 *   position the hash chain and the external anchors refer to). A trigger takes its place: an entry can still only name an
 *   organization that exists, so a typo is still refused.
 * - `uniora_audit_log_erasures` is the append-only record of entries erased with `audit: "erase"`: just their position and
 *   hash, enough for the chain to keep verifying through them. A row of the log can only be deleted while an erasure with its
 *   exact position and hash is recorded (or, for an old row from before the chain existed, while its organization is being
 *   deleted with `erase`). Retention's own pruning still removes its prefix the way it always did.
 * - `uniora_deleted_organizations` (tombstones) and `uniora_organization_deletions` (deletions in progress). Triggers refuse to
 *   delete an organization row that is not in the middle of a deletion, to change the status of one that is, to reuse the id of
 *   a deleted one, and any change to a tombstone.
 */
export const AUDIT_NO_DELETE_TRIGGER_V2 = `
create trigger if not exists uniora_audit_logs_no_delete before delete on uniora_audit_logs
when not (
  (old.hash is not null and exists (select 1 from uniora_audit_log_erasures e where e.seq = old.rowid and e.hash = old.hash))
  or (old.hash is null and old.organization_id is not null
      and exists (select 1 from uniora_organization_deletions d where d.organization_id = old.organization_id and d.audit_mode = 'erase'))
)
begin
  select raise(abort, 'uniora_audit_logs is append-only: DELETE is not allowed');
end;
`;

export const AUDIT_APPEND_ONLY_TRIGGERS_V2 = `
create trigger if not exists uniora_audit_logs_no_update before update on uniora_audit_logs
begin
  select raise(abort, 'uniora_audit_logs is append-only: UPDATE is not allowed');
end;
${AUDIT_NO_DELETE_TRIGGER_V2}`;

export const ORGANIZATION_GUARD_TRIGGERS = `
create trigger if not exists uniora_organizations_guard_delete before delete on uniora_organizations
when not exists (select 1 from uniora_organization_deletions d where d.organization_id = old.id)
begin
  select raise(abort, 'organization_delete_refused: an organization is only deleted through deleteOrganization');
end;
create trigger if not exists uniora_organizations_guard_status before update of status on uniora_organizations
when new.status <> old.status and exists (select 1 from uniora_organization_deletions d where d.organization_id = old.id)
begin
  select raise(abort, 'organization_deleting: an organization being deleted cannot change status');
end;
create trigger if not exists uniora_organizations_guard_retired_id before insert on uniora_organizations
when exists (select 1 from uniora_deleted_organizations t where t.id = new.id)
begin
  select raise(abort, 'organization_id_retired: the id of a deleted organization is never reused');
end;
`;

/** The erasure record and the tombstones only ever grow. */
export const DELETION_RECORD_TRIGGERS = `
create trigger if not exists uniora_audit_log_erasures_no_update before update on uniora_audit_log_erasures
begin
  select raise(abort, 'uniora_audit_log_erasures is append-only: UPDATE is not allowed');
end;
create trigger if not exists uniora_audit_log_erasures_no_delete before delete on uniora_audit_log_erasures
begin
  select raise(abort, 'uniora_audit_log_erasures is append-only: DELETE is not allowed');
end;
create trigger if not exists uniora_deleted_organizations_no_update before update on uniora_deleted_organizations
begin
  select raise(abort, 'uniora_deleted_organizations is append-only: UPDATE is not allowed');
end;
create trigger if not exists uniora_deleted_organizations_no_delete before delete on uniora_deleted_organizations
begin
  select raise(abort, 'uniora_deleted_organizations is append-only: DELETE is not allowed');
end;
`;

export const MIGRATION_0033_ORGANIZATION_DELETION = `
create table if not exists uniora_audit_log_erasures (
  seq integer primary key,
  hash text not null
) without rowid;

create table if not exists uniora_deleted_organizations (
  id text primary key check (length(id) between 1 and 200),
  created_at text not null,
  deleted_at text not null,
  deleted_by_provider text not null,
  deleted_by_subject text not null,
  reason text not null check (length(reason) between 1 and 500),
  audit_mode text not null check (audit_mode in ('retain', 'erase')),
  removed text not null check (json_valid(removed) and json_type(removed) = 'object')
);
create index if not exists uniora_deleted_organizations_deleted_idx on uniora_deleted_organizations (deleted_at desc, id desc);

create table if not exists uniora_organization_deletions (
  organization_id text primary key references uniora_organizations (id) on delete cascade,
  requested_by_provider text not null,
  requested_by_subject text not null,
  reason text not null check (length(reason) between 1 and 500),
  audit_mode text not null check (audit_mode in ('retain', 'erase')),
  requested_at text not null,
  removed text not null check (json_valid(removed) and json_type(removed) = 'object')
);
create index if not exists uniora_organization_deletions_requested_idx on uniora_organization_deletions (requested_at, organization_id);

-- The audit table again, without the foreign key. Every row keeps its rowid (the position in the chain), so the hashes and
-- every external anchor stay exactly as they were. Dropping a table does not fire its triggers.
create table uniora_audit_logs_rebuild (
  id text primary key,
  organization_id text,
  actor_provider text not null,
  actor_subject text not null,
  action text not null,
  target_type text,
  target_id text,
  metadata text check (metadata is null or json_valid(metadata)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  prev_hash text,
  hash text
);
insert into uniora_audit_logs_rebuild (rowid, id, organization_id, actor_provider, actor_subject, action, target_type, target_id, metadata, created_at, prev_hash, hash)
  select rowid, id, organization_id, actor_provider, actor_subject, action, target_type, target_id, metadata, created_at, prev_hash, hash from uniora_audit_logs;
drop table uniora_audit_logs;
alter table uniora_audit_logs_rebuild rename to uniora_audit_logs;
create index uniora_audit_logs_created_at_id_idx on uniora_audit_logs (created_at desc, id desc);
create index uniora_audit_logs_organization_id_created_at_id_idx on uniora_audit_logs (organization_id, created_at desc, id desc);
create index uniora_audit_logs_action_idx on uniora_audit_logs (action, created_at desc, id desc);
create index uniora_audit_logs_actor_idx on uniora_audit_logs (actor_provider, actor_subject, created_at desc, id desc);
create index uniora_audit_logs_target_idx on uniora_audit_logs (target_type, target_id, created_at desc, id desc);
${AUDIT_APPEND_ONLY_TRIGGERS_V2}
-- What the foreign key used to do: an entry can only name an organization that exists.
create trigger if not exists uniora_audit_logs_organization_exists before insert on uniora_audit_logs
when new.organization_id is not null and not exists (select 1 from uniora_organizations o where o.id = new.organization_id)
begin
  select raise(abort, 'FOREIGN KEY constraint failed: uniora_audit_logs.organization_id names no organization');
end;

${DELETION_RECORD_TRIGGERS}
${ORGANIZATION_GUARD_TRIGGERS}
`;
