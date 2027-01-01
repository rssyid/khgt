const CACHE_NAME = "khgt-shell-v1";
const DATE_CACHE_NAME = "khgt-dates-v1";
const APP_SHELL_URLS = [
    "/",
    "/index.html",
    "/tailwind.css",
    "/styles.css",
    "/theme.js",
    "/app.js",
    "/back.png",
    "/manifest.json",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then((cache) => cache.addAll(APP_SHELL_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    const validCaches = new Set([CACHE_NAME, DATE_CACHE_NAME]);
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((key) => !validCaches.has(key))
                        .map((key) => caches.delete(key))
                )
            )
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;

    let url;
    try {
        url = new URL(event.request.url);
    } catch (_) {
        return;
    }

    if (url.origin === self.location.origin) {
        if (url.pathname.startsWith("/api/sirah") || url.pathname === "/api/health") {
            return;
        }

        if (url.pathname.startsWith("/api/date/")) {
            event.respondWith(
                caches.open(DATE_CACHE_NAME).then((cache) =>
                    cache.match(event.request).then((cached) => {
                        if (cached) return cached;
                        return fetch(event.request).then((res) => {
                            if (res && res.ok) {
                                cache.put(event.request, res.clone());
                            }
                            return res;
                        });
                    })
                )
            );
            return;
        }

        event.respondWith(
            fetch(event.request)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
                    }
                    return res;
                })
                .catch(() =>
                    caches.match(event.request).then((cached) => {
                        if (cached) return cached;
                        if (event.request.mode === "navigate") {
                            return caches
                                .match("/")
                                .then((fallback) => fallback || Response.error());
                        }
                        return Response.error();
                    })
                )
        );
        return;
    }

    if (
        url.hostname === "cdnjs.cloudflare.com" ||
        url.hostname === "fonts.googleapis.com" ||
        url.hostname === "fonts.gstatic.com"
    ) {
        event.respondWith(
            caches.open(CACHE_NAME).then((cache) =>
                cache.match(event.request).then((cached) => {
                    const networkPromise = fetch(event.request)
                        .then((res) => {
                            if (res && res.ok) {
                                cache.put(event.request, res.clone());
                            }
                            return res;
                        })
                        .catch(() => cached || Response.error());
                    return cached || networkPromise;
                })
            )
        );
    }
});
