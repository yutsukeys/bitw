import { DiscoveredCredential } from "@bitwarden/common/platform/abstractions/fido2/fido2-authenticator.service.abstraction";
import { Fido2InPagePick } from "@bitwarden/common/platform/abstractions/fido2/fido2-client.service.abstraction";
import { NewCredentialConfirmation } from "@bitwarden/common/platform/abstractions/fido2/fido2-user-interface.service.abstraction";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherRepromptType } from "@bitwarden/common/vault/enums/cipher-reprompt-type";
import { CipherIconDetails } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import { InlineMenuFillType } from "../../enums/autofill-overlay.enum";
import AutofillField from "../../models/autofill-field";
import AutofillPageDetails from "../../models/autofill-page-details";
import { PageDetail } from "../../services/abstractions/autofill.service";

export type TabId = NonNullable<chrome.tabs.Tab["id"]>;

export type FrameId = NonNullable<chrome.runtime.MessageSender["frameId"]>;

type PageDetailsByFrame = Map<FrameId, PageDetail>;

export type PageDetailsForTab = Record<TabId, PageDetailsByFrame>;

export type SubFrameOffsetData = {
  top: number;
  left: number;
  url?: string;
  frameId?: number;
  parentFrameIds?: number[];
  isCrossOriginSubframe?: boolean;
  isMainFrame?: boolean;
  hasParentFrame?: boolean;
} | null;

type SubFrameOffsetsByFrame = Map<FrameId, SubFrameOffsetData>;

export type SubFrameOffsetsForTab = Record<TabId, SubFrameOffsetsByFrame>;

export type UpdateOverlayCiphersParams = {
  updateAllCipherTypes: boolean;
  refocusField: boolean;
};

export type FocusedFieldData = {
  focusedFieldStyles: Partial<CSSStyleDeclaration>;
  focusedFieldRects: Partial<DOMRect>;
  inlineMenuFillType?: InlineMenuFillType;
  tabId?: number;
  frameId?: number;
  accountCreationFieldType?: string;
  showPasskeys?: boolean;
  /** The field is a sign-in field of a page that has a "sign in with a passkey" control. */
  canStartPasskeySignIn?: boolean;
  focusedFieldForm?: string;
  focusedFieldOpid?: string;
  /** A multi-line textarea: the inline menu button stays on its first line. */
  focusedFieldIsTextArea?: boolean;
};

export type InlineMenuElementPosition = {
  top: number;
  left: number;
  width: number;
  height: number;
};

/** The focused field's top and bottom edges, in the top frame's viewport pixels. */
export type InlineMenuListFieldBounds = {
  top: number;
  bottom: number;
};

export type FieldRect = {
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
  x: number;
  y: number;
};

export type InlineMenuPosition = {
  button?: InlineMenuElementPosition | null;
  list?: InlineMenuElementPosition | null;
};

export const PasswordGenerateRequestSource = Object.freeze({
  Clipboard: "clipboard",
  InlineMenu: "inline-menu",
  InlineMenuInit: "inline-menu/init",
} as const);
export type PasswordGenerateRequestSource =
  (typeof PasswordGenerateRequestSource)[keyof typeof PasswordGenerateRequestSource];

export type NewLoginCipherData = {
  uri?: string;
  hostname: string;
  username: string;
  password: string;
};

export type NewCardCipherData = {
  cardholderName: string;
  number: string;
  expirationMonth: string;
  expirationYear: string;
  expirationDate?: string;
  cvv: string;
};

export type NewIdentityCipherData = {
  title: string;
  firstName: string;
  middleName: string;
  lastName: string;
  fullName: string;
  address1: string;
  address2: string;
  address3: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  company: string;
  phone: string;
  email: string;
  username: string;
};

export type OverlayAddNewItemMessage = {
  addNewCipherType?: CipherType;
  login?: NewLoginCipherData;
  card?: NewCardCipherData;
  identity?: NewIdentityCipherData;
};

export type CurrentAddNewItemData = OverlayAddNewItemMessage & {
  sender: chrome.runtime.MessageSender;
};

export type CloseInlineMenuMessage = {
  forceCloseInlineMenu?: boolean;
  overlayElement?: string;
};

export type ToggleInlineMenuHiddenMessage = {
  isInlineMenuHidden?: boolean;
  setTransparentInlineMenu?: boolean;
};

export type UpdateInlineMenuVisibilityMessage = {
  overlayElement?: string;
  isVisible?: boolean;
  forceUpdate?: boolean;
};

export type OverlayBackgroundExtensionMessage = {
  command: string;
  portKey?: string;
  tab?: chrome.tabs.Tab;
  sender?: string;
  details?: AutofillPageDetails;
  isFieldCurrentlyFocused?: boolean;
  isFieldCurrentlyFilling?: boolean;
  subFrameData?: SubFrameOffsetData;
  focusedFieldData?: FocusedFieldData;
  focusedFieldValue?: string;
  allFieldsRect?: AutofillField[];
  isOpeningFullInlineMenu?: boolean;
  styles?: Partial<CSSStyleDeclaration>;
  iframeSrc?: string;
  iframeTargetedFields?: { selector: string; fieldType: string; formCategory?: string }[];
} & OverlayAddNewItemMessage &
  CloseInlineMenuMessage &
  ToggleInlineMenuHiddenMessage &
  UpdateInlineMenuVisibilityMessage;

export type OverlayPortCommand =
  | "fillCipher"
  | "addNewVaultItem"
  | "viewCipher"
  | "redirectFocus"
  | "updateHeight"
  | "buttonClicked"
  | "blurred"
  | "updateColorScheme"
  | "unlockVault"
  | "refreshGeneratedPassword"
  | "fillGeneratedPassword"
  | "getInlineMenuGeneratorOptions"
  | "setInlineMenuGeneratorOptions";

/**
 * The password generator settings the dropdown lets the user change in place. They are the same
 * stored settings as the popup's generator; the bounds come from the generator's policy constraints.
 */
export type InlineMenuGeneratorOptions = {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  number: boolean;
  special: boolean;
  lengthMin: number;
  lengthMax: number;
};

export type OverlayPortMessage = {
  command: OverlayPortCommand;
  direction?: "up" | "down" | "left" | "right";
  inlineMenuCipherId?: string;
  addNewCipherType?: CipherType;
  usePasskey?: boolean;
  height?: number;
  backgroundColorScheme?: "light" | "dark";
  viewsCipherData?: InlineMenuCipherData;
  loginUrl?: string;
  fillGeneratedPassword?: boolean;
  /** Generator options changed in the dropdown (only the fields that changed). */
  generatorOptions?: Partial<InlineMenuGeneratorOptions>;
  /** Inline menu search: the text typed in the search box. Never leaves the extension frames. */
  query?: string;
  /** The master password typed into the inline menu. Never leaves the extension frames. */
  masterPassword?: string;
  /** The second password of a locked card, typed into the inline menu. Never leaves the extension frames. */
  secondPassword?: string;
  confirmCard?: boolean;
  /** The answer to a passkey notice: hand the request to the browser's own passkeys. */
  useDevice?: boolean;
  /** Inline menu search: increases with each query, so a stale response can be dropped. */
  requestId?: number;
  /** Fill confirmation: also save the page origin to the item before filling. */
  saveUri?: boolean;
};

export type InlineMenuCipherData = {
  id: string;
  name: string;
  type: CipherType;
  reprompt: CipherRepromptType;
  favorite: boolean;
  icon: CipherIconDetails;
  accountCreationFieldType?: string;
  login?: {
    totp?: string;
    totpField?: boolean;
    totpCodeTimeInterval?: number;
    username?: string;
    passkey: {
      rpName: string;
      userName: string;
    } | null;
    /**
     * Set when the login is saved for another subdomain of the page's domain (or another port).
     * The list shows it under the "Other example.com sites" heading with its saved host.
     */
    otherSite?: { host?: string };
  };
  card?: string;
  identity?: {
    fullName: string;
    username?: string;
  };
  /**
   * Set on whole-vault search results. A result that does not match the page shows its saved host
   * and needs the in-menu confirmation before it fills.
   */
  searchResult?: { pageMatch: boolean; savedHost?: string };
};

/** Why the inline menu offers only "Open item" for a search result that does not match the page. */
export const InlineMenuFillBlockedReason = Object.freeze({
  /** The item asks for the master password again. The popout handles it. */
  Reprompt: "reprompt",
  /** The focused field sits in a frame from another origin than the tab. */
  CrossOriginFrame: "crossOriginFrame",
} as const);
export type InlineMenuFillBlockedReason =
  (typeof InlineMenuFillBlockedReason)[keyof typeof InlineMenuFillBlockedReason];

/** A fill the user is asked to confirm in the inline menu. Single use. */
export type PendingInlineMenuFillConfirmation = {
  inlineMenuCipherId: string;
  cipherId: string;
  tabId: number;
  tabUrl: string;
  frameId: number;
  frameUrl: string;
  createdAt: number;
  canSaveUri: boolean;
  blockedReason?: InlineMenuFillBlockedReason;
};

export type BuildCipherDataParams = {
  inlineMenuCipherId: string;
  cipher: CipherView;
  iconsServerUrl: string | null;
  showFavicons?: boolean;
  showInlineMenuAccountCreation?: boolean;
  hasPasskey?: boolean;
  identityData?: { fullName: string; username?: string };
};

export type BackgroundMessageParam = {
  message: OverlayBackgroundExtensionMessage;
};

export type BackgroundSenderParam = {
  sender: chrome.runtime.MessageSender & {
    tab: NonNullable<chrome.runtime.MessageSender["tab"]>;
    frameId: FrameId;
  };
};

export type BackgroundOnMessageHandlerParams = BackgroundMessageParam & BackgroundSenderParam;

export type OverlayBackgroundExtensionMessageHandlers = {
  [key: string]: CallableFunction;
  autofillOverlayElementClosed: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  autofillOverlayAddNewVaultItem: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  triggerAutofillOverlayReposition: ({ sender }: BackgroundSenderParam) => void;
  checkIsInlineMenuCiphersPopulated: ({ sender }: BackgroundSenderParam) => void;
  updateFocusedFieldData: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  updateIsFieldCurrentlyFocused: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  checkIsFieldCurrentlyFocused: () => boolean;
  updateIsFieldCurrentlyFilling: ({ message }: BackgroundMessageParam) => void;
  checkIsFieldCurrentlyFilling: () => boolean;
  shouldOfferLoginsOnPageOpen: ({ sender }: BackgroundSenderParam) => Promise<boolean>;
  loginOfferTurnedDown: ({ sender }: BackgroundSenderParam) => void;
  getAutofillInlineMenuVisibility: () => void;
  openAutofillInlineMenu: ({ message, sender }: BackgroundOnMessageHandlerParams) => Promise<void>;
  getInlineMenuCardsVisibility: () => void;
  getFilterInlineMenuSettingValue: () => void;
  updateFocusedFieldValue: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  getInlineMenuIdentitiesVisibility: () => void;
  getInlineMenuSshKeysVisibility: () => void;
  closeAutofillInlineMenu: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  checkAutofillInlineMenuFocused: ({ sender }: BackgroundSenderParam) => void;
  focusAutofillInlineMenuList: () => void;
  getAutofillInlineMenuPosition: () => InlineMenuPosition;
  updateAutofillInlineMenuElementIsVisibleStatus: ({
    message,
    sender,
  }: BackgroundOnMessageHandlerParams) => void;
  checkIsAutofillInlineMenuButtonVisible: () => void;
  checkIsAutofillInlineMenuListVisible: () => void;
  getCurrentTabFrameId: ({ sender }: BackgroundSenderParam) => number | undefined;
  updateSubFrameData: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  triggerSubFrameFocusInRebuild: ({ sender }: BackgroundSenderParam) => void;
  destroyAutofillInlineMenuListeners: ({
    message,
    sender,
  }: BackgroundOnMessageHandlerParams) => void;
  collectPageDetailsResponse: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
  fido2AbortRequest: ({ sender }: BackgroundSenderParam) => void;
  routeTargetedFieldsToFrame: ({ message, sender }: BackgroundOnMessageHandlerParams) => void;
};

export type PortMessageParam = {
  message: OverlayPortMessage;
};

export type PortConnectionParam = {
  port: chrome.runtime.Port & {
    sender: NonNullable<chrome.runtime.Port["sender"]>;
  };
};

export type PortOnMessageHandlerParams = PortMessageParam & PortConnectionParam;

export type InlineMenuButtonPortMessageHandlers = {
  [key: string]: CallableFunction;
  triggerDelayedAutofillInlineMenuClosure: () => void;
  autofillInlineMenuButtonClicked: ({ port }: PortConnectionParam) => void;
  autofillInlineMenuBlurred: () => void;
  redirectAutofillInlineMenuFocusOut: ({ message, port }: PortOnMessageHandlerParams) => void;
  updateAutofillInlineMenuColorScheme: () => void;
};

export type InlineMenuListPortMessageHandlers = {
  [key: string]: CallableFunction;
  checkAutofillInlineMenuButtonFocused: ({ port }: PortConnectionParam) => void;
  autofillInlineMenuBlurred: ({ port }: PortConnectionParam) => void;
  unlockVault: ({ port }: PortConnectionParam) => void;
  unlockVaultWithMasterPassword: ({ message, port }: PortOnMessageHandlerParams) => void;
  confirmInlineMenuMasterPassword: ({ message, port }: PortOnMessageHandlerParams) => void;
  cancelInlineMenuSecondPassword: ({ port }: PortConnectionParam) => void;
  confirmInlineMenuSecondPassword: ({ message, port }: PortOnMessageHandlerParams) => void;
  saveInlineMenuPasskey: ({ message, port }: PortOnMessageHandlerParams) => void;
  cancelInlineMenuPasskeyRegistration: ({ port }: PortConnectionParam) => void;
  answerInlineMenuPasskeyNotice: ({ message, port }: PortOnMessageHandlerParams) => void;
  fillAutofillInlineMenuCipher: ({ message, port }: PortOnMessageHandlerParams) => void;
  addNewVaultItem: ({ message, port }: PortOnMessageHandlerParams) => void;
  viewSelectedCipher: ({ message, port }: PortOnMessageHandlerParams) => void;
  redirectAutofillInlineMenuFocusOut: ({ message, port }: PortOnMessageHandlerParams) => void;
  updateAutofillInlineMenuListHeight: ({ message, port }: PortOnMessageHandlerParams) => void;
  refreshGeneratedPassword: () => Promise<void>;
  fillGeneratedPassword: ({ port }: PortConnectionParam) => Promise<void>;
  getInlineMenuGeneratorOptions: () => Promise<void>;
  setInlineMenuGeneratorOptions: ({ message }: PortOnMessageHandlerParams) => Promise<void>;
  refreshOverlayCiphers: () => Promise<void>;
  showAllInlineMenuItems: ({ port }: PortConnectionParam) => void;
  searchInlineMenuCiphers: ({ message, port }: PortOnMessageHandlerParams) => Promise<void>;
  requestInlineMenuFillConfirmation: ({
    message,
    port,
  }: PortOnMessageHandlerParams) => Promise<void>;
  fillConfirmedInlineMenuCipher: ({ message, port }: PortOnMessageHandlerParams) => Promise<void>;
};

/** What the inline menu does with a master password the user types into it. */
export interface InlineMenuMasterPassword {
  /** Unlocks the active account's vault. Resolves `false` when the password is wrong. */
  unlock(masterPassword: string): Promise<boolean>;
  /** Whether this is the master password of the active, unlocked account. */
  verify(masterPassword: string): Promise<boolean>;
}

export interface OverlayBackground {
  masterPassword?: InlineMenuMasterPassword;
  init(): Promise<void>;
  removePageDetails(tabId: number): void;
  updateOverlayCiphers(updateAllCipherTypes?: boolean): Promise<void>;
  /** See `Fido2InPagePicker.pick`: the user chooses the passkey for a page's request in the inline menu. */
  pickPasskeyInPage(
    tab: chrome.tabs.Tab,
    credentials: DiscoveredCredential[],
    abortController: AbortController,
  ): Promise<Fido2InPagePick | "declined" | undefined>;
  /** See `Fido2InPagePicker.unlock`: the user unlocks in the inline menu for a page's request. */
  unlockInPage(
    tab: chrome.tabs.Tab,
    abortController: AbortController,
  ): Promise<boolean | "declined">;
  /** See `Fido2InPageUserInterface.informExcludedCredential` and `informCredentialNotFound`. */
  showPasskeyNoticeInPage(
    tab: chrome.tabs.Tab,
    notice: { kind: "exists"; cipherIds: string[] } | { kind: "notFound" },
    canUseDevice: boolean,
    abortController: AbortController,
  ): Promise<"useDevice" | "closed" | undefined>;
  /** See `Fido2InPageUserInterface.confirmNewCredential`. */
  confirmNewPasskeyInPage(
    tab: chrome.tabs.Tab,
    params: { credentialName: string; userName: string; rpId: string; userVerification: boolean },
    abortController: AbortController,
  ): Promise<NewCredentialConfirmation | "declined" | undefined>;
}
