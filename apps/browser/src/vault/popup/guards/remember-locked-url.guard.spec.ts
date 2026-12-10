import { TestBed } from "@angular/core/testing";
import { ActivatedRouteSnapshot, RouterStateSnapshot } from "@angular/router";
import { mock } from "jest-mock-extended";

import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";

import { BrowserRouterService } from "../../../platform/popup/services/browser-router.service";

import { rememberLockedUrlGuard } from "./remember-locked-url.guard";

describe("rememberLockedUrlGuard", () => {
  const authService = mock<AuthService>();
  const routerService = mock<BrowserRouterService>();

  const runGuard = () =>
    TestBed.runInInjectionContext(() =>
      rememberLockedUrlGuard(
        {} as ActivatedRouteSnapshot,
        {
          url: "/manage?trash=1",
        } as RouterStateSnapshot,
      ),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: BrowserRouterService, useValue: routerService },
      ],
    });
  });

  it("remembers the url when the vault is locked", async () => {
    authService.getAuthStatus.mockResolvedValue(AuthenticationStatus.Locked);

    expect(await runGuard()).toBe(true);
    expect(routerService.setPreviousUrl).toHaveBeenCalledWith("/manage?trash=1");
  });

  it.each([AuthenticationStatus.Unlocked, AuthenticationStatus.LoggedOut])(
    "does nothing when the status is %s",
    async (status) => {
      authService.getAuthStatus.mockResolvedValue(status);

      expect(await runGuard()).toBe(true);
      expect(routerService.setPreviousUrl).not.toHaveBeenCalled();
    },
  );
});
