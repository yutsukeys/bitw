import { Injectable } from "@angular/core";
import { FormControl } from "@angular/forms";

import { CardLockEnvelope, LockedCardValues } from "@bitwarden/common/vault/second-password";

/** Provided only by the browser add/edit page. Never store a password or key in the form. */
@Injectable()
export class CardLockFormService {
  readonly locked = new FormControl(false, { nonNullable: true });
  original: CardLockEnvelope | null = null;
  opened?: LockedCardValues;

  reset(original: CardLockEnvelope | null) {
    this.opened = undefined;
    this.original = original;
    this.locked.reset(!!original, { emitEvent: false });
  }

  get sealed() {
    return this.original != null && !this.opened;
  }
}

/** Cancelling a prompt leaves the editor open and must not trigger the saved event. */
export class CardLockCancelledError extends Error {}
