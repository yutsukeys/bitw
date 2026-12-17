#!/usr/bin/env node
/**
 * Development server for the flat-web PWA. Serves a directory and reproduces the production proxy
 * layout of bw.yutsukey.com (hosting/bw.Caddyfile), so the app talks to the same paths it does in
 * production:
 *   /us/{api,identity,notifications,icons}/*  -> Bitwarden US cloud
 *   /eu/{api,identity,notifications,icons}/*  -> Bitwarden EU cloud
 *   /vw/{api,identity,notifications,icons,attachments}/* -> https://vault.yutsukey.com
 * Any other /us, /eu or /vw path is a 404. Nothing else is proxied. Listens on 127.0.0.1 only.
 *
 * usage: node apps/flat-web/dev-server.mjs [--dir <path>] [--port <n>] [--csp]
 *   --dir   directory to serve (default: apps/flat-web/dist)
 *   --port  port (default 8790; 0 picks a free one). The chosen URL is printed on start.
 *   --csp   send the production Content-Security-Policy, to catch CSP problems early
 */
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const root = await realpath(path.resolve(option("--dir", path.join(here, "dist"))));
const port = Number(option("--port", "8790"));
const withCsp = args.includes("--csp");

const CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https://icons.bitwarden.net https://icons.bitwarden.eu; font-src 'self'; " +
  "connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src 'none'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

// Official servers get the official web vault's Origin and nothing that names this site, as in the
// Caddyfile's (bw_official_up) snippet.
const ROUTES = {
  us: {
    api: { host: "api.bitwarden.com", origin: "https://vault.bitwarden.com" },
    identity: { host: "identity.bitwarden.com", origin: "https://vault.bitwarden.com" },
    notifications: { host: "notifications.bitwarden.com", origin: "https://vault.bitwarden.com" },
    icons: { host: "icons.bitwarden.net", origin: "https://vault.bitwarden.com" },
  },
  eu: {
    api: { host: "api.bitwarden.eu", origin: "https://vault.bitwarden.eu" },
    identity: { host: "identity.bitwarden.eu", origin: "https://vault.bitwarden.eu" },
    notifications: { host: "notifications.bitwarden.eu", origin: "https://vault.bitwarden.eu" },
    icons: { host: "icons.bitwarden.eu", origin: "https://vault.bitwarden.eu" },
  },
};
// Vaultwarden keeps the prefix (it serves /api, /identity… itself) and gets the request as sent,
// minus cookies, like the Caddyfile's /vw block.
const VW_HOST = "vault.yutsukey.com";
const VW_PARTS = new Set(["api", "identity", "notifications", "icons", "attachments"]);

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);
const OFFICIAL_DROP_UP = new Set([
  "origin",
  "referer",
  "cookie",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cdn-loop",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
]);
const OFFICIAL_DROP_DOWN = new Set([
  "set-cookie",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "strict-transport-security",
]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

/** Where a /us|/eu|/vw request goes: { host, path, official, origin } or null for a 404. */
function upstreamFor(urlPath) {
  const match = /^\/(us|eu|vw)\/([^/?]+)(\/[^?]*)?(\?.*)?$/.exec(urlPath);
  if (!match || !match[3] || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|%2f|%5c|\\/i.test(match[3])) {
    return null;
  }
  const [, server, part, rest = "/", query = ""] = match;
  if (server === "vw") {
    return VW_PARTS.has(part)
      ? { host: VW_HOST, path: `/${part}${rest}${query}`, official: false, origin: null }
      : null;
  }
  const route = Object.hasOwn(ROUTES[server], part) && ROUTES[server][part];
  return route
    ? { host: route.host, path: `${rest}${query}`, official: true, origin: route.origin }
    : null;
}

function upstreamHeaders(req, target) {
  const headers = Object.create(null);
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "cookie") {
      continue;
    }
    if (target.official && OFFICIAL_DROP_UP.has(lower)) {
      continue;
    }
    headers[name] = value;
  }
  headers.host = target.host;
  if (target.origin) {
    headers.origin = target.origin;
  }
  return headers;
}

function downstreamHeaders(res, target) {
  const headers = Object.create(null);
  for (const [name, value] of Object.entries(res.headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === "set-cookie") {
      continue;
    }
    if (target.official && OFFICIAL_DROP_DOWN.has(lower)) {
      continue;
    }
    headers[name] = value;
  }
  headers["cache-control"] = "no-store";
  return headers;
}

function proxy(req, res, target) {
  const upstream = https.request(
    {
      host: target.host,
      servername: target.host,
      port: 443,
      method: req.method,
      path: target.path,
      headers: upstreamHeaders(req, target),
      timeout: 60_000,
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, downstreamHeaders(up, target));
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
  upstream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain" });
    }
    res.end("Bad gateway");
  });
  req.pipe(upstream);
}

/** WebSocket upgrade (SignalR notifications): a raw TLS pipe after rewriting the request head. */
function proxyUpgrade(req, socket, head) {
  const target = upstreamFor(req.url ?? "/");
  if (!localRequest(req) || !target || req.headers.upgrade?.toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return;
  }
  const headers = upstreamHeaders(req, target);
  headers.connection = "Upgrade";
  headers.upgrade = req.headers.upgrade ?? "websocket";
  const upstream = tls.connect({ host: target.host, port: 443, servername: target.host }, () => {
    let text = `${req.method} ${target.path} HTTP/1.1\r\n`;
    for (const [name, value] of Object.entries(headers)) {
      for (const v of Array.isArray(value) ? value : [value]) {
        text += `${name}: ${v}\r\n`;
      }
    }
    upstream.write(text + "\r\n");
    if (head?.length) {
      upstream.write(head);
    }
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

async function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
  let file = path.resolve(root, "." + urlPath);
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = path.join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) {
    // try_files {path} /index.html: client-side routes get the app shell.
    file = path.join(root, "index.html");
    info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
  }
  file = await realpath(file);
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  const headers = {
    "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": info.size,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  };
  if (withCsp) {
    headers["content-security-policy"] = CSP;
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}

// Keep other sites from using the loopback server as a proxy.
function localRequest(req) {
  const host = "127.0.0.1:" + server.address().port;
  return (
    req.headers.host === host && (!req.headers.origin || req.headers.origin === "http://" + host)
  );
}

const server = http.createServer((req, res) => {
  if (!localRequest(req)) {
    res.writeHead(403).end();
    return;
  }
  const url = req.url ?? "/";
  if (/^\/(us|eu|vw)(\/|$)/.test(url)) {
    const target = upstreamFor(url);
    if (!target) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    proxy(req, res, target);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  serveStatic(req, res).catch(() => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  });
});
server.on("upgrade", proxyUpgrade);
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(`flat-web dev server: http://127.0.0.1:${address.port}/ serving ${root}\n`);
});
