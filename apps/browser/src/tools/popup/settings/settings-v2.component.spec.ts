import { CUSTOM_ELEMENTS_SCHEMA } from "@angular/core";
import { TestBed, waitForAsync } from "@angular/core/testing";
import { RouterTestingModule } from "@angular/router/testing";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom, of } from "rxjs";

import { AutomaticUserConfirmationService } from "@bitwarden/auto-confirm";
import { BrowserApi } from "@bitwarden/browser/platform/browser/browser-api";
import { Account, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AvatarService } from "@bitwarden/common/auth/abstractions/avatar.service";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import {
  VaultTimeoutAction,
  VaultTimeoutSettingsService,
} from "@bitwarden/common/key-management/vault-timeout";
import {
  Environment,
  EnvironmentService,
} from "@bitwarden/common/platform/abstractions/environment.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { GlobalStateProvider } from "@bitwarden/state";
import { FakeGlobalStateProvider } from "@bitwarden/state-test-utils";
import { LockService } from "@bitwarden/unlock";

import { SettingsV2Component } from "./settings-v2.component";

describe("SettingsV2Component", () => {
  let account$: BehaviorSubject<Account | null>;
  let clipboardNotice$: BehaviorSubject<boolean>;
  let canManageAutoConfirm$: BehaviorSubject<boolean>;

  beforeEach(waitForAsync(async () => {
    account$ = new BehaviorSubject<Account | null>(null);
    clipboardNotice$ = new BehaviorSubject<boolean>(false);
    canManageAutoConfirm$ = new BehaviorSubject<boolean>(false);

    jest.spyOn(BrowserApi, "getBrowserClientVendor").mockReturnValue("Chrome");

    await TestBed.configureTestingModule({
      imports: [SettingsV2Component, RouterTestingModule],
      providers: [
        {
          provide: AccountService,
          useValue: { activeAccount$: account$ as unknown as AccountService["activeAccount$"] },
        },
        {
          provide: AutomaticUserConfirmationService,
          useValue: { canManageAutoConfirm$: jest.fn(() => canManageAutoConfirm$) },
        },
        {
          provide: AutofillSettingsServiceAbstraction,
          useValue: { showClipboardSettingUpdateNotification$: clipboardNotice$ },
        },
        { provide: I18nService, useValue: { t: jest.fn((key: string) => key) } },
        { provide: GlobalStateProvider, useValue: new FakeGlobalStateProvider() },
        { provide: PlatformUtilsService, useValue: mock<PlatformUtilsService>() },
        { provide: AvatarService, useValue: mock<AvatarService>() },
        { provide: AuthService, useValue: mock<AuthService>() },
        {
          provide: EnvironmentService,
          useValue: {
            environment$: of({ getHostname: () => "vault.example.com" } as Environment),
          },
        },
        // Used by the header lock button.
        {
          provide: VaultTimeoutSettingsService,
          useValue: {
            availableVaultTimeoutActions$: () =>
              of([VaultTimeoutAction.Lock, VaultTimeoutAction.LogOut]),
          },
        },
        { provide: LockService, useValue: mock<LockService>() },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    }).compileComponents();
  }));

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function pushActiveAccount(id = "user-123"): Account {
    const acct = { id, email: "user@example.com" } as Account;
    account$.next(acct);
    return acct;
  }

  async function render() {
    const fixture = TestBed.createComponent(SettingsV2Component);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it("never shows a premium callout or marketing rows", async () => {
    pushActiveAccount();

    const el: HTMLElement = (await render()).nativeElement;

    expect(el.querySelector("bit-callout")).toBeFalsy();
    expect(el.querySelector('a[href="/download-bitwarden"]')).toBeFalsy();
    expect(el.querySelector('a[href="/more-from-bitwarden"]')).toBeFalsy();
  });

  describe("account section", () => {
    it("shows the account email and server host, linking to the account page", async () => {
      pushActiveAccount();

      const fixture = await render();
      const row: HTMLAnchorElement = fixture.nativeElement.querySelector(
        '[data-testid="settings-account-row"]',
      );

      expect(row).toBeTruthy();
      expect(row.textContent).toContain("user@example.com");
      expect(row.textContent).toContain("vault.example.com");
      expect(row.getAttribute("href")).toBe("/account-switcher");
    });

    it("has no Lock now or Log out rows: the header lock and the account page own those", async () => {
      pushActiveAccount();

      const el: HTMLElement = (await render()).nativeElement;

      expect(el.querySelector('[data-testid="settings-lock-now"]')).toBeFalsy();
      expect(el.querySelector('[data-testid="settings-log-out"]')).toBeFalsy();
      expect(el.querySelector("app-lock-button")).toBeTruthy();
    });
  });

  describe("badges", () => {
    it("shows no berry by default", async () => {
      pushActiveAccount();

      const el: HTMLElement = (await render()).nativeElement;

      expect(el.querySelector("bit-berry")).toBeFalsy();
    });

    it("flags Autofill only while the clipboard setting notice is pending", async () => {
      pushActiveAccount();
      const fixture = await render();

      expect(await firstValueFrom(fixture.componentInstance.showAutofillBadge$)).toBe(false);

      clipboardNotice$.next(true);
      fixture.detectChanges();

      expect(await firstValueFrom(fixture.componentInstance.showAutofillBadge$)).toBe(true);
      expect(fixture.nativeElement.querySelectorAll("bit-berry").length).toBe(1);
    });
  });

  it("shows the Admin row only to accounts that can manage auto-confirm", async () => {
    pushActiveAccount();
    const fixture = await render();
    const adminLink = () => fixture.nativeElement.querySelector('a[href="/admin"]');

    expect(adminLink()).toBeFalsy();

    canManageAutoConfirm$.next(true);
    fixture.detectChanges();

    expect(adminLink()).toBeTruthy();
  });
});
