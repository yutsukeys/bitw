import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { firstValueFrom, map } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import {
  VaultTimeoutAction,
  VaultTimeoutSettingsService,
} from "@bitwarden/common/key-management/vault-timeout";
import { IconButtonModule } from "@bitwarden/components";
import { LockService, LockSource } from "@bitwarden/unlock";

/**
 * Header toolbar button that locks the active account. Hidden when the account has no way to
 * unlock again (Lock is not an available vault timeout action), matching the account switcher.
 */
@Component({
  selector: "app-lock-button",
  template: `
    @if (canLock()) {
      <button
        bitIconButton="bwi-lock"
        size="small"
        type="button"
        buttonType="primaryGhost"
        data-testid="header-lock-button"
        [label]="'lockNow' | i18n"
        [disabled]="locking()"
        (click)="lock()"
      ></button>
    }
  `,
  imports: [JslibModule, IconButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LockButtonComponent {
  private readonly accountService = inject(AccountService);
  private readonly lockService = inject(LockService);
  private readonly router = inject(Router);

  protected readonly canLock = toSignal(
    inject(VaultTimeoutSettingsService)
      .availableVaultTimeoutActions$()
      .pipe(map((actions) => actions.includes(VaultTimeoutAction.Lock))),
    { initialValue: false },
  );

  protected readonly locking = signal(false);

  async lock(): Promise<void> {
    this.locking.set(true);
    try {
      const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      await this.lockService.lock(userId, LockSource.Manual);
      await this.router.navigate(["lock"]);
    } finally {
      this.locking.set(false);
    }
  }
}
