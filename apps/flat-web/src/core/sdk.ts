/**
 * Loads Bitwarden's SDK (`@bitwarden/sdk-internal`) in a plain page.
 *
 * The build must bundle `.wasm` imports with esbuild's "file" loader (`loader: { ".wasm": "file" }`),
 * which copies both builds next to the bundle under content-hashed names and gives their URLs here.
 * The card lock module imports `PureCrypto` from the same package, so both share this one instance.
 */
import * as sdk from "@bitwarden/sdk-internal";
import mvpWasmUrl from "@bitwarden/sdk-internal/bitwarden_wasm_internal_bg.mvp.wasm";
import simdWasmUrl from "@bitwarden/sdk-internal/bitwarden_wasm_internal_bg.wasm";

export type Sdk = typeof sdk;

// Same probe as libs/common/src/platform/services/sdk/wasm-simd.ts: the smallest module using a SIMD
// opcode. SIMD is the newest feature the SDK build enables, so engines that compile this run it.
// prettier-ignore
const SIMD_PROBE = Uint8Array.of(
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x0a, 0x01, 0x08, 0x00, 0x41, 0x00, 0xfd, 0x0f, 0xfd, 0x62, 0x0b,
);

function simdSupported(): boolean {
  try {
    const module = new WebAssembly.Module(SIMD_PROBE);
    return new WebAssembly.Instance(module) instanceof WebAssembly.Instance;
  } catch {
    return false;
  }
}

/** The URL of the .wasm this engine runs; the service worker precaches both. */
export function sdkWasmUrl(): string {
  // esbuild's file loader turns these imports into URLs; the package's own .d.ts says otherwise.
  return (simdSupported() ? simdWasmUrl : mvpWasmUrl) as unknown as string;
}

let loading: Promise<Sdk> | null = null;

export function loadSdk(): Promise<Sdk> {
  loading ??= instantiate().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

async function instantiate(): Promise<Sdk> {
  if (typeof WebAssembly !== "object") {
    throw new Error("This browser does not run WebAssembly");
  }
  const url = new URL(sdkWasmUrl(), document.baseURI).href;
  // Every import of the .wasm comes from the wasm-bindgen glue module, which the package's index
  // re-exports in full.
  const imports = {
    "./bitwarden_wasm_internal_bg.js": sdk as unknown as WebAssembly.ModuleImports,
  };
  let instance: WebAssembly.Instance;
  try {
    ({ instance } = await WebAssembly.instantiateStreaming(fetch(url), imports));
  } catch {
    // Servers that do not send application/wasm make instantiateStreaming fail.
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not load the SDK (${response.status})`);
    }
    ({ instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports));
  }
  // `init` (index.js) hands the instance to the glue; the package's typings leave it out.
  (sdk as unknown as { init(exports: WebAssembly.Exports): void }).init(instance.exports);
  sdk.init_sdk(sdk.LogLevel.Warn);
  return sdk;
}
