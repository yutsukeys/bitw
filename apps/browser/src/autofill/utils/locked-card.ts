import { UserId } from "@bitwarden/common/types/guid";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  CardSecrets,
  findLegacyCardLock,
  isLegacyCardLockField,
  withoutLegacyCardLockField,
} from "@bitwarden/common/vault/second-password";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import { cardLocks, withCardValues } from "../../vault/card-lock";

export async function cardFillNeedsSecondPassword(
  cipher: CipherView | null | undefined,
  userId?: UserId,
) {
  return cipher?.type === CipherType.Card && (!userId || (await cardLocks.locked(userId, cipher)));
}

export function lockedCardEnvelope(cipher: CipherView | null | undefined) {
  return cipher?.type === CipherType.Card && Array.isArray(cipher.fields)
    ? findLegacyCardLock(cipher.fields)
    : null;
}

/** Remove legacy fields even for non-cards. A page can match custom fields by name.
 * Only an explicit plain record or a complete one-fill disclosure authorizes a card. */
export function cipherForFill(
  cipher: CipherView,
  values?: CardSecrets,
  plain = false,
): CipherView | null {
  const legacy = Array.isArray(cipher.fields) && cipher.fields.some(isLegacyCardLockField);
  if (cipher.type === CipherType.Card) {
    if (legacy && !lockedCardEnvelope(cipher)) {
      return null;
    }
    if (values?.number) {
      return withCardValues(cipher, values);
    }
    return !legacy && plain ? cipher : null;
  }
  return legacy
    ? Object.assign(new CipherView(), cipher, { fields: withoutLegacyCardLockField(cipher.fields) })
    : cipher;
}

export function cardSubtitle(cipher: CipherView): string | undefined {
  return CipherViewLikeUtils.cardLocked(cipher)
    ? CipherViewLikeUtils.subtitle(cipher)
    : cipher.card?.subTitle;
}
