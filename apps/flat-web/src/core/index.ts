import type { VaultCore } from "./types";
import { DefaultVaultCore } from "./vault-core";

export type * from "./types";
export { CoreError, isCoreError } from "./errors";
export { sdkWasmUrl } from "./sdk";

/** The one VaultCore of the app. Call `start()` before anything else. */
export function createVaultCore(): VaultCore {
  return new DefaultVaultCore();
}
