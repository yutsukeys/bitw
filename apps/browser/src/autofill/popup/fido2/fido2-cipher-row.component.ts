import { CommonModule } from "@angular/common";
import { Component, EventEmitter, Input, Output, ChangeDetectionStrategy } from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  BadgeModule,
  ButtonModule,
  IconButtonModule,
  IconModule,
  ItemModule,
  TypographyModule,
} from "@bitwarden/components";

import { CipherLabelPipe } from "../../../vault/popup/cipher-label.pipe";

@Component({
  selector: "app-fido2-cipher-row",
  templateUrl: "fido2-cipher-row.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CipherLabelPipe,
    BadgeModule,
    ButtonModule,
    CommonModule,
    IconButtonModule,
    IconModule,
    ItemModule,
    JslibModule,
    TypographyModule,
  ],
})
export class Fido2CipherRowComponent {
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-output-emitter-ref
  @Output() onSelected = new EventEmitter<CipherView>();
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-signals
  @Input({ required: true }) cipher!: CipherView;
  // FIXME(https://bitwarden.atlassian.net/browse/CL-903): Migrate to Signals
  // eslint-disable-next-line @angular-eslint/prefer-signals
  @Input({ required: true }) title!: string;

  protected selectCipher(c: CipherView) {
    this.onSelected.emit(c);
  }
}
