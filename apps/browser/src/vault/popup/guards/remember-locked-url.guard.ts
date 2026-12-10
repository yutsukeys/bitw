import { inject } from "@angular/core";
import { ActivatedRouteSnapshot, CanActivateFn, RouterStateSnapshot } from "@angular/router";

import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";

import { BrowserRouterService } from "../../../platform/popup/services/browser-router.service";

/**
 * Remembers the requested URL while the vault is locked, so the lock screen returns to it after
 * unlock. `BrowserRouterService` only records completed navigations, and `authGuard` redirects a
 * locked user before this route ever completes. List it before `authGuard`. Never blocks.
 */
export const rememberLockedUrlGuard: CanActivateFn = async (
  _route: ActivatedRouteSnapshot,
  state: RouterStateSnapshot,
) => {
  const authService = inject(AuthService);
  const routerService = inject(BrowserRouterService);

  if ((await authService.getAuthStatus()) === AuthenticationStatus.Locked) {
    routerService.setPreviousUrl(state.url);
  }

  return true;
};
