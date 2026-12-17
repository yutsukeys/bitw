import { SECOND_PASSWORD_MIN_LENGTH } from "@bitwarden/common/vault/second-password";

import type { VaultCore } from "../core/types";

import { copyText, SKIP_COPY } from "./base";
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

export type CardSecrets = { number: string; code: string | null };
/** Secrets plus the second password that opened them, for an edit that re-locks the card. */
export type CardOpened = CardSecrets & { secondPassword: string | null };

/**
 * Second password for a locked card. Every reveal or copy asks again: the caller keeps the
 * result only for as long as its view is open.
 */
export async function askSecondPassword(
  core: VaultCore,
  cardId: string,
  action?: "edit" | { field: "number" | "code"; label: string },
): Promise<CardOpened | null> {
  const copy = action === "edit" ? undefined : action;
  let secrets: CardOpened | null = null;
  const ok = await openPrompt({
    title: "Second password",
    message: "The card number and security code are locked with your second password.",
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
            (v) => v?.[copy.field] ?? Promise.reject(SKIP_COPY),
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
            number: v.number,
            code: v.code,
            secondPassword: action === "edit" ? pw : null,
          };
          return null;
        },
        () => "Could not open the card.",
      );
    },
  });
  return ok ? secrets : null;
}

/**
 * The second password for locking a card. With none set yet, it is chosen here (entered twice);
 * otherwise one entry is checked against the account's locked cards.
 */
export async function chooseOrCheckSecondPassword(
  core: VaultCore,
): Promise<{ secondPassword: string; newSecondPassword: boolean } | null> {
  let picked: { secondPassword: string; newSecondPassword: boolean } | null = null;
  if (!core.hasSecondPassword()) {
    const ok = await openPrompt({
      title: "Set a second password",
      message:
        "Use at least 6 characters. If you forget this password, you lose access to the number and security code.",
      fields: [
        { name: "a", label: "New second password", autocomplete: "new-password" },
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
