import { CUSTOM_ELEMENTS_SCHEMA } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { RouterTestingModule } from "@angular/router/testing";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { LogoutService } from "@bitwarden/common/auth/logout";
import {
  VaultTimeoutAction,
  VaultTimeoutService,
  VaultTimeoutSettingsService,
} from "@bitwarden/common/key-management/vault-timeout";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { DialogService } from "@bitwarden/components";
import { GlobalStateProvider } from "@bitwarden/state";
import { FakeGlobalStateProvider } from "@bitwarden/state-test-utils";
import { LockService } from "@bitwarden/unlock";

import { PopOutComponent } from "../../../platform/popup/components/pop-out.component";

import { AccountSwitcherComponent } from "./account-switcher.component";
import { AccountComponent } from "./account.component";
import { AccountSwitcherService, AvailableAccount } from "./services/account-switcher.service";

const ADD_ACCOUNT_ID = "addAccount";

const active: AvailableAccount = { name: "Me", id: "user-1", isActive: true };
const addAccount: AvailableAccount = { name: "Add account", id: ADD_ACCOUNT_ID, isActive: false };
const other: AvailableAccount = { name: "Other", id: "user-2", isActive: false };

describe("AccountSwitcherComponent", () => {
  let accounts$: BehaviorSubject<AvailableAccount[]>;
  let fixture: ComponentFixture<AccountSwitcherComponent>;

  beforeEach(async () => {
    accounts$ = new BehaviorSubject<AvailableAccount[]>([active, addAccount]);

    await TestBed.configureTestingModule({
      imports: [AccountSwitcherComponent, RouterTestingModule],
      providers: [
        {
          provide: AccountSwitcherService,
          useValue: {
            ACCOUNT_LIMIT: 5,
            SPECIAL_ADD_ACCOUNT_ID: ADD_ACCOUNT_ID,
            availableAccounts$: accounts$,
            accountSwitchingEnabled$: () => of(true),
          },
        },
        {
          provide: AccountService,
          useValue: { activeAccount$: of({ id: "user-1", email: "me@example.com" }) },
        },
        {
          provide: AuthService,
          useValue: { activeAccountStatus$: of(AuthenticationStatus.Unlocked) },
        },
        {
          provide: VaultTimeoutSettingsService,
          useValue: { availableVaultTimeoutActions$: () => of([VaultTimeoutAction.Lock]) },
        },
        { provide: VaultTimeoutService, useValue: mock<VaultTimeoutService>() },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: LockService, useValue: mock<LockService>() },
        { provide: LogoutService, useValue: mock<LogoutService>() },
        { provide: GlobalStateProvider, useValue: new FakeGlobalStateProvider() },
        { provide: PlatformUtilsService, useValue: mock<PlatformUtilsService>() },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    })
      // Render the account rows and pop-out button as plain elements; their own specs cover them.
      .overrideComponent(AccountSwitcherComponent, {
        remove: { imports: [AccountComponent, PopOutComponent] },
        add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(AccountSwitcherComponent);
  });

  async function render(): Promise<HTMLElement> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  const headings = (el: HTMLElement) =>
    Array.from(el.querySelectorAll("h2")).map((h) => h.textContent?.trim());

  it("with one account, lists Add account under it with no Available accounts heading", async () => {
    const el = await render();

    expect(headings(el)).not.toContain("availableAccounts");
    expect(el.querySelectorAll("bit-section").length).toBe(2); // account list + options
    expect(el.querySelectorAll("bit-section")[0].querySelectorAll("auth-account").length).toBe(2);
  });

  it("with other accounts, groups them under the Available accounts heading", async () => {
    accounts$.next([active, other, addAccount]);

    const el = await render();

    expect(headings(el)).toContain("availableAccounts");
    expect(el.querySelectorAll("bit-section")[0].querySelectorAll("auth-account").length).toBe(1);
    expect(el.querySelectorAll("bit-section")[1].querySelectorAll("auth-account").length).toBe(2);
  });

  it("keeps Lock now and Log out on the account page", async () => {
    const el = await render();

    expect(el.querySelector("#account-switcher_button_lock-now")).toBeTruthy();
    expect(el.querySelector("#account-switcher_button_log-out")).toBeTruthy();
  });

  it("hasOtherAccounts ignores the Add account entry", () => {
    const component = fixture.componentInstance;

    expect(component.hasOtherAccounts([active, addAccount])).toBe(false);
    expect(component.hasOtherAccounts([active, other, addAccount])).toBe(true);
  });
});
