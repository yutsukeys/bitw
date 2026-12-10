import { filter, firstValueFrom, map, Observable } from "rxjs";

import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { UriMatchStrategySetting } from "@bitwarden/common/models/domain/domain-service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { SortedCiphersCache } from "@bitwarden/common/vault/models/domain/sorted-ciphers-cache";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { hydrateCiphersWithLocalData } from "@bitwarden/common/vault/utils/hydrate-ciphers-with-local-data";

import {
  automaticFillCandidates,
  CipherUrlRank,
  lastLaunchedCandidate,
  lastUsedCandidate,
  rankCipherForUrl,
  sortByCipherUrlRank,
} from "../utils/cipher-url-rank";

import { CipherUse, FillCipherPolicy, SaveCandidate } from "./abstractions/fill-cipher-policy";

/** The services a policy needs to rank ciphers by how closely they belong to the page. */
export type FillCipherRanking = {
  domainSettingsService: DomainSettingsService;
  autofillSettingsService: AutofillSettingsServiceAbstraction;
};

/**
 * Gives every use the stored ciphers from {@link CipherService}.
 *
 * With `ranking`, the URL lookups that pick a cipher on their own follow the page rank of
 * `cipher-url-rank.ts`: a page-load fill takes only the best rank among 1-3 (never a login saved
 * for another subdomain), and the keyboard shortcut rotation runs from rank 1 to rank 4. Without
 * it, they keep the CipherService order (last used).
 */
export class DefaultFillCipherPolicy implements FillCipherPolicy {
  /** The ranked keyboard shortcut rotations, keyed by URL. Kept in the order they were added. */
  private readonly rankedRotation = new SortedCiphersCache(() => 0);

  constructor(
    protected readonly cipherService: CipherService,
    private readonly ranking?: FillCipherRanking,
  ) {}

  /**
   * Emits after each decryption, so a lookup that follows reads the new ciphers. Watches list
   * views: the background subscribes for as long as the vault is unlocked, and full views would
   * keep the whole vault decrypted in memory.
   */
  changed$(userId: UserId): Observable<void> {
    return this.cipherService.cipherListViews$(userId).pipe(
      filter((views) => views != null),
      map((): void => undefined),
    );
  }

  ciphers(userId: UserId, use: CipherUse): Promise<CipherView[]> {
    return this.cipherService.getAllDecrypted(userId);
  }

  ciphersForIds(userId: UserId, ids: string[], use: CipherUse): Promise<CipherView[]> {
    return this.cipherService.getAllDecryptedForIds(userId, ids);
  }

  ciphersForUrl(
    url: string,
    userId: UserId,
    use: CipherUse,
    options?: { includeOtherTypes?: CipherType[]; defaultMatch?: UriMatchStrategySetting },
  ): Promise<CipherView[]> {
    return this.cipherService.getAllDecryptedForUrl(
      url,
      userId,
      options?.includeOtherTypes,
      options?.defaultMatch,
    );
  }

  async lastLaunchedForUrl(
    url: string,
    userId: UserId,
    autofillOnPageLoad: boolean,
  ): Promise<CipherView | undefined> {
    if (this.ranking && autofillOnPageLoad) {
      return lastLaunchedCandidate(await this.pageLoadCandidates(url, userId, this.ranking));
    }
    return (
      (await this.cipherService.getLastLaunchedForUrl(url, userId, autofillOnPageLoad)) ?? undefined
    );
  }

  async lastUsedForUrl(
    url: string,
    userId: UserId,
    autofillOnPageLoad: boolean,
  ): Promise<CipherView | undefined> {
    if (this.ranking && autofillOnPageLoad) {
      return lastUsedCandidate(await this.pageLoadCandidates(url, userId, this.ranking));
    }
    return (
      (await this.cipherService.getLastUsedForUrl(url, userId, autofillOnPageLoad)) ?? undefined
    );
  }

  async nextCipherForUrl(url: string, userId: UserId): Promise<CipherView | undefined> {
    if (!this.ranking) {
      return (await this.cipherService.getNextCipherForUrl(url, userId)) ?? undefined;
    }
    if (!this.rankedRotation.isCached(url)) {
      const ranked = await this.rankedCiphersForUrl(url, userId, this.ranking);
      if (ranked.length === 0) {
        return undefined;
      }
      this.rankedRotation.addCiphers(
        url,
        ranked.map(({ cipher }) => cipher),
      );
    }
    return this.rankedRotation.getNext(url) ?? undefined;
  }

  async nextCardCipher(userId: UserId): Promise<CipherView | undefined> {
    return (await this.cipherService.getNextCardCipher(userId)) ?? undefined;
  }

  async nextIdentityCipher(userId: UserId): Promise<CipherView | undefined> {
    return (await this.cipherService.getNextIdentityCipher(userId)) ?? undefined;
  }

  advanceRotation(url: string): void {
    this.cipherService.updateLastUsedIndexForUrl(url);
    this.rankedRotation.updateLastUsedIndex(url);
  }

  async canOfferSave(form: SaveCandidate, userId: UserId): Promise<boolean> {
    return true;
  }

  /**
   * The stored ciphers for the URL with their rank, ordered by rank, then last used (the
   * CipherService order within a rank). Local data is re-read, because a launch or fill may have
   * changed it after the last decryption.
   */
  private async rankedCiphersForUrl(
    url: string,
    userId: UserId,
    ranking: FillCipherRanking,
  ): Promise<{ cipher: CipherView; rank: CipherUrlRank }[]> {
    const ciphers = (await this.cipherService.getAllDecryptedForUrl(url, userId)) ?? [];
    if (ciphers.length === 0) {
      return [];
    }
    const [localData, equivalentDomains, defaultMatch] = await Promise.all([
      firstValueFrom(this.cipherService.localData$(userId)),
      firstValueFrom(ranking.domainSettingsService.getUrlEquivalentDomains(url)),
      firstValueFrom(ranking.domainSettingsService.resolvedDefaultUriMatchStrategy$),
    ]);
    const ranked = hydrateCiphersWithLocalData(ciphers, localData).map((cipher) => ({
      cipher,
      rank: rankCipherForUrl(cipher, url, equivalentDomains, defaultMatch),
    }));
    return sortByCipherUrlRank(
      ranked.sort((a, b) => this.cipherService.sortCiphersByLastUsed(a.cipher, b.cipher)),
      ({ rank }) => rank,
    );
  }

  /**
   * The logins a page-load fill may choose from: the best rank among 1-3 that has any login, then
   * only those that allow autofill on page load (their own setting, else the default).
   */
  private async pageLoadCandidates(
    url: string,
    userId: UserId,
    ranking: FillCipherRanking,
  ): Promise<CipherView[]> {
    const ranked = (await this.rankedCiphersForUrl(url, userId, ranking)).filter(
      ({ cipher }) => cipher.type === CipherType.Login && cipher.login != null,
    );
    const best = automaticFillCandidates(ranked);
    if (best.length === 0) {
      return [];
    }
    const pageLoadDefault = await firstValueFrom(
      ranking.autofillSettingsService.autofillOnPageLoadDefault$,
    );
    return best.filter(
      (cipher) =>
        cipher.login.autofillOnPageLoad === true ||
        (cipher.login.autofillOnPageLoad == null && pageLoadDefault !== false),
    );
  }
}
