const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");

function assertValidPng(diskPath, minBytes = 500) {
    assert.ok(fs.existsSync(diskPath), `Missing PNG file: ${diskPath}`);
    const buf = fs.readFileSync(diskPath);
    assert.ok(buf.length > minBytes, `PNG file unexpectedly small (${buf.length} bytes): ${diskPath}`);
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `Not a valid PNG: ${diskPath}`);
}

test("index.html removes Tailwind & html-to-image CDNs and wires PWA metadata, safe areas, banners, and controls", () => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");

    assert.equal(html.includes("cdn.tailwindcss.com"), false, "Should not reference cdn.tailwindcss.com");
    assert.equal(html.includes("cdnjs.cloudflare.com"), false, "Should self-host html-to-image for offline export");
    assert.equal(
        html.includes('src="/vendor/html-to-image.min.js"'),
        false,
        "Should lazy-load /vendor/html-to-image.min.js instead of eager script tag"
    );
    assert.ok(html.includes('src="/khgt-calendar.js"'), "Should load local /khgt-calendar.js");

    const linkTags = html.match(/<link\b[^>]*>/g) || [];
    assert.ok(
        linkTags.some((tag) => tag.includes('rel="preconnect"') && tag.includes('href="https://fonts.googleapis.com"')),
        "Should preconnect to fonts.googleapis.com"
    );
    assert.ok(
        linkTags.some((tag) => tag.includes('rel="preconnect"') && tag.includes('href="https://fonts.gstatic.com"')),
        "Should preconnect to fonts.gstatic.com"
    );
    assert.ok(
        linkTags.some((tag) => tag.includes("fonts.googleapis.com/css2") && tag.includes('media="print"')),
        "Should load Google Fonts non-blocking with media=\"print\""
    );

    const watermarkMatch = html.match(/<img\b[^>]*id="canvasWatermark"[^>]*>/);
    assert.ok(watermarkMatch, "#canvasWatermark image missing");
    assert.ok(watermarkMatch[0].includes('decoding="async"'), '#canvasWatermark should set decoding="async"');

    assert.ok(html.includes("viewport-fit=cover"), "Should enable viewport-fit=cover for safe-area insets");
    assert.ok(html.includes('name="description"'), "Should include meta description");
    assert.ok(html.includes('name="apple-mobile-web-app-status-bar-style"'), "Should include iOS status bar style");
    assert.ok(html.includes('href="/tailwind.css"'), "Should link /tailwind.css");
    assert.ok(html.includes('href="/manifest.json"'), "Should link /manifest.json");
    assert.ok(html.includes('href="/icons/icon-192.png"'), "Should link /icons/icon-192.png");
    assert.ok(html.includes('href="/icons/apple-touch-icon.png"'), "Should link 180px apple-touch-icon");
    assert.ok(html.includes('name="theme-color"'), "Should include theme-color meta tag");

    const captureAreaIdx = html.indexOf('id="captureArea"');
    const resetIdx = html.indexOf('id="resetTeksBtn"');
    const overflowIdx = html.indexOf('id="canvasOverflowWarning"');
    const autoFitIdx = html.indexOf('id="autoFitTextBtn"');
    const offlineBannerIdx = html.indexOf('id="offlineBanner"');
    const swUpdateBannerIdx = html.indexOf('id="swUpdateBanner"');
    const iosGuideIdx = html.indexOf('id="iosInstallGuide"');
    const todayBtnIdx = html.indexOf('id="todayBtn"');

    assert.ok(captureAreaIdx > 0, "#captureArea missing");
    assert.ok(offlineBannerIdx > 0 && offlineBannerIdx < captureAreaIdx, "#offlineBanner must live outside #captureArea");
    assert.ok(swUpdateBannerIdx > 0 && swUpdateBannerIdx < captureAreaIdx, "#swUpdateBanner must live outside #captureArea");
    assert.ok(iosGuideIdx > 0 && iosGuideIdx < captureAreaIdx, "#iosInstallGuide must live outside #captureArea");
    assert.ok(todayBtnIdx > 0 && todayBtnIdx < captureAreaIdx, "#todayBtn must live in toolbar");
    assert.ok(resetIdx > 0 && resetIdx < captureAreaIdx, "#resetTeksBtn must live in #toolbar before #captureArea");
    assert.ok(
        overflowIdx > 0 && overflowIdx < captureAreaIdx,
        "#canvasOverflowWarning must live outside #captureArea"
    );
    assert.ok(autoFitIdx > overflowIdx && autoFitIdx < captureAreaIdx, "#autoFitTextBtn must live in overflow banner");

    const resetTag = html.slice(resetIdx - 30, html.indexOf(">", resetIdx) + 1);
    assert.equal(resetTag.includes("opacity-0"), false, "#resetTeksBtn must be visible on touchscreens");
    assert.equal(resetTag.includes("group-hover:"), false, "#resetTeksBtn must not rely on hover");
});

test("compiled static tailwind.css and self-hosted html-to-image exist", () => {
    const cssPath = path.join(PUBLIC_DIR, "tailwind.css");
    assert.ok(fs.existsSync(cssPath), "public/tailwind.css should exist");
    const css = fs.readFileSync(cssPath, "utf8");
    assert.ok(css.length > 3000, `Expected tailwind.css > 3000 bytes, got ${css.length}`);

    for (const token of ["animate-spin", "bg-amber-50", "border-amber-300", "bg-\\[\\#25D366\\]", "opacity-75"]) {
        assert.ok(css.includes(token), `Missing compiled CSS token: ${token}`);
    }

    const vendorPath = path.join(PUBLIC_DIR, "vendor", "html-to-image.min.js");
    assert.ok(fs.existsSync(vendorPath), "public/vendor/html-to-image.min.js should exist");
    const vendorJs = fs.readFileSync(vendorPath, "utf8");
    assert.ok(vendorJs.length > 5000 && vendorJs.includes("htmlToImage"), "Invalid vendor html-to-image bundle");
});

test("manifest.json is complete with id, icons, shortcuts, and screenshots backed by valid PNGs", () => {
    const manifestPath = path.join(PUBLIC_DIR, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    assert.equal(manifest.id, "/");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.ok(Array.isArray(manifest.display_override) && manifest.display_override.includes("standalone"));
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 4);

    const hasMaskable192 = manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "maskable");
    const hasMaskable512 = manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable");
    assert.ok(hasMaskable192, "manifest.json should include 192x192 maskable icon");
    assert.ok(hasMaskable512, "manifest.json should include 512x512 maskable icon");

    for (const icon of manifest.icons) {
        assert.ok(icon.src.startsWith("/"), `Icon src should be root-relative: ${icon.src}`);
        assertValidPng(path.join(PUBLIC_DIR, icon.src.replace(/^\//, "")));
    }

    assertValidPng(path.join(PUBLIC_DIR, "icons", "apple-touch-icon.png"));

    assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 2, "Should define app shortcuts");
    for (const shortcut of manifest.shortcuts) {
        assert.ok(shortcut.name && shortcut.url && shortcut.url.startsWith("/"));
    }

    assert.ok(Array.isArray(manifest.screenshots) && manifest.screenshots.length >= 2, "Should define screenshots");
    const formFactors = new Set(manifest.screenshots.map((s) => s.form_factor));
    assert.ok(formFactors.has("narrow") && formFactors.has("wide"), "Screenshots should cover narrow and wide");
    for (const shot of manifest.screenshots) {
        assertValidPng(path.join(PUBLIC_DIR, shot.src.replace(/^\//, "")), 5000);
    }
});

test("sw.js precaches core assets, separates font/date caches, and supports controlled SKIP_WAITING updates", () => {
    const sw = fs.readFileSync(path.join(PUBLIC_DIR, "sw.js"), "utf8");
    const requiredAssets = [
        "/tailwind.css",
        "/styles.css",
        "/theme.js",
        "/khgt-calendar.js",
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
    for (const asset of requiredAssets) {
        assert.ok(sw.includes(`"${asset}"`), `sw.js missing app shell asset ${asset}`);
    }

    assert.ok(sw.includes("SKIP_WAITING"), "sw.js should support controlled SKIP_WAITING message");
    assert.ok(sw.includes("ignoreSearch: true"), "sw.js navigation fallback should ignore query params");
    assert.ok(sw.includes("khgt-dates-v1"), "sw.js should keep DATE_CACHE bucket");
    assert.ok(sw.includes("khgt-fonts-v1"), "sw.js should separate FONT_CACHE bucket");
    assert.ok(sw.includes('url.pathname === "/sw.js"'), "sw.js must never cache itself");
    assert.equal(sw.includes("cdnjs.cloudflare.com"), false, "sw.js should no longer depend on cdnjs");
});

test("vercel.json sets no-cache header on /sw.js and manifest content-type on /manifest.json", () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
    const routes = vercel.routes || [];
    const swRoute = routes.find((r) => r.dest === "/public/sw.js");
    const manifestRoute = routes.find((r) => r.dest === "/public/manifest.json");

    assert.ok(swRoute && swRoute.headers, "Missing /sw.js route with headers in vercel.json");
    assert.ok(swRoute.headers["Cache-Control"].includes("no-cache"), "sw.js must disable caching");
    assert.equal(swRoute.headers["Service-Worker-Allowed"], "/");

    assert.ok(manifestRoute && manifestRoute.headers, "Missing /manifest.json route with headers in vercel.json");
    assert.ok(manifestRoute.headers["Content-Type"].includes("application/manifest+json"));
});

test("app.js wires offline sync, date prefetch, SW update flow, iOS guide, and hides installBtn after dismiss", () => {
    const appJs = fs.readFileSync(path.join(PUBLIC_DIR, "app.js"), "utf8");
    for (const token of [
        "syncPendingDrafts",
        "prefetchOfflineDateWindow",
        "flushPendingAutoSaveOnLeave",
        "handleDayRolloverOnResume",
        "SKIP_WAITING",
        "isIosSafari",
        "isStandalonePwa",
        "keepalive: true",
        "/api/dates/range",
        "KHGTCalendar",
        "ensureHtmlToImageLoaded",
        "registerServiceWorker",
        "hadSwController",
    ]) {
        assert.ok(appJs.includes(token), `app.js missing PWA feature token: ${token}`);
    }

    const finallyIdx = appJs.indexOf("deferredInstallPrompt = null;\n                    installBtn.classList.add(\"hidden\")");
    assert.ok(finallyIdx > 0, "installBtn must be hidden in finally block when deferredInstallPrompt is consumed");
});

test("tablet & elderly audit fixes are wired in HTML, SW, CSS, and app.js", () => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
    assert.ok(html.includes('min="2025-06-26"'), "datePicker should set min date");
    assert.ok(html.includes('max="2070-02-11"'), "datePicker should set max date");
    for (const label of [
        'aria-label="Kategori sirah"',
        'aria-label="Judul peristiwa sirah"',
        'aria-label="Isi ringkasan sirah"',
        'aria-label="Sumber atau kitab rujukan"',
    ]) {
        assert.ok(html.includes(label), `Missing editable accessibility label: ${label}`);
    }

    const sw = fs.readFileSync(path.join(PUBLIC_DIR, "sw.js"), "utf8");
    assert.ok(sw.includes('"khgt-shell-v7"'), "sw.js should bump shell cache to v7");
    assert.ok(sw.includes("isImmutableShellAsset"), "sw.js should serve immutable assets cache-first");
    assert.ok(sw.includes("res && res.ok"), "sw.js should only accept ok network responses before caching/returning");
    assert.ok(sw.includes('cache: "reload"'), "sw.js install precache should bypass stale HTTP cache");
    assert.ok(sw.includes("handleStaleWhileRevalidate"), "sw.js should implement handleStaleWhileRevalidate");
    assert.ok(
        /handleStaleWhileRevalidate\([^;]*SHELL_CACHE/.test(sw),
        "sw.js should use handleStaleWhileRevalidate for navigation and App Shell assets"
    );

    const css = fs.readFileSync(path.join(PUBLIC_DIR, "styles.css"), "utf8");
    for (const rule of [
        "touch-action: manipulation;",
        "min-height: 44px;",
        "#0277bd",
        "#16794b",
        "#047857",
        "#b45309",
        "scroll-margin-bottom: 120px;",
        "body.is-editing-text #toastContainer",
        "align-items: flex-start;",
        ".capture-export-stage",
        "container-type: inline-size;",
        "@media (max-width: 639px)",
    ]) {
        assert.ok(css.includes(rule), `styles.css missing expected rule: ${rule}`);
    }

    const appJs = fs.readFileSync(path.join(PUBLIC_DIR, "app.js"), "utf8");
    for (const token of [
        "saveSeqByDate",
        "MIN_CALENDAR_DATE",
        "MAX_CALENDAR_DATE",
        "clampPayloadLengths",
        "setAllExportButtonsBusy",
        "downloadBlobOrDataUrl",
        "outsidePointerStart",
        "insertPlainTextAtCursor",
        "applyFieldFontSize",
        "debounceWatermark",
        "deferWatermark",
        "trackInstallingWorker",
        "inspectSwRegistration",
        "checkForSwUpdate",
        "dismissedSwWorker",
        "CANONICAL_CANVAS_SIZE",
        "DEFAULT_CANONICAL_FONT_SIZES",
        "withCanonicalCanvasClone",
    ]) {
        assert.ok(appJs.includes(token), `app.js missing audit fix token: ${token}`);
    }
});

test("bahasa-indonesia-plain copy rules hold across manifest, HTML, and app.js", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, "manifest.json"), "utf8"));
    const manifestTexts = [
        manifest.description,
        ...(manifest.shortcuts || []).flatMap((s) => [s.name, s.short_name, s.description]),
        ...(manifest.screenshots || []).map((s) => s.label),
    ].filter(Boolean);
    for (const text of manifestTexts) {
        assert.equal(text.includes("&"), false, `manifest.json copy should not contain "&": ${text}`);
    }

    const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
    const offlineBannerMatch = html.match(/id="offlineBannerText"[^>]*>([\s\S]*?)<\/span>/);
    assert.ok(offlineBannerMatch, "#offlineBannerText missing in index.html");
    assert.equal(offlineBannerMatch[1].includes("&amp;"), false, "#offlineBannerText should not use &amp;");
    assert.ok(offlineBannerMatch[1].includes("tanpa internet"), "#offlineBannerText should use plain Indonesian");

    const appJs = fs.readFileSync(path.join(PUBLIC_DIR, "app.js"), "utf8");
    assert.ok(appJs.includes("26 Juni 2025 sampai 11 Februari 2070"), "Date range should use 'sampai'");
    assert.ok(appJs.includes("Tenang,"), "Offline/error messages should keep a reassuring tone");
    for (const forbidden of [
        "Desktop fallback",
        "cache database",
        "tidak mendukung clip",
        "Maks. 6 Warna",
    ]) {
        assert.equal(appJs.includes(forbidden), false, `app.js should replace jargon/old copy: ${forbidden}`);
    }
});
