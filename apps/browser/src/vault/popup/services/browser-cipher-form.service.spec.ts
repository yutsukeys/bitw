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
import { findCardLock } from "@bitwarden/common/vault/second-password";
import { DialogService, ToastService } from "@bitwarden/components";
import {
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

import { BrowserCipherFormService } from "./browser-cipher-form.service";

// Jest uses the SDK's node build, which is ready immediately.
jest.mock("@bitwarden/common/platform/abstractions/sdk/sdk-load.service", () => ({
  SdkLoadService: class {
    static readonly Ready = Promise.resolve();
  },
}));

describe("BrowserCipherFormService", () => {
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
    TestBed.configureTestingModule({
      providers: [
        BrowserCipherFormService,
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
    Object.assign(draft.card, LOCKED_CARD_VALUES);
    delegate.saveCipher.mockClear().mockImplementation(async (item) => item);
    delegate.decryptCipher.mockResolvedValue(original);
    ciphers.cipherListViews$.mockReturnValue(of([]));
  });

  it("creates a first lock, clears the submitted values, and leaves the draft intact", async () => {
    lock.locked.setValue(true);
    const saved = await service.saveCipher(draft, add);
    expect(prompt).toHaveBeenCalledWith("set");
    expect(saved.card.number).toBeNull();
    expect(saved.card.code).toBeNull();
    expect(draft.card.number).toBe(LOCKED_CARD_VALUES.number);
    expect(await passwords.reveal(findCardLock(saved.fields)!)).toEqual(LOCKED_CARD_VALUES);
  });

  it("reuses the account wrap and retries a wrong password before delegating", async () => {
    ciphers.cipherListViews$.mockReturnValue(of([original]));
    lock.locked.setValue(true);
    prompt.mockResolvedValueOnce("wrong-entry");
    const saved = await service.saveCipher(draft, add);
    expect(prompt.mock.calls).toEqual([["enter"], ["retry"]]);
    expect(ciphers.cipherListViews$).toHaveBeenCalledWith(userId);
    expect(findCardLock(saved.fields)?.key).toBe(findCardLock(original.fields)?.key);
    expect(delegate.saveCipher).toHaveBeenCalledTimes(1);
  });

  it("keeps the original field verbatim after custom field edits, even after Change", async () => {
    lock.reset(findCardLock(original.fields));
    draft.fields = [original.fields[0]];
    draft.card.number = undefined;
    draft.card.code = undefined;
    const saved = await service.saveCipher(draft, edit);
    expect(saved.fields).toEqual(original.fields);
    lock.opened = LOCKED_CARD_VALUES;
    Object.assign(draft.card, LOCKED_CARD_VALUES);
    const unchanged = await service.saveCipher(draft, edit);
    expect(unchanged.fields).toEqual(original.fields);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("re-locks changes with the same key and allows clearing the security code", async () => {
    lock.reset(findCardLock(original.fields));
    lock.opened = LOCKED_CARD_VALUES;
    draft.card.code = "";
    draft.card.number = "12345678";
    const saved = await service.saveCipher(draft, edit);
    const envelope = findCardLock(saved.fields)!;
    expect(envelope.key).toBe(lock.original?.key);
    expect(envelope.last6).toBe("345678");
    expect(await passwords.reveal(envelope)).toEqual({ number: "12345678", code: null });
    expect(saved.card.number).toBeNull();
  });

  it("removes only the envelope when protection is turned off after opening", async () => {
    lock.reset(findCardLock(original.fields));
    lock.opened = LOCKED_CARD_VALUES;
    lock.locked.setValue(false);
    draft.fields = original.fields;
    const saved = await service.saveCipher(draft, edit);
    expect(saved.fields).toEqual([original.fields[0]]);
    expect(saved.card).toMatchObject(LOCKED_CARD_VALUES);
  });

  it("does not save on cancel or when an envelope is malformed", async () => {
    lock.locked.setValue(true);
    prompt.mockResolvedValueOnce(undefined);
    await expect(service.saveCipher(draft, add)).rejects.toThrow(CardLockCancelledError);
    original.fields[1].value = "damaged";
    await expect(service.saveCipher(draft, edit)).rejects.toThrow(CardLockCancelledError);
    expect(delegate.saveCipher).not.toHaveBeenCalled();
  });

  it("leaves plain cards and other types alone", async () => {
    expect((await service.saveCipher(draft, add)).card).toMatchObject(LOCKED_CARD_VALUES);
    draft.type = CipherType.Login;
    expect(await service.saveCipher(draft, add)).toBe(draft);
    expect(prompt).not.toHaveBeenCalled();
  });
});
