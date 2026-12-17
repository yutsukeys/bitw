// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { CommonModule } from "@angular/common";
import { Component, DestroyRef, inject, Input, OnChanges, SimpleChanges } from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  CardLockEnvelope,
  findCardLock,
  LockedCardValues,
} from "@bitwarden/common/vault/second-password";
import {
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
  protected envelope: CardLockEnvelope | null = null;
  protected revealed: LockedCardValues | undefined;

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
      this.envelope = findCardLock(this.cipher.fields);
      this.revealed = undefined;
      this.revealCardNumber = false;
      this.revealCardCode = false;
    }
  }

  protected async useLockedCard(copy?: "number" | "code") {
    const envelope = this.envelope;
    if (!envelope) {
      return;
    }
    if (this.revealed && !copy) {
      this.revealed = undefined;
      return;
    }
    if (!this.revealed) {
      const values = await this.secondPassword.reveal(envelope);
      if (!values || this.envelope !== envelope || this.destroyRef.destroyed) {
        return;
      }
      // Reveals belong to this view only. The vault cipher stays redacted.
      this.revealed = values;
      void this.logCardEvent(true, EventType.Cipher_ClientToggledCardNumberVisible);
      if (values.code) {
        void this.logCardEvent(true, EventType.Cipher_ClientToggledCardCodeVisible);
      }
    }
    if (copy) {
      const value = this.revealed[copy];
      if (value) {
        await this.copyService.copy(
          value,
          copy === "number" ? "cardNumber" : "securityCode",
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
