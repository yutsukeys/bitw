# Vault for iPhone and desktop

This standalone Lit client uses the same `VaultCore` contract for the real vault and the in-memory demo. The app is served from the origin root. The local proxy and production host route requests through `/us`, `/eu` and `/vw`.

## Run locally

Use the monorepo's installed dependencies. From the repository root run

```powershell
node apps/flat-web/build.mjs --watch
```

Open [the demo](http://127.0.0.1:8790/?mock=1&state=unlocked) for sample data. Opening [the root](http://127.0.0.1:8790/) uses the real SDK and the local proxy to the configured servers. The proxy can reach real accounts. Only use invented values in the demo.

- `node apps/flat-web/build.mjs` writes the release build to `apps/flat-web/dist/`.
- `--serve` builds once and serves that directory. Both server modes use `dev-server.mjs` on loopback with the production CSP. Use `--port=8791` to change the port.
- `--watch` rebuilds on source, HTML, worker and public asset changes. Refresh the page to load changes. Both `--watch` and `--dev` include inline source maps and support `?nosw=1` to skip registration in a fresh profile.

On the iPhone, open the HTTPS site root in Safari and choose **Share → Add to Home Screen**. Launch the installed app online first to let the worker cache the shell and to sign in. Offline unlock requires a saved encrypted vault in that app's storage.

## Demo and checks

Only `?mock=1` selects the demo. It is marked **Demo**, starts locked and resets on reload. Use the synthetic values defined at the top of [mock-core.ts](src/ui/mock-core.ts) for the master password, second password and codes. Other values exercise rejection. Additional query parameters include

| Parameter         | Effect                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `state=loggedOut` | Start at server selection. Use an address containing `2fa`, `newdevice` or `fido` to trigger a challenge. |
| `state=unlocked`  | Browse immediately.                                                                                       |
| `nosecond=1`      | Start with ordinary cards to test first-time setup.                                                       |
| `offline=1`       | Make sync fail while keeping the sample vault available.                                                  |
| `delay=100`       | Set the default mock response delay in milliseconds.                                                      |

From the repository root, with Python Playwright and its WebKit and Chromium browsers installed, run

```powershell
node apps/flat-web/build.mjs
node node_modules/typescript/bin/tsc -p apps/flat-web
py apps/flat-web/src/ui/check.py
```

The check launches a temporary loopback server, verifies real SDK startup and service worker installation in a clean profile, then uses mock data for all interactions. It checks iPhone 15 WebKit and desktop Chromium in both themes. Screenshots go to `apps/flat-web/test-results/` or the directory passed as the first argument. The test grants clipboard write permission to the Chromium test origin.

## Build and update behavior

`build.mjs` uses esbuild's JS API. An exact package alias resolves `@bitwarden/sdk-internal` to the browser `index.js` for both the core and the shared second-password module. The build checks for one copy of the WASM glue and two WASM assets.

The esbuild file loader generates URL exports for the SIMD and MVP imports in [sdk.ts](src/core/sdk.ts). The build replaces those URLs with the final SHA-256-based filenames before hashing the JavaScript. The core's SIMD probe selects the appropriate URL at runtime. No separate URL configuration is needed.

Every file except `index.html` and `sw.js` has a content hash, including the manifest and icons. Registration uses `updateViaCache: "none"`. The worker installs a complete offline shell including both SDK variants. It tries the network first for the page, serves only named shell assets from cache and ignores all proxy routes. Returning to the foreground checks for updates. A new worker can take over immediately, while an unlocked session can reload from Settings without interrupting an edit.

The UI keeps the card number and security code in the current view after a successful reveal or copy. Navigating away or locking drops them. During a change to an existing locked card, the editor holds the entered password in memory for the pending save so the core can re-lock or remove the lock. Closing the edit discards it. Metadata-only edits use the core's `keep` mode.
