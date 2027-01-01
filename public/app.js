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
let isRefreshingForSwUpdate = false;
let isSyncingDrafts = false;
let lastKnownTodayIso = formatDateISO(currentDate);

const namaBulanMasehi = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

const LOCAL_CACHE_PREFIX = "khgt:sirah:v1:";
const DATE_CACHE_NAME = "khgt-dates-v1";
const PREFETCH_STAMP_KEY = "khgt:dates-prefetched:v1";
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
const DEFAULT_SIRAH_JUDUL = "Judul Peristiwa";
const DEFAULT_SIRAH_KONTEN_HTML = "<p>Klik tombol AI di atas untuk menghasilkan ringkasan Sirah Nabawiyah secara otomatis sesuai tanggal hijriah.</p>";
const DEFAULT_SIRAH_SUMBER = "(Kitab Rujukan)";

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

    function cleanNode(node) {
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
        if (ALLOWED_HTML_TAGS.has(tag)) {
            const safeEl = document.createElement(tag.toLowerCase());
            if (tag !== "BR") {
                node.childNodes.forEach((child) => {
                    const cleaned = cleanNode(child);
                    if (cleaned) safeEl.appendChild(cleaned);
                });
            }
            return safeEl;
        }
        const frag = document.createDocumentFragment();
        node.childNodes.forEach((child) => {
            const cleaned = cleanNode(child);
            if (cleaned) frag.appendChild(cleaned);
        });
        return frag;
    }

    const wrapper = document.createElement("div");
    doc.body.childNodes.forEach((child) => {
        const cleaned = cleanNode(child);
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

    setTimeout(() => {
        toast.classList.remove("translate-y-2", "opacity-0");
    }, 10);

    setTimeout(() => {
        toast.classList.add("translate-y-2", "opacity-0");
        setTimeout(() => {
            toast.remove();
        }, 300);
    }, 2500);
}

function setSaveButtonState(state) {
    const btn = document.getElementById("simpanTeksBtn");
    if (!btn) return;
    if (state === "waiting") {
        btn.innerHTML = `${SAVE_ICON_SPIN} Menunggu...`;
    } else if (state === "saving") {
        btn.innerHTML = `${SAVE_ICON_SPIN} Menyimpan...`;
    } else if (state === "retry") {
        btn.innerHTML = `${SAVE_ICON_IDLE} Coba Simpan Lagi`;
    } else {
        btn.innerHTML = `${SAVE_ICON_IDLE} Simpan Teks`;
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
// RENDER KONTEN SIRAH & UKURAN FONT
// ============================================================
function applyFontSizes(sizes) {
    const clean = sanitizeFontSizes(sizes);
    currentFontSizes = { ...clean };
    Object.entries(FIELD_ELEMENT_MAP).forEach(([fieldKey, elemId]) => {
        const el = document.getElementById(elemId);
        if (!el) return;
        el.style.fontSize = "";
        if (clean[fieldKey]) {
            el.style.fontSize = `${clean[fieldKey]}px`;
        }
    });
    scheduleOverflowCheck();
}

function isCanvasOverflowing() {
    const captureArea = document.getElementById("captureArea");
    const skeleton = document.getElementById("sirahSkeleton");
    if (!captureArea) return false;
    if (skeleton && !skeleton.classList.contains("hidden")) return false;

    if (captureArea.scrollHeight > captureArea.clientHeight + 2) {
        return true;
    }

    const card = captureArea.querySelector(".sirah-card");
    if (card) {
        const areaRect = captureArea.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const borderBottom = parseFloat(window.getComputedStyle(captureArea).borderBottomWidth) || 0;
        if (cardRect.bottom > areaRect.bottom - borderBottom - 2) {
            return true;
        }
    }
    return false;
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
            const curSize = parseFloat(window.getComputedStyle(kontenEl).fontSize) || 14;
            if (curSize > 10) {
                const nextSize = Math.max(10, Math.round(curSize - 2));
                kontenEl.style.fontSize = `${nextSize}px`;
                currentFontSizes.konten = nextSize;
                changed = true;
                continue;
            }
        }

        if (judulEl) {
            const curTitleSize = parseFloat(window.getComputedStyle(judulEl).fontSize) || 18;
            if (curTitleSize > 14) {
                const nextTitleSize = Math.max(14, Math.round(curTitleSize - 2));
                judulEl.style.fontSize = `${nextTitleSize}px`;
                currentFontSizes.judul = nextTitleSize;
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
        showToast("Ukuran teks diperkecil agar pas di bingkai.");
    } else {
        showToast("Teks masih terlalu panjang — mohon ringkas sedikit.", "error");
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

function readCurrentDomPayload(dateIso) {
    return {
        date_iso: dateIso,
        kategori: document.getElementById("uiSirahKategori").innerText.trim() || DEFAULT_SIRAH_KATEGORI,
        judul: document.getElementById("uiSirahJudul").innerText.trim(),
        konten_html: sanitizeHtml(document.getElementById("uiSirahKonten").innerHTML),
        sumber: document.getElementById("uiSirahSumber").innerText.trim(),
        url_sumber: currentSumberUrl || "",
        font_sizes: { ...currentFontSizes }
    };
}

// ============================================================
// LOAD TANGGAL (ANTI-RACE-CONDITION + SWR)
// ============================================================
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

    try {
        const response = await fetch(`/api/date/${encodeURIComponent(dateIso)}`, { signal });
        if (mySeq !== loadSeq) return false;
        if (!response.ok) {
            const err = new Error("Data tidak tersedia");
            err.isOffline = response.status === 503 || !navigator.onLine;
            throw err;
        }
        const data = await response.json();
        if (mySeq !== loadSeq) return false;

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

                    // Jangan timpa draft lokal yang belum tersinkronisasi ke server
                    const latestLocal = readLocalSirah(dateIso);
                    if (latestLocal && latestLocal.synced === false) {
                        setSaveButtonState("retry");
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

        if ((error && error.isOffline) || !navigator.onLine) {
            showToast("Mode offline: tanggal ini belum tersimpan di perangkat.", "info");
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
    if (e.target.value) {
        currentDate = parseISODate(e.target.value);
        loadDateData(currentDate);
    }
});

// ============================================================
// FITUR AI GENERATE SIRAH
// ============================================================
document.getElementById("aiBtn").addEventListener("click", async () => {
    const btn = document.getElementById("aiBtn");
    const cekSumberBtn = document.getElementById("cekSumberBtn");
    if (btn.disabled) return;

    if (!navigator.onLine) {
        showToast("Butuh koneksi internet untuk membuat Sirah AI.", "error");
        return;
    }

    const bulan = document.getElementById("uiBulanHijri").innerText.trim();
    const tanggal = document.getElementById("uiTglHijri").innerText.trim();
    if (!bulan || bulan === "-" || !tanggal || tanggal === "-") {
        showToast("❌ Data tanggal Hijriah belum tersedia.", "error");
        return;
    }

    const requestDateIso = activeDateIso;
    const skeleton = document.getElementById("sirahSkeleton");
    const content = document.getElementById("sirahCardContent");

    content.classList.add("hidden");
    skeleton.classList.remove("hidden");
    btn.disabled = true;
    btn.classList.add("opacity-50", "cursor-not-allowed");
    cekSumberBtn.classList.add("hidden");

    try {
        const response = await fetch(
            `/api/sirah?bulan=${encodeURIComponent(bulan)}&tanggal=${encodeURIComponent(tanggal)}`
        );
        if (!response.ok) {
            let detail = "Terjadi kesalahan server";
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
                showToast("⚡ Sirah dimuat instan dari cache database!");
            } else {
                showToast("✨ AI sukses meracik peristiwa Sirah Nabawiyah!");
            }
        }

        await saveTeks(requestDateIso, aiPayload);
    } catch (error) {
        console.error("AI Error:", error);
        showToast("❌ Gagal memuat Sirah AI: " + error.message, "error");
    } finally {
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

async function captureCanvasPng() {
    if (isCustomPanelOpen) {
        closeCustomThemePanel({ revert: true });
    }
    hideEditingFocusBeforeCapture();
    await activeWatermarkPromise;
    if (document.fonts && document.fonts.ready) {
        await Promise.race([
            document.fonts.ready,
            new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
    }
    const targetElement = document.getElementById("captureArea");
    return htmlToImage.toPng(targetElement, {
        pixelRatio: 2,
        backgroundColor: "#ffffff",
        styleSheetsFilter: safeStylesFilter,
        filter: (node) => !(node && node.dataset && node.dataset.exportIgnore === "true"),
        style: { transform: "scale(1)", transformOrigin: "top left" }
    });
}

document.getElementById("copyBtn").addEventListener("click", async () => {
    const btn = document.getElementById("copyBtn");
    setExportButtonBusy(btn, true, "Menyalin...");

    try {
        const dataUrl = await captureCanvasPng();
        const res = await fetch(dataUrl);
        const blob = await res.blob();

        try {
            const item = new ClipboardItem({ "image/png": blob });
            await navigator.clipboard.write([item]);
            showToast("📋 Gambar berhasil disalin ke clipboard!");
        } catch (_) {
            const a = document.createElement("a");
            a.href = dataUrl;
            a.download = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
            a.click();
            showToast("📥 Browser tidak mendukung clip, gambar diunduh!");
        }
    } catch (error) {
        console.error("Gagal memproses gambar:", error);
        showToast("❌ Gagal menyalin gambar!", "error");
    } finally {
        setExportButtonBusy(btn, false);
    }
});

document.getElementById("saveImgBtn").addEventListener("click", async () => {
    const btn = document.getElementById("saveImgBtn");
    setExportButtonBusy(btn, true, "Menyiapkan...");

    try {
        const dataUrl = await captureCanvasPng();
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
        a.click();
        showToast("📥 Gambar kalender berhasil diunduh!");
    } catch (err) {
        console.error("Gagal save gambar:", err);
        showToast("❌ Gagal menyimpan gambar!", "error");
    } finally {
        setExportButtonBusy(btn, false);
    }
});

document.getElementById("shareWaBtn").addEventListener("click", async () => {
    const btn = document.getElementById("shareWaBtn");
    setExportButtonBusy(btn, true, "Menyiapkan...");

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
            showToast("📲 Share menu berhasil dibuka!");
        } else {
            const a = document.createElement("a");
            a.href = dataUrl;
            a.download = fileName;
            a.click();
            showToast("📥 Desktop fallback: Gambar berhasil diunduh!");
        }
    } catch (err) {
        if (err && err.name === "AbortError") {
            return;
        }
        console.error("Gagal share:", err);
        showToast("❌ Gagal membagikan gambar!", "error");
    } finally {
        setExportButtonBusy(btn, false);
    }
});

// ============================================================
// SIMPAN TEKS KE NEON DB (AUTO-SAVE, MANUAL & DRAFT DARURAT)
// ============================================================
function triggerAutoSave() {
    pendingSaveDateIso = activeDateIso;
    setSaveButtonState("waiting");
    scheduleOverflowCheck();

    clearTimeout(autoSaveTimeout);
    const targetDate = pendingSaveDateIso;
    autoSaveTimeout = setTimeout(() => {
        autoSaveTimeout = null;
        pendingSaveDateIso = null;
        saveTeks(targetDate, readCurrentDomPayload(targetDate));
    }, 1500);
}

async function saveTeks(targetDateIso, payload) {
    const dateIso = targetDateIso || activeDateIso;
    const dataToSend = payload || readCurrentDomPayload(dateIso);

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
        showToast("Catatan disimpan di perangkat. Akan otomatis disinkronkan saat online.", "info");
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

        writeLocalSirah(dateIso, {
            ...dataToSend,
            synced: true,
            updated_at: Date.now()
        });
        updateOfflineBanner();

        if (dateIso === activeDateIso) {
            setSaveButtonState("idle");
        }
        showToast("☁️ Perubahan teks otomatis tersimpan!");
    } catch (err) {
        console.error("Gagal simpan:", err);
        if (dateIso === activeDateIso) {
            setSaveButtonState("retry");
        }
        updateOfflineBanner();
        showToast("❌ Gagal simpan ke server (draft aman di browser). Klik Simpan untuk coba lagi.", "error");
    }
}

document.getElementById("simpanTeksBtn").addEventListener("click", () => {
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
    pendingSaveDateIso = null;
    saveTeks(activeDateIso, readCurrentDomPayload(activeDateIso));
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
    if (!confirm("Apakah Anda yakin ingin menghapus semua kustomisasi pada tanggal ini dan mengembalikannya ke awal?")) {
        return;
    }

    const dateIso = activeDateIso;
    try {
        const response = await fetch(`/api/sirah-simpan?date=${encodeURIComponent(dateIso)}`, {
            method: "DELETE"
        });
        if (!response.ok) throw new Error("Gagal menghapus di server");

        removeLocalSirah(dateIso);
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
        pendingSaveDateIso = null;
        setSaveButtonState("idle");

        showToast("🗑️ Editan berhasil dihapus. Konten kembali ke awal.");
        fadeTransition("sirahCardContent", () => {
            applyDefaultSirahView();
        });
    } catch (err) {
        console.error("Gagal mereset teks:", err);
        showToast("❌ Gagal menghapus editan di server!", "error");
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
    currentEditable = null;
}

// ============================================================
// TEMA WARNA KALENDER & TEMPLATE KUSTOM
// ============================================================
const THEME_CHECK_ICON = `<svg class="theme-chip-check" aria-hidden="true" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"></path></svg>`;

function applyThemeToCanvas(themeOrPalette) {
    const captureArea = document.getElementById("captureArea");
    const watermarkEl = document.getElementById("canvasWatermark");
    if (!captureArea || !themeOrPalette) return;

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

    if (!watermarkEl) {
        activeWatermarkPromise = Promise.resolve();
        return;
    }

    watermarkSeq += 1;
    const mySeq = watermarkSeq;

    if (themeOrPalette.useOriginalWatermark) {
        watermarkEl.src = "/back.png";
        activeWatermarkPromise = Promise.resolve();
        return;
    }

    if (window.KHGTTheme && typeof window.KHGTTheme.recolorWatermarkDataUrl === "function") {
        activeWatermarkPromise = window.KHGTTheme.recolorWatermarkDataUrl(palette.primary, "/back.png")
            .then((dataUrl) => {
                if (mySeq === watermarkSeq && watermarkEl) {
                    watermarkEl.src = dataUrl;
                }
            })
            .catch((err) => {
                console.warn("Gagal mewarnai ulang watermark:", err);
            });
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
            showToast(`Warna kalender diganti ke ${theme.name}`);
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
            ? "Sudah mencapai batas 6 template warna tambahan"
            : "Tambah template warna baru";
        if (addBtnLabel) {
            addBtnLabel.textContent = atLimit ? "Maks. 6 Warna" : "Tambah Warna";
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

function previewCustomColor(rawHex) {
    if (!window.KHGTTheme) return;
    const normalized = window.KHGTTheme.normalizeHex(rawHex);
    const hintEl = document.getElementById("customColorHint");
    if (!normalized) {
        updateSwatchSelection(null);
        return;
    }

    selectedCustomHex = normalized;
    const palette = window.KHGTTheme.derivePalette(normalized);
    applyThemeToCanvas({ useOriginalWatermark: false, palette });
    updateSwatchSelection(normalized);

    if (hintEl) {
        if (palette.wasAdjusted) {
            hintEl.textContent = "Warna terlalu terang sehingga otomatis digelapkan sedikit agar tulisan di kalender tetap jelas terbaca.";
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
        showToast("Batas 6 template tambahan tercapai. Hapus salah satu dulu.", "error");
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
    applyThemeToCanvas(window.KHGTTheme.getActiveTheme(themeState));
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
            previewCustomColor(val);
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
                showToast("Kode warna tidak valid, contoh: #016634", "error");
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
                    showToast("Batas 6 template tambahan tercapai.", "error");
                } else {
                    showToast("Gagal menyimpan warna. Periksa kode warna.", "error");
                }
                return;
            }

            themeState = res.state;
            window.KHGTTheme.saveThemeState(themeState);
            closeCustomThemePanel({ revert: false });
            applyThemeToCanvas(res.theme);
            renderThemeControls();
            showToast(`Template "${res.theme.name}" berhasil disimpan!`);
        });
    }

    if (deleteBtn) {
        deleteBtn.addEventListener("click", () => {
            const activeTheme = window.KHGTTheme.getActiveTheme(themeState);
            if (!activeTheme || activeTheme.builtin) return;
            if (!confirm(`Hapus template warna "${activeTheme.name}"? Kalender akan kembali ke warna Biru.`)) {
                return;
            }
            const res = window.KHGTTheme.deleteCustomTheme(themeState, activeTheme.id);
            if (!res.ok) return;

            themeState = res.state;
            window.KHGTTheme.saveThemeState(themeState);
            const fallbackTheme = window.KHGTTheme.getActiveTheme(themeState);
            applyThemeToCanvas(fallbackTheme);
            renderThemeControls();
            showToast(`Template "${activeTheme.name}" dihapus.`);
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
            textEl.textContent = `Mode Offline — ${pendingCount} catatan tersimpan di perangkat & akan otomatis disinkronkan saat online.`;
        } else {
            textEl.textContent = "Mode Offline — Kalender tersimpan & ekspor gambar tetap bisa dipakai. AI & sinkronisasi butuh internet.";
        }
    }
    banner.classList.remove("hidden");
}

async function syncPendingDrafts(options) {
    if (isSyncingDrafts || !navigator.onLine) return;
    const silent = Boolean(options && options.silent);
    const pending = getPendingLocalDrafts();
    if (pending.length === 0) return;

    isSyncingDrafts = true;
    let syncedCount = 0;

    try {
        for (const item of pending) {
            if (!navigator.onLine) break;
            const payload = {
                date_iso: item.dateIso,
                kategori: item.record.kategori || DEFAULT_SIRAH_KATEGORI,
                judul: item.record.judul || "",
                konten_html: sanitizeHtml(item.record.konten_html || ""),
                sumber: item.record.sumber || "",
                url_sumber: sanitizeUrl(item.record.url_sumber || ""),
                font_sizes: sanitizeFontSizes(item.record.font_sizes || {})
            };

            try {
                const res = await fetch("/api/sirah-simpan", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
                if (!res.ok) continue;

                writeLocalSirah(item.dateIso, {
                    ...payload,
                    synced: true,
                    updated_at: Date.now()
                });
                syncedCount += 1;

                if (item.dateIso === activeDateIso) {
                    setSaveButtonState("idle");
                }
            } catch (_) {
                // Hentikan bila jaringan kembali putus di tengah sinkronisasi
                break;
            }
        }

        if (syncedCount > 0 && (!silent || syncedCount > 0)) {
            const label = syncedCount === 1
                ? "☁️ 1 catatan offline berhasil disinkronkan!"
                : `☁️ ${syncedCount} catatan offline berhasil disinkronkan!`;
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
    writeLocalSirah(targetDate, {
        ...payload,
        synced: false,
        updated_at: Date.now()
    });

    if (!navigator.onLine) return;

    try {
        fetch("/api/sirah-simpan", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            keepalive: true
        })
            .then((res) => {
                if (res && res.ok) {
                    writeLocalSirah(targetDate, {
                        ...payload,
                        synced: true,
                        updated_at: Date.now()
                    });
                }
            })
            .catch(() => {
                // Draft tetap aman di localStorage untuk disinkronkan nanti
            });
    } catch (_) {
        // Draft tetap aman di localStorage
    }
}

async function prefetchOfflineDateWindow() {
    if (!navigator.onLine || typeof caches === "undefined") return;

    const todayIso = formatDateISO(new Date());
    try {
        if (localStorage.getItem(PREFETCH_STAMP_KEY) === todayIso) {
            return;
        }
    } catch (_) {
        // Lanjutkan prefetch meski localStorage tidak tersedia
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
    if (!worker) return;
    waitingServiceWorker = worker;
    const banner = document.getElementById("swUpdateBanner");
    if (banner) {
        banner.classList.remove("hidden");
    }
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
        showToast("📅 Hari telah berganti — menampilkan kalender hari ini.");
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

function initPwa() {
    const updateReloadBtn = document.getElementById("swUpdateReloadBtn");
    const updateDismissBtn = document.getElementById("swUpdateDismissBtn");
    const updateBanner = document.getElementById("swUpdateBanner");

    if (updateReloadBtn) {
        updateReloadBtn.addEventListener("click", () => {
            flushPendingAutoSaveOnLeave();
            if (waitingServiceWorker) {
                waitingServiceWorker.postMessage({ type: "SKIP_WAITING" });
            } else {
                window.location.reload();
            }
        });
    }

    if (updateDismissBtn && updateBanner) {
        updateDismissBtn.addEventListener("click", () => {
            updateBanner.classList.add("hidden");
        });
    }

    if ("serviceWorker" in navigator) {
        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (isRefreshingForSwUpdate) return;
            isRefreshingForSwUpdate = true;
            window.location.reload();
        });

        window.addEventListener("load", () => {
            navigator.serviceWorker
                .register("/sw.js", { updateViaCache: "none" })
                .then((reg) => {
                    swRegistration = reg;
                    if (reg.waiting && navigator.serviceWorker.controller) {
                        showSwUpdateBanner(reg.waiting);
                    }
                    reg.addEventListener("updatefound", () => {
                        const newWorker = reg.installing;
                        if (!newWorker) return;
                        newWorker.addEventListener("statechange", () => {
                            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                                showSwUpdateBanner(newWorker);
                            }
                        });
                    });
                })
                .catch((err) => {
                    console.warn("Registrasi Service Worker gagal:", err);
                });
        });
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
        showToast("🌐 Koneksi kembali aktif.");
        syncPendingDrafts();
        scheduleOfflinePrefetch();
    });

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            flushPendingAutoSaveOnLeave();
        } else if (document.visibilityState === "visible") {
            handleDayRolloverOnResume();
            if (swRegistration && navigator.onLine) {
                swRegistration.update().catch(() => {});
            }
            if (navigator.onLine) {
                syncPendingDrafts({ silent: true });
            }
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

    syncPendingDrafts({ silent: true });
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

    editableIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;

        el.addEventListener("focus", () => {
            currentEditable = el;
            editingBar.classList.remove("hidden");
            syncEditingBarViewport();
            updateFormatButtonStates();
        });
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

    document.addEventListener("pointerdown", (e) => {
        const clickedInEditable = editableIds.some((id) => {
            const el = document.getElementById(id);
            return el && el.contains(e.target);
        });
        const clickedInBar = editingBar.contains(e.target);

        if (!clickedInEditable && !clickedInBar) {
            editingBar.classList.add("hidden");
            editingBar.style.bottom = "0px";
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
        const currentSize = parseFloat(style);
        const newSize = action === "up"
            ? Math.min(currentSize + 2, 48)
            : Math.max(currentSize - 2, 8);
        const rounded = Math.round(newSize);
        currentEditable.style.fontSize = `${rounded}px`;

        const fieldKey = ELEMENT_FIELD_MAP[currentEditable.id];
        if (fieldKey) {
            currentFontSizes[fieldKey] = rounded;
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
