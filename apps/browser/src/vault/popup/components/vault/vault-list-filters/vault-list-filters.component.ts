import { CommonModule } from "@angular/common";
import { Component } from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { combineLatest, map, shareReplay } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { ChipFilterComponent } from "@bitwarden/components";
import { Vfo1I18nPipe, Vfo1IconPipe } from "@bitwarden/vault";

import { VaultPopupListFiltersService } from "../../../services/vault-popup-list-filters.service";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-vault-list-filters",
  templateUrl: "./vault-list-filters.component.html",
  imports: [
    CommonModule,
    JslibModule,
    ChipFilterComponent,
    ReactiveFormsModule,
    Vfo1I18nPipe,
    Vfo1IconPipe,
  ],
})
export class VaultListFiltersComponent {
  protected filterForm = this.vaultPopupListFiltersService.filterForm;
  protected organizations$ = this.vaultPopupListFiltersService.organizations$;
  protected collections$ = this.vaultPopupListFiltersService.collections$;
  // The type has its own tabs (vault-header) and folders are not shown, so this holds the
  // organization and collection filters only.
  protected allFilters$ = combineLatest([this.organizations$, this.collections$]).pipe(
    map(([organizations, collections]) => ({ organizations, collections })),
    shareReplay({ bufferSize: 1, refCount: false }),
  );

  constructor(private vaultPopupListFiltersService: VaultPopupListFiltersService) {}
}
