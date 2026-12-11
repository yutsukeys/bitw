import { UserKeyDefinition, VAULT_AUTOFILL_SIMPLIFIED_ICON } from "@bitwarden/state";

/** Whether the user has seen and dismissed the simplified autofill info icon. Plain so the background can read it. */
export const VAULT_AUTOFILL_SIMPLIFIED_ICON_KEY = new UserKeyDefinition<{
  hasSeen: boolean;
  hasDismissed: boolean;
}>(VAULT_AUTOFILL_SIMPLIFIED_ICON, "vaultAutofillSimplifiedIcon", {
  deserializer: (value) => value,
  clearOn: [],
});
