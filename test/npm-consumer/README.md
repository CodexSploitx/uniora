# `test/npm-consumer`

Consumidor externo **real** de UNIORA: instala `@uniora/cli`, `@uniora/core`
y `@uniora/postgres` desde el **registro público de npm** (nunca
`workspace:*`), exactamente como lo haría cualquier usuario del proyecto.
Deliberadamente fuera del workspace de pnpm (no aparece en
`pnpm-workspace.yaml`) y usa `npm`, no `pnpm`.

Comprueba lo que `test/integration` no puede: que lo que **de verdad se
publica** (`dist/`, `exports`, el binario `uniora`) funciona de punta a
punta — no solo el código fuente del monorepo.

## Versiones

`@uniora/cli`, `@uniora/core` y `@uniora/postgres` deben ir **siempre a la misma
versión** (hoy `^1.4.0`): el CLI migra la base al esquema de su versión y
`core`/`postgres` escriben contra él, así que mezclar versiones rompe la
verificación (por ejemplo, `name_normalized` nulo al insertar roles). Si
subes uno, sube los tres.

Dependabot: `.github/dependabot.yml` tiene una entrada para este directorio con
`open-pull-requests-limit: 0` (sin PRs de subida de versión; se sube a mano con
cada release) y con los avisos de seguridad **agrupados** (los `@uniora/*`
juntos en un PR, el resto en otro), para que nunca llegue un PR suelto que
mezcle versiones.

## Uso

Requiere el Postgres de `docker-compose.yml` de la raíz levantado.

```bash
cd test/npm-consumer
cp .env.example .env      # primera vez
npm install                # primera vez, o tras subir la versión publicada
npm run verify
```

`verify.mjs`:

1. Crea y resetea su propia base de datos (`uniora_npm_consumer` — nunca
   otra), para que la corrida sea reproducible.
2. Corre `npx uniora init` real (genera `uniora.config.mjs`).
3. Corre `npx uniora doctor`/`migrate`/`doctor` reales (`--json`), aplicando
   todas las migraciones publicadas contra Postgres real.
4. Importa `@uniora/core`/`@uniora/postgres` desde `node_modules` (el paquete
   publicado, no el código fuente) y ejercita un flujo real de autorización:
   Owner con bypass, identidad sin membership denegada (fail-closed).

No forma parte de `pnpm -r test` (no es un miembro del workspace) — se corre
manualmente, normalmente tras publicar una versión nueva en npm.

`uniora.config.mjs` y `.env` se generan localmente y están en `.gitignore`
(igual que en cualquier proyecto anfitrión real) — no se trackean.
