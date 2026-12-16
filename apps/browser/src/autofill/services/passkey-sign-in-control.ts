/**
 * Finds the control of a page that starts a passkey sign-in ("Sign in with a passkey").
 *
 * Runs in a content script: plain DOM code, nothing from the app.
 */

/** Words that mark a passkey sign-in control, in its text or its attributes. */
const PASSKEY_WORDS =
  /pass[\s-]?key|web[\s-]?authn|security[\s-]?key|通行密钥|通行密鑰|通行金鑰|安全密钥|安全金鑰|パスキー|패스키/i;

/** Words that mark a control which manages passkeys instead of signing in with one. */
const NOT_SIGN_IN_WORDS =
  /\b(register|registration|create|add|new|manage|remove|delete|learn|what is|how to|faqs?|help|support|docs|guide|about)\b|常见问题|常見問題|帮助|幫助|如何|ヘルプ|登记|注册|添加|新增|管理|删除|了解|登録|追加|등록/i;

const CONTROL_SELECTOR =
  'button, a[href], [role="button"], input[type="button"], input[type="submit"]';

function isShown(element: Element): boolean {
  if (element.getClientRects().length === 0) {
    return false;
  }
  const style = globalThis.getComputedStyle(element);
  return style.visibility !== "hidden" && style.display !== "none";
}

function describes(element: Element): string {
  const input = element as HTMLInputElement;
  return [
    element.textContent,
    input.value,
    element.getAttribute("aria-label"),
    element.getAttribute("title"),
    element.id,
    element.getAttribute("name"),
    element.getAttribute("data-testid"),
    typeof element.className === "string" ? element.className : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The page's passkey sign-in control, or `null`: a button or link that is shown, enabled, names
 * passkeys, and is not about registering or managing them. The first one in page order wins.
 */
export function findPasskeySignInControl(
  root: ParentNode = globalThis.document,
): HTMLElement | null {
  for (const control of root.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)) {
    const words = describes(control);
    if (
      PASSKEY_WORDS.test(words) &&
      !NOT_SIGN_IN_WORDS.test(words) &&
      // A link may simply navigate to documentation about passkeys.
      (!(control instanceof HTMLAnchorElement) ||
        (!NOT_SIGN_IN_WORDS.test(control.getAttribute("href") ?? "") &&
          /sign[ -]?in|log[ -]?in|\b(use|continue)\b|登录|登入|ログイン|로그인/i.test(words))) &&
      !(control as HTMLButtonElement).disabled &&
      control.getAttribute("aria-disabled") !== "true" &&
      isShown(control)
    ) {
      return control;
    }
  }
  return null;
}
