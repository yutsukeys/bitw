/*
 * Service worker. build.mjs fills in BUILD and PRECACHE; everything it lists except "./" has a
 * content hash in its name, so a cached copy is never stale and only the page itself (network
 * first) and this file decide which version runs.
 */
const BUILD = "__BUILD__";
const PRECACHE = __PRECACHE__;
const CACHE = `flat-${BUILD}`;
const SCOPE_PATH = new URL(self.registration.scope).pathname;
// Server traffic goes through the site's proxy under these prefixes and is never cached.
const SERVER_PATH = /^(us|eu|vw)(\/|$)/;
const ASSETS = new Set(PRECACHE.slice(1));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith("flat-") && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE_PATH)) {
    return;
  }
  const path = url.pathname.slice(SCOPE_PATH.length);
  if (SERVER_PATH.test(path)) {
    return;
  }
  if (path === "" || path === "index.html") {
    event.respondWith(page(request));
  } else if (ASSETS.has(path)) {
    event.respondWith(asset(request));
  }
});

// Keep the offline shell and its assets from the same completed installation. A newer
// network page can reference a bundle that has not finished installing yet.
async function page(request) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response.ok) {
      return response;
    }
  } catch {
    // The cached page is also used when a deployment briefly returns an error.
  }
  return (await caches.match("./", { cacheName: CACHE })) ?? Response.error();
}

async function asset(request) {
  const cached = await caches.match(request, { cacheName: CACHE, ignoreSearch: true });
  return cached ?? fetch(request);
}
