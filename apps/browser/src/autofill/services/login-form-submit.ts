/**
 * Decides whether a login form that was just filled may be submitted for the user.
 *
 * Runs in a content script: plain DOM code, nothing from the app.
 */

/** Why a filled login form is left for the user to submit. */
export const LoginSubmitBlocker = Object.freeze({
  /** No password was filled: a username-only step, or the fill has not finished. */
  NoPassword: "noPassword",
  NotLogin: "notLogin",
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
  const inputs =
    scope instanceof HTMLFormElement
      ? [...scope.elements].filter(isTypedInput)
      : [...scope.querySelectorAll("input")].filter(isTypedInput);
  if (
    inputs.filter((input) => input.type === "password").length > 1 ||
    inputs.some((input) => input.matches('[autocomplete~="new-password" i]'))
  ) {
    return LoginSubmitBlocker.NotLogin;
  }
  const typed = inputs.filter(isShown);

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

// Monitoring a form can accept generic submit controls. Clicking one needs a sign-in action.
const LOGIN_ACTION =
  /^(?:(?:log[ -]?(?:in|on)|sign[ -]?in|continue|next|verify|submit)(?: now)?|登录|登入|登錄|继续|下一步|ログイン|サインイン|로그인)$/i;
const NON_LOGIN_FORM =
  /(?:change|update|reset|new)[-_/ ]?password|password[-_/ ]?(?:change|update|reset)|sign[-_ ]?up|register|registration|create[-_ ]?account/i;
const BUTTON_SELECTOR = 'button, input[type="submit"], input[type="image"], input[type="button"]';

/** Keep automatic clicks inside the filled login, including when the page uses no form tag. */
export function loginSubmitTarget(field: HTMLInputElement, password: HTMLInputElement) {
  const form = field.form;
  if (password.form !== form || password.type !== "password" || !isShown(password)) {
    return null;
  }
  const scope = form ?? commonContainer(field, password);
  if (
    !scope ||
    scope === document.body ||
    scope === document.documentElement ||
    (!form && scope.querySelector("form")) ||
    NON_LOGIN_FORM.test(
      [scope.id, scope.getAttribute("name"), scope.getAttribute("action")?.split("?")[0]].join(" "),
    ) ||
    loginSubmitBlocker(scope)
  ) {
    return null;
  }

  const buttons = [
    ...scope.querySelectorAll<HTMLButtonElement | HTMLInputElement>(BUTTON_SELECTOR),
  ];
  if (
    form &&
    !buttons.length &&
    ![...form.elements].some((control) => control.matches(BUTTON_SELECTOR))
  ) {
    return form;
  }

  const matches = buttons.filter((button) => {
    const label = button instanceof HTMLInputElement ? button.value : button.textContent;
    return (
      button.form === form &&
      button.type !== "reset" &&
      !NON_LOGIN_FORM.test(button.getAttribute("formaction") ?? "") &&
      isShown(button) &&
      LOGIN_ACTION.test((label?.trim() || button.getAttribute("aria-label") || button.title).trim())
    );
  });
  return matches.length === 1 && !isSubmitControlDisabled(matches[0]) ? matches[0] : null;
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
