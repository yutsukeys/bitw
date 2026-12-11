import { KeyDefinition, VAULT_SETTINGS_DISK } from "@bitwarden/common/platform/state";

/** Which collapsible sections of the vault tab are open. Plain so the background can read it. */
export type PopupSectionOpen = {
  favorites: boolean;
  allItems: boolean;
};

export const SECTION_OPEN_KEY = new KeyDefinition<PopupSectionOpen>(
  VAULT_SETTINGS_DISK,
  "sectionOpen",
  {
    deserializer: (obj) => obj,
  },
);

export const INITIAL_OPEN: PopupSectionOpen = {
  favorites: true,
  allItems: true,
};
