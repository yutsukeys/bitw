import { AutofillOutcome } from "../enums/autofill-outcome.enum";

/**
 * The result of a fill attempt that was not refused, and the TOTP code it releases.
 *
 * A code is released only by an attempt the request may continue from, so a caller holding one of
 * these may act on it. See `autofill.design.md`, "Reading an outcome".
 */
export type FillOccurred = {
  readonly outcome: typeof AutofillOutcome.Filled | typeof AutofillOutcome.Absent;
  /**
   * The current value of the cipher's TOTP code, when the cipher carries one and the user is
   * entitled to verification codes for it.
   */
  readonly totp?: string;
  /**
   * Whether the user's preference permits copying {@link totp} without being asked. Inspect it
   * through {@link shouldAutoCopyTotp} rather than reading it directly.
   */
  readonly canAutoCopyTotp?: boolean;
};

/** Why a fill was refused, when the caller can act on it. */
export const FillDeniedReason = Object.freeze({
  /**
   * The cipher is a card whose number and security code are locked with the second password, and
   * the fill carried no values unlocked with it. The caller may ask for the second password and
   * try again.
   */
  SecondPasswordRequired: "secondPasswordRequired",
} as const);
export type FillDeniedReason = (typeof FillDeniedReason)[keyof typeof FillDeniedReason];

/** The result of a refused fill attempt. Carries no TOTP: a denial releases nothing. */
export type FillDenied = {
  readonly outcome: typeof AutofillOutcome.Denied;
  readonly reason?: FillDeniedReason;
};

/** The result of a fill attempt. */
export type FillResult = FillOccurred | FillDenied;
