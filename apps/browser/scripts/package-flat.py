"""Package apps/browser/build (a Firefox production build) as the unlisted add-on.

usage: python apps/browser/scripts/package-flat.py <repo root> <version> <out dir>

The build writes the upstream manifest. This sets the version, this add-on's own id (the upstream id
belongs to the upstream add-on) and the data collection declaration, and leaves out source maps.
"""
import json
import os
import sys
import zipfile

repo, version, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
build = os.path.join(repo, "apps", "browser", "build")
manifest = json.load(open(os.path.join(build, "manifest.json"), encoding="utf-8"))
if manifest.get("manifest_version") != 2:
    sys.exit("build/ is not the Firefox (MV2) build")
manifest["version"] = version
manifest["browser_specific_settings"]["gecko"]["id"] = "bitwarden-flat@yutsukey.com"
manifest["browser_specific_settings"]["gecko"]["data_collection_permissions"] = {
    "required": ["authenticationInfo", "personallyIdentifyingInfo"]
}
os.makedirs(out_dir, exist_ok=True)
out = os.path.join(out_dir, f"bitwarden-flat-firefox-{version}.xpi")
count = 0
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for base, _dirs, files in os.walk(build):
        for name in sorted(files):
            if name.endswith(".map"):
                continue
            full = os.path.join(base, name)
            rel = os.path.relpath(full, build).replace(os.sep, "/")
            if rel == "manifest.json":
                z.writestr(rel, json.dumps(manifest, indent=2, ensure_ascii=False))
            else:
                z.write(full, rel)
            count += 1
print(f"wrote {out}: {count} files, {os.path.getsize(out) / 1e6:.2f} MB, version {version}")
