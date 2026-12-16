import { inject, Injectable, signal } from "@angular/core";
import { firstValueFrom, Observable } from "rxjs";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { ListResponse } from "@bitwarden/common/models/response/list.response";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { StateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { CipherResponse } from "@bitwarden/common/vault/models/response/cipher.response";
import { CipherAuthorizationService } from "@bitwarden/common/vault/services/cipher-authorization.service";
import { ENCRYPTED_CIPHERS } from "@bitwarden/common/vault/services/key-state/ciphers.state";
import { DialogService, ToastService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { withVaultWriteLock } from "../../../../platform/sync/vault-write-lock";
import { PopupCipherViewLike } from "../../views/popup-cipher.view";

// Each request can trigger a full sync on this device, so use the server's maximum batch size.
export const BULK_CHUNK_SIZE = 500;

export interface BulkProgress {
  /** Items confirmed by the server. The spinner stays visible through the local write. */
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

function hasEncryptedContent(item: CipherResponse): boolean {
  return !!(
    item.data ||
    item.partialData ||
    (item.type != null && item.name && (item.type !== CipherType.Login || item.login))
  );
}

const idOf = (cipher: PopupCipherViewLike) => String(cipher.id);

/**
 * Bulk actions for the vault manager: trash, restore and permanent
 * delete. Each action confirms when destructive, asks for the master password once when any
 * selected item requires it, skips items the user may not change, and reports with a toast.
 * Every action resolves `true` when it ran (so the caller can clear the selection).
 */
@Injectable()
export class VaultManageBulkService {
  private readonly apiService = inject(ApiService);
  private readonly stateProvider = inject(StateProvider);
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
    return this.run(
      allowed,
      skipped,
      allowed.length === 1 ? "deletedItem" : "deletedItems",
      async (ids, userId, advance) => {
        await this.apiService.send("PUT", "/ciphers/delete", { ids }, userId, false);
        advance(ids.length);
        await this.removeLocal(ids, userId, false);
      },
    );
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
    return this.run(
      allowed,
      skipped,
      one ? "permanentlyDeletedItem" : "permanentlyDeletedItems",
      async (ids, userId, advance) => {
        await this.apiService.send("DELETE", "/ciphers", { ids }, userId, false);
        advance(ids.length);
        await this.removeLocal(ids, userId, true);
      },
    );
  }

  private async removeLocal(ids: string[], userId: UserId, permanently: boolean): Promise<void> {
    await this.cipherService.clearCache(userId);
    const affected = new Set(ids);
    const deletedDate = new Date().toISOString();
    // Works on the vault as it is stored at this moment, so nothing a sync stored in the meantime
    // is put back. A vault that is not in storage at all is left alone: saving "nothing" back
    // would erase one that is being written right now.
    await this.stateProvider.getUser(userId, ENCRYPTED_CIPHERS).update(
      (current) =>
        Object.fromEntries(
          Object.entries(current ?? {})
            .filter(([id]) => !permanently || !affected.has(id))
            .map(([id, cipher]) => [
              id,
              !permanently && affected.has(id)
                ? Object.assign(new CipherData(), cipher, { deletedDate })
                : cipher,
            ]),
        ),
      { shouldUpdate: (current) => current != null },
    );
  }

  async restore(ciphers: PopupCipherViewLike[]): Promise<boolean> {
    const { allowed, skipped } = await this.allowed(ciphers, (c) =>
      this.authorization.canRestoreCipher$(c),
    );
    if (allowed.length === 0) {
      this.warnSkipped(skipped);
      return false;
    }
    return this.run(
      allowed,
      skipped,
      allowed.length === 1 ? "restoredItem" : "restoredItems",
      async (ids, userId, advance) => {
        const response = await this.apiService.send(
          "PUT",
          "/ciphers/restore",
          { ids },
          userId,
          true,
        );
        // The response can omit items. Keep their local copies in the trash for retry.
        const pending = new Set(ids);
        const restored: CipherData[] = [];
        for (let item of new ListResponse(response, CipherResponse).data) {
          if (!pending.has(item.id) || !item.revisionDate) {
            continue;
          }
          // A revision alone cannot tell us which encrypted content was restored.
          if (!hasEncryptedContent(item)) {
            const details = await this.apiService.send(
              "GET",
              "/ciphers/" + item.id + "/details",
              null,
              userId,
              true,
            );
            const full = new CipherResponse(details);
            if (full.id !== item.id || !full.revisionDate || !hasEncryptedContent(full)) {
              continue;
            }
            item = full;
          }
          pending.delete(item.id);
          restored.push(new CipherData(item));
        }
        if (restored.length > 0) {
          advance(restored.length);
          await this.cipherService.upsert(restored, userId);
        }
        if (pending.size > 0) {
          throw new Error("The server did not confirm every restore.");
        }
      },
    );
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

  // The SDK's bulk methods rewrite the encrypted vault for every item. Pair each request with
  // one local update and finish that write before the next batch reads the vault.
  private async run(
    allowed: PopupCipherViewLike[],
    skipped: number,
    successKey: string,
    applyBatch: (ids: string[], userId: UserId, advance: (count: number) => void) => Promise<void>,
  ): Promise<boolean> {
    const total = allowed.length;
    this.progress.set({ done: 0, total });
    try {
      const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      let done = 0;
      for (const ids of chunk(allowed.map(idOf), BULK_CHUNK_SIZE)) {
        await withVaultWriteLock(() =>
          applyBatch(ids, userId, (count) => {
            done += count;
            this.progress.set({ done, total });
          }),
        );
      }
      this.success(successKey);
      this.warnSkipped(skipped);
      return true;
    } catch (e) {
      // A server or storage error: it names the request, never an item's contents.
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
