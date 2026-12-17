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
| `fresh=1`         | Start with no device choices or password check.                                                           |
| `stale=1`         | Simulate a locked card edited on another device at the first sync.                                        |
| `offline=1`       | Make sync fail while keeping the sample vault available.                                                  |
| `delay=100`       | Set the default mock response delay in milliseconds.                                                      |

From the repository root, with Python Playwright and its WebKit and Chromium browsers installed, run

```powershell
node apps/flat-web/build.mjs
node node_modules/typescript/bin/tsc -p apps/flat-web
node apps/flat-web/test/core/build-harness.mjs
py -3 apps/flat-web/test/core/test_local.py
py -3 apps/flat-web/src/ui/check.py
```

The core checks use the SDK with intercepted requests, including card creation, edits, password changes and logout. The UI check launches a temporary loopback server, verifies real SDK startup and service worker installation in a clean profile, then uses mock data for all interactions. It checks iPhone 15 WebKit and desktop Chromium in both themes. Screenshots go to `apps/flat-web/test-results/` or the directory passed as the first argument. The test grants clipboard write permission to the Chromium test origin.

## Build and update behavior

`build.mjs` uses esbuild's JS API. An exact package alias resolves `@bitwarden/sdk-internal` to the browser `index.js` for both the core and the shared second-password module. The build checks for one copy of the WASM glue and two WASM assets.

The esbuild file loader generates URL exports for the SIMD and MVP imports in [sdk.ts](src/core/sdk.ts). The build replaces those URLs with the final SHA-256-based filenames before hashing the JavaScript. The core's SIMD probe selects the appropriate URL at runtime. No separate URL configuration is needed.

Every file except `index.html` and `sw.js` has a content hash, including the manifest and icons. Registration uses `updateViaCache: "none"`. The worker installs a complete offline shell including both SDK variants. It tries the network first for the page, serves only named shell assets from cache and ignores all proxy routes. Returning to the foreground checks for updates. A new worker can take over immediately, while an unlocked session can reload from Settings without interrupting an edit.

## Card locks

New cards and cards without a local choice start locked. In the item view, **Not locked** and **Locked with second password** only change how this device interprets the stored fields. To actually add or remove encryption, use **Edit** and save with the switch on or off.

The shared card lock module transforms the number, security code and complete expiry dates in 2020–2059. Other clients see ordinary card fields and may fill the stored values. A verified legacy unlock replaces the old custom field on writable cards. If the save fails, the original stays readable and conversion is retried on the next reveal.

The per-account choices and password check live in IndexedDB and are removed on logout. On a new device even a wrong password can yield plausible details. Compare the result with the physical card before choosing **That's right**. A reveal or copy lasts at most for that view.

**Settings → Remember second password** defaults to 5 minutes since the last use. Choose Every time, 1, 5 or 15 minutes, or Until the vault locks. Only the derived key is remembered, in memory. **Forget now** on a locked card clears it and hides the details again. Expiry, locking, logout, switching accounts, a stale check, changing or undoing the second password, and reloading the page also clear it. If the key expires during an edit, saving changed details asks again. Older v1 cards still need the password for conversion.

Until the device has a password check, Settings disables password changes and Edit disables changes to locked details and the lock switch. You can still edit other fields. To confirm, show the expiry on a locked card and compare it with the physical card before tapping **That's right**.

When changing the password, select every card that uses the current password and leave plain cards unchecked. Only one password can be verified on a device. Keep the old password for any skipped or failed cards.

When you confirm, the PWA saves a SHA-256 fingerprint of each locked card’s stored number, security code and expiry alongside the local check. Local writes update the affected fingerprints. Sync compares previously tracked cards and leaves newly discovered cards for the next confirmation. A changed password or a change to any of those fields on another device makes the check stale. Older checks without fingerprints also need one new confirmation.

While the check is stale, enter the current second password to preview a card. Even the old password can show plausible values. Compare the expiry and other details with the physical card before tapping **That's right**. This restores protected edits, password changes and undo. Editing unrelated fields or adding another card cannot confirm a stale password.

Before updating any selected card, the app saves a timestamped copy of the encrypted records, previous check and lock choices in IndexedDB. **Settings → Undo last change** restores the previous stored details and check, preserving unrelated edits. It replaces later changes to the number, security code and expiry. The backup lasts until undo, the next change or logout. Change and Undo always ask for both passwords.

For the live memory check, set `BW_TEST_PW` for the Vaultwarden test account and run `py -3 apps/flat-web/test/core/card_memory.py`. It uses the release build and Playwright's clock on iPhone 15 WebKit, then deletes its two test cards and verifies cleanup.

The optional `test/core/card_webkit.py` check uses live test accounts, launches the release build on a random loopback port and removes its own test cards. See its usage instructions before running it.

For the live two-device test, set `BW_TEST_PW` for the Vaultwarden test account and run `py -3 apps/flat-web/test/core/card_sync.py`. It uses independent Chromium and iPhone WebKit profiles, restores the original test password and verifies cleanup after sync.
