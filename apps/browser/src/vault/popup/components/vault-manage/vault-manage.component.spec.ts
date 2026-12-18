import { ScrollingModule } from "@angular/cdk/scrolling";
import { CommonModule, Location } from "@angular/common";
import { ChangeDetectionStrategy, Component, input, output, signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import {
  DialogService,
  MenuModule,
  ScrollLayoutDirective,
  SkeletonComponent,
  SpinnerComponent,
} from "@bitwarden/components";
import { I18nPipe } from "@bitwarden/ui-common";
import { PasswordRepromptService } from "@bitwarden/vault";

import { PopupPageComponent } from "../../../../platform/popup/layout/popup-page.component";
import { VaultPopupItemsService } from "../../services/vault-popup-items.service";
import { PopupCipherViewLike } from "../../views/popup-cipher.view";

import { BulkProgress, VaultManageBulkService } from "./vault-manage-bulk.service";
import { VaultManageStateService } from "./vault-manage-state.service";
import { VaultManageComponent } from "./vault-manage.component";

@Component({
  selector: "app-vault-icon",
  template: "",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubVaultIconComponent {
  readonly cipher = input<unknown>();
  readonly size = input<number>();
}

@Component({
  selector: "app-vault-manage-detail",
  template: "<span data-testid='stub-detail'>{{ name() }}</span>",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubDetailComponent {
  readonly cipher = input<PopupCipherViewLike>();
  readonly busy = input(false);
  readonly closed = output<void>();
  readonly remove = output<void>();
  readonly restore = output<void>();
  protected name = () => this.cipher()?.name;
}

describe("VaultManageComponent", () => {
  let fixture: ComponentFixture<VaultManageComponent>;
  const active$ = new BehaviorSubject<PopupCipherViewLike[]>([]);
  const deleted$ = new BehaviorSubject<PopupCipherViewLike[]>([]);
  const progress = signal<BulkProgress | null>(null);
  const bulk = mock<VaultManageBulkService>({ progress });
  const location = mock<Location>();

  const cipher = (id: string, name: string, opts: Partial<CipherView> = {}) => {
    const view = new CipherView();
    view.id = id;
    view.name = name;
    view.type = CipherType.SecureNote;
    view.reprompt = CipherRepromptType.None;
    Object.assign(view, opts);
    return view as PopupCipherViewLike;
  };

  const el = () => fixture.nativeElement as HTMLElement;
  const rowNames = () =>
    [...el().querySelectorAll("tbody tr.vm-row .vm-open")].map((b) => b.textContent?.trim());
  const checkbox = (i: number) =>
    el().querySelectorAll<HTMLInputElement>("tbody tr.vm-row td.vm-check input")[i];
  const click = (target: Element, init: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  const key = (target: EventTarget, k: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: k,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  };
  const selectedCount = () => el().querySelectorAll("tr.vm-sel").length;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    progress.set(null);
    active$.next([
      cipher("c", "Charlie", { folderId: "f1" }),
      cipher("a", "Alpha"),
      cipher("b", "Bravo", { favorite: true }),
    ]);
    deleted$.next([cipher("x", "Xray")]);
    bulk.moveToTrash.mockResolvedValue(true);
    location.path.mockReturnValue("/manage");

    await TestBed.configureTestingModule({
      imports: [VaultManageComponent],
      providers: [
        provideRouter([]),
        { provide: Location, useValue: location },
        {
          provide: VaultPopupItemsService,
          useValue: { activeCiphers$: active$, deletedCiphers$: deleted$ },
        },
        { provide: AccountService, useValue: mockAccountServiceWith("u1" as UserId) },
        { provide: RestrictedItemTypesService, useValue: { restricted$: of([]) } },
        {
          provide: I18nService,
          useValue: { t: (k: string, p?: unknown) => (p ? `${k}:${p}` : k) },
        },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: PasswordRepromptService, useValue: mock<PasswordRepromptService>() },
      ],
    })
      .overrideComponent(VaultManageComponent, {
        set: {
          imports: [
            CommonModule,
            I18nPipe,
            MenuModule,
            PopupPageComponent,
            ScrollingModule,
            ScrollLayoutDirective,
            SkeletonComponent,
            SpinnerComponent,
            StubVaultIconComponent,
            StubDetailComponent,
          ],
          providers: [{ provide: VaultManageBulkService, useValue: bulk }],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(VaultManageComponent);
    // The rows are a virtual list: it renders them a tick after the data arrives.
    await settle();
  });

  afterEach(() => {
    document.querySelectorAll(".test-overlay").forEach((n) => n.remove());
  });

  it("lists active items sorted by name, with the total shown once", () => {
    expect(rowNames()).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(el().querySelector(".vm-sum")).toBeNull();
    expect(el().querySelector("#vault-manage_button_show-items")?.textContent).toContain("3");
  });

  it("shows how many a filter leaves", async () => {
    const input = el().querySelector<HTMLInputElement>("#vault-manage_input_search")!;
    input.value = "a";
    input.dispatchEvent(new Event("input"));
    await settle();

    expect(el().querySelector(".vm-sum")?.textContent).toContain("itemsShownOfTotal");
  });

  it("filters as the user types and keeps the view in the URL", async () => {
    const input = el().querySelector<HTMLInputElement>("#vault-manage_input_search")!;
    input.value = "br";
    input.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(rowNames()).toEqual(["Bravo"]);
    expect(location.replaceState).toHaveBeenLastCalledWith("/manage?q=br");
  });

  it("shift-click selects a range and shows the selection bar", () => {
    click(checkbox(0));
    click(checkbox(2), { shiftKey: true });
    fixture.detectChanges();

    expect(el().querySelectorAll("tr.vm-sel")).toHaveLength(3);
    expect(el().querySelector(".vm-selcount")?.textContent).toContain("filtersSelected:3");
    expect(el().querySelector("#vault-manage_button_delete")).not.toBeNull();
    // one flat list: no move-to-folder or favorite actions
    expect(el().querySelector("#vault-manage_button_move")).toBeNull();
    expect(el().querySelector("#vault-manage_button_favorite")).toBeNull();
  });

  it("header checkbox selects all, Escape clears", () => {
    click(el().querySelector("th.vm-check")!);
    fixture.detectChanges();
    expect(el().querySelectorAll("tr.vm-sel")).toHaveLength(3);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    fixture.detectChanges();
    expect(el().querySelectorAll("tr.vm-sel")).toHaveLength(0);
  });

  it("keeps only the rows near the viewport in the DOM, and still selects every item", async () => {
    active$.next(
      Array.from({ length: 600 }, (_, i) =>
        cipher(`id-${i}`, `Item ${String(i).padStart(4, "0")}`),
      ),
    );
    await settle();

    // A virtual list: 600 items, a few dozen rows.
    const rendered = el().querySelectorAll("tbody tr.vm-row").length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(80);
    expect(rowNames()[0]).toBe("Item 0000");
    expect(el().querySelector("#vault-manage_button_show-items")?.textContent).toContain("600");

    // Selection is by id, so "select all" covers the rows that are not rendered too.
    click(el().querySelector("th.vm-check")!);
    fixture.detectChanges();
    expect(el().querySelector(".vm-selcount")?.textContent).toContain("filtersSelected:600");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    await settle();
    expect(bulk.moveToTrash).toHaveBeenCalledTimes(1);
    expect(bulk.moveToTrash.mock.calls[0][0]).toHaveLength(600);
  });

  it("Escape that a menu or dialog consumed keeps the selection", () => {
    click(checkbox(0));
    click(checkbox(1));
    fixture.detectChanges();

    const consumed = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    consumed.preventDefault();
    document.dispatchEvent(consumed);
    fixture.detectChanges();
    expect(selectedCount()).toBe(2);

    // The overlay closed and detached itself before the key reached the document.
    const overlay = document.createElement("div");
    overlay.className = "cdk-overlay-container test-overlay";
    const item = document.createElement("button");
    overlay.appendChild(item);
    document.body.appendChild(overlay);
    item.addEventListener("keydown", () => overlay.remove());
    key(item, "Escape");
    fixture.detectChanges();
    expect(selectedCount()).toBe(2);

    key(document, "Escape");
    fixture.detectChanges();
    expect(selectedCount()).toBe(0);
  });

  it("ignores shortcuts while a menu or dialog is open", () => {
    click(checkbox(0));
    fixture.detectChanges();
    const overlay = document.createElement("div");
    overlay.className = "cdk-overlay-container test-overlay";
    overlay.innerHTML = '<div class="cdk-overlay-pane"></div>';
    document.body.appendChild(overlay);

    key(document, "Delete");
    key(document, "Escape");
    fixture.detectChanges();

    expect(bulk.moveToTrash).not.toHaveBeenCalled();
    expect(selectedCount()).toBe(1);
  });

  it("Delete works with focus on a row checkbox", async () => {
    click(checkbox(1));
    checkbox(1).focus();
    fixture.detectChanges();

    key(checkbox(1), "Delete");
    await settle();

    expect(bulk.moveToTrash).toHaveBeenCalledWith([expect.objectContaining({ id: "b" })]);
  });

  it("Ctrl+A and / work with focus on a row checkbox, not in the search box", () => {
    click(checkbox(0));
    checkbox(0).focus();
    key(checkbox(0), "a", { ctrlKey: true });
    fixture.detectChanges();
    expect(selectedCount()).toBe(3);

    key(document, "Escape");
    fixture.detectChanges();
    const search = el().querySelector<HTMLInputElement>("#vault-manage_input_search")!;
    checkbox(0).focus();
    key(checkbox(0), "/");
    expect(document.activeElement).toBe(search);

    const inSearch = key(search, "a", { ctrlKey: true });
    fixture.detectChanges();
    expect(inSearch.defaultPrevented).toBe(false);
    expect(selectedCount()).toBe(0);
  });

  it("starts a bulk action once, however fast it is asked twice", async () => {
    let finish!: (ran: boolean) => void;
    bulk.moveToTrash.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    click(checkbox(0));
    fixture.detectChanges();

    key(document, "Delete");
    key(document, "Delete");
    fixture.detectChanges();
    click(el().querySelector("#vault-manage_button_delete")!);
    expect(el().querySelector<HTMLButtonElement>("#vault-manage_button_delete")!.disabled).toBe(
      true,
    );

    finish(true);
    await settle();
    expect(bulk.moveToTrash).toHaveBeenCalledTimes(1);
    expect(selectedCount()).toBe(0);
  });

  it("ignores a held Delete key", () => {
    click(checkbox(0));
    fixture.detectChanges();

    key(document, "Delete", { repeat: true });

    expect(bulk.moveToTrash).not.toHaveBeenCalled();
  });

  it("Delete sends the selection to the bulk service and clears it", async () => {
    click(checkbox(1));
    fixture.detectChanges();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(bulk.moveToTrash).toHaveBeenCalledWith([expect.objectContaining({ id: "b" })]);
    expect(el().querySelectorAll("tr.vm-sel")).toHaveLength(0);
  });

  it("drops selected ids whose rows disappear", () => {
    click(checkbox(0));
    click(checkbox(1));
    fixture.detectChanges();

    active$.next([cipher("b", "Bravo"), cipher("c", "Charlie")]);
    fixture.detectChanges();
    fixture.detectChanges();

    expect(el().querySelectorAll("tr.vm-sel")).toHaveLength(1);
  });

  it("shows activity and confirmed progress for Empty trash without a selection", async () => {
    click(el().querySelector("#vault-manage_button_show-trash")!);
    await settle();
    progress.set({ done: 0, total: 111 });
    fixture.detectChanges();

    expect(selectedCount()).toBe(0);
    expect(el().querySelector(".vm-bar bit-spinner")).not.toBeNull();
    expect(el().querySelector(".vm-selcount")?.textContent).toContain("itemCount:111");
    expect(
      el().querySelector<HTMLButtonElement>("#vault-manage_button_empty-trash")!.disabled,
    ).toBe(true);

    progress.set({ done: 111, total: 111 });
    deleted$.next([]);
    await settle();
    expect(el().querySelector(".vm-selcount")?.textContent).toContain("updatingItemsProgress:111");
    expect(rowNames()).toEqual([]);

    progress.set(null);
    fixture.detectChanges();
    expect(el().querySelector(".vm-bar bit-spinner")).toBeNull();
    expect(el().querySelector(".vm-selcount")).toBeNull();
  });

  it("switches to the trash: title, deleted dates, retention note and Empty trash", async () => {
    click(el().querySelector("#vault-manage_button_show-trash")!);
    fixture.detectChanges();

    expect(rowNames()).toEqual(["Xray"]);
    expect(el().querySelector(".vm-title")?.textContent).toContain("trash");
    expect(el().querySelector("#vault-manage_button_sort-modified")?.textContent).toContain(
      "dateDeleted",
    );
    expect(el().querySelector(".vm-note")?.textContent).toContain("trashWarning");
    expect(el().querySelector("#vault-manage_button_new-item")).toBeNull();

    bulk.emptyTrash.mockResolvedValue(true);
    click(el().querySelector("#vault-manage_button_empty-trash")!);
    await settle();
    expect(bulk.emptyTrash).toHaveBeenCalledWith([expect.objectContaining({ id: "x" })]);
  });

  it("scopes the type tab counts to the search", async () => {
    const input = el().querySelector<HTMLInputElement>("#vault-manage_input_search")!;
    input.value = "charlie";
    input.dispatchEvent(new Event("input"));
    await settle();

    const tabs = Array.from(el().querySelectorAll<HTMLElement>(".vm-tab"), (t) =>
      t.textContent?.replace(/\s+/g, " ").trim(),
    );
    expect(tabs).toEqual(["all 1", "typeNote 1"]);
  });

  it("filters by type from the tabs and shows no folder column", async () => {
    // every item in this fixture is a note: one tab besides "All"
    expect(el().querySelectorAll(".vm-tab")).toHaveLength(2);
    click(el().querySelector("#vault-manage_button_type-" + CipherType.SecureNote)!);
    await settle();
    expect(
      el()
        .querySelector("#vault-manage_button_type-" + CipherType.SecureNote)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(el().querySelectorAll("tbody tr.vm-row")).toHaveLength(3);
    expect(el().querySelector("#vault-manage_button_sort-folder")).toBeNull();
    expect(el().querySelector("#vault-manage_button_sort-site")).not.toBeNull();

    click(el().querySelector("#vault-manage_button_type-all")!);
    await settle();
    expect(el().querySelectorAll("tbody tr.vm-row")).toHaveLength(3);
  });

  it("shows the saved host and port only once when the item has no name", async () => {
    const login = new LoginView();
    login.uris = [Object.assign(new LoginUriView(), { uri: "http://saved.example:8811/path" })];
    active$.next([cipher("key", "", { type: CipherType.Login, login })]);
    await settle();
    expect(rowNames()).toEqual(["saved.example:8811"]);
    expect(el().querySelector("tbody tr.vm-row .vm-site")?.textContent?.trim()).toBe("");
  });

  it("shows a dash for an item with no details, and sorts by details", () => {
    expect(el().querySelector("tbody tr.vm-row .vm-sub .vm-none")?.textContent).toBe("—");
    click(el().querySelector("#vault-manage_button_sort-details")!);
    fixture.detectChanges();
    expect(location.replaceState).toHaveBeenLastCalledWith("/manage?sort=subtitle");
  });

  it("restores the selection after returning from an item page", async () => {
    click(checkbox(0));
    click(checkbox(2));
    fixture.detectChanges();
    fixture.destroy();

    fixture = TestBed.createComponent(VaultManageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(selectedCount()).toBe(2);
  });

  it("does not restore a selection made in a different view", async () => {
    click(checkbox(0));
    fixture.detectChanges();
    const state = TestBed.inject(VaultManageStateService);
    fixture.destroy();
    state.save({ ...state.take("/manage")!, url: "/manage?q=other" });

    fixture = TestBed.createComponent(VaultManageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(selectedCount()).toBe(0);
  });

  it("opens an item in the side panel on row click, keeping the list", async () => {
    const router = TestBed.inject(Router);
    const navigate = jest.spyOn(router, "navigate").mockResolvedValue(true);
    const reprompt = TestBed.inject(
      PasswordRepromptService,
    ) as jest.Mocked<PasswordRepromptService>;
    reprompt.passwordRepromptCheck.mockResolvedValue(true);

    click(el().querySelector("tbody tr.vm-row .vm-sub")!);
    await settle();

    expect(navigate).not.toHaveBeenCalled();
    expect(el().querySelector("[data-testid=stub-detail]")?.textContent).toBe("Alpha");
    expect(el().querySelector("tr.vm-opened .vm-open")?.textContent?.trim()).toBe("Alpha");
    expect(location.replaceState).toHaveBeenLastCalledWith(expect.stringContaining("open=a"));

    // Escape closes the panel
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(el().querySelector("[data-testid=stub-detail]")).toBeNull();
  });

  it("does not open an item when the master password prompt is cancelled", async () => {
    const reprompt = TestBed.inject(
      PasswordRepromptService,
    ) as jest.Mocked<PasswordRepromptService>;
    reprompt.passwordRepromptCheck.mockResolvedValue(false);

    click(el().querySelector("tbody tr.vm-row .vm-sub")!);
    await settle();

    expect(el().querySelector("[data-testid=stub-detail]")).toBeNull();
  });

  describe("an item the URL asks for", () => {
    const reprompt = () =>
      TestBed.inject(PasswordRepromptService) as jest.Mocked<PasswordRepromptService>;
    const detail = () => el().querySelector("[data-testid=stub-detail]")?.textContent;
    /** Builds the page again at `url`, as Back from an edit form or a reload does. */
    const reopenAt = async (url: string) => {
      fixture.destroy();
      await TestBed.inject(Router).navigateByUrl(url);
      fixture = TestBed.createComponent(VaultManageComponent);
      await settle();
    };

    beforeEach(() => {
      active$.next([
        cipher("a", "Alpha"),
        cipher("p", "Protected", { reprompt: CipherRepromptType.Password }),
      ]);
    });

    it("shows an unprotected item without asking", async () => {
      await reopenAt("/?open=a");

      expect(detail()).toBe("Alpha");
      expect(reprompt().passwordRepromptCheck).not.toHaveBeenCalled();
    });

    it("asks for the master password before showing a protected item", async () => {
      reprompt().passwordRepromptCheck.mockResolvedValue(false);

      await reopenAt("/?open=p");

      expect(reprompt().passwordRepromptCheck).toHaveBeenCalledTimes(1);
      expect(detail()).toBeUndefined();
      expect(location.replaceState).toHaveBeenLastCalledWith(expect.not.stringContaining("open="));
    });

    it("asks again when history reopens a protected item", async () => {
      reprompt().passwordRepromptCheck.mockResolvedValue(true);
      await settle();
      click(el().querySelectorAll("tbody tr.vm-row .vm-sub")[1]);
      await settle();
      expect(detail()).toBe("Protected");

      await reopenAt("/?open=p");

      expect(detail()).toBe("Protected");
      expect(reprompt().passwordRepromptCheck).toHaveBeenCalledTimes(2);
    });

    it("does not carry an unprotected view across a change in protection", async () => {
      await reopenAt("/?open=a");
      expect(detail()).toBe("Alpha");
      active$.next([cipher("a", "Protected", { reprompt: CipherRepromptType.Password })]);
      await settle();
      expect(detail()).toBeUndefined();

      reprompt().passwordRepromptCheck.mockResolvedValue(false);
      await reopenAt("/?open=a");
      expect(reprompt().passwordRepromptCheck).toHaveBeenCalledTimes(1);
      expect(detail()).toBeUndefined();
    });

    it("asks when another page requests the item, even one opened here before", async () => {
      reprompt().passwordRepromptCheck.mockResolvedValue(true);
      await settle();
      click(el().querySelectorAll("tbody tr.vm-row .vm-sub")[1]);
      await settle();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      reprompt().passwordRepromptCheck.mockResolvedValue(false);

      await TestBed.inject(Router).navigateByUrl("/?view=p");
      await settle();

      expect(reprompt().passwordRepromptCheck).toHaveBeenCalledTimes(2);
      expect(detail()).toBeUndefined();
    });

    it("shows the item another page requests, leaving the trash", async () => {
      await settle();
      click(el().querySelector("#vault-manage_button_show-trash")!);
      await settle();

      await TestBed.inject(Router).navigateByUrl("/?view=a");
      await settle();

      expect(detail()).toBe("Alpha");
      expect(location.replaceState).toHaveBeenLastCalledWith(expect.stringContaining("open=a"));
      expect(location.replaceState).toHaveBeenLastCalledWith(expect.not.stringContaining("view="));
    });
  });
});
