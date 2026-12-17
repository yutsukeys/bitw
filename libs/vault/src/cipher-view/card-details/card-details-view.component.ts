// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { CommonModule } from "@angular/common";
import { Component, DestroyRef, inject, Input, OnChanges, SimpleChanges } from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  cardLast4,
  findLegacyCardLock,
  CardSecrets,
  isLegacyCardLockField,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import {
  LinkModule,
  SectionHeaderComponent,
  TypographyModule,
  FormFieldModule,
  IconButtonModule,
} from "@bitwarden/components";

import { CreditCardNumberPipe } from "../../pipes/credit-card-number.pipe";
import { CopyCipherFieldService } from "../../services/copy-cipher-field.service";
import { SecondPasswordService } from "../../services/second-password.service";
import { ReadOnlyCipherCardComponent } from "../read-only-cipher-card/read-only-cipher-card.component";

// FIXME(https://bitwarden.atlassian.net/browse/CL-764): Migrate to OnPush
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-card-details-view",
  templateUrl: "card-details-view.component.html",
  imports: [
    CommonModule,
    JslibModule,
    LinkModule,
    SectionHeaderComponent,
    TypographyModule,
    FormFieldModule,
    IconButtonModule,
    ReadOnlyCipherCardComponent,
    CreditCardNumberPipe,
  ],
})
export class CardDetailsComponent implements OnChanges {
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-signals
  @Input() cipher: CipherView;
  EventType = EventType;

  private readonly secondPassword = inject(SecondPasswordService);
  private readonly copyService = inject(CopyCipherFieldService);
  private readonly destroyRef = inject(DestroyRef);
  protected locked = false;
  protected legacy = false;
  protected last4 = "";
  protected readonly device = this.secondPassword.device;
  protected get expiration() {
    return this.revealed ? Object.assign(new CardView(), this.revealed).expiration : undefined;
  }

  protected forget() {
    this.revealed = undefined;
    this.device?.forget();
  }

  protected async switchMode() {
    const cipher = this.cipher;
    const locked = !this.locked;
    if (
      !this.legacy &&
      (await this.secondPassword.mark(cipher, locked)) &&
      cipher === this.cipher
    ) {
      this.revealed = undefined;
      this.revealCardCode = this.revealCardNumber = false;
      this.locked = locked;
    }
  }
  protected revealed: CardSecrets | undefined;

  revealCardNumber: boolean = false;
  revealCardCode: boolean = false;

  constructor(
    private i18nService: I18nService,
    private eventCollectionService: EventCollectionService,
  ) {
    this.destroyRef.onDestroy(() => {
      this.revealed = undefined;
    });
  }

  get card() {
    return this.cipher.card;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["cipher"]) {
      this.legacy = this.cipher.fields?.some(isLegacyCardLockField);
      this.locked = CipherViewLikeUtils.cardLocked(this.cipher);
      this.last4 = cardLast4(findLegacyCardLock(this.cipher.fields)?.last6 ?? this.card.number);
      this.revealed = undefined;
      this.revealCardNumber = false;
      this.revealCardCode = false;
    }
  }

  protected async useLockedCard(copy?: "number" | "code" | "expiration") {
    const cipher = this.cipher;
    if (!this.locked) {
      return;
    }
    if (this.revealed && !copy) {
      this.revealed = undefined;
      return;
    }
    if (this.revealed && copy) {
      this.device?.touch();
    }
    if (!this.revealed) {
      const result = await this.secondPassword.reveal(cipher);
      if (!result || this.cipher !== cipher || this.destroyRef.destroyed || !this.locked) {
        return;
      }
      // Reveals belong to this view only. The vault cipher stays redacted.
      const { values } = result;
      this.revealed = values;
      void this.logCardEvent(true, EventType.Cipher_ClientToggledCardNumberVisible);
      if (values.code) {
        void this.logCardEvent(true, EventType.Cipher_ClientToggledCardCodeVisible);
      }
    }
    if (copy) {
      const value = copy === "expiration" ? this.expiration : this.revealed[copy];
      if (value) {
        await this.copyService.copy(
          value,
          copy === "number" ? "cardNumber" : copy === "expiration" ? "expiration" : "securityCode",
          this.cipher,
          true,
        );
      }
    }
  }

  get setSectionTitle() {
    if (this.card.brand && this.card.brand !== "Other") {
      return this.i18nService.t("cardBrandDetails", this.card.brand);
    }
    return this.i18nService.t("cardDetails");
  }

  async logCardEvent(conditional: boolean, event: EventType) {
    if (event === EventType.Cipher_ClientToggledCardNumberVisible) {
      this.revealCardNumber = conditional;
    } else if (event === EventType.Cipher_ClientToggledCardCodeVisible) {
      this.revealCardCode = conditional;
    }
    if (conditional) {
      await this.eventCollectionService.collect(
        event,
        this.cipher.id,
        false,
        this.cipher.organizationId,
      );
    }
  }
}
