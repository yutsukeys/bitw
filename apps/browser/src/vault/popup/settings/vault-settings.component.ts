import { CommonModule } from "@angular/common";
import { Component, computed, inject, OnDestroy, OnInit, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { Router, RouterModule } from "@angular/router";
import { firstValueFrom, map, startWith, switchMap } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { NudgesService, NudgeType } from "@bitwarden/angular/vault";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { CipherArchiveService } from "@bitwarden/common/vault/abstractions/cipher-archive.service";
import { SyncService } from "@bitwarden/common/vault/abstractions/sync/sync.service.abstraction";
import {
  BerryComponent,
  SpinnerComponent,
  ItemModule,
  ToastOptions,
  ToastService,
} from "@bitwarden/components";
import { SecondPasswordService } from "@bitwarden/vault";

import { FORCE_TARGETING_RULES_UPDATE_COMMAND } from "../../../autofill/services/targeting-rules-data.service";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";
import { ImportUpgradeNavigationService } from "../../../tools/popup/settings/import/import-upgrade-navigation.service";
import { rememberDuration } from "../../card-key-memory";
import { cardLocks } from "../../card-lock";
import { VaultManageNavigationService } from "../services/vault-manage-navigation.service";

import { ChangeSecondPasswordService } from "./change-second-password.service";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  templateUrl: "vault-settings.component.html",
  providers: [ChangeSecondPasswordService],
  imports: [
    CommonModule,
    JslibModule,
    RouterModule,
    PopupPageComponent,
    PopupHeaderComponent,
    ItemModule,
    BerryComponent,
    SpinnerComponent,
  ],
})
export class VaultSettingsComponent implements OnInit, OnDestroy {
  private readonly importUpgradeNavigationService = inject(ImportUpgradeNavigationService);
  private readonly vaultManageNavigationService = inject(VaultManageNavigationService);
  private readonly secondPassword = inject(SecondPasswordService);
  private readonly passwordChange = inject(ChangeSecondPasswordService);

  lastSync = "--";
  syncLoading = false;
  private userId$ = this.accountService.activeAccount$.pipe(getUserId);

  protected readonly changing = signal(false);
  protected readonly duration = toSignal(cardLocks.duration$, { requireSync: true });

  protected async setDuration(select: HTMLSelectElement) {
    const value = select.value === "lock" ? "lock" : Number(select.value);
    try {
      await cardLocks.setDuration(rememberDuration(value));
    } catch {
      select.value = String(this.duration());
      this.toastService.showToast({
        variant: "error",
        message: this.i18nService.t("errorOccurred"),
      });
    }
  }
  private readonly device = toSignal(cardLocks.status$, { requireSync: true });
  private readonly account = toSignal(this.userId$);
  protected readonly confirmed = computed(
    () => this.device().userId === this.account() && !!this.device().check,
  );
  protected readonly backupTime = computed(() =>
    this.confirmed() ? this.device().backupTime : undefined,
  );
  protected readonly changeResult = signal("");
  protected readonly lockedCardAccount = toSignal(
    this.userId$.pipe(
      switchMap((userId) =>
        this.passwordChange.lockedCards$(userId).pipe(
          map((cards) => (cards.length ? userId : null)),
          startWith(undefined),
        ),
      ),
    ),
  );

  protected async changeSecondPassword() {
    const userId = this.lockedCardAccount();
    if (!userId || this.changing() || !this.confirmed()) {
      return;
    }
    const cards = await firstValueFrom(this.passwordChange.lockedCards$(userId));
    const input = await this.secondPassword.promptChange(cards);
    if (!input || this.lockedCardAccount() !== userId || !this.confirmed()) {
      return;
    }
    this.changing.set(true);
    try {
      const { changed, rejected, failed } = await this.passwordChange.change(
        userId,
        input.current,
        input.password,
        input.selected,
      );
      const summary = this.i18nService.t("cardPasswordChangeResult", changed, rejected);
      this.changeResult.set(
        failed ? summary + " · " + this.i18nService.t("cardPasswordSaveFailures", failed) : summary,
      );
    } catch {
      this.changeResult.set(this.i18nService.t("cardLockChangeError"));
    } finally {
      this.changing.set(false);
    }
  }

  protected async undoLastChange() {
    const userId = this.account();
    const time = this.backupTime();
    if (!userId || !time || this.changing()) {
      return;
    }
    const input = await this.secondPassword.promptUndo();
    if (!input || userId !== this.account() || time !== this.backupTime()) {
      return;
    }
    this.changing.set(true);
    try {
      const result = await this.passwordChange.undo(userId, time, input.current, input.password);
      if (!result) {
        this.changeResult.set(this.i18nService.t("inlineMenuSecondPasswordInvalid"));
        return;
      }
      const { restored, failed } = result;
      const summary = this.i18nService.t("cardLockUndoResult", restored);
      this.changeResult.set(
        failed ? summary + " · " + this.i18nService.t("cardPasswordSaveFailures", failed) : summary,
      );
    } catch {
      this.changeResult.set(this.i18nService.t("cardLockChangeError"));
    } finally {
      this.changing.set(false);
    }
  }

  protected readonly userCanArchive = toSignal(
    this.userId$.pipe(switchMap((userId) => this.cipherArchiveService.userCanArchive$(userId))),
  );

  protected readonly userHasArchivedItems = toSignal(
    this.userId$.pipe(
      switchMap((userId) =>
        this.cipherArchiveService.archivedCiphers$(userId).pipe(map((c) => c.length > 0)),
      ),
    ),
  );

  protected emptyVaultImportBadge$ = this.accountService.activeAccount$.pipe(
    getUserId,
    switchMap((userId) =>
      this.nudgeService.showNudgeBadge$(NudgeType.VaultSettingsImportNudge, userId),
    ),
  );

  constructor(
    private router: Router,
    private syncService: SyncService,
    private toastService: ToastService,
    private i18nService: I18nService,
    private nudgeService: NudgesService,
    private accountService: AccountService,
    private cipherArchiveService: CipherArchiveService,
    private messagingService: MessagingService,
    private configService: ConfigService,
  ) {}

  async ngOnInit() {
    await this.setLastSync();
  }

  async ngOnDestroy(): Promise<void> {
    // When a user navigates away from the page, dismiss the empty vault import nudge
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    await this.nudgeService.dismissNudge(NudgeType.VaultSettingsImportNudge, userId);
  }

  /** Opens the full-page vault manager in its own tab. */
  async openManager() {
    await this.vaultManageNavigationService.openManageTab();
  }

  async import() {
    if (await this.configService.getFeatureFlag(FeatureFlag.ImportUpgrade)) {
      await this.importUpgradeNavigationService.openImportSourceSelectTab();
      return;
    }

    await this.router.navigate(["/import"]);
  }

  async sync() {
    this.syncLoading = true;
    let toastConfig: ToastOptions;

    try {
      const success = await this.syncService.fullSync(true);
      if (success) {
        await this.setLastSync();
        this.messagingService.send(FORCE_TARGETING_RULES_UPDATE_COMMAND);
        toastConfig = {
          variant: "success",
          title: "",
          message: this.i18nService.t("syncingComplete"),
        };
      } else {
        toastConfig = { variant: "error", title: "", message: this.i18nService.t("syncingFailed") };
      }
      this.toastService.showToast(toastConfig);
    } finally {
      this.syncLoading = false;
    }
  }

  private async setLastSync() {
    const last = await this.syncService.getLastSync();
    if (last != null) {
      this.lastSync = last.toLocaleDateString() + " " + last.toLocaleTimeString();
    } else {
      this.lastSync = this.i18nService.t("never");
    }
  }
}
