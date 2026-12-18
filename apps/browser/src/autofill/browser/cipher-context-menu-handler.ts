import { firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { getOptionalUserId } from "@bitwarden/common/auth/services/account.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import { CipherUse, FillCipherPolicy } from "../services/abstractions/fill-cipher-policy";
import { AutofillCipherTypeId } from "../types";
import { CipherUrlRank, rankCipherForUrl, sortByCipherUrlRank } from "../utils/cipher-url-rank";
import { cardSubtitle } from "../utils/locked-card";

import { MainContextMenuHandler } from "./main-context-menu-handler";

export class CipherContextMenuHandler {
  constructor(
    private mainContextMenuHandler: MainContextMenuHandler,
    private authService: AuthService,
    private cipherService: CipherService,
    private accountService: AccountService,
    private fillCipherPolicy: FillCipherPolicy,
    /** When set, logins are listed by page rank (this site first, other subdomains last). */
    private domainSettingsService?: DomainSettingsService,
  ) {}

  async update(url: string, currentUriIsBlocked: boolean = false) {
    if (this.mainContextMenuHandler.initRunning) {
      return;
    }

    const authStatus = await this.authService.getAuthStatus();
    await MainContextMenuHandler.removeAll();
    if (authStatus !== AuthenticationStatus.Unlocked) {
      // Should I pass in the auth status or even have two separate methods for this
      // on MainContextMenuHandler
      await this.mainContextMenuHandler.noAccess();
      return;
    }

    const menuEnabled = await this.mainContextMenuHandler.init();
    if (!menuEnabled) {
      return;
    }

    const activeUserId = await firstValueFrom(
      this.accountService.activeAccount$.pipe(getOptionalUserId),
    );
    if (activeUserId == null) {
      return;
    }

    const ciphers = await this.fillCipherPolicy.ciphersForUrl(
      url,
      activeUserId,
      CipherUse.UserFill,
      {
        includeOtherTypes: [CipherType.Card, CipherType.Identity],
      },
    );
    ciphers.sort((a, b) => this.cipherService.sortCiphersByLastUsedThenName(a, b));
    const orderedCiphers = await this.rankCiphers(ciphers, url);

    const groupedCiphers: Record<AutofillCipherTypeId, CipherView[]> = ciphers.reduce(
      (ciphersByType, cipher) => {
        if (!cipher?.type) {
          return ciphersByType;
        }

        const existingCiphersOfType = ciphersByType[cipher.type as AutofillCipherTypeId] || [];

        return {
          ...ciphersByType,
          [cipher.type]: [...existingCiphersOfType, cipher],
        };
      },
      {
        [CipherType.Login]: [],
        [CipherType.Card]: [],
        [CipherType.Identity]: [],
        // SSH keys are not surfaced in the right-click context menu yet, but the grouping
        // record must cover every AutofillCipherTypeId.
        [CipherType.SshKey]: [],
      },
    );

    if (groupedCiphers[CipherType.Login].length === 0) {
      await this.mainContextMenuHandler.noLogins();
    }

    if (groupedCiphers[CipherType.Identity].length === 0) {
      await this.mainContextMenuHandler.noIdentities();
    }

    if (groupedCiphers[CipherType.Card].length === 0) {
      await this.mainContextMenuHandler.noCards();
    }

    for (const cipher of orderedCiphers) {
      await this.updateForCipher(cipher);
    }

    if (currentUriIsBlocked) {
      await this.mainContextMenuHandler.removeBlockedUriMenuItems();
    }
  }

  /** Orders already sorted ciphers by page rank, keeping their order within a rank. */
  private async rankCiphers(ciphers: CipherView[], url: string): Promise<CipherView[]> {
    if (!this.domainSettingsService) {
      return ciphers;
    }
    const [equivalentDomains, defaultMatch] = await Promise.all([
      firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(url)),
      firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
    ]);
    return sortByCipherUrlRank(ciphers, (cipher) =>
      cipher == null
        ? CipherUrlRank.ThisSite
        : rankCipherForUrl(cipher, url, equivalentDomains, defaultMatch),
    );
  }

  private async updateForCipher(cipher: CipherView) {
    if (
      cipher == null ||
      !new Set([CipherType.Login, CipherType.Card, CipherType.Identity] as CipherType[]).has(
        cipher.type,
      )
    ) {
      return;
    }

    const { name, subtitle } = CipherViewLikeUtils.rowLabel(cipher);
    let title = name;
    if (cipher.type === CipherType.Login && subtitle) {
      title += ` (${subtitle})`;
    }

    const cardTitle = cipher.type === CipherType.Card ? cardSubtitle(cipher) : undefined;
    if (cardTitle) {
      title += ` ${cardTitle}`;
    }

    await this.mainContextMenuHandler.loadOptions(title, cipher.id, cipher);
  }
}
