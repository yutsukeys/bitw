import { ChangeDetectionStrategy, Component, DebugElement, input } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideRouter, Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { NudgesService } from "@bitwarden/angular/vault";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { BillingAccountProfileStateService } from "@bitwarden/common/billing/abstractions/account/billing-account-profile-state.service";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherArchiveService } from "@bitwarden/common/vault/abstractions/cipher-archive.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { SyncService } from "@bitwarden/common/vault/abstractions/sync/sync.service.abstraction";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { ToastService } from "@bitwarden/components";
import { SecondPasswordService } from "@bitwarden/vault";

import { createLockedCardCipher } from "../../../autofill/spec/locked-card-fixtures";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";
import { ImportUpgradeNavigationService } from "../../../tools/popup/settings/import/import-upgrade-navigation.service";
import { cardLocks } from "../../card-lock";

import { VaultSettingsComponent } from "./vault-settings.component";

@Component({
  selector: "popup-header",
  template: `<ng-content></ng-content>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockPopupHeaderComponent {
  readonly pageTitle = input<string>();
  readonly showBackButton = input<boolean>();
}

@Component({
  selector: "popup-page",
  template: `<ng-content></ng-content>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockPopupPageComponent {}

describe("VaultSettingsComponent", () => {
  let component: VaultSettingsComponent;
  let fixture: ComponentFixture<VaultSettingsComponent>;
  let router: Router;
  let mockCipherArchiveService: jest.Mocked<CipherArchiveService>;
  let mockImportUpgradeNavigationService: jest.Mocked<ImportUpgradeNavigationService>;

  const mockActiveAccount$ = new BehaviorSubject<{ id: string }>({
    id: "user-id",
  });
  const mockUserCanArchive$ = new BehaviorSubject<boolean>(false);
  const mockArchivedCiphers$ = new BehaviorSubject<CipherView[]>([]);
  const mockShowNudgeBadge$ = new BehaviorSubject<boolean>(false);
  const cards = new BehaviorSubject<CipherView[]>([]);
  const passwords = mock<SecondPasswordService>();

  const queryByTestId = (testId: string): DebugElement | null => {
    return fixture.debugElement.query(By.css(`[data-test-id="${testId}"]`));
  };

  const setArchiveState = (canArchive: boolean, archivedItems: CipherView[] = []) => {
    mockUserCanArchive$.next(canArchive);
    mockArchivedCiphers$.next(archivedItems);
    fixture.detectChanges();
  };

  beforeEach(async () => {
    // Reset BehaviorSubjects to initial values
    mockUserCanArchive$.next(false);
    mockArchivedCiphers$.next([]);
    mockShowNudgeBadge$.next(false);
    cards.next([]);

    mockImportUpgradeNavigationService = mock<ImportUpgradeNavigationService>();

    mockCipherArchiveService = mock<CipherArchiveService>({
      userCanArchive$: jest.fn().mockReturnValue(mockUserCanArchive$),
      archivedCiphers$: jest.fn().mockReturnValue(mockArchivedCiphers$),
    });

    await TestBed.configureTestingModule({
      imports: [VaultSettingsComponent],
      providers: [
        provideRouter([{ path: "archive", component: VaultSettingsComponent }]),
        { provide: SyncService, useValue: mock<SyncService>() },
        { provide: MessagingService, useValue: mock<MessagingService>() },
        { provide: ToastService, useValue: mock<ToastService>() },
        {
          provide: ConfigService,
          useValue: {
            getFeatureFlag$: () => of(false),
            getFeatureFlag: () => Promise.resolve(false),
          },
        },
        { provide: ImportUpgradeNavigationService, useValue: mockImportUpgradeNavigationService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        { provide: CipherArchiveService, useValue: mockCipherArchiveService },
        { provide: SecondPasswordService, useValue: passwords },
        {
          provide: CipherService,
          useValue: mock<CipherService>({ cipherListViews$: () => cards }),
        },
        {
          provide: NudgesService,
          useValue: { showNudgeBadge$: jest.fn().mockReturnValue(mockShowNudgeBadge$) },
        },

        {
          provide: BillingAccountProfileStateService,
          useValue: mock<BillingAccountProfileStateService>(),
        },
        {
          provide: AccountService,
          useValue: { activeAccount$: mockActiveAccount$ },
        },
      ],
    })
      .overrideComponent(VaultSettingsComponent, {
        remove: {
          imports: [PopupHeaderComponent, PopupPageComponent],
        },
        add: {
          imports: [MockPopupHeaderComponent, MockPopupPageComponent],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(VaultSettingsComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);
    jest.spyOn(router, "navigate");
  });

  it("offers all five remember durations and saves the chosen value", async () => {
    const save = jest.spyOn(cardLocks, "setDuration").mockResolvedValue();
    fixture.detectChanges();
    const select: HTMLSelectElement = fixture.nativeElement.querySelector(
      "#vault-settings_select_remember-second-password",
    );
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      "0",
      "1",
      "5",
      "15",
      "lock",
    ]);
    expect(select.value).toBe("5");
    for (const duration of [0, 1, 5, 15, "lock"]) {
      select.value = String(duration);
      select.dispatchEvent(new Event("change"));
      await fixture.whenStable();
      expect(save).toHaveBeenLastCalledWith(duration);
    }
    save.mockRestore();
  });

  it("requires the active account's device check and offers undo only for its backup", () => {
    fixture.detectChanges();
    const action = fixture.nativeElement.querySelector(
      "#vault-settings_button_change-second-password",
    );
    expect(action.disabled).toBe(true);
    expect(action.textContent).toContain("noEditableLockedCards");
    cards.next([Object.assign(createLockedCardCipher(), { edit: true })]);
    fixture.detectChanges();
    expect(action.disabled).toBe(true);
    expect(action.textContent).toContain("cardLockConfirmBeforeWriting");
    const undo = () =>
      fixture.nativeElement.querySelector("#vault-settings_button_undo-second-password");
    expect(undo()).toBeNull();
    cardLocks["status"].next({ userId: "other" as UserId, check: "check", backupTime: 1 });
    fixture.detectChanges();
    expect(action.disabled).toBe(true);
    expect(undo()).toBeNull();
    cardLocks["status"].next({ userId: "user-id" as UserId, check: "check", backupTime: 1 });
    fixture.detectChanges();
    expect(undo().textContent).toContain("cardLockUndo");
    expect(action.disabled).toBe(false);
    expect(action.textContent).not.toContain("noEditableLockedCards");
    cardLocks["status"].next({});
  });

  describe("archive link", () => {
    it("shows direct archive link when user can archive", () => {
      setArchiveState(true);

      const archiveLink = queryByTestId("archive-link");

      expect(archiveLink?.nativeElement.getAttribute("routerLink")).toBe("/archive");
    });

    it("keeps the archive link when user has archived items but cannot archive", () => {
      setArchiveState(false, [{ id: "cipher1" } as CipherView]);

      const archiveLink = queryByTestId("archive-link");

      expect(archiveLink?.nativeElement.getAttribute("routerLink")).toBe("/archive");
      expect(component["userHasArchivedItems"]()).toBe(true);
    });

    it("hides the archive row when user cannot archive and has no archived items", () => {
      setArchiveState(false, []);

      expect(queryByTestId("archive-link")).toBeNull();
      expect(queryByTestId("premium-archive-link")).toBeNull();
      expect(fixture.nativeElement.querySelector("app-premium-badge")).toBeNull();
    });
  });

  describe("archive visibility", () => {
    it("displays archive link when user can archive", () => {
      setArchiveState(true);

      const archiveLink = queryByTestId("archive-link");

      expect(archiveLink).toBeTruthy();
      expect(component["userCanArchive"]()).toBe(true);
    });
  });

  describe("import", () => {
    it("navigates to the internal import route when the import upgrade flag is off", async () => {
      const configService = TestBed.inject(ConfigService);
      jest.spyOn(configService, "getFeatureFlag").mockResolvedValue(false);
      (router.navigate as jest.Mock).mockResolvedValue(true);

      await component["import"]();

      expect(router.navigate).toHaveBeenCalledWith(["/import"]);
    });

    it("opens the import picker's own extension tab immediately, with no confirmation, when the import upgrade flag is on", async () => {
      const configService = TestBed.inject(ConfigService);
      jest.spyOn(configService, "getFeatureFlag").mockResolvedValue(true);

      await component["import"]();

      expect(mockImportUpgradeNavigationService.openImportSourceSelectTab).toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalledWith(["/import"]);
    });
  });
});
