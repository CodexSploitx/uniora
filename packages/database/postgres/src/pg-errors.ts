const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const RESTRICT_VIOLATION = "23001";

/** Postgres error code 23505 ("unique_violation"). */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: unknown }).code === UNIQUE_VIOLATION;
}

/**
 * A foreign key stopped the statement: `23503` ("foreign_key_violation") or `23001` ("restrict_violation"). The same
 * `on delete restrict` constraint raises `23503` on older servers and `23001` ("violates RESTRICT setting of foreign key
 * constraint") on newer ones (PostgreSQL 17+, PGlite), so callers must not tell them apart.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === FOREIGN_KEY_VIOLATION || code === RESTRICT_VIOLATION;
}

/**
 * The name of the constraint a `23505` (unique) or `23503` (foreign key)
 * violation hit (e.g. `"organizations_slug_key"`, `"features_key_fkey"`),
 * so callers can tell which of several constraints on the same table —
 * possibly of the same kind, e.g. a table with two FKs — was actually
 * violated instead of guessing from context. `undefined` when `error`
 * isn't one of these two violation types, or the driver didn't populate
 * it.
 */
export function violatedConstraint(error: unknown): string | undefined {
  if (!isUniqueViolation(error) && !isForeignKeyViolation(error)) return undefined;
  const constraint = (error as { constraint?: unknown }).constraint;
  return typeof constraint === "string" ? constraint : undefined;
}

/** The message of an exception raised on purpose by a trigger or function (`raise exception`, errcode P0001), or `undefined`. */
export function raisedMessage(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  return (error as { code?: unknown }).code === "P0001" ? error.message : undefined;
}
