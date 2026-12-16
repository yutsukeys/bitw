/**
 * Decides whether a login form that was just filled may be submitted for the user.
 *
 * Runs in a content script: plain DOM code, nothing from the app.
 */

/** Why a filled login form is left for the user to submit. */
export const LoginSubmitBlocker = Object.freeze({
  /** No password was filled: a username-only step, or the fill has not finished. */
  NoPassword: "noPassword",
  /** The form has another field the user must still fill, such as a verification code. */
  EmptyField: "emptyField",
  /** The form shows a CAPTCHA. */
  Captcha: "captcha",
} as const);
export type LoginSubmitBlocker = (typeof LoginSubmitBlocker)[keyof typeof LoginSubmitBlocker];

/** Input types a person types into. */
const TYPED_INPUT_TYPES = new Set(["", "text", "email", "tel", "number", "password", "url"]);

/**
 * Marks of a CAPTCHA the user has to solve. The badge of an invisible reCAPTCHA is not one: it
 * asks nothing of the user.
 */
const CAPTCHA_SELECTOR = [
  ".g-recaptcha",
  ".h-captcha",
  ".cf-turnstile",
  "[data-sitekey]",
  'iframe[src*="recaptcha" i]',
  'iframe[src*="hcaptcha" i]',
  'iframe[src*="challenges.cloudflare.com" i]',
  'iframe[title*="captcha" i]',
  'img[src*="captcha" i]',
  '[id*="captcha" i]',
  '[class*="captcha" i]',
  '[name*="captcha" i]',
].join(",");

/** Whether the element takes up room on the page and is not hidden by its styles. */
function isShown(element: Element): boolean {
  if (element.getClientRects().length === 0) {
    return false;
  }
  const style = globalThis.getComputedStyle(element);
  return style.visibility !== "hidden" && style.display !== "none";
}

function isTypedInput(element: Element): element is HTMLInputElement {
  return element instanceof HTMLInputElement && TYPED_INPUT_TYPES.has(element.type.toLowerCase());
}

function asksForCaptcha(scope: Element): boolean {
  for (const mark of scope.querySelectorAll(CAPTCHA_SELECTOR)) {
    if (
      mark.closest(".grecaptcha-badge") ||
      mark.getAttribute("data-size") === "invisible" ||
      // A hidden input that only carries the token is not a challenge.
      (mark instanceof HTMLInputElement && mark.type === "hidden")
    ) {
      continue;
    }
    if (isShown(mark)) {
      return true;
    }
  }
  return false;
}

/**
 * What stops an automatic submit of the form (or form-like container) in `scope`, or `null` when
 * nothing does: a password is filled in, no other typed field is waiting for the user, and no
 * CAPTCHA is shown.
 */
export function loginSubmitBlocker(scope: Element): LoginSubmitBlocker | null {
  const typed = [...scope.querySelectorAll("input")].filter(
    (input) => isTypedInput(input) && isShown(input),
  );

  if (!typed.some((input) => input.type === "password" && input.value !== "")) {
    return LoginSubmitBlocker.NoPassword;
  }
  if (typed.some((input) => input.value === "" && !input.disabled && !input.readOnly)) {
    return LoginSubmitBlocker.EmptyField;
  }
  if (asksForCaptcha(scope)) {
    return LoginSubmitBlocker.Captcha;
  }
  return null;
}

/** Whether a submit control would do nothing when clicked. */
export function isSubmitControlDisabled(control: Element): boolean {
  return (
    (control as HTMLButtonElement).disabled === true ||
    control.getAttribute("aria-disabled") === "true"
  );
}

/** The closest element that holds both, or `null`. */
export function commonContainer(a: Element, b: Element): Element | null {
  for (let el: Element | null = a.parentElement; el; el = el.parentElement) {
    if (el.contains(b)) {
      return el;
    }
  }
  return null;
}
