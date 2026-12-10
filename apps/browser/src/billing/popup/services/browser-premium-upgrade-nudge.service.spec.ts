import { mock } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { Account, AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { BillingAccountProfileStateService } from "@bitwarden/common/billing/abstractions/account/billing-account-profile-state.service";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserPremiumUpgradeNudgeService } from "./browser-premium-upgrade-nudge.service";

describe("BrowserPremiumUpgradeNudgeService", () => {
  const userId = "user-1" as UserId;
  const options = { titleKey: "title", descriptionKey: "description" };
  let billing: ReturnType<typeof mock<BillingAccountProfileStateService>>;
  let service: BrowserPremiumUpgradeNudgeService;

  beforeEach(() => {
    const accountService = mock<AccountService>();
    accountService.activeAccount$ = new BehaviorSubject({ id: userId } as Account);
    billing = mock<BillingAccountProfileStateService>();
    service = new BrowserPremiumUpgradeNudgeService(accountService, billing);
  });

  it("returns true for a premium user", async () => {
    billing.hasPremiumFromAnySource$.mockReturnValue(of(true));

    await expect(service.hasPremiumOrShowUpgradeNudge(options)).resolves.toBe(true);
    expect(billing.hasPremiumFromAnySource$).toHaveBeenCalledWith(userId);
  });

  it("returns false for a free user without showing anything", async () => {
    billing.hasPremiumFromAnySource$.mockReturnValue(of(false));

    await expect(service.hasPremiumOrShowUpgradeNudge(options)).resolves.toBe(false);
  });
});
