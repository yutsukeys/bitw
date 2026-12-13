import { BrowserApi } from "../platform/browser/browser-api";

/** Route of the full-page vault manager. */
export const VAULT_MANAGE_ROUTE = "manage";

/**
 * Query marker of the manager's tab. The query part survives in-tab hash navigation, so the tab is
 * still recognised while it shows an item, an edit form or the lock screen.
 */
const MANAGER_PARAM = "manager";

/**
 * Route parameter that asks the manager to show one item. The manager answers it the way it
 * answers a click on the row, master password re-prompt included.
 */
export const VAULT_MANAGE_VIEW_PARAM = "view";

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
 * With `viewId`, the manager shows that item beside the list.
 *
 * Plain code, not an Angular service: the background opens the manager too.
 */
export async function openManagerTab(viewId?: string): Promise<void> {
  const pageUrl = BrowserApi.getRuntimeURL("popup/index.html");
  const route =
    `#/${VAULT_MANAGE_ROUTE}` +
    (viewId == null ? "" : `?${VAULT_MANAGE_VIEW_PARAM}=${encodeURIComponent(viewId)}`);
  const existing = (await BrowserApi.tabsQuery({})).filter(
    (tab) => tab.id != null && isManagerTabUrl(tab.url, pageUrl),
  );

  // An item is only shown in a tab that is on the list now: an edit form in progress stays as it is.
  const target =
    viewId == null
      ? existing[0]
      : existing.find((tab) => new URL(tab.url!).hash.startsWith(`#/${VAULT_MANAGE_ROUTE}`));

  if (target?.id != null) {
    if (viewId != null) {
      // Only the hash changes, so the page stays loaded and its router picks the request up.
      await BrowserApi.navigateTabToUrl(target.id, new URL(target.url!.split("#")[0] + route));
    }
    await BrowserApi.focusTab(target.id);
    await BrowserApi.focusWindow(target.windowId);
    return;
  }

  // `?uilocation=tab` is required: without it the page counts as the toolbar popup, which pins
  // its width and writes the tab's routes into the popup's cached history.
  // Chrome closes the action popup once the new tab takes focus, so this is the last await.
  const tab = await BrowserApi.createNewTab(`${pageUrl}?uilocation=tab&${MANAGER_PARAM}=1${route}`);
  await BrowserApi.focusWindow(tab.windowId);
}
