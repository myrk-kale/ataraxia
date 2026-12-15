// Keeps the shell of the app so it opens at once and without a network. Everything live (the
// signaling socket, the ICE servers) never touches it: those are not GET requests for files.
const CACHE = "ataraxia-remote-v4";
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

self.addEventListener("push", (event) => {
  let payload = {
    title: "Ataraxia",
    body: "Your agent needs your decision.",
    tag: "ataraxia-alert",
    url: "/",
    kind: "permission",
    sessionId: null,
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" && parsed.title ? parsed.title : payload.title,
          body: typeof parsed.body === "string" && parsed.body ? parsed.body : payload.body,
          tag: typeof parsed.tag === "string" && parsed.tag ? parsed.tag : payload.tag,
          url: typeof parsed.url === "string" && parsed.url.startsWith("/") ? parsed.url : payload.url,
          kind: typeof parsed.kind === "string" ? parsed.kind : payload.kind,
          sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      const viewingSameChat =
        payload.sessionId &&
        windowClients.some(
          (client) =>
            client.visibilityState === "visible" &&
            client.focused &&
            typeof client.url === "string" &&
            client.url.endsWith(`#/chat/${payload.sessionId}`),
        );
      if (viewingSameChat) {
        return;
      }
      if (self.navigator && typeof self.navigator.setAppBadge === "function") {
        self.navigator.setAppBadge().catch(() => undefined);
      }
      return self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: payload.tag,
        renotify: true,
        requireInteraction: payload.kind === "permission" || payload.kind === "question",
        data: { url: payload.url },
      });
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl =
    event.notification.data && typeof event.notification.data.url === "string" && event.notification.data.url.startsWith("/")
      ? event.notification.data.url
      : "/";
  const hashIndex = targetUrl.indexOf("#");
  const path = hashIndex >= 0 ? targetUrl.slice(hashIndex + 1) : "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      if (self.navigator && typeof self.navigator.clearAppBadge === "function") {
        self.navigator.clearAppBadge().catch(() => undefined);
      }
      for (const client of windowClients) {
        if ("focus" in client) {
          client.postMessage({ type: "ataraxia:navigate", path });
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
