import { ScrollingModule } from "@angular/cdk/scrolling";
import { CommonModule, Location } from "@angular/common";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import { map, switchMap } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CipherId } from "@bitwarden/common/types/guid";
import { FolderService } from "@bitwarden/common/vault/abstractions/folder/folder.service.abstraction";
import { CipherType } from "@bitwarden/common/vault/enums";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { CIPHER_MENU_ITEMS } from "@bitwarden/common/vault/types/cipher-menu-items";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import {
  DialogService,
  MenuModule,
  ScrollLayoutDirective,
  SkeletonComponent,
} from "@bitwarden/components";
import { DecryptionFailureDialogComponent, PasswordRepromptService } from "@bitwarden/vault";

import { PopupPageComponent } from "../../../../platform/popup/layout/popup-page.component";
import { VAULT_MANAGE_ROUTE } from "../../services/vault-manage-navigation.service";
import { ROUTES_AFTER_EDIT_DELETION } from "../../services/vault-popup-after-deletion-navigation.service";
import { VaultPopupItemsService } from "../../services/vault-popup-items.service";

import { VaultManageBulkService } from "./vault-manage-bulk.service";
import {
  buildRows,
  countBy,
  filterRows,
  formatFullDate,
  formatModified,
  MANAGE_TYPES,
  ManageRow,
  ManageSortDir,
  ManageSortKey,
  rowDate,
  sortRows,
  toCipherType,
  toManageSortKey,
} from "./vault-manage-rows";
import { VaultManageSelection } from "./vault-manage-selection";
import { VaultManageStateService } from "./vault-manage-state.service";

/** Query param value for "items in no folder". */
const NO_FOLDER_PARAM = "none";

/** Height of one table row in pixels; keep in step with `.vm-table td` in flat-manage.css. */
const MANAGE_ROW_HEIGHT = 38;

/** Input types that are controls, not text entry: shortcuts still apply while they have focus. */
const NON_TEXT_INPUTS = ["checkbox", "radio", "button", "submit", "reset"];

/**
 * Full-page vault manager, opened in its own extension tab: a searchable, filterable table of all
 * items (or the trash) with multi-select and bulk move, favorite, delete and restore.
 *
 * Search, filters, trash mode and sort live in the URL; selection and scroll position are kept by
 * {@link VaultManageStateService}, so returning from an item page restores the same view.
 */
@Component({
  selector: "app-vault-manage",
  templateUrl: "vault-manage.component.html",
  imports: [
    CommonModule,
    JslibModule,
    MenuModule,
    PopupPageComponent,
    ScrollingModule,
    ScrollLayoutDirective,
    SkeletonComponent,
  ],
  providers: [VaultManageBulkService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: "vault-manage-page",
    "(document:keydown)": "onKeydown($event)",
  },
})
export class VaultManageComponent {
  private readonly itemsService = inject(VaultPopupItemsService);
  private readonly folderService = inject(FolderService);
  private readonly accountService = inject(AccountService);
  private readonly restrictedItemTypesService = inject(RestrictedItemTypesService);
  private readonly i18nService = inject(I18nService);
  private readonly dialogService = inject(DialogService);
  private readonly passwordRepromptService = inject(PasswordRepromptService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly stateService = inject(VaultManageStateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected readonly bulk = inject(VaultManageBulkService);

  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>("searchInput");
  private readonly pageRoot = viewChild<ElementRef<HTMLElement>>("pageRoot");
  private readonly bar = viewChild<ElementRef<HTMLElement>>("bar");

  protected readonly selection = new VaultManageSelection();
  protected readonly skeletonRows = [0, 1, 2, 3, 4, 5, 6, 7];
  /**
   * The height of a table row in pixels (flat-manage.css `.vm-table td`). Only the rows near the
   * viewport are in the DOM (virtual scroll), so every row must be exactly this tall.
   */
  protected readonly rowHeight = MANAGE_ROW_HEIGHT;
  protected readonly SortKey = ManageSortKey;
  protected readonly CipherType = CipherType;

  private readonly params = this.route.snapshot.queryParamMap;
  protected readonly query = signal(this.params.get("q") ?? "");
  /** `undefined` = all folders, `null` = no folder, otherwise a folder id. */
  protected readonly folderFilter = signal<string | null | undefined>(
    this.params.get("folder") === NO_FOLDER_PARAM ? null : (this.params.get("folder") ?? undefined),
  );
  protected readonly typeFilter = signal<CipherType | undefined>(
    toCipherType(this.params.get("type")),
  );
  protected readonly trash = signal(this.params.get("trash") === "1");
  protected readonly sortKey = signal<ManageSortKey>(
    toManageSortKey(this.params.get("sort")) ?? ManageSortKey.Name,
  );
  protected readonly sortDir = signal<ManageSortDir>(
    this.params.get("dir") === ManageSortDir.Desc ? ManageSortDir.Desc : ManageSortDir.Asc,
  );

  private readonly active = toSignal(this.itemsService.activeCiphers$);
  private readonly deleted = toSignal(this.itemsService.deletedCiphers$);

  protected readonly folders = toSignal(
    this.accountService.activeAccount$.pipe(
      getUserId,
      switchMap((userId) => this.folderService.folderViews$(userId)),
      // The service appends a synthetic "No folder" entry (id ""); the menus list it separately.
      map((folders) => folders.filter((f) => !!f.id)),
    ),
    { initialValue: [] },
  );

  protected readonly newItemTypes = toSignal(
    this.restrictedItemTypesService.restricted$.pipe(
      map((restricted) =>
        CIPHER_MENU_ITEMS.filter((item) => !restricted.some((r) => r.cipherType === item.type)),
      ),
    ),
    { initialValue: [] },
  );

  protected readonly loading = computed(() =>
    this.trash() ? this.deleted() === undefined : this.active() === undefined,
  );

  private readonly folderNames = computed(
    () => new Map(this.folders().map((f) => [String(f.id), f.name])),
  );

  private readonly activeRows = computed(() => buildRows(this.active() ?? [], this.folderNames()));
  private readonly deletedRows = computed(() =>
    buildRows(this.deleted() ?? [], this.folderNames()),
  );
  private readonly sourceRows = computed(() =>
    this.trash() ? this.deletedRows() : this.activeRows(),
  );

  protected readonly activeCount = computed(() => this.activeRows().length);
  protected readonly trashCount = computed(() => this.deletedRows().length);

  protected readonly filtering = computed(
    () =>
      this.query().trim() !== "" ||
      this.folderFilter() !== undefined ||
      this.typeFilter() !== undefined,
  );

  protected readonly rows = computed(() =>
    sortRows(
      filterRows(this.sourceRows(), {
        query: this.query(),
        folderId: this.folderFilter(),
        type: this.typeFilter(),
      }),
      this.sortKey(),
      this.sortDir(),
      this.i18nService.collator ?? new Intl.Collator(undefined, { sensitivity: "base" }),
      (row) => this.i18nService.t(row.typeLabelKey),
    ),
  );

  private readonly selectableIds = computed(() =>
    this.rows()
      .filter((r) => r.selectable)
      .map((r) => r.id),
  );

  protected readonly headerState = computed(() => this.selection.stateOf(this.selectableIds()));

  protected readonly selectedRows = computed(() => {
    const ids = this.selection.ids();
    return this.rows().filter((r) => ids.has(r.id));
  });

  protected readonly allSelectedFavorite = computed(() =>
    this.selectedRows().every((r) => r.favorite),
  );
  protected readonly anySelectedFavorite = computed(() =>
    this.selectedRows().some((r) => r.favorite),
  );

  /**
   * Set synchronously when a bulk action starts, before its permission check, password prompt and
   * confirmation, so a double click or a held Delete key cannot start it twice.
   */
  private readonly pending = signal(false);
  protected readonly busy = computed(() => this.pending() || this.bulk.progress() != null);

  /** Per-type counts for the type menu, within the current search and folder. */
  protected readonly typeOptions = computed(() => {
    const scoped = filterRows(this.sourceRows(), {
      query: this.query(),
      folderId: this.folderFilter(),
      type: undefined,
    });
    const counts = countBy(scoped, (row) => row.type);
    return MANAGE_TYPES.filter((t) => counts.has(t.type) || t.type === this.typeFilter()).map(
      (t) => ({ ...t, count: counts.get(t.type) ?? 0 }),
    );
  });

  /** Per-folder counts for the folder menu (`null` = no folder), within the search and type. */
  protected readonly folderCounts = computed(() =>
    countBy(
      filterRows(this.sourceRows(), {
        query: this.query(),
        folderId: undefined,
        type: this.typeFilter(),
      }),
      (row) => row.folderId,
    ),
  );

  /**
   * The folder every selected item is in (`null` = all in no folder), for the Move menu's check
   * mark; `undefined` when the selection spans folders.
   */
  protected readonly moveCurrent = computed(() => {
    const folderIds = new Set(this.selectedRows().map((r) => r.folderId));
    return folderIds.size === 1 ? [...folderIds][0] : undefined;
  });

  protected readonly folderLabel = computed(() => {
    const id = this.folderFilter();
    if (id === undefined) {
      return this.i18nService.t("allFolders");
    }
    return id === null
      ? this.i18nService.t("noneFolder")
      : (this.folderNames().get(id) ?? this.i18nService.t("allFolders"));
  });

  protected readonly typeLabel = computed(() => {
    const type = this.typeFilter();
    const info = MANAGE_TYPES.find((t) => t.type === type);
    return this.i18nService.t(info ? info.labelKey : "allTypes");
  });

  /** The secondary column holds usernames for logins and other details for other types. */
  protected readonly detailsLabelKey = computed(() =>
    this.typeFilter() === CipherType.Login ? "username" : "itemDetailsColumn",
  );

  /** Search and filters only help when the list has something to narrow down. */
  protected readonly showFilters = computed(
    () => this.filtering() || this.loading() || this.sourceRows().length > 0,
  );

  /** The manager URL for the current search, filters, trash mode and sort. */
  private readonly viewUrl = computed(() => {
    const folder = this.folderFilter();
    const queryParams = {
      q: this.query() || null,
      folder: folder === null ? NO_FOLDER_PARAM : (folder ?? null),
      type: this.typeFilter() ?? null,
      trash: this.trash() ? "1" : null,
      sort: this.sortKey() === ManageSortKey.Name ? null : this.sortKey(),
      dir: this.sortDir() === ManageSortDir.Asc ? null : this.sortDir(),
    };
    return this.router.serializeUrl(
      this.router.createUrlTree([`/${VAULT_MANAGE_ROUTE}`], { queryParams }),
    );
  });

  private readonly now = new Date();
  private readonly locale = this.i18nService.translationLocale ?? navigator.language;
  private readonly yesterday = this.i18nService.t("yesterday");

  /**
   * The page's scroll container and its last position (kept up to date, since the view is gone by
   * the time the component saves it), and where to scroll once restored rows have rendered.
   */
  private readonly scroll: { el: HTMLElement | null; top: number; restoreTo: number | null } = {
    el: null,
    top: 0,
    restoreTo: null,
  };

  constructor() {
    const snapshot = this.stateService.take(this.viewUrl());
    if (snapshot) {
      this.selection.restore(snapshot.ids, snapshot.anchor);
      this.scroll.restoreTo = snapshot.scrollTop;
    }

    // Selection only ever covers rows the user can see: drop ids whose rows were deleted,
    // restored or filtered out. Not while loading, or a restored selection would be dropped.
    effect(() => {
      if (this.loading()) {
        return;
      }
      const visible = this.selectableIds();
      untracked(() => this.selection.prune(visible));
    });

    // Keep the view in the URL without a router navigation (which would rebuild the page).
    effect(() => {
      const url = this.viewUrl();
      untracked(() => this.location.replaceState(url));
    });

    // Scroll back to where the user left once the restored rows are on screen.
    effect(() => {
      if (this.loading() || this.scroll.restoreTo == null) {
        return;
      }
      const top = this.scroll.restoreTo;
      this.scroll.restoreTo = null;
      afterNextRender(() => this.restoreScroll(top), { injector: this.injector });
    });

    const onScroll = () => (this.scroll.top = this.scroll.el?.scrollTop ?? 0);
    let resizeObserver: ResizeObserver | undefined;
    afterNextRender(() => {
      this.scroll.el = this.host.nativeElement.querySelector<HTMLElement>(
        "[data-testid=popup-layout-scroll-region]",
      );
      this.scroll.el?.addEventListener("scroll", onScroll, { passive: true });

      // The toolbar wraps onto two rows in a narrow tab; the sticky column heads sit below it.
      const bar = this.bar()?.nativeElement;
      const root = this.pageRoot()?.nativeElement;
      if (bar && root && typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() =>
          root.style.setProperty("--vm-bar-h", `${bar.offsetHeight}px`),
        );
        resizeObserver.observe(bar);
      }
    });

    inject(DestroyRef).onDestroy(() => {
      this.scroll.el?.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      this.stateService.save({
        url: this.viewUrl(),
        ...this.selection.snapshot(),
        scrollTop: this.scroll.top,
      });
    });
  }

  /**
   * Scrolls back to `top`. The virtual list sets its full height a moment after the rows arrive,
   * and until then the browser clamps the offset, so this retries over a few frames.
   */
  private restoreScroll(top: number, attempts = 12): void {
    const el = this.scroll.el;
    if (el == null) {
      return;
    }
    el.scrollTop = top;
    this.scroll.top = el.scrollTop;
    if (attempts > 0 && Math.abs(el.scrollTop - top) > 1) {
      requestAnimationFrame(() => this.restoreScroll(top, attempts - 1));
    }
  }

  protected dateLabel(row: ManageRow): string {
    return formatModified(rowDate(row), this.now, this.locale, this.yesterday);
  }

  protected dateTitle(row: ManageRow): string {
    return formatFullDate(rowDate(row), this.locale);
  }

  protected trackRow(_index: number, row: ManageRow): string {
    return row.id;
  }

  protected setQuery(value: string): void {
    this.query.set(value);
  }

  protected setFolderFilter(id: string | null | undefined): void {
    this.folderFilter.set(id);
  }

  protected setTypeFilter(type: CipherType | undefined): void {
    this.typeFilter.set(type);
  }

  protected setTrash(on: boolean): void {
    if (this.trash() !== on) {
      this.selection.clear();
      this.trash.set(on);
    }
  }

  protected clearFilters(): void {
    this.query.set("");
    this.folderFilter.set(undefined);
    this.typeFilter.set(undefined);
  }

  protected sortBy(key: ManageSortKey): void {
    if (this.sortKey() === key) {
      this.sortDir.set(
        this.sortDir() === ManageSortDir.Asc ? ManageSortDir.Desc : ManageSortDir.Asc,
      );
      return;
    }
    this.sortKey.set(key);
    // Newest first is the useful default for dates.
    this.sortDir.set(key === ManageSortKey.Modified ? ManageSortDir.Desc : ManageSortDir.Asc);
  }

  protected ariaSort(key: ManageSortKey): "ascending" | "descending" | "none" {
    if (this.sortKey() !== key) {
      return "none";
    }
    return this.sortDir() === ManageSortDir.Asc ? "ascending" : "descending";
  }

  protected toggleAll(): void {
    this.selection.setAll(this.selectableIds(), this.headerState() !== "all");
  }

  protected toggleRow(row: ManageRow, event: MouseEvent): void {
    event.stopPropagation();
    if (!row.selectable) {
      return;
    }
    // Shift-click would otherwise select the text between the two rows.
    if (event.shiftKey) {
      window.getSelection()?.removeAllRanges();
    }
    this.selection.toggle(row.id, event.shiftKey, this.selectableIds());
  }

  protected async onRowClick(row: ManageRow, event: MouseEvent): Promise<void> {
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      this.toggleRow(row, event);
      return;
    }
    await this.open(row);
  }

  protected async open(row: ManageRow): Promise<void> {
    const cipher = row.cipher;
    if (CipherViewLikeUtils.decryptionFailure(cipher)) {
      DecryptionFailureDialogComponent.open(this.dialogService, {
        cipherIds: [row.id as CipherId],
      });
      return;
    }
    if (!(await this.passwordRepromptService.passwordRepromptCheck(cipher))) {
      return;
    }
    await this.router.navigate(["/view-cipher"], {
      queryParams: {
        cipherId: row.id,
        type: row.type,
        routeAfterDeletion: ROUTES_AFTER_EDIT_DELETION.manage,
      },
    });
  }

  protected async newItem(type: CipherType): Promise<void> {
    const folder = this.folderFilter();
    await this.router.navigate(["/add-cipher"], {
      queryParams: {
        type: type.toString(),
        routeAfterDeletion: ROUTES_AFTER_EDIT_DELETION.manage,
        ...(folder ? { folderId: folder } : {}),
      },
    });
  }

  protected async moveTo(folderId: string | null): Promise<void> {
    await this.runBulk(() => this.bulk.moveToFolder(this.selectedCiphers(), folderId));
  }

  protected async setFavorite(favorite: boolean): Promise<void> {
    await this.runBulk(() => this.bulk.setFavorite(this.selectedCiphers(), favorite));
  }

  protected async deleteSelected(): Promise<void> {
    await this.runBulk(() =>
      this.trash()
        ? this.bulk.deletePermanently(this.selectedCiphers())
        : this.bulk.moveToTrash(this.selectedCiphers()),
    );
  }

  protected async restoreSelected(): Promise<void> {
    await this.runBulk(() => this.bulk.restore(this.selectedCiphers()));
  }

  /** Permanently deletes everything in the trash (whatever the search or filters show). */
  protected async emptyTrash(): Promise<void> {
    const all = this.deletedRows().filter((r) => r.selectable);
    if (this.busy() || all.length === 0) {
      return;
    }
    this.pending.set(true);
    try {
      if (await this.bulk.emptyTrash(all.map((r) => r.cipher))) {
        this.selection.clear();
      }
    } finally {
      this.pending.set(false);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    // Menus and dialogs live in the CDK overlay and handle their own keys. By the time a key
    // bubbles here the overlay may already have closed (and removed its pane), so also skip keys
    // it consumed or that started inside it: Escape that closes a menu must not clear the selection.
    if (
      event.defaultPrevented ||
      event
        .composedPath()
        .some((n) => n instanceof HTMLElement && n.classList.contains("cdk-overlay-container")) ||
      document.querySelector(".cdk-overlay-container .cdk-overlay-pane")
    ) {
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    // Only text entry counts as typing: a focused row checkbox must not switch shortcuts off.
    const typing =
      !!target &&
      (target.isContentEditable ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && !NON_TEXT_INPUTS.includes(target.type)));
    const mod = event.ctrlKey || event.metaKey;

    if (event.key === "Escape") {
      if (this.selection.count() > 0) {
        this.selection.clear();
        event.preventDefault();
      } else if (typing && target === this.searchInput()?.nativeElement && this.query()) {
        this.query.set("");
        event.preventDefault();
      }
      return;
    }
    if (typing) {
      return;
    }
    if (mod && event.key.toLowerCase() === "a") {
      event.preventDefault();
      this.selection.setAll(this.selectableIds(), true);
    } else if (event.key === "/" && !mod) {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    } else if (
      (event.key === "Delete" || (event.key === "Backspace" && event.metaKey)) &&
      !event.repeat &&
      this.selection.count() > 0 &&
      !this.busy()
    ) {
      event.preventDefault();
      void this.deleteSelected();
    }
  }

  private selectedCiphers() {
    return this.selectedRows().map((r) => r.cipher);
  }

  private async runBulk(action: () => Promise<boolean>): Promise<void> {
    if (this.busy() || this.selection.count() === 0) {
      return;
    }
    this.pending.set(true);
    try {
      if (await action()) {
        this.selection.clear();
      }
    } finally {
      this.pending.set(false);
    }
  }
}
