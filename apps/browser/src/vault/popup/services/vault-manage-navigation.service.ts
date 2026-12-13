import { Injectable } from "@angular/core";

import { openManagerTab } from "../../vault-manage-tab";

export { isManagerTabUrl, VAULT_MANAGE_ROUTE } from "../../vault-manage-tab";

/**
 * Opens the full-page vault manager in an extension tab, or focuses the one that is already open.
 */
@Injectable({ providedIn: "root" })
export class VaultManageNavigationService {
  openManageTab(): Promise<void> {
    return openManagerTab();
  }
}
