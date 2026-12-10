import { Location } from "@angular/common";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { mock, MockProxy } from "jest-mock-extended";
import { of } from "rxjs";

import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";

import { PopupRouterCacheService } from "../../../platform/popup/view-cache/popup-router-cache.service";
import { RouteHistoryCacheState } from "../../../platform/services/popup-view-cache-background.service";

import {
  ROUTES_AFTER_EDIT_DELETION,
  VaultPopupAfterDeletionNavigationService,
} from "./vault-popup-after-deletion-navigation.service";
import { VaultPopupScrollPositionService } from "./vault-popup-scroll-position.service";

describe("VaultPopupAfterDeletionNavigationService", () => {
  let service: VaultPopupAfterDeletionNavigationService;

  let router: MockProxy<Router>;
  let location: MockProxy<Location>;
  let popupRouterCacheService: MockProxy<PopupRouterCacheService>;
  let scrollPositionService: MockProxy<VaultPopupScrollPositionService>;
  let platformUtilsService: MockProxy<PlatformUtilsService>;

  beforeEach(() => {
    router = mock<Router>();
    location = mock<Location>();
    popupRouterCacheService = mock<PopupRouterCacheService>();
    scrollPositionService = mock<VaultPopupScrollPositionService>();
    platformUtilsService = mock<PlatformUtilsService>();

    router.navigate.mockResolvedValue(true);
    platformUtilsService.isFirefox.mockReturnValue(false);

    TestBed.configureTestingModule({
      providers: [
        VaultPopupAfterDeletionNavigationService,
        { provide: Router, useValue: router },
        { provide: Location, useValue: location },
        { provide: PopupRouterCacheService, useValue: popupRouterCacheService },
        { provide: VaultPopupScrollPositionService, useValue: scrollPositionService },
        { provide: PlatformUtilsService, useValue: platformUtilsService },
      ],
    });

    service = TestBed.inject(VaultPopupAfterDeletionNavigationService);
  });

  describe("navigateAfterDeletion", () => {
    describe("scroll position reset", () => {
      it("stops the scroll position service on non-Firefox browsers", async () => {
        platformUtilsService.isFirefox.mockReturnValue(false);

        await service.navigateAfterDeletion();

        expect(scrollPositionService.stop).toHaveBeenCalledWith(true);
      });

      it("does not stop the scroll position service on Firefox", async () => {
        platformUtilsService.isFirefox.mockReturnValue(true);

        await service.navigateAfterDeletion();

        expect(scrollPositionService.stop).not.toHaveBeenCalled();
      });
    });

    describe("default route (tabsVault)", () => {
      it("navigates to the vault tab by default", async () => {
        await service.navigateAfterDeletion();

        expect(router.navigate).toHaveBeenCalledWith(["/tabs/vault"]);
      });

      it("navigates to the vault tab when explicitly provided", async () => {
        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.tabsVault);

        expect(router.navigate).toHaveBeenCalledWith(["/tabs/vault"]);
      });

      it("does not check popup history", async () => {
        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.tabsVault);

        expect(popupRouterCacheService.history$).not.toHaveBeenCalled();
      });
    });

    describe("non-default route", () => {
      const historyWithArchive: RouteHistoryCacheState[] = [
        { url: "/tabs/vault" } as RouteHistoryCacheState,
        { url: "/archive" } as RouteHistoryCacheState,
        { url: "/view-cipher" } as RouteHistoryCacheState,
        { url: "/edit-cipher" } as RouteHistoryCacheState,
      ];

      it("walks back through history when the route is found", async () => {
        popupRouterCacheService.history$.mockReturnValue(of(historyWithArchive));

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.archive);

        // archive is at index 1, current is index 3 (length - 1), so stepsBack = 1 - 3 = -2
        expect(location.historyGo).toHaveBeenCalledWith(-2);
        expect(router.navigate).not.toHaveBeenCalled();
      });

      it("falls back to router.navigate when the route is not in history", async () => {
        const historyWithoutArchive: RouteHistoryCacheState[] = [
          { url: "/tabs/vault" } as RouteHistoryCacheState,
          { url: "/view-cipher" } as RouteHistoryCacheState,
          { url: "/edit-cipher" } as RouteHistoryCacheState,
        ];
        popupRouterCacheService.history$.mockReturnValue(of(historyWithoutArchive));

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.archive);

        expect(location.historyGo).not.toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledWith(["/archive"]);
      });
    });

    describe("manager route (full-page tab)", () => {
      let originalUrl: string;
      let path: string;
      let onPopState: (() => void) | undefined;

      beforeEach(() => {
        originalUrl = window.location.href;
        window.history.replaceState(null, "", "/popup/index.html?uilocation=tab#/view-cipher");
        path = "/view-cipher?cipherId=1&routeAfterDeletion=%2Fmanage";
        onPopState = undefined;
        location.path.mockImplementation(() => path);
        location.subscribe.mockImplementation((next) => {
          onPopState = next as () => void;
          return { unsubscribe: jest.fn(), closed: false };
        });
      });

      afterEach(() => {
        jest.useRealTimers();
        window.history.replaceState(null, "", originalUrl);
      });

      const landOn = (url: string) =>
        location.historyGo.mockImplementation(() => {
          path = url;
          onPopState?.();
        });

      it("steps back one page from the item to the manager", async () => {
        landOn("/manage?q=red");

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.manage);

        expect(location.historyGo).toHaveBeenCalledWith(-1);
        expect(router.navigate).not.toHaveBeenCalled();
        expect(popupRouterCacheService.history$).not.toHaveBeenCalled();
      });

      it("steps back two pages from the edit page opened from the item", async () => {
        path = "/edit-cipher?cipherId=1&routeAfterDeletion=%2Fmanage";
        landOn("/manage");

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.manage);

        expect(location.historyGo).toHaveBeenCalledWith(-2);
        expect(router.navigate).not.toHaveBeenCalled();
      });

      it("navigates to the manager when the step lands elsewhere", async () => {
        landOn("/tabs/vault");

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.manage);

        expect(router.navigate).toHaveBeenCalledWith(["/manage"], { replaceUrl: true });
      });

      it("navigates to the manager when there is no history to step back through", async () => {
        jest.useFakeTimers();

        const done = service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.manage);
        await jest.advanceTimersByTimeAsync(1000);
        await done;

        expect(router.navigate).toHaveBeenCalledWith(["/manage"], { replaceUrl: true });
      });

      it("goes to the vault instead outside a full-page tab", async () => {
        window.history.replaceState(null, "", "/popup/index.html");

        await service.navigateAfterDeletion(ROUTES_AFTER_EDIT_DELETION.manage);

        expect(location.historyGo).not.toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledWith(["/tabs/vault"]);
      });
    });
  });
});
