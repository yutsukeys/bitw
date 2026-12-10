import { inject, Injectable, signal } from "@angular/core";
import { firstValueFrom, Observable } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherRepromptType } from "@bitwarden/common/vault/enums";
import { CipherAuthorizationService } from "@bitwarden/common/vault/services/cipher-authorization.service";
import { DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { PopupCipherViewLike } from "../../views/popup-cipher.view";

/** The server accepts at most this many ids per bulk request. */
export const BULK_CHUNK_SIZE = 500;

export interface BulkProgress {
  done: number;
  total: number;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

const idOf = (cipher: PopupCipherViewLike) => String(cipher.id);

/**
 * Bulk actions for the vault manager: move to folder, favorite, trash, restore and permanent
 * delete. Each action confirms when destructive, asks for the master password once when any
 * selected item requires it, skips items the user may not change, and reports with a toast.
 * Every action resolves `true` when it ran (so the caller can clear the selection).
 */
@Injectable()
export class VaultManageBulkService {
  private readonly cipherService = inject(CipherService);
  private readonly authorization = inject(CipherAuthorizationService);
  private readonly accountService = inject(AccountService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly dialogService = inject(DialogService);
  private readonly toastService = inject(ToastService);
  private readonly i18nService = inject(I18nService);
  private readonly logService = inject(LogService);

  /** Progress of a running action, `null` when idle. */
  readonly progress = signal<BulkProgress | null>(null);

  async moveToFolder(ciphers: PopupCipherViewLike[], folderId: string | null): Promise<boolean> {
    const target = folderId ?? "";
    const toMove = ciphers.filter((c) => (c.folderId ?? "") !== target);
    if (toMove.length === 0) {
      return true;
    }
    if (!(await this.repromptOnce(toMove))) {
      return false;
    }
    return this.run(toMove.length, async (userId, step) => {
      for (const ids of chunk(toMove.map(idOf), BULK_CHUNK_SIZE)) {
        await this.cipherService.moveManyWithServer(ids, target, userId);
        step(ids.length);
      }
      const one = toMove.length === 1;
      this.success(
        folderId
          ? one
            ? "itemMovedToFolder"
            : "itemsAddedToFolder"
          : one
            ? "itemRemovedFromFolder"
            : "itemsNowHaveNoFolder",
      );
    });
  }

  /** Favorites have no bulk endpoint, so items are updated one by one. */
  async setFavorite(ciphers: PopupCipherViewLike[], favorite: boolean): Promise<boolean> {
    const toChange = ciphers.filter((c) => !!c.favorite !== favorite);
    if (toChange.length === 0) {
      return true;
    }
    return this.run(toChange.length, async (userId, step) => {
      for (const cipher of toChange) {
        const view = await this.cipherService.decrypt(
          await this.cipherService.get(idOf(cipher), userId),
          userId,
        );
        view.favorite = favorite;
        await this.cipherService.updateWithServer(view, userId);
        step(1);
      }
      const one = toChange.length === 1;
      this.success(
        favorite
          ? one
            ? "itemAddedToFavorites"
            : "itemsAddedToFavorites"
          : one
            ? "itemRemovedFromFavorites"
            : "itemsRemovedFromFavorites",
      );
    });
  }

  async moveToTrash(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    const { allowed, skipped } = await this.allowed(ciphers, (c) =>
      this.authorization.canDeleteCipher$(c),
    );
    if (allowed.length === 0) {
      this.warnSkipped(skipped);
      return false;
    }
    if (!(await this.repromptOnce(allowed))) {
      return false;
    }
    const confirmed = await this.dialogService.openSimpleDialog({
      title:
        allowed.length === 1
          ? { key: "deleteItem" }
          : { key: "deleteSelectedItemsTitle", placeholders: [String(allowed.length)] },
      content: { key: allowed.length === 1 ? "deleteItemConfirmation" : "deleteSelectedItemsDesc" },
      acceptButtonText: { key: "delete" },
      type: "warning",
    });
    if (!confirmed) {
      return false;
    }
    return this.run(allowed.length, async (userId, step) => {
      for (const ids of chunk(allowed.map(idOf), BULK_CHUNK_SIZE)) {
        await this.cipherService.softDeleteManyWithServer(ids, userId);
        step(ids.length);
      }
      this.success(allowed.length === 1 ? "deletedItem" : "deletedItems");
      this.warnSkipped(skipped);
    });
  }

  async deletePermanently(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    return this.purge(ciphers, false);
  }

  /** Permanently deletes every given trashed item, confirming with "Empty trash" and the count. */
  async emptyTrash(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    return this.purge(ciphers, true);
  }

  private async purge(ciphers: PopupCipherViewLike[], wholeTrash: boolean): Promise<boolean> {
    const { allowed, skipped } = await this.allowed(ciphers, (c) =>
      this.authorization.canDeleteCipher$(c),
    );
    if (allowed.length === 0) {
      this.warnSkipped(skipped);
      return false;
    }
    if (!(await this.repromptOnce(allowed))) {
      return false;
    }
    const one = allowed.length === 1;
    const count = String(allowed.length);
    const confirmed = await this.dialogService.openSimpleDialog({
      title: wholeTrash
        ? { key: "emptyTrashTitle" }
        : one
          ? { key: "permanentlyDeleteItem" }
          : { key: "permanentlyDeleteSelectedItemsTitle", placeholders: [count] },
      content: wholeTrash
        ? one
          ? { key: "emptyTrashDescOne" }
          : { key: "emptyTrashDesc", placeholders: [count] }
        : { key: one ? "permanentlyDeleteItemConfirmation" : "permanentlyDeleteSelectedItemsDesc" },
      acceptButtonText: { key: wholeTrash ? "emptyTrash" : "permanentlyDelete" },
      type: "danger",
    });
    if (!confirmed) {
      return false;
    }
    return this.run(allowed.length, async (userId, step) => {
      for (const ids of chunk(allowed.map(idOf), BULK_CHUNK_SIZE)) {
        await this.cipherService.deleteManyWithServer(ids, userId);
        step(ids.length);
      }
      this.success(one ? "permanentlyDeletedItem" : "permanentlyDeletedItems");
      this.warnSkipped(skipped);
    });
  }

  async restore(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    const { allowed, skipped } = await this.allowed(ciphers, (c) =>
      this.authorization.canRestoreCipher$(c),
    );
    if (allowed.length === 0) {
      this.warnSkipped(skipped);
      return false;
    }
    return this.run(allowed.length, async (userId, step) => {
      for (const ids of chunk(allowed.map(idOf), BULK_CHUNK_SIZE)) {
        await this.cipherService.restoreManyWithServer(ids, userId);
        step(ids.length);
      }
      this.success(allowed.length === 1 ? "restoredItem" : "restoredItems");
      this.warnSkipped(skipped);
    });
  }

  /** Asks for the master password once when any of the items requires it. */
  private async repromptOnce(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    if (ciphers.every((c) => c.reprompt === CipherRepromptType.None)) {
      return true;
    }
    return this.passwordRepromptService.showPasswordPrompt();
  }

  /**
   * Splits the items into those the check allows and a count of the rest. It shows nothing: the
   * caller reports the skipped items once the action has run (or when nothing can run), never
   * ahead of a confirmation the user may still cancel.
   */
  private async allowed(
    ciphers: PopupCipherViewLike[],
    check: (cipher: PopupCipherViewLike) => Observable<boolean>,
  ): Promise<{ allowed: PopupCipherViewLike[]; skipped: number }> {
    const results = await Promise.all(ciphers.map((c) => firstValueFrom(check(c))));
    const allowed = ciphers.filter((_, i) => results[i]);
    return { allowed, skipped: ciphers.length - allowed.length };
  }

  private warnSkipped(skipped: number): void {
    if (skipped > 0) {
      this.toastService.showToast({
        variant: "warning",
        message: this.i18nService.t("missingPermissions", String(skipped)),
      });
    }
  }

  private async run(
    total: number,
    work: (userId: UserId, step: (n: number) => void) => Promise<void>,
  ): Promise<boolean> {
    this.progress.set({ done: 0, total });
    try {
      const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      await work(userId, (n) =>
        this.progress.update((p) => (p ? { ...p, done: Math.min(p.total, p.done + n) } : p)),
      );
      return true;
    } catch (e) {
      this.logService.error(e);
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("errorOccurred"),
      });
      // Keep the selection so the user can retry; items that did change drop out by themselves.
      return false;
    } finally {
      this.progress.set(null);
    }
  }

  private success(key: string): void {
    this.toastService.showToast({ variant: "success", message: this.i18nService.t(key) });
  }
}
