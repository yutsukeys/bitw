import { CipherType } from "@bitwarden/common/vault/enums";

/**
 * The "Passkey" tab of the type tabs: the logins that hold a passkey. It sits among the item types
 * because that is where the user narrows the list, but it is not an item type.
 */
export const PASSKEY_FILTER = "passkey";

/** What a type tab narrows the list to. */
export type TypeFilter = CipherType | typeof PASSKEY_FILTER;

/**
 * Puts the "Passkey" tab right after the "Login" tab (passkeys live on logins), or first when
 * there is no "Login" tab.
 */
export function withPasskeyTab<T extends { type: TypeFilter }>(
  tabs: readonly T[],
  passkeyTab: T,
): T[] {
  const login = tabs.findIndex((tab) => tab.type === CipherType.Login);
  return [...tabs.slice(0, login + 1), passkeyTab, ...tabs.slice(login + 1)];
}
