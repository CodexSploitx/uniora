import { Pool } from "pg";
import { bootstrapPlatform } from "@uniora/core";
import { applyMigrations, createPostgresApiCredentialStorage, createPostgresIntegrationStorage, createPostgresPlatformStorage, createPostgresStorage, createPostgresWebhookStorage, getMigrationStatus } from "@uniora/postgres";
import { describeDatabaseTarget, type CheckResult } from "../cli/output.js";
import type { DatabaseDriver } from "./types.js";

/** Versión mayor mínima de PostgreSQL con soporte upstream (14 sale de soporte en nov-2026). */
const MIN_SUPPORTED_POSTGRES_MAJOR = 14;

function postgresMajor(serverVersionNum: string): number {
  return Math.floor(Number(serverVersionNum) / 10000);
}

export function createPostgresDriver(connectionString: string): DatabaseDriver {
  const pool = new Pool({ connectionString });
  const target = describeDatabaseTarget(connectionString);

  return {
    provider: "postgresql",
    target,

    async probe() {
      await pool.query("select 1");
      return { severity: "ok", message: target ? `conectado a ${target}` : "conectado" };
    },

    migrationStatus: () => getMigrationStatus(pool),
    applyMigrations: () => applyMigrations(pool),

    async engineChecks() {
      const version = await pool.query<{ server_version: string; server_version_num: string }>(
        "select current_setting('server_version') as server_version, current_setting('server_version_num') as server_version_num",
      );
      const row = version.rows[0];
      const major = row ? postgresMajor(row.server_version_num) : 0;
      return [
        major >= MIN_SUPPORTED_POSTGRES_MAJOR
          ? { name: "PostgreSQL", severity: "ok", message: `${row?.server_version} (soportada)` }
          : {
              name: "PostgreSQL",
              severity: "warn",
              message: `${row?.server_version ?? "versión desconocida"}: por debajo de la ${MIN_SUPPORTED_POSTGRES_MAJOR}, fuera de soporte upstream. Actualiza cuando puedas.`,
            },
        await rowLevelSecurityCheck(pool),
      ];
    },

    async ownerInvariant(): Promise<CheckResult> {
      const result = await pool.query<{ id: string; total: string }>(
        `select o.id, count(*) over () as total
           from uniora.organizations o
          where not exists (
            select 1 from uniora.roles r
              join uniora.membership_roles mr on mr.role_id = r.id
             where r.organization_id = o.id and r.is_owner_role)
          order by o.id
          limit 5`,
      );
      return ownerResult(result.rows.map((row) => row.id), Number(result.rows[0]?.total ?? 0));
    },

    async auditIntegrity(): Promise<CheckResult> {
      return auditIntegrityResult(await createPostgresStorage(pool).auditLogs.verifyIntegrity());
    },

    async platformStatus() {
      try {
        const result = await pool.query<{ members: string; admins: string }>(
          `select count(*) as members,
                  count(*) filter (where m.status = 'active' and exists (
                    select 1 from uniora_platform.member_roles mr
                    join uniora_platform.roles r on r.id = mr.role_id and r.is_system and r.key = 'platform_admin'
                    where mr.member_id = m.id)) as admins
             from uniora_platform.members m`,
        );
        const members = Number(result.rows[0]?.members ?? 0);
        return { migrated: true, initialised: members > 0, members, activeAdmins: Number(result.rows[0]?.admins ?? 0) };
      } catch (error) {
        // 3F000 = schema does not exist, 42P01 = table does not exist: the migration has not been applied.
        const code = (error as { code?: string }).code;
        if (code === "3F000" || code === "42P01") return { migrated: false, initialised: false, members: 0, activeAdmins: 0 };
        throw error;
      }
    },

    async platformInit(admin, actor) {
      const { role, member } = await bootstrapPlatform({ platform: createPostgresPlatformStorage(pool), admin, actor });
      return { memberId: member.id, roleId: role.id };
    },

    apiCredentials: () => createPostgresApiCredentialStorage(pool),
    storage: () => createPostgresStorage(pool),
    platformStorage: () => createPostgresPlatformStorage(pool),
    webhookStorage: () => createPostgresWebhookStorage(pool),
    integrationStorage: () => createPostgresIntegrationStorage(pool),

    close: () => pool.end(),
  };
}

/** Lo que `doctor` sabe del rol de la conexión frente a las tablas con row-level security de la base. */
export interface RowLevelSecurityFacts {
  /** El rol es superusuario o tiene `BYPASSRLS`: ignora toda política, incluso con `FORCE`. */
  readonly bypasses: boolean;
  /** Tablas con RLS activada (fuera de los esquemas del sistema). */
  readonly tables: number;
  /** Muestra de tablas con RLS sin `FORCE` de las que el rol es dueño (o miembro del rol dueño). */
  readonly unforcedOwned: readonly string[];
  readonly unforcedOwnedTotal: number;
}

/**
 * PostgreSQL no aplica las políticas RLS al dueño de la tabla (salvo `FORCE ROW LEVEL SECURITY`) ni a un
 * superusuario o rol con `BYPASSRLS`: una aplicación que se conecta con uno de ellos tiene las políticas
 * desactivadas sin error ni aviso. Es `warn`: puede ser el rol de administración con el que se corre `doctor`,
 * no el de la aplicación, así que el mensaje dice a qué rol se refiere.
 */
export function rowLevelSecurityResult(facts: RowLevelSecurityFacts): CheckResult {
  const name = "Row-level security";
  if (facts.tables === 0) {
    return { name, severity: "ok", message: "ninguna tabla con row-level security (nada que comprobar)" };
  }
  const problems: string[] = [];
  if (facts.bypasses) {
    problems.push(
      `el rol de esta conexión es superusuario o tiene BYPASSRLS: se salta las políticas de las ${facts.tables} tabla(s) con RLS, aunque tengan FORCE`,
    );
  }
  if (facts.unforcedOwnedTotal > 0) {
    const sample = facts.unforcedOwned.join(", ");
    problems.push(
      `el rol de esta conexión es dueño de ${facts.unforcedOwnedTotal} tabla(s) con RLS sin FORCE ROW LEVEL SECURITY (${sample}${facts.unforcedOwnedTotal > facts.unforcedOwned.length ? ", …" : ""}): el dueño se salta sus políticas`,
    );
  }
  if (problems.length === 0) {
    return { name, severity: "ok", message: `${facts.tables} tabla(s) con RLS; el rol de esta conexión no se las salta` };
  }
  return {
    name,
    severity: "warn",
    message: `${problems.join("; ")}. Si la aplicación se conecta con este rol, esas políticas no se aplican. Sirve la aplicación con un rol que no sea el dueño (migra con otro) o ejecuta "alter table … force row level security" (guides/rls.md).`,
  };
}

/** Solo lectura sobre el catálogo; no necesita acceso a las tablas de nadie. */
export async function rowLevelSecurityCheck(pool: Pool): Promise<CheckResult> {
  const bypass = await pool.query<{ bypasses: boolean }>(
    "select rolsuper or rolbypassrls as bypasses from pg_roles where rolname = current_user",
  );
  const rls = await pool.query<{ qualified: string; unforced_owned: boolean; total: string }>(
    `select format('%I.%I', n.nspname, c.relname) as qualified,
            (not c.relforcerowsecurity and pg_has_role(current_user, c.relowner, 'USAGE')) as unforced_owned,
            count(*) over () as total
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and c.relrowsecurity
        and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'
      order by 1`,
  );
  const unforced = rls.rows.filter((row) => row.unforced_owned);
  return rowLevelSecurityResult({
    bypasses: bypass.rows[0]?.bypasses === true,
    tables: Number(rls.rows[0]?.total ?? 0),
    unforcedOwned: unforced.slice(0, 5).map((row) => row.qualified),
    unforcedOwnedTotal: unforced.length,
  });
}

/** Forma estructural de `AuditIntegrityReport` de @uniora/core (la CLI no depende de él directamente). */
export interface AuditIntegrityReport {
  ok: boolean;
  checked: number;
  head?: { position: number; hash: string };
  broken?: { id: string; reason: string };
}

/** Traduce el informe de `AuditLogRepository.verifyIntegrity()` a un chequeo de `doctor`. */
export function auditIntegrityResult(report: AuditIntegrityReport): CheckResult {
  if (report.ok) {
    return {
      name: "Audit log",
      severity: "ok",
      message:
        report.checked === 0
          ? "vacío (nada que verificar)"
          : `${report.checked} entradas encadenadas, cadena íntegra (cabeza: ${report.head?.hash.slice(0, 16)}…, posición ${report.head?.position}). Guarda la cabeza fuera de la base para detectar truncados.`,
    };
  }
  return {
    name: "Audit log",
    severity: "fail",
    message: `la cadena de hashes falla en la entrada "${report.broken?.id}" (${report.broken?.reason}) tras ${report.checked} verificadas: el registro fue alterado o le faltan entradas.`,
  };
}

/**
 * Invariante "toda organización tiene ≥ 1 owner" (skill §11). Se garantiza al
 * crear con `createOrganizationWithOwner` y al no poder quitar el último
 * owner — pero una organización creada con `organizations.create()` a secas
 * (o insertada a mano en SQL) puede no tenerlo. Es `warn`, no `fail`: hay
 * usos legítimos (seeds, tests) y no es un fallo de la instalación, pero
 * quien administre debe saberlo.
 */
export function ownerResult(sampleIds: readonly string[], total: number): CheckResult {
  if (sampleIds.length === 0) {
    return { name: "Owners", severity: "ok", message: "todas las organizaciones tienen al menos un owner" };
  }
  return {
    name: "Owners",
    severity: "warn",
    message: `${total} organización(es) sin ningún miembro con el role Owner (${sampleIds.join(", ")}${total > sampleIds.length ? ", …" : ""}). Créalas con createOrganizationWithOwner() o asigna el Owner role a un miembro.`,
  };
}
