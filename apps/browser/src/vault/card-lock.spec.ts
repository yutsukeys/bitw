import { webcrypto } from "node:crypto";

import { mock } from "jest-mock-extended";

import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
} from "../autofill/spec/locked-card-fixtures";
import { BrowserApi } from "../platform/browser/browser-api";

import { BrowserCardLocks, cardValues, withCardValues } from "./card-lock";

describe("BrowserCardLocks", () => {
  const userId = "account-A" as UserId;
  const other = "account-B" as UserId;
  const ciphers = mock<CipherService>();
  const real = { number: "4111111111111111", code: "123", expMonth: "04", expYear: "2030" };
  const stored = { number: "4111119166001111", code: "667", expMonth: "02", expYear: "2056" };
  const card = withCardValues(createLockedCardCipher({ brand: "Visa" }), stored);
  let locks: BrowserCardLocks;
  beforeEach(async () => {
    jest.clearAllMocks();
    Object.defineProperty(globalThis.crypto, "subtle", {
      value: webcrypto.subtle,
      configurable: true,
    });
    Object.defineProperty(navigator, "locks", {
      value: { request: (_key: string, run: () => Promise<void>) => run() },
      configurable: true,
    });
    jest.spyOn(BrowserApi, "storageChangeListener").mockImplementation(() => {});
    const storage = mock<AbstractStorageService>();
    const db = new Map<string, unknown>();
    storage.get.mockImplementation(async (key) => db.get(key));
    storage.save.mockImplementation(async (key, val) => {
      db.set(key, val);
    });
    storage.remove.mockImplementation(async (key) => {
      db.delete(key);
    });
    locks = new BrowserCardLocks();
    await locks.init(storage, mockAccountServiceWith(userId));
  });
  afterEach(() => {
    CipherViewLikeUtils.localCardLocked = undefined;
  });
  it("defaults to locked, isolates accounts, and clears the check and choices at logout", async () => {
    expect(await locks.locked(userId, card)).toBe(true);
    expect(CipherViewLikeUtils.subtitle(card)).toBe("Visa, *1111 🔒");
    const backup = { time: 1, check: "previous", entries: [{ cipher: new CipherData() }] };
    await locks.withState(userId, (_, save) => save({ cards: {}, check: "check", backup }));
    await locks.update(userId, { [card.id]: "plain" });
    expect((await locks.read(userId)).backup).toEqual(backup);
    expect((await locks.read(other)).backup).toBeUndefined();
    expect(CipherViewLikeUtils.subtitle(card)).toBe("Visa, *1111");
    expect(await locks.locked(userId, card)).toBe(false);
    expect(await locks.locked(other, card)).toBe(true);
    expect(await locks.locked(userId, createLockedCardCipher())).toBe(true);
    await locks.clear(userId);
    expect(await locks.read(userId)).toEqual({ cards: {} });
  });
  it("requires confirmation before trusting the first password", async () => {
    await expect(
      locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers, "missing"),
    ).rejects.toThrow();
    const opened = await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers);
    expect(opened?.values).toEqual(real);
    expect(opened?.confirm).toHaveLength(16);
    expect((await locks.read(userId)).check).toBeUndefined();
    await locks.update(userId, { [card.id]: "locked" }, opened?.confirm);
    expect(await locks.open(card, userId, "incorrect", ciphers)).toBeNull();
    expect(
      (await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers))?.confirm,
    ).toBeUndefined();
    expect(cardValues(card.card)).toEqual(stored);
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });
  it("converts authenticated v1 only, preserving unrelated fields", async () => {
    const legacy = createLockedCardCipher();
    legacy.card.expMonth = "4";
    expect(await locks.open(legacy, userId, "incorrect", ciphers)).toBeNull();
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
    await locks.open(legacy, userId, LOCKED_CARD_PASSWORD, ciphers);
    const [converted] = ciphers.updateWithServer.mock.calls[0];
    expect(converted.fields).toEqual([legacy.fields[0]]);
    expect(cardValues(converted.card)).toEqual(stored);
    expect((await locks.read(userId)).cards[legacy.id]).toBe("locked");
  });
});
