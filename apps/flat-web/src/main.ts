import "./ui/styles.css";

import type { VaultCore } from "./core/types";
import { FlatApp } from "./ui/app";

async function createCore(): Promise<VaultCore> {
  const params = new URLSearchParams(location.search);
  if (params.get("mock") === "1") {
    const { createMockCore } = await import("./ui/mock-core");
    document.title = "Vault (mock)";
    document.body.classList.add("mock");
    return createMockCore(params);
  }
  const { createVaultCore } = await import("./core/index");
  return createVaultCore();
}

function registerServiceWorker(app: FlatApp): void {
  if (
    !("serviceWorker" in navigator) ||
    (FLAT_DEV && new URLSearchParams(location.search).has("nosw"))
  ) {
    return;
  }
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // The first install also claims the page; only a replacement means a new version.
    if (hadController) {
      app.newVersion();
    }
    hadController = true;
  });
  navigator.serviceWorker
    .register("sw.js", { scope: "./", updateViaCache: "none" })
    .then((reg) => {
      // A home-screen app is rarely reloaded: look for a new version whenever it comes back.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          reg.update().catch(() => undefined);
        }
      });
    })
    .catch(() => undefined);
}

async function main(): Promise<void> {
  const app = new FlatApp();
  app.core = await createCore();
  document.body.append(app);
  registerServiceWorker(app);
}

void main();
