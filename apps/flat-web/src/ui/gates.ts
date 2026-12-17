import { SECOND_PASSWORD_MIN_LENGTH } from "@bitwarden/common/vault/second-password";

import type { RevealedCard, VaultCore } from "../core/types";

import { copyText, SKIP_COPY, errorText } from "./base";
import { openPrompt } from "./prompt";

/** Items that passed the master password re-prompt; forgotten on leaving the item or locking. */
export const repromptPassed = new Set<string>();

/** Master password check for an item with Bitwarden re-prompt. */
export async function askMasterPassword(core: VaultCore, itemId: string): Promise<boolean> {
  if (repromptPassed.has(itemId)) {
    return true;
  }
  const ok = await openPrompt({
    title: "Master password",
    message: "This item asks for your master password.",
    fields: [{ name: "pw", label: "Master password", autocomplete: "current-password" }],
    confirmLabel: "Continue",
    submit: ({ pw }) => {
      if (!pw) {
        return "Enter your master password.";
      }
      return core.verifyMasterPassword(pw).then(
        (v) => (v ? null : "Wrong master password."),
        () => "Could not check the password.",
      );
    },
  });
  if (ok) {
    repromptPassed.add(itemId);
  }
  return ok;
}

export type CardOpened = RevealedCard & { secondPassword: string | null };
export type CopyField = "number" | "code" | "expiry";
export function checkCardNote(core: VaultCore) {
  return core.cardCheckStale()
    ? "The second password or this card may have changed on another device. Check the expiry and other details against your card."
    : "This device can’t check the password yet. Compare the expiry and other details with your card.";
}

export function cardExpiry(c: Pick<RevealedCard, "expMonth" | "expYear">) {
  return [c.expMonth?.padStart(2, "0"), c.expYear].filter(Boolean).join(" / ") || null;
}

/**
 * Second password for a locked card. Every reveal or copy asks again: the caller keeps the
 * result only for as long as its view is open.
 */
export async function askSecondPassword(
  core: VaultCore,
  cardId: string,
  action?: "edit" | { field: CopyField; label: string },
): Promise<CardOpened | null> {
  const copy = action === "edit" ? undefined : action;
  let secrets: CardOpened | null = null;
  const ok = await openPrompt({
    title: "Second password",
    message: "The card number, security code and expiry are locked with your second password.",
    fields: [{ name: "pw", label: "Second password" }],
    confirmLabel: copy ? "Copy" : "Show",
    submit: ({ pw }, signal) => {
      if (!pw) {
        return "Enter the second password.";
      }
      const result = core
        .revealCard(cardId, pw)
        .then((v) => (!signal.aborted && core.state().status === "unlocked" ? v : null));
      if (copy) {
        void copyText(
          result.then(
            (v) =>
              (v && (copy.field === "expiry" ? cardExpiry(v) : v[copy.field])) ??
              Promise.reject(SKIP_COPY),
            () => Promise.reject(SKIP_COPY),
          ),
          copy.label,
        );
      }
      return result.then(
        (v) => {
          if (!v) {
            return "Wrong second password.";
          }
          secrets = {
            ...v,
            secondPassword: action === "edit" ? pw : null,
          };
          return null;
        },
        (error) => errorText(error),
      );
    },
  });
  return ok ? secrets : null;
}

/**
 * The second password for locking a card. With none set yet, it is chosen here (entered twice);
 * otherwise one entry is checked on this device.
 */
export async function chooseOrCheckSecondPassword(
  core: VaultCore,
): Promise<{ secondPassword: string; newSecondPassword: boolean } | null> {
  let picked: { secondPassword: string; newSecondPassword: boolean } | null = null;
  const existing = core.hasSecondPassword();
  if (!existing || !core.hasCardCheck()) {
    const ok = await openPrompt({
      title: existing ? "Confirm second password" : "Set a second password",
      message: existing
        ? "Enter the same password as for your other locked cards twice. This device can’t check it yet."
        : "Use at least 6 characters. Without this password you can’t recover the locked details.",
      fields: [
        {
          name: "a",
          label: existing ? "Second password" : "New second password",
          autocomplete: "new-password",
        },
        { name: "b", label: "Repeat it", autocomplete: "new-password" },
      ],
      confirmLabel: "Set and save",
      submit: ({ a, b }) => {
        const err = secondPasswordRule(a, b);
        if (err) {
          return err;
        }
        picked = { secondPassword: a, newSecondPassword: true };
        return null;
      },
    });
    return ok ? picked : null;
  }
  const ok = await openPrompt({
    title: "Second password",
    message: "Enter the second password your other locked cards use.",
    fields: [{ name: "pw", label: "Second password" }],
    confirmLabel: "Lock and save",
    submit: ({ pw }) => {
      if (!pw) {
        return "Enter the second password.";
      }
      return core.checkSecondPassword(pw).then(
        (r) => {
          if (r !== "ok") {
            return "Wrong second password.";
          }
          picked = { secondPassword: pw, newSecondPassword: false };
          return null;
        },
        () => "Could not check the password.",
      );
    },
  });
  return ok ? picked : null;
}

export function secondPasswordRule(a: string, b: string): string | null {
  if (a.length < SECOND_PASSWORD_MIN_LENGTH) {
    return `Use at least ${SECOND_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (a !== b) {
    return "The two entries don't match.";
  }
  return null;
}
