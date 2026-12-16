// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { firstValueFrom, Subscription } from "rxjs";
import { parse } from "tldts";

import { AuthService } from "../../../auth/abstractions/auth.service";
import { AuthenticationStatus } from "../../../auth/enums/authentication-status";
import { DomainSettingsService } from "../../../autofill/services/domain-settings.service";
import { VaultSettingsService } from "../../../vault/abstractions/vault-settings/vault-settings.service";
import { ConfigService } from "../../abstractions/config/config.service";
import {
  Fido2ActiveRequestEvents,
  Fido2ActiveRequestManager,
} from "../../abstractions/fido2/fido2-active-request-manager.abstraction";
import {
  Fido2AuthenticatorError,
  Fido2AuthenticatorErrorCode,
  Fido2AuthenticatorGetAssertionParams,
  Fido2AuthenticatorGetAssertionResult,
  Fido2AuthenticatorMakeCredentialsParams,
  Fido2AuthenticatorService,
  PublicKeyCredentialDescriptor,
} from "../../abstractions/fido2/fido2-authenticator.service.abstraction";
import {
  FIDO2_IN_PAGE_PICK_DECLINED,
  Fido2InPagePick,
  Fido2InPagePicker,
  AssertCredentialParams,
  AssertCredentialResult,
  CreateCredentialParams,
  CreateCredentialResult,
  FallbackRequestedError,
  Fido2ClientService as Fido2ClientServiceAbstraction,
  PublicKeyCredentialParam,
  UserRequestedFallbackAbortReason,
} from "../../abstractions/fido2/fido2-client.service.abstraction";
import { LogService } from "../../abstractions/log.service";
import { Utils } from "../../misc/utils";
import { ScheduledTaskNames } from "../../scheduling/scheduled-task-name.enum";
import { TaskSchedulerService } from "../../scheduling/task-scheduler.service";

import { parseCredentialId } from "./credential-id-utils";
import { isValidRpId } from "./domain-utils";
import { algorithmById } from "./fido2-algorithms";
import { Fido2Utils } from "./fido2-utils";

const NoSupportedAlgorithms = "No supported key algorithms were found";

/**
 * Bitwarden implementation of the Web Authentication API as described by W3C
 * https://www.w3.org/TR/webauthn-3/#sctn-api
 *
 * It is highly recommended that the W3C specification is used a reference when reading this code.
 */
export class Fido2ClientService<
  ParentWindowReference,
> implements Fido2ClientServiceAbstraction<ParentWindowReference> {
  private timeoutAbortController: AbortController;
  private readonly TIMEOUTS = {
    NO_VERIFICATION: {
      DEFAULT: 120000,
      MIN: 30000,
      MAX: 180000,
    },
    WITH_VERIFICATION: {
      DEFAULT: 300000,
      MIN: 30000,
      MAX: 600000,
    },
  };

  /** Set by a client that can show the user's passkeys on the page that asks for one. */
  inPagePicker?: Fido2InPagePicker<ParentWindowReference>;

  constructor(
    private authenticator: Fido2AuthenticatorService<ParentWindowReference>,
    private configService: ConfigService,
    private authService: AuthService,
    private vaultSettingsService: VaultSettingsService,
    private domainSettingsService: DomainSettingsService,
    private taskSchedulerService: TaskSchedulerService,
    private requestManager: Fido2ActiveRequestManager,
    private logService?: LogService,
  ) {
    this.taskSchedulerService.registerTaskHandler(ScheduledTaskNames.fido2ClientAbortTimeout, () =>
      this.timeoutAbortController?.abort(),
    );
  }

  async isFido2FeatureEnabled(hostname: string, origin: string): Promise<boolean> {
    const isUserLoggedIn =
      (await this.authService.getAuthStatus()) !== AuthenticationStatus.LoggedOut;
    if (!isUserLoggedIn) {
      return false;
    }

    const blockedInteractionsUris = await firstValueFrom(
      this.domainSettingsService.blockedInteractionsUris$,
    );
    const isBlockedDomain = blockedInteractionsUris != null && hostname in blockedInteractionsUris;
    if (isBlockedDomain) {
      return false;
    }

    const neverDomains = await firstValueFrom(this.domainSettingsService.neverDomains$);

    const isExcludedDomain = neverDomains != null && hostname in neverDomains;
    if (isExcludedDomain) {
      return false;
    }

    const serverConfig = await firstValueFrom(this.configService.serverConfig$);
    const isOriginEqualBitwardenVault = origin === serverConfig.environment?.vault;
    if (isOriginEqualBitwardenVault) {
      return false;
    }

    return await firstValueFrom(this.vaultSettingsService.enablePasskeys$);
  }

  async createCredential(
    params: CreateCredentialParams,
    window: ParentWindowReference,
    abortController = new AbortController(),
  ): Promise<CreateCredentialResult> {
    const parsedOrigin = parse(params.origin, { allowPrivateDomains: true });

    const enableFido2VaultCredentials = await this.isFido2FeatureEnabled(
      parsedOrigin.hostname,
      params.origin,
    );

    if (!enableFido2VaultCredentials) {
      this.logService?.warning(`[Fido2Client] Fido2VaultCredential is not enabled`);
      throw new FallbackRequestedError();
    }

    if (!params.sameOriginWithAncestors) {
      this.logService?.warning(
        `[Fido2Client] Invalid 'sameOriginWithAncestors' value: ${params.sameOriginWithAncestors}`,
      );
      throw new DOMException("Invalid 'sameOriginWithAncestors' value", "NotAllowedError");
    }

    const userId = Fido2Utils.stringToArray(params.user.id);
    if (userId.byteLength < 1 || userId.byteLength > 64) {
      this.logService?.warning(
        `[Fido2Client] Invalid 'user.id' length: ${params.user.id} (${userId.byteLength})`,
      );
      throw new TypeError("Invalid 'user.id' length");
    }

    params.rp.id = params.rp.id ?? parsedOrigin.hostname;
    if (
      parsedOrigin.hostname == undefined ||
      (!params.origin.startsWith("https://") && parsedOrigin.hostname !== "localhost")
    ) {
      this.logService?.warning(`[Fido2Client] Invalid https origin: ${params.origin}`);
      throw new DOMException("'origin' is not a valid https origin", "SecurityError");
    }

    if (!(await isValidRpId(params.rp.id, params.origin))) {
      this.logService?.warning(
        `[Fido2Client] 'rp.id' cannot be used with the current origin: rp.id = ${params.rp.id}; origin = ${params.origin}`,
      );
      throw new DOMException("'rp.id' cannot be used with the current origin", "SecurityError");
    }

    let credTypesAndPubKeyAlgs: PublicKeyCredentialParam[];
    if (params.pubKeyCredParams?.length > 0) {
      // Filter out all unsupported algorithms
      credTypesAndPubKeyAlgs = params.pubKeyCredParams.filter(
        (kp) => algorithmById(kp.alg) !== undefined && kp.type === "public-key",
      );
    } else {
      // Assign default algorithms
      credTypesAndPubKeyAlgs = [
        { alg: -7, type: "public-key" },
        { alg: -257, type: "public-key" },
      ];
    }

    if (credTypesAndPubKeyAlgs.length === 0) {
      const requestedAlgorithms = credTypesAndPubKeyAlgs.map((p) => p.alg).join(", ");
      this.logService?.warning(
        `[Fido2Client] No compatible algorithms found, RP requested: ${requestedAlgorithms}`,
      );
      throw new DOMException(NoSupportedAlgorithms, "NotSupportedError");
    }

    const collectedClientData = {
      type: "webauthn.create",
      challenge: params.challenge,
      origin: params.origin,
      crossOrigin: !params.sameOriginWithAncestors,
      // tokenBinding: {} // Not currently supported
    };
    const clientDataJSON = JSON.stringify(collectedClientData);
    const clientDataJSONBytes = Utils.fromByteStringToArray(clientDataJSON);
    const clientDataHash = await crypto.subtle.digest({ name: "SHA-256" }, clientDataJSONBytes);
    const makeCredentialParams = mapToMakeCredentialParams({
      params,
      credTypesAndPubKeyAlgs,
      clientDataHash: new Uint8Array(clientDataHash),
    });

    // Set timeout before invoking authenticator
    if (abortController.signal.aborted) {
      this.logService?.info(`[Fido2Client] Aborted with AbortController`);
      throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
    }
    const timeoutSubscription = this.setAbortTimeout(
      abortController,
      makeCredentialParams.requireUserVerification,
      params.timeout,
    );

    let makeCredentialResult;
    try {
      makeCredentialResult = await this.authenticator.makeCredential(
        makeCredentialParams,
        window,
        abortController,
      );
    } catch (error) {
      if (
        abortController.signal.aborted &&
        abortController.signal.reason === UserRequestedFallbackAbortReason
      ) {
        this.logService?.info(`[Fido2Client] Aborting because user requested fallback`);
        throw new FallbackRequestedError();
      }

      if (
        error instanceof Fido2AuthenticatorError &&
        error.errorCode === Fido2AuthenticatorErrorCode.InvalidState
      ) {
        this.logService?.warning(`[Fido2Client] Unknown error: ${error}`);
        throw new DOMException("Unknown error occured.", "InvalidStateError");
      }

      // The authenticator rejects algorithms it can't create, e.g. ES384 while p384-passkeys is off.
      if (
        error instanceof Fido2AuthenticatorError &&
        error.errorCode === Fido2AuthenticatorErrorCode.NotSupported
      ) {
        throw new DOMException(NoSupportedAlgorithms, "NotSupportedError");
      }

      this.logService?.info(`[Fido2Client] Aborted by user: ${error}`);
      throw new DOMException(
        "The operation either timed out or was not allowed.",
        "NotAllowedError",
      );
    }

    if (abortController.signal.aborted) {
      this.logService?.info(`[Fido2Client] Aborted with AbortController`);
      throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
    }

    let credProps;
    if (params.extensions?.credProps) {
      credProps = {
        rk: makeCredentialParams.requireResidentKey,
      };
    }

    timeoutSubscription?.unsubscribe();

    return {
      credentialId: Fido2Utils.arrayToString(makeCredentialResult.credentialId),
      attestationObject: Fido2Utils.arrayToString(makeCredentialResult.attestationObject),
      authData: Fido2Utils.arrayToString(makeCredentialResult.authData),
      clientDataJSON: Fido2Utils.arrayToString(clientDataJSONBytes),
      publicKey: Fido2Utils.arrayToString(makeCredentialResult.publicKey),
      publicKeyAlgorithm: makeCredentialResult.publicKeyAlgorithm,
      transports: ["internal", "hybrid"],
      extensions: { credProps },
    };
  }

  async assertCredential(
    params: AssertCredentialParams,
    window: ParentWindowReference,
    abortController = new AbortController(),
  ): Promise<AssertCredentialResult> {
    const parsedOrigin = parse(params.origin, { allowPrivateDomains: true });
    const enableFido2VaultCredentials = await this.isFido2FeatureEnabled(
      parsedOrigin.hostname,
      params.origin,
    );

    if (!enableFido2VaultCredentials) {
      this.logService?.warning(`[Fido2Client] Fido2VaultCredential is not enabled`);
      throw new FallbackRequestedError();
    }

    params.rpId = params.rpId ?? parsedOrigin.hostname;

    if (
      parsedOrigin.hostname == undefined ||
      (!params.origin.startsWith("https://") && parsedOrigin.hostname !== "localhost")
    ) {
      this.logService?.warning(`[Fido2Client] Invalid https origin: ${params.origin}`);
      throw new DOMException("'origin' is not a valid https origin", "SecurityError");
    }

    if (!(await isValidRpId(params.rpId, params.origin))) {
      this.logService?.warning(
        `[Fido2Client] 'rp.id' cannot be used with the current origin: rp.id = ${params.rpId}; origin = ${params.origin}`,
      );
      throw new DOMException("'rp.id' cannot be used with the current origin", "SecurityError");
    }

    const collectedClientData = {
      type: "webauthn.get",
      challenge: params.challenge,
      origin: params.origin,
      crossOrigin: !params.sameOriginWithAncestors,
      // tokenBinding: {} // Not currently supported
    };
    const clientDataJSON = JSON.stringify(collectedClientData);
    const clientDataJSONBytes = Utils.fromByteStringToArray(clientDataJSON);

    if (params.mediation === "conditional") {
      return this.handleMediatedConditionalRequest(
        params,
        window,
        abortController,
        clientDataJSONBytes,
      );
    }

    const clientDataHash = await crypto.subtle.digest({ name: "SHA-256" }, clientDataJSONBytes);
    if (
      params.allowedCredentials.length > 0 &&
      params.allowedCredentials.every(
        (c) =>
          c.transports != null && c.transports.length > 0 && !c.transports.includes("internal"),
      )
    ) {
      // Spec reference: https://www.w3.org/TR/webauthn-3/#sctn-discover-from-external-source step 20.
      // The spec says the client should determine if "no authenticator will become available" by
      // examining transports. Since Bitwarden is an internal-only authenticator, if all
      // allowCredentials entries specify only non-internal transports, we cannot satisfy the
      // request. We throw FallbackRequestedError (instead of the spec's NotAllowedError) to let
      // the browser's native WebAuthn handler contact the hardware authenticator.
      this.logService?.info(
        `[Fido2Client] All allowCredentials entries specify non-internal transports only — falling back to browser.`,
      );
      throw new FallbackRequestedError();
    }

    if (abortController.signal.aborted) {
      throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
    }
    const timeoutSubscription = this.setAbortTimeout(
      abortController,
      requiresUserVerification(params),
      params.timeout,
    );
    try {
      const picked = await this.pickInPage(params, window, abortController);
      if (abortController.signal.aborted) {
        throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
      }
      if (picked === FIDO2_IN_PAGE_PICK_DECLINED) {
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      }
      if (picked !== undefined) {
        params.allowedCredentials = [{ id: encodeCredentialId(picked.credentialId) }];
      }
      const getAssertionParams = mapToGetAssertionParams({
        params,
        clientDataHash,
        assumeUserPresence: picked !== undefined,
        masterPasswordVerified: picked?.masterPasswordVerified === true,
      });
      let getAssertionResult;
      try {
        getAssertionResult = await this.authenticator.getAssertion(
          getAssertionParams,
          window,
          abortController,
        );
      } catch (error) {
        if (
          abortController.signal.aborted &&
          abortController.signal.reason === UserRequestedFallbackAbortReason
        ) {
          this.logService?.info(`[Fido2Client] Aborting because user requested fallback`);
          throw new FallbackRequestedError();
        }

        if (
          error instanceof Fido2AuthenticatorError &&
          error.errorCode === Fido2AuthenticatorErrorCode.InvalidState
        ) {
          this.logService?.warning(`[Fido2Client] Unknown error: ${error}`);
          throw new DOMException("Unknown error occured.", "InvalidStateError");
        }

        this.logService?.info(`[Fido2Client] Aborted by user: ${error}`);
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      }

      if (abortController.signal.aborted) {
        this.logService?.info(`[Fido2Client] Aborted with AbortController`);
        throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
      }

      return this.generateAssertCredentialResult(getAssertionResult, clientDataJSONBytes);
    } finally {
      timeoutSubscription?.unsubscribe();
    }
  }

  /**
   * Offers the user their passkeys for this request on the page, when the client can and the
   * vault has any: see {@link Fido2InPagePicker.pick} for the answers. Anything that needs the
   * window (a locked vault, no matching passkey, a request from a cross-origin frame) is left
   * to it.
   */
  private async pickInPage(
    params: AssertCredentialParams,
    window: ParentWindowReference,
    abortController: AbortController,
  ): Promise<Fido2InPagePick | typeof FIDO2_IN_PAGE_PICK_DECLINED | undefined> {
    if (this.inPagePicker == null || !params.sameOriginWithAncestors) {
      return undefined;
    }
    try {
      const authStatus = await firstValueFrom(this.authService.activeAccountStatus$);
      if (authStatus === AuthenticationStatus.Locked && this.inPagePicker.unlock) {
        const unlocked = await this.inPagePicker.unlock(window, abortController);
        if (unlocked === FIDO2_IN_PAGE_PICK_DECLINED) {
          return FIDO2_IN_PAGE_PICK_DECLINED;
        }
        if (unlocked !== true) {
          return undefined;
        }
      } else if (authStatus !== AuthenticationStatus.Unlocked) {
        return undefined;
      }

      let credentials = await this.authenticator.silentCredentialDiscovery(params.rpId);
      if (params.allowedCredentials.length > 0) {
        const allowed = new Set(params.allowedCredentials.map((c) => c.id));
        credentials = credentials.filter((credential) => {
          try {
            return allowed.has(encodeCredentialId(credential.credentialId));
          } catch {
            // Not an id in the vault's own format: the window knows how to match it.
            return false;
          }
        });
      }
      if (credentials.length === 0) {
        return undefined;
      }

      return await this.inPagePicker.pick(window, credentials, abortController);
    } catch (error) {
      this.logService?.warning(`[Fido2Client] Could not offer passkeys on the page: ${error}`);
      return undefined;
    }
  }

  private async handleMediatedConditionalRequest(
    params: AssertCredentialParams,
    tab: ParentWindowReference,
    abortController: AbortController,
    clientDataJSONBytes: Uint8Array<ArrayBuffer>,
  ): Promise<AssertCredentialResult> {
    let getAssertionResult;
    let assumeUserPresence = false;
    // A refresh can outlive its request while discovery is reading the vault.
    const tabId = (tab as { id: number }).id;
    let retrying = false;
    while (!getAssertionResult) {
      const authStatus = await firstValueFrom(this.authService.activeAccountStatus$);
      const availableCredentials =
        authStatus === AuthenticationStatus.Unlocked
          ? await this.authenticator.silentCredentialDiscovery(params.rpId)
          : [];
      this.logService?.info(
        `[Fido2Client] started mediated request, available credentials: ${availableCredentials.length}`,
      );
      if (
        retrying &&
        this.requestManager.getActiveRequest(tabId)?.signal !== abortController.signal
      ) {
        throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
      }
      retrying = true;
      const requestResult = await this.requestManager.newActiveRequest(
        tabId,
        availableCredentials,
        abortController,
      );

      if (requestResult.type === Fido2ActiveRequestEvents.Refresh) {
        continue;
      }

      if (requestResult.type === Fido2ActiveRequestEvents.Abort) {
        throw new DOMException("The operation either timed out or was not allowed.", "AbortError");
      }

      params.allowedCredentials = [{ id: encodeCredentialId(requestResult.credentialId) }];
      assumeUserPresence = true;

      const clientDataHash = await crypto.subtle.digest({ name: "SHA-256" }, clientDataJSONBytes);
      const getAssertionParams = mapToGetAssertionParams({
        params,
        clientDataHash,
        assumeUserPresence,
        masterPasswordVerified: requestResult.masterPasswordVerified === true,
      });

      try {
        getAssertionResult = await this.authenticator.getAssertion(getAssertionParams, tab);
      } catch (e) {
        this.logService?.info(`[Fido2Client] Aborted by user: ${e}`);
      }

      if (abortController.signal.aborted) {
        this.logService?.info(`[Fido2Client] Aborted with AbortController`);
      }
    }

    return this.generateAssertCredentialResult(getAssertionResult, clientDataJSONBytes);
  }

  private generateAssertCredentialResult(
    getAssertionResult: Fido2AuthenticatorGetAssertionResult,
    clientDataJSONBytes: Uint8Array<ArrayBuffer>,
  ): AssertCredentialResult {
    return {
      authenticatorData: Fido2Utils.arrayToString(getAssertionResult.authenticatorData),
      clientDataJSON: Fido2Utils.arrayToString(clientDataJSONBytes),
      credentialId: Fido2Utils.arrayToString(getAssertionResult.selectedCredential.id),
      userHandle:
        getAssertionResult.selectedCredential.userHandle !== undefined
          ? Fido2Utils.arrayToString(getAssertionResult.selectedCredential.userHandle)
          : undefined,
      signature: Fido2Utils.arrayToString(getAssertionResult.signature),
    };
  }

  private setAbortTimeout = (
    abortController: AbortController,
    requireUserVerification: boolean,
    timeout?: number,
  ): Subscription => {
    let clampedTimeout: number;

    const { WITH_VERIFICATION, NO_VERIFICATION } = this.TIMEOUTS;
    if (requireUserVerification) {
      timeout = timeout ?? WITH_VERIFICATION.DEFAULT;
      clampedTimeout = Math.max(WITH_VERIFICATION.MIN, Math.min(timeout, WITH_VERIFICATION.MAX));
    } else {
      timeout = timeout ?? NO_VERIFICATION.DEFAULT;
      clampedTimeout = Math.max(NO_VERIFICATION.MIN, Math.min(timeout, NO_VERIFICATION.MAX));
    }

    this.timeoutAbortController = abortController;
    return this.taskSchedulerService.setTimeout(
      ScheduledTaskNames.fido2ClientAbortTimeout,
      clampedTimeout,
    );
  };
}

/**
 * Convert data gathered by the WebAuthn Client to a format that can be used by the authenticator.
 */
function mapToMakeCredentialParams({
  params,
  credTypesAndPubKeyAlgs,
  clientDataHash,
}: {
  params: CreateCredentialParams;
  credTypesAndPubKeyAlgs: PublicKeyCredentialParam[];
  clientDataHash: Uint8Array<ArrayBuffer>;
}): Fido2AuthenticatorMakeCredentialsParams {
  const excludeCredentialDescriptorList: PublicKeyCredentialDescriptor[] =
    params.excludeCredentials?.map((credential) => ({
      id: Fido2Utils.stringToArray(credential.id),
      transports: credential.transports,
      type: credential.type,
    })) ?? [];

  /**
   * Quirk: Accounts for the fact that some RP's mistakenly submits 'requireResidentKey' as a string
   */
  const requireResidentKey =
    params.authenticatorSelection?.residentKey === "required" ||
    params.authenticatorSelection?.residentKey === "preferred" ||
    (params.authenticatorSelection?.residentKey === undefined &&
      (params.authenticatorSelection?.requireResidentKey === true ||
        (params.authenticatorSelection?.requireResidentKey as unknown as string) === "true"));

  const requireUserVerification =
    params.authenticatorSelection?.userVerification === "required" ||
    params.authenticatorSelection?.userVerification === "preferred" ||
    params.authenticatorSelection?.userVerification === undefined;

  return {
    requireResidentKey,
    requireUserVerification,
    enterpriseAttestationPossible: params.attestation === "enterprise",
    excludeCredentialDescriptorList,
    credTypesAndPubKeyAlgs,
    hash: clientDataHash,
    rpEntity: {
      id: params.rp.id,
      name: params.rp.name,
    },
    userEntity: {
      id: Fido2Utils.stringToArray(params.user.id),
      displayName: params.user.displayName,
      name: params.user.name,
    },
    fallbackSupported: params.fallbackSupported,
  };
}

/**
 * The id a site knows a vault passkey by, from the id the vault stores. The vault stores a GUID
 * for a passkey it created and a `b64.` id for one that came from elsewhere (an import), so the
 * GUID form alone does not do.
 */
function encodeCredentialId(credentialId: string): string {
  const raw = parseCredentialId(credentialId);
  if (raw == null) {
    throw new Error("The passkey's id cannot be read.");
  }
  return Fido2Utils.arrayToString(raw);
}

function requiresUserVerification(params: AssertCredentialParams) {
  return (
    params.userVerification === "required" ||
    params.userVerification === "preferred" ||
    params.userVerification === undefined
  );
}

/**
 * Convert data gathered by the WebAuthn Client to a format that can be used by the authenticator.
 */
function mapToGetAssertionParams({
  params,
  clientDataHash,
  assumeUserPresence,
  masterPasswordVerified,
}: {
  params: AssertCredentialParams;
  clientDataHash: ArrayBuffer;
  assumeUserPresence?: boolean;
  masterPasswordVerified?: boolean;
}): Fido2AuthenticatorGetAssertionParams {
  const allowCredentialDescriptorList: PublicKeyCredentialDescriptor[] =
    params.allowedCredentials.map((c) => ({
      id: Fido2Utils.stringToArray(c.id),
      type: "public-key",
    }));

  const requireUserVerification = requiresUserVerification(params);

  return {
    rpId: params.rpId,
    requireUserVerification,
    hash: clientDataHash,
    allowCredentialDescriptorList,
    extensions: {},
    fallbackSupported: params.fallbackSupported,
    assumeUserPresence,
    masterPasswordVerified,
  };
}
