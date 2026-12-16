import "@webcomponents/custom-elements";
import "lit/polyfill-support.js";

import { nothing, render, TemplateResult } from "lit";
import { FocusableElement } from "tabbable";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { EVENTS, UPDATE_PASSKEYS_HEADINGS_ON_SCROLL } from "@bitwarden/common/autofill/constants";
import { Theme, ThemeTypes } from "@bitwarden/common/platform/enums";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";

import {
  InlineMenuCipherData,
  InlineMenuFillBlockedReason,
  InlineMenuGeneratorOptions,
} from "../../../../background/abstractions/overlay.background";
import { ActionButton } from "../../../../content/components/buttons/action-button";
import { Lock, Plus } from "../../../../content/components/icons";
import {
  InlineMenuCipherList,
  InlineMenuCipherListNewItem,
  InlineMenuContainer,
  InlineMenuPrompt,
  InlineMenuPasswordGenerator,
} from "../../../../content/components/inline-menu";
import { InlineMenuFillType, InlineMenuFillTypes } from "../../../../enums/autofill-overlay.enum";
import { buildSvgDomElement, specialCharacterToKeyMap, throttle } from "../../../../utils";
import { EventSecurity } from "../../../../utils/event-security";
import { resolveTheme } from "../../../../utils/resolve-theme";
import {
  clearIcon,
  creditCardIcon,
  globeIcon,
  idCardIcon,
  passkeyIcon,
  plusIcon,
  viewCipherIcon,
  keyIcon,
  refreshIcon,
  searchIcon,
  slidersIcon,
  spinnerIcon,
} from "../../../../utils/svg-icons";
import {
  AutofillInlineMenuListWindowMessageHandlers,
  InlineMenuPasskeyNotice,
  InlineMenuPasskeyRegistration,
  InlineMenuPasskeyRegistrationLogin,
  ShowInlineMenuMasterPasswordPromptMessage,
  InitAutofillInlineMenuListMessage,
  ShowAutofillInlineMenuFillConfirmationMessage,
  UpdateAutofillInlineMenuGeneratedPasswordMessage,
  UpdateAutofillInlineMenuListCiphersParams,
  UpdateAutofillInlineMenuListMaxHeightMessage,
  UpdateAutofillInlineMenuListSearchResultsMessage,
} from "../../abstractions/autofill-inline-menu-list";
import { AutofillInlineMenuPageElement } from "../shared/autofill-inline-menu-page-element";

/** Wait after the last keystroke before the search runs. */
const SEARCH_DEBOUNCE_MS = 120;
/** The fill confirmation panel ignores clicks this long after it renders. */
const FILL_CONFIRMATION_CLICK_GUARD_MS = 400;
/** Matches the background limit; longer queries are cut. */
const SEARCH_MAX_QUERY_LENGTH = 128;
/** Card and identity lists already hold every item, so search helps only when they are long. */
const SEARCH_MIN_NON_LOGIN_ITEMS = 5;

const GENERATOR_CHARACTER_SETS = ["uppercase", "lowercase", "number", "special"] as const;

export class AutofillInlineMenuList extends AutofillInlineMenuPageElement {
  /** Non-null asserted. Set in initAutofillInlineMenuList before any read. */
  private inlineMenuListContainer!: HTMLDivElement;
  /** Non-null asserted. Set in initAutofillInlineMenuList before any read. */
  private passwordGeneratorContainer!: HTMLDivElement;
  private resizeObserver: ResizeObserver;
  private eventHandlersMemo: { [key: string]: EventListener } = {};
  private ciphers: InlineMenuCipherData[] = [];
  /** Non-null asserted. Set in buildInlineMenuList before any read. */
  private ciphersList!: HTMLUListElement;
  private cipherListScrollIsDebounced = false;
  private cipherListScrollDebounceTimeout: number | ReturnType<typeof setTimeout> = 0;
  private currentCipherIndex = 0;
  /** Non-null asserted. Set in initAutofillInlineMenuList from message. */
  private inlineMenuFillType!: InlineMenuFillType;
  private showInlineMenuAccountCreation = false;
  private showPasskeysLabels = false;
  private inlineMenuFilterIsActive = false;
  /** The background offers whole-vault search for the focused field. */
  private searchEnabled = false;
  /** "No saved logins for example.com". */
  private searchEmptyMessage?: string;
  /** The list shows the search box and its results instead of the page suggestions. */
  private searchMode = false;
  private searchRequestId = 0;
  private searchDebounceTimeout?: ReturnType<typeof setTimeout>;
  /** Enter was pressed before the latest results arrived; fill the first one when they do. */
  private activateFirstSearchResult = false;
  private searchRowElement?: HTMLDivElement;
  private searchInputElement?: HTMLInputElement;
  private searchClearButtonElement?: HTMLButtonElement;
  /** The "Search vault" footer action. */
  private searchButtonElement?: HTMLButtonElement;
  private latestSearchResults?: UpdateAutofillInlineMenuListSearchResultsMessage;
  private searchHasMore = false;
  /** Set while the "Fill on …?" panel is shown. */
  private fillConfirmationElement?: HTMLDivElement;
  /** The list is showing the "Save passkey" question of a passkey registration. */
  private passkeyRegistrationShown = false;
  /** The master password panel that is showing: unlocking the vault, or confirming an item. */
  private masterPasswordPanel?: {
    input: HTMLInputElement;
    error: HTMLDivElement;
    submit: HTMLButtonElement;
  };
  private fillConfirmationShownAt = 0;
  /** "Other example.com sites", shown above the first cipher flagged `login.otherSite`. */
  private otherSitesHeading?: string;
  /** The page's "Other example.com sites" heading from the latest list update, kept in search mode for the empty-query suggestions. */
  private listOtherSitesHeading?: string;
  /** Set in buildOtherSitesHeadingElement, cleared when the list is rebuilt. */
  private otherSitesHeadingElement?: HTMLLIElement;
  /** Conditionally set in buildNewItemButton, cleared on container reset. */
  private newItemButtonElement?: HTMLButtonElement;
  /** Set while the list is filtered; arrow-key navigation moves here at the list edges. */
  private showAllItemsButtonElement?: HTMLButtonElement;
  /** Conditionally set in buildPasskeysHeadingElements, may be undefined when no passkeys. */
  private passkeysHeadingElement?: HTMLLIElement;
  /** Conditionally set in buildPasskeysHeadingElements, may be undefined when no login heading. */
  private loginHeadingElement?: HTMLLIElement;
  /** Conditionally set in buildInlineMenuListActionsItem when showPasskeysLabels and passkey cipher. */
  private lastPasskeysListItem?: HTMLLIElement;
  private passkeysHeadingHeight = 0;
  private lastPasskeysListItemHeight = 0;
  private ciphersListHeight = 0;
  /** The height the top frame can fit the list into when the field lacks room (0: no cap). */
  private listMaxHeight = 0;
  private isPasskeyAuthInProgress = false;
  private authStatus: AuthenticationStatus = AuthenticationStatus.Locked;
  private isInitialized = false;
  private useLitComponents = false;
  private theme: Theme = ThemeTypes.Light;
  private litHost?: HTMLDivElement;
  private litCipherListScrollElement?: HTMLElement;
  private readonly showCiphersPerPage = 6;
  private readonly headingBorderClass = "inline-menu-list-heading--bordered";
  private readonly inlineMenuListWindowMessageHandlers: AutofillInlineMenuListWindowMessageHandlers =
    {
      initAutofillInlineMenuList: ({ message }) => this.initAutofillInlineMenuList(message),
      checkAutofillInlineMenuListFocused: () => this.checkInlineMenuListFocused(),
      updateAutofillInlineMenuListCiphers: ({ message }) => this.updateListItems(message),
      updateAutofillInlineMenuGeneratedPassword: ({ message }) =>
        this.handleUpdateAutofillInlineMenuGeneratedPassword(message),
      updateAutofillInlineMenuGeneratorOptions: ({ message }) =>
        this.renderGeneratorOptions(message.generatorOptions ?? null),
      showSaveLoginInlineMenuList: () => this.handleShowSaveLoginInlineMenuList(),
      focusAutofillInlineMenuList: () => this.focusInlineMenuList(),
      updateAutofillInlineMenuListMaxHeight: ({ message }) =>
        this.handleUpdateListMaxHeight(message),
      updateAutofillInlineMenuListSearchResults: ({ message }) =>
        this.handleUpdateSearchResults(message),
      showAutofillInlineMenuFillConfirmation: ({ message }) =>
        this.handleShowFillConfirmation(message),
      showInlineMenuMasterPasswordPrompt: ({ message }) =>
        this.handleShowMasterPasswordPrompt(message),
      inlineMenuMasterPasswordRejected: () => this.handleMasterPasswordRejected(),
      showInlineMenuPasskeyNotice: ({ message }) => {
        if (this.isInitialized && message.passkeyNotice && !this.passkeyRegistrationShown) {
          this.resetInlineMenuContainer();
          this.buildPasskeyNoticePanel(message.passkeyNotice);
        }
      },
      showInlineMenuPasskeyRegistration: ({ message }) => {
        if (this.isInitialized && message.passkeyRegistration && !this.passkeyRegistrationShown) {
          this.resetInlineMenuContainer();
          this.buildPasskeyRegistrationPanel(message.passkeyRegistration);
        }
      },
    };

  constructor() {
    super();

    this.resizeObserver = new ResizeObserver(this.handleResizeObserver);
    this.setupInlineMenuListGlobalListeners();
  }

  /**
   * Initializes the inline menu list and updates the list items with the passed ciphers.
   * If the auth status is not `Unlocked`, the locked inline menu is built.
   *
   * @param message - The message containing the data to initialize the inline menu list.
   */
  private async initAutofillInlineMenuList(message: InitAutofillInlineMenuListMessage) {
    const {
      translations,
      styleSheetUrl,
      theme,
      authStatus,
      ciphers = [],
      portKey,
      inlineMenuFillType = CipherType.Login,
      showInlineMenuAccountCreation = false,
      showPasskeysLabels = false,
      inlineMenuFilterIsActive = false,
      otherSitesHeading,
      searchEnabled = false,
      searchEmptyMessage,
      generatedPassword,
      showSaveLoginMenu,
      showAnimations = true,
      useLitComponents = false,
      passkeyRegistration,
      passkeyNotice,
    } = message;
    const linkElement = await this.initAutofillInlineMenuPage(
      "list",
      styleSheetUrl,
      translations,
      portKey,
    );

    this.authStatus = authStatus;
    this.inlineMenuFillType = inlineMenuFillType;
    this.showPasskeysLabels = showPasskeysLabels;
    this.useLitComponents = useLitComponents;
    if (useLitComponents) {
      this.theme = resolveTheme(theme);
    }

    const themeClass = `theme_${theme}`;
    globalThis.document.documentElement.classList.add(themeClass);

    this.inlineMenuListContainer = globalThis.document.createElement("div");
    this.inlineMenuListContainer.classList.add("inline-menu-list-container", themeClass);
    if (!showAnimations) {
      this.inlineMenuListContainer.classList.add("no-animations");
    }
    this.resizeObserver.observe(this.inlineMenuListContainer);
    this.inlineMenuListContainer.addEventListener(EVENTS.KEYDOWN, this.handleTypeToSearchKeyDown);

    this.shadowDom.append(linkElement, this.inlineMenuListContainer);
    this.isInitialized = true;

    if (authStatus !== AuthenticationStatus.Unlocked) {
      this.buildLockedInlineMenu();
      return;
    }

    if (passkeyRegistration) {
      this.buildPasskeyRegistrationPanel(passkeyRegistration);
      return;
    }

    if (passkeyNotice) {
      this.buildPasskeyNoticePanel(passkeyNotice);
      return;
    }

    if (showSaveLoginMenu) {
      this.buildSaveLoginInlineMenu();
      return;
    }

    if (generatedPassword) {
      this.buildPasswordGenerator(generatedPassword);
      return;
    }

    this.updateListItems({
      ciphers,
      showInlineMenuAccountCreation,
      inlineMenuFilterIsActive,
      otherSitesHeading,
      searchEnabled,
      searchEmptyMessage,
    });
  }

  /**
   * Builds the locked inline menu, which is displayed when the user is not authenticated.
   * Facilitates the ability to unlock the extension from the inline menu.
   */
  private buildLockedInlineMenu() {
    if (this.useLitComponents) {
      this.renderLit(
        InlineMenuPrompt({
          message: this.getTranslation("unlockYourAccountToViewAutofillSuggestions"),
          actionText: this.getTranslation("unlockAccount"),
          i18n: { actionAria: this.getTranslation("unlockAccountAria") },
          theme: this.theme,
          icon: Lock,
          handleAction: (event) => this.handleUnlockButtonClick(event as MouseEvent),
          dataTestId: "inline-menu-locked-state",
          actionDataTestId: "inline-menu-unlock-button",
        }),
      );
      return;
    }

    // The vault is unlocked here, in the list: the master password goes to the background over
    // the extension's own channel, and the other unlock methods stay one click away.
    const panel = this.buildMasterPasswordPanel({
      id: "locked-inline-menu-description",
      title: this.getTranslation("unlockYourAccountToViewAutofillSuggestions"),
      submitLabelKey: "unlock",
      onSubmit: (masterPassword) =>
        this.postMessageToParent({ command: "unlockVaultWithMasterPassword", masterPassword }),
      secondaryLabelKey: "unlockMethods",
      secondaryId: "unlock-button",
      onSecondary: (event) => this.handleUnlockButtonClick(event),
    });
    panel.classList.add("locked-inline-menu");

    this.inlineMenuListContainer.append(panel);
  }

  /**
   * The vault cannot meet the page's passkey request: says why, and offers the browser's own
   * passkeys where the request can be handed to them.
   *
   * @param notice - The message, the item it is about, and whether the browser can take over
   */
  private buildPasskeyNoticePanel(notice: InlineMenuPasskeyNotice) {
    // Like the registration question, the notice stays until it is answered.
    this.passkeyRegistrationShown = true;

    const panel = globalThis.document.createElement("div");
    panel.classList.add("inline-menu-fill-confirm", "inline-menu-passkey-notice");
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-labelledby", "inline-menu-passkey-notice-title");

    const title = globalThis.document.createElement("div");
    title.id = "inline-menu-passkey-notice-title";
    title.classList.add("inline-menu-fill-confirm-title");
    title.textContent = this.getTranslation(notice.messageKey);
    panel.appendChild(title);

    if (notice.detail) {
      const detail = globalThis.document.createElement("div");
      detail.classList.add("inline-menu-fill-confirm-subtitle");
      detail.textContent = notice.detail;
      detail.setAttribute("title", notice.detail);
      panel.appendChild(detail);
    }

    this.fillConfirmationShownAt = globalThis.performance.now();
    const answer = (useDevice: boolean) =>
      this.postMessageToParent({ command: "answerInlineMenuPasskeyNotice", useDevice });

    const row = globalThis.document.createElement("div");
    row.classList.add("inline-menu-fill-confirm-row");
    const close = this.buildFillConfirmationButton("close", () => answer(false));
    if (notice.canUseDevice) {
      const useDevice = this.buildFillConfirmationButton("useDeviceOrHardwareKey", () =>
        answer(true),
      );
      useDevice.classList.add("inline-menu-fill-confirm-button--primary");
      close.classList.add("inline-menu-fill-confirm-button--text");
      row.append(useDevice, close);
    } else {
      close.classList.add("inline-menu-fill-confirm-button--primary");
      row.appendChild(close);
    }
    const actions = globalThis.document.createElement("div");
    actions.classList.add("inline-menu-fill-confirm-actions");
    actions.appendChild(row);
    panel.appendChild(actions);

    this.inlineMenuListContainer.appendChild(panel);
  }

  /**
   * The page is registering a passkey: asks where to save it. A new login is the main choice;
   * logins already saved for the site follow, and Cancel ends the page's request.
   *
   * @param registration - What the passkey is for and the logins it can be added to
   */
  private buildPasskeyRegistrationPanel(registration: InlineMenuPasskeyRegistration) {
    this.passkeyRegistrationShown = true;
    const panel = globalThis.document.createElement("div");
    panel.classList.add("inline-menu-fill-confirm", "inline-menu-passkey-registration");
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-labelledby", "inline-menu-passkey-registration-title");

    const title = globalThis.document.createElement("div");
    title.id = "inline-menu-passkey-registration-title";
    title.classList.add("inline-menu-fill-confirm-title");
    title.textContent = this.getTranslation("savePasskey");

    const subtitle = globalThis.document.createElement("div");
    subtitle.classList.add("inline-menu-fill-confirm-subtitle");
    subtitle.textContent = [registration.credentialName, registration.userName]
      .filter(Boolean)
      .join(" · ");
    subtitle.setAttribute("title", subtitle.textContent);
    panel.append(title, subtitle);

    this.fillConfirmationShownAt = globalThis.performance.now();
    const save = (inlineMenuCipherId?: string) =>
      this.postMessageToParent({ command: "saveInlineMenuPasskey", inlineMenuCipherId });

    const actions = globalThis.document.createElement("div");
    actions.classList.add("inline-menu-fill-confirm-actions");

    const asNewLogin = this.buildFillConfirmationButton("savePasskeyNewLogin", () => save());
    asNewLogin.classList.add("inline-menu-fill-confirm-button--primary");
    actions.appendChild(asNewLogin);

    if (registration.logins.length) {
      const heading = globalThis.document.createElement("div");
      heading.classList.add("inline-menu-fill-confirm-note");
      heading.textContent = this.getTranslation("savePasskeyToSavedLogin");
      actions.appendChild(heading);
    }

    for (const login of registration.logins) {
      const toLogin = this.buildFillConfirmationButton("savePasskey", () =>
        this.choosePasskeyRegistrationLogin(registration, login),
      );
      toLogin.classList.add("inline-menu-fill-confirm-button--secondary");
      toLogin.textContent = [login.name, login.username].filter(Boolean).join(" · ");
      toLogin.setAttribute("title", toLogin.textContent);
      actions.appendChild(toLogin);
    }

    const cancel = this.buildFillConfirmationButton("cancel", () =>
      this.postMessageToParent({ command: "cancelInlineMenuPasskeyRegistration" }),
    );
    cancel.classList.add("inline-menu-fill-confirm-button--text");
    actions.appendChild(cancel);

    panel.appendChild(actions);
    this.inlineMenuListContainer.appendChild(panel);
  }

  /**
   * The user chose a saved login for the new passkey. A login that already holds a passkey is
   * confirmed first, and one that requires the master password asks for it, both in the list;
   * Back returns to the choice.
   *
   * @param registration - The registration the choice belongs to
   * @param login - The chosen login
   * @param overwriteConfirmed - The user has agreed to replace the login's passkey
   */
  private choosePasskeyRegistrationLogin(
    registration: InlineMenuPasskeyRegistration,
    login: InlineMenuPasskeyRegistrationLogin,
    overwriteConfirmed = false,
  ) {
    const back = () => {
      this.resetInlineMenuContainer();
      this.buildPasskeyRegistrationPanel(registration);
    };
    const label = [login.name, login.username].filter(Boolean).join(" · ");
    const { inlineMenuCipherId } = login;

    if (login.hasPasskey && !overwriteConfirmed) {
      this.resetInlineMenuContainer();
      const panel = globalThis.document.createElement("div");
      panel.classList.add("inline-menu-fill-confirm", "inline-menu-passkey-registration");
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-labelledby", "inline-menu-passkey-overwrite-title");

      const title = globalThis.document.createElement("div");
      title.id = "inline-menu-passkey-overwrite-title";
      title.classList.add("inline-menu-fill-confirm-title");
      title.textContent = this.getTranslation("overwritePasskey");
      const subtitle = globalThis.document.createElement("div");
      subtitle.classList.add("inline-menu-fill-confirm-subtitle");
      subtitle.textContent = label;
      const note = globalThis.document.createElement("div");
      note.classList.add("inline-menu-fill-confirm-note");
      note.textContent = this.getTranslation("overwritePasskeyAlert");

      this.fillConfirmationShownAt = globalThis.performance.now();
      const overwrite = this.buildFillConfirmationButton("confirm", () =>
        this.choosePasskeyRegistrationLogin(registration, login, true),
      );
      overwrite.classList.add("inline-menu-fill-confirm-button--primary");
      const backButton = this.buildFillConfirmationButton("back", back);
      backButton.classList.add("inline-menu-fill-confirm-button--text");
      const row = globalThis.document.createElement("div");
      row.classList.add("inline-menu-fill-confirm-row");
      row.append(overwrite, backButton);
      const actions = globalThis.document.createElement("div");
      actions.classList.add("inline-menu-fill-confirm-actions");
      actions.appendChild(row);

      panel.append(title, subtitle, note, actions);
      this.inlineMenuListContainer.appendChild(panel);
      return;
    }

    if (login.masterPasswordRequired) {
      this.resetInlineMenuContainer();
      const panel = this.buildMasterPasswordPanel({
        id: "inline-menu-master-password-title",
        title: label,
        subtitle: this.getTranslation("passwordConfirmation"),
        submitLabelKey: "savePasskey",
        onSubmit: (masterPassword) =>
          this.postMessageToParent({
            command: "saveInlineMenuPasskey",
            inlineMenuCipherId,
            masterPassword,
          }),
        secondaryLabelKey: "back",
        onSecondary: back,
      });
      this.inlineMenuListContainer.appendChild(panel);
      this.masterPasswordPanel?.input.focus();
      return;
    }

    this.postMessageToParent({ command: "saveInlineMenuPasskey", inlineMenuCipherId });
  }

  /**
   * Builds a panel that asks for the master password, with one other way out beside the submit
   * button. The typed password is handed to `onSubmit` and cleared from the field.
   *
   * @param options - The panel's texts and what its two buttons do
   */
  private buildMasterPasswordPanel(options: {
    id?: string;
    title: string;
    subtitle?: string;
    submitLabelKey: string;
    onSubmit: (masterPassword: string) => void;
    secondaryLabelKey: string;
    secondaryId?: string;
    onSecondary: (event: MouseEvent) => void;
  }): HTMLDivElement {
    const panel = globalThis.document.createElement("div");
    panel.classList.add("inline-menu-fill-confirm", "inline-menu-master-password");
    panel.setAttribute("role", "group");

    const title = globalThis.document.createElement("div");
    title.classList.add("inline-menu-fill-confirm-title");
    title.textContent = options.title;
    if (options.id) {
      title.id = options.id;
      panel.setAttribute("aria-labelledby", options.id);
    }
    panel.appendChild(title);

    if (options.subtitle) {
      const subtitle = globalThis.document.createElement("div");
      subtitle.classList.add("inline-menu-fill-confirm-subtitle");
      subtitle.textContent = options.subtitle;
      panel.appendChild(subtitle);
    }

    const input = globalThis.document.createElement("input");
    input.type = "password";
    input.tabIndex = -1;
    input.classList.add("inline-menu-master-password-input");
    input.placeholder = this.getTranslation("masterPass");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", this.getTranslation("masterPass"));

    const error = globalThis.document.createElement("div");
    error.classList.add("inline-menu-master-password-error");
    error.setAttribute("role", "alert");
    error.hidden = true;

    const submit = globalThis.document.createElement("button");
    submit.tabIndex = -1;
    submit.classList.add(
      "inline-menu-fill-confirm-button",
      "inline-menu-fill-confirm-button--primary",
    );
    submit.textContent = this.getTranslation(options.submitLabelKey);

    const send = () => {
      const masterPassword = input.value;
      if (!masterPassword || submit.disabled) {
        return;
      }
      input.value = "";
      error.hidden = true;
      submit.disabled = true;
      options.onSubmit(masterPassword);
    };
    submit.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      if (EventSecurity.isEventTrusted(event)) {
        send();
      }
    });
    input.addEventListener(EVENTS.KEYDOWN, (event: KeyboardEvent) => {
      if (!EventSecurity.isEventTrusted(event) || event.isComposing) {
        return;
      }
      if (event.code === "Enter" || event.code === "NumpadEnter") {
        event.preventDefault();
        event.stopPropagation();
        send();
      }
    });
    // Typing belongs to the field: the list's own key handling (arrows, type-to-search) stays out.
    input.addEventListener(EVENTS.KEYUP, (event: KeyboardEvent) => event.stopPropagation());

    const secondary = globalThis.document.createElement("button");
    secondary.tabIndex = -1;
    secondary.classList.add(
      "inline-menu-fill-confirm-button",
      "inline-menu-fill-confirm-button--text",
    );
    if (options.secondaryId) {
      secondary.id = options.secondaryId;
    }
    secondary.textContent = this.getTranslation(options.secondaryLabelKey);
    secondary.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      if (EventSecurity.isEventTrusted(event)) {
        options.onSecondary(event);
      }
    });

    const row = globalThis.document.createElement("div");
    row.classList.add("inline-menu-fill-confirm-row");
    row.append(submit, secondary);
    const actions = globalThis.document.createElement("div");
    actions.classList.add("inline-menu-fill-confirm-actions");
    actions.appendChild(row);

    panel.append(input, error, actions);
    this.masterPasswordPanel = { input, error, submit };
    return panel;
  }

  /**
   * The background asks for the master password before it uses an item that requires it: shows
   * the panel for that item in place of the list.
   *
   * @param message - Which item, and whether it was chosen as a passkey
   */
  private handleShowMasterPasswordPrompt(message: ShowInlineMenuMasterPasswordPromptMessage) {
    const { inlineMenuCipherId, usePasskey } = message;
    const cipher = this.ciphers.find(({ id }) => id === inlineMenuCipherId);
    if (!inlineMenuCipherId || !cipher) {
      return;
    }

    this.resetInlineMenuContainer();
    const panel = this.buildMasterPasswordPanel({
      id: "inline-menu-master-password-title",
      title: cipher.name,
      subtitle: this.getTranslation("passwordConfirmation"),
      submitLabelKey: usePasskey ? "confirm" : "fill",
      onSubmit: (masterPassword) =>
        this.postMessageToParent({
          command: "confirmInlineMenuMasterPassword",
          inlineMenuCipherId,
          usePasskey,
          masterPassword,
        }),
      secondaryLabelKey: "back",
      onSecondary: () => this.postMessageToParent({ command: "refreshOverlayCiphers" }),
    });
    this.inlineMenuListContainer.appendChild(panel);
    this.masterPasswordPanel?.input.focus();
  }

  /** The background did not accept the master password: says so and lets the user try again. */
  private handleMasterPasswordRejected() {
    const panel = this.masterPasswordPanel;
    if (!panel?.input.isConnected) {
      return;
    }
    panel.error.textContent = this.getTranslation("invalidMasterPassword");
    panel.error.hidden = false;
    panel.submit.disabled = false;
    panel.input.focus();
  }

  /**
   * Builds the inline menu list as a prompt that asks the user if they'd like to save the login data.
   */
  private buildSaveLoginInlineMenu() {
    this.showInlineMenuAccountCreation = true;

    if (this.useLitComponents) {
      this.renderLit(
        InlineMenuPrompt({
          actionText: this.getTranslation("saveToBitwarden"),
          i18n: {
            actionAria: `${this.getTranslation("saveToBitwarden")}, ${this.getTranslation("opensInANewWindow")}`,
          },
          theme: this.theme,
          handleAction: (event) => this.handleNewLoginVaultItemAction(event as MouseEvent),
          handleKeyUp: this.handleSaveLoginInlineMenuKeyUp,
          dataTestId: "inline-menu-save-login",
          actionDataTestId: "inline-menu-save-login-button",
        }),
      );
      return;
    }

    const saveLoginButton = globalThis.document.createElement("button");
    saveLoginButton.classList.add(
      "save-login",
      "inline-menu-list-button",
      "inline-menu-list-action",
    );

    saveLoginButton.tabIndex = -1;
    saveLoginButton.setAttribute(
      "aria-label",
      `${this.getTranslation("saveToBitwarden")}, ${this.getTranslation("opensInANewWindow")}`,
    );
    saveLoginButton.textContent = this.getTranslation("saveToBitwarden");

    saveLoginButton.addEventListener(EVENTS.CLICK, this.handleNewLoginVaultItemAction);
    saveLoginButton.addEventListener(EVENTS.KEYUP, this.handleSaveLoginInlineMenuKeyUp);

    const inlineMenuListButtonContainer = this.buildButtonContainer(saveLoginButton);

    this.inlineMenuListContainer.append(inlineMenuListButtonContainer);
  }

  private renderLit(template: TemplateResult) {
    if (!this.litHost) {
      this.litHost = globalThis.document.createElement("div");
    }
    if (!this.inlineMenuListContainer.contains(this.litHost)) {
      this.inlineMenuListContainer.appendChild(this.litHost);
    }
    render(template, this.litHost);
    this.syncEmotionStylesIntoShadowDom();
  }

  private syncEmotionStylesIntoShadowDom() {
    this.shadowDom
      .querySelectorAll("style[data-lit-inline-menu-emotion]")
      .forEach((styleEl) => styleEl.remove());

    globalThis.document.head.querySelectorAll("style[data-emotion]").forEach((styleEl) => {
      const source = styleEl as HTMLStyleElement;
      const clone = source.cloneNode(true) as HTMLStyleElement;
      if (!clone.textContent) {
        clone.textContent = Array.from(source.sheet?.cssRules ?? [])
          .map((rule) => rule.cssText)
          .join("");
      }
      clone.setAttribute("data-lit-inline-menu-emotion", "true");
      this.shadowDom.append(clone);
    });
  }

  private handleSaveLoginInlineMenuKeyUp = (event: KeyboardEvent) => {
    const listenedForKeys = new Set(["ArrowDown"]);
    if (
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      !EventSecurity.isEventTrusted(event) ||
      !listenedForKeys.has(event.code) ||
      !(event.target instanceof Element)
    ) {
      return;
    }

    event.preventDefault();

    if (event.code === "ArrowDown") {
      (event.target as FocusableElement).focus();
      return;
    }
  };

  /**
   * Handles the show save login inline menu list message that is triggered from the background script.
   */
  private handleShowSaveLoginInlineMenuList() {
    if (this.authStatus === AuthenticationStatus.Unlocked) {
      this.resetInlineMenuContainer();
      this.buildSaveLoginInlineMenu();
    }
  }

  /**
   * Handles the click event for the unlock button.
   * Sends a message to the parent window to unlock the vault.
   */
  private handleUnlockButtonClick = (event: MouseEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    this.postMessageToParent({ command: "unlockVault" });
  };

  /**
   * Builds the password generator within the inline menu.
   *
   * @param generatedPassword - The generated password to display.
   */
  private buildPasswordGenerator(generatedPassword: string) {
    if (this.useLitComponents) {
      this.renderLitPasswordGenerator(generatedPassword);
      return;
    }

    this.passwordGeneratorContainer = globalThis.document.createElement("div");
    this.passwordGeneratorContainer.classList.add("password-generator-container");

    const passwordGeneratorActions = globalThis.document.createElement("div");
    passwordGeneratorActions.classList.add("password-generator-actions");

    const fillGeneratedPasswordButton = globalThis.document.createElement("button");
    fillGeneratedPasswordButton.tabIndex = -1;
    fillGeneratedPasswordButton.classList.add(
      "fill-generated-password-button",
      "inline-menu-list-action",
    );
    fillGeneratedPasswordButton.setAttribute(
      "aria-label",
      this.getTranslation("fillGeneratedPassword"),
    );

    const passwordGeneratorHeading = globalThis.document.createElement("div");
    passwordGeneratorHeading.classList.add("password-generator-heading");
    passwordGeneratorHeading.textContent = this.getTranslation("fillGeneratedPassword");

    const passwordGeneratorContent = globalThis.document.createElement("div");
    passwordGeneratorContent.id = "password-generator-content";
    passwordGeneratorContent.classList.add("password-generator-content");
    // The password leads (it is what the user is about to use); the action name follows, muted.
    passwordGeneratorContent.append(
      this.buildColorizedPasswordElement(generatedPassword),
      passwordGeneratorHeading,
    );

    fillGeneratedPasswordButton.append(buildSvgDomElement(keyIcon), passwordGeneratorContent);
    fillGeneratedPasswordButton.addEventListener(
      EVENTS.CLICK,
      this.handleFillGeneratedPasswordClick,
    );
    fillGeneratedPasswordButton.addEventListener(
      EVENTS.KEYUP,
      this.handleFillGeneratedPasswordKeyUp,
    );

    const refreshGeneratedPasswordButton = globalThis.document.createElement("button");
    refreshGeneratedPasswordButton.tabIndex = -1;
    refreshGeneratedPasswordButton.classList.add(
      "refresh-generated-password-button",
      "inline-menu-list-action",
    );
    refreshGeneratedPasswordButton.setAttribute(
      "aria-label",
      this.getTranslation("regeneratePassword"),
    );
    refreshGeneratedPasswordButton.appendChild(buildSvgDomElement(refreshIcon));
    refreshGeneratedPasswordButton.addEventListener(
      EVENTS.CLICK,
      this.handleRefreshGeneratedPasswordClick,
    );
    refreshGeneratedPasswordButton.addEventListener(
      EVENTS.KEYUP,
      this.handleRefreshGeneratedPasswordKeyUp,
    );

    const generatorOptionsButton = globalThis.document.createElement("button");
    generatorOptionsButton.tabIndex = -1;
    generatorOptionsButton.id = "generator-options-button";
    generatorOptionsButton.classList.add("generator-options-button", "inline-menu-list-action");
    generatorOptionsButton.setAttribute("aria-label", this.getTranslation("options"));
    generatorOptionsButton.setAttribute("title", this.getTranslation("options"));
    generatorOptionsButton.setAttribute("aria-expanded", "false");
    generatorOptionsButton.setAttribute("aria-controls", "generator-options");
    generatorOptionsButton.appendChild(buildSvgDomElement(slidersIcon));
    generatorOptionsButton.addEventListener(EVENTS.CLICK, this.handleGeneratorOptionsClick);
    generatorOptionsButton.addEventListener(EVENTS.KEYUP, this.handleGeneratorOptionsKeyUp);

    passwordGeneratorActions.append(
      fillGeneratedPasswordButton,
      generatorOptionsButton,
      refreshGeneratedPasswordButton,
    );

    this.passwordGeneratorContainer.appendChild(passwordGeneratorActions);
    this.inlineMenuListContainer.appendChild(this.passwordGeneratorContainer);
  }

  private renderLitPasswordGenerator(generatedPassword: string) {
    const characterDescriptors: Record<string, string> = {};
    for (const key of Object.values(specialCharacterToKeyMap)) {
      characterDescriptors[key] = this.getTranslation(key);
    }

    this.renderLit(
      InlineMenuPasswordGenerator({
        password: generatedPassword,
        headingText: this.getTranslation("fillGeneratedPassword"),
        theme: this.theme,
        i18n: {
          generatedPassword: this.getTranslation("generatedPassword"),
          lowercaseAriaLabel: this.getTranslation("lowercaseAriaLabel"),
          uppercaseAriaLabel: this.getTranslation("uppercaseAriaLabel"),
          regeneratePassword: this.getTranslation("regeneratePassword"),
          characterDescriptors,
        },
        handleFillPassword: () => this.postMessageToParent({ command: "fillGeneratedPassword" }),
        handleRefreshPassword: () =>
          this.postMessageToParent({ command: "refreshGeneratedPassword" }),
      }),
    );
  }

  /**
   * Builds the colorized password content element.
   *
   * @param password - The password to display.
   */
  private buildColorizedPasswordElement(password: string) {
    let ariaDescription = `${this.getTranslation("generatedPassword")}: `;
    const passwordContainer = globalThis.document.createElement("div");
    passwordContainer.classList.add("colorized-password");
    const appendPasswordCharacter = (character: string, type: string) => {
      const characterElement = globalThis.document.createElement("div");
      characterElement.classList.add(`password-${type}`);
      characterElement.textContent = character;

      passwordContainer.appendChild(characterElement);
    };

    const passwordArray = Array.from(password);
    for (let i = 0; i < passwordArray.length; i++) {
      const character = passwordArray[i];

      if (character.match(/\W/)) {
        appendPasswordCharacter(character, "special");
        ariaDescription += `${this.getTranslation(specialCharacterToKeyMap[character])} `;
        continue;
      }

      if (character.match(/\d/)) {
        appendPasswordCharacter(character, "number");
        ariaDescription += `${character} `;
        continue;
      }

      appendPasswordCharacter(character, "letter");
      ariaDescription +=
        character === character.toLowerCase()
          ? `${this.getTranslation("lowercaseAriaLabel")} ${character} `
          : `${this.getTranslation("uppercaseAriaLabel")} ${character} `;
    }

    passwordContainer.setAttribute("aria-label", ariaDescription);
    return passwordContainer;
  }

  /**
   * Handles the click event for the fill generated password button. Triggers
   * a message to the background script to fill the generated password.
   */
  private handleFillGeneratedPasswordClick = (event?: MouseEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (event && !EventSecurity.isEventTrusted(event)) {
      return;
    }

    this.postMessageToParent({ command: "fillGeneratedPassword" });
  };

  /**
   * Handles the keyup event for the fill generated password button.
   *
   * @param event - The keyup event.
   */
  private handleFillGeneratedPasswordKeyUp = (event: KeyboardEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (
      !EventSecurity.isEventTrusted(event) ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }

    if (event.code === "Space") {
      this.handleFillGeneratedPasswordClick();
      return;
    }

    if (
      event.code === "ArrowRight" &&
      event.target instanceof HTMLElement &&
      event.target.nextElementSibling
    ) {
      (event.target.nextElementSibling as HTMLElement).focus();
      event.target.parentElement?.classList.add("remove-outline");
      return;
    }
  };

  /**
   * Shows or hides the generator options under the generated password. The options are the stored
   * settings of the popup's generator; they are asked for each time the panel opens.
   */
  private handleGeneratorOptionsClick = (event: MouseEvent) => {
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }
    const button = this.passwordGeneratorContainer?.querySelector("#generator-options-button");
    const open = this.passwordGeneratorContainer?.querySelector("#generator-options");
    if (open) {
      open.remove();
      button?.setAttribute("aria-expanded", "false");
      return;
    }
    button?.setAttribute("aria-expanded", "true");
    this.postMessageToParent({ command: "getInlineMenuGeneratorOptions" });
  };

  /** Left and right move between the generator row's buttons; Space and Enter open the options. */
  private handleGeneratorOptionsKeyUp = (event: KeyboardEvent) => {
    if (!EventSecurity.isEventTrusted(event) || event.shiftKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.code === "Space" || event.code === "Enter") {
      target?.click();
      return;
    }
    const sibling =
      event.code === "ArrowRight"
        ? target?.nextElementSibling
        : event.code === "ArrowLeft"
          ? target?.previousElementSibling
          : null;
    if (sibling instanceof HTMLElement) {
      sibling.focus();
      target?.parentElement?.classList.add("remove-outline");
    }
  };

  /**
   * Builds or updates the generator options panel: a length slider and one switch per kind of
   * character. `null` means the user's generator is not the password generator (a passphrase,
   * say): the options button goes away.
   */
  private renderGeneratorOptions(options: InlineMenuGeneratorOptions | null) {
    const container = this.passwordGeneratorContainer;
    if (!container?.isConnected) {
      return;
    }
    const button = container.querySelector<HTMLButtonElement>("#generator-options-button");
    if (options == null) {
      container.querySelector("#generator-options")?.remove();
      button?.remove();
      return;
    }
    if (button?.getAttribute("aria-expanded") !== "true") {
      return;
    }

    let panel = container.querySelector<HTMLDivElement>("#generator-options");
    if (!panel) {
      panel = this.buildGeneratorOptionsPanel();
      container.appendChild(panel);
    }

    const slider = panel.querySelector<HTMLInputElement>("#generator-length")!;
    slider.min = String(options.lengthMin);
    slider.max = String(options.lengthMax);
    if (globalThis.document.activeElement !== slider) {
      slider.value = String(options.length);
    }
    panel.querySelector(".generator-length-value")!.textContent = slider.value;

    for (const key of GENERATOR_CHARACTER_SETS) {
      const toggle = panel.querySelector<HTMLButtonElement>(`[data-generator-set="${key}"]`)!;
      toggle.setAttribute("aria-pressed", String(options[key]));
    }
  }

  private buildGeneratorOptionsPanel(): HTMLDivElement {
    const panel = globalThis.document.createElement("div");
    panel.id = "generator-options";
    panel.classList.add("generator-options");

    const lengthRow = globalThis.document.createElement("div");
    lengthRow.classList.add("generator-length");
    const label = globalThis.document.createElement("label");
    label.htmlFor = "generator-length";
    label.textContent = this.getTranslation("length");
    const slider = globalThis.document.createElement("input");
    slider.type = "range";
    slider.id = "generator-length";
    slider.step = "1";
    const value = globalThis.document.createElement("span");
    value.classList.add("generator-length-value");
    value.setAttribute("aria-hidden", "true");
    slider.addEventListener(EVENTS.INPUT, () => (value.textContent = slider.value));
    // Generate once the slider is let go, not on every step of the drag.
    slider.addEventListener("change", (event) => {
      if (!EventSecurity.isEventTrusted(event)) {
        return;
      }
      this.postMessageToParent({
        command: "setInlineMenuGeneratorOptions",
        generatorOptions: { length: Number(slider.value) },
      });
    });
    lengthRow.append(label, slider, value);

    const sets = globalThis.document.createElement("div");
    sets.classList.add("generator-sets");
    sets.setAttribute("role", "group");
    const labels: Record<(typeof GENERATOR_CHARACTER_SETS)[number], [string, string]> = {
      uppercase: [
        this.getTranslation("uppercaseLabel"),
        this.getTranslation("uppercaseDescription"),
      ],
      lowercase: [
        this.getTranslation("lowercaseLabel"),
        this.getTranslation("lowercaseDescription"),
      ],
      number: [this.getTranslation("numbersLabel"), this.getTranslation("numbersDescription")],
      special: ["!@#$%^&*", this.getTranslation("specialCharactersDescription")],
    };
    for (const key of GENERATOR_CHARACTER_SETS) {
      const toggle = globalThis.document.createElement("button");
      toggle.type = "button";
      toggle.classList.add("generator-set");
      toggle.dataset.generatorSet = key;
      toggle.textContent = labels[key][0];
      toggle.setAttribute("title", labels[key][1]);
      toggle.setAttribute("aria-label", labels[key][1]);
      toggle.addEventListener(EVENTS.CLICK, (event) => {
        if (!EventSecurity.isEventTrusted(event)) {
          return;
        }
        const on = toggle.getAttribute("aria-pressed") === "true";
        // A password needs at least one kind of character: the last one on stays on.
        const othersOn = [...sets.querySelectorAll('[aria-pressed="true"]')].length - (on ? 1 : 0);
        if (on && othersOn === 0) {
          return;
        }
        toggle.setAttribute("aria-pressed", String(!on));
        this.postMessageToParent({
          command: "setInlineMenuGeneratorOptions",
          generatorOptions: { [key]: !on },
        });
      });
      sets.appendChild(toggle);
    }

    panel.append(lengthRow, sets);
    return panel;
  }

  /**
   * Handles the click event of the password regenerator button.
   *
   * @param event - The click event.
   */
  private handleRefreshGeneratedPasswordClick = (event?: MouseEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (event && !EventSecurity.isEventTrusted(event)) {
      return;
    }

    if (event) {
      (event.target as HTMLElement)
        .closest(".password-generator-actions")
        ?.classList.add("remove-outline");
    }

    this.postMessageToParent({ command: "refreshGeneratedPassword" });
  };

  /**
   * Handles the keyup event for the password regenerator button.
   *
   * @param event - The keyup event.
   */
  private handleRefreshGeneratedPasswordKeyUp = (event: KeyboardEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (
      !EventSecurity.isEventTrusted(event) ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }

    if (event.code === "Space") {
      this.handleRefreshGeneratedPasswordClick();
      return;
    }

    if (
      event.code === "ArrowLeft" &&
      event.target instanceof HTMLElement &&
      event.target.previousElementSibling
    ) {
      (event.target.previousElementSibling as HTMLElement).focus();
      event.target.parentElement?.classList.remove("remove-outline");
      return;
    }
  };

  /**
   * Updates the generated password content element with the passed generated password.
   *
   * @param message - The message containing the generated password.
   */
  private handleUpdateAutofillInlineMenuGeneratedPassword(
    message: UpdateAutofillInlineMenuGeneratedPasswordMessage,
  ) {
    if (this.authStatus !== AuthenticationStatus.Unlocked || !message.generatedPassword) {
      return;
    }

    if (this.useLitComponents) {
      if (!this.inlineMenuListContainer.querySelector("[data-fill-generated-password]")) {
        this.resetInlineMenuContainer();
      }
      this.renderLitPasswordGenerator(message.generatedPassword);
      return;
    }

    const passwordGeneratorContentElement = this.inlineMenuListContainer.querySelector(
      "#password-generator-content",
    );
    const colorizedPasswordElement =
      passwordGeneratorContentElement?.querySelector(".colorized-password");
    if (!colorizedPasswordElement) {
      this.resetInlineMenuContainer();
      this.buildPasswordGenerator(message.generatedPassword);
      return;
    }

    colorizedPasswordElement.replaceWith(
      this.buildColorizedPasswordElement(message.generatedPassword),
    );
  }

  /**
   * Filters the ciphers to include only TOTP-related ones if the field is a TOTP field.
   * If the field is a TOTP field but no TOTP is present, it returns an empty array.
   *
   * @param ciphers - The list of ciphers to filter.
   * @returns The filtered list of ciphers or an empty list if no valid TOTP ciphers are present.
   */
  private getFilteredCiphersForTotpField(ciphers: InlineMenuCipherData[]): InlineMenuCipherData[] {
    if (!ciphers?.length) {
      return [];
    }

    const isTotpField =
      this.inlineMenuFillType === CipherType.Login &&
      ciphers.some((cipher) => cipher.login?.totpField);

    if (isTotpField) {
      return ciphers.filter((cipher) => cipher.login?.totp);
    }

    return ciphers;
  }

  /**
   * Updates the list items with the passed ciphers.
   * If no ciphers are passed, the no results inline menu is built.
   *
   * @param ciphers - The ciphers to display in the inline menu list.
   * @param showInlineMenuAccountCreation - Whether identity ciphers are shown on login fields.
   */
  private updateListItems({
    ciphers = [],
    showInlineMenuAccountCreation = false,
    inlineMenuFilterIsActive = false,
    otherSitesHeading,
    searchEnabled = false,
    searchEmptyMessage,
  }: UpdateAutofillInlineMenuListCiphersParams) {
    // While the page waits for the user to say where its new passkey goes, the list is that
    // question: a refresh of the logins must not replace it.
    if (this.passkeyRegistrationShown) {
      return;
    }

    if (this.isPasskeyAuthInProgress) {
      return;
    }

    this.searchEnabled = searchEnabled && !this.useLitComponents;
    this.searchEmptyMessage = searchEmptyMessage;
    this.listOtherSitesHeading = otherSitesHeading;
    // Background pushes (TOTP refresh, sync, the field-value filter) keep the search view.
    if (this.searchMode) {
      return;
    }
    this.searchRowElement = undefined;
    this.searchInputElement = undefined;
    this.searchClearButtonElement = undefined;

    this.ciphers = this.getFilteredCiphersForTotpField(ciphers);
    this.currentCipherIndex = 0;
    this.otherSitesHeading = otherSitesHeading;
    this.otherSitesHeadingElement = undefined;
    this.showInlineMenuAccountCreation = showInlineMenuAccountCreation;
    this.inlineMenuFilterIsActive = inlineMenuFilterIsActive;
    this.resetInlineMenuContainer();

    if (!this.ciphers?.length) {
      this.buildNoResultsInlineMenuList();
      return;
    }

    if (this.useLitComponents) {
      this.loadLitPageOfCiphers();
      this.renderLitCipherList();
      return;
    }

    this.ciphersList = globalThis.document.createElement("ul");
    this.ciphersList.classList.add("inline-menu-list-actions");
    this.ciphersList.setAttribute("role", "list");
    this.setupCipherListScrollListeners();

    this.loadPageOfCiphers();

    this.inlineMenuListContainer.appendChild(this.ciphersList);
    this.toggleScrollClass();
    if (this.isSearchAvailable()) {
      this.appendSearchFooter();
      return;
    }

    if (inlineMenuFilterIsActive) {
      this.appendShowAllItemsButton();
    }

    if (!this.showInlineMenuAccountCreation) {
      return;
    }

    const addNewLoginButtonContainer = this.buildNewItemButton();
    this.inlineMenuListContainer.appendChild(addNewLoginButtonContainer);
    this.inlineMenuListContainer.classList.add("inline-menu-list-container--with-new-item-button");
    this.newItemButtonElement!.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);
  }

  private renderLitCipherList() {
    this.renderLit(
      InlineMenuCipherList({
        ciphers: this.ciphers.slice(0, this.currentCipherIndex),
        theme: this.theme,
        showPasskeysLabels: this.showPasskeysLabels,
        viewButtonText: this.getTranslation("view"),
        opensInANewWindowText: this.getTranslation("opensInANewWindow"),
        fillCredentialsForText: this.getTranslation("fillCredentialsFor"),
        logInWithPasskeyAriaLabel: this.getTranslation("logInWithPasskeyAriaLabel"),
        usernameText: this.getTranslation("username"),
        cardNumberEndsWithText: this.getTranslation("cardNumberEndsWith"),
        fillVerificationCodeText: this.getTranslation("fillVerificationCode"),
        totpCodeAria: this.getTranslation("totpCodeAria"),
        passkeysText: this.getTranslation("passkeys"),
        passwordsText: this.getTranslation("passwords"),
        handleFillCipher: (cipher) =>
          this.triggerFillCipherClickEvent(cipher, !!cipher.login?.passkey),
        handleViewCipher: (cipher) =>
          this.postMessageToParent({
            command: "viewSelectedCipher",
            inlineMenuCipherId: cipher.id,
          }),
        onTotpPeriodElapsed: () => this.postMessageToParent({ command: "refreshOverlayCiphers" }),
        onListEdgeReached:
          this.showInlineMenuAccountCreation || this.inlineMenuFilterIsActive
            ? () => this.getListEdgeActionElement()?.focus()
            : undefined,
        newItem: this.getLitCipherListActionProps(),
      }),
    );
    this.setupLitCipherListScrollListeners();
    this.newItemButtonElement = this.showInlineMenuAccountCreation
      ? (this.litHost?.querySelector<HTMLButtonElement>(
          "[data-testid='inline-menu-new-item-button']",
        ) ?? undefined)
      : undefined;
    this.showAllItemsButtonElement = this.inlineMenuFilterIsActive
      ? (this.litHost?.querySelector<HTMLButtonElement>(
          "[data-testid='inline-menu-show-all-items-button']",
        ) ?? undefined)
      : undefined;
  }

  private loadLitPageOfCiphers() {
    this.currentCipherIndex = Math.min(
      this.currentCipherIndex + this.showCiphersPerPage,
      this.ciphers.length,
    );
  }

  private setupLitCipherListScrollListeners() {
    const scrollEl = this.litHost?.querySelector<HTMLElement>("[data-cipher-list-scroll]");
    if (this.litCipherListScrollElement) {
      this.litCipherListScrollElement.removeEventListener(
        EVENTS.SCROLL,
        this.updateLitCiphersListOnScroll,
      );
      this.litCipherListScrollElement = undefined;
    }

    if (!scrollEl || this.allCiphersLoaded()) {
      return;
    }

    this.litCipherListScrollElement = scrollEl;
    this.ciphersListHeight = 0;
    scrollEl.addEventListener(EVENTS.SCROLL, this.updateLitCiphersListOnScroll, { passive: true });
  }

  private updateLitCiphersListOnScroll = (event: Event) => {
    event.stopPropagation();

    if (this.cipherListScrollIsDebounced) {
      return;
    }

    this.cipherListScrollIsDebounced = true;
    if (this.cipherListScrollDebounceTimeout) {
      clearTimeout(this.cipherListScrollDebounceTimeout);
    }
    this.cipherListScrollDebounceTimeout = globalThis.setTimeout(
      this.handleDebouncedLitScrollEvent,
      300,
    );
  };

  private handleDebouncedLitScrollEvent = () => {
    this.cipherListScrollIsDebounced = false;

    if (this.allCiphersLoaded() || !this.litCipherListScrollElement) {
      return;
    }

    if (!this.hasScrolledPastLoadThreshold(this.litCipherListScrollElement)) {
      return;
    }

    const previousIndex = this.currentCipherIndex;
    this.loadLitPageOfCiphers();
    if (this.currentCipherIndex === previousIndex) {
      return;
    }

    this.renderLitCipherList();
  };

  /**
   * Clears and resets the inline menu list container.
   * Disconnect Lit first so ref cleanups run before the host
   */
  private resetInlineMenuContainer() {
    if (this.inlineMenuListContainer) {
      if (this.litCipherListScrollElement) {
        this.litCipherListScrollElement.removeEventListener(
          EVENTS.SCROLL,
          this.updateLitCiphersListOnScroll,
        );
        this.litCipherListScrollElement = undefined;
      }
      if (this.litHost) {
        render(nothing, this.litHost);
      }
      this.inlineMenuListContainer.innerHTML = "";
      this.inlineMenuListContainer.classList.remove(
        "inline-menu-list-container--with-new-item-button",
      );
      this.newItemButtonElement = undefined;
      this.showAllItemsButtonElement = undefined;
      this.searchButtonElement = undefined;
      this.fillConfirmationElement = undefined;
      this.masterPasswordPanel = undefined;
    }
  }

  /**
   * Gets the action below the cipher list that keyboard navigation moves to at the list edges.
   */
  private getListEdgeActionElement() {
    return this.searchButtonElement ?? this.newItemButtonElement ?? this.showAllItemsButtonElement;
  }

  /**
   * Inline menu view that is presented when no ciphers are found for a given page.
   * Facilitates the ability to add a new vault item from the inline menu.
   */
  private buildNoResultsInlineMenuList() {
    if (this.useLitComponents) {
      this.renderLit(
        InlineMenuPrompt({
          message: this.getTranslation("noItemsToShow"),
          theme: this.theme,
          dataTestId: "inline-menu-empty-state",
          ...this.buildNewItemActionProps(false),
          secondaryAction: this.inlineMenuFilterIsActive
            ? this.buildShowAllItemsActionProps()
            : undefined,
        }),
      );
      this.newItemButtonElement =
        this.litHost?.querySelector<HTMLButtonElement>(
          "[data-testid='inline-menu-new-item-button']",
        ) ?? undefined;
      this.showAllItemsButtonElement = this.inlineMenuFilterIsActive
        ? (this.litHost?.querySelector<HTMLButtonElement>(
            "[data-testid='inline-menu-show-all-items-button']",
          ) ?? undefined)
        : undefined;
      return;
    }

    if (this.isSearchAvailable() && this.isSearchForLogins()) {
      this.buildSearchEmptyState();
      return;
    }

    const noItemsMessage = globalThis.document.createElement("div");
    noItemsMessage.classList.add("no-items", "inline-menu-list-message");
    noItemsMessage.textContent = this.getTranslation("noItemsToShow");

    const newItemButton = this.buildNewItemButton();

    this.inlineMenuListContainer.append(noItemsMessage, newItemButton);
    if (this.inlineMenuFilterIsActive) {
      this.newItemButtonElement!.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);
      this.appendShowAllItemsButton();
    }
  }

  /**
   * Builds a "New Item" button and returns the container of that button.
   */
  private buildNewItemButton(showLogin = false) {
    return this.buildButtonContainer(this.createNewItemButtonElement(showLogin));
  }

  /**
   * Creates the "New Item" button and keeps it as the new item button element.
   */
  private createNewItemButtonElement(showLogin = false) {
    this.newItemButtonElement = globalThis.document.createElement("button");
    this.newItemButtonElement.tabIndex = -1;
    this.newItemButtonElement.id = "new-item-button";
    this.newItemButtonElement.classList.add(
      "add-new-item-button",
      "inline-menu-list-button",
      "inline-menu-list-action",
    );
    this.newItemButtonElement.textContent = this.getNewItemButtonText(showLogin);
    this.newItemButtonElement.setAttribute("aria-label", this.getNewItemAriaLabel(showLogin));
    this.newItemButtonElement.prepend(buildSvgDomElement(plusIcon));
    this.newItemButtonElement.addEventListener(EVENTS.CLICK, this.handleNewLoginVaultItemAction);

    return this.newItemButtonElement;
  }

  /**
   * Gets the new item text for the button based on the cipher type the focused field is filled by.
   */
  private getNewItemButtonText(showLogin: boolean) {
    if (this.isFilledByLoginCipher() || this.showInlineMenuAccountCreation || showLogin) {
      return this.getTranslation("newLogin");
    }

    if (this.isFilledByCardCipher()) {
      return this.getTranslation("newCard");
    }

    if (this.isFilledByIdentityCipher()) {
      return this.getTranslation("newIdentity");
    }

    return this.getTranslation("newItem");
  }

  /**
   * Gets the aria label for the new item button based on the cipher type the focused field is filled by.
   */
  private getNewItemAriaLabel(showLogin: boolean) {
    if (this.isFilledByLoginCipher() || this.showInlineMenuAccountCreation || showLogin) {
      return this.getTranslation("addNewLoginItemAria");
    }

    if (this.isFilledByCardCipher()) {
      return this.getTranslation("addNewCardItemAria");
    }

    if (this.isFilledByIdentityCipher()) {
      return this.getTranslation("addNewIdentityItemAria");
    }

    return this.getTranslation("addNewVaultItem");
  }

  /**
   * Gets the action rendered below the Lit cipher list: "New login" when suggesting account
   * creation, or "Show all items" when the list is filtered (the two never apply together).
   */
  private getLitCipherListActionProps(): InlineMenuCipherListNewItem | undefined {
    if (this.showInlineMenuAccountCreation) {
      return this.buildNewItemActionProps(true);
    }

    return this.inlineMenuFilterIsActive ? this.buildShowAllItemsActionProps() : undefined;
  }

  /**
   * Builds the props for the Lit "Show all items" action, which share the New Item action's treatment.
   */
  private buildShowAllItemsActionProps(): InlineMenuCipherListNewItem {
    const actionText = this.getTranslation("inlineMenuShowAllItems");

    return {
      actionText,
      i18n: { actionAria: actionText },
      handleAction: this.handleShowAllItemsAction,
      handleKeyUp: this.handleNewItemButtonKeyUpEvent,
      actionDataTestId: "inline-menu-show-all-items-button",
    };
  }

  /**
   * Appends a "Show all items" button below the list, which displays the unfiltered ciphers.
   */
  private appendShowAllItemsButton() {
    this.inlineMenuListContainer.appendChild(
      this.buildButtonContainer(this.createShowAllItemsButton()),
    );
  }

  /**
   * Creates the "Show all items" button and keeps it as the show all items button element.
   */
  private createShowAllItemsButton() {
    const showAllItemsButton = globalThis.document.createElement("button");
    showAllItemsButton.tabIndex = -1;
    showAllItemsButton.id = "show-all-items-button";
    showAllItemsButton.classList.add(
      "add-new-item-button",
      "inline-menu-list-button",
      "inline-menu-list-action",
    );
    showAllItemsButton.textContent = this.getTranslation("inlineMenuShowAllItems");
    showAllItemsButton.addEventListener(EVENTS.CLICK, this.handleShowAllItemsAction);
    showAllItemsButton.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);
    this.showAllItemsButtonElement = showAllItemsButton;

    return showAllItemsButton;
  }

  /**
   * Handles the click event for the "Show all items" button.
   * Sends a message to the parent window to display the unfiltered ciphers.
   */
  private handleShowAllItemsAction = (event: Event) => {
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    this.postMessageToParent({ command: "showAllInlineMenuItems" });
  };

  /**
   * Builds the shared props for the Lit New Item action, used by both the
   * empty state prompt and the action rendered below the cipher list.
   */
  private buildNewItemActionProps(showLogin: boolean): InlineMenuCipherListNewItem {
    return {
      actionText: this.getNewItemButtonText(showLogin),
      i18n: { actionAria: this.getNewItemAriaLabel(showLogin) },
      icon: Plus,
      handleAction: (event) => this.handleNewLoginVaultItemAction(event as MouseEvent),
      handleKeyUp: this.handleNewItemButtonKeyUpEvent,
      actionDataTestId: "inline-menu-new-item-button",
    };
  }

  /**
   * Builds a container for a given element.
   *
   * @param element - The element to build the container for.
   */
  private buildButtonContainer(element: Element) {
    const inlineMenuListButtonContainer = globalThis.document.createElement("div");
    inlineMenuListButtonContainer.classList.add("inline-menu-list-button-container");
    inlineMenuListButtonContainer.appendChild(element);

    return inlineMenuListButtonContainer;
  }

  /**
   * Handles the click event for the new item button.
   * Sends a message to the parent window to add a new vault item.
   */
  private handleNewLoginVaultItemAction = (event: MouseEvent) => {
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    let addNewCipherType = this.inlineMenuFillType;

    if (this.showInlineMenuAccountCreation) {
      addNewCipherType = CipherType.Login;
    }

    this.postMessageToParent({
      command: "addNewVaultItem",
      addNewCipherType,
    });
  };

  /**
   * Loads a page of ciphers into the inline menu list container.
   */
  private loadPageOfCiphers() {
    const lastIndex = Math.min(
      this.currentCipherIndex + this.showCiphersPerPage,
      this.ciphers.length,
    );
    for (let cipherIndex = this.currentCipherIndex; cipherIndex < lastIndex; cipherIndex++) {
      this.ciphersList.appendChild(this.buildInlineMenuListActionsItem(this.ciphers[cipherIndex]));
      this.currentCipherIndex++;
    }

    if (!this.showPasskeysLabels && this.allCiphersLoaded()) {
      this.ciphersList.removeEventListener(EVENTS.SCROLL, this.updateCiphersListOnScroll);
    }

    if (this.searchMode && this.searchHasMore && this.allCiphersLoaded()) {
      this.appendSearchHint();
    }
  }

  /**
   * Validates whether the list of ciphers has been fully loaded.
   */
  private allCiphersLoaded() {
    return this.currentCipherIndex >= this.ciphers.length;
  }

  /**
   * Sets up the scroll listeners for the ciphers list. These are used to trigger an update of
   * the list of ciphers when the user scrolls to the bottom of the list. Also sets up the
   * scroll listeners that reposition the passkeys and login headings when the user scrolls.
   */
  private setupCipherListScrollListeners() {
    const options: AddEventListenerOptions = { passive: true };
    this.ciphersList.addEventListener(EVENTS.SCROLL, this.updateCiphersListOnScroll, options);
    if (this.showPasskeysLabels) {
      this.ciphersList.addEventListener(
        EVENTS.SCROLL,
        this.useEventHandlersMemo(
          throttle(this.handleThrottledOnScrollEvent, 50),
          UPDATE_PASSKEYS_HEADINGS_ON_SCROLL,
        ),
        options,
      );
    }
  }

  /**
   * Handles updating the list of ciphers when the
   * user scrolls to the bottom of the list.
   */
  private updateCiphersListOnScroll = (event: Event) => {
    event.stopPropagation();

    if (this.cipherListScrollIsDebounced) {
      return;
    }

    this.cipherListScrollIsDebounced = true;
    if (this.cipherListScrollDebounceTimeout) {
      clearTimeout(this.cipherListScrollDebounceTimeout);
    }
    this.cipherListScrollDebounceTimeout = globalThis.setTimeout(
      this.handleDebouncedScrollEvent,
      300,
    );
  };

  /**
   * Debounced handler for updating the list of ciphers when the user scrolls to
   * the bottom of the list. Triggers at most once every 300ms.
   */
  private handleDebouncedScrollEvent = () => {
    this.cipherListScrollIsDebounced = false;
    const cipherListScrollTop = this.ciphersList.scrollTop;

    this.updatePasskeysHeadingsOnScroll(cipherListScrollTop);

    if (this.allCiphersLoaded()) {
      return;
    }

    if (this.hasScrolledPastLoadThreshold(this.ciphersList)) {
      this.loadPageOfCiphers();
    }
  };

  /**
   * Determines whether the given scrollable element has been scrolled far enough
   * to warrant loading the next page of ciphers. Caches the element's height on
   * first use so subsequent calls avoid an extra layout read.
   */
  private hasScrolledPastLoadThreshold(scrollElement: HTMLElement): boolean {
    if (!this.ciphersListHeight) {
      this.ciphersListHeight = scrollElement.offsetHeight;
    }

    const scrollableHeight = scrollElement.scrollHeight - this.ciphersListHeight;
    const scrollPercentage = (scrollElement.scrollTop / scrollableHeight) * 100;
    return !Number.isNaN(scrollPercentage) && scrollPercentage >= 80;
  }

  /**
   * Throttled handler for updating the passkeys and login headings when the user scrolls the ciphers list.
   *
   * @param event - The scroll event.
   */
  private handleThrottledOnScrollEvent = (event: Event) => {
    event.stopPropagation();

    this.updatePasskeysHeadingsOnScroll(this.ciphersList.scrollTop);
  };

  /**
   * Updates the passkeys and login headings when the user scrolls the ciphers list.
   *
   * @param cipherListScrollTop - The current scroll top position of the ciphers list.
   */
  private updatePasskeysHeadingsOnScroll = (cipherListScrollTop: number) => {
    if (!this.showPasskeysLabels) {
      return;
    }

    if (this.passkeysHeadingElement) {
      this.togglePasskeysHeadingAnchored(cipherListScrollTop);
      this.togglePasskeysHeadingBorder(cipherListScrollTop);
    }

    if (this.loginHeadingElement) {
      this.toggleLoginHeadingBorder(cipherListScrollTop);
    }
  };

  /**
   * Anchors the passkeys heading to the top of the last passkey item when the user scrolls.
   *
   * @param cipherListScrollTop - The current scroll top position of the ciphers list.
   */
  private togglePasskeysHeadingAnchored(cipherListScrollTop: number) {
    if (!this.passkeysHeadingElement || !this.lastPasskeysListItem) {
      return;
    }
    if (!this.passkeysHeadingHeight) {
      this.passkeysHeadingHeight = this.passkeysHeadingElement.offsetHeight;
    }

    const passkeysHeadingOffset = this.lastPasskeysListItem.offsetTop - this.passkeysHeadingHeight;
    if (cipherListScrollTop >= passkeysHeadingOffset) {
      this.passkeysHeadingElement.style.position = "relative";
      this.passkeysHeadingElement.style.top = `${passkeysHeadingOffset}px`;

      return;
    }

    this.passkeysHeadingElement.setAttribute("style", "");
  }

  /**
   * Toggles a border on the passkeys heading on scroll, adding it when the user has
   * scrolled at all and removing it once the user scrolls back to the top.
   *
   * @param cipherListScrollTop - The current scroll top position of the ciphers list.
   */
  private togglePasskeysHeadingBorder(cipherListScrollTop: number) {
    if (!this.passkeysHeadingElement) {
      return;
    }
    if (cipherListScrollTop < 1) {
      this.passkeysHeadingElement.classList.remove(this.headingBorderClass);
      return;
    }

    this.passkeysHeadingElement.classList.add(this.headingBorderClass);
  }

  /**
   * Toggles a border on  the login heading on scroll, adding it when the user has
   * scrolled past the last passkey item and removing it once the user scrolls back up.
   *
   * @param cipherListScrollTop - The current scroll top position of the ciphers list.
   */
  private toggleLoginHeadingBorder(cipherListScrollTop: number) {
    if (!this.loginHeadingElement || !this.lastPasskeysListItem) {
      return;
    }
    if (!this.lastPasskeysListItemHeight) {
      this.lastPasskeysListItemHeight = this.lastPasskeysListItem.offsetHeight;
    }

    const lastPasskeyOffset = this.lastPasskeysListItem.offsetTop + this.lastPasskeysListItemHeight;
    if (cipherListScrollTop < lastPasskeyOffset) {
      this.loginHeadingElement.classList.remove(this.headingBorderClass);
      return;
    }

    this.loginHeadingElement.classList.add(this.headingBorderClass);
  }

  /**
   * Builds the list item for a given cipher.
   *
   * @param cipher - The cipher to build the list item for.
   */
  private buildInlineMenuListActionsItem(cipher: InlineMenuCipherData) {
    this.buildPasskeysHeadingElements(cipher);
    this.buildOtherSitesHeadingElement(cipher);

    const fillCipherElement = this.buildFillCipherElement(cipher);
    const viewCipherElement = this.buildViewCipherElement(cipher);

    const cipherContainerElement = globalThis.document.createElement("div");
    cipherContainerElement.classList.add("cipher-container");
    cipherContainerElement.append(fillCipherElement, viewCipherElement);

    const inlineMenuListActionsItem = globalThis.document.createElement("li");
    inlineMenuListActionsItem.setAttribute("role", "listitem");
    inlineMenuListActionsItem.classList.add("inline-menu-list-actions-item");
    inlineMenuListActionsItem.appendChild(cipherContainerElement);

    if (this.showPasskeysLabels && cipher.login?.passkey) {
      this.lastPasskeysListItem = inlineMenuListActionsItem;
    }

    return inlineMenuListActionsItem;
  }

  /**
   * Builds the passkeys and login headings for the list of cipher items.
   *
   * @param cipher - The cipher that will follow the heading.
   */
  private buildPasskeysHeadingElements(cipher: InlineMenuCipherData) {
    if (!this.showPasskeysLabels || (this.passkeysHeadingElement && this.loginHeadingElement)) {
      return;
    }

    const passkeyData = cipher.login?.passkey;
    if (!this.passkeysHeadingElement && passkeyData) {
      this.passkeysHeadingElement = globalThis.document.createElement("li");
      this.passkeysHeadingElement.classList.add("inline-menu-list-heading");
      this.passkeysHeadingElement.textContent = this.getTranslation("passkeys");
      this.ciphersList.appendChild(this.passkeysHeadingElement);

      return;
    }

    if (!this.passkeysHeadingElement || this.loginHeadingElement || passkeyData) {
      return;
    }

    this.loginHeadingElement = globalThis.document.createElement("li");
    this.loginHeadingElement.classList.add("inline-menu-list-heading");
    this.loginHeadingElement.textContent = this.getTranslation("passwords");
    this.ciphersList.appendChild(this.loginHeadingElement);
  }

  /**
   * Appends the "Other example.com sites" heading once, before the first cipher saved for another
   * subdomain. The background orders those ciphers last, so the heading separates them from the
   * ciphers saved for this site. It is not focusable; keyboard navigation skips it.
   * In the search suggestions (empty query), items saved elsewhere on the page's domain follow
   * the page matches, so they start the group too.
   *
   * @param cipher - The cipher that will follow the heading.
   */
  private buildOtherSitesHeadingElement(cipher: InlineMenuCipherData) {
    const isOtherSite =
      !!cipher.login?.otherSite || (this.searchMode && cipher.searchResult?.pageMatch === false);
    if (this.otherSitesHeadingElement || !this.otherSitesHeading || !isOtherSite) {
      return;
    }

    this.otherSitesHeadingElement = globalThis.document.createElement("li");
    this.otherSitesHeadingElement.classList.add(
      "inline-menu-list-heading",
      "inline-menu-list-heading--other-sites",
    );
    this.otherSitesHeadingElement.textContent = this.otherSitesHeading;
    this.ciphersList.appendChild(this.otherSitesHeadingElement);
  }

  /**
   * Builds the fill cipher button for a given cipher.
   * Wraps the cipher icon and details.
   *
   * @param cipher - The cipher to build the fill cipher button for.
   */
  private buildFillCipherElement(cipher: InlineMenuCipherData) {
    const cipherIcon = this.buildCipherIconElement(cipher);
    const cipherDetailsElement = this.buildCipherDetailsElement(cipher);

    const fillCipherElement = globalThis.document.createElement("button");
    fillCipherElement.tabIndex = -1;
    fillCipherElement.classList.add("fill-cipher-button", "inline-menu-list-action");
    fillCipherElement.setAttribute(
      "aria-label",
      `${
        cipher.login?.passkey
          ? this.getTranslation("logInWithPasskeyAriaLabel")
          : this.getTranslation("fillCredentialsFor")
      } ${cipher.name}`,
    );

    this.addFillCipherElementAriaDescription(fillCipherElement, cipher);
    fillCipherElement.append(cipherIcon, ...(cipherDetailsElement ? [cipherDetailsElement] : []));
    fillCipherElement.addEventListener(EVENTS.CLICK, this.handleFillCipherClickEvent(cipher));
    fillCipherElement.addEventListener(EVENTS.KEYUP, this.handleFillCipherKeyUpEvent);

    return fillCipherElement;
  }

  /**
   * Adds an aria description to the fill cipher button for a given cipher.
   *
   * @param fillCipherElement - The fill cipher button element.
   * @param cipher - The cipher to add the aria description for.
   */
  private addFillCipherElementAriaDescription(
    fillCipherElement: HTMLButtonElement,
    cipher: InlineMenuCipherData,
  ) {
    if (cipher.login) {
      const passkeyUserName = cipher.login.passkey?.userName || "";
      const username = cipher.login.username || passkeyUserName;
      const descriptions = username
        ? [`${this.getTranslation("username")?.toLowerCase()}: ${username}`]
        : [];
      if (cipher.searchResult && !cipher.searchResult.pageMatch) {
        descriptions.push(
          this.getTranslation("inlineMenuNotSavedForThisSite"),
          cipher.searchResult.savedHost ?? this.getTranslation("inlineMenuNoWebsiteSaved"),
        );
      }
      if (descriptions.length) {
        fillCipherElement.setAttribute("aria-description", descriptions.join(", "));
      }
      return;
    }

    if (cipher.card) {
      const cardParts = cipher.card.split(", *");
      if (cardParts.length === 1) {
        const cardDigits = cardParts[0].startsWith("*") ? cardParts[0].substring(1) : cardParts[0];
        fillCipherElement.setAttribute(
          "aria-description",
          `${this.getTranslation("cardNumberEndsWith")} ${cardDigits}`,
        );
        return;
      }

      const cardBrand = cardParts[0];
      const cardDigits = cardParts[1];
      fillCipherElement.setAttribute(
        "aria-description",
        `${cardBrand}, ${this.getTranslation("cardNumberEndsWith")} ${cardDigits}`,
      );
    }
  }

  /**
   * Handles the click event for the fill cipher button.
   * Sends a message to the parent window to fill the selected cipher.
   *
   * @param cipher - The cipher to fill.
   */
  private handleFillCipherClickEvent = (cipher: InlineMenuCipherData) => {
    const usePasskey = !!cipher.login?.passkey;
    return this.useEventHandlersMemo(
      (event: Event) => {
        /**
         * Reject synthetic events (not originating from the user agent)
         */
        if (!EventSecurity.isEventTrusted(event)) {
          return;
        }

        this.triggerFillCipherClickEvent(cipher, usePasskey);
      },
      `${cipher.id}-fill-cipher-button-click-handler-${usePasskey ? "passkey" : ""}`,
    );
  };

  /**
   * Triggers a fill of the currently selected cipher.
   *
   * @param cipher - The cipher to fill.
   * @param usePasskey - Whether the cipher uses a passkey.
   */
  private triggerFillCipherClickEvent = (cipher: InlineMenuCipherData, usePasskey: boolean) => {
    // A search result saved for another website asks first; the background shows the panel.
    if (cipher.searchResult && !cipher.searchResult.pageMatch) {
      this.postMessageToParent({
        command: "requestInlineMenuFillConfirmation",
        inlineMenuCipherId: cipher.id,
      });
      return;
    }

    if (usePasskey) {
      this.createPasskeyAuthenticatingLoader();
    }

    this.postMessageToParent({
      command: "fillAutofillInlineMenuCipher",
      inlineMenuCipherId: cipher.id,
      usePasskey,
    });
  };

  /**
   * Handles the keyup event for the fill cipher button. Facilitates
   * selecting the next/previous cipher item on ArrowDown/ArrowUp. Also
   * facilitates moving keyboard focus to the view cipher button on ArrowRight.
   *
   * @param event - The keyup event.
   */
  private handleFillCipherKeyUpEvent = (event: KeyboardEvent) => {
    const listenedForKeys = new Set(["ArrowDown", "ArrowUp", "ArrowRight"]);
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (
      !EventSecurity.isEventTrusted(event) ||
      !listenedForKeys.has(event.code) ||
      !(event.target instanceof Element)
    ) {
      return;
    }

    event.preventDefault();

    const currentListItem = event.target.closest(".inline-menu-list-actions-item") as HTMLElement;
    if (event.code === "ArrowDown") {
      this.focusNextListItem(currentListItem);
      return;
    }

    if (event.code === "ArrowUp") {
      this.focusPreviousListItem(currentListItem);
      return;
    }

    this.focusViewCipherButton(currentListItem, event.target as HTMLElement);
  };

  /**
   * Handles the keyup event for the "New Item" and "Show all items" buttons. Allows for keyboard navigation
   * between ciphers elements if the other ciphers exist in the inline menu. When there are no ciphers,
   * moves focus between the two buttons.
   *
   * @param event - The captured keyup event.
   */
  private handleNewItemButtonKeyUpEvent = (event: KeyboardEvent) => {
    const listenedForKeys = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]);
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (
      !EventSecurity.isEventTrusted(event) ||
      !listenedForKeys.has(event.code) ||
      !(event.target instanceof Element)
    ) {
      return;
    }

    // "Search vault" and a second action share one footer row.
    if (event.code === "ArrowLeft" || event.code === "ArrowRight") {
      const sibling =
        event.code === "ArrowLeft"
          ? event.target.previousElementSibling
          : event.target.nextElementSibling;
      if (sibling instanceof HTMLElement) {
        sibling.focus();
      }
      return;
    }

    if (!this.ciphers.length) {
      if (event.code === "ArrowUp" && this.searchInputElement?.isConnected) {
        this.focusSearchInput();
        return;
      }
      this.focusCounterpartNoResultsAction(event.target);
      return;
    }

    if (this.useLitComponents) {
      const fillButtons =
        this.inlineMenuListContainer.querySelectorAll<HTMLElement>("[data-fill-cipher]");
      const target =
        event.code === "ArrowDown" ? fillButtons[0] : fillButtons[fillButtons.length - 1];
      target?.focus();
      return;
    }

    // Headings and the search hint are list items without a button, so look past them.
    const fillButtons = this.ciphersList.querySelectorAll<HTMLButtonElement>(".fill-cipher-button");
    const target =
      event.code === "ArrowDown" ? fillButtons[0] : fillButtons[fillButtons.length - 1];
    target?.focus();
  };

  /**
   * Moves focus between the "New Item" and "Show all items" buttons in the empty list view.
   *
   * @param currentActionElement - The element that received the keyboard event.
   */
  private focusCounterpartNoResultsAction(currentActionElement: Element) {
    const counterpartElement = this.newItemButtonElement?.contains(currentActionElement)
      ? this.showAllItemsButtonElement
      : this.newItemButtonElement;
    counterpartElement?.focus();
  }

  /**
   * Builds the button that facilitates viewing a cipher in the vault.
   *
   * @param cipher - The cipher to view.
   */
  private buildViewCipherElement(cipher: InlineMenuCipherData) {
    const viewCipherElement = globalThis.document.createElement("button");
    viewCipherElement.tabIndex = -1;
    viewCipherElement.classList.add("view-cipher-button");
    viewCipherElement.setAttribute(
      "aria-label",
      `${this.getTranslation("view")} ${cipher.name}, ${this.getTranslation("opensInANewTab")}`,
    );
    viewCipherElement.append(buildSvgDomElement(viewCipherIcon));
    viewCipherElement.addEventListener(EVENTS.CLICK, this.handleViewCipherClickEvent(cipher));
    viewCipherElement.addEventListener(EVENTS.KEYUP, this.handleViewCipherKeyUpEvent);

    return viewCipherElement;
  }

  /**
   * Handles the click event for the view cipher button. Sends a
   * message to the parent window to view the selected cipher.
   *
   * @param cipher - The cipher to view.
   */
  private handleViewCipherClickEvent = (cipher: InlineMenuCipherData) => {
    return this.useEventHandlersMemo((event: Event) => {
      /**
       * Reject synthetic events (not originating from the user agent)
       */
      if (!EventSecurity.isEventTrusted(event)) {
        return;
      }

      this.postMessageToParent({ command: "viewSelectedCipher", inlineMenuCipherId: cipher.id });
    }, `${cipher.id}-view-cipher-button-click-handler`);
  };

  /**
   * Handles the keyup event for the view cipher button. Facilitates
   * selecting the next/previous cipher item on ArrowDown/ArrowUp.
   * Also facilitates moving keyboard focus to the current fill
   * cipher button on ArrowLeft.
   *
   * @param event - The keyup event.
   */
  private handleViewCipherKeyUpEvent = (event: KeyboardEvent) => {
    const listenedForKeys = new Set(["ArrowDown", "ArrowUp", "ArrowLeft"]);
    /**
     * Reject synthetic events (not originating from the user agent)
     */
    if (
      !EventSecurity.isEventTrusted(event) ||
      !listenedForKeys.has(event.code) ||
      !(event.target instanceof Element)
    ) {
      return;
    }

    event.preventDefault();

    const currentListItem = event.target.closest(".inline-menu-list-actions-item") as HTMLElement;
    const cipherContainer = currentListItem.querySelector(".cipher-container") as HTMLElement;
    cipherContainer?.classList.remove("remove-outline");
    if (event.code === "ArrowDown") {
      this.focusNextListItem(currentListItem);
      return;
    }

    if (event.code === "ArrowUp") {
      this.focusPreviousListItem(currentListItem);
      return;
    }

    const previousSibling = event.target.previousElementSibling as HTMLElement;
    previousSibling?.focus();
  };

  /**
   * Builds the icon for a given cipher. Prioritizes the favicon from a given cipher url
   * and the default icon element within the extension. If neither are available, the
   * globe icon is used.
   *
   * @param cipher - The cipher to build the icon for.
   */
  private buildCipherIconElement(cipher: InlineMenuCipherData) {
    const cipherIcon = globalThis.document.createElement("span");
    cipherIcon.classList.add("cipher-icon");
    cipherIcon.setAttribute("aria-hidden", "true");

    if (cipher.login?.totpField && cipher.login?.totp) {
      const totpContainer = document.createElement("div");
      totpContainer.style.position = "relative";

      const svgElement = buildSvgDomElement(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29">
          <circle fill="none" cx="14.5" cy="14.5" r="12.5"
                  stroke-width="3" stroke-dasharray="78.5"
                  stroke-dashoffset="78.5" transform="rotate(-90 14.5 14.5)"></circle>
          <circle fill="none" cx="14.5" cy="14.5" r="14" stroke-width="1"></circle>
      </svg>
    `);

      const [innerCircleElement, outerCircleElement] = svgElement.querySelectorAll("circle");
      innerCircleElement.classList.add("circle-color");
      outerCircleElement.classList.add("circle-color");

      totpContainer.appendChild(svgElement);

      const totpSecondsSpan = document.createElement("span");
      totpSecondsSpan.classList.add("totp-sec-span");
      totpSecondsSpan.setAttribute("bitTypography", "helper");
      totpSecondsSpan.setAttribute("aria-label", this.getTranslation("totpSecondsSpanAria"));
      totpContainer.appendChild(totpSecondsSpan);

      cipherIcon.appendChild(totpContainer);

      const intervalSeconds = cipher.login.totpCodeTimeInterval ?? 30;

      const updateCountdown = () => {
        const epoch = Math.round(Date.now() / 1000);
        const mod = epoch % intervalSeconds;
        const totpSeconds = intervalSeconds - mod;

        totpSecondsSpan.textContent = `${totpSeconds}`;

        /**
         * Design specifies a seven-second time span as the period where expiry is approaching.
         */
        const totpExpiryApproaching = totpSeconds <= 7;

        totpSecondsSpan.classList.toggle("totp-sec-span-danger", totpExpiryApproaching);
        innerCircleElement.classList.toggle("circle-danger-color", totpExpiryApproaching);
        outerCircleElement.classList.toggle("circle-danger-color", totpExpiryApproaching);

        innerCircleElement.style.strokeDashoffset = `${((intervalSeconds - totpSeconds) / intervalSeconds) * (2 * Math.PI * 12.5)}`;

        if (mod === 0) {
          this.postMessageToParent({ command: "refreshOverlayCiphers" });
        }
      };

      updateCountdown();
      setInterval(updateCountdown, 1000);

      return cipherIcon;
    }

    if (cipher.icon?.image) {
      try {
        const url = new URL(cipher.icon.image);
        cipherIcon.style.backgroundImage = `url(${url.href})`;

        const dummyImageElement = globalThis.document.createElement("img");
        dummyImageElement.src = url.href;
        dummyImageElement.addEventListener("error", () => {
          cipherIcon.style.backgroundImage = "";
          cipherIcon.classList.add("cipher-icon");
          cipherIcon.append(buildSvgDomElement(globeIcon));
        });
        dummyImageElement.remove();

        return cipherIcon;
      } catch {
        // Silently default to the globe icon element if the image URL is invalid
      }
    }

    // A login without a website (common among search results) gets the same globe as one whose
    // favicon is missing; the icon font is not loaded in this frame.
    if (!cipher.icon?.icon || cipher.icon.icon.includes("bwi-globe")) {
      cipherIcon.append(buildSvgDomElement(globeIcon));
      return cipherIcon;
    }

    if (cipher.icon.icon.includes("bwi-credit-card")) {
      cipherIcon.append(buildSvgDomElement(creditCardIcon));
      return cipherIcon;
    }

    if (cipher.icon.icon.includes("bwi-id-card")) {
      cipherIcon.append(buildSvgDomElement(idCardIcon));
      return cipherIcon;
    }

    if (cipher.icon.icon.includes("bwi-key")) {
      cipherIcon.append(buildSvgDomElement(keyIcon));
      return cipherIcon;
    }

    const iconClasses = cipher.icon.icon.split(" ");
    cipherIcon.classList.add("cipher-icon", "bwi", ...iconClasses);
    return cipherIcon;
  }

  /**
   * Builds the details for a given cipher. Includes the cipher name and subtitle.
   *
   * @param cipher - The cipher to build the details for.
   */
  private buildCipherDetailsElement(cipher: InlineMenuCipherData) {
    const cipherDetailsElement = globalThis.document.createElement("span");
    cipherDetailsElement.classList.add("cipher-details");

    // A login with a username leads with the username: on a login form it is what tells the
    // accounts for one site apart. The item name (and the saved host, when shown) follows.
    const leadingUsername = cipher.login?.username;
    if (
      cipher.type === CipherType.Login &&
      leadingUsername &&
      !cipher.login?.passkey &&
      !(cipher.login?.totpField && cipher.login?.totp)
    ) {
      const usernameElement = globalThis.document.createElement("span");
      usernameElement.classList.add("cipher-name");
      usernameElement.textContent = leadingUsername;
      usernameElement.setAttribute("title", leadingUsername);
      cipherDetailsElement.appendChild(usernameElement);

      const itemHost = this.getSubTitleHost(cipher);
      const itemName = cipher.name || "";
      const secondLine = itemHost
        ? itemName
          ? this.buildSplitSubtitleElement(itemName, itemHost)
          : this.buildCipherSubtitleElement(itemHost)
        : this.buildCipherSubtitleElement(itemName);
      if (secondLine) {
        cipherDetailsElement.appendChild(secondLine);
      }
      return cipherDetailsElement;
    }

    const cipherNameElement = this.buildCipherNameElement(cipher);
    if (cipherNameElement) {
      cipherDetailsElement.appendChild(cipherNameElement);
    }

    if (cipher.login?.passkey) {
      return this.buildPasskeysCipherDetailsElement(cipher, cipherDetailsElement);
    }

    if (cipher.login?.totpField && cipher.login?.totp) {
      return this.buildTotpElement(cipher.login?.totp, cipher.login?.username, cipher.reprompt);
    }
    const host = this.getSubTitleHost(cipher);
    const username = cipher.login?.username;
    const cipherSubtitleElement =
      host && username
        ? this.buildSplitSubtitleElement(username, host)
        : this.buildCipherSubtitleElement(this.getSubTitleText(cipher));
    if (cipherSubtitleElement) {
      cipherDetailsElement.appendChild(cipherSubtitleElement);
    }

    return cipherDetailsElement;
  }

  /**
   * Checks if there is more than one TOTP element being displayed.
   *
   * @returns {boolean} - Returns true if more than one TOTP element is displayed, otherwise false.
   */
  private multipleTotpElements(): boolean {
    return (
      this.ciphers.filter((cipher) => cipher.login?.totpField && cipher.login?.totp).length > 1
    );
  }

  /**
   * Builds a TOTP element for a given TOTP code.
   *
   * @param totp - The TOTP code to display.
   */

  private buildTotpElement(
    totpCode: string,
    username: string | undefined,
    reprompt: CipherRepromptType,
  ): HTMLDivElement | null {
    if (!totpCode) {
      return null;
    }

    const formattedTotpCode = `${totpCode.substring(0, 3)} ${totpCode.substring(3)}`;

    const containerElement = globalThis.document.createElement("div");
    containerElement.classList.add("cipher-details");
    const totpHeading = document.createElement("span");
    totpHeading.classList.add("cipher-name");
    totpHeading.textContent = this.getTranslation("fillVerificationCode");
    totpHeading.setAttribute("aria-label", this.getTranslation("fillVerificationCodeAria"));

    containerElement.appendChild(totpHeading);

    if (this.multipleTotpElements() && username) {
      const usernameSubtitle = this.buildCipherSubtitleElement(username);
      if (usernameSubtitle) {
        containerElement.appendChild(usernameSubtitle);
      }
    }

    const totpCodeSpan = document.createElement("span");
    totpCodeSpan.classList.toggle("cipher-subtitle");
    totpCodeSpan.classList.toggle("masked-totp", !!reprompt);
    totpCodeSpan.textContent = reprompt ? "●●●●●●" : formattedTotpCode;
    totpCodeSpan.setAttribute("aria-label", this.getTranslation("totpCodeAria"));
    totpCodeSpan.setAttribute("data-testid", "totp-code");
    containerElement.appendChild(totpCodeSpan);

    return containerElement;
  }

  /**
   * Builds the name element for a given cipher.
   *
   * @param cipher - The cipher to build the name element for.
   */
  private buildCipherNameElement(cipher: InlineMenuCipherData): HTMLSpanElement | null {
    if (!cipher.name) {
      return null;
    }

    const cipherNameElement = globalThis.document.createElement("span");
    cipherNameElement.classList.add("cipher-name");
    cipherNameElement.textContent = cipher.name;
    cipherNameElement.setAttribute("title", cipher.name);

    return cipherNameElement;
  }

  /**
   * Builds the subtitle element for a given cipher.
   *
   * @param subTitleText - The subtitle text to display.
   */
  private buildCipherSubtitleElement(subTitleText: string): HTMLSpanElement | null {
    if (!subTitleText) {
      return null;
    }

    const cipherSubtitleElement = globalThis.document.createElement("span");
    cipherSubtitleElement.classList.add("cipher-subtitle");
    cipherSubtitleElement.textContent = subTitleText;
    cipherSubtitleElement.setAttribute("title", subTitleText);

    return cipherSubtitleElement;
  }

  /**
   * Builds the passkeys details for a given cipher. Includes the passkey name and username.
   *
   * @param cipher - The cipher to build the passkey details for.
   * @param cipherDetailsElement - The cipher details element to append the passkey details to.
   */
  private buildPasskeysCipherDetailsElement(
    cipher: InlineMenuCipherData,
    cipherDetailsElement: HTMLSpanElement,
  ): HTMLSpanElement {
    const login = cipher.login;
    const passkey = login?.passkey;
    if (!login || !passkey) {
      return cipherDetailsElement;
    }

    let rpNameSubtitle: HTMLSpanElement | undefined;
    if (cipher.name !== passkey.rpName) {
      const element = this.buildCipherSubtitleElement(passkey.rpName);
      if (element) {
        rpNameSubtitle = element;
        rpNameSubtitle.prepend(buildSvgDomElement(passkeyIcon));
        rpNameSubtitle.classList.add("cipher-subtitle--passkey");
        cipherDetailsElement.appendChild(rpNameSubtitle);
      }
    }

    if (login.username) {
      const usernameSubtitle = this.buildCipherSubtitleElement(login.username);
      if (usernameSubtitle) {
        if (!rpNameSubtitle) {
          usernameSubtitle.prepend(buildSvgDomElement(passkeyIcon));
          usernameSubtitle.classList.add("cipher-subtitle--passkey");
        }
        cipherDetailsElement.appendChild(usernameSubtitle);
      }

      return cipherDetailsElement;
    }

    const passkeySubtitle = this.buildCipherSubtitleElement(passkey.userName);
    if (passkeySubtitle) {
      if (!rpNameSubtitle) {
        passkeySubtitle.prepend(buildSvgDomElement(passkeyIcon));
        passkeySubtitle.classList.add("cipher-subtitle--passkey");
      }
      cipherDetailsElement.appendChild(passkeySubtitle);
    }

    return cipherDetailsElement;
  }

  /**
   * Creates an indicator for the user that the passkey is being authenticated.
   */
  private createPasskeyAuthenticatingLoader() {
    this.isPasskeyAuthInProgress = true;
    this.resetInlineMenuContainer();

    if (this.useLitComponents) {
      this.renderLit(
        InlineMenuContainer({
          theme: this.theme,
          dataTestId: "inline-menu-passkey-authenticating",
          children: ActionButton({
            buttonText: this.getTranslation("authenticating"),
            isLoading: true,
            theme: this.theme,
            handleClick: () => {},
            dataTestId: "inline-menu-passkey-authenticating-button",
          }),
        }),
      );
    } else {
      const passkeyAuthenticatingLoader = globalThis.document.createElement("div");
      passkeyAuthenticatingLoader.classList.add("passkey-authenticating-loader");
      passkeyAuthenticatingLoader.textContent = this.getTranslation("authenticating");
      passkeyAuthenticatingLoader.appendChild(buildSvgDomElement(spinnerIcon));

      this.inlineMenuListContainer.append(passkeyAuthenticatingLoader);
    }

    globalThis.setTimeout(() => {
      this.isPasskeyAuthInProgress = false;
      this.postMessageToParent({ command: "checkAutofillInlineMenuButtonFocused" });
    }, 4000);
  }

  /**
   * Builds a "text · host" subtitle in two parts, so a long first part (a username, or the item
   * name under a username) is shortened before the host, which is what tells these rows apart.
   *
   * @param username - The first part: the login's username or the item name
   * @param host - The host the login is saved for
   */
  private buildSplitSubtitleElement(username: string, host: string): HTMLSpanElement {
    const subtitleElement = globalThis.document.createElement("span");
    subtitleElement.classList.add("cipher-subtitle", "cipher-subtitle--split");
    const usernameElement = globalThis.document.createElement("span");
    usernameElement.classList.add("cipher-subtitle-user");
    usernameElement.textContent = username;
    const hostElement = globalThis.document.createElement("span");
    hostElement.classList.add("cipher-subtitle-host");
    hostElement.textContent = ` · ${host}`;
    subtitleElement.append(usernameElement, hostElement);
    subtitleElement.setAttribute("title", `${username} · ${host}`);

    return subtitleElement;
  }

  /**
   * The saved host shown after the username: for a search result saved for another website, and
   * for a login saved for another subdomain.
   *
   * @param cipher - The cipher to get the host for
   */
  private getSubTitleHost(cipher: InlineMenuCipherData): string | undefined {
    if (cipher.identity) {
      return undefined;
    }

    if (cipher.login && cipher.searchResult && !cipher.searchResult.pageMatch) {
      return cipher.searchResult.savedHost ?? this.getTranslation("inlineMenuNoWebsiteSaved");
    }

    return cipher.login?.otherSite?.host;
  }

  /**
   * Gets the subtitle text for a given cipher.
   *
   * @param cipher - The cipher to get the subtitle text for.
   */
  private getSubTitleText(cipher: InlineMenuCipherData): string {
    if (cipher.identity?.username) {
      return cipher.identity.username;
    }

    if (cipher.identity?.fullName) {
      return cipher.identity.fullName;
    }

    if (cipher.login && cipher.searchResult && !cipher.searchResult.pageMatch) {
      // A search result saved for another website: the saved host is what the user checks.
      const savedHost =
        cipher.searchResult.savedHost ?? this.getTranslation("inlineMenuNoWebsiteSaved");
      return [cipher.login.username, savedHost].filter(Boolean).join(" · ");
    }

    if (cipher.login?.otherSite) {
      // The saved host is what differs from the page, so it follows the username.
      return [cipher.login.username, cipher.login.otherSite.host].filter(Boolean).join(" · ");
    }

    if (cipher.login?.username) {
      return cipher.login.username;
    }

    if (cipher.card) {
      return cipher.card;
    }

    return "";
  }

  /**
   * Whether the list offers whole-vault search right now: the background enabled it for the field,
   * the vault is unlocked, and on card and identity fields the list is long.
   */
  private isSearchAvailable() {
    if (
      !this.searchEnabled ||
      this.useLitComponents ||
      this.authStatus !== AuthenticationStatus.Unlocked
    ) {
      return false;
    }

    return this.isSearchForLogins() || this.ciphers.length >= SEARCH_MIN_NON_LOGIN_ITEMS;
  }

  /**
   * Whether the focused field takes a login, so search covers logins.
   */
  private isSearchForLogins() {
    return (
      this.inlineMenuFillType === CipherType.Login ||
      this.inlineMenuFillType === InlineMenuFillTypes.CurrentPasswordUpdate
    );
  }

  /**
   * Appends the footer row with "Search vault" on the left and, when the list has one, its other
   * action ("Show all items" or "New login") as a right-aligned text button.
   */
  private appendSearchFooter() {
    this.searchButtonElement = globalThis.document.createElement("button");
    this.searchButtonElement.tabIndex = -1;
    this.searchButtonElement.id = "search-vault-button";
    this.searchButtonElement.classList.add(
      "search-vault-button",
      "inline-menu-list-button",
      "inline-menu-list-action",
    );
    this.searchButtonElement.textContent = this.getTranslation("searchVault");
    this.searchButtonElement.prepend(buildSvgDomElement(searchIcon));
    this.searchButtonElement.addEventListener(EVENTS.CLICK, this.handleSearchButtonClick);
    this.searchButtonElement.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);

    const footer = this.buildButtonContainer(this.searchButtonElement);
    footer.classList.add("inline-menu-list-button-container--split");

    let secondaryAction: HTMLButtonElement | undefined;
    if (this.inlineMenuFilterIsActive) {
      secondaryAction = this.createShowAllItemsButton();
    } else if (this.showInlineMenuAccountCreation) {
      secondaryAction = this.createNewItemButtonElement(true);
      secondaryAction.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);
    }
    if (secondaryAction) {
      secondaryAction.classList.add("inline-menu-list-button--secondary");
      footer.appendChild(secondaryAction);
    }

    this.inlineMenuListContainer.appendChild(footer);
  }

  /**
   * Handles a click on the "Search vault" footer action.
   */
  private handleSearchButtonClick = (event: MouseEvent) => {
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    this.enterSearchMode();
  };

  /**
   * The empty state on a login field: the search box first (not focused), then "No saved logins
   * for example.com", then the "New login" footer.
   */
  private buildSearchEmptyState() {
    const searchRow = this.buildSearchRow();
    this.inlineMenuListContainer.append(searchRow);
    this.appendSearchEmptyMessage();
  }

  /**
   * Appends "No saved logins for example.com" and the "New login" footer (plus "Show all items"
   * while the list is filtered).
   */
  private appendSearchEmptyMessage() {
    const message = globalThis.document.createElement("div");
    message.classList.add(
      "no-items",
      "inline-menu-list-message",
      "inline-menu-list-message--search",
    );
    message.textContent = this.searchEmptyMessage || this.getTranslation("noItemsToShow");

    const newItemButton = this.createNewItemButtonElement();
    newItemButton.addEventListener(EVENTS.KEYUP, this.handleNewItemButtonKeyUpEvent);
    const footer = this.buildButtonContainer(newItemButton);
    if (this.inlineMenuFilterIsActive) {
      const showAllItemsButton = this.createShowAllItemsButton();
      showAllItemsButton.classList.add("inline-menu-list-button--secondary");
      footer.classList.add("inline-menu-list-button-container--split");
      footer.appendChild(showAllItemsButton);
    }

    this.inlineMenuListContainer.append(message, footer);
  }

  /**
   * Builds the search box row: a magnifier, the input and a clear button shown while it has text.
   */
  private buildSearchRow() {
    this.searchRowElement = globalThis.document.createElement("div");
    this.searchRowElement.classList.add("inline-menu-search");

    const icon = buildSvgDomElement(searchIcon);
    icon.classList.add("inline-menu-search-icon");
    icon.setAttribute("aria-hidden", "true");

    this.searchInputElement = globalThis.document.createElement("input");
    this.searchInputElement.type = "text";
    this.searchInputElement.tabIndex = -1;
    this.searchInputElement.classList.add("inline-menu-search-input");
    this.searchInputElement.placeholder = this.getTranslation("searchVault");
    this.searchInputElement.maxLength = SEARCH_MAX_QUERY_LENGTH;
    this.searchInputElement.autocomplete = "off";
    this.searchInputElement.spellcheck = false;
    this.searchInputElement.setAttribute("aria-label", this.getTranslation("searchVault"));
    this.searchInputElement.addEventListener("focus", this.handleSearchInputFocus);
    this.searchInputElement.addEventListener(EVENTS.INPUT, this.handleSearchInput);
    this.searchInputElement.addEventListener("compositionend", this.handleSearchCompositionEnd);
    this.searchInputElement.addEventListener(EVENTS.KEYDOWN, this.handleSearchInputKeyDown);
    this.searchInputElement.addEventListener(EVENTS.KEYUP, this.handleSearchInputKeyUp);

    this.searchClearButtonElement = globalThis.document.createElement("button");
    this.searchClearButtonElement.tabIndex = -1;
    this.searchClearButtonElement.classList.add("inline-menu-search-clear");
    this.searchClearButtonElement.hidden = true;
    this.searchClearButtonElement.setAttribute("aria-label", this.getTranslation("clearSearch"));
    this.searchClearButtonElement.appendChild(buildSvgDomElement(clearIcon));
    this.searchClearButtonElement.addEventListener(EVENTS.CLICK, this.handleSearchClearClick);

    this.searchRowElement.append(icon, this.searchInputElement, this.searchClearButtonElement);
    return this.searchRowElement;
  }

  /**
   * Switches the list to search mode: the search box at the top, the results below it and no
   * footers. Keeps the search box of the empty state, so its focus and text survive.
   *
   * @param initialText - Text to start the query with (type-to-search)
   */
  private enterSearchMode(initialText?: string) {
    if (!this.searchMode) {
      this.searchMode = true;
      this.showPasskeysLabels = false;
      this.otherSitesHeadingElement = undefined;
      const searchRow = this.searchRowElement ?? this.buildSearchRow();
      // The empty state's message and footer stay until the suggestions replace them, so the
      // menu does not collapse and grow back while the background answers.
      if (!this.inlineMenuListContainer.contains(searchRow)) {
        this.resetInlineMenuContainer();
        this.inlineMenuListContainer.appendChild(searchRow);
      }
      this.inlineMenuListContainer.classList.add("inline-menu-list-container--search");
    }

    if (initialText !== undefined && this.searchInputElement) {
      this.searchInputElement.value = (this.searchInputElement.value + initialText).slice(
        0,
        SEARCH_MAX_QUERY_LENGTH,
      );
    }
    this.focusSearchInput();
    this.updateSearchClearButton();
    this.sendSearchQuery();
  }

  /**
   * Removes everything below the search row, along with the footer actions it held.
   */
  private removeElementsAfterSearchRow() {
    if (!this.searchRowElement || !this.inlineMenuListContainer.contains(this.searchRowElement)) {
      return;
    }

    while (this.searchRowElement.nextSibling) {
      this.searchRowElement.nextSibling.remove();
    }
    this.newItemButtonElement = undefined;
    this.showAllItemsButtonElement = undefined;
    this.searchButtonElement = undefined;
    this.inlineMenuListContainer.classList.remove(
      "inline-menu-list-container--with-new-item-button",
    );
  }

  /**
   * Focuses the search box and puts the caret at the end of its text.
   */
  private focusSearchInput() {
    const input = this.searchInputElement;
    if (!input) {
      return;
    }

    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  /**
   * Shows the clear button while the search box has text.
   */
  private updateSearchClearButton() {
    if (this.searchClearButtonElement && this.searchInputElement) {
      this.searchClearButtonElement.hidden = !this.searchInputElement.value;
    }
  }

  /**
   * Shows the suggestions when the empty state's search box gets focus (by click or arrow key).
   * The menu never focuses the box on its own when it opens.
   */
  private handleSearchInputFocus = () => {
    if (!this.searchMode && !this.fillConfirmationElement) {
      this.enterSearchMode();
    }
  };

  /**
   * Handles typing in the search box. Waits for an input method to finish composing.
   */
  private handleSearchInput = (event: Event) => {
    if (!EventSecurity.isEventTrusted(event) || (event as InputEvent).isComposing) {
      return;
    }

    if (!this.searchMode) {
      this.enterSearchMode();
      return;
    }

    this.updateSearchClearButton();
    this.scheduleSearchQuery();
  };

  /**
   * Runs the search once an input method commits its text.
   */
  private handleSearchCompositionEnd = (event: CompositionEvent) => {
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    if (!this.searchMode) {
      this.enterSearchMode();
      return;
    }

    this.updateSearchClearButton();
    this.scheduleSearchQuery();
  };

  /**
   * Handles keys in the search box. Escape clears the text first and closes the menu only once the
   * box is empty. Enter fills (or asks to confirm) the first result.
   */
  private handleSearchInputKeyDown = (event: KeyboardEvent) => {
    if (!EventSecurity.isEventTrusted(event) || event.isComposing || event.keyCode === 229) {
      return;
    }

    if (event.code === "Escape" && this.searchInputElement?.value) {
      event.preventDefault();
      event.stopPropagation();
      this.clearSearch();
      return;
    }

    if (event.code === "Enter" || event.code === "NumpadEnter") {
      event.preventDefault();
      event.stopPropagation();
      if (!this.searchMode) {
        this.enterSearchMode();
        return;
      }
      if (
        this.searchDebounceTimeout ||
        this.latestSearchResults?.requestId !== this.searchRequestId
      ) {
        this.activateFirstSearchResult = true;
        this.flushSearchQuery();
        return;
      }
      this.fillFirstSearchResult();
    }
  };

  /**
   * Moves from the search box to the first result on ArrowDown. Arrow keys act on keyup like the
   * rest of the list, so the keyup does not land on the row that just took focus.
   */
  private handleSearchInputKeyUp = (event: KeyboardEvent) => {
    if (!EventSecurity.isEventTrusted(event) || event.isComposing || event.code !== "ArrowDown") {
      return;
    }

    const firstAction =
      (this.ciphersList?.isConnected
        ? this.ciphersList.querySelector<HTMLElement>(".fill-cipher-button")
        : null) ?? this.getListEdgeActionElement();
    firstAction?.focus();
  };

  /**
   * Handles a click on the clear button of the search box.
   */
  private handleSearchClearClick = (event: MouseEvent) => {
    if (!EventSecurity.isEventTrusted(event)) {
      return;
    }

    this.clearSearch();
  };

  /**
   * Empties the search box and shows the suggestions again.
   */
  private clearSearch() {
    if (!this.searchInputElement) {
      return;
    }

    this.searchInputElement.value = "";
    this.updateSearchClearButton();
    this.focusSearchInput();
    if (this.searchMode) {
      this.flushSearchQuery();
    }
  }

  /**
   * Starts typing in the search box when a printable key (or "/") is pressed while a list row or a
   * footer action has focus. Never takes focus on its own when the menu opens.
   */
  private handleTypeToSearchKeyDown = (event: KeyboardEvent) => {
    if (
      !EventSecurity.isEventTrusted(event) ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      this.fillConfirmationElement ||
      !this.isSearchAvailable()
    ) {
      return;
    }

    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      target === this.searchInputElement ||
      !target.closest(".inline-menu-list-actions, .inline-menu-list-button-container")
    ) {
      return;
    }

    const isSlash = event.key === "/";
    if (!isSlash && (event.key.length !== 1 || event.key === " ")) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.enterSearchMode(isSlash ? undefined : event.key);
  };

  /**
   * Runs the search after a short pause in typing.
   */
  private scheduleSearchQuery() {
    if (this.searchDebounceTimeout) {
      clearTimeout(this.searchDebounceTimeout);
    }
    this.searchDebounceTimeout = globalThis.setTimeout(this.flushSearchQuery, SEARCH_DEBOUNCE_MS);
  }

  /**
   * Runs a pending search now.
   */
  private flushSearchQuery = () => {
    if (this.searchDebounceTimeout) {
      clearTimeout(this.searchDebounceTimeout);
      this.searchDebounceTimeout = undefined;
    }
    this.sendSearchQuery();
  };

  /**
   * Asks the background to search the vault. The query stays in the extension frames.
   */
  private sendSearchQuery() {
    if (this.searchDebounceTimeout) {
      clearTimeout(this.searchDebounceTimeout);
      this.searchDebounceTimeout = undefined;
    }

    this.searchRequestId++;
    this.postMessageToParent({
      command: "searchInlineMenuCiphers",
      query: (this.searchInputElement?.value ?? "").slice(0, SEARCH_MAX_QUERY_LENGTH),
      requestId: this.searchRequestId,
    });
  }

  /**
   * Shows the results of the latest search. Older responses are dropped; results that arrive while
   * the fill confirmation panel is open are kept for "Back".
   *
   * @param message - The search results from the background
   */
  private handleUpdateSearchResults(message: UpdateAutofillInlineMenuListSearchResultsMessage) {
    if (!this.searchMode || message.requestId !== this.searchRequestId) {
      return;
    }

    this.latestSearchResults = message;
    if (this.fillConfirmationElement) {
      return;
    }

    this.renderSearchResults(message);
    if (this.activateFirstSearchResult) {
      this.activateFirstSearchResult = false;
      this.fillFirstSearchResult();
    }
  }

  /**
   * Renders search results below the search row.
   *
   * @param message - The search results to render
   */
  private renderSearchResults({
    ciphers = [],
    hasMore,
  }: UpdateAutofillInlineMenuListSearchResultsMessage) {
    this.removeElementsAfterSearchRow();
    this.ciphers = Array.isArray(ciphers) ? ciphers : [];
    this.currentCipherIndex = 0;
    this.searchHasMore = !!hasMore;
    this.passkeysHeadingElement = undefined;
    this.loginHeadingElement = undefined;
    this.otherSitesHeadingElement = undefined;
    // Only the suggestions (empty query) keep the "Other example.com sites" grouping.
    this.otherSitesHeading = this.searchInputElement?.value.trim()
      ? undefined
      : this.listOtherSitesHeading;

    if (!this.ciphers.length) {
      if (this.searchInputElement?.value.trim()) {
        const message = globalThis.document.createElement("div");
        message.classList.add(
          "no-items",
          "inline-menu-list-message",
          "inline-menu-list-message--search",
        );
        message.textContent = this.getTranslation("noItemsMatchSearch");
        this.inlineMenuListContainer.appendChild(message);
        return;
      }

      this.appendSearchEmptyMessage();
      return;
    }

    this.ciphersList = globalThis.document.createElement("ul");
    this.ciphersList.classList.add("inline-menu-list-actions");
    this.ciphersList.setAttribute("role", "list");
    this.ciphersListHeight = 0;
    this.setupCipherListScrollListeners();
    this.loadPageOfCiphers();
    this.inlineMenuListContainer.appendChild(this.ciphersList);
    this.toggleScrollClass();
  }

  /**
   * Appends the "Type more to narrow results" note after the last result.
   */
  private appendSearchHint() {
    if (this.ciphersList.querySelector(".inline-menu-list-search-hint")) {
      return;
    }

    const hint = globalThis.document.createElement("li");
    hint.classList.add("inline-menu-list-search-hint");
    hint.textContent = this.getTranslation("inlineMenuNarrowSearch");
    this.ciphersList.appendChild(hint);
  }

  /**
   * Fills (or asks to confirm) the first search result.
   */
  private fillFirstSearchResult() {
    const firstCipher = this.ciphers[0];
    if (this.searchMode && firstCipher) {
      this.triggerFillCipherClickEvent(firstCipher, false);
    }
  }

  /**
   * Shows the "Fill on …?" panel for a search result saved for another website. The background
   * sent it after the user chose the result; the buttons ignore clicks for the first 400ms.
   *
   * @param message - What the panel shows and which actions it offers
   */
  private handleShowFillConfirmation(message: ShowAutofillInlineMenuFillConfirmationMessage) {
    const cipher = this.ciphers.find(({ id }) => id === message.inlineMenuCipherId);
    if (!this.searchMode || !cipher) {
      return;
    }

    this.resetInlineMenuContainer();
    this.fillConfirmationShownAt = globalThis.performance.now();

    const panel = globalThis.document.createElement("div");
    panel.classList.add("inline-menu-fill-confirm");
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-labelledby", "inline-menu-fill-confirm-title");
    panel.addEventListener(EVENTS.KEYDOWN, this.handleFillConfirmationKeyDown);
    panel.addEventListener(EVENTS.KEYUP, this.handleFillConfirmationKeyUp);

    const title = globalThis.document.createElement("div");
    title.id = "inline-menu-fill-confirm-title";
    title.classList.add("inline-menu-fill-confirm-title");
    title.textContent = message.title;
    title.setAttribute("title", message.title);

    const savedFor = globalThis.document.createElement("div");
    savedFor.classList.add("inline-menu-fill-confirm-subtitle");
    savedFor.textContent = cipher.login?.username
      ? `${message.savedFor} · ${cipher.login.username}`
      : message.savedFor;
    savedFor.setAttribute("title", savedFor.textContent);
    panel.append(title, savedFor);

    if (message.blockedReason) {
      const note = globalThis.document.createElement("div");
      note.classList.add("inline-menu-fill-confirm-note");
      note.textContent = this.getTranslation(
        message.blockedReason === InlineMenuFillBlockedReason.Reprompt
          ? "inlineMenuRepromptFillBlocked"
          : "inlineMenuFrameFillBlocked",
      );
      panel.appendChild(note);
    }

    const { inlineMenuCipherId } = message;
    let primaryAction: HTMLButtonElement;
    let secondaryAction: HTMLButtonElement | undefined;
    if (message.blockedReason) {
      primaryAction = this.buildFillConfirmationButton("inlineMenuOpenItem", () =>
        this.postMessageToParent({ command: "viewSelectedCipher", inlineMenuCipherId }),
      );
    } else if (message.canSaveUri) {
      primaryAction = this.buildFillConfirmationButton("autofillAndSaveThisSite", () =>
        this.postConfirmedFill(inlineMenuCipherId, true),
      );
      secondaryAction = this.buildFillConfirmationButton("autofillOnly", () =>
        this.postConfirmedFill(inlineMenuCipherId, false),
      );
    } else {
      primaryAction = this.buildFillConfirmationButton("autofillOnly", () =>
        this.postConfirmedFill(inlineMenuCipherId, false),
      );
    }
    primaryAction.classList.add("inline-menu-fill-confirm-button--primary");

    const backAction = this.buildFillConfirmationButton("back", () => this.closeFillConfirmation());
    backAction.classList.add("inline-menu-fill-confirm-button--text");

    // With a second choice the primary action takes its own row; otherwise it shares one with Back.
    const actions = globalThis.document.createElement("div");
    actions.classList.add("inline-menu-fill-confirm-actions");
    const lastRow = globalThis.document.createElement("div");
    lastRow.classList.add("inline-menu-fill-confirm-row");
    if (secondaryAction) {
      secondaryAction.classList.add("inline-menu-fill-confirm-button--secondary");
      lastRow.append(secondaryAction, backAction);
      actions.append(primaryAction, lastRow);
    } else {
      lastRow.append(primaryAction, backAction);
      actions.appendChild(lastRow);
    }
    panel.appendChild(actions);

    this.fillConfirmationElement = panel;
    this.inlineMenuListContainer.appendChild(panel);
    primaryAction.focus();
  }

  /**
   * Builds a fill confirmation panel button. Clicks within 400ms of the panel rendering are
   * ignored, so the second click of a double click on the result does not confirm.
   *
   * @param labelKey - The translation key of the label
   * @param action - What the button does
   */
  private buildFillConfirmationButton(labelKey: string, action: () => void) {
    const button = globalThis.document.createElement("button");
    button.tabIndex = -1;
    button.classList.add("inline-menu-fill-confirm-button");
    button.textContent = this.getTranslation(labelKey);
    button.addEventListener(EVENTS.CLICK, (event: MouseEvent) => {
      if (
        !EventSecurity.isEventTrusted(event) ||
        globalThis.performance.now() - this.fillConfirmationShownAt <
          FILL_CONFIRMATION_CLICK_GUARD_MS
      ) {
        return;
      }

      action();
    });

    return button;
  }

  /**
   * Asks the background to fill the confirmed search result, saving the page origin to it first
   * when `saveUri` is set.
   *
   * @param inlineMenuCipherId - The inline menu id of the search result
   * @param saveUri - Whether to save the page origin to the item
   */
  private postConfirmedFill(inlineMenuCipherId: string, saveUri: boolean) {
    this.postMessageToParent({
      command: "fillConfirmedInlineMenuCipher",
      inlineMenuCipherId,
      saveUri,
    });
  }

  /**
   * Closes the fill confirmation panel and shows the search results again.
   */
  private closeFillConfirmation() {
    if (!this.fillConfirmationElement) {
      return;
    }

    this.resetInlineMenuContainer();
    if (this.searchRowElement) {
      this.inlineMenuListContainer.appendChild(this.searchRowElement);
    }
    if (this.latestSearchResults) {
      this.renderSearchResults(this.latestSearchResults);
    }
    this.focusSearchInput();
  }

  /**
   * Escape in the fill confirmation panel goes back to the results instead of closing the menu.
   */
  private handleFillConfirmationKeyDown = (event: KeyboardEvent) => {
    if (!EventSecurity.isEventTrusted(event) || event.code !== "Escape") {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.closeFillConfirmation();
  };

  /**
   * Arrow keys move between the fill confirmation panel buttons.
   */
  private handleFillConfirmationKeyUp = (event: KeyboardEvent) => {
    const listenedForKeys = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]);
    if (
      !EventSecurity.isEventTrusted(event) ||
      !listenedForKeys.has(event.code) ||
      !this.fillConfirmationElement
    ) {
      return;
    }

    const buttons = Array.from(
      this.fillConfirmationElement.querySelectorAll<HTMLButtonElement>(
        ".inline-menu-fill-confirm-button",
      ),
    );
    const index = buttons.findIndex((button) => button === event.target);
    const step = event.code === "ArrowDown" || event.code === "ArrowRight" ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  };

  /**
   * Validates whether the inline menu list iframe is currently focused.
   * If not focused, will check if the button element is focused.
   */
  private checkInlineMenuListFocused() {
    if (!this.isInitialized) {
      return;
    }
    if (globalThis.document.hasFocus()) {
      return;
    }

    if (this.isListHovered()) {
      globalThis.document.addEventListener(EVENTS.MOUSEOUT, this.handleMouseOutEvent);
      return;
    }

    this.postMessageToParent({ command: "checkAutofillInlineMenuButtonFocused" });
  }

  /**
   * Triggers a re-check of the list's focus status when the mouse leaves the list.
   */
  private handleMouseOutEvent = () => {
    globalThis.document.removeEventListener(EVENTS.MOUSEOUT, this.handleMouseOutEvent);
    this.checkInlineMenuListFocused();
  };

  /**
   * Validates whether the inline menu list iframe is currently hovered.
   */
  private isListHovered = () => {
    const hoveredElement = this.inlineMenuListContainer?.querySelector(":hover");
    return !!(
      hoveredElement &&
      (hoveredElement === this.inlineMenuListContainer ||
        this.inlineMenuListContainer.contains(hoveredElement))
    );
  };

  /**
   * Focuses the inline menu list iframe. The element that receives focus is
   * determined by the presence of the unlock button, new item button, or
   * the first cipher button.
   */
  private focusInlineMenuList() {
    if (!this.isInitialized) {
      return;
    }
    this.inlineMenuListContainer.setAttribute("role", "dialog");
    this.inlineMenuListContainer.setAttribute("aria-modal", "true");

    const unlockButtonElement = this.inlineMenuListContainer.querySelector(
      "#unlock-button, [data-testid='inline-menu-unlock-button']",
    ) as HTMLElement;
    if (unlockButtonElement) {
      unlockButtonElement.focus();
      return;
    }

    // The empty state leads with the search box: it is the useful action there.
    if (this.searchInputElement && !this.ciphers.length && !this.fillConfirmationElement) {
      this.focusSearchInput();
      return;
    }

    const firstListElement = this.inlineMenuListContainer.querySelector(
      ".inline-menu-list-action, [data-testid='inline-menu-save-login-button'], [data-testid='inline-menu-new-item-button'], [data-fill-cipher], [data-fill-generated-password]",
    ) as HTMLElement;
    firstListElement?.focus();
  }

  /**
   * Sets up the global listeners for the inline menu list iframe.
   */
  private setupInlineMenuListGlobalListeners() {
    this.setupGlobalListeners(this.inlineMenuListWindowMessageHandlers);
  }

  /**
   * Handles the resize observer event. Facilitates updating the height of the
   * inline menu list iframe when the height of the list changes.
   *
   * @param entries - The resize observer entries.
   */
  private handleResizeObserver = (entries: ResizeObserverEntry[]) => {
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
      const entry = entries[entryIndex];
      if (entry.target !== this.inlineMenuListContainer) {
        continue;
      }

      const { height } = entry.contentRect;
      this.toggleScrollClass(height);
      // Report the height the list wants, not the capped one, so the top frame can lift the
      // cap (or flip the list) once there is room again.
      this.postMessageToParent({
        command: "updateAutofillInlineMenuListHeight",
        styles: { height: `${this.getListHeightWithoutMaxHeight(height)}px` },
      });
      break;
    }
  };

  /**
   * Handles the top frame's cap on the list height, sent when neither side of the field has
   * room for the whole list. Shortens the rows' scroll area so the whole list, search row and
   * footer included, fits the cap and the rows scroll within it. A cap of 0 lifts it.
   *
   * @param message - The message holding the cap in pixels
   */
  private handleUpdateListMaxHeight({ maxHeight }: UpdateAutofillInlineMenuListMaxHeightMessage) {
    this.listMaxHeight = maxHeight > 0 ? maxHeight : 0;
    const scrollElement = this.ciphersList;
    if (!scrollElement?.isConnected) {
      return;
    }

    let rowsMaxHeight = "";
    if (this.listMaxHeight) {
      const otherContentHeight =
        this.inlineMenuListContainer.offsetHeight - scrollElement.offsetHeight;
      rowsMaxHeight = `${Math.max(0, this.listMaxHeight - otherContentHeight)}px`;
    }
    if (scrollElement.style.maxHeight !== rowsMaxHeight) {
      scrollElement.style.maxHeight = rowsMaxHeight;
      // The paging threshold caches the rows' height.
      this.ciphersListHeight = 0;
    }
    this.toggleScrollClass();
  }

  /**
   * The list's height without the top frame's cap: measured with the rows' cap briefly removed
   * (the restore happens before the browser paints).
   *
   * @param height - The list container's current height
   */
  private getListHeightWithoutMaxHeight(height: number) {
    const scrollElement = this.ciphersList;
    if (!scrollElement?.isConnected || !scrollElement.style.maxHeight) {
      return height;
    }

    const rowsMaxHeight = scrollElement.style.maxHeight;
    scrollElement.style.maxHeight = "";
    const uncappedHeight = this.inlineMenuListContainer.getBoundingClientRect().height;
    scrollElement.style.maxHeight = rowsMaxHeight;
    return uncappedHeight;
  }

  /**
   * Toggles the scrollbar class on the inline menu list actions container.
   *
   * @param height - The height of the inline menu list actions container.
   */
  private toggleScrollClass = (height?: number) => {
    if (!this.ciphersList) {
      return;
    }
    const scrollbarClass = "inline-menu-list-actions--scrollbar";

    let containerHeight = height;
    if (!containerHeight) {
      const inlineMenuListContainerRects = this.inlineMenuListContainer.getBoundingClientRect();
      containerHeight = inlineMenuListContainerRects.height;
    }

    // A capped list is short but still has rows to scroll to.
    if (containerHeight >= 170 || this.listMaxHeight) {
      this.ciphersList.classList.add(scrollbarClass);
      return;
    }

    this.ciphersList.classList.remove(scrollbarClass);
  };

  /**
   * Establishes a memoized event handler for a given event.
   *
   * @param eventHandler - The event handler to memoize.
   * @param memoIndex - The memo index to use for the event handler.
   */
  private useEventHandlersMemo = (eventHandler: EventListener, memoIndex: string) => {
    return this.eventHandlersMemo[memoIndex] || (this.eventHandlersMemo[memoIndex] = eventHandler);
  };

  /**
   * Focuses the next list item in the inline menu list. If the current list item is the last
   * item in the list, the first item is focused.
   *
   * @param currentListItem - The current list item.
   */
  private focusNextListItem(currentListItem: HTMLElement) {
    let nextListItem = currentListItem.nextSibling as HTMLElement;
    if (this.listItemIsHeadingElement(nextListItem)) {
      nextListItem = nextListItem.nextSibling as HTMLElement;
    }

    const nextSibling = nextListItem?.querySelector(".inline-menu-list-action") as HTMLElement;
    if (nextSibling) {
      nextSibling.focus();
      return;
    }

    const listEdgeActionElement = this.getListEdgeActionElement();
    if (listEdgeActionElement) {
      listEdgeActionElement.focus();
      return;
    }

    let firstListItem = currentListItem.parentElement?.firstChild as HTMLElement;
    if (this.listItemIsHeadingElement(firstListItem)) {
      firstListItem = firstListItem.nextSibling as HTMLElement;
    }

    const firstSibling = firstListItem?.querySelector(".inline-menu-list-action") as HTMLElement;
    firstSibling?.focus();
  }

  /**
   * Focuses the previous list item in the inline menu list. If the current list item is the first
   * item in the list, the last item is focused.
   *
   * @param currentListItem - The current list item.
   */
  private focusPreviousListItem(currentListItem: HTMLElement) {
    let previousListItem = currentListItem.previousSibling as HTMLElement;
    if (this.listItemIsHeadingElement(previousListItem)) {
      previousListItem = previousListItem.previousSibling as HTMLElement;
    }

    const previousSibling = previousListItem?.querySelector(
      ".inline-menu-list-action",
    ) as HTMLElement;
    if (previousSibling) {
      previousSibling.focus();
      return;
    }

    // The first search result goes back up to the search box instead of wrapping.
    if (this.searchMode && this.searchInputElement) {
      this.focusSearchInput();
      return;
    }

    const listEdgeActionElement = this.getListEdgeActionElement();
    if (listEdgeActionElement) {
      listEdgeActionElement.focus();
      return;
    }

    const lastListItem = currentListItem.parentElement?.lastChild as HTMLElement;
    const lastSibling = lastListItem?.querySelector(".inline-menu-list-action") as HTMLElement;
    lastSibling?.focus();
  }

  /**
   * Focuses the view cipher button relative to the current fill cipher button.
   *
   * @param currentListItem - The current list item.
   * @param currentButtonElement - The current button element.
   */
  private focusViewCipherButton(currentListItem: HTMLElement, currentButtonElement: HTMLElement) {
    const cipherContainer = currentListItem.querySelector(".cipher-container") as HTMLElement;
    cipherContainer.classList.add("remove-outline");

    const nextSibling = currentButtonElement.nextElementSibling as HTMLElement;
    nextSibling?.focus();
  }

  /**
   * Identifies if the current focused field is filled by a login cipher.
   */
  private isFilledByLoginCipher = () => {
    return this.inlineMenuFillType === CipherType.Login;
  };

  /**
   * Identifies if the current focused field is filled by a card cipher.
   */
  private isFilledByCardCipher = () => {
    return this.inlineMenuFillType === CipherType.Card;
  };

  /**
   * Identifies if the current focused field is filled by an identity cipher.
   */
  private isFilledByIdentityCipher = () => {
    return this.inlineMenuFillType === CipherType.Identity;
  };

  /**
   * Identifies if the passed list item is a heading element.
   *
   * @param listItem - The list item to check.
   */
  private listItemIsHeadingElement = (listItem: HTMLElement) => {
    return (
      listItem === this.passkeysHeadingElement ||
      listItem === this.loginHeadingElement ||
      (!!listItem && listItem === this.otherSitesHeadingElement)
    );
  };
}
