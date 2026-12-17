import { Injectable } from "@angular/core";
import { FormControl } from "@angular/forms";

import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  CardSecrets,
  cardLast4,
  findLegacyCardLock,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

/** Provided only by the browser add/edit page. Never store a password or key in the form. */
@Injectable()
export class CardLockFormService {
  readonly locked = new FormControl(true, { nonNullable: true });
  original: CipherView | null = null;
  converted?: CipherView;
  get last4() {
    return cardLast4(
      findLegacyCardLock(this.original?.fields)?.last6 ?? this.original?.card.number,
    );
  }
  opened?: CardSecrets;
  openedWith?: string;

  reset(original: CipherView | null) {
    this.opened = undefined;
    this.openedWith = undefined;
    this.locked.enable({ emitEvent: false });
    this.converted = undefined;
    this.original = original && CipherViewLikeUtils.cardLocked(original) ? original : null;
    this.locked.reset(!original?.id || !!this.original, { emitEvent: false });
  }

  get sealed() {
    return this.original != null && !this.opened;
  }
}

/** Cancelling a prompt leaves the editor open and must not trigger the saved event. */
export class CardLockCancelledError extends Error {}
