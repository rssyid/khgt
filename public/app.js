let currentDate = new Date();
let activeDateIso = formatDateISO(currentDate);
let currentSumberUrl = null;
let currentFontSizes = {};
let loadSeq = 0;
let activeAbortController = null;
let autoSaveTimeout = null;
let pendingSaveDateIso = null;
let themeState = null;
let watermarkSeq = 0;
let activeWatermarkPromise = Promise.resolve();
let isCustomPanelOpen = false;
let selectedCustomHex = "#0b4f8a";
let lastAutoFilledSwatchName = "";
let overflowRafId = null;
let deferredInstallPrompt = null;
let swRegistration = null;
let waitingServiceWorker = null;
let dismissedSwWorker = null;
let lastSwUpdateCheckAt = 0;
const trackedInstallingWorkers = new WeakSet();
let isRefreshingForSwUpdate = false;
let isSyncingDrafts = false;
let lastKnownTodayIso = formatDateISO(currentDate);
const saveSeqByDate = new Map();
let isSavingActive = false;
let isResetting = false;
let isExporting = false;
let watermarkDebounceId = null;
let watermarkDeferRafId = null;
let htmlToImageLoadPromise = null;
let outsidePointerStart = null;

const namaBulanMasehi = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

const LOCAL_CACHE_PREFIX = "khgt:sirah:v1:";
const DATE_CACHE_NAME = "khgt-dates-v1";
const PREFETCH_STAMP_KEY = "khgt:dates-prefetched:v1";
const MIN_CALENDAR_DATE = "2025-06-26";
const MAX_CALENDAR_DATE = "2070-02-11";
const MAX_FIELD_LENGTHS = {
    kategori: 80,
    judul: 200,
    sumber: 200,
    konten_html: 10000
};
const FIELD_ELEMENT_MAP = {
    kategori: "uiSirahKategori",
    judul: "uiSirahJudul",
    konten: "uiSirahKonten",
    sumber: "uiSirahSumber"
};
const ELEMENT_FIELD_MAP = {
    uiSirahKategori: "kategori",
    uiSirahJudul: "judul",
    uiSirahKonten: "konten",
    uiSirahSumber: "sumber"
};
const ALLOWED_HTML_TAGS = new Set(["P", "BR", "B", "STRONG", "I", "EM", "U"]);
const BLOCKED_HTML_TAGS = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "NOSCRIPT"]);

const DEFAULT_SIRAH_KATEGORI = "Sirah Nabawiyah";
const DEFAULT_SIRAH_JUDUL = "Judul peristiwa";
const DEFAULT_SIRAH_KONTEN_HTML = "<p>Ketuk tombol AI di atas untuk membuat ringkasan Sirah Nabawiyah sesuai tanggal Hijriah.</p>";
const DEFAULT_SIRAH_SUMBER = "(Kitab rujukan)";

const SAVE_ICON_IDLE = `<svg class="w-5 h-5 flex-shrink-0" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4"></path></svg>`;
const SAVE_ICON_SPIN = `<svg class="w-5 h-5 flex-shrink-0 animate-spin" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 3v3h-3"></path></svg>`;

function formatDateISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function parseISODate(dateStr) {
    if (!dateStr) return new Date();
    const parts = dateStr.split("-");
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
}

// ============================================================
// SANITASI HTML & VALIDASI URL CLIENT-SIDE
// ============================================================
function sanitizeHtml(rawHtml) {
    if (!rawHtml) return "";
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(rawHtml), "text/html");

    function cleanNode(node, insideP = false) {
        if (node.nodeType === Node.TEXT_NODE) {
            return document.createTextNode(node.textContent || "");
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        const tag = node.tagName.toUpperCase();
        if (BLOCKED_HTML_TAGS.has(tag)) {
            return null;
        }
        if (tag === "DIV") {
            if (!insideP) {
                const pEl = document.createElement("p");
                node.childNodes.forEach((child) => {
                    const cleaned = cleanNode(child, true);
                    if (cleaned) pEl.appendChild(cleaned);
                });
                return pEl;
            }
            const frag = document.createDocumentFragment();
            frag.appendChild(document.createElement("br"));
            node.childNodes.forEach((child) => {
                const cleaned = cleanNode(child, true);
                if (cleaned) frag.appendChild(cleaned);
            });
            return frag;
        }
        if (ALLOWED_HTML_TAGS.has(tag)) {
            const safeEl = document.createElement(tag.toLowerCase());
            if (tag !== "BR") {
                const childInsideP = insideP || tag === "P";
                node.childNodes.forEach((child) => {
                    const cleaned = cleanNode(child, childInsideP);
                    if (cleaned) safeEl.appendChild(cleaned);
                });
            }
            return safeEl;
        }
        const frag = document.createDocumentFragment();
        node.childNodes.forEach((child) => {
            const cleaned = cleanNode(child, insideP);
            if (cleaned) frag.appendChild(cleaned);
        });
        return frag;
    }

    const wrapper = document.createElement("div");
    doc.body.childNodes.forEach((child) => {
        const cleaned = cleanNode(child, false);
        if (cleaned) wrapper.appendChild(cleaned);
    });
    return wrapper.innerHTML;
}

function sanitizeUrl(url) {
    if (!url || typeof url !== "string") return "";
    const trimmed = url.trim();
    if (!trimmed || trimmed.length > 500) return "";
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return trimmed;
        }
    } catch (_) {
        return "";
    }
    return "";
}

function sanitizeFontSizes(sizes) {
    if (!sizes || typeof sizes !== "object") return {};
    const clean = {};
    Object.keys(FIELD_ELEMENT_MAP).forEach((key) => {
        const val = sizes[key];
        if (typeof val === "number" && Number.isFinite(val)) {
            clean[key] = Math.max(8, Math.min(48, Math.round(val)));
        }
    });
    return clean;
}

// ============================================================
// LOCAL STORAGE CACHE (SWR + DRAFT DARURAT)
// ============================================================
function readLocalSirah(dateIso) {
    try {
        const raw = localStorage.getItem(LOCAL_CACHE_PREFIX + dateIso);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

function writeLocalSirah(dateIso, record) {
    try {
        localStorage.setItem(LOCAL_CACHE_PREFIX + dateIso, JSON.stringify(record));
    } catch (_) {
        // Abaikan jika storage penuh atau diblokir private mode
    }
}

function removeLocalSirah(dateIso) {
    try {
        localStorage.removeItem(LOCAL_CACHE_PREFIX + dateIso);
    } catch (_) {
        // Abaikan jika storage tidak tersedia
    }
}

// ============================================================
// SISTEM TOAST NOTIFICATION, BUTTON STATE & FADE TRANSITION
// ============================================================
function showToast(message, type = "success") {
    const container = document.getElementById("toastContainer");
    if (!container) return;

    while (container.children.length >= 2) {
        container.firstElementChild.remove();
    }

    const toast = document.createElement("div");
    toast.className = "px-4 py-3 rounded-xl shadow-lg text-white text-sm font-semibold flex items-center gap-2 transform translate-y-2 opacity-0 transition-all duration-300 pointer-events-auto";

    if (type === "success") {
        toast.classList.add("bg-green-600");
    } else if (type === "error") {
        toast.classList.add("bg-red-600");
    } else {
        toast.classList.add("bg-gray-800");
    }

    toast.textContent = message;
    container.appendChild(toast);

    let dismissed = false;
    const dismiss = () => {
        if (dismissed) return;
        dismissed = true;
        clearTimeout(hideTimer);
        toast.classList.add("translate-y-2", "opacity-0");
        setTimeout(() => {
            toast.remove();
        }, 300);
    };

    toast.addEventListener("click", dismiss);

    setTimeout(() => {
        if (!dismissed) {
            toast.classList.remove("translate-y-2", "opacity-0");
        }
    }, 10);

    const durationMs = type === "error" ? 5500 : 3500;
    const hideTimer = setTimeout(dismiss, durationMs);
}

function setSaveButtonState(state) {
    const btn = document.getElementById("simpanTeksBtn");
    isSavingActive = state === "saving";
    if (!btn) return;
    btn.disabled = isSavingActive;
    btn.classList.toggle("opacity-75", isSavingActive);
    if (state === "waiting") {
        btn.innerHTML = `${SAVE_ICON_SPIN} Akan disimpan...`;
    } else if (state === "saving") {
        btn.innerHTML = `${SAVE_ICON_SPIN} Menyimpan...`;
    } else if (state === "retry") {
        btn.innerHTML = `${SAVE_ICON_IDLE} Coba simpan lagi`;
    } else {
        btn.innerHTML = `${SAVE_ICON_IDLE} Simpan teks`;
    }
}

function fadeTransition(elementId, updateCallback) {
    const el = document.getElementById(elementId);
    if (!el) {
        updateCallback();
        return;
    }
    el.classList.remove("opacity-100");
    el.classList.add("opacity-0");

    setTimeout(() => {
        updateCallback();
        el.classList.remove("opacity-0");
        el.classList.add("opacity-100");
    }, 150);
}

// ============================================================
// RENDER KONTEN SIRAH & UKURAN FONT (PROPORTIONAL CQW)
// ============================================================
const CANONICAL_CANVAS_SIZE = 900;
const DEFAULT_CANONICAL_FONT_SIZES = {
    kategori: 16,
    judul: 30,
    konten: 18,
    sumber: 16
};

function getCanvasWidth() {
    const captureArea = document.getElementById("captureArea");
    return Math.max(200, (captureArea && captureArea.clientWidth) || CANONICAL_CANVAS_SIZE);
}

function pxToCanonicalFontSize(px) {
    return Math.max(8, Math.min(48, Math.round(px * (CANONICAL_CANVAS_SIZE / getCanvasWidth()))));
}

function applyFieldFontSize(fieldKey, el, canonicalPx) {
    const clamped = Math.max(8, Math.min(48, Math.round(canonicalPx)));
    const cqw = Number(((clamped / CANONICAL_CANVAS_SIZE) * 100).toFixed(3));
    el.style.fontSize = `max(8px, ${cqw}cqw)`;
    currentFontSizes[fieldKey] = clamped;
}

function applyFontSizes(sizes) {
    const clean = sanitizeFontSizes(sizes);
    currentFontSizes = { ...clean };
    Object.entries(FIELD_ELEMENT_MAP).forEach(([fieldKey, elemId]) => {
        const el = document.getElementById(elemId);
        if (!el) return;
        el.style.fontSize = "";
        if (clean[fieldKey]) {
            applyFieldFontSize(fieldKey, el, clean[fieldKey]);
        }
    });
    scheduleOverflowCheck();
}

function withCanonicalCanvasClone(callback) {
    const source = document.getElementById("captureArea");
    if (!source) return null;

    const stage = document.createElement("div");
    stage.className = "capture-export-stage";
    stage.setAttribute("aria-hidden", "true");

    const clone = source.cloneNode(true);
    clone.removeAttribute("id");
    clone.querySelectorAll("[id]").forEach((el) => {
        el.removeAttribute("id");
    });
    clone.querySelectorAll("[contenteditable]").forEach((el) => {
        el.removeAttribute("contenteditable");
    });

    stage.appendChild(clone);
    document.body.appendChild(stage);

    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        stage.remove();
    };

    try {
        const result = callback(clone);
        if (result && typeof result.then === "function") {
            return result.finally(cleanup);
        }
        cleanup();
        return result;
    } catch (err) {
        cleanup();
        throw err;
    }
}

function measureCanvasOverflow(areaEl) {
    if (!areaEl) return false;
    if (areaEl.scrollHeight > areaEl.clientHeight + 2) {
        return true;
    }

    const card = areaEl.querySelector(".sirah-card");
    if (card) {
        const areaRect = areaEl.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const borderBottom = parseFloat(window.getComputedStyle(areaEl).borderBottomWidth) || 0;
        if (cardRect.bottom > areaRect.bottom - borderBottom - 2) {
            return true;
        }
    }
    return false;
}

function isCanvasOverflowing() {
    const captureArea = document.getElementById("captureArea");
    const skeleton = document.getElementById("sirahSkeleton");
    if (!captureArea) return false;
    if (skeleton && !skeleton.classList.contains("hidden")) return false;

    if (window.innerWidth < 640) {
        return Boolean(withCanonicalCanvasClone((clone) => measureCanvasOverflow(clone)));
    }
    return measureCanvasOverflow(captureArea);
}

function checkCanvasOverflow() {
    const banner = document.getElementById("canvasOverflowWarning");
    if (!banner) return;
    banner.classList.toggle("hidden", !isCanvasOverflowing());
}

function scheduleOverflowCheck() {
    if (overflowRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(overflowRafId);
    }
    if (typeof requestAnimationFrame === "function") {
        overflowRafId = requestAnimationFrame(() => {
            overflowRafId = null;
            checkCanvasOverflow();
        });
    } else {
        checkCanvasOverflow();
    }
}

function autoFitSirahText() {
    const kontenEl = document.getElementById("uiSirahKonten");
    const judulEl = document.getElementById("uiSirahJudul");
    if (!kontenEl && !judulEl) return;

    let changed = false;
    for (let step = 0; step < 16; step += 1) {
        if (!isCanvasOverflowing()) break;

        if (kontenEl) {
            const prevCanonical = currentFontSizes.konten || DEFAULT_CANONICAL_FONT_SIZES.konten;
            if (prevCanonical > 10) {
                const nextCanonical = Math.max(10, prevCanonical - 2);
                applyFieldFontSize("konten", kontenEl, nextCanonical);
                changed = true;
                continue;
            }
        }

        if (judulEl) {
            const prevTitleCanonical = currentFontSizes.judul || DEFAULT_CANONICAL_FONT_SIZES.judul;
            if (prevTitleCanonical > 14) {
                const nextTitleCanonical = Math.max(14, prevTitleCanonical - 2);
                applyFieldFontSize("judul", judulEl, nextTitleCanonical);
                changed = true;
                continue;
            }
        }

        break;
    }

    checkCanvasOverflow();
    if (changed) {
        triggerAutoSave();
    }

    if (!isCanvasOverflowing()) {
        showToast("Ukuran teks sudah diperkecil agar pas di bingkai.");
    } else {
        showToast("Teks masih terlalu panjang. Silakan ringkas sedikit agar tidak terpotong.", "error");
    }
}

function updateSumberButton(url) {
    const cekSumberBtn = document.getElementById("cekSumberBtn");
    const validUrl = sanitizeUrl(url);
    currentSumberUrl = validUrl || null;
    if (currentSumberUrl) {
        cekSumberBtn.classList.remove("hidden");
    } else {
        cekSumberBtn.classList.add("hidden");
    }
}

function applyDefaultSirahView() {
    document.getElementById("uiSirahKategori").innerText = DEFAULT_SIRAH_KATEGORI;
    document.getElementById("uiSirahJudul").innerText = DEFAULT_SIRAH_JUDUL;
    document.getElementById("uiSirahKonten").innerHTML = DEFAULT_SIRAH_KONTEN_HTML;
    document.getElementById("uiSirahSumber").innerText = DEFAULT_SIRAH_SUMBER;
    updateSumberButton(null);
    applyFontSizes({});
    scheduleOverflowCheck();
}

function applySirahDataToView(data) {
    document.getElementById("uiSirahKategori").innerText = data.kategori || DEFAULT_SIRAH_KATEGORI;
    document.getElementById("uiSirahJudul").innerText = data.judul || DEFAULT_SIRAH_JUDUL;
    document.getElementById("uiSirahKonten").innerHTML = sanitizeHtml(data.konten_html || "");
    document.getElementById("uiSirahSumber").innerText = data.sumber || "";
    updateSumberButton(data.url_sumber || "");
    applyFontSizes(data.font_sizes || {});
    scheduleOverflowCheck();
}

function clampPayloadLengths(payload) {
    let truncated = false;
    const next = { ...payload };
    const clampStr = (val, max) => {
        const s = String(val || "");
        if (s.length > max) {
            truncated = true;
            return s.slice(0, max);
        }
        return s;
    };
    next.kategori = clampStr(next.kategori, MAX_FIELD_LENGTHS.kategori);
    next.judul = clampStr(next.judul, MAX_FIELD_LENGTHS.judul);
    next.sumber = clampStr(next.sumber, MAX_FIELD_LENGTHS.sumber);
    const rawKonten = String(next.konten_html || "");
    if (rawKonten.length > MAX_FIELD_LENGTHS.konten_html) {
        truncated = true;
        const safeSlice = sanitizeHtml(rawKonten.slice(0, MAX_FIELD_LENGTHS.konten_html));
        next.konten_html = safeSlice.length > MAX_FIELD_LENGTHS.konten_html
            ? safeSlice.slice(0, MAX_FIELD_LENGTHS.konten_html)
            : safeSlice;
    }
    return { payload: next, truncated };
}

function readCurrentDomPayload(dateIso, options) {
    const rawPayload = {
        date_iso: dateIso,
        kategori: document.getElementById("uiSirahKategori").innerText.trim() || DEFAULT_SIRAH_KATEGORI,
        judul: document.getElementById("uiSirahJudul").innerText.trim(),
        konten_html: sanitizeHtml(document.getElementById("uiSirahKonten").innerHTML),
        sumber: document.getElementById("uiSirahSumber").innerText.trim(),
        url_sumber: currentSumberUrl || "",
        font_sizes: { ...currentFontSizes }
    };
    const { payload, truncated } = clampPayloadLengths(rawPayload);
    if (truncated && options && options.notifyOnTruncate) {
        showToast("Sebagian teks terlalu panjang sehingga dipotong agar bisa disimpan.", "info");
    }
    return payload;
}

// ============================================================
// LOAD TANGGAL (INSTAN LOKAL + ANTI-RACE-CONDITION + SWR)
// ============================================================
function hasLocalCalendarData() {
    return Boolean(window.KHGTCalendar && typeof window.KHGTCalendar.getDateByIso === "function");
}

async function loadDateData(dateObj) {
    const dateIso = formatDateISO(dateObj);

    // Flush pending auto-save untuk tanggal lama sebelum DOM diganti
    if (autoSaveTimeout && pendingSaveDateIso && pendingSaveDateIso !== dateIso) {
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
        const oldDate = pendingSaveDateIso;
        pendingSaveDateIso = null;
        const pendingPayload = readCurrentDomPayload(oldDate);
        saveTeks(oldDate, pendingPayload);
    }

    loadSeq += 1;
    const mySeq = loadSeq;
    if (activeAbortController) {
        activeAbortController.abort();
    }
    activeAbortController = new AbortController();
    const { signal } = activeAbortController;

    activeDateIso = dateIso;
    document.getElementById("datePicker").value = dateIso;
    updateTodayButtonVisibility();

    // Pastikan skeleton sembunyi dan kartu sirah tampil
    document.getElementById("sirahSkeleton").classList.add("hidden");
    document.getElementById("sirahCardContent").classList.remove("hidden");
    setSaveButtonState("idle");

    const useLocalCalendar = hasLocalCalendarData();

    try {
        let data = null;
        if (useLocalCalendar) {
            const localCalendarRow = window.KHGTCalendar.getDateByIso(dateIso);
            if (!localCalendarRow) {
                throw new Error("Data tidak tersedia");
            }
            data = localCalendarRow;
        } else {
            const response = await fetch(`/api/date/${encodeURIComponent(dateIso)}`, { signal });
            if (mySeq !== loadSeq) return false;
            if (!response.ok) {
                const err = new Error("Data tidak tersedia");
                err.isOffline = response.status === 503 || !navigator.onLine;
                throw err;
            }
            data = await response.json();
            if (mySeq !== loadSeq) return false;
        }

        // Tampilkan tanggal seketika
        document.getElementById("uiHari").innerText = data.weekday_name_id;
        document.getElementById("uiTglHijri").innerText = data.hijri_day;
        document.getElementById("uiBulanHijri").innerText = data.hijri_month;
        document.getElementById("uiTahunHijri").innerText = data.hijri_year + " H";

        document.getElementById("uiTglMasehi").innerText = data.gregorian_day;
        document.getElementById("uiBulanMasehi").innerText = namaBulanMasehi[data.gregorian_month - 1];
        document.getElementById("uiTahunMasehi").innerText = data.gregorian_year + " M";

        const eventWrapper = document.getElementById("uiEventWrapper");
        const eventNameElem = document.getElementById("uiEventName");
        if (data.event_name && data.event_name.trim() !== "") {
            eventNameElem.innerText = data.event_name;
            eventWrapper.classList.remove("hidden");
        } else {
            eventWrapper.classList.add("hidden");
            eventNameElem.innerText = "";
        }

        // Tampilkan cache lokal (SWR / draft) secara instan jika ada
        const localData = readLocalSirah(dateIso);
        if (localData) {
            applySirahDataToView(localData);
            if (localData.synced === false) {
                setSaveButtonState("retry");
            }
        } else {
            applyDefaultSirahView();
        }

        // Sinkronkan dengan Neon DB di background saat online
        if (navigator.onLine) {
            fetch(`/api/sirah-simpan?date=${encodeURIComponent(dateIso)}`, { signal })
                .then(async (res) => {
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    return res.json();
                })
                .then((saveJson) => {
                    if (mySeq !== loadSeq) return;

                    // Jangan timpa ketikan aktif atau draft lokal yang belum tersinkronisasi
                    const latestLocal = readLocalSirah(dateIso);
                    if (pendingSaveDateIso === dateIso || (latestLocal && latestLocal.synced === false)) {
                        if (latestLocal && latestLocal.synced === false) {
                            setSaveButtonState("retry");
                        }
                        return;
                    }

                    if (saveJson && saveJson.exists) {
                        const normalized = {
                            kategori: saveJson.kategori || DEFAULT_SIRAH_KATEGORI,
                            judul: saveJson.judul || DEFAULT_SIRAH_JUDUL,
                            konten_html: sanitizeHtml(saveJson.konten_html || ""),
                            sumber: saveJson.sumber || "",
                            url_sumber: sanitizeUrl(saveJson.url_sumber || ""),
                            font_sizes: sanitizeFontSizes(saveJson.font_sizes || {}),
                            synced: true,
                            updated_at: Date.now()
                        };
                        applySirahDataToView(normalized);
                        writeLocalSirah(dateIso, normalized);
                        setSaveButtonState("idle");
                    } else {
                        if (latestLocal && latestLocal.synced === true) {
                            removeLocalSirah(dateIso);
                        }
                        applyDefaultSirahView();
                    }
                })
                .catch((e) => {
                    if (e && e.name === "AbortError") return;
                    console.warn("Background sirah fetch error:", e);
                });
        }
        return true;

    } catch (error) {
        if (error && error.name === "AbortError") return false;
        if (mySeq !== loadSeq) return false;

        console.warn("Data tanggal tidak ditemukan di database:", dateIso);
        document.getElementById("uiHari").innerText = "-";
        document.getElementById("uiTglHijri").innerText = "-";
        document.getElementById("uiBulanHijri").innerText = "-";
        document.getElementById("uiTahunHijri").innerText = "-";
        document.getElementById("uiTglMasehi").innerText = "-";
        document.getElementById("uiBulanMasehi").innerText = "-";
        document.getElementById("uiTahunMasehi").innerText = "-";
        document.getElementById("uiEventWrapper").classList.add("hidden");
        applyDefaultSirahView();

        if (dateIso < MIN_CALENDAR_DATE || dateIso > MAX_CALENDAR_DATE) {
            showToast("Data kalender tersedia untuk 26 Juni 2025 sampai 11 Februari 2070.", "info");
        } else if (!useLocalCalendar && ((error && error.isOffline) || !navigator.onLine)) {
            showToast("Tanggal ini belum tersimpan di perangkat. Sambungkan ke internet untuk membukanya.", "info");
        }
        return false;
    }
}

// ============================================================
// NAVIGASI TANGGAL
// ============================================================
document.getElementById("prevBtn").addEventListener("click", () => {
    currentDate.setDate(currentDate.getDate() - 1);
    loadDateData(currentDate);
});

document.getElementById("nextBtn").addEventListener("click", () => {
    currentDate.setDate(currentDate.getDate() + 1);
    loadDateData(currentDate);
});

document.getElementById("datePicker").addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) {
        e.target.value = activeDateIso;
        return;
    }
    if (val < MIN_CALENDAR_DATE || val > MAX_CALENDAR_DATE) {
        showToast("Data kalender tersedia untuk 26 Juni 2025 sampai 11 Februari 2070.", "info");
        e.target.value = activeDateIso;
        return;
    }
    currentDate = parseISODate(val);
    loadDateData(currentDate);
});

// ============================================================
// FITUR AI GENERATE SIRAH
// ============================================================
document.getElementById("aiBtn").addEventListener("click", async () => {
    const btn = document.getElementById("aiBtn");
    const cekSumberBtn = document.getElementById("cekSumberBtn");
    if (btn.disabled) return;

    if (!navigator.onLine) {
        showToast("Sambungkan ke internet untuk membuat ringkasan Sirah dengan AI.", "error");
        return;
    }

    const bulan = document.getElementById("uiBulanHijri").innerText.trim();
    const tanggal = document.getElementById("uiTglHijri").innerText.trim();
    if (!bulan || bulan === "-" || !tanggal || tanggal === "-") {
        showToast("Data tanggal Hijriah belum muncul. Pilih tanggal lain terlebih dahulu.", "error");
        return;
    }

    const requestDateIso = activeDateIso;
    const prevSumberUrl = currentSumberUrl;
    const skeleton = document.getElementById("sirahSkeleton");
    const content = document.getElementById("sirahCardContent");
    const aiAbortController = new AbortController();
    const aiTimeoutId = setTimeout(() => aiAbortController.abort(), 25000);

    content.classList.add("hidden");
    skeleton.classList.remove("hidden");
    btn.disabled = true;
    btn.classList.add("opacity-50", "cursor-not-allowed");
    cekSumberBtn.classList.add("hidden");

    try {
        const response = await fetch(
            `/api/sirah?bulan=${encodeURIComponent(bulan)}&tanggal=${encodeURIComponent(tanggal)}`,
            { signal: aiAbortController.signal }
        );
        if (!response.ok) {
            let detail = "Terjadi gangguan sementara. Silakan coba lagi sebentar.";
            try {
                const errorData = await response.json();
                detail = errorData.detail || detail;
            } catch (_) {
                // Abaikan jika body bukan JSON
            }
            throw new Error(detail);
        }

        const data = await response.json();
        const cleanKontent = sanitizeHtml(data.kontent || "");
        const validUrl = sanitizeUrl(data.url_sumber || "");
        const aiPayload = {
            date_iso: requestDateIso,
            kategori: DEFAULT_SIRAH_KATEGORI,
            judul: String(data.Judul || DEFAULT_SIRAH_JUDUL).trim(),
            konten_html: `<p>${cleanKontent}</p>`,
            sumber: `(${String(data.sumber || "").trim()})`,
            url_sumber: validUrl,
            font_sizes: requestDateIso === activeDateIso ? { ...currentFontSizes } : {}
        };

        if (requestDateIso === activeDateIso) {
            document.getElementById("uiSirahKategori").innerText = aiPayload.kategori;
            document.getElementById("uiSirahJudul").innerText = aiPayload.judul;
            document.getElementById("uiSirahKonten").innerHTML = aiPayload.konten_html;
            document.getElementById("uiSirahSumber").innerText = aiPayload.sumber;
            updateSumberButton(aiPayload.url_sumber);
            scheduleOverflowCheck();

            if (data._cached) {
                showToast("Ringkasan Sirah langsung dimuat.");
            } else {
                showToast("Ringkasan Sirah Nabawiyah sudah dibuat.");
            }
        }

        await saveTeks(requestDateIso, aiPayload);
    } catch (error) {
        console.error("AI Error:", error);
        if (requestDateIso === activeDateIso) {
            updateSumberButton(prevSumberUrl);
        }
        if (error && error.name === "AbortError") {
            showToast("Permintaan AI terlalu lama. Silakan coba lagi sebentar.", "error");
        } else {
            showToast("Ringkasan Sirah belum bisa dimuat. " + error.message, "error");
        }
    } finally {
        clearTimeout(aiTimeoutId);
        skeleton.classList.add("hidden");
        content.classList.remove("hidden");
        btn.disabled = false;
        btn.classList.remove("opacity-50", "cursor-not-allowed");
        scheduleOverflowCheck();
    }
});

document.getElementById("cekSumberBtn").addEventListener("click", () => {
    if (currentSumberUrl) {
        window.open(currentSumberUrl, "_blank", "noopener,noreferrer");
    }
});

// ============================================================
// EKSPOR GAMBAR BERSIH (Copy, Save, Share WA)
// ============================================================
const safeStylesFilter = (styleSheet) => {
    try {
        const rules = styleSheet.cssRules;
        return Boolean(rules || true);
    } catch (_) {
        return false;
    }
};

function hideEditingFocusBeforeCapture() {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.isContentEditable) {
        activeEl.blur();
    }
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && sel.rangeCount > 0) {
        sel.removeAllRanges();
    }
    const editingBar = document.getElementById("editingBar");
    if (editingBar) {
        editingBar.classList.add("hidden");
        editingBar.style.bottom = "0px";
    }
    document.body.classList.remove("is-editing-text");
}

function setExportButtonBusy(btn, busy, busyLabel) {
    if (!btn) return;
    if (busy) {
        if (!btn.dataset.idleHtml) {
            btn.dataset.idleHtml = btn.innerHTML;
        }
        btn.disabled = true;
        btn.classList.add("opacity-75");
        btn.innerHTML = `${SAVE_ICON_SPIN}<span>${busyLabel}</span>`;
    } else {
        if (btn.dataset.idleHtml) {
            btn.innerHTML = btn.dataset.idleHtml;
        }
        btn.classList.remove("opacity-75");
        btn.disabled = false;
    }
}

function setAllExportButtonsBusy(activeBtn, busy, busyLabel) {
    isExporting = busy;
    const ids = ["copyBtn", "saveImgBtn", "shareWaBtn"];
    ids.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el === activeBtn) {
            setExportButtonBusy(el, busy, busyLabel);
        } else {
            el.disabled = busy;
            el.classList.toggle("opacity-75", busy);
        }
    });
}

function downloadBlobOrDataUrl(blob, dataUrl, fileName) {
    const a = document.createElement("a");
    let objectUrl = null;
    if (blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        objectUrl = URL.createObjectURL(blob);
        a.href = objectUrl;
    } else {
        a.href = dataUrl;
    }
    a.download = fileName;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (objectUrl) {
        setTimeout(() => {
            URL.revokeObjectURL(objectUrl);
        }, 1000);
    }
}

function ensureHtmlToImageLoaded() {
    if (window.htmlToImage && typeof window.htmlToImage.toPng === "function") {
        return Promise.resolve(window.htmlToImage);
    }
    if (htmlToImageLoadPromise) {
        return htmlToImageLoadPromise;
    }
    htmlToImageLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/vendor/html-to-image.min.js";
        script.async = true;
        script.onload = () => {
            if (window.htmlToImage && typeof window.htmlToImage.toPng === "function") {
                resolve(window.htmlToImage);
            } else {
                script.remove();
                htmlToImageLoadPromise = null;
                reject(new Error("Library ekspor gambar belum tersedia."));
            }
        };
        script.onerror = () => {
            script.remove();
            htmlToImageLoadPromise = null;
            reject(new Error("Gagal memuat library ekspor gambar."));
        };
        (document.head || document.documentElement).appendChild(script);
    });
    return htmlToImageLoadPromise;
}

async function captureCanvasPng() {
    if (isCustomPanelOpen) {
        closeCustomThemePanel({ revert: true });
    }
    hideEditingFocusBeforeCapture();
    await ensureHtmlToImageLoaded();
    await activeWatermarkPromise;
    if (document.fonts && document.fonts.ready) {
        await Promise.race([
            document.fonts.ready,
            new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
    }
    return withCanonicalCanvasClone(async (clone) => {
        const cloneWatermark = clone.querySelector("img.watermark");
        if (cloneWatermark && !cloneWatermark.complete && typeof cloneWatermark.decode === "function") {
            await cloneWatermark.decode().catch(() => {});
        }
        return window.htmlToImage.toPng(clone, {
            width: CANONICAL_CANVAS_SIZE,
            height: CANONICAL_CANVAS_SIZE,
            pixelRatio: 2,
            backgroundColor: "#ffffff",
            styleSheetsFilter: safeStylesFilter,
            filter: (node) => !(node && node.dataset && node.dataset.exportIgnore === "true"),
            style: { transform: "scale(1)", transformOrigin: "top left" }
        });
    });
}

document.getElementById("copyBtn").addEventListener("click", async () => {
    if (isExporting) return;
    const btn = document.getElementById("copyBtn");
    setAllExportButtonsBusy(btn, true, "Menyalin...");

    try {
        const dataUrl = await captureCanvasPng();
        const res = await fetch(dataUrl);
        const blob = await res.blob();

        try {
            const item = new ClipboardItem({ "image/png": blob });
            await navigator.clipboard.write([item]);
            showToast("Gambar sudah disalin. Anda bisa langsung menempelnya di WhatsApp.");
        } catch (_) {
            downloadBlobOrDataUrl(blob, dataUrl, `Kalender-KHGT-${formatDateISO(currentDate)}.png`);
            showToast("Perangkat ini tidak mendukung salin langsung, jadi gambar langsung diunduh.");
        }
    } catch (error) {
        console.error("Gagal memproses gambar:", error);
        showToast("Gambar belum bisa disalin. Silakan coba lagi.", "error");
    } finally {
        setAllExportButtonsBusy(btn, false);
    }
});

document.getElementById("saveImgBtn").addEventListener("click", async () => {
    if (isExporting) return;
    const btn = document.getElementById("saveImgBtn");
    setAllExportButtonsBusy(btn, true, "Menyiapkan...");

    try {
        const dataUrl = await captureCanvasPng();
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        downloadBlobOrDataUrl(blob, dataUrl, `Kalender-KHGT-${formatDateISO(currentDate)}.png`);
        showToast("Gambar kalender sudah diunduh.");
    } catch (err) {
        console.error("Gagal save gambar:", err);
        showToast("Gambar belum bisa diunduh. Silakan coba lagi.", "error");
    } finally {
        setAllExportButtonsBusy(btn, false);
    }
});

document.getElementById("shareWaBtn").addEventListener("click", async () => {
    if (isExporting) return;
    const btn = document.getElementById("shareWaBtn");
    setAllExportButtonsBusy(btn, true, "Menyiapkan...");

    try {
        const dataUrl = await captureCanvasPng();
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const fileName = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
        const file = new File([blob], fileName, { type: "image/png" });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
                files: [file],
                title: `Kalender KHGT - ${formatDateISO(currentDate)}`
            });
            showToast("Menu berbagi sudah dibuka. Pilih WhatsApp untuk mengirim gambar.");
        } else {
            downloadBlobOrDataUrl(blob, dataUrl, fileName);
            showToast("Gambar kalender sudah diunduh. Anda bisa mengirimnya lewat WhatsApp.");
        }
    } catch (err) {
        if (err && err.name === "AbortError") {
            return;
        }
        console.error("Gagal share:", err);
        showToast("Gambar belum bisa dibagikan. Silakan coba lagi atau gunakan Save Image.", "error");
    } finally {
        setAllExportButtonsBusy(btn, false);
    }
});

// ============================================================
// SIMPAN TEKS KE NEON DB (AUTO-SAVE, MANUAL & DRAFT DARURAT)
// ============================================================
function bumpSaveSeq(dateIso) {
    const next = (saveSeqByDate.get(dateIso) || 0) + 1;
    saveSeqByDate.set(dateIso, next);
    return next;
}

function triggerAutoSave() {
    const targetDate = activeDateIso;
    pendingSaveDateIso = targetDate;
    bumpSaveSeq(targetDate);

    // Simpan draft lokal segera agar respons lambat server tidak menimpa ketikan
    const draftPayload = readCurrentDomPayload(targetDate);
    writeLocalSirah(targetDate, {
        ...draftPayload,
        synced: false,
        updated_at: Date.now()
    });
    updateOfflineBanner();

    setSaveButtonState("waiting");
    scheduleOverflowCheck();

    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = setTimeout(() => {
        autoSaveTimeout = null;
        pendingSaveDateIso = null;
        saveTeks(targetDate, readCurrentDomPayload(targetDate, { notifyOnTruncate: true }));
    }, 1500);
}

async function saveTeks(targetDateIso, payload) {
    const dateIso = targetDateIso || activeDateIso;
    const rawToSend = payload || readCurrentDomPayload(dateIso, { notifyOnTruncate: true });
    const { payload: dataToSend, truncated } = clampPayloadLengths(rawToSend);
    if (truncated && payload) {
        showToast("Sebagian teks terlalu panjang sehingga dipotong agar bisa disimpan.", "info");
    }

    const mySeq = bumpSaveSeq(dateIso);

    writeLocalSirah(dateIso, {
        ...dataToSend,
        synced: false,
        updated_at: Date.now()
    });
    updateOfflineBanner();

    if (!navigator.onLine) {
        if (dateIso === activeDateIso) {
            setSaveButtonState("retry");
        }
        showToast("Tenang, catatan tersimpan di perangkat ini. Nanti akan dikirim otomatis saat internet tersambung.", "info");
        return;
    }

    if (dateIso === activeDateIso) {
        setSaveButtonState("saving");
    }

    try {
        const response = await fetch("/api/sirah-simpan", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(dataToSend)
        });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const isLatest = saveSeqByDate.get(dateIso) === mySeq;
        if (isLatest) {
            writeLocalSirah(dateIso, {
                ...dataToSend,
                synced: true,
                updated_at: Date.now()
            });
            updateOfflineBanner();

            if (dateIso === activeDateIso) {
                setSaveButtonState("idle");
            }
            showToast("Perubahan teks sudah tersimpan.");
        }
    } catch (err) {
        console.error("Gagal simpan:", err);
        if (saveSeqByDate.get(dateIso) === mySeq) {
            if (dateIso === activeDateIso) {
                setSaveButtonState("retry");
            }
            updateOfflineBanner();
            showToast("Tenang, tulisan Anda aman di perangkat ini. Ketuk Coba simpan lagi saat internet lancar.", "error");
        }
    }
}

document.getElementById("simpanTeksBtn").addEventListener("click", () => {
    if (isSavingActive) return;
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    pendingSaveDateIso = null;
    saveTeks(activeDateIso, readCurrentDomPayload(activeDateIso, { notifyOnTruncate: true }));
});

["uiSirahKategori", "uiSirahJudul", "uiSirahKonten", "uiSirahSumber"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
        el.addEventListener("input", triggerAutoSave);
    }
});

// ============================================================
// HAPUS EDITAN (RESET KE DEFAULT)
// ============================================================
document.getElementById("resetTeksBtn").addEventListener("click", async () => {
    if (isResetting) return;
    if (!confirm("Hapus teks pada tanggal ini? Tulisan yang Anda ubah akan dihapus dan kembali seperti semula.")) {
        return;
    }

    const resetBtn = document.getElementById("resetTeksBtn");
    const dateIso = activeDateIso;
    const localData = readLocalSirah(dateIso);

    isResetting = true;
    resetBtn.disabled = true;
    resetBtn.classList.add("opacity-50");

    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    pendingSaveDateIso = null;
    bumpSaveSeq(dateIso);

    try {
        if (!navigator.onLine) {
            if (localData && localData.synced === true) {
                showToast("Sedang tanpa internet. Sambungkan ke internet untuk menghapus teks yang tersimpan.", "info");
                return;
            }
            removeLocalSirah(dateIso);
            updateOfflineBanner();
            if (dateIso === activeDateIso) {
                setSaveButtonState("idle");
            }
            showToast("Teks ubahan di perangkat sudah dihapus.");
            fadeTransition("sirahCardContent", () => {
                if (dateIso === activeDateIso) {
                    applyDefaultSirahView();
                }
            });
            return;
        }

        const response = await fetch(`/api/sirah-simpan?date=${encodeURIComponent(dateIso)}`, {
            method: "DELETE"
        });
        if (!response.ok) throw new Error("Gagal menghapus di server");

        removeLocalSirah(dateIso);
        updateOfflineBanner();
        if (dateIso === activeDateIso) {
            setSaveButtonState("idle");
        }

        showToast("Teks sudah dihapus dan kembali seperti semula.");
        fadeTransition("sirahCardContent", () => {
            if (dateIso === activeDateIso) {
                applyDefaultSirahView();
            }
        });
    } catch (err) {
        console.error("Gagal mereset teks:", err);
        showToast("Teks belum bisa dihapus. Silakan coba lagi saat internet lancar.", "error");
    } finally {
        isResetting = false;
        resetBtn.disabled = false;
        resetBtn.classList.remove("opacity-50");
    }
});

// ============================================================
// PINTASAN KEYBOARD & DOM READY (EDITING BAR)
// ============================================================
let currentEditable = null;

function closeEditingBar() {
    const editingBar = document.getElementById("editingBar");
    if (currentEditable) {
        currentEditable.blur();
    }
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && sel.rangeCount > 0) {
        sel.removeAllRanges();
    }
    if (editingBar) {
        editingBar.classList.add("hidden");
        editingBar.style.bottom = "0px";
    }
    document.body.classList.remove("is-editing-text");
    currentEditable = null;
}

// ============================================================
// TEMA WARNA KALENDER & TEMPLATE KUSTOM
// ============================================================
const THEME_CHECK_ICON = `<svg class="theme-chip-check" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"></path></svg>`;

function applyThemeToCanvas(themeOrPalette, options) {
    const captureArea = document.getElementById("captureArea");
    const watermarkEl = document.getElementById("canvasWatermark");
    if (!captureArea || !themeOrPalette) return;

    const debounceWatermark = Boolean(options && options.debounceWatermark);
    const deferWatermark = Boolean(options && options.deferWatermark);
    const palette = themeOrPalette.palette || themeOrPalette;
    captureArea.style.setProperty("--theme-primary", palette.primary);
    captureArea.style.setProperty("--theme-border", palette.border);
    captureArea.style.setProperty("--theme-secondary", palette.secondary);
    captureArea.style.setProperty("--theme-tint-bg", palette.tintBg);
    captureArea.style.setProperty("--theme-card-border", palette.cardBorder);
    captureArea.style.setProperty("--theme-focus-outline", palette.focusOutline);

    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta && palette.primary) {
        themeColorMeta.setAttribute("content", palette.primary);
    }

    if (watermarkDebounceId !== null) {
        clearTimeout(watermarkDebounceId);
        watermarkDebounceId = null;
    }
    if (watermarkDeferRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(watermarkDeferRafId);
        watermarkDeferRafId = null;
    }

    if (!watermarkEl) {
        activeWatermarkPromise = Promise.resolve();
        return;
    }

    watermarkSeq += 1;
    const mySeq = watermarkSeq;

    if (themeOrPalette.useOriginalWatermark) {
        if (watermarkEl.getAttribute("src") !== "/back.png") {
            watermarkEl.src = "/back.png";
        }
        activeWatermarkPromise = Promise.resolve();
        return;
    }

    if (window.KHGTTheme && typeof window.KHGTTheme.recolorWatermarkDataUrl === "function") {
        const runRecolor = () =>
            window.KHGTTheme.recolorWatermarkDataUrl(palette.primary, "/back.png")
                .then((dataUrl) => {
                    if (mySeq === watermarkSeq && watermarkEl) {
                        watermarkEl.src = dataUrl;
                    }
                })
                .catch((err) => {
                    console.warn("Gagal mewarnai ulang watermark:", err);
                });

        if (debounceWatermark) {
            activeWatermarkPromise = new Promise((resolve) => {
                watermarkDebounceId = setTimeout(() => {
                    watermarkDebounceId = null;
                    runRecolor().then(resolve, resolve);
                }, 120);
            });
        } else if (deferWatermark) {
            activeWatermarkPromise = new Promise((resolve) => {
                const startRecolor = () => {
                    watermarkDeferRafId = null;
                    watermarkDebounceId = null;
                    if (mySeq !== watermarkSeq) {
                        resolve();
                        return;
                    }
                    runRecolor().then(resolve, resolve);
                };
                if (typeof requestAnimationFrame === "function" && document.visibilityState !== "hidden") {
                    watermarkDeferRafId = requestAnimationFrame(() => {
                        watermarkDeferRafId = null;
                        watermarkDebounceId = setTimeout(startRecolor, 0);
                    });
                } else {
                    watermarkDebounceId = setTimeout(startRecolor, 0);
                }
            });
        } else {
            activeWatermarkPromise = runRecolor();
        }
    } else {
        activeWatermarkPromise = Promise.resolve();
    }
}

function renderThemeControls() {
    if (!window.KHGTTheme || !themeState) return;
    const listEl = document.getElementById("themeList");
    const addBtn = document.getElementById("addThemeBtn");
    const addBtnLabel = document.getElementById("addThemeBtnLabel");
    const deleteBtn = document.getElementById("deleteThemeBtn");
    if (!listEl) return;

    const allThemes = window.KHGTTheme.getAllThemes(themeState);
    const activeTheme = window.KHGTTheme.getActiveTheme(themeState);
    listEl.innerHTML = "";

    allThemes.forEach((theme) => {
        const isActive = theme.id === activeTheme.id;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isActive ? "theme-chip is-active" : "theme-chip";
        btn.style.setProperty("--chip-color", theme.palette.primary);
        btn.setAttribute("aria-pressed", String(isActive));
        btn.title = `Pakai warna ${theme.name}`;

        const dot = document.createElement("span");
        dot.className = "theme-dot";
        dot.style.backgroundColor = theme.palette.primary;
        btn.appendChild(dot);

        const label = document.createElement("span");
        label.textContent = theme.name;
        btn.appendChild(label);

        if (isActive) {
            btn.insertAdjacentHTML("beforeend", THEME_CHECK_ICON);
        }

        btn.addEventListener("click", () => {
            if (isCustomPanelOpen) {
                closeCustomThemePanel({ revert: false });
            }
            themeState = { ...themeState, activeId: theme.id };
            window.KHGTTheme.saveThemeState(themeState);
            applyThemeToCanvas(theme);
            renderThemeControls();
            showToast(`Warna kalender diganti ke ${theme.name}.`);
        });

        listEl.appendChild(btn);
    });

    if (deleteBtn) {
        if (activeTheme && !activeTheme.builtin) {
            deleteBtn.classList.remove("hidden");
        } else {
            deleteBtn.classList.add("hidden");
        }
    }

    if (addBtn) {
        const atLimit = themeState.customThemes.length >= window.KHGTTheme.MAX_CUSTOM_THEMES;
        addBtn.disabled = atLimit;
        addBtn.classList.toggle("opacity-50", atLimit);
        addBtn.title = atLimit
            ? "Pilihan warna tambahan sudah penuh (6 warna). Hapus salah satu untuk menambah lagi."
            : "Tambah pilihan warna baru";
        if (addBtnLabel) {
            addBtnLabel.textContent = atLimit ? "Sudah 6 warna" : "Tambah warna";
        }
    }
}

function updateSwatchSelection(normalizedHex) {
    document.querySelectorAll("#customSwatchGrid .swatch-btn").forEach((btn) => {
        const swatchHex = btn.getAttribute("data-hex");
        const isSelected = Boolean(normalizedHex && swatchHex === normalizedHex);
        btn.classList.toggle("is-selected", isSelected);
        btn.setAttribute("aria-pressed", String(isSelected));
    });
}

function renderCuratedSwatches() {
    if (!window.KHGTTheme) return;
    const grid = document.getElementById("customSwatchGrid");
    if (!grid) return;
    grid.innerHTML = "";

    window.KHGTTheme.CURATED_SWATCHES.forEach((swatch) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "swatch-btn";
        btn.setAttribute("data-hex", swatch.hex.toLowerCase());
        btn.setAttribute("aria-pressed", "false");
        btn.style.setProperty("--swatch-color", swatch.hex);

        const dot = document.createElement("span");
        dot.className = "theme-dot";
        dot.style.backgroundColor = swatch.hex;
        btn.appendChild(dot);

        const label = document.createElement("span");
        label.textContent = swatch.name;
        btn.appendChild(label);

        btn.addEventListener("click", () => {
            selectedCustomHex = swatch.hex.toLowerCase();
            const picker = document.getElementById("customColorPicker");
            const hexInput = document.getElementById("customColorHex");
            const nameInput = document.getElementById("customThemeName");
            if (picker) picker.value = selectedCustomHex;
            if (hexInput) hexInput.value = selectedCustomHex;
            if (nameInput) {
                const currentName = nameInput.value.trim();
                if (!currentName || currentName === lastAutoFilledSwatchName) {
                    nameInput.value = swatch.name;
                    lastAutoFilledSwatchName = swatch.name;
                }
            }
            previewCustomColor(selectedCustomHex);
        });

        grid.appendChild(btn);
    });
}

function previewCustomColor(rawHex, options) {
    if (!window.KHGTTheme) return;
    const normalized = window.KHGTTheme.normalizeHex(rawHex);
    const hintEl = document.getElementById("customColorHint");
    if (!normalized) {
        updateSwatchSelection(null);
        return;
    }

    selectedCustomHex = normalized;
    const palette = window.KHGTTheme.derivePalette(normalized);
    applyThemeToCanvas({ useOriginalWatermark: false, palette }, options);
    updateSwatchSelection(normalized);

    if (hintEl) {
        if (palette.wasAdjusted) {
            hintEl.textContent = "Warna ini terlalu terang, jadi kami gelapkan sedikit agar tulisan di kalender tetap jelas dibaca.";
            hintEl.classList.remove("hidden");
        } else {
            hintEl.textContent = "";
            hintEl.classList.add("hidden");
        }
    }
}

function pickInitialCustomSwatch() {
    const swatches = window.KHGTTheme.CURATED_SWATCHES;
    const usedHexes = new Set(
        window.KHGTTheme.getAllThemes(themeState).map((t) => t.baseHex.toLowerCase())
    );
    return swatches.find((s) => !usedHexes.has(s.hex.toLowerCase())) || swatches[0];
}

function openCustomThemePanel() {
    if (!window.KHGTTheme || !themeState) return;
    if (themeState.customThemes.length >= window.KHGTTheme.MAX_CUSTOM_THEMES) {
        showToast("Pilihan warna tambahan sudah 6. Hapus salah satu dulu jika ingin menambah.", "error");
        return;
    }

    const panel = document.getElementById("customThemePanel");
    const addBtn = document.getElementById("addThemeBtn");
    const picker = document.getElementById("customColorPicker");
    const hexInput = document.getElementById("customColorHex");
    const nameInput = document.getElementById("customThemeName");
    if (!panel) return;

    const initial = pickInitialCustomSwatch();
    selectedCustomHex = initial.hex.toLowerCase();
    lastAutoFilledSwatchName = initial.name;

    if (picker) picker.value = selectedCustomHex;
    if (hexInput) hexInput.value = selectedCustomHex;
    if (nameInput) nameInput.value = initial.name;

    panel.classList.remove("hidden");
    isCustomPanelOpen = true;
    if (addBtn) addBtn.setAttribute("aria-expanded", "true");
    previewCustomColor(selectedCustomHex);
}

function closeCustomThemePanel(options) {
    const revert = !options || options.revert !== false;
    const panel = document.getElementById("customThemePanel");
    const addBtn = document.getElementById("addThemeBtn");
    const hintEl = document.getElementById("customColorHint");
    if (panel) panel.classList.add("hidden");
    if (addBtn) addBtn.setAttribute("aria-expanded", "false");
    if (hintEl) {
        hintEl.textContent = "";
        hintEl.classList.add("hidden");
    }
    isCustomPanelOpen = false;
    lastAutoFilledSwatchName = "";

    if (revert && window.KHGTTheme && themeState) {
        applyThemeToCanvas(window.KHGTTheme.getActiveTheme(themeState));
    }
}

function initThemes() {
    if (!window.KHGTTheme) return;
    themeState = window.KHGTTheme.loadThemeState();
    applyThemeToCanvas(window.KHGTTheme.getActiveTheme(themeState), { deferWatermark: true });
    renderCuratedSwatches();
    renderThemeControls();

    const addBtn = document.getElementById("addThemeBtn");
    const deleteBtn = document.getElementById("deleteThemeBtn");
    const cancelBtn = document.getElementById("cancelCustomThemeBtn");
    const saveBtn = document.getElementById("saveCustomThemeBtn");
    const picker = document.getElementById("customColorPicker");
    const hexInput = document.getElementById("customColorHex");
    const nameInput = document.getElementById("customThemeName");

    if (addBtn) {
        addBtn.addEventListener("click", () => {
            if (isCustomPanelOpen) {
                closeCustomThemePanel({ revert: true });
            } else {
                openCustomThemePanel();
            }
        });
    }

    if (cancelBtn) {
        cancelBtn.addEventListener("click", () => {
            closeCustomThemePanel({ revert: true });
        });
    }

    if (picker) {
        picker.addEventListener("input", (e) => {
            const val = e.target.value;
            if (hexInput) hexInput.value = val;
            if (nameInput && nameInput.value.trim() === lastAutoFilledSwatchName) {
                nameInput.value = "";
                lastAutoFilledSwatchName = "";
            }
            previewCustomColor(val, { debounceWatermark: true });
        });
    }

    if (hexInput) {
        hexInput.addEventListener("input", (e) => {
            const norm = window.KHGTTheme.normalizeHex(e.target.value);
            if (!norm) {
                updateSwatchSelection(null);
                return;
            }
            if (picker) picker.value = norm;
            const matchedSwatch = window.KHGTTheme.CURATED_SWATCHES.find(
                (s) => s.hex.toLowerCase() === norm
            );
            if (!matchedSwatch && nameInput && nameInput.value.trim() === lastAutoFilledSwatchName) {
                nameInput.value = "";
                lastAutoFilledSwatchName = "";
            }
            previewCustomColor(norm);
        });
    }

    if (saveBtn) {
        saveBtn.addEventListener("click", () => {
            const rawHex = hexInput ? hexInput.value : selectedCustomHex;
            const normalized = window.KHGTTheme.normalizeHex(rawHex);
            if (!normalized) {
                showToast("Kode warna belum sesuai format, misalnya #016634. Silakan periksa kembali.", "error");
                if (hexInput) hexInput.focus();
                return;
            }
            const nameVal = nameInput ? nameInput.value : "";
            const res = window.KHGTTheme.addCustomTheme(themeState, {
                name: nameVal,
                baseHex: normalized,
            });
            if (!res.ok) {
                if (res.reason === "limit") {
                    showToast("Pilihan warna tambahan sudah 6. Hapus salah satu dulu jika ingin menambah.", "error");
                } else {
                    showToast("Warna belum bisa disimpan. Periksa kembali kode warnanya.", "error");
                }
                return;
            }

            themeState = res.state;
            window.KHGTTheme.saveThemeState(themeState);
            closeCustomThemePanel({ revert: false });
            applyThemeToCanvas(res.theme);
            renderThemeControls();
            showToast(`Warna "${res.theme.name}" sudah disimpan.`);
        });
    }

    if (deleteBtn) {
        deleteBtn.addEventListener("click", () => {
            const activeTheme = window.KHGTTheme.getActiveTheme(themeState);
            if (!activeTheme || activeTheme.builtin) return;
            if (!confirm(`Hapus warna "${activeTheme.name}"? Kalender akan kembali ke warna Biru.`)) {
                return;
            }
            const res = window.KHGTTheme.deleteCustomTheme(themeState, activeTheme.id);
            if (!res.ok) return;

            themeState = res.state;
            window.KHGTTheme.saveThemeState(themeState);
            const fallbackTheme = window.KHGTTheme.getActiveTheme(themeState);
            applyThemeToCanvas(fallbackTheme);
            renderThemeControls();
            showToast(`Warna "${activeTheme.name}" sudah dihapus.`);
        });
    }
}

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        if (isCustomPanelOpen) {
            closeCustomThemePanel({ revert: true });
            return;
        }
        const iosGuide = document.getElementById("iosInstallGuide");
        if (iosGuide && !iosGuide.classList.contains("hidden")) {
            iosGuide.classList.add("hidden");
            return;
        }
        const editingBar = document.getElementById("editingBar");
        if (editingBar && !editingBar.classList.contains("hidden")) {
            closeEditingBar();
            return;
        }
    }

    const activeEl = document.activeElement;
    if (activeEl && (
        activeEl.tagName === "INPUT" ||
        activeEl.tagName === "TEXTAREA" ||
        activeEl.isContentEditable
    )) {
        return;
    }

    if (e.key === "ArrowLeft") {
        document.getElementById("prevBtn").click();
    } else if (e.key === "ArrowRight") {
        document.getElementById("nextBtn").click();
    }
});

// ============================================================
// PWA: OFFLINE STATUS, AUTO-SYNC, PREFETCH, UPDATE & INSTALL
// ============================================================
function isStandalonePwa() {
    const mediaMatch = typeof window.matchMedia === "function" &&
        window.matchMedia("(display-mode: standalone)").matches;
    return Boolean(mediaMatch || window.navigator.standalone === true);
}

function isIosSafari() {
    const ua = navigator.userAgent || "";
    const isIosDevice = /iPhone|iPad|iPod/i.test(ua) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
    const isSafariEngine = /Safari/i.test(ua);
    return isIosDevice && isSafariEngine && !isOtherIosBrowser;
}

function updateTodayButtonVisibility() {
    const todayBtn = document.getElementById("todayBtn");
    if (!todayBtn) return;
    const isToday = activeDateIso === formatDateISO(new Date());
    todayBtn.classList.toggle("hidden", isToday);
}

function getPendingLocalDrafts() {
    const drafts = [];
    try {
        for (let i = 0; i < localStorage.length; i += 1) {
            const key = localStorage.key(i);
            if (!key || !key.startsWith(LOCAL_CACHE_PREFIX)) continue;
            const dateIso = key.slice(LOCAL_CACHE_PREFIX.length);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) continue;
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.synced === false) {
                drafts.push({ dateIso, record: parsed });
            }
        }
    } catch (_) {
        // Abaikan jika storage diblokir
    }
    return drafts;
}

function updateOfflineBanner() {
    const banner = document.getElementById("offlineBanner");
    const textEl = document.getElementById("offlineBannerText");
    if (!banner) return;

    if (navigator.onLine) {
        banner.classList.add("hidden");
        return;
    }

    const pendingCount = getPendingLocalDrafts().length;
    if (textEl) {
        if (pendingCount > 0) {
            textEl.textContent = `Sedang tanpa internet. Tenang, ${pendingCount} catatan aman di perangkat ini dan akan dikirim otomatis saat internet tersambung.`;
        } else {
            textEl.textContent = "Sedang tanpa internet. Kalender yang tersimpan dan simpan gambar tetap bisa digunakan. Fitur AI membutuhkan internet.";
        }
    }
    banner.classList.remove("hidden");
}

async function syncPendingDrafts() {
    if (isSyncingDrafts || !navigator.onLine) return;
    const pending = getPendingLocalDrafts();
    if (pending.length === 0) return;

    isSyncingDrafts = true;
    let syncedCount = 0;

    try {
        for (const item of pending) {
            if (!navigator.onLine) break;
            const rawPayload = {
                date_iso: item.dateIso,
                kategori: item.record.kategori || DEFAULT_SIRAH_KATEGORI,
                judul: item.record.judul || "",
                konten_html: sanitizeHtml(item.record.konten_html || ""),
                sumber: item.record.sumber || "",
                url_sumber: sanitizeUrl(item.record.url_sumber || ""),
                font_sizes: sanitizeFontSizes(item.record.font_sizes || {})
            };
            const { payload } = clampPayloadLengths(rawPayload);
            const mySeq = bumpSaveSeq(item.dateIso);

            try {
                const res = await fetch("/api/sirah-simpan", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
                if (res.status === 400 || res.status === 422) {
                    console.warn("Draft offline tidak valid dan dilewati:", item.dateIso, res.status);
                    continue;
                }
                if (!res.ok) continue;

                if (saveSeqByDate.get(item.dateIso) === mySeq) {
                    writeLocalSirah(item.dateIso, {
                        ...payload,
                        synced: true,
                        updated_at: Date.now()
                    });
                    syncedCount += 1;

                    if (item.dateIso === activeDateIso) {
                        setSaveButtonState("idle");
                    }
                }
            } catch (_) {
                // Hentikan bila jaringan kembali putus di tengah sinkronisasi
                break;
            }
        }

        if (syncedCount > 0) {
            const label = syncedCount === 1
                ? "1 catatan yang ditulis tanpa internet sudah tersimpan."
                : `${syncedCount} catatan yang ditulis tanpa internet sudah tersimpan.`;
            showToast(label);
        }
    } finally {
        isSyncingDrafts = false;
        updateOfflineBanner();
    }
}

function flushPendingAutoSaveOnLeave() {
    if (!autoSaveTimeout || !pendingSaveDateIso) return;

    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    const targetDate = pendingSaveDateIso;
    pendingSaveDateIso = null;

    const payload = readCurrentDomPayload(targetDate);
    const mySeq = bumpSaveSeq(targetDate);
    writeLocalSirah(targetDate, {
        ...payload,
        synced: false,
        updated_at: Date.now()
    });

    if (!navigator.onLine) {
        if (targetDate === activeDateIso) {
            setSaveButtonState("retry");
        }
        updateOfflineBanner();
        return;
    }

    try {
        fetch("/api/sirah-simpan", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            keepalive: true
        })
            .then((res) => {
                if (saveSeqByDate.get(targetDate) !== mySeq) return;
                if (res && res.ok) {
                    writeLocalSirah(targetDate, {
                        ...payload,
                        synced: true,
                        updated_at: Date.now()
                    });
                    if (targetDate === activeDateIso && !autoSaveTimeout) {
                        setSaveButtonState("idle");
                    }
                    updateOfflineBanner();
                } else if (targetDate === activeDateIso && !autoSaveTimeout) {
                    setSaveButtonState("retry");
                }
            })
            .catch(() => {
                if (saveSeqByDate.get(targetDate) === mySeq && targetDate === activeDateIso && !autoSaveTimeout) {
                    setSaveButtonState("retry");
                }
                // Draft tetap aman di localStorage untuk disinkronkan nanti
            });
    } catch (_) {
        if (targetDate === activeDateIso && !autoSaveTimeout) {
            setSaveButtonState("retry");
        }
        // Draft tetap aman di localStorage
    }
}

async function prefetchOfflineDateWindow() {
    if (hasLocalCalendarData()) return;
    if (!navigator.onLine || typeof caches === "undefined") return;

    const todayIso = formatDateISO(new Date());
    try {
        if (localStorage.getItem(PREFETCH_STAMP_KEY) === todayIso) {
            const cache = await caches.open(DATE_CACHE_NAME);
            const hasToday = await cache.match(`/api/date/${encodeURIComponent(todayIso)}`);
            if (hasToday) {
                return;
            }
        }
    } catch (_) {
        // Lanjutkan prefetch meski localStorage atau cek cache gagal
    }

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 7);
    const startIso = formatDateISO(startDate);

    try {
        const res = await fetch(`/api/dates/range?start=${encodeURIComponent(startIso)}&days=68`);
        if (!res.ok) return;
        const body = await res.json();
        if (!body || !Array.isArray(body.dates) || body.dates.length === 0) return;

        const cache = await caches.open(DATE_CACHE_NAME);
        await Promise.all(
            body.dates.map((row) => {
                if (!row || !row.gregorian_date_iso) return Promise.resolve();
                const dateUrl = `/api/date/${encodeURIComponent(row.gregorian_date_iso)}`;
                const response = new Response(JSON.stringify(row), {
                    status: 200,
                    headers: { "Content-Type": "application/json; charset=utf-8" }
                });
                return cache.put(dateUrl, response);
            })
        );

        try {
            localStorage.setItem(PREFETCH_STAMP_KEY, todayIso);
        } catch (_) {
            // Abaikan error storage
        }
    } catch (err) {
        console.warn("Prefetch tanggal offline dilewati:", err);
    }
}

function scheduleOfflinePrefetch() {
    if (hasLocalCalendarData()) return;
    if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(() => {
            prefetchOfflineDateWindow();
        }, { timeout: 3000 });
    } else {
        setTimeout(() => {
            prefetchOfflineDateWindow();
        }, 1200);
    }
}

function showSwUpdateBanner(worker) {
    if (!worker || worker === dismissedSwWorker) return;
    waitingServiceWorker = worker;
    const banner = document.getElementById("swUpdateBanner");
    if (banner) {
        banner.classList.remove("hidden");
    }
}

function trackInstallingWorker(worker) {
    if (!worker || trackedInstallingWorkers.has(worker)) return;
    trackedInstallingWorkers.add(worker);
    if (worker.state === "installed" && navigator.serviceWorker.controller) {
        showSwUpdateBanner(worker);
        return;
    }
    worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
            showSwUpdateBanner(worker);
        }
    });
}

function inspectSwRegistration(reg) {
    if (!reg) return;
    if (reg.waiting && navigator.serviceWorker.controller) {
        showSwUpdateBanner(reg.waiting);
    }
    if (reg.installing) {
        trackInstallingWorker(reg.installing);
    }
}

function checkForSwUpdate(options) {
    if (!swRegistration) return;
    inspectSwRegistration(swRegistration);
    if (!navigator.onLine) return;

    const now = Date.now();
    const force = Boolean(options && options.force);
    if (!force && now - lastSwUpdateCheckAt < 30000) return;
    lastSwUpdateCheckAt = now;

    swRegistration
        .update()
        .then(() => {
            inspectSwRegistration(swRegistration);
        })
        .catch(() => {});
}

function handleDayRolloverOnResume() {
    const newTodayIso = formatDateISO(new Date());
    if (newTodayIso === lastKnownTodayIso) return;

    const wasViewingOldToday = activeDateIso === lastKnownTodayIso;
    const isEditing = Boolean(currentEditable || autoSaveTimeout);
    lastKnownTodayIso = newTodayIso;

    if (wasViewingOldToday && !isEditing) {
        currentDate = new Date();
        loadDateData(currentDate);
        showToast("Hari sudah berganti. Kalender kini menampilkan tanggal hari ini.");
    } else {
        updateTodayButtonVisibility();
    }

    scheduleOfflinePrefetch();
}

function resolveInitialRouteParams() {
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get("date");
    const actionParam = (params.get("action") || "").trim().toLowerCase();

    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
        const parsed = parseISODate(dateParam);
        if (!Number.isNaN(parsed.getTime()) && formatDateISO(parsed) === dateParam) {
            currentDate = parsed;
        }
    } else if (actionParam === "tomorrow") {
        currentDate = new Date();
        currentDate.setDate(currentDate.getDate() + 1);
    } else if (actionParam === "today" || actionParam === "sirah") {
        currentDate = new Date();
    }

    if (actionParam && window.history && typeof window.history.replaceState === "function") {
        params.delete("action");
        const remaining = params.toString();
        const cleanUrl = remaining ? `${window.location.pathname}?${remaining}` : window.location.pathname;
        window.history.replaceState({}, "", cleanUrl);
    }

    return { triggerSirah: actionParam === "sirah" };
}

function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then((reg) => {
            if (!reg) return;
            swRegistration = reg;
            reg.addEventListener("updatefound", () => {
                trackInstallingWorker(reg.installing);
            });
            inspectSwRegistration(reg);
            checkForSwUpdate({ force: true });
        })
        .catch((err) => {
            console.warn("Registrasi Service Worker gagal:", err);
        });
}

function initPwa() {
    const updateReloadBtn = document.getElementById("swUpdateReloadBtn");
    const updateDismissBtn = document.getElementById("swUpdateDismissBtn");
    const updateBanner = document.getElementById("swUpdateBanner");

    if (updateReloadBtn) {
        updateReloadBtn.addEventListener("click", () => {
            updateReloadBtn.disabled = true;
            updateReloadBtn.textContent = "Memuat ulang...";
            flushPendingAutoSaveOnLeave();
            if (waitingServiceWorker && waitingServiceWorker.state !== "redundant") {
                waitingServiceWorker.postMessage({ type: "SKIP_WAITING" });
                setTimeout(() => {
                    if (!isRefreshingForSwUpdate) {
                        isRefreshingForSwUpdate = true;
                        window.location.reload();
                    }
                }, 1500);
            } else {
                isRefreshingForSwUpdate = true;
                window.location.reload();
            }
        });
    }

    if (updateDismissBtn && updateBanner) {
        updateDismissBtn.addEventListener("click", () => {
            dismissedSwWorker = waitingServiceWorker;
            updateBanner.classList.add("hidden");
        });
    }

    if ("serviceWorker" in navigator) {
        let hadSwController = Boolean(navigator.serviceWorker.controller);

        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (!hadSwController) {
                hadSwController = true;
                return;
            }
            if (isRefreshingForSwUpdate) return;
            isRefreshingForSwUpdate = true;
            window.location.reload();
        });

        if (hadSwController || document.readyState === "complete") {
            registerServiceWorker();
        } else {
            window.addEventListener("load", registerServiceWorker, { once: true });
        }

        setInterval(() => {
            if (document.visibilityState === "visible" && navigator.onLine) {
                checkForSwUpdate();
            }
        }, 5 * 60 * 1000);
    }

    const installBtn = document.getElementById("installAppBtn");
    const iosGuide = document.getElementById("iosInstallGuide");
    const iosGuideClose = document.getElementById("iosInstallGuideClose");
    const standalone = isStandalonePwa();

    if (iosGuideClose && iosGuide) {
        iosGuideClose.addEventListener("click", () => {
            iosGuide.classList.add("hidden");
        });
    }

    if (!standalone && isIosSafari() && installBtn) {
        installBtn.classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        if (isStandalonePwa()) return;
        deferredInstallPrompt = e;
        if (installBtn) installBtn.classList.remove("hidden");
    });

    if (installBtn) {
        installBtn.addEventListener("click", async () => {
            if (deferredInstallPrompt) {
                deferredInstallPrompt.prompt();
                try {
                    await deferredInstallPrompt.userChoice;
                } finally {
                    deferredInstallPrompt = null;
                    installBtn.classList.add("hidden");
                }
                return;
            }
            if (!isStandalonePwa() && isIosSafari() && iosGuide) {
                iosGuide.classList.toggle("hidden");
            }
        });
    }

    window.addEventListener("appinstalled", () => {
        deferredInstallPrompt = null;
        if (installBtn) installBtn.classList.add("hidden");
        if (iosGuide) iosGuide.classList.add("hidden");
        showToast("Aplikasi KHGT berhasil dipasang!");
    });

    updateOfflineBanner();

    window.addEventListener("offline", () => {
        updateOfflineBanner();
    });

    window.addEventListener("online", () => {
        updateOfflineBanner();
        showToast("Internet sudah tersambung kembali.");
        syncPendingDrafts();
        scheduleOfflinePrefetch();
        checkForSwUpdate({ force: true });
    });

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            flushPendingAutoSaveOnLeave();
        } else if (document.visibilityState === "visible") {
            handleDayRolloverOnResume();
            if (!autoSaveTimeout && !isSavingActive) {
                const activeLocal = readLocalSirah(activeDateIso);
                setSaveButtonState(activeLocal && activeLocal.synced === false ? "retry" : "idle");
            }
            checkForSwUpdate();
            if (navigator.onLine) {
                syncPendingDrafts();
            }
        }
    });

    window.addEventListener("focus", () => {
        checkForSwUpdate();
    });

    window.addEventListener("pageshow", (event) => {
        if (event && event.persisted) {
            handleDayRolloverOnResume();
            checkForSwUpdate({ force: true });
        }
    });

    window.addEventListener("pagehide", flushPendingAutoSaveOnLeave);
}

function updateFormatButtonStates() {
    document.querySelectorAll(".edit-fmt-btn").forEach((btn) => {
        const command = btn.getAttribute("data-command");
        let active = false;
        if (command) {
            try {
                active = Boolean(document.queryCommandState(command));
            } catch (_) {
                active = false;
            }
        }
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
    });
}

function syncEditingBarViewport() {
    const editingBar = document.getElementById("editingBar");
    if (!editingBar) return;
    if (!window.visualViewport || editingBar.classList.contains("hidden")) {
        editingBar.style.bottom = "0px";
        return;
    }
    const vv = window.visualViewport;
    const offset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
    editingBar.style.bottom = `${offset}px`;

    if (currentEditable) {
        const editRect = currentEditable.getBoundingClientRect();
        const barRect = editingBar.getBoundingClientRect();
        if (editRect.bottom > barRect.top - 8) {
            currentEditable.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }
}

window.addEventListener("DOMContentLoaded", () => {
    initThemes();
    initPwa();

    const todayBtn = document.getElementById("todayBtn");
    if (todayBtn) {
        todayBtn.addEventListener("click", () => {
            currentDate = new Date();
            loadDateData(currentDate);
        });
    }

    const { triggerSirah } = resolveInitialRouteParams();
    loadDateData(currentDate).then((loaded) => {
        if (triggerSirah && loaded) {
            const aiBtn = document.getElementById("aiBtn");
            if (aiBtn) aiBtn.click();
        }
    });

    syncPendingDrafts();
    scheduleOfflinePrefetch();

    const autoFitBtn = document.getElementById("autoFitTextBtn");
    if (autoFitBtn) {
        autoFitBtn.addEventListener("click", autoFitSirahText);
    }

    const captureArea = document.getElementById("captureArea");
    if (captureArea && typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(scheduleOverflowCheck);
        ro.observe(captureArea);
    } else {
        window.addEventListener("resize", scheduleOverflowCheck);
    }

    // ==========================================
    // FIXED EDITING BAR (Ramah Orang Tua)
    // ==========================================
    const editingBar = document.getElementById("editingBar");
    const editableIds = ["uiSirahKategori", "uiSirahJudul", "uiSirahKonten", "uiSirahSumber"];
    const singleLineIds = new Set(["uiSirahKategori", "uiSirahJudul", "uiSirahSumber"]);

    function insertPlainTextAtCursor(text) {
        if (typeof document.execCommand === "function" && document.queryCommandSupported && document.queryCommandSupported("insertText")) {
            document.execCommand("insertText", false, text);
            return;
        }
        const sel = window.getSelection ? window.getSelection() : null;
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
    }

    editableIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;

        el.addEventListener("focus", () => {
            currentEditable = el;
            document.body.classList.add("is-editing-text");
            editingBar.classList.remove("hidden");
            syncEditingBarViewport();
            updateFormatButtonStates();
            setTimeout(() => {
                if (currentEditable === el && typeof el.scrollIntoView === "function") {
                    el.scrollIntoView({ block: "center", behavior: "smooth" });
                }
            }, 120);
        });

        el.addEventListener("paste", (e) => {
            e.preventDefault();
            const clipboard = e.clipboardData || window.clipboardData;
            const rawText = clipboard ? clipboard.getData("text/plain") : "";
            const cleanText = singleLineIds.has(id)
                ? rawText.replace(/\r?\n+/g, " ").trim()
                : rawText;
            if (cleanText) {
                insertPlainTextAtCursor(cleanText);
                triggerAutoSave();
                scheduleOverflowCheck();
            }
        });

        if (singleLineIds.has(id)) {
            el.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                }
            });
        }
    });

    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", syncEditingBarViewport);
        window.visualViewport.addEventListener("scroll", syncEditingBarViewport);
    }

    document.addEventListener("selectionchange", () => {
        if (currentEditable) {
            updateFormatButtonStates();
        }
    });

    function isInsideEditableOrBar(target) {
        if (!target) return false;
        const clickedInEditable = editableIds.some((id) => {
            const el = document.getElementById(id);
            return el && el.contains(target);
        });
        return clickedInEditable || editingBar.contains(target);
    }

    document.addEventListener("pointerdown", (e) => {
        if (editingBar.classList.contains("hidden") || isInsideEditableOrBar(e.target)) {
            outsidePointerStart = null;
            return;
        }
        outsidePointerStart = { x: e.clientX, y: e.clientY };
    });

    document.addEventListener("pointercancel", () => {
        outsidePointerStart = null;
    });

    document.addEventListener("pointerup", (e) => {
        if (!outsidePointerStart) return;
        const dist = Math.hypot(e.clientX - outsidePointerStart.x, e.clientY - outsidePointerStart.y);
        outsidePointerStart = null;
        if (dist < 10 && !isInsideEditableOrBar(e.target)) {
            if (currentEditable && document.activeElement === currentEditable) {
                currentEditable.blur();
            }
            editingBar.classList.add("hidden");
            editingBar.style.bottom = "0px";
            document.body.classList.remove("is-editing-text");
            currentEditable = null;
        }
    });

    document.getElementById("editingBarClose").addEventListener("click", closeEditingBar);

    document.querySelectorAll(".edit-fmt-btn").forEach((btn) => {
        btn.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            const command = btn.getAttribute("data-command");
            document.execCommand(command, false, null);
            updateFormatButtonStates();
            triggerAutoSave();
            scheduleOverflowCheck();
        });
    });

    function ubahUkuranInline(action) {
        if (!currentEditable) return;
        const style = window.getComputedStyle(currentEditable, null).getPropertyValue("font-size");
        const currentSize = parseFloat(style) || 16;
        const fieldKey = ELEMENT_FIELD_MAP[currentEditable.id];
        const prevCanonical = (fieldKey && currentFontSizes[fieldKey])
            || (fieldKey && DEFAULT_CANONICAL_FONT_SIZES[fieldKey])
            || pxToCanonicalFontSize(currentSize);
        const nextCanonical = action === "up"
            ? Math.min(48, prevCanonical + 2)
            : Math.max(8, prevCanonical - 2);

        if (fieldKey) {
            applyFieldFontSize(fieldKey, currentEditable, nextCanonical);
        } else {
            currentEditable.style.fontSize = `max(8px, ${Number(((nextCanonical / CANONICAL_CANVAS_SIZE) * 100).toFixed(3))}cqw)`;
        }
        triggerAutoSave();
        scheduleOverflowCheck();
    }

    document.getElementById("sizeUpBtn").addEventListener("pointerdown", (e) => {
        e.preventDefault();
        ubahUkuranInline("up");
    });
    document.getElementById("sizeDownBtn").addEventListener("pointerdown", (e) => {
        e.preventDefault();
        ubahUkuranInline("down");
    });
});
