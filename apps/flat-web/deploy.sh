#!/usr/bin/env bash
# Puts apps/flat-web/dist on srv1 as https://bw.yutsukey.com. Uploads to a fresh directory next to
# the live one and swaps them with two renames, so a visitor never gets a half-copied app.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dist="$here/dist"
host=srv1
root=/var/www/bw.yutsukey.com
[ -f "$dist/index.html" ] || { echo "No build: $dist/index.html is missing (run: node apps/flat-web/build.mjs)." >&2; exit 1; }
[ -f "$dist/sw.js" ] || { echo "No service worker in $dist." >&2; exit 1; }
stamp=$(date +%Y%m%d-%H%M%S)
ssh -o BatchMode=yes "$host" "rm -rf $root.new && mkdir -p $root.new"
tar -C "$dist" -cf - . | ssh -o BatchMode=yes "$host" "tar -C $root.new -xf - && find $root.new -type d -exec chmod 755 {} + && find $root.new -type f -exec chmod 644 {} + && rm -rf $root.old && mv $root $root.old && mv $root.new $root && echo deployed $stamp"
