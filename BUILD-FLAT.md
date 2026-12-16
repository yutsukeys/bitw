# Building the Firefox add-on (Bitwarden Flat)

This repository is a fork of [bitwarden/clients](https://github.com/bitwarden/clients). The add-on
is the browser extension in `apps/browser`, built for Firefox (Manifest V2) with the fork's
changes. Nothing is downloaded or generated outside the steps below.

## Requirements

- Node.js 24 (built with v24.14.0; `.nvmrc` names the major version) and npm 11 (built with 11.9.0)
- Python 3.10 or later, for the last step only (standard library, no packages)
- Built on Windows 11; the same commands work on Linux and macOS
- About 8 GB of free memory for the bundler

## Steps

From the repository root:

```sh
npm ci
cd apps/browser
npm run build:prod:firefox
cd ../..
python apps/browser/scripts/package-flat.py . <version> dist-flat
```

`npm run build:prod:firefox` runs webpack in production mode and writes the extension to
`apps/browser/build/`. `package-flat.py` zips that directory as
`dist-flat/bitwarden-flat-firefox-<version>.xpi`. It changes one file, `manifest.json`: it sets the
version, the add-on id `bitwarden-flat@yutsukey.com` and the `data_collection_permissions`
declaration. It leaves out the `.map` files.

`<version>` is the version of the submitted file, for example `2026.11.16`.

## Notes for comparing the result

- The JavaScript is bundled and minified by webpack (terser); the build is not obfuscated.
- `apps/browser/src/platform/popup/shell/vault-preview.templates.ts` is a generated file that is
  checked in. `apps/browser/scripts/gen-vault-preview-templates.py` produced it from a capture of
  the popup's own rendered page; the build does not run that script.
- The WebAssembly module in the build comes from the `@bitwarden/sdk-internal` npm package, at the
  version pinned in `package-lock.json`.
