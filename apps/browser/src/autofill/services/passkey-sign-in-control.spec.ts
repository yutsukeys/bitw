import { findPasskeySignInControl } from "./passkey-sign-in-control";

describe("findPasskeySignInControl", () => {
  const page = (html: string) => {
    document.body.innerHTML = html;
    // jsdom lays nothing out: every element that is not explicitly hidden counts as shown.
    for (const node of document.body.querySelectorAll("*")) {
      jest
        .spyOn(node, "getClientRects")
        .mockReturnValue((node.hasAttribute("data-hidden") ? [] : [{}]) as unknown as DOMRectList);
    }
  };

  it.each([
    '<button id="x">Sign in with a passkey</button>',
    '<button id="x" type="button">用 passkey 登录</button>',
    '<a id="x" href="#">Use a security key</a>',
    '<button id="x" aria-label="Sign in with passkey"><svg></svg></button>',
    '<button id="x" class="webauthn-login">Continue</button>',
    '<input id="x" type="button" value="通行密钥登录">',
    '<div id="x" role="button">パスキーでログイン</div>',
  ])("finds %s", (html) => {
    page(`<form><input><button type="submit">Log in</button></form>${html}`);

    expect(findPasskeySignInControl()?.id).toBe("x");
  });

  it("skips passkey help and support links before the sign-in action", () => {
    page(
      '<a href="/faq">Passkey FAQ</a><a href="/help">How to sign in with a passkey</a><button id="go">Sign in with a passkey</button>',
    );
    expect(findPasskeySignInControl()?.id).toBe("go");
  });

  it("leaves informational links alone even when they are the only match", () => {
    page(
      '<a href="/docs">Passkey</a><button>Passkey help</button><a href="/faq">通行密钥常见问题</a>',
    );
    expect(findPasskeySignInControl()).toBeNull();
  });

  it("does not infer a passkey action from a link destination alone", () => {
    page('<a href="/login?next=/passkeys">Log in</a>');
    expect(findPasskeySignInControl()).toBeNull();
  });

  it("does not take a control that registers or manages passkeys", () => {
    page(
      '<button>登记新 passkey</button><button>Add a passkey</button><a href="/help">Learn about passkeys</a><button>Manage passkeys</button>',
    );

    expect(findPasskeySignInControl()).toBeNull();
  });

  it("does not take a control that is hidden or disabled", () => {
    page(
      '<button data-hidden>Sign in with a passkey</button><button disabled>Sign in with a passkey</button><button aria-disabled="true">Sign in with a passkey</button>',
    );

    expect(findPasskeySignInControl()).toBeNull();
  });

  it("finds nothing on a page without one", () => {
    page('<form><input><input type="password"><button type="submit">Log in</button></form>');

    expect(findPasskeySignInControl()).toBeNull();
  });

  it("takes the first sign-in control in page order", () => {
    page(
      '<button>Add a passkey</button><button id="first">Sign in with a passkey</button><button id="second">Passkey</button>',
    );

    expect(findPasskeySignInControl()?.id).toBe("first");
  });
});
