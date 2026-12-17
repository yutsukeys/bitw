#!/usr/bin/env bash
# One-time setup of bw.yutsukey.com on srv1: appends hosting/bw.Caddyfile to the live Caddyfile,
# validates it, keeps a dated backup, installs a placeholder page and reloads Caddy. If the reload
# fails, the backup goes back in place and Caddy is reloaded with it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
host=srv1
if ssh -o BatchMode=yes "$host" 'grep -q "^bw.yutsukey.com" /etc/caddy/Caddyfile'; then
  echo "bw.yutsukey.com is already in the Caddyfile; nothing to do." >&2
  exit 0
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
scp -q "$host:/etc/caddy/Caddyfile" "$tmp/Caddyfile"
{ cat "$tmp/Caddyfile"; printf '\n'; cat "$here/bw.Caddyfile"; } > "$tmp/Caddyfile.new"
printf '<!doctype html><meta charset="utf-8"><title>Vault</title><p>Coming soon.</p>\n' > "$tmp/index.html"
scp -q "$tmp/Caddyfile.new" "$host:/tmp/Caddyfile.bw"
scp -q "$tmp/index.html" "$host:/tmp/bw-index.html"
ssh -o BatchMode=yes "$host" 'set -e
  caddy validate --config /tmp/Caddyfile.bw --adapter caddyfile
  stamp=$(date +%Y%m%d-%H%M%S)
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak.$stamp
  install -d -m 755 /var/www/bw.yutsukey.com
  [ -e /var/www/bw.yutsukey.com/index.html ] || install -m 644 /tmp/bw-index.html /var/www/bw.yutsukey.com/index.html
  cp /tmp/Caddyfile.bw /etc/caddy/Caddyfile
  if systemctl reload caddy; then
    echo "Caddy reloaded; backup at /etc/caddy/Caddyfile.bak.$stamp"
  else
    cp /etc/caddy/Caddyfile.bak.$stamp /etc/caddy/Caddyfile
    systemctl reload caddy
    echo "Reload failed; the previous Caddyfile is back in place." >&2
    exit 1
  fi'
