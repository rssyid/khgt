const SHELL_CACHE = "khgt-shell-v5";
const DATE_CACHE = "khgt-dates-v1";
const FONT_CACHE = "khgt-fonts-v1";
const NAV_TIMEOUT_MS = 2500;
const SHELL_ASSET_TIMEOUT_MS = 2000;

const APP_SHELL_URLS = [
    "/",
    "/index.html",
    "/tailwind.css",
    "/styles.css",
    "/theme.js",
    "/app.js",
    "/vendor/html-to-image.min.js",
    "/back.png",
    "/manifest.json",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/icon-maskable-192.png",
    "/icons/icon-maskable-512.png",
    "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches
            .open(SHELL_CACHE)
            .then((cache) =>
                cache.addAll(APP_SHELL_URLS.map((url) => new Request(url, { cache: "reload" })))
            )
    );
});

self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "SKIP_WAITING") {
        self.skipWaiting();
    }
});

self.addEventListener("activate", (event) => {
    const validCaches = new Set([SHELL_CACHE, DATE_CACHE, FONT_CACHE]);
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

function offlineDateResponse() {
    return new Response(
        JSON.stringify({
            offline: true,
            detail: "Tanggal ini belum tersimpan di perangkat. Sambungkan ke internet untuk membukanya.",
        }),
        {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" },
        }
    );
}

function isImmutableShellAsset(pathname) {
    return (
        pathname === "/back.png" ||
        pathname.startsWith("/vendor/") ||
        pathname.startsWith("/icons/")
    );
}

function handleNetworkFirstWithTimeout(request, cacheName, timeoutMs, fallbackUrl) {
    let lastResponse = null;
    let timerId = null;

    const networkFetch = fetch(request)
        .then((res) => {
            lastResponse = res;
            if (res && res.ok) {
                const copy = res.clone();
                caches.open(cacheName).then((cache) => cache.put(fallbackUrl || request, copy));
                return res;
            }
            return null;
        })
        .catch(() => null);

    const timeoutPromise = new Promise((resolve) => {
        timerId = setTimeout(() => resolve(null), timeoutMs);
    });

    return Promise.race([networkFetch, timeoutPromise]).then((res) => {
        if (timerId !== null) clearTimeout(timerId);
        if (res) return res;
        return caches
            .open(cacheName)
            .then((cache) =>
                cache
                    .match(fallbackUrl || request, { ignoreSearch: Boolean(fallbackUrl) })
                    .then((cached) => {
                        if (cached) return cached;
                        if (fallbackUrl === "/") {
                            return cache.match("/index.html", { ignoreSearch: true });
                        }
                        return null;
                    })
            )
            .then((cached) => {
                if (cached) return cached;
                return networkFetch.then((late) => late || lastResponse || Response.error());
            });
    });
}

function handleDateApiRequest(request) {
    return caches.open(DATE_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
            if (cached) return cached;
            return fetch(request)
                .then((res) => {
                    if (res && res.ok) {
                        cache.put(request, res.clone());
                    }
                    return res;
                })
                .catch(() => offlineDateResponse());
        })
    );
}

function handleStaleWhileRevalidate(request, cacheName) {
    return caches.open(cacheName).then((cache) =>
        cache.match(request).then((cached) => {
            const networkPromise = fetch(request)
                .then((res) => {
                    if (res && res.ok) {
                        cache.put(request, res.clone());
                    }
                    return res;
                })
                .catch(() => cached || Response.error());
            return cached || networkPromise;
        })
    );
}

function handleCacheFirst(request, cacheName) {
    return caches.open(cacheName).then((cache) =>
        cache.match(request).then((cached) => {
            if (cached) return cached;
            return fetch(request)
                .then((res) => {
                    if (res && res.ok) {
                        cache.put(request, res.clone());
                    }
                    return res;
                })
                .catch(() => Response.error());
        })
    );
}

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;

    let url;
    try {
        url = new URL(event.request.url);
    } catch (_) {
        return;
    }

    if (url.origin === self.location.origin) {
        if (
            url.pathname === "/sw.js" ||
            url.pathname.startsWith("/api/sirah") ||
            url.pathname === "/api/health" ||
            url.pathname.startsWith("/api/dates/")
        ) {
            return;
        }

        if (url.pathname.startsWith("/api/date/")) {
            event.respondWith(handleDateApiRequest(event.request));
            return;
        }

        if (event.request.mode === "navigate") {
            event.respondWith(
                handleNetworkFirstWithTimeout(event.request, SHELL_CACHE, NAV_TIMEOUT_MS, "/")
            );
            return;
        }

        if (isImmutableShellAsset(url.pathname)) {
            event.respondWith(handleCacheFirst(event.request, SHELL_CACHE));
            return;
        }

        event.respondWith(
            handleNetworkFirstWithTimeout(event.request, SHELL_CACHE, SHELL_ASSET_TIMEOUT_MS)
        );
        return;
    }

    if (url.hostname === "fonts.gstatic.com") {
        event.respondWith(handleCacheFirst(event.request, FONT_CACHE));
        return;
    }

    if (url.hostname === "fonts.googleapis.com") {
        event.respondWith(handleStaleWhileRevalidate(event.request, FONT_CACHE));
    }
});
