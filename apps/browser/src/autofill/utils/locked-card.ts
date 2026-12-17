import { CipherType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  CardLockEnvelope,
  LockedCardValues,
  cardLockSubtitle,
  findCardLock,
  isCardLockField,
  unlockCard,
  unlockSecondKey,
  withoutCardLockField,
} from "@bitwarden/common/vault/second-password";

/**
 * Whether a fill of this cipher needs the second password: a card that carries a field named like
 * the second-password envelope. A malformed envelope counts too, so a card whose envelope cannot be
 * read is refused rather than filled without its number.
 */
export function cardFillNeedsSecondPassword(cipher: CipherView | null | undefined): boolean {
  return cipher?.type === CipherType.Card && hasEnvelopeField(cipher);
}

function hasEnvelopeField(cipher: CipherView): boolean {
  return Array.isArray(cipher.fields) && cipher.fields.some(isCardLockField);
}

/** The envelope of a locked card, or null for any other cipher or a malformed envelope. */
export function lockedCardEnvelope(cipher: CipherView | null | undefined): CardLockEnvelope | null {
  return cipher?.type === CipherType.Card && Array.isArray(cipher.fields)
    ? findCardLock(cipher.fields)
    : null;
}

/**
 * Decrypts a locked card's number and code with the second password. Returns null when the
 * password is wrong or the envelope does not decrypt. The second key is wiped once it is used.
 */
export function revealLockedCard(
  envelope: CardLockEnvelope,
  secondPassword: string,
): LockedCardValues | null {
  const key = unlockSecondKey(envelope, secondPassword);
  if (key == null) {
    return null;
  }
  try {
    return unlockCard(envelope, key);
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}

/**
 * The cipher a fill script may be built from. Page inputs are matched against custom field names,
 * so the envelope field is always removed: a page that names an input after it must never receive
 * the ciphertext. A locked card gets its number and code only from `lockedCardValues`; without
 * them it returns null and the fill is refused, never filled in part.
 *
 * The cached cipher is never changed: a copy is returned whenever anything differs.
 */
export function cipherForFill(
  cipher: CipherView,
  lockedCardValues?: LockedCardValues,
): CipherView | null {
  if (!hasEnvelopeField(cipher)) {
    return cipher;
  }

  const locked = cipher.type === CipherType.Card;
  if (locked && (!lockedCardValues?.number || !lockedCardEnvelope(cipher))) {
    return null;
  }

  const copy = Object.assign(new CipherView(), cipher);
  copy.fields = withoutCardLockField(cipher.fields);
  if (locked && lockedCardValues != null) {
    const card = Object.assign(new CardView(), cipher.card);
    card.number = lockedCardValues.number;
    card.code = lockedCardValues.code ?? undefined;
    copy.card = card;
  }
  return copy;
}

/** A card's subtitle where the extension builds it itself: "Visa, *123456" when it is locked. */
export function cardSubtitle(cipher: CipherView): string | undefined {
  const envelope = lockedCardEnvelope(cipher);
  if (envelope == null) {
    return cipher.card?.subTitle;
  }
  return cardLockSubtitle(cipher.card?.brand, envelope);
}
