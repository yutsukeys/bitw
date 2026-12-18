import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { OrganizationService } from "@bitwarden/common/admin-console/abstractions/organization/organization.service.abstraction";
import { Organization } from "@bitwarden/common/admin-console/models/domain/organization";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { GlobalStateProvider, StateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { COPY_BUTTON } from "@bitwarden/vault";

import {
  POPUP_ROUTE_HISTORY_KEY,
  POPUP_VIEW_CACHE_KEY,
} from "../../platform/services/popup-view-cache-background.service";
import { PASSKEY_FILTER } from "../passkey-filter";
import { SECTION_OPEN_KEY } from "../services/vault-popup-section.state";

import { VaultPreviewBackground } from "./vault-preview.background";

const userId = "user-1" as UserId;

function login(id: string, name: string, username: string | null, uri?: string): CipherView {
  const c = new CipherView();
  c.id = id;
  c.name = name;
  c.type = CipherType.Login;
  c.login = new LoginView();
  c.login.username = username;
  c.login.password = username == null ? null : "secret";
  if (uri) {
    const u = new LoginUriView();
    u.uri = uri;
    c.login.uris = [u];
  }
  return c;
}

function card(id: string, name: string): CipherView {
  const c = new CipherView();
  c.id = id;
  c.name = name;
  c.type = CipherType.Card;
  c.card = new CardView();
  c.card.number = "4111111111111111";
  c.card.brand = "Visa";
  return c;
}

describe("VaultPreviewBackground", () => {
  let accountService: MockProxy<AccountService>;
  let authStatus: BehaviorSubject<AuthenticationStatus>;
  let cipherService: MockProxy<CipherService>;
  let organizationService: MockProxy<OrganizationService>;
  let domainSettingsService: MockProxy<DomainSettingsService>;
  let configService: MockProxy<ConfigService>;
  let globalState: Map<unknown, unknown>;
  let iconState: { hasSeen: boolean; hasDismissed: boolean } | null;
  let flags: Partial<Record<FeatureFlag, boolean>>;
  let views: CipherView[];
  let service: VaultPreviewBackground;

  beforeEach(() => {
    accountService = mock<AccountService>();
    accountService.activeAccount$ = of({ id: userId } as any);
    authStatus = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    const authService = mock<AuthService>();
    authService.authStatusFor$.mockReturnValue(authStatus);

    views = [];
    cipherService = mock<CipherService>();
    cipherService.cipherListViewsIncludingRestricted$.mockImplementation(() => of(views));
    cipherService.failedToDecryptCiphers$.mockReturnValue(of([]));
    // Logins with a website and cards (when shown) match any page, as far as these tests need.
    cipherService.filterCiphersForUrl.mockImplementation(async (ciphers, _url, otherTypes) =>
      (ciphers as CipherView[]).filter((c) =>
        c.type === CipherType.Card
          ? (otherTypes ?? []).includes(CipherType.Card)
          : (c.login?.uris?.length ?? 0) > 0,
      ),
    );
    cipherService.sortCiphersByLastUsedThenName.mockImplementation((a, b) =>
      (a.name ?? "").localeCompare(b.name ?? ""),
    );

    const restrictedItemTypesService = mock<RestrictedItemTypesService>();
    (restrictedItemTypesService as any).restricted$ = of([]);
    restrictedItemTypesService.isCipherRestricted.mockReturnValue(false);
    organizationService = mock<OrganizationService>();
    organizationService.organizations$.mockReturnValue(of([]));

    domainSettingsService = mock<DomainSettingsService>();
    domainSettingsService.showFavicons$ = of(true);
    domainSettingsService.getUrlEquivalentDomains.mockReturnValue(of(new Set<string>()));
    domainSettingsService.resolvedDefaultUriMatchStrategy$ = of(0 as any);
    domainSettingsService.blockedInteractionsUris$ = of({});
    const vaultSettingsService = mock<VaultSettingsService>();
    vaultSettingsService.showCardsCurrentTab$ = of(true);
    vaultSettingsService.showIdentitiesCurrentTab$ = of(false);
    const environmentService = mock<EnvironmentService>();
    environmentService.environment$ = of({ getIconsUrl: () => "https://icons.example" } as any);

    flags = {};
    configService = mock<ConfigService>();
    configService.getFeatureFlag$.mockImplementation((flag) => of(flags[flag] ?? false) as any);

    const i18nService = mock<I18nService>();
    i18nService.t.mockImplementation((key: string, ...subs: unknown[]) => [key, ...subs].join("|"));

    globalState = new Map();
    const globalStateProvider = mock<GlobalStateProvider>();
    globalStateProvider.get.mockImplementation(
      (key) => ({ state$: of(globalState.get(key) ?? null) }) as any,
    );
    iconState = null;
    const stateProvider = mock<StateProvider>();
    stateProvider.getUser.mockImplementation(() => ({ state$: of(iconState) }) as any);

    service = new VaultPreviewBackground(
      accountService,
      authService,
      cipherService,
      restrictedItemTypesService,
      organizationService,
      domainSettingsService,
      vaultSettingsService,
      environmentService,
      configService,
      i18nService,
      globalStateProvider,
      stateProvider,
    );
  });

  describe("does not preview", () => {
    beforeEach(() => {
      views = [login("1", "One", "u", "https://example.com")];
    });

    it("without an active account", async () => {
      accountService.activeAccount$ = of(null);

      expect(await service.preview()).toEqual({ show: false });
    });

    it("a locked vault", async () => {
      authStatus.next(AuthenticationStatus.Locked);

      expect(await service.preview()).toEqual({ show: false });
      expect(cipherService.cipherListViewsIncludingRestricted$).not.toHaveBeenCalled();
    });

    it("when the popup resumes another page", async () => {
      globalState.set(POPUP_ROUTE_HISTORY_KEY, [{ url: "/edit-cipher?cipherId=1" }]);

      expect(await service.preview()).toEqual({ show: false });
    });

    it("when a search was kept", async () => {
      globalState.set(POPUP_VIEW_CACHE_KEY, {
        "vault-search-text": { value: JSON.stringify("git"), options: {} },
      });

      expect(await service.preview()).toEqual({ show: false });
    });

    it("when a filter was kept", async () => {
      globalState.set(POPUP_VIEW_CACHE_KEY, {
        "vault-filters": { value: JSON.stringify({ cipherType: 1 }), options: {} },
      });

      expect(await service.preview()).toEqual({ show: false });
    });

    it.each([
      ["quick copy buttons are shown", () => globalState.set(COPY_BUTTON, "quick")],
      [
        "'All items' is collapsed",
        () => globalState.set(SECTION_OPEN_KEY, { favorites: true, allItems: false }),
      ],
      [
        "the user belongs to an organization",
        () => organizationService.organizations$.mockReturnValue(of([{} as Organization])),
      ],
      [
        "the vault is empty",
        () => {
          views = [];
        },
      ],
      [
        "the site is blocked",
        () => (domainSettingsService.blockedInteractionsUris$ = of({ "example.com": null } as any)),
      ],
    ])("when %s", async (_, arrange) => {
      arrange();

      expect(await service.preview({ url: "https://example.com/" })).toEqual({ show: false });
    });

    it("when computing it fails", async () => {
      cipherService.cipherListViewsIncludingRestricted$.mockImplementation(() => {
        throw new Error("boom");
      });

      expect(await service.handle({ tab: { url: "https://example.com/" } })).toEqual({
        show: false,
      });
    });
  });

  it("says that the popup opened, each time it is asked for the preview", async () => {
    service.onPopupOpened = jest.fn();

    await service.handle({ tab: { url: "https://example.com/" } });
    await service.handle({ tab: { url: "https://example.com/" } });

    expect(service.onPopupOpened).toHaveBeenCalledTimes(2);
  });

  it("previews the plain vault list when the popup was left on it", async () => {
    globalState.set(POPUP_ROUTE_HISTORY_KEY, [{ url: "/tabs/vault" }]);
    views = [login("1", "One", "u", "https://example.com")];

    expect((await service.preview()).show).toBe(true);
  });

  it("splits suggestions, other sites and all items as the vault tab does", async () => {
    views = [
      login("b", "Beta", "b-user", "https://vault.example.com"),
      card("c", "Card"),
      login("a", "Alpha", "a-user", "https://vault.example.com"),
      login("o", "Other", "o-user", "https://mail.example.com"),
      login("n", "No site", "n-user"),
    ];

    const preview = await service.preview({ url: "https://vault.example.com/login" });
    if (!preview.show) {
      throw new Error("expected a preview");
    }

    // Logins first (by last use, then name), then cards under their own heading.
    expect(preview.suggestions.groups.map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
      [undefined, ["a", "b"]],
      ["cards", ["c"]],
    ]);
    expect(preview.suggestions.count).toBe(3);
    expect(preview.suggestions.tip).toBe(false);
    expect(preview.otherSites?.title).toBe("otherSitesOnDomain|example.com");
    expect(preview.otherSites?.groups[0].rows).toEqual([
      expect.objectContaining({ id: "o", subtitle: "o-user · mail.example.com" }),
    ]);
    // All items keep the list views' order.
    expect(preview.allItems.groups[0].rows.map((r) => r.id)).toEqual(["b", "c", "a", "o", "n"]);
    expect(preview.allItems.count).toBe(5);
  });

  it("previews the same nonempty name in both sections before Angular starts", async () => {
    views = [login("1", " ", null, "https://example.com/login")];
    const row = { name: "example.com", subtitle: "", title: "viewItemTitle|example.com" };
    expect(await service.preview({ url: "https://example.com/" })).toMatchObject({
      suggestions: { groups: [{ rows: [{ ...row, fillTitle: "autofillTitle|example.com" }] }] },
      allItems: { groups: [{ rows: [row] }] },
    });
  });

  it("titles every row as opening the item; suggestions add a fill title, all items a launch button", async () => {
    views = [login("1", "One", "user", "https://example.com"), login("2", "Two", null)];

    const preview = await service.preview({ url: "https://example.com/" });
    if (!preview.show) {
      throw new Error("expected a preview");
    }

    expect(preview.suggestions.groups[0].rows[0]).toMatchObject({
      title: "viewItemTitleWithField|One|user",
      fillTitle: "autofillTitle|One",
      launch: false,
      copyable: true,
    });
    const all = preview.allItems.groups[0].rows;
    expect(all[0]).toMatchObject({ title: "viewItemTitleWithField|One|user", launch: true });
    expect(all[0].fillTitle).toBeUndefined();
    // Nothing to copy greys the copy button out.
    expect(all[1]).toMatchObject({ title: "viewItemTitle|Two", launch: false, copyable: false });
  });

  it("sends only the first rows of a long vault, with the full count", async () => {
    views = Array.from({ length: 130 }, (_, i) => login(`id-${i}`, `Item ${i}`, "u"));

    const preview = await service.preview();
    if (!preview.show) {
      throw new Error("expected a preview");
    }

    expect(preview.allItems.count).toBe(130);
    expect(preview.allItems.groups[0].total).toBe(130);
    expect(preview.allItems.groups[0].rows).toHaveLength(40);
    expect(preview.allItems.groups[0].rows[0].id).toBe("id-0");
  });

  it("shows the tip when no login is suggested and the info icon until it is dismissed", async () => {
    views = [card("c", "Card"), login("2", "Two", "u")];

    let preview = await service.preview({ url: "https://example.com/" });
    expect(preview).toMatchObject({ suggestions: { tip: true, info: true, count: 1 } });

    iconState = { hasSeen: true, hasDismissed: true };
    preview = await service.preview({ url: "https://example.com/" });
    expect(preview).toMatchObject({ suggestions: { info: false } });
  });

  it("gives a favicon address only when it is a web address", async () => {
    views = [login("1", "One", "u", "https://example.com")];

    const preview = await service.preview();
    if (!preview.show) {
      throw new Error("expected a preview");
    }

    expect(preview.allItems.groups[0].rows[0].icon.image).toMatch(/^https:\/\/icons\.example\//);
  });

  it("translates the page's strings and lists the type tabs", async () => {
    views = [login("1", "One", "u")];

    const preview = await service.preview();
    if (!preview.show) {
      throw new Error("expected a preview");
    }

    expect(preview.strings.search).toBe("search");
    expect(preview.types.map((t) => t.type)).toEqual([
      CipherType.Login,
      PASSKEY_FILTER,
      CipherType.Card,
      CipherType.Identity,
      CipherType.SecureNote,
      CipherType.SshKey,
    ]);
  });
});
