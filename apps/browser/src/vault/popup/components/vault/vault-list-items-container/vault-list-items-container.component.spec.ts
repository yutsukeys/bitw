import { CUSTOM_ELEMENTS_SCHEMA } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NoopAnimationsModule } from "@angular/platform-browser/animations";
import { Router } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { CompactModeService, DialogService } from "@bitwarden/components";
import { PasswordRepromptService } from "@bitwarden/vault";

import { VaultPopupAutofillService } from "../../../services/vault-popup-autofill.service";
import { VaultPopupSectionService } from "../../../services/vault-popup-section.service";
import { PopupCipherViewLike } from "../../../views/popup-cipher.view";

import { VaultListItemsContainerComponent } from "./vault-list-items-container.component";

describe("VaultListItemsContainerComponent", () => {
  let fixture: ComponentFixture<VaultListItemsContainerComponent>;
  let component: VaultListItemsContainerComponent;

  const currentTabIsOnBlocklist$ = new BehaviorSubject<boolean>(false);

  const mockCipher = {
    id: "cipher-1",
    name: "Test Login",
    type: CipherType.Login,
    login: {
      username: "user@example.com",
      uris: [{ uri: "https://example.com", match: null }],
    },
    favorite: false,
    reprompt: 0,
    organizationId: null,
    collectionIds: [],
    edit: true,
    viewPassword: true,
  } as any;

  const vaultPopupAutofillService = {
    currentTabIsOnBlocklist$: currentTabIsOnBlocklist$.asObservable(),
    doAutofill: jest.fn(),
    fillAndCloseAtOnce: jest.fn(),
  };

  const compactModeService = {
    enabled$: of(false),
  };

  const vaultPopupSectionService = {
    getOpenDisplayStateForSection: jest.fn().mockReturnValue(() => true),
    updateSectionOpenStoredState: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    currentTabIsOnBlocklist$.next(false);

    await TestBed.configureTestingModule({
      imports: [VaultListItemsContainerComponent, NoopAnimationsModule],
      providers: [
        { provide: VaultPopupAutofillService, useValue: vaultPopupAutofillService },
        { provide: CompactModeService, useValue: compactModeService },
        { provide: VaultPopupSectionService, useValue: vaultPopupSectionService },
        { provide: I18nService, useValue: { t: (k: string) => k } },
        { provide: AccountService, useValue: { activeAccount$: of({ id: "UserId" }) } },
        { provide: CipherService, useValue: mock<CipherService>() },
        { provide: Router, useValue: { navigate: jest.fn() } },
        { provide: PasswordRepromptService, useValue: mock<PasswordRepromptService>() },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    })
      .overrideProvider(DialogService, { useValue: mock<DialogService>() })
      .compileComponents();

    fixture = TestBed.createComponent(VaultListItemsContainerComponent);
    component = fixture.componentInstance;
  });

  describe("item actions", () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it("should show the fill button for autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", true);
      fixture.detectChanges();

      expect(component.showFillButton()).toBe(true);
    });

    it("should not show the fill button for non-autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", false);
      fixture.detectChanges();

      expect(component.showFillButton()).toBe(false);
    });

    it("should hide launch button for autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", true);
      fixture.detectChanges();

      expect(component.showLaunchButton()).toBe(false);
    });

    it("should show launch button for non-autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", false);
      fixture.detectChanges();

      expect(component.showLaunchButton()).toBe(true);
    });

    it("should show autofill in menu for non-autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", false);
      fixture.detectChanges();

      expect(component.showAutofillInMenu()).toBe(true);
    });

    it("should hide autofill in menu for autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", true);
      fixture.detectChanges();

      expect(component.showAutofillInMenu()).toBe(false);
    });

    it("should autofill on select for autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", true);
      fixture.detectChanges();

      expect(component.canAutofill()).toBe(true);
    });

    it("should not autofill on select for non-autofill list items", () => {
      fixture.componentRef.setInput("isAutofillList", false);
      fixture.detectChanges();

      expect(component.canAutofill()).toBe(false);
    });

    describe("when current URI is blocked", () => {
      beforeEach(() => {
        currentTabIsOnBlocklist$.next(true);
        fixture.detectChanges();
      });

      it("should not autofill on select even when isAutofillList is true", () => {
        fixture.componentRef.setInput("isAutofillList", true);
        fixture.detectChanges();

        expect(component.canAutofill()).toBe(false);
      });
    });
  });

  describe("the Fill button", () => {
    it("hands a list item to the background by its id, without loading the item", async () => {
      const listView = jest.spyOn(CipherViewLikeUtils, "isCipherListView").mockReturnValue(true);
      vaultPopupAutofillService.fillAndCloseAtOnce.mockResolvedValue(true);

      await component.doAutofill(mockCipher);
      listView.mockRestore();

      expect(vaultPopupAutofillService.fillAndCloseAtOnce).toHaveBeenCalledWith("cipher-1", 0);
      expect(vaultPopupAutofillService.doAutofill).not.toHaveBeenCalled();
    });
  });

  describe("selecting a row", () => {
    beforeEach(() => {
      (
        TestBed.inject(PasswordRepromptService) as jest.Mocked<PasswordRepromptService>
      ).passwordRepromptCheck.mockResolvedValue(true);
    });

    it.each([true, false])(
      "opens the item at once and does not fill (autofill list: %s)",
      async (isAutofillList) => {
        fixture.componentRef.setInput("isAutofillList", isAutofillList);
        fixture.detectChanges();

        await component.onCipherSelect(mockCipher);

        expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(["/view-cipher"], {
          queryParams: { cipherId: "cipher-1", type: CipherType.Login },
        });
        expect(vaultPopupAutofillService.doAutofill).not.toHaveBeenCalled();
      },
    );

    it("does not open the item when the master password prompt is cancelled", async () => {
      (
        TestBed.inject(PasswordRepromptService) as jest.Mocked<PasswordRepromptService>
      ).passwordRepromptCheck.mockResolvedValue(false);
      fixture.detectChanges();

      await component.onCipherSelect(mockCipher);

      expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    });
  });

  it.each([true, false])("titles a row as opening the item (suggestion: %s)", (suggestion) => {
    fixture.componentRef.setInput("isAutofillList", suggestion);
    fixture.detectChanges();
    expect(component["rowLabel"](mockCipher).title).toBe("viewItemTitleWithField");
    const empty = { ...mockCipher, login: { ...mockCipher.login, username: null } };
    expect(component["rowLabel"](empty).title).toBe("viewItemTitle");
  });

  it.each([true, false])("labels the empty passkey once (suggestion: %s)", (suggestion) => {
    fixture.componentRef.setInput("isAutofillList", suggestion);
    fixture.componentRef.setInput("subtitleHosts", new Map([["cipher-1", "saved.example"]]));
    const cipher = {
      ...mockCipher,
      name: "",
      login: { username: "", fido2Credentials: [{ rpId: "rp.example" }] },
    };
    expect(component["rowLabel"](cipher)).toEqual({
      name: "saved.example",
      subtitle: "",
      title: "viewItemTitle",
    });
    expect(cipher.name).toBe("");
  });

  describe("row subtitle", () => {
    // A CipherView carries its subtitle (the username for a login) as `subTitle`.
    const login = { ...mockCipher, subTitle: "user@example.com" } as PopupCipherViewLike;
    const subtitle = (cipher: PopupCipherViewLike) => component["rowLabel"](cipher).subtitle;

    it("is the cipher's own subtitle when no hosts are given", () => {
      expect(subtitle(login)).toBe("user@example.com");
    });

    it("appends the saved host given for the cipher", () => {
      fixture.componentRef.setInput("subtitleHosts", new Map([["cipher-1", "drop.example.com"]]));

      expect(subtitle(login)).toBe("user@example.com · drop.example.com");
    });

    it("keeps the own subtitle for a cipher without a host", () => {
      fixture.componentRef.setInput("subtitleHosts", new Map([["other", "drop.example.com"]]));

      expect(subtitle(login)).toBe("user@example.com");
    });

    it("is only the host when the cipher has no subtitle", () => {
      fixture.componentRef.setInput("subtitleHosts", new Map([["cipher-1", "drop.example.com"]]));

      const noSubtitle = { ...mockCipher, login: { username: "" } } as PopupCipherViewLike;

      expect(subtitle(noSubtitle)).toBe("drop.example.com");
    });
  });
});
