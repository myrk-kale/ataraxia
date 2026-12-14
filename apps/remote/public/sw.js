// Keeps the shell of the app so it opens at once and without a network. Everything live (the
// signaling socket, the ICE servers) never touches it: those are not GET requests for files.
const CACHE = "ataraxia-remote-v3";
const SHELL = ["/", "/manifest.webmanifest", "/favicon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith("/signal/") || url.pathname === "/turn" || url.pathname === "/health") {
    return;
  }
  if (request.mode === "navigate" || url.pathname === "/manifest.webmanifest") {
    // The page and manifest: network first, so UI and WebAPK updates are seen; cached copy offline.
    const cacheKey = request.mode === "navigate" ? "/" : "/manifest.webmanifest";
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(cacheKey, copy));
          }
          return response;
        })
        .catch(() => caches.match(cacheKey)),
    );
    return;
  }
  // Built files carry a hash in their name: the cached copy is always right.
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        }),
    ),
  );
});
