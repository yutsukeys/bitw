// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { filter, firstValueFrom, map, mergeMap } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { AutofillOverlayVisibility, ExtensionCommand } from "@bitwarden/common/autofill/constants";
import { AutofillSettingsServiceAbstraction } from "@bitwarden/common/autofill/services/autofill-settings.service";
import { BillingAccountProfileStateService } from "@bitwarden/common/billing/abstractions/account/billing-account-profile-state.service";
import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import {
  IntraprocessMessageSender,
  MessageListener,
  isExternalMessage,
} from "@bitwarden/common/platform/messaging";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherRepromptType, CipherType } from "@bitwarden/common/vault/enums";
import { VaultMessages } from "@bitwarden/common/vault/enums/vault-messages.enum";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import type { CardSecrets } from "@bitwarden/common/vault/second-password";
import { BiometricsCommands } from "@bitwarden/key-management";
import { LockService, LockSource } from "@bitwarden/unlock";

// FIXME (PM-22628): Popup imports are forbidden in background
// eslint-disable-next-line no-restricted-imports
import {
  closeUnlockPopout,
  openTwoFactorAuthWebAuthnPopout,
} from "../auth/popup/utils/auth-popout-window";
import {
  ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS,
  LockedVaultPendingNotificationsData,
  RETRY_SENDER,
  RETRY_WHEN_UNLOCK_COMPLETED,
} from "../autofill/background/abstractions/notification.background";
import {
  FillAssistEventReceiver,
  isFillAssistEvent,
} from "../autofill/background/fill-assist-event-receiver";
import { isDefaultPasswordManagerPromptFeatureEnabled } from "../autofill/default-password-manager-prompt-feature.util";
import { DefaultPasswordManagerPromptStateAccessor } from "../autofill/default-password-manager-prompt-state.accessor";
import { completePendingDefaultPasswordManagerApply } from "../autofill/default-password-manager-session.util";
import { AutofillMessageCommand } from "../autofill/enums/autofill-message.enums";
import { AutofillOutcome } from "../autofill/enums/autofill-outcome.enum";
import {
  AUTOFILL_DENIED,
  AutofillOrchestrator,
  didFillOccur,
  shouldAutoCopyTotp,
} from "../autofill/orchestration";
import { AutofillLifecycleService } from "../autofill/services/abstractions/autofill-lifecycle.service";
import {
  AutoFillOptions,
  AutofillService,
} from "../autofill/services/abstractions/autofill.service";
import { CipherUse } from "../autofill/services/abstractions/fill-cipher-policy";
import { FORCE_TARGETING_RULES_UPDATE_COMMAND } from "../autofill/services/targeting-rules-data.service";
import { cardFillNeedsSecondPassword } from "../autofill/utils/locked-card";
import { getSubFrameUrlVariations } from "../autofill/utils/url-variations";
import { BrowserApi } from "../platform/browser/browser-api";
import BrowserPopupUtils from "../platform/browser/browser-popup-utils";
import { BrowserEnvironmentService } from "../platform/services/browser-environment.service";
import BrowserInitialInstallService from "../platform/services/browser-initial-install.service";
import { BrowserPlatformUtilsService } from "../platform/services/platform-utils/browser-platform-utils.service";
import { isValidVaultReferrer } from "../platform/utils/valid-vault-referrer";
import { getWebExtSender } from "../platform/utils/web-ext-sender";
import { cardLocks } from "../vault/card-lock";
import { GET_CIPHER_LIST_VIEWS } from "../vault/services/foreground-cipher.service";

import MainBackground from "./main.background";

export default class RuntimeBackground {
  private onInstalledReason: string = null;
  private lockedVaultPendingNotifications: LockedVaultPendingNotificationsData[] = [];

  constructor(
    private main: MainBackground,
    private autofillService: AutofillService,
    private platformUtilsService: BrowserPlatformUtilsService,
    private autofillSettingsService: AutofillSettingsServiceAbstraction,
    private environmentService: BrowserEnvironmentService,
    private messagingService: MessagingService,
    private logService: LogService,
    private configService: ConfigService,
    private messageListener: MessageListener,
    private accountService: AccountService,
    private readonly lockService: LockService,
    private billingAccountProfileStateService: BillingAccountProfileStateService,
    private browserInitialInstallService: BrowserInitialInstallService,
    private autofillLifecycleService: AutofillLifecycleService,
    private defaultPasswordManagerPromptStateAccessor: DefaultPasswordManagerPromptStateAccessor,
    private autofillOrchestrator: AutofillOrchestrator,
    private intraprocessMessageSender: IntraprocessMessageSender,
    private fillAssistEventReceiver: FillAssistEventReceiver,
  ) {
    // onInstalled listener must be wired up before anything else, so we do it in the ctor
    chrome.runtime.onInstalled.addListener((details: any) => {
      this.onInstalledReason = details.reason;
    });

    const onPrivacyPermissionAdded = (
      permissions: chrome.permissions.Permissions | browser.permissions.Permissions,
    ) => {
      void this.handleSetBitwardenAsDefaultPasswordManager(permissions);
    };

    if (BrowserApi.isWebExtensionsApi && browser?.permissions?.onAdded) {
      browser.permissions.onAdded.addListener(onPrivacyPermissionAdded);
    } else if (chrome?.permissions?.onAdded) {
      chrome.permissions.onAdded.addListener(onPrivacyPermissionAdded);
    }
  }

  async init() {
    if (!chrome.runtime) {
      return;
    }

    await this.checkOnInstalled();

    const backgroundMessageListener = (
      msg: any,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response: any) => void,
    ) => {
      const messagesWithResponse = [
        BiometricsCommands.AuthenticateWithBiometrics,
        BiometricsCommands.GetBiometricsStatus,
        BiometricsCommands.UnlockWithBiometricsForUser,
        BiometricsCommands.GetBiometricsStatusForUser,
        BiometricsCommands.CanEnableBiometricUnlock,
        "getUserPremiumStatus",
        "getUrlAutofillTargetingRules",
        "collectPageDetailsForPopup",
        "fillCipherForPopup",
        "getBitwardenAutofillAttributeSettings",
        VaultMessages.checkBwInstalled,
        GET_CIPHER_LIST_VIEWS,
        "vaultPreview",
      ];

      if (messagesWithResponse.includes(msg.command)) {
        this.processMessageWithSender(msg, sender).then(
          (value) => sendResponse({ result: value }),
          (error) => sendResponse({ error: { ...error, message: error.message } }),
        );
        return true;
      }

      void this.processMessageWithSender(msg, sender).catch((err) =>
        this.logService.error(
          `Error while processing message in RuntimeBackground '${msg?.command}'.`,
          err,
        ),
      );
      return false;
    };

    this.messageListener.allMessages$
      .pipe(
        mergeMap(async (message: any) => {
          try {
            await this.processMessage(message);
          } catch (err) {
            this.logService.error(err);
          }
        }),
      )
      .subscribe();

    // For messages that require the full on message interface
    BrowserApi.messageListener("runtime.background", backgroundMessageListener);
  }

  /**
   * Fills the tab for a popup that has already closed, then copies the verification code and
   * records the use, as the popup does when it stays open for the fill.
   *
   * Only called from the `fillCipherForPopup` handler, behind its checks.
   */
  private async fillForClosedPopup(
    tab: chrome.tabs.Tab,
    cipher: CipherView,
    userId: UserId,
    options?: Pick<AutoFillOptions, "lockedCardValues" | "lockedCardUserId">,
  ): Promise<void> {
    try {
      // eslint-disable-next-line no-restricted-syntax
      const result = await this.autofillOrchestrator.unsafeAutofillTabWithCipher(
        tab,
        cipher,
        options,
      );
      if (!didFillOccur(result)) {
        return;
      }
      if (shouldAutoCopyTotp(result)) {
        this.platformUtilsService.copyToClipboard(result.totp);
      }
      if (result.outcome === AutofillOutcome.Filled) {
        await this.main.cipherService.updateLastUsedDate(cipher.id, userId);
      }
    } catch (e: unknown) {
      this.logService.error(e);
    }
  }

  // Messages that need the chrome sender and send back a response need to be registered in this method.
  async processMessageWithSender(msg: any, sender: chrome.runtime.MessageSender) {
    switch (msg.command) {
      case "triggerAutofillScriptInjection":
        await this.autofillService.injectAutofillScripts(sender.tab, sender.frameId);
        break;
      case "bgCollectPageDetails":
        await this.autofillOrchestrator.collectPageDetails(sender.tab, sender.frameId);
        break;
      case "collectPageDetailsForPopup": {
        // The popup runs in the foreground and cannot call the background orchestrator directly, so
        // it round-trips here.
        if (!BrowserApi.senderIsInternal(sender, this.logService)) {
          return [];
        }
        const targetTab = await BrowserApi.getTab(msg.tabId);
        if (targetTab == null) {
          return [];
        }
        return await this.autofillOrchestrator.collectPageDetails(targetTab);
      }
      case "vaultPreview": {
        // The preview holds names and usernames from the vault, so only extension pages get it.
        if (!BrowserApi.senderIsInternal(sender, this.logService)) {
          return { show: false };
        }
        return await this.main.vaultPreviewBackground.handle(msg);
      }
      case GET_CIPHER_LIST_VIEWS: {
        // The list views are decrypted vault data, so only extension pages get them.
        if (!BrowserApi.senderIsInternal(sender, this.logService)) {
          return [];
        }
        return await firstValueFrom(
          this.main.cipherService
            .cipherListViewsIncludingRestricted$(msg.userId)
            .pipe(filter((views) => views != null)),
        );
      }
      case "fillCipherForPopup": {
        // The popup keeps the reprompt and TOTP copy in the foreground but dispatches the fill here.
        // Re-fetch by id. Only a first-use preview may return to the internal popup.
        if (!BrowserApi.senderIsInternal(sender, this.logService)) {
          return AUTOFILL_DENIED;
        }
        // Rehydrate tab information; assert URL hasn't changed to verify message integrity
        const targetTab = await BrowserApi.getTab(msg.tabId);
        if (targetTab == null || targetTab.url !== msg.tabUrl) {
          return AUTOFILL_DENIED;
        }
        const activeUserId = await firstValueFrom(
          this.accountService.activeAccount$.pipe(map((account) => account?.id)),
        );
        if (activeUserId == null) {
          return AUTOFILL_DENIED;
        }
        const [cipher] = await this.main.fillCipherPolicy.ciphersForIds(
          activeUserId,
          [msg.cipherId],
          CipherUse.UserFill,
        );
        if (cipher == null) {
          return AUTOFILL_DENIED;
        }
        // The popup decides whether to ask for the master password from the copy of the item it
        // shows, which can be older than a sync that turned the re-prompt on. The item that is
        // about to be filled is checked here; the popup then asks and sends the request again.
        if (cipher.reprompt !== CipherRepromptType.None && msg.repromptChecked !== true) {
          return { repromptRequired: true };
        }
        // A card locked with the second password fills its number and code only with the values
        // the second password unlocks. They are unlocked here, used for this one fill and dropped.
        let lockedCardValues: CardSecrets | undefined;
        if (await cardFillNeedsSecondPassword(cipher, activeUserId)) {
          const password =
            typeof msg.secondPassword === "string" && msg.secondPassword
              ? msg.secondPassword
              : undefined;
          if (!password && !cardLocks.memory.remembered) {
            return { secondPasswordRequired: true };
          }
          try {
            const opened = await cardLocks.open(
              cipher,
              activeUserId,
              password,
              this.main.cipherService,
            );
            if (!opened) {
              return password ? { secondPasswordRejected: true } : { secondPasswordRequired: true };
            }
            if (opened.confirm) {
              const check = opened.confirm.check + ":" + opened.confirm.snapshot;
              if (msg.confirmCheck !== check) {
                return { verifyCard: opened.values, check, stale: opened.stale };
              }
              await cardLocks.update(activeUserId, { [cipher.id]: "locked" }, opened.confirm);
            }
            lockedCardValues = opened.values;
          } catch {
            return AUTOFILL_DENIED;
          }
        }
        const fillOptions = lockedCardValues
          ? { lockedCardValues, lockedCardUserId: activeUserId }
          : undefined;
        // The only sender of `fillCipherForPopup` is an extension page, as confirmed by the
        // `BrowserApi.senderIsInternal(sender)` guard above, so this is never reachable from a
        // content-script-placed message.
        if (msg.finishInBackground === true) {
          // The popup closes on this answer instead of waiting for the page to be filled, so what
          // it would do after the fill is done here.
          void this.fillForClosedPopup(targetTab, cipher, activeUserId, fillOptions);
          return { accepted: true };
        }
        // eslint-disable-next-line no-restricted-syntax
        return await this.autofillOrchestrator.unsafeAutofillTabWithCipher(
          targetTab,
          cipher,
          fillOptions,
        );
      }
      case AutofillMessageCommand.collectPageDetailsResponse: {
        // FIXME (PM-44218): remove this case once `browser-interactions-testing` triggers autofill
        // through the `MainBackground` command seam rather than a synthetic message.
        //
        // Every collect lands here: each frame echoes a response tagged with the sender that asked
        // for it, and those fall through the switch below. Only the command senders route onward, a
        // testing affordance that exercises autofill decoupled from any input method. Production
        // autofill reaches the orchestrator directly from `commands.background` and the context menu.
        if (sender.tab == null) {
          break;
        }
        switch (msg.sender) {
          case ExtensionCommand.AutofillCommand:
            this.autofillOrchestrator.autofillActiveTabFromCommand(sender.tab);
            break;
          case ExtensionCommand.AutofillCard:
            this.autofillOrchestrator.autofillActiveTabForCipherType(sender.tab, CipherType.Card);
            break;
          case ExtensionCommand.AutofillIdentity:
            this.autofillOrchestrator.autofillActiveTabForCipherType(
              sender.tab,
              CipherType.Identity,
            );
            break;
          default:
            break;
        }
        break;
      }
      case AutofillMessageCommand.pageTransitionDetected: {
        // A page-lifecycle monitor reports a transition as a fact. The service
        // buffers it against monitoring state and `AutofillOrchestrator` decides whether
        // it warrants a collection.
        //
        // The frame's live URL is reported because a same-document navigation leaves
        // `sender.url` pinned to the URL the frame was committed at.
        const frameUrl = await BrowserApi.getSenderFrameUrl(sender);
        this.autofillLifecycleService.reportPageTransition(sender.tab, sender.frameId, frameUrl);
        break;
      }
      case BiometricsCommands.AuthenticateWithBiometrics: {
        return await this.main.biometricsService.authenticateWithBiometrics();
      }
      case BiometricsCommands.GetBiometricsStatus: {
        return await this.main.biometricsService.getBiometricsStatus();
      }
      case BiometricsCommands.UnlockWithBiometricsForUser: {
        return await this.main.biometricsService.unlockWithBiometricsForUser(msg.userId);
      }
      case BiometricsCommands.GetBiometricsStatusForUser: {
        return await this.main.biometricsService.getBiometricsStatusForUser(msg.userId);
      }
      case BiometricsCommands.CanEnableBiometricUnlock: {
        return await this.main.biometricsService.canEnableBiometricUnlock();
      }
      case "getUserPremiumStatus": {
        const activeUserId = await firstValueFrom(
          this.accountService.activeAccount$.pipe(map((a) => a?.id)),
        );
        const result = await firstValueFrom(
          this.billingAccountProfileStateService.hasPremiumFromAnySource$(activeUserId),
        );
        return result;
      }
      case "getUrlAutofillTargetingRules": {
        // Rules are matched against the sender frame's URL rather than the tab's to minimize
        // selector collisions between frames with similar in-frame markup.
        const senderURL = await BrowserApi.getSenderFrameUrl(sender);
        const targetingRules =
          await this.main.domainSettingsService.getTargetingRulesForUrl(senderURL);
        const ruleFailureFallback = await this.configService.getFeatureFlag(
          FeatureFlag.FillAssistRuleFallback,
        );

        return { targetingRules, ruleFailureFallback };
      }
      case "getBitwardenAutofillAttributeSettings": {
        const [honorBitwardenIgnoreAttribute, honorBitwardenAutofillAttribute] = await Promise.all([
          firstValueFrom(this.autofillSettingsService.honorBitwardenIgnoreAttribute$),
          firstValueFrom(this.autofillSettingsService.honorBitwardenAutofillAttribute$),
        ]);

        return { honorBitwardenIgnoreAttribute, honorBitwardenAutofillAttribute };
      }
      case "runFillAssistHeuristicFallback": {
        // Trusted-sender gate: only the content-script emitter routes this message.
        // Content scripts carry a sender.tab; popup and options senders do not.
        // Chrome's extension model (no `externally_connectable` in the manifest) is
        // the backstop that keeps page-origin dispatches off this listener entirely.
        // The relay target is also scoped to the sender's tab, so a parent frame
        // can only reach iframes in its own tab.
        if (!sender.tab?.id) {
          return;
        }
        const iframeSrc: string | undefined = msg.iframeSrc;
        if (!iframeSrc) {
          return;
        }

        const frames = await BrowserApi.getAllFrameDetails(sender.tab.id);
        if (!frames) {
          return;
        }

        // Match the parent's `iframe.src` against the child's `frame.url` from
        // webNavigation. The variations helper tolerates normalization differences
        // (redirects, relative URLs, post-load navigation).
        const variations = getSubFrameUrlVariations(iframeSrc);
        const candidates = variations
          ? frames.filter((f) => variations.has(f.url))
          : frames.filter((f) => f.url === iframeSrc);

        if (candidates.length === 0) {
          this.logService.debug(
            `[RuntimeBackground] No frame matched iframeSrc for fill assist heuristic fallback: ${iframeSrc}`,
          );
          return;
        }

        // Drop ambiguous matches. Two frames sharing the same URL can't be
        // distinguished from `iframeSrc` alone, and picking one risks routing the
        // fallback into the wrong document.
        if (candidates.length > 1) {
          this.logService.debug(
            `[RuntimeBackground] Ambiguous frame match for fill assist heuristic fallback: ${iframeSrc}`,
          );
          return;
        }

        // The target frame may be gone by the time we send (navigation, iframe
        // removal), so .catch the rejection. No response is needed. The child runs
        // or skips the fallback based on its own state.
        await BrowserApi.tabSendMessage(
          sender.tab,
          { command: "runFillAssistHeuristicFallback", iframeSrc },
          { frameId: candidates[0].frameId },
        ).catch((error) =>
          this.logService.debug(
            `[RuntimeBackground] Failed to send runFillAssistHeuristicFallback to frame: ${(error as Error)?.message ?? error}`,
          ),
        );
        return;
      }
      case VaultMessages.checkBwInstalled: {
        const referrer =
          Utils.getHostname(sender.origin) || Utils.getHostname(sender.url) || msg.referrer;
        return await isValidVaultReferrer(this.environmentService, referrer);
      }
      case "authResult": {
        // Only the LastPass import callback uses this message. This build has no single sign-on,
        // so an SSO result (no `lastpass` flag) is ignored and its tab is left alone.
        if (!msg.lastpass) {
          return;
        }
        if (!(await isValidVaultReferrer(this.environmentService, msg.referrer))) {
          return;
        }

        this.messagingService.send("importCallbackLastPass", {
          code: msg.code,
          state: msg.state,
        });

        if (sender.tab?.id) {
          await BrowserApi.closeTab(sender.tab.id).catch((error) => {
            this.logService.error("Unable to close LastPass callback tab", error);
          });
        }
        break;
      }
    }
  }

  private async handleSetBitwardenAsDefaultPasswordManager(
    permissions: chrome.permissions.Permissions | browser.permissions.Permissions,
  ) {
    if (!(permissions.permissions as string[] | undefined)?.includes("privacy")) {
      return;
    }

    if (!(await isDefaultPasswordManagerPromptFeatureEnabled(this.configService))) {
      return;
    }

    try {
      await completePendingDefaultPasswordManagerApply();
    } catch (error) {
      this.logService.error(error);
    }
  }

  async processMessage(msg: any) {
    switch (msg.command) {
      case "fillAssistEmit": {
        // Combined tag and shape check. The guard rejects anything not tagged
        // by the chrome.runtime ingest boundary, and narrows the type so the
        // message passes through to the receiver without a cast. Handled on
        // the `allMessages$` ingest path so the external tag is applied by
        // the time this handler runs.
        if (!isFillAssistEvent(msg)) {
          this.logService.warning("Discarded malformed fillAssistEmit message.");
          return;
        }
        this.fillAssistEventReceiver.receive(msg);
        return;
      }
      case "loggedIn":
      case "unlocked": {
        let item: LockedVaultPendingNotificationsData;

        if (msg.command === "loggedIn") {
          await this.main.initOverlayAndTabsBackground();
          await this.sendBwInstalledMessageToVault();
          await this.autofillService.reloadAutofillScripts();
        }

        if (this.lockedVaultPendingNotifications?.length > 0) {
          item = this.lockedVaultPendingNotifications.pop();
          await closeUnlockPopout();
        }

        if (item) {
          const senderTab = item.commandToRetry?.[RETRY_SENDER]?.tab;
          // No tab means nothing to focus
          if (senderTab) {
            await BrowserApi.focusWindow(senderTab.windowId);
            await BrowserApi.focusTab(senderTab.id);
          }

          // Dispatched intraprocess, so the retained command reaches the background consumers
          // without being serialized out to the sender tab and read back.
          //
          // The intraprocess subject does not replay, so every consumer must already be
          // subscribed when this runs. The `awaits` on the `loggedIn` command ensure these
          // subscriptions are active when `RETRY_WHEN_UNLOCK_COMPLETED` is sent.
          //
          // FIXME: That precondition is non-local — nothing here enforces the bootstrap order it
          // depends on. Awaiting `initOverlayAndTabsBackground()` unconditionally in this branch
          // would make the construction unconditional rather than conventional, but it would
          // also build the overlay on unlock in states where today it stays unbuilt (the call
          // early-returns when logged out), so it was left out of a security-only change.
          this.intraprocessMessageSender.send(RETRY_WHEN_UNLOCK_COMPLETED, { data: item });
        }

        // @TODO The underlying cause exists within `cipherService.getAllDecrypted` via
        // `getAllDecryptedForUrl` and is anticipated to be refactored.
        await this.main.refreshMenu(false);

        await this.autofillService.setAutoFillOnPageLoadOrgPolicy();
        break;
      }
      case ADD_TO_LOCKED_VAULT_PENDING_NOTIFICATIONS.command:
        // The payload names the tab that will receive the retried autofill, so it is only
        // honoured when the background authored it. A copy that arrived over
        // `chrome.runtime.onMessage` is tagged external at ingest and dropped here.
        if (!isExternalMessage(msg)) {
          this.lockedVaultPendingNotifications.push(msg.data);
        }
        break;
      case "abandonAutofillPendingNotifications":
        // Deliberately ungated, unlike the enqueue above: discarding the queue grants nothing,
        // so the worst an external copy can do is drop a retry the user would have to redo.
        this.lockedVaultPendingNotifications = [];
        break;
      case "lockVault":
        await this.lockService.lock(msg.userId, LockSource.Manual);
        break;
      case "lockAll":
        {
          await this.lockService.lockAll(msg.source);
          this.messagingService.send("lockAllFinished", { requestId: msg.requestId });
        }
        break;
      case "lockUser":
        {
          await this.lockService.lock(msg.userId, msg.source);
          this.messagingService.send("lockUserFinished", {
            requestId: msg.requestId,
          });
        }
        break;
      case "logout":
        await this.main.logout(msg.logoutReason, msg.userId);
        break;
      case "syncCompleted":
        if (msg.successfully) {
          await this.configService.ensureConfigFetched();
          await this.autofillService.setAutoFillOnPageLoadOrgPolicy();
        }
        break;
      case FORCE_TARGETING_RULES_UPDATE_COMMAND:
        this.main.targetingRulesDataService.forceUpdate();
        break;
      case "openPopup":
        await this.executeMessageActionOrOpenPopup(msg, this.openPopup.bind(this));
        break;
      case VaultMessages.OpenAtRiskPasswords: {
        await this.executeMessageActionOrOpenPopup(
          msg,
          this.main.openAtRisksPasswordsPage.bind(this),
        );
        this.announcePopupOpen();
        break;
      }
      case VaultMessages.OpenBrowserExtensionToUrl: {
        await this.executeMessageActionOrOpenPopup(
          msg,
          this.main.openTheExtensionToPage.bind(this, msg.url),
        );
        this.announcePopupOpen();
        break;
      }
      case "bgUpdateContextMenu":
        await this.main.refreshMenu();
        break;
      case "bgReseedStorage": {
        await this.main.reseedStorage();
        break;
      }
      case "webAuthnResult": {
        if (!(await isValidVaultReferrer(this.environmentService, msg.referrer))) {
          return;
        }

        await openTwoFactorAuthWebAuthnPopout(msg);
        break;
      }
      case "reloadPopup":
        if (isExternalMessage(msg)) {
          this.messagingService.send("reloadPopup");
        }
        break;
      case "emailVerificationRequired":
        this.messagingService.send("showDialog", {
          title: { key: "emailVerificationRequired" },
          content: { key: "emailVerificationRequiredDesc" },
          acceptButtonText: { key: "ok" },
          cancelButtonText: null,
          type: "info",
        });
        break;
      case "getClickedElementResponse":
        this.platformUtilsService.copyToClipboard(msg.identifier);
        break;
      case "switchAccount": {
        await this.main.switchAccount(msg.userId);
        break;
      }
      case "clearClipboard": {
        await this.main.clearClipboard(msg.clipboardValue, msg.timeoutMs);
        break;
      }
      case "reloadExtension": {
        // Close any open popups first so the runtime reload doesn't strand them with an
        // invalidated context. The popup closes itself upon receiving this message; poll to
        // confirm before reloading. Unlike process reload (which is skipped while the vault is
        // unlocked), this reload must always run — e.g. to register the native messaging host
        // after the nativeMessaging permission is granted from the unlocked settings page.
        await BrowserPopupUtils.waitForAllPopupsClose();
        BrowserApi.reloadExtension();
        break;
      }
    }
  }

  /**
   * For messages that can originate from a vault host page or extension, validate referrer or external
   *
   * @param message
   * @returns true if message fails validation
   */
  private async executeMessageActionOrOpenPopup(
    message: Record<PropertyKey, unknown>,
    messageAction: () => Promise<void>,
  ): Promise<boolean> {
    const hasAccounts = await firstValueFrom(
      this.accountService.accounts$.pipe(map((a) => Object.keys(a).length > 0)),
    );

    // When there are no accounts associated with the extension, only allow opening the popup
    if (!hasAccounts) {
      await this.openPopup();
      return;
    }

    const referrerIsKnownVault = await isValidVaultReferrer(
      this.environmentService,
      Utils.getHostname(getWebExtSender(message)?.origin),
    );

    // When the referrer is not a known vault and the message is external, reject the message
    if (!referrerIsKnownVault && isExternalMessage(message)) {
      return;
    }

    await messageAction();
  }

  private async checkOnInstalled() {
    setTimeout(async () => {
      void this.autofillService.loadAutofillScriptsOnInstall();

      if (this.onInstalledReason != null) {
        if (this.onInstalledReason === "install") {
          if (await isDefaultPasswordManagerPromptFeatureEnabled(this.configService)) {
            await this.defaultPasswordManagerPromptStateAccessor.markFreshInstallEligible();
          }

          // No welcome / marketing tab is opened on install in this build.
          if (!(await firstValueFrom(this.browserInitialInstallService.extensionInstalled$))) {
            await this.autofillSettingsService.setInlineMenuVisibility(
              AutofillOverlayVisibility.OnFieldFocus,
            );

            if (await this.environmentService.hasManagedEnvironment()) {
              await this.environmentService.setUrlsToManagedEnvironment();
            }
            await this.browserInitialInstallService.setExtensionInstalled(true);
          }
        }

        this.onInstalledReason = null;
      }
    }, 100);
  }

  /** Returns the browser tabs that have the web vault open */
  private async getBwTabs() {
    const env = await firstValueFrom(this.environmentService.environment$);
    const vaultUrl = env.getWebVaultUrl();
    const urlObj = new URL(vaultUrl);

    return await BrowserApi.tabsQuery({ url: `${urlObj.href}*` });
  }

  /**
   * Opens the popup.
   *
   * @deprecated Migrating to the browser actions service.
   */
  private async openPopup() {
    await this.main.openPopup();
  }

  async sendBwInstalledMessageToVault() {
    try {
      const tabs = await this.getBwTabs();

      if (!tabs?.length) {
        return;
      }

      for (const tab of tabs) {
        await BrowserApi.executeScriptInTab(tab.id, {
          file: "content/send-on-installed-message.js",
          runAt: "document_end",
        });
      }
    } catch (e) {
      this.logService.error(`Error sending on installed message to vault: ${e}`);
    }
  }

  /** Sends a message to each tab that the popup was opened */
  private announcePopupOpen() {
    const announceToAllTabs = async () => {
      const tabs = await this.getBwTabs();
      for (const tab of tabs) {
        await BrowserApi.executeScriptInTab(tab.id, {
          file: "content/send-popup-open-message.js",
          runAt: "document_end",
        });
      }
    };

    // Poll every 200ms (up to 1s) until the popup is open, to handle browser timing differences
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts++;
      const isOpen = await this.platformUtilsService.isPopupOpen();
      if (isOpen) {
        clearInterval(interval);
        await announceToAllTabs();
      } else if (attempts >= 5) {
        clearInterval(interval);
      }
    }, 200);
  }
}
