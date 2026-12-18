import { CipherType } from "../enums/cipher-type";

import { cipherLabel } from "./cipher-label";

describe("cipherLabel", () => {
  const type = CipherType.Login;
  const passkey = { rpId: "rp.example", rpName: "Site", userName: "casey" };
  const login = {
    username: "pat",
    uris: [{ uri: "not a url" }, { uri: "https://saved.example:8080/private?q=test" }],
    fido2Credentials: [passkey],
  };

  it("uses a name before a host and a login username before the passkey username", () => {
    expect(cipherLabel({ type, name: " Named ", login })).toEqual({
      name: "Named",
      subtitle: "pat",
    });
    expect(cipherLabel({ type, name: " ", login })).toEqual({
      name: "saved.example",
      subtitle: "pat",
    });
    expect(
      cipherLabel({ type, login: { ...login, username: " " }, savedHost: "match.example" }),
    ).toEqual({
      name: "match.example",
      subtitle: "casey",
    });
  });

  it("uses the passkey site in order and never echoes the first line", () => {
    expect(cipherLabel({ type, login: { fido2Credentials: [passkey] } })).toEqual({
      name: "rp.example",
      subtitle: "casey",
    });
    expect(
      cipherLabel({
        type,
        login: { fido2Credentials: [{ ...passkey, rpId: " ", userName: " Site " }] },
      }),
    ).toEqual({ name: "Site", subtitle: "" });
    expect(cipherLabel({ type, name: "pat", login }).subtitle).toBe("");
  });

  it("labels passkey-only logins, mixed logins, and non-logins with their type", () => {
    const blank = { fido2Credentials: [{ userName: null }] };
    expect(cipherLabel({ type, login: blank })).toEqual({ name: "Passkey", subtitle: "" });
    expect(cipherLabel({ type, login: blank, hasPassword: true }).name).toBe("Login");
    expect(cipherLabel({ type, login: { hasFido2: true } }, (key) => key).name).toBe("typePasskey");
    expect(cipherLabel({ type: CipherType.Card, subtitle: "Visa *1234" })).toEqual({
      name: "Card",
      subtitle: "Visa *1234",
    });
    expect(cipherLabel({ type: CipherType.SecureNote }).name).toBe("Note");
  });
});
