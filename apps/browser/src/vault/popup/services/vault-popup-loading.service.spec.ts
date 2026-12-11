import { TestBed } from "@angular/core/testing";
import { firstValueFrom, skip, Subject } from "rxjs";

import { VaultCopyButtonsService } from "@bitwarden/vault";

import { VaultPopupItemsService } from "./vault-popup-items.service";
import { VaultPopupListFiltersService } from "./vault-popup-list-filters.service";
import { VaultPopupLoadingService } from "./vault-popup-loading.service";

describe("VaultPopupLoadingService", () => {
  let service: VaultPopupLoadingService;
  let itemsLoading$: Subject<boolean>;
  let allFilters$: Subject<any>;
  let showQuickCopyActions$: Subject<boolean>;

  beforeEach(() => {
    itemsLoading$ = new Subject<boolean>();
    allFilters$ = new Subject<any>();
    showQuickCopyActions$ = new Subject<boolean>();

    TestBed.configureTestingModule({
      providers: [
        VaultPopupLoadingService,
        { provide: VaultPopupItemsService, useValue: { loading$: itemsLoading$ } },
        { provide: VaultPopupListFiltersService, useValue: { allFilters$ } },
        {
          provide: VaultCopyButtonsService,
          useValue: { showQuickCopyActions$: showQuickCopyActions$ },
        },
      ],
    });

    service = TestBed.inject(VaultPopupLoadingService);
  });

  /** Emits on all filter and copy-actions streams so the outer combineLatest unblocks. */
  const unblockFilters = (loading = false) => {
    itemsLoading$.next(loading);
    allFilters$.next([[], [], []]);
    showQuickCopyActions$.next(true);
  };

  it("emits true initially", async () => {
    const loading = await firstValueFrom(service.loading$);

    expect(loading).toBe(true);
  });

  it("emits false when items are loaded and filters are available", async () => {
    const loadingPromise = firstValueFrom(service.loading$.pipe(skip(1)));

    unblockFilters(false);

    expect(await loadingPromise).toBe(false);
  });

  it("emits true when items are loading", async () => {
    const loadingPromise = firstValueFrom(service.loading$.pipe(skip(2)));

    unblockFilters(false);
    itemsLoading$.next(true);

    expect(await loadingPromise).toBe(true);
  });

  it("stays loading until the filters are populated", async () => {
    const emissions: boolean[] = [];
    const sub = service.loading$.subscribe((v) => emissions.push(v));

    itemsLoading$.next(false);
    showQuickCopyActions$.next(true);

    expect(emissions).toEqual([true]);
    sub.unsubscribe();
  });
});
