import { LiveAnnouncer } from "@angular/cdk/a11y";
import { ScrollingModule } from "@angular/cdk/scrolling";
import { CommonModule } from "@angular/common";
import {
  afterNextRender,
  Component,
  DestroyRef,
  effect,
  inject,
  Injector,
  OnDestroy,
  OnInit,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterModule } from "@angular/router";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  Observable,
  shareReplay,
  switchMap,
  take,
  tap,
  withLatestFrom,
} from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { NudgesService, NudgeType } from "@bitwarden/angular/vault";
import { DeactivatedOrg, NoResults, VaultOpen } from "@bitwarden/assets/svg";
import {
  AutoConfirmExtensionSetupDialogComponent,
  AutoConfirmState,
  AutomaticUserConfirmationService,
} from "@bitwarden/auto-confirm/angular";
import { InternalOrganizationServiceAbstraction } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { BillingAccountProfileStateService } from "@bitwarden/common/billing/abstractions";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { CipherId, CollectionId, OrganizationId, UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { SearchService } from "@bitwarden/common/vault/abstractions/search.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { UnionOfValues } from "@bitwarden/common/vault/types/union-of-values";
import { skeletonLoadingDelay } from "@bitwarden/common/vault/utils/skeleton-loading.operator";
import {
  ButtonModule,
  DialogService,
  IconButtonModule,
  StatusLockupComponent,
  ScrollLayoutService,
  SvgComponent,
  ToastService,
  TypographyModule,
  CalloutModule,
} from "@bitwarden/components";
import {
  DecryptionFailureDialogComponent,
  DefaultVaultItemsTransferService,
  routeVaultScope,
  scopedCollectionSegment,
  VaultItemsTransferService,
  VaultOrganizationUserNotificationsComponent,
  VAULT_RENDERED_MARK,
} from "@bitwarden/vault";

import { LockButtonComponent } from "../../../../auth/popup/account-switching/lock-button.component";
import { PopOutComponent } from "../../../../platform/popup/components/pop-out.component";
import { PopupHeaderComponent } from "../../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../../platform/popup/layout/popup-page.component";
import { VAULT_RENDERED_EVENT } from "../../../../platform/popup/shell/vault-preview.events";
import { ImportConfirmationPopupService } from "../../../../tools/popup/settings/import/import-confirmation-popup.service";
import { ImportUpgradeNavigationService } from "../../../../tools/popup/settings/import/import-upgrade-navigation.service";
import { IntroCarouselService } from "../../services/intro-carousel.service";
import { VaultManageNavigationService } from "../../services/vault-manage-navigation.service";
import { VaultPopupItemsService } from "../../services/vault-popup-items.service";
import { VaultPopupListFiltersService } from "../../services/vault-popup-list-filters.service";
import { VaultPopupListTableFiltersService } from "../../services/vault-popup-list-table-filters.service";
import { VaultPopupLoadingService } from "../../services/vault-popup-loading.service";
import { VaultPopupScrollPositionService } from "../../services/vault-popup-scroll-position.service";
import { VaultFadeInOutComponent } from "../vault-fade-in-out/vault-fade-in-out.component";
import { VaultFadeInOutSkeletonComponent } from "../vault-fade-in-out-skeleton/vault-fade-in-out-skeleton.component";
import { VaultLoadingSkeletonComponent } from "../vault-loading-skeleton/vault-loading-skeleton.component";

import { BlockedInjectionBanner } from "./blocked-injection-banner/blocked-injection-banner.component";
import { FillAssistActiveBannerComponent } from "./fill-assist-active-banner/fill-assist-active-banner.component";
import {
  NewItemDropdownComponent,
  NewItemInitialValues,
} from "./new-item-dropdown/new-item-dropdown.component";
import { VaultHeaderComponent } from "./vault-header/vault-header.component";

import { AutofillVaultListItemsComponent, VaultListItemsContainerComponent } from ".";

const VaultState = {
  Empty: 0,
  NoResults: 1,
  DeactivatedOrg: 2,
} as const;

type VaultState = UnionOfValues<typeof VaultState>;

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-vault",
  templateUrl: "vault.component.html",
  imports: [
    BlockedInjectionBanner,
    FillAssistActiveBannerComponent,
    PopupPageComponent,
    PopupHeaderComponent,
    PopOutComponent,
    LockButtonComponent,
    IconButtonModule,
    StatusLockupComponent,
    JslibModule,
    CommonModule,
    AutofillVaultListItemsComponent,
    VaultListItemsContainerComponent,
    ButtonModule,
    NewItemDropdownComponent,
    ScrollingModule,
    VaultHeaderComponent,
    CalloutModule,
    RouterModule,
    SvgComponent,
    TypographyModule,
    VaultLoadingSkeletonComponent,
    VaultFadeInOutSkeletonComponent,
    VaultFadeInOutComponent,
    VaultOrganizationUserNotificationsComponent,
  ],
  providers: [{ provide: VaultItemsTransferService, useClass: DefaultVaultItemsTransferService }],
})
export class VaultComponent implements OnInit, OnDestroy {
  NudgeType = NudgeType;
  cipherType = CipherType;
  private activeUserId$ = this.accountService.activeAccount$.pipe(getUserId);
  showEmptyVaultSpotlight$: Observable<boolean> = this.activeUserId$.pipe(
    switchMap((userId) =>
      this.nudgesService.showNudgeSpotlight$(NudgeType.EmptyVaultNudge, userId),
    ),
  );
  showHasItemsVaultSpotlight$: Observable<boolean> = this.activeUserId$.pipe(
    switchMap((userId) => this.nudgesService.showNudgeSpotlight$(NudgeType.HasVaultItems, userId)),
  );

  activeUserId: UserId | null = null;

  /**
   * Subject that indicates whether the vault is ready to render
   * and that all initialization tasks have been completed (ngOnInit).
   * @private
   */
  private readySubject = new BehaviorSubject(false);

  private readonly logService = inject(LogService);
  private readonly injector = inject(Injector);
  private vaultRenderedMarked = false;

  /**
   * Indicates whether the vault is loading and not yet ready to be displayed.
   * @protected
   */
  protected loading$ = combineLatest([
    this.vaultPopupLoadingService.loading$,
    this.readySubject.asObservable(),
  ]).pipe(
    map(([loading, ready]) => loading || !ready),
    distinctUntilChanged(),
    tap((loading) => {
      const key = loading ? "loadingVault" : "vaultLoaded";
      void this.liveAnnouncer.announce(this.i18nService.translate(key), "polite");
    }),
    tap((loading) => {
      // Only the first paint ends unlock/login perf traces. loading$ has several subscribers,
      // and background syncs flip it back to loading.
      if (loading || this.vaultRenderedMarked) {
        return;
      }

      this.vaultRenderedMarked = true;
      afterNextRender(
        () => {
          this.logService.mark(VAULT_RENDERED_MARK);
          // The toolbar popup's vault preview hands over to this page now.
          window.dispatchEvent(new Event(VAULT_RENDERED_EVENT));
        },
        { injector: this.injector },
      );
    }),
  );

  protected readonly hasSearchText$ = this.vaultPopupItemsService.hasSearchText$;
  protected readonly numberOfAppliedFilters$ =
    this.vaultPopupListFiltersService.numberOfAppliedFilters$;

  protected filteredCiphers$ = this.vaultPopupItemsService.filteredCiphers$;
  /** Logins saved for another subdomain of the current tab's domain, listed under the suggestions. */
  protected otherSiteCiphers$ = this.vaultPopupItemsService.otherSiteCiphers$;
  protected otherSitesDomain$ = this.vaultPopupItemsService.otherSitesDomain$;
  protected otherSitesHeadingKey$ = this.vaultPopupItemsService.otherSitesHeadingKey$;
  protected otherSiteHosts$ = this.vaultPopupItemsService.otherSiteHosts$;
  protected allFilters$ = this.vaultPopupListFiltersService.allFilters$;

  /** When true, show skeleton loading state with debouncing to prevent flicker */
  protected showSkeletonsLoaders$ = combineLatest([
    this.loading$,
    this.searchService.isCipherSearching$,
    this.vaultItemsTransferService.transferInProgress$,
  ]).pipe(
    map(([loading, cipherSearching, transferInProgress]) => {
      return loading || cipherSearching || transferInProgress;
    }),
    distinctUntilChanged(),
    skeletonLoadingDelay(),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  protected newItemItemValues$: Observable<NewItemInitialValues> =
    this.vaultPopupListFiltersService.filters$.pipe(
      switchMap(async (filter) => {
        return {
          organizationId: (filter.organization?.id ||
            filter.collection?.organizationId) as OrganizationId,
          collectionId: filter.collection?.id as CollectionId,
          folderId: filter.folder?.id,
        } as NewItemInitialValues;
      }),
      shareReplay({ refCount: true, bufferSize: 1 }),
    );

  /**
   * Whether a new cipher can be created in the currently selected organization.
   * `false` when the target organization is suspended, since items cannot be saved to it.
   */
  protected canCreateCipher$: Observable<boolean> =
    this.vaultPopupItemsService.showDeactivatedOrg$.pipe(map((isDeactivated) => !isDeactivated));

  /** Visual state of the vault */
  protected vaultState: VaultState | null = null;

  private readonly activatedRoute = inject(ActivatedRoute);

  protected vaultIcon = VaultOpen;
  protected deactivatedIcon = DeactivatedOrg;
  protected noResultsIcon = NoResults;

  protected VaultStateEnum = VaultState;

  constructor(
    private vaultPopupItemsService: VaultPopupItemsService,
    private vaultPopupListFiltersService: VaultPopupListFiltersService,
    private vaultPopupListTableFiltersService: VaultPopupListTableFiltersService,
    private vaultScrollPositionService: VaultPopupScrollPositionService,
    private vaultPopupLoadingService: VaultPopupLoadingService,
    private accountService: AccountService,
    private destroyRef: DestroyRef,
    private cipherService: CipherService,
    private dialogService: DialogService,
    private introCarouselService: IntroCarouselService,
    private nudgesService: NudgesService,
    private router: Router,
    private autoConfirmService: AutomaticUserConfirmationService,
    private toastService: ToastService,
    private billingAccountService: BillingAccountProfileStateService,
    private liveAnnouncer: LiveAnnouncer,
    private i18nService: I18nService,
    private configService: ConfigService,
    private searchService: SearchService,
    private vaultItemsTransferService: VaultItemsTransferService,
    private eventCollectionService: EventCollectionService,
    private organizationService: InternalOrganizationServiceAbstraction,
    private scrollLayoutService: ScrollLayoutService,
  ) {
    // Keyed by the route's own scope rather than `vaultScope`, which turns All items into My vault
    // once a personal-only account's vaults load, and so would save and restore under different
    // keys. The route observables replay synchronously, so this lands before the table restores.
    combineLatest([this.activatedRoute.paramMap, this.activatedRoute.data])
      .pipe(takeUntilDestroyed())
      .subscribe(([params, data]) => {
        const vaultId = params.get("vaultId");
        if (vaultId != null) {
          // Only a scoped route records the selection: the unscoped one is also where the vault is
          // opened from elsewhere, and choosing All items is recorded by the vault switcher.
          void this.vaultPopupListTableFiltersService.setCachedVaultScopeId(
            vaultId,
            scopedCollectionSegment(params, data),
          );
        }
        this.vaultPopupListTableFiltersService.setScope(routeVaultScope(params, data));
      });

    combineLatest([
      this.vaultPopupItemsService.emptyVault$,
      this.vaultPopupItemsService.noFilteredResults$,
      this.vaultPopupItemsService.showDeactivatedOrg$,
    ])
      .pipe(takeUntilDestroyed())
      .subscribe(([emptyVault, noResults, deactivatedOrg]) => {
        switch (true) {
          case emptyVault:
            this.vaultState = VaultState.Empty;
            break;
          case deactivatedOrg:
            // The deactivated org state takes precedence over the no results state
            this.vaultState = VaultState.DeactivatedOrg;
            break;
          case noResults:
            this.vaultState = VaultState.NoResults;
            break;
          default:
            this.vaultState = null;
        }
      });
  }

  private readonly importUpgradeNavigationService = inject(ImportUpgradeNavigationService);
  private readonly importConfirmationPopupService = inject(ImportConfirmationPopupService);
  private readonly vaultManageNavigationService = inject(VaultManageNavigationService);

  /** Opens the full-page vault manager in its own tab, or focuses the one already open. */
  protected async openManageTab(): Promise<void> {
    await this.vaultManageNavigationService.openManageTab();
  }

  /** Follows the scroll region rather than latching it, so a replaced region is picked up. */
  private readonly _scrollPositionEffect = effect((onCleanup) => {
    const sub = combineLatest([
      this.scrollLayoutService.scrollableRef$,
      this.allFilters$,
      this.loading$,
    ])
      .pipe(
        filter(([ref, _filters, loading]) => !!ref?.nativeElement && !loading),
        map(([ref]) => ref!.nativeElement),
        distinctUntilChanged(),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((scrollElement) => {
        this.vaultScrollPositionService.start(scrollElement);
      });

    onCleanup(() => sub.unsubscribe());
  });

  async ngOnInit() {
    this.activeUserId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));

    // Saved while the vault shows, not before it: nothing on this page reads it back.
    const carouselDismissed = this.introCarouselService.setIntroCarouselDismissed();

    this.cipherService
      .failedToDecryptCiphers$(this.activeUserId)
      .pipe(
        map((ciphers) => (ciphers ? ciphers.filter((c) => !c.isDeleted) : [])),
        filter((ciphers) => ciphers.length > 0),
        take(1),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((ciphers) => {
        DecryptionFailureDialogComponent.open(this.dialogService, {
          cipherIds: ciphers.map((c) => c.id as CipherId),
        });
      });

    const autoConfirmState$ = this.autoConfirmService.configuration$(this.activeUserId);

    combineLatest([
      this.autoConfirmService.canManageAutoConfirm$(this.activeUserId),
      autoConfirmState$,
    ])
      .pipe(
        filter(([canManage, state]) => canManage && state.showBrowserNotification === undefined),
        take(1),
        switchMap(() => AutoConfirmExtensionSetupDialogComponent.open(this.dialogService).closed),
        withLatestFrom(
          autoConfirmState$,
          this.accountService.activeAccount$.pipe(getUserId),
          this.organizationService.organizations$(this.activeUserId),
        ),
        switchMap(async ([result, state, userId, organizations]) => {
          const newState: AutoConfirmState = {
            ...state,
            enabled: result ?? false,
            showBrowserNotification: !result,
          };

          if (result) {
            this.toastService.showToast({
              message: this.i18nService.t("autoConfirmEnabled"),
              variant: "success",
            });

            // Auto-confirm users can only belong to one organization
            const organization = organizations[0];
            if (organization?.id) {
              await this.eventCollectionService.collect(
                EventType.Organization_AutoConfirmEnabled_Admin,
                undefined,
                true,
                organization.id,
              );
            }
          }

          await this.autoConfirmService.upsert(userId, newState);

          if (result) {
            await this.autoConfirmService.bulkAutoConfirmPendingUsers(userId);
          }
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
    await this.vaultItemsTransferService.enforceOrganizationDataOwnership(this.activeUserId);

    this.readySubject.next(true);
    await carouselDismissed;

    await this.importConfirmationPopupService.conditionallyOpen(this.activeUserId);
  }

  ngOnDestroy() {
    this.vaultScrollPositionService.stop();
  }

  async navigateToImport() {
    if (await this.configService.getFeatureFlag(FeatureFlag.ImportUpgrade)) {
      await this.importUpgradeNavigationService.openImportSourceSelectTab();
      return;
    }

    await this.router.navigate(["/import"]);
  }

  async dismissVaultNudgeSpotlight(type: NudgeType) {
    await this.nudgesService.dismissNudge(type, this.activeUserId as UserId);
  }

  protected readonly FeatureFlag = FeatureFlag;
}
