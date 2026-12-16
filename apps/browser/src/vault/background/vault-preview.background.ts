import { filter, firstValueFrom, map } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { isUrlInList } from "@bitwarden/common/autofill/utils";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { GlobalStateProvider, StateProvider } from "@bitwarden/common/platform/state";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { buildCipherIcon } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import {
  CIPHER_MENU_ITEMS,
  DIALOG_CIPHER_MENU_ITEMS,
} from "@bitwarden/common/vault/types/cipher-menu-items";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { COPY_BUTTON } from "@bitwarden/vault";

import {
  CipherUrlRank,
  headingDomainForUrl,
  otherSitesHeadingKey,
  rankCipherDetailForUrl,
} from "../../autofill/utils/cipher-url-rank";
import {
  POPUP_ROUTE_HISTORY_KEY,
  POPUP_VIEW_CACHE_KEY,
} from "../../platform/services/popup-view-cache-background.service";
import { PASSKEY_FILTER, TypeFilter, withPasskeyTab } from "../passkey-filter";
import { VAULT_AUTOFILL_SIMPLIFIED_ICON_KEY } from "../services/simplified-autofill-info.state";
import { INITIAL_OPEN, SECTION_OPEN_KEY } from "../services/vault-popup-section.state";
import type {
  VaultPreview,
  VaultPreviewIcon,
  VaultPreviewRow,
  VaultPreviewSection,
} from "../vault-preview.types";

/** Full-popup routes that open on the vault list. */
const VAULT_LIST_ROUTES = new Set(["", "/", "/tabs/vault", "/tabs/current"]);

/** Rows of "All items" the preview gets: more than fit the popup, far fewer than a large vault. */
const PREVIEW_ALL_ITEMS_ROWS = 40;

/** The keys of the strings the preview shows, as the vault tab translates them. */
const PREVIEW_STRING_KEYS = [
  "vault",
  "add",
  "manageItems",
  "lockNow",
  "search",
  "type",
  "all",
  "generator",
  "settings",
  "openSimplifiedAutofillPopover",
  "autofillSuggestionsTip",
  "fill",
  "copy",
  "moreOptionsLabelNoPlaceholder",
  "launchWebsite",
] as const;

type Tab = { url?: string };

/**
 * Draws nothing itself: it gives the toolbar popup what it needs to show the vault list the moment
 * it opens, before the full app has started (see `vault-preview.ts`). The values are computed the
 * way the vault tab computes them (`VaultPopupItemsService`, `VaultListItemsContainerComponent`)
 * from the same list views, so the app's own page replaces the preview without a visible change.
 * Whenever the vault tab would show something the preview cannot, `show` is false and the popup
 * opens as it always did.
 */
export class VaultPreviewBackground {
  /** Called each time the toolbar popup opens on the vault and asks for its preview. */
  onPopupOpened?: () => void;

  constructor(
    private accountService: AccountService,
    private authService: AuthService,
    private cipherService: CipherService,
    private restrictedItemTypesService: RestrictedItemTypesService,
    private organizationService: OrganizationService,
    private domainSettingsService: DomainSettingsService,
    private vaultSettingsService: VaultSettingsService,
    private environmentService: EnvironmentService,
    private configService: ConfigService,
    private i18nService: I18nService,
    private globalStateProvider: GlobalStateProvider,
    private stateProvider: StateProvider,
  ) {}

  async preview(tab?: Tab): Promise<VaultPreview> {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(map((a) => a?.id)));
    if (userId == null) {
      return { show: false };
    }
    const status = await firstValueFrom(this.authService.authStatusFor$(userId));
    if (status !== AuthenticationStatus.Unlocked || !(await this.opensOnPlainVaultList())) {
      return { show: false };
    }

    const [listViews, failed, restricted, organizations] = await Promise.all([
      firstValueFrom(
        this.cipherService
          .cipherListViewsIncludingRestricted$(userId)
          .pipe(filter((views) => views != null)),
      ),
      firstValueFrom(this.cipherService.failedToDecryptCiphers$(userId)),
      firstValueFrom(this.restrictedItemTypesService.restricted$),
      firstValueFrom(this.organizationService.organizations$(userId)),
    ]);
    // The header gains organization filters, and rows organization badges.
    if (organizations.length > 0) {
      return { show: false };
    }

    // `VaultPopupItemsService`: failed items first, restricted types and inaccessible
    // organizations out, deleted and archived out. With no search and no filter that is the list.
    const all = [...(failed ?? []), ...(listViews as CipherViewLike[])].filter(
      (c) =>
        !this.restrictedItemTypesService.isCipherRestricted(c, restricted) &&
        !CipherViewLikeUtils.isDeleted(c) &&
        !CipherViewLikeUtils.isArchived(c) &&
        c.organizationId == null,
    );
    // An empty vault shows its own page.
    if (all.length === 0) {
      return { show: false };
    }

    const [showFavicons, environment, newItemTypes, iconState] = await Promise.all([
      firstValueFrom(this.domainSettingsService.showFavicons$),
      firstValueFrom(this.environmentService.environment$),
      firstValueFrom(this.configService.getFeatureFlag$(FeatureFlag.PM32009NewItemTypes)),
      firstValueFrom(this.stateProvider.getUser(userId, VAULT_AUTOFILL_SIMPLIFIED_ICON_KEY).state$),
    ]);
    const iconsUrl = environment.getIconsUrl() ?? null;
    const t = (key: string, ...subs: string[]) => this.i18nService.t(key, ...subs);

    const ranked = await this.autofillRanked(all, tab?.url);
    // On a blocked site the section is titled "Suggested items" and rows open, not fill.
    if (ranked.blocked) {
      return { show: false };
    }
    const row = (c: CipherViewLike, fill: boolean, host?: string): VaultPreviewRow => {
      const name = c.name ?? "";
      const login = CipherViewLikeUtils.getLogin(c);
      const username = login?.username;
      const base = CipherViewLikeUtils.subtitle(c, this.i18nService) ?? "";
      return {
        id: String(c.id),
        name,
        subtitle: host ? (base ? `${base} · ${host}` : host) : base,
        // A click opens the item in every list; suggestions add their own "Fill" button.
        title:
          username != null ? t("viewItemTitleWithField", name, username) : t("viewItemTitle", name),
        fillTitle: fill ? t("autofillTitle", name) : undefined,
        icon: previewIcon(buildCipherIcon(iconsUrl, c, showFavicons)),
        launch: !fill && CipherViewLikeUtils.canLaunch(c),
        copyable: this.copyable(c),
        attachments: CipherViewLikeUtils.hasAttachments(c),
      };
    };

    const suggestionRows = ranked.suggestions.map((c) => ({ c, r: row(c, true) }));
    const strings = Object.fromEntries(PREVIEW_STRING_KEYS.map((k) => [k, t(k)])) as Record<
      (typeof PREVIEW_STRING_KEYS)[number],
      string
    >;
    const menuItems = newItemTypes ? DIALOG_CIPHER_MENU_ITEMS : CIPHER_MENU_ITEMS;

    return {
      show: true,
      strings,
      // `VaultPopupListFiltersService.cipherTypes$`: a restricted type stays while some
      // organization still lets the user view it.
      types: withPasskeyTab<{ type: TypeFilter; labelKey: string }>(
        menuItems.filter((item) => {
          const restriction = restricted.find((r) => r.cipherType === item.type);
          return !restriction || restriction.allowViewOrgIds.length > 0;
        }),
        { type: PASSKEY_FILTER, labelKey: "typePasskey" },
      ).map((item) => ({ type: item.type, label: t(item.labelKey) })),
      suggestions: {
        title: t("autofillSuggestions"),
        count: suggestionRows.length,
        // `AutofillVaultListItemsComponent.showEmptyAutofillTip$` (no filter, popup allows autofill).
        tip: !ranked.suggestions.some((c) => CipherViewLikeUtils.getType(c) === CipherType.Login),
        info: suggestionRows.length > 0 && !iconState?.hasDismissed,
        groups: this.groupByType(suggestionRows, t),
      },
      otherSites:
        ranked.otherSites.length > 0
          ? {
              title: t(ranked.headingKey, ranked.domain ?? ""),
              count: ranked.otherSites.length,
              groups: [{ rows: ranked.otherSites.map((c) => row(c, true, ranked.hosts.get(c))) }],
            }
          : undefined,
      allItems: {
        title: t("allItems"),
        count: all.length,
        // The list is virtual: the page draws only the rows near the top, so only those are sent.
        groups: [
          {
            rows: all.slice(0, PREVIEW_ALL_ITEMS_ROWS).map((c) => row(c, false)),
            total: all.length,
          },
        ],
      },
    };
  }

  /**
   * False when the vault tab would not open on its plain list: the popup resumes another page, the
   * search or a filter was kept, quick copy buttons are shown or "All items" is collapsed.
   */
  private async opensOnPlainVaultList(): Promise<boolean> {
    const [history, viewCache, copyButtons, sections] = await Promise.all([
      firstValueFrom(this.globalStateProvider.get(POPUP_ROUTE_HISTORY_KEY).state$),
      firstValueFrom(this.globalStateProvider.get(POPUP_VIEW_CACHE_KEY).state$),
      firstValueFrom(this.globalStateProvider.get(COPY_BUTTON).state$),
      firstValueFrom(this.globalStateProvider.get(SECTION_OPEN_KEY).state$),
    ]);
    const last = history?.at(-1)?.url;
    if (last != null && !VAULT_LIST_ROUTES.has(last.split(/[?#]/)[0])) {
      return false;
    }
    const cached = (key: string) => viewCache?.[key]?.value;
    const search = cached("vault-search-text");
    if (search != null && JSON.parse(search) !== "") {
      return false;
    }
    const filters = cached("vault-filters");
    if (filters != null && Object.values(JSON.parse(filters) ?? {}).some((v) => v != null)) {
      return false;
    }
    return copyButtons !== "quick" && (sections ?? INITIAL_OPEN).allItems;
  }

  /** `VaultPopupItemsService._autofillCiphersByRank$` and `sortCiphersForAutofill`. */
  private async autofillRanked(ciphers: CipherViewLike[], url?: string) {
    const none = {
      blocked: false,
      suggestions: [] as CipherViewLike[],
      otherSites: [] as CipherViewLike[],
      hosts: new Map<CipherViewLike, string>(),
      domain: undefined as string | undefined,
      headingKey: "otherSitesOnDomain" as string,
    };
    if (!url) {
      return none;
    }
    const [showCards, showIdentities, equivalentDomains, defaultMatch, blockedUris] =
      await Promise.all([
        firstValueFrom(this.vaultSettingsService.showCardsCurrentTab$),
        firstValueFrom(this.vaultSettingsService.showIdentitiesCurrentTab$),
        firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(url)),
        firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
        firstValueFrom(this.domainSettingsService.blockedInteractionsUris$),
      ]);
    const blocked = isUrlInList(url, blockedUris);
    const otherTypes = [
      ...(showCards ? [CipherType.Card] : []),
      ...(showIdentities ? [CipherType.Identity] : []),
    ];
    const matches = await this.cipherService.filterCiphersForUrl(ciphers, url, otherTypes);
    const details = new Map(
      matches.map((c) => [c, rankCipherDetailForUrl(c, url, { equivalentDomains, defaultMatch })]),
    );
    const rankOf = (c: CipherViewLike) => details.get(c)?.rank ?? CipherUrlRank.ThisSite;
    const typeOrder: Partial<Record<CipherType, number>> = {
      [CipherType.Login]: 1,
      [CipherType.Card]: 2,
      [CipherType.Identity]: 3,
      [CipherType.SecureNote]: 4,
      [CipherType.SshKey]: 5,
    };
    const sorted = matches.sort((a, b) => {
      const byType =
        (typeOrder[CipherViewLikeUtils.getType(a)] ?? 0) -
        (typeOrder[CipherViewLikeUtils.getType(b)] ?? 0);
      if (byType !== 0) {
        return byType;
      }
      if (rankOf(a) !== rankOf(b)) {
        return rankOf(a) - rankOf(b);
      }
      return this.cipherService.sortCiphersByLastUsedThenName(a, b);
    });
    const otherSites = sorted.filter((c) => rankOf(c) === CipherUrlRank.OtherSubdomain);
    const hosts = new Map<CipherViewLike, string>();
    for (const c of otherSites) {
      const host = details.get(c)?.host;
      if (host) {
        hosts.set(c, host);
      }
    }
    return {
      blocked,
      suggestions: sorted.filter((c) => rankOf(c) !== CipherUrlRank.OtherSubdomain),
      otherSites,
      hosts,
      domain: headingDomainForUrl(url),
      headingKey: otherSitesHeadingKey(url) as string,
    };
  }

  /** `VaultListItemsContainerComponent.cipherGroups`: in order of first appearance. */
  private groupByType(
    rows: { c: CipherViewLike; r: VaultPreviewRow }[],
    t: (key: string) => string,
  ): VaultPreviewSection["groups"] {
    const groups = new Map<string, VaultPreviewRow[]>();
    for (const { c, r } of rows) {
      const type = CipherViewLikeUtils.getType(c);
      const key =
        type === CipherType.Card ? "cards" : type === CipherType.Identity ? "identities" : "all";
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups].map(([key, groupRows]) => ({
      label: key === "all" ? undefined : t(key),
      rows: groupRows,
    }));
  }

  /** Whether `VaultItemCopyActionsComponent` would offer anything to copy for the item. */
  private copyable(c: CipherViewLike): boolean {
    const has = (field: Parameters<typeof CipherViewLikeUtils.hasCopyableValue>[1]) =>
      CipherViewLikeUtils.hasCopyableValue(c, field);
    switch (CipherViewLikeUtils.getType(c)) {
      case CipherType.Login:
        return has("username") || (c.viewPassword && has("password")) || has("totp");
      case CipherType.Card:
        return has("cardNumber") || has("securityCode");
      case CipherType.Identity:
        return has("address") || has("email") || has("username") || has("phone");
      case CipherType.SecureNote:
        return has("secureNote");
      case CipherType.SshKey:
        return has("privateKey") || has("publicKey") || has("keyFingerprint");
      default:
        return true;
    }
  }

  /** Answers the popup (an extension page; the message route checks the sender). */
  async handle(msg: { tab?: Tab }): Promise<VaultPreview> {
    this.onPopupOpened?.();
    try {
      return await this.preview(msg.tab);
    } catch {
      return { show: false };
    }
  }
}

/** The icon parts the preview draws; the favicon only when it is a web address. */
function previewIcon(details: {
  imageEnabled: boolean;
  image?: string | null;
  icon?: string;
}): VaultPreviewIcon {
  const image = details.image != null && /^https?:\/\//i.test(details.image) ? details.image : null;
  return { imageEnabled: details.imageEnabled, image, icon: details.icon ?? "bwi-globe" };
}

export type { VaultPreview };
