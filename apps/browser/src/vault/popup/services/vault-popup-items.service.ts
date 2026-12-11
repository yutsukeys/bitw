import { computed, inject, Injectable, NgZone } from "@angular/core";
import { takeUntilDestroyed, toObservable, toSignal } from "@angular/core/rxjs-interop";
import {
  combineLatest,
  debounceTime,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  merge,
  MonoTypeOperatorFunction,
  Observable,
  of,
  shareReplay,
  skip,
  startWith,
  Subject,
  switchMap,
  tap,
  withLatestFrom,
} from "rxjs";

import { CollectionService } from "@bitwarden/admin-console/common";
import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { Organization } from "@bitwarden/common/admin-console/models/domain/organization";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { SyncService } from "@bitwarden/common/platform/sync";
import { CipherId, CollectionId, OrganizationId, UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { RevealedCipherService } from "@bitwarden/common/vault/abstractions/revealed-cipher.service";
import { SearchService } from "@bitwarden/common/vault/abstractions/search.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { RestrictedCipherPolicy } from "@bitwarden/common/vault/utils/restricted-cipher-policy";

import {
  CipherUrlRank,
  headingDomainForUrl,
  OtherSitesHeadingKey,
  otherSitesHeadingKey,
  rankCipherDetailForUrl,
} from "../../../autofill/utils/cipher-url-rank";
import { runInsideAngular } from "../../../platform/browser/run-inside-angular.operator";
import { PopupViewCacheService } from "../../../platform/popup/view-cache/popup-view-cache.service";
import { waitUntil } from "../../util";
import { PopupCipherViewLike } from "../views/popup-cipher.view";

import { VaultPopupAutofillService } from "./vault-popup-autofill.service";
import { MY_VAULT_ID, VaultPopupListFiltersService } from "./vault-popup-list-filters.service";
import { VaultPopupListTableFiltersService } from "./vault-popup-list-table-filters.service";

/**
 * Service for managing the various item lists on the new Vault tab in the browser popup.
 */
@Injectable({
  providedIn: "root",
})
export class VaultPopupItemsService {
  private readonly revealedCipherService = inject(RevealedCipherService);
  private readonly domainSettingsService = inject(DomainSettingsService);

  /** The legacy (VFO1 off) search text. It lives in the popup view cache, never on disk. */
  private cachedSearchText = inject(PopupViewCacheService).signal<string>({
    key: "vault-search-text",
    initialValue: "",
    persistNavigation: true,
  });

  private readonly vfo1Enabled = toSignal(
    this.configService.getFeatureFlag$(FeatureFlag.VFO1Foundation),
    {
      initialValue: false,
    },
  );

  /**
   * The search text in view. With VFO1 it is the active user's per-vault search text, otherwise
   * the legacy view-cached text.
   */
  readonly searchText = computed(() =>
    this.vfo1Enabled()
      ? this.vaultPopupListTableFiltersService.searchText()
      : this.cachedSearchText(),
  );

  readonly searchText$ = toObservable(this.searchText);

  /**
   * Subject that emits whenever new ciphers are being processed/filtered.
   * @private
   */
  private _ciphersLoading$ = new Subject<void>();

  private activeUserId$ = this.accountService.activeAccount$.pipe(
    map((a) => a?.id),
    filter((userId): userId is UserId => userId !== null),
  );

  private organizations$ = this.activeUserId$.pipe(
    switchMap((userId) => this.organizationService.organizations$(userId)),
  );

  private decryptedCollections$ = this.activeUserId$.pipe(
    switchMap((userId) => this.collectionService.decryptedCollections$(userId)),
  );

  /**
   * Observable that contains the list of other cipher types that should be shown
   * in the autofill section of the Vault tab. Depends on vault settings.
   * @private
   */
  private _otherAutoFillTypes$: Observable<CipherType[]> = combineLatest([
    this.vaultSettingsService.showCardsCurrentTab$,
    this.vaultSettingsService.showIdentitiesCurrentTab$,
    // The page's own fields only add types the settings leave out. They come from a round trip to
    // the tab's content script, so the list does not wait for them: it starts from the settings.
    this.vaultPopupAutofillService.nonLoginCipherTypesOnPage$.pipe(
      startWith({ [CipherType.Card]: false, [CipherType.Identity]: false }),
    ),
  ]).pipe(
    map(([showCardsSettingEnabled, showIdentitiesSettingEnabled, nonLoginCipherTypesOnPage]) => {
      const showCards = showCardsSettingEnabled || nonLoginCipherTypesOnPage[CipherType.Card];
      const showIdentities =
        showIdentitiesSettingEnabled || nonLoginCipherTypesOnPage[CipherType.Identity];

      return [
        ...(showCards ? [CipherType.Card] : []),
        ...(showIdentities ? [CipherType.Identity] : []),
      ];
    }),
    distinctUntilChanged((a, b) => a.length === b.length && a.every((v, i) => v === b[i])),
  );

  /**
   * Observable that contains the list of all decrypted ciphers.
   * @private
   */
  private _allDecryptedCiphers$: Observable<CipherViewLike[]> =
    this.accountService.activeAccount$.pipe(
      map((a) => a?.id),
      filter((userId): userId is UserId => userId != null),
      switchMap((userId) =>
        this.cipherService.cipherListViewsIncludingRestricted$(userId).pipe(
          filter((ciphers) => ciphers != null),
          debounceTime(0),
          runInsideAngular(this.ngZone),
          tap(() => this._ciphersLoading$.next()),
          waitUntilSync(this.syncService),
          switchMap((ciphers) =>
            combineLatest([
              of(ciphers),
              this.cipherService.failedToDecryptCiphers$(userId).pipe(startWith([])),
              this.restrictedItemTypesService.restricted$,
            ]),
          ),
          map(([ciphers, failedToDecryptCiphers, restrictions]) => {
            const allCiphers = [...(failedToDecryptCiphers || []), ...ciphers];

            return allCiphers.filter(
              (cipher) => !this.restrictedItemTypesService.isCipherRestricted(cipher, restrictions),
            );
          }),
        ),
      ),
      shareReplay({ refCount: true, bufferSize: 1 }),
    );

  private _activeCipherList$: Observable<PopupCipherViewLike[]> = this._allDecryptedCiphers$.pipe(
    switchMap((ciphers) =>
      combineLatest([this.organizations$, this.decryptedCollections$]).pipe(
        map(([organizations, collections]) => {
          const orgMap = Object.fromEntries(organizations.map((org) => [org.id, org]));
          const collectionMap = Object.fromEntries(collections.map((col) => [col.id, col]));
          return ciphers
            .filter((c) => !CipherViewLikeUtils.isDeleted(c) && !CipherViewLikeUtils.isArchived(c))
            .filter((c) => hasAccessibleOrganization(c, orgMap))
            .map((cipher) => {
              (cipher as PopupCipherViewLike).collections = cipher.collectionIds?.map(
                (colId) => collectionMap[colId as CollectionId],
              );
              (cipher as PopupCipherViewLike).organization =
                orgMap[cipher.organizationId as OrganizationId];
              return cipher;
            });
        }),
      ),
    ),
    shareReplay({ refCount: true, bufferSize: 1 }),
  );

  /**
   * Observable that emits the search text when it's searchable, or an empty string when it's not.
   * This prevents unnecessary re-renders when typing non-searchable text (e.g., single characters).
   * @private
   */
  private _effectiveSearchText$ = this.searchText$.pipe(
    switchMap(async (searchText) => {
      const isSearchable = await this.searchService.isSearchable(searchText);
      return isSearchable ? searchText : "";
    }),
    distinctUntilChanged(),
    shareReplay({ refCount: true, bufferSize: 1 }),
  );

  /**
   * Observable that indicates whether there is search text present that is searchable.
   * @private
   */
  private _hasSearchText = this._effectiveSearchText$.pipe(map((text) => text !== ""));

  private _filteredCipherList$: Observable<PopupCipherViewLike[]> = combineLatest([
    this._activeCipherList$,
    this._effectiveSearchText$,
    this.vaultPopupListFiltersService.filterFunction$,
    getUserId(this.accountService.activeAccount$),
    this.configService.getFeatureFlag$(FeatureFlag.VFO1Foundation),
  ]).pipe(
    map(
      ([ciphers, searchText, filterFunction, userId, vfo1Enabled]): [
        PopupCipherViewLike[],
        string,
        UserId,
      ] => [vfo1Enabled ? ciphers : filterFunction(ciphers), searchText, userId],
    ),
    // Revealed views replace their rows after the search, so search sees only what the row shows.
    switchMap(([ciphers, searchText, userId]) =>
      combineLatest([
        this.searchService.searchCiphers(userId, null, searchText, ciphers) as Promise<
          PopupCipherViewLike[]
        >,
        this.revealedCipherService.revealed$(userId),
      ]),
    ),
    map(([ciphers, revealed]) => withRevealedViews(ciphers, revealed)),
    shareReplay({ refCount: true, bufferSize: 1 }),
  );

  /**
   * List of ciphers that are filtered using filters and search.
   * Includes favorite ciphers and ciphers currently suggested for autofill.
   * Ciphers are sorted by name.
   */
  filteredCiphers$: Observable<PopupCipherViewLike[]> = this._filteredCipherList$.pipe(
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * The ciphers that match the current tab, split by how closely each one belongs to the page
   * (see {@link CipherUrlRank}): `suggestions` holds ranks 1-3 (this site, a parent domain, an
   * equivalent domain) and `otherSites` rank 4 (another subdomain or port of the same domain).
   */
  private _autofillCiphersByRank$: Observable<{
    suggestions: PopupCipherViewLike[];
    otherSites: PopupCipherViewLike[];
    /** Cipher id → the saved host that put it under "Other … sites". */
    otherSiteHosts: ReadonlyMap<PopupCipherViewLike["id"], string>;
    domain: string | undefined;
    /** "Other example.com sites", or "Other ports on 127.0.0.1" on an IP address or localhost. */
    headingKey: OtherSitesHeadingKey;
  }> = combineLatest([
    this._filteredCipherList$,
    this._otherAutoFillTypes$,
    this.vaultPopupAutofillService.currentAutofillTab$,
  ]).pipe(
    switchMap(async ([ciphers, otherTypes, tab]) => {
      if (!tab || !tab.url) {
        const headingKey: OtherSitesHeadingKey = "otherSitesOnDomain";
        return {
          suggestions: [],
          otherSites: [],
          otherSiteHosts: new Map<PopupCipherViewLike["id"], string>(),
          domain: undefined,
          headingKey,
        };
      }
      const url = tab.url;
      const [matches, equivalentDomains, defaultMatch] = await Promise.all([
        this.cipherService.filterCiphersForUrl(ciphers, url, otherTypes),
        firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(url)),
        firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
      ]);
      const details = new Map(
        matches.map((cipher) => [
          cipher,
          rankCipherDetailForUrl(cipher, url, { equivalentDomains, defaultMatch }),
        ]),
      );
      const rankOf = (cipher: PopupCipherViewLike) => details.get(cipher)?.rank;
      const sorted = matches.sort((a, b) =>
        this.sortCiphersForAutofill(a, b, rankOf(a), rankOf(b)),
      );
      const otherSites = sorted.filter((c) => rankOf(c) === CipherUrlRank.OtherSubdomain);
      const otherSiteHosts = new Map<PopupCipherViewLike["id"], string>();
      for (const cipher of otherSites) {
        const host = details.get(cipher)?.host;
        if (cipher.id && host) {
          otherSiteHosts.set(cipher.id, host);
        }
      }
      return {
        suggestions: sorted.filter((c) => rankOf(c) !== CipherUrlRank.OtherSubdomain),
        otherSites,
        otherSiteHosts,
        domain: headingDomainForUrl(url),
        headingKey: otherSitesHeadingKey(url),
      };
    }),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * List of ciphers suggested for autofill on the current tab: those saved for this site, a parent
   * domain or an equivalent domain. Includes cards and/or identities if enabled in the vault
   * settings. Ciphers are sorted by type, then by how closely they match the page, then by last
   * used date, then by name. Logins saved for other subdomains are in {@link otherSiteCiphers$}.
   *
   * See {@link refreshCurrentTab} to trigger re-evaluation of the current tab.
   */
  autoFillCiphers$: Observable<PopupCipherViewLike[]> = this._autofillCiphersByRank$.pipe(
    map(({ suggestions }) => suggestions),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * Logins that match the current tab only through its base domain while being saved for another
   * subdomain or port (e.g. drop.example.com on vault.example.com). Listed apart from the
   * suggestions, under "Other example.com sites". Sorted by last used date, then by name.
   */
  otherSiteCiphers$: Observable<PopupCipherViewLike[]> = this._autofillCiphersByRank$.pipe(
    map(({ otherSites }) => otherSites),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * The saved host of each cipher in {@link otherSiteCiphers$}, by cipher id (e.g.
   * "drop.example.com"). It is what tells those rows apart, so the popup shows it in their subtitle.
   */
  otherSiteHosts$: Observable<ReadonlyMap<PopupCipherViewLike["id"], string>> =
    this._autofillCiphersByRank$.pipe(
      map(({ otherSiteHosts }) => otherSiteHosts),
      shareReplay({ refCount: false, bufferSize: 1 }),
    );

  /** The current tab's registrable domain, for the "Other example.com sites" heading. */
  otherSitesDomain$: Observable<string | undefined> = this._autofillCiphersByRank$.pipe(
    map(({ domain }) => domain),
    distinctUntilChanged(),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * The i18n key of that heading: "Other $DOMAIN$ sites", or "Other ports on $HOST$" on an IP
   * address or localhost, where the logins under it differ from the page only by port.
   */
  otherSitesHeadingKey$: Observable<OtherSitesHeadingKey> = this._autofillCiphersByRank$.pipe(
    map(({ headingKey }) => headingKey),
    distinctUntilChanged(),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * List of favorite ciphers that are not currently listed for the current tab (as a suggestion or
   * as another site of the same domain). Ciphers are sorted by name.
   */
  favoriteCiphers$: Observable<PopupCipherViewLike[]> = this._autofillCiphersByRank$.pipe(
    withLatestFrom(this._filteredCipherList$),
    map(([{ suggestions, otherSites }, ciphers]) =>
      ciphers.filter(
        (cipher) =>
          cipher.favorite && !suggestions.includes(cipher) && !otherSites.includes(cipher),
      ),
    ),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  /**
   * Observable that indicates whether the service is currently loading ciphers.
   */
  loading$: Observable<boolean> = merge(
    this._ciphersLoading$.pipe(map(() => true)),
    this.favoriteCiphers$.pipe(map(() => false)),
  ).pipe(startWith(true), distinctUntilChanged(), shareReplay({ refCount: false, bufferSize: 1 }));

  /** Observable that indicates whether there is search text present.
   */
  hasSearchText$: Observable<boolean> = this._hasSearchText.pipe(
    distinctUntilChanged(),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /**
   * Observable that indicates whether a filter or search text is currently applied to the ciphers.
   */
  hasFilterApplied$ = combineLatest([
    this._hasSearchText,
    this.vaultPopupListFiltersService.filters$,
    this.vaultPopupListTableFiltersService.hasFilterApplied$,
    this.configService.getFeatureFlag$(FeatureFlag.VFO1Foundation),
  ]).pipe(
    map(([hasSearchText, filters, tableFilterApplied, vfo1Enabled]) => {
      const filterApplied = vfo1Enabled
        ? tableFilterApplied
        : Object.values(filters).some((f) => f !== null);
      return hasSearchText || filterApplied;
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  /**
   * Observable that indicates whether the user's vault is empty.
   */
  emptyVault$: Observable<boolean> = this._activeCipherList$.pipe(
    map((ciphers) => !ciphers.length),
  );

  /**
   * Observable that contains the count of ciphers in the active filtered list.
   */
  cipherCount$: Observable<number> = this._activeCipherList$.pipe(map((ciphers) => ciphers.length));

  /**
   * Every active cipher, before the search and chips narrow it — the chip options describe what
   * the vault holds, not what the search matches.
   */
  activeCiphers$: Observable<PopupCipherViewLike[]> = this._activeCipherList$;

  /**
   * Observable that indicates whether there are no ciphers to show with the current filter.
   */
  noFilteredResults$: Observable<boolean> = this._filteredCipherList$.pipe(
    map((ciphers) => !ciphers.length),
  );

  /**
   * Observable that indicates when the user should see the deactivated org state, i.e. when the
   * selected organization filter is suspended.
   */
  showDeactivatedOrg$: Observable<boolean> = combineLatest([
    this.vaultPopupListFiltersService.filters$.pipe(
      distinctUntilChanged(
        (previous, current) => previous.organization?.id === current.organization?.id,
      ),
    ),
    this.organizations$,
  ]).pipe(
    map(([filters, orgs]) => {
      const selectedOrg = filters.organization;

      // "My vault" is not an organization and can never be suspended.
      if (!selectedOrg || selectedOrg.id === MY_VAULT_ID) {
        return false;
      }

      const org = orgs.find((o) => o.id === selectedOrg.id);
      return org ? !org.enabled : false;
    }),
  );

  /**
   * Observable that contains the list of ciphers that have been deleted.
   */
  deletedCiphers$: Observable<PopupCipherViewLike[]> = this._allDecryptedCiphers$.pipe(
    switchMap((ciphers) =>
      combineLatest([this.organizations$, this.decryptedCollections$]).pipe(
        map(([organizations, collections]) => {
          const orgMap = Object.fromEntries(organizations.map((org) => [org.id, org]));
          const collectionMap = Object.fromEntries(collections.map((col) => [col.id, col]));
          return ciphers
            .filter((c) => CipherViewLikeUtils.isDeleted(c))
            .filter((c) => hasAccessibleOrganization(c, orgMap))
            .map(
              (cipher) =>
                ({
                  ...cipher,
                  collections: cipher.collectionIds?.map(
                    (colId) => collectionMap[colId as CollectionId],
                  ),
                  organization: orgMap[cipher.organizationId as OrganizationId],
                }) as PopupCipherViewLike,
            );
        }),
      ),
    ),
    shareReplay({ refCount: false, bufferSize: 1 }),
  );

  constructor(
    private cipherService: CipherService,
    private vaultSettingsService: VaultSettingsService,
    private vaultPopupListFiltersService: VaultPopupListFiltersService,
    private organizationService: OrganizationService,
    private searchService: SearchService,
    private collectionService: CollectionService,
    private vaultPopupAutofillService: VaultPopupAutofillService,
    private syncService: SyncService,
    private accountService: AccountService,
    private ngZone: NgZone,
    private restrictedItemTypesService: RestrictedItemTypesService,
    private configService: ConfigService,
    private vaultPopupListTableFiltersService: VaultPopupListTableFiltersService,
  ) {
    // Switching the active account must always clear the legacy search text. This service is
    // `providedIn: "root"` and lives through the switch, so manual clearing is necessary.
    // The VFO1 search text is stored per user, so it needs no clearing.
    this.activeUserId$
      .pipe(distinctUntilChanged(), skip(1), takeUntilDestroyed())
      .subscribe(() => this.cachedSearchText.set(""));
  }

  /** Sets the legacy search text, which is held in the popup view cache. */
  applyFilter(newSearchText: string) {
    this.cachedSearchText.set(newSearchText);
  }

  /** Sets the search text for the vault in view, stored per user and vault (VFO1). */
  applyScopedFilter(newSearchText: string) {
    void this.vaultPopupListTableFiltersService.setSearchText(newSearchText);
  }

  /**
   * Sort function for ciphers to be used in the autofill section of the Vault tab.
   * Sorts by type, then by how closely the cipher matches the page (when ranks are given), then by
   * last used date, and finally by name.
   * @private
   */
  private sortCiphersForAutofill(
    a: CipherViewLike,
    b: CipherViewLike,
    aRank: CipherUrlRank = CipherUrlRank.ThisSite,
    bRank: CipherUrlRank = CipherUrlRank.ThisSite,
  ): number {
    const typeOrder = {
      [CipherType.Login]: 1,
      [CipherType.Card]: 2,
      [CipherType.Identity]: 3,
      [CipherType.SecureNote]: 4,
      [CipherType.SshKey]: 5,
    } as Record<CipherType, number>;

    const aType = CipherViewLikeUtils.getType(a);
    const bType = CipherViewLikeUtils.getType(b);

    // Compare types first
    if (typeOrder[aType] < typeOrder[bType]) {
      return -1;
    } else if (typeOrder[aType] > typeOrder[bType]) {
      return 1;
    }

    // Within a type, the cipher saved closest to the page first
    if (aRank !== bRank) {
      return aRank - bRank;
    }

    // Then by last used then name
    return this.cipherService.sortCiphersByLastUsedThenName(a, b);
  }
}

/**
 * Whether the cipher is personal or belongs to an organization the user is still a member of.
 *
 * A sync replaces organizations before ciphers, so after a user is revoked or removed from an
 * organization there is a window where that organization's ciphers are still listed but the
 * organization itself is gone. Those ciphers are no longer accessible and must not be rendered.
 */
const hasAccessibleOrganization = (
  cipher: CipherViewLike,
  orgMap: Record<string, Organization>,
): boolean => !cipher.organizationId || orgMap[cipher.organizationId as OrganizationId] != null;

/**
 * Replaces each restricted row that has a live revealed view with that view. The view keeps the
 * row's collections and organization. It stays the same object, so row components can match it
 * against {@link RevealedCipherService.revealed$}.
 */
const withRevealedViews = (
  ciphers: PopupCipherViewLike[],
  revealed: ReadonlyMap<CipherId, CipherView>,
): PopupCipherViewLike[] =>
  revealed.size === 0
    ? ciphers
    : ciphers.map((cipher) => {
        const view =
          RestrictedCipherPolicy.isRestricted(cipher) && revealed.get(cipher.id as CipherId);
        return view
          ? Object.assign(view, {
              collections: cipher.collections,
              organization: cipher.organization,
            })
          : cipher;
      });

/**
 * Operator that waits until the active account has synced at least once before allowing the source to continue emission.
 * @param syncService
 */
const waitUntilSync = <T>(syncService: SyncService): MonoTypeOperatorFunction<T> => {
  return waitUntil(syncService.activeUserLastSync$().pipe(filter((lastSync) => lastSync != null)));
};
