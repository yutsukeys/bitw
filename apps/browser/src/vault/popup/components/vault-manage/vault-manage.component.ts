import { ScrollingModule } from "@angular/cdk/scrolling";
import { CommonModule, Location } from "@angular/common";
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, ParamMap, Router } from "@angular/router";
import { map } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CipherId } from "@bitwarden/common/types/guid";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { CIPHER_MENU_ITEMS } from "@bitwarden/common/vault/types/cipher-menu-items";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import {
  DialogService,
  MenuModule,
  ScrollLayoutDirective,
  SkeletonComponent,
  SpinnerComponent,
} from "@bitwarden/components";
import { DecryptionFailureDialogComponent, PasswordRepromptService } from "@bitwarden/vault";

import { PopupPageComponent } from "../../../../platform/popup/layout/popup-page.component";
import { PASSKEY_FILTER, TypeFilter, withPasskeyTab } from "../../../passkey-filter";
import {
  VAULT_MANAGE_EDIT_PARAM,
  VAULT_MANAGE_ROUTE,
  VAULT_MANAGE_VIEW_PARAM,
} from "../../../vault-manage-tab";
import { ROUTES_AFTER_EDIT_DELETION } from "../../services/vault-popup-after-deletion-navigation.service";
import { VaultPopupItemsService } from "../../services/vault-popup-items.service";

import { VaultManageBulkService } from "./vault-manage-bulk.service";
import { VaultManageDetailComponent } from "./vault-manage-detail.component";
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
  toTypeFilter,
  toManageSortKey,
} from "./vault-manage-rows";
import { VaultManageSelection } from "./vault-manage-selection";
import { VaultManageStateService } from "./vault-manage-state.service";

/** Height of one table row in pixels; keep in step with `.vm-table td` in flat-manage.css. */
const MANAGE_ROW_HEIGHT = 38;

/** Input types that are controls, not text entry: shortcuts still apply while they have focus. */
const NON_TEXT_INPUTS = ["checkbox", "radio", "button", "submit", "reset"];

/**
 * Full-page vault manager, opened in its own extension tab: a searchable, filterable table of all
 * items (or the trash) as one flat list, with multi-select and bulk delete and restore.
 *
 * Search, filters, trash mode and sort live in the URL; selection and scroll position are kept by
 * {@link VaultManageStateService}, so returning from an item page restores the same view.
 */
// Default change detection on purpose: the detail panel hosts the shared item form, which updates
// itself asynchronously (it loads the item, and the password generator answers from a dialog).
// Under an OnPush ancestor those updates would not show until the next click.
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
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
    SpinnerComponent,
    VaultManageDetailComponent,
  ],
  providers: [VaultManageBulkService],
  host: {
    class: "vault-manage-page",
    "[class.vm-has-panel]": "openRow() != null",
    "(document:keydown)": "onKeydown($event)",
  },
})
export class VaultManageComponent {
  private readonly itemsService = inject(VaultPopupItemsService);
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
  protected readonly typeFilter = signal<TypeFilter | undefined>(
    toTypeFilter(this.params.get("type")),
  );
  protected readonly trash = signal(this.params.get("trash") === "1");
  /**
   * An item the URL asks for, not shown yet: the URL is not proof that the user may see the item,
   * so it goes through {@link showRequested} once the list is loaded.
   */
  private readonly requested = signal<{ id: string; fromOutside: boolean } | null>(
    this.requestIn(this.params),
  );
  protected readonly sortKey = signal<ManageSortKey>(
    toManageSortKey(this.params.get("sort")) ?? ManageSortKey.Name,
  );
  protected readonly sortDir = signal<ManageSortDir>(
    this.params.get("dir") === ManageSortDir.Desc ? ManageSortDir.Desc : ManageSortDir.Asc,
  );

  private readonly active = toSignal(this.itemsService.activeCiphers$);
  private readonly deleted = toSignal(this.itemsService.deletedCiphers$);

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

  private readonly activeRows = computed(() => buildRows(this.active() ?? [], this.i18nService));
  private readonly deletedRows = computed(() => buildRows(this.deleted() ?? [], this.i18nService));
  private readonly sourceRows = computed(() =>
    this.trash() ? this.deletedRows() : this.activeRows(),
  );

  protected readonly activeCount = computed(() => this.activeRows().length);
  protected readonly trashCount = computed(() => this.deletedRows().length);

  protected readonly filtering = computed(
    () => this.query().trim() !== "" || this.typeFilter() !== undefined,
  );

  protected readonly rows = computed(() =>
    sortRows(
      filterRows(this.sourceRows(), {
        query: this.query(),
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

  /**
   * Set synchronously when a bulk action starts, before its permission check, password prompt and
   * confirmation, so a double click or a held Delete key cannot start it twice.
   */
  private readonly pending = signal(false);
  protected readonly busy = computed(() => this.pending() || this.bulk.progress() != null);

  /** Per-type counts for the type tabs, within the current search. */
  protected readonly typeOptions = computed(() => {
    const scoped = filterRows(this.sourceRows(), { query: this.query(), type: undefined });
    const counts = countBy(scoped, (row) => row.type);
    const types: { type: TypeFilter; labelKey: string; count: number }[] = MANAGE_TYPES.filter(
      (t) => counts.has(t.type) || t.type === this.typeFilter(),
    ).map((t) => ({ ...t, count: counts.get(t.type) ?? 0 }));
    // Like the item types, the passkey tab is only there when it has something to show.
    const passkeys = scoped.filter((row) => row.passkey).length;
    if (passkeys === 0 && this.typeFilter() !== PASSKEY_FILTER) {
      return types;
    }
    return withPasskeyTab(types, {
      type: PASSKEY_FILTER,
      labelKey: "typePasskey",
      count: passkeys,
    });
  });

  /** Matches within the current search, for the "All" type tab. */
  protected readonly scopedCount = computed(
    () => filterRows(this.sourceRows(), { query: this.query(), type: undefined }).length,
  );

  /** The secondary column holds usernames for logins and other details for other types. */
  protected readonly detailsLabelKey = computed(() =>
    this.typeFilter() === CipherType.Login || this.typeFilter() === PASSKEY_FILTER
      ? "username"
      : "itemDetailsColumn",
  );

  // Keep a panel open across list refreshes only while its protection stays the same.
  protected readonly openRow = linkedSignal<ManageRow[], ManageRow | null>({
    source: this.sourceRows,
    computation: (rows, previous) => {
      const open = previous?.value;
      if (!open) {
        return null;
      }
      const row = rows.find((r) => r.id === open.id);
      return row && row.cipher.reprompt === open.cipher.reprompt ? row : null;
    },
  });
  protected readonly openId = computed(() => this.openRow()?.id ?? null);

  /** Search and filters only help when the list has something to narrow down. */
  protected readonly showFilters = computed(
    () => this.filtering() || this.loading() || this.sourceRows().length > 0,
  );

  /** Whether the open item's panel holds an edit form. */
  protected readonly editingOpen = signal(false);

  /**
   * What goes in the address bar: the view, marked while an edit form is open. The background
   * reads the mark to leave this tab alone when asked to show another item.
   */
  private readonly addressUrl = computed(() => {
    const url = this.viewUrl();
    return this.editingOpen() && this.openRow() != null
      ? `${url}${url.includes("?") ? "&" : "?"}${VAULT_MANAGE_EDIT_PARAM}=1`
      : url;
  });

  /** The manager URL for the current search, filters, trash mode and sort. */
  private readonly viewUrl = computed(() => {
    const queryParams = {
      q: this.query() || null,
      type: this.typeFilter() ?? null,
      trash: this.trash() ? "1" : null,
      sort: this.sortKey() === ManageSortKey.Name ? null : this.sortKey(),
      dir: this.sortDir() === ManageSortDir.Asc ? null : this.sortDir(),
      open: this.openId() ?? this.requested()?.id ?? null,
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

    // Another page (the autofill dropdown's view button) asks this tab to show an item.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      if (params.has(VAULT_MANAGE_VIEW_PARAM)) {
        this.requested.set(this.requestIn(params));
      }
    });

    effect(() => {
      const request = this.requested();
      const trash = this.trash();
      const loading = this.loading();
      if (request == null) {
        return;
      }
      if (request.fromOutside && trash) {
        // The dropdown lists items that are in use, never the trash.
        untracked(() => this.setTrash(false));
        return;
      }
      if (!loading) {
        untracked(() => {
          void this.showRequested(request);
        });
      }
    });

    // Keep the view in the URL without a router navigation (which would rebuild the page).
    effect(() => {
      const url = this.addressUrl();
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

  protected setTypeFilter(type: TypeFilter | undefined): void {
    this.typeFilter.set(type);
  }

  protected setTrash(on: boolean): void {
    if (this.trash() !== on) {
      this.selection.clear();
      this.openRow.set(null);
      this.trash.set(on);
    }
  }

  protected clearFilters(): void {
    this.query.set("");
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
    if (this.openId() === row.id) {
      return;
    }
    if (!(await this.passwordRepromptService.passwordRepromptCheck(cipher))) {
      return;
    }
    this.show(row);
  }

  private show(row: ManageRow): void {
    // The list may have refreshed while the password dialog was open.
    const current = this.sourceRows().find((r) => r.id === row.id);
    if (current && current.cipher.reprompt === row.cipher.reprompt) {
      this.openRow.set(current);
    }
  }

  private requestIn(params: ParamMap): { id: string; fromOutside: boolean } | null {
    const view = params.get(VAULT_MANAGE_VIEW_PARAM);
    if (view != null) {
      return { id: view, fromOutside: true };
    }
    const open = params.get("open");
    return open == null ? null : { id: open, fromOutside: false };
  }

  /** Returning through history requires the same check as a fresh URL. */
  private async showRequested(request: { id: string; fromOutside: boolean }): Promise<void> {
    this.requested.set(null);

    const row = this.sourceRows().find((r) => r.id === request.id);
    if (row == null || CipherViewLikeUtils.decryptionFailure(row.cipher)) {
      this.location.replaceState(this.addressUrl());
      return;
    }
    if (
      row.cipher.reprompt === CipherRepromptType.None ||
      (await this.passwordRepromptService.passwordRepromptCheck(row.cipher))
    ) {
      this.show(row);
    }
    // The request is answered either way: the same URL must not ask again on reload.
    this.location.replaceState(this.addressUrl());
  }

  protected closeDetail(): void {
    this.openRow.set(null);
  }

  /** Delete (or, in the trash, delete permanently) the open item, with the usual confirmation. */
  protected async removeOpen(): Promise<void> {
    const row = this.openRow();
    if (row == null || this.busy()) {
      return;
    }
    await this.runSingle(() =>
      this.trash()
        ? this.bulk.deletePermanently([row.cipher])
        : this.bulk.moveToTrash([row.cipher]),
    );
  }

  protected async restoreOpen(): Promise<void> {
    const row = this.openRow();
    if (row == null || this.busy()) {
      return;
    }
    await this.runSingle(() => this.bulk.restore([row.cipher]));
  }

  private async runSingle(action: () => Promise<boolean>): Promise<void> {
    this.pending.set(true);
    try {
      if (await action()) {
        this.openRow.set(null);
      }
    } finally {
      this.pending.set(false);
    }
  }

  protected async newItem(type: CipherType): Promise<void> {
    await this.router.navigate(["/add-cipher"], {
      queryParams: {
        type: type.toString(),
        routeAfterDeletion: ROUTES_AFTER_EDIT_DELETION.manage,
      },
    });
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
      // Escape closes the panel, but never while it holds an unsaved edit.
      const editing = !!this.host.nativeElement.querySelector(".vm-panel vault-cipher-form");
      if (this.openId() != null && !typing && !editing) {
        this.closeDetail();
        event.preventDefault();
      } else if (this.selection.count() > 0) {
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
