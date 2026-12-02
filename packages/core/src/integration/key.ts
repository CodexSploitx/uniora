import { timingSafeEqual } from "node:crypto";
import {
  API_KEY_CHECKSUM_LENGTH,
  API_KEY_ID_LENGTH,
  API_KEY_SECRET_LENGTH,
  checksumOf,
  hashApiKeySecret,
  randomBase62,
} from "../api/key.js";
import { IntegrationError } from "./errors.js";

/**
 * The format of an API key of an ORGANIZATION:
 *
 *   <prefix><keyId>_<secret>_<checksum>      for example   acme_live_4Jk9XqT2mZr0AaBb_<43 characters>_Qw3RtY
 *
 * It is the format of UNIORA's own keys (`uniora_sk_…`: a public id, 256 bits of secret that are never stored, a CRC32 checksum that
 * lets a typo be refused without the database) with ONE difference: the prefix is the application's. It names your product, so the
 * secret scanners of GitHub and of your own pipelines recognize YOUR keys when they leak, and it can never be UNIORA's, so a key of
 * an organization is not a key of the UNIORA API and the other way round.
 */
export const ORGANIZATION_KEY_PREFIX_PATTERN = /^[a-z][a-z0-9]{1,15}(?:_[a-z0-9]{1,15})?_$/;

export function assertOrganizationKeyPrefix(prefix: unknown): asserts prefix is string {
  if (typeof prefix !== "string" || !ORGANIZATION_KEY_PREFIX_PATTERN.test(prefix) || /^uniora/.test(prefix)) {
    throw new IntegrationError(
      'The key prefix is lowercase letters and digits, optionally two words, ending in "_" (for example "acme_" or "acme_live_"), and cannot start with "uniora".',
      "integration_invalid",
    );
  }
}

const bodyLength = API_KEY_ID_LENGTH + 1 + API_KEY_SECRET_LENGTH;

export function organizationKeyLength(prefix: string): number {
  return prefix.length + bodyLength + 1 + API_KEY_CHECKSUM_LENGTH;
}

const TAIL = new RegExp(`^([0-9A-Za-z]{${API_KEY_ID_LENGTH}})_([0-9A-Za-z]{${API_KEY_SECRET_LENGTH}})_([0-9A-Za-z]{${API_KEY_CHECKSUM_LENGTH}})$`);

export interface GeneratedOrganizationKey {
  /** The public id of the key: how the server finds it, safe to log. */
  readonly id: string;
  /** The whole key, to show ONCE. */
  readonly token: string;
  /** SHA-256 of the secret: the only thing that is stored. */
  readonly secretHash: string;
  /** The last four characters of the secret, to tell keys apart in a list. */
  readonly hint: string;
}

export function generateOrganizationKey(prefix: string): GeneratedOrganizationKey {
  assertOrganizationKeyPrefix(prefix);
  const id = randomBase62(API_KEY_ID_LENGTH);
  const secret = randomBase62(API_KEY_SECRET_LENGTH);
  const body = `${prefix}${id}_${secret}`;
  return { id, token: `${body}_${checksumOf(body)}`, secretHash: hashApiKeySecret(secret), hint: secret.slice(-4) };
}

export interface ParsedOrganizationKey {
  readonly id: string;
  readonly secret: string;
  /** Which of the configured prefixes the key carried. */
  readonly prefix: string;
}

/**
 * The id and secret of a well-formed key of one of `prefixes`, or `null`: wrong length, prefix, shape or checksum. It never touches
 * storage, so a malformed value costs nothing, and anything of another length is refused before the pattern runs.
 */
export function parseOrganizationKey(token: unknown, prefixes: readonly string[]): ParsedOrganizationKey | null {
  if (typeof token !== "string") return null;
  for (const prefix of prefixes) {
    if (token.length !== organizationKeyLength(prefix) || !token.startsWith(prefix)) continue;
    const match = TAIL.exec(token.slice(prefix.length));
    if (!match) continue;
    const [, id, secret, checksum] = match as unknown as [string, string, string, string];
    const expected = Buffer.from(checksumOf(`${prefix}${id}_${secret}`));
    const given = Buffer.from(checksum);
    if (expected.length === given.length && timingSafeEqual(expected, given)) return { id, secret, prefix };
  }
  return null;
}

export const randomOrganizationKeyId = (): string => randomBase62(API_KEY_ID_LENGTH);
