import { CommonModule } from "@angular/common";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { FormControl, FormGroup, ReactiveFormsModule } from "@angular/forms";
import { By } from "@angular/platform-browser";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject } from "rxjs";

import { EventCollectionService } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import { CardLockDevice, SecondPasswordService } from "../../../services/second-password.service";
import { lockedCard } from "../../../spec/locked-card";
import { CipherFormContainer } from "../../cipher-form-container";
import { CardLockFormService } from "../../services/card-lock-form.service";

import { CardDetailsSectionComponent } from "./card-details-section.component";

describe("CardDetailsSectionComponent", () => {
  let component: CardDetailsSectionComponent;
  let fixture: ComponentFixture<CardDetailsSectionComponent>;
  let cipherFormProvider: MockProxy<CipherFormContainer>;
  let registerChildFormSpy: jest.SpyInstance;
  let patchCipherSpy: jest.SpyInstance;

  const getInitialCipherView = jest.fn((): any => null);
  const status = new BehaviorSubject<{ check?: string }>({});
  const passwords = mock<SecondPasswordService>();
  Object.assign(passwords, { device: Object.assign(mock<CardLockDevice>(), { status$: status }) });

  beforeEach(async () => {
    status.next({ check: "verified" });
    passwords.reveal.mockClear();
    cipherFormProvider = mock<CipherFormContainer>({ getInitialCipherView });
    registerChildFormSpy = jest.spyOn(cipherFormProvider, "registerChildForm");
    patchCipherSpy = jest.spyOn(cipherFormProvider, "patchCipher");

    await TestBed.configureTestingModule({
      imports: [CardDetailsSectionComponent, CommonModule, ReactiveFormsModule],
      providers: [
        { provide: EventCollectionService, useValue: mock<EventCollectionService>() },
        { provide: CipherFormContainer, useValue: cipherFormProvider },
        CardLockFormService,
        { provide: SecondPasswordService, useValue: passwords },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(CardDetailsSectionComponent);
    component = fixture.componentInstance;
    component.cardDetailsForm.reset({
      cardholderName: null,
      number: null,
      brand: null,
      expMonth: null,
      expYear: null,
      code: null,
    });
    fixture.detectChanges();
  });

  it("registers `cardDetailsForm` with `CipherFormContainer`", () => {
    expect(registerChildFormSpy).toHaveBeenCalledWith("cardDetails", component.cardDetailsForm);
  });

  it("patches `cardDetailsForm` changes to cipherFormContainer", () => {
    component.cardDetailsForm.patchValue({
      cardholderName: "Ron Burgundy",
      number: "4242 4242 4242 4242",
    });

    const cardView = new CardView();
    cardView.cardholderName = "Ron Burgundy";
    cardView.number = "4242 4242 4242 4242";
    cardView.brand = "Visa";
    cardView.expMonth = "";
    cardView.code = "";
    cardView.expYear = "";

    expect(patchCipherSpy).toHaveBeenCalled();
    const patchFn = patchCipherSpy.mock.lastCall[0];

    const updateCipher = patchFn(new CipherView());
    expect(updateCipher.card).toEqual(cardView);
  });

  it("it converts the year integer to a string", () => {
    component.cardDetailsForm.patchValue({
      expYear: 2022,
    });

    const cardView = new CardView();
    cardView.cardholderName = "";
    cardView.number = "";
    cardView.expMonth = "";
    cardView.code = "";
    cardView.brand = "";
    cardView.expYear = "2022";

    expect(patchCipherSpy).toHaveBeenCalled();
    const patchFn = patchCipherSpy.mock.lastCall[0];

    const updatedCipher = patchFn(new CipherView());
    expect(updatedCipher.card).toEqual(cardView);
  });

  it('disables `cardDetailsForm` when "disabled" is true', () => {
    component.disabled = true;

    component.ngOnInit();

    expect(component.cardDetailsForm.disabled).toBe(true);
  });

  it("initializes `cardDetailsForm` from `getInitialCipherValue`", () => {
    const cardholderName = "Ron Burgundy";
    const number = "4242 4242 4242 4242";
    const code = "619";
    const brand = "Maestro";
    const expMonth = "5";
    const expYear = "2028";

    const cardView = new CardView();
    cardView.cardholderName = cardholderName;
    cardView.number = number;
    cardView.code = code;
    cardView.brand = brand;
    cardView.expMonth = expMonth;
    cardView.expYear = expYear;

    getInitialCipherView.mockReturnValueOnce({ card: cardView });

    component.ngOnInit();

    expect(component.cardDetailsForm.value).toEqual({
      cardholderName,
      number,
      code,
      brand,
      expMonth,
      expYear,
    });
  });

  it("requires device confirmation to edit secrets or turn off protection, but leaves other fields editable", () => {
    status.next({});
    getInitialCipherView.mockReturnValueOnce(lockedCard());
    component.ngOnInit();
    fixture.detectChanges();
    const root = fixture.nativeElement;
    expect(root.textContent).toContain("cardLockConfirmBeforeWriting");
    expect(root.querySelector("#cardNumber").readOnly).toBe(true);
    expect(root.querySelector("#cardCode").readOnly).toBe(true);
    expect(root.querySelector("#cardExpMonth, #cardExpYear")).toBeNull();
    expect(root.querySelector("#cardholderName").disabled).toBe(false);
    for (const selector of ["#card-details_button_change", "#card-details_input_lock"]) {
      expect(root.querySelector(selector).matches(":disabled, [aria-disabled=true]")).toBe(true);
      root.querySelector(selector).click();
    }
    expect(passwords.reveal).not.toHaveBeenCalled();
    status.next({ check: "verified" });
    fixture.detectChanges();
    expect(root.querySelector("#card-details_button_change").hasAttribute("aria-disabled")).toBe(
      false,
    );
    expect(root.querySelector("#card-details_input_lock").disabled).toBe(false);
  });

  it("starts locked from the original even with no envelope in the cached draft", async () => {
    const lock = TestBed.inject(CardLockFormService);
    component.originalCipherView = lockedCard();
    getInitialCipherView.mockReturnValueOnce(new CipherView());
    component.ngOnInit();
    fixture.detectChanges();
    expect(lock.locked.value).toBe(true);
    expect(component.cardDetailsForm.value.number).toBe("");
    expect(component.cardDetailsForm.value.code).toBe("");
    expect(fixture.nativeElement.querySelector("#cardNumber").readOnly).toBe(true);
    passwords.reveal.mockResolvedValueOnce({
      values: { number: "123456", code: "123", expMonth: "05", expYear: "2031" },
    });
    fixture.nativeElement.querySelector("#card-details_button_change").click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.cardDetailsForm.value.number).toBe("123456");
    expect(component.cardDetailsForm.value.code).toBe("123");
    expect(lock.locked.value).toBe(true);
    expect(fixture.nativeElement.querySelector("#cardNumber").readOnly).toBe(false);
    status.next({ check: "replaced" });
    fixture.detectChanges();
    expect(lock.sealed).toBe(true);
    expect(component.cardDetailsForm.value.number).toBe("");
  });

  it("restores the toggle on cancel and opens both inputs on successful removal", async () => {
    getInitialCipherView.mockReturnValueOnce(lockedCard());
    component.ngOnInit();
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector("#card-details_input_lock");
    passwords.reveal.mockResolvedValueOnce(undefined);
    toggle.click();
    await fixture.whenStable();
    expect(toggle.checked).toBe(true);
    passwords.reveal.mockResolvedValueOnce({
      values: { number: "123456", code: "123", expMonth: "05", expYear: "2031" },
    });
    toggle.click();
    await fixture.whenStable();
    expect(toggle.checked).toBe(false);
    expect(component.cardDetailsForm.value).toMatchObject({ number: "123456", code: "123" });
  });

  it("sets brand based on number changes", () => {
    const numberInput = fixture.debugElement.query(By.css('input[formControlName="number"]'));
    numberInput.nativeElement.value = "4111 1111 1111 1111";
    numberInput.nativeElement.dispatchEvent(new Event("input"));

    expect(component.cardDetailsForm.controls.brand.value).toBe("Visa");
  });

  describe("card suggestions", () => {
    let name: FormControl<string | null>;

    beforeEach(() => {
      const form = new FormGroup({
        itemDetails: new FormGroup({ name: new FormControl("") }),
        cardDetails: component.cardDetailsForm,
      });
      name = form.controls.itemDetails.controls.name;
    });

    it("updates only its own suggestions and clears them when the number is removed", () => {
      const { number, brand } = component.cardDetailsForm.controls;
      number.setValue("4147 20");
      expect([name.value, brand.value]).toEqual(["Chase", "Visa"]);
      number.setValue("622202");
      expect([name.value, brand.value]).toEqual(["ICBC", "UnionPay"]);
      number.setValue("");
      expect([name.value, brand.value]).toEqual(["", ""]);
    });

    it("respects edits, including clearing the name by hand", () => {
      const { number, brand } = component.cardDetailsForm.controls;
      number.setValue("414720");
      name.markAsDirty();
      name.setValue("");
      brand.markAsDirty();
      brand.setValue("Other");
      number.setValue("622202");
      expect([name.value, brand.value]).toEqual(["", "Other"]);
    });

    it("preserves prefilled values without requiring a user interaction", () => {
      const { number, brand } = component.cardDetailsForm.controls;
      name.setValue("Work");
      brand.setValue("Maestro");
      number.setValue("414720");
      expect([name.value, brand.value]).toEqual(["Work", "Maestro"]);
    });
  });

  it('displays brand heading text when "brand" is not "Other"', () => {
    component.cardDetailsForm.patchValue({
      brand: "Visa",
    });

    fixture.detectChanges();

    const heading = fixture.debugElement.query(By.css("h2"));

    expect(heading.nativeElement.textContent.trim()).toBe("cardBrandDetails");

    component.cardDetailsForm.patchValue({
      brand: "Other",
    });

    fixture.detectChanges();

    expect(heading.nativeElement.textContent.trim()).toBe("cardDetails");
  });

  it("initializes `cardDetailsForm` from `initialValues` when provided and editing existing cipher", () => {
    const initialCardholderName = "New Name";
    const initialBrand = "Amex";

    (cipherFormProvider as any).config = {
      initialValues: {
        cardholderName: initialCardholderName,
        brand: initialBrand,
      },
    };

    const existingCard = new CardView();
    existingCard.cardholderName = "Old Name";
    existingCard.brand = "Visa";

    getInitialCipherView.mockReturnValueOnce({ card: existingCard });

    component.ngOnInit();

    expect(component.cardDetailsForm.value.cardholderName).toBe(initialCardholderName);
    expect(component.cardDetailsForm.value.brand).toBe(initialBrand);
  });
});
