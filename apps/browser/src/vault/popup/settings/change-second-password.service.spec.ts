import { webcrypto } from "node:crypto";

import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  cardLockCheck,
  deriveCardLockKey,
  unlockCardSecrets,
} from "@bitwarden/common/vault/second-password";

import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
  LOCKED_CARD_VALUES,
} from "../../../autofill/spec/locked-card-fixtures";
import { BrowserApi } from "../../../platform/browser/browser-api";
import { cardFingerprint, cardLocks, cardValues, DeviceState } from "../../card-lock";

import { ChangeSecondPasswordService } from "./change-second-password.service";

jest.mock("@bitwarden/common/platform/abstractions/sdk/sdk-load.service", () => ({
  SdkLoadService: class {
    static readonly Ready = Promise.resolve();
  },
}));

describe("ChangeSecondPasswordService", () => {
  const userId = "account" as UserId;
  const next = "replacement";
  const editable = (id: string) => Object.assign(createLockedCardCipher({ id }), { edit: true });
  let service: ChangeSecondPasswordService;
  let ciphers: jest.Mocked<CipherService>;
  let cards: CipherView[];
  let state: DeviceState;
  const storage = mock<AbstractStorageService>();

  beforeEach(async () => {
    jest.clearAllMocks();
    Object.defineProperty(globalThis.crypto, "subtle", {
      value: webcrypto.subtle,
      configurable: true,
    });
    ciphers = mock<CipherService>();
    cards = [editable("first"), editable("second")];
    ciphers.cipherListViews$.mockReturnValue(of(cards));
    const current = new Map(cards.map((card) => [card.id, card]));
    ciphers.ciphers$.mockReturnValue(
      of(
        Object.fromEntries(
          cards.map((card) => [
            card.id,
            Object.assign(new CipherData(), { id: card.id, type: card.type }),
          ]),
        ),
      ),
    );
    ciphers.decryptByIds.mockImplementation(async (_, ids) => ids.map((id) => current.get(id)!));
    ciphers.updateWithServer.mockImplementation(async (item) => {
      current.set(item.id, item);
      return item;
    });
    ciphers.get.mockImplementation(async (id) => Object.assign(new Cipher(), { id }));
    ciphers.decrypt.mockImplementation(async (stored) => cards.find((c) => c.id === stored.id)!);
    TestBed.configureTestingModule({
      providers: [
        ChangeSecondPasswordService,
        { provide: AccountService, useValue: mockAccountServiceWith(userId) },
        { provide: CipherService, useValue: ciphers },
      ],
    });
    service = TestBed.inject(ChangeSecondPasswordService);
    Object.defineProperty(navigator, "locks", {
      value: { request: (_key: string, run: () => Promise<unknown>) => run() },
      configurable: true,
    });
    jest.spyOn(BrowserApi, "storageChangeListener").mockImplementation(() => {});
    state = {
      cards: {},
      fingerprints: {
        first: await cardFingerprint(cards[0]),
        second: await cardFingerprint(cards[1]),
      },
      check: await cardLockCheck(await deriveCardLockKey(LOCKED_CARD_PASSWORD, userId)),
    };
    storage.get.mockImplementation(async () => state);
    storage.save.mockImplementation(async (_, nextState) => {
      state = JSON.parse(JSON.stringify(nextState));
    });
    await cardLocks.init(storage, TestBed.inject(AccountService), ciphers);
  });

  it("converts only ticked cards, preserving ordinary fields and untouched originals", async () => {
    expect(await service.change(userId, LOCKED_CARD_PASSWORD, next, ["second"])).toEqual({
      changed: 1,
      rejected: 0,
      failed: 0,
    });
    expect(ciphers.updateWithServer).toHaveBeenCalledTimes(1);
    const [saved] = ciphers.updateWithServer.mock.calls[0];
    expect(saved.id).toBe("second");
    expect(saved.fields).toEqual([cards[1].fields[0]]);
    expect(cards[1].fields).toHaveLength(2);
    const key = await deriveCardLockKey(next, userId);
    expect(await unlockCardSecrets(cardValues(saved.card), key)).toEqual({
      ...LOCKED_CARD_VALUES,
      number: "4111111111111111",
      expMonth: "01",
    });
    expect(state.cards).toEqual({ second: "locked" });
    expect(state.check).toEqual(await cardLockCheck(key));
    expect(state.backup?.entries.map((entry) => entry.cipher.id)).toEqual(["second"]);
  });

  it("rejects even a correct current password without a device check", async () => {
    state.check = undefined;
    expect(await service.change(userId, LOCKED_CARD_PASSWORD, next, ["first"])).toEqual({
      changed: 0,
      rejected: 1,
      failed: 0,
    });
    expect(storage.save).not.toHaveBeenCalled();
    expect(ciphers.get).not.toHaveBeenCalled();
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });

  it("blocks a change when a sync has changed protected values before the watcher runs", async () => {
    cards[0].card.expMonth = "03";
    expect(await service.change(userId, LOCKED_CARD_PASSWORD, next, ["second"])).toMatchObject({
      changed: 0,
      rejected: 1,
    });
    expect(state.stale).toBe(true);
    expect(state.check).toBeUndefined();
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });

  it("rejects wrong old passwords before writing", async () => {
    expect(await service.change(userId, "wrong-old", next, ["first", "second"])).toEqual({
      changed: 0,
      rejected: 2,
      failed: 0,
    });
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
    expect(storage.save).not.toHaveBeenCalled();
    expect(ciphers.get).not.toHaveBeenCalled();
  });

  it("does not touch the vault if the local backup fails", async () => {
    storage.save.mockRejectedValueOnce(new Error("quota"));
    await expect(service.change(userId, LOCKED_CARD_PASSWORD, next, ["first"])).rejects.toThrow(
      "quota",
    );
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });

  it("backs up all encrypted originals first, retries only missing restores and reinstates the old check", async () => {
    // SDK personal items use null, which toCipherData omits when saving the backup.
    ciphers.get.mockImplementation(async (id) =>
      Object.assign(new Cipher(), { id, organizationId: null }),
    );
    cardLocks.memory.session(userId);
    const remember = async (value: string) => {
      (await cardLocks.memory.prepare(value, userId)).remember();
      expect(cardLocks.memory.remembered).toBe(true);
    };
    await remember(LOCKED_CARD_PASSWORD);
    const oldCheck = state.check;
    state.cards.second = "locked";
    const ids = ["first", "second"];
    await service.change(userId, LOCKED_CARD_PASSWORD, next, ids);
    expect(cardLocks.memory.remembered).toBe(false);
    await remember(next);
    expect(storage.save.mock.invocationCallOrder[0]).toBeLessThan(
      ciphers.updateWithServer.mock.invocationCallOrder[0],
    );
    expect(state.backup?.entries.map((entry) => entry.cipher.id)).toEqual(ids);
    const time = state.backup!.time;
    expect(time).toBeGreaterThan(0);
    await expect(service.undo(userId, time - 1, next, LOCKED_CARD_PASSWORD)).rejects.toThrow();
    await expect(
      service.undo(userId, time, "incorrect", LOCKED_CARD_PASSWORD),
    ).resolves.toBeUndefined();
    await expect(service.undo(userId, time, next, "incorrect")).resolves.toBeUndefined();
    expect(ciphers.updateWithServer).toHaveBeenCalledTimes(2);
    const [first, second] = ciphers.updateWithServer.mock.calls.map(([item]) => item);
    first.notes = "later edit";
    ciphers.decrypt
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(cards[0])
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(cards[1]);
    ciphers.updateWithServer
      .mockImplementationOnce(async (item) => {
        ciphers.decryptByIds.mockResolvedValue([cards[0], second]);
        return item;
      })
      .mockRejectedValueOnce(new Error("offline"));
    expect(await service.undo(userId, time, next, LOCKED_CARD_PASSWORD)).toEqual({
      restored: 1,
      failed: 1,
    });
    expect(cardLocks.memory.remembered).toBe(false);
    const restored = ciphers.updateWithServer.mock.calls[2][0];
    expect(restored.notes).toBe("later edit");
    expect(restored.fields).toEqual(cards[0].fields);
    expect(cardValues(restored.card)).toEqual(cardValues(cards[0].card));
    expect(state.backup?.entries.map((entry) => entry.cipher.id)).toEqual(["second"]);
    ciphers.decrypt.mockResolvedValueOnce(second).mockResolvedValueOnce(cards[1]);
    expect(await service.undo(userId, time, next, LOCKED_CARD_PASSWORD)).toEqual({
      restored: 1,
      failed: 0,
    });
    expect(state).toEqual({
      cards: { second: "locked" },
      check: oldCheck,
      fingerprints: {
        first: await cardFingerprint(cards[0]),
        second: await cardFingerprint(cards[1]),
      },
    });
    await expect(service.undo(userId, time, next, LOCKED_CARD_PASSWORD)).rejects.toThrow();
  }, 30000);

  it("continues after a failed save and refuses changed legacy fields", async () => {
    cards.push(editable("third"));
    const replaced = editable("first");
    replaced.fields[1].value = "invalid";
    ciphers.decrypt.mockResolvedValueOnce(replaced);
    ciphers.updateWithServer.mockRejectedValueOnce(new Error("offline"));
    expect(
      await service.change(userId, LOCKED_CARD_PASSWORD, next, ["first", "second", "third"]),
    ).toEqual({ changed: 1, rejected: 0, failed: 2 });
    expect(ciphers.updateWithServer.mock.calls.map(([item]) => item.id)).toEqual([
      "second",
      "third",
    ]);
  });
});
