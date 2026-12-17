import { DestroyRef, inject, Injectable } from "@angular/core";
import { filter, firstValueFrom, map } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import {
  cardLockFieldValue,
  findCardLock,
  isCardLockField,
  rewrapSecondKey,
  SecondPasswordWrap,
  unlockSecondKey,
  withWrap,
} from "@bitwarden/common/vault/second-password";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

function editableLock(item: CipherViewLike) {
  if (!item.edit || CipherViewLikeUtils.isDeleted(item) || !CipherViewLikeUtils.getCard(item)) {
    return null;
  }
  return findCardLock(item.fields);
}

function wrapId({ key, salt, kdf }: SecondPasswordWrap) {
  return JSON.stringify([key, salt, kdf]);
}

@Injectable()
export class ChangeSecondPasswordService {
  private readonly ciphers = inject(CipherService);
  private readonly accounts = inject(AccountService);
  private readonly destroyRef = inject(DestroyRef);

  lockedCards$(userId: UserId) {
    return this.ciphers.cipherListViews$(userId).pipe(
      filter((items) => items != null),
      map((items) =>
        items.flatMap((item) => {
          const envelope = editableLock(item);
          const id = CipherViewLikeUtils.getId(item);
          return envelope && id ? [{ id, envelope }] : [];
        }),
      ),
    );
  }

  async change(userId: UserId, current: string, password: string) {
    await SdkLoadService.Ready;
    const cards = await firstValueFrom(this.lockedCards$(userId));
    const result = { changed: 0, rejected: 0, failed: 0 };
    // Derive once per distinct wrap, even after a partial change. Only wrapped keys survive a save.
    const wraps = new Map<string, SecondPasswordWrap | null>();
    for (const { envelope } of cards) {
      const id = wrapId(envelope);
      if (!wraps.has(id)) {
        const key = unlockSecondKey(envelope, current);
        try {
          wraps.set(id, key ? rewrapSecondKey(key, password) : null);
        } finally {
          key?.fill(0);
        }
      }
    }

    for (const { id, envelope } of cards) {
      const wrap = wraps.get(wrapId(envelope));
      if (!wrap) {
        result.rejected++;
        continue;
      }
      try {
        // Read the latest revision so a concurrent edit never gets replaced with the list snapshot.
        const stored = await this.ciphers.get(id, userId);
        if (!stored || stored.isPartial) {
          result.failed++;
          continue;
        }
        const original = await this.ciphers.decrypt(stored, userId);
        const lock = editableLock(original);
        if (
          !lock ||
          wrapId(lock) !== wrapId(envelope) ||
          (await firstValueFrom(this.accounts.activeAccount$))?.id !== userId ||
          this.destroyRef.destroyed
        ) {
          result.failed++;
          continue;
        }
        const value = cardLockFieldValue(withWrap(lock, wrap));
        const draft = Object.assign(new CipherView(), original, {
          fields: original.fields.map((field) =>
            isCardLockField(field) ? FieldView.fromJSON({ ...field, value }) : field,
          ),
        });
        await this.ciphers.updateWithServer(draft, userId, original);
        result.changed++;
      } catch {
        result.failed++;
      }
    }
    return result;
  }
}
