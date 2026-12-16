// Types of the vault preview, shared by the background that computes it and the popup that draws it.
// Kept free of imports: the popup reads this before it loads anything else.

/** The strings the preview shows, translated by the background in the user's language. */
export type PreviewStrings = Record<
  | "vault"
  | "add"
  | "manageItems"
  | "lockNow"
  | "search"
  | "type"
  | "all"
  | "generator"
  | "settings"
  | "openSimplifiedAutofillPopover"
  | "autofillSuggestionsTip"
  | "fill"
  | "copy"
  | "moreOptionsLabelNoPlaceholder"
  | "launchWebsite",
  string
>;

/** A row's icon, from `buildCipherIcon`; `image` only when it is a web address. */
export type VaultPreviewIcon = {
  imageEnabled: boolean;
  image: string | null;
  icon: string;
};

/** One row of the preview. Display values only: no secret ever leaves the background here. */
export type VaultPreviewRow = {
  id: string;
  name: string;
  subtitle: string;
  /** The row button's title, as the vault list writes it ("View item - name - username"). */
  title: string;
  /** The title of the row's "Fill" button; only suggestion rows have the button. */
  fillTitle?: string;
  icon: VaultPreviewIcon;
  /** Whether the row shows the "launch website" button. */
  launch: boolean;
  /** Whether the row's copy button has anything to copy; it is greyed out otherwise. */
  copyable: boolean;
  attachments: boolean;
};

export type VaultPreviewSection = {
  title: string;
  /** Rows grouped as the vault list groups them: logins etc. first, then "Cards", "Identities". */
  groups: {
    label?: string;
    rows: VaultPreviewRow[];
    /** How many rows the group has when only the first ones are sent; sizes the scroll area. */
    total?: number;
  }[];
};

export type VaultPreview =
  | { show: false }
  | {
      show: true;
      strings: PreviewStrings;
      types: { type: number | string; label: string }[];
      suggestions: VaultPreviewSection & { count: number; tip: boolean; info: boolean };
      otherSites?: VaultPreviewSection & { count: number };
      allItems: VaultPreviewSection & { count: number };
    };
