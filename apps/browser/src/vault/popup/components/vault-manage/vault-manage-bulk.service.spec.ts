import { TestBed } from "@angular/core/testing";
import { mock, MockProxy } from "jest-mock-extended";
import { of } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherRepromptType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherAuthorizationService } from "@bitwarden/common/vault/services/cipher-authorization.service";
import { DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { PopupCipherViewLike } from "../../views/popup-cipher.view";

import { VaultManageBulkService } from "./vault-manage-bulk.service";

describe("VaultManageBulkService", () => {
  const userId = "user-1" as UserId;
  const revisionDate = "2026-01-12T00:00:00.000Z";
  let apiService: MockProxy<ApiService>;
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
    apiService = mock<ApiService>();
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
        { provide: ApiService, useValue: apiService },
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

  it.each([
    ["moveToTrash", "PUT", "/ciphers/delete", "softDelete"],
    ["deletePermanently", "DELETE", "/ciphers", "delete"],
    ["emptyTrash", "DELETE", "/ciphers", "delete"],
    ["restore", "PUT", "/ciphers/restore", "restore"],
  ] as const)(
    "%s sends only ids and writes once for 111 items",
    async (action, method, path, local) => {
      const ids = Array.from({ length: 111 }, (_, i) => `id-${i}`);
      const restored = ids.map((id) => ({ id, revisionDate }));
      if (action === "restore") {
        apiService.send.mockResolvedValue({ data: restored });
      }

      expect(await service[action](ids.map((id) => cipher(id)))).toBe(true);

      expect(apiService.send).toHaveBeenCalledTimes(1);
      expect(apiService.send).toHaveBeenCalledWith(
        method,
        path,
        { ids },
        userId,
        action === "restore",
      );
      expect(cipherService[local]).toHaveBeenCalledTimes(1);
      expect(cipherService[local]).toHaveBeenCalledWith(
        action === "restore" ? restored : ids,
        userId,
      );
      expect(cipherService.softDeleteManyWithServer).not.toHaveBeenCalled();
      expect(cipherService.deleteManyWithServer).not.toHaveBeenCalled();
      expect(cipherService.restoreManyWithServer).not.toHaveBeenCalled();
      expect(service.progress()).toBeNull();
    },
  );

  it("shows confirmed progress through each local write and sends at most 500 ids at a time", async () => {
    const items = Array.from({ length: 503 }, (_, i) => cipher(`id-${i}`));
    const steps: string[] = [];
    apiService.send.mockImplementation(async () => {
      steps.push(`send ${service.progress()?.done}`);
    });
    cipherService.softDelete.mockImplementation(async () => {
      steps.push(`write ${service.progress()?.done}`);
    });

    expect(await service.moveToTrash(items)).toBe(true);

    expect(steps).toEqual(["send 0", "write 500", "send 500", "write 503"]);
    expect(apiService.send.mock.calls[0][2].ids).toHaveLength(500);
    expect(apiService.send.mock.calls[1][2].ids).toEqual(["id-500", "id-501", "id-502"]);
    expect(service.progress()).toBeNull();
  });

  it("skips items the user may not delete and says so", async () => {
    authorization.canDeleteCipher$.mockImplementation((c) => of(c.id !== "b"));

    await service.moveToTrash([cipher("a"), cipher("b")]);

    expect(apiService.send).toHaveBeenCalledWith(
      "PUT",
      "/ciphers/delete",
      { ids: ["a"] },
      userId,
      false,
    );
    expect(cipherService.softDelete).toHaveBeenCalledWith(["a"], userId);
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
    expect(cipherService.delete).toHaveBeenCalledWith(["a", "b", "c"], userId);
  });

  it("uses singular toasts for one item", async () => {
    apiService.send.mockResolvedValue({ data: [{ id: "a", revisionDate }] });
    await service.moveToTrash([cipher("a")]);
    await service.restore([cipher("a")]);
    await service.moveToTrash([cipher("a"), cipher("b")]);

    expect(toastService.showToast.mock.calls.map(([t]) => t.message)).toEqual([
      "deletedItem",
      "restoredItem",
      "deletedItems",
    ]);
  });

  it("does nothing when the confirmation is cancelled", async () => {
    dialogService.openSimpleDialog.mockResolvedValue(false);

    expect(await service.deletePermanently([cipher("a"), cipher("b")])).toBe(false);
    expect(apiService.send).not.toHaveBeenCalled();
    expect(cipherService.delete).not.toHaveBeenCalled();
  });

  it("asks for the master password once when any item needs it", async () => {
    await service.moveToTrash([
      cipher("a", { reprompt: CipherRepromptType.Password }),
      cipher("b", { reprompt: CipherRepromptType.Password }),
      cipher("c"),
    ]);

    expect(reprompt.showPasswordPrompt).toHaveBeenCalledTimes(1);
    expect(cipherService.softDelete).toHaveBeenCalled();
  });

  it("stops when the master password prompt is cancelled", async () => {
    reprompt.showPasswordPrompt.mockResolvedValue(false);

    const result = await service.moveToTrash([
      cipher("a", { reprompt: CipherRepromptType.Password }),
    ]);

    expect(result).toBe(false);
    expect(dialogService.openSimpleDialog).not.toHaveBeenCalled();
    expect(apiService.send).not.toHaveBeenCalled();
    expect(cipherService.softDelete).not.toHaveBeenCalled();
  });

  it("restores only permitted ids using the revisions returned by the server", async () => {
    authorization.canRestoreCipher$.mockImplementation((c) => of(c.id !== "b"));
    apiService.send.mockResolvedValue({ Data: [{ Id: "a", RevisionDate: revisionDate }] });

    expect(await service.restore([cipher("a"), cipher("b")])).toBe(true);
    expect(apiService.send).toHaveBeenCalledWith(
      "PUT",
      "/ciphers/restore",
      { ids: ["a"] },
      userId,
      true,
    );
    expect(cipherService.restore).toHaveBeenCalledWith([{ id: "a", revisionDate }], userId);
  });

  it("keeps unconfirmed restores available for retry", async () => {
    apiService.send.mockResolvedValue({
      data: [
        { id: "b", revisionDate },
        { id: "other", revisionDate },
      ],
    });

    expect(await service.restore([cipher("a"), cipher("b")])).toBe(false);
    expect(cipherService.restore).toHaveBeenCalledWith([{ id: "b", revisionDate }], userId);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "error" }),
    );
  });

  it("leaves the trash unchanged when the restore request fails", async () => {
    apiService.send.mockRejectedValue(new Error("request failed"));

    expect(await service.restore([cipher("a")])).toBe(false);
    expect(cipherService.restore).not.toHaveBeenCalled();
    expect(service.progress()).toBeNull();
  });

  it("confirms permanent deletion of a single item", async () => {
    await service.deletePermanently([cipher("a")]);
    expect(cipherService.delete).toHaveBeenCalledWith(["a"], userId);
    expect(dialogService.openSimpleDialog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "danger", title: { key: "permanentlyDeleteItem" } }),
    );
  });

  it("preserves completed batches and stops before writing a rejected batch", async () => {
    apiService.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("boom"));
    const items = Array.from({ length: 1001 }, (_, i) => cipher(`id-${i}`));

    expect(await service.emptyTrash(items)).toBe(false);
    expect(apiService.send).toHaveBeenCalledTimes(2);
    expect(cipherService.delete).toHaveBeenCalledTimes(1);
    expect(cipherService.delete).toHaveBeenCalledWith(apiService.send.mock.calls[0][2].ids, userId);
    expect(toastService.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: "error", message: "errorOccurred" }),
    );
    expect(service.progress()).toBeNull();
  });

  it("does not send another request when a local write fails", async () => {
    cipherService.softDelete.mockRejectedValue(new Error("write failed"));
    const items = Array.from({ length: 501 }, (_, i) => cipher(`id-${i}`));

    expect(await service.moveToTrash(items)).toBe(false);
    expect(apiService.send).toHaveBeenCalledTimes(1);
    expect(service.progress()).toBeNull();
  });
});
