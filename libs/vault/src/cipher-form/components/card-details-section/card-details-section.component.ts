// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { CommonModule } from "@angular/common";
import { Component, DestroyRef, inject, Input, OnInit } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormBuilder, ReactiveFormsModule } from "@angular/forms";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { normalizeExpiryYearFormat } from "@bitwarden/common/autofill/utils";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { detectCard } from "@bitwarden/common/vault/card-detect";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { canHideExpiry } from "@bitwarden/common/vault/second-password";
import {
  CardComponent,
  CheckboxModule,
  LinkModule,
  FormFieldModule,
  IconButtonModule,
  SectionHeaderComponent,
  SelectModule,
  TypographyModule,
} from "@bitwarden/components";

import { SecondPasswordService } from "../../../services/second-password.service";
import { CipherFormContainer } from "../../cipher-form-container";
import { CardLockFormService } from "../../services/card-lock-form.service";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "vault-card-details-section",
  templateUrl: "./card-details-section.component.html",
  imports: [
    CardComponent,
    CheckboxModule,
    LinkModule,
    TypographyModule,
    FormFieldModule,
    ReactiveFormsModule,
    SelectModule,
    SectionHeaderComponent,
    IconButtonModule,
    JslibModule,
    CommonModule,
  ],
})
export class CardDetailsSectionComponent implements OnInit {
  protected readonly cardLock = inject(CardLockFormService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly secondPassword = this.cardLock ? inject(SecondPasswordService) : null;
  protected deviceCheck?: string;
  private suggestedName?: string;
  private suggestedBrand?: string;

  /** The original cipher */
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-signals
  @Input() originalCipherView: CipherView;

  /** True when all fields should be disabled */
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-signals
  @Input() disabled: boolean;

  /**
   * All form fields associated with the card details
   *
   * Note: `as` is used to assert the type of the form control,
   * leaving as just null gets inferred as `unknown`
   */
  cardDetailsForm = this.formBuilder.group({
    cardholderName: "",
    number: "",
    brand: "",
    expMonth: "",
    expYear: "" as string | number,
    code: "",
  });

  /** Available Card Brands */
  readonly cardBrands = [
    { name: "-- " + this.i18nService.t("select") + " --", value: null },
    { name: "Visa", value: "Visa" },
    { name: "Mastercard", value: "Mastercard" },
    { name: "American Express", value: "Amex" },
    { name: "Discover", value: "Discover" },
    { name: "Diners Club", value: "Diners Club" },
    { name: "JCB", value: "JCB" },
    { name: "Maestro", value: "Maestro" },
    { name: "UnionPay", value: "UnionPay" },
    { name: "RuPay", value: "RuPay" },
    { name: this.i18nService.t("other"), value: "Other" },
  ];

  /** Available expiration months */
  readonly expirationMonths = [
    { name: "-- " + this.i18nService.t("select") + " --", value: null },
    { name: "01 - " + this.i18nService.t("january"), value: "1" },
    { name: "02 - " + this.i18nService.t("february"), value: "2" },
    { name: "03 - " + this.i18nService.t("march"), value: "3" },
    { name: "04 - " + this.i18nService.t("april"), value: "4" },
    { name: "05 - " + this.i18nService.t("may"), value: "5" },
    { name: "06 - " + this.i18nService.t("june"), value: "6" },
    { name: "07 - " + this.i18nService.t("july"), value: "7" },
    { name: "08 - " + this.i18nService.t("august"), value: "8" },
    { name: "09 - " + this.i18nService.t("september"), value: "9" },
    { name: "10 - " + this.i18nService.t("october"), value: "10" },
    { name: "11 - " + this.i18nService.t("november"), value: "11" },
    { name: "12 - " + this.i18nService.t("december"), value: "12" },
  ];

  EventType = EventType;

  get initialValues() {
    return this.cipherFormContainer.config.initialValues;
  }

  constructor(
    private cipherFormContainer: CipherFormContainer,
    private formBuilder: FormBuilder,
    private i18nService: I18nService,
    private eventCollectionService: EventCollectionService,
  ) {
    this.cipherFormContainer.registerChildForm("cardDetails", this.cardDetailsForm);
    this.destroyRef.onDestroy(() => this.cardLock?.reset(null));
    this.cardLock?.locked.valueChanges.pipe(takeUntilDestroyed()).subscribe((locked) => {
      if (!locked && this.cardLock.sealed) {
        // Keep protection on until the user has successfully opened the original card.
        this.cardLock.locked.setValue(true, { emitEvent: false });
        void this.changeLockedCard(true);
      } else {
        this.cardDetailsForm.updateValueAndValidity();
      }
    });

    this.cardDetailsForm.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(({ cardholderName, number, brand, expMonth, expYear, code }) => {
        this.cipherFormContainer.patchCipher((cipher) => {
          const expirationYear = normalizeExpiryYearFormat(expYear) ?? "";

          cipher.card.cardholderName = cardholderName;
          cipher.card.number = number;
          cipher.card.brand = brand;
          cipher.card.expMonth = expMonth;
          cipher.card.expYear = expirationYear;
          cipher.card.code = code;

          return cipher;
        });
      });
  }

  ngOnInit() {
    const prefillCipher = this.cipherFormContainer.getInitialCipherView();
    this.cardLock?.reset(this.originalCipherView ?? prefillCipher ?? null);
    if (this.cardLock?.sealed) {
      this.secondPassword.device.status$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(({ check }) => {
          this.deviceCheck = check;
          if (this.cardLock.opened && check !== this.cardLock.openedWith) {
            this.cardLock.reset(this.cardLock.original);
            this.cardDetailsForm.patchValue({ number: "", code: "", expMonth: "", expYear: "" });
          }
          if (check) {
            this.cardLock.locked.enable({ emitEvent: false });
          } else {
            this.cardLock.locked.disable({ emitEvent: false });
          }
        });
    }

    if (prefillCipher) {
      this.initFromExistingCipher(prefillCipher.card);
    } else {
      this.initNewCipher();
    }

    if (this.disabled) {
      this.cardDetailsForm.disable();
    }

    // Subscribe after hydration so opening an existing card never changes it.
    this.cardDetailsForm.controls.number.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((number) => this.suggestCardDetails(number));
  }

  private suggestCardDetails(number: string | null) {
    const { brand } = this.cardDetailsForm.controls;
    const name = this.cardDetailsForm.parent?.get("itemDetails.name");
    if (this.cardDetailsForm.disabled || this.cardLock?.sealed) {
      return;
    }
    const next = detectCard(number, CardView.getCardBrandByPatterns);
    // A control stays pristine when we set it, but becomes dirty even if the
    // user deliberately clears it or types the exact same suggestion.
    if (brand.pristine && (!brand.value || brand.value === this.suggestedBrand)) {
      this.suggestedBrand = next.brand;
      if (brand.value !== (next.brand ?? "")) {
        brand.setValue(next.brand ?? "", { emitEvent: false });
      }
    }
    if (name?.enabled && name.pristine && (!name.value || name.value === this.suggestedName)) {
      this.suggestedName = next.issuer;
      if (name.value !== (next.issuer ?? "")) {
        name.setValue(next.issuer ?? "");
      }
    }
  }

  protected async changeLockedCard(removeLock = false) {
    const original = this.cardLock.original;
    const check = this.deviceCheck;
    if (!check) {
      return;
    }
    const result = await this.secondPassword.reveal(original, check);
    if (
      !result ||
      check !== this.deviceCheck ||
      this.destroyRef.destroyed ||
      this.cardLock.original !== original
    ) {
      return;
    }
    const { values, converted } = result;
    this.cardLock.converted = converted;
    this.cardLock.opened = values;
    this.cardLock.openedWith = check;
    // Loading the saved number must not auto-select a different brand.
    this.cardDetailsForm.patchValue(
      { ...values, expMonth: values.expMonth?.replace(/^0/, "") },
      { emitEvent: false },
    );
    if (removeLock) {
      this.cardLock.locked.setValue(false, { emitEvent: false });
    }
    this.cardDetailsForm.updateValueAndValidity();
  }

  private initFromExistingCipher(existingCard: CardView) {
    this.cardDetailsForm.patchValue({
      cardholderName: this.initialValues?.cardholderName ?? existingCard.cardholderName,
      number: this.cardLock?.sealed ? "" : (this.initialValues?.number ?? existingCard.number),
      brand: this.initialValues?.brand ?? existingCard.brand,
      expMonth: this.cardLock?.sealed
        ? ""
        : (this.initialValues?.expMonth ?? existingCard.expMonth)?.replace(/^0/, ""),
      expYear: this.cardLock?.sealed ? "" : (this.initialValues?.expYear ?? existingCard.expYear),
      code: this.cardLock?.sealed ? "" : (this.initialValues?.code ?? existingCard.code),
    });
  }

  protected get visibleExpiry() {
    const { expMonth, expYear } = this.cardDetailsForm.value;
    return !canHideExpiry(expMonth, normalizeExpiryYearFormat(expYear));
  }

  private initNewCipher() {
    this.cardDetailsForm.patchValue({
      cardholderName: this.initialValues?.cardholderName || "",
      number: this.initialValues?.number || "",
      expMonth: this.initialValues?.expMonth || "",
      expYear: this.initialValues?.expYear || "",
      code: this.initialValues?.code || "",
      brand: this.initialValues?.brand || "",
    });
    if (this.initialValues?.number) {
      this.suggestCardDetails(this.initialValues.number);
      this.cardDetailsForm.updateValueAndValidity();
    }
  }

  /** Get the section heading based on the card brand */
  getSectionHeading(): string {
    const { brand } = this.cardDetailsForm.value;

    if (brand && brand !== "Other") {
      return this.i18nService.t("cardBrandDetails", brand);
    }

    return this.i18nService.t("cardDetails");
  }

  async logCardEvent(hiddenFieldVisible: boolean, event: EventType) {
    const { mode, originalCipher } = this.cipherFormContainer.config;

    const isEdit = ["edit", "partial-edit"].includes(mode);

    if (hiddenFieldVisible && isEdit) {
      await this.eventCollectionService.collect(
        event,
        originalCipher.id,
        false,
        originalCipher.organizationId,
      );
    }
  }
}
