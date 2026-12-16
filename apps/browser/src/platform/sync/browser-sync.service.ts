// eslint-disable-next-line no-restricted-imports -- The browser supplies the background sync implementation.
import { DefaultSyncService } from "@bitwarden/common/platform/sync/internal";

import { withVaultWriteLock } from "./vault-write-lock";

export class BrowserSyncService extends DefaultSyncService {
  // Start the revision check and its timestamp together, after any earlier response is stored.
  override fullSync(...args: Parameters<DefaultSyncService["fullSync"]>) {
    return withVaultWriteLock(() => super.fullSync(...args));
  }

  override syncUpsertCipher(...args: Parameters<DefaultSyncService["syncUpsertCipher"]>) {
    return withVaultWriteLock(() => super.syncUpsertCipher(...args));
  }

  override syncDeleteCipher(...args: Parameters<DefaultSyncService["syncDeleteCipher"]>) {
    return withVaultWriteLock(() => super.syncDeleteCipher(...args));
  }
}
