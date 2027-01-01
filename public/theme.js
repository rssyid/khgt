(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.KHGTTheme = factory();
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    const THEME_STORAGE_KEY = "khgt:theme:v1";
    const MAX_CUSTOM_THEMES = 6;
    const BUILTIN_IDS = new Set(["blue", "green"]);

    const CURATED_SWATCHES = [
        { name: "Biru Samudra", hex: "#0b4f8a" },
        { name: "Hijau Zamrud", hex: "#047857" },
        { name: "Toska Tua", hex: "#0f766e" },
        { name: "Merah Marun", hex: "#7f1d1d" },
        { name: "Cokelat Emas", hex: "#784814" },
        { name: "Ungu Tua", hex: "#5b21b6" },
        { name: "Zaitun", hex: "#4d6b1a" },
        { name: "Terakota", hex: "#9a3412" },
        { name: "Abu Arang", hex: "#334155" },
        { name: "Nila Tua", hex: "#1e3a8a" },
        { name: "Kopi", hex: "#5c3a21" },
        { name: "Merah Delima", hex: "#9f1239" },
    ];

    function normalizeHex(raw) {
        if (typeof raw !== "string") return null;
        let cleaned = raw.trim().toLowerCase();
        if (cleaned.startsWith("#")) {
            cleaned = cleaned.slice(1);
        }
        if (/^[0-9a-f]{3}$/.test(cleaned)) {
            cleaned = cleaned[0] + cleaned[0] + cleaned[1] + cleaned[1] + cleaned[2] + cleaned[2];
        }
        if (!/^[0-9a-f]{6}$/.test(cleaned)) {
            return null;
        }
        return "#" + cleaned;
    }

    function hexToRgb(hex) {
        const norm = normalizeHex(hex) || "#2c2677";
        return {
            r: parseInt(norm.slice(1, 3), 16),
            g: parseInt(norm.slice(3, 5), 16),
            b: parseInt(norm.slice(5, 7), 16),
        };
    }

    function clampByte(n) {
        return Math.max(0, Math.min(255, Math.round(n)));
    }

    function rgbToHex(r, g, b) {
        const toHex = (v) => clampByte(v).toString(16).padStart(2, "0");
        return "#" + toHex(r) + toHex(g) + toHex(b);
    }

    function rgbToHsl(r, g, b) {
        const rn = r / 255;
        const gn = g / 255;
        const bn = b / 255;
        const max = Math.max(rn, gn, bn);
        const min = Math.min(rn, gn, bn);
        const l = (max + min) / 2;
        let h = 0;
        let s = 0;

        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case rn:
                    h = (gn - bn) / d + (gn < bn ? 6 : 0);
                    break;
                case gn:
                    h = (bn - rn) / d + 2;
                    break;
                case bn:
                    h = (rn - gn) / d + 4;
                    break;
            }
            h /= 6;
        }
        return { h, s, l };
    }

    function hueToRgb(p, q, t) {
        let tn = t;
        if (tn < 0) tn += 1;
        if (tn > 1) tn -= 1;
        if (tn < 1 / 6) return p + (q - p) * 6 * tn;
        if (tn < 1 / 2) return q;
        if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
        return p;
    }

    function hslToRgb(h, s, l) {
        let r;
        let g;
        let b;
        if (s === 0) {
            r = l;
            g = l;
            b = l;
        } else {
            const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
            const p = 2 * l - q;
            r = hueToRgb(p, q, h + 1 / 3);
            g = hueToRgb(p, q, h);
            b = hueToRgb(p, q, h - 1 / 3);
        }
        return {
            r: clampByte(r * 255),
            g: clampByte(g * 255),
            b: clampByte(b * 255),
        };
    }

    function linearizeChannel(c) {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }

    function getRelativeLuminance(r, g, b) {
        return (
            0.2126 * linearizeChannel(r) +
            0.7152 * linearizeChannel(g) +
            0.0722 * linearizeChannel(b)
        );
    }

    function getContrastRatioWithWhite(rgb) {
        return 1.05 / (getRelativeLuminance(rgb.r, rgb.g, rgb.b) + 0.05);
    }

    function derivePalette(rawHex) {
        const normalized = normalizeHex(rawHex) || "#2c2677";
        const inputRgb = hexToRgb(normalized);
        const { h, s, l } = rgbToHsl(inputRgb.r, inputRgb.g, inputRgb.b);

        let wasAdjusted = false;
        let pL = l;
        let pRgb = inputRgb;

        if (getContrastRatioWithWhite(pRgb) < 4.6) {
            wasAdjusted = true;
            let lo = 0.05;
            let hi = pL;
            for (let i = 0; i < 18; i += 1) {
                const mid = (lo + hi) / 2;
                const candidate = hslToRgb(h, s, mid);
                if (getContrastRatioWithWhite(candidate) >= 4.65) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            pL = lo;
            pRgb = hslToRgb(h, s, pL);
        }

        const primaryHex = rgbToHex(pRgb.r, pRgb.g, pRgb.b);

        const bL = Math.max(0, pL - 0.045);
        const bS = Math.min(1, s * 1.05);
        const borderRgb = bL === 0 ? { r: 0, g: 0, b: 0 } : hslToRgb(h, bS, bL);
        const borderHex = rgbToHex(borderRgb.r, borderRgb.g, borderRgb.b);

        const secS = s < 0.08 ? s : Math.max(0.18, Math.min(0.28, s * 0.36));
        let sLo = pL;
        let sHi = 0.85;
        for (let i = 0; i < 18; i += 1) {
            const mid = (sLo + sHi) / 2;
            const candidate = hslToRgb(h, secS, mid);
            if (getContrastRatioWithWhite(candidate) >= 3.05) {
                sLo = mid;
            } else {
                sHi = mid;
            }
        }
        const secondaryRgb = hslToRgb(h, secS, sLo);
        const secondaryHex = rgbToHex(secondaryRgb.r, secondaryRgb.g, secondaryRgb.b);

        return {
            baseHex: normalized,
            primary: primaryHex,
            border: borderHex,
            secondary: secondaryHex,
            tintBg: `rgba(${pRgb.r}, ${pRgb.g}, ${pRgb.b}, 0.10)`,
            cardBorder: `rgba(${pRgb.r}, ${pRgb.g}, ${pRgb.b}, 0.22)`,
            focusOutline: primaryHex,
            wasAdjusted,
        };
    }

    const BUILTIN_THEMES = [
        {
            id: "blue",
            name: "Biru",
            baseHex: "#2c2677",
            builtin: true,
            useOriginalWatermark: true,
            palette: {
                baseHex: "#2c2677",
                primary: "#2c2677",
                border: "#003F72",
                secondary: "#b3b6d4",
                tintBg: "rgba(179, 182, 212, 0.1)",
                cardBorder: "rgba(6, 95, 70, 0.2)",
                focusOutline: "#065f46",
                wasAdjusted: false,
            },
        },
        {
            id: "green",
            name: "Hijau",
            baseHex: "#016634",
            builtin: true,
            useOriginalWatermark: false,
            palette: derivePalette("#016634"),
        },
    ];

    function sanitizeThemeName(raw, fallback) {
        if (typeof raw !== "string") return fallback;
        const cleaned = raw
            .replace(/[\u0000-\u001f\u007f]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 20)
            .trim();
        return cleaned || fallback;
    }

    function resolveStorage(storage) {
        if (storage) return storage;
        try {
            if (typeof globalThis !== "undefined" && globalThis.localStorage) {
                return globalThis.localStorage;
            }
        } catch (_) {
            return null;
        }
        return null;
    }

    function toCustomThemeObject(id, name, baseHex) {
        const normalized = normalizeHex(baseHex);
        if (!normalized) return null;
        return {
            id,
            name,
            baseHex: normalized,
            builtin: false,
            useOriginalWatermark: false,
            palette: derivePalette(normalized),
        };
    }

    function loadThemeState(storage) {
        const store = resolveStorage(storage);
        const fallbackState = { activeId: "blue", customThemes: [] };
        if (!store) return fallbackState;

        let parsed = null;
        try {
            const raw = store.getItem(THEME_STORAGE_KEY);
            if (!raw) return fallbackState;
            parsed = JSON.parse(raw);
        } catch (_) {
            return fallbackState;
        }

        if (!parsed || typeof parsed !== "object") {
            return fallbackState;
        }

        const customThemes = [];
        const seenIds = new Set(BUILTIN_IDS);

        if (Array.isArray(parsed.customThemes)) {
            for (let i = 0; i < parsed.customThemes.length; i += 1) {
                if (customThemes.length >= MAX_CUSTOM_THEMES) break;
                const item = parsed.customThemes[i];
                if (!item || typeof item !== "object") continue;

                const id = typeof item.id === "string" ? item.id.trim() : "";
                if (!id || seenIds.has(id)) continue;

                const baseHex = normalizeHex(item.baseHex);
                if (!baseHex) continue;

                const name = sanitizeThemeName(item.name, `Warna ${customThemes.length + 1}`);
                const themeObj = toCustomThemeObject(id, name, baseHex);
                if (themeObj) {
                    customThemes.push(themeObj);
                    seenIds.add(id);
                }
            }
        }

        const rawActiveId = typeof parsed.activeId === "string" ? parsed.activeId.trim() : "blue";
        const activeId = seenIds.has(rawActiveId) ? rawActiveId : "blue";

        return { activeId, customThemes };
    }

    function saveThemeState(state, storage) {
        const store = resolveStorage(storage);
        if (!store || !state || typeof state !== "object") return false;

        const payload = {
            activeId: typeof state.activeId === "string" ? state.activeId : "blue",
            customThemes: Array.isArray(state.customThemes)
                ? state.customThemes.slice(0, MAX_CUSTOM_THEMES).map((t) => ({
                      id: t.id,
                      name: t.name,
                      baseHex: t.baseHex,
                  }))
                : [],
        };

        try {
            store.setItem(THEME_STORAGE_KEY, JSON.stringify(payload));
            return true;
        } catch (_) {
            return false;
        }
    }

    function getAllThemes(state) {
        const custom = state && Array.isArray(state.customThemes) ? state.customThemes : [];
        const hydratedCustom = custom
            .map((item, idx) =>
                toCustomThemeObject(
                    item.id,
                    sanitizeThemeName(item.name, `Warna ${idx + 1}`),
                    item.baseHex
                )
            )
            .filter(Boolean);
        return [...BUILTIN_THEMES, ...hydratedCustom];
    }

    function getActiveTheme(state) {
        const all = getAllThemes(state);
        const targetId = state && state.activeId ? state.activeId : "blue";
        return all.find((t) => t.id === targetId) || BUILTIN_THEMES[0];
    }

    function addCustomTheme(state, input) {
        const current = state || { activeId: "blue", customThemes: [] };
        const existing = Array.isArray(current.customThemes) ? current.customThemes : [];
        const baseHex = normalizeHex(input && input.baseHex);
        if (!baseHex) {
            return { ok: false, reason: "invalid_hex" };
        }
        if (existing.length >= MAX_CUSTOM_THEMES) {
            return { ok: false, reason: "limit" };
        }

        const fallbackName = `Warna ${existing.length + 1}`;
        const name = sanitizeThemeName(input && input.name, fallbackName);
        const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const theme = toCustomThemeObject(id, name, baseHex);

        return {
            ok: true,
            theme,
            state: {
                activeId: theme.id,
                customThemes: [...existing, theme],
            },
        };
    }

    function deleteCustomTheme(state, themeId) {
        const current = state || { activeId: "blue", customThemes: [] };
        if (BUILTIN_IDS.has(themeId)) {
            return { ok: false, reason: "builtin" };
        }
        const existing = Array.isArray(current.customThemes) ? current.customThemes : [];
        const nextCustom = existing.filter((t) => t.id !== themeId);
        if (nextCustom.length === existing.length) {
            return { ok: false, reason: "not_found" };
        }
        const nextActiveId = current.activeId === themeId ? "blue" : current.activeId;
        return {
            ok: true,
            state: {
                activeId: nextActiveId,
                customThemes: nextCustom,
            },
        };
    }

    const MAX_WATERMARK_CACHE = 12;
    const watermarkCache = new Map();
    let sourceImagePromise = null;

    function loadSourceWatermark(src) {
        const targetSrc = src || "/back.png";
        if (sourceImagePromise && sourceImagePromise._src === targetSrc) {
            return sourceImagePromise;
        }
        const promise = new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => resolve(img);
            img.onerror = (err) => {
                if (sourceImagePromise === promise) {
                    sourceImagePromise = null;
                }
                reject(err);
            };
            img.src = targetSrc;
        });
        promise._src = targetSrc;
        sourceImagePromise = promise;
        return promise;
    }

    function recolorWatermarkDataUrl(targetHex, src) {
        const normalized = normalizeHex(targetHex) || "#2c2677";
        const targetSrc = src || "/back.png";
        const cacheKey = `${targetSrc}::${normalized}`;
        if (watermarkCache.has(cacheKey)) {
            const cached = watermarkCache.get(cacheKey);
            watermarkCache.delete(cacheKey);
            watermarkCache.set(cacheKey, cached);
            return Promise.resolve(cached);
        }

        return loadSourceWatermark(targetSrc).then((img) => {
            const size = 800;
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, size, size);

            const imageData = ctx.getImageData(0, 0, size, size);
            const data = imageData.data;
            const target = hexToRgb(normalized);

            for (let i = 0; i < data.length; i += 4) {
                const a = data[i + 3];
                if (a === 0) continue;

                // Preserve opaque white Arabic calligraphy inside the blue emblem
                const r = data[i];
                const g = data[i + 1];
                const w = Math.min(r, g) / 255;

                data[i] = Math.round(target.r + (255 - target.r) * w);
                data[i + 1] = Math.round(target.g + (255 - target.g) * w);
                data[i + 2] = Math.round(target.b + (255 - target.b) * w);
            }

            ctx.putImageData(imageData, 0, 0);
            const dataUrl = canvas.toDataURL("image/png");
            if (watermarkCache.size >= MAX_WATERMARK_CACHE) {
                watermarkCache.delete(watermarkCache.keys().next().value);
            }
            watermarkCache.set(cacheKey, dataUrl);
            return dataUrl;
        });
    }

    return {
        THEME_STORAGE_KEY,
        MAX_CUSTOM_THEMES,
        BUILTIN_THEMES,
        CURATED_SWATCHES,
        normalizeHex,
        hexToRgb,
        rgbToHex,
        rgbToHsl,
        hslToRgb,
        getRelativeLuminance,
        getContrastRatioWithWhite,
        derivePalette,
        sanitizeThemeName,
        loadThemeState,
        saveThemeState,
        getAllThemes,
        getActiveTheme,
        addCustomTheme,
        deleteCustomTheme,
        recolorWatermarkDataUrl,
    };
});
