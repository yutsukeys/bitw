import {
  deriveCardLockKey,
  findLegacyCardLock,
  isLegacyCardLockField,
  lockCardSecrets,
  unlockCardSecrets,
  unlockLegacyCard,
  unlockLegacySecondKey,
  withoutLegacyCardLockField,
} from "./index";

// Keep an original v1 envelope so the reader can be tested without a v1 writer.
const FIXED_PASSWORD = "fixed-vector-pw";
const FIXED_VALUES = { number: "4111 1111 1111 1111", code: "123" };
const FIXED_VECTOR =
  '{"v":1,"last6":"111111","kdf":{"argon2id":{"iterations":3,"memory":64,"parallelism":4}},' +
  '"salt":"a40ba74d5b2d6ebfbe3c8782de5486af",' +
  '"key":"2.e4+bFszriVU/G4Nr4RWwcQ==|5Kw50cNcLwPQ+YfSLv9VnorSSQ85cUWkh4/O1GesMA4b6AHeIZ2wyePN88GYXx9OtILQvMEKiGVUOAj6nwK0nQPxe2JUehaXcsO4vt+zVJo=|YINrzB9dW88COuwKxdriVr6IscNr83yj5TCZnNghMDw=",' +
  '"number":"2.PBhZxMxFl3AGRD0V6PQ0rQ==|xaPoHCxUk8Jw6zgljJfv7KbJlvWoRvjU7v3wOP9REYE=|Gj972SmlM0LirzDUujVkAVIIvPuM9Clg25c0jlk5cvQ=",' +
  '"code":"2.X5HLRs9rdOjAfwyhDRYsQw==|aZZSogEpV1bspbBy1QdEgg==|Ppb8B9G2fSNL9oLwV3JV7hDj4pkfVXnSZE4Kldgjz/U="}';

const field = (value: string | null, type: number | null = 0) => ({
  name: "flat:second-password",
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
      const envelope = findLegacyCardLock([
        { name: "other", value: "x", type: 0 },
        field(FIXED_VECTOR),
      ]);
      expect(envelope).not.toBeNull();
      expect(envelope!.last6).toBe("111111");

      const key = unlockLegacySecondKey(envelope!, FIXED_PASSWORD);
      expect(key).not.toBeNull();
      expect(key!.length).toBe(64);
      expect(unlockLegacyCard(envelope!, key!)).toEqual(FIXED_VALUES);
    });

    it("rejects a wrong password", () => {
      const envelope = findLegacyCardLock([field(FIXED_VECTOR)])!;
      expect(unlockLegacySecondKey(envelope, "fixed-vector-PW")).toBeNull();
    });

    it("refuses to convert a card with a mismatched second key", () => {
      const envelope = findLegacyCardLock([field(FIXED_VECTOR)])!;
      expect(() => unlockLegacyCard(envelope, new Uint8Array(64))).toThrow();
    });

    it("reads a card saved without a security code", () => {
      const envelope = findLegacyCardLock([field(tampered("code", null))])!;
      const key = unlockLegacySecondKey(envelope, FIXED_PASSWORD)!;
      expect(unlockLegacyCard(envelope, key)).toEqual({ number: FIXED_VALUES.number, code: null });
    });

    it("converts the old field and the card's ordinary expiry into v2 secrets", async () => {
      const fields = [field(FIXED_VECTOR)];
      const envelope = findLegacyCardLock(fields)!;
      const oldKey = unlockLegacySecondKey(envelope, FIXED_PASSWORD)!;
      const values = unlockLegacyCard(envelope, oldKey);
      const expiry = { expMonth: "04", expYear: "2030" };
      const key = await deriveCardLockKey(FIXED_PASSWORD, "account-A");
      const locked = await lockCardSecrets({ ...values, ...expiry }, key);
      expect(withoutLegacyCardLockField(fields)).toEqual([]);
      expect(await unlockCardSecrets(locked, key)).toEqual({
        number: "4111111111111111",
        code: "123",
        ...expiry,
      });
    });
  });

  describe("findLegacyCardLock rejects", () => {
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
      expect(findLegacyCardLock(fields)).toBeNull();
    });

    it("accepts a PBKDF2 envelope and a missing field type", () => {
      const value = tampered("kdf", { pBKDF2: { iterations: 600000 } });
      expect(findLegacyCardLock([field(value, null)])?.kdf).toEqual({
        pBKDF2: { iterations: 600000 },
      });
    });
  });

  it("unlockLegacySecondKey returns null for a malformed wrap", () => {
    const envelope = findLegacyCardLock([field(FIXED_VECTOR)])!;
    expect(unlockLegacySecondKey({ ...envelope, salt: "x" }, FIXED_PASSWORD)).toBeNull();
    expect(unlockLegacySecondKey({ ...envelope, key: envelope.number }, FIXED_PASSWORD)).toBeNull();
  });

  it("identifies and removes the envelope field", () => {
    const other = { name: "PIN hint", value: "x", type: 0 };
    const lock = field(FIXED_VECTOR);
    expect(isLegacyCardLockField(lock)).toBe(true);
    // Matched by name alone, so a malformed envelope is still never shown or filled.
    expect(isLegacyCardLockField(field("garbage", 1))).toBe(true);
    expect(isLegacyCardLockField(other)).toBe(false);
    expect(isLegacyCardLockField(null)).toBe(false);
    expect(withoutLegacyCardLockField([other, lock])).toEqual([other]);
    expect(withoutLegacyCardLockField(null)).toEqual([]);
  });
});
