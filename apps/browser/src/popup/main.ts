import { isActionPopup, styleShell } from "../platform/popup/shell/popup-shell";
import { showVaultPreview } from "../platform/popup/shell/vault-preview";

import "./scss";

/**
 * Chrome shows an action popup only when its document reaches `load`, and runs the renderer at
 * background priority until then. Everything imported here is parsed before the popup appears, so
 * this entry only styles the static shell and loads the app afterwards. Keep it that way: the
 * ESLint override for pre-load files restricts what this file and the shell module may import.
 */
styleShell();

// The toolbar popup opening on its vault list draws the list at once, before the app has started.
if (isActionPopup() && ["", "#", "#/", "#/tabs/vault"].includes(window.location.hash)) {
  showVaultPreview();
}

window.addEventListener(
  "load",
  () => {
    // The SDK's WebAssembly compiles while the app's script is parsed.
    void import(/* webpackChunkName: "popup/sdk-preload" */ "../platform/popup/shell/sdk-preload");
    void import(/* webpackChunkName: "popup/app" */ "./bootstrap");
  },
  {
    once: true,
  },
);
