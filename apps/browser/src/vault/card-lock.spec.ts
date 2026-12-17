import { webcrypto } from "node:crypto";

import { mock } from "jest-mock-extended";
import { BehaviorSubject, filter, firstValueFrom, of, Subject } from "rxjs";

import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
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
import { objToStore } from "../platform/services/abstractions/abstract-chrome-storage-api.service";

import {
  CARD_MEMORY_CHANGED,
  BrowserCardLocks,
  cardFingerprint,
  cardValues,
  withCardValues,
} from "./card-lock";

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
  let auth: BehaviorSubject<AuthenticationStatus>;
  let accounts: ReturnType<typeof mockAccountServiceWith>;
  let storage: jest.Mocked<AbstractStorageService>;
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
    storage = mock<AbstractStorageService>();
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
    accounts = mockAccountServiceWith(userId);
    auth = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    await locks.init(storage, accounts, ciphers, mock<AuthService>({ authStatusFor$: () => auth }));
  });
  afterEach(() => {
    locks.forget();
    jest.useRealTimers();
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
    expect(locks.memory.remembered).toBe(false);
    await locks.update(userId, { [card.id]: "locked" }, opened?.confirm);
    expect(locks.memory.remembered).toBe(true);
    locks.forget();
    expect(await locks.open(card, userId, "incorrect", ciphers)).toBeNull();
    expect(locks.memory.remembered).toBe(false);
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

  const reuse = () => locks.open(card, userId, undefined, ciphers);

  it("shares one sliding five-minute timer across new windows, reveals, copies and seals", async () => {
    jest.useFakeTimers();
    const check = await enroll();
    expect(await firstValueFrom(locks.memory.duration$)).toBe(5);
    const popup = new BrowserCardLocks();
    await popup.init(storage, accounts, ciphers, undefined, locks.memory);
    jest.advanceTimersByTime(299999);
    expect((await popup.open(card, userId, undefined, ciphers))?.values).toEqual(real);
    jest.advanceTimersByTime(299999);
    popup.touch();
    jest.advanceTimersByTime(299999);
    expect(await locks.seal(real, userId, check)).toEqual({ values: stored, check });
    jest.advanceTimersByTime(299999);
    expect(locks.memory.remembered).toBe(true);
    jest.advanceTimersByTime(1);
    expect(locks.memory.remembered).toBe(false);
    expect(await reuse()).toBeNull();
  });

  it("keeps popup subscribers out of the persistent background page", async () => {
    const messages = new Subject<unknown>();
    const listener = jest.spyOn(BrowserApi, "messageListener$").mockReturnValue(messages);
    const popup = new BrowserCardLocks();
    await popup.init(storage, accounts, ciphers, undefined, locks.memory);
    const states: boolean[] = [];
    const subscription = popup.remembered$.subscribe((value) => states.push(value));
    try {
      await enroll();
      expect(states).toEqual([false]);
      messages.next({ command: CARD_MEMORY_CHANGED });
      expect(states).toEqual([false, true]);
      locks.forget();
      messages.next({ command: CARD_MEMORY_CHANGED });
      expect(states).toEqual([false, true, false]);
    } finally {
      subscription.unsubscribe();
      listener.mockRestore();
    }
  });

  it("reads the setting through the storage adapter when a serialized change arrives", async () => {
    await enroll();
    const listener = jest.mocked(BrowserApi.storageChangeListener).mock.calls[0][0];
    const changed = firstValueFrom(locks.duration$.pipe(filter((value) => value === 0)));
    await storage.save("cardSecondPasswordDuration", 0);
    listener({ cardSecondPasswordDuration: { newValue: objToStore(0) } }, "local");
    expect(await changed).toBe(0);
    expect(locks.memory.remembered).toBe(false);
  });

  it.each([0, 1, 5, 15, "lock"] as const)(
    "persists duration %s without persisting the key",
    async (duration) => {
      jest.useFakeTimers();
      await locks.setDuration(duration);
      await enroll();
      expect(storage.save).toHaveBeenCalledWith("cardSecondPasswordDuration", duration);
      expect(await locks.read(userId)).toEqual({
        cards: { [card.id]: "locked" },
        check: expect.any(String),
        fingerprints: { [card.id]: await cardFingerprint(card) },
      });
      const fresh = new BrowserCardLocks();
      await fresh.init(storage, accounts, ciphers);
      expect(await firstValueFrom(fresh.memory.duration$)).toBe(duration);
      expect(fresh.memory.remembered).toBe(false);
      if (duration === "lock") {
        jest.advanceTimersByTime(86400000);
        expect((await reuse())?.values).toEqual(real);
        auth.next(AuthenticationStatus.Locked);
      } else if (duration > 0) {
        jest.advanceTimersByTime(duration * 60000 - 1);
        expect(locks.memory.remembered).toBe(true);
        jest.advanceTimersByTime(1);
      }
      expect(await reuse()).toBeNull();
      if (duration === 0) {
        expect(await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers)).toBeTruthy();
        expect(await reuse()).toBeNull();
      }
    },
  );

  it("expires on the first use after suspension even before the timeout can fire", async () => {
    jest.useFakeTimers();
    await enroll();
    jest.setSystemTime(Date.now() + 300001);
    expect(await reuse()).toBeNull();
    expect(locks.memory.remembered).toBe(false);
  });

  it.each(["lock", "logout", "switch", "clear", "forget", "disable"])(
    "drops the key on %s",
    async (action) => {
      await enroll();
      expect(locks.memory.remembered).toBe(true);
      switch (action) {
        case "lock":
          auth.next(AuthenticationStatus.Locked);
          auth.next(AuthenticationStatus.Unlocked);
          break;
        case "logout":
          auth.next(AuthenticationStatus.LoggedOut);
          break;
        case "switch": {
          const active = await firstValueFrom(accounts.activeAccount$);
          accounts.activeAccountSubject.next({ ...active, id: other });
          accounts.activeAccountSubject.next(active);
          break;
        }
        case "clear":
          await locks.clear(userId);
          break;
        case "forget":
          locks.forget();
          break;
        case "disable":
          await locks.setDuration(0);
          break;
      }
      expect(locks.memory.remembered).toBe(false);
      expect(await reuse()).toBeNull();
    },
  );

  it("cannot promote a pending confirmation from a previous unlocked session", async () => {
    const opened = await locks.open(card, userId, LOCKED_CARD_PASSWORD, ciphers);
    auth.next(AuthenticationStatus.Locked);
    auth.next(AuthenticationStatus.Unlocked);
    await locks.update(userId, {}, opened!.confirm);
    expect(await reuse()).toBeNull();
  });

  it.each(["number", "code", "expMonth", "expYear"])(
    "invalidates the entire account on a synced %s edit",
    async (field) => {
      const check = await enroll();
      const cleared = firstValueFrom(locks.status$.pipe(filter((s) => !s.check)));
      items[0] = withCardValues(card, { ...stored, [field]: "12" });
      sync.next(items);
      await cleared;
      expect(locks.memory.remembered).toBe(false);
      expect(await reuse()).toBeNull();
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
    // Several Argon2id derivations (64 MiB each): slow when the whole suite runs in parallel.
  }, 60_000);
});
