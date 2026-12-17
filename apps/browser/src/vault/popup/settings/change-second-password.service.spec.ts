import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  cardLockFieldValue,
  findCardLock,
  unlockCard,
  unlockSecondKey,
} from "@bitwarden/common/vault/second-password";

import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
  LOCKED_CARD_VALUES,
} from "../../../autofill/spec/locked-card-fixtures";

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

  beforeEach(() => {
    ciphers = mock<CipherService>();
    cards = [editable("first"), editable("second")];
    ciphers.cipherListViews$.mockReturnValue(of(cards));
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
  });

  it("rewraps once, preserving both ciphertexts, custom fields and original views", async () => {
    const original = findCardLock(cards[0].fields)!;
    const other = editable("other");
    other.fields[1].value = cardLockFieldValue({ ...original, salt: "0".repeat(32) });
    cards.push(
      other,
      createLockedCardCipher(),
      Object.assign(editable("trash"), { deletedDate: new Date() }),
    );
    const plain = editable("plain");
    plain.fields = [];
    cards.push(plain);

    expect(await service.change(userId, LOCKED_CARD_PASSWORD, next)).toEqual({
      changed: 2,
      rejected: 1,
      failed: 0,
    });
    expect(ciphers.updateWithServer).toHaveBeenCalledTimes(2);
    const [a, b] = ciphers.updateWithServer.mock.calls;
    const lock = findCardLock(a[0].fields)!;
    expect(a.slice(1)).toEqual([userId, cards[0]]);
    expect(findCardLock(cards[0].fields)).toEqual(original);
    expect(a[0].fields[0]).toEqual(cards[0].fields[0]);
    expect(lock.key).toBe(findCardLock(b[0].fields)?.key);
    expect(lock.number).toBe(original.number);
    expect(lock.code).toBe(original.code);
    expect(unlockSecondKey(lock, LOCKED_CARD_PASSWORD)).toBeNull();
    expect(unlockCard(lock, unlockSecondKey(lock, next)!)).toEqual(LOCKED_CARD_VALUES);
  });

  it("counts every rejection without saving when the current password is wrong", async () => {
    expect(await service.change(userId, "wrong", next)).toEqual({
      changed: 0,
      rejected: 2,
      failed: 0,
    });
    expect(ciphers.updateWithServer).not.toHaveBeenCalled();
  });

  it("continues after a failed save and refuses a lock changed during the operation", async () => {
    cards.push(editable("third"));
    const replaced = editable("first");
    replaced.fields[1].value = cardLockFieldValue({
      ...findCardLock(replaced.fields)!,
      salt: "1".repeat(32),
    });
    ciphers.decrypt.mockResolvedValueOnce(replaced);
    ciphers.updateWithServer.mockRejectedValueOnce(new Error("offline"));
    expect(await service.change(userId, LOCKED_CARD_PASSWORD, next)).toEqual({
      changed: 1,
      rejected: 0,
      failed: 2,
    });
    expect(ciphers.updateWithServer.mock.calls.map(([item]) => item.id)).toEqual([
      "second",
      "third",
    ]);
  });
});
