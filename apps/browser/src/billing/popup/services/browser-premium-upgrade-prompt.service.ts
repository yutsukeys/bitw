import { EMPTY, Observable } from "rxjs";

import { PremiumUpgradePromptService } from "@bitwarden/common/vault/abstractions/premium-upgrade-prompt.service";

/**
 * The browser extension never shows an upgrade prompt: every caller that would open the
 * premium upgrade dialog gets a no-op instead.
 */
export class BrowserPremiumUpgradePromptService implements PremiumUpgradePromptService {
  readonly upgradeConfirmed$: Observable<boolean> = EMPTY;

  async promptForPremium(): Promise<void> {
    // Upgrade prompts are disabled in this build.
  }
}
