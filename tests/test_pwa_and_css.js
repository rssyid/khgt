const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");

test("index.html removes Tailwind Play CDN and wires static CSS, PWA metadata, reset button, and overflow banner", () => {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");

    assert.equal(html.includes("cdn.tailwindcss.com"), false, "Should not reference cdn.tailwindcss.com");
    assert.ok(html.includes('href="/tailwind.css"'), "Should link /tailwind.css");
    assert.ok(html.includes('href="/manifest.json"'), "Should link /manifest.json");
    assert.ok(html.includes('href="/icons/icon-192.png"'), "Should link /icons/icon-192.png");
    assert.ok(html.includes('name="theme-color"'), "Should include theme-color meta tag");

    const captureAreaIdx = html.indexOf('id="captureArea"');
    const resetIdx = html.indexOf('id="resetTeksBtn"');
    const overflowIdx = html.indexOf('id="canvasOverflowWarning"');
    const autoFitIdx = html.indexOf('id="autoFitTextBtn"');

    assert.ok(captureAreaIdx > 0, "#captureArea missing");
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

test("compiled static tailwind.css exists and includes key utilities", () => {
    const cssPath = path.join(PUBLIC_DIR, "tailwind.css");
    assert.ok(fs.existsSync(cssPath), "public/tailwind.css should exist");
    const css = fs.readFileSync(cssPath, "utf8");
    assert.ok(css.length > 3000, `Expected tailwind.css > 3000 bytes, got ${css.length}`);

    for (const token of ["animate-spin", "bg-amber-50", "border-amber-300", "bg-\\[\\#25D366\\]", "opacity-75"]) {
        assert.ok(css.includes(token), `Missing compiled CSS token: ${token}`);
    }
});

test("manifest.json is valid and every icon exists as a non-empty PNG", () => {
    const manifestPath = path.join(PUBLIC_DIR, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

    for (const icon of manifest.icons) {
        assert.ok(icon.src.startsWith("/"), `Icon src should be root-relative: ${icon.src}`);
        const diskPath = path.join(PUBLIC_DIR, icon.src.replace(/^\//, ""));
        assert.ok(fs.existsSync(diskPath), `Missing icon file: ${diskPath}`);
        const buf = fs.readFileSync(diskPath);
        assert.ok(buf.length > 500, `Icon file unexpectedly small: ${diskPath}`);
        assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `Not a valid PNG: ${diskPath}`);
    }
});

test("sw.js caches core app shell assets", () => {
    const sw = fs.readFileSync(path.join(PUBLIC_DIR, "sw.js"), "utf8");
    for (const asset of ["/tailwind.css", "/styles.css", "/theme.js", "/app.js", "/back.png", "/manifest.json"]) {
        assert.ok(sw.includes(`"${asset}"`), `sw.js missing app shell asset ${asset}`);
    }
});
