// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { Injectable } from "@angular/core";

import { DefaultLoginComponentService, LoginComponentService } from "@bitwarden/auth/angular";
import { SsoLoginServiceAbstraction } from "@bitwarden/common/auth/abstractions/sso-login.service.abstraction";
import { EnvironmentService } from "@bitwarden/common/platform/abstractions/environment.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { PasswordGenerationServiceAbstraction } from "@bitwarden/generator-legacy";
// eslint-disable-next-line no-restricted-imports
import { CryptoFunctionService } from "@bitwarden/legacy-crypto";

import { ExtensionAnonLayoutWrapperDataService } from "../../../popup/components/extension-anon-layout-wrapper/extension-anon-layout-wrapper-data.service";

@Injectable()
export class ExtensionLoginComponentService
  extends DefaultLoginComponentService
  implements LoginComponentService
{
  constructor(
    cryptoFunctionService: CryptoFunctionService,
    environmentService: EnvironmentService,
    passwordGenerationService: PasswordGenerationServiceAbstraction,
    platformUtilsService: PlatformUtilsService,
    ssoLoginService: SsoLoginServiceAbstraction,
    private extensionAnonLayoutWrapperDataService: ExtensionAnonLayoutWrapperDataService,
  ) {
    super(
      cryptoFunctionService,
      environmentService,
      passwordGenerationService,
      platformUtilsService,
      ssoLoginService,
    );
  }

  /**
   * This build has no single sign-on: the button is hidden (see popup/scss/flat.scss) and any
   * remaining path that asks for SSO (Enter on an SSO-required email, a server that answers a
   * password login with "SSO required") does nothing. No SSO state is stored and no page opens.
   */
  override async redirectToSsoLogin(email: string): Promise<null> {
    return null;
  }

  /** See `redirectToSsoLogin`. */
  override async redirectToSsoLoginWithOrganizationSsoIdentifier(
    email: string,
    orgSsoIdentifier: string,
  ): Promise<null> {
    return null;
  }

  showBackButton(showBackButton: boolean): void {
    this.extensionAnonLayoutWrapperDataService.setAnonLayoutWrapperData({ showBackButton });
  }

  /**
   * Enable passkey login support for chromium-based browsers only.
   * Neither Firefox nor safari support overriding the relying party ID in an extension.
   *
   * https://github.com/w3c/webextensions/issues/238
   *
   * Tracking links:
   * https://bugzilla.mozilla.org/show_bug.cgi?id=1956484
   * https://developer.apple.com/forums/thread/774351
   */
  isLoginWithPasskeySupported(): boolean {
    return this.platformUtilsService.isChromium();
  }
}
