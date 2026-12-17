import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";

import {
  InlineMenuCipherData,
  InlineMenuFillBlockedReason,
  InlineMenuGeneratorOptions,
} from "../../../background/abstractions/overlay.background";
import { InlineMenuFillType } from "../../../enums/autofill-overlay.enum";

export const INLINE_MENU_LIST_MAX_HEIGHT = 222;

type AutofillInlineMenuListMessage = { command: string };

export type UpdateAutofillInlineMenuListCiphersParams = {
  ciphers: InlineMenuCipherData[];
  showInlineMenuAccountCreation?: boolean;
  inlineMenuFilterIsActive?: boolean;
  /** "Other example.com sites": the heading above the ciphers flagged `login.otherSite`. */
  otherSitesHeading?: string;
  /** Whether the list offers whole-vault search for the focused field. */
  searchEnabled?: boolean;
  /** "No saved logins for example.com": the empty state line under the search box. */
  searchEmptyMessage?: string;
};

export type UpdateAutofillInlineMenuListCiphersMessage = AutofillInlineMenuListMessage &
  UpdateAutofillInlineMenuListCiphersParams;

export type UpdateAutofillInlineMenuGeneratedPasswordMessage = AutofillInlineMenuListMessage & {
  generatedPassword: string;
};

export type UpdateAutofillInlineMenuGeneratorOptionsMessage = AutofillInlineMenuListMessage & {
  /** `null` when the user's generator is not the password generator. */
  generatorOptions: InlineMenuGeneratorOptions | null;
};

export type InitAutofillInlineMenuListMessage = AutofillInlineMenuListMessage & {
  authStatus: AuthenticationStatus;
  styleSheetUrl: string;
  theme: string;
  translations: Record<string, string>;
  ciphers?: InlineMenuCipherData[];
  inlineMenuFillType?: InlineMenuFillType;
  showInlineMenuAccountCreation?: boolean;
  inlineMenuFilterIsActive?: boolean;
  otherSitesHeading?: string;
  searchEnabled?: boolean;
  searchEmptyMessage?: string;
  portKey: string;
  token: string;
  generatedPassword?: string;
  showSaveLoginMenu?: boolean;
  showAnimations?: boolean;
  useLitComponents?: boolean;
  /** The page is registering a passkey: the list asks where to save it instead of offering logins. */
  passkeyRegistration?: InlineMenuPasskeyRegistration;
  /** The page's passkey request cannot be met from the vault: the list says why. */
  passkeyNotice?: InlineMenuPasskeyNotice;
};

/** What the list says about a passkey request of the page that the vault cannot meet. */
export type InlineMenuPasskeyNotice = {
  /** The translation key of the message. */
  messageKey: string;
  /** The item the message is about, when there is one. */
  detail?: string;
  /** Whether the user can hand the request to the browser's own passkeys. */
  canUseDevice: boolean;
};

/** What the list shows while the page waits for a new passkey to be saved. */
export type InlineMenuPasskeyRegistration = {
  /** The site's name for the credential. */
  credentialName: string;
  /** The account the passkey is for. */
  userName: string;
  /** Logins already saved for the site that the passkey can be added to. */
  logins: InlineMenuPasskeyRegistrationLogin[];
};

export type InlineMenuPasskeyRegistrationLogin = {
  inlineMenuCipherId: string;
  name: string;
  username: string;
  /** The login already holds a passkey, which the new one would replace. */
  hasPasskey?: boolean;
  /** The login requires the master password before it is changed. */
  masterPasswordRequired?: boolean;
};

export type UpdateAutofillInlineMenuListSearchResultsMessage = AutofillInlineMenuListMessage & {
  requestId: number;
  ciphers: InlineMenuCipherData[];
  /** More items matched than the list shows. */
  hasMore: boolean;
};

/** The top frame's cap on the list's height, in pixels; 0 when the whole list fits. */
export type UpdateAutofillInlineMenuListMaxHeightMessage = AutofillInlineMenuListMessage & {
  maxHeight: number;
};

export type ShowAutofillInlineMenuFillConfirmationMessage = AutofillInlineMenuListMessage & {
  inlineMenuCipherId: string;
  /** "Fill on example.com?" */
  title: string;
  /** "Saved for other.example.com" or "No website saved". */
  savedFor: string;
  canSaveUri: boolean;
  blockedReason?: InlineMenuFillBlockedReason;
};

/** Asks the list for the master password before an item that requires it is used. */
export type ShowInlineMenuMasterPasswordPromptMessage = AutofillInlineMenuListMessage & {
  inlineMenuCipherId: string;
  /** The item was chosen as a passkey, not to fill its password. */
  usePasskey?: boolean;
};

/** Asks the list for the second password before a locked card is filled. */
export type ShowInlineMenuSecondPasswordPromptMessage = AutofillInlineMenuListMessage & {
  stale?: boolean;
  preview?: import("@bitwarden/common/vault/second-password").CardSecrets;
  inlineMenuCipherId: string;
};

export type AutofillInlineMenuListWindowMessageHandlers = {
  [key: string]: CallableFunction;
  showInlineMenuMasterPasswordPrompt: ({
    message,
  }: {
    message: ShowInlineMenuMasterPasswordPromptMessage;
  }) => void;
  inlineMenuMasterPasswordRejected: () => void;
  showInlineMenuSecondPasswordPrompt: ({
    message,
  }: {
    message: ShowInlineMenuSecondPasswordPromptMessage;
  }) => void;
  inlineMenuSecondPasswordRejected: () => void;
  showInlineMenuPasskeyNotice: ({
    message,
  }: {
    message: AutofillInlineMenuListMessage & { passkeyNotice?: InlineMenuPasskeyNotice };
  }) => void;
  showInlineMenuPasskeyRegistration: ({
    message,
  }: {
    message: AutofillInlineMenuListMessage & {
      passkeyRegistration?: InlineMenuPasskeyRegistration;
    };
  }) => void;
  initAutofillInlineMenuList: ({ message }: { message: InitAutofillInlineMenuListMessage }) => void;
  checkAutofillInlineMenuListFocused: () => void;
  updateAutofillInlineMenuListCiphers: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuListCiphersMessage;
  }) => void;
  updateAutofillInlineMenuGeneratedPassword: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuGeneratedPasswordMessage;
  }) => void;
  updateAutofillInlineMenuGeneratorOptions: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuGeneratorOptionsMessage;
  }) => void;
  focusAutofillInlineMenuList: () => void;
  updateAutofillInlineMenuListMaxHeight: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuListMaxHeightMessage;
  }) => void;
  updateAutofillInlineMenuListSearchResults: ({
    message,
  }: {
    message: UpdateAutofillInlineMenuListSearchResultsMessage;
  }) => void;
  showAutofillInlineMenuFillConfirmation: ({
    message,
  }: {
    message: ShowAutofillInlineMenuFillConfirmationMessage;
  }) => void;
};
