import {
  BehaviorSubject,
  combineLatest,
  concatMap,
  debounceTime,
  distinctUntilChanged,
  filter,
  firstValueFrom,
  map,
  merge,
  Observable,
  pairwise,
  ReplaySubject,
  skip,
  Subject,
  Subscription,
  switchMap,
  take,
  throttleTime,
  timeout,
} from "rxjs";
import { parse } from "tldts";

import { Account, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { getOptionalUserId, getUserId } from "@bitwarden/common/auth/services/account.service";
import {
  AutofillOverlayVisibility,
  AutofillTargetingRuleTypes,
} from "@bitwarden/common/autofill/constants";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { DomainSettingsService } from "@bitwarden/common/autofill/services/domain-settings.service";
import { InlineMenuVisibilitySetting } from "@bitwarden/common/autofill/types";
import { parseYearMonthExpiry } from "@bitwarden/common/autofill/utils";
import { NeverDomains } from "@bitwarden/common/models/domain/domain-service";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import {
  Fido2ActiveRequestEvents,
  Fido2ActiveRequestManager,
} from "@bitwarden/common/platform/abstractions/fido2/fido2-active-request-manager.abstraction";
import { DiscoveredCredential } from "@bitwarden/common/platform/abstractions/fido2/fido2-authenticator.service.abstraction";
import {
  FIDO2_IN_PAGE_PICK_DECLINED,
  Fido2InPagePick,
} from "@bitwarden/common/platform/abstractions/fido2/fido2-client.service.abstraction";
import { NewCredentialConfirmation } from "@bitwarden/common/platform/abstractions/fido2/fido2-user-interface.service.abstraction";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import {
  IntraprocessMessageSender,
  isExternalMessage,
  MessageListener,
} from "@bitwarden/common/platform/messaging";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { isValidRpId } from "@bitwarden/common/platform/services/fido2/domain-utils";
import { ThemeStateService } from "@bitwarden/common/platform/theming/theme-state.service";
import { UserStateSubject } from "@bitwarden/common/tools/state/user-state-subject";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { TotpService } from "@bitwarden/common/vault/abstractions/totp.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { buildCipherIcon } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { Fido2CredentialView } from "@bitwarden/common/vault/models/view/fido2-credential.view";
import { IdentityView } from "@bitwarden/common/vault/models/view/identity.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { SshKeyView } from "@bitwarden/common/vault/models/view/ssh-key.view";
import type { CardSecrets } from "@bitwarden/common/vault/second-password";
import { cipherLabel } from "@bitwarden/common/vault/utils/cipher-label";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import {
  BuiltIn,
  CredentialGeneratorService,
  GenerateRequest,
  PasswordGeneratorSettings,
  Type,
} from "@bitwarden/generator-core";
import { GeneratorHistoryService } from "@bitwarden/generator-history";

// FIXME (PM-22628): Popup imports are forbidden in background
// eslint-disable-next-line no-restricted-imports
import { openUnlockPopout } from "../../auth/popup/utils/auth-popout-window";
import { BrowserApi } from "../../platform/browser/browser-api";
import { cardLocks } from "../../vault/card-lock";
// FIXME (PM-22628): Popup imports are forbidden in background
// eslint-disable-next-line no-restricted-imports
import { openAddEditVaultItemPopout } from "../../vault/popup/utils/vault-popout-window";
import { openManagerTab } from "../../vault/vault-manage-tab";
import { AutofillOutcome } from "../enums/autofill-outcome.enum";
import {
  AutofillOverlayElement,
  AutofillOverlayPort,
  InlineMenuAccountCreationFieldType,
  InlineMenuAccountCreationFieldTypes,
  InlineMenuFillType,
  InlineMenuFillTypes,
  MAX_SUB_FRAME_DEPTH,
} from "../enums/autofill-overlay.enum";
import AutofillField from "../models/autofill-field";
import { AutofillOrchestrator, didFillOccur, shouldAutoCopyTotp } from "../orchestration";
import {
  InlineMenuPasskeyNotice,
  InlineMenuPasskeyRegistration,
} from "../overlay/inline-menu/abstractions/autofill-inline-menu-list";
import { AutofillService, PageDetail } from "../services/abstractions/autofill.service";
import { CipherUse, FillCipherPolicy } from "../services/abstractions/fill-cipher-policy";
import { InlineMenuFieldQualificationService } from "../services/abstractions/inline-menu-field-qualifications.service";
import {
  areKeyValuesNull,
  generateDomainMatchPatterns,
  generateRandomChars,
  isInvalidResponseStatusCode,
  rectHasSize,
  specialCharacterToKeyMap,
} from "../utils";
import {
  CipherUrlRank,
  CipherUrlRankDetail,
  headingDomainForUrl,
  otherSitesHeadingKey,
  rankCipherDetailForUrl,
  sortByCipherUrlRank,
} from "../utils/cipher-url-rank";
import { trackGeneratedCredential } from "../utils/credential-history-utils";
import { filterInlineMenuCiphersByEnteredValue } from "../utils/inline-menu-filter-utils";
import {
  INLINE_MENU_SEARCH_LIMIT,
  INLINE_MENU_SEARCH_MAX_QUERY_LENGTH,
  pageHostForDisplay,
  pageOriginForUri,
  savedHostForCipher,
  searchCiphersForInlineMenu,
} from "../utils/inline-menu-search";
import {
  cardFillNeedsSecondPassword,
  cardSubtitle,
  lockedCardEnvelope,
} from "../utils/locked-card";
import { getSubFrameUrlVariations } from "../utils/url-variations";

import {
  ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS,
  LockedVaultPendingNotificationsData,
  RETRY_SENDER,
  RETRY_WHEN_UNLOCK_COMPLETED,
} from "./abstractions/notification.background";
import { ModifyLoginCipherFormData } from "./abstractions/overlay-notifications.background";
import {
  BuildCipherDataParams,
  CloseInlineMenuMessage,
  CurrentAddNewItemData,
  FocusedFieldData,
  InlineMenuButtonPortMessageHandlers,
  InlineMenuCipherData,
  InlineMenuFillBlockedReason,
  InlineMenuGeneratorOptions,
  InlineMenuListFieldBounds,
  InlineMenuListPortMessageHandlers,
  InlineMenuMasterPassword,
  InlineMenuPosition,
  NewCardCipherData,
  NewIdentityCipherData,
  NewLoginCipherData,
  OverlayAddNewItemMessage,
  OverlayBackground as OverlayBackgroundInterface,
  OverlayBackgroundExtensionMessage,
  OverlayBackgroundExtensionMessageHandlers,
  OverlayPortMessage,
  PageDetailsForTab,
  PendingInlineMenuFillConfirmation,
  SubFrameOffsetData,
  SubFrameOffsetsForTab,
  ToggleInlineMenuHiddenMessage,
  UpdateInlineMenuVisibilityMessage,
  UpdateOverlayCiphersParams,
  PasswordGenerateRequestSource,
} from "./abstractions/overlay.background";

/** How long the fill confirmation panel ignores clicks after it renders, so a double click cannot confirm. */
const INLINE_MENU_FILL_CONFIRMATION_GUARD_MS = 400;
/** How long a shown fill confirmation stays valid. */
const INLINE_MENU_FILL_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
/** How many saved logins the "Save passkey" panel offers besides a new login. */
const PASSKEY_REGISTRATION_LOGINS_SHOWN = 4;

/** A notice about a page's passkey request, shown in the list until the user answers it. */
type PendingPasskeyNotice = {
  tabId: number;
  notice: InlineMenuPasskeyNotice;
  settle: (answer: "useDevice" | "closed" | undefined) => void;
};

/** A passkey registration waiting for the user to say where the passkey goes. */
type PendingPasskeyRegistration = {
  tabId: number;
  userId: UserId;
  pageUrl: string;
  credentialName: string;
  userName: string;
  /** The offered logins, by the id the list knows them under. */
  logins: Map<
    string,
    {
      id: string;
      name: string;
      username: string;
      hasPasskey: boolean;
      expected: NonNullable<NewCredentialConfirmation["expected"]>;
    }
  >;
  saving: boolean;
  userVerification: boolean;
  settle: (
    answer: NewCredentialConfirmation | typeof FIDO2_IN_PAGE_PICK_DECLINED | undefined,
  ) => void;
};

/** How long a passkey chosen ahead of the page's request may answer that request. */
const PRESELECTED_PASSKEY_TTL_MS = 15_000;
/** How often the passkey list of a pending request is checked for still being on screen. */
const PASSKEY_LIST_CHECK_MS = 400;
/** How long the passkey list of a pending request has to come up before the window is used. */
const PASSKEY_LIST_OPEN_MAX_MS = 2500;
/** Longer than a fill takes; a fill reported as started this long ago is over. */
const FILL_IN_PROGRESS_MAX_MS = 3000;
/** How many tabs are remembered as already offered their logins on page open. */
const OFFERED_LOGINS_TABS_KEPT = 200;
/** How a page was reached when the user asked the browser for it, not the page before it. */
const FRESH_VISIT_TRANSITIONS: ReadonlySet<string> = new Set([
  "typed",
  "auto_bookmark",
  "generated",
  "keyword",
  "keyword_generated",
  "start_page",
]);

// Non-login cipher types that are fetched and cached for the inline menu regardless of URL match.
const nonLoginInlineCipherType: CipherType[] = [
  CipherType.Card,
  CipherType.Identity,
  CipherType.SshKey,
];

export class OverlayBackground implements OverlayBackgroundInterface {
  // Assigned as members so jest.spyOn can intercept them in tests
  private readonly openUnlockPopout = openUnlockPopout;
  private readonly openManagerTab = openManagerTab;
  private readonly openAddEditVaultItemPopout = openAddEditVaultItemPopout;
  private readonly updateOverlayCiphers$ = new Subject<UpdateOverlayCiphersParams>();
  private readonly storeInlineMenuFido2Credentials$ = new ReplaySubject<number>(1);
  private readonly startInlineMenuDelayedClose$ = new Subject<void>();
  private readonly cancelInlineMenuDelayedClose$ = new Subject<boolean>();
  private readonly startInlineMenuFadeIn$ = new Subject<void>();
  private readonly cancelInlineMenuFadeIn$ = new Subject<boolean>();
  private readonly startUpdateInlineMenuPosition$ = new Subject<chrome.runtime.MessageSender>();
  private readonly cancelUpdateInlineMenuPosition$ = new Subject<void>();
  private readonly repositionInlineMenu$ = new Subject<chrome.runtime.MessageSender>();
  private readonly rebuildSubFrameOffsets$ = new Subject<chrome.runtime.MessageSender>();
  private readonly addNewVaultItem$ = new Subject<CurrentAddNewItemData>();
  private readonly requestGeneratedPassword$ = new Subject<GenerateRequest>();
  private readonly clearGeneratedPassword$ = new Subject<void>();
  private credential$ = new BehaviorSubject<string>("");
  /** The stored password generator settings (the popup generator's), edited from the dropdown. */
  private passwordGeneratorSettings: UserStateSubject<PasswordGeneratorSettings> | null = null;
  private credentialPipelineSubscription: Subscription | undefined;
  private pageDetailsForTab: PageDetailsForTab = {};
  private subFrameOffsetsForTab: SubFrameOffsetsForTab = {};
  private portKeyForTab: Record<number, string> = {};
  private expiredPorts: chrome.runtime.Port[] = [];
  private inlineMenuButtonPort: chrome.runtime.Port | null = null;
  private inlineMenuButtonMessageConnectorPort: chrome.runtime.Port | null = null;
  private inlineMenuListPort: chrome.runtime.Port | null = null;
  private inlineMenuListMessageConnectorPort: chrome.runtime.Port | null = null;
  private inlineMenuCiphers: Map<string, CipherView> = new Map();
  private inlineMenuFido2Credentials: Set<string> = new Set();
  private inlineMenuPageTranslations: Record<string, string> | null = null;
  private inlineMenuPosition: InlineMenuPosition = {};
  private cardAndIdentityCiphers: Set<CipherView> | null = null;
  private currentInlineMenuCiphersCount: number = 0;
  private currentAddNewItemData: CurrentAddNewItemData | null = null;
  private focusedFieldData: FocusedFieldData | null = null;
  private focusedFieldValue: string = "";
  private showAllInlineMenuItems: boolean = false;
  private inlineMenuFilterIsActive: boolean = false;
  private allFieldData: AutofillField[] = [];
  private isFieldCurrentlyFocused: boolean = false;
  /** When the fill in progress started; `null` when none is. */
  private fillingSince: number | null = null;
  /**
   * Whether a page is being filled right now. The page reports the end of a fill a moment after
   * it, and a page that navigates first (the user, or the automatic login, submits the form)
   * never does: the fill then counts as over once it has lasted longer than any fill takes.
   */
  private get isFieldCurrentlyFilling(): boolean {
    return this.fillingSince != null && Date.now() - this.fillingSince < FILL_IN_PROGRESS_MAX_MS;
  }
  private set isFieldCurrentlyFilling(filling: boolean) {
    this.fillingSince = filling ? Date.now() : null;
  }
  private isInlineMenuButtonVisible: boolean = false;
  private isInlineMenuListVisible: boolean = false;
  /** How closely each inline menu cipher belongs to the page it was ranked for. */
  private inlineMenuCipherRanks = new WeakMap<CipherView, CipherUrlRankDetail>();
  /** "Other example.com sites", the heading above the rank-4 rows of the inline menu list. */
  private inlineMenuOtherSitesHeading: string | undefined;
  /**
   * Whole-vault search results of the open inline menu list. Kept apart from inlineMenuCiphers so
   * the page-match count (account creation, save prompt, open gating) does not change.
   */
  private inlineMenuSearchCiphers: Map<string, CipherView> = new Map();
  private latestInlineMenuSearchRequestId = 0;
  private inlineMenuSearchSequence = 0;
  /** The fill the user was last asked to confirm in the inline menu. Single use. */
  private pendingInlineMenuFillConfirmation: PendingInlineMenuFillConfirmation | null = null;
  private pendingMasterPassword: {
    port: chrome.runtime.Port;
    tabId: number;
    userId: UserId;
    row: string;
    cipherId: string;
    usePasskey: boolean;
    credentialId?: string;
    request?: AbortSignal;
  } | null = null;
  /**
   * The locked card the inline menu list is asking the second password for. Bound to the list
   * port, tab, user and item; the password itself is never kept.
   */
  private pendingSecondPassword: {
    port: chrome.runtime.Port;
    tabId: number;
    userId: UserId;
    row: string;
    cipherId: string;
    frameId: number;
    tabUrl: string;
    /** The master password of an item that re-prompts was already confirmed for this fill. */
    masterPasswordVerified: boolean;
    preview?: {
      values: CardSecrets;
      check: { check: string; snapshot: string };
      revision?: number;
    };
  } | null = null;
  private unlockedUserId?: UserId;
  private passkeyAuth: { tabId: number; signal: AbortSignal } | null = null;
  /**
   * What the inline menu does with a master password the user types into it. Set by the
   * background's composition root; without it the menu falls back to the extension's windows.
   */
  masterPassword?: InlineMenuMasterPassword;
  /** The notice about a page's passkey request that the inline menu is showing. */
  private pendingPasskeyNotice: PendingPasskeyNotice | null = null;
  /**
   * The passkey registration a page is waiting on while the inline menu asks the user where to
   * save it.
   */
  private pendingPasskeyRegistration: PendingPasskeyRegistration | null = null;
  /** Tabs whose page asked for a passkey while locked and waits for the user to unlock in the list. */
  private readonly unlockingForPasskeyTabs = new Set<number>();
  /** Tabs whose page asked for a passkey and waits for the user to choose one in the inline menu. */
  private readonly passkeyRequestTabs = new Map<number, Map<string, CipherView>>();

  private get requestedPasskeys() {
    const tabId = this.focusedFieldData?.tabId;
    return tabId != null ? this.passkeyRequestTabs.get(tabId) : undefined;
  }
  /**
   * The passkey the user chose in the inline menu on a page that had not asked for one yet. The
   * page's own sign-in is started for them, and the request it makes is answered with this
   * passkey: once, for this tab, and only shortly after the choice.
   */
  private preselectedPasskey: {
    tabId: number;
    origin: string;
    frameId: number;
    credentialId: string;
    masterPasswordVerified?: boolean;
    until: number;
  } | null = null;
  /**
   * Tab id to the host whose logins the tab was last shown without a click, and whether the user
   * turned them down. A list the user closed does not come back on the site's every page; one
   * they never said no to (a reload, a sign-in that failed) does.
   */
  private readonly loginOffers = new Map<number, { host: string; turnedDown: boolean }>();
  private readonly validPortConnections: Set<string> = new Set([
    AutofillOverlayPort.Button,
    AutofillOverlayPort.ButtonMessageConnector,
    AutofillOverlayPort.List,
    AutofillOverlayPort.ListMessageConnector,
  ]);
  private readonly extensionMessageHandlers: OverlayBackgroundExtensionMessageHandlers = {
    autofillOverlayElementClosed: ({ message, sender }) =>
      this.overlayElementClosed(message, sender),
    autofillOverlayAddNewVaultItem: ({ message, sender }) => this.addNewVaultItem(message, sender),
    triggerAutofillOverlayReposition: ({ sender }) =>
      void this.withSenderTab(sender, () => this.triggerOverlayReposition(sender)),
    checkIsInlineMenuCiphersPopulated: ({ sender }) =>
      this.checkIsInlineMenuCiphersPopulated(sender),
    updateFocusedFieldData: ({ message, sender }) => this.setFocusedFieldData(message, sender),
    updateFocusedFieldValue: ({ message, sender }) => this.updateFocusedFieldValue(message, sender),
    getFilterInlineMenuSettingValue: () => this.getFilterInlineMenuSettingValue(),
    updateIsFieldCurrentlyFocused: ({ message, sender }) =>
      this.updateIsFieldCurrentlyFocused(message, sender),
    checkIsFieldCurrentlyFocused: () => this.checkIsFieldCurrentlyFocused(),
    updateIsFieldCurrentlyFilling: ({ message }) => this.updateIsFieldCurrentlyFilling(message),
    checkIsFieldCurrentlyFilling: () => this.checkIsFieldCurrentlyFilling(),
    shouldOfferLoginsOnPageOpen: ({ sender }) => this.shouldOfferLoginsOnPageOpen(sender),
    loginOfferTurnedDown: ({ sender }) => this.loginOfferTurnedDown(sender),
    getAutofillInlineMenuVisibility: () => this.getInlineMenuVisibility(),
    openAutofillInlineMenu: ({ message, sender }) =>
      this.withSenderTab(sender, () =>
        this.openInlineMenu(sender, message.isOpeningFullInlineMenu),
      ),
    getInlineMenuCardsVisibility: () => this.getInlineMenuCardsVisibility(),
    getInlineMenuIdentitiesVisibility: () => this.getInlineMenuIdentitiesVisibility(),
    getInlineMenuSshKeysVisibility: () => this.getInlineMenuSshKeysVisibility(),
    closeAutofillInlineMenu: ({ message, sender }) =>
      void this.withSenderTab(sender, () => this.closeInlineMenu(sender, message)),
    checkAutofillInlineMenuFocused: ({ sender }) =>
      void this.withSenderTab(sender, () => this.checkInlineMenuFocused(sender)),
    focusAutofillInlineMenuList: () => this.focusInlineMenuList(),
    getAutofillInlineMenuPosition: () => this.getInlineMenuPosition(),
    updateAutofillInlineMenuElementIsVisibleStatus: ({ message, sender }) =>
      void this.withSenderTab(sender, () =>
        this.updateInlineMenuElementIsVisibleStatus(message, sender),
      ),
    checkIsAutofillInlineMenuButtonVisible: () => this.checkIsInlineMenuButtonVisible(),
    checkIsAutofillInlineMenuListVisible: () => this.checkIsInlineMenuListVisible(),
    getCurrentTabFrameId: ({ sender }) => this.getSenderFrameId(sender),
    updateSubFrameData: ({ message, sender }) => this.updateSubFrameData(message, sender),
    triggerSubFrameFocusInRebuild: ({ sender }) =>
      void this.withSenderTab(sender, () => this.triggerSubFrameFocusInRebuild(sender)),
    destroyAutofillInlineMenuListeners: ({ message, sender }) =>
      void this.withSenderTab(sender, (tab) =>
        this.triggerDestroyInlineMenuListeners(tab, message.subFrameData?.frameId),
      ),
    collectPageDetailsResponse: ({ message, sender }) => this.storePageDetails(message, sender),
    // The FIDO2 background aborts the matching controller by request ID.
    fido2AbortRequest: () => void this.updateOverlayCiphers(false),
    routeTargetedFieldsToFrame: ({ message, sender }) =>
      void this.withSenderTab(sender, (tab) => this.routeTargetedFieldsToFrame(tab, message)),
  };
  private readonly inlineMenuButtonPortMessageHandlers: InlineMenuButtonPortMessageHandlers = {
    triggerDelayedAutofillInlineMenuClosure: () => this.startInlineMenuDelayedClose$.next(),
    autofillInlineMenuButtonClicked: ({ port }) => this.handleInlineMenuButtonClicked(port),
    autofillInlineMenuBlurred: () => this.checkInlineMenuListFocused(),
    redirectAutofillInlineMenuFocusOut: ({ message, port }) =>
      this.redirectInlineMenuFocusOut(message, port),
    updateAutofillInlineMenuColorScheme: () => this.updateInlineMenuButtonColorScheme(),
  };
  private readonly inlineMenuListPortMessageHandlers: InlineMenuListPortMessageHandlers = {
    checkAutofillInlineMenuButtonFocused: ({ port }) =>
      this.checkInlineMenuButtonFocused(port.sender),
    autofillInlineMenuBlurred: ({ port }) => this.checkInlineMenuButtonFocused(port.sender),
    unlockVault: ({ port }) => this.unlockVault(port),
    unlockVaultWithMasterPassword: ({ message, port }) =>
      this.unlockVaultWithMasterPassword(message, port),
    confirmInlineMenuMasterPassword: ({ message, port }) =>
      this.confirmInlineMenuMasterPassword(message, port),
    confirmInlineMenuSecondPassword: ({ message, port }) =>
      this.confirmInlineMenuSecondPassword(message, port),
    cancelInlineMenuSecondPassword: ({ port }) => {
      if (this.pendingSecondPassword?.port === port) {
        this.pendingSecondPassword = null;
      }
    },
    saveInlineMenuPasskey: ({ message, port }) => this.saveInlineMenuPasskey(message, port),
    cancelInlineMenuPasskeyRegistration: ({ port }) =>
      this.cancelInlineMenuPasskeyRegistration(port),
    answerInlineMenuPasskeyNotice: ({ message, port }) =>
      this.answerInlineMenuPasskeyNotice(message, port),
    fillAutofillInlineMenuCipher: ({ message, port }) => this.fillInlineMenuCipher(message, port),
    addNewVaultItem: ({ message, port }) => this.getNewVaultItemDetails(message, port),
    viewSelectedCipher: ({ message, port }) => this.viewSelectedCipher(message, port),
    redirectAutofillInlineMenuFocusOut: ({ message, port }) =>
      this.redirectInlineMenuFocusOut(message, port),
    updateAutofillInlineMenuListHeight: ({ message }) => this.updateInlineMenuListHeight(message),
    refreshGeneratedPassword: () => this.updateGeneratedPassword(true),
    fillGeneratedPassword: ({ port }) => this.fillGeneratedPassword(port),
    getInlineMenuGeneratorOptions: () => this.sendInlineMenuGeneratorOptions(),
    setInlineMenuGeneratorOptions: ({ message }) => this.setInlineMenuGeneratorOptions(message),
    refreshOverlayCiphers: () => this.updateOverlayCiphers(false),
    showAllInlineMenuItems: ({ port }) => this.showAllItemsInInlineMenu(port),
    searchInlineMenuCiphers: ({ message, port }) => this.searchInlineMenuCiphers(message, port),
    requestInlineMenuFillConfirmation: ({ message, port }) =>
      this.requestInlineMenuFillConfirmation(message, port),
    fillConfirmedInlineMenuCipher: ({ message, port }) =>
      this.fillConfirmedInlineMenuCipher(message, port),
  };

  constructor(
    private logService: LogService,
    private cipherService: CipherService,
    private autofillService: AutofillService,
    private authService: AuthService,
    private environmentService: EnvironmentService,
    private domainSettingsService: DomainSettingsService,
    private autofillSettingsService: AutofillSettingsServiceAbstraction,
    private i18nService: I18nService,
    private platformUtilsService: PlatformUtilsService,
    private vaultSettingsService: VaultSettingsService,
    private fido2ActiveRequestManager: Fido2ActiveRequestManager,
    private inlineMenuFieldQualificationService: InlineMenuFieldQualificationService,
    private themeStateService: ThemeStateService,
    private totpService: TotpService,
    private accountService: AccountService,
    private generatorHistoryService: GeneratorHistoryService,
    private generatorService: CredentialGeneratorService,
    private autofillOrchestrator: AutofillOrchestrator,
    private configService: ConfigService,
    /** Publishes the retry queued for after the unlock. */
    private intraprocessMessageSender: IntraprocessMessageSender,
    private messageListener: MessageListener,
    private fillCipherPolicy: FillCipherPolicy,
  ) {
    this.initOverlayEventObservables();
  }

  /**
   * Sets up the extension message listeners and gets the settings for the
   * overlay's visibility and the user's authentication status.
   */
  async init() {
    this.setupExtensionListeners();
    // An item confirmation belongs to one uninterrupted unlocked session.
    combineLatest([this.accountService.activeAccount$, this.authService.activeAccountStatus$])
      .pipe(
        map(([account, status]) =>
          status === AuthenticationStatus.Unlocked ? account?.id : undefined,
        ),
        distinctUntilChanged(),
      )
      .subscribe((userId) => {
        const sender = this.pendingSecondPassword?.port.sender;
        if (sender) {
          this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
        }
        this.unlockedUserId = userId;
        this.pendingMasterPassword = null;
        this.pendingSecondPassword = null;
      });
    const yieldedPassword$ = merge(
      this.generatorService.generate$({
        on$: this.requestGeneratedPassword$,
        account$: this.accountService.activeAccount$.pipe(filter((a): a is Account => a !== null)),
      }),
      this.clearGeneratedPassword$.pipe(map((): null => null)),
    );

    // init() is called exactly once; this guard is a defensive safeguard against
    // unexpected re-entry creating a duplicate subscription.
    if (!this.credentialPipelineSubscription) {
      this.credentialPipelineSubscription = yieldedPassword$
        .pipe(
          concatMap(async (generated) => {
            if (!generated) {
              return "";
            }
            // Track all inline menu credentials — both InlineMenuInit and InlineMenu
            // are shown to the user. InlineMenuInit fires inside handlePortOnConnect,
            // so the password is rendered in the same async turn it is generated.
            try {
              await trackGeneratedCredential(
                this.generatorHistoryService,
                this.accountService.activeAccount$,
                generated,
              );
            } catch (e) {
              this.logService.error(e);
            }
            return generated.credential;
          }),
        )
        .subscribe(this.credential$);
    }
  }

  /**
   * Initializes event observables that handle events which affect the overlay's behavior.
   */
  private initOverlayEventObservables() {
    this.updateOverlayCiphers$
      .pipe(
        throttleTime(100, undefined, { leading: true, trailing: true }),
        switchMap((updateOverlayCiphersParams) =>
          this.handleOverlayCiphersUpdate(updateOverlayCiphersParams),
        ),
      )
      .subscribe();
    this.storeInlineMenuFido2Credentials$
      .pipe(switchMap((tabId) => this.availablePasskeyAuthCredentials$(tabId)))
      .subscribe((credentials) => this.storeInlineMenuFido2Credentials(credentials));
    this.repositionInlineMenu$
      .pipe(
        debounceTime(1000),
        switchMap((sender) => this.repositionInlineMenu(sender)),
      )
      .subscribe();
    this.rebuildSubFrameOffsets$
      .pipe(
        throttleTime(100, undefined, { leading: true, trailing: true }),
        switchMap((sender) => this.rebuildSubFrameOffsets(sender)),
      )
      .subscribe();
    this.addNewVaultItem$
      .pipe(
        debounceTime(100),
        switchMap((addNewItemData) =>
          this.buildCipherAndOpenAddEditVaultItemPopout(addNewItemData),
        ),
      )
      .subscribe();

    // Delayed close of the inline menu
    merge(
      this.startInlineMenuDelayedClose$.pipe(debounceTime(100)),
      this.cancelInlineMenuDelayedClose$,
    )
      .pipe(switchMap((cancelSignal) => this.triggerDelayedInlineMenuClosure(!!cancelSignal)))
      .subscribe();

    // Debounce used to update inline menu position
    merge(
      this.startUpdateInlineMenuPosition$.pipe(debounceTime(150)),
      this.cancelUpdateInlineMenuPosition$,
    )
      .pipe(switchMap((sender) => this.updateInlineMenuPositionAfterRepositionEvent(sender)))
      .subscribe();

    // FadeIn Observable behavior
    merge(this.startInlineMenuFadeIn$.pipe(debounceTime(150)), this.cancelInlineMenuFadeIn$)
      .pipe(switchMap((cancelSignal) => this.triggerInlineMenuFadeIn(!!cancelSignal)))
      .subscribe();

    // Dump targeting rules' cached page details when fill assist becomes
    // disabled, and signal content scripts to drop their own targeting-rules
    // caches so the next page-details collection re-evaluates which strategy
    // to use (targeted vs heuristic). Only act on a `true` -> `false`
    // transition so service-worker cold starts (where the replayed initial
    // value is `false`) don't broadcast.
    this.domainSettingsService.resolvedEnableFillAssist$
      .pipe(
        pairwise(),
        filter(([previous, current]) => previous && !current),
      )
      .subscribe(() => {
        this.clearCachedTargetedPageDetails();
        void this.broadcastTargetingRulesCacheInvalidation();
      });
  }

  /**
   * Removes cached page details for a tab
   * based on the passed tabId.
   *
   * @param tabId - Used to reference the page details of a specific tab
   */
  removePageDetails(tabId: number) {
    if (this.pageDetailsForTab[tabId]) {
      this.pageDetailsForTab[tabId].clear();
      delete this.pageDetailsForTab[tabId];
    }

    if (this.portKeyForTab[tabId]) {
      delete this.portKeyForTab[tabId];
    }

    this.clearGeneratedPassword$.next();
    this.focusedFieldData = null;
  }

  /**
   * Removes cached page-detail entries that were produced by the
   * targeting-rules path.
   */
  private clearCachedTargetedPageDetails() {
    for (const tabIdKey of Object.keys(this.pageDetailsForTab)) {
      const tabId = Number(tabIdKey);
      const frameMap = this.pageDetailsForTab[tabId];
      if (!frameMap) {
        continue;
      }
      for (const [frameId, entry] of frameMap) {
        // `targeted` fields are mutually-exclusive from heuristically-gathered fields
        // and should not appear in the same pageDetails
        if (entry.details?.fields?.some((field) => field.targeted === true)) {
          frameMap.delete(frameId);
        }
      }
      if (frameMap.size === 0) {
        delete this.pageDetailsForTab[tabId];
      }
    }
  }

  /**
   * Notifies all tab content scripts to drop any per-frame targeting-rules
   * cache so the next page-details collection re-evaluates the gate. Tabs
   * without a content script (e.g. chrome:// pages) will silently no-op.
   */
  private async broadcastTargetingRulesCacheInvalidation(): Promise<void> {
    const tabs = await BrowserApi.tabsQuery({});
    for (const tab of tabs) {
      void BrowserApi.tabSendMessage(tab, { command: "clearTargetingRulesCache" });
    }
  }

  /**
   * Updates the inline menu list's ciphers and sends the updated list to the inline menu list iframe.
   * Queries all ciphers for the given url, and sorts them by last used. Will not update the
   * list of ciphers if the extension is not unlocked.
   *
   * @param updateAllCipherTypes - Identifies credit card and identity cipher types should also be updated
   * @param refocusField - Identifies whether the most recently focused field should be refocused
   */
  async updateOverlayCiphers(updateAllCipherTypes = true, refocusField = false) {
    const authStatus = await firstValueFrom(this.authService.activeAccountStatus$);
    if (authStatus === AuthenticationStatus.Unlocked) {
      this.inlineMenuCiphers = new Map();
      this.updateOverlayCiphers$.next({ updateAllCipherTypes, refocusField });
    }
  }

  /**
   * Handles a throttled update of the inline menu ciphers, acting on the emission of a value from
   * an observable. Will update on the first and last emissions within a 100ms time frame.
   *
   * @param updateAllCipherTypes - Identifies credit card and identity cipher types should also be updated
   * @param refocusField - Identifies whether the most recently focused field should be refocused
   */
  async handleOverlayCiphersUpdate({
    updateAllCipherTypes,
    refocusField,
  }: UpdateOverlayCiphersParams) {
    const currentTab = await BrowserApi.getTabFromCurrentWindowId();

    if (
      this.focusedFieldData &&
      this.focusedFieldData.tabId !== null &&
      this.focusedFieldData.tabId !== undefined &&
      currentTab?.id !== this.focusedFieldData.tabId
    ) {
      const focusedFieldTab = await BrowserApi.getTab(this.focusedFieldData.tabId);
      if (focusedFieldTab) {
        this.closeInlineMenu({ tab: focusedFieldTab }, { forceCloseInlineMenu: true });
      }
    }

    if (!currentTab || !currentTab.url?.startsWith("http")) {
      if (updateAllCipherTypes) {
        this.cardAndIdentityCiphers = null;
      }
      return;
    }

    const tabId = currentTab.id;
    const request =
      tabId !== null && tabId !== undefined
        ? this.fido2ActiveRequestManager.getActiveRequest(tabId)
        : null;
    if (request) {
      request.subject.next({ type: Fido2ActiveRequestEvents.Refresh });
    }

    this.inlineMenuFido2Credentials.clear();
    if (tabId !== null && tabId !== undefined) {
      this.storeInlineMenuFido2Credentials$.next(tabId);
    }

    const ciphersViews = await this.getCipherViews(currentTab, updateAllCipherTypes);
    for (let cipherIndex = 0; cipherIndex < ciphersViews.length; cipherIndex++) {
      this.inlineMenuCiphers.set(`inline-menu-cipher-${cipherIndex}`, ciphersViews[cipherIndex]);
    }

    await this.updateInlineMenuListCiphers(currentTab);

    if (refocusField) {
      await BrowserApi.tabSendMessage(currentTab, { command: "focusMostRecentlyFocusedField" });
    }
  }

  /**
   * Updates the inline menu list's ciphers and sends the updated list to the inline menu list iframe.
   *
   * @param tab - The current tab
   */
  private async updateInlineMenuListCiphers(tab: chrome.tabs.Tab) {
    const ciphers = await this.getInlineMenuCipherData();
    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuListCiphers",
      ciphers,
      showInlineMenuAccountCreation: this.shouldShowInlineMenuAccountCreation(),
      otherSitesHeading: this.inlineMenuOtherSitesHeading,
      inlineMenuFilterIsActive: this.inlineMenuFilterIsActive,
      focusedFieldHasValue: await this.checkFocusedFieldHasValue(tab),
      searchEnabled: this.isInlineMenuSearchEnabled(),
      searchEmptyMessage: this.getInlineMenuSearchEmptyMessage(tab),
    });
  }

  /**
   * Gets the decrypted ciphers within a user's vault based on the current tab's URL.
   *
   * @param currentTab - The current tab
   * @param updateAllCipherTypes - Identifies credit card and identity cipher types should also be updated
   */
  private async getCipherViews(
    currentTab: chrome.tabs.Tab,
    updateAllCipherTypes: boolean,
  ): Promise<CipherView[]> {
    const activeUserId = await firstValueFrom(
      this.accountService.activeAccount$.pipe(getOptionalUserId),
    );
    if (!activeUserId) {
      return [];
    }

    if (updateAllCipherTypes || !this.cardAndIdentityCiphers) {
      return this.getAllCipherTypeViews(currentTab, activeUserId);
    }

    const cipherViews = await this.rankInlineMenuCiphers(
      await this.fillCipherPolicy.ciphersForUrl(
        currentTab.url || "",
        activeUserId,
        CipherUse.UserFill,
      ),
      currentTab.url || "",
    );

    return this.cardAndIdentityCiphers
      ? cipherViews.concat(...this.cardAndIdentityCiphers)
      : cipherViews;
  }

  /**
   * Queries all cipher types from the user's vault returns them sorted by last used.
   *
   * @param currentTab - The current tab
   * @param userId - The active user id
   */
  private async getAllCipherTypeViews(
    currentTab: chrome.tabs.Tab,
    userId: UserId,
  ): Promise<CipherView[]> {
    if (!this.cardAndIdentityCiphers) {
      this.cardAndIdentityCiphers = new Set([]);
    }

    this.cardAndIdentityCiphers.clear();
    const cipherViews = await this.rankInlineMenuCiphers(
      await this.fillCipherPolicy.ciphersForUrl(currentTab.url || "", userId, CipherUse.UserFill, {
        includeOtherTypes: [CipherType.Card, CipherType.Identity, CipherType.SshKey],
      }),
      currentTab.url || "",
    );

    if (!this.cardAndIdentityCiphers) {
      return cipherViews;
    }

    for (let cipherIndex = 0; cipherIndex < cipherViews.length; cipherIndex++) {
      const cipherView = cipherViews[cipherIndex];
      if (
        !this.cardAndIdentityCiphers.has(cipherView) &&
        nonLoginInlineCipherType.includes(cipherView.type)
      ) {
        this.cardAndIdentityCiphers.add(cipherView);
      }
    }

    if (!this.cardAndIdentityCiphers?.size) {
      this.cardAndIdentityCiphers = null;
    }

    return cipherViews;
  }

  /**
   * Orders the page's ciphers for the inline menu: ciphers saved for this site first, then a parent
   * domain, then an equivalent domain, then other subdomains of the same domain (rank 4, listed
   * under the "Other example.com sites" heading). Last used, then name, within a rank.
   *
   * @param ciphers - The ciphers that match the page
   * @param pageUrl - The page URL
   */
  private async rankInlineMenuCiphers(
    ciphers: CipherView[],
    pageUrl: string,
  ): Promise<CipherView[]> {
    const [equivalentDomains, defaultMatch] = await Promise.all([
      firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(pageUrl)),
      firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
    ]);
    for (const cipher of ciphers) {
      this.inlineMenuCipherRanks.set(
        cipher,
        rankCipherDetailForUrl(cipher, pageUrl, { equivalentDomains, defaultMatch }),
      );
    }
    const domain = headingDomainForUrl(pageUrl);
    this.inlineMenuOtherSitesHeading = domain
      ? this.i18nService.t(otherSitesHeadingKey(pageUrl), domain)
      : undefined;

    return sortByCipherUrlRank(
      ciphers.sort((a, b) => this.cipherService.sortCiphersByLastUsedThenName(a, b)),
      (cipher) => this.inlineMenuCipherRanks.get(cipher)?.rank ?? CipherUrlRank.ThisSite,
    );
  }

  /**
   * Strips out unnecessary data from the ciphers and returns an array of
   * objects that contain the cipher data needed for the inline menu list.
   */
  private async getInlineMenuCipherData(): Promise<InlineMenuCipherData[]> {
    const [showFavicons, env] = await Promise.all([
      firstValueFrom(this.domainSettingsService.showFavicons$),
      firstValueFrom(this.environmentService.environment$),
    ]);
    const iconsServerUrl: string | null = env.getIconsUrl() ?? null;
    const requested = this.requestedPasskeys;
    if (requested) {
      // An RP match permits a passkey assertion only. Keep these rows out of the password map.
      this.inlineMenuFilterIsActive = false;
      const rows = await this.buildInlineMenuCiphers([...requested], showFavicons, iconsServerUrl);
      this.currentInlineMenuCiphersCount = rows.length;
      return rows;
    }
    const unfilteredInlineMenuCiphersArray = Array.from(this.inlineMenuCiphers);
    const inlineMenuCiphersArray = await this.filterInlineMenuCiphersByFieldValue(
      unfilteredInlineMenuCiphersArray,
    );
    let inlineMenuCipherData: InlineMenuCipherData[];

    if (this.shouldShowInlineMenuAccountCreation()) {
      inlineMenuCipherData = await this.buildInlineMenuAccountCreationCiphers(
        inlineMenuCiphersArray,
        true,
        iconsServerUrl,
      );
    } else {
      inlineMenuCipherData = await this.buildInlineMenuCiphers(
        inlineMenuCiphersArray,
        showFavicons,
        iconsServerUrl,
      );
    }

    // A filtered list that matches nothing still offers "Show all items", so the menu remains populated.
    this.currentInlineMenuCiphersCount = this.inlineMenuFilterIsActive
      ? unfilteredInlineMenuCiphersArray.length
      : inlineMenuCipherData.length;
    return inlineMenuCipherData;
  }

  /**
   * Narrows the page-matched ciphers by the value entered in the focused username/email field,
   * when filtering applies to the focused field. Never adds ciphers to the list. Sets
   * `inlineMenuFilterIsActive` to indicate whether the returned list is filtered.
   *
   * @param inlineMenuCiphersArray - The page-matched inline menu ciphers
   */
  private async filterInlineMenuCiphersByFieldValue(
    inlineMenuCiphersArray: [string, CipherView][],
  ): Promise<[string, CipherView][]> {
    this.inlineMenuFilterIsActive = false;

    if (
      !this.focusedFieldValue.trim() ||
      !inlineMenuCiphersArray.length ||
      this.showAllInlineMenuItems ||
      this.focusedFieldData?.inlineMenuFillType !== CipherType.Login ||
      this.shouldShowInlineMenuAccountCreation() ||
      !(await this.getFilterInlineMenuSettingValue())
    ) {
      return inlineMenuCiphersArray;
    }

    const filteredCiphersArray = filterInlineMenuCiphersByEnteredValue(
      inlineMenuCiphersArray,
      this.focusedFieldValue,
      this.i18nService.translationLocale,
    );

    if (!filteredCiphersArray) {
      return inlineMenuCiphersArray;
    }

    this.inlineMenuFilterIsActive = true;
    return filteredCiphersArray;
  }

  /**
   * Gets the setting that enables filtering the inline menu ciphers by the focused field's value.
   */
  private async getFilterInlineMenuSettingValue(): Promise<boolean> {
    return (
      (await firstValueFrom(this.autofillSettingsService.filterInlineMenuByFieldValue$)) === true
    );
  }

  /**
   * Stores the value of the focused username/email field and, when the inline menu list
   * is open, refreshes it so it reflects the filtered ciphers. The value is stored even when
   * the list is closed so a list opened later is filtered by the current value.
   *
   * @param focusedFieldValue - The current value of the focused field
   * @param sender - The sender of the extension message
   */
  private async updateFocusedFieldValue(
    { focusedFieldValue }: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!sender.tab || !this.senderFrameHasFocusedField(sender)) {
      return;
    }

    const previousFocusedFieldValue = this.focusedFieldValue;
    this.focusedFieldValue = this.toFieldValueString(focusedFieldValue);
    if (this.focusedFieldValue !== previousFocusedFieldValue) {
      // "Show all items" only applies to the value that was filtered when it was chosen.
      this.showAllInlineMenuItems = false;
    }

    if (this.inlineMenuListPort) {
      await this.updateInlineMenuListCiphers(sender.tab);
    }
  }

  /**
   * Content script messages are not type-checked at runtime, so only strings are accepted.
   */
  private toFieldValueString(fieldValue: unknown): string {
    return typeof fieldValue === "string" ? fieldValue : "";
  }

  /**
   * Displays the unfiltered ciphers in the inline menu list until a different field is focused.
   *
   * @param port - The inline menu list port that sent the message
   */
  private async showAllItemsInInlineMenu(port: chrome.runtime.Port) {
    if (!port.sender?.tab) {
      return;
    }

    this.showAllInlineMenuItems = true;
    await this.updateInlineMenuListCiphers(port.sender.tab);
  }

  /**
   * Whether the inline menu list offers whole-vault search for the focused field: login, card and
   * identity fields. The list leaves it out of the locked, generator and save views, and shows it on
   * card and identity fields only when the list is long.
   */
  private isInlineMenuSearchEnabled(): boolean {
    return !this.requestedPasskeys && this.getInlineMenuSearchCipherTypes().length > 0;
  }

  /**
   * The cipher types a search may return for the focused field.
   */
  private getInlineMenuSearchCipherTypes(): CipherType[] {
    if (this.focusedFieldMatchesFillType(CipherType.Login)) {
      return [CipherType.Login];
    }
    if (this.focusedFieldMatchesFillType(CipherType.Card)) {
      return [CipherType.Card];
    }
    if (this.focusedFieldMatchesFillType(CipherType.Identity)) {
      return [CipherType.Identity];
    }
    return [];
  }

  /**
   * "No saved logins for example.com", the empty state line under the search box.
   *
   * @param tab - The tab of the focused field
   */
  private getInlineMenuSearchEmptyMessage(tab: chrome.tabs.Tab | undefined): string | undefined {
    const host = pageHostForDisplay(tab?.url);
    return host ? this.i18nService.t("inlineMenuNoSavedLoginsForHost", host) : undefined;
  }

  /**
   * Searches the whole vault for the inline menu list and posts the results back to it. A blank
   * query returns suggestions: the page matches, then the items saved on the page's domain. The
   * results are limited to the focused field's cipher type and kept in their own map.
   *
   * @param message - The search query and its request id
   * @param port - The inline menu list port that sent the message
   */
  private async searchInlineMenuCiphers(
    { query, requestId }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    if (
      !sender?.tab?.url ||
      !this.senderTabHasFocusedField(sender) ||
      typeof query !== "string" ||
      query.length > INLINE_MENU_SEARCH_MAX_QUERY_LENGTH ||
      typeof requestId !== "number" ||
      requestId <= this.latestInlineMenuSearchRequestId
    ) {
      return;
    }
    this.latestInlineMenuSearchRequestId = requestId;

    const types = this.getInlineMenuSearchCipherTypes();
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getOptionalUserId));
    if (
      !types.length ||
      !userId ||
      (await this.getAuthStatus()) !== AuthenticationStatus.Unlocked
    ) {
      return;
    }

    const pageUrl = sender.tab.url;
    const pageCiphers = Array.from(this.inlineMenuCiphers.values());
    const pageCipherById = new Map(pageCiphers.map((cipher) => [cipher.id, cipher]));
    const listViews: readonly CipherViewLike[] =
      (await firstValueFrom(
        this.cipherService.cipherListViews$(userId).pipe(filter((views) => views != null)),
      )) ?? [];
    const { ids, hasMore } = searchCiphersForInlineMenu(listViews, query, {
      types,
      requireTotp: types[0] === CipherType.Login && this.isTotpFieldForCurrentField(),
      pageMatchIds: Array.from(pageCipherById.keys()),
      pageDomain: Utils.getDomain(pageUrl),
      compare: (a, b) => this.cipherService.sortCiphersByLastUsedThenName(a, b),
    });

    const idsToDecrypt = ids.filter((id) => !pageCipherById.has(id));
    const decrypted = idsToDecrypt.length
      ? await this.fillCipherPolicy.ciphersForIds(userId, idsToDecrypt, CipherUse.UserFill)
      : [];
    const decryptedById = new Map(decrypted.map((cipher) => [cipher.id, cipher]));
    if (requestId !== this.latestInlineMenuSearchRequestId) {
      return;
    }

    const [showFavicons, env] = await Promise.all([
      firstValueFrom(this.domainSettingsService.showFavicons$),
      firstValueFrom(this.environmentService.environment$),
    ]);
    const iconsServerUrl: string | null = env.getIconsUrl() ?? null;
    const sequence = ++this.inlineMenuSearchSequence;
    const searchCiphers = new Map<string, CipherView>();
    const ciphers: InlineMenuCipherData[] = [];
    for (const id of ids) {
      const cipher = pageCipherById.get(id) ?? decryptedById.get(id);
      if (!cipher || !this.isFillableInlineMenuSearchCipher(cipher)) {
        continue;
      }

      const inlineMenuCipherId = `inline-menu-search-${sequence}-${ciphers.length}`;
      const pageMatch =
        pageCipherById.has(id) || (await this.inlineMenuCipherMatchesPage(cipher, pageUrl));
      const cipherData = await this.buildCipherData({
        inlineMenuCipherId,
        cipher,
        iconsServerUrl,
        showFavicons,
      });
      cipherData.searchResult = pageMatch
        ? { pageMatch }
        : { pageMatch, savedHost: savedHostForCipher(cipher) };
      searchCiphers.set(inlineMenuCipherId, cipher);
      ciphers.push(cipherData);
    }

    if (requestId !== this.latestInlineMenuSearchRequestId) {
      return;
    }
    this.inlineMenuSearchCiphers = searchCiphers;
    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuListSearchResults",
      requestId,
      ciphers,
      hasMore: hasMore || ids.length > INLINE_MENU_SEARCH_LIMIT,
    });
  }

  /**
   * Whether a search result can be filled into the focused field: not deleted or archived, not
   * empty, and of the field's type. Passkey-only logins are left out.
   *
   * @param cipher - The decrypted search result
   */
  private isFillableInlineMenuSearchCipher(cipher: CipherView): boolean {
    if (cipher.isDeleted || cipher.isArchived || !this.focusedFieldMatchesFillType(cipher.type)) {
      return false;
    }

    switch (cipher.type) {
      case CipherType.Login:
        return !areKeyValuesNull(cipher.login, ["username", "password", "totp"]);
      case CipherType.Card:
        // A locked card's number and code are empty until the second password unlocks them.
        return (
          lockedCardEnvelope(cipher) != null || (!!cipher.card && !areKeyValuesNull(cipher.card))
        );
      case CipherType.Identity:
        return !areKeyValuesNull(cipher.identity);
      default:
        return false;
    }
  }

  /**
   * Whether the cipher matches the page by its own URIs, under the user's match settings. Cards
   * and identities are not bound to a website, so they always match.
   *
   * @param cipher - The cipher to check
   * @param pageUrl - The URL of the page
   */
  private async inlineMenuCipherMatchesPage(cipher: CipherView, pageUrl: string) {
    if (cipher.type !== CipherType.Login) {
      return true;
    }

    const [equivalentDomains, defaultMatch] = await Promise.all([
      firstValueFrom(this.domainSettingsService.getUrlEquivalentDomains(pageUrl)),
      firstValueFrom(this.domainSettingsService.resolvedDefaultUriMatchStrategy$),
    ]);
    return cipher.login.matchesUri(pageUrl, new Set(equivalentDomains), defaultMatch);
  }

  /**
   * The URL of the frame that holds the focused field: the tab URL for the top frame.
   *
   * @param tab - The tab of the focused field
   */
  private async getFocusedFieldFrameUrl(tab: chrome.tabs.Tab): Promise<string | undefined> {
    const frameId = this.focusedFieldData?.frameId ?? 0;
    if (frameId === 0 || tab.id == null) {
      return tab.url;
    }

    const frame = await BrowserApi.getFrameDetails({ tabId: tab.id, frameId }).catch(
      (): undefined => undefined,
    );
    return frame?.url;
  }

  /**
   * Asks the inline menu list to confirm a search result that does not match the page. The
   * background records the request; only a later {@link fillConfirmedInlineMenuCipher} for the
   * same item, at least 400ms after the panel was shown and on the same page, fills it.
   *
   * @param message - Carries the inline menu id of the search result
   * @param port - The inline menu list port that sent the message
   */
  private async requestInlineMenuFillConfirmation(
    { inlineMenuCipherId }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    this.pendingInlineMenuFillConfirmation = null;
    if (!inlineMenuCipherId || !sender?.tab?.url || !this.senderTabHasFocusedField(sender)) {
      return;
    }
    const tab = sender.tab;
    const tabUrl = sender.tab.url;
    const cipher = this.inlineMenuSearchCiphers.get(inlineMenuCipherId);
    if (!cipher || tab.id == null || (await this.inlineMenuCipherMatchesPage(cipher, tabUrl))) {
      return;
    }

    const frameId = this.focusedFieldData?.frameId ?? 0;
    const frameUrl = await this.getFocusedFieldFrameUrl(tab);
    const frameOrigin = pageOriginForUri(frameUrl);
    if (!frameUrl || !frameOrigin) {
      return;
    }

    let blockedReason: InlineMenuFillBlockedReason | undefined;
    if (frameId !== 0 && frameOrigin !== pageOriginForUri(tabUrl)) {
      blockedReason = InlineMenuFillBlockedReason.CrossOriginFrame;
    } else if (cipher.reprompt !== CipherRepromptType.None) {
      blockedReason = InlineMenuFillBlockedReason.Reprompt;
    }
    const canSaveUri = cipher.type === CipherType.Login && cipher.edit && !cipher.isDeleted;
    const savedHost = savedHostForCipher(cipher);

    this.pendingInlineMenuFillConfirmation = {
      inlineMenuCipherId,
      cipherId: cipher.id,
      tabId: tab.id,
      tabUrl,
      frameId,
      frameUrl,
      createdAt: Date.now(),
      canSaveUri,
      blockedReason,
    };
    this.postMessageToPort(this.inlineMenuListPort, {
      command: "showAutofillInlineMenuFillConfirmation",
      inlineMenuCipherId,
      title: this.i18nService.t("inlineMenuFillOnHost", pageHostForDisplay(frameUrl) ?? frameUrl),
      savedFor: savedHost
        ? this.i18nService.t("inlineMenuSavedForHost", savedHost)
        : this.i18nService.t("inlineMenuNoWebsiteSaved"),
      canSaveUri,
      blockedReason,
    });
  }

  /**
   * Fills a search result the user confirmed in the inline menu, after saving the page origin to
   * it when asked. Refuses unless it answers the confirmation the background last showed: the same
   * item, shown at least 400ms ago, not blocked, with the tab and frame still on the same page.
   *
   * @param message - Carries the inline menu id and whether to save the page origin
   * @param port - The inline menu list port that sent the message
   */
  private async fillConfirmedInlineMenuCipher(
    { inlineMenuCipherId, saveUri }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    const pending = this.pendingInlineMenuFillConfirmation;
    if (!pending || !sender || !this.senderHasValidTab(sender)) {
      return;
    }
    const tab = sender.tab;
    const age = Date.now() - pending.createdAt;
    const cipher = inlineMenuCipherId
      ? this.inlineMenuSearchCiphers.get(inlineMenuCipherId)
      : undefined;
    if (
      pending.inlineMenuCipherId !== inlineMenuCipherId ||
      age < INLINE_MENU_FILL_CONFIRMATION_GUARD_MS ||
      age > INLINE_MENU_FILL_CONFIRMATION_TTL_MS ||
      pending.blockedReason ||
      !cipher ||
      cipher.id !== pending.cipherId ||
      tab.id !== pending.tabId ||
      tab.url !== pending.tabUrl ||
      !this.senderTabHasFocusedField(sender) ||
      (this.focusedFieldData?.frameId ?? 0) !== pending.frameId
    ) {
      return;
    }
    // Single use: a second confirmation needs a new panel.
    this.pendingInlineMenuFillConfirmation = null;

    if ((await this.getFocusedFieldFrameUrl(tab)) !== pending.frameUrl) {
      return;
    }

    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getOptionalUserId));
    let savedUri = false;
    if (saveUri === true && pending.canSaveUri && userId) {
      savedUri = await this.addPageOriginToCipher(cipher, pending.frameUrl, userId);
    }

    await this.autofillOrchestrator.collectPageDetails(tab, pending.frameId);
    const frameDetails = this.pageDetailsForTab[tab.id]?.get(pending.frameId);
    if (!frameDetails) {
      return;
    }

    const result = await this.autofillOrchestrator.fillCipher({
      tab,
      cipher,
      pageDetails: [frameDetails],
      fillNewPassword: true,
      allowTotpAutofill: true,
      focusedFieldForm: this.focusedFieldData?.focusedFieldForm,
      focusedFieldOpid: this.focusedFieldData?.focusedFieldOpid,
      inlineMenuFillType: this.focusedFieldData?.inlineMenuFillType,
    });
    if (didFillOccur(result) && shouldAutoCopyTotp(result)) {
      this.platformUtilsService.copyToClipboard(result.totp);
    }
    if (savedUri) {
      await this.updateOverlayCiphers(false);
    }
  }

  /**
   * Adds the page origin (scheme://host[:port]) to a login as a new URI with the default match
   * detection, and saves the login. Does nothing when the login already has that URI.
   *
   * @param cipher - The login to update; its view is changed in place
   * @param pageUrl - The URL of the page the login is filled on
   * @param userId - The active user
   * @returns Whether the login now holds the origin
   */
  private async addPageOriginToCipher(
    cipher: CipherView,
    pageUrl: string,
    userId: UserId,
  ): Promise<boolean> {
    const origin = pageOriginForUri(pageUrl);
    if (!origin || cipher.type !== CipherType.Login) {
      return false;
    }

    cipher.login.uris ??= [];
    if (cipher.login.uris.some((loginUri) => loginUri.uri === origin)) {
      return true;
    }

    const loginUri = new LoginUriView();
    loginUri.uri = origin;
    cipher.login.uris.push(loginUri);
    try {
      await this.cipherService.updateWithServer(cipher, userId);
      return true;
    } catch {
      cipher.login.uris = cipher.login.uris.filter((uri) => uri !== loginUri);
      this.logService.error(
        "Failed to save the website to the item filled from inline menu search",
      );
      return false;
    }
  }

  /**
   * Builds the inline menu ciphers for a form field that is meant for account creation.
   *
   * @param inlineMenuCiphersArray - Array of inline menu ciphers
   * @param showFavicons - Identifies whether favicons should be shown
   */
  private async buildInlineMenuAccountCreationCiphers(
    inlineMenuCiphersArray: [string, CipherView][],
    showFavicons: boolean,
    iconsServerUrl: string | null,
  ) {
    const inlineMenuCipherData: InlineMenuCipherData[] = [];
    const accountCreationLoginCiphers: InlineMenuCipherData[] = [];

    for (let cipherIndex = 0; cipherIndex < inlineMenuCiphersArray.length; cipherIndex++) {
      const [inlineMenuCipherId, cipher] = inlineMenuCiphersArray[cipherIndex];

      if (cipher.type === CipherType.Login) {
        accountCreationLoginCiphers.push(
          await this.buildCipherData({
            inlineMenuCipherId,
            cipher,
            iconsServerUrl,
            showFavicons,
            showInlineMenuAccountCreation: true,
          }),
        );
        continue;
      }

      if (cipher.type !== CipherType.Identity || !this.focusedFieldData?.accountCreationFieldType) {
        continue;
      }

      const identity = this.getIdentityCipherData(cipher, true);
      if (!identity?.username) {
        continue;
      }

      inlineMenuCipherData.push(
        await this.buildCipherData({
          inlineMenuCipherId,
          cipher,
          iconsServerUrl,
          showFavicons,
          showInlineMenuAccountCreation: true,
          identityData: identity,
        }),
      );
    }

    if (accountCreationLoginCiphers.length) {
      return inlineMenuCipherData.concat(accountCreationLoginCiphers);
    }

    return inlineMenuCipherData;
  }

  /**
   * Builds the inline menu ciphers for a form field that is not meant for account creation.
   *
   * @param inlineMenuCiphersArray - Array of inline menu ciphers
   * @param showFavicons - Identifies whether favicons should be shown
   */
  private async buildInlineMenuCiphers(
    inlineMenuCiphersArray: [string, CipherView][],
    showFavicons: boolean,
    iconsServerUrl: string | null,
  ) {
    const inlineMenuCipherData: InlineMenuCipherData[] = [];
    const passkeyCipherData: InlineMenuCipherData[] = [];
    const passkeysOnly = !!this.requestedPasskeys;
    const domainExclusions = await this.getExcludedDomains();
    let domainExclusionsSet: Set<string> | null = null;
    if (domainExclusions) {
      domainExclusionsSet = new Set(Object.keys(domainExclusions));
    }
    const passkeysEnabled = await firstValueFrom(this.vaultSettingsService.enablePasskeys$);

    for (let cipherIndex = 0; cipherIndex < inlineMenuCiphersArray.length; cipherIndex++) {
      const [inlineMenuCipherId, cipher] = inlineMenuCiphersArray[cipherIndex];

      switch (cipher.type) {
        case CipherType.Card:
          // A locked card's number and code are empty until the second password unlocks them.
          if (
            (!cipher.card || areKeyValuesNull(cipher.card)) &&
            lockedCardEnvelope(cipher) == null
          ) {
            continue;
          }
          break;

        case CipherType.Identity:
          if (areKeyValuesNull(cipher.identity)) {
            continue;
          }
          break;

        case CipherType.Login:
          if (
            areKeyValuesNull(cipher.login, ["username", "password", "totp", "fido2Credentials"])
          ) {
            continue;
          }
          break;

        case CipherType.SshKey:
          if (areKeyValuesNull(cipher.sshKey, ["publicKey"])) {
            continue;
          }
          break;
      }
      if (!passkeysOnly && !this.focusedFieldMatchesFillType(cipher.type)) {
        continue;
      }

      if (!passkeysEnabled || !(await this.showCipherAsPasskey(cipher, domainExclusionsSet))) {
        if (passkeysOnly) {
          continue;
        }
        inlineMenuCipherData.push(
          await this.buildCipherData({ inlineMenuCipherId, cipher, iconsServerUrl, showFavicons }),
        );
        continue;
      }

      passkeyCipherData.push(
        await this.buildCipherData({
          inlineMenuCipherId,
          cipher,
          iconsServerUrl,
          showFavicons,
          hasPasskey: true,
        }),
      );

      if (!passkeysOnly && cipher.login?.password && cipher.login.username) {
        inlineMenuCipherData.push(
          await this.buildCipherData({ inlineMenuCipherId, cipher, iconsServerUrl, showFavicons }),
        );
      }
    }

    return passkeyCipherData.concat(inlineMenuCipherData);
  }

  /**
   * Identifies whether we should show the cipher as a passkey in the inline menu list.
   *
   * @param cipher - The cipher to check
   * @param domainExclusions - The domain exclusions to check against
   */
  private async showCipherAsPasskey(
    cipher: CipherView,
    domainExclusions: Set<string> | null,
  ): Promise<boolean> {
    const focusedTabId = this.focusedFieldData?.tabId;
    // The page asked for a passkey outright: the list is the place to choose it, whatever the
    // field says about passkeys.
    const requested = focusedTabId != null && this.passkeyRequestTabs.has(focusedTabId);
    if (
      cipher.type !== CipherType.Login ||
      !(
        this.focusedFieldData?.showPasskeys ||
        this.focusedFieldData?.canStartPasskeySignIn ||
        requested
      )
    ) {
      return false;
    }

    const fido2Credentials = cipher.login.fido2Credentials;
    if (!fido2Credentials?.length) {
      return false;
    }

    const credentialId = fido2Credentials[0].credentialId;
    const rpId = fido2Credentials[0].rpId;
    if (rpId === null || rpId === undefined || typeof rpId !== "string" || rpId === "") {
      return false;
    }
    const rpIdStr: string = rpId;
    const parsedRpId = parse(rpIdStr, { allowPrivateDomains: true });
    const domain = parsedRpId.domain;
    if (domain !== null && domain !== undefined && domainExclusions?.has(domain)) {
      return false;
    }

    if (credentialId === null || credentialId === undefined) {
      return false;
    }
    if (requested) {
      return (
        this.fido2ActiveRequestManager
          .getActiveRequest(focusedTabId)
          ?.credentials.some((c) => c.credentialId === credentialId) ?? false
      );
    }
    if (this.inlineMenuFido2Credentials.has(credentialId)) {
      return true;
    }

    // No request is waiting. The passkey is still offered when the page has a passkey sign-in of
    // its own to start, and the passkey belongs to this site.
    if (!this.focusedFieldData?.canStartPasskeySignIn || focusedTabId == null) {
      return false;
    }
    const pageUrl = (await BrowserApi.getTab(focusedTabId))?.url;
    if (!pageUrl) {
      return false;
    }
    try {
      return await isValidRpId(rpIdStr, new URL(pageUrl).origin);
    } catch {
      return false;
    }
  }

  /**
   * When focused field data contains account creation field type of totp
   * and there are totp fields in the current frame for page details return true
   *
   * @returns boolean
   */
  private isTotpFieldForCurrentField(): boolean {
    if (!this.focusedFieldData) {
      return false;
    }
    const totpFields = this.getTotpFields();
    if (!totpFields) {
      return false;
    }
    return (
      totpFields.length > 0 &&
      this.focusedFieldData?.accountCreationFieldType === InlineMenuAccountCreationFieldType.Totp
    );
  }

  /**
   * Builds the cipher data for the inline menu list.
   *
   * @param inlineMenuCipherId - The ID of the inline menu cipher
   * @param cipher - The cipher to build data for
   * @param showFavicons - Identifies whether favicons should be shown
   * @param showInlineMenuAccountCreation - Identifies whether the inline menu is for account creation
   * @param hasPasskey - Identifies whether the cipher has a FIDO2 credential
   * @param identityData - Pre-created identity data
   */
  private async buildCipherData({
    inlineMenuCipherId,
    cipher,
    iconsServerUrl,
    showFavicons,
    showInlineMenuAccountCreation,
    hasPasskey,
    identityData,
  }: BuildCipherDataParams): Promise<InlineMenuCipherData> {
    // Cards and identities have their own field-specific inline subtitles below.
    const { name, subtitle } = cipherLabel(
      {
        name: cipher.name,
        type: cipher.type,
        login: cipher.type === CipherType.Login ? cipher.login : null,
        hasPassword: !!cipher.login?.password,
      },
      (key) => this.i18nService.t(key),
    );
    const inlineMenuData: InlineMenuCipherData = {
      id: inlineMenuCipherId,
      name,
      type: cipher.type,
      reprompt: cipher.reprompt,
      favorite: cipher.favorite,
      icon: buildCipherIcon(iconsServerUrl, cipher, showFavicons ?? false),
      accountCreationFieldType: this.focusedFieldData?.accountCreationFieldType,
    };

    if (cipher.type === CipherType.Login) {
      const totpResponse = cipher.login?.totp
        ? await firstValueFrom(this.totpService.getCode$(cipher.login.totp))
        : undefined;

      const fido2Cred = cipher.login.fido2Credentials?.[0];
      inlineMenuData.login = {
        username: subtitle || undefined,
        totp: totpResponse?.code,
        totpField: this.isTotpFieldForCurrentField(),
        totpCodeTimeInterval: totpResponse?.period,
        passkey:
          hasPasskey && fido2Cred
            ? { rpName: fido2Cred.rpName || fido2Cred.rpId, userName: fido2Cred.userName ?? "" }
            : null,
      };
      const rank = this.inlineMenuCipherRanks.get(cipher);
      if (
        !hasPasskey &&
        !showInlineMenuAccountCreation &&
        rank?.rank === CipherUrlRank.OtherSubdomain
      ) {
        inlineMenuData.login.otherSite = { host: rank.host };
      }
      return inlineMenuData;
    }

    if (cipher.type === CipherType.Card) {
      inlineMenuData.card = cardSubtitle(cipher);
      return inlineMenuData;
    }

    if (cipher.type === CipherType.SshKey) {
      return inlineMenuData;
    }

    inlineMenuData.identity =
      identityData || this.getIdentityCipherData(cipher, showInlineMenuAccountCreation);
    return inlineMenuData;
  }

  /**
   * Gets the identity data for a cipher based on whether the inline menu is for account creation.
   *
   * @param cipher - The cipher to get the identity data for
   * @param showInlineMenuAccountCreation - Identifies whether the inline menu is for account creation
   */
  private getIdentityCipherData(
    cipher: CipherView,
    showInlineMenuAccountCreation: boolean = false,
  ): { fullName: string; username?: string } {
    const { firstName, lastName } = cipher.identity;

    let fullName = "";
    if (firstName) {
      fullName += firstName;
    }

    if (lastName) {
      fullName += ` ${lastName}`;
      fullName = fullName.trim();
    }

    if (
      !showInlineMenuAccountCreation ||
      !this.focusedFieldData?.accountCreationFieldType ||
      this.focusedFieldMatchesAccountCreationType(InlineMenuAccountCreationFieldType.Password)
    ) {
      return { fullName };
    }

    return {
      fullName,
      username: this.focusedFieldMatchesAccountCreationType(
        InlineMenuAccountCreationFieldType.Email,
      )
        ? cipher.identity.email
        : cipher.identity.username,
    };
  }

  /**
   * Validates whether the currently focused field has an account
   * creation field type that matches the provided field type.
   *
   * @param fieldType - The field type to validate against
   */
  private focusedFieldMatchesAccountCreationType(fieldType: InlineMenuAccountCreationFieldTypes) {
    return this.focusedFieldData?.accountCreationFieldType === fieldType;
  }

  /**
   * Validates whether the most recently focused field has a fill
   * type value that matches the provided fill type.
   *
   * @param fillType - The fill type to validate against
   * @param focusedFieldData - Optional focused field data to validate against
   */
  private focusedFieldMatchesFillType(
    fillType: InlineMenuFillType,
    focusedFieldData?: FocusedFieldData,
  ) {
    const focusedFieldFillType = focusedFieldData
      ? focusedFieldData.inlineMenuFillType
      : this.focusedFieldData?.inlineMenuFillType;

    // When updating the current password for a field, it should fill with a login cipher
    if (
      focusedFieldFillType === InlineMenuFillTypes.CurrentPasswordUpdate &&
      fillType === CipherType.Login
    ) {
      return true;
    }

    return focusedFieldFillType === fillType;
  }

  /**
   * Identifies whether the inline menu is being shown on an account creation field.
   */
  private shouldShowInlineMenuAccountCreation(): boolean {
    if (this.requestedPasskeys) {
      return false;
    }
    if (this.focusedFieldMatchesFillType(InlineMenuFillTypes.AccountCreationUsername)) {
      return true;
    }

    if (!this.focusedFieldMatchesFillType(CipherType.Login)) {
      return false;
    }

    if (this.cardAndIdentityCiphers) {
      return this.inlineMenuCiphers.size === this.cardAndIdentityCiphers.size;
    }

    return this.inlineMenuCiphers.size === 0;
  }

  /**
   * Stores the credential ids associated with a FIDO2 conditional mediated ui request.
   *
   * @param credentials - The FIDO2 credentials to store
   */
  private storeInlineMenuFido2Credentials(credentials: Fido2CredentialView[]) {
    this.inlineMenuFido2Credentials.clear();

    credentials.forEach(
      (credential) =>
        credential?.credentialId && this.inlineMenuFido2Credentials.add(credential.credentialId),
    );
  }

  /**
   * Gets the passkey credentials available from an active FIDO2 request for a given tab.
   *
   * @param tabId - The tab id to get the active request for.
   */
  private availablePasskeyAuthCredentials$(tabId: number): Observable<Fido2CredentialView[]> {
    return this.fido2ActiveRequestManager
      .getActiveRequest$(tabId)
      .pipe(map((request) => request?.credentials ?? []));
  }

  /**
   * Aborts an active FIDO2 request for a given tab and updates the inline menu ciphers.
   *
   * @param tabId - The id of the tab to abort the request for
   */
  private async abortFido2ActiveRequest(tabId: number | undefined) {
    if (tabId === null || tabId === undefined) {
      return;
    }
    this.fido2ActiveRequestManager.removeActiveRequest(tabId);
    await this.updateOverlayCiphers(false);
  }

  /**
   * Gets the neverDomains setting from the domain settings service.
   */
  async getExcludedDomains(): Promise<NeverDomains> {
    return await firstValueFrom(this.domainSettingsService.neverDomains$);
  }

  /**
   * Runs the given action with the sender's tab when present; otherwise logs and returns.
   *
   * @param sender - The message sender
   * @param action - Callback invoked with sender.tab when defined
   */
  private async withSenderTab(
    sender: chrome.runtime.MessageSender,
    action: (tab: chrome.tabs.Tab) => void | Promise<void>,
  ): Promise<void> {
    if (sender.tab === null || sender.tab === undefined) {
      this.logService.error("Extension message handler called without sender.tab");
      return;
    }
    try {
      await action(sender.tab);
    } catch (error) {
      this.logService.error(error);
    }
  }

  /**
   * Type predicate that narrows the sender to one with a tab and a valid tab id.
   *
   * @param sender - The message sender to validate
   */
  private senderHasValidTab(
    sender: chrome.runtime.MessageSender,
  ): sender is chrome.runtime.MessageSender & { tab: chrome.tabs.Tab & { id: number } } {
    return (
      sender.tab !== null &&
      sender.tab !== undefined &&
      sender.tab.id !== null &&
      sender.tab.id !== undefined
    );
  }

  /**
   * Handles aggregation of page details for a tab. Stores the page details
   * in association with the tabId of the tab that sent the message.
   *
   * @param message - Message received from the `collectPageDetailsResponse` command
   * @param sender - The sender of the message
   */
  private storePageDetails(
    message: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (
      sender.frameId !== null &&
      sender.frameId !== undefined &&
      sender.frameId !== 0 &&
      message.details?.fields?.length &&
      sender.tab
    ) {
      const url = message.details.url;
      if (typeof url === "string") {
        this.buildSubFrameOffsets(sender.tab, sender.frameId, url).catch((error) =>
          this.logService.error(error),
        );
      }
      BrowserApi.tabSendMessage(sender.tab, {
        command: "setupRebuildSubFrameOffsetsListeners",
      }).catch((error) => this.logService.error(error));
    }

    if (
      !this.senderHasValidTab(sender) ||
      sender.frameId === null ||
      sender.frameId === undefined ||
      !message.details
    ) {
      return;
    }
    const tabId = sender.tab.id;
    const frameId = sender.frameId;
    const pageDetailsMap = this.pageDetailsForTab[tabId];
    if (!pageDetailsMap) {
      this.pageDetailsForTab[tabId] = new Map([
        [frameId, { frameId, tab: sender.tab, details: message.details }],
      ]);
      return;
    }

    pageDetailsMap.set(frameId, { frameId, tab: sender.tab, details: message.details });
  }

  /**
   * Returns the frameId, called when calculating sub frame offsets within the tab.
   * Is used to determine if we should reposition the inline menu when a resize event
   * occurs within a frame.
   *
   * @param sender - The sender of the message
   */
  private getSenderFrameId(sender: chrome.runtime.MessageSender) {
    return sender.frameId;
  }

  /**
   * Handles sub frame offset calculations for the given tab and frame id.
   * Is used in setting the position of the inline menu list and button.
   *
   * @param message - The message received from the `updateSubFrameData` command
   * @param sender - The sender of the message
   */
  private updateSubFrameData(
    message: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (
      !this.senderHasValidTab(sender) ||
      message.subFrameData === null ||
      message.subFrameData === undefined
    ) {
      return;
    }
    const frameId = message.subFrameData.frameId;
    if (frameId !== null && frameId !== undefined) {
      const subFrameOffsetsForTab = this.subFrameOffsetsForTab[sender.tab.id];
      if (subFrameOffsetsForTab) {
        subFrameOffsetsForTab.set(frameId, message.subFrameData);
      }
    }
  }

  /**
   * Routes targeted fields to the iframe identified by `message.iframeSrc`.
   * Looks up the frame via webNavigation and dispatches `applyTargetedFields`
   * to its content script.
   *
   * Matching uses a URL variation set so normalization differences between
   * the iframe's `src` and the URL webNavigation reports don't prevent a match.
   * Ambiguous matches are dropped. Send failures are logged; the destination
   * frame is expected to self-gate.
   *
   * @param tab - The tab the message originated from
   * @param message - The message containing `iframeSrc` and `iframeTargetedFields`
   */
  private async routeTargetedFieldsToFrame(
    tab: chrome.tabs.Tab,
    message: OverlayBackgroundExtensionMessage,
  ): Promise<void> {
    const { iframeSrc, iframeTargetedFields } = message;
    if (!iframeSrc || !iframeTargetedFields?.length || !tab.id) {
      return;
    }

    const frames = await BrowserApi.getAllFrameDetails(tab.id);
    if (!frames) {
      return;
    }

    const variations = getSubFrameUrlVariations(iframeSrc);
    const candidates = variations
      ? frames.filter((f) => variations.has(f.url))
      : frames.filter((f) => f.url === iframeSrc);

    if (candidates.length === 0) {
      this.logService.debug(
        `[OverlayBackground] No frame matched iframeSrc for targeted field routing: ${iframeSrc}`,
      );
      return;
    }

    if (candidates.length > 1) {
      this.logService.debug(
        `[OverlayBackground] Ambiguous frame match for targeted field routing: ${iframeSrc}`,
      );
      return;
    }

    await BrowserApi.tabSendMessage(
      tab,
      { command: "applyTargetedFields", iframeTargetedFields },
      { frameId: candidates[0].frameId },
    ).catch((error) =>
      this.logService.debug(
        `[OverlayBackground] Failed to send applyTargetedFields to frame: ${(error as Error)?.message ?? error}`,
      ),
    );
  }

  /**
   * Builds the offset data for a sub frame of a tab. The offset data is used
   * to calculate the position of the inline menu list and button.
   *
   * @param tab - The tab that the sub frame is associated with
   * @param frameId - The frame ID of the sub frame
   * @param url - The URL of the sub frame
   * @param forceRebuild - Identifies whether the sub frame offsets should be rebuilt
   */
  private async buildSubFrameOffsets(
    tab: chrome.tabs.Tab,
    frameId: number,
    url: string,
    forceRebuild: boolean = false,
  ) {
    const tabId = tab.id;
    if (tabId === null || tabId === undefined) {
      return;
    }
    let subFrameDepth = 0;
    let subFrameOffsetsForTab = this.subFrameOffsetsForTab[tabId];
    if (!subFrameOffsetsForTab) {
      this.subFrameOffsetsForTab[tabId] = new Map();
      subFrameOffsetsForTab = this.subFrameOffsetsForTab[tabId];
    }

    if (!forceRebuild && subFrameOffsetsForTab.get(frameId)) {
      return;
    }

    const subFrameData: SubFrameOffsetData = { url, top: 0, left: 0, parentFrameIds: [0] };
    let frameDetails = await BrowserApi.getFrameDetails({ tabId, frameId });

    while (frameDetails && frameDetails.parentFrameId > -1) {
      subFrameDepth++;
      if (subFrameDepth >= MAX_SUB_FRAME_DEPTH) {
        subFrameOffsetsForTab.set(frameId, null);
        this.triggerDestroyInlineMenuListeners(tab, frameId);
        return;
      }

      const subFrameOffset: SubFrameOffsetData = await BrowserApi.tabSendMessage(
        tab,
        {
          command: "getSubFrameOffsets",
          subFrameUrl: frameDetails.url,
          subFrameId: frameDetails.documentId,
        },
        { frameId: frameDetails.parentFrameId },
      );

      if (!subFrameOffset) {
        subFrameOffsetsForTab.set(frameId, null);
        BrowserApi.tabSendMessage(
          tab,
          { command: "getSubFrameOffsetsFromWindowMessage", subFrameId: frameId },
          { frameId },
        ).catch((error) => this.logService.error(error));
        return;
      }

      subFrameData.top += subFrameOffset.top;
      subFrameData.left += subFrameOffset.left;
      if (!subFrameData.parentFrameIds) {
        subFrameData.parentFrameIds = [];
      }
      if (!subFrameData.parentFrameIds.includes(frameDetails.parentFrameId)) {
        subFrameData.parentFrameIds.push(frameDetails.parentFrameId);
      }

      frameDetails = await BrowserApi.getFrameDetails({
        tabId,
        frameId: frameDetails.parentFrameId,
      });
    }

    subFrameOffsetsForTab.set(frameId, subFrameData);
  }

  /**
   * Triggers a removal and destruction of all inline menu listeners for the given frame.
   * No ops when tab or frameId is missing.
   *
   * @param tab - The tab that the sub frame is associated with
   * @param frameId - The frame ID of the sub frame
   */
  private triggerDestroyInlineMenuListeners(
    tab: chrome.tabs.Tab | undefined,
    frameId: number | undefined,
  ) {
    if (tab === null || tab === undefined || frameId === null || frameId === undefined) {
      return;
    }
    this.logService.error(
      "Excessive frame depth encountered, destroying inline menu on field within frame",
      tab,
      frameId,
    );

    BrowserApi.tabSendMessage(
      tab,
      { command: "destroyAutofillInlineMenuListeners" },
      { frameId },
    ).catch((error) => this.logService.error(error));
  }

  /**
   * Rebuilds the sub frame offsets for the tab associated with the sender.
   *
   * @param sender - The sender of the message
   */
  private async rebuildSubFrameOffsets(sender: chrome.runtime.MessageSender) {
    this.cancelUpdateInlineMenuPosition$.next();
    this.cancelInlineMenuDelayedClose$.next(true);

    const tab = sender.tab;
    const tabId = tab?.id;
    const url = tab?.url;
    if (tab === null || tab === undefined || tabId === null || tabId === undefined || !url) {
      return;
    }
    const subFrameOffsetsForTab = this.subFrameOffsetsForTab[tabId];
    if (subFrameOffsetsForTab) {
      const tabFrameIds = Array.from(subFrameOffsetsForTab.keys());
      for (const frameId of tabFrameIds) {
        await this.buildSubFrameOffsets(tab, frameId, url, true);
      }
    }
  }

  /**
   * Handles updating the inline menu's position after rebuilding the sub frames
   * for the provided tab. Will skip repositioning the inline menu if the field
   * is not currently focused, or if the focused field has a value.
   *
   * @param sender - The sender of the message
   */
  private async updateInlineMenuPositionAfterRepositionEvent(
    sender: chrome.runtime.MessageSender | void,
  ) {
    if (!sender || !this.isFieldCurrentlyFocused) {
      return;
    }

    if (!this.checkIsInlineMenuButtonVisible()) {
      this.toggleInlineMenuHidden(
        { isInlineMenuHidden: false, setTransparentInlineMenu: true },
        sender,
      ).catch((error) => this.logService.error(error));
    }

    this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button).catch((error) =>
      this.logService.error(error),
    );

    if (
      !this.inlineMenuListPort &&
      (await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.OnButtonClick
    ) {
      return;
    }

    if (
      sender.tab &&
      (await this.checkFocusedFieldHasValue(sender.tab)) &&
      (this.checkIsInlineMenuCiphersPopulated(sender) ||
        (await this.getAuthStatus()) !== AuthenticationStatus.Unlocked)
    ) {
      return;
    }

    this.updateInlineMenuPosition(sender, AutofillOverlayElement.List).catch((error) =>
      this.logService.error(error),
    );
  }

  /**
   * Indicates whether the most recently focused field contains a value.
   *
   * @param tab - The tab to check the focused field for
   */
  private async checkFocusedFieldHasValue(tab: chrome.tabs.Tab) {
    return !!(await BrowserApi.tabSendMessage(
      tab,
      { command: "checkMostRecentlyFocusedFieldHasValue" },
      { frameId: this.focusedFieldData?.frameId || 0 },
    ));
  }

  /**
   * Triggers autofill for the selected cipher in the inline menu list. Also places
   * the selected cipher at the top of the list of ciphers.
   *
   * @param inlineMenuCipherId - Cipher ID corresponding to the inlineMenuCiphers map. Does not correspond to the actual cipher's ID.
   * @param usePasskey - Identifies whether the cipher has a FIDO2 credential
   * @param port - The inline menu list port
   * @param confirmation - The master password request this fill answers
   */
  private async fillInlineMenuCipher(
    { inlineMenuCipherId, usePasskey }: OverlayPortMessage,
    port: chrome.runtime.Port,
    confirmation?: NonNullable<OverlayBackground["pendingMasterPassword"]>,
  ) {
    const { sender } = port;
    if (!sender || !this.senderHasValidTab(sender)) {
      return;
    }
    const tab = sender.tab;
    const tabId = tab.id;
    // The user takes logins from the list here: what they turned down before no longer counts,
    // and the click on "Sign in" that follows a fill is not a "no" either.
    this.loginOffers.delete(tabId);
    if (!inlineMenuCipherId) {
      return;
    }
    if (!confirmation) {
      this.pendingMasterPassword = null;
      this.pendingSecondPassword = null;
    }
    const field = this.focusedFieldData;
    const requested = this.passkeyRequestTabs.get(tabId);
    const pageCipher = (requested ?? this.inlineMenuCiphers).get(inlineMenuCipherId);
    if (requested && (!usePasskey || !pageCipher)) {
      return;
    }
    // A search result fills here only when it matches the page by its own URIs. Any other search
    // result needs the in-menu confirmation (fillConfirmedInlineMenuCipher).
    const searchCipher = pageCipher
      ? undefined
      : this.inlineMenuSearchCiphers.get(inlineMenuCipherId);
    const cipher =
      pageCipher ??
      (searchCipher && tab.url && (await this.inlineMenuCipherMatchesPage(searchCipher, tab.url))
        ? searchCipher
        : undefined);
    if (!cipher) {
      return;
    }
    if (usePasskey && (!pageCipher || !cipher.login?.hasFido2Credentials)) {
      return;
    }
    const credential = usePasskey ? cipher.login.fido2Credentials[0]?.credentialId : undefined;
    const request = usePasskey
      ? this.fido2ActiveRequestManager.getActiveRequest(tabId)?.signal
      : undefined;
    const locked = await cardFillNeedsSecondPassword(cipher, this.unlockedUserId);
    if (locked && (!this.unlockedUserId || port !== this.inlineMenuListMessageConnectorPort)) {
      return;
    }

    const masterPasswordVerified = !!confirmation;
    if (confirmation || (cipher.reprompt !== CipherRepromptType.None && this.masterPassword)) {
      const userId = await firstValueFrom(
        this.accountService.activeAccount$.pipe(getOptionalUserId),
      );
      if (!userId) {
        return;
      }
      if (!confirmation) {
        this.pendingMasterPassword = {
          port,
          tabId,
          userId,
          row: inlineMenuCipherId,
          cipherId: cipher.id,
          usePasskey: !!usePasskey,
          credentialId: credential,
          request,
        };
        this.postMessageToPort(this.inlineMenuListPort, {
          command: "showInlineMenuMasterPasswordPrompt",
          inlineMenuCipherId,
          ...(usePasskey ? { usePasskey: true } : {}),
        });
        return;
      }
      // A refresh may reuse the row number for another item while verification is running.
      if (
        (await this.getAuthStatus()) !== AuthenticationStatus.Unlocked ||
        confirmation !== this.pendingMasterPassword ||
        confirmation.userId !== userId ||
        confirmation.cipherId !== cipher.id ||
        confirmation.credentialId !== credential ||
        confirmation.request !==
          (usePasskey ? this.fido2ActiveRequestManager.getActiveRequest(tabId)?.signal : undefined)
      ) {
        return;
      }
      this.pendingMasterPassword = null;
    }

    if (locked) {
      // Without an in-list verifier the popout handles both passwords, in order.
      if (!masterPasswordVerified && cipher.reprompt !== CipherRepromptType.None) {
        await this.autofillService.isPasswordRepromptRequired(cipher, tab);
        return;
      }
      if (!this.unlockedUserId || !tab.url) {
        return;
      }
      this.pendingSecondPassword = {
        port,
        tabId,
        tabUrl: tab.url,
        frameId: field?.frameId ?? 0,
        userId: this.unlockedUserId,
        row: inlineMenuCipherId,
        cipherId: cipher.id,
        masterPasswordVerified,
      };
      if (cardLocks.memory.remembered && !lockedCardEnvelope(cipher)) {
        // Reuse the panel submission's tab, policy and fresh-row checks even on a cache hit.
        await this.confirmInlineMenuSecondPassword({ inlineMenuCipherId }, port, true);
        return;
      }
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "showInlineMenuSecondPasswordPrompt",
        inlineMenuCipherId,
      });
      return;
    }

    if (usePasskey) {
      if (credential) {
        await this.authenticatePasskeyCredential(sender, credential, masterPasswordVerified);
      }
      if (requested) {
        return;
      }
      this.updateLastUsedInlineMenuCipher(inlineMenuCipherId, cipher);

      if (cipher.login?.totp) {
        const totpResponse = await firstValueFrom(this.totpService.getCode$(cipher.login.totp));

        if (totpResponse?.code) {
          this.platformUtilsService.copyToClipboard(totpResponse.code);
        } else {
          this.logService.error("Failed to get TOTP code for inline menu cipher");
        }
      }
      return;
    }

    await this.autofillOrchestrator.collectPageDetails(tab, field?.frameId);
    const pageDetailsForTab = this.pageDetailsForTab[tabId];
    if (!pageDetailsForTab?.size) {
      return;
    }
    if (
      !masterPasswordVerified &&
      (await this.autofillService.isPasswordRepromptRequired(cipher, tab))
    ) {
      return;
    }

    await this.commitInlineMenuFill(
      tab,
      cipher,
      field,
      Array.from(pageDetailsForTab.values()),
      pageCipher ? inlineMenuCipherId : undefined,
    );
  }

  /** Only page suggestions move to the top of the list after a successful fill. */
  private async commitInlineMenuFill(
    tab: chrome.tabs.Tab,
    cipher: CipherView,
    field: FocusedFieldData | null,
    pageDetails: PageDetail[],
    pageRow?: string,
    lockedCard?: { lockedCardValues: CardSecrets; lockedCardUserId: UserId },
  ) {
    if (field?.inlineMenuFillType === InlineMenuFillTypes.CurrentPasswordUpdate) {
      pageDetails = this.getFilteredPageDetails(
        pageDetails,
        this.inlineMenuFieldQualificationService.isUpdateCurrentPasswordField,
      );
    }

    // The page may submit only the password actually placed by this fill in this frame.
    const fillId =
      cipher.type === CipherType.Login &&
      field?.inlineMenuFillType === CipherType.Login &&
      field.accountCreationFieldType !== InlineMenuAccountCreationFieldType.Totp &&
      (await firstValueFrom(this.autofillSettingsService.submitLoginAfterFill$))
        ? Utils.newGuid()
        : undefined;
    const result = await this.autofillOrchestrator.fillCipher({
      fillId,
      tab,
      cipher,
      pageDetails,
      fillNewPassword: true,
      allowTotpAutofill: true,
      focusedFieldForm: field?.focusedFieldForm,
      focusedFieldOpid: field?.focusedFieldOpid,
      inlineMenuFillType: field?.inlineMenuFillType,
      ...lockedCard,
    });

    // A denial terminates the request.
    if (!didFillOccur(result)) {
      return;
    }

    if (shouldAutoCopyTotp(result)) {
      this.platformUtilsService.copyToClipboard(result.totp);
    }

    if (result.outcome !== AutofillOutcome.Filled) {
      return;
    }

    // The fill itself moves the focus from field to field, so the focused field is no longer the
    // one the list was opened under. The form is: the request goes ahead while the focus is still
    // in the same form of the same frame of the same tab.
    const focused = this.focusedFieldData;
    if (
      fillId &&
      focused?.tabId === field?.tabId &&
      focused?.frameId === field?.frameId &&
      focused?.focusedFieldForm === field?.focusedFieldForm
    ) {
      void BrowserApi.tabSendMessage(
        tab,
        { command: "submitFilledLoginForm", fillId },
        { frameId: field?.frameId ?? 0 },
      ).catch((error) => this.logService.error(error));
    }

    // Last-used records a credential the user actually placed, so an attempt that filled nothing
    // leaves the ordering alone. A search result is not one of the page ciphers.
    if (pageRow && this.inlineMenuCiphers.get(pageRow)?.id === cipher.id) {
      this.updateLastUsedInlineMenuCipher(pageRow, cipher);
    }
  }

  /**
   * Filters the passed page details in order to selectively fill elements based
   * on the provided callback.
   *
   * @param pageDetails - The page details to filter
   * @param fieldsFilter - The callback to filter the fields
   */
  private getFilteredPageDetails(
    pageDetails: PageDetail[],
    fieldsFilter: (field: AutofillField) => boolean,
  ): PageDetail[] {
    let filteredPageDetails: PageDetail[] = structuredClone(pageDetails);
    if (!filteredPageDetails?.length) {
      return [];
    }

    filteredPageDetails = filteredPageDetails.map((pageDetail) => {
      pageDetail.details.fields = pageDetail.details.fields.filter(fieldsFilter);
      return pageDetail;
    });

    return filteredPageDetails;
  }

  /**
   * Triggers a FIDO2 authentication from the inline menu using the passed credential ID.
   *
   * @param sender - The sender of the port message
   * @param credentialId - The credential ID to authenticate
   */
  async authenticatePasskeyCredential(
    sender: chrome.runtime.MessageSender,
    credentialId: string,
    masterPasswordVerified = false,
  ) {
    if (!this.senderHasValidTab(sender)) {
      return;
    }
    const request = this.fido2ActiveRequestManager.getActiveRequest(sender.tab.id);
    if (!request) {
      await this.startPasskeySignIn(sender, credentialId, masterPasswordVerified);
      return;
    }
    if (this.passkeyRequestTabs.has(sender.tab.id)) {
      // The page is waiting for exactly this answer: nothing more to show.
      request.subject.next({
        type: Fido2ActiveRequestEvents.Continue,
        credentialId,
        masterPasswordVerified,
      });
      this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
      return;
    }

    const tabUrl = sender.tab.url;
    const hasTabUrl = typeof tabUrl === "string" && tabUrl !== "";
    if (hasTabUrl) {
      this.passkeyAuth = { tabId: sender.tab.id, signal: request.signal };
      chrome.webRequest.onCompleted.addListener(this.handlePasskeyAuthenticationOnCompleted, {
        urls: generateDomainMatchPatterns(tabUrl),
      });
    }
    request.subject.next({
      type: Fido2ActiveRequestEvents.Continue,
      credentialId,
      masterPasswordVerified,
    });
  }

  /**
   * The user chose a passkey on a page that has not asked for one: remembers the choice and has
   * the page start its own passkey sign-in. {@link pickPasskeyInPage} answers the request that
   * follows with it.
   *
   * @param sender - The sender of the port message
   * @param credentialId - The credential the user chose
   */
  private async startPasskeySignIn(
    sender: chrome.runtime.MessageSender,
    credentialId: string,
    masterPasswordVerified = false,
  ) {
    const tab = sender.tab;
    if (tab?.id == null) {
      return;
    }
    if (!tab.url) {
      return;
    }
    const frameId = this.focusedFieldData?.frameId ?? 0;
    const selection = {
      tabId: tab.id,
      origin: new URL(tab.url).origin,
      frameId,
      credentialId,
      masterPasswordVerified,
      until: Date.now() + PRESELECTED_PASSKEY_TTL_MS,
    };
    this.preselectedPasskey = selection;
    this.closeInlineMenu(sender, { forceCloseInlineMenu: true });

    const started = await BrowserApi.tabSendMessage(
      tab,
      { command: "startPasskeySignIn" },
      { frameId },
    );
    if (started !== true && this.preselectedPasskey === selection) {
      this.preselectedPasskey = null;
      this.logService.info("The page has no passkey sign-in to start");
    }
  }

  /**
   * Lets the user choose the passkey for a page's sign-in request in the inline menu, in place
   * of a separate window. See `Fido2InPagePicker` for the meaning of the answers.
   *
   * A passkey the user chose in the list just before the page asked answers at once. Otherwise
   * the request's passkeys are put in the list and the page opens it under its first sign-in
   * field; the user's click on one is the answer. The list going away without a choice is the
   * user declining.
   *
   * @param tab - The tab whose page asked
   * @param credentials - The vault's passkeys that can answer the request
   * @param abortController - Aborts when the page gives up on the request
   */
  async pickPasskeyInPage(
    tab: chrome.tabs.Tab & { requestFrameId?: number; requestFrameUrl?: string },
    credentials: DiscoveredCredential[],
    abortController: AbortController,
  ): Promise<Fido2InPagePick | typeof FIDO2_IN_PAGE_PICK_DECLINED | undefined> {
    const tabId = tab?.id;
    if (tabId == null || abortController.signal.aborted) {
      return undefined;
    }

    const preselected = this.preselectedPasskey;
    if (preselected?.tabId === tabId) {
      this.preselectedPasskey = null;
    }
    const requestUrl = tab.requestFrameUrl ?? tab.url;
    if (
      preselected != null &&
      preselected.tabId === tabId &&
      preselected.frameId === (tab.requestFrameId ?? 0) &&
      requestUrl &&
      new URL(requestUrl).origin === preselected.origin &&
      preselected.until >= Date.now() &&
      credentials.some((credential) => credential.credentialId === preselected.credentialId)
    ) {
      return {
        credentialId: preselected.credentialId,
        masterPasswordVerified: preselected.masterPasswordVerified,
      };
    }

    if (
      (await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.Off ||
      this.passkeyRequestTabs.has(tabId)
    ) {
      return undefined;
    }

    const ids = credentials.flatMap((credential) =>
      credential.cipherId ? [credential.cipherId] : [],
    );
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getOptionalUserId));
    if (!userId) {
      return undefined;
    }
    const ciphers = ids.length
      ? await this.fillCipherPolicy.ciphersForIds(userId, ids, CipherUse.PasskeySignIn)
      : [];
    if (abortController.signal.aborted || this.passkeyRequestTabs.has(tabId)) {
      return FIDO2_IN_PAGE_PICK_DECLINED;
    }
    const rows = new Map<string, CipherView>();
    for (const cipher of ciphers) {
      if (
        !cipher.isDeleted &&
        credentials.some(
          (c) =>
            c.cipherId === cipher.id &&
            c.credentialId === cipher.login?.fido2Credentials?.[0]?.credentialId,
        )
      ) {
        rows.set(`passkey-${generateRandomChars(12)}`, cipher);
      }
    }
    this.passkeyRequestTabs.set(tabId, rows);
    let shown = false;
    const ownsRequest = () =>
      this.fido2ActiveRequestManager.getActiveRequest(tabId)?.signal === abortController.signal;
    const giveUp = () => {
      if (ownsRequest()) {
        this.fido2ActiveRequestManager.removeActiveRequest(tabId);
      }
    };
    const stopWatching = this.watchListOfTab(tabId, (wasShown) => {
      shown = wasShown;
      giveUp();
    });

    try {
      let asked = false;
      for (;;) {
        const pending = this.fido2ActiveRequestManager.newActiveRequest(
          tabId,
          credentials,
          abortController,
        );
        if (!asked) {
          asked = true;
          // With the request registered, the list knows its passkeys; then the page opens it.
          void this.updateOverlayCiphers(false)
            .then(() =>
              ownsRequest()
                ? BrowserApi.tabSendMessage(tab, { command: "offerPasskeySignIn" }, { frameId: 0 })
                : undefined,
            )
            .then((offered) => {
              if (offered !== true) {
                giveUp();
              }
            })
            .catch(() => giveUp());
        }

        const result = await pending;
        if (!ownsRequest() && this.fido2ActiveRequestManager.getActiveRequest(tabId)) {
          return FIDO2_IN_PAGE_PICK_DECLINED;
        }
        if (result.type === Fido2ActiveRequestEvents.Refresh) {
          continue;
        }
        if (result.type === Fido2ActiveRequestEvents.Continue) {
          return {
            credentialId: result.credentialId,
            masterPasswordVerified: result.masterPasswordVerified,
          };
        }
        return shown ? FIDO2_IN_PAGE_PICK_DECLINED : undefined;
      }
    } catch {
      return shown ? FIDO2_IN_PAGE_PICK_DECLINED : undefined;
    } finally {
      stopWatching();
      this.passkeyRequestTabs.delete(tabId);
      giveUp();
      if (!this.fido2ActiveRequestManager.getActiveRequest(tabId)) {
        void this.updateOverlayCiphers(false).catch((error) => this.logService.error(error));
      }
    }
  }

  /**
   * A page is registering a passkey: asks the user where to save it in the inline menu, opened
   * under the button they started the registration with, in place of a separate window. See
   * `Fido2InPageUserInterface.confirmNewCredential` for the answers.
   *
   * The authenticator needs the item state shown here to detect changes before saving.
   *
   * @param tab - The tab whose page asked
   * @param params - What the passkey is for
   * @param abortController - Aborts when the page gives up on the request
   */
  async confirmNewPasskeyInPage(
    tab: chrome.tabs.Tab,
    params: { credentialName: string; userName: string; rpId: string; userVerification: boolean },
    abortController: AbortController,
  ): Promise<NewCredentialConfirmation | typeof FIDO2_IN_PAGE_PICK_DECLINED | undefined> {
    const tabId = tab?.id;
    const pageUrl = tab?.url;
    if (
      tabId == null ||
      !pageUrl ||
      this.pendingPasskeyRegistration != null ||
      (await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.Off
    ) {
      return undefined;
    }
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getOptionalUserId));
    if (!userId) {
      return undefined;
    }

    const saved = await this.fillCipherPolicy.ciphersForUrl(
      pageUrl,
      userId,
      CipherUse.PasskeyRegistration,
    );
    const logins = new Map(
      saved
        .filter(
          (cipher) =>
            cipher.type === CipherType.Login &&
            !cipher.isDeleted &&
            cipher.edit &&
            // A login that requires the master password is only offered where the list can ask.
            (cipher.reprompt === CipherRepromptType.None || this.masterPassword != null),
        )
        .slice(0, PASSKEY_REGISTRATION_LOGINS_SHOWN)
        .map((cipher, index) => {
          const { name, subtitle } = CipherViewLikeUtils.rowLabel(cipher, this.i18nService);
          return [
            `passkey-login-${index}`,
            {
              id: cipher.id,
              name,
              username: subtitle,
              hasPasskey: cipher.login?.hasFido2Credentials === true,
              expected: {
                userId,
                revision: cipher.revisionDate.getTime(),
                reprompt: cipher.reprompt,
                credentialId: cipher.login?.fido2Credentials?.[0]?.credentialId,
              },
            },
          ] as const;
        }),
    );

    if (abortController.signal.aborted || this.pendingPasskeyRegistration) {
      return FIDO2_IN_PAGE_PICK_DECLINED;
    }
    return await new Promise<
      NewCredentialConfirmation | typeof FIDO2_IN_PAGE_PICK_DECLINED | undefined
    >((resolve) => {
      const pending: PendingPasskeyRegistration = {
        tabId,
        userId,
        pageUrl,
        credentialName: params.credentialName || params.rpId,
        userName: params.userName,
        logins,
        saving: false,
        userVerification: params.userVerification,
        settle: (answer) => {
          if (this.pendingPasskeyRegistration !== pending) {
            return;
          }
          this.pendingPasskeyRegistration = null;
          stopWatching();
          abortController.signal.removeEventListener("abort", onAbort);
          resolve(answer);
        },
      };
      const onAbort = () => pending.settle(undefined);
      this.pendingPasskeyRegistration = pending;
      const stopWatching = this.watchListOfTab(tabId, (wasShown) =>
        pending.settle(wasShown ? FIDO2_IN_PAGE_PICK_DECLINED : undefined),
      );
      abortController.signal.addEventListener("abort", onAbort, { once: true });
      BrowserApi.tabSendMessage(tab, { command: "offerPasskeyRegistration" }, { frameId: 0 }).then(
        (offered) => {
          if (offered !== true) {
            pending.settle(undefined);
            return;
          }
          // A list that was already open is moved under the button, not built again: tell it.
          // A list built now gets the same in its first message.
          this.postMessageToPort(this.inlineMenuListPort, {
            command: "showInlineMenuPasskeyRegistration",
            passkeyRegistration: this.passkeyRegistrationForList(tabId),
          });
        },
        () => pending.settle(undefined),
      );
    });
  }

  /**
   * Tells the user, in the inline menu, that the vault cannot meet the page's passkey request:
   * the passkey the site wants to create is already saved, or there is none for its sign-in.
   * See `Fido2InPageUserInterface` for the answers.
   *
   * @param tab - The tab whose page asked
   * @param notice - What to say: the kind, and for an existing passkey the items that hold it
   * @param canUseDevice - Whether the request can be handed to the browser's own passkeys
   * @param abortController - Aborts when the page gives up on the request
   */
  async showPasskeyNoticeInPage(
    tab: chrome.tabs.Tab,
    notice: { kind: "exists"; cipherIds: string[] } | { kind: "notFound" },
    canUseDevice: boolean,
    abortController: AbortController,
  ): Promise<"useDevice" | "closed" | undefined> {
    const tabId = tab?.id;
    if (
      tabId == null ||
      this.pendingPasskeyNotice != null ||
      (await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.Off
    ) {
      return undefined;
    }

    let detail: string | undefined;
    if (notice.kind === "exists") {
      // The name is a help, not a need: without it the notice still says what happened.
      try {
        const userId = await firstValueFrom(
          this.accountService.activeAccount$.pipe(getOptionalUserId),
        );
        const [cipher] = userId
          ? await this.fillCipherPolicy.ciphersForIds(
              userId,
              notice.cipherIds.slice(0, 1),
              CipherUse.PasskeyRegistration,
            )
          : [];
        if (cipher) {
          const { name, subtitle } = CipherViewLikeUtils.rowLabel(cipher, this.i18nService);
          detail = [name, subtitle].filter(Boolean).join(" · ");
        }
      } catch (error) {
        this.logService.error(error);
      }
    }
    const forList: InlineMenuPasskeyNotice = {
      messageKey:
        notice.kind === "exists" ? "passkeyAlreadyExists" : "noPasskeysFoundForThisApplication",
      detail,
      canUseDevice,
    };

    return await new Promise<"useDevice" | "closed" | undefined>((resolve) => {
      const pending: PendingPasskeyNotice = {
        tabId,
        notice: forList,
        settle: (answer) => {
          if (this.pendingPasskeyNotice !== pending) {
            return;
          }
          this.pendingPasskeyNotice = null;
          stopWatching();
          abortController.signal.removeEventListener("abort", onAbort);
          resolve(answer);
        },
      };
      const onAbort = () => pending.settle(undefined);
      this.pendingPasskeyNotice = pending;
      // A notice that went away unanswered was read: the same as closing it.
      const stopWatching = this.watchListOfTab(tabId, (wasShown) =>
        pending.settle(wasShown ? "closed" : undefined),
      );
      abortController.signal.addEventListener("abort", onAbort, { once: true });
      BrowserApi.tabSendMessage(
        tab,
        // A registration was started with a click on some button; a sign-in may also have a field.
        { command: notice.kind === "exists" ? "offerPasskeyRegistration" : "offerPasskeySignIn" },
        { frameId: 0 },
      ).then(
        (offered) => {
          if (offered !== true) {
            pending.settle(undefined);
            return;
          }
          this.postMessageToPort(this.inlineMenuListPort, {
            command: "showInlineMenuPasskeyNotice",
            passkeyNotice: forList,
          });
        },
        () => pending.settle(undefined),
      );
    });
  }

  /**
   * The user answered the passkey notice in the list.
   *
   * @param message - The port message: whether to use the browser's own passkeys
   * @param port - The inline menu list port
   */
  private answerInlineMenuPasskeyNotice(
    { useDevice }: OverlayPortMessage,
    port: chrome.runtime.Port,
  ) {
    const pending = this.pendingPasskeyNotice;
    if (!pending || !port.sender?.tab || port.sender.tab.id !== pending.tabId) {
      return;
    }
    pending.settle(useDevice === true && pending.notice.canUseDevice ? "useDevice" : "closed");
    this.closeInlineMenu(port.sender, { forceCloseInlineMenu: true });
  }

  /**
   * What the list shows for the registration its tab is waiting on, if any.
   *
   * @param tabId - The tab the list belongs to
   */
  private passkeyRegistrationForList(tabId: number): InlineMenuPasskeyRegistration | undefined {
    const pending = this.pendingPasskeyRegistration;
    if (pending?.tabId !== tabId) {
      return undefined;
    }
    return {
      credentialName: pending.credentialName,
      userName: pending.userName,
      logins: [...pending.logins].map(([inlineMenuCipherId, cipher]) => ({
        inlineMenuCipherId,
        name: cipher.name,
        username: cipher.username,
        hasPasskey: cipher.hasPasskey,
        masterPasswordRequired: cipher.expected.reprompt !== CipherRepromptType.None,
      })),
    };
  }

  /**
   * An existing login needs the approval shown in the list. A new login stays a draft.
   *
   * @param message - The port message; without an id the passkey goes to a new login
   * @param port - The inline menu list port
   */
  private async saveInlineMenuPasskey(
    { inlineMenuCipherId, masterPassword }: OverlayPortMessage,
    port: chrome.runtime.Port,
  ) {
    const pending = this.pendingPasskeyRegistration;
    const sender = port.sender;
    if (!pending || !sender?.tab || sender.tab.id !== pending.tabId) {
      return;
    }

    if (pending.saving) {
      return;
    }
    pending.saving = true;

    if (inlineMenuCipherId) {
      const login = pending.logins.get(inlineMenuCipherId);
      if (!login) {
        pending.saving = false;
        return;
      }
      const needsPassword = login.expected.reprompt !== CipherRepromptType.None;
      if (
        needsPassword &&
        (!masterPassword || !(await this.masterPassword?.verify(masterPassword)))
      ) {
        pending.saving = false;
        if (this.pendingPasskeyRegistration === pending) {
          this.postMessageToPort(this.inlineMenuListPort, {
            command: "inlineMenuMasterPasswordRejected",
          });
        }
        return;
      }
      if (this.pendingPasskeyRegistration !== pending) {
        return;
      }
      pending.settle({
        cipherId: login.id,
        userVerified: pending.userVerification || needsPassword,
        expected: login.expected,
      });
    } else {
      // Only the authenticator can save the login and its passkey together.
      const newLogin = this.buildLoginCipherView({
        uri: pending.pageUrl,
        hostname: Utils.getHostname(pending.pageUrl),
        username: pending.userName,
        password: "",
      });
      newLogin.name = pending.credentialName;
      pending.settle({ newLogin, userId: pending.userId, userVerified: pending.userVerification });
    }
    this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
  }

  /**
   * The user cancelled the registration in the list.
   *
   * @param port - The inline menu list port
   */
  private cancelInlineMenuPasskeyRegistration(port: chrome.runtime.Port) {
    const pending = this.pendingPasskeyRegistration;
    if (!pending || !port.sender?.tab || port.sender.tab.id !== pending.tabId) {
      return;
    }
    pending.settle(FIDO2_IN_PAGE_PICK_DECLINED);
    this.closeInlineMenu(port.sender, { forceCloseInlineMenu: true });
  }

  /**
   * Watches the inline menu list of a tab that was asked to show it for a passkey request, and
   * calls `onGone` once when the list has gone away again or never came up.
   *
   * @param tabId - The tab the list belongs to
   * @param onGone - Told whether the list had been on screen
   * @returns A function that stops the watch and says whether the list was on screen
   */
  private watchListOfTab(tabId: number, onGone: (wasShown: boolean) => void): () => boolean {
    const startedAt = Date.now();
    let shown = false;
    let missed = 0;
    const watch = globalThis.setInterval(() => {
      const visible = this.isInlineMenuListVisible && this.focusedFieldData?.tabId === tabId;
      if (visible) {
        shown = true;
        missed = 0;
      } else if (shown ? ++missed >= 2 : Date.now() - startedAt > PASSKEY_LIST_OPEN_MAX_MS) {
        globalThis.clearInterval(watch);
        onGone(shown);
      }
    }, PASSKEY_LIST_CHECK_MS);
    return () => {
      globalThis.clearInterval(watch);
      return shown;
    };
  }

  /**
   * A page asked for a passkey while the vault is locked: shows the locked inline menu under the
   * page's sign-in field, where the user can unlock with the master password. See
   * `Fido2InPagePicker.unlock` for the answers.
   *
   * @param tab - The tab whose page asked
   * @param abortController - Aborts when the page gives up on the request
   */
  async unlockInPage(
    tab: chrome.tabs.Tab,
    abortController: AbortController,
  ): Promise<boolean | typeof FIDO2_IN_PAGE_PICK_DECLINED> {
    const tabId = tab?.id;
    if (
      tabId == null ||
      this.masterPassword == null ||
      (await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.Off
    ) {
      return false;
    }
    const offered = await BrowserApi.tabSendMessage(
      tab,
      { command: "offerPasskeySignIn" },
      { frameId: 0 },
    );
    if (offered !== true || abortController.signal.aborted) {
      return false;
    }

    this.unlockingForPasskeyTabs.add(tabId);
    return await new Promise<boolean | typeof FIDO2_IN_PAGE_PICK_DECLINED>((resolve) => {
      const finish = (answer: boolean | typeof FIDO2_IN_PAGE_PICK_DECLINED) => {
        // Kept a moment longer: the list's own "unlocked" handling runs right after this.
        globalThis.setTimeout(() => this.unlockingForPasskeyTabs.delete(tabId), 1000);
        stopWatching();
        unlocked.unsubscribe();
        abortController.signal.removeEventListener("abort", onAbort);
        resolve(answer);
      };
      const onAbort = () => finish(false);
      const stopWatching = this.watchListOfTab(tabId, (wasShown) =>
        finish(wasShown ? FIDO2_IN_PAGE_PICK_DECLINED : false),
      );
      const unlocked = new Subscription();
      abortController.signal.addEventListener("abort", onAbort, { once: true });
      unlocked.add(
        this.authService.activeAccountStatus$
          .pipe(
            filter((status) => status === AuthenticationStatus.Unlocked),
            take(1),
          )
          .subscribe(() => finish(true)),
      );
    });
  }

  /**
   * Handles the next web request that occurs after a passkey authentication has been completed.
   * Ensures that the inline menu closes after the request, and that the FIDO2 request is aborted
   * if the request is not successful.
   *
   * @param details - The web request details
   */
  private handlePasskeyAuthenticationOnCompleted = async (
    details: chrome.webRequest.OnCompletedDetails,
  ) => {
    chrome.webRequest.onCompleted.removeListener(this.handlePasskeyAuthenticationOnCompleted);
    const auth = this.passkeyAuth;
    this.passkeyAuth = null;
    if (!auth) {
      return;
    }
    const { tabId, signal } = auth;
    const stillCurrent = () =>
      this.fido2ActiveRequestManager.getActiveRequest(tabId)?.signal === signal;

    if (isInvalidResponseStatusCode(details.statusCode)) {
      const resolvedTab = await BrowserApi.getTab(tabId);
      if (!stillCurrent()) {
        return;
      }
      if (resolvedTab) {
        this.closeInlineMenu({ tab: resolvedTab }, { forceCloseInlineMenu: true });
      }
      await this.abortFido2ActiveRequest(tabId);
      return;
    }

    globalThis.setTimeout(() => {
      if (stillCurrent()) {
        void this.triggerDelayedInlineMenuClosure();
      }
    }, 3000);
  };

  /**
   * Sets the most recently used cipher at the top of the list of ciphers.
   *
   * @param inlineMenuCipherId - The ID of the inline menu cipher
   * @param cipher - The cipher to set as the most recently used
   */
  private updateLastUsedInlineMenuCipher(inlineMenuCipherId: string, cipher: CipherView) {
    this.inlineMenuCiphers = new Map([[inlineMenuCipherId, cipher], ...this.inlineMenuCiphers]);
  }

  /**
   * Checks if the inline menu is focused. Will check the inline menu list
   * if it is open, otherwise it will check the inline menu button.
   */
  private checkInlineMenuFocused(sender: chrome.runtime.MessageSender) {
    if (!this.senderTabHasFocusedField(sender)) {
      return;
    }

    if (this.inlineMenuListPort) {
      this.checkInlineMenuListFocused();

      return;
    }

    this.checkInlineMenuButtonFocused(sender);
  }

  /**
   * Posts a message to the inline menu button iframe to check if it is focused.
   *
   * @param sender - The sender of the port message
   */
  private checkInlineMenuButtonFocused(sender: chrome.runtime.MessageSender) {
    if (!this.inlineMenuButtonPort) {
      this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
      return;
    }

    this.postMessageToPort(this.inlineMenuButtonPort, {
      command: "checkAutofillInlineMenuButtonFocused",
    });
  }

  /**
   * Posts a message to the inline menu list iframe to check if it is focused.
   */
  private checkInlineMenuListFocused() {
    this.postMessageToPort(this.inlineMenuListPort, {
      command: "checkAutofillInlineMenuListFocused",
    });
  }

  /**
   * Sends a message to the sender tab to close the autofill inline menu.
   *
   * @param sender - The sender of the port message
   * @param forceCloseInlineMenu - Identifies whether the inline menu should be forced closed
   * @param overlayElement - The overlay element to close, either the list or button
   */
  private closeInlineMenu(
    sender: chrome.runtime.MessageSender,
    { forceCloseInlineMenu, overlayElement }: CloseInlineMenuMessage = {},
  ) {
    if (sender.tab === null || sender.tab === undefined) {
      return;
    }
    const tab = sender.tab;
    const command = "closeAutofillInlineMenu";
    const sendOptions = { frameId: 0 };
    const updateVisibilityDefaults = { overlayElement, isVisible: false, forceUpdate: true };
    this.clearGeneratedPassword$.next();

    if (forceCloseInlineMenu) {
      BrowserApi.tabSendMessage(tab, { command, overlayElement }, sendOptions).catch((error) =>
        this.logService.error(error),
      );
      this.updateInlineMenuElementIsVisibleStatus(updateVisibilityDefaults, sender);

      return;
    }

    if (this.isFieldCurrentlyFocused) {
      return;
    }

    if (this.isFieldCurrentlyFilling) {
      BrowserApi.tabSendMessage(
        tab,
        { command, overlayElement: AutofillOverlayElement.List },
        sendOptions,
      ).catch((error) => this.logService.error(error));
      this.updateInlineMenuElementIsVisibleStatus(
        Object.assign(updateVisibilityDefaults, { overlayElement: AutofillOverlayElement.List }),
        sender,
      );
      return;
    }

    BrowserApi.tabSendMessage(tab, { command, overlayElement }, sendOptions).catch((error) =>
      this.logService.error(error),
    );
    this.updateInlineMenuElementIsVisibleStatus(updateVisibilityDefaults, sender);
  }

  /**
   * Sends a message to the sender tab to trigger a delayed closure of the inline menu.
   * This is used to ensure that we capture click events on the inline menu in the case
   * that some on page programmatic method attempts to force focus redirection.
   */
  private async triggerDelayedInlineMenuClosure(cancelDelayedClose: boolean = false) {
    if (cancelDelayedClose || this.isFieldCurrentlyFocused) {
      return;
    }

    const message = { command: "triggerDelayedAutofillInlineMenuClosure" };
    this.postMessageToPort(this.inlineMenuButtonPort, message);
    this.postMessageToPort(this.inlineMenuListPort, message);
  }

  /**
   * Handles cleanup when an overlay element is closed. Disconnects
   * the list and button ports and sets them to null.
   *
   * @param overlayElement - The overlay element that was closed, either the list or button
   * @param sender - The sender of the port message
   */
  private overlayElementClosed(
    { overlayElement }: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!this.senderTabHasFocusedField(sender)) {
      this.expiredPorts.forEach((port) => port.disconnect());
      this.expiredPorts = [];

      return;
    }

    if (overlayElement === AutofillOverlayElement.Button) {
      this.inlineMenuButtonPort?.disconnect();
      this.inlineMenuButtonPort = null;
      this.inlineMenuButtonMessageConnectorPort?.disconnect();
      this.inlineMenuButtonMessageConnectorPort = null;
      this.isInlineMenuButtonVisible = false;

      return;
    }

    this.inlineMenuListPort?.disconnect();
    this.inlineMenuListPort = null;
    this.inlineMenuListMessageConnectorPort?.disconnect();
    this.inlineMenuListMessageConnectorPort = null;
    this.isInlineMenuListVisible = false;
    this.resetInlineMenuSearch();
  }

  /**
   * Forgets the inline menu search results and any pending fill confirmation. A new list starts
   * its search request ids from 1 again.
   */
  private resetInlineMenuSearch() {
    this.pendingMasterPassword = null;
    this.pendingSecondPassword = null;
    this.inlineMenuSearchCiphers = new Map();
    this.latestInlineMenuSearchRequestId = 0;
    this.pendingInlineMenuFillConfirmation = null;
  }

  /**
   * Get all the totp fields for the tab and frame of the currently focused field
   */
  private getTotpFields(): AutofillField[] {
    const currentTabId = this.focusedFieldData?.tabId;
    const currentFrameId = this.focusedFieldData?.frameId;
    if (
      currentTabId === null ||
      currentTabId === undefined ||
      currentFrameId === null ||
      currentFrameId === undefined
    ) {
      return [];
    }
    const pageDetailsMap = this.pageDetailsForTab[currentTabId];
    const pageDetails = pageDetailsMap?.get(currentFrameId);

    const fields = pageDetails?.details?.fields || [];
    const totpFields = fields.filter((f: AutofillField) =>
      this.inlineMenuFieldQualificationService.isTotpField(f),
    );

    return totpFields;
  }

  /**
   * calculates the position and width for multi-input TOTP field inline menu
   * @param totpFieldArray - the TOTP fields used to evaluate the position of the menu
   */
  private calculateTotpMultiInputMenuBounds(totpFieldArray: AutofillField[]) {
    // Filter the fields based on the provided TOTP fields
    const filteredObjects = this.allFieldData.filter((obj) =>
      totpFieldArray.some((o) => o.opid === obj.opid),
    );

    // Return null if no matching objects are found
    if (filteredObjects.length === 0) {
      return null;
    }
    // Calculate the smallest left and largest right values to determine width
    const left = Math.min(
      ...filteredObjects.filter((obj) => rectHasSize(obj.rect)).map((obj) => obj.rect.left),
    );
    const largestRight = Math.max(
      ...filteredObjects.filter((obj) => rectHasSize(obj.rect)).map((obj) => obj.rect.right),
    );

    const width = largestRight - left;

    return { left, width };
  }

  /**
   * calculates the position for multi-input TOTP field inline button
   * @param totpFieldArray - the TOTP fields used to evaluate the position of the menu
   */
  private calculateTotpMultiInputButtonBounds(totpFieldArray: AutofillField[]) {
    const filteredObjects = this.allFieldData.filter((obj) =>
      totpFieldArray.some((o) => o.opid === obj.opid),
    );

    if (filteredObjects.length === 0) {
      return null;
    }

    const maxRight = Math.max(...filteredObjects.map((obj) => obj.rect.right));
    const maxObject = filteredObjects.find((obj) => obj.rect.right === maxRight);
    if (!maxObject) {
      return null;
    }
    const top = maxObject.rect.top - maxObject.rect.height * 0.39;
    const left = maxRight - maxObject.rect.height * 0.3;

    return { left, top };
  }

  /**
   * Updates the position of either the inline menu list or button. The position
   * is based on the focused field's position and dimensions.
   *
   * @param sender - The sender of the port message
   * @param overlayElement - The overlay element to update, either the list or button
   */
  private async updateInlineMenuPosition(
    sender: chrome.runtime.MessageSender,
    overlayElement?: string,
  ) {
    const focusedTabId = this.focusedFieldData?.tabId;
    const focusedFrameId = this.focusedFieldData?.frameId;
    if (
      !overlayElement ||
      !this.senderTabHasFocusedField(sender) ||
      !this.focusedFieldData ||
      !sender.tab ||
      focusedTabId === null ||
      focusedTabId === undefined ||
      focusedFrameId === null ||
      focusedFrameId === undefined
    ) {
      return;
    }

    this.cancelInlineMenuFadeInAndPositionUpdate();

    await BrowserApi.tabSendMessage(
      sender.tab,
      { command: "appendAutofillInlineMenuToDom", overlayElement },
      { frameId: 0 },
    );
    const subFrameOffsetsForTab = this.subFrameOffsetsForTab[focusedTabId];
    let subFrameOffsets: SubFrameOffsetData | null = null;
    if (subFrameOffsetsForTab) {
      const focusedFrameOffsets = subFrameOffsetsForTab.get(focusedFrameId);
      // `null` marks offsets invalidated by a reposition and awaiting rebuild. A missing entry
      // (e.g. the top frame) has no offsets to wait for.
      if (focusedFrameOffsets === null) {
        this.rebuildSubFrameOffsets$.next(sender);
        this.startUpdateInlineMenuPosition$.next(sender);
        return;
      }
      subFrameOffsets = focusedFrameOffsets ?? null;
    }

    if (overlayElement === AutofillOverlayElement.Button) {
      this.postMessageToPort(this.inlineMenuButtonPort, {
        command: "updateAutofillInlineMenuPosition",
        styles: this.getInlineMenuButtonPosition(subFrameOffsets),
      });
      this.startInlineMenuFadeIn$.next();

      return;
    }

    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuPosition",
      styles: this.getInlineMenuListPosition(subFrameOffsets),
      // Only the top frame knows its viewport, so it decides whether the list opens below the
      // field or flips above it; these edges are what it flips around.
      fieldBounds: this.getInlineMenuListFieldBounds(subFrameOffsets),
    });
    this.startInlineMenuFadeIn$.next();
  }

  /**
   * Triggers an update of the inline menu's visibility after the top level frame
   * appends the element to the DOM.
   *
   * @param message - The message received from the content script
   * @param sender - The sender of the port message
   */
  private updateInlineMenuElementIsVisibleStatus(
    { overlayElement, isVisible, forceUpdate }: UpdateInlineMenuVisibilityMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!forceUpdate && !this.senderTabHasFocusedField(sender)) {
      return;
    }

    if (!overlayElement || overlayElement === AutofillOverlayElement.Button) {
      this.isInlineMenuButtonVisible = isVisible ?? false;
    }

    if (!overlayElement || overlayElement === AutofillOverlayElement.List) {
      this.isInlineMenuListVisible = isVisible ?? false;
    }
  }

  /**
   * Returns the position of the currently open inline menu.
   */
  private getInlineMenuPosition(): InlineMenuPosition {
    return this.inlineMenuPosition;
  }

  /**
   * Posts a message to the inline menu elements to trigger a fade in of the inline menu.
   *
   * @param cancelFadeIn - Signal passed to debounced observable to cancel the fade in
   */
  private async triggerInlineMenuFadeIn(cancelFadeIn: boolean = false) {
    if (cancelFadeIn) {
      return;
    }

    const message = { command: "fadeInAutofillInlineMenuIframe" };
    this.postMessageToPort(this.inlineMenuButtonPort, message);
    this.postMessageToPort(this.inlineMenuListPort, message);
  }

  /**
   * Gets the position of the focused field and calculates the position
   * of the inline menu button based on the focused field's position and dimensions.
   */
  private getInlineMenuButtonPosition(subFrameOffsets: SubFrameOffsetData | null) {
    if (!this.focusedFieldData) {
      return {};
    }
    const subFrameTopOffset = subFrameOffsets?.top ?? 0;
    const subFrameLeftOffset = subFrameOffsets?.left ?? 0;

    const { width, height } = this.focusedFieldData.focusedFieldRects;
    let { top, left } = this.focusedFieldData.focusedFieldRects;
    const { paddingRight, paddingLeft } = this.focusedFieldData.focusedFieldStyles;
    let multiInputTotp = false;

    if (this.isTotpFieldForCurrentField()) {
      const totpFields = this.getTotpFields();
      if (totpFields.length > 1) {
        const bounds = this.calculateTotpMultiInputButtonBounds(totpFields);
        if (bounds) {
          ({ left, top } = bounds);
          multiInputTotp = true;
        }
      }
    }

    if (
      top === null ||
      top === undefined ||
      left === null ||
      left === undefined ||
      width === null ||
      width === undefined ||
      height === null ||
      height === undefined
    ) {
      return {};
    }

    // Cap the height used for sizing the button so tall fields (e.g. textareas for SSH public
    // keys) produce a button comparable to a normal single-line input rather than scaling the
    // icon up. Typical single-line inputs are under this cap and unaffected.
    const sizingHeight = Math.min(height, 40);

    // Snap the box the icon is centred in to whole pixels first, so a field at a fractional
    // position does not pick up rounding drift. Single-line inputs centre the icon on the whole
    // field. Textareas keep it on the first line (the top 40px), and multi-input TOTP keeps its
    // corner-badge anchor.
    const centringTop = Math.round(subFrameTopOffset + top);
    const centringHeight =
      this.focusedFieldData.focusedFieldIsTextArea || multiInputTotp
        ? Math.round(sizingHeight)
        : Math.round(subFrameTopOffset + top + height) - centringTop;

    // The icon is a small glyph next to the field's text, not a second control: about 40% of
    // the field height, kept between 14px and 18px so it reads like a native input adornment.
    const elementHeight = this.getInlineMenuButtonSize(sizingHeight * 0.42, centringHeight);
    const verticalGap = (centringHeight - elementHeight) / 2;
    const rightInset = Math.min(10, Math.max(6, (sizingHeight - elementHeight) / 2));

    const fieldPaddingRight = parseInt(paddingRight ?? "", 10);
    const fieldPaddingLeft = parseInt(paddingLeft ?? "", 10);

    const elementTopPosition = centringTop + verticalGap;
    // A field with extra right padding is reserving room for the site's own icon; sit just left of it.
    const elementRightEdge =
      fieldPaddingRight > fieldPaddingLeft
        ? subFrameLeftOffset + left + width - fieldPaddingRight - 2
        : subFrameLeftOffset + left + width - rightInset;
    const elementLeftPosition = elementRightEdge - elementHeight;

    const button = {
      top: Math.round(elementTopPosition),
      left: Math.round(elementLeftPosition),
      height: Math.round(elementHeight),
      width: Math.round(elementHeight),
    };
    this.inlineMenuPosition.button = button;

    return {
      top: `${button.top}px`,
      left: `${button.left}px`,
      height: `${button.height}px`,
      width: `${button.width}px`,
    };
  }

  /**
   * Picks the inline menu button size closest to `idealSize` within 14-18px that has the same
   * parity as `centringHeight`, so the space above and below the icon is a whole number of
   * pixels and the icon sits exactly on the field's centre line.
   *
   * @param idealSize - The preferred size, before clamping and rounding
   * @param centringHeight - The whole-pixel height the icon is centred in
   */
  private getInlineMenuButtonSize(idealSize: number, centringHeight: number) {
    const minSize = 14;
    const maxSize = 18;
    let bestSize = Math.min(maxSize, Math.max(minSize, Math.round(idealSize)));
    let bestDistance = Infinity;
    for (let size = minSize; size <= maxSize; size++) {
      const distance = Math.abs(size - idealSize);
      if ((centringHeight - size) % 2 === 0 && distance < bestDistance) {
        bestSize = size;
        bestDistance = distance;
      }
    }

    return bestSize;
  }

  /**
   * Gets the position of the focused field and calculates the position
   * of the inline menu list based on the focused field's position and dimensions.
   */
  private getInlineMenuListPosition(subFrameOffsets: SubFrameOffsetData | null) {
    if (!this.focusedFieldData) {
      return {};
    }
    const subFrameTopOffset = subFrameOffsets?.top ?? 0;
    const subFrameLeftOffset = subFrameOffsets?.left ?? 0;

    const { top, height } = this.focusedFieldData.focusedFieldRects;
    let { left, width } = this.focusedFieldData.focusedFieldRects;

    if (this.isTotpFieldForCurrentField()) {
      const totpFields = this.getTotpFields();
      const bounds =
        totpFields.length > 1 ? this.calculateTotpMultiInputMenuBounds(totpFields) : null;
      if (bounds) {
        ({ left, width } = bounds);
      }
    }

    if (
      top === null ||
      top === undefined ||
      left === null ||
      left === undefined ||
      width === null ||
      width === undefined ||
      height === null ||
      height === undefined
    ) {
      return {};
    }

    const list = {
      // A small gap lets the list read as a floating menu instead of part of the field.
      top: Math.round(top + height + subFrameTopOffset + 4),
      left: Math.round(left + subFrameLeftOffset),
      height: 0,
      width: Math.round(width),
    };
    this.inlineMenuPosition.list = list;

    return {
      width: `${list.width}px`,
      top: `${list.top}px`,
      left: `${list.left}px`,
    };
  }

  /**
   * Gets the focused field's top and bottom edges in the top frame, which the list iframe uses
   * to open below the field or, when there is no room below, above it.
   *
   * @param subFrameOffsets - The offsets of the sub frame that holds the field, if any
   */
  private getInlineMenuListFieldBounds(
    subFrameOffsets: SubFrameOffsetData | null,
  ): InlineMenuListFieldBounds | undefined {
    const { top, height } = this.focusedFieldData?.focusedFieldRects ?? {};
    if (top === null || top === undefined || height === null || height === undefined) {
      return undefined;
    }

    const fieldTop = Math.round(top + (subFrameOffsets?.top ?? 0));
    return { top: fieldTop, bottom: Math.round(top + (subFrameOffsets?.top ?? 0) + height) };
  }

  /**
   * Sets the focused field data to the data passed in the extension message.
   *
   * @param focusedFieldData - Contains the rects and styles of the focused field.
   * @param sender - The sender of the extension message
   */
  private setFocusedFieldData(
    { focusedFieldData, allFieldsRect }: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!focusedFieldData || !sender.tab?.id) {
      return;
    }
    if (
      this.focusedFieldData &&
      this.senderTabHasFocusedField(sender) &&
      !this.senderFrameHasFocusedField(sender)
    ) {
      const frameId = this.focusedFieldData.frameId;
      if (frameId !== null && frameId !== undefined) {
        BrowserApi.tabSendMessage(
          sender.tab,
          { command: "unsetMostRecentlyFocusedField" },
          { frameId },
        ).catch((error) => this.logService.error(error));
      }
    }

    const previousFocusedFieldData = this.focusedFieldData;
    const frameId = sender.frameId !== null && sender.frameId !== undefined ? sender.frameId : 0;
    if (
      previousFocusedFieldData?.tabId !== sender.tab.id ||
      previousFocusedFieldData?.frameId !== frameId ||
      previousFocusedFieldData?.focusedFieldOpid !== focusedFieldData.focusedFieldOpid
    ) {
      // The typed value and "Show all items" belong to the field they were entered in. Focused
      // field data is also re-sent for the same field (ArrowDown, repositioning), which keeps them.
      this.showAllInlineMenuItems = false;
      this.focusedFieldValue = "";
      this.resetInlineMenuSearch();
    }
    this.focusedFieldData = {
      ...focusedFieldData,
      tabId: sender.tab.id,
      frameId,
    };
    this.allFieldData = allFieldsRect ?? [];
    this.isFieldCurrentlyFocused = true;

    if (this.shouldUpdatePasswordGeneratorMenuOnFieldFocus()) {
      this.updateInlineMenuGeneratedPasswordOnFocus(sender.tab).catch((error) =>
        this.logService.error(error),
      );
      return;
    }

    if (this.shouldUpdateAccountCreationMenuOnFieldFocus(previousFocusedFieldData)) {
      this.updateInlineMenuAccountCreationDataOnFocus(previousFocusedFieldData, sender).catch(
        (error) => this.logService.error(error),
      );
      return;
    }

    if (
      focusedFieldData?.inlineMenuFillType === null ||
      focusedFieldData?.inlineMenuFillType === undefined ||
      !this.focusedFieldMatchesFillType(
        focusedFieldData.inlineMenuFillType,
        previousFocusedFieldData ?? undefined,
      ) ||
      // a TOTP field was just focused to - or unfocused from — a non-TOTP field
      // may want to generalize this logic if cipher inline menu types exceed [general cipher, TOTP]
      [focusedFieldData, previousFocusedFieldData].filter(
        (fd) => fd?.accountCreationFieldType === InlineMenuAccountCreationFieldType.Totp,
      ).length === 1
    ) {
      const updateAllCipherTypes = !this.focusedFieldMatchesFillType(
        CipherType.Login,
        focusedFieldData ?? undefined,
      );
      this.updateOverlayCiphers(updateAllCipherTypes).catch((error) =>
        this.logService.error(error),
      );
    }
  }

  /**
   * Identifies if a recently focused field should update as a password generation field.
   */
  private shouldUpdatePasswordGeneratorMenuOnFieldFocus() {
    return (
      this.isInlineMenuButtonVisible &&
      this.focusedFieldMatchesFillType(InlineMenuFillTypes.PasswordGeneration)
    );
  }

  /**
   * Handles updating the inline menu password generator on focus of a field.
   * In the case that the field has a value, will show the save login view.
   *
   * @param tab - The tab that the field is focused within
   */
  private async updateInlineMenuGeneratedPasswordOnFocus(tab: chrome.tabs.Tab | undefined) {
    if (!tab) {
      return;
    }
    if (await this.shouldShowSaveLoginInlineMenuList(tab)) {
      this.showSaveLoginInlineMenuList();
      return;
    }

    await this.updateGeneratedPassword();
  }

  /**
   * Triggers an update of populated identity ciphers when a login field is focused.
   *
   * @param previousFocusedFieldData - The data set of the previously focused field
   * @param sender - The sender of the extension message
   */
  private async updateInlineMenuAccountCreationDataOnFocus(
    previousFocusedFieldData: FocusedFieldData | null | undefined,
    sender: chrome.runtime.MessageSender,
  ) {
    if (sender.tab && (await this.shouldShowSaveLoginInlineMenuList(sender.tab))) {
      this.showSaveLoginInlineMenuList();
      return;
    }

    if (
      !previousFocusedFieldData ||
      !this.isInlineMenuButtonVisible ||
      (await this.getAuthStatus()) !== AuthenticationStatus.Unlocked
    ) {
      return;
    }

    if (
      this.focusedFieldMatchesFillType(CipherType.Login) &&
      this.focusedFieldMatchesAccountCreationType(InlineMenuAccountCreationFieldType.Password)
    ) {
      await this.updateGeneratedPassword();
      return;
    }

    if (sender.tab) {
      await this.updateInlineMenuListCiphers(sender.tab);
    }
  }

  /**
   * Identifies whether a newly focused field should trigger an update that
   * displays the account creation view within the inline menu.
   *
   * @param previousFocusedFieldData - The data set of the previously focused field
   */
  private shouldUpdateAccountCreationMenuOnFieldFocus(
    previousFocusedFieldData: FocusedFieldData | null,
  ) {
    const accountCreationFieldBlurred =
      this.focusedFieldMatchesFillType(
        InlineMenuFillTypes.AccountCreationUsername,
        previousFocusedFieldData ?? undefined,
      ) && !this.focusedFieldMatchesFillType(InlineMenuFillTypes.AccountCreationUsername);
    return accountCreationFieldBlurred || this.shouldShowInlineMenuAccountCreation();
  }

  /**
   * Sends a message to the list to show the save login inline menu list view. This view
   * is shown after a field is filled with a generated password.
   */
  private showSaveLoginInlineMenuList() {
    this.postMessageToPort(this.inlineMenuListPort, { command: "showSaveLoginInlineMenuList" });
  }

  /**
   * Awaits the next non-empty credential emitted by the credential pipeline.
   */
  private waitForNextCredential() {
    return firstValueFrom(this.credential$.pipe(skip(1), filter(Boolean), timeout(10_000)));
  }

  /**
   * Updates the generated password in the inline menu list.
   *
   * @param refreshPassword - Identifies whether the generated password should be refreshed
   */
  private async updateGeneratedPassword(refreshPassword: boolean = false) {
    if (!this.credential$.value || refreshPassword) {
      this.requestGeneratedPassword$.next({
        source: PasswordGenerateRequestSource.InlineMenu,
        type: Type.password,
      });
      const generatedPassword = await this.waitForNextCredential();
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "updateAutofillInlineMenuGeneratedPassword",
        generatedPassword,
        refreshPassword,
      });
      return;
    }

    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuGeneratedPassword",
      generatedPassword: this.credential$.value,
      refreshPassword,
    });
  }

  private generatorSettings(): UserStateSubject<PasswordGeneratorSettings> {
    if (this.passwordGeneratorSettings == null) {
      this.passwordGeneratorSettings = this.generatorService.settings(BuiltIn.password, {
        account$: this.accountService.activeAccount$.pipe(filter((a): a is Account => a !== null)),
      });
    }
    return this.passwordGeneratorSettings;
  }

  /**
   * The generator options the dropdown shows, or `null` when the user's generator is not the
   * password generator (a passphrase, say), whose options the dropdown does not edit.
   */
  private async inlineMenuGeneratorOptions(): Promise<InlineMenuGeneratorOptions | null> {
    try {
      const preferred = await firstValueFrom(
        this.generatorService.preferredAlgorithm$("password", {
          account$: this.accountService.activeAccount$.pipe(
            filter((a): a is Account => a !== null),
          ),
        }),
      );
      if (preferred?.id !== BuiltIn.password.id) {
        return null;
      }
      const { state, constraints } = await firstValueFrom(
        this.generatorSettings().withConstraints$.pipe(timeout(3_000)),
      );
      return {
        length: state.length ?? 14,
        uppercase: !!state.uppercase,
        lowercase: !!state.lowercase,
        number: !!state.number,
        special: !!state.special,
        lengthMin: constraints.length?.min ?? 5,
        lengthMax: constraints.length?.max ?? 128,
      };
    } catch (e) {
      this.logService.error(e);
      return null;
    }
  }

  private async sendInlineMenuGeneratorOptions(): Promise<void> {
    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuGeneratorOptions",
      generatorOptions: await this.inlineMenuGeneratorOptions(),
    });
  }

  /**
   * Saves generator options changed in the dropdown to the stored generator settings (policy
   * constraints still apply), then generates a new password with them and sends both back.
   */
  private async setInlineMenuGeneratorOptions(message: OverlayPortMessage): Promise<void> {
    const requested = message.generatorOptions;
    if (!requested) {
      return;
    }
    try {
      const settings = this.generatorSettings();
      const { state, constraints } = await firstValueFrom(
        settings.withConstraints$.pipe(timeout(3_000)),
      );
      const next: PasswordGeneratorSettings = { ...state };
      if (typeof requested.length === "number" && Number.isFinite(requested.length)) {
        // Within the policy's bounds, so the saved value can be recognised below.
        const min = constraints.length?.min ?? 5;
        const max = constraints.length?.max ?? 128;
        next.length = Math.min(max, Math.max(min, Math.round(requested.length)));
      }
      for (const key of ["uppercase", "lowercase", "number", "special"] as const) {
        if (typeof requested[key] === "boolean") {
          next[key] = requested[key];
        }
      }
      // A password needs at least one kind of character.
      if (!next.uppercase && !next.lowercase && !next.number && !next.special) {
        next.lowercase = true;
      }
      // Keep the minimums in step with the switches, as the popup generator does.
      next.minNumber = next.number ? Math.max(1, state.minNumber ?? 1) : 0;
      next.minSpecial = next.special ? Math.max(1, state.minSpecial ?? 1) : 0;
      next.minUppercase = next.uppercase ? (state.minUppercase ?? 0) : 0;
      next.minLowercase = next.lowercase ? (state.minLowercase ?? 0) : 0;
      settings.next(next);
      // Wait for the store to take the change before generating with it.
      await firstValueFrom(
        settings.withConstraints$.pipe(
          filter(
            ({ state: saved }) =>
              saved.length === next.length &&
              saved.uppercase === next.uppercase &&
              saved.lowercase === next.lowercase &&
              saved.number === next.number &&
              saved.special === next.special,
          ),
          timeout(1_500),
        ),
      ).catch((): null => null);
      await this.updateGeneratedPassword(true);
    } catch (e) {
      this.logService.error(e);
    }
    await this.sendInlineMenuGeneratorOptions();
  }

  /**
   * Triggers a fill of the generated password into the current tab. Will trigger
   * a focus of the last focused field after filling the password.
   *
   * @param port - The port of the sender
   */
  private async fillGeneratedPassword(port: chrome.runtime.Port) {
    if (!this.credential$.value || !port.sender) {
      return;
    }

    await this.withSenderTab(port.sender, async (senderTab) => {
      if (senderTab.id === undefined) {
        return;
      }

      const pageDetailsForTab = this.pageDetailsForTab[senderTab.id];
      if (!pageDetailsForTab) {
        return;
      }

      let pageDetails: PageDetail[] = Array.from(pageDetailsForTab.values());
      if (!pageDetails.length) {
        return;
      }

      // If our currently focused field is for a login form, we want to fill the current password field.
      // Otherwise, map over all page details and filter out fields that are not new password fields.
      // Targeted fields qualified as `newPassword` by targeting rules bypass the heuristic
      // check; the rules represent an explicit assertion that the field is a new-password
      // field, and heuristic keyword tokenization can miss compact names like `confirmPassword`.
      if (!this.focusedFieldMatchesFillType(CipherType.Login)) {
        pageDetails = this.getFilteredPageDetails(
          pageDetails,
          (field) =>
            (field.targeted === true &&
              field.fieldQualifier === AutofillTargetingRuleTypes.newPassword) ||
            this.inlineMenuFieldQualificationService.isNewPasswordField(field),
        );
      }

      const cipher = this.buildLoginCipherView({
        username: "",
        password: this.credential$.value,
        hostname: "",
        uri: "",
      });

      const generatedPasswordFill = await this.autofillOrchestrator.fillCipher({
        tab: senderTab,
        cipher,
        pageDetails,
        fillNewPassword: true,
        allowTotpAutofill: false,
        focusedFieldForm: this.focusedFieldData?.focusedFieldForm,
        focusedFieldOpid: this.focusedFieldData?.focusedFieldOpid,
        inlineMenuFillType: InlineMenuFillTypes.PasswordGeneration,
      });

      // The follow-on modify-login message only makes sense when a password was actually filled;
      // gate on the outcome so an attempt that placed nothing does not arm it.
      const frameId = this.focusedFieldData?.frameId;
      if (
        generatedPasswordFill.outcome === AutofillOutcome.Filled &&
        frameId !== null &&
        frameId !== undefined
      ) {
        globalThis.setTimeout(() => {
          BrowserApi.tabSendMessage(
            senderTab,
            {
              command: "generatedPasswordModifyLogin",
            },
            {
              frameId,
            },
          ).catch((error) => this.logService.error(error));
        }, 300);
      }
    });
  }

  /**
   * Verifies whether the save login inline menu view should be shown. This requires that
   * the login data on the page contains either a current or new password.
   *
   * @param tab - The tab to check for login data
   */
  private async shouldShowSaveLoginInlineMenuList(tab: chrome.tabs.Tab) {
    if (this.focusedFieldData?.tabId !== tab.id) {
      return false;
    }

    const loginData = await this.getInlineMenuFormFieldData(tab);
    if (!loginData) {
      return false;
    }

    // On password-generation fields the save prompt should only fire once a
    // new password has actually been entered. Gating on `loginData.password`
    // here would surface the prompt as soon as the *current* password field
    // on an update form is filled, which isn't a "save new login" signal.
    const hasAnyPassword = !!(loginData.password || loginData.newPassword);
    const hasNewPassword = !!loginData.newPassword;

    return (
      (hasAnyPassword && this.shouldShowInlineMenuAccountCreation()) ||
      (hasNewPassword && this.focusedFieldMatchesFillType(InlineMenuFillTypes.PasswordGeneration))
    );
  }

  /**
   * Gets the inline menu form field data from the provided tab.
   *
   * @param tab - The tab to get the form field data from
   */
  private async getInlineMenuFormFieldData(
    tab: chrome.tabs.Tab,
  ): Promise<ModifyLoginCipherFormData | undefined> {
    const frameId = this.focusedFieldData?.frameId;
    if (frameId === null || frameId === undefined) {
      return undefined;
    }
    return await BrowserApi.tabSendMessage(
      tab,
      {
        command: "getInlineMenuFormFieldData",
        ignoreFieldFocus: true,
      },
      { frameId },
    );
  }

  /**
   * Updates the inline menu's visibility based on the display property passed in the extension message.
   *
   * @param display - The display property of the inline menu, either "block" or "none"
   * @param sender - The sender of the extension message
   */
  private async toggleInlineMenuHidden(
    { isInlineMenuHidden, setTransparentInlineMenu }: ToggleInlineMenuHiddenMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!this.senderTabHasFocusedField(sender)) {
      return;
    }

    this.cancelInlineMenuFadeIn$.next(true);
    const display = isInlineMenuHidden ? "none" : "block";
    let styles: { display: string; opacity?: string } = { display };

    if (typeof setTransparentInlineMenu !== "undefined") {
      const opacity = setTransparentInlineMenu ? "0" : "1";
      styles = { ...styles, opacity };
    }

    const portMessage = { command: "toggleAutofillInlineMenuHidden", styles };
    if (this.inlineMenuButtonPort) {
      this.updateInlineMenuElementIsVisibleStatus(
        { overlayElement: AutofillOverlayElement.Button, isVisible: !isInlineMenuHidden },
        sender,
      );
      this.postMessageToPort(this.inlineMenuButtonPort, portMessage);
    }

    if (this.inlineMenuListPort) {
      this.isInlineMenuListVisible = !isInlineMenuHidden;
      this.updateInlineMenuElementIsVisibleStatus(
        { overlayElement: AutofillOverlayElement.List, isVisible: !isInlineMenuHidden },
        sender,
      );
      this.postMessageToPort(this.inlineMenuListPort, portMessage);
    }

    if (setTransparentInlineMenu) {
      this.startInlineMenuFadeIn$.next();
    }
  }

  /**
   * Sends a message to the currently active tab to open the autofill inline menu.
   *
   * @param sender - The sender of the port message
   * @param isOpeningFullInlineMenu - Identifies whether the full inline menu should be forced open regardless of other states
   */
  private async openInlineMenu(
    sender: chrome.runtime.MessageSender,
    isOpeningFullInlineMenu = false,
  ) {
    if (!sender?.tab) {
      return;
    }
    this.cancelInlineMenuDelayedClose$.next(true);

    if (isOpeningFullInlineMenu) {
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button);
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.List);
      return;
    }

    if (!(await this.checkFocusedFieldHasValue(sender.tab))) {
      await this.openInlineMenuOnEmptyField(sender);
      return;
    }

    await this.openInlineMenuOnFilledField(sender);
  }

  /**
   * Triggers logic that handles opening the inline menu on an empty form field.
   *
   * @param sender - The sender of the port message
   */
  private async openInlineMenuOnEmptyField(sender: chrome.runtime.MessageSender) {
    if ((await this.getInlineMenuVisibility()) === AutofillOverlayVisibility.OnFieldFocus) {
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button);
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.List);

      return;
    }

    if (this.inlineMenuListPort) {
      this.closeInlineMenu(sender, {
        forceCloseInlineMenu: true,
        overlayElement: AutofillOverlayElement.List,
      });
    }
    await this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button);
  }

  /**
   * Triggers logic that handles opening the inline menu on a form field that has a value.
   *
   * @param sender - The sender of the port message
   */
  private async openInlineMenuOnFilledField(sender: chrome.runtime.MessageSender) {
    if (sender.tab && (await this.shouldShowSaveLoginInlineMenuList(sender.tab))) {
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button);
      await this.updateInlineMenuPosition(sender, AutofillOverlayElement.List);
      return;
    }

    if (this.isInlineMenuListVisible) {
      this.closeInlineMenu(sender, {
        forceCloseInlineMenu: true,
        overlayElement: AutofillOverlayElement.List,
      });
    }
    await this.updateInlineMenuPosition(sender, AutofillOverlayElement.Button);
  }

  /**
   * Whether the page that asks should show its saved logins without waiting for a click on a
   * field. The page has found an empty sign-in field in view; this adds what only the background
   * knows.
   *
   * @param sender - The sender of the message
   */
  private async shouldOfferLoginsOnPageOpen(
    sender: chrome.runtime.MessageSender,
  ): Promise<boolean> {
    const tab = sender.tab;
    if (tab?.id == null || !tab.url || sender.frameId !== 0) {
      return false;
    }
    const host = Utils.getHostname(tab.url);
    const earlier = this.loginOffers.get(tab.id);
    if (!host || (earlier?.host === host && earlier.turnedDown)) {
      return false;
    }
    if (
      (await this.getInlineMenuVisibility()) !== AutofillOverlayVisibility.OnFieldFocus ||
      (await this.getAuthStatus()) !== AuthenticationStatus.Unlocked ||
      !(await firstValueFrom(this.autofillSettingsService.offerLoginsOnPageOpen$))
    ) {
      return false;
    }

    const activeUserId = await firstValueFrom(
      this.accountService.activeAccount$.pipe(getOptionalUserId),
    );
    if (!activeUserId) {
      return false;
    }
    const ciphers = await this.fillCipherPolicy.ciphersForUrl(
      tab.url,
      activeUserId,
      CipherUse.UserFill,
    );
    if (!ciphers.some((cipher) => cipher.type === CipherType.Login)) {
      return false;
    }

    this.loginOffers.delete(tab.id);
    if (this.loginOffers.size >= OFFERED_LOGINS_TABS_KEPT) {
      // Tab ids only grow: the oldest entry is a tab long gone or long since offered.
      this.loginOffers.delete(this.loginOffers.keys().next().value);
    }
    this.loginOffers.set(tab.id, { host, turnedDown: false });
    return true;
  }

  /**
   * The user was shown the logins of a page unasked and did something else: closed the list,
   * typed, or clicked on the page. The tab is not offered that site's logins again, so they are
   * not in the way on every page of it. Clicking a field still opens the list, and a login
   * filled from it makes the tab be offered again.
   */
  private loginOfferTurnedDown(sender: chrome.runtime.MessageSender) {
    const tab = sender.tab;
    const offer = tab?.id != null ? this.loginOffers.get(tab.id) : undefined;
    if (offer && tab?.url && sender.frameId === 0 && Utils.getHostname(tab.url) === offer.host) {
      offer.turnedDown = true;
    }
  }

  /**
   * Gets the inline menu's visibility setting from the settings service.
   */
  private async getInlineMenuVisibility(): Promise<InlineMenuVisibilitySetting> {
    return await firstValueFrom(this.autofillSettingsService.inlineMenuVisibility$);
  }

  /**
   * Gets the inline menu's visibility setting for Cards from the settings service.
   */
  private async getInlineMenuCardsVisibility(): Promise<boolean> {
    return await firstValueFrom(this.autofillSettingsService.showInlineMenuCards$);
  }

  /**
   * Gets the inline menu's visibility setting for Identities from the settings service.
   */
  private async getInlineMenuIdentitiesVisibility(): Promise<boolean> {
    return await firstValueFrom(this.autofillSettingsService.showInlineMenuIdentities$);
  }

  /**
   * Gets the inline menu's visibility setting for SSH keys from the settings service.
   */
  private async getInlineMenuSshKeysVisibility(): Promise<boolean> {
    return await firstValueFrom(this.autofillSettingsService.showInlineMenuSshKeys$);
  }

  /**
   * Gets the user's authentication status from the auth service.
   */
  private async getAuthStatus() {
    return await firstValueFrom(this.authService.activeAccountStatus$);
  }

  /**
   * Sends a message to the inline menu button to update its authentication status.
   */
  private async updateInlineMenuButtonAuthStatus() {
    this.postMessageToPort(this.inlineMenuButtonPort, {
      command: "updateInlineMenuButtonAuthStatus",
      authStatus: await this.getAuthStatus(),
    });
  }

  /**
   * Handles the inline menu button being clicked. If the user is not authenticated,
   * the vault will be unlocked. If the user is authenticated, the inline menu will
   * be opened.
   *
   * @param port - The port of the inline menu button
   */
  private async handleInlineMenuButtonClicked(port: chrome.runtime.Port) {
    this.cancelInlineMenuDelayedClose$.next(true);
    this.cancelInlineMenuFadeInAndPositionUpdate();

    if ((await this.getAuthStatus()) !== AuthenticationStatus.Unlocked) {
      await this.unlockVault(port);
      return;
    }

    if (port.sender) {
      await this.openInlineMenu(port.sender, true);
    }
  }

  /**
   * Facilitates opening the unlock popout window.
   *
   * @param port - The port of the inline menu list
   */
  /**
   * Unlocks the vault with the master password the user typed into the locked inline menu, then
   * brings the menu back with the page's logins. A wrong password is reported to the menu.
   *
   * @param message - The port message carrying the master password
   * @param port - The inline menu list port
   */
  private async unlockVaultWithMasterPassword(
    { masterPassword }: OverlayPortMessage,
    port: chrome.runtime.Port,
  ) {
    const sender = port.sender;
    if (!sender?.tab || !masterPassword || !this.masterPassword) {
      return;
    }

    if (!(await this.masterPassword.unlock(masterPassword))) {
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "inlineMenuMasterPasswordRejected",
      });
      return;
    }

    if (sender.tab.id != null && this.unlockingForPasskeyTabs.has(sender.tab.id)) {
      // A passkey request of this page was waiting for the unlock: it takes the open list from
      // here and puts its passkeys in it. Closing and reopening the list now would race it.
      return;
    }

    // The menu was built for a locked vault: close it and focus the field again, which opens it
    // with the logins.
    this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
    await this.updateOverlayCiphers(true, true);
  }

  /**
   * Checks the master password the user typed for an item that requires it, and then does what
   * the user chose the item for: fills it, or signs in with its passkey.
   *
   * @param message - The port message: the item, how it was chosen, the master password
   * @param port - The inline menu list port
   */
  private async confirmInlineMenuMasterPassword(
    { inlineMenuCipherId, usePasskey, masterPassword }: OverlayPortMessage,
    port: chrome.runtime.Port,
  ) {
    if (!port.sender?.tab || !inlineMenuCipherId || !masterPassword || !this.masterPassword) {
      return;
    }

    const pending = this.pendingMasterPassword;
    if (
      !pending ||
      pending.port !== port ||
      pending.tabId !== port.sender.tab.id ||
      pending.row !== inlineMenuCipherId ||
      pending.usePasskey !== !!usePasskey
    ) {
      return;
    }
    if (!(await this.masterPassword.verify(masterPassword))) {
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "inlineMenuMasterPasswordRejected",
      });
      return;
    }

    await this.fillInlineMenuCipher(
      { command: "fillCipher", inlineMenuCipherId, usePasskey },
      port,
      pending,
    );
  }

  /**
   * Takes the second password the user typed for a locked card the list asked about, and fills
   * the card with the number and code it unlocks. A wrong password is reported to the list.
   *
   * @param message - The port message: the item and the second password
   * @param port - The inline menu list port
   */
  private async confirmInlineMenuSecondPassword(
    {
      inlineMenuCipherId,
      secondPassword,
      confirmCard,
    }: Pick<OverlayPortMessage, "inlineMenuCipherId" | "secondPassword" | "confirmCard">,
    port: chrome.runtime.Port,
    tryRemembered = false,
  ) {
    if (
      !port.sender?.tab ||
      !inlineMenuCipherId ||
      (!tryRemembered &&
        confirmCard !== true &&
        (typeof secondPassword !== "string" || !secondPassword))
    ) {
      return;
    }

    const pending = this.pendingSecondPassword;
    if (
      !pending ||
      pending.port !== port ||
      pending.tabId !== port.sender.tab.id ||
      pending.row !== inlineMenuCipherId ||
      pending.tabUrl !== port.sender.tab.url ||
      pending.userId !== this.unlockedUserId
    ) {
      return;
    }

    const tab = port.sender.tab;
    const field = this.focusedFieldData;
    await this.autofillOrchestrator.collectPageDetails(tab, field?.frameId);
    if (pending !== this.pendingSecondPassword) {
      return;
    }

    // A sync can change the card or its re-prompt policy while the panel is open.
    const [cipher] = await this.fillCipherPolicy.ciphersForIds(
      pending.userId,
      [pending.cipherId],
      CipherUse.UserFill,
    );
    const pageRow = this.inlineMenuCiphers.get(pending.row);
    const row = pageRow ?? this.inlineMenuSearchCiphers.get(pending.row);
    const details = this.pageDetailsForTab[pending.tabId];
    if (
      pending !== this.pendingSecondPassword ||
      pending.port !== this.inlineMenuListMessageConnectorPort ||
      pending.userId !== this.unlockedUserId ||
      pending.tabUrl !== tab.url ||
      pending.tabId !== tab.id ||
      this.passkeyRequestTabs.has(pending.tabId) ||
      row?.id !== pending.cipherId ||
      row.type !== CipherType.Card ||
      !cipher ||
      cipher.id !== pending.cipherId ||
      cipher.isDeleted ||
      cipher.isArchived ||
      (cipher.reprompt !== CipherRepromptType.None && !pending.masterPasswordVerified) ||
      !(await cardFillNeedsSecondPassword(cipher, pending.userId))
    ) {
      return;
    }

    if (pending !== this.pendingSecondPassword) {
      return;
    }
    let lockedCardValues: CardSecrets | undefined;
    if (confirmCard === true) {
      const preview = pending.preview;
      if (!preview || preview.revision !== cipher.revisionDate?.getTime()) {
        return;
      }
      pending.preview = undefined;
      await cardLocks.update(pending.userId, { [cipher.id]: "locked" }, preview.check);
      lockedCardValues = preview.values;
    } else {
      const opened = await cardLocks
        .open(cipher, pending.userId, secondPassword, this.cipherService)
        .catch((): null => null);
      if (pending !== this.pendingSecondPassword) {
        return;
      }
      if (opened?.confirm) {
        pending.preview = {
          values: opened.values,
          check: opened.confirm,
          revision: cipher.revisionDate?.getTime(),
        };
        this.postMessageToPort(this.inlineMenuListPort, {
          command: "showInlineMenuSecondPasswordPrompt",
          inlineMenuCipherId,
          preview: opened.values,
          stale: opened.stale,
        });
        return;
      }
      lockedCardValues = opened?.values;
    }
    if (pending !== this.pendingSecondPassword || pending.userId !== this.unlockedUserId) {
      return;
    }
    if (!lockedCardValues && tryRemembered) {
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "showInlineMenuSecondPasswordPrompt",
        inlineMenuCipherId,
      });
      return;
    }
    if (!lockedCardValues) {
      this.postMessageToPort(this.inlineMenuListPort, {
        command: "inlineMenuSecondPasswordRejected",
      });
      return;
    }

    this.pendingSecondPassword = null;
    if (details?.size) {
      await this.commitInlineMenuFill(
        tab,
        cipher,
        field,
        Array.from(details.values()),
        pageRow ? pending.row : undefined,
        { lockedCardValues, lockedCardUserId: pending.userId },
      );
    }
  }

  private async unlockVault(port: chrome.runtime.Port) {
    const sender = port.sender;
    if (!sender?.tab) {
      return;
    }

    this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
    await this.openUnlockPopout(sender.tab, () =>
      this.intraprocessMessageSender.send(ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS, {
        data: {
          commandToRetry: {
            message: { command: "openAutofillInlineMenu" },
            [RETRY_SENDER]: sender,
          },
          target: "overlay.background",
        },
      }),
    );
  }

  /**
   * Triggers the opening of a vault item popout window associated
   * with the passed cipher ID.
   * @param inlineMenuCipherId - Cipher ID corresponding to the inlineMenuCiphers map. Does not correspond to the actual cipher's ID.
   * @param sender - The sender of the port message
   */
  private async viewSelectedCipher(
    { inlineMenuCipherId }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    if (
      inlineMenuCipherId === null ||
      inlineMenuCipherId === undefined ||
      inlineMenuCipherId === ""
    ) {
      return;
    }
    const cipher =
      this.inlineMenuCiphers.get(inlineMenuCipherId) ??
      this.inlineMenuSearchCiphers.get(inlineMenuCipherId);
    if (!cipher || !sender?.tab) {
      return;
    }

    this.closeInlineMenu(sender);

    // The manager asks for the master password itself when the item requires it.
    await this.openManagerTab(cipher.id);
  }

  /**
   * Facilitates redirecting focus to the inline menu list.
   */
  private focusInlineMenuList() {
    this.postMessageToPort(this.inlineMenuListPort, { command: "focusAutofillInlineMenuList" });
  }

  /**
   * Updates the authentication status for the user and opens the inline menu if
   * a followup command is present in the retained command.
   *
   * Unlike the other consumers this one still refreshes on a retry it cannot act on, because the
   * auth status and cipher list are stale either way. Only the inline menu is gated: it resolves
   * its tab from {@link BrowserApi.getTabFromCurrentWindowId}, so without a retained
   * {@link RETRY_SENDER} to focus first it would refocus a field on whichever tab happens to be
   * active rather than the one the retry named.
   *
   * @param data - The command the background retained when it opened the unlock popout
   * @see {@link RETRY_WHEN_UNLOCK_COMPLETED} for why this must not be read off `chrome.runtime`.
   */
  private async unlockCompleted(data: LockedVaultPendingNotificationsData) {
    await this.updateInlineMenuButtonAuthStatus();

    const retryNamesATab = data?.commandToRetry?.[RETRY_SENDER]?.tab != null;
    const openInlineMenu =
      retryNamesATab && data.commandToRetry.message?.command === "openAutofillInlineMenu";
    await this.updateOverlayCiphers(true, openInlineMenu);
  }

  /**
   * Gets the translations for the inline menu page.
   */
  private getInlineMenuTranslations(): Record<string, string> {
    if (
      !this.inlineMenuPageTranslations ||
      Object.keys(this.inlineMenuPageTranslations).length === 0
    ) {
      const translationKeys = [
        "addNewCardItemAria",
        "addNewIdentityItemAria",
        "addNewLoginItemAria",
        "addNewVaultItem",
        "autofillAndSaveThisSite",
        "autofillOnly",
        "back",
        "clearSearch",
        "inlineMenuFrameFillBlocked",
        "inlineMenuNarrowSearch",
        "inlineMenuNotSavedForThisSite",
        "inlineMenuNoWebsiteSaved",
        "inlineMenuOpenItem",
        "inlineMenuRepromptFillBlocked",
        "inlineMenuShowAllItems",
        "noItemsMatchSearch",
        "searchVault",
        "authenticating",
        "cardNumberEndsWith",
        "fillCredentialsFor",
        "fillGeneratedPassword",
        "fillVerificationCode",
        "fillVerificationCodeAria",
        "generatedPassword",
        "lowercaseAriaLabel",
        "logInWithPasskeyAriaLabel",
        "newCard",
        "newIdentity",
        "newItem",
        "newLogin",
        "noItemsToShow",
        "opensInANewTab",
        // the notices about a passkey request the vault cannot meet
        "passkeyAlreadyExists",
        "noPasskeysFoundForThisApplication",
        "useDeviceOrHardwareKey",
        "close",
        // the "Save passkey" panel of a passkey registration
        "overwritePasskey",
        "overwritePasskeyAlert",
        "savePasskeyToSavedLogin",
        "savePasskey",
        "savePasskeyNewLogin",
        "cancel",
        // the master password panel: unlocking in the list, confirming an item that requires it
        "masterPass",
        "unlock",
        "unlockMethods",
        "invalidMasterPassword",
        "passwordConfirmation",
        "confirm",
        "fill",
        // the second password panel of a locked card
        "inlineMenuSecondPassword",
        "inlineMenuSecondPasswordInvalid",
        "cardLockCorrect",
        "cardLockVerify",
        "cardLockVerifyAgain",
        "inlineMenuSecondPasswordSubtitle",
        "opensInANewWindow",
        "typePasskey",
        "passwordRegenerated",
        "regeneratePassword",
        // the generator options under the generated password
        "options",
        "length",
        "uppercaseLabel",
        "lowercaseLabel",
        "numbersLabel",
        "numbersDescription",
        "specialCharactersDescription",
        "lowercaseDescription",
        "uppercaseDescription",
        "saveToBitwarden",
        "toggleBitwardenVaultOverlay",
        "totpCodeAria",
        "totpSecondsSpanAria",
        "unlockAccount",
        "unlockAccountAria",
        "unlockYourAccountToViewAutofillSuggestions",
        "uppercaseAriaLabel",
        "username",
        "view",
        ...Object.values(specialCharacterToKeyMap),
      ];
      this.inlineMenuPageTranslations = translationKeys.reduce(
        (acc: Record<string, string>, key) => {
          acc[key] = this.i18nService.translate(key);
          return acc;
        },
        {},
      );
    }

    const translations = this.inlineMenuPageTranslations;
    return translations !== null && translations !== undefined ? translations : {};
  }

  /**
   * Facilitates redirecting focus out of one of the
   * inline menu elements to elements on the page.
   *
   * @param direction - The direction to redirect focus to (either "next", "previous" or "current)
   * @param sender - The sender of the port message
   */
  private redirectInlineMenuFocusOut(
    { direction }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    if (!direction || !sender?.tab) {
      return;
    }

    BrowserApi.tabSendMessageData(sender.tab, "redirectAutofillInlineMenuFocusOut", {
      direction,
    }).catch((error) => this.logService.error(error));
  }

  /**
   * Triggers adding a new vault item from the overlay. Gathers data
   * input by the user before calling to open the add/edit window.
   *
   * @param addNewCipherType - The type of cipher to add
   * @param sender - The sender of the port message
   */
  private getNewVaultItemDetails(
    { addNewCipherType }: OverlayPortMessage,
    { sender }: chrome.runtime.Port,
  ) {
    if (!addNewCipherType || !sender?.tab || !this.senderTabHasFocusedField(sender)) {
      return;
    }

    this.currentAddNewItemData = { addNewCipherType, sender };
    BrowserApi.tabSendMessage(sender.tab, {
      command: "addNewVaultItemFromOverlay",
      addNewCipherType,
    }).catch((error) => this.logService.error(error));
  }

  /**
   * Handles adding a new vault item from the overlay. Gathers data login
   * data captured in the extension message.
   *
   * @param addNewCipherType - The type of cipher to add
   * @param login - The login data captured from the extension message
   * @param card - The card data captured from the extension message
   * @param identity - The identity data captured from the extension message
   * @param sender - The sender of the extension message
   */
  private async addNewVaultItem(
    { addNewCipherType, login, card, identity }: OverlayAddNewItemMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (
      !this.currentAddNewItemData ||
      sender.tab?.id !== this.currentAddNewItemData.sender.tab?.id ||
      !addNewCipherType ||
      this.currentAddNewItemData.addNewCipherType !== addNewCipherType
    ) {
      return;
    }

    if (login && this.isAddingNewLogin()) {
      this.updateCurrentAddNewItemLogin(login, sender);
    }

    if (card && this.isAddingNewCard()) {
      this.updateCurrentAddNewItemCard(card);
    }

    if (identity && this.isAddingNewIdentity()) {
      this.updateCurrentAddNewItemIdentity(identity);
    }

    const data = this.currentAddNewItemData;
    if (data) {
      this.addNewVaultItem$.next(data);
    }
  }

  /**
   * Identifies if the current add new item data is for adding a new login.
   */
  private isAddingNewLogin() {
    return this.currentAddNewItemData?.addNewCipherType === CipherType.Login;
  }

  /**
   * Identifies if the current add new item data is for adding a new card.
   */
  private isAddingNewCard() {
    return this.currentAddNewItemData?.addNewCipherType === CipherType.Card;
  }

  /**
   * Identifies if the current add new item data is for adding a new identity.
   */
  private isAddingNewIdentity() {
    return this.currentAddNewItemData?.addNewCipherType === CipherType.Identity;
  }

  /**
   * Identifies if the current add new item data is for adding a new identity.
   */
  private isAddingNewSshKey() {
    return this.currentAddNewItemData?.addNewCipherType === CipherType.SshKey;
  }

  /**
   * Updates the current add new item data with the provided login data. If the
   * login data is already present, the data will be merged with the existing data.
   *
   * @param login - The login data captured from the extension message
   * @param sender - The sender of the extension message
   */
  private updateCurrentAddNewItemLogin(
    login: NewLoginCipherData,
    sender: chrome.runtime.MessageSender,
  ) {
    if (!this.currentAddNewItemData) {
      return;
    }
    const { username, password } = login;

    if (this.partialLoginDataFoundInSubFrame(sender, login)) {
      login.uri = "";
      login.hostname = "";
    }

    if (!this.currentAddNewItemData.login) {
      this.currentAddNewItemData.login = login;
      return;
    }

    const currentLoginData = this.currentAddNewItemData.login;
    if (sender.frameId === 0 && currentLoginData.hostname && !username && !password) {
      login.uri = "";
      login.hostname = "";
    }

    this.currentAddNewItemData.login = {
      uri: login.uri || currentLoginData.uri,
      hostname: login.hostname || currentLoginData.hostname,
      username: username || currentLoginData.username,
      password: password || currentLoginData.password,
    };
  }

  /**
   * Handles verifying if the login data for a tab is separated between various
   * iframe elements. If that is the case, we want to ignore the login uri and
   * domain to ensure the top frame is treated as the primary source of login data.
   *
   * @param sender - The sender of the extension message
   * @param login - The login data captured from the extension message
   */
  private partialLoginDataFoundInSubFrame(
    sender: chrome.runtime.MessageSender,
    login: NewLoginCipherData,
  ) {
    const { frameId } = sender;
    const { username, password } = login;

    return frameId !== 0 && (!username || !password);
  }

  /**
   * Updates the current add new item data with the provided card data. If the
   * card data is already present, the data will be merged with the existing data.
   *
   * @param card - The card data captured from the extension message
   */
  private updateCurrentAddNewItemCard(card: NewCardCipherData) {
    if (!this.currentAddNewItemData) {
      return;
    }
    if (!this.currentAddNewItemData.card) {
      this.currentAddNewItemData.card = card;
      return;
    }

    const currentCardData = this.currentAddNewItemData.card;
    this.currentAddNewItemData.card = {
      cardholderName: card.cardholderName || currentCardData.cardholderName,
      number: card.number || currentCardData.number,
      expirationMonth: card.expirationMonth || currentCardData.expirationMonth,
      expirationYear: card.expirationYear || currentCardData.expirationYear,
      expirationDate: card.expirationDate || currentCardData.expirationDate,
      cvv: card.cvv || currentCardData.cvv,
    };
  }

  /**
   * Updates the current add new item data with the provided identity data. If the
   * identity data is already present, the data will be merged with the existing data.
   *
   * @param identity - The identity data captured from the extension message
   */
  private updateCurrentAddNewItemIdentity(identity: NewIdentityCipherData) {
    if (!this.currentAddNewItemData) {
      return;
    }
    if (!this.currentAddNewItemData.identity) {
      this.currentAddNewItemData.identity = identity;
      return;
    }

    const currentIdentityData = this.currentAddNewItemData.identity;
    this.currentAddNewItemData.identity = {
      title: identity.title || currentIdentityData.title,
      firstName: identity.firstName || currentIdentityData.firstName,
      middleName: identity.middleName || currentIdentityData.middleName,
      lastName: identity.lastName || currentIdentityData.lastName,
      fullName: identity.fullName || currentIdentityData.fullName,
      address1: identity.address1 || currentIdentityData.address1,
      address2: identity.address2 || currentIdentityData.address2,
      address3: identity.address3 || currentIdentityData.address3,
      city: identity.city || currentIdentityData.city,
      state: identity.state || currentIdentityData.state,
      postalCode: identity.postalCode || currentIdentityData.postalCode,
      country: identity.country || currentIdentityData.country,
      company: identity.company || currentIdentityData.company,
      phone: identity.phone || currentIdentityData.phone,
      email: identity.email || currentIdentityData.email,
      username: identity.username || currentIdentityData.username,
    };
  }

  /**
   * Handles building a new cipher and opening the add/edit vault item popout.
   *
   * @param login - The login data captured from the extension message
   * @param card - The card data captured from the extension message
   * @param identity - The identity data captured from the extension message
   * @param sender - The sender of the extension message
   */
  private async buildCipherAndOpenAddEditVaultItemPopout({
    login,
    card,
    identity,
    sender,
    addNewCipherType,
  }: CurrentAddNewItemData) {
    const cipherView = this.buildNewVaultItemCipherView({
      login,
      card,
      identity,
      addNewCipherType,
    });

    if (!cipherView) {
      this.currentAddNewItemData = null;
      return;
    }

    try {
      this.closeInlineMenu(sender);
      const activeUserId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      if (
        login &&
        cipherView.type === CipherType.Login &&
        !(await this.fillCipherPolicy.canOfferSave(
          {
            uri: login.uri || sender.tab?.url || "",
            username: login.username,
            password: login.password,
          },
          activeUserId,
        ))
      ) {
        cipherView.login.password = "";
      }
      await this.cipherService.setAddEditCipherInfo(
        {
          cipher: cipherView,
          collectionIds: cipherView.collectionIds,
        },
        activeUserId,
      );

      if (sender.tab) {
        await this.openAddEditVaultItemPopout(sender.tab, {
          cipherId: cipherView.id,
          cipherType: addNewCipherType ?? CipherType.Login,
          fillAfterSave: true,
        });
      }
    } catch (error) {
      this.logService.error("Error building cipher and opening add/edit vault item popout", error);
    }

    this.currentAddNewItemData = null;
  }

  /**
   * Builds and returns a new cipher view with the provided vault item data.
   *
   * @param login - The login data captured from the extension message
   * @param card - The card data captured from the extension message
   * @param identity - The identity data captured from the extension message
   */
  private buildNewVaultItemCipherView({
    login,
    card,
    identity,
    addNewCipherType,
  }: OverlayAddNewItemMessage): CipherView | undefined {
    if (login && this.isAddingNewLogin()) {
      return this.buildLoginCipherView(login);
    }

    if (card && this.isAddingNewCard()) {
      return this.buildCardCipherView(card);
    }

    if (identity && this.isAddingNewIdentity()) {
      return this.buildIdentityCipherView(identity);
    }

    if (this.isAddingNewSshKey()) {
      return this.buildSshKeyCipherView();
    }
  }

  /**
   * Builds a new, empty SSH key cipher view. SSH keys cannot be captured from the page, so
   * the add/edit popout is opened with a blank item for the user to fill in.
   */
  private buildSshKeyCipherView() {
    const cipherView = new CipherView();
    cipherView.name = "";
    cipherView.folderId = undefined;
    cipherView.type = CipherType.SshKey;
    cipherView.sshKey = new SshKeyView();

    return cipherView;
  }

  /**
   * Builds a new login cipher view with the provided login data.
   *
   * @param login - The login data captured from the extension message
   */
  private buildLoginCipherView(login: NewLoginCipherData) {
    const uriView = new LoginUriView();
    uriView.uri = typeof login.uri === "string" ? login.uri : "";

    const loginView = new LoginView();
    loginView.uris = [uriView];
    loginView.username = login.username || "";
    loginView.password = login.password || "";

    const cipherView = new CipherView();
    const uriForHostname = typeof login.uri === "string" ? login.uri : "";
    cipherView.name = (Utils.getHostname(uriForHostname) || login.hostname).replace(/^www\./, "");
    cipherView.folderId = undefined;
    cipherView.type = CipherType.Login;
    cipherView.login = loginView;

    return cipherView;
  }

  /**
   * Builds a new card cipher view with the provided card data.
   *
   * @param card - The card data captured from the extension message
   */
  private buildCardCipherView(card: NewCardCipherData) {
    const cardView = new CardView();
    cardView.cardholderName = card.cardholderName || "";
    cardView.number = card.number || "";
    cardView.code = card.cvv || "";
    cardView.brand = card.number ? CardView.getCardBrandByPatterns(card.number) : "";

    // If there's a combined expiration date value and no individual month or year values,
    // try to parse them from the combined value
    if (card.expirationDate && !card.expirationMonth && !card.expirationYear) {
      const [parsedYear, parsedMonth] = parseYearMonthExpiry(card.expirationDate);

      cardView.expMonth = parsedMonth || "";
      cardView.expYear = parsedYear || "";
    } else {
      cardView.expMonth = card.expirationMonth || "";
      cardView.expYear = card.expirationYear || "";
    }

    const cipherView = new CipherView();
    cipherView.name = "";
    cipherView.folderId = undefined;
    cipherView.type = CipherType.Card;
    cipherView.card = cardView;

    return cipherView;
  }

  /**
   * Builds a new identity cipher view with the provided identity data.
   *
   * @param identity - The identity data captured from the extension message
   */
  private buildIdentityCipherView(identity: NewIdentityCipherData) {
    const identityView = new IdentityView();
    identityView.title = identity.title || "";
    identityView.firstName = identity.firstName || "";
    identityView.middleName = identity.middleName || "";
    identityView.lastName = identity.lastName || "";
    identityView.address1 = identity.address1 || "";
    identityView.address2 = identity.address2 || "";
    identityView.address3 = identity.address3 || "";
    identityView.city = identity.city || "";
    identityView.state = identity.state || "";
    identityView.postalCode = identity.postalCode || "";
    identityView.country = identity.country || "";
    identityView.company = identity.company || "";
    identityView.phone = identity.phone || "";
    identityView.email = identity.email || "";
    identityView.username = identity.username || "";

    if (identity.fullName && !identityView.firstName && !identityView.lastName) {
      this.buildIdentityNameParts(identity, identityView);
    }

    const cipherView = new CipherView();
    cipherView.name = "";
    cipherView.folderId = undefined;
    cipherView.type = CipherType.Identity;
    cipherView.identity = identityView;

    return cipherView;
  }

  /**
   * Splits the identity full name into first, middle, and last name parts.
   *
   * @param identity - The identity data captured from the extension message
   * @param identityView - The identity view to update
   */
  private buildIdentityNameParts(identity: NewIdentityCipherData, identityView: IdentityView) {
    const fullNameParts = identity.fullName.split(" ");
    if (fullNameParts.length === 1) {
      identityView.firstName = fullNameParts[0] || "";

      return;
    }

    if (fullNameParts.length === 2) {
      identityView.firstName = fullNameParts[0] || "";
      identityView.lastName = fullNameParts[1] || "";

      return;
    }

    identityView.firstName = fullNameParts[0] || "";
    identityView.middleName = fullNameParts[1] || "";
    identityView.lastName = fullNameParts[2] || "";
  }

  /**
   * Updates the property that identifies if a form field set up for the inline menu is currently focused.
   *
   * @param message - The message received from the web page
   * @param sender - The sender of the port message
   */
  private updateIsFieldCurrentlyFocused(
    message: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
  ) {
    if (this.focusedFieldData && !this.senderFrameHasFocusedField(sender)) {
      return;
    }

    this.isFieldCurrentlyFocused = message.isFieldCurrentlyFocused ?? false;
  }

  /**
   * Allows a content script to check if a form field setup for the inline menu is currently focused.
   */
  private checkIsFieldCurrentlyFocused() {
    return this.isFieldCurrentlyFocused;
  }

  /**
   * Updates the property that identifies if a form field is currently being autofilled.
   *
   * @param message - The message received from the web page
   */
  private updateIsFieldCurrentlyFilling(message: OverlayBackgroundExtensionMessage) {
    this.isFieldCurrentlyFilling = message.isFieldCurrentlyFilling ?? false;
  }

  /**
   * Allows a content script to check if a form field is currently being autofilled.
   */
  private checkIsFieldCurrentlyFilling() {
    return this.isFieldCurrentlyFilling;
  }

  /**
   * Returns the visibility status of the inline menu button.
   */
  private checkIsInlineMenuButtonVisible(): boolean {
    return this.isInlineMenuButtonVisible;
  }

  /**
   * Returns the visibility status of the inline menu list.
   */
  private checkIsInlineMenuListVisible(): boolean {
    return this.isInlineMenuListVisible;
  }

  /**
   * Responds to the content script's request to check if the inline menu ciphers are populated.
   * This will return true only if the sender is the focused field's tab and the inline menu
   * ciphers are populated.
   *
   * @param sender - The sender of the message
   */
  private checkIsInlineMenuCiphersPopulated(sender: chrome.runtime.MessageSender) {
    return this.senderTabHasFocusedField(sender) && this.currentInlineMenuCiphersCount > 0;
  }

  /**
   * Triggers an update in the meta "color-scheme" value within the inline menu button.
   * This is done to ensure that the button element has a transparent background, which
   * is accomplished by setting the "color-scheme" meta value of the button iframe to
   * the same value as the page's meta "color-scheme" value.
   */
  private updateInlineMenuButtonColorScheme() {
    this.postMessageToPort(this.inlineMenuButtonPort, {
      command: "updateAutofillInlineMenuColorScheme",
    });
  }

  /**
   * Triggers an update in the inline menu list's height.
   *
   * @param message - Contains the dimensions of the inline menu list
   */
  private updateInlineMenuListHeight(message: OverlayBackgroundExtensionMessage) {
    const parsedHeight = parseInt(String(message.styles?.height ?? ""), 10);
    if (this.inlineMenuPosition.list && parsedHeight > 0) {
      this.inlineMenuPosition.list.height = parsedHeight;
    }

    this.postMessageToPort(this.inlineMenuListPort, {
      command: "updateAutofillInlineMenuPosition",
      styles: message.styles,
    });
  }

  /**
   * Handles verifying whether the inline menu should be repositioned. This is used to
   * guard against removing the inline menu when other frames trigger a resize event.
   *
   * @param sender - The sender of the message
   */
  private checkShouldRepositionInlineMenu(sender: chrome.runtime.MessageSender): boolean {
    if (!this.focusedFieldData || !this.senderTabHasFocusedField(sender)) {
      return false;
    }

    if (this.senderFrameHasFocusedField(sender)) {
      return true;
    }

    if (!this.senderHasValidTab(sender)) {
      return false;
    }
    const subFrameOffsetsForTab = this.subFrameOffsetsForTab[sender.tab.id];
    if (subFrameOffsetsForTab) {
      const frameId = sender.frameId;
      for (const value of subFrameOffsetsForTab.values()) {
        if (frameId !== null && frameId !== undefined && value?.parentFrameIds?.includes(frameId)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Identifies if the sender tab is the same as the focused field's tab.
   *
   * @param sender - The sender of the message
   */
  private senderTabHasFocusedField(sender: chrome.runtime.MessageSender) {
    return sender.tab?.id === this.focusedFieldData?.tabId;
  }

  /**
   * Identifies if the sender frame is the same as the focused field's frame.
   *
   * @param sender - The sender of the message
   */
  private senderFrameHasFocusedField(sender: chrome.runtime.MessageSender) {
    if (!this.focusedFieldData) {
      return false;
    }

    const { tabId, frameId } = this.focusedFieldData;
    return sender.tab?.id === tabId && sender.frameId === frameId;
  }

  /**
   * Triggers when a scroll or resize event occurs within a tab. Will reposition the inline menu
   * if the focused field is within the viewport.
   *
   * @param sender - The sender of the message
   */
  private async triggerOverlayReposition(sender: chrome.runtime.MessageSender) {
    if (!this.checkShouldRepositionInlineMenu(sender)) {
      return;
    }

    this.resetFocusedFieldSubFrameOffsets(sender);
    this.cancelInlineMenuFadeInAndPositionUpdate();
    this.toggleInlineMenuHidden({ isInlineMenuHidden: true }, sender).catch((error) =>
      this.logService.error(error),
    );
    this.repositionInlineMenu$.next(sender);
  }

  /**
   * Sets the sub frame offsets for the currently focused field's frame to a null value .
   * This ensures that we can delay presentation of the inline menu after a reposition
   * event if the user clicks on a field before the sub frames can be rebuilt.
   *
   * @param sender
   */
  private resetFocusedFieldSubFrameOffsets(sender: chrome.runtime.MessageSender) {
    if (
      this.focusedFieldData?.frameId !== null &&
      this.focusedFieldData?.frameId !== undefined &&
      this.focusedFieldData.frameId > 0 &&
      this.senderHasValidTab(sender) &&
      this.subFrameOffsetsForTab[sender.tab.id]
    ) {
      this.subFrameOffsetsForTab[sender.tab.id].set(this.focusedFieldData.frameId, null);
    }
  }

  /**
   * Triggers when a focus event occurs within a tab. Will reposition the inline menu
   * if the focused field is within the viewport.
   *
   * @param sender - The sender of the message
   */
  private async triggerSubFrameFocusInRebuild(sender: chrome.runtime.MessageSender) {
    this.cancelInlineMenuFadeInAndPositionUpdate();
    this.resetFocusedFieldSubFrameOffsets(sender);
    this.rebuildSubFrameOffsets$.next(sender);
    this.repositionInlineMenu$.next(sender);
  }

  /**
   * Handles determining if the inline menu should be repositioned or closed, and initiates
   * the process of calculating the new position of the inline menu.
   *
   * @param sender - The sender of the message
   */
  private repositionInlineMenu = async (sender: chrome.runtime.MessageSender) => {
    if (sender.tab === null || sender.tab === undefined) {
      return;
    }
    this.cancelInlineMenuFadeInAndPositionUpdate();
    if (!this.isFieldCurrentlyFocused && !this.isInlineMenuButtonVisible) {
      await this.closeInlineMenuAfterReposition(sender);
      return;
    }

    const focusedFrameId = this.focusedFieldData?.frameId;
    const isFieldWithinViewport = await BrowserApi.tabSendMessage(
      sender.tab,
      { command: "checkIsMostRecentlyFocusedFieldWithinViewport" },
      { frameId: focusedFrameId },
    );
    if (!isFieldWithinViewport) {
      await this.closeInlineMenuAfterReposition(sender);
      return;
    }

    if (focusedFrameId !== null && focusedFrameId !== undefined && focusedFrameId > 0) {
      this.rebuildSubFrameOffsets$.next(sender);
    }

    this.startUpdateInlineMenuPosition$.next(sender);
  };

  /**
   * Triggers a closure of the inline menu during a reposition event.
   *
   * @param sender - The sender of the message
   */
  private async closeInlineMenuAfterReposition(sender: chrome.runtime.MessageSender) {
    await this.toggleInlineMenuHidden(
      { isInlineMenuHidden: false, setTransparentInlineMenu: true },
      sender,
    );
    this.closeInlineMenu(sender, { forceCloseInlineMenu: true });
  }

  /**
   * Cancels the observables that update the position and fade in of the inline menu.
   */
  private cancelInlineMenuFadeInAndPositionUpdate() {
    this.cancelInlineMenuFadeIn$.next(true);
    this.cancelUpdateInlineMenuPosition$.next();
  }

  /**
   * Sets up the extension message listeners for the overlay.
   */
  private setupExtensionListeners() {
    BrowserApi.messageListener("overlay.background", this.handleExtensionMessage);
    BrowserApi.addListener(chrome.webNavigation.onCommitted, this.handleWebNavigationOnCommitted);
    BrowserApi.addListener(chrome.runtime.onConnect, this.handlePortOnConnect);

    this.messageListener
      .messages$(RETRY_WHEN_UNLOCK_COMPLETED)
      .pipe(filter((message) => !isExternalMessage(message)))
      .subscribe(({ data }) => {
        this.unlockCompleted(data).catch((error) => this.logService.error(error));
      });
  }

  /**
   * Handles extension messages sent to the extension background.
   *
   * @param message - The message received from the extension
   * @param sender - The sender of the message
   * @param sendResponse - The response to send back to the sender
   */
  private handleExtensionMessage = (
    message: OverlayBackgroundExtensionMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: any) => void,
  ) => {
    const handler: CallableFunction | undefined = this.extensionMessageHandlers[message?.command];
    if (!handler) {
      return;
    }

    const messageResponse = handler({ message, sender });
    if (typeof messageResponse === "undefined") {
      return;
    }

    Promise.resolve(messageResponse)
      .then((response) => sendResponse(response))
      .catch((error) => this.logService.error(error));
    return true;
  };

  /**
   * Handles clearing page details and sub frame offsets when a frame or tab navigation event occurs.
   *
   * @param details - The details of the web navigation event
   */
  private handleWebNavigationOnCommitted = (
    details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
  ) => {
    const { frameId, tabId } = details;
    if (
      this.preselectedPasskey?.tabId === tabId &&
      (frameId === 0 || this.preselectedPasskey.frameId === frameId)
    ) {
      this.preselectedPasskey = null;
    }
    if (frameId === 0 && this.pendingMasterPassword?.tabId === tabId) {
      this.pendingMasterPassword = null;
    }
    if (
      this.pendingSecondPassword?.tabId === tabId &&
      (frameId === 0 || frameId === this.pendingSecondPassword.frameId)
    ) {
      this.pendingSecondPassword = null;
    }
    const subFrames = this.subFrameOffsetsForTab[tabId];
    if (frameId === 0) {
      // An address typed into the address bar, or a bookmark, is the user coming to the site
      // anew: what they turned down on an earlier visit in this tab no longer says anything.
      if (FRESH_VISIT_TRANSITIONS.has(details.transitionType)) {
        this.loginOffers.delete(tabId);
      }
      this.removePageDetails(tabId);
      if (subFrames) {
        subFrames.clear();
        delete this.subFrameOffsetsForTab[tabId];
      }
      return;
    }

    if (subFrames && subFrames.has(frameId)) {
      subFrames.delete(frameId);
    }
  };

  /**
   * Handles the connection of a port to the extension background.
   *
   * @param port - The port that connected to the extension background
   */
  private handlePortOnConnect = async (port: chrome.runtime.Port) => {
    if (!this.validPortConnections.has(port.name)) {
      return;
    }

    this.storeOverlayPort(port);
    port.onMessage.addListener(this.handleOverlayElementPortMessage);

    const isInlineMenuListPort = port.name === AutofillOverlayPort.List;
    if (isInlineMenuListPort) {
      this.resetInlineMenuSearch();
    }
    const isInlineMenuButtonPort = port.name === AutofillOverlayPort.Button;
    if (!isInlineMenuListPort && !isInlineMenuButtonPort) {
      return;
    }

    if (!port.sender || !this.senderHasValidTab(port.sender)) {
      return;
    }
    if (!this.portKeyForTab[port.sender.tab.id]) {
      this.portKeyForTab[port.sender.tab.id] = generateRandomChars(12);
    }

    port.onDisconnect.addListener(this.handlePortOnDisconnect);

    const authStatus = await this.getAuthStatus();
    const showInlineMenuAccountCreation = this.shouldShowInlineMenuAccountCreation();
    const showInlineMenuPasswordGenerator = await this.shouldInitInlineMenuPasswordGenerator(
      authStatus,
      isInlineMenuListPort,
      showInlineMenuAccountCreation,
    );

    const showSaveLoginMenu =
      (await this.checkFocusedFieldHasValue(port.sender.tab)) &&
      (await this.shouldShowSaveLoginInlineMenuList(port.sender.tab));

    const iframeUrl = BrowserApi.getRuntimeURL(
      `overlay/menu-${isInlineMenuListPort ? "list" : "button"}.html`,
    );
    const styleSheetUrl = BrowserApi.getRuntimeURL(
      `overlay/menu-${isInlineMenuListPort ? "list" : "button"}.css`,
    );
    const extensionOrigin = iframeUrl ? new URL(iframeUrl).origin : null;

    this.postMessageToPort(port, {
      command: `initAutofillInlineMenu${isInlineMenuListPort ? "List" : "Button"}`,
      iframeUrl,
      pageTitle: chrome.i18n.getMessage(
        isInlineMenuListPort ? "bitwardenVault" : "bitwardenOverlayButton",
      ),
      styleSheetUrl,
      showAnimations: await firstValueFrom(this.autofillService.enableInlineMenuAnimation$),
      theme: await firstValueFrom(this.themeStateService.selectedTheme$),
      translations: this.getInlineMenuTranslations(),
      ciphers: isInlineMenuListPort ? await this.getInlineMenuCipherData() : null,
      portKey: this.portKeyForTab[port.sender.tab.id],
      portName: isInlineMenuListPort
        ? AutofillOverlayPort.ListMessageConnector
        : AutofillOverlayPort.ButtonMessageConnector,
      inlineMenuFillType: this.focusedFieldData?.inlineMenuFillType,
      otherSitesHeading: isInlineMenuListPort ? this.inlineMenuOtherSitesHeading : undefined,
      searchEnabled: isInlineMenuListPort ? this.isInlineMenuSearchEnabled() : undefined,
      searchEmptyMessage: isInlineMenuListPort
        ? this.getInlineMenuSearchEmptyMessage(port.sender.tab)
        : undefined,
      inlineMenuFilterIsActive: this.inlineMenuFilterIsActive,
      generatedPassword: showInlineMenuPasswordGenerator ? this.credential$.value : null,
      showSaveLoginMenu,
      showInlineMenuAccountCreation,
      authStatus,
      extensionOrigin,
      passkeyRegistration: isInlineMenuListPort
        ? this.passkeyRegistrationForList(port.sender.tab.id)
        : undefined,
      passkeyNotice:
        isInlineMenuListPort && this.pendingPasskeyNotice?.tabId === port.sender.tab.id
          ? this.pendingPasskeyNotice.notice
          : undefined,
      // Always this build's own list. The server's `lit-inline-menu-components` flag would swap in
      // the upstream Lit list, which has no search and none of this build's row layout.
      useLitComponents: isInlineMenuListPort ? false : undefined,
    });
    if (port.sender) {
      this.updateInlineMenuPosition(
        port.sender,
        isInlineMenuListPort ? AutofillOverlayElement.List : AutofillOverlayElement.Button,
      ).catch((error) => this.logService.error(error));
    }
  };

  /**
   * Wraps the port.postMessage method to handle any errors that may occur.
   *
   * @param port - The port to send the message to
   * @param message - The message to send to the port
   */
  private postMessageToPort = (port: chrome.runtime.Port | null, message: Record<string, any>) => {
    if (!port) {
      return;
    }

    try {
      port.postMessage(message);
    } catch (error) {
      // Catch when the port.postMessage call triggers an error to ensure login execution continues.
      this.logService.error(error);
    }
  };

  /**
   * Stores the connected overlay port and sets up any existing ports to be disconnected.
   *
   * @param port - The port to store
   */
  private storeOverlayPort(port: chrome.runtime.Port) {
    if (port.name === AutofillOverlayPort.List) {
      this.storeExpiredOverlayPort(this.inlineMenuListPort);
      this.inlineMenuListPort = port;
      return;
    }

    if (port.name === AutofillOverlayPort.Button) {
      this.storeExpiredOverlayPort(this.inlineMenuButtonPort);
      this.inlineMenuButtonPort = port;
      return;
    }

    if (port.name === AutofillOverlayPort.ButtonMessageConnector) {
      this.storeExpiredOverlayPort(this.inlineMenuButtonMessageConnectorPort);
      this.inlineMenuButtonMessageConnectorPort = port;
      return;
    }

    if (port.name === AutofillOverlayPort.ListMessageConnector) {
      this.pendingSecondPassword = null;
      port.onDisconnect.addListener(() => {
        if (this.pendingSecondPassword?.port === port) {
          this.pendingSecondPassword = null;
        }
      });
      this.storeExpiredOverlayPort(this.inlineMenuListMessageConnectorPort);
      this.inlineMenuListMessageConnectorPort = port;
      return;
    }
  }

  /**
   * When registering a new connection, we want to ensure that the port is disconnected.
   * This method places an existing port in the expiredPorts array to be disconnected
   * at a later time.
   *
   * @param port - The port to store in the expiredPorts array
   */
  private storeExpiredOverlayPort(port: chrome.runtime.Port | null) {
    if (port) {
      this.expiredPorts.push(port);
    }
  }

  /**
   * Identifies if the focused field should show the inline menu
   * password generator when the inline menu is opened.
   *
   * @param authStatus - The current authentication status
   * @param isInlineMenuListPort - Identifies if the port is for the inline menu list
   * @param showInlineMenuAccountCreation - Identifies if the inline menu account creation should be shown
   */
  private async shouldInitInlineMenuPasswordGenerator(
    authStatus: AuthenticationStatus,
    isInlineMenuListPort: boolean,
    showInlineMenuAccountCreation: boolean,
  ) {
    if (!isInlineMenuListPort || authStatus !== AuthenticationStatus.Unlocked) {
      return false;
    }

    const focusFieldShouldShowPasswordGenerator =
      this.focusedFieldMatchesFillType(InlineMenuFillTypes.PasswordGeneration) ||
      (showInlineMenuAccountCreation &&
        this.focusedFieldMatchesAccountCreationType(InlineMenuAccountCreationFieldType.Password));
    if (!focusFieldShouldShowPasswordGenerator) {
      return false;
    }

    const { capabilities } = await firstValueFrom(
      this.generatorService.preferredAlgorithm$("password", {
        account$: this.accountService.activeAccount$.pipe(filter((a): a is Account => a !== null)),
      }),
    );

    if (!this.credential$.value && capabilities.autogenerate) {
      this.requestGeneratedPassword$.next({
        source: PasswordGenerateRequestSource.InlineMenuInit,
        type: Type.password,
      });
      try {
        await this.waitForNextCredential();
      } catch (e) {
        this.logService.error(e);
      }
    }

    return true;
  }

  /**
   * Handles messages sent to the overlay list or button ports.
   *
   * @param message - The message received from the port
   * @param port - The port that sent the message
   */
  private handleOverlayElementPortMessage = (
    message: OverlayBackgroundExtensionMessage,
    port: chrome.runtime.Port,
  ) => {
    const tabId = port.sender?.tab?.id;
    if (tabId === null || tabId === undefined) {
      return;
    }
    const tabPortKey = this.portKeyForTab[tabId];
    if (!tabPortKey || tabPortKey !== message?.portKey) {
      return;
    }

    const command = message.command;
    let handler: CallableFunction | undefined;

    if (port.name === AutofillOverlayPort.ButtonMessageConnector) {
      handler = this.inlineMenuButtonPortMessageHandlers[command];
    }

    if (port.name === AutofillOverlayPort.ListMessageConnector) {
      handler = this.inlineMenuListPortMessageHandlers[command];
    }

    if (!handler) {
      return;
    }

    const handlerResponse = handler({ message, port });
    if (handlerResponse instanceof Promise) {
      handlerResponse.catch((error) => this.logService.error(error));
    }
  };

  /**
   * Ensures that the inline menu list and button port
   * references are reset when they are disconnected.
   *
   * @param port - The port that was disconnected
   */
  private handlePortOnDisconnect = (port: chrome.runtime.Port) => {
    const updateVisibilityDefaults = { isVisible: false, forceUpdate: true };

    if (port.name === AutofillOverlayPort.List && port === this.inlineMenuListPort) {
      this.resetInlineMenuSearch();
      this.inlineMenuListPort = null;
      this.inlineMenuListMessageConnectorPort?.disconnect();
      this.inlineMenuListMessageConnectorPort = null;
      if (port.sender) {
        this.updateInlineMenuElementIsVisibleStatus(
          Object.assign(updateVisibilityDefaults, { overlayElement: AutofillOverlayElement.List }),
          port.sender,
        );
      }
      this.inlineMenuPosition.list = null;
    }

    if (port.name === AutofillOverlayPort.Button) {
      this.inlineMenuButtonPort = null;
      this.inlineMenuButtonMessageConnectorPort?.disconnect();
      this.inlineMenuButtonMessageConnectorPort = null;
      if (port.sender) {
        this.updateInlineMenuElementIsVisibleStatus(
          Object.assign(updateVisibilityDefaults, { overlayElement: AutofillOverlayElement.List }),
          port.sender,
        );
      }
      this.inlineMenuPosition.button = null;
    }
  };
}
