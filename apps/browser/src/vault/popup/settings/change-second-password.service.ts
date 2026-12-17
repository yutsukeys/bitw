import { DestroyRef, inject, Injectable } from "@angular/core";
import { filter, firstValueFrom, map } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherData } from "@bitwarden/common/vault/models/data/cipher.data";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  cardLockCheck,
  deriveCardLockKey,
  lockCardSecrets,
  SECOND_PASSWORD_MIN_LENGTH,
  isLegacyCardLockField,
} from "@bitwarden/common/vault/second-password";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import {
  cardFingerprint,
  cardLocks,
  cardValues,
  readSecrets,
  withCardValues,
} from "../../card-lock";

function editableCard(item: CipherViewLike) {
  return item.edit && !CipherViewLikeUtils.isDeleted(item) && CipherViewLikeUtils.getCard(item);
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
          const id = CipherViewLikeUtils.getId(item);
          return editableCard(item) && id
            ? [
                {
                  id,
                  name: item.name || "",
                  locked: CipherViewLikeUtils.cardLocked(item),
                  legacy: item.fields?.find(isLegacyCardLockField)?.value,
                  revision: item.revisionDate,
                },
              ]
            : [];
        }),
      ),
    );
  }

  private async active(userId: UserId) {
    return (
      !this.destroyRef.destroyed &&
      (await firstValueFrom(this.accounts.activeAccount$))?.id === userId
    );
  }

  async change(userId: UserId, current: string, password: string, selected: string[]) {
    await SdkLoadService.Ready;
    return cardLocks.withState(userId, async (state, save) => {
      const cards = (await firstValueFrom(this.lockedCards$(userId))).filter((card) =>
        selected.includes(card.id),
      );
      const result = { changed: 0, rejected: 0, failed: 0 };
      if (
        !cards.length ||
        !state.check ||
        current.length < SECOND_PASSWORD_MIN_LENGTH ||
        password.length < SECOND_PASSWORD_MIN_LENGTH
      ) {
        return { ...result, rejected: cards.length };
      }
      const oldKey = await deriveCardLockKey(current, userId);
      if (state.check !== (await cardLockCheck(oldKey))) {
        return { ...result, rejected: cards.length };
      }
      const newKey = await deriveCardLockKey(password, userId);
      const newCheck = await cardLockCheck(newKey);
      const pending: { original: CipherView; draft: CipherView; stored: Cipher }[] = [];
      for (const { id, legacy, revision } of cards) {
        try {
          const stored = await this.ciphers.get(id, userId);
          if (!stored || stored.isPartial) {
            result.failed++;
            continue;
          }
          const original = await this.ciphers.decrypt(stored, userId);
          if (
            !editableCard(original) ||
            (state.fingerprints?.[id] &&
              state.fingerprints[id] !== (await cardFingerprint(original))) ||
            legacy !== original.fields.find(isLegacyCardLockField)?.value ||
            (revision && new Date(revision).getTime() !== original.revisionDate?.getTime())
          ) {
            result.failed++;
            continue;
          }
          const values = await readSecrets(original, current, oldKey);
          if (!values) {
            result.rejected++;
            continue;
          }
          const draft = withCardValues(original, await lockCardSecrets(values, newKey));
          pending.push({ original, draft, stored });
        } catch {
          result.failed++;
        }
      }
      if (!pending.length) {
        return result;
      }

      // Persist the entire recovery set before the first request, even if the popup closes mid-save.
      const backup = {
        time: Date.now(),
        check: state.check,
        entries: pending.map(({ stored }) => ({
          cipher: stored.toCipherData(),
          mode: state.cards[stored.id],
        })),
      };
      await save({ ...state, backup });
      cardLocks.forget();
      const modes = { ...state.cards };
      const fingerprints = { ...state.fingerprints };
      for (const { draft, original } of pending) {
        try {
          if (!(await this.active(userId))) {
            result.failed++;
            continue;
          }
          await this.ciphers.updateWithServer(draft, userId, original);
          modes[original.id] = "locked";
          fingerprints[original.id] = await cardFingerprint(draft);
          result.changed++;
        } catch {
          result.failed++;
        }
      }
      if (result.changed) {
        await save({ cards: modes, check: newCheck, backup, fingerprints });
      }
      return result;
    });
  }

  async undo(userId: UserId, time: number, current: string, previous: string) {
    await SdkLoadService.Ready;
    return cardLocks.withState(userId, async (state, save) => {
      const backup = state.backup;
      if (!state.check || !backup || backup.time !== time) {
        throw new Error("No matching card backup");
      }
      if (
        current.length < SECOND_PASSWORD_MIN_LENGTH ||
        previous.length < SECOND_PASSWORD_MIN_LENGTH ||
        (await cardLockCheck(await deriveCardLockKey(current, userId))) !== state.check ||
        (await cardLockCheck(await deriveCardLockKey(previous, userId))) !== backup.check
      ) {
        return;
      }
      cardLocks.forget();
      const modes = { ...state.cards };
      const fingerprints = { ...state.fingerprints };
      const remaining: typeof backup.entries = [];
      for (const entry of backup.entries) {
        try {
          const restored = await this.restore(userId, entry.cipher);
          if (entry.mode === "plain") {
            delete fingerprints[entry.cipher.id];
          } else {
            fingerprints[entry.cipher.id] = await cardFingerprint(restored);
          }
          if (entry.mode) {
            modes[entry.cipher.id] = entry.mode;
          } else {
            delete modes[entry.cipher.id];
          }
        } catch {
          remaining.push(entry);
        }
      }
      // Failed restores remain retryable. Never overwrite a successfully restored card on retry.
      await save({
        cards: modes,
        fingerprints,
        check: remaining.length ? state.check : backup.check,
        backup: remaining.length ? { ...backup, entries: remaining } : undefined,
      });
      return { restored: backup.entries.length - remaining.length, failed: remaining.length };
    });
  }

  private async restore(userId: UserId, snapshot: CipherData) {
    const stored = await this.ciphers.get(snapshot.id, userId);
    // Personal items have a null organization in the SDK and omit it in serialized CipherData.
    if (
      !stored ||
      stored.isPartial ||
      (stored.organizationId ?? undefined) !== (snapshot.organizationId ?? undefined)
    ) {
      throw new Error("Card unavailable");
    }
    const current = await this.ciphers.decrypt(stored, userId);
    const previous = await this.ciphers.decrypt(new Cipher(snapshot), userId);
    if (!editableCard(current) || !editableCard(previous) || !(await this.active(userId))) {
      throw new Error("Cannot restore card");
    }
    // Preserve unrelated edits. A v1 conversion also removed the authenticated legacy field.
    const values = cardValues(previous.card);
    const index = previous.fields.findIndex(isLegacyCardLockField);
    if (
      JSON.stringify(cardValues(current.card)) === JSON.stringify(values) &&
      current.fields.find(isLegacyCardLockField)?.value === previous.fields[index]?.value
    ) {
      return previous;
    }
    const draft = withCardValues(current, values);
    if (index >= 0) {
      draft.fields.splice(index, 0, previous.fields[index]);
    }
    await this.ciphers.updateWithServer(draft, userId, current);
    return previous;
  }
}
