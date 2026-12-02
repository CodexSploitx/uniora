import { describe, expect, it } from "vitest";
import { checksumOf } from "../api/key.js";
import { createMemoryIntegrationStorage } from "./memory.js";
import { createOrganizationKeyAuthenticator, expandScopes } from "./authenticate.js";
import { assertOrganizationKeyPrefix, generateOrganizationKey, organizationKeyLength, parseOrganizationKey } from "./key.js";
import { hashApiKeySecret } from "../api/key.js";

describe("the format of an organization key", () => {
  it("round-trips and carries the application's prefix", () => {
    const generated = generateOrganizationKey("acme_live_");
    expect(generated.token).toHaveLength(organizationKeyLength("acme_live_"));
    expect(generated.token.startsWith("acme_live_")).toBe(true);
    const parsed = parseOrganizationKey(generated.token, ["acme_live_"]);
    expect(parsed?.id).toBe(generated.id);
    expect(hashApiKeySecret(parsed!.secret)).toBe(generated.secretHash);
    expect(generated.hint).toBe(parsed!.secret.slice(-4));
  });

  it("refuses a wrong prefix, length, shape or checksum without a database", () => {
    const { token } = generateOrganizationKey("acme_");
    expect(parseOrganizationKey(token, ["other_"])).toBeNull();
    expect(parseOrganizationKey(token + "x", ["acme_"])).toBeNull();
    expect(parseOrganizationKey(token.slice(0, -1), ["acme_"])).toBeNull();
    expect(parseOrganizationKey(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), ["acme_"])).toBeNull();
    expect(parseOrganizationKey(undefined, ["acme_"])).toBeNull();
    expect(parseOrganizationKey(token, [])).toBeNull();
    expect(parseOrganizationKey(token.replace("acme_", "ACME_"), ["ACME_"])).toBeNull();
  });

  it("only accepts a prefix that is yours: lowercase, ends in _, and never UNIORA's", () => {
    for (const good of ["ab_", "acme_", "acme_live_", "a1_test_"]) expect(() => assertOrganizationKeyPrefix(good)).not.toThrow();
    for (const bad of ["", "a_", "Acme_", "acme", "acme-live_", "uniora_", "uniora_sk_", "acme_live_x_", "1acme_", "a".repeat(17) + "_"]) {
      expect(() => assertOrganizationKeyPrefix(bad), bad).toThrow(/prefix/);
    }
  });
});

describe("authenticating a well-formed key with the wrong secret", () => {
  it("answers null, like an unknown id", async () => {
    const storage = createMemoryIntegrationStorage();
    const real = generateOrganizationKey("acme_");
    await storage.organizationKeys.create({
      id: real.id,
      organizationId: "org-1",
      name: "k",
      scopes: ["reports:read"],
      secretHash: real.secretHash,
      hint: real.hint,
      createdBy: { provider: "auth", subject: "owner" },
      maxActive: 5,
      now: new Date(),
    });
    const authenticator = createOrganizationKeyAuthenticator({ storage, prefixes: ["acme_"] });
    expect(await authenticator.authenticate(real.token)).not.toBeNull();
    // Same id, another secret, with a correct checksum: only the digest can tell it apart.
    const secret = "x".repeat(43);
    const body = `acme_${real.id}_${secret}`;
    expect(await authenticator.authenticate(`${body}_${checksumOf(body)}`)).toBeNull();
  });
});

describe("expandScopes", () => {
  it("follows the implications through the whole chain, once, sorted", () => {
    const graph = new Map<string, string[]>([
      ["a:write", ["a:read"]],
      ["a:admin", ["a:write", "b:read"]],
      ["a:read", []],
      ["b:read", []],
    ]);
    expect(expandScopes(graph, ["a:admin"])).toEqual(["a:admin", "a:read", "a:write", "b:read"]);
    expect(expandScopes(graph, ["b:read", "b:read"])).toEqual(["b:read"]);
    expect(expandScopes(graph, ["unknown:x"])).toEqual(["unknown:x"]);
  });
});
