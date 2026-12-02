-- Least-privilege database roles for Uniora on PostgreSQL (security audit F-16).
--
-- Two roles, so the credentials your running application holds can't alter the schema or touch the
-- audit trail:
--   uniora_migrator  owns the `uniora` schema and runs `uniora migrate` (DDL). Use it ONLY from CI/CD
--                    or an operator's shell, never in the application's environment.
--   uniora_app       what the application / Studio / the SDK connect as: data access only. It can read
--                    and write the data tables, but can only READ and APPEND to audit_logs
--                    (the append-only trigger rejects UPDATE/DELETE as well; this is a second layer).
--
-- Run once as a superuser, replacing the passwords, then run `uniora migrate` with the migrator's URL
-- and point DATABASE_URL at uniora_app. Re-run the GRANT section after every migration that adds tables.
--
--   psql "$ADMIN_URL" -v migrator_password="'...'" -v app_password="'...'" -f guides/sql/least-privilege-roles.sql

create role uniora_migrator login password :migrator_password nosuperuser nocreaterole nocreatedb;
create role uniora_app      login password :app_password      nosuperuser nocreaterole nocreatedb;

-- The migrator creates (and therefore owns) the schema and every object in it. It needs CREATE on the database on every
-- `uniora migrate` / applyMigrations run (the migrations run `create schema if not exists`), not only the first.
--
-- Row-level security on YOUR tables: a table's owner skips its policies. Keep uniora_app from owning them, and add
-- `alter table ... force row level security` to each table with policies (guides/rls.md, section 4).
select format('grant create on database %I to uniora_migrator', current_database()) \gexec

-- Everything below runs AFTER the first `uniora migrate` (so the tables exist) and again after each
-- upgrade that adds tables. Run it as uniora_migrator or a superuser.
grant usage on schema uniora to uniora_app;

-- Data tables: full DML. Everything except the audit trail.
do $$
declare t text;
begin
  for t in
    select tablename from pg_tables
    where schemaname = 'uniora' and tablename not in ('audit_logs', 'audit_log_checkpoints', 'audit_log_erasures', 'schema_migrations')
  loop
    execute format('grant select, insert, update, delete on uniora.%I to uniora_app', t);
  end loop;
end $$;

-- Audit trail: read and append only. No UPDATE, no DELETE, no TRUNCATE.
grant select, insert on uniora.audit_logs to uniora_app;
-- Retention checkpoints: read-only for the app. `uniora.prune_audit_logs` (the only way to delete audit rows) is
-- NOT granted to uniora_app; give it to the role of your retention job instead.
grant select on uniora.audit_log_checkpoints to uniora_app;
-- Erasure record (migration 0052): the proof of which audit entries a deletion with `audit: "erase"` removed. Read-only for the app:
-- only `uniora.erase_organization_audit` (security definer, below) writes it.
grant select on uniora.audit_log_erasures to uniora_app;

-- Deleting an organization for good (migration 0052, guides/organization-deletion.md). `deleteOrganization` needs the DML above and, ONLY
-- for `audit: "erase"`, EXECUTE on the function that removes an organization's audit entries (revoked from public on purpose, like the
-- retention function). Grant it to the role that runs deletions, and to nobody else; with `audit: "retain"` nothing more is needed.
-- If the same role serves requests, a compromised application could erase the audit entries of any organization that is being deleted,
-- so prefer a job that connects as a role of its own:
--
--   create role uniora_deleter login password '...' nosuperuser nocreaterole nocreatedb;
--   grant usage on schema uniora to uniora_deleter;
--   grant select, insert, update, delete on all tables in schema uniora to uniora_deleter;   -- then revoke from audit_logs below
--   revoke update, delete on uniora.audit_logs, uniora.audit_log_checkpoints, uniora.audit_log_erasures from uniora_deleter;
--   grant usage, select on all sequences in schema uniora to uniora_deleter;
--   grant execute on function uniora.erase_organization_audit(text, integer) to uniora_deleter;

-- The migration ledger is read-only for the app (`doctor` reads it; only the migrator writes it).
grant select on uniora.schema_migrations to uniora_app;

-- Sequences used by inserts (e.g. the audit chain position).
grant usage, select on all sequences in schema uniora to uniora_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Platform scope (optional; only if you use the platform administrators, see guides/platform.md)
--
-- The platform tables live in their OWN schema, `uniora_platform`. uniora_app is deliberately given NO access to it: the code
-- that serves organizations cannot read or change who administers the platform, even if it is compromised. Give the platform
-- schema to a separate role that only your platform admin service connects as (and build `createPostgresPlatformStorage` over
-- its own pool). Run this after `uniora migrate` (migration 0037), as uniora_migrator or a superuser.
--
--   create role uniora_platform_app login password '...' nosuperuser nocreaterole nocreatedb;
-- ---------------------------------------------------------------------------------------------------------------------
--
-- grant usage on schema uniora_platform to uniora_platform_app;
-- grant select, insert, update, delete on all tables in schema uniora_platform to uniora_platform_app;
--
-- -- Platform changes are audited in the main audit log (global entries), in the same transaction:
-- grant usage on schema uniora to uniora_platform_app;
-- grant select, insert on uniora.audit_logs to uniora_platform_app;
-- grant usage, select on all sequences in schema uniora to uniora_platform_app;
--
-- -- And make sure the organization role can NOT reach it:
-- revoke all on schema uniora_platform from uniora_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- API credentials (optional; only if you run the UNIORA API server, see design/0001-uniora-server.md)
--
-- API clients and their keys live in their OWN schema, `uniora_api` (migration 0043). Two different roles need two different
-- powers, and uniora_app (the code that serves organizations) needs NONE:
--   uniora_api_server   what the API server connects as to AUTHENTICATE requests. It can READ clients and keys and refresh a
--                       key's `last_used_at`, and nothing else: a compromised server cannot mint, widen or un-revoke a key.
--   uniora_api_admin    what Studio and the CLI connect as to manage clients and keys. Full DML on the schema, plus append to
--                       the audit log (every change is audited in the same transaction).
-- Run after `uniora migrate`, as uniora_migrator or a superuser.
--
--   create role uniora_api_server login password '...' nosuperuser nocreaterole nocreatedb;
--   create role uniora_api_admin  login password '...' nosuperuser nocreaterole nocreatedb;
-- ---------------------------------------------------------------------------------------------------------------------

-- grant usage on schema uniora_api to uniora_api_server, uniora_api_admin;
--
-- -- The server: read-only, plus the one column it keeps current.
-- grant select on uniora_api.clients, uniora_api.keys to uniora_api_server;
-- grant update (last_used_at) on uniora_api.keys to uniora_api_server;
-- With `sharedRateLimit` (migration 0044) the server also keeps one token bucket per API key, and only that:
-- grant select, insert, update on uniora_api.rate_limits to uniora_api_server;
--
-- -- Studio / CLI: manage credentials, and write the audit entries that go with each change.
-- grant select, insert, update on uniora_api.clients, uniora_api.keys to uniora_api_admin;
-- grant usage on schema uniora to uniora_api_admin;
-- grant select, insert on uniora.audit_logs to uniora_api_admin;
-- grant select on uniora.audit_log_checkpoints to uniora_api_admin;
-- grant usage, select on all sequences in schema uniora to uniora_api_admin;
--
-- -- And make sure the organization role can NOT reach credentials:
-- revoke all on schema uniora_api from uniora_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Organization API keys and the application's catalog (optional; only if your application gives each organization its own keys,
-- see guides/integrations.md)
--
-- The keys of an organization live in `uniora_api.organization_keys` (migration 0050), next to the API credentials; the catalog
-- of scopes and events the application declares lives in `uniora.integration_scopes` / `uniora.integration_events` (migration 0049).
-- Two roles, again, and uniora_app needs NONE of this:
--   the role of YOUR API (it AUTHENTICATES the keys, e.g. uniora_api_server above) can read a key, read the status of its
--       organization, read the catalog's implications, and refresh `last_used_at`. It cannot create, widen or un-revoke a key.
--   the role that manages keys (the service behind your Owner's screen, e.g. uniora_api_admin above) has full DML on the keys and
--       the catalog, reads organizations, and appends to the audit log of the organization (every change is audited in the same transaction).
--
-- -- Your API (authentication):
-- grant select on uniora_api.organization_keys to uniora_api_server;
-- grant update (last_used_at) on uniora_api.organization_keys to uniora_api_server;
-- grant usage on schema uniora to uniora_api_server;
-- grant select (id, status) on uniora.organizations to uniora_api_server;
-- grant select on uniora.integration_scopes to uniora_api_server;
--
-- -- The service that manages keys and the catalog:
-- grant select, insert, update on uniora_api.organization_keys to uniora_api_admin;
-- grant select, insert, update, delete on uniora.integration_scopes, uniora.integration_events to uniora_api_admin;
-- grant select on uniora.organizations to uniora_api_admin;
-- grant select, insert on uniora.audit_logs to uniora_api_admin;
-- grant select on uniora.audit_log_checkpoints to uniora_api_admin;
--
-- -- And make sure the organization role can NOT mint or read keys:
-- revoke all on uniora_api.organization_keys from uniora_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Webhooks (optional; only if you send webhooks, see guides/server.md#webhooks)
--
-- Webhook endpoints and their deliveries live in their OWN schema, `uniora_webhooks` (migration 0045), because an endpoint row holds
-- the SIGNING SECRET: the worker must read it to sign. uniora_app (the code that serves organizations) needs NO access to it.
--   uniora_webhook_worker  what the dispatcher connects as (inside `uniora server start`, or `uniora webhooks run`). It reads the
--                          endpoints and their secrets, writes deliveries and records what each attempt did; it reads and completes
--                          the outbox events it turns into deliveries.
--   uniora_webhook_admin   what Studio and the CLI connect as to manage endpoints (full DML), plus append to the audit log.
-- Run after `uniora migrate`, as uniora_migrator or a superuser.
--
--   create role uniora_webhook_worker login password '...' nosuperuser nocreaterole nocreatedb;
--   create role uniora_webhook_admin  login password '...' nosuperuser nocreaterole nocreatedb;
-- ---------------------------------------------------------------------------------------------------------------------

-- grant usage on schema uniora_webhooks to uniora_webhook_worker, uniora_webhook_admin;
--
-- -- The worker: it never creates or deletes an endpoint, it only keeps them current.
-- grant select on uniora_webhooks.endpoints to uniora_webhook_worker;
-- grant update (consecutive_failures, last_success_at, last_failure_at, status, disabled_reason, disabled_at, version, updated_at) on uniora_webhooks.endpoints to uniora_webhook_worker;
-- grant select, insert, update, delete on uniora_webhooks.deliveries to uniora_webhook_worker;
-- grant usage on schema uniora to uniora_webhook_worker;
-- grant select, update, delete on uniora.outbox to uniora_webhook_worker;
--
-- -- Studio / CLI: manage endpoints, requeue deliveries, and write the audit entries that go with each change.
-- grant select, insert, update, delete on uniora_webhooks.endpoints to uniora_webhook_admin;
-- grant select, update on uniora_webhooks.deliveries to uniora_webhook_admin;
-- -- Webhooks of ORGANIZATIONS (migration 0051): the worker also reads your event catalog, to send only what your application declared, and
-- -- the role behind your Owner's screen queues the test event it asks for:
-- grant select on uniora.integration_events to uniora_webhook_worker;
-- grant insert on uniora_webhooks.deliveries to uniora_webhook_admin;
-- grant select on uniora.integration_events to uniora_webhook_admin;
-- grant usage on schema uniora to uniora_webhook_admin;
-- grant select, insert on uniora.audit_logs to uniora_webhook_admin;
-- grant select on uniora.audit_log_checkpoints to uniora_webhook_admin;
-- grant usage, select on all sequences in schema uniora to uniora_webhook_admin;
--
-- -- And make sure the organization role can NOT reach the secrets:
-- revoke all on schema uniora_webhooks from uniora_app;
