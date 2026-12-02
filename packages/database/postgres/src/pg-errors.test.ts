import { describe, expect, it, vi } from "vitest";
import { PlatformError } from "@uniora/core";
import { createPlatformRoleRepository } from "./repositories/platform.js";
import { isForeignKeyViolation, violatedConstraint } from "./pg-errors.js";
import type { Queryable } from "./queryable.js";

// Only the token check is stubbed (a token cannot be issued outside the platform service); the error mapping is the real code.
vi.mock("@uniora/core", async (importOriginal) => ({ ...(await importOriginal<typeof import("@uniora/core")>()), assertPlatformAuthorization: () => undefined }));

const withCode = (code: string, message: string, constraint?: string) => Object.assign(new Error(message), { code, constraint });

describe("foreign key violations", () => {
  it("treats 23503 (foreign_key_violation) and 23001 (restrict_violation) alike", () => {
    expect(isForeignKeyViolation(withCode("23503", "violates foreign key constraint", "c_fkey"))).toBe(true);
    expect(isForeignKeyViolation(withCode("23001", "violates RESTRICT setting of foreign key constraint", "c_fkey"))).toBe(true);
    expect(violatedConstraint(withCode("23001", "x", "c_fkey"))).toBe("c_fkey");
    expect(isForeignKeyViolation(withCode("23505", "duplicate key"))).toBe(false);
    expect(isForeignKeyViolation(new Error("plain"))).toBe(false);
    expect(isForeignKeyViolation("23001")).toBe(false);
  });
});

/**
 * `member_roles.role_id` is `on delete restrict`. Newer servers (PostgreSQL 17+, PGlite) report that as 23001 with the
 * message "violates RESTRICT setting of foreign key constraint", older ones as 23503: both must reach the caller as
 * `platform_role_in_use` instead of the raw driver error (which names tables and constraints and surfaced as a 500).
 */
describe("platform role delete while a member holds the role", () => {
  for (const [code, message] of [
    ["23503", 'update or delete on table "roles" violates foreign key constraint "member_roles_role_id_fkey" on table "member_roles"'],
    ["23001", 'update or delete on table "roles" violates RESTRICT setting of foreign key constraint "member_roles_role_id_fkey" on table "member_roles"'],
  ] as const) {
    it(`maps SQLSTATE ${code} to platform_role_in_use`, async () => {
      const db = {
        query: async () => {
          throw withCode(code, message, "member_roles_role_id_fkey");
        },
      } as unknown as Queryable;
      const roles = createPlatformRoleRepository(db);
      const error = await roles.delete("role-1", { authorization: {} as never }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PlatformError);
      expect(error).toMatchObject({ code: "platform_role_in_use" });
      expect((error as Error).message).not.toMatch(/member_roles|RESTRICT|constraint/);
    });
  }
});
