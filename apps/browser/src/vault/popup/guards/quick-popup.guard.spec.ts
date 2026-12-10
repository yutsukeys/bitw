import { TestBed } from "@angular/core/testing";
import { ActivatedRouteSnapshot, RouterStateSnapshot } from "@angular/router";

import { StateProvider } from "@bitwarden/common/platform/state";
import { FakeStateProvider, mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../../../platform/browser/browser-api";
import { POPUP_ROUTE_HISTORY_KEY } from "../../../platform/services/popup-view-cache-background.service";

import { quickPopupGuard } from "./quick-popup.guard";

describe("quickPopupGuard", () => {
  let stateProvider: FakeStateProvider;

  const runGuard = () =>
    TestBed.runInInjectionContext(() =>
      quickPopupGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    );

  beforeEach(() => {
    stateProvider = new FakeStateProvider(mockAccountServiceWith("user-1" as UserId));
    TestBed.configureTestingModule({
      providers: [{ provide: StateProvider, useValue: stateProvider }],
    });
    // A same-document URL, so the guard's navigation stays inside jsdom.
    jest.spyOn(BrowserApi, "getRuntimeURL").mockReturnValue("http://localhost/#quick-popup");
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("sends the toolbar popup's vault to the quick popup and forgets the route history", async () => {
    await stateProvider.getGlobal(POPUP_ROUTE_HISTORY_KEY).update(() => [{ url: "/edit-cipher" }]);

    const result = await runGuard();

    expect(result).toBe(false);
    expect(BrowserApi.getRuntimeURL).toHaveBeenCalledWith("popup/quick.html");
    expect(window.location.hash).toBe("#quick-popup");
    expect(stateProvider.global.getFake(POPUP_ROUTE_HISTORY_KEY).nextMock).toHaveBeenCalledWith([]);
  });

  it.each(["popout", "sidebar", "tab"])("keeps the vault list in the %s", async (location) => {
    window.history.replaceState(null, "", `/?uilocation=${location}`);

    expect(await runGuard()).toBe(true);
    expect(BrowserApi.getRuntimeURL).not.toHaveBeenCalled();
  });
});
