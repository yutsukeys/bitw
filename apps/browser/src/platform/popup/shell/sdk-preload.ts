import { importSdkWasm } from "@bitwarden/common/platform/services/sdk/wasm-simd";

/**
 * Starts loading and compiling the SDK's WebAssembly as soon as the popup loads, instead of after
 * the app's script has been parsed: the compile then overlaps the parse. `BrowserSdkLoadService`
 * imports the same module later and gets this one, since a module loads only once.
 */
void importSdkWasm().catch(() => {
  // BrowserSdkLoadService reports a failure when it imports the module itself.
});
