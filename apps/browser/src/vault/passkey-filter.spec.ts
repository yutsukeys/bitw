import { CipherType } from "@bitwarden/common/vault/enums";

import { PASSKEY_FILTER, TypeFilter, withPasskeyTab } from "./passkey-filter";

describe("withPasskeyTab", () => {
  const tab = (type: TypeFilter) => ({ type });

  it("puts the passkey tab right after the login tab", () => {
    expect(
      withPasskeyTab([tab(CipherType.Login), tab(CipherType.Card)], tab(PASSKEY_FILTER)),
    ).toEqual([tab(CipherType.Login), tab(PASSKEY_FILTER), tab(CipherType.Card)]);
  });

  it("puts it first when there is no login tab", () => {
    expect(withPasskeyTab([tab(CipherType.Card)], tab(PASSKEY_FILTER))).toEqual([
      tab(PASSKEY_FILTER),
      tab(CipherType.Card),
    ]);
  });
});
