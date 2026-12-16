import {
  commonContainer,
  isSubmitControlDisabled,
  LoginSubmitBlocker,
  loginSubmitBlocker,
} from "./login-form-submit";

describe("loginSubmitBlocker", () => {
  const form = (html: string) => {
    document.body.innerHTML = `<form>${html}</form>`;
    const el = document.querySelector("form")!;
    // jsdom lays nothing out: every element that is not explicitly hidden counts as shown.
    for (const node of el.querySelectorAll("*")) {
      const hidden = node.hasAttribute("data-hidden");
      jest
        .spyOn(node, "getClientRects")
        .mockReturnValue((hidden ? [] : [{}]) as unknown as DOMRectList);
    }
    return el;
  };

  it("lets a filled username and password form through", () => {
    const el = form(
      '<input type="text" value="me"><input type="password" value="secret"><input type="checkbox"><button type="submit">Log in</button>',
    );

    expect(loginSubmitBlocker(el)).toBeNull();
  });

  it("waits when no password is filled in", () => {
    expect(loginSubmitBlocker(form('<input type="email" value="me@example.com">'))).toBe(
      LoginSubmitBlocker.NoPassword,
    );
    expect(
      loginSubmitBlocker(form('<input type="text" value="me"><input type="password" value="">')),
    ).toBe(LoginSubmitBlocker.NoPassword);
  });

  it("leaves a form with another empty field, such as a verification code, to the user", () => {
    const el = form(
      '<input type="text" value="me"><input type="password" value="secret"><input type="text" name="code" value="">',
    );

    expect(loginSubmitBlocker(el)).toBe(LoginSubmitBlocker.EmptyField);
  });

  it("ignores empty fields the user cannot see or type into", () => {
    const el = form(
      '<input type="text" value="me"><input type="password" value="secret">' +
        '<input type="text" value="" data-hidden><input type="hidden" value=""><input type="text" value="" disabled><input type="text" value="" readonly><input type="search" value="">',
    );

    expect(loginSubmitBlocker(el)).toBeNull();
  });

  it.each([
    '<div class="g-recaptcha"></div>',
    '<div class="cf-turnstile"></div>',
    '<iframe src="https://hcaptcha.com/captcha/v1"></iframe>',
    '<img src="/captcha.png">',
    '<div id="login-captcha"></div>',
  ])("leaves a form with a CAPTCHA to the user: %s", (captcha) => {
    const el = form(
      `<input type="text" value="me"><input type="password" value="secret">${captcha}`,
    );

    expect(loginSubmitBlocker(el)).toBe(LoginSubmitBlocker.Captcha);
  });

  it("does not count an invisible reCAPTCHA or a hidden token field", () => {
    const el = form(
      '<input type="text" value="me"><input type="password" value="secret">' +
        '<div class="g-recaptcha" data-size="invisible"></div>' +
        '<div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe></div>' +
        '<input type="hidden" name="captcha_token" value="">' +
        '<div class="captcha-box" data-hidden></div>',
    );

    expect(loginSubmitBlocker(el)).toBeNull();
  });
});

describe("isSubmitControlDisabled", () => {
  it("knows a disabled button and an aria-disabled control", () => {
    document.body.innerHTML =
      '<button id="a" disabled></button><a id="b" aria-disabled="true"></a><button id="c"></button>';

    expect(isSubmitControlDisabled(document.getElementById("a")!)).toBe(true);
    expect(isSubmitControlDisabled(document.getElementById("b")!)).toBe(true);
    expect(isSubmitControlDisabled(document.getElementById("c")!)).toBe(false);
  });
});

describe("commonContainer", () => {
  it("finds the closest element holding both", () => {
    document.body.innerHTML =
      '<section id="s"><div id="box"><p><input id="i"></p><button id="b"></button></div></section>';

    expect(commonContainer(document.getElementById("i")!, document.getElementById("b")!)?.id).toBe(
      "box",
    );
  });
});
