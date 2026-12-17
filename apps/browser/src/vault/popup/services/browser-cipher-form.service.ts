import { DestroyRef, inject, Injectable } from "@angular/core";
import { filter, firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { findLegacyCardLock, isLegacyCardLockField } from "@bitwarden/common/vault/second-password";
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

import { cardLocks, cardValues, withCardValues } from "../../card-lock";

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
    let original = config.originalCipher ? await this.decryptCipher(config.originalCipher) : null;
    const opened = this.lock.opened;
    const locked = this.lock.locked.value;
    const state = await cardLocks.checkedState(userId);
    if (original) {
      const legacy = original.fields?.find(isLegacyCardLockField);
      const protectedCard = !!legacy || state.cards[original.id] !== "plain";
      if (
        (legacy && !findLegacyCardLock(original.fields)) ||
        protectedCard !== !!this.lock.original ||
        (protectedCard &&
          (original.id !== this.lock.original?.id ||
            legacy?.value !== this.lock.original?.fields.find(isLegacyCardLockField)?.value ||
            JSON.stringify(cardValues(original.card)) !==
              JSON.stringify(cardValues(this.lock.original.card)))) ||
        (protectedCard && !locked && !opened) ||
        (protectedCard && opened && (!state.check || state.check !== this.lock.openedWith))
      ) {
        this.refuseSave();
      }
      if (this.lock.converted) {
        // Change may already have saved a v1 conversion. Base this edit on that revision.
        const stored = await this.ciphers.get(original.id, userId);
        if (
          !stored ||
          stored.revisionDate?.getTime() !== this.lock.converted.revisionDate?.getTime()
        ) {
          this.refuseSave();
        }
        config = { ...config, originalCipher: stored };
        original = this.lock.converted;
      }
    }
    const values = cardValues(cipher.card);
    let draft = withCardValues(cipher, values);
    let check: string | undefined;
    let remember: (() => void) | undefined;
    if (locked) {
      const unchanged =
        opened &&
        opened.number === values.number &&
        opened.code === values.code &&
        Number(opened.expMonth) === Number(values.expMonth) &&
        opened.expYear === values.expYear;
      if (original && this.lock.original && (!opened || unchanged)) {
        draft = withCardValues(cipher, cardValues(original.card));
        const legacy = original.fields.find(isLegacyCardLockField);
        if (legacy) {
          draft.fields.push(legacy);
        }
      } else {
        const existing =
          state.check && (this.lock.original || (await this.hasLockedCard(userId, state.cards)));
        const sealed = await this.passwords.seal(
          values,
          userId,
          existing ? state.check : undefined,
        );
        if (!sealed) {
          throw new CardLockCancelledError();
        }
        draft = withCardValues(cipher, sealed.values);
        check = sealed.check;
        remember = sealed.remember;
      }
    }

    return cardLocks.withState(userId, async (current, save) => {
      if (
        this.destroyRef.destroyed ||
        (await firstValueFrom(this.accounts.activeAccount$))?.id !== userId ||
        current.check !== state.check ||
        current.stale !== state.stale ||
        (original && current.cards[original.id] !== state.cards[original.id])
      ) {
        throw new CardLockCancelledError();
      }
      const saved = await this.delegate.saveCipher(draft, config);
      if (saved?.id) {
        const next = await cardLocks.afterSave(userId, current, saved, locked, check);
        await save(next);
        if (check && check === next.check && !next.stale) {
          remember?.();
        }
      }
      return saved;
    });
  }

  private async hasLockedCard(userId: UserId, choices: Record<string, string>) {
    const views = await firstValueFrom(
      this.ciphers.cipherListViews$(userId).pipe(filter((items) => items != null)),
    );
    return views.some(
      (item) =>
        CipherViewLikeUtils.getCard(item) &&
        !CipherViewLikeUtils.isDeleted(item) &&
        (item.fields?.some(isLegacyCardLockField) || choices[String(item.id)] !== "plain"),
    );
  }

  private refuseSave(): never {
    this.toast.showToast({ variant: "error", message: this.i18n.t("cardLockError") });
    throw new CardLockCancelledError();
  }
}
