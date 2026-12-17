// Bundles the core test harness into test/core/out with the esbuild JS API (the esbuild CLI binary
// fails on this Windows path). The SDK .wasm builds are copied with content hashes by the file loader.
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
await mkdir(out, { recursive: true });
const result = await esbuild.build({
  entryPoints: { harness: path.join(here, "harness.ts") },
  outdir: out,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["safari16", "chrome110"],
  loader: { ".wasm": "file" },
  assetNames: "[name].[hash]",
  sourcemap: false,
  metafile: true,
  logLevel: "warning",
});
await copyFile(path.join(here, "harness.html"), path.join(out, "harness.html"));
for (const [file, info] of Object.entries(result.metafile.outputs)) {
  console.log(path.basename(file), info.bytes);
}
