import { inject, Inject, Injectable, DOCUMENT } from "@angular/core";

import { AbstractThemingService } from "@bitwarden/angular/platform/services/theming/theming.service.abstraction";
import { AutomationDriver } from "@bitwarden/automation-driver";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { TwoFactorService } from "@bitwarden/common/auth/two-factor";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService as LogServiceAbstraction } from "@bitwarden/common/platform/abstractions/log.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { AbstractStorageService } from "@bitwarden/common/platform/abstractions/storage.service";
import { IpcService } from "@bitwarden/common/platform/ipc";
import { MigrationRunner } from "@bitwarden/common/platform/services/migration-runner";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { limitPerformanceMeasurements } from "@bitwarden/logging";
import { FlightRecorderForwardingService } from "@bitwarden/logging-angular";

import { ForegroundUnlockService } from "../../key-management/unlock/foreground-unlock.service";
import { BrowserApi } from "../../platform/browser/browser-api";
import BrowserPopupUtils from "../../platform/browser/browser-popup-utils";
import { PopupSizeService } from "../../platform/popup/layout/popup-size.service";
import { PopupThemeService } from "../../platform/popup/shell/popup-theme.service";
import { PopupViewCacheService } from "../../platform/popup/view-cache/popup-view-cache.service";
import { cardLocks } from "../../vault/card-lock";

@Injectable()
export class InitService {
  private readonly storage = inject(AbstractStorageService);
  private readonly accounts = inject(AccountService);
  private readonly ciphers = inject(CipherService);
  private sizeService = inject(PopupSizeService);
  private themeService = inject(PopupThemeService);
  private automationDriver = inject(AutomationDriver);
  private flightRecorderForwarding = inject(FlightRecorderForwardingService);

  constructor(
    private platformUtilsService: PlatformUtilsService,
    private i18nService: I18nService,
    private twoFactorService: TwoFactorService,
    private logService: LogServiceAbstraction,
    private themingService: AbstractThemingService,
    private sdkLoadService: SdkLoadService,
    private viewCacheService: PopupViewCacheService,
    private readonly migrationRunner: MigrationRunner,
    private readonly unlockService: ForegroundUnlockService,
    private readonly ipcService: IpcService,
    @Inject(DOCUMENT) private document: Document,
  ) {}

  init() {
    return async () => {
      limitPerformanceMeasurements();
      await this.sdkLoadService.loadAndInit();
      this.unlockService.init();
      await this.ipcService.init();
      void this.flightRecorderForwarding.enable({
        BrowserBackground: { id: "Own" },
      });
      await this.migrationRunner.waitForCompletion(); // Browser background is responsible for migrations
      // Share only the background key operations. Persistent MV2 windows must never
      // serialize the key or own a separate timer that dies with the popup.
      const background = BrowserApi.getBackgroundPage()?.bitwardenMain;
      await cardLocks.init(
        this.storage,
        this.accounts,
        this.ciphers,
        undefined,
        background?.cardKeyMemory,
      );
      await this.i18nService.init();
      this.twoFactorService.init();
      await this.viewCacheService.init();
      await this.sizeService.init();
      this.themeService.init();

      this.automationDriver.attachToGlobal(self);

      const htmlEl = window.document.documentElement;
      this.themingService.applyThemeChangesTo(this.document);
      htmlEl.classList.add("locale_" + this.i18nService.translationLocale);

      // Workaround for slow performance on external monitors on Chrome + MacOS
      // See: https://bugs.chromium.org/p/chromium/issues/detail?id=971701#c64
      if (
        this.platformUtilsService.isChrome() &&
        navigator.platform.indexOf("Mac") > -1 &&
        BrowserPopupUtils.inPopup(window) &&
        (window.screenLeft < 0 ||
          window.screenTop < 0 ||
          window.screenLeft > window.screen.width ||
          window.screenTop > window.screen.height)
      ) {
        htmlEl.classList.add("force_redraw");
        this.logService.info("Force redraw is on");
      }
    };
  }
}
