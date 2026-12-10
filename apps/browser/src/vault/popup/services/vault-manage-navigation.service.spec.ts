import { BrowserApi } from "../../../platform/browser/browser-api";

import { VaultManageNavigationService } from "./vault-manage-navigation.service";

describe("VaultManageNavigationService", () => {
  const base = "chrome-extension://abc/popup/index.html";
  let service: VaultManageNavigationService;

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
    jest
      .spyOn(BrowserApi, "createNewTab")
      .mockResolvedValue({ id: 9, windowId: 4 } as chrome.tabs.Tab);
    service = new VaultManageNavigationService();
  });

  it("opens a new marked tab when none is open", async () => {
    openTabs(`${base}#/manage`, `${base}?uilocation=tab#/import-source-select`);

    await service.openManageTab();

    expect(BrowserApi.createNewTab).toHaveBeenCalledWith(
      `${base}?uilocation=tab&manager=1#/manage`,
    );
    expect(BrowserApi.focusWindow).toHaveBeenCalledWith(4);
    expect(BrowserApi.focusTab).not.toHaveBeenCalled();
  });

  it("focuses the manager tab that is already open", async () => {
    openTabs("https://example.com/", `${base}?uilocation=tab&manager=1#/manage?trash=1`);

    await service.openManageTab();

    expect(BrowserApi.focusTab).toHaveBeenCalledWith(2);
    expect(BrowserApi.focusWindow).toHaveBeenCalledWith(11);
    expect(BrowserApi.createNewTab).not.toHaveBeenCalled();
  });

  it("focuses the manager tab while it shows an item", async () => {
    openTabs(`${base}?uilocation=tab&manager=1#/view-cipher?cipherId=x`);

    await service.openManageTab();

    expect(BrowserApi.focusTab).toHaveBeenCalledWith(1);
    expect(BrowserApi.createNewTab).not.toHaveBeenCalled();
  });

  it("focuses an unmarked manager tab from an earlier version", async () => {
    openTabs(`${base}?uilocation=tab#/manage`);

    await service.openManageTab();

    expect(BrowserApi.focusTab).toHaveBeenCalledWith(1);
  });
});
