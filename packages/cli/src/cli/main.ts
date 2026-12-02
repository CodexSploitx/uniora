import { createRequire } from "node:module";
import { runCheck } from "../commands/check.js";
import { runDoctor } from "../commands/doctor.js";
import { runInit } from "../commands/init.js";
import { INTEGRATIONS_SPEC, integrationsOptionsFromFlags, runIntegrations } from "../commands/integrations.js";
import { runMigrate } from "../commands/migrate.js";
import { runPlatform } from "../commands/platform.js";
import { runServer, SERVER_SPEC, serverOptionsFromFlags } from "../commands/server.js";
import { runStudio, STUDIO_SPEC, studioArgsFromFlags } from "../commands/studio.js";
import { runWebhooks, WEBHOOKS_SPEC, webhooksOptionsFromFlags } from "../commands/webhooks.js";
import { parseArgs, UsageError, type OptionSpec } from "./args.js";
import { commonFromFlags, JSON_SPEC } from "./common.js";

/** Códigos de salida: 0 = ok · 1 = el comando corrió y algo falló · 2 = uso incorrecto (flag/comando inválido). */
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

const COMMON_HELP = `Opciones comunes:
  --config <ruta>   Archivo de configuración (.mjs/.js) en vez de uniora.config.mjs
  --env <nombre>    Carga .env.<nombre> (y solo ese) en vez de .env, p. ej. --env production
  --json            Salida JSON única en stdout (para CI); no disponible en studio
  -h, --help        Muestra esta ayuda`;

interface CommandDef {
  readonly summary: string;
  readonly usage: string;
  readonly details: string;
  readonly spec: OptionSpec;
  /** Cuántos argumentos posicionales acepta (0 por defecto). */
  readonly positionals?: number;
}

const COMMANDS: Record<string, CommandDef> = {
  init: {
    summary: "Crea uniora.config.mjs y .env.example en el proyecto actual",
    usage: "uniora init [--provider postgresql|sqlite] [--force] [--json]",
    details: `  --provider P  Base de datos de la plantilla: postgresql (por defecto) o sqlite
  --force       Sobrescribe archivos existentes (por defecto nunca los toca)`,
    spec: { help: "boolean", json: "boolean", force: "boolean", provider: "string" },
  },
  check: {
    summary: "Valida la configuración y la conexión a la base de datos",
    usage: "uniora check [--config <ruta>] [--env <nombre>] [--json]",
    details: "",
    spec: JSON_SPEC,
  },
  migrate: {
    summary: "Aplica las migraciones de UNIORA (registradas en su propio ledger: uniora.schema_migrations / uniora_schema_migrations)",
    usage: "uniora migrate [--status | --dry-run] [--config <ruta>] [--env <nombre>] [--json]",
    details: `  --status    Solo reporta aplicadas/pendientes. Sale con 1 si hay pendientes o modificadas (gate de CI)
  --dry-run   Muestra qué aplicaría "migrate" sin tocar la base`,
    spec: { ...JSON_SPEC, status: "boolean", "dry-run": "boolean" },
  },
  doctor: {
    summary: "Diagnóstico profundo (runtime, config, conexión, versión del motor, migraciones, owners, Studio)",
    usage: "uniora doctor [--config <ruta>] [--env <nombre>] [--json]",
    details: "",
    spec: JSON_SPEC,
  },
  platform: {
    summary: "Ámbito de plataforma (administradores de todo el proyecto): init crea el primer Platform Administrator, status lo consulta",
    usage: "uniora platform <init --admin proveedor:sujeto | status> [--config <ruta>] [--env <nombre>] [--json]",
    details: `  init --admin P:S   Crea el rol Platform Administrator y a su primer miembro (una sola vez, requiere acceso a la base)
  status             Solo lectura: miembros y administradores activos`,
    spec: { ...JSON_SPEC, admin: "string" },
    positionals: 1,
  },
  server: {
    summary: "La API de UNIORA como servicio propio: clients/keys gestionan quién puede llamarla, start la levanta",
    usage: "uniora server <clients create|update|list|show|disable|enable | keys create|revoke | start> [opciones]",
    details: `  clients create --name N --scopes a,b --orgs '*'|id1,id2   Crea un cliente de API (un backend tuyo) con sus permisos
  clients update <id|nombre> [--name N] [--scopes ...] [--orgs ...]
  clients list | show <id|nombre> | disable <id|nombre> | enable <id|nombre>
  keys create --client <id|nombre> [--expires-in-days N]       Crea una clave: se imprime UNA vez, no se puede recuperar
  keys revoke <idClave>                                          Surte efecto en la siguiente petición
  start [--host H] [--port N] [--default-provider L] [--tls-key F --tls-cert F | --behind-tls-proxy --trusted-proxy-hops N] [--read-only]
                Levanta la API (127.0.0.1:8787 por defecto). Fuera de loopback exige TLS o un proxy TLS declarado.`,
    spec: SERVER_SPEC,
    positionals: 3,
  },
  integrations: {
    summary: "El catálogo de tu aplicación (scopes y eventos) para las claves y webhooks de las organizaciones de tus clientes",
    usage: "uniora integrations <sync <archivo.json> [--retire-missing] | list> [--config <ruta>] [--env <nombre>] [--json]",
    details: `  sync <archivo>    Declara los scopes y eventos del archivo ({ "scopes": [...], "events": [...] }) y registra los permisos api_keys.* y webhooks.*. Idempotente: córrelo en cada despliegue
  --retire-missing  Retira (nunca borra) lo que el archivo ya no declara: no se puede dar de nuevo; las claves que lo tengan lo conservan
  list              Muestra el catálogo`,
    spec: INTEGRATIONS_SPEC,
    positionals: 2,
  },
  webhooks: {
    summary: "Webhooks: a dónde manda UNIORA los eventos (firmados, con reintentos) y el worker que los envía",
    usage: "uniora webhooks <create|list|show|update|enable|disable|rotate-secret|delete|deliveries|requeue|test|run> [opciones]",
    details: `  create --url https://... --events 'membership.*,role.*'|'*' [--orgs '*'|id1,id2] [--description T]   Crea un endpoint; el secreto de firma se imprime UNA vez
  list [--status enabled|disabled] | show <id> | update <id> [--url ...] [--events ...] [--orgs ...] [--description ...]
  enable <id> | disable <id> [--reason T] | delete <id>
  rotate-secret <id> [--grace-seconds N]   Secreto nuevo; el anterior sigue firmando N segundos (24 h por defecto, 0 = se corta ya)
  deliveries [--endpoint ID] [--status pending|delivered|dead] [--limit N] | requeue <idEntrega>
  test <id>        Envía un evento de prueba firmado a ese endpoint
  run [--once]     El worker: convierte los eventos del outbox en entregas y las envía (todo el tiempo, o una ronda con --once)`,
    spec: WEBHOOKS_SPEC,
    positionals: 2,
  },
  studio: {
    summary: "Abre UNIORA Studio en local (solo 127.0.0.1, con token por ejecución)",
    usage: "uniora studio [--port N] [--read-only] [--no-open] [--config <ruta>] [--env <nombre>]",
    details: `  --port N      Puerto (1024-65535); por defecto el primero libre desde 4321
  --read-only   Studio rechaza toda mutación
  --no-open     No abre el navegador`,
    spec: STUDIO_SPEC,
  },
};

function version(): string {
  // Desde src/cli/ o dist/cli/, `../../package.json` es el de @uniora/cli.
  const pkg = createRequire(import.meta.url)("../../package.json") as { version: string };
  return pkg.version;
}

function globalHelp(): string {
  const lines = Object.entries(COMMANDS).map(([name, def]) => `  ${name.padEnd(9)} ${def.summary}`);
  return `Uso: uniora <comando> [opciones]

Comandos:
${lines.join("\n")}

Opciones globales:
  -v, --version     Muestra la versión
  -h, --help        Muestra esta ayuda (también: uniora <comando> --help)

Códigos de salida: 0 = ok · 1 = falló algo · 2 = uso incorrecto

${COMMON_HELP}
`;
}

function commandHelp(name: string): string {
  const def = COMMANDS[name] as CommandDef;
  return `${def.summary}\n\nUso: ${def.usage}\n${def.details ? `\n${def.details}\n` : ""}\n${COMMON_HELP}\n`;
}

/**
 * Punto de entrada del CLI, separado de `bin.ts` para poder probarlo sin
 * lanzar un proceso. Devuelve normalmente; los resultados se comunican por
 * `process.exitCode` (0/1/2).
 */
export async function runCli(argv: readonly string[], cwd: string = process.cwd()): Promise<void> {
  const [command, ...rest] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    console.log(globalHelp());
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(version());
    return;
  }

  const json = rest.includes("--json");
  try {
    if (!Object.hasOwn(COMMANDS, command)) {
      throw new UsageError(`Comando desconocido: "${command}".`);
    }
    const def = COMMANDS[command] as CommandDef;
    const { flags, positionals } = parseArgs(rest, def.spec);

    const allowed = def.positionals ?? 0;
    if (positionals.length > allowed) {
      throw new UsageError(
        allowed === 0
          ? `"${command}" no acepta argumentos posicionales ("${positionals[0]}").`
          : `"${command}" acepta como mucho ${allowed} argumento(s) posicional(es) ("${positionals[allowed]}" sobra).`,
      );
    }
    if (flags.help) {
      console.log(commandHelp(command));
      return;
    }

    switch (command) {
      case "init": {
        const provider = flags.provider;
        if (provider !== undefined && provider !== "postgresql" && provider !== "sqlite") {
          throw new UsageError(`--provider "${String(provider)}" no es válido: usa postgresql o sqlite.`);
        }
        runInit(cwd, { force: flags.force === true, json: flags.json === true, provider });
        return;
      }
      case "check":
        await runCheck(cwd, commonFromFlags(flags));
        return;
      case "migrate":
        if (flags.status && flags["dry-run"]) throw new UsageError("--status y --dry-run son excluyentes.");
        await runMigrate(cwd, { ...commonFromFlags(flags), status: flags.status === true, dryRun: flags["dry-run"] === true });
        return;
      case "doctor":
        await runDoctor(cwd, commonFromFlags(flags));
        return;
      case "platform":
        await runPlatform(positionals[0], cwd, { ...commonFromFlags(flags), admin: flags.admin as string | undefined });
        return;
      case "server":
        await runServer(positionals, cwd, serverOptionsFromFlags(flags, commonFromFlags(flags)));
        return;
      case "integrations":
        await runIntegrations(positionals, cwd, integrationsOptionsFromFlags(flags, commonFromFlags(flags)));
        return;
      case "webhooks":
        await runWebhooks(positionals, cwd, webhooksOptionsFromFlags(flags, commonFromFlags(flags)));
        return;
      case "studio":
        await runStudio(studioArgsFromFlags(flags), cwd, commonFromFlags(flags));
        return;
    }
  } catch (error) {
    if (error instanceof UsageError) {
      if (json) console.log(JSON.stringify({ ok: false, error: error.message }));
      else console.error(`✗ ${error.message}\n\nEjecuta "uniora --help" para ver el uso.`);
      process.exitCode = EXIT_USAGE;
      return;
    }
    throw error;
  }
}
