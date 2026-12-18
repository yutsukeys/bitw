import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { ButtonModule, SkeletonComponent } from "@bitwarden/components";
import { I18nPipe } from "@bitwarden/ui-common";
import { CipherFormConfig, CipherFormConfigService } from "@bitwarden/vault";

import { CipherLabelPipe } from "../../cipher-label.pipe";
import { PopupCipherViewLike } from "../../views/popup-cipher.view";

import { VaultManageDetailComponent } from "./vault-manage-detail.component";

@Component({
  selector: "app-cipher-view",
  template: "<span data-testid='stub-view'>{{ cipher().name }}</span>",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubCipherViewComponent {
  readonly cipher = input.required<CipherView>();
  readonly hideFolder = input(false);
}

@Component({
  selector: "vault-cipher-form",
  template: "<span data-testid='stub-form'>{{ config()?.mode }}</span>",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubCipherFormComponent {
  readonly config = input<CipherFormConfig>();
  readonly formId = input<string>();
  readonly submitBtn = input<unknown>();
  readonly cipherSaved = output<CipherView>();
}

describe("VaultManageDetailComponent", () => {
  let fixture: ComponentFixture<VaultManageDetailComponent>;
  const cipherService = mock<CipherService>();
  const formConfigService = mock<CipherFormConfigService>();

  const login = (id: string, deleted = false) => {
    const view = new CipherView();
    view.id = id;
    view.name = `Item ${id}`;
    view.type = CipherType.Login;
    view.login = new LoginView();
    const uri = new LoginUriView();
    uri.uri = "https://github.com";
    view.login.uris = [uri];
    if (deleted) {
      view.deletedDate = new Date("2026-01-01");
    }
    return view;
  };

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    cipherService.getFullCipherView.mockImplementation(async (c) => c as CipherView);
    formConfigService.buildConfig.mockImplementation(
      async (mode) => ({ mode, originalCipher: { edit: true } }) as unknown as CipherFormConfig,
    );
    await TestBed.configureTestingModule({
      imports: [VaultManageDetailComponent],
      providers: [
        { provide: CipherService, useValue: cipherService },
        { provide: CipherFormConfigService, useValue: formConfigService },
        { provide: LogService, useValue: mock<LogService>() },
        { provide: I18nService, useValue: { t: (k: string) => k } },
      ],
    })
      .overrideComponent(VaultManageDetailComponent, {
        set: {
          imports: [
            CipherLabelPipe,
            I18nPipe,
            ButtonModule,
            SkeletonComponent,
            StubCipherViewComponent,
            StubCipherFormComponent,
          ],
          providers: [],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(VaultManageDetailComponent);
  });

  it("loads the full item and shows Delete and Edit", async () => {
    fixture.componentRef.setInput("cipher", login("a") as PopupCipherViewLike);
    await settle();

    expect(cipherService.getFullCipherView).toHaveBeenCalledTimes(1);
    expect(el().querySelector("[data-testid=stub-view]")?.textContent).toBe("Item a");
    expect(el().querySelector("#vault-manage-detail_button_delete")).not.toBeNull();
    expect(el().querySelector("#vault-manage-detail_button_edit")).not.toBeNull();
    expect(el().querySelector("#vault-manage-detail_button_restore")).toBeNull();
  });

  it("offers Restore and Delete permanently for an item in the trash", async () => {
    fixture.componentRef.setInput("cipher", login("t", true) as PopupCipherViewLike);
    await settle();

    expect(el().querySelector("#vault-manage-detail_button_restore")).not.toBeNull();
    expect(el().querySelector("#vault-manage-detail_button_delete-permanently")).not.toBeNull();
    expect(el().querySelector("#vault-manage-detail_button_edit")).toBeNull();
  });

  it("emits close and delete", async () => {
    fixture.componentRef.setInput("cipher", login("a") as PopupCipherViewLike);
    await settle();
    const events: string[] = [];
    fixture.componentInstance.closed.subscribe(() => events.push("closed"));
    fixture.componentInstance.remove.subscribe(() => events.push("remove"));

    for (const id of ["close", "delete"]) {
      el().querySelector<HTMLButtonElement>(`#vault-manage-detail_button_${id}`)!.click();
    }
    expect(events).toEqual(["closed", "remove"]);
  });

  it("edits in place: the flat form, then back to the view on Cancel or save", async () => {
    fixture.componentRef.setInput("cipher", login("a") as PopupCipherViewLike);
    await settle();

    el().querySelector<HTMLButtonElement>("#vault-manage-detail_button_edit")!.click();
    await settle();
    expect(formConfigService.buildConfig).toHaveBeenCalledWith("edit", "a", CipherType.Login);
    const config = formConfigService.buildConfig.mock.results[0].value as Promise<CipherFormConfig>;
    expect((await config).hideIndividualVaultFields).toBe(true);
    expect((await config).websiteFirst).toBe(true);
    expect(el().querySelector("[data-testid=stub-form]")?.textContent).toBe("edit");
    expect(el().querySelector("#vault-manage-detail_button_save")).not.toBeNull();

    el().querySelector<HTMLButtonElement>("#vault-manage-detail_button_cancel")!.click();
    await settle();
    expect(el().querySelector("[data-testid=stub-form]")).toBeNull();
    expect(el().querySelector("[data-testid=stub-view]")).not.toBeNull();

    el().querySelector<HTMLButtonElement>("#vault-manage-detail_button_edit")!.click();
    await settle();
    const saved = login("a");
    saved.name = "Renamed";
    fixture.debugElement
      .query((d) => d.name === "vault-cipher-form")
      .componentInstance.cipherSaved.emit(saved);
    await settle();
    expect(el().querySelector("[data-testid=stub-view]")?.textContent).toBe("Renamed");
  });

  it("shows only the item that is open when loads finish out of order", async () => {
    let finishFirst: (v: CipherView) => void = () => {};
    cipherService.getFullCipherView.mockImplementationOnce(
      () => new Promise<CipherView>((resolve) => (finishFirst = resolve)),
    );
    fixture.componentRef.setInput("cipher", login("first") as PopupCipherViewLike);
    fixture.detectChanges();
    fixture.componentRef.setInput("cipher", login("second") as PopupCipherViewLike);
    await settle();
    finishFirst(login("first"));
    await settle();

    expect(el().querySelector("[data-testid=stub-view]")?.textContent).toBe("Item second");
  });
});
