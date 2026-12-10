import { mock } from "jest-mock-extended";
import { BehaviorSubject, firstValueFrom } from "rxjs";

import { GlobalState, StateProvider } from "@bitwarden/common/platform/state";

import { BrowserApi } from "../browser/browser-api";

import BrowserInitialInstallService from "./browser-initial-install.service";

describe("BrowserInitialInstallService", () => {
  let service: BrowserInitialInstallService;
  let state$: BehaviorSubject<boolean | null>;
  let globalState: GlobalState<boolean>;

  beforeEach(() => {
    state$ = new BehaviorSubject<boolean | null>(null);
    globalState = mock<GlobalState<boolean>>();
    Object.defineProperty(globalState, "state$", { value: state$ });
    (globalState.update as jest.Mock).mockImplementation(
      async (fn: (current: boolean | null) => boolean) => {
        state$.next(fn(state$.value));
        return state$.value;
      },
    );
    const stateProvider = mock<StateProvider>();
    stateProvider.getGlobal.mockReturnValue(globalState);

    service = new BrowserInitialInstallService(stateProvider);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reports not installed until setup has run", async () => {
    expect(await firstValueFrom(service.extensionInstalled$)).toBe(false);
  });

  it("stores the installed flag", async () => {
    await service.setExtensionInstalled(true);

    expect(await firstValueFrom(service.extensionInstalled$)).toBe(true);
  });

  it("never opens a welcome or marketing tab", async () => {
    const createNewTab = jest.spyOn(BrowserApi, "createNewTab").mockResolvedValue({} as any);

    await service.setExtensionInstalled(true);

    expect(createNewTab).not.toHaveBeenCalled();
    expect("displayWelcomePage" in service).toBe(false);
  });
});
