import { Component, computed, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { combineLatest, map, switchMap } from "rxjs";

import { NudgesService } from "@bitwarden/angular/vault";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import {
  ALL_ITEMS_SCOPE,
  parseVaultScope,
  VAULT_BASE_ROUTE,
  vaultScopeCommands,
} from "@bitwarden/vault";

import { VaultPopupListTableFiltersService } from "../vault/popup/services/vault-popup-list-table-filters.service";

import {
  NavGenerator,
  NavGeneratorActive,
  NavSettings,
  NavSettingsActive,
  NavVault,
  NavVaultActive,
} from "./tab-nav-icons";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-tabs-v2",
  templateUrl: "./tabs-v2.component.html",
  standalone: false,
})
export class TabsV2Component {
  constructor(
    private nudgesService: NudgesService,
    private accountService: AccountService,
    private autofillSettingsService: AutofillSettingsServiceAbstraction,
  ) {}

  private readonly listFiltersService = inject(VaultPopupListTableFiltersService);
  private readonly vaultBasePath = inject(VAULT_BASE_ROUTE);

  private userId$ = this.accountService.activeAccount$.pipe(getUserId);
  private hasActiveBadges$ = this.userId$.pipe(
    switchMap((userId) => this.nudgesService.hasActiveBadges$(userId)),
  );

  private showSettingsBerry$ = combineLatest([
    this.hasActiveBadges$,
    this.autofillSettingsService.showClipboardSettingUpdateNotification$,
  ]).pipe(map(([hasBadges, showClipboard]) => hasBadges || showClipboard));

  protected readonly icons = {
    VaultInactive: NavVault,
    VaultActive: NavVaultActive,
    GeneratorInactive: NavGenerator,
    GeneratorActive: NavGeneratorActive,
    SettingsInactive: NavSettings,
    SettingsActive: NavSettingsActive,
  };

  protected readonly showSettingsBerry = toSignal(this.showSettingsBerry$, { initialValue: false });

  protected readonly vaultPage = computed(() => {
    const scope =
      parseVaultScope(
        this.listFiltersService.cachedVaultScopeId(),
        this.listFiltersService.cachedVaultScopeCollection(),
      ) ?? ALL_ITEMS_SCOPE;
    return vaultScopeCommands(scope, this.vaultBasePath).join("/");
  });
}
