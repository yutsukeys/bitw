import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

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
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { LockService, LockSource } from "@bitwarden/unlock";

import { AutofillOutcome } from "../../autofill/enums/autofill-outcome.enum";
import { AutofillOrchestrator } from "../../autofill/orchestration/abstractions";
import {
  CipherUse,
  FillCipherPolicy,
} from "../../autofill/services/abstractions/fill-cipher-policy";
import { BrowserApi } from "../../platform/browser/browser-api";

import { QuickPopupBackground } from "./quick-popup.background";

const userId = "user-1" as UserId;

function login(id: string, name: string, username: string, uri?: string): CipherView {
  const c = new CipherView();
  c.id = id;
  c.name = name;
  c.type = CipherType.Login;
  c.login = new LoginView();
  c.login.username = username;
  c.login.password = `${id}-password`;
  if (uri) {
    const u = new LoginUriView();
    u.uri = uri;
    c.login.uris = [u];
  }
  return c;
}

describe("QuickPopupBackground", () => {
  let accountService: MockProxy<AccountService>;
  let authService: MockProxy<AuthService>;
  let cipherService: MockProxy<CipherService>;
  let fillCipherPolicy: MockProxy<FillCipherPolicy>;
  let autofillOrchestrator: MockProxy<AutofillOrchestrator>;
  let domainSettingsService: MockProxy<DomainSettingsService>;
  let vaultSettingsService: MockProxy<VaultSettingsService>;
  let eventCollectionService: MockProxy<EventCollectionService>;
  let lockService: MockProxy<LockService>;
  let totpService: MockProxy<TotpService>;
  let clearClipboard: jest.Mock<Promise<void>, [string]>;
  let routeHistory: BehaviorSubject<{ url: string }[] | null>;
  let routeHistoryUpdate: jest.Mock;
  let authStatus: BehaviorSubject<AuthenticationStatus>;
  let views: CipherView[];
  let service: QuickPopupBackground;

  beforeEach(() => {
    accountService = mock<AccountService>();
    accountService.activeAccount$ = of({ id: userId } as any);
    authStatus = new BehaviorSubject<AuthenticationStatus>(AuthenticationStatus.Unlocked);
    authService = mock<AuthService>();
    authService.authStatusFor$.mockReturnValue(authStatus);

    views = [];
    cipherService = mock<CipherService>();
    cipherService.cipherListViewsIncludingRestricted$.mockImplementation(() => of(views));
    cipherService.filterCiphersForUrl.mockImplementation(async (ciphers) => [...ciphers] as any);
    cipherService.sortCiphersByLastUsedThenName.mockReturnValue(0);

    fillCipherPolicy = mock<FillCipherPolicy>();
    fillCipherPolicy.ciphersForIds.mockImplementation(async (_u, ids) =>
      views.filter((v) => ids.includes(v.id)),
    );
    autofillOrchestrator = mock<AutofillOrchestrator>();

    domainSettingsService = mock<DomainSettingsService>();
    domainSettingsService.showFavicons$ = of(false);
    domainSettingsService.getUrlEquivalentDomains.mockReturnValue(of(new Set<string>()));
    domainSettingsService.resolvedDefaultUriMatchStrategy$ = of(0 as any);
    vaultSettingsService = mock<VaultSettingsService>();
    vaultSettingsService.showCardsCurrentTab$ = of(false);
    vaultSettingsService.showIdentitiesCurrentTab$ = of(false);

    const environmentService = mock<EnvironmentService>();
    environmentService.environment$ = of({ getIconsUrl: () => "https://icons.example" } as any);
    const restrictedItemTypesService = mock<RestrictedItemTypesService>();
    (restrictedItemTypesService as any).restricted$ = of([]);
    restrictedItemTypesService.isCipherRestricted.mockReturnValue(false);

    totpService = mock<TotpService>();
    eventCollectionService = mock<EventCollectionService>();
    lockService = mock<LockService>();
    clearClipboard = jest.fn().mockResolvedValue(undefined);

    routeHistory = new BehaviorSubject<{ url: string }[] | null>(null);
    const globalStateProvider = mock<GlobalStateProvider>();
    routeHistoryUpdate = jest.fn().mockResolvedValue([]);
    globalStateProvider.get.mockReturnValue({
      state$: routeHistory,
      update: routeHistoryUpdate,
    } as any);

    service = new QuickPopupBackground(
      accountService,
      authService,
      cipherService,
      fillCipherPolicy,
      autofillOrchestrator,
      domainSettingsService,
      vaultSettingsService,
      environmentService,
      restrictedItemTypesService,
      totpService,
      eventCollectionService,
      lockService,
      clearClipboard,
      mock<LogService>(),
      globalStateProvider,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("state", () => {
    it("reports logged out without an active account", async () => {
      accountService.activeAccount$ = of(null);

      expect(await service.state()).toEqual({ status: "loggedOut" });
    });

    it("reports a locked vault without reading it", async () => {
      authStatus.next(AuthenticationStatus.Locked);

      expect(await service.state()).toEqual({ status: "locked" });
      expect(cipherService.cipherListViewsIncludingRestricted$).not.toHaveBeenCalled();
    });

    it("hands a page the popup was just left on back to the full app", async () => {
      routeHistory.next([{ url: "/tabs/vault" }, { url: "/edit-cipher?cipherId=1" }]);

      expect(await service.state()).toEqual({ status: "resume" });
    });

    it.each(["/tabs/vault", "/tabs/current", "/tabs/vault?x=1"])(
      "shows the list when the popup was left on %s",
      async (url) => {
        routeHistory.next([{ url }]);

        expect((await service.state()).status).toBe("unlocked");
      },
    );

    it("lists usable items by name and leaves out deleted, archived and restricted ones", async () => {
      const deleted = login("d", "Deleted", "u");
      deleted.deletedDate = new Date();
      const archived = login("a", "Archived", "u");
      archived.archivedDate = new Date();
      const restricted = login("r", "Restricted", "u");
      views = [login("2", "beta", "b"), deleted, login("1", "Alpha", "a"), archived, restricted];
      (service as any).restrictedItemTypesService.isCipherRestricted.mockImplementation(
        (c: CipherView) => c.id === "r",
      );

      const state = await service.state();

      expect(state.status).toBe("unlocked");
      const items = state.status === "unlocked" ? state.items : [];
      expect(items.map((i) => i.name)).toEqual(["Alpha", "beta"]);
      expect(items[0]).toMatchObject({
        id: "1",
        type: CipherType.Login,
        subtitle: "a",
        reprompt: false,
        canCopyUsername: true,
        canCopyPassword: true,
        canCopyTotp: false,
      });
    });

    it("splits the tab's matches into suggestions and other sites of the same domain", async () => {
      views = [
        login("same", "Same site", "s", "https://vault.example.com"),
        login("sub", "Other sub", "o", "https://mail.example.com"),
      ];

      const state = await service.state({ id: 1, url: "https://vault.example.com/login" } as any);

      if (state.status !== "unlocked") {
        throw new Error("expected unlocked");
      }
      expect(state.suggestions.map((r) => r.id)).toEqual(["same"]);
      expect(state.otherSites.map((r) => [r.id, r.host])).toEqual([["sub", "mail.example.com"]]);
      expect(state.otherSitesHeading).toEqual({ key: "otherSitesOnDomain", value: "example.com" });
    });

    it("suggests nothing for a page that is not a web site", async () => {
      views = [login("1", "One", "u", "https://example.com")];

      const state = await service.state({ id: 1, url: "about:blank" } as any);

      expect(state).toMatchObject({ suggestions: [], otherSites: [] });
      expect(cipherService.filterCiphersForUrl).not.toHaveBeenCalled();
    });
  });

  describe("fill", () => {
    const tab = { id: 7, url: "https://example.com/" };

    beforeEach(() => {
      views = [login("1", "One", "u", "https://example.com")];
      jest.spyOn(BrowserApi, "getTab").mockResolvedValue(tab as chrome.tabs.Tab);
    });

    it("fills a user fill of the item and records its use", async () => {
      autofillOrchestrator.unsafeAutofillTabWithCipher.mockResolvedValue({
        outcome: AutofillOutcome.Filled,
      } as any);

      expect(await service.fill("1", tab)).toEqual({ filled: true, totp: undefined });
      expect(fillCipherPolicy.ciphersForIds).toHaveBeenCalledWith(
        userId,
        ["1"],
        CipherUse.UserFill,
      );
      expect(autofillOrchestrator.unsafeAutofillTabWithCipher).toHaveBeenCalledWith(tab, views[0]);
      expect(cipherService.updateLastUsedDate).toHaveBeenCalledWith("1", userId);
    });

    it("returns the TOTP code when the fill may copy it", async () => {
      autofillOrchestrator.unsafeAutofillTabWithCipher.mockResolvedValue({
        outcome: AutofillOutcome.Filled,
        canAutoCopyTotp: true,
        totp: "123456",
      } as any);

      expect(await service.fill("1", tab)).toEqual({ filled: true, totp: "123456" });
    });

    it("does not fill when the tab navigated since the popup read it", async () => {
      jest
        .spyOn(BrowserApi, "getTab")
        .mockResolvedValue({ ...tab, url: "https://evil.example/" } as chrome.tabs.Tab);

      expect(await service.fill("1", tab)).toEqual({ filled: false });
      expect(autofillOrchestrator.unsafeAutofillTabWithCipher).not.toHaveBeenCalled();
    });

    it("leaves an item that needs the master password to the full popup", async () => {
      views[0].reprompt = CipherRepromptType.Password;

      expect(await service.fill("1", tab)).toEqual({ reprompt: true });
      expect(autofillOrchestrator.unsafeAutofillTabWithCipher).not.toHaveBeenCalled();
    });

    it("reports a refused fill without recording use", async () => {
      autofillOrchestrator.unsafeAutofillTabWithCipher.mockResolvedValue({
        outcome: AutofillOutcome.Denied,
      } as any);

      expect(await service.fill("1", tab)).toEqual({ filled: false });
      expect(cipherService.updateLastUsedDate).not.toHaveBeenCalled();
    });
  });

  describe("copy", () => {
    beforeEach(() => {
      views = [login("1", "One", "user@example.com")];
    });

    it("copies a password, logs the event and schedules the clipboard clear", async () => {
      expect(await service.copy("1", "password")).toEqual({ value: "1-password" });
      expect(eventCollectionService.collect).toHaveBeenCalledWith(
        EventType.Cipher_ClientCopiedPassword,
        "1",
        false,
        undefined,
      );
      expect(clearClipboard).toHaveBeenCalledWith("1-password");
    });

    it("copies a username of an item with reprompt, but not its password", async () => {
      views[0].reprompt = CipherRepromptType.Password;

      expect(await service.copy("1", "username")).toEqual({ value: "user@example.com" });
      expect(await service.copy("1", "password")).toEqual({ reprompt: true });
      expect(eventCollectionService.collect).not.toHaveBeenCalled();
    });

    it("copies the current TOTP code", async () => {
      views[0].login.totp = "otpauth://totp/x?secret=ABC";
      totpService.getCode$.mockReturnValue(of({ code: "654321", period: 30 }));

      expect(await service.copy("1", "totp")).toEqual({ value: "654321" });
    });
  });

  describe("detail", () => {
    it("returns the item's fields", async () => {
      views = [login("1", "One", "u", "https://example.com")];

      expect(await service.detail("1")).toMatchObject({
        id: "1",
        name: "One",
        username: "u",
        password: "1-password",
        hasTotp: false,
        uris: [{ uri: "https://example.com", launchUri: "https://example.com" }],
      });
    });

    it("leaves an item that needs the master password to the full popup", async () => {
      views = [login("1", "One", "u")];
      views[0].reprompt = CipherRepromptType.Password;

      expect(await service.detail("1")).toEqual({ reprompt: true });
    });
  });

  describe("handle", () => {
    it("locks the active account", async () => {
      await service.handle({ op: "lock" });

      expect(lockService.lock).toHaveBeenCalledWith(userId, LockSource.Manual);
    });

    it("forgets the full popup's route history", async () => {
      await service.handle({ op: "forgetRoutes" });

      expect(routeHistoryUpdate.mock.calls[0][0]()).toEqual([]);
    });

    it("ignores an unknown operation", async () => {
      expect(await service.handle({ op: "export" })).toBeNull();
    });

    it("does not fill without an item and a tab", async () => {
      expect(await service.handle({ op: "fill", id: "1" })).toEqual({ filled: false });
    });
  });
});
