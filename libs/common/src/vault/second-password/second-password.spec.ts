import {
  canHideExpiry,
  cardLast4,
  cardLockCheck,
  CardLockKey,
  CardSecrets,
  deriveCardLockKey,
  lockCardSecrets,
  lockedCardSubtitle,
  normaliseCardNumber,
  SECOND_PASSWORD_MIN_LENGTH,
  unlockCardSecrets,
} from "./index";

const real: CardSecrets = {
  number: "4111111111111111",
  code: "123",
  expMonth: "04",
  expYear: "2030",
};

// Pin the wire format independently of the round trips, including the UTF-8
// tweak labels, Luhn position and zero-based expiry index.
const stored: CardSecrets = {
  number: "4111119166001111",
  code: "667",
  expMonth: "02",
  expYear: "2056",
};

function passesLuhn(number: string): boolean {
  const sum = [...number].reverse().reduce((total, digit, i) => {
    const value = Number(digit);
    return total + (i % 2 === 0 ? value : [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][value]);
  }, 0);
  return sum % 10 === 0;
}

jest.setTimeout(30_000);

describe("card lock", () => {
  let key: CardLockKey;

  beforeAll(async () => {
    key = await deriveCardLockKey("fixed-vector-pw", "account-A");
  });

  it("uses a non-exportable AES-256 key and a reproducible device check", async () => {
    expect(key.userId).toBe("account-A");
    expect(key.aesKey.extractable).toBe(false);
    expect(key.aesKey.algorithm).toMatchObject({ name: "AES-CBC", length: 256 });
    expect(await cardLockCheck(key)).toBe("2d66e2917b7db281");
    const same = await deriveCardLockKey("fixed-vector-pw", "account-A");
    expect(await cardLockCheck(same)).toBe(await cardLockCheck(key));
    const other = await deriveCardLockKey("fixed-vector-pw", "account-B");
    expect(await cardLockCheck(other)).not.toBe(await cardLockCheck(key));
  });

  it("rejects passwords shorter than six characters", async () => {
    expect(SECOND_PASSWORD_MIN_LENGTH).toBe(6);
    await expect(deriveCardLockKey("12345", "account-A")).rejects.toThrow();
  });

  it("matches the fixed card vector in both directions and recovers the omitted digit", async () => {
    expect(await lockCardSecrets(real, key)).toStrictEqual(stored);
    expect(stored.number.slice(-5, -4)).toBe("0");
    const unlocked = await unlockCardSecrets(stored, key);
    expect(unlocked.number.slice(-5, -4)).toBe("1");
    expect(unlocked).toStrictEqual(real);
  });

  it.each([
    "4111110121234",
    "41111101261234",
    "411111012341234",
    "4111110123451234",
    "41111101234591234",
    "411111012345671234",
    "4111110123456781234",
    "378282246310005",
    "340000000000009",
  ])(
    "stores only ordinary card fields and preserves visible digits and Luhn for %s",
    async (number) => {
      const card = { ...real, number };
      const locked = await lockCardSecrets(card, key);
      expect(Reflect.ownKeys(locked).sort()).toEqual(["code", "expMonth", "expYear", "number"]);
      expect(locked.number).toHaveLength(number.length);
      expect(locked.number).toMatch(/^[0-9]+$/);
      expect(locked.number.slice(0, 6)).toBe(number.slice(0, 6));
      expect(locked.number.slice(-4)).toBe(number.slice(-4));
      expect(cardLast4(locked.number)).toBe(number.slice(-4));
      expect(passesLuhn(locked.number)).toBe(true);
      expect(await unlockCardSecrets(locked, key)).toEqual(card);
    },
  );

  it("normalises to digits only, including leading zeros", () => {
    expect(normaliseCardNumber(" 4111\u00a01111-1111\t1111 ")).toBe(real.number);
    expect(normaliseCardNumber("00x1\u200b2.3")).toBe("00123");
    expect(normaliseCardNumber("")).toBe("");
    expect(normaliseCardNumber(stored.number)).toBe(stored.number);
  });

  it("stores a formatted input as the same plain digits as an ordinary save", async () => {
    const number = "4111-1111 1111\u00a01111";
    expect(await lockCardSecrets({ ...real, number }, key)).toStrictEqual(stored);
  });

  it("formats a subtitle even if a separator falls inside the last four digits", () => {
    const number = "4111 1101 2123 4";
    expect(lockedCardSubtitle("Visa", number)).toBe("Visa, *1234");
    expect(lockedCardSubtitle(null, number)).toBe("*1234");
    expect(lockedCardSubtitle("", number)).toBe("*1234");
    expect(cardLast4(null)).toBe("");
    expect(cardLast4(undefined)).toBe("");
    expect(cardLast4("123")).toBe("123");
  });

  it.each(["007", "0123"])("keeps the width and leading zeros of CVV %s", async (code) => {
    const card = { ...real, code };
    const locked = await lockCardSecrets(card, key);
    expect(locked.code).toMatch(/^\d+$/);
    expect(locked.code).toHaveLength(code.length);
    expect(locked.code).not.toBe(code);
    expect(await unlockCardSecrets(locked, key)).toEqual(card);
  });

  it.each([null, ""])("preserves an absent CVV (%p)", async (code) => {
    const card = { ...real, code };
    const locked = await lockCardSecrets(card, key);
    expect(locked.code).toBe(code);
    expect(await unlockCardSecrets(locked, key)).toEqual(card);
  });

  it.each([
    ["01", "2020"],
    ["12", "2059"],
  ])("hides the inclusive expiry edge %s/%s", async (expMonth, expYear) => {
    expect(canHideExpiry(expMonth, expYear)).toBe(true);
    const card = { ...real, expMonth, expYear };
    const locked = await lockCardSecrets(card, key);
    expect(canHideExpiry(locked.expMonth, locked.expYear)).toBe(true);
    expect(locked.expMonth).toHaveLength(2);
    expect(locked).not.toMatchObject({ expMonth, expYear });
    expect(await unlockCardSecrets(locked, key)).toEqual(card);
  });

  it("accepts an unpadded month and returns a two-digit month", async () => {
    expect(await lockCardSecrets({ ...real, expMonth: "4" }, key)).toEqual(stored);
  });

  it.each([
    ["12", "2019"],
    ["01", "2060"],
    ["00", "2030"],
    ["13", "2030"],
    ["04", "30"],
    ["4x", "2030"],
    ["", ""],
    [null, "2030"],
    ["01", null],
    [null, null],
  ])("leaves an unavailable expiry %p/%p unchanged", async (expMonth, expYear) => {
    expect(canHideExpiry(expMonth, expYear)).toBe(false);
    const card = { ...real, expMonth, expYear };
    const locked = await lockCardSecrets(card, key);
    expect(locked).toMatchObject({ expMonth, expYear });
    expect(await unlockCardSecrets(locked, key)).toEqual(card);
  });

  it.each([
    ["4111121111101111", "72678", "007", "11", "2046"],
    ["4111111111101112", "13935", "832", "08", "2030"],
  ])(
    "separates identical inputs by the visible digits of %s",
    async (number, middle, code, expMonth, expYear) => {
      // Only the prefix or suffix and the Luhn digit change. For the first card
      // the expiry walks from 123 to 950 to 322, exercising both directions.
      const card = { ...real, number };
      const locked = await lockCardSecrets(card, key);
      expect(locked.number.slice(6, -5)).toBe(middle);
      expect(locked).toMatchObject({ code, expMonth, expYear });
      expect(await unlockCardSecrets(locked, key)).toEqual(card);
    },
  );

  it("returns plausible fields with a wrong key but a different device check", async () => {
    const wrong = await deriveCardLockKey("another-password", key.userId);
    expect(await cardLockCheck(wrong)).not.toBe(await cardLockCheck(key));
    const other = await unlockCardSecrets(stored, wrong);
    expect(other.number).toMatch(/^411111\d{6}1111$/);
    expect(other.number).not.toBe(real.number);
    expect(passesLuhn(other.number)).toBe(true);
    expect(other.code).toMatch(/^\d{3}$/);
    expect(other.code).not.toBe(real.code);
    expect(canHideExpiry(other.expMonth, other.expYear)).toBe(true);
    expect(other).not.toMatchObject({ expMonth: real.expMonth, expYear: real.expYear });
    expect(await lockCardSecrets(other, wrong)).toEqual(stored);
  });

  it.each(["4111111111111112", "411111111111", "41111111111111111111", "4111x11111111111"])(
    "refuses a number that cannot be recovered (%s)",
    async (number) => {
      await expect(lockCardSecrets({ ...real, number }, key)).rejects.toThrow();
    },
  );

  it("rejects a malformed code", async () => {
    await expect(lockCardSecrets({ ...real, code: "12x" }, key)).rejects.toThrow();
  });

  it("can treat an ordinary card as locked when the client requests it", async () => {
    const unlocked = await unlockCardSecrets(real, key);
    expect(await lockCardSecrets(unlocked, key)).toStrictEqual(real);
  });
});
