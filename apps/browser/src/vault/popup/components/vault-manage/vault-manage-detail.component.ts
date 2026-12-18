import { CommonModule } from "@angular/common";
import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from "@angular/core";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { BrowserPremiumUpgradePromptService } from "@bitwarden/browser/billing/popup/services/browser-premium-upgrade-prompt.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { CipherId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { PremiumUpgradePromptService } from "@bitwarden/common/vault/abstractions/premium-upgrade-prompt.service";
import { ViewPasswordHistoryService } from "@bitwarden/common/vault/abstractions/view-password-history.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { ButtonModule, SkeletonComponent } from "@bitwarden/components";
import {
  CipherFormConfig,
  CipherFormConfigService,
  CipherFormGenerationService,
  CipherFormModule,
  CipherViewComponent,
  DefaultCipherFormConfigService,
} from "@bitwarden/vault";

import { CipherLabelPipe } from "../../cipher-label.pipe";
import { BrowserCipherFormGenerationService } from "../../services/browser-cipher-form-generation.service";
import { BrowserViewPasswordHistoryService } from "../../services/browser-view-password-history.service";
import { PopupCipherViewLike } from "../../views/popup-cipher.view";

/**
 * The manager's detail panel: the open item beside the list, viewed and edited in place, so the
 * list keeps its place. It uses the same item view and item form as the popup.
 */
// Default change detection on purpose: the detail panel hosts the shared item form, which updates
// itself asynchronously (it loads the item, and the password generator answers from a dialog).
// Under an OnPush ancestor those updates would not show until the next click.
// eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
@Component({
  selector: "app-vault-manage-detail",
  templateUrl: "vault-manage-detail.component.html",
  imports: [
    CipherLabelPipe,
    CommonModule,
    JslibModule,
    ButtonModule,
    CipherFormModule,
    CipherViewComponent,
    SkeletonComponent,
  ],
  providers: [
    { provide: ViewPasswordHistoryService, useClass: BrowserViewPasswordHistoryService },
    { provide: PremiumUpgradePromptService, useClass: BrowserPremiumUpgradePromptService },
    { provide: CipherFormConfigService, useClass: DefaultCipherFormConfigService },
    { provide: CipherFormGenerationService, useClass: BrowserCipherFormGenerationService },
    // No TotpCaptureService: it scans a QR code on the current tab, which here is the manager.
  ],
})
export class VaultManageDetailComponent {
  private readonly cipherService = inject(CipherService);
  private readonly formConfigService = inject(CipherFormConfigService);
  private readonly logService = inject(LogService);

  /** The item to show (a list row's cipher; the full view is loaded here). */
  readonly cipher = input.required<PopupCipherViewLike>();
  /** True while a bulk action runs, to disable the actions. */
  readonly busy = input(false);

  readonly closed = output<void>();
  /** Whether the panel holds an edit form: what the user typed there is lost if it is replaced. */
  readonly editing = output<boolean>();
  readonly remove = output<void>();
  readonly restore = output<void>();

  protected readonly view = signal<CipherView | null>(null);
  protected readonly failed = signal(false);
  /** The edit form's config while editing; `null` while viewing. */
  protected readonly editConfig = signal<CipherFormConfig | null>(null);
  protected readonly deleted = computed(() => CipherViewLikeUtils.isDeleted(this.cipher()));
  protected readonly canEdit = computed(() => !this.deleted() && !!this.view());

  constructor() {
    effect(() => this.editing.emit(this.editConfig() != null));
    effect(() => {
      const cipher = this.cipher();
      untracked(() => {
        void this.load(cipher);
      });
    });
  }

  private async load(cipher: PopupCipherViewLike): Promise<void> {
    // A different item drops an unsaved edit; a refresh of the same item (after a save) keeps
    // whatever is on screen until the new view arrives.
    if (this.view()?.id !== cipher.id) {
      this.view.set(null);
      this.editConfig.set(null);
    }
    this.failed.set(false);
    try {
      const view = await this.cipherService.getFullCipherView(cipher);
      // Ignore a late answer for an item that is no longer open.
      if (this.cipher() === cipher) {
        this.view.set(view);
      }
    } catch (e) {
      this.logService.error(e);
      if (this.cipher() === cipher) {
        this.failed.set(true);
      }
    }
  }

  protected async startEdit(): Promise<void> {
    const view = this.view();
    if (view == null || this.deleted()) {
      return;
    }
    const config = await this.formConfigService.buildConfig("edit", view.id as CipherId, view.type);
    if (!config.originalCipher?.edit) {
      config.mode = "partial-edit";
    }
    // Same flat item form as the popup: no folder or favorite, website first.
    config.hideIndividualVaultFields = true;
    config.websiteFirst = true;
    if (this.cipher().id === view.id) {
      this.editConfig.set(config);
    }
  }

  protected cancelEdit(): void {
    this.editConfig.set(null);
  }

  protected onSaved(saved: CipherView): void {
    this.editConfig.set(null);
    // The list refreshes on its own; show the saved values right away.
    this.view.set(saved);
  }
}
