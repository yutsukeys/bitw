import { mock, MockProxy, mockReset } from "jest-mock-extended";
import { BehaviorSubject, of, Subject } from "rxjs";
import { map } from "rxjs/operators";

import { PolicyService } from "@bitwarden/common/admin-console/abstractions/policy/policy.service.abstraction";
import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { AutofillOverlayVisibility } from "@bitwarden/common/autofill/constants";
import { AutofillSettingsServiceAbstraction as AutofillSettingsService } from "@bitwarden/common/autofill/services/autofill-settings.service";
import {
  DefaultDomainSettingsService,
  DomainSettingsService,
} from "@bitwarden/common/autofill/services/domain-settings.service";
import { InlineMenuVisibilitySetting } from "@bitwarden/common/autofill/types";
import { NeverDomains, UriMatchStrategy } from "@bitwarden/common/models/domain/domain-service";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import {
  Environment,
  EnvironmentService,
  Region,
} from "@bitwarden/common/platform/abstractions/environment.service";
import { Fido2ActiveRequestEvents } from "@bitwarden/common/platform/abstractions/fido2/fido2-active-request-manager.abstraction";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { ThemeType } from "@bitwarden/common/platform/enums";
import {
  IntraprocessMessageSender,
  Message,
  MessageListener,
} from "@bitwarden/common/platform/messaging";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { CloudEnvironment } from "@bitwarden/common/platform/services/default-environment.service";
import { Fido2ActiveRequestManager } from "@bitwarden/common/platform/services/fido2/fido2-active-request-manager";
import { ThemeStateService } from "@bitwarden/common/platform/theming/theme-state.service";
import {
  FakeAccountService,
  FakeStateProvider,
  mockAccountServiceWith,
} from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { TotpService } from "@bitwarden/common/vault/abstractions/totp.service";
import { VaultSettingsService } from "@bitwarden/common/vault/abstractions/vault-settings/vault-settings.service";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { Fido2CredentialView } from "@bitwarden/common/vault/models/view/fido2-credential.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";
import { BuiltIn, CredentialGeneratorService } from "@bitwarden/generator-core";
import { GeneratedCredential, GeneratorHistoryService } from "@bitwarden/generator-history";

import { BrowserApi } from "../../platform/browser/browser-api";
import { BrowserPlatformUtilsService } from "../../platform/services/platform-utils/browser-platform-utils.service";
import { cardLocks } from "../../vault/card-lock";
import { AutofillOutcome } from "../enums/autofill-outcome.enum";
import {
  AutofillOverlayElement,
  AutofillOverlayPort,
  InlineMenuAccountCreationFieldType,
  InlineMenuFillTypes,
  MAX_SUB_FRAME_DEPTH,
  RedirectFocusDirection,
} from "../enums/autofill-overlay.enum";
import { AutofillOrchestrator, FillResult } from "../orchestration";
import { AutofillService } from "../services/abstractions/autofill.service";
import { CipherUse } from "../services/abstractions/fill-cipher-policy";
import { DefaultFillCipherPolicy } from "../services/default-fill-cipher-policy";
import { InlineMenuFieldQualificationService } from "../services/inline-menu-field-qualification.service";
import {
  createAutofillFieldMock,
  createAutofillPageDetailsMock,
  createChromeTabMock,
  createFocusedFieldDataMock,
  createPageDetailMock,
  createPortSpyMock,
} from "../spec/autofill-mocks";
import {
  createLockedCardCipher,
  LOCKED_CARD_PASSWORD,
  LOCKED_CARD_VALUES,
} from "../spec/locked-card-fixtures";
import {
  crossContextBoundary,
  flushPromises,
  sendMockExtensionMessage,
  sendPortMessage,
  triggerPortOnConnectEvent,
  triggerPortOnDisconnectEvent,
  triggerPortOnMessageEvent,
  triggerWebNavigationOnCommittedEvent,
  triggerWebRequestOnCompletedEvent,
} from "../spec/testing-utils";

import {
  ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS,
  LockedVaultPendingNotificationsData,
  RETRY_SENDER,
  RETRY_WHEN_UNLOCK_COMPLETED,
} from "./abstractions/notification.background";
import { ModifyLoginCipherFormData } from "./abstractions/overlay-notifications.background";
import {
  FocusedFieldData,
  InlineMenuCipherData,
  InlineMenuFillBlockedReason,
  InlineMenuPosition,
  PageDetailsForTab,
  PasswordGenerateRequestSource,
  SubFrameOffsetData,
  SubFrameOffsetsForTab,
} from "./abstractions/overlay.background";
import { OverlayBackground } from "./overlay.background";

describe("OverlayBackground", () => {
  const generatedPassword = "generated-password";
  const mockUserId = Utils.newGuid() as UserId;
  const sendResponse = jest.fn();
  let accountService: FakeAccountService;
  let fakeStateProvider: FakeStateProvider;
  let showFaviconsMock$: BehaviorSubject<boolean>;
  let neverDomainsMock$: BehaviorSubject<NeverDomains>;
  let domainSettingsService: DomainSettingsService;
  let logService: MockProxy<LogService>;
  let cipherService: MockProxy<CipherService>;
  let fillCipherPolicy: DefaultFillCipherPolicy;
  let autofillService: MockProxy<AutofillService>;
  let configService: MockProxy<ConfigService>;
  let activeAccountStatusMock$: BehaviorSubject<AuthenticationStatus>;
  let offerLoginsOnPageOpenMock$: BehaviorSubject<boolean>;
  let submitLoginAfterFillMock$: BehaviorSubject<boolean>;
  let authService: MockProxy<AuthService>;
  let environmentMock$: BehaviorSubject<CloudEnvironment>;
  let environmentService: MockProxy<EnvironmentService>;
  let inlineMenuVisibilityMock$: BehaviorSubject<InlineMenuVisibilitySetting>;
  let autofillSettingsService: MockProxy<AutofillSettingsService>;
  let i18nService: MockProxy<I18nService>;
  let platformUtilsService: MockProxy<BrowserPlatformUtilsService>;
  let enablePasskeysMock$: BehaviorSubject<boolean>;
  let vaultSettingsServiceMock: MockProxy<VaultSettingsService>;
  const policyService = mock<PolicyService>();
  let fido2ActiveRequestManager: Fido2ActiveRequestManager;
  let selectedThemeMock$: BehaviorSubject<ThemeType>;
  let inlineMenuFieldQualificationService: InlineMenuFieldQualificationService;
  let themeStateService: MockProxy<ThemeStateService>;
  let enableNotificationAnimationMock$: BehaviorSubject<boolean>;
  let enableInlineMenuAnimationMock$: BehaviorSubject<boolean>;
  let totpService: MockProxy<TotpService>;
  let generatorService: MockProxy<CredentialGeneratorService>;
  let generatorHistoryService: MockProxy<GeneratorHistoryService>;
  let autofillOrchestrator: MockProxy<AutofillOrchestrator>;
  let overlayBackground: OverlayBackground;
  // A real channel rather than a mock: what is under test is that the class reads the
  // channel's own messages, which no mocked listener would demonstrate.
  let intraprocessMessageSender: IntraprocessMessageSender;
  let externalMessages: Subject<Message<Record<string, unknown>>>;
  let portKeyForTabSpy: Record<number, string>;
  let pageDetailsForTabSpy: PageDetailsForTab;
  let subFrameOffsetsSpy: SubFrameOffsetsForTab;
  let getFrameDetailsSpy: jest.SpyInstance;
  let tabsSendMessageSpy: jest.SpyInstance;
  let tabSendMessageDataSpy: jest.SpyInstance;
  let getTabFromCurrentWindowIdSpy: jest.SpyInstance;
  let getTabSpy: jest.SpyInstance;
  let openUnlockPopoutSpy: jest.SpyInstance;
  let buttonPortSpy: chrome.runtime.Port;
  let buttonMessageConnectorSpy: chrome.runtime.Port;
  let listPortSpy: chrome.runtime.Port;
  let listMessageConnectorSpy: chrome.runtime.Port;

  let getFrameCounter: number = 2;
  async function initOverlayElementPorts(options = { initList: true, initButton: true }) {
    const { initList, initButton } = options;
    if (initButton) {
      triggerPortOnConnectEvent(createPortSpyMock(AutofillOverlayPort.Button));
      await flushPromises();
      buttonPortSpy = overlayBackground["inlineMenuButtonPort"];

      buttonMessageConnectorSpy = createPortSpyMock(AutofillOverlayPort.ButtonMessageConnector);
      triggerPortOnConnectEvent(buttonMessageConnectorSpy);
    }

    if (initList) {
      triggerPortOnConnectEvent(createPortSpyMock(AutofillOverlayPort.List));
      await flushPromises();
      listPortSpy = overlayBackground["inlineMenuListPort"];

      listMessageConnectorSpy = createPortSpyMock(AutofillOverlayPort.ListMessageConnector);
      triggerPortOnConnectEvent(listMessageConnectorSpy);
    }

    return { buttonPortSpy, listPortSpy };
  }

  beforeEach(() => {
    intraprocessMessageSender = new IntraprocessMessageSender();
    externalMessages = new Subject<Message<Record<string, unknown>>>();
    configService = mock<ConfigService>();
    configService.getFeatureFlag$.mockReturnValue(of(true));
    accountService = mockAccountServiceWith(mockUserId);
    fakeStateProvider = new FakeStateProvider(accountService);
    showFaviconsMock$ = new BehaviorSubject(true);
    neverDomainsMock$ = new BehaviorSubject({});
    const mockEnvironment = mock<Environment>();
    mockEnvironment.getApiUrl.mockReturnValue("https://api.bitwarden.com");
    const environmentServiceForDomain = mock<EnvironmentService>();
    environmentServiceForDomain.environment$ = new BehaviorSubject(mockEnvironment);

    const authServiceForDomain = mock<AuthService>();
    authServiceForDomain.authStatusFor$.mockReturnValue(of(AuthenticationStatus.Unlocked));

    // fillAssistPolicy$ (feeding resolvedEnableFillAssist$) subscribes to
    // policyService.policiesByType$; default the mock to an empty stream.
    policyService.policiesByType$.mockReturnValue(of([]));

    domainSettingsService = new DefaultDomainSettingsService(
      fakeStateProvider,
      policyService,
      accountService,
      configService,
      environmentServiceForDomain,
      authServiceForDomain,
    );
    domainSettingsService.showFavicons$ = showFaviconsMock$;
    domainSettingsService.neverDomains$ = neverDomainsMock$;
    domainSettingsService.resolvedDefaultUriMatchStrategy$ = of(UriMatchStrategy.Domain);
    jest
      .spyOn(domainSettingsService, "getUrlEquivalentDomains")
      .mockReturnValue(of(new Set<string>()));
    logService = mock<LogService>();
    cipherService = mock<CipherService>({
      getAllDecryptedForUrl: jest.fn().mockResolvedValue([]),
    });
    enableNotificationAnimationMock$ = new BehaviorSubject(true);
    enableInlineMenuAnimationMock$ = new BehaviorSubject(true);
    autofillService = mock<AutofillService>();
    autofillService.enableNotificationAnimation$ = enableNotificationAnimationMock$;
    autofillService.enableInlineMenuAnimation$ = enableInlineMenuAnimationMock$;
    activeAccountStatusMock$ = new BehaviorSubject(AuthenticationStatus.Unlocked);
    authService = mock<AuthService>();
    authService.activeAccountStatus$ = activeAccountStatusMock$;
    environmentMock$ = new BehaviorSubject(
      new CloudEnvironment({
        key: Region.US,
        domain: "bitwarden.com",
        urls: { icons: "https://icons.bitwarden.com/" },
      }),
    );
    environmentService = mock<EnvironmentService>();
    environmentService.environment$ = environmentMock$;
    inlineMenuVisibilityMock$ = new BehaviorSubject(AutofillOverlayVisibility.OnFieldFocus);
    autofillSettingsService = mock<AutofillSettingsService>();
    autofillSettingsService.inlineMenuVisibility$ = inlineMenuVisibilityMock$;
    offerLoginsOnPageOpenMock$ = new BehaviorSubject(true);
    autofillSettingsService.offerLoginsOnPageOpen$ = offerLoginsOnPageOpenMock$;
    submitLoginAfterFillMock$ = new BehaviorSubject(true);
    autofillSettingsService.submitLoginAfterFill$ = submitLoginAfterFillMock$;
    i18nService = mock<I18nService>();
    i18nService.translationLocale = "en";
    platformUtilsService = mock<BrowserPlatformUtilsService>();
    enablePasskeysMock$ = new BehaviorSubject(true);
    vaultSettingsServiceMock = mock<VaultSettingsService>();
    vaultSettingsServiceMock.enablePasskeys$ = enablePasskeysMock$;
    fido2ActiveRequestManager = new Fido2ActiveRequestManager();
    selectedThemeMock$ = new BehaviorSubject(ThemeType.Light);
    inlineMenuFieldQualificationService = new InlineMenuFieldQualificationService();
    themeStateService = mock<ThemeStateService>();
    themeStateService.selectedTheme$ = selectedThemeMock$;
    totpService = mock<TotpService>({
      getCode$: jest.fn().mockReturnValue(of(undefined)),
    });
    generatorService = mock<CredentialGeneratorService>();
    generatorService.preferredAlgorithm$.mockReturnValue(
      of({ capabilities: { autogenerate: true } } as any),
    );
    generatorService.generate$.mockImplementation(({ on$ }) =>
      on$.pipe(
        map((request) => new GeneratedCredential(generatedPassword, "password", new Date())),
      ),
    );
    generatorHistoryService = mock<GeneratorHistoryService>();
    generatorHistoryService.track.mockResolvedValue(null);
    autofillOrchestrator = mock<AutofillOrchestrator>();
    autofillOrchestrator.collectPageDetails.mockResolvedValue([]);
    // The overlay routes fills through the orchestrator; default to a filled-without-TOTP outcome so
    // handlers that destructure the result do not choke on the mock's undefined default.
    autofillOrchestrator.fillCipher.mockResolvedValue({ outcome: AutofillOutcome.Filled });
    fillCipherPolicy = new DefaultFillCipherPolicy(cipherService);
    jest.spyOn(fillCipherPolicy, "ciphersForUrl");
    overlayBackground = new OverlayBackground(
      logService,
      cipherService,
      autofillService,
      authService,
      environmentService,
      domainSettingsService,
      autofillSettingsService,
      i18nService,
      platformUtilsService,
      vaultSettingsServiceMock,
      fido2ActiveRequestManager,
      inlineMenuFieldQualificationService,
      themeStateService,
      totpService,
      accountService,
      generatorHistoryService,
      generatorService,
      autofillOrchestrator,
      configService,
      intraprocessMessageSender,
      // Wired as `MainBackground` wires it, so ingest tagging is exercised rather than faked.
      new MessageListener(intraprocessMessageSender.messages$({ external$: externalMessages })),
      fillCipherPolicy,
    );
    portKeyForTabSpy = overlayBackground["portKeyForTab"];
    pageDetailsForTabSpy = overlayBackground["pageDetailsForTab"];
    subFrameOffsetsSpy = overlayBackground["subFrameOffsetsForTab"];
    getFrameDetailsSpy = jest.spyOn(BrowserApi, "getFrameDetails");
    getFrameDetailsSpy.mockImplementation((_details: chrome.webNavigation.GetFrameDetails) => {
      getFrameCounter--;
      return mock<chrome.webNavigation.GetFrameResultDetails>({
        parentFrameId: getFrameCounter,
      });
    });
    tabsSendMessageSpy = jest
      .spyOn(BrowserApi, "tabSendMessage")
      .mockImplementation(() => Promise.resolve());
    tabSendMessageDataSpy = jest
      .spyOn(BrowserApi, "tabSendMessageData")
      .mockImplementation(() => Promise.resolve());
    getTabFromCurrentWindowIdSpy = jest.spyOn(BrowserApi, "getTabFromCurrentWindowId");
    getTabSpy = jest.spyOn(BrowserApi, "getTab");
    openUnlockPopoutSpy = jest.spyOn(overlayBackground as any, "openUnlockPopout");

    void overlayBackground.init();
  });

  afterEach(() => {
    getFrameCounter = 2;
    jest.clearAllMocks();
    jest.useRealTimers();
    mockReset(cipherService);
  });

  describe("storing pageDetails", () => {
    const tabId = 1;

    beforeEach(() => {
      sendMockExtensionMessage(
        { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
        mock<chrome.runtime.MessageSender>({ tab: createChromeTabMock({ id: tabId }), frameId: 0 }),
      );
    });

    it("stores the page details for the tab", () => {
      expect(pageDetailsForTabSpy[tabId]).toBeDefined();
    });

    describe("building sub frame offsets", () => {
      beforeEach(() => {
        tabsSendMessageSpy.mockResolvedValue(
          mock<SubFrameOffsetData>({
            left: getFrameCounter,
            top: getFrameCounter,
            url: "url",
          }),
        );
      });

      it("triggers a destruction of the inline menu listeners if the max frame depth is exceeded ", async () => {
        getFrameCounter = MAX_SUB_FRAME_DEPTH + 1;
        const tab = createChromeTabMock({ id: tabId });
        sendMockExtensionMessage(
          { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
          mock<chrome.runtime.MessageSender>({
            tab,
            frameId: 1,
          }),
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          tab,
          { command: "destroyAutofillInlineMenuListeners" },
          { frameId: 1 },
        );
      });

      it("builds the offset values for a sub frame within the tab", async () => {
        sendMockExtensionMessage(
          { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
          mock<chrome.runtime.MessageSender>({
            tab: createChromeTabMock({ id: tabId }),
            frameId: 1,
          }),
        );
        await flushPromises();

        expect(subFrameOffsetsSpy[tabId]).toStrictEqual(
          new Map([[1, { left: 4, top: 4, url: "url", parentFrameIds: [0, 1] }]]),
        );
        expect(pageDetailsForTabSpy[tabId].size).toBe(2);
      });

      it("skips building offset values for a previously calculated sub frame", async () => {
        getFrameCounter = 0;
        sendMockExtensionMessage(
          { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
          mock<chrome.runtime.MessageSender>({
            tab: createChromeTabMock({ id: tabId }),
            frameId: 1,
          }),
        );
        await flushPromises();

        sendMockExtensionMessage(
          { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
          mock<chrome.runtime.MessageSender>({
            tab: createChromeTabMock({ id: tabId }),
            frameId: 1,
          }),
        );
        await flushPromises();

        expect(getFrameDetailsSpy).toHaveBeenCalledTimes(1);
        expect(subFrameOffsetsSpy[tabId]).toStrictEqual(
          new Map([[1, { left: 0, top: 0, url: "url", parentFrameIds: [0] }]]),
        );
      });

      it("will attempt to build the sub frame offsets by posting window messages if a set of offsets is not returned", async () => {
        const tab = createChromeTabMock({ id: tabId });
        const frameId = 1;
        tabsSendMessageSpy.mockResolvedValue(null);
        sendMockExtensionMessage(
          { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
          mock<chrome.runtime.MessageSender>({ tab, frameId }),
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          tab,
          {
            command: "getSubFrameOffsetsFromWindowMessage",
            subFrameId: frameId,
          },
          { frameId },
        );
        expect(subFrameOffsetsSpy[tabId]).toStrictEqual(new Map([[frameId, null]]));
      });

      it("updates sub frame data that has been calculated using window messages", async () => {
        const tab = createChromeTabMock({ id: tabId });
        const frameId = 1;
        const subFrameData = mock<SubFrameOffsetData>({ frameId, left: 10, top: 10, url: "url" });
        tabsSendMessageSpy.mockResolvedValueOnce(null);
        subFrameOffsetsSpy[tabId] = new Map([[frameId, null]]);

        sendMockExtensionMessage(
          { command: "updateSubFrameData", subFrameData },
          mock<chrome.runtime.MessageSender>({ tab, frameId }),
        );
        await flushPromises();

        expect(subFrameOffsetsSpy[tabId]).toStrictEqual(new Map([[frameId, subFrameData]]));
      });
    });
  });

  describe("removing pageDetails", () => {
    it("removes the page details and port key for a specific tab from the pageDetailsForTab object", async () => {
      await initOverlayElementPorts();
      const tabId = 1;
      portKeyForTabSpy[tabId] = "portKey";
      sendMockExtensionMessage(
        { command: "collectPageDetailsResponse", details: createAutofillPageDetailsMock() },
        mock<chrome.runtime.MessageSender>({ tab: createChromeTabMock({ id: tabId }), frameId: 1 }),
      );

      overlayBackground.removePageDetails(tabId);

      expect(pageDetailsForTabSpy[tabId]).toBeUndefined();
      expect(portKeyForTabSpy[tabId]).toBeUndefined();
    });
  });

  describe("inline menu list port init message", () => {
    it("never asks for the upstream Lit list, whatever the server's flags say", async () => {
      configService.getFeatureFlag$.mockReturnValue(of(true));

      await initOverlayElementPorts({ initList: true, initButton: false });

      expect(listPortSpy.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "initAutofillInlineMenuList",
          useLitComponents: false,
        }),
      );
    });
  });

  describe("when enableFillAssist is turned off", () => {
    const targetedTabId = 1;
    const heuristicTabId = 2;

    function seedPageDetailsEntry(tabId: number, frameId: number, isTargeted: boolean) {
      const field = createAutofillFieldMock(isTargeted ? { targeted: true } : {});
      const entry = {
        frameId,
        tab: createChromeTabMock({ id: tabId }),
        details: createAutofillPageDetailsMock({ fields: [field] }),
      };
      const existing = pageDetailsForTabSpy[tabId];
      if (existing) {
        existing.set(frameId, entry);
      } else {
        pageDetailsForTabSpy[tabId] = new Map([[frameId, entry]]);
      }
    }

    beforeEach(async () => {
      // Initial state is `false`; flip to `true` so the subsequent toggle to
      // `false` produces a `true` -> `false` transition the subscription will act on.
      await domainSettingsService.setEnableFillAssist(true);
    });

    it("does not sweep or broadcast when the setting goes from default (false) to true", async () => {
      // The outer `beforeEach` already toggled false→true. If the subscription
      // weren't gated on a true→false transition, that flip would have swept
      // the cache and broadcast to all tabs.
      const tabsQuerySpy = jest
        .spyOn(BrowserApi, "tabsQuery")
        .mockResolvedValue([createChromeTabMock({ id: 11 })]);
      seedPageDetailsEntry(targetedTabId, 0, true);
      tabsSendMessageSpy.mockClear();

      await flushPromises();

      expect(tabsQuerySpy).not.toHaveBeenCalled();
      expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ command: "clearTargetingRulesCache" }),
      );
      expect(pageDetailsForTabSpy[targetedTabId]).toBeDefined();
    });

    it("removes cached page-detail entries that contain targeted fields", async () => {
      seedPageDetailsEntry(targetedTabId, 0, true);

      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();

      expect(pageDetailsForTabSpy[targetedTabId]).toBeUndefined();
    });

    it("leaves cached page-detail entries without targeted fields intact", async () => {
      seedPageDetailsEntry(heuristicTabId, 0, false);

      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();

      expect(pageDetailsForTabSpy[heuristicTabId]).toBeDefined();
      expect(pageDetailsForTabSpy[heuristicTabId].size).toBe(1);
    });

    it("removes only the targeted frame from a tab that mixes targeted and heuristic frames", async () => {
      const mixedTabId = 3;
      seedPageDetailsEntry(mixedTabId, 0, true);
      seedPageDetailsEntry(mixedTabId, 1, false);

      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();

      expect(pageDetailsForTabSpy[mixedTabId]).toBeDefined();
      expect(pageDetailsForTabSpy[mixedTabId].has(0)).toBe(false);
      expect(pageDetailsForTabSpy[mixedTabId].has(1)).toBe(true);
    });

    it("does not sweep the cache when the setting transitions to true", async () => {
      // Flip back to false first so transitioning to true is an actual change.
      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();
      seedPageDetailsEntry(targetedTabId, 0, true);

      await domainSettingsService.setEnableFillAssist(true);
      await flushPromises();

      expect(pageDetailsForTabSpy[targetedTabId]).toBeDefined();
      expect(pageDetailsForTabSpy[targetedTabId].size).toBe(1);
    });

    it("broadcasts a targeting-rules cache invalidation message to every tab", async () => {
      const tabs = [
        createChromeTabMock({ id: 11 }),
        createChromeTabMock({ id: 12 }),
        createChromeTabMock({ id: 13 }),
      ];
      jest.spyOn(BrowserApi, "tabsQuery").mockResolvedValue(tabs);

      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();

      for (const tab of tabs) {
        expect(tabsSendMessageSpy).toHaveBeenCalledWith(tab, {
          command: "clearTargetingRulesCache",
        });
      }
    });

    it("does not broadcast when the setting transitions to true", async () => {
      const tabsQuerySpy = jest
        .spyOn(BrowserApi, "tabsQuery")
        .mockResolvedValue([createChromeTabMock({ id: 11 })]);
      await domainSettingsService.setEnableFillAssist(false);
      await flushPromises();
      tabsQuerySpy.mockClear();
      tabsSendMessageSpy.mockClear();

      await domainSettingsService.setEnableFillAssist(true);
      await flushPromises();

      expect(tabsQuerySpy).not.toHaveBeenCalled();
      expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ command: "clearTargetingRulesCache" }),
      );
    });
  });

  describe("re-positioning the inline menu within sub frames", () => {
    const tabId = 1;
    const topFrameId = 0;
    const middleFrameId = 10;
    const middleAdjacentFrameId = 11;
    const bottomFrameId = 20;
    let tab: chrome.tabs.Tab;
    let sender: MockProxy<chrome.runtime.MessageSender>;

    async function flushOverlayRepositionPromises() {
      await flushPromises();
      jest.advanceTimersByTime(1150);
      await flushPromises();
    }

    beforeEach(() => {
      jest.useFakeTimers();
      tab = createChromeTabMock({ id: tabId });
      sender = mock<chrome.runtime.MessageSender>({ tab, frameId: middleFrameId });
      overlayBackground["focusedFieldData"] = mock<FocusedFieldData>({
        tabId,
        frameId: bottomFrameId,
      });
      subFrameOffsetsSpy[tabId] = new Map([
        [topFrameId, { left: 1, top: 1, url: "https://top-frame.com", parentFrameIds: [] }],
        [
          middleFrameId,
          { left: 2, top: 2, url: "https://middle-frame.com", parentFrameIds: [topFrameId] },
        ],
        [
          middleAdjacentFrameId,
          {
            left: 3,
            top: 3,
            url: "https://middle-adjacent-frame.com",
            parentFrameIds: [topFrameId],
          },
        ],
        [
          bottomFrameId,
          {
            left: 4,
            top: 4,
            url: "https://bottom-frame.com",
            parentFrameIds: [topFrameId, middleFrameId],
          },
        ],
      ]);
      tabsSendMessageSpy.mockResolvedValue(
        mock<SubFrameOffsetData>({
          left: getFrameCounter,
          top: getFrameCounter,
          url: "url",
        }),
      );
    });

    describe("triggerAutofillOverlayReposition", () => {
      describe("checkShouldRepositionInlineMenu", () => {
        let focusedFieldData: FocusedFieldData;
        let repositionInlineMenuSpy: jest.SpyInstance;

        beforeEach(() => {
          focusedFieldData = createFocusedFieldDataMock({ tabId });
          repositionInlineMenuSpy = jest.spyOn(overlayBackground as any, "repositionInlineMenu");
        });

        describe("blocking a reposition of the overlay", () => {
          it("blocks repositioning when the focused field data is not set", async () => {
            overlayBackground["focusedFieldData"] = undefined;

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushOverlayRepositionPromises();

            expect(repositionInlineMenuSpy).not.toHaveBeenCalled();
          });

          it("blocks repositioning when the sender is from a different tab than the focused field", async () => {
            const otherSender = mock<chrome.runtime.MessageSender>({ frameId: 1, tab: { id: 2 } });
            sendMockExtensionMessage(
              { command: "updateFocusedFieldData", focusedFieldData },
              otherSender,
            );

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushOverlayRepositionPromises();

            expect(repositionInlineMenuSpy).not.toHaveBeenCalled();
          });

          it("blocks repositioning when the sender frame is not a parent frame of the focused field", async () => {
            focusedFieldData = createFocusedFieldDataMock({ tabId });
            const otherFrameSender = mock<chrome.runtime.MessageSender>({
              tab,
              frameId: middleAdjacentFrameId,
            });
            sendMockExtensionMessage(
              { command: "updateFocusedFieldData", focusedFieldData },
              otherFrameSender,
            );
            sender.frameId = bottomFrameId;

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushOverlayRepositionPromises();

            expect(repositionInlineMenuSpy).not.toHaveBeenCalled();
          });
        });

        describe("allowing a reposition of the overlay", () => {
          it("allows repositioning when the sender frame is for the focused field and the inline menu is visible, ", async () => {
            sendMockExtensionMessage(
              { command: "updateFocusedFieldData", focusedFieldData },
              sender,
            );
            tabsSendMessageSpy.mockImplementation((_tab, message) => {
              if (message.command === "checkIsAutofillInlineMenuButtonVisible") {
                return Promise.resolve(true);
              }
            });

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushOverlayRepositionPromises();

            expect(repositionInlineMenuSpy).toHaveBeenCalled();
          });
        });
      });

      describe("repositionInlineMenu", () => {
        beforeEach(() => {
          overlayBackground["isFieldCurrentlyFocused"] = true;
        });

        it("closes the inline menu if the field is not focused", async () => {
          overlayBackground["isFieldCurrentlyFocused"] = false;

          sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
          await flushOverlayRepositionPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            tab,
            { command: "closeAutofillInlineMenu" },
            { frameId: 0 },
          );
        });

        it("closes the inline menu if the focused field is not within the viewport", async () => {
          tabsSendMessageSpy.mockImplementation((_tab, message) => {
            if (message.command === "checkIsMostRecentlyFocusedFieldWithinViewport") {
              return Promise.resolve(false);
            }
          });

          sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
          await flushOverlayRepositionPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            tab,
            { command: "closeAutofillInlineMenu" },
            { frameId: 0 },
          );
        });

        it("rebuilds the sub frame offsets when the focused field's frame id indicates that it is within a sub frame", async () => {
          const focusedFieldData = createFocusedFieldDataMock({ tabId, frameId: middleFrameId });
          sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);

          sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
          await flushOverlayRepositionPromises();

          expect(getFrameDetailsSpy).toHaveBeenCalledWith({ tabId, frameId: middleFrameId });
        });

        describe("updating the inline menu position", () => {
          let sender: chrome.runtime.MessageSender;

          async function flushUpdateInlineMenuPromises() {
            await flushOverlayRepositionPromises();
            await flushPromises();
            jest.advanceTimersByTime(250);
            await flushPromises();
          }

          beforeEach(async () => {
            sender = mock<chrome.runtime.MessageSender>({ tab, frameId: middleFrameId });
            jest.useFakeTimers();
            await initOverlayElementPorts();
          });

          it("skips updating the position of either inline menu element if a field is not currently focused", async () => {
            sendMockExtensionMessage(
              {
                command: "updateIsFieldCurrentlyFocused",
                isFieldCurrentlyFocused: false,
              },
              mock<chrome.runtime.MessageSender>({
                tab: createChromeTabMock({ id: 1 }),
                frameId: 20,
              }),
            );

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushUpdateInlineMenuPromises();

            expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.Button,
              },
              { frameId: 0 },
            );
            expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.List,
              },
              { frameId: 0 },
            );
          });

          it("sets the inline menu invisible and updates its position", async () => {
            overlayBackground["checkIsInlineMenuButtonVisible"] = jest
              .fn()
              .mockResolvedValue(false);

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushUpdateInlineMenuPromises();

            expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
              command: "toggleAutofillInlineMenuHidden",
              styles: { display: "none" },
            });
            expect(tabsSendMessageSpy).toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.Button,
              },
              { frameId: 0 },
            );
            expect(tabsSendMessageSpy).toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.List,
              },
              { frameId: 0 },
            );
          });

          it("skips updating the inline menu list if the user has the inline menu set to open on button click", async () => {
            inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.OnButtonClick);
            overlayBackground["inlineMenuListPort"] = null;
            tabsSendMessageSpy.mockImplementation((_tab, message, _options) => {
              if (message.command === "checkFocusedFieldHasValue") {
                return Promise.resolve(true);
              }

              return Promise.resolve({});
            });

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushUpdateInlineMenuPromises();

            expect(tabsSendMessageSpy).toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.Button,
              },
              { frameId: 0 },
            );
            expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.List,
              },
              { frameId: 0 },
            );
          });

          it("skips updating the inline menu list if the focused field has a value and the user status is not unlocked", async () => {
            activeAccountStatusMock$.next(AuthenticationStatus.Locked);
            tabsSendMessageSpy.mockImplementation((_tab, message, _options) => {
              if (message.command === "checkFocusedFieldHasValue") {
                return Promise.resolve(true);
              }

              return Promise.resolve({});
            });

            sendMockExtensionMessage({ command: "triggerAutofillOverlayReposition" }, sender);
            await flushUpdateInlineMenuPromises();

            expect(tabsSendMessageSpy).toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.Button,
              },
              { frameId: 0 },
            );
            expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
              sender.tab,
              {
                command: "appendAutofillInlineMenuToDom",
                overlayElement: AutofillOverlayElement.List,
              },
              { frameId: 0 },
            );
          });
        });
      });

      describe("updateInlineMenuPosition sub frame offsets", () => {
        let rebuildSubFrameOffsetsNextSpy: jest.SpyInstance;
        let startUpdateInlineMenuPositionNextSpy: jest.SpyInstance;
        let startInlineMenuFadeInNextSpy: jest.SpyInstance;

        beforeEach(async () => {
          await initOverlayElementPorts();
          // Port setup posts its own position update; only assert on calls made by the test.
          jest.mocked(buttonPortSpy.postMessage).mockClear();
          rebuildSubFrameOffsetsNextSpy = jest.spyOn(
            overlayBackground["rebuildSubFrameOffsets$"],
            "next",
          );
          startUpdateInlineMenuPositionNextSpy = jest.spyOn(
            overlayBackground["startUpdateInlineMenuPosition$"],
            "next",
          );
          startInlineMenuFadeInNextSpy = jest.spyOn(
            overlayBackground["startInlineMenuFadeIn$"],
            "next",
          );
        });

        it("positions and fades in the inline menu for a top frame field when the tab only has offsets for other frames", async () => {
          const topFrameSender = mock<chrome.runtime.MessageSender>({ tab, frameId: topFrameId });
          overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
            tabId,
            frameId: topFrameId,
          });
          subFrameOffsetsSpy[tabId] = new Map([
            [
              middleFrameId,
              { left: 2, top: 2, url: "https://middle-frame.com", parentFrameIds: [topFrameId] },
            ],
          ]);

          await overlayBackground["updateInlineMenuPosition"](
            topFrameSender,
            AutofillOverlayElement.Button,
          );

          expect(rebuildSubFrameOffsetsNextSpy).not.toHaveBeenCalled();
          expect(startUpdateInlineMenuPositionNextSpy).not.toHaveBeenCalled();
          expect(buttonPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ command: "updateAutofillInlineMenuPosition" }),
          );
          expect(startInlineMenuFadeInNextSpy).toHaveBeenCalled();
        });

        it("rebuilds the sub frame offsets and retries when the focused frame's offsets are awaiting a rebuild", async () => {
          overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
            tabId,
            frameId: middleFrameId,
          });
          subFrameOffsetsSpy[tabId].set(middleFrameId, null);

          await overlayBackground["updateInlineMenuPosition"](
            sender,
            AutofillOverlayElement.Button,
          );

          expect(rebuildSubFrameOffsetsNextSpy).toHaveBeenCalledWith(sender);
          expect(startUpdateInlineMenuPositionNextSpy).toHaveBeenCalledWith(sender);
          expect(buttonPortSpy.postMessage).not.toHaveBeenCalledWith(
            expect.objectContaining({ command: "updateAutofillInlineMenuPosition" }),
          );
          expect(startInlineMenuFadeInNextSpy).not.toHaveBeenCalled();
        });
      });

      describe("triggerSubFrameFocusInRebuild", () => {
        it("triggers a rebuild of the sub frame and updates the inline menu position", async () => {
          const rebuildSubFrameOffsetsSpy = jest.spyOn(
            overlayBackground as any,
            "rebuildSubFrameOffsets",
          );
          const repositionInlineMenuSpy = jest.spyOn(
            overlayBackground as any,
            "repositionInlineMenu",
          );

          sendMockExtensionMessage({ command: "triggerSubFrameFocusInRebuild" }, sender);
          await flushOverlayRepositionPromises();

          expect(rebuildSubFrameOffsetsSpy).toHaveBeenCalled();
          expect(repositionInlineMenuSpy).toHaveBeenCalled();
        });
      });

      describe("toggleInlineMenuHidden", () => {
        beforeEach(async () => {
          await initOverlayElementPorts();
        });

        it("skips adjusting the hidden status of the inline menu if the sender tab does not contain the focused field", async () => {
          const focusedFieldData = createFocusedFieldDataMock({ tabId: 2 });
          sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
          const otherSender = mock<chrome.runtime.MessageSender>({ tab: { id: 2 } });

          await overlayBackground["toggleInlineMenuHidden"](
            { isInlineMenuHidden: true },
            otherSender,
          );

          expect(buttonPortSpy.postMessage).not.toHaveBeenCalledWith({
            command: "toggleAutofillInlineMenuHidden",
            styles: { display: "none" },
          });
        });
      });
    });
  });

  describe("updating the overlay ciphers", () => {
    const url = "https://jest-testing-website.com";
    const tab = createChromeTabMock({ url });
    const loginCipher1 = mock<CipherView>({
      id: "id-1",
      localData: { lastUsedDate: 222 },
      name: "name-1",
      type: CipherType.Login,
      login: {
        username: "username-1",
        password: "password",
        uri: url,
        uris: [{ uri: url, match: null }],
      },
    });
    const cardCipher = mock<CipherView>({
      id: "id-2",
      localData: { lastUsedDate: 222 },
      name: "name-2",
      type: CipherType.Card,
      card: { subTitle: "subtitle-2" },
    });
    const loginCipher2 = mock<CipherView>({
      id: "id-3",
      localData: { lastUsedDate: 222 },
      name: "name-3",
      type: CipherType.Login,
      login: { username: "username-3", uri: url, uris: [{ uri: url, match: null }] },
    });
    const identityCipher = mock<CipherView>({
      id: "id-4",
      localData: { lastUsedDate: 222 },
      name: "name-4",
      type: CipherType.Identity,
      identity: {
        username: "username",
        firstName: "Test",
        lastName: "User",
        email: "email@example.com",
      },
    });
    const passkeyCipher = mock<CipherView>({
      id: "id-5",
      localData: { lastUsedDate: 222 },
      name: "name-5",
      type: CipherType.Login,
      login: {
        username: "username-5",
        password: "password",
        uri: url,
        uris: [{ uri: url, match: null }],
        fido2Credentials: [
          mock<Fido2CredentialView>({
            credentialId: "credential-id",
            rpName: "credential-name",
            userName: "credential-username",
            rpId: "jest-testing-website.com",
          }),
        ],
      },
    });

    beforeEach(async () => {
      activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
      await initOverlayElementPorts();
    });

    it("skips updating the overlay ciphers if the user's auth status is not unlocked", async () => {
      activeAccountStatusMock$.next(AuthenticationStatus.Locked);

      await overlayBackground.updateOverlayCiphers();

      expect(getTabFromCurrentWindowIdSpy).not.toHaveBeenCalled();
      expect(cipherService.getAllDecryptedForUrl).not.toHaveBeenCalled();
    });

    it("skips updating the inline menu ciphers if the current tab url has non-http protocol", async () => {
      const nonHttpTab = createChromeTabMock({ url: "chrome-extension://id/route" });
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(nonHttpTab);

      await overlayBackground.updateOverlayCiphers();

      expect(cipherService.getAllDecryptedForUrl).not.toHaveBeenCalled();
    });

    it("closes the inline menu on the focused field's tab if current tab is different", async () => {
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, cardCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      const previousTab = mock<chrome.tabs.Tab>({ id: 15 });
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ tabId: 15 });
      getTabSpy.mockResolvedValueOnce(previousTab);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(tabsSendMessageSpy).toHaveBeenCalledWith(
        previousTab,
        { command: "closeAutofillInlineMenu", overlayElement: undefined },
        { frameId: 0 },
      );
    });

    it("queries all cipher types, sorts them by last used, and formats them for usage in the overlay", async () => {
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, cardCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(BrowserApi.getTabFromCurrentWindowId).toHaveBeenCalled();
      expect(fillCipherPolicy.ciphersForUrl).toHaveBeenCalledWith(
        url,
        mockUserId,
        CipherUse.UserFill,
        { includeOtherTypes: [CipherType.Card, CipherType.Identity, CipherType.SshKey] },
      );
      expect(cipherService.sortCiphersByLastUsedThenName).toHaveBeenCalled();
      expect(overlayBackground["inlineMenuCiphers"]).toStrictEqual(
        new Map([
          ["inline-menu-cipher-0", cardCipher],
          ["inline-menu-cipher-1", loginCipher1],
        ]),
      );
    });

    it("queries only login ciphers when not updating all cipher types", async () => {
      overlayBackground["cardAndIdentityCiphers"] = new Set([]);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher2, loginCipher1]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);

      await overlayBackground.updateOverlayCiphers(false);
      await flushPromises();

      expect(BrowserApi.getTabFromCurrentWindowId).toHaveBeenCalled();
      expect(fillCipherPolicy.ciphersForUrl).toHaveBeenCalledWith(
        url,
        mockUserId,
        CipherUse.UserFill,
      );
      expect(cipherService.sortCiphersByLastUsedThenName).toHaveBeenCalled();
      expect(overlayBackground["inlineMenuCiphers"]).toStrictEqual(
        new Map([
          ["inline-menu-cipher-0", loginCipher1],
          ["inline-menu-cipher-1", loginCipher2],
        ]),
      );
    });

    it("queries all cipher types when the card and identity ciphers set is not built when only updating login ciphers", async () => {
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, cardCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);

      await overlayBackground.updateOverlayCiphers(false);
      await flushPromises();

      expect(BrowserApi.getTabFromCurrentWindowId).toHaveBeenCalled();
      expect(fillCipherPolicy.ciphersForUrl).toHaveBeenCalledWith(
        url,
        mockUserId,
        CipherUse.UserFill,
        { includeOtherTypes: [CipherType.Card, CipherType.Identity, CipherType.SshKey] },
      );
      expect(cipherService.sortCiphersByLastUsedThenName).toHaveBeenCalled();
      expect(overlayBackground["inlineMenuCiphers"]).toStrictEqual(
        new Map([
          ["inline-menu-cipher-0", cardCipher],
          ["inline-menu-cipher-1", loginCipher1],
        ]),
      );
    });

    it("posts an `updateAutofillInlineMenuListCiphers` message to the overlay list port, and send a `updateAutofillInlineMenuListCiphers` message to the tab indicating that the list of ciphers is populated", async () => {
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ tabId: tab.id });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith({
        command: "updateAutofillInlineMenuListCiphers",
        showInlineMenuAccountCreation: false,
        inlineMenuFilterIsActive: false,
        focusedFieldHasValue: false,
        searchEnabled: expect.any(Boolean),
        ciphers: [
          {
            accountCreationFieldType: undefined,
            favorite: loginCipher1.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            id: "inline-menu-cipher-0",
            login: {
              username: "username-1",
              passkey: null,
              totpField: false,
            },
            name: "name-1",
            reprompt: loginCipher1.reprompt,
            type: CipherType.Login,
          },
        ],
      });
    });

    describe("ranking the ciphers by page", () => {
      const pageUrl = "http://vault.lvh.me:8811/login";
      const pageTab = createChromeTabMock({ url: pageUrl });
      const loginFor = (id: string, uri: string, lastUsedDate?: number) => {
        const cipher = Object.assign(new CipherView(), { id, name: id, type: CipherType.Login });
        cipher.login = new LoginView();
        cipher.login.username = `user-${id}`;
        const uriView = new LoginUriView();
        uriView.uri = uri;
        cipher.login.uris = [uriView];
        cipher.localData = { lastUsedDate };
        return cipher;
      };
      const drop = loginFor("drop", "http://drop.lvh.me:8811/", 300);
      const vault = loginFor("vault", "http://vault.lvh.me:8811/", 100);
      const apex = loginFor("apex", "http://lvh.me:8811/", 200);

      beforeEach(() => {
        i18nService.t.mockImplementation((key: string, ...args: unknown[]) =>
          key === "otherSitesOnDomain"
            ? `Other ${args[0]} sites`
            : key === "otherPortsOnHost"
              ? `Other ports on ${args[0]}`
              : key,
        );
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: pageTab.id,
        });
        cipherService.sortCiphersByLastUsedThenName.mockImplementation(
          (a, b) => Number(b.localData?.lastUsedDate ?? 0) - Number(a.localData?.lastUsedDate ?? 0),
        );
      });

      it("lists this site first, then the parent domain, then other subdomains under a heading", async () => {
        cipherService.getAllDecryptedForUrl.mockResolvedValue([drop, vault, apex]);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(pageTab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect([...overlayBackground["inlineMenuCiphers"].values()]).toEqual([vault, apex, drop]);
        const message = jest.mocked(listPortSpy.postMessage).mock.calls.at(-1)[0];
        expect(message.otherSitesHeading).toBe("Other lvh.me sites");
        expect(
          message.ciphers.map((cipher: InlineMenuCipherData) => [
            cipher.name,
            cipher.login?.otherSite,
          ]),
        ).toEqual([
          ["vault", undefined],
          ["apex", undefined],
          ["drop", { host: "drop.lvh.me:8811" }],
        ]);
      });

      it("words the heading by port on an IP address", async () => {
        const ipTab = createChromeTabMock({ url: "http://127.0.0.1:8812/" });
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ tabId: ipTab.id });
        cipherService.getAllDecryptedForUrl.mockResolvedValue([
          loginFor("local", "http://127.0.0.1:8811/"),
        ]);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(ipTab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        const message = jest.mocked(listPortSpy.postMessage).mock.calls.at(-1)[0];
        expect(message.otherSitesHeading).toBe("Other ports on 127.0.0.1");
      });

      it("keeps rank 4 rows last when the list is filtered by the field value", async () => {
        autofillSettingsService.filterInlineMenuByFieldValue$ = of(true);
        overlayBackground["focusedFieldValue"] = "user-";
        cipherService.getAllDecryptedForUrl.mockResolvedValue([drop, vault]);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(pageTab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        const message = jest.mocked(listPortSpy.postMessage).mock.calls.at(-1)[0];
        expect(message.ciphers.map((cipher: InlineMenuCipherData) => cipher.name)).toEqual([
          "vault",
          "drop",
        ]);
      });
    });

    describe("filtering the inline menu ciphers by the focused field value", () => {
      const getFilteredIds = async () =>
        (await overlayBackground["getInlineMenuCipherData"]()).map(({ id }) => id);

      beforeEach(() => {
        autofillSettingsService.filterInlineMenuByFieldValue$ = of(true);
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ tabId: tab.id });
        overlayBackground["inlineMenuCiphers"] = new Map([
          ["inline-menu-cipher-0", loginCipher1],
          ["inline-menu-cipher-1", loginCipher2],
        ]);
      });

      it("shows every cipher when the field value is empty or whitespace", async () => {
        overlayBackground["focusedFieldValue"] = "   ";

        expect(await getFilteredIds()).toStrictEqual([
          "inline-menu-cipher-0",
          "inline-menu-cipher-1",
        ]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(false);
      });

      it("shows only ciphers whose username starts with the trimmed, case-insensitive value", async () => {
        overlayBackground["focusedFieldValue"] = "  USERNAME-1 ";

        expect(await getFilteredIds()).toStrictEqual(["inline-menu-cipher-0"]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(true);
      });

      it("lowercases with the translation locale", async () => {
        i18nService.translationLocale = "tr";
        const originalUsername = loginCipher2.login.username;
        loginCipher2.login.username = "\u0131van";
        overlayBackground["focusedFieldValue"] = "IVAN";

        try {
          // Turkish lowercases "I" to the dotless "\u0131", which a locale-unaware lowercase would not match.
          expect(await getFilteredIds()).toStrictEqual(["inline-menu-cipher-1"]);
        } finally {
          loginCipher2.login.username = originalUsername;
        }
      });

      it("falls back to the cipher name when no username matches", async () => {
        overlayBackground["focusedFieldValue"] = "NAME-3";

        expect(await getFilteredIds()).toStrictEqual(["inline-menu-cipher-1"]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(true);
      });

      it("does not consider cipher names when a username matches", async () => {
        const originalName = loginCipher2.name;
        loginCipher2.name = "username-1-other";
        overlayBackground["focusedFieldValue"] = "username-1";

        try {
          expect(await getFilteredIds()).toStrictEqual(["inline-menu-cipher-0"]);
        } finally {
          loginCipher2.name = originalName;
        }
      });

      it("does not match usernames or names that only contain the value", async () => {
        overlayBackground["focusedFieldValue"] = "ame-1";

        expect(await getFilteredIds()).toStrictEqual([]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(true);
        expect(overlayBackground["currentInlineMenuCiphersCount"]).toBe(2);
      });

      it("shows every cipher when the setting is disabled", async () => {
        autofillSettingsService.filterInlineMenuByFieldValue$ = of(false);
        overlayBackground["focusedFieldValue"] = "username-1";

        expect(await getFilteredIds()).toStrictEqual([
          "inline-menu-cipher-0",
          "inline-menu-cipher-1",
        ]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(false);
      });

      it("shows every cipher when the focused field is not filled by logins", async () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: tab.id,
          inlineMenuFillType: CipherType.Card,
        });
        overlayBackground["focusedFieldValue"] = "username-1";

        await getFilteredIds();

        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(false);
      });

      it("shows every cipher after the user chooses to show all items", async () => {
        overlayBackground["focusedFieldValue"] = "username-1";
        overlayBackground["showAllInlineMenuItems"] = true;

        expect(await getFilteredIds()).toStrictEqual([
          "inline-menu-cipher-0",
          "inline-menu-cipher-1",
        ]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(false);
      });

      it("does not apply a filter when there are no page-matched ciphers", async () => {
        overlayBackground["inlineMenuCiphers"] = new Map();
        overlayBackground["focusedFieldValue"] = "username-1";

        expect(await getFilteredIds()).toStrictEqual([]);
        expect(overlayBackground["inlineMenuFilterIsActive"]).toBe(false);
      });

      it("keeps the typed value and show all state for the same field, and resets them for a different field", () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 2 });
        const focusedFieldData = createFocusedFieldDataMock({ focusedFieldOpid: "field-1" });
        overlayBackground["setFocusedFieldData"](
          { command: "updateFocusedFieldData", focusedFieldData },
          sender,
        );
        overlayBackground["showAllInlineMenuItems"] = true;
        overlayBackground["focusedFieldValue"] = "user";

        // Focused field data is re-sent for the same field on ArrowDown and repositioning.
        overlayBackground["setFocusedFieldData"](
          { command: "updateFocusedFieldData", focusedFieldData },
          sender,
        );
        expect(overlayBackground["showAllInlineMenuItems"]).toBe(true);
        expect(overlayBackground["focusedFieldValue"]).toBe("user");

        overlayBackground["setFocusedFieldData"](
          {
            command: "updateFocusedFieldData",
            focusedFieldData: { ...focusedFieldData, focusedFieldOpid: "field-2" },
          },
          sender,
        );
        expect(overlayBackground["showAllInlineMenuItems"]).toBe(false);
        expect(overlayBackground["focusedFieldValue"]).toBe("");
      });

      it("resets the typed value when the same field opid is focused in a different frame", () => {
        const focusedFieldData = createFocusedFieldDataMock({ focusedFieldOpid: "field-1" });
        overlayBackground["setFocusedFieldData"](
          { command: "updateFocusedFieldData", focusedFieldData },
          mock<chrome.runtime.MessageSender>({ tab, frameId: 2 }),
        );
        overlayBackground["focusedFieldValue"] = "user";

        overlayBackground["setFocusedFieldData"](
          { command: "updateFocusedFieldData", focusedFieldData },
          mock<chrome.runtime.MessageSender>({ tab, frameId: 3 }),
        );

        expect(overlayBackground["focusedFieldValue"]).toBe("");
      });

      it("keeps showing all items only while the field value is unchanged", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 2 });
        jest.spyOn(overlayBackground as any, "senderFrameHasFocusedField").mockReturnValue(true);
        overlayBackground["inlineMenuListPort"] = listPortSpy;
        overlayBackground["focusedFieldValue"] = "user";
        overlayBackground["showAllInlineMenuItems"] = true;

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: "user" },
          sender,
        );
        expect(overlayBackground["showAllInlineMenuItems"]).toBe(true);

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: "user2" },
          sender,
        );
        expect(overlayBackground["showAllInlineMenuItems"]).toBe(false);
      });

      it("returns to the filtered view when the field is cleared after show all items", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 2 });
        jest.spyOn(overlayBackground as any, "senderFrameHasFocusedField").mockReturnValue(true);
        overlayBackground["inlineMenuListPort"] = listPortSpy;
        overlayBackground["focusedFieldValue"] = "user";
        overlayBackground["showAllInlineMenuItems"] = true;

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: "" },
          sender,
        );

        expect(overlayBackground["showAllInlineMenuItems"]).toBe(false);
      });

      it("stores the field value without refreshing the list while the list is closed", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 2 });
        jest.spyOn(overlayBackground as any, "senderFrameHasFocusedField").mockReturnValue(true);
        const updateListSpy = jest
          .spyOn(overlayBackground as any, "updateInlineMenuListCiphers")
          .mockResolvedValue(undefined);
        overlayBackground["inlineMenuListPort"] = null;

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: "joh" },
          sender,
        );

        expect(overlayBackground["focusedFieldValue"]).toBe("joh");
        expect(updateListSpy).not.toHaveBeenCalled();
      });

      it("ignores a field value sent from a frame that does not have the focused field", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 3 });
        jest.spyOn(overlayBackground as any, "senderFrameHasFocusedField").mockReturnValue(false);
        overlayBackground["focusedFieldValue"] = "";

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: "joh" },
          sender,
        );

        expect(overlayBackground["focusedFieldValue"]).toBe("");
      });

      it("ignores a non-string field value sent by the content script", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 2 });
        jest.spyOn(overlayBackground as any, "senderFrameHasFocusedField").mockReturnValue(true);
        overlayBackground["inlineMenuListPort"] = listPortSpy;
        overlayBackground["focusedFieldValue"] = "user";

        await overlayBackground["updateFocusedFieldValue"](
          { command: "updateFocusedFieldValue", focusedFieldValue: { toString: () => "x" } as any },
          sender,
        );

        expect(overlayBackground["focusedFieldValue"]).toBe("");
      });
    });

    it.each([
      {
        description: "for the standard inline menu path",
        focusedFieldData: createFocusedFieldDataMock({ tabId: tab.id }),
        ciphersForUrl: [loginCipher1],
        expectedShowInlineMenuAccountCreation: false,
      },
      {
        description: "for the account creation path",
        focusedFieldData: createFocusedFieldDataMock({
          tabId: tab.id,
          accountCreationFieldType: "text",
          inlineMenuFillType: InlineMenuFillTypes.AccountCreationUsername,
        }),
        ciphersForUrl: [loginCipher1, identityCipher],
        expectedShowInlineMenuAccountCreation: true,
      },
    ])(
      "uses current environment icons URL when updating ciphers $description",
      async ({ focusedFieldData, ciphersForUrl, expectedShowInlineMenuAccountCreation }) => {
        environmentMock$.next(
          new CloudEnvironment({
            key: Region.EU,
            domain: "example.com",
            urls: { icons: "https://icons-secondary.example.com/" },
          }),
        );

        overlayBackground["focusedFieldData"] = focusedFieldData;
        cipherService.getAllDecryptedForUrl.mockResolvedValue(ciphersForUrl);
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({
            command: "updateAutofillInlineMenuListCiphers",
            showInlineMenuAccountCreation: expectedShowInlineMenuAccountCreation,
            ciphers: expect.arrayContaining([
              expect.objectContaining({
                type: CipherType.Login,
                icon: expect.objectContaining({
                  image: "https://icons-secondary.example.com//jest-testing-website.com/icon.png",
                }),
              }),
            ]),
          }),
        );
      },
    );

    it("keeps a locked card with no ordinary card values in suggestions and search", async () => {
      const card = createLockedCardCipher();
      card.card.cardholderName = card.card.expMonth = card.card.expYear = undefined;
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
        tabId: tab.id,
        inlineMenuFillType: CipherType.Card,
      });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([card]);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [expect.objectContaining({ type: CipherType.Card, card: "*1111 🔒" })],
        }),
      );
      expect(overlayBackground["isFillableInlineMenuSearchCipher"](card)).toBe(true);
    });

    it("updates the inline menu list with card ciphers", async () => {
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
        tabId: tab.id,
        inlineMenuFillType: CipherType.Card,
      });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, cardCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith({
        command: "updateAutofillInlineMenuListCiphers",
        showInlineMenuAccountCreation: false,
        inlineMenuFilterIsActive: false,
        focusedFieldHasValue: false,
        searchEnabled: expect.any(Boolean),
        ciphers: [
          {
            accountCreationFieldType: undefined,
            favorite: cardCipher.favorite,
            icon: {
              fallbackImage: "",
              icon: "bwi-credit-card",
              image: null,
              imageEnabled: true,
            },
            id: "inline-menu-cipher-0",
            card: cardCipher.card.subTitle,
            name: cardCipher.name,
            reprompt: cardCipher.reprompt,
            type: CipherType.Card,
          },
        ],
      });
    });

    describe("updating ciphers for an account creation inline menu", () => {
      it("updates the ciphers with a list of identity ciphers that contain a username", async () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: tab.id,
          accountCreationFieldType: "text",
        });
        cipherService.getAllDecryptedForUrl.mockResolvedValue([identityCipher, cardCipher]);
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuListCiphers",
          showInlineMenuAccountCreation: true,
          inlineMenuFilterIsActive: false,
          focusedFieldHasValue: false,
          searchEnabled: expect.any(Boolean),
          ciphers: [
            {
              accountCreationFieldType: "text",
              favorite: identityCipher.favorite,
              icon: {
                fallbackImage: "",
                icon: "bwi-id-card",
                image: null,
                imageEnabled: true,
              },
              id: "inline-menu-cipher-1",
              name: identityCipher.name,
              reprompt: identityCipher.reprompt,
              type: CipherType.Identity,
              identity: {
                fullName: `${identityCipher.identity.firstName} ${identityCipher.identity.lastName}`,
                username: identityCipher.identity.username,
              },
            },
          ],
        });
      });

      it("appends any found login ciphers to the list of identity ciphers", async () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: tab.id,
          accountCreationFieldType: "text",
          inlineMenuFillType: InlineMenuFillTypes.AccountCreationUsername,
        });
        cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, identityCipher]);
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuListCiphers",
          showInlineMenuAccountCreation: true,
          inlineMenuFilterIsActive: false,
          focusedFieldHasValue: false,
          searchEnabled: expect.any(Boolean),
          ciphers: [
            {
              accountCreationFieldType: "text",
              favorite: identityCipher.favorite,
              icon: {
                fallbackImage: "",
                icon: "bwi-id-card",
                image: null,
                imageEnabled: true,
              },
              id: "inline-menu-cipher-0",
              name: identityCipher.name,
              reprompt: identityCipher.reprompt,
              type: CipherType.Identity,
              identity: {
                fullName: `${identityCipher.identity.firstName} ${identityCipher.identity.lastName}`,
                username: identityCipher.identity.username,
              },
            },
            {
              accountCreationFieldType: "text",
              favorite: loginCipher1.favorite,
              icon: {
                fallbackImage: "images/bwi-globe.png",
                icon: "bwi-globe",
                image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
                imageEnabled: true,
              },
              id: "inline-menu-cipher-1",
              login: {
                username: loginCipher1.login.username,
                passkey: null,
                totpField: false,
              },
              name: loginCipher1.name,
              reprompt: loginCipher1.reprompt,
              type: CipherType.Login,
            },
          ],
        });
      });

      it("skips any identity ciphers that do not contain a username or an email address", async () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: tab.id,
          accountCreationFieldType: "email",
        });
        const identityCipherWithoutUsername = mock<CipherView>({
          id: "id-5",
          localData: { lastUsedDate: 222 },
          name: "name-5",
          type: CipherType.Identity,
          identity: {
            username: "",
            email: "",
          },
        });
        cipherService.getAllDecryptedForUrl.mockResolvedValue([
          identityCipher,
          identityCipherWithoutUsername,
        ]);
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuListCiphers",
          showInlineMenuAccountCreation: true,
          inlineMenuFilterIsActive: false,
          focusedFieldHasValue: false,
          searchEnabled: expect.any(Boolean),
          ciphers: [
            {
              accountCreationFieldType: "email",
              favorite: identityCipher.favorite,
              icon: {
                fallbackImage: "",
                icon: "bwi-id-card",
                image: null,
                imageEnabled: true,
              },
              id: "inline-menu-cipher-1",
              name: identityCipher.name,
              reprompt: identityCipher.reprompt,
              type: CipherType.Identity,
              identity: {
                fullName: `${identityCipher.identity.firstName} ${identityCipher.identity.lastName}`,
                username: identityCipher.identity.email,
              },
            },
          ],
        });
      });

      it("does not add the identity ciphers if the field is for a password field", async () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: tab.id,
          accountCreationFieldType: "password",
        });
        cipherService.getAllDecryptedForUrl.mockResolvedValue([identityCipher]);
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

        await overlayBackground.updateOverlayCiphers();
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuListCiphers",
          showInlineMenuAccountCreation: true,
          inlineMenuFilterIsActive: false,
          focusedFieldHasValue: false,
          searchEnabled: expect.any(Boolean),
          ciphers: [],
        });
      });
    });

    it("adds available passkey ciphers to the inline menu", async () => {
      void fido2ActiveRequestManager.newActiveRequest(
        tab.id,
        passkeyCipher.login.fido2Credentials,
        new AbortController(),
      );
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
        tabId: tab.id,
        inlineMenuFillType: CipherType.Login,
        showPasskeys: true,
      });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, passkeyCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [
          {
            id: "inline-menu-cipher-0",
            name: passkeyCipher.name,
            type: CipherType.Login,
            reprompt: passkeyCipher.reprompt,
            favorite: passkeyCipher.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: passkeyCipher.login.username,
              passkey: {
                rpName: passkeyCipher.login.fido2Credentials[0].rpName,
                userName: passkeyCipher.login.fido2Credentials[0].userName,
              },
              totpField: false,
            },
          },
          {
            id: "inline-menu-cipher-0",
            name: passkeyCipher.name,
            type: CipherType.Login,
            reprompt: passkeyCipher.reprompt,
            favorite: passkeyCipher.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: passkeyCipher.login.username,
              passkey: null,
              totpField: false,
            },
          },
          {
            id: "inline-menu-cipher-1",
            name: loginCipher1.name,
            type: CipherType.Login,
            reprompt: loginCipher1.reprompt,
            favorite: loginCipher1.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: loginCipher1.login.username,
              passkey: null,
              totpField: false,
            },
          },
        ],
        showInlineMenuAccountCreation: false,
        inlineMenuFilterIsActive: false,
        focusedFieldHasValue: false,
        searchEnabled: expect.any(Boolean),
      });
    });

    it("does not add a passkey to the inline menu when its rpId is part of the neverDomains exclusion list", async () => {
      void fido2ActiveRequestManager.newActiveRequest(
        tab.id,
        passkeyCipher.login.fido2Credentials,
        new AbortController(),
      );
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
        tabId: tab.id,
        inlineMenuFillType: CipherType.Login,
        showPasskeys: true,
      });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, passkeyCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      neverDomainsMock$.next({ "jest-testing-website.com": null });

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [
          {
            id: "inline-menu-cipher-0",
            name: passkeyCipher.name,
            type: CipherType.Login,
            reprompt: passkeyCipher.reprompt,
            favorite: passkeyCipher.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: passkeyCipher.login.username,
              passkey: null,
              totpField: false,
            },
          },
          {
            id: "inline-menu-cipher-1",
            name: loginCipher1.name,
            type: CipherType.Login,
            reprompt: loginCipher1.reprompt,
            favorite: loginCipher1.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: loginCipher1.login.username,
              passkey: null,
              totpField: false,
            },
          },
        ],
        showInlineMenuAccountCreation: false,
        inlineMenuFilterIsActive: false,
        focusedFieldHasValue: false,
        searchEnabled: expect.any(Boolean),
      });
    });

    it("does not add passkeys to the inline menu if the passkey setting is disabled", async () => {
      enablePasskeysMock$.next(false);
      void fido2ActiveRequestManager.newActiveRequest(
        tab.id,
        passkeyCipher.login.fido2Credentials,
        new AbortController(),
      );
      overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
        tabId: tab.id,
        inlineMenuFillType: CipherType.Login,
        showPasskeys: true,
      });
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher1, passkeyCipher]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);

      await overlayBackground.updateOverlayCiphers();
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith({
        command: "updateAutofillInlineMenuListCiphers",
        ciphers: [
          {
            id: "inline-menu-cipher-0",
            name: passkeyCipher.name,
            type: CipherType.Login,
            reprompt: passkeyCipher.reprompt,
            favorite: passkeyCipher.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: passkeyCipher.login.username,
              passkey: null,
              totpField: false,
            },
          },
          {
            id: "inline-menu-cipher-1",
            name: loginCipher1.name,
            type: CipherType.Login,
            reprompt: loginCipher1.reprompt,
            favorite: loginCipher1.favorite,
            icon: {
              fallbackImage: "images/bwi-globe.png",
              icon: "bwi-globe",
              image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
              imageEnabled: true,
            },
            accountCreationFieldType: undefined,
            login: {
              username: loginCipher1.login.username,
              passkey: null,
              totpField: false,
            },
          },
        ],
        showInlineMenuAccountCreation: false,
        inlineMenuFilterIsActive: false,
        focusedFieldHasValue: false,
        searchEnabled: expect.any(Boolean),
      });
    });

    it("updates the inline menu list with login ciphers when the field fill type is for updating the current password", async () => {
      sendMockExtensionMessage(
        {
          command: "updateFocusedFieldData",
          focusedFieldData: createFocusedFieldDataMock({
            inlineMenuFillType: InlineMenuFillTypes.CurrentPasswordUpdate,
          }),
        },
        mock<chrome.runtime.MessageSender>({ tab }),
      );
      getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(tab);
      cipherService.getAllDecryptedForUrl.mockResolvedValue([loginCipher2, loginCipher1]);
      cipherService.sortCiphersByLastUsedThenName.mockReturnValue(-1);

      await overlayBackground.updateOverlayCiphers(false);
      await flushPromises();

      expect(listPortSpy.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          ciphers: [
            {
              id: "inline-menu-cipher-0",
              name: loginCipher1.name,
              type: CipherType.Login,
              reprompt: loginCipher1.reprompt,
              favorite: loginCipher1.favorite,
              icon: {
                fallbackImage: "images/bwi-globe.png",
                icon: "bwi-globe",
                image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
                imageEnabled: true,
              },
              accountCreationFieldType: undefined,
              login: {
                username: loginCipher1.login.username,
                passkey: null,
                totpField: false,
              },
            },
            {
              id: "inline-menu-cipher-1",
              name: loginCipher2.name,
              type: CipherType.Login,
              reprompt: loginCipher2.reprompt,
              favorite: loginCipher2.favorite,
              icon: {
                fallbackImage: "images/bwi-globe.png",
                icon: "bwi-globe",
                image: "https://icons.bitwarden.com//jest-testing-website.com/icon.png",
                imageEnabled: true,
              },
              accountCreationFieldType: undefined,
              login: {
                username: loginCipher2.login.username,
                passkey: null,
                totpField: false,
              },
            },
          ],
        }),
      );
    });
  });

  describe("extension message handlers", () => {
    describe("autofillOverlayElementClosed message handler", () => {
      beforeEach(async () => {
        await initOverlayElementPorts();
      });

      it("disconnects any expired ports if the sender is not from the same page as the most recently focused field", () => {
        const port1 = mock<chrome.runtime.Port>();
        const port2 = mock<chrome.runtime.Port>();
        overlayBackground["expiredPorts"] = [port1, port2];
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
        const focusedFieldData = createFocusedFieldDataMock({ tabId: 2 });
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData });

        sendMockExtensionMessage(
          {
            command: "autofillOverlayElementClosed",
            overlayElement: AutofillOverlayElement.Button,
          },
          sender,
        );

        expect(port1.disconnect).toHaveBeenCalled();
        expect(port2.disconnect).toHaveBeenCalled();
      });

      it("disconnects the button element port", () => {
        sendMockExtensionMessage({
          command: "autofillOverlayElementClosed",
          overlayElement: AutofillOverlayElement.Button,
        });

        expect(buttonPortSpy.disconnect).toHaveBeenCalled();
      });

      it("disconnects the list element port", () => {
        sendMockExtensionMessage({
          command: "autofillOverlayElementClosed",
          overlayElement: AutofillOverlayElement.List,
        });

        expect(listPortSpy.disconnect).toHaveBeenCalled();
      });
    });

    describe("autofillOverlayAddNewVaultItem message handler", () => {
      let sender: chrome.runtime.MessageSender;
      let openAddEditVaultItemPopoutSpy: jest.SpyInstance;

      beforeEach(() => {
        jest.useFakeTimers();
        sender = mock<chrome.runtime.MessageSender>({
          tab: { id: 1 },
          url: "https://top-frame-test.com",
          frameId: 0,
        });
        openAddEditVaultItemPopoutSpy = jest
          .spyOn(overlayBackground as any, "openAddEditVaultItemPopout")
          .mockImplementation();
        overlayBackground["currentAddNewItemData"] = { sender, addNewCipherType: CipherType.Login };
      });

      it("will not open the add edit popout window if the message does not have a login cipher provided", () => {
        sendMockExtensionMessage({ command: "autofillOverlayAddNewVaultItem" }, sender);

        expect(cipherService.setAddEditCipherInfo).not.toHaveBeenCalled();
        expect(openAddEditVaultItemPopoutSpy).not.toHaveBeenCalled();
      });

      it("resets the currentAddNewItemData to null when a cipher view is not successfully created", async () => {
        jest.spyOn(overlayBackground as any, "buildLoginCipherView").mockReturnValue(null);

        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.Login,
            login: {
              uri: "https://tacos.com",
              hostname: "",
              username: "username",
              password: "password",
            },
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        expect(overlayBackground["currentAddNewItemData"]).toBeNull();
      });

      it("will open the add edit popout window after creating a new cipher", async () => {
        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.Login,
            login: {
              uri: "https://tacos.com",
              hostname: "",
              username: "username",
              password: "password",
            },
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
      });

      it("leaves the password out of a new login draft the fill cipher policy does not offer", async () => {
        jest.spyOn(fillCipherPolicy, "canOfferSave").mockResolvedValueOnce(false);

        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.Login,
            login: {
              uri: "https://tacos.com",
              hostname: "",
              username: "username",
              password: "revealed",
            },
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        expect(fillCipherPolicy.canOfferSave).toHaveBeenCalledWith(
          { uri: "https://tacos.com", username: "username", password: "revealed" },
          expect.anything(),
        );
        const { cipher } = jest.mocked(cipherService.setAddEditCipherInfo).mock.calls[0][0];
        expect(cipher.login.username).toBe("username");
        expect(cipher.login.password).toBe("");
        expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
      });

      it("keeps the password in a new login draft the fill cipher policy offers", async () => {
        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.Login,
            login: {
              uri: "https://tacos.com",
              hostname: "",
              username: "username",
              password: "password",
            },
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        const { cipher } = jest.mocked(cipherService.setAddEditCipherInfo).mock.calls[0][0];
        expect(cipher.login.password).toBe("password");
        expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
      });

      it("creates a new card cipher", async () => {
        overlayBackground["currentAddNewItemData"].addNewCipherType = CipherType.Card;

        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.Card,
            card: {
              cardholderName: "cardholderName",
              number: "4242424242424242",
              expirationMonth: "12",
              expirationYear: "2025",
              expirationDate: "12/25",
              cvv: "123",
            },
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
      });

      it("creates a blank SSH key cipher without captured page data", async () => {
        overlayBackground["currentAddNewItemData"].addNewCipherType = CipherType.SshKey;

        sendMockExtensionMessage(
          {
            command: "autofillOverlayAddNewVaultItem",
            addNewCipherType: CipherType.SshKey,
          },
          sender,
        );
        jest.advanceTimersByTime(100);
        await flushPromises();

        expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
      });

      describe("creating a new identity cipher", () => {
        beforeEach(() => {
          overlayBackground["currentAddNewItemData"].addNewCipherType = CipherType.Identity;
        });

        it("populates an identity cipher view and creates it", async () => {
          sendMockExtensionMessage(
            {
              command: "autofillOverlayAddNewVaultItem",
              addNewCipherType: CipherType.Identity,
              identity: {
                title: "title",
                firstName: "firstName",
                middleName: "middleName",
                lastName: "lastName",
                fullName: "fullName",
                address1: "address1",
                address2: "address2",
                address3: "address3",
                city: "city",
                state: "state",
                postalCode: "postalCode",
                country: "country",
                company: "company",
                phone: "phone",
                email: "email",
                username: "username",
              },
            },
            sender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
          expect(openAddEditVaultItemPopoutSpy).toHaveBeenCalled();
        });

        it("saves the first name based on the full name value", async () => {
          sendMockExtensionMessage(
            {
              command: "autofillOverlayAddNewVaultItem",
              addNewCipherType: CipherType.Identity,
              identity: {
                firstName: "",
                lastName: "",
                fullName: "fullName",
              },
            },
            sender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        });

        it("saves the first and middle names based on the full name value", async () => {
          sendMockExtensionMessage(
            {
              command: "autofillOverlayAddNewVaultItem",
              addNewCipherType: CipherType.Identity,
              identity: {
                firstName: "",
                lastName: "",
                fullName: "firstName middleName",
              },
            },
            sender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        });

        it("saves the first, middle, and last names based on the full name value", async () => {
          sendMockExtensionMessage(
            {
              command: "autofillOverlayAddNewVaultItem",
              addNewCipherType: CipherType.Identity,
              identity: {
                firstName: "",
                lastName: "",
                fullName: "firstName middleName lastName",
              },
            },
            sender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(cipherService.setAddEditCipherInfo).toHaveBeenCalled();
        });
      });

      describe("pulling cipher data from multiple frames of a tab", () => {
        let subFrameSender: MockProxy<chrome.runtime.MessageSender>;
        let secondSubFrameSender: MockProxy<chrome.runtime.MessageSender>;
        const command = "autofillOverlayAddNewVaultItem";

        beforeEach(() => {
          subFrameSender = mock<chrome.runtime.MessageSender>({ tab: sender.tab, frameId: 2 });
          secondSubFrameSender = mock<chrome.runtime.MessageSender>({
            tab: sender.tab,
            frameId: 3,
          });
        });

        it("combines the login cipher data from all frames", async () => {
          const buildLoginCipherViewSpy = jest.spyOn(
            overlayBackground as any,
            "buildLoginCipherView",
          );
          const addNewCipherType = CipherType.Login;
          const topLevelLoginCipherData = {
            uri: "https://top-frame-test.com",
            hostname: "top-frame-test.com",
            username: "",
            password: "",
          };
          const loginCipherData = {
            uri: "https://tacos.com",
            hostname: "tacos.com",
            username: "username",
            password: "",
          };
          const subFrameLoginCipherData = {
            uri: "https://tacos.com",
            hostname: "tacos.com",
            username: "",
            password: "password",
          };

          sendMockExtensionMessage(
            { command, addNewCipherType, login: topLevelLoginCipherData },
            sender,
          );
          sendMockExtensionMessage(
            { command, addNewCipherType, login: loginCipherData },
            subFrameSender,
          );
          sendMockExtensionMessage(
            { command, addNewCipherType, login: subFrameLoginCipherData },
            secondSubFrameSender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(buildLoginCipherViewSpy).toHaveBeenCalledWith({
            uri: "https://top-frame-test.com",
            hostname: "top-frame-test.com",
            username: "username",
            password: "password",
          });
        });

        it("sets the uri to the subframe of a tab if the login data is complete", async () => {
          const buildLoginCipherViewSpy = jest.spyOn(
            overlayBackground as any,
            "buildLoginCipherView",
          );
          const addNewCipherType = CipherType.Login;
          const loginCipherData = {
            uri: "https://tacos.com",
            hostname: "tacos.com",
            username: "username",
            password: "password",
          };
          const topLevelLoginCipherData = {
            uri: "https://top-frame-test.com",
            hostname: "top-frame-test.com",
            username: "",
            password: "",
          };

          sendMockExtensionMessage(
            { command, addNewCipherType, login: loginCipherData },
            subFrameSender,
          );
          sendMockExtensionMessage(
            { command, addNewCipherType, login: topLevelLoginCipherData },
            sender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(buildLoginCipherViewSpy).toHaveBeenCalledWith({
            uri: "https://tacos.com",
            hostname: "tacos.com",
            username: "username",
            password: "password",
          });
        });

        it("combines the card cipher data from all frames", async () => {
          const buildCardCipherViewSpy = jest.spyOn(
            overlayBackground as any,
            "buildCardCipherView",
          );
          overlayBackground["currentAddNewItemData"].addNewCipherType = CipherType.Card;
          const addNewCipherType = CipherType.Card;
          const cardCipherData = {
            cardholderName: "cardholderName",
            number: "",
            expirationMonth: "",
            expirationYear: "",
            expirationDate: "12/25",
            cvv: "123",
          };
          const subFrameCardCipherData = {
            cardholderName: "",
            number: "4242424242424242",
            expirationMonth: "12",
            expirationYear: "2025",
            expirationDate: "",
            cvv: "",
          };

          sendMockExtensionMessage({ command, addNewCipherType, card: cardCipherData }, sender);
          sendMockExtensionMessage(
            { command, addNewCipherType, card: subFrameCardCipherData },
            subFrameSender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(buildCardCipherViewSpy).toHaveBeenCalledWith({
            cardholderName: "cardholderName",
            number: "4242424242424242",
            expirationMonth: "12",
            expirationYear: "2025",
            expirationDate: "12/25",
            cvv: "123",
          });
        });

        it("combines the identity cipher data from all frames", async () => {
          const buildIdentityCipherViewSpy = jest.spyOn(
            overlayBackground as any,
            "buildIdentityCipherView",
          );
          overlayBackground["currentAddNewItemData"].addNewCipherType = CipherType.Identity;
          const addNewCipherType = CipherType.Identity;
          const identityCipherData = {
            title: "title",
            firstName: "firstName",
            middleName: "middleName",
            lastName: "",
            fullName: "",
            address1: "address1",
            address2: "address2",
            address3: "address3",
            city: "city",
            state: "state",
            postalCode: "postalCode",
            country: "country",
            company: "company",
            phone: "phone",
            email: "email",
            username: "username",
          };
          const subFrameIdentityCipherData = {
            title: "",
            firstName: "",
            middleName: "",
            lastName: "lastName",
            fullName: "fullName",
            address1: "",
            address2: "",
            address3: "",
            city: "",
            state: "",
            postalCode: "",
            country: "",
            company: "",
            phone: "",
            email: "",
            username: "",
          };

          sendMockExtensionMessage(
            { command, addNewCipherType, identity: identityCipherData },
            sender,
          );
          sendMockExtensionMessage(
            { command, addNewCipherType, identity: subFrameIdentityCipherData },
            subFrameSender,
          );
          jest.advanceTimersByTime(100);
          await flushPromises();

          expect(buildIdentityCipherViewSpy).toHaveBeenCalledWith({
            title: "title",
            firstName: "firstName",
            middleName: "middleName",
            lastName: "lastName",
            fullName: "fullName",
            address1: "address1",
            address2: "address2",
            address3: "address3",
            city: "city",
            state: "state",
            postalCode: "postalCode",
            country: "country",
            company: "company",
            phone: "phone",
            email: "email",
            username: "username",
          });
        });
      });
    });

    describe("checkIsInlineMenuCiphersPopulated message handler", () => {
      let focusedFieldData: FocusedFieldData;

      beforeEach(() => {
        focusedFieldData = createFocusedFieldDataMock();
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData },
          mock<chrome.runtime.MessageSender>({ tab: { id: 2 }, frameId: 0 }),
        );
      });

      it("returns false if the sender's tab id is not equal to the focused field's tab id", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });

        sendMockExtensionMessage(
          { command: "checkIsInlineMenuCiphersPopulated" },
          sender,
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(false);
      });

      it("returns false if the overlay login cipher are not populated", () => {});

      it("returns true if the overlay login ciphers are populated", async () => {
        overlayBackground["inlineMenuCiphers"] = new Map([
          [
            "inline-menu-cipher-0",
            mock<CipherView>({
              type: CipherType.Login,
              name: "",
              login: {
                username: "username1",
                password: "password1",
                uri: "https://example.com",
                uris: [{ uri: "https://example.com" }],
              },
            }),
          ],
        ]);
        await overlayBackground["getInlineMenuCipherData"]();

        sendMockExtensionMessage(
          { command: "checkIsInlineMenuCiphersPopulated" },
          mock<chrome.runtime.MessageSender>({ tab: { id: 2 } }),
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(true);
      });
    });

    describe("updateFocusedFieldData message handler", () => {
      it("sends a message to the sender frame to unset the most recently focused field data when the currently focused field does not belong to the sender", async () => {
        const tab = createChromeTabMock({ id: 2 });
        const firstSender = mock<chrome.runtime.MessageSender>({ tab, frameId: 100 });
        const focusedFieldData = createFocusedFieldDataMock({
          tabId: tab.id,
          frameId: firstSender.frameId,
        });
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData },
          firstSender,
        );
        await flushPromises();

        const secondSender = mock<chrome.runtime.MessageSender>({ tab, frameId: 10 });
        const otherFocusedFieldData = createFocusedFieldDataMock({
          tabId: tab.id,
          frameId: secondSender.frameId,
        });
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData: otherFocusedFieldData },
          secondSender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          tab,
          { command: "unsetMostRecentlyFocusedField" },
          { frameId: firstSender.frameId },
        );
      });

      it("triggers an update of the identity ciphers present on a login field", async () => {
        await initOverlayElementPorts();
        activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
        const tab = createChromeTabMock({ id: 2 });
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock();
        overlayBackground["isInlineMenuButtonVisible"] = true;
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 100 });
        const focusedFieldData = createFocusedFieldDataMock({
          tabId: tab.id,
          frameId: sender.frameId,
        });

        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuListCiphers",
          ciphers: [],
          showInlineMenuAccountCreation: true,
          inlineMenuFilterIsActive: false,
          focusedFieldHasValue: false,
          searchEnabled: expect.any(Boolean),
        });
      });

      it("triggers an update of the inline menu ciphers when the new focused field's cipher type does not equal the previous focused field's cipher type", async () => {
        const updateOverlayCiphersSpy = jest.spyOn(overlayBackground, "updateOverlayCiphers");
        const tab = createChromeTabMock({ id: 2 });
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 100 });
        const focusedFieldData = createFocusedFieldDataMock({
          tabId: tab.id,
          frameId: sender.frameId,
          inlineMenuFillType: CipherType.Login,
        });
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
        await flushPromises();

        const newFocusedFieldData = createFocusedFieldDataMock({
          tabId: tab.id,
          frameId: sender.frameId,
          inlineMenuFillType: CipherType.Card,
        });
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData: newFocusedFieldData },
          sender,
        );
        await flushPromises();

        expect(updateOverlayCiphersSpy).toHaveBeenCalled();
      });

      describe("displaying the password generation menu", () => {
        const tab = createChromeTabMock({ id: 2 });
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 100 });
        let focusedFieldData: FocusedFieldData;

        beforeEach(async () => {
          await initOverlayElementPorts();
          activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
          overlayBackground["focusedFieldData"] = createFocusedFieldDataMock();
          overlayBackground["isInlineMenuButtonVisible"] = true;
          focusedFieldData = createFocusedFieldDataMock({
            tabId: tab.id,
            frameId: sender.frameId,
          });
        });

        it("displays the password generator when the focused field is for password generation", async () => {
          focusedFieldData.inlineMenuFillType = InlineMenuFillTypes.PasswordGeneration;

          sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              command: "updateAutofillInlineMenuGeneratedPassword",
            }),
          );
        });

        it("displays the password generator when the focused field is for login and the field has an account creation type of password", async () => {
          focusedFieldData.inlineMenuFillType = CipherType.Login;
          focusedFieldData.accountCreationFieldType = InlineMenuAccountCreationFieldType.Password;

          sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              command: "updateAutofillInlineMenuGeneratedPassword",
            }),
          );
        });
      });

      describe("displaying the save login menu", () => {
        const tab = createChromeTabMock({ id: 2 });
        const sender = mock<chrome.runtime.MessageSender>({ tab, frameId: 100 });
        let focusedFieldData: FocusedFieldData;
        let formData: ModifyLoginCipherFormData;

        beforeEach(async () => {
          await initOverlayElementPorts();
          activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
          overlayBackground["focusedFieldData"] = createFocusedFieldDataMock();
          overlayBackground["isInlineMenuButtonVisible"] = true;
          focusedFieldData = createFocusedFieldDataMock({
            tabId: tab.id,
            frameId: sender.frameId,
          });
          formData = {
            uri: "https://example.com",
            username: "username",
            password: "password",
            newPassword: "newPassword",
          };
          tabsSendMessageSpy.mockImplementation((_tab, message) => {
            if (message.command === "getInlineMenuFormFieldData") {
              return Promise.resolve(formData);
            }

            return Promise.resolve();
          });
        });

        it("shows the save login menu when the focused field type is for password generation and the field is filled", async () => {
          focusedFieldData.inlineMenuFillType = InlineMenuFillTypes.PasswordGeneration;

          sendMockExtensionMessage(
            { command: "updateFocusedFieldData", focusedFieldData, focusedFieldHasValue: true },
            sender,
          );
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showSaveLoginInlineMenuList",
          });
        });

        it("shows the save login menu when the focused field type is for a login cipher and the field is filled", async () => {
          focusedFieldData.inlineMenuFillType = CipherType.Login;

          sendMockExtensionMessage(
            { command: "updateFocusedFieldData", focusedFieldData, focusedFieldHasValue: true },
            sender,
          );
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showSaveLoginInlineMenuList",
          });
        });

        it("does not show the save login menu on a password-generation field when only the current-password field has a value", async () => {
          focusedFieldData.inlineMenuFillType = InlineMenuFillTypes.PasswordGeneration;
          formData.password = "current-password";
          formData.newPassword = "";

          sendMockExtensionMessage(
            { command: "updateFocusedFieldData", focusedFieldData, focusedFieldHasValue: true },
            sender,
          );
          await flushPromises();

          expect(listPortSpy.postMessage).not.toHaveBeenCalledWith({
            command: "showSaveLoginInlineMenuList",
          });
        });

        it("shows the save login menu on a password-generation field once the new-password field has a value", async () => {
          focusedFieldData.inlineMenuFillType = InlineMenuFillTypes.PasswordGeneration;
          formData.password = "";
          formData.newPassword = "generated";

          sendMockExtensionMessage(
            { command: "updateFocusedFieldData", focusedFieldData, focusedFieldHasValue: true },
            sender,
          );
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showSaveLoginInlineMenuList",
          });
        });

        it("shows the save login menu on an account-creation field when only the current-password field has a value", async () => {
          focusedFieldData.inlineMenuFillType = CipherType.Login;
          formData.password = "current-password";
          formData.newPassword = "";

          sendMockExtensionMessage(
            { command: "updateFocusedFieldData", focusedFieldData, focusedFieldHasValue: true },
            sender,
          );
          await flushPromises();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showSaveLoginInlineMenuList",
          });
        });
      });
    });

    describe("updateIsFieldCurrentlyFocused message handler", () => {
      it("skips updating the isFiledCurrentlyFocused value when the focused field data is populated and the sender frame id does not equal the focused field's frame id", async () => {
        const focusedFieldData = createFocusedFieldDataMock();
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData },
          mock<chrome.runtime.MessageSender>({ tab: { id: 1 }, frameId: 10 }),
        );
        overlayBackground["isFieldCurrentlyFocused"] = true;

        sendMockExtensionMessage(
          { command: "updateIsFieldCurrentlyFocused", isFieldCurrentlyFocused: false },
          mock<chrome.runtime.MessageSender>({ tab: { id: 1 }, frameId: 20 }),
        );
        await flushPromises();

        expect(overlayBackground["isFieldCurrentlyFocused"]).toBe(true);
      });
    });

    describe("updateIsFieldCurrentlyFocused message handler", () => {
      it("skips updating the isFiledCurrentlyFocused value when the focused field data is populated and the sender frame id does not equal the focused field's frame id", async () => {
        const focusedFieldData = createFocusedFieldDataMock();
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData },
          mock<chrome.runtime.MessageSender>({ tab: { id: 1 }, frameId: 10 }),
        );
        overlayBackground["isFieldCurrentlyFocused"] = true;

        sendMockExtensionMessage(
          { command: "updateIsFieldCurrentlyFocused", isFieldCurrentlyFocused: false },
          mock<chrome.runtime.MessageSender>({ tab: { id: 1 }, frameId: 20 }),
        );
        await flushPromises();

        expect(overlayBackground["isFieldCurrentlyFocused"]).toBe(true);
      });
    });

    describe("checkIsFieldCurrentlyFocused message handler", () => {
      it("returns true when a form field is currently focused", async () => {
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFocused",
          isFieldCurrentlyFocused: true,
        });

        sendMockExtensionMessage(
          { command: "checkIsFieldCurrentlyFocused" },
          mock<chrome.runtime.MessageSender>(),
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(true);
      });
    });

    describe("checkIsFieldCurrentlyFilling message handler", () => {
      it("returns true if autofill is currently running", async () => {
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFilling",
          isFieldCurrentlyFilling: true,
        });

        sendMockExtensionMessage(
          { command: "checkIsFieldCurrentlyFilling" },
          mock<chrome.runtime.MessageSender>(),
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(true);
      });
    });

    describe("shouldOfferLoginsOnPageOpen message handler", () => {
      const login = mock<CipherView>({ id: "login-1", type: CipherType.Login });
      const card = mock<CipherView>({ id: "card-1", type: CipherType.Card });
      const page = (url = "https://example.com/login", tabId = 7, frameId = 0) =>
        mock<chrome.runtime.MessageSender>({
          tab: createChromeTabMock({ id: tabId, url }),
          frameId,
        });
      const ask = async (sender: chrome.runtime.MessageSender) => {
        sendResponse.mockClear();
        sendMockExtensionMessage({ command: "shouldOfferLoginsOnPageOpen" }, sender, sendResponse);
        await flushPromises();
        return sendResponse.mock.calls[0]?.[0];
      };

      beforeEach(() => {
        cipherService.getAllDecryptedForUrl.mockResolvedValue([login]);
      });

      it("says yes for a page the vault holds a login for", async () => {
        expect(await ask(page())).toBe(true);
      });

      const turnDown = async (sender: chrome.runtime.MessageSender) => {
        sendMockExtensionMessage({ command: "loginOfferTurnedDown" }, sender);
        await flushPromises();
      };

      it("offers again on a reload or after a sign-in that failed", async () => {
        expect(await ask(page("https://example.com/login"))).toBe(true);
        expect(await ask(page("https://example.com/login"))).toBe(true);
        expect(await ask(page("https://example.com/login?error=1"))).toBe(true);
      });

      it("stops offering a site's logins in a tab where the user turned them down", async () => {
        expect(await ask(page("https://example.com/login"))).toBe(true);
        await turnDown(page("https://example.com/login"));

        expect(await ask(page("https://example.com/login"))).toBe(false);
        expect(await ask(page("https://example.com/account"))).toBe(false);
        // Another site, and another tab, were not turned down.
        expect(await ask(page("https://example.com/login", 8))).toBe(true);
        expect(await ask(page("https://other.example.org/"))).toBe(true);
      });

      it.each(["typed", "auto_bookmark"] as const)(
        "offers again when the user comes back to the site by a %s visit in the same tab",
        async (transitionType) => {
          expect(await ask(page("https://example.com/login"))).toBe(true);
          await turnDown(page("https://example.com/login"));
          expect(await ask(page("https://example.com/login"))).toBe(false);

          triggerWebNavigationOnCommittedEvent(
            mock<chrome.webNavigation.WebNavigationTransitionCallbackDetails>({
              tabId: 7,
              frameId: 0,
              transitionType,
            }),
          );

          expect(await ask(page("https://example.com/login"))).toBe(true);
        },
      );

      it.each(["reload", "link", "form_submit"] as const)(
        "keeps the no through a %s in the same tab",
        async (transitionType) => {
          expect(await ask(page("https://example.com/login"))).toBe(true);
          await turnDown(page("https://example.com/login"));

          triggerWebNavigationOnCommittedEvent(
            mock<chrome.webNavigation.WebNavigationTransitionCallbackDetails>({
              tabId: 7,
              frameId: 0,
              transitionType,
            }),
          );

          expect(await ask(page("https://example.com/login"))).toBe(false);
        },
      );

      it("takes a no only from the page that was offered the logins", async () => {
        expect(await ask(page("https://example.com/login"))).toBe(true);
        await turnDown(page("https://example.com/login", 7, 3));
        await turnDown(page("https://elsewhere.example.org/"));
        await turnDown(page("https://example.com/login", 9));

        expect(await ask(page("https://example.com/login"))).toBe(true);
      });

      it("offers again once the user has taken a login from the list in that tab", async () => {
        const tabId = 7;
        const portKey = "inlineMenuListPort";
        portKeyForTabSpy[tabId] = portKey;
        await initOverlayElementPorts();
        listMessageConnectorSpy.sender = page("https://example.com/login", tabId);
        expect(await ask(page("https://example.com/login", tabId))).toBe(true);
        await turnDown(page("https://example.com/login", tabId));
        expect(await ask(page("https://example.com/login", tabId))).toBe(false);

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "login-1",
          portKey,
        });
        await flushPromises();

        expect(await ask(page("https://example.com/login", tabId))).toBe(true);
      });

      it("says no when the vault holds no login for the page", async () => {
        cipherService.getAllDecryptedForUrl.mockResolvedValue([card]);

        expect(await ask(page())).toBe(false);
        // Nothing was offered, so a login saved later is still offered.
        cipherService.getAllDecryptedForUrl.mockResolvedValue([login]);
        expect(await ask(page())).toBe(true);
      });

      it("says no when the user turned it off", async () => {
        offerLoginsOnPageOpenMock$.next(false);

        expect(await ask(page())).toBe(false);
      });

      it("says no when suggestions only open from the icon", async () => {
        inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.OnButtonClick);

        expect(await ask(page())).toBe(false);
      });

      it("says no while the vault is locked, without looking anything up", async () => {
        activeAccountStatusMock$.next(AuthenticationStatus.Locked);
        cipherService.getAllDecryptedForUrl.mockClear();

        expect(await ask(page())).toBe(false);
        expect(cipherService.getAllDecryptedForUrl).not.toHaveBeenCalled();
      });

      it("says no to a frame inside the page", async () => {
        expect(await ask(page("https://example.com/login", 7, 3))).toBe(false);
      });
    });

    describe("a fill the page never reports as finished", () => {
      afterEach(() => {
        jest.useRealTimers();
      });

      it("stops counting as in progress, so the inline menu opens again", async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
        const isFilling = async () => {
          sendResponse.mockClear();
          sendMockExtensionMessage(
            { command: "checkIsFieldCurrentlyFilling" },
            mock<chrome.runtime.MessageSender>(),
            sendResponse,
          );
          await flushPromises();
          return sendResponse.mock.calls[0]?.[0];
        };
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFilling",
          isFieldCurrentlyFilling: true,
        });

        expect(await isFilling()).toBe(true);

        // The page navigated before it could say the fill was done.
        jest.advanceTimersByTime(3001);

        expect(await isFilling()).toBe(false);
      });
    });

    describe("pickPasskeyInPage", () => {
      const tabId = 7;
      const tab = createChromeTabMock({ id: tabId, url: "https://example.com/login" });
      const credentials = [
        Object.assign(new Fido2CredentialView(), { credentialId: "credential-a" }),
        Object.assign(new Fido2CredentialView(), { credentialId: "credential-b" }),
      ];
      let pageOffers: boolean;
      let offered: number;
      const preselect = (
        over: Partial<{
          tabId: number;
          credentialId: string;
          until: number;
          masterPasswordVerified: boolean;
        }>,
      ) =>
        (overlayBackground["preselectedPasskey"] = {
          tabId,
          credentialId: "credential-b",
          origin: "https://example.com",
          frameId: 0,
          until: Date.now() + 10_000,
          ...over,
        });
      const pick = () =>
        overlayBackground.pickPasskeyInPage(tab, credentials, new AbortController());

      beforeEach(() => {
        pageOffers = true;
        offered = 0;
        jest.spyOn(BrowserApi, "tabSendMessage").mockImplementation(async (_tab, message: any) => {
          if (message?.command === "offerPasskeySignIn") {
            offered++;
            return pageOffers;
          }
        });
        jest.spyOn(overlayBackground, "updateOverlayCiphers").mockResolvedValue(undefined);
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it("answers at once with the passkey the user chose just before the page asked", async () => {
        preselect({});

        expect(await pick()).toEqual({ credentialId: "credential-b" });
        expect(offered).toBe(0);
        // Single use.
        expect(overlayBackground["preselectedPasskey"]).toBeNull();
      });

      it.each([
        ["made in another tab", { tabId: 8 }],
        ["that is too old", { until: Date.now() - 1 }],
        ["of a passkey the request does not accept", { credentialId: "credential-z" }],
      ])("does not answer with a choice %s", async (_, over) => {
        preselect(over);
        pageOffers = false;

        expect(await pick()).toBeUndefined();
        expect(offered).toBe(1);
      });

      it("forgets a verified choice on a same-origin reload", async () => {
        preselect({ masterPasswordVerified: true });
        overlayBackground["handleWebNavigationOnCommitted"](
          mock<chrome.webNavigation.WebNavigationTransitionCallbackDetails>({ tabId, frameId: 0 }),
        );
        pageOffers = false;
        expect(await pick()).toBeUndefined();
      });

      it("does not reuse a selection from another origin", async () => {
        preselect({});
        pageOffers = false;
        expect(
          await overlayBackground.pickPasskeyInPage(
            { ...tab, url: "https://other.example.com" },
            credentials,
            new AbortController(),
          ),
        ).toBeUndefined();
      });

      it("stops waiting when the page aborts with the list open", async () => {
        const controller = new AbortController();
        const answer = overlayBackground.pickPasskeyInPage(tab, credentials, controller);
        await flushPromises();
        controller.abort();
        await flushPromises();
        expect(fido2ActiveRequestManager.getActiveRequest(tabId)).toBeUndefined();
        await expect(answer).resolves.toBeUndefined();
      });

      it("leaves a replacement request alone when the picker closes", async () => {
        const answer = pick();
        await flushPromises();
        const next = fido2ActiveRequestManager.newActiveRequest(tabId, [], new AbortController());
        await flushPromises();
        expect(fido2ActiveRequestManager.getActiveRequest(tabId)?.credentials).toEqual([]);
        fido2ActiveRequestManager.removeActiveRequest(tabId);
        await next;
        await expect(answer).resolves.toBe("declined");
      });

      it("offers a discovered passkey without a matching address only as a passkey", async () => {
        const cipher = new CipherView();
        cipher.id = "imported";
        cipher.type = CipherType.Login;
        cipher.name = "";
        cipher.login = new LoginView();
        cipher.login.password = "password";
        const credential = Object.assign(new Fido2CredentialView(), {
          credentialId: "credential-a",
          rpId: "example.com",
          cipherId: cipher.id,
        });
        cipher.login.fido2Credentials = [credential];
        cipherService.getAllDecryptedForIds.mockResolvedValue([cipher]);
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ tabId });
        const answer = overlayBackground.pickPasskeyInPage(
          tab,
          [credential],
          new AbortController(),
        );
        await flushPromises();
        const rows = await overlayBackground["getInlineMenuCipherData"]();
        const port = mock<chrome.runtime.Port>({ sender: { tab } });
        await overlayBackground["fillInlineMenuCipher"](
          { command: "fillCipher", inlineMenuCipherId: rows[0].id, usePasskey: false },
          port,
        );
        expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        await overlayBackground["fillInlineMenuCipher"](
          { command: "fillCipher", inlineMenuCipherId: rows[0].id, usePasskey: true },
          port,
        );
        expect(await answer).toMatchObject({ credentialId: credential.credentialId });
        expect(rows).toMatchObject([
          { name: "example.com", login: { passkey: { rpName: "example.com", userName: "" } } },
        ]);
        expect(overlayBackground["inlineMenuCiphers"].size).toBe(0);
      });

      it("puts the request's passkeys in the list and answers with the one the user clicks", async () => {
        const answer = pick();
        await flushPromises();

        expect(offered).toBe(1);
        expect(overlayBackground["passkeyRequestTabs"].has(tabId)).toBe(true);
        expect(fido2ActiveRequestManager.getActiveRequest(tabId)?.credentials).toBe(credentials);

        fido2ActiveRequestManager.getActiveRequest(tabId)!.subject.next({
          type: Fido2ActiveRequestEvents.Continue,
          credentialId: "credential-a",
        });

        expect(await answer).toEqual({ credentialId: "credential-a" });
        expect(overlayBackground["passkeyRequestTabs"].has(tabId)).toBe(false);
        expect(fido2ActiveRequestManager.getActiveRequest(tabId)).toBeUndefined();
      });

      it("keeps waiting when the list is refreshed", async () => {
        const answer = pick();
        await flushPromises();
        fido2ActiveRequestManager.getActiveRequest(tabId)!.subject.next({
          type: Fido2ActiveRequestEvents.Refresh,
        });
        await flushPromises();
        fido2ActiveRequestManager.getActiveRequest(tabId)!.subject.next({
          type: Fido2ActiveRequestEvents.Continue,
          credentialId: "credential-b",
        });

        expect(await answer).toEqual({ credentialId: "credential-b" });
        expect(offered).toBe(1);
      });

      it("passes on that the user gave the item's master password when choosing", async () => {
        preselect({ masterPasswordVerified: true });

        expect(await pick()).toEqual({
          credentialId: "credential-b",
          masterPasswordVerified: true,
        });
      });

      it("leaves the request to the window when the page has no sign-in field for the list", async () => {
        pageOffers = false;

        expect(await pick()).toBeUndefined();
      });

      it("leaves the request to the window when suggestions are turned off", async () => {
        inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.Off);

        expect(await pick()).toBeUndefined();
        expect(offered).toBe(0);
      });

      it("takes the list going away without a choice as the user declining", async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
        const answer = pick();
        await flushPromises();
        overlayBackground["isInlineMenuListVisible"] = true;
        overlayBackground["focusedFieldData"] = { tabId } as any;
        jest.advanceTimersByTime(400);
        overlayBackground["isInlineMenuListVisible"] = false;
        jest.advanceTimersByTime(800);

        expect(await answer).toBe("declined");
      });

      it("leaves the request to the window when the list never comes up", async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
        const answer = pick();
        await flushPromises();
        jest.advanceTimersByTime(3200);

        expect(await answer).toBeUndefined();
      });
    });

    describe("unlockInPage", () => {
      const tabId = 7;
      const tab = createChromeTabMock({ id: tabId, url: "https://example.com/login" });
      let pageOffers: boolean;
      const unlock = () => overlayBackground.unlockInPage(tab, new AbortController());

      beforeEach(() => {
        pageOffers = true;
        overlayBackground.masterPassword = { unlock: jest.fn(), verify: jest.fn() };
        activeAccountStatusMock$.next(AuthenticationStatus.Locked);
        jest
          .spyOn(BrowserApi, "tabSendMessage")
          .mockImplementation(async (_tab, message: any) =>
            message?.command === "offerPasskeySignIn" ? pageOffers : undefined,
          );
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it("answers once the user has unlocked in the list", async () => {
        const answer = unlock();
        await flushPromises();

        activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);

        expect(await answer).toBe(true);
      });

      it("takes the unlock prompt going away as the user declining", async () => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
        const answer = unlock();
        await flushPromises();
        overlayBackground["isInlineMenuListVisible"] = true;
        overlayBackground["focusedFieldData"] = { tabId } as any;
        jest.advanceTimersByTime(400);
        overlayBackground["isInlineMenuListVisible"] = false;
        jest.advanceTimersByTime(800);

        expect(await answer).toBe("declined");
      });

      it("leaves it to the window when the page has nowhere to show the prompt", async () => {
        pageOffers = false;

        expect(await unlock()).toBe(false);
      });

      it("leaves it to the window when the list cannot take the master password", async () => {
        overlayBackground.masterPassword = undefined;

        expect(await unlock()).toBe(false);
      });
    });

    describe("confirmNewPasskeyInPage", () => {
      const tabId = 7;
      const tab = createChromeTabMock({ id: tabId, url: "https://example.com/account" });
      const params = {
        credentialName: "Example",
        userName: "me",
        rpId: "example.com",
        userVerification: true,
      };
      const login = (id: string, over: Record<string, unknown> = {}) =>
        mock<CipherView>({
          id,
          name: `Login ${id}`,
          revisionDate: new Date(1234),
          type: CipherType.Login,
          edit: true,
          isDeleted: false,
          reprompt: CipherRepromptType.None,
          login: { username: `user-${id}`, hasFido2Credentials: false },
          ...over,
        });
      let pageOffers: boolean;
      let listPort: jest.Mock;
      const listSender = () => ({ sender: { tab } }) as unknown as chrome.runtime.Port;
      const ask = () =>
        overlayBackground.confirmNewPasskeyInPage(tab, params, new AbortController());
      const shownToList = () =>
        listPort.mock.calls
          .map(([message]) => message)
          .filter((message) => message?.command === "showInlineMenuPasskeyRegistration")
          .map((message) => message.passkeyRegistration);

      beforeEach(() => {
        pageOffers = true;
        cipherService.getAllDecryptedForUrl.mockResolvedValue([
          login("a"),
          login("with-passkey", { login: { username: "u", hasFido2Credentials: true } }),
          login("protected", { reprompt: CipherRepromptType.Password }),
        ]);
        jest
          .spyOn(BrowserApi, "tabSendMessage")
          .mockImplementation(async (_tab, message: any) =>
            message?.command === "offerPasskeyRegistration" ? pageOffers : undefined,
          );
        listPort = jest.fn();
        overlayBackground["inlineMenuListPort"] = mock<chrome.runtime.Port>({
          postMessage: listPort,
        });
      });

      it("names a blank passkey save destination from the existing credential", async () => {
        const cipher = new CipherView();
        cipher.id = "key";
        cipher.type = CipherType.Login;
        cipher.edit = true;
        cipher.name = "";
        cipher.login.fido2Credentials = [
          Object.assign(new Fido2CredentialView(), { rpId: "existing.example", userName: "casey" }),
        ];
        jest.spyOn(fillCipherPolicy, "ciphersForUrl").mockResolvedValueOnce([cipher]);
        const answer = ask();
        await flushPromises();
        expect(shownToList()[0].logins).toMatchObject([
          { name: "existing.example", username: "casey" },
        ]);
        overlayBackground["cancelInlineMenuPasskeyRegistration"](listSender());
        await answer;
      });

      it("asks in the list, offering a new login and the site's logins that can take a passkey", async () => {
        void ask();
        await flushPromises();

        expect(shownToList()).toEqual([
          {
            credentialName: "Example",
            userName: "me",
            logins: [
              {
                inlineMenuCipherId: "passkey-login-0",
                name: "Login a",
                username: "user-a",
                hasPasskey: false,
                masterPasswordRequired: false,
              },
              {
                inlineMenuCipherId: "passkey-login-1",
                name: "Login with-passkey",
                username: "u",
                hasPasskey: true,
                masterPasswordRequired: false,
              },
            ],
          },
        ]);
      });

      describe("a login that requires the master password", () => {
        beforeEach(() => {
          overlayBackground.masterPassword = {
            unlock: jest.fn(),
            verify: jest.fn(async (password: string) => password === "right"),
          };
        });

        it("is offered where the list can ask for the password", async () => {
          void ask();
          await flushPromises();

          expect(shownToList()[0].logins[2]).toMatchObject({
            name: "Login protected",
            masterPasswordRequired: true,
          });
        });

        it("takes the passkey once the right master password is given, as a verified user", async () => {
          const answer = overlayBackground.confirmNewPasskeyInPage(
            tab,
            { ...params, userVerification: false },
            new AbortController(),
          );
          await flushPromises();

          await overlayBackground["saveInlineMenuPasskey"](
            {
              command: "fillCipher",
              inlineMenuCipherId: "passkey-login-2",
              masterPassword: "right",
            },
            listSender(),
          );

          expect(await answer).toMatchObject({
            cipherId: "protected",
            userVerified: true,
            expected: { reprompt: CipherRepromptType.Password },
          });
        });

        it.each([["wrong"], [undefined]])(
          "saves nothing for master password %s, and tells the list",
          async (masterPassword) => {
            const answer = ask();
            await flushPromises();
            listPort.mockClear();

            await overlayBackground["saveInlineMenuPasskey"](
              { command: "fillCipher", inlineMenuCipherId: "passkey-login-2", masterPassword },
              listSender(),
            );

            expect(listPort).toHaveBeenCalledWith({ command: "inlineMenuMasterPasswordRejected" });
            expect(overlayBackground["pendingPasskeyRegistration"]).not.toBeNull();

            overlayBackground["cancelInlineMenuPasskeyRegistration"](listSender());
            await answer;
          },
        );
      });

      it("accepts a double click once and leaves the draft unsaved until it has a passkey", async () => {
        const answer = ask();
        await flushPromises();
        await Promise.all(
          [1, 2].map(() =>
            overlayBackground["saveInlineMenuPasskey"]({ command: "fillCipher" }, listSender()),
          ),
        );
        expect(cipherService.createWithServer).not.toHaveBeenCalled();
        expect(await answer).toMatchObject({ newLogin: { name: "Example" }, userId: mockUserId });
      });

      it("creates a new login for the passkey when the user chooses that", async () => {
        const answer = ask();
        await flushPromises();

        await overlayBackground["saveInlineMenuPasskey"]({ command: "fillCipher" }, listSender());

        const result = await answer;
        expect(result).toMatchObject({ userId: mockUserId, userVerified: true });
        if (!result || result === "declined") {
          throw new Error("Expected a new login");
        }
        const created = result.newLogin;
        expect(created).toMatchObject({ name: "Example", type: CipherType.Login });
        expect(created.login).toMatchObject({ username: "me" });
        expect(created.login.uris[0].uri).toBe("https://example.com/account");
      });

      it("keeps the registration approval tied to the item as displayed", async () => {
        const offered = login("a");
        cipherService.getAllDecryptedForUrl.mockResolvedValue([offered]);
        const answer = ask();
        await flushPromises();
        offered.revisionDate = new Date(5678);
        offered.login.fido2Credentials = [
          Object.assign(new Fido2CredentialView(), { credentialId: "new" }),
        ];

        await overlayBackground["saveInlineMenuPasskey"](
          { command: "fillCipher", inlineMenuCipherId: "passkey-login-0" },
          listSender(),
        );

        expect(await answer).toMatchObject({
          expected: { revision: 1234, credentialId: undefined },
        });
      });

      it("adds the passkey to the login the user chooses", async () => {
        const answer = ask();
        await flushPromises();

        await overlayBackground["saveInlineMenuPasskey"](
          { command: "fillCipher", inlineMenuCipherId: "passkey-login-0" },
          listSender(),
        );

        expect(await answer).toMatchObject({
          cipherId: "a",
          userVerified: true,
          expected: { userId: mockUserId, revision: 1234, reprompt: CipherRepromptType.None },
        });
        expect(cipherService.createWithServer).not.toHaveBeenCalled();
      });

      it("ends the request when the user cancels", async () => {
        const answer = ask();
        await flushPromises();

        overlayBackground["cancelInlineMenuPasskeyRegistration"](listSender());

        expect(await answer).toBe("declined");
      });

      it("ignores an answer from another tab", async () => {
        const answer = ask();
        await flushPromises();
        const otherTab = {
          sender: { tab: createChromeTabMock({ id: 8 }) },
        } as unknown as chrome.runtime.Port;

        await overlayBackground["saveInlineMenuPasskey"]({ command: "fillCipher" }, otherTab);
        expect(cipherService.createWithServer).not.toHaveBeenCalled();

        overlayBackground["cancelInlineMenuPasskeyRegistration"](listSender());
        expect(await answer).toBe("declined");
      });

      it("leaves it to the window when the page has no clicked button to show the question under", async () => {
        pageOffers = false;

        expect(await ask()).toBeUndefined();
        expect(overlayBackground["pendingPasskeyRegistration"]).toBeNull();
      });

      it("leaves it to the window when suggestions are turned off", async () => {
        inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.Off);

        expect(await ask()).toBeUndefined();
      });
    });

    describe("showPasskeyNoticeInPage", () => {
      const tabId = 7;
      const tab = createChromeTabMock({ id: tabId, url: "https://example.com/account" });
      let pageOffers: boolean;
      let asked: string[];
      let listPort: jest.Mock;
      const listSender = () => ({ sender: { tab } }) as unknown as chrome.runtime.Port;
      const notices = () =>
        listPort.mock.calls
          .map(([message]) => message)
          .filter((message) => message?.command === "showInlineMenuPasskeyNotice")
          .map((message) => message.passkeyNotice);

      beforeEach(() => {
        pageOffers = true;
        asked = [];
        jest.spyOn(overlayBackground["fillCipherPolicy"], "ciphersForIds").mockResolvedValue([
          mock<CipherView>({
            id: "cipher-1",
            name: "Example",
            type: CipherType.Login,
            login: { username: "me" },
          }),
        ]);
        jest.spyOn(BrowserApi, "tabSendMessage").mockImplementation(async (_tab, message: any) => {
          asked.push(message?.command);
          return pageOffers;
        });
        listPort = jest.fn();
        overlayBackground["inlineMenuListPort"] = mock<chrome.runtime.Port>({
          postMessage: listPort,
        });
      });

      it("says the passkey already exists, names the item, and offers the device", async () => {
        const answer = overlayBackground.showPasskeyNoticeInPage(
          tab,
          { kind: "exists", cipherIds: ["cipher-1"] },
          true,
          new AbortController(),
        );
        await flushPromises();

        expect(asked).toEqual(["offerPasskeyRegistration"]);
        expect(notices()).toEqual([
          { messageKey: "passkeyAlreadyExists", detail: "Example · me", canUseDevice: true },
        ]);

        overlayBackground["answerInlineMenuPasskeyNotice"](
          { command: "fillCipher", useDevice: true },
          listSender(),
        );
        expect(await answer).toBe("useDevice");
      });

      it("still shows the notice when the item's name cannot be read", async () => {
        jest
          .spyOn(overlayBackground["fillCipherPolicy"], "ciphersForIds")
          .mockRejectedValue(new Error("no vault"));

        void overlayBackground.showPasskeyNoticeInPage(
          tab,
          { kind: "exists", cipherIds: ["cipher-1"] },
          false,
          new AbortController(),
        );
        await flushPromises();

        expect(notices()).toEqual([
          { messageKey: "passkeyAlreadyExists", detail: undefined, canUseDevice: false },
        ]);
      });

      it("takes Close, and a device answer where the device was not offered, as closed", async () => {
        const answer = overlayBackground.showPasskeyNoticeInPage(
          tab,
          { kind: "notFound" },
          false,
          new AbortController(),
        );
        await flushPromises();

        expect(asked).toEqual(["offerPasskeySignIn"]);
        expect(notices()).toEqual([
          {
            messageKey: "noPasskeysFoundForThisApplication",
            detail: undefined,
            canUseDevice: false,
          },
        ]);

        overlayBackground["answerInlineMenuPasskeyNotice"](
          { command: "fillCipher", useDevice: true },
          listSender(),
        );
        expect(await answer).toBe("closed");
      });

      it("leaves it to the window when the page has nowhere to show the notice", async () => {
        pageOffers = false;

        expect(
          await overlayBackground.showPasskeyNoticeInPage(
            tab,
            { kind: "notFound" },
            false,
            new AbortController(),
          ),
        ).toBeUndefined();
        expect(overlayBackground["pendingPasskeyNotice"]).toBeNull();
      });
    });

    describe("passkeys in the list", () => {
      const passkeyCipher = (rpId: string) =>
        mock<CipherView>({
          type: CipherType.Login,
          login: { fido2Credentials: [mock<Fido2CredentialView>({ credentialId: "c1", rpId })] },
        });
      const shows = (cipher: CipherView) => overlayBackground["showCipherAsPasskey"](cipher, null);

      beforeEach(() => {
        jest
          .spyOn(BrowserApi, "getTab")
          .mockResolvedValue(createChromeTabMock({ id: 7, url: "https://login.example.com/" }));
      });

      it.each([
        ["", "https://accounts.example.com/sign-in", "accounts.example.com"],
        ["  ", undefined, "example.com"],
        ["My login", "https://example.com", "My login"],
      ])("names the passkey row for %p and %p", async (name, uri, expected) => {
        const cipher = new CipherView();
        cipher.type = CipherType.Login;
        cipher.name = name;
        cipher.login = new LoginView();
        if (uri) {
          cipher.login.uris = [Object.assign(new LoginUriView(), { uri })];
        }
        cipher.login.fido2Credentials = [
          Object.assign(new Fido2CredentialView(), { rpId: "example.com" }),
        ];
        const row = await overlayBackground["buildCipherData"]({
          inlineMenuCipherId: "row",
          cipher,
          iconsServerUrl: null,
          hasPasskey: true,
        });
        expect(row.name).toBe(expected);
        expect(row.login.passkey).toEqual({ rpName: "example.com", userName: "" });
      });

      it("offers the site's passkey before the page asks, when the page has a passkey sign-in", async () => {
        overlayBackground["focusedFieldData"] = { tabId: 7, canStartPasskeySignIn: true } as any;

        expect(await shows(passkeyCipher("example.com"))).toBe(true);
        expect(await shows(passkeyCipher("login.example.com"))).toBe(true);
      });

      it("does not offer a passkey of another site", async () => {
        overlayBackground["focusedFieldData"] = { tabId: 7, canStartPasskeySignIn: true } as any;

        expect(await shows(passkeyCipher("example.org"))).toBe(false);
        expect(await shows(passkeyCipher("other.example.com"))).toBe(false);
      });

      it("does not offer it when the page has no passkey sign-in and has not asked", async () => {
        overlayBackground["focusedFieldData"] = { tabId: 7 } as any;

        expect(await shows(passkeyCipher("example.com"))).toBe(false);
      });

      it("offers the passkeys of a request the page made, whatever the field says", async () => {
        overlayBackground["focusedFieldData"] = { tabId: 7 } as any;
        overlayBackground["passkeyRequestTabs"].set(7, new Map());
        void fido2ActiveRequestManager.newActiveRequest(
          7,
          [mock<Fido2CredentialView>({ credentialId: "c1" })],
          new AbortController(),
        );

        expect(await shows(passkeyCipher("example.com"))).toBe(true);
        overlayBackground["passkeyRequestTabs"].delete(7);
      });

      it("offers only the request's passkeys while the page waits", async () => {
        overlayBackground["focusedFieldData"] = { tabId: 7, canStartPasskeySignIn: true } as any;
        overlayBackground["passkeyRequestTabs"].set(7, new Map());

        expect(await shows(passkeyCipher("example.com"))).toBe(false);
        overlayBackground["passkeyRequestTabs"].delete(7);
      });
    });

    describe("getAutofillInlineMenuVisibility message handler", () => {
      it("returns the current inline menu visibility setting", async () => {
        sendMockExtensionMessage(
          { command: "getAutofillInlineMenuVisibility" },
          mock<chrome.runtime.MessageSender>(),
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(AutofillOverlayVisibility.OnFieldFocus);
      });
    });

    describe("openAutofillInlineMenu message handler", () => {
      let sender: chrome.runtime.MessageSender;
      const topFrameSendOptions = { frameId: 0 };

      beforeEach(() => {
        sender = mock<chrome.runtime.MessageSender>({
          tab: createChromeTabMock({ id: 1, url: "https://jest-testing-website.com" }),
        });
        getTabFromCurrentWindowIdSpy.mockResolvedValue(sender.tab);
        tabsSendMessageSpy.mockImplementation();
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData: createFocusedFieldDataMock() },
          sender,
        );
      });

      it("updates the inline menu position of both button and list elements if the inline menu is being forced open", async () => {
        sendMockExtensionMessage(
          { command: "openAutofillInlineMenu", isOpeningFullInlineMenu: true },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "appendAutofillInlineMenuToDom",
            overlayElement: AutofillOverlayElement.Button,
          },
          topFrameSendOptions,
        );
        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "appendAutofillInlineMenuToDom",
            overlayElement: AutofillOverlayElement.List,
          },
          topFrameSendOptions,
        );
      });

      describe("when the focused field does not have a value", () => {
        beforeEach(() => {
          jest
            .spyOn(overlayBackground as any, "checkFocusedFieldHasValue")
            .mockResolvedValue(false);
        });

        it("updates the position of the both button and list elements if the user has the inline menu set to show on field focus", async () => {
          inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.OnFieldFocus);

          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.Button,
            },
            topFrameSendOptions,
          );
          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.List,
            },
            topFrameSendOptions,
          );
        });

        it("closes the list if the user has the inline menu set to show on button click and the list is open", async () => {
          overlayBackground["inlineMenuListPort"] = listPortSpy;
          inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.OnButtonClick);

          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            { command: "closeAutofillInlineMenu", overlayElement: AutofillOverlayElement.List },
            topFrameSendOptions,
          );
        });

        it("updates the position of the button if the user has the inline menu set to show on button click", async () => {
          inlineMenuVisibilityMock$.next(AutofillOverlayVisibility.OnButtonClick);

          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.Button,
            },
            topFrameSendOptions,
          );
          expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.List,
            },
            topFrameSendOptions,
          );
        });
      });

      describe("when the focused field has a value", () => {
        beforeEach(() => {
          overlayBackground["inlineMenuCiphers"] = new Map([
            ["inline-menu-cipher-1", mock<CipherView>({ id: "inline-menu-cipher-1" })],
          ]);
          jest.spyOn(overlayBackground as any, "checkFocusedFieldHasValue").mockResolvedValue(true);
        });

        it("updates the position of both button and list elements if the inline menu is showing the save login view", async () => {
          overlayBackground["inlineMenuCiphers"] = new Map([]);
          const formData = {
            uri: "https://example.com",
            username: "username",
            password: "password",
            newPassword: "newPassword",
          };
          tabsSendMessageSpy.mockImplementation((_tab, message) => {
            if (message.command === "getInlineMenuFormFieldData") {
              return Promise.resolve(formData);
            }

            return Promise.resolve();
          });

          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.Button,
            },
            topFrameSendOptions,
          );
          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.List,
            },
            topFrameSendOptions,
          );
        });

        it("closes the inline menu list if it is visible", async () => {
          overlayBackground["isInlineMenuListVisible"] = true;

          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            { command: "closeAutofillInlineMenu", overlayElement: AutofillOverlayElement.List },
            topFrameSendOptions,
          );
        });

        it("updates the position of the inline menu button", async () => {
          sendMockExtensionMessage({ command: "openAutofillInlineMenu" }, sender);
          await flushPromises();

          expect(tabsSendMessageSpy).toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.Button,
            },
            topFrameSendOptions,
          );
          expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
            sender.tab,
            {
              command: "appendAutofillInlineMenuToDom",
              overlayElement: AutofillOverlayElement.List,
            },
            topFrameSendOptions,
          );
        });
      });
    });

    describe("closeAutofillInlineMenu", () => {
      let sender: chrome.runtime.MessageSender;

      beforeEach(() => {
        sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFilling",
          isFieldCurrentlyFilling: false,
        });
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFocused",
          isFieldCurrentlyFocused: false,
        });
      });

      it("sends a message to close the inline menu without checking field focus state if forcing the closure", async () => {
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFocused",
          isFieldCurrentlyFocused: true,
        });
        await flushPromises();

        sendMockExtensionMessage(
          {
            command: "closeAutofillInlineMenu",
            forceCloseInlineMenu: true,
            overlayElement: AutofillOverlayElement.Button,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "closeAutofillInlineMenu",
            overlayElement: AutofillOverlayElement.Button,
          },
          { frameId: 0 },
        );
      });

      it("skips sending a message to close the inline menu if a form field is currently focused", async () => {
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFocused",
          isFieldCurrentlyFocused: true,
        });
        await flushPromises();

        sendMockExtensionMessage(
          {
            command: "closeAutofillInlineMenu",
            forceCloseInlineMenu: false,
            overlayElement: AutofillOverlayElement.Button,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).not.toHaveBeenCalled();
      });

      it("sends a message to close the inline menu list only if the field is currently filling", async () => {
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFilling",
          isFieldCurrentlyFilling: true,
        });
        await flushPromises();

        sendMockExtensionMessage({ command: "closeAutofillInlineMenu" }, sender);
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "closeAutofillInlineMenu",
            overlayElement: AutofillOverlayElement.List,
          },
          { frameId: 0 },
        );
        expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
          sender.tab,
          {
            command: "closeAutofillInlineMenu",
            overlayElement: AutofillOverlayElement.Button,
          },
          { frameId: 0 },
        );
      });

      it("sends a message to close the inline menu if the form field is not focused and not filling", async () => {
        overlayBackground["isInlineMenuButtonVisible"] = true;
        overlayBackground["isInlineMenuListVisible"] = true;

        sendMockExtensionMessage({ command: "closeAutofillInlineMenu" }, sender);
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "closeAutofillInlineMenu",
            overlayElement: undefined,
          },
          { frameId: 0 },
        );
        expect(overlayBackground["isInlineMenuButtonVisible"]).toBe(false);
        expect(overlayBackground["isInlineMenuListVisible"]).toBe(false);
      });

      it("sets a property indicating that the inline menu button is not visible", async () => {
        overlayBackground["isInlineMenuButtonVisible"] = true;

        sendMockExtensionMessage(
          { command: "closeAutofillInlineMenu", overlayElement: AutofillOverlayElement.Button },
          sender,
        );
        await flushPromises();

        expect(overlayBackground["isInlineMenuButtonVisible"]).toBe(false);
      });

      it("sets a property indicating that the inline menu list is not visible", async () => {
        overlayBackground["isInlineMenuListVisible"] = true;

        sendMockExtensionMessage(
          { command: "closeAutofillInlineMenu", overlayElement: AutofillOverlayElement.List },
          sender,
        );
        await flushPromises();

        expect(overlayBackground["isInlineMenuListVisible"]).toBe(false);
      });
    });

    describe("checkAutofillInlineMenuFocused message handler", () => {
      beforeEach(async () => {
        await initOverlayElementPorts();
      });

      it("skips checking if the inline menu is focused if the sender does not contain the focused field", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
        const focusedFieldData = createFocusedFieldDataMock();
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData });

        sendMockExtensionMessage({ command: "checkAutofillInlineMenuFocused" }, sender);

        expect(listPortSpy.postMessage).not.toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuListFocused",
        });
        expect(buttonPortSpy.postMessage).not.toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuButtonFocused",
        });
      });

      it("will check if the inline menu list is focused if the list port is open", () => {
        sendMockExtensionMessage({ command: "checkAutofillInlineMenuFocused" });

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuListFocused",
        });
        expect(buttonPortSpy.postMessage).not.toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuButtonFocused",
        });
      });

      it("will check if the overlay button is focused if the list port is not open", () => {
        overlayBackground["inlineMenuListPort"] = undefined;

        sendMockExtensionMessage({ command: "checkAutofillInlineMenuFocused" });

        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuButtonFocused",
        });
        expect(listPortSpy.postMessage).not.toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuListFocused",
        });
      });
    });

    describe("focusAutofillInlineMenuList message handler", () => {
      it("will send a `focusInlineMenuList` message to the overlay list port", async () => {
        await initOverlayElementPorts({ initList: true, initButton: false });

        sendMockExtensionMessage({ command: "focusAutofillInlineMenuList" });

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "focusAutofillInlineMenuList",
        });
      });
    });

    describe("getAutofillInlineMenuPosition", () => {
      it("returns the current inline menu positio", async () => {
        const inlineMenuPosition: InlineMenuPosition = mock<InlineMenuPosition>();
        overlayBackground["inlineMenuPosition"] = inlineMenuPosition;

        sendMockExtensionMessage(
          { command: "getAutofillInlineMenuPosition" },
          mock<chrome.runtime.MessageSender>(),
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(inlineMenuPosition);
      });
    });

    describe("updateAutofillInlineMenuElementIsVisibleStatus message handler", () => {
      let sender: chrome.runtime.MessageSender;
      let focusedFieldData: FocusedFieldData;

      beforeEach(() => {
        sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
        focusedFieldData = createFocusedFieldDataMock();
        overlayBackground["isInlineMenuButtonVisible"] = true;
        overlayBackground["isInlineMenuListVisible"] = false;
      });

      it("skips updating the inline menu visibility status if the sender tab does not contain the focused field", async () => {
        const otherSender = mock<chrome.runtime.MessageSender>({ tab: { id: 2 } });
        sendMockExtensionMessage(
          { command: "updateFocusedFieldData", focusedFieldData },
          otherSender,
        );

        sendMockExtensionMessage(
          {
            command: "updateAutofillInlineMenuElementIsVisibleStatus",
            overlayElement: AutofillOverlayElement.Button,
            isVisible: false,
          },
          sender,
        );

        expect(overlayBackground["isInlineMenuButtonVisible"]).toBe(true);
        expect(overlayBackground["isInlineMenuListVisible"]).toBe(false);
      });

      it("updates the visibility status of the inline menu button", async () => {
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);

        sendMockExtensionMessage(
          {
            command: "updateAutofillInlineMenuElementIsVisibleStatus",
            overlayElement: AutofillOverlayElement.Button,
            isVisible: false,
          },
          sender,
        );

        expect(overlayBackground["isInlineMenuButtonVisible"]).toBe(false);
        expect(overlayBackground["isInlineMenuListVisible"]).toBe(false);
      });

      it("updates the visibility status of the inline menu list", async () => {
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);

        sendMockExtensionMessage(
          {
            command: "updateAutofillInlineMenuElementIsVisibleStatus",
            overlayElement: AutofillOverlayElement.List,
            isVisible: true,
          },
          sender,
        );

        expect(overlayBackground["isInlineMenuButtonVisible"]).toBe(true);
        expect(overlayBackground["isInlineMenuListVisible"]).toBe(true);
      });
    });

    describe("checkIsAutofillInlineMenuButtonVisible message handler", () => {
      it("returns true when the inline menu button is visible", async () => {
        overlayBackground["isInlineMenuButtonVisible"] = true;
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });

        sendMockExtensionMessage(
          { command: "checkIsAutofillInlineMenuButtonVisible" },
          sender,
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(true);
      });
    });

    describe("checkIsAutofillInlineMenuListVisible message handler", () => {
      it("returns true when the inline menu list is visible", async () => {
        overlayBackground["isInlineMenuListVisible"] = true;
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });

        sendMockExtensionMessage(
          { command: "checkIsAutofillInlineMenuListVisible" },
          sender,
          sendResponse,
        );
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(true);
      });
    });

    describe("getCurrentTabFrameId message handler", () => {
      it("returns the sender's frame id", async () => {
        const sender = mock<chrome.runtime.MessageSender>({ frameId: 1 });

        sendMockExtensionMessage({ command: "getCurrentTabFrameId" }, sender, sendResponse);
        await flushPromises();

        expect(sendResponse).toHaveBeenCalledWith(1);
      });
    });

    describe("destroyAutofillInlineMenuListeners", () => {
      it("sends a message to the passed frameId that triggers a destruction of the inline menu listeners on that frame", () => {
        const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 }, frameId: 0 });

        sendMockExtensionMessage(
          { command: "destroyAutofillInlineMenuListeners", subFrameData: { frameId: 10 } },
          sender,
        );

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          { command: "destroyAutofillInlineMenuListeners" },
          { frameId: 10 },
        );
      });
    });

    describe("unlockCompleted", () => {
      beforeEach(async () => {
        jest.spyOn(overlayBackground, "updateOverlayCiphers");
        await initOverlayElementPorts();
      });

      it("updates the inline menu button auth status", async () => {
        intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, { data: undefined as any });
        await flushPromises();

        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateInlineMenuButtonAuthStatus",
          authStatus: AuthenticationStatus.Unlocked,
        });
      });

      it("updates the overlay ciphers", async () => {
        const updateInlineMenuCiphersSpy = jest.spyOn(overlayBackground, "updateOverlayCiphers");
        intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, { data: undefined as any });
        await flushPromises();

        expect(updateInlineMenuCiphersSpy).toHaveBeenCalled();
      });

      it("focuses the most recently focused field if the retained command is a retry", async () => {
        activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(createChromeTabMock({ id: 1 }));
        intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, {
          data: {
            commandToRetry: {
              message: { command: "openAutofillInlineMenu" },
              [RETRY_SENDER]: { tab: createChromeTabMock({ id: 1 }) },
            },
          } as LockedVaultPendingNotificationsData,
        });
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(expect.any(Object), {
          command: "focusMostRecentlyFocusedField",
        });
      });

      it("security: opens no inline menu when the sender did not survive leaving this context", async () => {
        // The inline menu resolves its tab from the active window, so without a retained sender
        // to focus first it would refocus a field on whichever tab happens to be active.
        activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(createChromeTabMock({ id: 1 }));
        const data = crossContextBoundary({
          commandToRetry: {
            message: { command: "openAutofillInlineMenu" },
            [RETRY_SENDER]: { tab: createChromeTabMock({ id: 1 }) },
          },
          target: "overlay.background",
        });

        intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, { data });
        await flushPromises();

        expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(expect.any(Object), {
          command: "focusMostRecentlyFocusedField",
        });
      });

      it("still refreshes when the sender did not survive leaving this context", async () => {
        // The only consumer that acts on a retry it cannot target: the auth status and cipher
        // list are stale either way.
        activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(createChromeTabMock({ id: 1 }));
        const updateInlineMenuCiphersSpy = jest.spyOn(overlayBackground, "updateOverlayCiphers");
        const data = crossContextBoundary({
          commandToRetry: {
            message: { command: "openAutofillInlineMenu" },
            [RETRY_SENDER]: { tab: createChromeTabMock({ id: 1 }) },
          },
          target: "overlay.background",
        });

        intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, { data });
        await flushPromises();

        expect(updateInlineMenuCiphersSpy).toHaveBeenCalledWith(true, false);
      });

      it("security: ignores a retry that arrived from another context", async () => {
        const updateInlineMenuCiphersSpy = jest.spyOn(overlayBackground, "updateOverlayCiphers");

        externalMessages.next({
          command: RETRY_WHEN_UNLOCK_COMPLETED.command,
          data: {
            commandToRetry: { message: { command: "openAutofillInlineMenu" } },
          },
        } as unknown as Message<Record<string, unknown>>);
        await flushPromises();

        expect(updateInlineMenuCiphersSpy).not.toHaveBeenCalled();
      });
    });

    describe("cipher change messages", () => {
      const extensionMessages = [
        "doFullSync",
        "addedCipher",
        "addEditCipherSubmitted",
        "editedCipher",
        "deletedCipher",
        "bgSaveCipher",
        "updateOverlayCiphers",
      ];

      beforeEach(() => {
        jest.spyOn(overlayBackground, "updateOverlayCiphers").mockImplementation();
      });

      // `TabsBackground` refreshes the inline menu ciphers on `FillCipherPolicy.changed$`.
      it.each(extensionMessages)("does not update the overlay ciphers for %s", (message) => {
        sendMockExtensionMessage({ command: message });
        expect(overlayBackground.updateOverlayCiphers).not.toHaveBeenCalled();
      });
    });

    describe("fido2AbortRequest", () => {
      const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
      it("leaves cancellation to the controller for the aborted request", () => {
        const removeActiveRequestSpy = jest.spyOn(fido2ActiveRequestManager, "removeActiveRequest");

        sendMockExtensionMessage({ command: "fido2AbortRequest" }, sender);

        expect(removeActiveRequestSpy).not.toHaveBeenCalled();
      });

      it("updates the overlay ciphers after removing the active request", () => {
        const updateOverlayCiphersSpy = jest.spyOn(overlayBackground, "updateOverlayCiphers");

        sendMockExtensionMessage({ command: "fido2AbortRequest" }, sender);

        expect(updateOverlayCiphersSpy).toHaveBeenCalledWith(false);
      });
    });

    describe("routeTargetedFieldsToFrame", () => {
      const tab = mock<chrome.tabs.Tab>({ id: 10 });
      const sender = mock<chrome.runtime.MessageSender>({ tab });
      const iframeTargetedFields = [{ selector: "#username", fieldType: "username" }];

      beforeEach(() => {
        jest.spyOn(BrowserApi, "getAllFrameDetails").mockResolvedValue([
          mock<chrome.webNavigation.GetAllFrameResultDetails>({
            frameId: 5,
            url: "https://example.com/iframe",
          }),
          mock<chrome.webNavigation.GetAllFrameResultDetails>({
            frameId: 6,
            url: "https://example.com/other",
          }),
        ]);
      });

      it("sends applyTargetedFields to the matching frame", async () => {
        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/iframe",
            iframeTargetedFields,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          tab,
          { command: "applyTargetedFields", iframeTargetedFields },
          { frameId: 5 },
        );
      });

      it("does nothing when no frame matches iframeSrc", async () => {
        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/nonexistent",
            iframeTargetedFields,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
          tab,
          expect.objectContaining({ command: "applyTargetedFields" }),
          expect.anything(),
        );
      });

      it("does nothing when iframeSrc is missing", async () => {
        sendMockExtensionMessage(
          { command: "routeTargetedFieldsToFrame", iframeTargetedFields },
          sender,
        );
        await flushPromises();

        expect(BrowserApi.getAllFrameDetails).not.toHaveBeenCalled();
      });

      it("does nothing when iframeTargetedFields is empty", async () => {
        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/iframe",
            iframeTargetedFields: [],
          },
          sender,
        );
        await flushPromises();

        expect(BrowserApi.getAllFrameDetails).not.toHaveBeenCalled();
      });

      it("matches a frame whose URL drops a trailing slash present in iframeSrc", async () => {
        jest.spyOn(BrowserApi, "getAllFrameDetails").mockResolvedValue([
          mock<chrome.webNavigation.GetAllFrameResultDetails>({
            frameId: 7,
            url: "https://example.com/iframe",
          }),
        ]);

        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/iframe/",
            iframeTargetedFields,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          tab,
          { command: "applyTargetedFields", iframeTargetedFields },
          { frameId: 7 },
        );
      });

      it("does not send when multiple frames match the same iframeSrc (ambiguous)", async () => {
        jest.spyOn(BrowserApi, "getAllFrameDetails").mockResolvedValue([
          mock<chrome.webNavigation.GetAllFrameResultDetails>({
            frameId: 5,
            url: "https://example.com/iframe",
          }),
          mock<chrome.webNavigation.GetAllFrameResultDetails>({
            frameId: 8,
            url: "https://example.com/iframe",
          }),
        ]);

        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/iframe",
            iframeTargetedFields,
          },
          sender,
        );
        await flushPromises();

        expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(
          tab,
          expect.objectContaining({ command: "applyTargetedFields" }),
          expect.anything(),
        );
      });

      it("does not throw when tabSendMessage rejects (e.g. sandboxed iframe)", async () => {
        tabsSendMessageSpy.mockRejectedValueOnce(new Error("Could not establish connection"));

        sendMockExtensionMessage(
          {
            command: "routeTargetedFieldsToFrame",
            iframeSrc: "https://example.com/iframe",
            iframeTargetedFields,
          },
          sender,
        );

        await expect(flushPromises()).resolves.not.toThrow();
      });
    });
  });

  describe("handle extension onMessage", () => {
    it("will return early if the message command is not present within the extensionMessageHandlers", () => {
      const message = {
        command: "not-a-command",
      };
      const sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
      const sendResponse = jest.fn();

      const returnValue = overlayBackground["handleExtensionMessage"](
        message,
        sender,
        sendResponse,
      );

      expect(returnValue).toBeUndefined();
      expect(sendResponse).not.toHaveBeenCalled();
    });
  });

  describe("inline menu button message handlers", () => {
    let sender: chrome.runtime.MessageSender;
    const portKey = "inlineMenuButtonPort";

    beforeEach(async () => {
      sender = mock<chrome.runtime.MessageSender>({ tab: createChromeTabMock({ id: 1 }) });
      portKeyForTabSpy[sender.tab.id] = portKey;
      activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
      await initOverlayElementPorts();
      buttonMessageConnectorSpy.sender = sender;
      openUnlockPopoutSpy.mockImplementation();
    });

    describe("autofillInlineMenuButtonClicked message handler", () => {
      it("opens the unlock vault popout if the user auth status is not unlocked", async () => {
        activeAccountStatusMock$.next(AuthenticationStatus.Locked);

        sendPortMessage(buttonMessageConnectorSpy, {
          command: "autofillInlineMenuButtonClicked",
          portKey,
        });
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          { command: "closeAutofillInlineMenu", overlayElement: undefined },
          { frameId: 0 },
        );
        // The retry is queued by the callback `openUnlockPopout` runs once the popout exists,
        // so invoking it here is what proves the payload reaches the intraprocess channel.
        expect(openUnlockPopoutSpy).toHaveBeenCalledWith(sender.tab, expect.any(Function));
        const queued: unknown[] = [];
        intraprocessMessageSender.messages$().subscribe((published) => queued.push(published));
        openUnlockPopoutSpy.mock.calls[0][1]();

        expect(queued).toEqual([
          {
            command: ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS.command,
            data: {
              commandToRetry: {
                message: { command: "openAutofillInlineMenu" },
                [RETRY_SENDER]: sender,
              },
              target: "overlay.background",
            },
          },
        ]);
      });

      it("opens the inline menu if the user auth status is unlocked", async () => {
        getTabFromCurrentWindowIdSpy.mockResolvedValueOnce(sender.tab);
        sendMockExtensionMessage(
          {
            command: "updateFocusedFieldData",
            focusedFieldData: mock<FocusedFieldData>(),
          },
          mock<chrome.runtime.MessageSender>({ tab: buttonMessageConnectorSpy.sender.tab }),
        );
        jest
          .spyOn(overlayBackground as any, "getInlineMenuButtonPosition")
          .mockReturnValueOnce({ x: 0, y: 0 });
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "autofillInlineMenuButtonClicked",
          portKey,
        });
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(
          sender.tab,
          {
            command: "appendAutofillInlineMenuToDom",
            overlayElement: AutofillOverlayElement.List,
          },
          { frameId: 0 },
        );
      });
    });
    describe("handles menu position when input is focused", () => {
      it("sets button and menu width and position when non-multi-input totp field is focused", async () => {
        const subframe = {
          top: 0,
          left: 0,
          url: "",
          frameId: 0,
        };

        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: {
            width: 49.328125,
            height: 64,
            top: 302.171875,
            left: 1270.8125,
          },
        });

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](subframe);
        const menuPosition = overlayBackground["getInlineMenuListPosition"](subframe);

        expect(menuPosition).toEqual({
          width: "49px",
          top: "370px",
          left: "1271px",
        });
        expect(buttonPosition).toEqual({
          width: "16px",
          height: "16px",
          top: "326px",
          left: "1294px",
        });
      });
      it("centres the button vertically on a tall single-line input", () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: { width: 300, height: 56, top: 100, left: 200 },
        });

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](null);

        // 16px icon (same parity as the field) centred on the 56px field: top + (56 - 16) / 2,
        // 10px from the right edge.
        expect(buttonPosition).toEqual({
          width: "16px",
          height: "16px",
          top: "120px",
          left: "474px",
        });
      });
      it("picks an odd icon size for an odd-height field so it centres exactly", () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: { width: 300, height: 41, top: 100, left: 200 },
        });

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](null);

        // (41 - 17) / 2 = 12px above and below the icon.
        expect(buttonPosition).toEqual({
          width: "17px",
          height: "17px",
          top: "112px",
          left: "473px",
        });
      });
      it("rounds a fractional field box before centring the icon", () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: { width: 300, height: 40.4, top: 99.5, left: 200 },
        });

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](null);

        // The field box snaps to 100-140, so a 16px icon sits 12px below its top.
        expect(buttonPosition).toEqual({
          width: "16px",
          height: "16px",
          top: "112px",
          left: "474px",
        });
      });
      it("keeps the button on the first line of a textarea", () => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: { width: 300, height: 120, top: 100, left: 200 },
          focusedFieldIsTextArea: true,
        });

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](null);

        // Centred within the first 40px line box rather than the whole 120px textarea.
        expect(buttonPosition).toEqual({
          width: "16px",
          height: "16px",
          top: "112px",
          left: "474px",
        });
      });
      it("sets button and menu width and position when multi-input totp field is focused", async () => {
        const subframe = {
          top: 0,
          left: 0,
          url: "",
          frameId: 0,
        };

        const totpFields = [
          createAutofillFieldMock({ autoCompleteType: "one-time-code", opid: "__0" }),
          createAutofillFieldMock({ autoCompleteType: "one-time-code", opid: "__1" }),
          createAutofillFieldMock({ autoCompleteType: "one-time-code", opid: "__2" }),
        ];
        const allFieldData = [
          createAutofillFieldMock({
            autoCompleteType: "one-time-code",
            opid: "__0",
            rect: {
              x: 1041.5,
              y: 302.171875,
              width: 49.328125,
              height: 64,
              top: 302.171875,
              right: 1090.828125,
              bottom: 366.171875,
              left: 1041.5,
            },
          }),
          createAutofillFieldMock({
            autoCompleteType: "one-time-code",
            opid: "__1",
            rect: {
              x: 1098.828125,
              y: 302.171875,
              width: 49.328125,
              height: 64,
              top: 302.171875,
              right: 1148.15625,
              bottom: 366.171875,
              left: 1098.828125,
            },
          }),
          createAutofillFieldMock({
            autoCompleteType: "one-time-code",
            opid: "__2",
            rect: {
              x: 1156.15625,
              y: 302.171875,
              width: 249.328125,
              height: 64,
              top: 302.171875,
              right: 2205.484375,
              bottom: 366.171875,
              left: 2156.15625,
            },
          }),
        ];
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          focusedFieldRects: {
            width: 49.328125,
            height: 64,
            top: 302.171875,
            left: 1270.8125,
          },
        });

        overlayBackground["allFieldData"] = allFieldData;
        jest.spyOn(overlayBackground as any, "isTotpFieldForCurrentField").mockReturnValue(true);
        jest.spyOn(overlayBackground as any, "getTotpFields").mockReturnValue(totpFields);

        const buttonPosition = overlayBackground["getInlineMenuButtonPosition"](subframe);
        const menuPosition = overlayBackground["getInlineMenuListPosition"](subframe);
        expect(menuPosition).toEqual({
          width: "1164px",
          top: "370px",
          left: "1042px",
        });
        expect(buttonPosition).toEqual({
          width: "16px",
          height: "16px",
          top: "289px",
          left: "2210px",
        });
      });
    });

    describe("triggerDelayedAutofillInlineMenuClosure message handler", () => {
      it("skips triggering the delayed closure of the inline menu if a field is currently focused", async () => {
        jest.useFakeTimers();
        sendMockExtensionMessage({
          command: "updateIsFieldCurrentlyFocused",
          isFieldCurrentlyFocused: true,
        });
        await flushPromises();

        sendPortMessage(buttonMessageConnectorSpy, {
          command: "triggerDelayedAutofillInlineMenuClosure",
          portKey,
        });
        await flushPromises();
        jest.advanceTimersByTime(100);

        const message = { command: "triggerDelayedAutofillInlineMenuClosure" };
        expect(buttonPortSpy.postMessage).not.toHaveBeenCalledWith(message);
        expect(listPortSpy.postMessage).not.toHaveBeenCalledWith(message);
      });

      it("sends a message to the button and list ports that triggers a delayed closure of the inline menu", async () => {
        jest.useFakeTimers();
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "triggerDelayedAutofillInlineMenuClosure",
          portKey,
        });
        await flushPromises();
        jest.advanceTimersByTime(100);

        const message = { command: "triggerDelayedAutofillInlineMenuClosure" };
        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith(message);
        expect(listPortSpy.postMessage).toHaveBeenCalledWith(message);
      });

      it("triggers a single delayed closure if called again within a 100ms threshold", async () => {
        jest.useFakeTimers();
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "triggerDelayedAutofillInlineMenuClosure",
          portKey,
        });
        await flushPromises();
        jest.advanceTimersByTime(50);
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "triggerDelayedAutofillInlineMenuClosure",
          portKey,
        });
        await flushPromises();
        jest.advanceTimersByTime(100);

        const message = { command: "triggerDelayedAutofillInlineMenuClosure" };
        expect(buttonPortSpy.postMessage).toHaveBeenCalledTimes(2);
        expect(buttonPortSpy.postMessage).not.toHaveBeenNthCalledWith(1, message);
        expect(buttonPortSpy.postMessage).toHaveBeenNthCalledWith(2, message);
        expect(listPortSpy.postMessage).toHaveBeenCalledTimes(2);
        expect(listPortSpy.postMessage).not.toHaveBeenNthCalledWith(1, message);
        expect(listPortSpy.postMessage).toHaveBeenNthCalledWith(2, message);
      });
    });

    describe("autofillInlineMenuBlurred message handler", () => {
      it("sends a message to the inline menu list to check if the element is focused", async () => {
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "autofillInlineMenuBlurred",
          portKey,
        });
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuListFocused",
        });
      });
    });

    describe("redirectAutofillInlineMenuFocusOut message handler", () => {
      it("ignores the redirect message if the direction is not provided", () => {
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "redirectAutofillInlineMenuFocusOut",
          portKey,
        });

        expect(tabSendMessageDataSpy).not.toHaveBeenCalled();
      });

      it("sends the redirect message if the direction is provided", () => {
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "redirectAutofillInlineMenuFocusOut",
          direction: RedirectFocusDirection.Next,
          portKey,
        });

        expect(tabSendMessageDataSpy).toHaveBeenCalledWith(
          sender.tab,
          "redirectAutofillInlineMenuFocusOut",
          { direction: RedirectFocusDirection.Next },
        );
      });
    });

    describe("updateAutofillInlineMenuColorScheme message handler", () => {
      it("sends a message to the button port to update the inline menu color scheme", async () => {
        sendPortMessage(buttonMessageConnectorSpy, {
          command: "updateAutofillInlineMenuColorScheme",
          portKey,
        });
        await flushPromises();

        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuColorScheme",
        });
      });
    });
  });

  describe("inline menu list message handlers", () => {
    let sender: chrome.runtime.MessageSender;
    const portKey = "inlineMenuListPort";

    beforeEach(async () => {
      sender = mock<chrome.runtime.MessageSender>({
        tab: createChromeTabMock({ id: 1, url: "https://example.com" }),
      });
      portKeyForTabSpy[sender.tab.id] = portKey;
      activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
      await initOverlayElementPorts();
      listMessageConnectorSpy.sender = sender;
      openUnlockPopoutSpy.mockImplementation();
    });

    describe("checkAutofillInlineMenuButtonFocused message handler", () => {
      it("sends a message to the inline menu button to check if the element is focused", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "checkAutofillInlineMenuButtonFocused",
          portKey,
        });

        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuButtonFocused",
        });
      });
    });

    describe("autofillInlineMenuBlurred message handler", () => {
      it("sends a message to the inline menu button to check if the element is focused", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "autofillInlineMenuBlurred",
          portKey,
        });

        expect(buttonPortSpy.postMessage).toHaveBeenCalledWith({
          command: "checkAutofillInlineMenuButtonFocused",
        });
      });
    });

    describe("unlockVault message handler", () => {
      it("opens the unlock vault popout", async () => {
        activeAccountStatusMock$.next(AuthenticationStatus.Locked);

        sendPortMessage(listMessageConnectorSpy, { command: "unlockVault", portKey });
        await flushPromises();

        expect(openUnlockPopoutSpy).toHaveBeenCalled();
      });
    });

    describe("inline menu search", () => {
      const pageDetails = createAutofillPageDetailsMock({
        login: { username: "username1", password: "password1" },
      });

      function buildLogin(
        id: string,
        name: string,
        uri?: string,
        overrides: Partial<CipherView> = {},
      ): CipherView {
        const cipher = new CipherView();
        cipher.id = id;
        cipher.name = name;
        cipher.type = CipherType.Login;
        cipher.edit = true;
        cipher.login = new LoginView();
        cipher.login.username = `user-${id}`;
        cipher.login.password = "password";
        if (uri) {
          const loginUri = new LoginUriView();
          loginUri.uri = uri;
          cipher.login.uris = [loginUri];
        }
        return Object.assign(cipher, overrides);
      }

      let pageCipher: CipherView;
      let otherSubdomainCipher: CipherView;
      let githubCipher: CipherView;
      let ciphersForIdsSpy: jest.SpyInstance;

      beforeEach(() => {
        overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
          tabId: sender.tab.id,
          frameId: 0,
          inlineMenuFillType: CipherType.Login,
        });
        pageCipher = buildLogin("page", "Example", "https://example.com");
        otherSubdomainCipher = buildLogin("vault", "Vault example", "https://vault.example.com", {
          login: Object.assign(new LoginView(), {
            username: "vault-user",
            password: "password",
            uris: [
              Object.assign(new LoginUriView(), {
                uri: "https://vault.example.com",
                match: UriMatchStrategy.Host,
              }),
            ],
          }),
        });
        githubCipher = buildLogin("github", "GitHub", "https://github.com");
        const deletedCipher = buildLogin("deleted", "GitHub old", "https://github.com", {
          deletedDate: new Date(),
        });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-0", pageCipher]]);
        cipherService.cipherListViews$.mockReturnValue(
          of([pageCipher, otherSubdomainCipher, githubCipher, deletedCipher]),
        );
        cipherService.sortCiphersByLastUsedThenName.mockReturnValue(0);
        ciphersForIdsSpy = jest
          .spyOn(fillCipherPolicy, "ciphersForIds")
          .mockImplementation(async (_userId, ids) =>
            [otherSubdomainCipher, githubCipher].filter((cipher) => ids.includes(cipher.id)),
          );
      });

      function sendSearch(query: string, requestId: number) {
        sendPortMessage(listMessageConnectorSpy, {
          command: "searchInlineMenuCiphers",
          query,
          requestId,
          portKey,
        });
      }

      function lastSearchResultsMessage() {
        const calls = jest
          .mocked(listPortSpy.postMessage)
          .mock.calls.filter(
            ([message]: [Record<string, any>]) =>
              message.command === "updateAutofillInlineMenuListSearchResults",
          );
        return calls[calls.length - 1]?.[0];
      }

      async function showConfirmation() {
        sendSearch("git", 1);
        await flushPromises();
        const [result] = lastSearchResultsMessage().ciphers;
        sendPortMessage(listMessageConnectorSpy, {
          command: "requestInlineMenuFillConfirmation",
          inlineMenuCipherId: result.id,
          portKey,
        });
        await flushPromises();
        return result.id as string;
      }

      function sendConfirmedFill(inlineMenuCipherId: string, saveUri: boolean) {
        sendPortMessage(listMessageConnectorSpy, {
          command: "fillConfirmedInlineMenuCipher",
          inlineMenuCipherId,
          saveUri,
          portKey,
        });
      }

      describe("searchInlineMenuCiphers message handler", () => {
        it("posts matching logins with the site they are saved for, without deleted items", async () => {
          sendSearch("git", 1);
          await flushPromises();

          const message = lastSearchResultsMessage();
          expect(message).toEqual(expect.objectContaining({ requestId: 1, hasMore: false }));
          expect(message.ciphers).toEqual([
            expect.objectContaining({
              name: "GitHub",
              searchResult: { pageMatch: false, savedHost: "github.com" },
            }),
          ]);
          expect(ciphersForIdsSpy).toHaveBeenCalledWith(mockUserId, ["github"], CipherUse.UserFill);
          expect(overlayBackground["inlineMenuSearchCiphers"].size).toBe(1);
          expect(overlayBackground["inlineMenuCiphers"].size).toBe(1);
        });

        it("suggests the page matches, then the items saved on the page's domain, for a blank query", async () => {
          sendSearch("", 1);
          await flushPromises();

          expect(lastSearchResultsMessage().ciphers).toEqual([
            expect.objectContaining({ name: "Example", searchResult: { pageMatch: true } }),
            expect.objectContaining({
              name: "Vault example",
              searchResult: { pageMatch: false, savedHost: "vault.example.com" },
            }),
          ]);
          // The page match is reused, not decrypted again.
          expect(ciphersForIdsSpy).toHaveBeenCalledWith(mockUserId, ["vault"], CipherUse.UserFill);
        });

        it("ignores stale request ids, overlong queries and a locked vault", async () => {
          sendSearch("git", 2);
          await flushPromises();
          jest.mocked(listPortSpy.postMessage).mockClear();

          sendSearch("git", 1);
          sendSearch("x".repeat(129), 3);
          await flushPromises();
          activeAccountStatusMock$.next(AuthenticationStatus.Locked);
          sendSearch("git", 4);
          await flushPromises();

          expect(lastSearchResultsMessage()).toBeUndefined();
        });

        it("does not search on fields that do not take a login, card or identity", async () => {
          overlayBackground["focusedFieldData"].inlineMenuFillType =
            InlineMenuFillTypes.AccountCreationUsername;

          sendSearch("git", 1);
          await flushPromises();

          expect(lastSearchResultsMessage()).toBeUndefined();
        });
      });

      describe("requestInlineMenuFillConfirmation message handler", () => {
        it("asks the list to confirm a result saved for another website", async () => {
          const inlineMenuCipherId = await showConfirmation();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showAutofillInlineMenuFillConfirmation",
            inlineMenuCipherId,
            title: undefined,
            savedFor: undefined,
            canSaveUri: true,
            blockedReason: undefined,
          });
          expect(i18nService.t).toHaveBeenCalledWith("inlineMenuFillOnHost", "example.com");
          expect(i18nService.t).toHaveBeenCalledWith("inlineMenuSavedForHost", "github.com");
          expect(overlayBackground["pendingInlineMenuFillConfirmation"]).toEqual(
            expect.objectContaining({ inlineMenuCipherId, cipherId: "github", frameId: 0 }),
          );
        });

        it("offers only Open item for a login with master password re-prompt", async () => {
          githubCipher.reprompt = CipherRepromptType.Password;

          await showConfirmation();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              command: "showAutofillInlineMenuFillConfirmation",
              blockedReason: InlineMenuFillBlockedReason.Reprompt,
            }),
          );
        });

        it("blocks the fill when the field sits in a frame from another origin", async () => {
          overlayBackground["focusedFieldData"].frameId = 2;
          getFrameDetailsSpy.mockResolvedValue(
            mock<chrome.webNavigation.GetFrameResultDetails>({ url: "https://widget.other.test/" }),
          );

          await showConfirmation();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              command: "showAutofillInlineMenuFillConfirmation",
              blockedReason: InlineMenuFillBlockedReason.CrossOriginFrame,
            }),
          );
        });

        it("does not offer saving the site for an item the user cannot edit", async () => {
          githubCipher.edit = false;

          await showConfirmation();

          expect(listPortSpy.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              command: "showAutofillInlineMenuFillConfirmation",
              canSaveUri: false,
            }),
          );
        });
      });

      describe("fillConfirmedInlineMenuCipher message handler", () => {
        let now: number;

        beforeEach(() => {
          now = 1_000_000;
          jest.spyOn(Date, "now").mockImplementation(() => now);
          getTabFromCurrentWindowIdSpy.mockResolvedValue(sender.tab);
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [0, { frameId: 0, tab: sender.tab, details: pageDetails }],
            [3, { frameId: 3, tab: sender.tab, details: pageDetails }],
          ]);
        });

        it("refuses a fill that was never confirmed", async () => {
          sendSearch("git", 1);
          await flushPromises();
          now += 1000;

          sendConfirmedFill(lastSearchResultsMessage().ciphers[0].id, false);
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("refuses a confirmation within 400ms of the panel showing", async () => {
          const inlineMenuCipherId = await showConfirmation();
          now += 200;

          sendConfirmedFill(inlineMenuCipherId, false);
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("refuses a confirmation after the tab navigated", async () => {
          const inlineMenuCipherId = await showConfirmation();
          now += 500;
          listMessageConnectorSpy.sender = {
            ...sender,
            tab: { ...sender.tab, url: "https://example.com/next" },
          };

          sendConfirmedFill(inlineMenuCipherId, false);
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("fills only the focused frame once, without saving the site", async () => {
          const inlineMenuCipherId = await showConfirmation();
          now += 500;

          sendConfirmedFill(inlineMenuCipherId, false);
          await flushPromises();
          sendConfirmedFill(inlineMenuCipherId, false);
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledTimes(1);
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
            expect.objectContaining({
              cipher: githubCipher,
              pageDetails: [{ frameId: 0, tab: sender.tab, details: pageDetails }],
            }),
          );
          expect(cipherService.updateWithServer).not.toHaveBeenCalled();
          expect(githubCipher.login.uris.map((uri) => uri.uri)).toEqual(["https://github.com"]);
        });

        it("saves the page origin to the item before filling when asked", async () => {
          listMessageConnectorSpy.sender = {
            ...sender,
            tab: { ...sender.tab, url: "https://example.com/login?next=%2F" },
          };
          const inlineMenuCipherId = await showConfirmation();
          now += 500;

          sendConfirmedFill(inlineMenuCipherId, true);
          await flushPromises();

          expect(cipherService.updateWithServer).toHaveBeenCalledWith(githubCipher, mockUserId);
          const savedUri = githubCipher.login.uris[1];
          expect(savedUri.uri).toBe("https://example.com");
          expect(savedUri.match).toBeUndefined();
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
            expect.objectContaining({ cipher: githubCipher }),
          );
        });

        it("does not save the site for an item the user cannot edit", async () => {
          githubCipher.edit = false;
          const inlineMenuCipherId = await showConfirmation();
          now += 500;

          sendConfirmedFill(inlineMenuCipherId, true);
          await flushPromises();

          expect(cipherService.updateWithServer).not.toHaveBeenCalled();
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalled();
        });

        it("never fills a blocked confirmation", async () => {
          githubCipher.reprompt = CipherRepromptType.Password;
          const inlineMenuCipherId = await showConfirmation();
          now += 500;

          sendConfirmedFill(inlineMenuCipherId, false);
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });
      });

      describe("fillAutofillInlineMenuCipher with a search result", () => {
        beforeEach(() => {
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
          ]);
          autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        });

        it("refuses a result that does not match the page", async () => {
          sendSearch("git", 1);
          await flushPromises();

          sendPortMessage(listMessageConnectorSpy, {
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: lastSearchResultsMessage().ciphers[0].id,
            portKey,
          });
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("fills a result that matches the page without adding it to the page ciphers", async () => {
          sendSearch("example", 1);
          await flushPromises();
          const pageResult = lastSearchResultsMessage().ciphers.find(
            (cipher: InlineMenuCipherData) => cipher.name === "Example",
          );

          sendPortMessage(listMessageConnectorSpy, {
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: pageResult.id,
            portKey,
          });
          await flushPromises();

          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
            expect.objectContaining({ cipher: pageCipher }),
          );
          expect(Array.from(overlayBackground["inlineMenuCiphers"].keys())).toEqual([
            "inline-menu-cipher-0",
          ]);
        });
      });
    });

    describe("fillAutofillInlineMenuCipher message handler", () => {
      const pageDetails = createAutofillPageDetailsMock({
        login: { username: "username1", password: "password1" },
      });

      it("ignores the fill request if the overlay cipher id is not provided", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          portKey,
        });
        await flushPromises();

        expect(autofillService.isPasswordRepromptRequired).not.toHaveBeenCalled();
        expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
      });

      it("ignores the fill request if the tab does not contain any identified page details", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-1",
          portKey,
        });
        await flushPromises();

        expect(autofillService.isPasswordRepromptRequired).not.toHaveBeenCalled();
        expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
      });

      it("ignores the fill request if a master password reprompt is required", async () => {
        const cipher = mock<CipherView>({
          reprompt: CipherRepromptType.Password,
          type: CipherType.Login,
        });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-1", cipher]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(true);

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-1",
          portKey,
        });
        await flushPromises();

        expect(autofillService.isPasswordRepromptRequired).toHaveBeenCalledWith(cipher, sender.tab);
        expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
      });

      it("autofills the selected cipher and moves it to the top of the front of the ciphers map", async () => {
        const cipher1 = mock<CipherView>({ id: "inline-menu-cipher-1" });
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        const cipher3 = mock<CipherView>({ id: "inline-menu-cipher-3" });
        overlayBackground["inlineMenuCiphers"] = new Map([
          ["inline-menu-cipher-1", cipher1],
          ["inline-menu-cipher-2", cipher2],
          ["inline-menu-cipher-3", cipher3],
        ]);
        const pageDetailsForTab = {
          frameId: sender.frameId,
          tab: sender.tab,
          details: pageDetails,
        };
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, pageDetailsForTab],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        // The collect is routed through the orchestrator, not sent directly.
        expect(autofillOrchestrator.collectPageDetails).toHaveBeenCalledWith(
          sender.tab,
          overlayBackground["focusedFieldData"]?.frameId,
        );
        expect(autofillService.isPasswordRepromptRequired).toHaveBeenCalledWith(
          cipher2,
          sender.tab,
        );
        expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith({
          tab: sender.tab,
          cipher: cipher2,
          pageDetails: [pageDetailsForTab],
          fillNewPassword: true,
          allowTotpAutofill: true,
          focusedFieldForm: undefined,
          focusedFieldOpid: undefined,
          inlineMenuFillType: undefined,
        });
        expect(overlayBackground["inlineMenuCiphers"].entries()).toStrictEqual(
          new Map([
            ["inline-menu-cipher-2", cipher2],
            ["inline-menu-cipher-1", cipher1],
            ["inline-menu-cipher-3", cipher3],
          ]).entries(),
        );
      });

      describe("a locked card", () => {
        const row = "inline-menu-cipher-1";
        let card: CipherView;
        const send = (command: string, extra: object = {}) => {
          sendPortMessage(listMessageConnectorSpy, {
            command,
            portKey,
            inlineMenuCipherId: row,
            ...extra,
          });
          return flushPromises();
        };
        const prompt = () => send("fillAutofillInlineMenuCipher");
        const answer = (secondPassword = LOCKED_CARD_PASSWORD) =>
          send("confirmInlineMenuSecondPassword", { secondPassword });

        beforeEach(() => {
          card = createLockedCardCipher();
          jest
            .spyOn(cardLocks, "open")
            .mockImplementation(async (_cipher, _userId, password) =>
              password === LOCKED_CARD_PASSWORD ? { values: LOCKED_CARD_VALUES } : null,
            );
          overlayBackground["inlineMenuCiphers"] = new Map([[row, card]]);
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [0, { frameId: 0, tab: sender.tab, details: pageDetails }],
          ]);
          jest.spyOn(fillCipherPolicy, "ciphersForIds").mockResolvedValue([card]);
        });

        it("revalidates a remembered card and fills without a panel", async () => {
          card.fields = [];
          jest.spyOn(cardLocks, "read").mockResolvedValue({ cards: {} });
          const remembered = jest
            .spyOn(cardLocks.memory, "remembered", "get")
            .mockReturnValue(true);
          jest.mocked(cardLocks.open).mockResolvedValueOnce({ values: LOCKED_CARD_VALUES });
          try {
            await prompt();
            expect(fillCipherPolicy.ciphersForIds).toHaveBeenCalledWith(
              mockUserId,
              [card.id],
              CipherUse.UserFill,
            );
            expect(jest.mocked(cardLocks.open).mock.calls[0].slice(0, 3)).toEqual([
              card,
              mockUserId,
              undefined,
            ]);
            expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
              expect.objectContaining({ lockedCardValues: LOCKED_CARD_VALUES }),
            );
            expect(listPortSpy.postMessage).not.toHaveBeenCalledWith(
              expect.objectContaining({ command: "showInlineMenuSecondPasswordPrompt" }),
            );
          } finally {
            remembered.mockRestore();
          }
        });

        it("rejects a wrong password, retries, then consumes the confirmation once", async () => {
          await prompt();
          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showInlineMenuSecondPasswordPrompt",
            inlineMenuCipherId: row,
          });
          await answer("incorrect");
          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "inlineMenuSecondPasswordRejected",
          });
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          await answer();
          await answer();
          expect(fillCipherPolicy.ciphersForIds).toHaveBeenCalledWith(
            mockUserId,
            [card.id],
            CipherUse.UserFill,
          );
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledTimes(1);
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
            expect.objectContaining({
              cipher: card,
              lockedCardValues: LOCKED_CARD_VALUES,
            }),
          );
          expect(card.card.number).toBeUndefined();
          expect(card.card.code).toBeUndefined();
        });

        it("asks for the master password before the second password on a search result", async () => {
          overlayBackground["inlineMenuCiphers"].clear();
          overlayBackground["inlineMenuSearchCiphers"].set(row, card);
          card.reprompt = CipherRepromptType.Password;
          overlayBackground.masterPassword = {
            unlock: jest.fn(),
            verify: jest.fn().mockResolvedValue(true),
          };
          await prompt();
          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showInlineMenuMasterPasswordPrompt",
            inlineMenuCipherId: row,
          });
          expect(overlayBackground["pendingSecondPassword"]).toBeNull();
          await answer();
          await send("confirmInlineMenuMasterPassword", { masterPassword: "right" });
          expect(listPortSpy.postMessage).toHaveBeenCalledWith({
            command: "showInlineMenuSecondPasswordPrompt",
            inlineMenuCipherId: row,
          });
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          await answer();
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledTimes(1);
          expect(autofillService.isPasswordRepromptRequired).not.toHaveBeenCalled();
        });

        it("does not prompt for a card before the vault is unlocked", async () => {
          activeAccountStatusMock$.next(AuthenticationStatus.Locked);
          await prompt();
          expect(overlayBackground["pendingSecondPassword"]).toBeNull();
          activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
          await prompt();
          expect(overlayBackground["pendingSecondPassword"]).not.toBeNull();
        });

        it("does not fill a replacement row, even if the new item needs no password", async () => {
          await prompt();
          overlayBackground["inlineMenuCiphers"].set(row, new CipherView());
          await answer();
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("rejects a confirmation from another tab or row", async () => {
          await prompt();
          await send("confirmInlineMenuSecondPassword", {
            inlineMenuCipherId: "another-row",
            secondPassword: LOCKED_CARD_PASSWORD,
          });
          listMessageConnectorSpy.sender = {
            tab: createChromeTabMock({ id: 2, url: sender.tab.url }),
          };
          portKeyForTabSpy[2] = portKey;
          await answer();
          expect(fillCipherPolicy.ciphersForIds).not.toHaveBeenCalled();
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("does not use a stale card when a sync enables master re-prompt", async () => {
          await prompt();
          const current = createLockedCardCipher();
          current.reprompt = CipherRepromptType.Password;
          jest.mocked(fillCipherPolicy.ciphersForIds).mockResolvedValue([current]);
          await answer();
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it.each(["lock", "account change", "navigation", "disconnect", "back"])(
          "discards the pending request on %s",
          async (event) => {
            await prompt();
            expect(overlayBackground["pendingSecondPassword"]).not.toBeNull();
            if (event === "lock") {
              activeAccountStatusMock$.next(AuthenticationStatus.Locked);
              activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
            } else if (event === "account change") {
              accountService.activeAccountSubject.next(null);
            } else if (event === "navigation") {
              triggerWebNavigationOnCommittedEvent(
                mock<chrome.webNavigation.WebNavigationTransitionCallbackDetails>({
                  tabId: sender.tab.id,
                  frameId: 0,
                }),
              );
            } else if (event === "disconnect") {
              triggerPortOnDisconnectEvent(listMessageConnectorSpy);
            } else {
              await send("cancelInlineMenuSecondPassword");
            }
            expect(overlayBackground["pendingSecondPassword"]).toBeNull();
            await answer();
            expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          },
        );

        it("rechecks the pending confirmation after asynchronous work", async () => {
          await prompt();
          jest.mocked(fillCipherPolicy.ciphersForIds).mockImplementationOnce(async () => {
            activeAccountStatusMock$.next(AuthenticationStatus.Locked);
            return [card];
          });
          await answer();
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });
      });

      describe("an item that requires the master password", () => {
        let listPort: jest.Mock;
        let protectedCipher: CipherView;
        const messagesToList = (command: string) =>
          listPort.mock.calls.filter(([message]) => message?.command === command);
        const send = (message: Record<string, unknown>) => {
          sendPortMessage(listMessageConnectorSpy, { portKey, ...message });
          return flushPromises();
        };

        beforeEach(() => {
          protectedCipher = mock<CipherView>({
            id: "inline-menu-cipher-1",
            type: CipherType.Login,
            reprompt: CipherRepromptType.Password,
          });
          overlayBackground["inlineMenuCiphers"] = new Map([
            ["inline-menu-cipher-1", protectedCipher],
          ]);
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
          ]);
          overlayBackground.masterPassword = {
            unlock: jest.fn().mockResolvedValue(true),
            verify: jest.fn(async (password: string) => password === "right"),
          };
          listPort = overlayBackground["inlineMenuListPort"].postMessage as jest.Mock;
          listPort.mockClear();
          jest.spyOn(BrowserApi, "tabSendMessage").mockResolvedValue(undefined);
        });

        it("asks for it in the list in place of filling", async () => {
          await send({
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: "inline-menu-cipher-1",
          });

          expect(messagesToList("showInlineMenuMasterPasswordPrompt")).toEqual([
            [
              {
                command: "showInlineMenuMasterPasswordPrompt",
                inlineMenuCipherId: "inline-menu-cipher-1",
              },
            ],
          ]);
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          expect(autofillService.isPasswordRepromptRequired).not.toHaveBeenCalled();
        });

        const prompt = () =>
          send({
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: "inline-menu-cipher-1",
          });

        it("rejects a changed row while verifying the master password", async () => {
          await prompt();
          overlayBackground.masterPassword.verify = jest.fn(async () => {
            overlayBackground["inlineMenuCiphers"].set(
              "inline-menu-cipher-1",
              mock<CipherView>({ id: "other", type: CipherType.Login }),
            );
            return true;
          });
          await send({
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: "inline-menu-cipher-1",
            masterPassword: "right",
          });
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("rejects a confirmation after the account changes", async () => {
          await prompt();
          accountService.activeAccountSubject.next(null);
          await send({
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: "inline-menu-cipher-1",
            masterPassword: "right",
          });
          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("rejects changing a password confirmation to a passkey action", async () => {
          await prompt();
          await send({
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: "inline-menu-cipher-1",
            usePasskey: true,
            masterPassword: "right",
          });
          expect(overlayBackground.masterPassword.verify).not.toHaveBeenCalled();
        });

        it("fills once the right master password is given", async () => {
          await prompt();
          await send({
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: "inline-menu-cipher-1",
            masterPassword: "right",
          });

          expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
            expect.objectContaining({ cipher: protectedCipher }),
          );
          expect(messagesToList("inlineMenuMasterPasswordRejected")).toEqual([]);
        });

        it("does not fill for a wrong master password, and tells the list", async () => {
          await prompt();
          await send({
            command: "confirmInlineMenuMasterPassword",
            inlineMenuCipherId: "inline-menu-cipher-1",
            masterPassword: "wrong",
          });

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          expect(messagesToList("inlineMenuMasterPasswordRejected")).toHaveLength(1);
        });

        it("falls back to the extension's window when the list cannot take the password", async () => {
          overlayBackground.masterPassword = undefined;
          autofillService.isPasswordRepromptRequired.mockResolvedValue(true);

          await send({
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: "inline-menu-cipher-1",
          });

          expect(autofillService.isPasswordRepromptRequired).toHaveBeenCalled();
          expect(messagesToList("showInlineMenuMasterPasswordPrompt")).toEqual([]);
        });
      });

      describe("unlocking from the list", () => {
        let listPort: jest.Mock;

        beforeEach(() => {
          overlayBackground.masterPassword = {
            unlock: jest.fn(async (password: string) => password === "right"),
            verify: jest.fn(),
          };
          listPort = overlayBackground["inlineMenuListPort"].postMessage as jest.Mock;
          listPort.mockClear();
          jest.spyOn(overlayBackground, "updateOverlayCiphers").mockResolvedValue(undefined);
        });

        it("unlocks with the typed master password and brings the list back for the field", async () => {
          sendPortMessage(listMessageConnectorSpy, {
            command: "unlockVaultWithMasterPassword",
            masterPassword: "right",
            portKey,
          });
          await flushPromises();

          expect(overlayBackground.masterPassword.unlock).toHaveBeenCalledWith("right");
          expect(overlayBackground.updateOverlayCiphers).toHaveBeenCalledWith(true, true);
          expect(listPort).not.toHaveBeenCalledWith({
            command: "inlineMenuMasterPasswordRejected",
          });
        });

        it("leaves the open list to a passkey request that was waiting for the unlock", async () => {
          overlayBackground["unlockingForPasskeyTabs"].add(sender.tab.id);

          sendPortMessage(listMessageConnectorSpy, {
            command: "unlockVaultWithMasterPassword",
            masterPassword: "right",
            portKey,
          });
          await flushPromises();

          expect(overlayBackground.masterPassword.unlock).toHaveBeenCalledWith("right");
          expect(overlayBackground.updateOverlayCiphers).not.toHaveBeenCalled();
          overlayBackground["unlockingForPasskeyTabs"].clear();
        });

        it("tells the list when the password is wrong", async () => {
          sendPortMessage(listMessageConnectorSpy, {
            command: "unlockVaultWithMasterPassword",
            masterPassword: "wrong",
            portKey,
          });
          await flushPromises();

          expect(listPort).toHaveBeenCalledWith({ command: "inlineMenuMasterPasswordRejected" });
          expect(overlayBackground.updateOverlayCiphers).not.toHaveBeenCalled();
        });
      });

      describe("logging in after the fill", () => {
        let tabSendMessage: jest.SpyInstance;
        const fill = async (cipher: CipherView) => {
          overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-1", cipher]]);
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
          ]);
          autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
          tabSendMessage = jest.spyOn(BrowserApi, "tabSendMessage").mockResolvedValue(undefined);
          sendPortMessage(listMessageConnectorSpy, {
            command: "fillAutofillInlineMenuCipher",
            inlineMenuCipherId: "inline-menu-cipher-1",
            portKey,
          });
          await flushPromises();
        };
        const submitRequests = () =>
          tabSendMessage.mock.calls.filter(
            ([, message]) => message?.command === "submitFilledLoginForm",
          );

        beforeEach(() => {
          overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({
            tabId: sender.tab.id,
            frameId: 0,
          });
        });

        it.each([
          InlineMenuFillTypes.CurrentPasswordUpdate,
          InlineMenuFillTypes.AccountCreationUsername,
          InlineMenuFillTypes.PasswordGeneration,
        ])("does not submit a non-sign-in fill (%s)", async (inlineMenuFillType) => {
          globalThis.structuredClone = jest.fn((value) => JSON.parse(JSON.stringify(value)));
          overlayBackground["focusedFieldData"].inlineMenuFillType = inlineMenuFillType;
          await fill(mock<CipherView>({ id: "login", type: CipherType.Login }));
          expect(autofillOrchestrator.fillCipher).toHaveBeenCalled();
          expect(submitRequests()).toEqual([]);
        });

        it("does not send a submit request to a different field after the fill", async () => {
          autofillOrchestrator.fillCipher.mockImplementationOnce(async () => {
            overlayBackground["focusedFieldData"] = createFocusedFieldDataMock({ frameId: 5 });
            return { outcome: AutofillOutcome.Filled };
          });
          await fill(mock<CipherView>({ id: "login", type: CipherType.Login }));
          expect(submitRequests()).toEqual([]);
        });

        it("asks the filled frame to submit its login form", async () => {
          await fill(mock<CipherView>({ id: "inline-menu-cipher-1", type: CipherType.Login }));

          expect(submitRequests()).toEqual([
            [
              sender.tab,
              { command: "submitFilledLoginForm", fillId: expect.any(String) },
              { frameId: 0 },
            ],
          ]);
        });

        it("pairs each submit request with just its own fill", async () => {
          const cipher = mock<CipherView>({ id: "login", type: CipherType.Login });
          await fill(cipher);
          await fill(cipher);
          const ids = submitRequests().map(([, message]) => message.fillId);
          expect(new Set(ids).size).toBe(2);
          ids.forEach((fillId, i) =>
            expect(autofillOrchestrator.fillCipher.mock.calls[i][0]).toMatchObject({ fillId }),
          );
        });

        it("does not ask when the user turned it off", async () => {
          submitLoginAfterFillMock$.next(false);

          await fill(mock<CipherView>({ id: "inline-menu-cipher-1", type: CipherType.Login }));

          expect(submitRequests()).toEqual([]);
        });

        it("does not ask for a card", async () => {
          await fill(mock<CipherView>({ id: "inline-menu-cipher-1", type: CipherType.Card }));

          expect(submitRequests()).toEqual([]);
        });

        it("does not ask when nothing was filled", async () => {
          autofillOrchestrator.fillCipher.mockResolvedValue({ outcome: AutofillOutcome.Absent });

          await fill(mock<CipherView>({ id: "inline-menu-cipher-1", type: CipherType.Login }));

          expect(submitRequests()).toEqual([]);
        });
      });

      it("does not record last-used (reorder the ciphers map) when no fill occurs", async () => {
        const cipher1 = mock<CipherView>({ id: "inline-menu-cipher-1" });
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        const cipher3 = mock<CipherView>({ id: "inline-menu-cipher-3" });
        overlayBackground["inlineMenuCiphers"] = new Map([
          ["inline-menu-cipher-1", cipher1],
          ["inline-menu-cipher-2", cipher2],
          ["inline-menu-cipher-3", cipher3],
        ]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        autofillOrchestrator.fillCipher.mockResolvedValue({ outcome: AutofillOutcome.Absent });

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        // The fill was attempted, but a no-fill must not mark the cipher last-used, so order is kept.
        expect(autofillOrchestrator.fillCipher).toHaveBeenCalled();
        expect(overlayBackground["inlineMenuCiphers"].entries()).toStrictEqual(
          new Map([
            ["inline-menu-cipher-1", cipher1],
            ["inline-menu-cipher-2", cipher2],
            ["inline-menu-cipher-3", cipher3],
          ]).entries(),
        );
      });

      it("copies the cipher's totp code to the clipboard after filling", async () => {
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        const copyToClipboardSpy = jest
          .spyOn(overlayBackground["platformUtilsService"], "copyToClipboard")
          .mockImplementation();
        autofillOrchestrator.fillCipher.mockResolvedValue({
          outcome: AutofillOutcome.Filled,
          totp: "totp-code",
          canAutoCopyTotp: true,
        });

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        expect(copyToClipboardSpy).toHaveBeenCalledWith("totp-code");
      });

      it("mitigates an absent fill by copying the cipher's totp code", async () => {
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        const copyToClipboardSpy = jest
          .spyOn(overlayBackground["platformUtilsService"], "copyToClipboard")
          .mockImplementation();
        const updateLastUsedSpy = jest.spyOn(
          overlayBackground as any,
          "updateLastUsedInlineMenuCipher",
        );
        // An absent fill is a failure the user's explicit choice of cipher lets us mitigate: the
        // attempt still releases the code, so the request goes on to copy it.
        autofillOrchestrator.fillCipher.mockResolvedValue({
          outcome: AutofillOutcome.Absent,
          totp: "hidden-field-totp",
          canAutoCopyTotp: true,
        });

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        expect(copyToClipboardSpy).toHaveBeenCalledWith("hidden-field-totp");
        // Last-used records a credential that was placed, and this attempt placed none.
        expect(updateLastUsedSpy).not.toHaveBeenCalled();
      });

      it("copies nothing when the user's preference withholds auto-copy", async () => {
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        const copyToClipboardSpy = jest
          .spyOn(overlayBackground["platformUtilsService"], "copyToClipboard")
          .mockImplementation();
        // A released code is not licence to copy it: the preference decides, so reading `totp`
        // directly rather than asking would copy against the user's wishes.
        autofillOrchestrator.fillCipher.mockResolvedValue({
          outcome: AutofillOutcome.Filled,
          totp: "withheld-totp",
          canAutoCopyTotp: false,
        });

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        expect(copyToClipboardSpy).not.toHaveBeenCalled();
      });

      it("security: copies nothing when the orchestrator denies the fill", async () => {
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        const copyToClipboardSpy = jest
          .spyOn(overlayBackground["platformUtilsService"], "copyToClipboard")
          .mockImplementation();
        // A denial terminates the request. The type gives the denied arm no `totp`, so this forces
        // the shape the type forbids to prove the check is a runtime backstop and not only a
        // compile-time one.
        autofillOrchestrator.fillCipher.mockResolvedValue({
          outcome: AutofillOutcome.Denied,
          totp: "must-not-copy",
          canAutoCopyTotp: true,
        } as unknown as FillResult);

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        expect(copyToClipboardSpy).not.toHaveBeenCalled();
      });

      it("copies nothing when the attempt released no totp", async () => {
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);
        autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        const copyToClipboardSpy = jest
          .spyOn(overlayBackground["platformUtilsService"], "copyToClipboard")
          .mockImplementation();
        autofillOrchestrator.fillCipher.mockResolvedValue({ outcome: AutofillOutcome.Filled });

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        expect(copyToClipboardSpy).not.toHaveBeenCalled();
      });

      describe("triggering passkey authentication", () => {
        let cipher1: CipherView;

        beforeEach(() => {
          const fido2Credential = mock<Fido2CredentialView>({ credentialId: "credential-id" });
          cipher1 = mock<CipherView>({
            id: "inline-menu-cipher-1",
            login: {
              username: "username1",
              password: "password1",
              fido2Credentials: [fido2Credential],
            },
          });
          const pageDetailsForTab = {
            frameId: sender.frameId,
            tab: sender.tab,
            details: pageDetails,
          };
          overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-1", cipher1]]);
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
            [sender.frameId, pageDetailsForTab],
          ]);
          autofillService.isPasswordRepromptRequired.mockResolvedValue(false);
        });

        describe("when the page has not asked for a passkey yet", () => {
          const choose = async (pageStarts: boolean) => {
            const tabSendMessage = jest
              .spyOn(BrowserApi, "tabSendMessage")
              .mockImplementation(async (_tab, message: any) =>
                message?.command === "startPasskeySignIn" ? pageStarts : undefined,
              );
            sendPortMessage(listMessageConnectorSpy, {
              command: "fillAutofillInlineMenuCipher",
              inlineMenuCipherId: "inline-menu-cipher-1",
              usePasskey: true,
              portKey,
            });
            await flushPromises();
            return tabSendMessage.mock.calls.filter(
              ([, message]: any[]) => message?.command === "startPasskeySignIn",
            );
          };

          it("has the page start its passkey sign-in and keeps the choice to answer it", async () => {
            const asked = await choose(true);

            expect(asked).toHaveLength(1);
            expect(overlayBackground["preselectedPasskey"]).toMatchObject({
              tabId: sender.tab.id,
              credentialId: "credential-id",
            });
            // The password is not filled: the user chose the passkey.
            expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
          });

          it("forgets the choice when the page has no passkey sign-in to start", async () => {
            await choose(false);

            expect(overlayBackground["preselectedPasskey"]).toBeNull();
          });
        });

        describe("when the FIDO2 request is present", () => {
          beforeEach(async () => {
            void fido2ActiveRequestManager.newActiveRequest(
              sender.tab.id,
              cipher1.login.fido2Credentials,
              new AbortController(),
            );
          });

          it("ignores a late failure after another request takes over", async () => {
            await overlayBackground.authenticatePasskeyCredential(sender, "credential-id");
            const controller = new AbortController();
            const replacement = fido2ActiveRequestManager.newActiveRequest(
              sender.tab.id,
              [],
              controller,
            );
            getTabSpy.mockResolvedValue(sender.tab);
            triggerWebRequestOnCompletedEvent(
              mock<chrome.webRequest.OnCompletedDetails>({ statusCode: 401, tabId: sender.tab.id }),
            );
            await flushPromises();
            expect(fido2ActiveRequestManager.getActiveRequest(sender.tab.id)?.signal).toBe(
              controller.signal,
            );
            controller.abort();
            await replacement;
          });

          it("aborts the active FIDO2 request if the subsequent request after the authentication is invalid", async () => {
            jest.spyOn(fido2ActiveRequestManager, "removeActiveRequest");
            getTabSpy.mockResolvedValue(sender.tab);

            sendPortMessage(listMessageConnectorSpy, {
              command: "fillAutofillInlineMenuCipher",
              inlineMenuCipherId: "inline-menu-cipher-1",
              usePasskey: true,
              portKey,
            });
            await flushPromises();
            triggerWebRequestOnCompletedEvent(
              mock<chrome.webRequest.OnCompletedDetails>({
                statusCode: 401,
              }),
            );
            await flushPromises();

            expect(fido2ActiveRequestManager.removeActiveRequest).toHaveBeenCalled();
          });

          it("triggers a closure of the inline menu if the subsequent request after the authentication is valid", async () => {
            jest.useFakeTimers();

            await initOverlayElementPorts();
            sendPortMessage(listMessageConnectorSpy, {
              command: "fillAutofillInlineMenuCipher",
              inlineMenuCipherId: "inline-menu-cipher-1",
              usePasskey: true,
              portKey,
            });
            await flushPromises();
            triggerWebRequestOnCompletedEvent(
              mock<chrome.webRequest.OnCompletedDetails>({
                statusCode: 200,
              }),
            );
            jest.advanceTimersByTime(3100);

            expect(listPortSpy.postMessage).toHaveBeenCalledWith({
              command: "triggerDelayedAutofillInlineMenuClosure",
            });
          });
        });
      });

      it("fills the current password fields exclusively when filling for a current password update", async () => {
        // JSON stands in for the real boundary because `structuredClone` is absent from this Jest environment.
        // FIXME: Once the environment includes `structuredClone`, remove this assignment.
        globalThis.structuredClone = jest.fn((value) => JSON.parse(JSON.stringify(value)));
        sendMockExtensionMessage(
          {
            command: "updateFocusedFieldData",
            focusedFieldData: createFocusedFieldDataMock({
              inlineMenuFillType: InlineMenuFillTypes.CurrentPasswordUpdate,
            }),
          },
          sender,
        );
        const currentPasswordField = createAutofillFieldMock({
          autoCompleteType: "current-password",
          title: "Current Password",
          type: "password",
        });
        const newPasswordField = createAutofillFieldMock({
          autoCompleteType: "new-password",
          title: "New Password",
          type: "password",
        });
        const confirmNewPasswordField = createAutofillFieldMock({
          autoCompleteType: "new-password",
          title: "Confirm New Password",
          type: "password",
        });
        const pageDetails = createAutofillPageDetailsMock({
          fields: [currentPasswordField, newPasswordField, confirmNewPasswordField],
        });
        const cipher2 = mock<CipherView>({ id: "inline-menu-cipher-2" });
        overlayBackground["inlineMenuCiphers"] = new Map([["inline-menu-cipher-2", cipher2]]);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, { frameId: sender.frameId, tab: sender.tab, details: pageDetails }],
        ]);

        sendPortMessage(listMessageConnectorSpy, {
          command: "fillAutofillInlineMenuCipher",
          inlineMenuCipherId: "inline-menu-cipher-2",
          portKey,
        });
        await flushPromises();

        pageDetails.fields = [currentPasswordField];
        expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith(
          expect.objectContaining({
            pageDetails: [expect.objectContaining({ details: pageDetails })],
          }),
        );
      });
    });

    describe("addNewVaultItem message handler", () => {
      it("skips sending the `addNewVaultItemFromOverlay` message if the sender tab does not contain the focused field", async () => {
        const focusedFieldData = createFocusedFieldDataMock({ tabId: 2 });
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData });
        await flushPromises();

        sendPortMessage(listMessageConnectorSpy, {
          command: "addNewVaultItem",
          portKey,
          addNewCipherType: CipherType.Login,
        });
        await flushPromises();

        expect(tabsSendMessageSpy).not.toHaveBeenCalledWith(sender.tab, {
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Login,
        });
      });

      it("sends a message to the tab to add a new vault item", async () => {
        const focusedFieldData = createFocusedFieldDataMock();
        sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);
        await flushPromises();

        sendPortMessage(listMessageConnectorSpy, {
          command: "addNewVaultItem",
          portKey,
          addNewCipherType: CipherType.Login,
        });
        await flushPromises();

        expect(tabsSendMessageSpy).toHaveBeenCalledWith(sender.tab, {
          command: "addNewVaultItemFromOverlay",
          addNewCipherType: CipherType.Login,
        });
      });
    });

    describe("viewSelectedCipher message handler", () => {
      let openManagerTabSpy: jest.SpyInstance;

      beforeEach(() => {
        openManagerTabSpy = jest
          .spyOn(overlayBackground as any, "openManagerTab")
          .mockResolvedValue(undefined);
      });

      it("returns early if the passed cipher ID does not match one of the inline menu ciphers", async () => {
        overlayBackground["inlineMenuCiphers"] = new Map([
          ["inline-menu-cipher-0", mock<CipherView>({ id: "inline-menu-cipher-0" })],
        ]);

        sendPortMessage(listMessageConnectorSpy, {
          command: "viewSelectedCipher",
          inlineMenuCipherId: "inline-menu-cipher-1",
          portKey,
        });
        await flushPromises();

        expect(openManagerTabSpy).not.toHaveBeenCalled();
      });

      it("opens the selected cipher in the vault manager's tab", async () => {
        const cipher = mock<CipherView>({ id: "inline-menu-cipher-1" });
        overlayBackground["inlineMenuCiphers"] = new Map([
          ["inline-menu-cipher-0", mock<CipherView>({ id: "inline-menu-cipher-0" })],
          ["inline-menu-cipher-1", cipher],
        ]);

        sendPortMessage(listMessageConnectorSpy, {
          command: "viewSelectedCipher",
          inlineMenuCipherId: "inline-menu-cipher-1",
          portKey,
        });
        await flushPromises();

        expect(openManagerTabSpy).toHaveBeenCalledWith(cipher.id);
      });
    });

    describe("redirectAutofillInlineMenuFocusOut message handler", () => {
      it("redirects focus out of the inline menu list", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "redirectAutofillInlineMenuFocusOut",
          direction: RedirectFocusDirection.Next,
          portKey,
        });
        await flushPromises();

        expect(tabSendMessageDataSpy).toHaveBeenCalledWith(
          sender.tab,
          "redirectAutofillInlineMenuFocusOut",
          { direction: RedirectFocusDirection.Next },
        );
      });
    });

    describe("updateAutofillInlineMenuListHeight message handler", () => {
      it("sends a message to the list port to update the menu iframe position", () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "updateAutofillInlineMenuListHeight",
          styles: { height: "100px" },
          portKey,
        });

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuPosition",
          styles: { height: "100px" },
        });
      });

      it("updates the inline menu position property's list height value", () => {
        overlayBackground["inlineMenuPosition"] = {
          list: { height: 50, top: 1, left: 2, width: 3 },
        };

        sendPortMessage(listMessageConnectorSpy, {
          command: "updateAutofillInlineMenuListHeight",
          styles: { height: "100px" },
          portKey,
        });

        expect(overlayBackground["inlineMenuPosition"]).toStrictEqual({
          list: { height: 100, top: 1, left: 2, width: 3 },
        });
      });
    });

    describe("refreshGeneratedPassword", () => {
      it("refreshes the generated password", async () => {
        overlayBackground["credential$"].next("populated");

        sendPortMessage(listMessageConnectorSpy, { command: "refreshGeneratedPassword", portKey });
        await flushPromises();

        expect(generatorService.generate$).toHaveBeenCalled();
      });

      it("sends a message to the list port indicating that the generated password should be updated", async () => {
        overlayBackground["credential$"].next(generatedPassword);

        sendPortMessage(listMessageConnectorSpy, { command: "refreshGeneratedPassword", portKey });

        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuGeneratedPassword",
          generatedPassword: "generated-password",
          refreshPassword: true,
        });
      });

      it("adds the refreshed password to generator history", async () => {
        sendPortMessage(listMessageConnectorSpy, { command: "refreshGeneratedPassword", portKey });
        await flushPromises();

        expect(generatorHistoryService.track).toHaveBeenCalledWith(
          mockUserId,
          generatedPassword,
          "password",
          expect.any(Date),
        );
      });
    });

    describe("generator options", () => {
      // A stand-in for the stored generator settings: a subject that keeps what it is given.
      const stored = new BehaviorSubject<any>({
        length: 14,
        uppercase: true,
        lowercase: true,
        number: true,
        special: false,
        minNumber: 1,
        minSpecial: 0,
      });
      const settingsSubject = {
        withConstraints$: stored.pipe(
          map((state) => ({ state, constraints: { length: { min: 5, max: 128 } } })),
        ),
        next: jest.fn((value) => stored.next(value)),
      };

      beforeEach(() => {
        settingsSubject.next.mockClear();
        stored.next({
          length: 14,
          uppercase: true,
          lowercase: true,
          number: true,
          special: false,
          minNumber: 1,
          minSpecial: 0,
        });
        generatorService.preferredAlgorithm$.mockReturnValue(
          of({ id: BuiltIn.password.id, capabilities: { autogenerate: true } } as any),
        );
        generatorService.settings.mockReturnValue(settingsSubject as any);
      });

      it("sends the stored password generator options to the list", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "getInlineMenuGeneratorOptions",
          portKey,
        });
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuGeneratorOptions",
          generatorOptions: {
            length: 14,
            uppercase: true,
            lowercase: true,
            number: true,
            special: false,
            lengthMin: 5,
            lengthMax: 128,
          },
        });
      });

      it("sends no options when the user's generator is not the password generator", async () => {
        generatorService.preferredAlgorithm$.mockReturnValue(
          of({ id: BuiltIn.passphrase.id, capabilities: { autogenerate: true } } as any),
        );

        sendPortMessage(listMessageConnectorSpy, {
          command: "getInlineMenuGeneratorOptions",
          portKey,
        });
        await flushPromises();

        expect(listPortSpy.postMessage).toHaveBeenCalledWith({
          command: "updateAutofillInlineMenuGeneratorOptions",
          generatorOptions: null,
        });
      });

      it("saves changed options, clamped to the policy, then generates a new password", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "setInlineMenuGeneratorOptions",
          generatorOptions: { special: true, length: 500 },
          portKey,
        });
        await flushPromises();

        expect(settingsSubject.next).toHaveBeenCalledWith(
          expect.objectContaining({ special: true, minSpecial: 1, length: 128 }),
        );
        expect(generatorService.generate$).toHaveBeenCalled();
        expect(listPortSpy.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            command: "updateAutofillInlineMenuGeneratedPassword",
            refreshPassword: true,
          }),
        );
      });

      it("never saves a password with no kind of character", async () => {
        sendPortMessage(listMessageConnectorSpy, {
          command: "setInlineMenuGeneratorOptions",
          generatorOptions: { uppercase: false, lowercase: false, number: false, special: false },
          portKey,
        });
        await flushPromises();

        expect(settingsSubject.next).toHaveBeenCalledWith(
          expect.objectContaining({ lowercase: true, number: false, minNumber: 0 }),
        );
      });
    });

    describe("fillGeneratedPassword", () => {
      const focusedFieldData = createFocusedFieldDataMock({
        inlineMenuFillType: InlineMenuFillTypes.PasswordGeneration,
      });

      beforeEach(() => {
        globalThis.structuredClone = jest.fn((value) => value);
        sendMockExtensionMessage(
          {
            command: "updateFocusedFieldData",
            focusedFieldData,
          },
          sender,
        );
        overlayBackground["credential$"].next(generatedPassword);
        overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([
          [sender.frameId, createPageDetailMock()],
        ]);
      });

      describe("skipping filling the generated password", () => {
        it("skips filling when the password has not been created", () => {
          overlayBackground["credential$"].next(null);

          sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("skips filling when the page details for the tab are not set", () => {
          overlayBackground["pageDetailsForTab"][sender.tab.id] = undefined;

          sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });

        it("skips filling when the page details for the tab does not contain a value", () => {
          overlayBackground["pageDetailsForTab"][sender.tab.id] = new Map([]);

          sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });

          expect(autofillOrchestrator.fillCipher).not.toHaveBeenCalled();
        });
      });

      it("sends a message to the tab to store modify login change when a password is generated", async () => {
        jest.useFakeTimers();

        sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });

        await flushPromises();
        jest.advanceTimersByTime(400);
        await flushPromises();

        expect(tabsSendMessageSpy.mock.lastCall[1].command).toBe("generatedPasswordModifyLogin");
      });

      it("filters the page details to only include the new password fields before filling", async () => {
        sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });
        await flushPromises();

        expect(autofillOrchestrator.fillCipher).toHaveBeenCalledWith({
          tab: sender.tab,
          cipher: expect.any(Object),
          pageDetails: [overlayBackground["pageDetailsForTab"][sender.tab.id].get(sender.frameId)],
          fillNewPassword: true,
          allowTotpAutofill: false,
          focusedFieldForm: undefined,
          focusedFieldOpid: undefined,
          inlineMenuFillType: InlineMenuFillTypes.PasswordGeneration,
        });
      });

      it("keeps targeted newPassword fields that would fail the heuristic isNewPasswordField check", async () => {
        const newPasswordField = createAutofillFieldMock({
          opid: "targeted_field_0_newPassword_0",
          type: "password",
          htmlName: "newPassword",
          targeted: true,
          fieldQualifier: "newPassword",
        });
        // `confirmPassword` is one token, so the keyword "confirm password" (with a space)
        // misses it via the heuristic; the targeted flag must override that.
        const confirmPasswordField = createAutofillFieldMock({
          opid: "targeted_field_0_newPassword_1",
          type: "password",
          htmlName: "confirmPassword",
          targeted: true,
          fieldQualifier: "newPassword",
        });
        const pageDetail = createPageDetailMock({
          details: createAutofillPageDetailsMock({
            fields: [newPasswordField, confirmPasswordField],
          }),
        });
        overlayBackground["pageDetailsForTab"][sender.tab!.id!]!.set(sender.frameId!, pageDetail);

        sendPortMessage(listMessageConnectorSpy, { command: "fillGeneratedPassword", portKey });
        await flushPromises();

        const passedPageDetails = (autofillOrchestrator.fillCipher as jest.Mock).mock.calls[0][0]
          .pageDetails;
        const filteredOpids = passedPageDetails[0].details.fields
          .map((f: { opid: string }) => f.opid)
          .sort();
        expect(filteredOpids).toEqual([
          "targeted_field_0_newPassword_0",
          "targeted_field_0_newPassword_1",
        ]);
      });
    });
  });

  describe("handle web navigation on committed events", () => {
    describe("navigation event occurs in the top frame of the tab", () => {
      it("removes the collected page details", async () => {
        const sender = mock<chrome.webNavigation.WebNavigationFramedCallbackDetails>({
          tabId: 1,
          frameId: 0,
        });
        overlayBackground["pageDetailsForTab"][sender.tabId] = new Map([
          [sender.frameId, createPageDetailMock()],
        ]);

        triggerWebNavigationOnCommittedEvent(sender);
        await flushPromises();

        expect(overlayBackground["pageDetailsForTab"][sender.tabId]).toBe(undefined);
      });

      it("clears the sub frames associated with the tab", () => {
        const sender = mock<chrome.webNavigation.WebNavigationFramedCallbackDetails>({
          tabId: 1,
          frameId: 0,
        });
        const subFrameId = 10;
        overlayBackground["subFrameOffsetsForTab"][sender.tabId] = new Map([
          [subFrameId, mock<SubFrameOffsetData>()],
        ]);

        triggerWebNavigationOnCommittedEvent(sender);

        expect(overlayBackground["subFrameOffsetsForTab"][sender.tabId]).toBe(undefined);
      });
    });

    describe("navigation event occurs within sub frame", () => {
      it("clears the sub frame offsets for the current frame", () => {
        const sender = mock<chrome.webNavigation.WebNavigationFramedCallbackDetails>({
          tabId: 1,
          frameId: 1,
        });
        overlayBackground["subFrameOffsetsForTab"][sender.tabId] = new Map([
          [sender.frameId, mock<SubFrameOffsetData>()],
        ]);

        triggerWebNavigationOnCommittedEvent(sender);

        expect(overlayBackground["subFrameOffsetsForTab"][sender.tabId].get(sender.frameId)).toBe(
          undefined,
        );
      });
    });
  });

  describe("handle port onConnect", () => {
    it("skips setting up the overlay port if the port connection is not for an overlay element", async () => {
      const port = createPortSpyMock("not-an-overlay-element");

      triggerPortOnConnectEvent(port);
      await flushPromises();

      expect(port.onMessage.addListener).not.toHaveBeenCalled();
      expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("generates a random 12 character string used to validate port messages from the tab", async () => {
      const port = createPortSpyMock(AutofillOverlayPort.Button);
      overlayBackground["inlineMenuButtonPort"] = port;

      triggerPortOnConnectEvent(port);
      await flushPromises();

      expect(portKeyForTabSpy[port.sender.tab.id]).toHaveLength(12);
    });

    it("stores an existing overlay port so that it can be disconnected at a later time", async () => {
      overlayBackground["inlineMenuButtonPort"] = mock<chrome.runtime.Port>();

      await initOverlayElementPorts({ initList: false, initButton: true });
      await flushPromises();

      expect(overlayBackground["expiredPorts"].length).toBe(1);
    });

    it("generates a password for the password generator view", async () => {
      activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
      const focusedFieldData = createFocusedFieldDataMock({
        inlineMenuFillType: CipherType.Login,
        accountCreationFieldType: InlineMenuAccountCreationFieldType.Password,
      });
      const sender = mock<chrome.runtime.MessageSender>({
        tab: createChromeTabMock({ id: 1 }),
        frameId: 0,
      });
      sendMockExtensionMessage({ command: "updateFocusedFieldData", focusedFieldData }, sender);

      await initOverlayElementPorts();
      await flushPromises();

      expect(generatorService.generate$).toHaveBeenCalled();
    });
  });

  describe("credential pipeline history tracking", () => {
    it("tracks history for InlineMenuInit-sourced credentials", async () => {
      await flushPromises();

      overlayBackground["requestGeneratedPassword$"].next({
        source: PasswordGenerateRequestSource.InlineMenuInit,
        type: "password",
      } as any);
      await flushPromises();

      expect(generatorHistoryService.track).toHaveBeenCalledWith(
        mockUserId,
        generatedPassword,
        "password",
        expect.any(Date),
      );
    });

    it("tracks history for InlineMenu-sourced credentials", async () => {
      await flushPromises();

      overlayBackground["requestGeneratedPassword$"].next({
        source: PasswordGenerateRequestSource.InlineMenu,
        type: "password",
      } as any);
      await flushPromises();

      expect(generatorHistoryService.track).toHaveBeenCalledWith(
        mockUserId,
        generatedPassword,
        "password",
        expect.any(Date),
      );
    });
  });

  describe("handle overlay element port onMessage", () => {
    let sender: chrome.runtime.MessageSender;
    const portKey = "inlineMenuListPort";

    beforeEach(async () => {
      sender = mock<chrome.runtime.MessageSender>({ tab: { id: 1 } });
      portKeyForTabSpy[sender.tab.id] = portKey;
      activeAccountStatusMock$.next(AuthenticationStatus.Unlocked);
      await initOverlayElementPorts();
      listMessageConnectorSpy.sender = sender;
      openUnlockPopoutSpy.mockImplementation();
    });

    it("ignores messages that do not contain a valid portKey", async () => {
      triggerPortOnMessageEvent(buttonMessageConnectorSpy, {
        command: "autofillInlineMenuBlurred",
      });
      await flushPromises();

      expect(listPortSpy.postMessage).not.toHaveBeenCalledWith({
        command: "checkAutofillInlineMenuListFocused",
      });
    });

    it("ignores messages from ports that are not listened to", () => {
      triggerPortOnMessageEvent(buttonPortSpy, {
        command: "autofillInlineMenuBlurred",
        portKey,
      });

      expect(listPortSpy.postMessage).not.toHaveBeenCalledWith({
        command: "checkAutofillInlineMenuListFocused",
      });
    });
  });

  describe("handle port onDisconnect", () => {
    it("sets the disconnected port to a `null` value", async () => {
      await initOverlayElementPorts();

      triggerPortOnDisconnectEvent(buttonPortSpy);
      triggerPortOnDisconnectEvent(listPortSpy);
      await flushPromises();

      expect(overlayBackground["inlineMenuListPort"]).toBeNull();
      expect(overlayBackground["inlineMenuButtonPort"]).toBeNull();
    });
  });
});
