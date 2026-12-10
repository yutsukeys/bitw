import { TestBed } from "@angular/core/testing";
import { firstValueFrom } from "rxjs";

import { StateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";

import { FakeStateProvider, mockAccountServiceWith } from "../../../../../libs/common/spec";

import { DefaultSingleNudgeService } from "./default-single-nudge.service";
import { NUDGE_DISMISSED_DISK_KEY, NudgesService, NudgeType } from "./nudges.service";

const userId = "user-id" as UserId;
const allNudgeTypes = Object.values(NudgeType);

describe("Vault Nudges Service", () => {
  let fakeStateProvider: FakeStateProvider;

  beforeEach(() => {
    fakeStateProvider = new FakeStateProvider(mockAccountServiceWith(userId));

    TestBed.configureTestingModule({
      providers: [
        { provide: NudgesService },
        { provide: DefaultSingleNudgeService },
        { provide: StateProvider, useValue: fakeStateProvider },
      ],
    });
  });

  describe("DefaultSingleNudgeService", () => {
    it("should return hasSpotlightDismissed === true when EmptyVaultNudge dismissed is true", async () => {
      const service = TestBed.inject(DefaultSingleNudgeService);

      await service.setNudgeStatus(
        NudgeType.EmptyVaultNudge,
        { hasBadgeDismissed: true, hasSpotlightDismissed: true },
        userId,
      );

      const result = await firstValueFrom(service.nudgeStatus$(NudgeType.EmptyVaultNudge, userId));
      expect(result).toEqual({ hasBadgeDismissed: true, hasSpotlightDismissed: true });
    });

    it("should return hasSpotlightDismissed === false when EmptyVaultNudge dismissed is false", async () => {
      const service = TestBed.inject(DefaultSingleNudgeService);

      await service.setNudgeStatus(
        NudgeType.EmptyVaultNudge,
        { hasBadgeDismissed: false, hasSpotlightDismissed: false },
        userId,
      );

      const result = await firstValueFrom(service.nudgeStatus$(NudgeType.EmptyVaultNudge, userId));
      expect(result).toEqual({ hasBadgeDismissed: false, hasSpotlightDismissed: false });
    });
  });

  describe("NudgesService (onboarding and promo nudges disabled)", () => {
    it.each(allNudgeTypes)("never shows the %s spotlight or badge", async (nudge) => {
      const service = TestBed.inject(NudgesService);

      expect(await firstValueFrom(service.showNudgeSpotlight$(nudge, userId))).toBe(false);
      expect(await firstValueFrom(service.showNudgeBadge$(nudge, userId))).toBe(false);
      expect(await firstValueFrom(service.showNudgeStatus$(nudge, userId))).toEqual({
        hasBadgeDismissed: true,
        hasSpotlightDismissed: true,
      });
    });

    it("ignores stored state that would otherwise re-show a nudge", async () => {
      fakeStateProvider.singleUser.getFake(userId, NUDGE_DISMISSED_DISK_KEY).nextState({
        [NudgeType.HasVaultItems]: { hasBadgeDismissed: false, hasSpotlightDismissed: false },
        [NudgeType.AutofillNudge]: { hasBadgeDismissed: false, hasSpotlightDismissed: false },
      });
      const service = TestBed.inject(NudgesService);

      expect(
        await firstValueFrom(service.showNudgeSpotlight$(NudgeType.HasVaultItems, userId)),
      ).toBe(false);
      expect(await firstValueFrom(service.showNudgeBadge$(NudgeType.AutofillNudge, userId))).toBe(
        false,
      );
    });

    it("dismissNudge resolves without error", async () => {
      const service = TestBed.inject(NudgesService);

      await expect(
        service.dismissNudge(NudgeType.GeneratorNudgeStatus, userId),
      ).resolves.toBeUndefined();
    });
  });

  describe("HasActiveBadges", () => {
    it("never reports an active badge, so the Settings tab shows no berry", async () => {
      const service = TestBed.inject(NudgesService);

      expect(await firstValueFrom(service.hasActiveBadges$(userId))).toBe(false);
    });
  });
});
