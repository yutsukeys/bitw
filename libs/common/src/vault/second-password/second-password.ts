/**
 * Second-password card lock: a card's number and security code are encrypted once more with a key
 * that only a second password unlocks, and the result is stored in one Text custom field. The normal
 * cipher encryption then adds the outer layer, so the server holds these two values encrypted twice.
 *
 * This file is bundled on its own by the flat-web PWA, so its only runtime import is PureCrypto and all
 * cryptography is PureCrypto calls.
 */
import { PureCrypto } from "@bitwarden/sdk-internal";
import type { Kdf } from "@bitwarden/sdk-internal";

export const SECOND_PASSWORD_FIELD_NAME = "flat:second-password";
export const SECOND_PASSWORD_MIN_LENGTH = 6;

/** The account's second key: opaque, 64 bytes. */
export type SecondKey = Uint8Array;

/** The second key wrapped with the second password. Every locked card of an account carries the same one. */
export interface SecondPasswordWrap {
  kdf: Kdf;
  salt: string;
  key: string;
}

export interface CardLockEnvelope extends SecondPasswordWrap {
  v: 1;
  last6: string;
  number: string;
  code: string | null;
}

export interface LockedCardValues {
  number: string;
  code: string | null;
}

type FieldLike = { name?: string | null; value?: string | null; type?: number | null };

// Matches FieldType.Text; the SDK list view only fills in values of Text fields.
const TEXT_FIELD_TYPE = 0;
const SECOND_KEY_LENGTH = 64;
const SALT_BYTES = 16;
const DEFAULT_KDF: Kdf = { argon2id: { iterations: 3, memory: 64, parallelism: 4 } };

// Bitwarden's own account KDF limits (libs/legacy-crypto kdf-config.ts). The upper bounds also stop an
// envelope from asking for a derivation so large it hangs or exhausts memory.
const PBKDF2_ITERATIONS = { min: 600_000, max: 2_000_000 };
const ARGON2_ITERATIONS = { min: 2, max: 10 };
const ARGON2_MEMORY = { min: 16, max: 1024 };
const ARGON2_PARALLELISM = { min: 1, max: 16 };

const SALT_PATTERN = /^[0-9a-f]{32}$/;
const LAST6_PATTERN = /^[0-9]{0,6}$/;
// Type 2 (AES-256-CBC + HMAC-SHA256) EncString: "2.iv|data|mac", each part base64.
const ENC_STRING_PATTERN = /^2\.[A-Za-z0-9+/]+={0,2}\|[A-Za-z0-9+/]+={0,2}\|[A-Za-z0-9+/]+={0,2}$/;
const ENVELOPE_KEYS = ["v", "last6", "kdf", "salt", "key", "number", "code"];

export function isCardLockField(field: FieldLike | null | undefined): boolean {
  return field?.name === SECOND_PASSWORD_FIELD_NAME;
}

export function withoutCardLockField<T extends FieldLike>(
  fields: readonly T[] | null | undefined,
): T[] {
  return (fields ?? []).filter((field) => !isCardLockField(field));
}

/** The card's envelope, or null when the card is not locked or its envelope is malformed. */
export function findCardLock(
  fields: readonly FieldLike[] | null | undefined,
): CardLockEnvelope | null {
  const matches = (fields ?? []).filter(isCardLockField);
  // More than one envelope is ambiguous, so neither is trusted.
  if (matches.length !== 1) {
    return null;
  }
  const field = matches[0];
  if (field.type != null && field.type !== TEXT_FIELD_TYPE) {
    return null;
  }
  return parseEnvelope(field.value);
}

/** The field value for an envelope, with a fixed key order. */
export function cardLockFieldValue(envelope: CardLockEnvelope): string {
  return JSON.stringify({
    v: envelope.v,
    last6: envelope.last6,
    kdf: copyKdf(envelope.kdf),
    salt: envelope.salt,
    key: envelope.key,
    number: envelope.number,
    code: envelope.code,
  });
}

/** Makes the account's second key and wraps it with a new second password. */
export function createSecondKey(password: string): { key: SecondKey; wrap: SecondPasswordWrap } {
  const key = PureCrypto.make_user_key_aes256_cbc_hmac();
  return { key, wrap: wrapSecondKey(key, password) };
}

/** The second key, or null when the password is wrong (or the wrap cannot be used). */
export function unlockSecondKey(wrap: SecondPasswordWrap, password: string): SecondKey | null {
  if (!isWrap(wrap)) {
    return null;
  }
  try {
    const key = PureCrypto.decrypt_user_key_with_master_password(
      wrap.key,
      password,
      wrap.salt,
      copyKdf(wrap.kdf),
    );
    return key.length === SECOND_KEY_LENGTH ? key : null;
  } catch {
    // The SDK throws on a wrong password; the caller only needs to know the key did not unlock.
    return null;
  }
}

/** Wraps the same key with a new second password and a new salt; card ciphertexts stay valid. */
export function rewrapSecondKey(key: SecondKey, newPassword: string): SecondPasswordWrap {
  return wrapSecondKey(key, newPassword);
}

export function lockCard(
  values: LockedCardValues,
  key: SecondKey,
  wrap: SecondPasswordWrap,
): CardLockEnvelope {
  const code = values.code == null || values.code === "" ? null : values.code;
  return {
    v: 1,
    last6: values.number.replace(/[^0-9]/g, "").slice(-6),
    ...copyWrap(wrap),
    number: PureCrypto.symmetric_encrypt_string(values.number, key),
    code: code == null ? null : PureCrypto.symmetric_encrypt_string(code, key),
  };
}

/** Decrypts number and code. Throws when the key does not match the envelope. */
export function unlockCard(envelope: CardLockEnvelope, key: SecondKey): LockedCardValues {
  return {
    number: PureCrypto.symmetric_decrypt_string(envelope.number, key),
    code: envelope.code == null ? null : PureCrypto.symmetric_decrypt_string(envelope.code, key),
  };
}

/** The envelope with another wrap of the same key, used when the second password changes. */
export function withWrap(envelope: CardLockEnvelope, wrap: SecondPasswordWrap): CardLockEnvelope {
  return { ...envelope, ...copyWrap(wrap) };
}

/** "Visa, *123456", or "*123456" without a brand: the list subtitle of a locked card. */
export function cardLockSubtitle(
  brand: string | null | undefined,
  envelope: CardLockEnvelope,
): string {
  const last = `*${envelope.last6}`;
  return brand ? `${brand}, ${last}` : last;
}

function wrapSecondKey(key: SecondKey, password: string): SecondPasswordWrap {
  if (password.length < SECOND_PASSWORD_MIN_LENGTH) {
    throw new Error(`Second password must be at least ${SECOND_PASSWORD_MIN_LENGTH} characters`);
  }
  const salt = randomSalt();
  const kdf = copyKdf(DEFAULT_KDF);
  return {
    kdf,
    salt,
    key: PureCrypto.encrypt_user_key_with_master_password(key, password, salt, kdf),
  };
}

// The wrap functions lower-case the salt string internally; lowercase hex keeps that a no-op.
function randomSalt(): string {
  let salt = "";
  for (let i = 0; i < SALT_BYTES; i++) {
    salt += PureCrypto.random_number(0, 255).toString(16).padStart(2, "0");
  }
  return salt;
}

function copyWrap(wrap: SecondPasswordWrap): SecondPasswordWrap {
  return { kdf: copyKdf(wrap.kdf), salt: wrap.salt, key: wrap.key };
}

function copyKdf(kdf: Kdf): Kdf {
  if ("pBKDF2" in kdf) {
    return { pBKDF2: { iterations: kdf.pBKDF2.iterations } };
  }
  const { iterations, memory, parallelism } = kdf.argon2id;
  return { argon2id: { iterations, memory, parallelism } };
}

function parseEnvelope(value: string | null | undefined): CardLockEnvelope | null {
  if (typeof value !== "string") {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || !hasExactKeys(parsed, ENVELOPE_KEYS)) {
    return null;
  }
  const { v, last6, number, code } = parsed;
  if (
    v !== 1 ||
    typeof last6 !== "string" ||
    !LAST6_PATTERN.test(last6) ||
    !isEncString(number) ||
    !(code === null || isEncString(code))
  ) {
    return null;
  }
  const wrap = { kdf: parsed.kdf, salt: parsed.salt, key: parsed.key };
  if (!isWrap(wrap)) {
    return null;
  }
  return { v: 1, last6, ...copyWrap(wrap), number, code: code === null ? null : (code as string) };
}

function isWrap(wrap: { kdf: unknown; salt: unknown; key: unknown }): wrap is SecondPasswordWrap {
  return (
    isKdf(wrap.kdf) &&
    typeof wrap.salt === "string" &&
    SALT_PATTERN.test(wrap.salt) &&
    isEncString(wrap.key)
  );
}

function isKdf(kdf: unknown): kdf is Kdf {
  if (!isPlainObject(kdf)) {
    return false;
  }
  if (hasExactKeys(kdf, ["pBKDF2"])) {
    const p = kdf.pBKDF2;
    return (
      isPlainObject(p) &&
      hasExactKeys(p, ["iterations"]) &&
      inRange(p.iterations, PBKDF2_ITERATIONS)
    );
  }
  if (hasExactKeys(kdf, ["argon2id"])) {
    const a = kdf.argon2id;
    return (
      isPlainObject(a) &&
      hasExactKeys(a, ["iterations", "memory", "parallelism"]) &&
      inRange(a.iterations, ARGON2_ITERATIONS) &&
      inRange(a.memory, ARGON2_MEMORY) &&
      inRange(a.parallelism, ARGON2_PARALLELISM)
    );
  }
  return false;
}

function isEncString(value: unknown): value is string {
  return typeof value === "string" && ENC_STRING_PATTERN.test(value);
}

function inRange(value: unknown, range: { min: number; max: number }): boolean {
  return Number.isInteger(value) && Number(value) >= range.min && Number(value) <= range.max;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}
