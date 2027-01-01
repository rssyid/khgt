const test = require("node:test");
const assert = require("node:assert/strict");

const theme = require("../public/theme.js");

function createMockStorage(initial) {
    const map = new Map();
    if (initial) {
        Object.entries(initial).forEach(([k, v]) => map.set(k, v));
    }
    return {
        getItem(k) {
            return map.has(k) ? map.get(k) : null;
        },
        setItem(k, v) {
            map.set(k, String(v));
        },
        removeItem(k) {
            map.delete(k);
        },
    };
}

test("built-in default blue preserves exact legacy palette and original watermark", () => {
    const blue = theme.BUILTIN_THEMES.find((t) => t.id === "blue");
    assert.ok(blue);
    assert.equal(blue.name, "Biru");
    assert.equal(blue.builtin, true);
    assert.equal(blue.useOriginalWatermark, true);
    assert.equal(blue.palette.primary, "#2c2677");
    assert.equal(blue.palette.border, "#003F72");
    assert.equal(blue.palette.secondary, "#b3b6d4");
    assert.equal(blue.palette.tintBg, "rgba(179, 182, 212, 0.1)");
    assert.equal(blue.palette.cardBorder, "rgba(6, 95, 70, 0.2)");
    assert.equal(blue.palette.focusOutline, "#065f46");
});

test("built-in green (#016634) derives readable palette without darkening primary", () => {
    const green = theme.BUILTIN_THEMES.find((t) => t.id === "green");
    assert.ok(green);
    assert.equal(green.name, "Hijau");
    assert.equal(green.builtin, true);
    assert.equal(green.useOriginalWatermark, false);
    assert.equal(green.palette.primary, "#016634");
    assert.equal(green.palette.border, "#005028");
    assert.equal(green.palette.wasAdjusted, false);

    const priContrast = theme.getContrastRatioWithWhite(theme.hexToRgb(green.palette.primary));
    const secContrast = theme.getContrastRatioWithWhite(theme.hexToRgb(green.palette.secondary));
    assert.ok(priContrast >= 4.6, `Expected primary contrast >= 4.6, got ${priContrast}`);
    assert.ok(secContrast >= 3.0, `Expected secondary contrast >= 3.0, got ${secContrast}`);
});

test("all 12 curated swatches produce unadjusted accessible palettes", () => {
    assert.equal(theme.CURATED_SWATCHES.length, 12);
    for (const swatch of theme.CURATED_SWATCHES) {
        const palette = theme.derivePalette(swatch.hex);
        assert.equal(palette.wasAdjusted, false, `${swatch.name} (${swatch.hex}) should not be adjusted`);
        const priContrast = theme.getContrastRatioWithWhite(theme.hexToRgb(palette.primary));
        const secContrast = theme.getContrastRatioWithWhite(theme.hexToRgb(palette.secondary));
        assert.ok(priContrast >= 4.6, `${swatch.name} primary contrast ${priContrast}`);
        assert.ok(secContrast >= 3.0, `${swatch.name} secondary contrast ${secContrast}`);
        assert.match(palette.primary, /^#[0-9a-f]{6}$/);
        assert.match(palette.border, /^#[0-9a-f]{6}$/);
        assert.match(palette.secondary, /^#[0-9a-f]{6}$/);
    }
});

test("extreme and malformed hex inputs are safely normalized and contrast-guarded", () => {
    const white = theme.derivePalette("#ffffff");
    assert.equal(white.wasAdjusted, true);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(white.primary)) >= 4.6);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(white.secondary)) >= 3.0);

    const yellow = theme.derivePalette("#facc15");
    assert.equal(yellow.wasAdjusted, true);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(yellow.primary)) >= 4.6);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(yellow.secondary)) >= 3.0);

    const lime = theme.derivePalette("#00ff00");
    assert.equal(lime.wasAdjusted, true);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(lime.primary)) >= 4.6);
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(lime.secondary)) >= 3.0);

    const black = theme.derivePalette("#000000");
    assert.equal(black.primary, "#000000");
    assert.equal(black.border, "#000000");
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(black.secondary)) >= 3.0);

    const shortHex = theme.derivePalette("#abc");
    assert.equal(shortHex.baseHex, "#aabbcc");
    assert.ok(theme.getContrastRatioWithWhite(theme.hexToRgb(shortHex.primary)) >= 4.6);

    assert.equal(theme.normalizeHex("not-a-color"), null);
    assert.equal(theme.normalizeHex("12345"), null);
    const invalidFallback = theme.derivePalette("invalid");
    assert.equal(invalidFallback.primary, "#2c2677");
});

test("custom theme CRUD enforces 6-theme cap, name rules, builtin lock, and persistence", () => {
    const storage = createMockStorage();
    let state = theme.loadThemeState(storage);
    assert.equal(state.activeId, "blue");
    assert.equal(state.customThemes.length, 0);

    // Add 6 custom themes
    for (let i = 1; i <= 6; i += 1) {
        const res = theme.addCustomTheme(state, {
            name: i === 1 ? "   " : i === 2 ? "Nama Template Sangat Panjang Sekali" : `Tema ${i}`,
            baseHex: theme.CURATED_SWATCHES[i - 1].hex,
        });
        assert.equal(res.ok, true);
        state = res.state;
        assert.equal(state.activeId, res.theme.id);
        if (i === 1) {
            assert.equal(res.theme.name, "Warna 1");
        }
        if (i === 2) {
            assert.equal(res.theme.name.length, 20);
        }
    }

    // 7th theme must fail with limit reason
    const overLimit = theme.addCustomTheme(state, { name: "Ketujuh", baseHex: "#7f1d1d" });
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.reason, "limit");

    // Persist and reload
    assert.equal(theme.saveThemeState(state, storage), true);
    const reloaded = theme.loadThemeState(storage);
    assert.equal(reloaded.customThemes.length, 6);
    assert.equal(reloaded.activeId, state.activeId);

    // Invalid hex fails
    const badHex = theme.addCustomTheme({ activeId: "blue", customThemes: [] }, { name: "X", baseHex: "zzz" });
    assert.equal(badHex.ok, false);
    assert.equal(badHex.reason, "invalid_hex");

    // Built-in themes cannot be deleted
    assert.deepEqual(theme.deleteCustomTheme(reloaded, "blue"), { ok: false, reason: "builtin" });
    assert.deepEqual(theme.deleteCustomTheme(reloaded, "green"), { ok: false, reason: "builtin" });

    // Deleting active custom theme reverts activeId to blue
    const activeCustomId = reloaded.activeId;
    const delRes = theme.deleteCustomTheme(reloaded, activeCustomId);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.state.customThemes.length, 5);
    assert.equal(delRes.state.activeId, "blue");

    // Deleting unknown theme returns not_found
    assert.deepEqual(theme.deleteCustomTheme(delRes.state, "missing-id"), {
        ok: false,
        reason: "not_found",
    });
});

test("corrupted localStorage recovers safely to default blue", () => {
    const brokenJson = createMockStorage({ [theme.THEME_STORAGE_KEY]: "{not-valid-json" });
    assert.deepEqual(theme.loadThemeState(brokenJson), { activeId: "blue", customThemes: [] });

    const invalidEntries = createMockStorage({
        [theme.THEME_STORAGE_KEY]: JSON.stringify({
            activeId: "nonexistent",
            customThemes: [
                null,
                { id: "blue", name: "Spoof", baseHex: "#ff0000" },
                { id: "ok1", name: "Marun", baseHex: "#7f1d1d" },
                { id: "badhex", name: "Rusak", baseHex: "xyz" },
            ],
        }),
    });
    const recovered = theme.loadThemeState(invalidEntries);
    assert.equal(recovered.activeId, "blue");
    assert.equal(recovered.customThemes.length, 1);
    assert.equal(recovered.customThemes[0].id, "ok1");
    assert.equal(recovered.customThemes[0].baseHex, "#7f1d1d");
});

test("theme module keeps expected API surface and caps watermark cache via LRU", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    assert.equal(typeof theme.recolorWatermarkDataUrl, "function");
    assert.equal(typeof theme.derivePalette, "function");
    assert.equal(typeof theme.loadThemeState, "function");
    assert.equal(typeof theme.saveThemeState, "function");
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "theme.js"), "utf8");
    assert.ok(src.includes("MAX_WATERMARK_CACHE = 12"), "watermarkCache should be capped at 12");
    assert.ok(src.includes("watermarkCache.keys().next().value"), "Should evict oldest LRU entry");
});
