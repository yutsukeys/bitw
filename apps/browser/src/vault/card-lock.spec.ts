import { webcrypto } from "node:crypto";

import { mock } from "jest-mock-extended";
import { filter, firstValueFrom, of, Subject } from "rxjs";

import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { deriveCardLockKey, lockCardSecrets } from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
} from "../autofill/spec/locked-card-fixtures";
import { BrowserApi } from "../platform/browser/browser-api";

import { BrowserCardLocks, cardFingerprint, cardValues, withCardValues } from "./card-lock";

describe("BrowserCardLocks", () => {
  const userId = "account-A" as UserId;
  const other = "account-B" as UserId;
  const ciphers = mock<CipherService>();
  const real = { number: "4111111111111111", code: "123", expMonth: "04", expYear: "2030" };
  const stored = { number: "4111119166001111", code: "667", expMonth: "02", expYear: "2056" };
  const card = withCardValues(createLockedCardCipher({ brand: "Visa" }), stored);
  let locks: BrowserCardLocks;
  let items: CipherView[];
  let sync: Subject<CipherView[]>;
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
    items = [card];
    sync = new Subject<CipherView[]>();
    ciphers.cipherListViews$.mockReturnValue(sync);
    ciphers.ciphers$.mockImplementation(() =>
      of(
        Object.fromEntries(
          items.map((item) => [
            item.id,
            Object.assign(new CipherData(), { id: item.id, type: item.type }),
          ]),
        ),
      ),
    );
    ciphers.decryptByIds.mockImplementation(async (_, ids) =>
      items.filter((item) => ids.includes(item.id)),
    );
    ciphers.updateWithServer.mockImplementation(async (draft) => draft);
    await locks.init(storage, mockAccountServiceWith(userId), ciphers, true);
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
    expect(opened?.confirm?.check).toHaveLength(16);
    expect((await locks.read(userId)).check).toBeUndefined();
    await locks.update(userId, { [card.id]: "locked" }, opened?.confirm);
    expect(await locks.open(card, userId, "incorrect", ciphers)).toBeNull();
    expect(
      (await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers))?.confirm,
    ).toBeUndefined();
    expect(cardValues(card.card)).toEqual(stored);
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });
  async function enroll() {
    const opened = await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers);
    await locks.update(userId, { [card.id]: "locked" }, opened!.confirm);
    return (await locks.read(userId)).check!;
  }

  it.each(["number", "code", "expMonth", "expYear"])(
    "invalidates the entire account on a synced %s edit",
    async (field) => {
      const check = await enroll();
      const cleared = firstValueFrom(locks.status$.pipe(filter((s) => !s.check)));
      items[0] = withCardValues(card, { ...stored, [field]: "12" });
      sync.next(items);
      await cleared;
      expect(await locks.read(userId)).toEqual({ cards: { [card.id]: "locked" }, stale: true });
      await expect(
        locks.open(items[0], userId, LOCKED_CARD_PASSWORD, ciphers, check),
      ).rejects.toThrow();
    },
  );

  it("previews either password after a rotation and trusts only a fresh confirmation", async () => {
    await enroll();
    const replacement = "new-password";
    items[0] = withCardValues(
      card,
      await lockCardSecrets(real, await deriveCardLockKey(replacement, userId)),
    );
    const old = await locks.open(items[0], userId, LOCKED_CARD_PASSWORD, ciphers);
    expect(old?.stale).toBe(true);
    expect(old?.confirm).toBeDefined();
    const opened = await locks.open(items[0], userId, replacement, ciphers);
    expect(opened?.values).toEqual(real);
    expect((await locks.read(userId)).check).toBeUndefined();
    await locks.update(userId, { [card.id]: "locked" }, opened!.confirm);
    expect((await locks.read(userId)).fingerprints).toEqual({
      [card.id]: await cardFingerprint(items[0]),
    });
    expect(await locks.open(items[0], userId, LOCKED_CARD_PASSWORD, ciphers)).toBeNull();
    expect((await locks.open(items[0], userId, replacement, ciphers))?.confirm).toBeUndefined();
  });

  it("ignores metadata, plain cards and additions until the next confirmation", async () => {
    const plain = Object.assign(withCardValues(card, stored), { id: "plain" });
    items.push(plain);
    await locks.update(userId, { plain: "plain" });
    const check = await enroll();
    items[0] = Object.assign(withCardValues(card, stored), { name: "edited", notes: "new notes" });
    plain.card.code = "000";
    items.push(Object.assign(withCardValues(card, stored), { id: "added" }));
    const state = await locks.checkedState(userId);
    expect(state.check).toBe(check);
    expect(state.fingerprints).toEqual({ [card.id]: expect.stringMatching(/^[a-f0-9]{64}$/) });
    items[0].card.code = "123";
    const opened = await locks.open(items[0], userId, LOCKED_CARD_PASSWORD, ciphers);
    items[2].card.code = "321";
    await expect(locks.update(userId, {}, opened!.confirm)).rejects.toThrow();
    expect((await locks.read(userId)).check).toBeUndefined();
    const retry = await locks.open(items[0], userId, LOCKED_CARD_PASSWORD, ciphers);
    await locks.update(userId, {}, retry!.confirm);
    expect(Object.keys((await locks.read(userId)).fingerprints!).sort()).toEqual([
      "added",
      card.id,
    ]);
  });

  it("requires reconfirmation for a pre-upgrade check, even after locking another card", async () => {
    await locks.withState(userId, (_, save) => save({ cards: {}, check: "untracked" }));
    const state = await locks.checkedState(userId);
    expect(state.check).toBeUndefined();
    expect(state.stale).toBe(true);
    expect((await locks.afterSave(userId, state, card, true, "another")).check).toBeUndefined();
  });

  it("keeps the check after a local save and removes plain cards from the baseline", async () => {
    const check = await enroll();
    await locks.withState(userId, async (state, save) => {
      items[0] = withCardValues(card, { ...stored, code: "321" });
      await save(await locks.afterSave(userId, state, items[0], true, check));
    });
    expect((await locks.checkedState(userId)).check).toBe(check);
    await locks.update(userId, { [card.id]: "plain" });
    expect((await locks.read(userId)).fingerprints).toEqual({});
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
