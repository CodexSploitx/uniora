import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, getMigrationStatus, listMigrationIds, listMigrations, MigrationError } from "./migrate.js";
import { createPostgresStorage } from "./storage.js";

/**
 * Base de datos PROPIA de este archivo (no `uniora_test`): vitest corre los
 * archivos en paralelo y `storage.test.ts` trunca/usa `uniora.*` en
 * `uniora_test`, mientras que estos tests borran el schema entero para
 * probar el arranque desde cero.
 */
const DATABASE_NAME = "uniora_test_migrations";

function urlFor(database: string): string {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) throw new Error("TEST_DATABASE_URL no está definida (ver .env.example).");
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

async function ensureDatabase(): Promise<void> {
  const admin = new Client({ connectionString: urlFor("postgres") });
  await admin.connect();
  try {
    const existing = await admin.query("select 1 from pg_database where datname = $1", [DATABASE_NAME]);
    if (existing.rowCount === 0) await createDatabaseTolerantly(admin, DATABASE_NAME);
  } finally {
    await admin.end();
  }
}

/** Ver vitest.setup.ts: varios archivos crean bases a la vez en un servidor vacío (CI). */
async function createDatabaseTolerantly(admin: Client, name: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await admin.query(`create database "${name}"`);
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "42P04" || code === "23505") return;
      if (code === "55006" && attempt < 6) {
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

describe("migration ledger", () => {
  let pool: Pool;

  beforeAll(async () => {
    await ensureDatabase();
    pool = new Pool({ connectionString: urlFor(DATABASE_NAME) });
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query("drop schema if exists uniora cascade");
  });

  it("los archivos sql/ aplicados a mano dejan el mismo esquema que el migrador, y applyMigrations los acepta después", async () => {
    const sqlDir = join(dirname(fileURLToPath(import.meta.url)), "..", "sql");
    const shape = async () =>
      (
        await pool.query(
          `select table_name, column_name, data_type, is_nullable from information_schema.columns
           where table_schema = 'uniora' and table_name <> 'schema_migrations' order by 1, 2`,
        )
      ).rows;
    const objects = async () =>
      (
        await pool.query(
          `select 'function' as kind, p.proname as name from pg_proc p where p.pronamespace = 'uniora'::regnamespace
           union all select 'index', indexname from pg_indexes where schemaname = 'uniora' and tablename <> 'schema_migrations'
           union all select 'trigger', tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'uniora'::regnamespace and not t.tgisinternal
           order by 1, 2`,
        )
      ).rows;
    for (const id of listMigrationIds()) await pool.query(readFileSync(join(sqlDir, `${id}.sql`), "utf8"));
    const byHand = { columns: await shape(), objects: await objects() };

    await pool.query("drop schema uniora cascade");
    await applyMigrations(pool);
    expect({ columns: await shape(), objects: await objects() }).toEqual(byHand);

    // A database prepared with the .sql files has no ledger: the migrator re-runs everything once, safely, and records it.
    await pool.query("drop table uniora.schema_migrations");
    const result = await applyMigrations(pool);
    expect(result.applied).toEqual(listMigrationIds());
  }, 30_000); // Three full migration passes can exceed Vitest's default in Docker.

  it("0031 normaliza los nombres de rol que ya existen y no falla con duplicados heredados", async () => {
    const migrations = listMigrations();
    const index = migrations.findIndex((migration) => migration.id === "0031_role_name_normalized");
    for (const migration of migrations.slice(0, index)) await pool.query(migration.sql);
    await pool.query("insert into uniora.organizations (id, name, slug) values ('o', 'O', 'o'), ('p', 'P', 'p')");
    await pool.query(
      `insert into uniora.roles (id, organization_id, name, key) values
         ('r1', 'o', 'Recepción', 'a'), ('r2', 'o', 'RECEPCION', 'b'), ('r3', 'o', 'recepción', 'c'), ('r4', 'o', 'Ventas', 'd'), ('r5', 'p', 'Recepción', 'a')`,
    );
    await pool.query(migrations[index]!.sql);
    const rows = (await pool.query("select id, name_normalized from uniora.roles order by id")).rows;
    expect(rows).toEqual([
      { id: "r1", name_normalized: "recepcion" },
      { id: "r2", name_normalized: "recepcion#r2" },
      { id: "r3", name_normalized: "recepcion#r3" },
      { id: "r4", name_normalized: "ventas" },
      { id: "r5", name_normalized: "recepcion" },
    ]);
    await expect(pool.query("insert into uniora.roles (id, organization_id, name, name_normalized, key) values ('r6', 'o', 'x', 'ventas', 'e')")).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("status es de solo lectura: no crea nada en una base virgen y reporta todo pendiente", async () => {
    const status = await getMigrationStatus(pool);

    expect(status.ledgerPresent).toBe(false);
    expect(status.pending).toEqual(listMigrationIds());
    expect(status.applied).toEqual([]);

    const schema = await pool.query("select to_regnamespace('uniora') as schema");
    expect(schema.rows[0].schema).toBeNull();
  });

  it("aplica todo la primera vez, lo registra, y la segunda vez no re-ejecuta nada", async () => {
    const first = await applyMigrations(pool);
    expect(first.applied).toEqual(listMigrationIds());
    expect(first.skipped).toEqual([]);

    const status = await getMigrationStatus(pool);
    expect(status).toMatchObject({ ledgerPresent: true, pending: [], modified: [], unknown: [] });
    expect(status.applied.map((migration) => migration.id)).toEqual(listMigrationIds());

    const second = await applyMigrations(pool);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(listMigrationIds());
  });

  it("una base anterior al ledger (schema sin ledger) se re-migra una vez y queda registrada", async () => {
    await applyMigrations(pool);
    const { features } = createPostgresStorage(pool);
    const original = await features.register({ key: "reports", name: "Reports" });
    const updated = await features.setDefault(original.key, true, { expectedVersion: original.version });
    await pool.query("drop table uniora.schema_migrations");

    expect((await getMigrationStatus(pool)).ledgerPresent).toBe(false);

    const result = await applyMigrations(pool);
    expect(result.applied).toEqual(listMigrationIds());
    expect((await getMigrationStatus(pool)).pending).toEqual([]);
    expect(await features.findByKey(original.key)).toEqual(updated);
    await expect(features.setDefault(original.key, false, { expectedVersion: original.version }))
      .rejects.toMatchObject({ code: "feature_definition_version_conflict" });
    const subsequent = await features.setDefault(original.key, false, { expectedVersion: updated.version });
    expect(subsequent.version).toBeGreaterThan(updated.version);
  });

  it("mantiene activos los escritores del catálogo sin conceder acceso a la secuencia nueva", async () => {
    await applyMigrations(pool);
    const { features } = createPostgresStorage(pool);
    const original = await features.register({ key: "reports", name: "Reports", defaultEnabled: true });
    const connection = await pool.connect();
    try {
      await connection.query("begin");
      await connection.query(`
        create role feature_catalog_writer;
        grant usage on schema uniora to feature_catalog_writer;
        grant select, insert, update on uniora.feature_definitions to feature_catalog_writer;
        set local role feature_catalog_writer;
      `);
      const privilege = await connection.query<{ allowed: boolean }>(
        "select has_sequence_privilege(current_user, 'uniora.feature_definition_version_seq', 'USAGE') as allowed",
      );
      expect(privilege.rows[0]?.allowed).toBe(false);
      await connection.query(`
        insert into uniora.feature_definitions (key, name) values ('new_reports', 'New reports');
        update uniora.feature_definitions set default_enabled = false, default_reason = 'Incident' where key = 'reports';
      `);
      const result = await connection.query<{ version: string; default_reason: string }>(
        "select version, default_reason from uniora.feature_definitions where key = 'reports'",
      );
      expect(result.rows[0]?.default_reason).toBe("Incident");
      expect(Number(result.rows[0]?.version)).toBeGreaterThan(original.version);
    } finally {
      await connection.query("rollback");
      connection.release();
    }
  });

  it("detecta una migración modificada tras aplicarse y se niega a seguir sin aplicar nada", async () => {
    await applyMigrations(pool);
    const last = listMigrationIds().at(-1) as string;
    await pool.query("delete from uniora.schema_migrations where id = $1", [last]);
    await pool.query("update uniora.schema_migrations set checksum = 'tampered' where id = '0002_audit_logs'");

    const status = await getMigrationStatus(pool);
    expect(status.modified).toEqual(["0002_audit_logs"]);
    expect(status.pending).toEqual([last]);

    await expect(applyMigrations(pool)).rejects.toThrow(MigrationError);

    // Falla cerrado: la migración pendiente NO se aplicó a pesar de estar pendiente.
    const after = await getMigrationStatus(pool);
    expect(after.pending).toEqual([last]);
  });

  it("reporta migraciones desconocidas (base más nueva que el código) sin bloquear", async () => {
    await applyMigrations(pool);
    await pool.query("insert into uniora.schema_migrations (id, checksum) values ('9999_from_the_future', 'x')");

    const status = await getMigrationStatus(pool);
    expect(status.unknown).toEqual(["9999_from_the_future"]);
    expect(status.modified).toEqual([]);

    await expect(applyMigrations(pool)).resolves.toMatchObject({ applied: [] });
  });

  it("dos migradores concurrentes no ejecutan la misma migración dos veces", async () => {
    const [a, b] = await Promise.all([applyMigrations(pool), applyMigrations(pool)]);

    expect(a.applied.length + b.applied.length).toBe(listMigrationIds().length);
    const rows = await pool.query("select count(*)::int as n from uniora.schema_migrations");
    expect(rows.rows[0].n).toBe(listMigrationIds().length);
  });
});
