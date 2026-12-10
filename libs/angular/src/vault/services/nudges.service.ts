import { inject, Injectable } from "@angular/core";
import { combineLatest, map, Observable } from "rxjs";

import { UserId } from "@bitwarden/common/types/guid";
import { UnionOfValues } from "@bitwarden/common/vault/types/union-of-values";
import { UserKeyDefinition, NUDGES_DISK } from "@bitwarden/state";

import { NoOpNudgeService } from "./custom-nudges-services/noop-nudge.service";
import { SingleNudgeService } from "./default-single-nudge.service";

export type NudgeStatus = {
  hasBadgeDismissed: boolean;
  hasSpotlightDismissed: boolean;
};

/**
 * Enum to list the various nudge types, to be used by components/badges to show/hide the nudge
 */
export const NudgeType = {
  /** Nudge to show when user has no items in their vault */
  EmptyVaultNudge: "empty-vault-nudge",
  VaultSettingsImportNudge: "vault-settings-import-nudge",
  HasVaultItems: "has-vault-items",
  AutofillNudge: "autofill-nudge",
  AccountSecurity: "account-security",
  DownloadBitwarden: "download-bitwarden",
  NewLoginItemStatus: "new-login-item-status",
  NewCardItemStatus: "new-card-item-status",
  NewIdentityItemStatus: "new-identity-item-status",
  NewNoteItemStatus: "new-note-item-status",
  NewSshItemStatus: "new-ssh-item-status",
  GeneratorNudgeStatus: "generator-nudge-status",
  AutoConfirmNudge: "auto-confirm-nudge",
  PremiumUpgrade: "premium-upgrade",
  Vfo1NewExperience: "vfo1-new-experience",
  Vfo1Walkthrough: "vfo1-walkthrough",
  Vfo1FolderNestingCallout: "vfo1-folder-nesting-callout",
  PremiumUpgradeTotp: "premium-upgrade-totp",
} as const;

export type NudgeType = UnionOfValues<typeof NudgeType>;

export const NUDGE_DISMISSED_DISK_KEY = new UserKeyDefinition<
  Partial<Record<NudgeType, NudgeStatus>>
>(NUDGES_DISK, "vaultNudgeDismissed", {
  deserializer: (nudge) => nudge,
  clearOn: [], // Do not clear dismissals
});

@Injectable({
  providedIn: "root",
})
export class NudgesService {
  // NoOp service that always returns dismissed
  private noOpNudgeService = inject(NoOpNudgeService);

  /**
   * Custom nudge services to use for specific nudge types
   * Each nudge type can have its own service to determine when to show the nudge
   *
   * NOTE: If a custom nudge service requires client specific services/features:
   *  1. The custom nudge service must be provided via injection token and marked as optional.
   *  2. The custom nudge service must be manually registered with that token in the client(s).
   *
   *  See the README.md in the custom-nudge-services folder for more details on adding custom nudges.
   * @private
   */
  private customNudgeServices: Record<NudgeType, SingleNudgeService> = {
    // Onboarding, product-tour, feature-promo and upgrade nudges are never shown in this build:
    // the no-op service reports them dismissed, so their spotlights, Settings badges and the
    // Settings tab berry never appear. The map is total, so a nudge type added upstream does not
    // compile until it is mapped here.
    [NudgeType.HasVaultItems]: this.noOpNudgeService,
    [NudgeType.EmptyVaultNudge]: this.noOpNudgeService,
    [NudgeType.VaultSettingsImportNudge]: this.noOpNudgeService,
    [NudgeType.AccountSecurity]: this.noOpNudgeService,
    [NudgeType.AutofillNudge]: this.noOpNudgeService,
    [NudgeType.DownloadBitwarden]: this.noOpNudgeService,
    [NudgeType.GeneratorNudgeStatus]: this.noOpNudgeService,
    [NudgeType.NewLoginItemStatus]: this.noOpNudgeService,
    [NudgeType.NewCardItemStatus]: this.noOpNudgeService,
    [NudgeType.NewIdentityItemStatus]: this.noOpNudgeService,
    [NudgeType.NewNoteItemStatus]: this.noOpNudgeService,
    [NudgeType.NewSshItemStatus]: this.noOpNudgeService,
    [NudgeType.Vfo1NewExperience]: this.noOpNudgeService,
    [NudgeType.Vfo1Walkthrough]: this.noOpNudgeService,
    [NudgeType.Vfo1FolderNestingCallout]: this.noOpNudgeService,
    [NudgeType.PremiumUpgrade]: this.noOpNudgeService,
    [NudgeType.PremiumUpgradeTotp]: this.noOpNudgeService,
    [NudgeType.AutoConfirmNudge]: this.noOpNudgeService,
  };

  private getNudgeService(nudge: NudgeType): SingleNudgeService {
    return this.customNudgeServices[nudge];
  }

  /**
   * Check if a nudge Spotlight should be shown to the user
   * @param nudge
   * @param userId
   */
  showNudgeSpotlight$(nudge: NudgeType, userId: UserId): Observable<boolean> {
    return this.getNudgeService(nudge)
      .nudgeStatus$(nudge, userId)
      .pipe(map((nudgeStatus) => !nudgeStatus.hasSpotlightDismissed));
  }

  /**
   * Check if a nudge Badge should be shown to the user
   * @param nudge
   * @param userId
   */
  showNudgeBadge$(nudge: NudgeType, userId: UserId): Observable<boolean> {
    return this.getNudgeService(nudge)
      .nudgeStatus$(nudge, userId)
      .pipe(map((nudgeStatus) => !nudgeStatus.hasBadgeDismissed));
  }

  /**
   * Check if a nudge should be shown to the user
   * @param nudge
   * @param userId
   */
  showNudgeStatus$(nudge: NudgeType, userId: UserId) {
    return this.getNudgeService(nudge).nudgeStatus$(nudge, userId);
  }

  /**
   * Dismiss a nudge for the user so that it is not shown again
   * @param nudge
   * @param userId
   */
  async dismissNudge(nudge: NudgeType, userId: UserId, onlyBadge: boolean = false) {
    const dismissedStatus = onlyBadge
      ? { hasBadgeDismissed: true, hasSpotlightDismissed: false }
      : { hasBadgeDismissed: true, hasSpotlightDismissed: true };
    await this.getNudgeService(nudge).setNudgeStatus(nudge, dismissedStatus, userId);
  }

  /**
   * Check if there are any active badges for the user to show Berry notification in Tabs
   * @param userId
   */
  hasActiveBadges$(userId: UserId): Observable<boolean> {
    // Add more nudge types here if they have the settings badge feature
    const nudgeTypes = [
      NudgeType.EmptyVaultNudge,
      NudgeType.AutofillNudge,
      NudgeType.AutoConfirmNudge,
    ];

    const nudgeTypesWithBadge$ = nudgeTypes.map((nudge) => {
      return this.getNudgeService(nudge)
        .nudgeStatus$(nudge, userId)
        .pipe(map((status) => !status?.hasBadgeDismissed));
    });

    return combineLatest(nudgeTypesWithBadge$).pipe(
      map((results) => results.some((result) => result === true)),
    );
  }
}
