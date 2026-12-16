import { BrowserApi } from "../platform/browser/browser-api";

import { openManagerTab } from "./vault-manage-tab";

describe("openManagerTab", () => {
  const base = "chrome-extension://abc/popup/index.html";

  const openTabs = (...urls: string[]) =>
    jest
      .spyOn(BrowserApi, "tabsQuery")
      .mockResolvedValue(
        urls.map((url, i) => ({ id: i + 1, windowId: 10 + i, url }) as chrome.tabs.Tab),
      );

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(BrowserApi, "getRuntimeURL").mockReturnValue(base);
    jest.spyOn(BrowserApi, "focusTab").mockResolvedValue(undefined);
    jest.spyOn(BrowserApi, "focusWindow").mockResolvedValue(undefined);
    jest.spyOn(BrowserApi, "navigateTabToUrl").mockResolvedValue(undefined);
    jest
      .spyOn(BrowserApi, "createNewTab")
      .mockResolvedValue({ id: 9, windowId: 4 } as chrome.tabs.Tab);
  });

  it("opens a new tab on the requested item when no manager is open", async () => {
    openTabs("https://example.com/");

    await openManagerTab("id 1");

    expect(BrowserApi.createNewTab).toHaveBeenCalledWith(
      `${base}?uilocation=tab&manager=1#/manage?view=id%201`,
    );
    expect(BrowserApi.focusWindow).toHaveBeenCalledWith(4);
  });

  it("asks the open manager for the item without reloading it", async () => {
    openTabs("https://example.com/", `${base}?uilocation=tab&manager=1#/manage?q=bank`);

    await openManagerTab("x");

    const [tabId, url] = (BrowserApi.navigateTabToUrl as jest.Mock).mock.calls[0];
    expect(tabId).toBe(2);
    // Same page, only the hash differs.
    expect(url.href).toBe(`${base}?uilocation=tab&manager=1#/manage?view=x`);
    expect(BrowserApi.focusTab).toHaveBeenCalledWith(2);
    expect(BrowserApi.focusWindow).toHaveBeenCalledWith(11);
    expect(BrowserApi.createNewTab).not.toHaveBeenCalled();
  });

  it("shows the item in a manager that has another item open, when nothing is being edited", async () => {
    openTabs(`${base}?uilocation=tab&manager=1#/manage?q=bank&open=old`);

    await openManagerTab("x");

    expect((BrowserApi.navigateTabToUrl as jest.Mock).mock.calls[0][0]).toBe(1);
    expect(BrowserApi.createNewTab).not.toHaveBeenCalled();
  });

  it("leaves a manager whose panel holds an edit form alone and opens the item in a new tab", async () => {
    openTabs(`${base}?uilocation=tab&manager=1#/manage?q=bank&open=old&edit=1`);

    await openManagerTab("x");

    expect(BrowserApi.navigateTabToUrl).not.toHaveBeenCalled();
    expect(BrowserApi.createNewTab).toHaveBeenCalledWith(
      `${base}?uilocation=tab&manager=1#/manage?view=x`,
    );
  });

  it("leaves a manager tab that shows an edit form alone and opens the item in a new tab", async () => {
    openTabs(`${base}?uilocation=tab&manager=1#/edit-cipher?cipherId=y`);

    await openManagerTab("x");

    expect(BrowserApi.navigateTabToUrl).not.toHaveBeenCalled();
    expect(BrowserApi.createNewTab).toHaveBeenCalledWith(
      `${base}?uilocation=tab&manager=1#/manage?view=x`,
    );
  });

  it("only focuses the open manager when no item is requested", async () => {
    openTabs(`${base}?uilocation=tab&manager=1#/edit-cipher?cipherId=y`);

    await openManagerTab();

    expect(BrowserApi.focusTab).toHaveBeenCalledWith(1);
    expect(BrowserApi.navigateTabToUrl).not.toHaveBeenCalled();
    expect(BrowserApi.createNewTab).not.toHaveBeenCalled();
  });
});
