import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { RouterModule } from "@angular/router";
import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { NudgesService } from "@bitwarden/angular/vault";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { ClearClipboardDelay } from "@bitwarden/common/autofill/constants";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import {
  UriMatchStrategy,
  UriMatchStrategySetting,
} from "@bitwarden/common/models/domain/domain-service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { RestrictedItemTypesService } from "@bitwarden/common/vault/services/restricted-item-types.service";
import { DialogService } from "@bitwarden/components";

import { AutofillBrowserSettingsService } from "../../../autofill/services/autofill-browser-settings.service";
import { PopOutComponent } from "../../../platform/popup/components/pop-out.component";
import { PopupHeaderComponent } from "../../../platform/popup/layout/popup-header.component";
import { PopupPageComponent } from "../../../platform/popup/layout/popup-page.component";

import { AutofillComponent } from "./autofill.component";
import { FillAssistPopoverComponent } from "./fill-assist-popover/fill-assist-popover.component";
import { SubdomainMatching } from "./subdomain-matching";

@Component({
  selector: "popup-page",
  template: `<ng-content></ng-content>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockPopupPageComponent {}

@Component({
  selector: "popup-header",
  template: `<ng-content></ng-content>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockPopupHeaderComponent {
  readonly pageTitle = input<string>();
  readonly showBackButton = input<unknown>();
}

@Component({
  selector: "app-pop-out",
  template: ``,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockPopOutComponent {}

@Component({
  selector: "autofill-fill-assist-popover",
  template: ``,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class MockFillAssistPopoverComponent {}

describe("AutofillComponent", () => {
  let fixture: ComponentFixture<AutofillComponent>;
  let component: AutofillComponent;
  // Observables go on plain objects: a jest-mock-extended proxy around an Observable never emits
  // through `firstValueFrom`.
  let setAutofillOnPageLoad: jest.Mock;
  let setAutofillOnPageLoadDefault: jest.Mock;
  let setDefaultUriMatchStrategy: jest.Mock;

  let defaultUriMatch$: BehaviorSubject<UriMatchStrategySetting>;
  let uriMatchPolicy$: BehaviorSubject<UriMatchStrategySetting | null>;
  let autofillOnPageLoad$: BehaviorSubject<boolean>;
  let autofillOnPageLoadDefault$: BehaviorSubject<boolean>;
  let pageLoadPolicy$: BehaviorSubject<boolean>;

  const render = async (
    options: {
      defaultUriMatch?: UriMatchStrategySetting;
      uriMatchPolicy?: UriMatchStrategySetting | null;
      autofillOnPageLoad?: boolean;
      autofillOnPageLoadDefault?: boolean;
      pageLoadPolicy?: boolean;
    } = {},
  ) => {
    defaultUriMatch$ = new BehaviorSubject(options.defaultUriMatch ?? UriMatchStrategy.Domain);
    uriMatchPolicy$ = new BehaviorSubject(options.uriMatchPolicy ?? null);
    autofillOnPageLoad$ = new BehaviorSubject(options.autofillOnPageLoad ?? false);
    autofillOnPageLoadDefault$ = new BehaviorSubject(options.autofillOnPageLoadDefault ?? false);
    pageLoadPolicy$ = new BehaviorSubject(options.pageLoadPolicy ?? false);

    setAutofillOnPageLoad = jest.fn().mockResolvedValue(undefined);
    setAutofillOnPageLoadDefault = jest.fn().mockResolvedValue(undefined);
    setDefaultUriMatchStrategy = jest.fn().mockResolvedValue(undefined);
    const autofillSettingsService: Partial<AutofillSettingsServiceAbstraction> = {
      setAutofillOnPageLoad,
      setAutofillOnPageLoadDefault,
      activateAutofillOnPageLoadFromPolicy$: pageLoadPolicy$,
      autofillOnPageLoad$,
      autofillOnPageLoadDefault$,
      inlineMenuVisibility$: of(0),
      showInlineMenuIdentities$: of(true),
      showInlineMenuCards$: of(true),
      showInlineMenuSshKeys$: of(true),
      filterInlineMenuByFieldValue$: of(undefined),
      honorBitwardenIgnoreAttribute$: of(false),
      honorBitwardenAutofillAttribute$: of(false),
      enableContextMenu$: of(true),
      autoCopyTotp$: of(true),
      clearClipboardDelay$: of(ClearClipboardDelay.Never),
      showClipboardSettingUpdateNotification$: of(false),
    };
    const domainSettingsService: Partial<DomainSettingsService> = {
      resolvedDefaultUriMatchStrategy$: defaultUriMatch$,
      defaultUriMatchStrategyPolicy$: uriMatchPolicy$,
      resolvedEnableFillAssist$: of(false),
      setDefaultUriMatchStrategy,
    };

    const platformUtilsService = mock<PlatformUtilsService>();
    platformUtilsService.getAutofillKeyboardShortcut.mockResolvedValue("Ctrl+Shift+L");
    const autofillBrowserSettingsService = mock<AutofillBrowserSettingsService>();
    autofillBrowserSettingsService.isBrowserAutofillSettingOverridden.mockResolvedValue(false);
    autofillBrowserSettingsService.resumeGrantedPendingDefaultPasswordManagerApply.mockResolvedValue(
      null,
    );

    await TestBed.configureTestingModule({
      imports: [AutofillComponent, RouterModule.forRoot([])],
      providers: [
        provideNoopAnimations(),
        {
          provide: I18nService,
          useValue: { t: (key: string, ...args: string[]) => [key, ...args].join(" ") },
        },
        { provide: PlatformUtilsService, useValue: platformUtilsService },
        { provide: DomainSettingsService, useValue: domainSettingsService },
        { provide: DialogService, useValue: mock<DialogService>() },
        { provide: AutofillSettingsServiceAbstraction, useValue: autofillSettingsService },
        { provide: MessagingService, useValue: mock<MessagingService>() },
        {
          provide: VaultSettingsService,
          useValue: {
            showCardsCurrentTab$: of(true),
            showIdentitiesCurrentTab$: of(true),
          } satisfies Partial<VaultSettingsService>,
        },
        {
          provide: NudgesService,
          useValue: { showNudgeSpotlight$: () => of(false) } satisfies Partial<NudgesService>,
        },
        { provide: AccountService, useValue: { activeAccount$: of(null) } },
        { provide: AutofillBrowserSettingsService, useValue: autofillBrowserSettingsService },
        {
          provide: RestrictedItemTypesService,
          useValue: { restricted$: of([]) } satisfies Partial<RestrictedItemTypesService>,
        },
      ],
    })
      .overrideComponent(AutofillComponent, {
        remove: {
          imports: [
            PopupPageComponent,
            PopupHeaderComponent,
            PopOutComponent,
            FillAssistPopoverComponent,
          ],
        },
        add: {
          imports: [
            MockPopupPageComponent,
            MockPopupHeaderComponent,
            MockPopOutComponent,
            MockFillAssistPopoverComponent,
          ],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(AutofillComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    // ngOnInit awaits each stored setting in turn; let it finish before asserting.
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    }
    fixture.detectChanges();
  };

  const radio = (choice: string): HTMLInputElement | undefined =>
    fixture.debugElement.query(By.css(`#autofill-settings_input_subdomains-${choice}`))
      ?.nativeElement;
  const uriMatchSelect = () => fixture.debugElement.query(By.css("#defaultUriMatch"));
  const pageLoadDefaultSelect = () => fixture.debugElement.query(By.css("#defaultAutofill"));
  const pageLoadDefaultHint = () =>
    pageLoadDefaultSelect()
      ?.nativeElement.closest("bit-form-field")
      .querySelector("bit-hint")
      ?.textContent.trim();
  // The template only touches these through the forms; the tests do the same.
  const websiteMatchingForm = () => component["websiteMatchingForm"];
  const autofillOnPageLoadForm = () => component["autofillOnPageLoadForm"];

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe("website matching", () => {
    it("shows 'prefer the exact subdomain' for Base domain", async () => {
      await render({ defaultUriMatch: UriMatchStrategy.Domain });

      expect(radio("prefer-exact")?.checked).toBe(true);
      expect(radio("separate")?.checked).toBe(false);
      expect(radio("custom")).toBeUndefined();
    });

    it("shows 'treat subdomains as separate sites' for Host", async () => {
      await render({ defaultUriMatch: UriMatchStrategy.Host });

      expect(radio("separate")?.checked).toBe(true);
      expect(radio("prefer-exact")?.checked).toBe(false);
    });

    it("shows a read-only Custom choice for any other default", async () => {
      await render({ defaultUriMatch: UriMatchStrategy.Exact });

      expect(radio("custom")?.checked).toBe(true);
      expect(radio("custom")?.disabled).toBe(true);
      expect(radio("prefer-exact")?.checked).toBe(false);
      expect(radio("separate")?.checked).toBe(false);
    });

    it("stores Host when subdomains are treated as separate sites", async () => {
      await render();

      websiteMatchingForm().controls.subdomains.setValue(SubdomainMatching.Separate);
      await fixture.whenStable();

      expect(setDefaultUriMatchStrategy).toHaveBeenCalledWith(UriMatchStrategy.Host);
      expect(websiteMatchingForm().controls.defaultUriMatch.value).toBe(UriMatchStrategy.Host);
    });

    it("stores Base domain when the exact subdomain is preferred", async () => {
      await render({ defaultUriMatch: UriMatchStrategy.Exact });

      websiteMatchingForm().controls.subdomains.setValue(SubdomainMatching.PreferExact);
      await fixture.whenStable();

      expect(setDefaultUriMatchStrategy).toHaveBeenCalledWith(UriMatchStrategy.Domain);
    });

    it("follows the advanced select", async () => {
      await render();

      websiteMatchingForm().controls.defaultUriMatch.setValue(UriMatchStrategy.Never);
      await fixture.whenStable();
      fixture.detectChanges();

      expect(setDefaultUriMatchStrategy).toHaveBeenCalledWith(UriMatchStrategy.Never);
      expect(websiteMatchingForm().controls.subdomains.value).toBe(SubdomainMatching.Custom);
      expect(radio("custom")?.checked).toBe(true);
    });

    it("locks both controls when a policy sets the default", async () => {
      await render({
        defaultUriMatch: UriMatchStrategy.Host,
        uriMatchPolicy: UriMatchStrategy.Host,
      });

      expect(uriMatchSelect()).toBeNull();
      expect(radio("prefer-exact")?.disabled).toBe(true);
      expect(radio("separate")?.disabled).toBe(true);
      expect(fixture.nativeElement.textContent).toContain("enterprisePolicyRequirementsApplied");
    });

    it("unlocks the controls when no policy applies", async () => {
      await render();

      expect(uriMatchSelect()).not.toBeNull();
      expect(radio("prefer-exact")?.disabled).toBe(false);
      expect(radio("separate")?.disabled).toBe(false);
    });
  });

  describe("autofill on page load", () => {
    it("hides the per-login default while page load is off", async () => {
      await render({ autofillOnPageLoad: false });

      expect(pageLoadDefaultSelect()).toBeNull();
    });

    it("shows the per-login default and its 'nothing fills' hint once turned on", async () => {
      await render({ autofillOnPageLoad: false });

      autofillOnPageLoadForm().controls.autofillOnPageLoad.setValue(true);
      fixture.detectChanges();

      expect(setAutofillOnPageLoad).toHaveBeenCalledWith(true);
      expect(pageLoadDefaultSelect()).not.toBeNull();
      expect(pageLoadDefaultHint()).toBe("autofillOnPageLoadNothingFillsHint");
    });

    it("hides the per-login default again when turned off", async () => {
      await render({ autofillOnPageLoad: true });
      expect(pageLoadDefaultSelect()).not.toBeNull();

      autofillOnPageLoadForm().controls.autofillOnPageLoad.setValue(false);
      fixture.detectChanges();

      expect(setAutofillOnPageLoad).toHaveBeenCalledWith(false);
      expect(pageLoadDefaultSelect()).toBeNull();
    });

    it("keeps the per-login default editable and stores it", async () => {
      await render({ autofillOnPageLoad: true, autofillOnPageLoadDefault: false });

      expect(autofillOnPageLoadForm().controls.defaultAutofill.enabled).toBe(true);
      autofillOnPageLoadForm().controls.defaultAutofill.setValue(true);
      fixture.detectChanges();

      expect(setAutofillOnPageLoadDefault).toHaveBeenCalledWith(true);
      expect(pageLoadDefaultHint()).toBe("defaultAutoFillOnPageLoadDesc");
    });

    it("lists 'Don't fill' first and 'Fill' second", async () => {
      await render();

      expect(component.autofillOnPageLoadOptions).toEqual([
        { name: "autofillOnPageLoadDefaultNoV2", value: false },
        { name: "autofillOnPageLoadDefaultYesV2", value: true },
      ]);
    });

    it("locks the checkbox when a policy turns page load on", async () => {
      await render({ autofillOnPageLoad: true, pageLoadPolicy: true });

      expect(autofillOnPageLoadForm().controls.autofillOnPageLoad.disabled).toBe(true);
      expect(pageLoadDefaultSelect()).not.toBeNull();
      expect(fixture.nativeElement.textContent).toContain("enterprisePolicyRequirementsApplied");
    });
  });
});
