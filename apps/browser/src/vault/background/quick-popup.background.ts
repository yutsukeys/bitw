import { filter, firstValueFrom, map } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { GlobalStateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { TotpService } from "@bitwarden/common/vault/abstractions/totp.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { buildCipherIcon, CipherIconDetails } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { LockService, LockSource } from "@bitwarden/unlock";

import { AutofillOrchestrator } from "../../autofill/orchestration/abstractions";
import { didFillOccur, shouldAutoCopyTotp } from "../../autofill/orchestration/utils";
import {
  CipherUse,
  FillCipherPolicy,
} from "../../autofill/services/abstractions/fill-cipher-policy";
import {
  CipherUrlRank,
  headingDomainForUrl,
  otherSitesHeadingKey,
  rankCipherDetailForUrl,
} from "../../autofill/utils/cipher-url-rank";
import { BrowserApi } from "../../platform/browser/browser-api";
import { POPUP_ROUTE_HISTORY_KEY } from "../../platform/services/popup-view-cache-background.service";

/** Full-app routes that show the same list as the quick popup. */
const VAULT_LIST_ROUTES = new Set(["", "/", "/tabs/vault", "/tabs/current"]);

/** One vault row of the quick popup. Plain data: it crosses realms (MV2) or the message channel (MV3). */
export type QuickPopupRow = {
  id: string;
  type: CipherType;
  name: string;
  subtitle: string;
  /** The saved host, for a login listed under "Other … sites". */
  host?: string;
  launchUri?: string;
  reprompt: boolean;
  canCopyUsername: boolean;
  canCopyPassword: boolean;
  canCopyTotp: boolean;
  icon: CipherIconDetails;
  /** Lower-cased name, subtitle and websites, for the search box. */
  searchText: string;
};

export type QuickPopupState =
  | { status: "loggedOut" | "locked" }
  /** The popup was closed on another page moments ago; the full app reopens it there. */
  | { status: "resume" }
  | {
      status: "unlocked";
      /** Ranked logins (and cards/identities, if enabled) for the current tab. */
      suggestions: QuickPopupRow[];
      /** Logins saved for other subdomains or ports of the current site. */
      otherSites: QuickPopupRow[];
      /** i18n key and value for the "Other … sites" heading. */
      otherSitesHeading?: { key: string; value: string };
      /** Every usable item, sorted by name. */
      items: QuickPopupRow[];
    };

export type QuickPopupCopyField = "username" | "password" | "totp";

export type QuickPopupDetail = {
  id: string;
  type: CipherType;
  name: string;
  icon: CipherIconDetails;
  username?: string;
  password?: string;
  hasTotp: boolean;
  uris: { uri: string; launchUri?: string }[];
  notes?: string;
  card?: {
    cardholderName?: string;
    brand?: string;
    number?: string;
    expiration?: string;
    code?: string;
  };
  identity?: { fullName?: string; email?: string; phone?: string; username?: string };
  revisionDate?: string;
  canEdit: boolean;
};

/** Says the item needs the master password first; the quick popup hands it to the full popup. */
export type QuickPopupReprompt = { reprompt: true };

type Tab = { id: number; url: string };

/**
 * Serves the quick popup (popup/quick.html): a small page without Angular that shows the vault from
 * the background's decrypted state, so the toolbar popup opens in tens of milliseconds instead of
 * booting the full app. It applies the same rules as the full popup: the same suggestions ranking,
 * the same fill path (`unsafeAutofillTabWithCipher`, as `fillCipherForPopup`), master password
 * reprompt (left to the full popup), copy events and clipboard clearing.
 */
export class QuickPopupBackground {
  constructor(
    private accountService: AccountService,
    private authService: AuthService,
    private cipherService: CipherService,
    private fillCipherPolicy: FillCipherPolicy,
    private autofillOrchestrator: AutofillOrchestrator,
    private domainSettingsService: DomainSettingsService,
    private vaultSettingsService: VaultSettingsService,
    private environmentService: EnvironmentService,
    private restrictedItemTypesService: RestrictedItemTypesService,
    private totpService: TotpService,
    private eventCollectionService: EventCollectionService,
    private lockService: LockService,
    private clearClipboard: (value: string) => Promise<void>,
    private logService: LogService,
    private globalStateProvider: GlobalStateProvider,
  ) {}

  private async userId(): Promise<UserId | undefined> {
    return firstValueFrom(this.accountService.activeAccount$.pipe(map((a) => a?.id)));
  }

  /**
   * True when the full popup was last left on a page other than the vault list and its route
   * history is still kept (it is cleared two minutes after the popup closes). The full app's
   * root route then reopens that page, as it did before the quick popup existed.
   */
  private async resumesElsewhere(): Promise<boolean> {
    const history = await firstValueFrom(
      this.globalStateProvider.get(POPUP_ROUTE_HISTORY_KEY).state$,
    );
    const last = history?.at(-1)?.url;
    if (last == null) {
      return false;
    }
    const path = last.split(/[?#]/)[0];
    return !VAULT_LIST_ROUTES.has(path);
  }

  async state(tab?: Tab): Promise<QuickPopupState> {
    const userId = await this.userId();
    if (userId == null) {
      return { status: "loggedOut" };
    }
    const status = await firstValueFrom(this.authService.authStatusFor$(userId));
    if (status !== AuthenticationStatus.Unlocked) {
      return { status: status === AuthenticationStatus.Locked ? "locked" : "loggedOut" };
    }
    if (await this.resumesElsewhere()) {
      return { status: "resume" };
    }

    const [views, restricted, showFavicons, environment] = await Promise.all([
      firstValueFrom(
        this.cipherService
          .cipherListViewsIncludingRestricted$(userId)
          .pipe(filter((v) => v != null)),
      ),
      firstValueFrom(this.restrictedItemTypesService.restricted$),
      firstValueFrom(this.domainSettingsService.showFavicons$),
      firstValueFrom(this.environmentService.environment$),
    ]);
    const iconsUrl = environment.getIconsUrl() ?? null;
    const active = (views as CipherViewLike[]).filter(
      (c) =>
        !CipherViewLikeUtils.isDeleted(c) &&
        !CipherViewLikeUtils.isArchived(c) &&
        !CipherViewLikeUtils.decryptionFailure(c) &&
        !this.restrictedItemTypesService.isCipherRestricted(c, restricted),
    );

    const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
    const items = active
      .map((c) => this.row(c, iconsUrl, showFavicons))
      .sort((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));

    const suggestions: QuickPopupRow[] = [];
    const otherSites: QuickPopupRow[] = [];
    let otherSitesHeading: { key: string; value: string } | undefined;
    if (tab?.url && /^https?:/i.test(tab.url)) {
      const otherTypes: CipherType[] = [];
      const [showCards, showIdentities, equivalentDomains, defaultMatch] = await Promise.all([
        firstValueFrom(this.vaultSettingsService.showCardsCurrentTab$),
        firstValueFrom(this.vaultSettingsService.showIdentitiesCurrentTab$),
        firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(tab.url)),
        firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
      ]);
      if (showCards) {
        otherTypes.push(CipherType.Card);
      }
      if (showIdentities) {
        otherTypes.push(CipherType.Identity);
      }
      const matches = await this.cipherService.filterCiphersForUrl(active, tab.url, otherTypes);
      const details = new Map(
        matches.map((c) => [
          c,
          rankCipherDetailForUrl(c, tab.url, { equivalentDomains, defaultMatch }),
        ]),
      );
      const rankOf = (c: CipherViewLike) => details.get(c)?.rank ?? CipherUrlRank.ThisSite;
      matches.sort((a, b) => this.compareForAutofill(a, b, rankOf(a), rankOf(b)));
      for (const c of matches) {
        const detail = details.get(c);
        const row = this.row(c, iconsUrl, showFavicons);
        if (detail?.rank === CipherUrlRank.OtherSubdomain) {
          otherSites.push({ ...row, host: detail.host });
        } else {
          suggestions.push(row);
        }
      }
      if (otherSites.length) {
        otherSitesHeading = {
          key: otherSitesHeadingKey(tab.url),
          value: headingDomainForUrl(tab.url),
        };
      }
    }
    return { status: "unlocked", suggestions, otherSites, otherSitesHeading, items };
  }

  /** The same order as the full popup's suggestions: type, then closeness to the page, then last used. */
  private compareForAutofill(
    a: CipherViewLike,
    b: CipherViewLike,
    aRank: CipherUrlRank,
    bRank: CipherUrlRank,
  ): number {
    const order: Partial<Record<CipherType, number>> = {
      [CipherType.Login]: 1,
      [CipherType.Card]: 2,
      [CipherType.Identity]: 3,
      [CipherType.SecureNote]: 4,
      [CipherType.SshKey]: 5,
    };
    const byType =
      (order[CipherViewLikeUtils.getType(a)] ?? 9) - (order[CipherViewLikeUtils.getType(b)] ?? 9);
    if (byType !== 0) {
      return byType;
    }
    if (aRank !== bRank) {
      return aRank - bRank;
    }
    return this.cipherService.sortCiphersByLastUsedThenName(a, b);
  }

  private row(c: CipherViewLike, iconsUrl: string | null, showFavicons: boolean): QuickPopupRow {
    const login = CipherViewLikeUtils.getLogin(c);
    const name = c.name ?? "";
    const subtitle = CipherViewLikeUtils.subtitle(c) ?? "";
    const uris = (login?.uris ?? []).map((u) => u?.uri ?? "").filter(Boolean);
    return {
      id: String(c.id),
      type: CipherViewLikeUtils.getType(c),
      name,
      subtitle,
      launchUri: CipherViewLikeUtils.getLaunchUri(c),
      reprompt: c.reprompt != null && c.reprompt !== CipherRepromptType.None,
      canCopyUsername: CipherViewLikeUtils.hasCopyableValue(c, "username"),
      canCopyPassword: CipherViewLikeUtils.hasCopyableValue(c, "password"),
      canCopyTotp: CipherViewLikeUtils.hasCopyableValue(c, "totp"),
      icon: buildCipherIcon(iconsUrl, c, showFavicons),
      searchText: [name, subtitle, ...uris].join("\n").toLowerCase(),
    };
  }

  /** The full view of one item, for the fill, copy and detail actions. */
  private async cipher(id: string): Promise<CipherView | undefined> {
    const userId = await this.userId();
    if (userId == null) {
      return undefined;
    }
    const [cipher] = await this.fillCipherPolicy.ciphersForIds(userId, [id], CipherUse.UserFill);
    return cipher;
  }

  /**
   * Fills the item into the tab, as the full popup does through `fillCipherForPopup`. Items that
   * need the master password are left to the full popup, which asks for it.
   */
  async fill(
    id: string,
    tab: Tab,
  ): Promise<{ filled: boolean; totp?: string } | QuickPopupReprompt> {
    const cipher = await this.cipher(id);
    if (cipher == null) {
      return { filled: false };
    }
    if (cipher.reprompt !== CipherRepromptType.None) {
      return { reprompt: true };
    }
    // Rehydrate the tab and check its URL has not changed since the popup read it.
    const target = await BrowserApi.getTab(tab.id);
    if (target == null || target.url !== tab.url) {
      return { filled: false };
    }
    // The quick popup is an extension page (checked by the caller), as for `fillCipherForPopup`.
    // eslint-disable-next-line no-restricted-syntax
    const result = await this.autofillOrchestrator.unsafeAutofillTabWithCipher(target, cipher);
    if (!didFillOccur(result)) {
      return { filled: false };
    }
    const userId = await this.userId();
    if (userId != null) {
      await this.cipherService.updateLastUsedDate(id, userId);
    }
    return { filled: true, totp: shouldAutoCopyTotp(result) ? result.totp : undefined };
  }

  /**
   * The value to copy. The page writes it to the clipboard (it has the user gesture) and the
   * background schedules the clipboard clear, as for every copy in the extension.
   */
  async copy(
    id: string,
    field: QuickPopupCopyField,
  ): Promise<{ value?: string } | QuickPopupReprompt> {
    const cipher = await this.cipher(id);
    if (cipher == null) {
      return {};
    }
    if (field !== "username" && cipher.reprompt !== CipherRepromptType.None) {
      return { reprompt: true };
    }
    let value: string | undefined;
    if (field === "username") {
      value = cipher.login?.username ?? undefined;
    } else if (field === "password") {
      value = cipher.login?.password ?? undefined;
      if (value) {
        await this.eventCollectionService.collect(
          EventType.Cipher_ClientCopiedPassword,
          cipher.id,
          false,
          cipher.organizationId,
        );
      }
    } else if (cipher.login?.totp) {
      value = (await firstValueFrom(this.totpService.getCode$(cipher.login.totp)))?.code;
    }
    if (value) {
      this.clearClipboard(value).catch((e) => this.logService.error(e));
    }
    return { value };
  }

  /** The current TOTP code and its period, for the detail view. */
  async totp(id: string): Promise<{ code?: string; period?: number } | QuickPopupReprompt> {
    const cipher = await this.cipher(id);
    if (cipher == null || !cipher.login?.totp) {
      return {};
    }
    if (cipher.reprompt !== CipherRepromptType.None) {
      return { reprompt: true };
    }
    const response = await firstValueFrom(this.totpService.getCode$(cipher.login.totp));
    return { code: response?.code, period: response?.period };
  }

  /** The item's fields for the read-only detail view; items with reprompt go to the full popup. */
  async detail(id: string): Promise<QuickPopupDetail | QuickPopupReprompt | null> {
    const cipher = await this.cipher(id);
    if (cipher == null) {
      return null;
    }
    if (cipher.reprompt !== CipherRepromptType.None) {
      return { reprompt: true };
    }
    const [showFavicons, environment] = await Promise.all([
      firstValueFrom(this.domainSettingsService.showFavicons$),
      firstValueFrom(this.environmentService.environment$),
    ]);
    return {
      id: cipher.id,
      type: cipher.type,
      name: cipher.name ?? "",
      icon: buildCipherIcon(environment.getIconsUrl() ?? null, cipher, showFavicons),
      username: cipher.login?.username ?? undefined,
      password: cipher.login?.password ?? undefined,
      hasTotp: !!cipher.login?.totp,
      uris: (cipher.login?.uris ?? [])
        .filter((u) => !!u.uri)
        .map((u) => ({ uri: u.uri, launchUri: u.canLaunch ? u.launchUri : undefined })),
      notes: cipher.notes ?? undefined,
      card:
        cipher.type === CipherType.Card
          ? {
              cardholderName: cipher.card.cardholderName ?? undefined,
              brand: cipher.card.brand ?? undefined,
              number: cipher.card.number ?? undefined,
              expiration: cipher.card.expiration ?? undefined,
              code: cipher.card.code ?? undefined,
            }
          : undefined,
      identity:
        cipher.type === CipherType.Identity
          ? {
              fullName: cipher.identity.fullName ?? undefined,
              email: cipher.identity.email ?? undefined,
              phone: cipher.identity.phone ?? undefined,
              username: cipher.identity.username ?? undefined,
            }
          : undefined,
      revisionDate: cipher.revisionDate?.toISOString(),
      canEdit: cipher.edit,
    };
  }

  /**
   * Forgets the full popup's route history before the quick popup opens one of its pages. The full
   * app replays that history when it starts, which would otherwise replace the requested page.
   */
  async forgetRoutes(): Promise<void> {
    await this.globalStateProvider.get(POPUP_ROUTE_HISTORY_KEY).update(() => []);
  }

  async lock(): Promise<void> {
    const userId = await this.userId();
    if (userId != null) {
      await this.lockService.lock(userId, LockSource.Manual);
    }
  }

  /** Dispatches a request from the quick popup (an extension page; the caller checks the sender). */
  async handle(msg: {
    op: string;
    tab?: Tab;
    id?: string;
    field?: QuickPopupCopyField;
  }): Promise<unknown> {
    switch (msg.op) {
      case "state":
        return this.state(msg.tab);
      case "fill":
        return msg.id && msg.tab ? this.fill(msg.id, msg.tab) : { filled: false };
      case "copy":
        return msg.id && msg.field ? this.copy(msg.id, msg.field) : {};
      case "totp":
        return msg.id ? this.totp(msg.id) : {};
      case "detail":
        return msg.id ? this.detail(msg.id) : null;
      case "lock":
        return this.lock();
      case "forgetRoutes":
        return this.forgetRoutes();
      default:
        return null;
    }
  }
}
