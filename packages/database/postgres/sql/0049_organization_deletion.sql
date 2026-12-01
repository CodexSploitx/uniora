-- @uniora/postgres migration 0049_organization_deletion
-- Generated from src/migrations/0049_organization_deletion.ts; do not edit. Regenerate with `pnpm sql:export`.
--
-- Deleting an organization for good (same model as `@uniora/sqlite`'s `0033_organization_deletion`).
--
-- Until now an organization could only be archived: `uniora.audit_logs.organization_id` was a foreign key without cascade on
-- an append-only, hash-chained table (migrations 0002, 0014, 0017, 0022), so `delete from uniora.organizations` always failed.
-- The audit table stays exactly as it was (same rows, same `seq`, same hashes, same triggers); around it:
--
-- - The foreign key is dropped and the chain trigger takes over its one job: an entry can still only name an organization
--   that exists (same error, `23503`). Nothing is rewritten, so the migration is instant however large the log is.
-- - `uniora.audit_log_erasures` is the append-only record of entries erased with `audit: "erase"`: only their `seq` and
--   `hash`, enough for `verify_audit_chain()` to link the entries on both sides of each one, so the chain still verifies and
--   external anchors stay valid. A row of the log can be deleted ONLY by `uniora.erase_organization_audit` (or by retention's
--   pruning, as before), and only while an erasure with its exact `seq` and `hash` is recorded. The function is `security
--   definer`, refuses an organization that is not being deleted with `erase`, never removes the newest entry, and has EXECUTE
--   revoked from `public`: grant it to the role that runs deletions (guides/hardening.md).
-- - `uniora.deleted_organizations` (tombstones: who, when, why, how many rows; never the name or the slug) and
--   `uniora.organization_deletions` (deletions in progress). Both are append-only/guarded by triggers, and so are the
--   organizations: a row can only be deleted while its deletion is in progress, its status cannot change then, and the id of a
--   deleted organization is never reused.

alter table uniora.audit_logs drop constraint if exists audit_logs_organization_id_fkey;

create or replace function uniora.append_only_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_schema || '.' || tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end
$$;

create table if not exists uniora.audit_log_erasures (
  seq bigint primary key,
  hash text not null
);
drop trigger if exists audit_log_erasures_append_only on uniora.audit_log_erasures;
create trigger audit_log_erasures_append_only before update or delete on uniora.audit_log_erasures
  for each row execute function uniora.append_only_guard();

create table if not exists uniora.deleted_organizations (
  id text primary key check (length(id) between 1 and 200),
  created_at timestamptz not null,
  deleted_at timestamptz not null default date_trunc('milliseconds', now()),
  deleted_by_provider text not null,
  deleted_by_subject text not null,
  reason text not null check (length(reason) between 1 and 500),
  audit_mode text not null check (audit_mode in ('retain', 'erase')),
  removed jsonb not null check (jsonb_typeof(removed) = 'object')
);
create index if not exists deleted_organizations_deleted_idx on uniora.deleted_organizations (deleted_at desc, id desc);
drop trigger if exists deleted_organizations_append_only on uniora.deleted_organizations;
create trigger deleted_organizations_append_only before update or delete on uniora.deleted_organizations
  for each row execute function uniora.append_only_guard();

create table if not exists uniora.organization_deletions (
  organization_id text primary key references uniora.organizations (id) on delete cascade,
  requested_by_provider text not null,
  requested_by_subject text not null,
  reason text not null check (length(reason) between 1 and 500),
  audit_mode text not null check (audit_mode in ('retain', 'erase')),
  requested_at timestamptz not null default date_trunc('milliseconds', now()),
  removed jsonb not null check (jsonb_typeof(removed) = 'object')
);
create index if not exists organization_deletions_requested_idx on uniora.organization_deletions (requested_at, organization_id);

create or replace function uniora.organizations_guard_delete() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (select 1 from uniora.organization_deletions d where d.organization_id = old.id) then
    raise exception 'organization_delete_refused: an organization is only deleted through deleteOrganization'
      using errcode = 'insufficient_privilege';
  end if;
  return old;
end
$$;
drop trigger if exists organizations_guard_delete on uniora.organizations;
create trigger organizations_guard_delete before delete on uniora.organizations
  for each row execute function uniora.organizations_guard_delete();

create or replace function uniora.organizations_guard_status() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (select 1 from uniora.organization_deletions d where d.organization_id = old.id) then
    raise exception 'organization_deleting: an organization being deleted cannot change status' using errcode = 'P0001';
  end if;
  return new;
end
$$;
drop trigger if exists organizations_guard_status on uniora.organizations;
create trigger organizations_guard_status before update of status on uniora.organizations
  for each row when (new.status is distinct from old.status) execute function uniora.organizations_guard_status();

create or replace function uniora.organizations_guard_retired_id() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (select 1 from uniora.deleted_organizations t where t.id = new.id) then
    raise exception 'organization_id_retired: the id of a deleted organization is never reused' using errcode = 'P0001';
  end if;
  return new;
end
$$;
drop trigger if exists organizations_guard_retired_id on uniora.organizations;
create trigger organizations_guard_retired_id before insert on uniora.organizations
  for each row execute function uniora.organizations_guard_retired_id();

-- What the foreign key used to do, with the same error: an entry can only name an organization that exists.
create or replace function uniora.audit_logs_chain() returns trigger
language plpgsql as $$
declare
  prev text;
begin
  if new.organization_id is not null and not exists (select 1 from uniora.organizations o where o.id = new.organization_id) then
    raise exception 'insert or update on table "audit_logs" violates foreign key constraint "audit_logs_organization_id_fkey"'
      using errcode = 'foreign_key_violation', schema = 'uniora', table = 'audit_logs', constraint = 'audit_logs_organization_id_fkey';
  end if;
  perform pg_advisory_xact_lock(7263949163);
  new.created_at := date_trunc('milliseconds', new.created_at);
  select hash into prev from uniora.audit_logs where seq is not null order by seq desc limit 1;
  new.seq := nextval('uniora.audit_logs_seq');
  new.prev_hash := prev;
  new.hash := uniora.audit_log_digest(prev, new.id, new.organization_id, new.actor_provider, new.actor_subject,
                new.action, new.target_type, new.target_id, new.metadata, new.created_at);
  return new;
end
$$;

-- A DELETE of an audit row goes through only inside retention's pruning (as before) or the erasure of a deleted organization:
-- a transaction-local flag AND the session being the table owner AND the erasure recorded with this row's seq and hash.
create or replace function uniora.audit_logs_append_only() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and tg_table_name = 'audit_logs'
     and current_user = (select pg_catalog.pg_get_userbyid(c.relowner) from pg_catalog.pg_class c where c.oid = tg_relid) then
    if pg_catalog.current_setting('uniora.audit_pruning', true) = 'on' then
      return old;
    end if;
    if pg_catalog.current_setting('uniora.audit_erasing', true) = 'on'
       and exists (select 1 from uniora.audit_log_erasures e where e.seq = old.seq and e.hash = old.hash) then
      return old;
    end if;
  end if;
  raise exception '% is append-only: % is not allowed', tg_table_schema || '.' || tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end
$$;

-- The same walk as before, now through the erased entries: each one only offers its hash, and the entry after it must point at it.
create or replace function uniora.verify_audit_chain()
returns table (checked bigint, head_seq bigint, head_hash text, broken_id text, broken_reason text)
language plpgsql stable
set search_path = pg_catalog, pg_temp
as $$
declare
  r record;
  prev text := null;
  n bigint := 0;
  floor_seq bigint := null;
begin
  select c.through_hash, c.through_seq into prev, floor_seq from uniora.audit_log_checkpoints c order by c.through_seq desc limit 1;
  floor_seq := coalesce(floor_seq, 0);
  for r in
    select l.seq as pos, false as erased, l.id, l.organization_id, l.actor_provider, l.actor_subject, l.action,
           l.target_type, l.target_id, l.metadata, l.created_at, l.prev_hash, l.hash
      from uniora.audit_logs l where l.seq is not null
    union all
    select e.seq, true, null::text, null::text, null::text, null::text, null::text,
           null::text, null::text, null::jsonb, null::timestamptz, null::text, e.hash
      from uniora.audit_log_erasures e where e.seq > floor_seq
    order by 1
  loop
    if r.erased then
      prev := r.hash;
      head_seq := r.pos;
      continue;
    end if;
    if r.prev_hash is distinct from prev then
      return query select n, null::bigint, null::text, r.id, 'chain_broken'::text;
      return;
    end if;
    if r.hash is distinct from uniora.audit_log_digest(prev, r.id, r.organization_id, r.actor_provider,
         r.actor_subject, r.action, r.target_type, r.target_id, r.metadata, r.created_at) then
      return query select n, null::bigint, null::text, r.id, 'content_mismatch'::text;
      return;
    end if;
    prev := r.hash;
    n := n + 1;
    head_seq := r.pos;
  end loop;
  return query select n, head_seq, prev, null::text, null::text;
end
$$;

-- Removes up to p_limit audit entries of an organization whose deletion was started with "erase": records each one's seq and
-- hash first, then deletes it (the trigger above checks the record). Never the newest entry of the log, because the next entry
-- chains from it. Returns how many were removed.
create or replace function uniora.erase_organization_audit(p_organization_id text, p_limit integer)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  head bigint;
  ids bigint[];
  n bigint;
begin
  if p_limit is null or p_limit < 1 then
    raise exception 'The batch size must be at least 1.' using errcode = '22023';
  end if;
  if not exists (select 1 from uniora.organization_deletions d where d.organization_id = p_organization_id and d.audit_mode = 'erase') then
    raise exception 'organization_not_deleting: this organization is not being deleted with audit "erase"' using errcode = 'P0001';
  end if;

  -- Same lock as the chain trigger: nothing is appended while the batch is cut.
  perform pg_catalog.pg_advisory_xact_lock(7263949163);
  select max(l.seq) into head from uniora.audit_logs l;
  select array_agg(x.seq) into ids
    from (select l.seq from uniora.audit_logs l
           where l.organization_id = p_organization_id and l.seq is not null and l.seq <> head
           limit p_limit) x;
  if ids is null then
    return 0;
  end if;

  insert into uniora.audit_log_erasures (seq, hash)
    select l.seq, l.hash from uniora.audit_logs l where l.seq = any(ids);
  perform pg_catalog.set_config('uniora.audit_erasing', 'on', true);
  delete from uniora.audit_logs l where l.seq = any(ids);
  get diagnostics n = row_count;
  perform pg_catalog.set_config('uniora.audit_erasing', 'off', true);
  return n;
end
$$;

revoke all on function uniora.erase_organization_audit(text, integer) from public;
