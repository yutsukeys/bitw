import { KeyDefinition, VAULT_APPEARANCE } from "@bitwarden/common/platform/state";

export type CopyButtonDisplayMode = "combined" | "quick";

/** How the vault lists show copy actions. Plain so the browser background can read it too. */
export const COPY_BUTTON = new KeyDefinition<CopyButtonDisplayMode>(
  VAULT_APPEARANCE,
  "copyButtons",
  {
    deserializer: (s) => s,
  },
);
