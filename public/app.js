// ============================================================
// KHGT — Kalender Hijriah Global Tunggal
// app.js — Seluruh logika JavaScript aplikasi
// ============================================================

let currentDate = new Date();
const namaBulanMasehi = ["Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

// ============================================================
// UTILITAS UMUM
// ============================================================

function formatDateISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

// ============================================================
// SISTEM TOAST NOTIFICATION
// ============================================================

function showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `px-4 py-3 rounded-xl shadow-lg text-white text-sm font-semibold flex items-center gap-2 transform translate-y-2 opacity-0 transition-all duration-300 pointer-events-auto`;

    if (type === 'success') {
        toast.classList.add('bg-green-600');
    } else if (type === 'error') {
        toast.classList.add('bg-red-600');
    } else {
        toast.classList.add('bg-gray-800');
    }

    toast.innerHTML = message;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.remove('translate-y-2', 'opacity-0');
    }, 10);

    setTimeout(() => {
        toast.classList.add('translate-y-2', 'opacity-0');
        setTimeout(() => { toast.remove(); }, 300);
    }, 2500);
}

// ============================================================
// ANIMASI FADE TRANSITION
// ============================================================

// Fade out → update konten → fade in
function fadeTransition(elementId, updateCallback) {
    const el = document.getElementById(elementId);
    if (!el) {
        updateCallback();
        return;
    }
    el.classList.remove('opacity-100');
    el.classList.add('opacity-0');

    setTimeout(() => {
        updateCallback();
        el.classList.remove('opacity-0');
        el.classList.add('opacity-100');
    }, 150);
}

// ============================================================
// MUAT DATA TANGGAL (SQLite + Neon DB secara paralel)
// ============================================================

// ============================================================
// CACHE SIRAH (localStorage) — fallback saat Neon DB flaky
// ============================================================

function sirahCacheKey(dateIso) { return `khgt_sirah_${dateIso}`; }

function sirahCacheGet(dateIso) {
    try {
        const raw = localStorage.getItem(sirahCacheKey(dateIso));
        return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
}

function sirahCacheSet(dateIso, data) {
    try {
        localStorage.setItem(sirahCacheKey(dateIso), JSON.stringify(data));
    } catch (e) { /* storage penuh, abaikan */ }
}

function applySirahToDOM(sirahData) {
    document.getElementById('uiSirahKategori').innerText = sirahData.kategori || 'Sirah Nabawiyah';
    document.getElementById('uiSirahJudul').innerText = sirahData.judul;
    document.getElementById('uiSirahKonten').innerHTML = sirahData.konten_html;
    document.getElementById('uiSirahSumber').innerText = sirahData.sumber;
}

// ============================================================
// MUAT DATA TANGGAL
// ============================================================

async function loadDateData(dateObj) {
    const dateIso = formatDateISO(dateObj);

    try {
        // === TAHAP 1: Tanggal (SQLite — cepat) ===
        const response = await fetch(`/api/date/${dateIso}`);
        console.log('[DEBUG] /api/date status:', response.status);
        if (!response.ok) throw new Error("Data tidak tersedia");
        const data = await response.json();
        console.log('[DEBUG] data diterima:', data.weekday_name_id, data.hijri_day, data.hijri_month);

        // Langsung update tanggal — tidak perlu tunggu sirah-simpan
        document.getElementById('uiHari').innerText = data.weekday_name_id;
        document.getElementById('uiTglHijri').innerText = data.hijri_day;
        document.getElementById('uiBulanHijri').innerText = data.hijri_month;
        document.getElementById('uiTahunHijri').innerText = data.hijri_year + " H";
        document.getElementById('uiTglMasehi').innerText = data.gregorian_day;
        document.getElementById('uiBulanMasehi').innerText = namaBulanMasehi[data.gregorian_month - 1];
        document.getElementById('uiTahunMasehi').innerText = data.gregorian_year + " M";

        // Update Event Badge
        const eventWrapper = document.getElementById('uiEventWrapper');
        const eventNameElem = document.getElementById('uiEventName');
        if (data.event_name && data.event_name.trim() !== "") {
            eventNameElem.innerText = data.event_name;
            eventWrapper.classList.remove('hidden');
        } else {
            eventWrapper.classList.add('hidden');
            eventNameElem.innerText = "";
        }
        console.log('[DEBUG] DOM update SELESAI ✅');

        // === TAHAP 2: Sirah (Neon DB — mungkin lambat) ===
        // Step A: Load dari localStorage cache dulu (instan)
        const cached = sirahCacheGet(dateIso);
        if (cached) {
            applySirahToDOM(cached);
        }

        // Step B: Sync dari network di background
        (async () => {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 8000);
                const saveRes = await fetch(`/api/sirah-simpan?date=${dateIso}`, {
                    signal: controller.signal
                });
                clearTimeout(timeoutId);
                const saveJson = await saveRes.json();

                if (saveJson.exists) {
                    // Update DOM dan perbarui cache
                    applySirahToDOM(saveJson);
                    sirahCacheSet(dateIso, saveJson);
                }
            } catch (e) {
                // Network gagal — cache sudah digunakan di Step A
            }
        })();

    } catch (error) {
        console.error('[DEBUG] loadDateData ERROR:', error.message);
        document.getElementById('uiHari').innerText = "-";
        document.getElementById('uiTglHijri').innerText = "-";
        document.getElementById('uiBulanHijri').innerText = "-";
        document.getElementById('uiTahunHijri').innerText = "-";
        document.getElementById('uiTglMasehi').innerText = "-";
        document.getElementById('uiBulanMasehi').innerText = "-";
        document.getElementById('uiTahunMasehi').innerText = "-";
        document.getElementById('uiEventWrapper').classList.add('hidden');
    }
}

// ============================================================
// INISIALISASI — Semua kode yang butuh DOM dibungkus di sini
// ============================================================

document.addEventListener('DOMContentLoaded', () => {

    // ============================================================
    // NAVIGASI TANGGAL
    // ============================================================

    document.getElementById('prevBtn').addEventListener('click', () => {
        currentDate.setDate(currentDate.getDate() - 1);
        document.getElementById('datePicker').value = formatDateISO(currentDate);
        loadDateData(currentDate);
    });

    document.getElementById('nextBtn').addEventListener('click', () => {
        currentDate.setDate(currentDate.getDate() + 1);
        document.getElementById('datePicker').value = formatDateISO(currentDate);
        loadDateData(currentDate);
    });

    document.getElementById('datePicker').addEventListener('change', (e) => {
        if (e.target.value) {
            currentDate = new Date(e.target.value);
            // Picker value sudah terupdate oleh browser, langsung load data
            loadDateData(currentDate);
        }
    });

    // ============================================================
    // FITUR AI GENERATE SIRAH
    // ============================================================

    let currentSumberUrl = null;

    document.getElementById('aiBtn').addEventListener('click', async () => {
        const btn = document.getElementById('aiBtn');
        const cekSumberBtn = document.getElementById('cekSumberBtn');

        if (btn.disabled) return;

        const skeleton = document.getElementById('sirahSkeleton');
        const content = document.getElementById('sirahCardContent');

        content.classList.add('hidden');
        skeleton.classList.remove('hidden');
        btn.disabled = true;
        btn.classList.add('opacity-50', 'cursor-not-allowed');
        cekSumberBtn.classList.add('hidden');
        currentSumberUrl = null;

        const bulan = document.getElementById('uiBulanHijri').innerText;
        const tanggal = document.getElementById('uiTglHijri').innerText;

        try {
            const response = await fetch(`/api/sirah?bulan=${bulan}&tanggal=${tanggal}`);
            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.detail || "Terjadi kesalahan server");
            }

            const data = await response.json();

            document.getElementById('uiSirahKategori').innerText = "Sirah Nabawiyah";
            document.getElementById('uiSirahJudul').innerText = data.Judul;
            document.getElementById('uiSirahKonten').innerHTML = `<p>${data.kontent}</p>`;
            document.getElementById('uiSirahSumber').innerText = `(${data.sumber})`;

            if (data.url_sumber && data.url_sumber.trim() !== "" && data.url_sumber.startsWith("http")) {
                currentSumberUrl = data.url_sumber;
                cekSumberBtn.classList.remove('hidden');
            } else {
                cekSumberBtn.classList.add('hidden');
            }

            if (data._cached) {
                showToast("⚡ Sirah dimuat instan dari cache database!");
            } else {
                showToast("✨ AI sukses meracik peristiwa Sirah Nabawiyah!");
            }

            autoSaveTeks();

        } catch (error) {
            console.error("AI Error:", error);
            showToast("❌ Gagal memuat Sirah AI: " + error.message, "error");
        } finally {
            skeleton.classList.add('hidden');
            content.classList.remove('hidden');
            btn.disabled = false;
            btn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
    });

    document.getElementById('cekSumberBtn').addEventListener('click', () => {
        if (currentSumberUrl) {
            window.open(currentSumberUrl, '_blank', 'noopener,noreferrer');
        }
    });

    // ============================================================
    // FILTER STYLESHEET CORS (untuk html-to-image)
    // ============================================================

    const safeStylesFilter = (styleSheet) => {
        try {
            const rules = styleSheet.cssRules;
            return true;
        } catch (err) {
            return false;
        }
    };

    // ============================================================
    // FITUR COPY IMAGE
    // ============================================================

    document.getElementById('copyBtn').addEventListener('click', async () => {
        const btn = document.getElementById('copyBtn');
        btn.disabled = true;
        const targetElement = document.getElementById('captureArea');

        try {
            const dataUrl = await htmlToImage.toPng(targetElement, {
                pixelRatio: 2,
                backgroundColor: "#ffffff",
                styleSheetsFilter: safeStylesFilter,
                style: { transform: 'scale(1)', transformOrigin: 'top left' }
            });

            const res = await fetch(dataUrl);
            const blob = await res.blob();

            try {
                const item = new ClipboardItem({ 'image/png': blob });
                await navigator.clipboard.write([item]);
                showToast("📋 Gambar berhasil disalin ke clipboard!");
            } catch (err) {
                const a = document.createElement('a');
                a.href = dataUrl;
                a.download = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
                a.click();
                showToast("📥 Browser tidak mendukung clip, gambar diunduh!");
            }
        } catch (error) {
            console.error("Gagal memproses gambar:", error);
            showToast("❌ Gagal menyalin gambar!", "error");
        } finally {
            btn.disabled = false;
        }
    });

    // ============================================================
    // FITUR SAVE IMAGE
    // ============================================================

    document.getElementById('saveImgBtn').addEventListener('click', async () => {
        const btn = document.getElementById('saveImgBtn');
        btn.disabled = true;

        try {
            const dataUrl = await htmlToImage.toPng(document.getElementById('captureArea'), {
                pixelRatio: 2,
                backgroundColor: "#ffffff",
                styleSheetsFilter: safeStylesFilter,
            });
            const a = document.createElement('a');
            a.href = dataUrl;
            a.download = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
            a.click();
            showToast("📥 Gambar kalender berhasil diunduh!");
        } catch (err) {
            console.error("Gagal save gambar:", err);
            showToast("❌ Gagal menyimpan gambar!", "error");
        } finally {
            btn.disabled = false;
        }
    });

    // ============================================================
    // FITUR SHARE WHATSAPP
    // ============================================================

    document.getElementById('shareWaBtn').addEventListener('click', async () => {
        const btn = document.getElementById('shareWaBtn');
        btn.disabled = true;

        try {
            const dataUrl = await htmlToImage.toPng(document.getElementById('captureArea'), {
                pixelRatio: 2,
                backgroundColor: "#ffffff",
                styleSheetsFilter: safeStylesFilter,
            });

            const res = await fetch(dataUrl);
            const blob = await res.blob();
            const fileName = `Kalender-KHGT-${formatDateISO(currentDate)}.png`;
            const file = new File([blob], fileName, { type: 'image/png' });

            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title: `Kalender KHGT - ${formatDateISO(currentDate)}`,
                });
                showToast("📲 Share menu berhasil dibuka!");
            } else {
                const a = document.createElement('a');
                a.href = dataUrl;
                a.download = fileName;
                a.click();
                showToast("📥 Desktop fallback: Gambar berhasil diunduh!");
            }
        } catch (err) {
            if (err.name === 'AbortError') { btn.disabled = false; return; }
            console.error("Gagal share:", err);
            showToast("❌ Gagal membagikan gambar!", "error");
        } finally {
            btn.disabled = false;
        }
    });

    // ============================================================
    // FITUR SIMPAN TEKS KE NEON DB (Auto-Save & Manual)
    // ============================================================

    let autoSaveTimeout = null;

    function triggerAutoSave() {
        const btn = document.getElementById('simpanTeksBtn');
        btn.innerHTML = `<svg class="w-5 h-5 flex-shrink-0 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 3v3h-3"></path></svg> Menunggu...`;
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = setTimeout(() => { autoSaveTeks(); }, 1500);
    }

    async function autoSaveTeks() {
        const btn = document.getElementById('simpanTeksBtn');
        const payload = {
            date_iso: formatDateISO(currentDate),
            kategori: document.getElementById('uiSirahKategori').innerText.trim(),
            judul: document.getElementById('uiSirahJudul').innerText.trim(),
            konten_html: document.getElementById('uiSirahKonten').innerHTML,
            sumber: document.getElementById('uiSirahSumber').innerText.trim(),
        };

        try {
            const response = await fetch('/api/sirah-simpan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!response.ok) throw new Error("Server error");

            // Simpan ke localStorage agar tersedia offline/saat Neon DB cold start
            sirahCacheSet(payload.date_iso, {
                exists: true,
                kategori: payload.kategori,
                judul: payload.judul,
                konten_html: payload.konten_html,
                sumber: payload.sumber,
            });

            showToast("☁️ Perubahan teks otomatis tersimpan!");
            btn.innerHTML = `<svg class="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4"></path></svg> Simpan Teks`;
        } catch (err) {
            console.error("Gagal simpan:", err);
            showToast("❌ Gagal menyimpan teks otomatis!", "error");
            btn.innerHTML = `<svg class="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4"></path></svg> Simpan Teks`;
        }
    }

    document.getElementById('simpanTeksBtn').addEventListener('click', () => {
        clearTimeout(autoSaveTimeout);
        autoSaveTeks();
    });

    ['uiSirahKategori', 'uiSirahJudul', 'uiSirahKonten', 'uiSirahSumber'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('input', triggerAutoSave);
    });

    // ============================================================
    // FITUR HAPUS EDITAN (RESET)
    // ============================================================

    document.getElementById('resetTeksBtn').addEventListener('click', async () => {
        if (!confirm("Apakah Anda yakin ingin menghapus semua kustomisasi pada tanggal ini?")) return;

        const dateIso = formatDateISO(currentDate);
        try {
            const response = await fetch(`/api/sirah-simpan?date=${dateIso}`, { method: 'DELETE' });
            if (!response.ok) throw new Error("Gagal menghapus di server");

            showToast("🗑️ Editan berhasil dihapus. Konten kembali ke awal.");
            fadeTransition('sirahCardContent', () => {
                document.getElementById('uiSirahKategori').innerText = 'Sirah Nabawiyah';
                document.getElementById('uiSirahJudul').innerText = 'Judul Peristiwa';
                document.getElementById('uiSirahKonten').innerHTML = '<p>Klik tombol AI di atas untuk menghasilkan ringkasan Sirah Nabawiyah secara otomatis sesuai tanggal hijriah.</p>';
                document.getElementById('uiSirahSumber').innerText = '(Kitab Rujukan)';
                document.getElementById('cekSumberBtn').classList.add('hidden');
            });
        } catch (err) {
            console.error("Gagal mereset teks:", err);
            showToast("❌ Gagal menghapus editan!", "error");
        }
    });

    // ============================================================
    // PINTASAN KEYBOARD (Arrow Navigation)
    // ============================================================

    document.addEventListener('keydown', (e) => {
        const activeEl = document.activeElement;
        if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) return;
        if (e.key === 'ArrowLeft') document.getElementById('prevBtn').click();
        else if (e.key === 'ArrowRight') document.getElementById('nextBtn').click();
    });

    // ============================================================
    // FIXED EDITING BAR (Ramah Orang Tua)
    // ============================================================

    const editingBar = document.getElementById('editingBar');
    let currentEditable = null;
    const editableIds = ['uiSirahKategori', 'uiSirahJudul', 'uiSirahKonten', 'uiSirahSumber'];

    editableIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('focus', () => {
            currentEditable = el;
            editingBar.classList.remove('hidden');
        });
    });

    document.addEventListener('mousedown', (e) => {
        const clickedInEditable = editableIds.some(id => {
            const el = document.getElementById(id);
            return el && el.contains(e.target);
        });
        const clickedInBar = editingBar.contains(e.target);
        if (!clickedInEditable && !clickedInBar) {
            editingBar.classList.add('hidden');
            currentEditable = null;
        }
    });

    document.getElementById('editingBarClose').addEventListener('click', () => {
        if (currentEditable) currentEditable.blur();
        editingBar.classList.add('hidden');
        currentEditable = null;
    });

    document.querySelectorAll('.edit-fmt-btn').forEach(btn => {
        btn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            document.execCommand(btn.getAttribute('data-command'), false, null);
        });
    });

    function ubahUkuranInline(action) {
        if (!currentEditable) return;
        const style = window.getComputedStyle(currentEditable, null).getPropertyValue('font-size');
        const currentSize = parseFloat(style);
        const newSize = action === 'up' ? Math.min(currentSize + 2, 48) : Math.max(currentSize - 2, 8);
        currentEditable.style.fontSize = newSize + 'px';
        triggerAutoSave();
    }

    document.getElementById('sizeUpBtn').addEventListener('mousedown', (e) => {
        e.preventDefault();
        ubahUkuranInline('up');
    });
    document.getElementById('sizeDownBtn').addEventListener('mousedown', (e) => {
        e.preventDefault();
        ubahUkuranInline('down');
    });

    // ============================================================
    // LOAD DATA PERTAMA KALI
    // ============================================================

    // Set picker ke tanggal hari ini, kemudian muat data
    document.getElementById('datePicker').value = formatDateISO(currentDate);
    loadDateData(currentDate);

}); // akhir DOMContentLoaded
