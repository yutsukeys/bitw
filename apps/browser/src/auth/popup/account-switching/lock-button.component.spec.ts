import { ComponentFixture, TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import {
  VaultTimeoutAction,
  VaultTimeoutSettingsService,
} from "@bitwarden/common/key-management/vault-timeout";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { LockService, LockSource } from "@bitwarden/unlock";

import { LockButtonComponent } from "./lock-button.component";

describe("LockButtonComponent", () => {
  let fixture: ComponentFixture<LockButtonComponent>;
  let timeoutActions$: BehaviorSubject<VaultTimeoutAction[]>;
  let lockService: MockProxy<LockService>;
  let router: MockProxy<Router>;

  const userId = "user-1" as UserId;

  beforeEach(async () => {
    timeoutActions$ = new BehaviorSubject<VaultTimeoutAction[]>([
      VaultTimeoutAction.Lock,
      VaultTimeoutAction.LogOut,
    ]);
    lockService = mock<LockService>();
    lockService.lock.mockResolvedValue(undefined);
    router = mock<Router>();
    router.navigate.mockResolvedValue(true);

    await TestBed.configureTestingModule({
      imports: [LockButtonComponent],
      providers: [
        {
          provide: AccountService,
          useValue: { activeAccount$: new BehaviorSubject({ id: userId }) },
        },
        {
          provide: VaultTimeoutSettingsService,
          useValue: { availableVaultTimeoutActions$: () => timeoutActions$ },
        },
        { provide: LockService, useValue: lockService },
        { provide: Router, useValue: router },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LockButtonComponent);
    fixture.detectChanges();
  });

  function button(): HTMLButtonElement | null {
    return fixture.nativeElement.querySelector('[data-testid="header-lock-button"]');
  }

  it("shows a labelled lock button when the account can lock", () => {
    expect(button()).toBeTruthy();
    expect(button()?.getAttribute("aria-label")).toBe("lockNow");
  });

  it("hides the button when Lock is not an available timeout action", () => {
    timeoutActions$.next([VaultTimeoutAction.LogOut]);
    fixture.detectChanges();

    expect(button()).toBeNull();
  });

  it("locks the active account manually and goes to the lock page", async () => {
    await fixture.componentInstance.lock();

    expect(lockService.lock).toHaveBeenCalledWith(userId, LockSource.Manual);
    expect(router.navigate).toHaveBeenCalledWith(["lock"]);
  });

  it("re-enables the button if locking fails", async () => {
    lockService.lock.mockRejectedValue(new Error("boom"));

    await expect(fixture.componentInstance.lock()).rejects.toThrow("boom");
    fixture.detectChanges();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(button()?.getAttribute("aria-disabled")).not.toBe("true");
  });
});
