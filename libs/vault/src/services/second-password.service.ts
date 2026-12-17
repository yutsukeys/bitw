import { inject, Injectable } from "@angular/core";
import { firstValueFrom } from "rxjs";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import {
  CardLockEnvelope,
  createSecondKey,
  lockCard,
  LockedCardValues,
  SecondKey,
  SecondPasswordWrap,
  unlockCard,
  unlockSecondKey,
} from "@bitwarden/common/vault/second-password";
import { DialogService, ToastService } from "@bitwarden/components";

import {
  SecondPasswordChange,
  SecondPasswordComponent,
  SecondPasswordMode,
} from "../components/second-password.component";

@Injectable({ providedIn: "root" })
export class SecondPasswordService {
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

  promptChange(): Promise<SecondPasswordChange | undefined> {
    const dialog = this.dialogs.open<SecondPasswordChange, "change">(SecondPasswordComponent, {
      ariaModal: true,
      data: "change",
    });
    return firstValueFrom(dialog.closed);
  }

  reveal(envelope: CardLockEnvelope) {
    return this.withKey(envelope, (key) => unlockCard(envelope, key));
  }

  seal(values: LockedCardValues, existing: SecondPasswordWrap | null) {
    return this.withKey(existing, (key, wrap) => lockCard(values, key, wrap));
  }

  // Keep the unwrapped key local to one synchronous operation, including when the SDK throws.
  private async withKey<T>(
    existing: SecondPasswordWrap | null,
    operation: (key: SecondKey, wrap: SecondPasswordWrap) => T,
  ): Promise<T | undefined> {
    try {
      await SdkLoadService.Ready;
      let mode: SecondPasswordMode = existing ? "enter" : "set";
      while (true) {
        const password = await this.prompt(mode);
        if (!password) {
          return;
        }
        const { key, wrap } = existing
          ? { key: unlockSecondKey(existing, password), wrap: existing }
          : createSecondKey(password);
        if (!key) {
          mode = "retry";
          continue;
        }
        try {
          return operation(key, wrap);
        } finally {
          key.fill(0);
        }
      }
    } catch {
      this.toast.showToast({ variant: "error", message: this.i18n.t("cardLockError") });
      return;
    }
  }
}
