import { DestroyRef, inject, Injectable } from "@angular/core";
import { filter, firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import {
  cardLockFieldValue,
  findCardLock,
  isCardLockField,
  SECOND_PASSWORD_FIELD_NAME,
  withoutCardLockField,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { ToastService } from "@bitwarden/components";
import {
  CardLockCancelledError,
  CardLockFormService,
  CipherFormConfig,
  CipherFormService,
  DefaultCipherFormService,
  SecondPasswordService,
} from "@bitwarden/vault";

@Injectable()
export class BrowserCipherFormService implements CipherFormService {
  private readonly delegate = inject(DefaultCipherFormService);
  private readonly lock = inject(CardLockFormService);
  private readonly passwords = inject(SecondPasswordService);
  private readonly ciphers = inject(CipherService);
  private readonly accounts = inject(AccountService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(I18nService);
  private readonly destroyRef = inject(DestroyRef);

  decryptCipher(cipher: Cipher) {
    return this.delegate.decryptCipher(cipher);
  }

  async saveCipher(cipher: CipherView, config: CipherFormConfig) {
    if (cipher.type !== CipherType.Card) {
      return this.delegate.saveCipher(cipher, config);
    }

    const userId = await firstValueFrom(this.accounts.activeAccount$.pipe(getUserId));
    const original = config.originalCipher ? await this.decryptCipher(config.originalCipher) : null;
    const envelope = findCardLock(original?.fields);
    const field = original?.fields.find(isCardLockField);
    // Never overwrite a damaged or ambiguous envelope, or use an unrelated editor's disclosure.
    if (
      (field && !envelope) ||
      envelope?.key !== this.lock.original?.key ||
      envelope?.number !== this.lock.original?.number ||
      envelope?.code !== this.lock.original?.code
    ) {
      this.refuseSave();
    }

    // Work on a copy so cancellation or a failed server write leaves the draft retryable.
    const draft = Object.assign(new CipherView(), cipher, {
      card: Object.assign(new CardView(), cipher.card),
      fields: withoutCardLockField(cipher.fields),
    });
    const values = { number: draft.card.number ?? "", code: draft.card.code || null };
    const opened = this.lock.opened;
    if (this.lock.locked.value) {
      if (field && (!opened || (opened.number === values.number && opened.code === values.code))) {
        draft.fields.push(field);
      } else {
        const wrap = envelope ?? (await this.accountWrap(userId));
        const sealed = await this.passwords.seal(values, wrap);
        if (!sealed) {
          throw new CardLockCancelledError();
        }
        draft.fields.push(
          FieldView.fromJSON({
            name: SECOND_PASSWORD_FIELD_NAME,
            value: cardLockFieldValue(sealed),
          }),
        );
      }
      draft.card.number = null;
      draft.card.code = null;
    } else if (envelope && !opened) {
      // Only a successful reveal may turn protection off.
      this.refuseSave();
    }

    if (
      this.destroyRef.destroyed ||
      (await firstValueFrom(this.accounts.activeAccount$))?.id !== userId
    ) {
      throw new CardLockCancelledError();
    }
    return this.delegate.saveCipher(draft, config);
  }

  private async accountWrap(userId: UserId) {
    const views = await firstValueFrom(
      this.ciphers.cipherListViews$(userId).pipe(filter((items) => items != null)),
    );
    for (const item of views) {
      if (CipherViewLikeUtils.getCard(item) && item.fields?.some(isCardLockField)) {
        const envelope = findCardLock(item.fields);
        if (!envelope) {
          this.refuseSave();
        }
        return envelope;
      }
    }
    return null;
  }

  private refuseSave(): never {
    this.toast.showToast({ variant: "error", message: this.i18n.t("cardLockError") });
    throw new CardLockCancelledError();
  }
}
