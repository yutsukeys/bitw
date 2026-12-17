// Use esbuild's JS API. The CLI fails on this Windows path.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const publicDir = join(root, "public");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const watch = flag("watch");
const serve = watch || flag("serve");
const dev = watch || flag("dev");
const hex = (data) => createHash("sha256").update(data).digest("hex").slice(0, 12);
const hashedName = (name, data) => {
  const ext = name.endsWith(".webmanifest") ? ".webmanifest" : extname(name);
  return `${name.slice(0, -ext.length)}.${hex(data)}${ext}`;
};

const MANIFEST = {
  name: "Vault",
  short_name: "Vault",
  description: "Bitwarden vault with second-password cards",
  start_url: "./",
  scope: "./",
  display: "standalone",
  orientation: "any",
  background_color: "#ffffff",
  theme_color: "#ffffff",
};

/** Turns one esbuild result into dist/: hashed names, index.html, manifest, sw.js. */
function emit(outputFiles) {
  const files = new Map(); // final name -> contents
  const rename = new Map(); // esbuild's name -> final name
  const isEntry = (p) =>
    /^app\.(js|css)$/.test(basename(p)) || /^app\.(js|css)\.map$/.test(basename(p));

  // Assets esbuild copied (the SDK .wasm files): esbuild's own hash is base32, re-hash as hex.
  for (const f of outputFiles) {
    if (isEntry(f.path)) {
      continue;
    }
    const esbuildName = basename(f.path);
    const plain = esbuildName.replace(/\.[A-Z0-9]{8}(\.[a-z0-9]+)$/, "$1");
    const name = hashedName(plain, f.contents);
    rename.set(esbuildName, name);
    files.set(name, f.contents);
  }
  for (const f of outputFiles) {
    const name = basename(f.path);
    if (!/^app\.(js|css)$/.test(name)) {
      continue;
    }
    let text = f.text;
    for (const [from, to] of rename) {
      text = text.split(from).join(to);
    }
    files.set(hashedName(name, text), Buffer.from(text));
  }

  // Static files (icons).
  const statics = new Map(); // source name -> final name
  for (const name of readdirSync(publicDir)) {
    const data = readFileSync(join(publicDir, name));
    const out = hashedName(name, data);
    statics.set(name, out);
    files.set(out, data);
  }
  const need = (name) => {
    const out = statics.get(name);
    if (!out) {
      throw new Error(`public/${name} is missing`);
    }
    return out;
  };
  const manifest = JSON.stringify(
    {
      ...MANIFEST,
      icons: [
        { src: need("icon-192.png"), sizes: "192x192", type: "image/png", purpose: "any" },
        { src: need("icon-512.png"), sizes: "512x512", type: "image/png", purpose: "any" },
        {
          src: need("icon-maskable-512.png"),
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    },
    null,
    2,
  );
  const manifestName = hashedName("manifest.webmanifest", manifest);
  files.set(manifestName, Buffer.from(manifest));

  const finalOf = (prefix, ext) =>
    [...files.keys()].find((n) => n.startsWith(prefix) && n.endsWith(ext) && !n.endsWith(".map"));
  const appJs = finalOf("app.", ".js");
  const appCss = finalOf("app.", ".css");
  const slots = {
    "app.js": appJs,
    "app.css": appCss,
    manifest: manifestName,
    "icon.svg": need("icon.svg"),
    "apple-touch-icon.png": need("apple-touch-icon.png"),
  };
  const html = readFileSync(join(root, "index.html"), "utf8").replace(
    /\{\{([^}]+)\}\}/g,
    (_, key) => {
      if (!slots[key]) {
        throw new Error(`index.html: unknown slot ${key}`);
      }
      return slots[key];
    },
  );
  files.set("index.html", Buffer.from(html));

  // Both SDK variants must be available offline, even if SIMD support changes.
  const precache = ["./", ...files.keys()].filter((name) => name !== "index.html");
  const build = hex(precache.join("\n") + html);
  const sw = readFileSync(join(root, "sw.js"), "utf8")
    .replace("__BUILD__", build)
    .replace("__PRECACHE__", JSON.stringify(precache));
  files.set("sw.js", Buffer.from(sw));

  mkdirSync(dist, { recursive: true });
  for (const [name, data] of files) {
    const path = join(dist, name);
    if (
      watch &&
      existsSync(path) &&
      HASHED_NAME.test(name) &&
      statSync(path).size === data.length
    ) {
      continue;
    }
    writeFileSync(path, data);
  }
  for (const name of readdirSync(dist)) {
    if (HASHED_NAME.test(name) && !files.has(name)) {
      rmSync(join(dist, name));
    }
  }
  return { files: files.size, js: appJs, bytes: files.get(appJs).length, build };
}
const HASHED_NAME = /\.[0-9a-f]{12}\.[a-z0-9]+$/;

const options = {
  absWorkingDir: root,
  entryPoints: { app: join(root, "src/main.ts") },
  outdir: dist,
  bundle: true,
  format: "esm",
  target: ["safari16.4", "chrome111", "firefox115"],
  minify: !dev,
  sourcemap: dev ? "inline" : false,
  write: false,
  metafile: true,
  plugins: [
    {
      name: "flat-web",
      setup(build) {
        // Both the envelope and core must use the browser entry point, never the Node main.
        build.onResolve({ filter: /^@bitwarden\/sdk-internal$/ }, () => ({
          path: join(root, "../../node_modules/@bitwarden/sdk-internal/index.js"),
        }));
        if (watch) {
          build.onLoad({ filter: /[\\/]main\.ts$/ }, ({ path }) => ({
            contents: readFileSync(path, "utf8"),
            loader: "ts",
            watchDirs: [publicDir],
            watchFiles: [
              join(root, "index.html"),
              join(root, "sw.js"),
              ...readdirSync(publicDir).map((name) => join(publicDir, name)),
            ],
          }));
        }
        build.onEnd((result) => {
          if (result.errors.length) return;
          const glue = Object.keys(result.metafile.inputs).filter((p) =>
            p.endsWith("/bitwarden_wasm_internal_bg.js"),
          );
          if (
            glue.length !== 1 ||
            result.outputFiles.filter((f) => f.path.endsWith(".wasm")).length !== 2
          ) {
            throw new Error("Expected one SDK instance and two WASM variants");
          }
          const r = emit(result.outputFiles);
          console.log("Built " + r.files + " files in dist/ · " + r.js + " · " + r.build);
        });
      },
    },
  ],
  legalComments: "none",
  // The SDK's .wasm files are imported by src/core/sdk.ts and come out as URLs.
  loader: { ".wasm": "file" },
  assetNames: "[name].[hash]",
  tsconfig: join(root, "tsconfig.json"),
  define: {
    FLAT_DEV: String(dev),
  },
  logLevel: "warning",
};

if (watch) {
  // The proxy resolves its static root before the asynchronous first rebuild can finish.
  mkdirSync(dist, { recursive: true });
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
if (serve) {
  const port = args.find((arg) => arg.startsWith("--port="))?.split("=")[1];
  if (port) process.argv.push("--port", port);
  process.argv.push("--csp");
  await import("./dev-server.mjs");
}
