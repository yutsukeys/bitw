import { firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { BillingAccountProfileStateService } from "@bitwarden/common/billing/abstractions/account/billing-account-profile-state.service";
import {
  PremiumUpgradeNudgeOptions,
  PremiumUpgradeNudgeService,
} from "@bitwarden/common/billing/abstractions/premium-upgrade-nudge.service";

/**
 * Reports whether the active user has Premium without ever showing an upgrade nudge.
 * Callers (TOTP, archive, attachments) simply stop when the answer is false.
 */
export class BrowserPremiumUpgradeNudgeService implements PremiumUpgradeNudgeService {
  constructor(
    private readonly accountService: AccountService,
    private readonly billingAccountProfileStateService: BillingAccountProfileStateService,
  ) {}

  async hasPremiumOrShowUpgradeNudge(_options: PremiumUpgradeNudgeOptions): Promise<boolean> {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    return await firstValueFrom(
      this.billingAccountProfileStateService.hasPremiumFromAnySource$(userId),
    );
  }
}
