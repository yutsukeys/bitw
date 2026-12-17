// These tests run the real SDK (the package's node build), not a mock, so they check the actual crypto.
import { PureCrypto } from "@bitwarden/sdk-internal";

import {
  CardLockEnvelope,
  SECOND_PASSWORD_FIELD_NAME,
  SecondKey,
  SecondPasswordWrap,
  cardLockFieldValue,
  cardLockSubtitle,
  createSecondKey,
  findCardLock,
  isCardLockField,
  lockCard,
  rewrapSecondKey,
  unlockCard,
  unlockSecondKey,
  withWrap,
  withoutCardLockField,
} from "./second-password";

// Made once with this module and checked in, so a change to the stored format fails here.
const FIXED_PASSWORD = "fixed-vector-pw";
const FIXED_VALUES = { number: "4111 1111 1111 1111", code: "123" };
const FIXED_VECTOR =
  '{"v":1,"last6":"111111","kdf":{"argon2id":{"iterations":3,"memory":64,"parallelism":4}},' +
  '"salt":"a40ba74d5b2d6ebfbe3c8782de5486af",' +
  '"key":"2.e4+bFszriVU/G4Nr4RWwcQ==|5Kw50cNcLwPQ+YfSLv9VnorSSQ85cUWkh4/O1GesMA4b6AHeIZ2wyePN88GYXx9OtILQvMEKiGVUOAj6nwK0nQPxe2JUehaXcsO4vt+zVJo=|YINrzB9dW88COuwKxdriVr6IscNr83yj5TCZnNghMDw=",' +
  '"number":"2.PBhZxMxFl3AGRD0V6PQ0rQ==|xaPoHCxUk8Jw6zgljJfv7KbJlvWoRvjU7v3wOP9REYE=|Gj972SmlM0LirzDUujVkAVIIvPuM9Clg25c0jlk5cvQ=",' +
  '"code":"2.X5HLRs9rdOjAfwyhDRYsQw==|aZZSogEpV1bspbBy1QdEgg==|Ppb8B9G2fSNL9oLwV3JV7hDj4pkfVXnSZE4Kldgjz/U="}';

const field = (value: string | null, type: number | null = 0) => ({
  name: SECOND_PASSWORD_FIELD_NAME,
  value,
  type,
});

/** The fixed vector with one top-level property replaced (or removed when `value` is undefined). */
function tampered(key: string, value: unknown): string {
  const obj = JSON.parse(FIXED_VECTOR);
  if (value === undefined) {
    delete obj[key];
  } else {
    obj[key] = value;
  }
  return JSON.stringify(obj);
}

jest.setTimeout(30_000);

describe("second-password envelope", () => {
  describe("fixed vector", () => {
    it("parses, unlocks and decrypts", () => {
      const envelope = findCardLock([{ name: "other", value: "x", type: 0 }, field(FIXED_VECTOR)]);
      expect(envelope).not.toBeNull();
      expect(envelope!.last6).toBe("111111");

      const key = unlockSecondKey(envelope!, FIXED_PASSWORD);
      expect(key).not.toBeNull();
      expect(key!.length).toBe(64);
      expect(unlockCard(envelope!, key!)).toEqual(FIXED_VALUES);
    });

    it("serializes back to the same string", () => {
      expect(cardLockFieldValue(findCardLock([field(FIXED_VECTOR)])!)).toBe(FIXED_VECTOR);
    });

    it("rejects a wrong password", () => {
      const envelope = findCardLock([field(FIXED_VECTOR)])!;
      expect(unlockSecondKey(envelope, "fixed-vector-PW")).toBeNull();
    });
  });

  describe("with a new second key", () => {
    let key: SecondKey;
    let wrap: SecondPasswordWrap;

    beforeAll(() => {
      ({ key, wrap } = createSecondKey("first-password"));
    });

    it("makes a 64-byte key and a wrap that unlocks to it", () => {
      expect(key.length).toBe(64);
      expect(wrap.salt).toMatch(/^[0-9a-f]{32}$/);
      expect(wrap.kdf).toEqual({ argon2id: { iterations: 3, memory: 64, parallelism: 4 } });
      expect(unlockSecondKey(wrap, "first-password")).toEqual(key);
      expect(unlockSecondKey(wrap, "first-passwore")).toBeNull();
    });

    it("round trips a card through the stored field value", () => {
      const envelope = lockCard({ number: "5555-5555-5555-4444", code: "9876" }, key, wrap);
      expect(envelope.last6).toBe("554444");
      expect(envelope.number).not.toContain("5555");

      const parsed = findCardLock([field(cardLockFieldValue(envelope))]);
      expect(parsed).toEqual(envelope);
      expect(unlockCard(parsed!, key)).toEqual({ number: "5555-5555-5555-4444", code: "9876" });
    });

    it("stores no code when the card has none", () => {
      expect(lockCard({ number: "1234", code: null }, key, wrap).code).toBeNull();
      const envelope = lockCard({ number: "1234", code: "" }, key, wrap);
      expect(envelope.code).toBeNull();
      expect(envelope.last6).toBe("1234");
      expect(unlockCard(envelope, key)).toEqual({ number: "1234", code: null });
    });

    it("refuses to decrypt with another key", () => {
      const envelope = lockCard({ number: "4000000000000002", code: "1" }, key, wrap);
      const other = PureCrypto.make_user_key_aes256_cbc_hmac();
      expect(() => unlockCard(envelope, other)).toThrow();
    });

    it("rewraps the same key under a new password and salt", () => {
      const envelope = lockCard({ number: "4000000000000002", code: "321" }, key, wrap);
      const newWrap = rewrapSecondKey(key, "second-password");

      expect(newWrap.salt).not.toBe(wrap.salt);
      expect(unlockSecondKey(newWrap, "first-password")).toBeNull();
      const newKey = unlockSecondKey(newWrap, "second-password");
      expect(newKey).toEqual(key);

      const moved = withWrap(envelope, newWrap);
      expect(moved.number).toBe(envelope.number);
      expect(moved.code).toBe(envelope.code);
      expect(moved.key).toBe(newWrap.key);
      expect(moved.salt).toBe(newWrap.salt);
      expect(unlockCard(moved, newKey!)).toEqual({ number: "4000000000000002", code: "321" });
    });
  });

  it("refuses a second password shorter than 6 characters", () => {
    expect(() => createSecondKey("12345")).toThrow();
    expect(() => rewrapSecondKey(new Uint8Array(64), "abc")).toThrow();
  });

  describe("findCardLock rejects", () => {
    it.each([
      ["no fields", undefined],
      ["an empty list", []],
      ["a null value", [field(null)]],
      ["invalid JSON", [field("{not json")]],
      ["a JSON array", [field("[]")]],
      ["a non-Text field", [field(FIXED_VECTOR, 1)]],
      ["two envelope fields", [field(FIXED_VECTOR), field(FIXED_VECTOR)]],
      ["another version", [field(tampered("v", 2))]],
      ["version as a string", [field(tampered("v", "1"))]],
      ["a missing property", [field(tampered("code", undefined))]],
      ["an extra property", [field(tampered("extra", 1))]],
      ["non-digit last6", [field(tampered("last6", "11a111"))]],
      ["a too long last6", [field(tampered("last6", "1111111"))]],
      ["an uppercase salt", [field(tampered("salt", "A40BA74D5B2D6EBFBE3C8782DE5486AF"))]],
      ["a short salt", [field(tampered("salt", "a40ba74d"))]],
      ["a numeric salt", [field(tampered("salt", 1))]],
      ["a type 0 key", [field(tampered("key", "0.abc=|def="))]],
      ["a key without a MAC", [field(tampered("key", "2.abc=|def="))]],
      ["a numeric number", [field(tampered("number", 4111))]],
      ["a plaintext number", [field(tampered("number", "4111111111111111"))]],
      ["a null number", [field(tampered("number", null))]],
      ["an empty code", [field(tampered("code", ""))]],
      ["an unknown KDF", [field(tampered("kdf", { scrypt: { n: 1 } }))]],
      ["two KDFs", [field(tampered("kdf", { pBKDF2: { iterations: 600000 }, argon2id: {} }))]],
      ["weak PBKDF2", [field(tampered("kdf", { pBKDF2: { iterations: 5000 } }))]],
      [
        "huge Argon2 memory",
        [field(tampered("kdf", { argon2id: { iterations: 3, memory: 1 << 20, parallelism: 4 } }))],
      ],
      [
        "fractional Argon2 iterations",
        [field(tampered("kdf", { argon2id: { iterations: 3.5, memory: 64, parallelism: 4 } }))],
      ],
      [
        "Argon2 parallelism as a string",
        [field(tampered("kdf", { argon2id: { iterations: 3, memory: 64, parallelism: "4" } }))],
      ],
    ])("%s", (_, fields) => {
      expect(findCardLock(fields)).toBeNull();
    });

    it("accepts a PBKDF2 envelope and a missing field type", () => {
      const value = tampered("kdf", { pBKDF2: { iterations: 600000 } });
      expect(findCardLock([field(value, null)])?.kdf).toEqual({ pBKDF2: { iterations: 600000 } });
    });
  });

  it("unlockSecondKey returns null for a malformed wrap", () => {
    const envelope = findCardLock([field(FIXED_VECTOR)])!;
    expect(unlockSecondKey({ ...envelope, salt: "x" }, FIXED_PASSWORD)).toBeNull();
    expect(unlockSecondKey({ ...envelope, key: envelope.number }, FIXED_PASSWORD)).toBeNull();
  });

  it("identifies and removes the envelope field", () => {
    const other = { name: "PIN hint", value: "x", type: 0 };
    const lock = field(FIXED_VECTOR);
    expect(isCardLockField(lock)).toBe(true);
    // Matched by name alone, so a malformed envelope is still never shown or filled.
    expect(isCardLockField(field("garbage", 1))).toBe(true);
    expect(isCardLockField(other)).toBe(false);
    expect(isCardLockField(null)).toBe(false);
    expect(withoutCardLockField([other, lock])).toEqual([other]);
    expect(withoutCardLockField(null)).toEqual([]);
  });

  it("builds the list subtitle", () => {
    const envelope = { last6: "123456" } as CardLockEnvelope;
    expect(cardLockSubtitle("Visa", envelope)).toBe("Visa, *123456");
    expect(cardLockSubtitle(null, envelope)).toBe("*123456");
    expect(cardLockSubtitle("", envelope)).toBe("*123456");
  });
});
