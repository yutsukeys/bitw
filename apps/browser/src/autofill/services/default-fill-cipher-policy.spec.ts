import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom, of, Subject, toArray } from "rxjs";

import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";
import { CipherId, UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { LocalData } from "@bitwarden/common/vault/models/data/local.data";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";

import { CipherUse } from "./abstractions/fill-cipher-policy";
import { DefaultFillCipherPolicy } from "./default-fill-cipher-policy";

describe("DefaultFillCipherPolicy", () => {
  const userId = "user-id" as UserId;
  const url = "https://example.com";

  let cipherService: MockProxy<CipherService>;
  let policy: DefaultFillCipherPolicy;

  const view = (id: string) => Object.assign(new CipherView(), { id });

  beforeEach(() => {
    cipherService = mock<CipherService>();
    policy = new DefaultFillCipherPolicy(cipherService);
  });

  it("emits changed$ after each decryption and not while decryption is in progress", async () => {
    const listViews$ = new Subject<CipherView[] | null>();
    cipherService.cipherListViews$.mockReturnValue(listViews$);

    const emitted = firstValueFrom(policy.changed$(userId).pipe(toArray()));
    listViews$.next([view("a")]);
    listViews$.next(null);
    listViews$.next([view("b")]);
    listViews$.complete();

    expect(await emitted).toEqual([undefined, undefined]);
    expect(cipherService.cipherListViews$).toHaveBeenCalledWith(userId);
  });

  it("watches list views for changed$, so the background never decrypts the whole vault", () => {
    cipherService.cipherListViews$.mockReturnValue(new Subject<CipherView[] | null>());

    policy.changed$(userId).subscribe();

    expect(cipherService.cipherViews$).not.toHaveBeenCalled();
  });

  it.each(Object.values(CipherUse))("returns the stored ciphers for %s", async (use) => {
    const stored = [view("stored")];
    cipherService.getAllDecrypted.mockResolvedValue(stored);

    expect(await policy.ciphers(userId, use)).toBe(stored);
  });

  it("decrypts only the requested ids", async () => {
    const stored = [view("a")];
    cipherService.getAllDecryptedForIds.mockResolvedValue(stored);

    expect(await policy.ciphersForIds(userId, ["a"], CipherUse.UserFill)).toBe(stored);
    expect(cipherService.getAllDecryptedForIds).toHaveBeenCalledWith(userId, ["a"]);
    expect(cipherService.getAllDecrypted).not.toHaveBeenCalled();
  });

  it("passes the URL options to the stored lookup", async () => {
    const stored = [view("stored")];
    cipherService.getAllDecryptedForUrl.mockResolvedValue(stored);

    const ciphers = await policy.ciphersForUrl(url, userId, CipherUse.AutomaticFill, {
      includeOtherTypes: [CipherType.Card],
      defaultMatch: UriMatchStrategy.Host,
    });

    expect(ciphers).toBe(stored);
    expect(cipherService.getAllDecryptedForUrl).toHaveBeenCalledWith(
      url,
      userId,
      [CipherType.Card],
      UriMatchStrategy.Host,
    );
  });

  it.each([
    ["lastLaunchedForUrl", "getLastLaunchedForUrl"],
    ["lastUsedForUrl", "getLastUsedForUrl"],
  ] as const)("%s returns undefined for no match", async (method, delegate) => {
    cipherService[delegate].mockResolvedValue(null);

    expect(await policy[method](url, userId, true)).toBeUndefined();
    expect(cipherService[delegate]).toHaveBeenCalledWith(url, userId, true);
  });

  it("returns the next cipher of the stored rotation", async () => {
    const next = view("next");
    cipherService.getNextCipherForUrl.mockResolvedValue(next);

    expect(await policy.nextCipherForUrl(url, userId)).toBe(next);
  });

  it("returns undefined when the stored rotation is empty", async () => {
    cipherService.getNextCipherForUrl.mockResolvedValue(null);

    expect(await policy.nextCipherForUrl(url, userId)).toBeUndefined();
  });

  it.each([
    ["nextCardCipher", "getNextCardCipher"],
    ["nextIdentityCipher", "getNextIdentityCipher"],
  ] as const)("%s returns the next cipher of the stored rotation", async (method, delegate) => {
    const next = view("next");
    cipherService[delegate].mockResolvedValue(next);

    expect(await policy[method](userId)).toBe(next);
    expect(cipherService[delegate]).toHaveBeenCalledWith(userId);
  });

  it.each([
    ["nextCardCipher", "getNextCardCipher"],
    ["nextIdentityCipher", "getNextIdentityCipher"],
  ] as const)(
    "%s returns undefined when the stored rotation is empty",
    async (method, delegate) => {
      cipherService[delegate].mockResolvedValue(null);

      expect(await policy[method](userId)).toBeUndefined();
    },
  );

  it("advances the stored rotation", () => {
    policy.advanceRotation(url);

    expect(cipherService.updateLastUsedIndexForUrl).toHaveBeenCalledWith(url);
  });

  it("always offers to save", async () => {
    expect(await policy.canOfferSave({ uri: url, username: "user" }, userId)).toBe(true);
  });

  describe("with page ranking", () => {
    const page = "http://vault.lvh.me:8811/login";

    let domainSettingsService: MockProxy<DomainSettingsService>;
    let autofillSettingsService: MockProxy<AutofillSettingsServiceAbstraction>;
    let localData: Record<CipherId, LocalData>;
    let pageLoadDefault$: BehaviorSubject<boolean>;

    /** A login saved for `uri`, with optional last-used / last-launched times. */
    const login = (
      id: string,
      uri: string,
      { used, launched, pageLoad }: { used?: number; launched?: number; pageLoad?: boolean } = {},
    ) => {
      const cipher = Object.assign(new CipherView(), { id, name: id, type: CipherType.Login });
      cipher.login = new LoginView();
      const uriView = new LoginUriView();
      uriView.uri = uri;
      cipher.login.uris = [uriView];
      cipher.login.autofillOnPageLoad = pageLoad;
      localData[id as CipherId] = { lastUsedDate: used, lastLaunched: launched };
      return cipher;
    };

    beforeEach(() => {
      localData = {};
      pageLoadDefault$ = new BehaviorSubject(true);
      domainSettingsService = mock<DomainSettingsService>();
      domainSettingsService.getUrlEquivalentDomains.mockReturnValue(of(new Set<string>()));
      domainSettingsService.resolvedDefaultUriMatchStrategy$ = of(
        UriMatchStrategy.Domain as UriMatchStrategySetting,
      );
      autofillSettingsService = mock<AutofillSettingsServiceAbstraction>();
      autofillSettingsService.autofillOnPageLoadDefault$ = pageLoadDefault$;
      cipherService.localData$.mockImplementation(() => of(localData));
      cipherService.sortCiphersByLastUsed.mockImplementation(
        (a, b) => Number(b.localData?.lastUsedDate ?? 0) - Number(a.localData?.lastUsedDate ?? 0),
      );
      policy = new DefaultFillCipherPolicy(cipherService, {
        domainSettingsService,
        autofillSettingsService,
      });
    });

    const stored = (...ciphers: CipherView[]) =>
      cipherService.getAllDecryptedForUrl.mockResolvedValue(ciphers);

    describe("page load", () => {
      it("fills this site's login over a more recently used sibling", async () => {
        stored(
          login("drop", "http://drop.lvh.me:8811/", { used: 300 }),
          login("vault", "http://vault.lvh.me:8811/", { used: 100 }),
          login("apex", "http://lvh.me:8811/", { used: 200 }),
        );

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("vault");
      });

      it("falls back to the parent domain, never to a sibling", async () => {
        stored(
          login("drop", "http://drop.lvh.me:8811/", { used: 300 }),
          login("apex", "http://lvh.me:8811/", { used: 100 }),
        );

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("apex");
      });

      it("fills nothing when only other subdomains match", async () => {
        stored(login("drop", "http://drop.lvh.me:8811/", { used: 300, launched: 400 }));

        expect(await policy.lastUsedForUrl(page, userId, true)).toBeUndefined();
        expect(await policy.lastLaunchedForUrl(page, userId, true)).toBeUndefined();
      });

      it("takes the launched login only from the best rank", async () => {
        stored(
          login("vault", "http://vault.lvh.me:8811/", { used: 100 }),
          login("apex", "http://lvh.me:8811/", { launched: 999 }),
          login("vault2", "http://vault.lvh.me/", { launched: 500 }),
        );

        expect((await policy.lastLaunchedForUrl(page, userId, true))?.id).toBe("vault2");
      });

      it("reads local data fresh, not from the decrypted views", async () => {
        const vault = login("vault", "http://vault.lvh.me:8811/");
        const other = login("other", "http://vault.lvh.me:8811/");
        stored(vault, other);
        localData["other" as CipherId] = { lastUsedDate: 5 };

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("other");
      });

      it("fills nothing when two logins for the site were never used", async () => {
        stored(
          login("a", "http://vault.lvh.me:8811/"),
          login("b", "http://vault.lvh.me:8811/"),
          login("apex", "http://lvh.me:8811/", { used: 100 }),
        );

        expect(await policy.lastUsedForUrl(page, userId, true)).toBeUndefined();
      });

      it("fills the only login for the site even if it was never used", async () => {
        stored(login("a", "http://vault.lvh.me:8811/"));

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("a");
      });

      it("applies the per-login setting within the best rank", async () => {
        pageLoadDefault$.next(false);
        stored(
          login("off", "http://vault.lvh.me:8811/", { used: 300 }),
          login("on", "http://vault.lvh.me:8811/", { used: 100, pageLoad: true }),
          login("apex", "http://lvh.me:8811/", { used: 500, pageLoad: true }),
        );

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("on");
      });

      it("does not reach a lower rank when the best rank's logins are turned off", async () => {
        stored(
          login("vault", "http://vault.lvh.me:8811/", { used: 300, pageLoad: false }),
          login("apex", "http://lvh.me:8811/", { used: 100, pageLoad: true }),
        );

        expect(await policy.lastUsedForUrl(page, userId, true)).toBeUndefined();
      });

      it("ranks equivalent domains above siblings", async () => {
        domainSettingsService.getUrlEquivalentDomains.mockReturnValue(
          of(new Set(["lvh.me", "example.org"])),
        );
        stored(
          login("drop", "http://drop.lvh.me:8811/", { used: 300 }),
          login("equivalent", "https://example.org/", { used: 100 }),
        );

        expect((await policy.lastUsedForUrl(page, userId, true))?.id).toBe("equivalent");
      });

      it("keeps the CipherService lookup for auto-submit (not page load)", async () => {
        const last = view("last");
        cipherService.getLastUsedForUrl.mockResolvedValue(last);

        expect(await policy.lastUsedForUrl(page, userId, false)).toBe(last);
        expect(cipherService.getAllDecryptedForUrl).not.toHaveBeenCalled();
      });
    });

    describe("keyboard shortcut rotation", () => {
      it("rotates from this site to other subdomains", async () => {
        stored(
          login("drop", "http://drop.lvh.me:8811/", { used: 300 }),
          login("vault", "http://vault.lvh.me:8811/", { used: 100 }),
          login("apex", "http://lvh.me:8811/", { used: 200 }),
        );

        const picked: string[] = [];
        for (let i = 0; i < 4; i++) {
          picked.push((await policy.nextCipherForUrl(page, userId))!.id);
          policy.advanceRotation(page);
        }

        expect(picked).toEqual(["vault", "apex", "drop", "vault"]);
        expect(cipherService.getNextCipherForUrl).not.toHaveBeenCalled();
      });

      it("returns undefined when nothing matches", async () => {
        stored();

        expect(await policy.nextCipherForUrl(page, userId)).toBeUndefined();
      });
    });
  });
});
