import { AutofillOutcome } from "../enums/autofill-outcome.enum";

import { FillDeniedReason } from "./types";
import type { FillOccurred, FillDenied, FillResult } from "./types";

/**
 * Returned when autofill denies a fill request.
 *
 * WARNING: This is not an identity to test against. A result that crosses a message channel is cloned,
 * so the receiver holds an equal value and not this one.
 */
export const AUTOFILL_DENIED: FillDenied = Object.freeze({ outcome: AutofillOutcome.Denied });

/**
 * Returned when a card locked with the second password is filled without the values the second
 * password unlocks. Nothing reaches the page.
 *
 * WARNING: This is not an identity to test against; use {@link isSecondPasswordRequired}.
 */
export const AUTOFILL_SECOND_PASSWORD_REQUIRED: FillDenied = Object.freeze({
  outcome: AutofillOutcome.Denied,
  reason: FillDeniedReason.SecondPasswordRequired,
});

/** Whether a fill was refused because the card needs the second password. */
export function isSecondPasswordRequired(result: FillResult): boolean {
  return (
    result.outcome === AutofillOutcome.Denied &&
    result.reason === FillDeniedReason.SecondPasswordRequired
  );
}

/** Returned when autofill fails to fill a field and there is no TOTP available.
 *
 * WARNING: This is not an identity to test against. A result that crosses a message channel is cloned,
 * so the receiver holds an equal value and not this one.
 */
export const AUTOFILL_ABSENT: FillOccurred = Object.freeze({ outcome: AutofillOutcome.Absent });

/**
 * Whether a fill attempt occurred. It was not refused, so the request may continue and whatever
 * the attempt released may be acted on.
 *
 * See `autofill.design.md`, "Reading an outcome".
 */
export function didFillOccur(result: FillResult): result is FillOccurred {
  // Tests for the outcomes that did occur rather than for the absence of a refusal, so an
  // outcome added later is excluded until it is considered
  return result.outcome === AutofillOutcome.Filled || result.outcome === AutofillOutcome.Absent;
}

/**
 * Whether a released TOTP code should be copied without asking the user — the attempt occurred, it
 * released a code, and the user's preference permits copying it.
 *
 * See `autofill.design.md`, "Reading an outcome".
 */
export function shouldAutoCopyTotp(result: FillResult): result is FillOccurred & { totp: string } {
  return didFillOccur(result) && result.canAutoCopyTotp === true && result.totp !== undefined;
}
