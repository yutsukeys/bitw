import { PureCrypto } from "@bitwarden/sdk-internal";

import { ff1 } from "./ff1";

export {
  findCardLock as findLegacyCardLock,
  unlockSecondKey as unlockLegacySecondKey,
  unlockCard as unlockLegacyCard,
  isCardLockField as isLegacyCardLockField,
  withoutCardLockField as withoutLegacyCardLockField,
} from "./legacy";

export const SECOND_PASSWORD_MIN_LENGTH = 6;

export interface CardSecrets {
  number: string;
  code: string | null;
  expMonth: string | null;
  expYear: string | null;
}

export type CardLockKey = { readonly aesKey: CryptoKey; readonly userId: string };

const FIRST_YEAR = 2020;
const MONTHS = 480;
const utf8 = new TextEncoder();

// Derive the check while the raw bytes are available. A weak reference lets it expire
// with the non-exportable AES key and keeps it out of serialized objects.
const checks = new WeakMap<CryptoKey, string>();

export async function deriveCardLockKey(password: string, userId: string): Promise<CardLockKey> {
  if (password.length < SECOND_PASSWORD_MIN_LENGTH) {
    throw new Error("Second password is too short");
  }
  const passwordBytes = utf8.encode(password);
  let material: Uint8Array;
  try {
    material = PureCrypto.derive_kdf_material(
      passwordBytes,
      utf8.encode("bw-flat-card-lock:" + userId),
      { argon2id: { iterations: 3, memory: 64, parallelism: 4 } },
    );
  } finally {
    passwordBytes.fill(0);
  }

  try {
    // WebCrypto needs an unshared buffer and would also accept shorter AES keys.
    const { buffer, byteLength, byteOffset } = material;
    if (!(buffer instanceof ArrayBuffer) || byteLength !== 32) {
      throw new Error("Expected 32 bytes of card lock key material");
    }
    const bytes = new Uint8Array(buffer, byteOffset, byteLength);
    const subtle = globalThis.crypto.subtle;
    const aesKey = await subtle.importKey("raw", bytes, "AES-CBC", false, ["encrypt"]);
    const hmacKey = await subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
    ]);
    const mac = await subtle.sign("HMAC", hmacKey, utf8.encode("bw-flat-card-lock-check"));
    const check = Array.from(new Uint8Array(mac, 0, 8), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    checks.set(aesKey, check);
    return { aesKey, userId };
  } finally {
    material.fill(0);
  }
}

export async function cardLockCheck(key: CardLockKey): Promise<string> {
  const check = checks.get(key.aesKey);
  if (check == null) {
    throw new Error("Expected a locally derived card lock key");
  }
  return check;
}

export function normaliseCardNumber(number: string): string {
  return number.replace(/\D/g, "");
}

export function cardLast4(number: string | null | undefined): string {
  return normaliseCardNumber(number ?? "").slice(-4);
}

export function lockedCardSubtitle(
  brand: string | null | undefined,
  number: string | null | undefined,
): string {
  const last = "*" + cardLast4(number);
  return brand ? `${brand}, ${last}` : last;
}

// The fifth digit from the right is never doubled by Luhn. Its contribution can
// therefore be recovered exactly without changing any of the visible digits.
function withLuhnDigit(number: string): string {
  const index = number.length - 5;
  let sum = 0;
  for (let i = number.length - 1; i >= 0; i--) {
    if (i === index) {
      continue;
    }
    let digit = Number(number[i]);
    if ((number.length - i) % 2 === 0) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return number.slice(0, index) + ((10 - (sum % 10)) % 10) + number.slice(index + 1);
}

export function canHideExpiry(expMonth: string | null, expYear: string | null): boolean {
  return (
    expMonth != null &&
    expYear != null &&
    /^(0?[1-9]|1[0-2])$/.test(expMonth) &&
    /^\d{4}$/.test(expYear) &&
    Number(expYear) >= FIRST_YEAR &&
    Number(expYear) < FIRST_YEAR + MONTHS / 12
  );
}

async function transformCard(
  card: CardSecrets,
  key: CardLockKey,
  direction: "encrypt" | "decrypt",
): Promise<CardSecrets> {
  // Legacy numbers may be grouped. Reject typos before dropping the Luhn digit
  // because we could never recover the original value after saving it.
  const number = normaliseCardNumber(card.number);
  if (
    /[^\d\s-]/.test(card.number) ||
    !/^\d{13,19}$/.test(number) ||
    withLuhnDigit(number) !== number
  ) {
    throw new Error("Expected a valid 13 to 19 digit card number");
  }
  const { code } = card;
  let { expMonth, expYear } = card;
  if (code && !/^\d{3,4}$/.test(code)) {
    throw new Error("Expected a three or four digit security code");
  }

  const prefix = number.slice(0, 6);
  const suffix = number.slice(-4);
  const transform = (field: "number" | "code" | "expiry", digits: string) =>
    ff1(key.aesKey, digits, utf8.encode(field + prefix + suffix), direction);

  const middle = await transform("number", number.slice(6, -5));
  const result = withLuhnDigit(prefix + middle + "0" + suffix);
  if (canHideExpiry(expMonth, expYear)) {
    let month = (Number(expYear) - FIRST_YEAR) * 12 + Number(expMonth) - 1;
    // Walk the same permutation in either direction until it returns to the
    // 480 valid month indices. Starting in that set guarantees a return.
    do {
      month = Number(await transform("expiry", String(month).padStart(3, "0")));
    } while (month >= MONTHS);
    expMonth = String((month % 12) + 1).padStart(2, "0");
    expYear = String(FIRST_YEAR + Math.floor(month / 12));
  }

  return {
    number: result,
    code: code ? await transform("code", code) : code,
    expMonth,
    expYear,
  };
}

export async function lockCardSecrets(real: CardSecrets, key: CardLockKey): Promise<CardSecrets> {
  return transformCard(real, key, "encrypt");
}

/** Only the client knows whether the card is locked and whether the device check matched. */
export async function unlockCardSecrets(
  stored: CardSecrets,
  key: CardLockKey,
): Promise<CardSecrets> {
  return transformCard(stored, key, "decrypt");
}
