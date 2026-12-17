import type { CardView, Cipher, FieldView } from "@bitwarden/sdk-internal";

import type { CardKeyMemory } from "./card-key-memory";
import { CoreError } from "./errors";
import {
  cardLockCheck,
  deriveCardLockKey,
  findLegacyCardLock,
  isLegacyCardLockField,
  lockCardSecrets,
  SECOND_PASSWORD_MIN_LENGTH,
  unlockCardSecrets,
  unlockLegacyCard,
  unlockLegacySecondKey,
  type CardLockKey,
  type CardSecrets,
} from "./second-password";
import type { ItemDraft } from "./types";
import { toBase64, utf8 } from "./util";

export type Fingerprints = Record<string, string>;

export interface CardVerification {
  check?: string;
  fingerprints?: Fingerprints;
  stale?: boolean;
}

export interface CardDevice extends CardVerification {
  choices: Record<string, "locked" | "plain">;
  /** Only encrypted SDK records go to IndexedDB, even for a mistakenly selected plain card. */
  backup?: {
    time: number;
    check: string;
    cards: { cipher: Cipher; choice?: "locked" | "plain" }[];
  };
}

/** Hash the stored card fields inside the vault encryption. The SDK re-encrypts
 * even unchanged values on a metadata edit, so its ciphertext isn't stable. */
export async function cardFingerprint({ number, code, expMonth, expYear }: CardView) {
  const bytes = utf8(JSON.stringify([number, code, expMonth, expYear]));
  return toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

/** Additions and removals alone don't say anything about the password. */
export function cardsChanged(previous: Fingerprints, current: Fingerprints): boolean {
  return Object.entries(previous).some(([id, hash]) => id in current && current[id] !== hash);
}

export function checkAfterSync(
  verification: CardVerification,
  current: Fingerprints,
): CardVerification {
  const { check, fingerprints } = verification;
  // An older check without a baseline can't prove the password still applies.
  if (check && (!fingerprints || cardsChanged(fingerprints, current))) {
    return { check: undefined, fingerprints: undefined, stale: true };
  }
  return verification;
}

/** Only a deliberate confirmation can reinstate a stale check. In particular,
 * entering a password twice to create another card doesn't verify existing cards. */
export async function checkAfterWrite(
  verification: CardVerification,
  id: string,
  lockedCard: CardView | null,
  check?: string,
): Promise<CardVerification> {
  if (verification.stale || (!verification.check && !check)) {
    return verification;
  }
  const fingerprints = { ...verification.fingerprints };
  if (lockedCard) {
    fingerprints[id] = await cardFingerprint(lockedCard);
  } else {
    delete fingerprints[id];
  }
  return { check: check ?? verification.check, fingerprints };
}

export function requireCardCheck(check?: string): string {
  if (!check) {
    throw new CoreError("SecondPasswordUnconfirmed");
  }
  return check;
}

/** Undo only replaces the four stored values, including absent ones. */
export function storedSecrets({ number, code, expMonth, expYear }: CardView): CardView {
  return { number, code, expMonth, expYear };
}

export async function checkedKey(userId: string, password: string, check?: string) {
  if (!password || password.length < SECOND_PASSWORD_MIN_LENGTH) {
    throw new CoreError("SecondPasswordWrong");
  }
  const key = await deriveCardLockKey(password, userId);
  if (check && (await cardLockCheck(key)) !== check) {
    throw new CoreError("SecondPasswordWrong");
  }
  return key;
}

export function legacyLock(fields?: FieldView[]) {
  const lock = findLegacyCardLock(fields);
  if (!lock && fields?.some(isLegacyCardLockField)) {
    throw new CoreError("NotEditable", "Damaged or unsupported card lock");
  }
  return lock;
}

export async function openSecrets(
  card: CardView,
  legacy: ReturnType<typeof legacyLock>,
  key: CardLockKey,
  password?: string,
): Promise<CardSecrets> {
  const expMonth = card.expMonth ?? null;
  const expYear = card.expYear ?? null;
  if (legacy) {
    const oldKey = password && unlockLegacySecondKey(legacy, password);
    if (!oldKey) {
      throw new CoreError("SecondPasswordWrong");
    }
    try {
      return { ...unlockLegacyCard(legacy, oldKey), expMonth, expYear };
    } finally {
      oldKey.fill(0);
    }
  }
  try {
    return await unlockCardSecrets(
      { number: card.number ?? "", code: card.code ?? null, expMonth, expYear },
      key,
    );
  } catch {
    throw new CoreError("InvalidCard");
  }
}

export async function sealSecrets(real: CardSecrets, key: CardLockKey): Promise<CardView> {
  try {
    return toCardView(await lockCardSecrets(real, key));
  } catch {
    throw new CoreError("InvalidCard");
  }
}

function toCardView(values: Omit<CardSecrets, "number"> & { number: string | null }): CardView {
  return {
    number: values.number ?? undefined,
    code: values.code ?? undefined,
    expMonth: values.expMonth ?? undefined,
    expYear: values.expYear ?? undefined,
  };
}

/** The device choice is committed only after the SDK accepts the save. */
export async function buildCard(
  input: NonNullable<ItemDraft["card"]>,
  original: CardView | undefined,
  locked: boolean,
  userId: string,
  check?: string,
  memory?: CardKeyMemory,
): Promise<{ card: CardView; locked: boolean; check?: string; enteredKey?: CardLockKey }> {
  const { lock } = input;
  const base = {
    cardholderName: input.cardholderName ?? undefined,
    brand: input.brand ?? undefined,
  };
  if (lock.mode === "keep") {
    if (!original || !locked) {
      throw new CoreError("NotEditable");
    }
    return { card: { ...original, ...base }, locked: true };
  }
  if (lock.mode === "none") {
    if (locked) {
      throw new CoreError("NotEditable");
    }
    return { card: { ...base, ...toCardView(input) }, locked: false };
  }
  // Entering a password twice can set a lock, never authorize rewriting a locked card.
  if (locked || lock.mode !== "lock" || !lock.newSecondPassword) {
    requireCardCheck(check);
  }
  const enteredKey =
    lock.secondPassword === undefined
      ? undefined
      : await checkedKey(userId, lock.secondPassword, check);
  const key = enteredKey ?? memory?.use(check);
  if (!key || key.userId !== userId) {
    throw new CoreError("SecondPasswordWrong");
  }
  if (lock.mode === "unlock") {
    if (!original || !locked) {
      throw new CoreError("NotEditable");
    }
    const real =
      input.number == null ? await openSecrets(original, null, key, lock.secondPassword) : input;
    return { card: { ...base, ...toCardView(real) }, locked: false, enteredKey };
  }
  const { number, code, expMonth, expYear } = input;
  const sealed = await sealSecrets({ number: number ?? "", code, expMonth, expYear }, key);
  return {
    card: { ...base, ...sealed },
    locked: true,
    check: await cardLockCheck(key),
    enteredKey,
  };
}
