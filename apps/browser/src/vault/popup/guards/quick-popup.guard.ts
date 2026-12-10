import { inject } from "@angular/core";
import { CanActivateFn } from "@angular/router";

import { StateProvider } from "@bitwarden/common/platform/state";

import { BrowserApi } from "../../../platform/browser/browser-api";
import BrowserPopupUtils from "../../../platform/browser/browser-popup-utils";
import { resetPopupRouteHistory } from "../../../platform/popup/view-cache/popup-router-cache.service";
import { QUICK_POPUP_URL } from "../../background/quick-popup";

/**
 * In the toolbar popup the vault list is the quick popup, so the vault tab, Back to the vault and
 * the landing page after unlock all go there instead of drawing this list again. A popout, the
 * sidebar and the full-page manager keep this list.
 *
 * The popup's route history is forgotten first: the quick popup hands a route it has just been
 * left on back to this app, so a remembered route that leads here would bounce between the two.
 */
export const quickPopupGuard: CanActivateFn = async () => {
  if (!BrowserPopupUtils.inPopup(window)) {
    return true;
  }
  const stateProvider = inject(StateProvider);
  await resetPopupRouteHistory(stateProvider);
  window.location.href = BrowserApi.getRuntimeURL(QUICK_POPUP_URL);
  return false;
};
