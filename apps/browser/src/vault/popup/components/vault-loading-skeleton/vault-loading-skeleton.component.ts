import { ChangeDetectionStrategy, Component } from "@angular/core";

import { SkeletonComponent } from "@bitwarden/components";

@Component({
  selector: "vault-loading-skeleton",
  templateUrl: "./vault-loading-skeleton.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SkeletonComponent],
})
export class VaultLoadingSkeletonComponent {
  /** A 600px popup shows about 11 rows of 44px; the list mask fades out the rest. */
  protected readonly numberOfItems: null[] = new Array(12).fill(null);
}
