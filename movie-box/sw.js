const CACHE_NAME = "moviesflix-pwa-v4";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/pwa.css",
  "./js/db.js",
  "./js/scraper.js",
  "./js/tmdb.js",
  "./js/app.js",
  "./assets/fontawesome/css/all.min.css",
  "./assets/fonts/jost.woff2",
  "./assets/fonts/instrument-sans.woff2",
  "./assets/fonts/source-code-pro.woff2",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Never intercept Cloudflare Worker proxy/TMDB calls or direct video streams
  if (url.pathname.includes("/proxy") || url.pathname.includes("/tmdb/") || req.destination === "video") {
    return;
  }

  // Cache TMDB poster/backdrop images stale-while-revalidate
  if (url.hostname === "image.tmdb.org") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => hit);
        return hit || networkPromise;
      })
    );
    return;
  }

  // Same-origin app shell assets: cache-first with background refresh
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const fetched = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === "basic") {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || fetched;
      })
    );
  }
});
