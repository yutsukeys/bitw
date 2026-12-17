import { webcrypto } from "node:crypto";

import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  deriveCardLockKey,
  cardLockCheck,
  unlockCardSecrets,
} from "@bitwarden/common/vault/second-password";
import { DialogService, ToastService } from "@bitwarden/components";
import {
  CardLockDevice,
  CardLockCancelledError,
  CardLockFormService,
  CipherFormConfig,
  DefaultCipherFormService,
  SecondPasswordService,
} from "@bitwarden/vault";

import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
  LOCKED_CARD_VALUES,
} from "../../../autofill/spec/locked-card-fixtures";
import { cardFingerprint, cardLocks, cardValues } from "../../card-lock";

import { BrowserCipherFormService } from "./browser-cipher-form.service";

// Jest uses the SDK's node build, which is ready immediately.
jest.mock("@bitwarden/common/platform/abstractions/sdk/sdk-load.service", () => ({
  SdkLoadService: class {
    static readonly Ready = Promise.resolve();
  },
}));

describe("BrowserCipherFormService", () => {
  const persist = jest.fn().mockResolvedValue(undefined);
  const delegate = mock<DefaultCipherFormService>();
  const ciphers = mock<CipherService>();
  const userId = "account" as UserId;
  const add: CipherFormConfig = {
    mode: "add",
    cipherType: CipherType.Card,
    organizationDataOwnershipDisabled: true,
    admin: false,
    collections: [],
    folders: [],
  };
  const edit: CipherFormConfig = { ...add, mode: "edit", originalCipher: new Cipher() };
  let service: BrowserCipherFormService;
  let lock: CardLockFormService;
  let prompt: jest.SpyInstance;
  let passwords: SecondPasswordService;
  let original: CipherView;
  let draft: CipherView;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(globalThis.crypto, "subtle", {
      value: webcrypto.subtle,
      configurable: true,
    });
    TestBed.configureTestingModule({
      providers: [
        BrowserCipherFormService,
        { provide: CardLockDevice, useValue: cardLocks },
        CardLockFormService,
        { provide: AccountService, useValue: mockAccountServiceWith(userId) },
        { provide: DefaultCipherFormService, useValue: delegate },
        { provide: CipherService, useValue: ciphers },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        { provide: I18nService, useValue: mock<I18nService>() },
      ],
    });
    service = TestBed.inject(BrowserCipherFormService);
    lock = TestBed.inject(CardLockFormService);
    passwords = TestBed.inject(SecondPasswordService);
    prompt = jest.spyOn(passwords, "prompt").mockResolvedValue(LOCKED_CARD_PASSWORD);
    original = createLockedCardCipher();
    draft = new CipherView();
    draft.type = CipherType.Card;
    draft.id = "saved";
    jest.spyOn(cardLocks, "read").mockResolvedValue({ cards: {} });
    jest
      .spyOn(cardLocks, "withState")
      .mockImplementation(async (user, run) => run(await cardLocks.read(user), persist));
    jest
      .spyOn(cardLocks, "afterSave")
      .mockImplementation(async (_user, state, item, locked, check) => ({
        ...state,
        cards: { [item.id]: locked ? "locked" : "plain" },
        check,
        fingerprints: locked ? { [item.id]: await cardFingerprint(item) } : {},
      }));
    Object.assign(draft.card, LOCKED_CARD_VALUES);
    delegate.saveCipher.mockClear().mockImplementation(async (item) => item);
    delegate.decryptCipher.mockResolvedValue(original);
    ciphers.cipherListViews$.mockReturnValue(of([]));
  });

  it("defaults to a marker-free first lock and leaves the draft intact", async () => {
    const saved = await service.saveCipher(draft, add);
    expect(prompt).toHaveBeenCalledWith("set");
    expect(saved.fields).toEqual([]);
    const key = await deriveCardLockKey(LOCKED_CARD_PASSWORD, userId);
    expect(await unlockCardSecrets(cardValues(saved.card), key)).toEqual({
      ...LOCKED_CARD_VALUES,
      number: "4111111111111111",
      expMonth: "01",
    });
    expect(persist).toHaveBeenCalledWith({
      cards: { saved: "locked" },
      check: await cardLockCheck(key),
      fingerprints: { saved: await cardFingerprint(saved) },
    });
    expect(draft.card.number).toBe(LOCKED_CARD_VALUES.number);
  });

  it("asks twice on a new lock even with other cards when no local check exists", async () => {
    ciphers.cipherListViews$.mockReturnValue(of([original]));
    await service.saveCipher(draft, add);
    expect(prompt).toHaveBeenCalledWith("set");
  });

  it.each([true, false])(
    "refuses opened edits after the check disappears or changes (locked=%s)",
    async (locked) => {
      original.fields = [];
      lock.reset(original);
      lock.opened = { ...LOCKED_CARD_VALUES };
      lock.openedWith = "earlier";
      lock.locked.setValue(locked);
      draft.card.code = "456";
      await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
      jest.mocked(cardLocks.read).mockResolvedValue({ cards: {}, check: "changed" });
      await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
      expect(delegate.saveCipher).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
    },
  );

  it("refuses a save if sync invalidates the check while sealing the edit", async () => {
    original.fields = [];
    lock.reset(original);
    lock.opened = { ...LOCKED_CARD_VALUES };
    lock.openedWith = await cardLockCheck(await deriveCardLockKey(LOCKED_CARD_PASSWORD, userId));
    draft.card.code = "456";
    jest
      .mocked(cardLocks.read)
      .mockResolvedValueOnce({ cards: {}, check: lock.openedWith })
      .mockResolvedValue({ cards: {}, stale: true });
    await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
    expect(delegate.saveCipher).not.toHaveBeenCalled();
  });

  it("checks an existing password before saving", async () => {
    ciphers.cipherListViews$.mockReturnValue(of([original]));
    const check = await cardLockCheck(await deriveCardLockKey(LOCKED_CARD_PASSWORD, userId));
    jest.mocked(cardLocks.read).mockResolvedValue({ cards: {}, check });
    prompt.mockResolvedValueOnce("wrong-entry");
    await service.saveCipher(draft, add);
    expect(prompt.mock.calls).toEqual([["enter"], ["retry"]]);
    expect(delegate.saveCipher).toHaveBeenCalledTimes(1);
  });

  it("keeps an unopened original verbatim and refuses unauthenticated removal", async () => {
    lock.reset(original);
    draft.fields = [original.fields[0]];
    const saved = await service.saveCipher(draft, edit);
    expect(saved.fields).toEqual(original.fields);
    expect(saved.card.number).toBeUndefined();
    lock.locked.setValue(false);
    await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("never saves after cancellation or with a malformed legacy field", async () => {
    prompt.mockResolvedValueOnce(undefined);
    await expect(service.saveCipher(draft, add)).rejects.toThrow(CardLockCancelledError);
    lock.reset(original);
    original.fields[1].value = "damaged";
    await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
    expect(delegate.saveCipher).not.toHaveBeenCalled();
  });

  it("records a plain choice only after a successful save", async () => {
    lock.locked.setValue(false);
    delegate.saveCipher.mockRejectedValueOnce(new Error("offline"));
    await expect(service.saveCipher(draft, add)).rejects.toThrow("offline");
    expect(persist).not.toHaveBeenCalled();
    expect((await service.saveCipher(draft, add)).card).toMatchObject(LOCKED_CARD_VALUES);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ cards: { saved: "plain" } }));
    draft.type = CipherType.Login;
    expect(await service.saveCipher(draft, add)).toBe(draft);
    expect(prompt).not.toHaveBeenCalled();
  });
});
