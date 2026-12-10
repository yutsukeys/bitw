import { Location } from "@angular/common";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, UrlSerializer, UrlTree } from "@angular/router";
import { RouterTestingModule } from "@angular/router/testing";
import { mock } from "jest-mock-extended";
import { firstValueFrom, of } from "rxjs";

import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { GlobalStateProvider } from "@bitwarden/common/platform/state";
import {
  FakeGlobalStateProvider,
  FakeStateProvider,
  mockAccountServiceWith,
} from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";

import { POPUP_ROUTE_HISTORY_KEY } from "../../services/popup-view-cache-background.service";

import {
  inFullPageTab,
  PopupRouterCacheService,
  popupRouterCacheGuard,
  resetPopupRouteHistory,
} from "./popup-router-cache.service";

const flushPromises = async () => await new Promise(process.nextTick);

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  template: "",
  standalone: false,
})
export class EmptyComponent {}

describe("Popup router cache guard", () => {
  const configServiceMock = mock<ConfigService>();
  const fakeGlobalStateProvider = new FakeGlobalStateProvider();

  let testBed: TestBed;
  let serializer: UrlSerializer;
  let router: Router;

  let service: PopupRouterCacheService;

  beforeEach(async () => {
    jest.spyOn(configServiceMock, "getFeatureFlag$").mockReturnValue(of(true));

    testBed = TestBed.configureTestingModule({
      imports: [
        RouterTestingModule.withRoutes([
          { path: "a", component: EmptyComponent },
          { path: "b", component: EmptyComponent },
          {
            path: "c",
            component: EmptyComponent,
            data: { doNotSaveUrl: true },
          },
        ]),
      ],
      providers: [
        { provide: ConfigService, useValue: configServiceMock },
        { provide: GlobalStateProvider, useValue: fakeGlobalStateProvider },
      ],
    });

    await testBed.compileComponents();

    router = testBed.inject(Router);
    serializer = testBed.inject(UrlSerializer);

    service = testBed.inject(PopupRouterCacheService);

    await service.setHistory([]);
  });

  it("returns true if the history stack is empty", async () => {
    const response = await firstValueFrom(
      testBed.runInInjectionContext(() => popupRouterCacheGuard()),
    );

    expect(response).toBe(true);
  });

  it("returns true if the history stack is null", async () => {
    await service.setHistory(null);

    const response = await firstValueFrom(
      testBed.runInInjectionContext(() => popupRouterCacheGuard()),
    );

    expect(response).toBe(true);
  });

  it("redirects to the latest stored route", async () => {
    await router.navigate(["a"]);
    await router.navigate(["b"]);

    const response = (await firstValueFrom(
      testBed.runInInjectionContext(() => popupRouterCacheGuard()),
    )) as UrlTree;

    expect(serializer.serialize(response)).toBe("/b");
  });

  it("back method redirects to the previous route", async () => {
    await router.navigate(["a"]);
    await router.navigate(["b"]);

    // wait for router events subscription
    await flushPromises();

    expect(await firstValueFrom(service.history$())).toEqual([
      {
        options: {
          resetRouterCacheOnTabChange: false,
        },
        url: "/a",
      },
      {
        options: {
          resetRouterCacheOnTabChange: false,
        },
        url: "/b",
      },
    ]);

    await service.back();

    expect(await firstValueFrom(service.history$())).toEqual([
      {
        options: {
          resetRouterCacheOnTabChange: false,
        },
        url: "/a",
      },
    ]);
  });

  it("does not save ignored routes", async () => {
    await router.navigate(["a"]);
    await router.navigate(["b"]);
    await router.navigate(["c"]);

    const response = (await firstValueFrom(
      testBed.runInInjectionContext(() => popupRouterCacheGuard()),
    )) as UrlTree;

    expect(serializer.serialize(response)).toBe("/b");
  });

  it("does not save duplicate routes", async () => {
    await router.navigate(["a"]);
    await router.navigate(["a"]);

    await flushPromises();

    expect(await firstValueFrom(service.history$())).toEqual([
      {
        options: {
          resetRouterCacheOnTabChange: false,
        },
        url: "/a",
      },
    ]);
  });
});

describe("Popup router cache in a full-page tab (?uilocation=tab)", () => {
  const fakeGlobalStateProvider = new FakeGlobalStateProvider();
  const cached = [{ url: "/tabs/vault" }, { url: "/view-cipher?cipherId=gone" }];
  let originalUrl: string;

  beforeEach(async () => {
    originalUrl = window.location.href;
    TestBed.configureTestingModule({
      imports: [RouterTestingModule.withRoutes([{ path: "a", component: EmptyComponent }])],
      providers: [{ provide: GlobalStateProvider, useValue: fakeGlobalStateProvider }],
    });
    await fakeGlobalStateProvider.get(POPUP_ROUTE_HISTORY_KEY).update(() => cached);
  });

  afterEach(() => {
    window.history.replaceState(null, "", originalUrl);
  });

  const create = () => TestBed.runInInjectionContext(() => new PopupRouterCacheService());

  it("replays the popup's routes into the toolbar popup", async () => {
    const go = jest.spyOn(TestBed.inject(Location), "go");
    create();
    await flushPromises();

    expect(go.mock.calls.map(([url]) => url)).toEqual(cached.map((h) => h.url));
  });

  it("neither replays nor redirects to the popup's routes in a tab", async () => {
    window.history.replaceState(null, "", "/popup/index.html?uilocation=tab#/manage");
    const go = jest.spyOn(TestBed.inject(Location), "go");
    create();
    await flushPromises();

    expect(go).not.toHaveBeenCalled();
    const response = await firstValueFrom(
      TestBed.runInInjectionContext(() => popupRouterCacheGuard()),
    );
    expect(response).toBe(true);
  });

  it("does not record the tab's own routes", async () => {
    window.history.replaceState(null, "", "/popup/index.html?uilocation=tab#/manage");
    create();
    await TestBed.inject(Router).navigate(["a"]);
    await flushPromises();

    expect(
      await firstValueFrom(fakeGlobalStateProvider.get(POPUP_ROUTE_HISTORY_KEY).state$),
    ).toEqual(cached);
  });

  it("treats a popout window like the popup", () => {
    window.history.replaceState(null, "", "/popup/index.html?uilocation=popout#/tabs/vault");
    expect(inFullPageTab(window)).toBe(false);
    window.history.replaceState(null, "", "/popup/index.html?uilocation=tab#/manage");
    expect(inFullPageTab(window)).toBe(true);
  });
});

describe("resetPopupRouteHistory", () => {
  it("empties the history the popup would restore, as the popup does itself", async () => {
    const stateProvider = new FakeStateProvider(mockAccountServiceWith("user-1" as UserId));
    const history = stateProvider.getGlobal(POPUP_ROUTE_HISTORY_KEY);
    await history.update(() => [{ url: "/vault-settings" }]);

    await resetPopupRouteHistory(stateProvider);

    expect(await firstValueFrom(history.state$)).toEqual([]);
  });
});
