import { CommonModule } from "@angular/common";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { RouterModule } from "@angular/router";
import { filter, map, Observable, shareReplay, switchMap } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { AutomaticUserConfirmationService } from "@bitwarden/auto-confirm";
import { Account, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import {
  BerryComponent,
  IconModule,
  ItemModule,
  SectionComponent,
  SectionHeaderComponent,
  TypographyModule,
} from "@bitwarden/components";

import { LockButtonComponent } from "../../../auth/popup/account-switching/lock-button.component";
import { PopOutComponent } from "../../../platform/popup/components/pop-out.component";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";

/**
 * Settings tab. Lock lives in the header and Lock now / Log out / Add account live on the account
 * page (the Account row), so each action appears in one place. Onboarding nudge badges are off in
 * this build (NudgesService), so the only badge left is the one-time clipboard setting notice.
 */
@Component({
  templateUrl: "settings-v2.component.html",
  imports: [
    CommonModule,
    JslibModule,
    RouterModule,
    PopupPageComponent,
    PopupHeaderComponent,
    PopOutComponent,
    IconModule,
    ItemModule,
    LockButtonComponent,
    SectionComponent,
    SectionHeaderComponent,
    TypographyModule,
    BerryComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsV2Component {
  private readonly accountService = inject(AccountService);
  private readonly autoConfirmService = inject(AutomaticUserConfirmationService);
  private readonly autofillSettingsService = inject(AutofillSettingsServiceAbstraction);
  private readonly environmentService = inject(EnvironmentService);

  private readonly authenticatedAccount$: Observable<Account> =
    this.accountService.activeAccount$.pipe(
      filter((account): account is Account => account !== null),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

  /** The clipboard-timeout default changed under the user; flagged until Autofill is opened. */
  readonly showAutofillBadge$: Observable<boolean> =
    this.autofillSettingsService.showClipboardSettingUpdateNotification$;

  /** The signed-in account shown at the top of the list: email over the server host. */
  protected readonly activeAccount$: Observable<{ email: string; host: string | undefined }> =
    this.authenticatedAccount$.pipe(
      switchMap((account) =>
        this.environmentService.environment$.pipe(
          map((env) => ({ email: account.email, host: env.getHostname() })),
        ),
      ),
    );

  readonly showAdminSettingsLink$: Observable<boolean> = this.accountService.activeAccount$.pipe(
    getUserId,
    switchMap((userId) => this.autoConfirmService.canManageAutoConfirm$(userId)),
  );
}
