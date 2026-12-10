# @uniora/sqlite

SQLite storage adapter for [UNIORA](https://github.com/CodexSploitx/uniora), over [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3). Same `UnioraStorage` as `@uniora/postgres`, held to the same behavioural test suite. Good for local development, tests and small single-node apps.

```bash
npm install @uniora/core @uniora/sqlite better-sqlite3
```

```ts
import { applyMigrations, createSqliteStorage, openSqliteDatabase } from "@uniora/sqlite";

const db = openSqliteDatabase("app.db"); // private file permissions, foreign keys on and verified
applyMigrations(db);                     // synchronous and idempotent: safe on every start
const storage = createSqliteStorage(db);
```

- Bring **one connection per process**: the adapter serializes operations and runs each multi-statement operation in a `begin immediate` transaction, so another process on the same file waits its turn.
- Apply migration `0038` before deploying guarded feature default changes (`storage.features.setDefault`).
- Deleting an organization (`deleteOrganization`) is supported; migration `0036` rebuilds the audit table once (about 12 s per 2 million entries) to drop its foreign key, keeping every position and hash ([guide](https://github.com/CodexSploitx/uniora/blob/main/guides/organization-deletion.md)).
- The database file holds your authorization data: keep it out of git, the web root and shared backups.
- Per-organization API keys and your own scope/event catalog: `createSqliteIntegrationStorage(db)` (a separate object from the storage, so a custom backend keeps working). See [Integrations](https://github.com/CodexSploitx/uniora/blob/main/guides/integrations.md).

Documentation: [Storage guide](https://github.com/CodexSploitx/uniora/blob/main/guides/storage.md) and the [full index](https://github.com/CodexSploitx/uniora/blob/main/guides/README.md).

License: [Apache-2.0](https://github.com/CodexSploitx/uniora/blob/main/LICENSE).
