import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherRepromptType } from "@bitwarden/common/vault/enums";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherAuthorizationService } from "@bitwarden/common/vault/services/cipher-authorization.service";
import { DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { PopupCipherViewLike } from "../../views/popup-cipher.view";

import { BULK_CHUNK_SIZE, VaultManageBulkService } from "./vault-manage-bulk.service";

describe("VaultManageBulkService", () => {
  const userId = "user-1" as UserId;
  let cipherService: MockProxy<CipherService>;
  let authorization: MockProxy<CipherAuthorizationService>;
  let reprompt: MockProxy<PasswordRepromptService>;
  let dialogService: MockProxy<DialogService>;
  let toastService: MockProxy<ToastService>;
  let service: VaultManageBulkService;

  const cipher = (id: string, opts: Partial<CipherView> = {}) => {
    const view = new CipherView();
    view.id = id;
    view.reprompt = CipherRepromptType.None;
    Object.assign(view, opts);
    return view as PopupCipherViewLike;
  };

  beforeEach(() => {
    cipherService = mock<CipherService>();
    authorization = mock<CipherAuthorizationService>();
    reprompt = mock<PasswordRepromptService>();
    dialogService = mock<DialogService>();
    toastService = mock<ToastService>();
    authorization.canDeleteCipher$.mockReturnValue(of(true));
    authorization.canRestoreCipher$.mockReturnValue(of(true));
    dialogService.openSimpleDialog.mockResolvedValue(true);
    reprompt.showPasswordPrompt.mockResolvedValue(true);

    TestBed.configureTestingModule({
      providers: [
        VaultManageBulkService,
        { provide: CipherService, useValue: cipherService },
        { provide: CipherAuthorizationService, useValue: authorization },
        { provide: AccountService, useValue: mockAccountServiceWith(userId) },
        { provide: PasswordRepromptService, useValue: reprompt },
        { provide: DialogService, useValue: dialogService },
        { provide: ToastService, useValue: toastService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: LogService, useValue: mock<LogService>() },
      ],
    });
    service = TestBed.inject(VaultManageBulkService);
  });

  it("moves only items not already in the folder", async () => {
    const result = await service.moveToFolder(
      [cipher("a", { folderId: "f1" }), cipher("b"), cipher("c", { folderId: "f2" })],
      "f1",
    );

    expect(result).toBe(true);
    expect(cipherService.moveManyWithServer).toHaveBeenCalledWith(["b", "c"], "f1", userId);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "success", message: "itemsAddedToFolder" }),
    );
  });

  it("moves to no folder with an empty folder id", async () => {
    await service.moveToFolder([cipher("a", { folderId: "f1" })], null);
    expect(cipherService.moveManyWithServer).toHaveBeenCalledWith(["a"], "", userId);
  });

  it("chunks bulk requests", async () => {
    const many = Array.from({ length: BULK_CHUNK_SIZE + 3 }, (_, i) => cipher(`id-${i}`));
    await service.moveToTrash(many);

    expect(cipherService.softDeleteManyWithServer).toHaveBeenCalledTimes(2);
    expect(cipherService.softDeleteManyWithServer.mock.calls[0][0]).toHaveLength(BULK_CHUNK_SIZE);
    expect(cipherService.softDeleteManyWithServer.mock.calls[1][0]).toHaveLength(3);
  });

  it("skips items the user may not delete and says so", async () => {
    authorization.canDeleteCipher$.mockImplementation((c) => of(c.id !== "b"));

    await service.moveToTrash([cipher("a"), cipher("b")]);

    expect(cipherService.softDeleteManyWithServer).toHaveBeenCalledWith(["a"], userId);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "warning", message: "missingPermissions" }),
    );
  });

  it("reports skipped items only after the confirmed action ran", async () => {
    authorization.canDeleteCipher$.mockImplementation((c) => of(c.id !== "b"));

    await service.moveToTrash([cipher("a"), cipher("b"), cipher("c")]);

    const messages = toastService.showToast.mock.calls.map(([t]) => [t.variant, t.message]);
    expect(messages).toEqual([
      ["success", "deletedItems"],
      ["warning", "missingPermissions"],
    ]);
  });

  it("shows no permission warning when the confirmation is cancelled", async () => {
    authorization.canDeleteCipher$.mockImplementation((c) => of(c.id !== "b"));
    dialogService.openSimpleDialog.mockResolvedValue(false);

    expect(await service.moveToTrash([cipher("a"), cipher("b")])).toBe(false);
    expect(toastService.showToast).not.toHaveBeenCalled();
  });

  it("only warns, without asking, when no item may be changed", async () => {
    authorization.canDeleteCipher$.mockReturnValue(of(false));

    expect(await service.deletePermanently([cipher("a"), cipher("b")])).toBe(false);
    expect(dialogService.openSimpleDialog).not.toHaveBeenCalled();
    expect(toastService.showToast).toHaveBeenCalledTimes(1);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "warning", message: "missingPermissions" }),
    );
  });

  it("empties the trash after a danger confirmation with the count", async () => {
    await service.emptyTrash([cipher("a"), cipher("b"), cipher("c")]);

    expect(dialogService.openSimpleDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "danger",
        title: { key: "emptyTrashTitle" },
        content: { key: "emptyTrashDesc", placeholders: ["3"] },
        acceptButtonText: { key: "emptyTrash" },
      }),
    );
    expect(cipherService.deleteManyWithServer).toHaveBeenCalledWith(["a", "b", "c"], userId);
  });

  it("uses singular toasts for one item", async () => {
    cipherService.get.mockImplementation(async (id) => ({ id }) as unknown as Cipher);
    cipherService.decrypt.mockImplementation(async (c) => cipher(c.id) as CipherView);

    await service.setFavorite([cipher("a")], true);
    await service.setFavorite([cipher("a", { favorite: true })], false);
    await service.moveToFolder([cipher("a")], "f1");
    await service.moveToFolder([cipher("a", { folderId: "f1" })], null);

    expect(toastService.showToast.mock.calls.map(([t]) => t.message)).toEqual([
      "itemAddedToFavorites",
      "itemRemovedFromFavorites",
      "itemMovedToFolder",
      "itemRemovedFromFolder",
    ]);
  });

  it("does nothing when the confirmation is cancelled", async () => {
    dialogService.openSimpleDialog.mockResolvedValue(false);

    expect(await service.deletePermanently([cipher("a"), cipher("b")])).toBe(false);
    expect(cipherService.deleteManyWithServer).not.toHaveBeenCalled();
  });

  it("asks for the master password once when any item needs it", async () => {
    await service.moveToTrash([
      cipher("a", { reprompt: CipherRepromptType.Password }),
      cipher("b", { reprompt: CipherRepromptType.Password }),
      cipher("c"),
    ]);

    expect(reprompt.showPasswordPrompt).toHaveBeenCalledTimes(1);
    expect(cipherService.softDeleteManyWithServer).toHaveBeenCalled();
  });

  it("stops when the master password prompt is cancelled", async () => {
    reprompt.showPasswordPrompt.mockResolvedValue(false);

    const result = await service.moveToTrash([
      cipher("a", { reprompt: CipherRepromptType.Password }),
    ]);

    expect(result).toBe(false);
    expect(dialogService.openSimpleDialog).not.toHaveBeenCalled();
    expect(cipherService.softDeleteManyWithServer).not.toHaveBeenCalled();
  });

  it("restores and deletes permanently", async () => {
    await service.restore([cipher("a"), cipher("b")]);
    expect(cipherService.restoreManyWithServer).toHaveBeenCalledWith(["a", "b"], userId);

    await service.deletePermanently([cipher("a")]);
    expect(cipherService.deleteManyWithServer).toHaveBeenCalledWith(["a"], userId);
    expect(dialogService.openSimpleDialog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "danger", title: { key: "permanentlyDeleteItem" } }),
    );
  });

  it("favorites items one by one, skipping those already favorite", async () => {
    cipherService.get.mockImplementation(async (id) => ({ id }) as unknown as Cipher);
    cipherService.decrypt.mockImplementation(async (c) => cipher(c.id) as CipherView);

    await service.setFavorite([cipher("a"), cipher("b", { favorite: true }), cipher("c")], true);

    expect(cipherService.updateWithServer).toHaveBeenCalledTimes(2);
    const updated = cipherService.updateWithServer.mock.calls.map(([v]) => [v.id, v.favorite]);
    expect(updated).toEqual([
      ["a", true],
      ["c", true],
    ]);
    expect(service.progress()).toBeNull();
  });

  it("reports an error, keeps going no further and resolves false", async () => {
    cipherService.restoreManyWithServer.mockRejectedValue(new Error("boom"));

    expect(await service.restore([cipher("a")])).toBe(false);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "error", message: "errorOccurred" }),
    );
    expect(service.progress()).toBeNull();
  });
});
