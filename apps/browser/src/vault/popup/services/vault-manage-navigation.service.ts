import { Injectable } from "@angular/core";

import { BrowserApi } from "../../../platform/browser/browser-api";

/** Route of the full-page vault manager. */
export const VAULT_MANAGE_ROUTE = "manage";

/**
 * Query marker of the manager's tab. The query part survives in-tab hash navigation, so the tab is
 * still recognised while it shows an item, an edit form or the lock screen.
 */
const MANAGER_PARAM = "manager";

/** Whether `url` is the manager's tab, whatever page it shows now. */
export function isManagerTabUrl(url: string | undefined, pageUrl: string): boolean {
  if (!url?.startsWith(pageUrl)) {
    return false;
  }
  const parsed = new URL(url);
  if (parsed.searchParams.get("uilocation") !== "tab") {
    return false;
  }
  // A tab opened before the marker existed is recognised while it is on the manager itself.
  return (
    parsed.searchParams.get(MANAGER_PARAM) === "1" ||
    parsed.hash.startsWith(`#/${VAULT_MANAGE_ROUTE}`)
  );
}

/**
 * Opens the full-page vault manager in an extension tab, or focuses the one that is already open.
 */
@Injectable({ providedIn: "root" })
export class VaultManageNavigationService {
  async openManageTab(): Promise<void> {
    const pageUrl = BrowserApi.getRuntimeURL("popup/index.html");
    const existing = (await BrowserApi.tabsQuery({})).find((tab) =>
      isManagerTabUrl(tab.url, pageUrl),
    );

    if (existing?.id != null) {
      await BrowserApi.focusTab(existing.id);
      await BrowserApi.focusWindow(existing.windowId);
      return;
    }

    // `?uilocation=tab` is required: without it the page counts as the toolbar popup, which pins
    // its width and writes the tab's routes into the popup's cached history.
    // Chrome closes the action popup once the new tab takes focus, so this is the last await.
    const tab = await BrowserApi.createNewTab(
      `${pageUrl}?uilocation=tab&${MANAGER_PARAM}=1#/${VAULT_MANAGE_ROUTE}`,
    );
    await BrowserApi.focusWindow(tab.windowId);
  }
}
