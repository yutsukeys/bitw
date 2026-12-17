import { inject, Injectable } from "@angular/core";
import { firstValueFrom, Observable } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CardSecrets } from "@bitwarden/common/vault/second-password";
import { DialogService, ToastService } from "@bitwarden/components";

import {
  CardSelection,
  SecondPasswordChange,
  SecondPasswordComponent,
  SecondPasswordMode,
} from "../components/second-password.component";

export abstract class CardLockDevice {
  abstract readonly remembered$: Observable<boolean>;
  abstract forget(): void;
  abstract touch(): void;
  abstract seal(
    values: CardSecrets,
    userId: UserId,
    existingCheck?: string,
    password?: string,
  ): Promise<{ values: CardSecrets; check: string; remember?: () => void } | undefined>;
  abstract readonly status$: Observable<{ check?: string }>;
  abstract update(
    userId: UserId,
    cards: Record<string, "locked" | "plain">,
    confirm?: { check: string; snapshot: string },
  ): Promise<void>;
  abstract open(
    cipher: CipherView,
    userId: UserId,
    password: string | undefined,
    ciphers: CipherService,
    requiredCheck?: string,
  ): Promise<{
    values: CardSecrets;
    confirm?: { check: string; snapshot: string };
    stale?: boolean;
    converted?: CipherView;
  } | null>;
}

@Injectable({ providedIn: "root" })
export class SecondPasswordService {
  readonly device = inject(CardLockDevice, { optional: true });
  private readonly accounts = this.device && inject(AccountService);
  private readonly ciphers = this.device && inject(CipherService);
  private readonly dialogs = inject(DialogService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(I18nService);

  prompt(mode: SecondPasswordMode): Promise<string | undefined> {
    const dialog = this.dialogs.open<string, SecondPasswordMode>(SecondPasswordComponent, {
      ariaModal: true,
      data: mode,
    });
    return firstValueFrom(dialog.closed);
  }

  promptChange(cards: CardSelection[]): Promise<SecondPasswordChange | undefined> {
    const dialog = this.dialogs.open<SecondPasswordChange, { cards: CardSelection[] }>(
      SecondPasswordComponent,
      {
        ariaModal: true,
        data: { cards },
      },
    );
    return firstValueFrom(dialog.closed);
  }

  promptUndo() {
    const dialog = this.dialogs.open<SecondPasswordChange, SecondPasswordMode>(
      SecondPasswordComponent,
      { ariaModal: true, data: "undo" },
    );
    return firstValueFrom(dialog.closed);
  }

  async confirm(values: CardSecrets, stale = false) {
    const dialog = this.dialogs.open<boolean, { values: CardSecrets; stale: boolean }>(
      SecondPasswordComponent,
      {
        ariaModal: true,
        data: { values, stale },
      },
    );
    return (await firstValueFrom(dialog.closed)) === true;
  }

  async mark(cipher: CipherView, locked: boolean) {
    const account = this.accounts && (await firstValueFrom(this.accounts.activeAccount$));
    if (!account || !this.device) {
      return false;
    }
    await this.device.update(account.id, { [cipher.id]: locked ? "locked" : "plain" });
    return true;
  }

  async reveal(cipher: CipherView, requiredCheck?: string) {
    if (!this.device || !this.accounts || !this.ciphers) {
      return;
    }
    const account = await firstValueFrom(this.accounts.activeAccount$);
    if (!account) {
      return;
    }
    try {
      await SdkLoadService.Ready;
      let mode: SecondPasswordMode = "enter";
      let result = await this.device.open(
        cipher,
        account.id,
        undefined,
        this.ciphers,
        requiredCheck,
      );
      while (!result) {
        const password = await this.prompt(mode);
        if (!password) {
          return;
        }
        result = await this.device.open(cipher, account.id, password, this.ciphers, requiredCheck);
        mode = "retry";
      }
      if (result.confirm) {
        if (!(await this.confirm(result.values, result.stale))) {
          return;
        }
        await this.device.update(account.id, { [cipher.id]: "locked" }, result.confirm);
      }
      if ((await firstValueFrom(this.accounts.activeAccount$))?.id === account.id) {
        return result.converted
          ? { values: result.values, converted: result.converted }
          : { values: result.values };
      }
      return;
    } catch {
      this.toast.showToast({ variant: "error", message: this.i18n.t("cardLockError") });
      return;
    }
  }

  async seal(values: CardSecrets, userId: UserId, existingCheck?: string) {
    try {
      await SdkLoadService.Ready;
      if (!this.device) {
        return;
      }
      let mode: SecondPasswordMode = existingCheck ? "enter" : "set";
      let result = await this.device.seal(values, userId, existingCheck);
      while (!result) {
        const password = await this.prompt(mode);
        if (!password) {
          return;
        }
        result = await this.device.seal(values, userId, existingCheck, password);
        mode = "retry";
      }
      return result;
    } catch {
      this.toast.showToast({ variant: "error", message: this.i18n.t("cardLockInvalid") });
      return;
    }
  }
}
