import datetime
import os

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:
    from api.db import (
        DatabaseUnavailableError,
        delete_sirah_edit,
        fetch_ai_cache,
        fetch_sirah_edit,
        get_date_by_iso,
        get_dates_in_range,
        save_ai_cache,
        upsert_sirah_edit,
    )
    from api.gemini import generate_sirah
    from api.security import (
        SlidingWindowRateLimiter,
        sanitize_font_sizes,
        sanitize_sirah_html,
        sanitize_url,
        validate_hijri_params,
        validate_iso_date,
    )
except ImportError:
    from db import (
        DatabaseUnavailableError,
        delete_sirah_edit,
        fetch_ai_cache,
        fetch_sirah_edit,
        get_date_by_iso,
        get_dates_in_range,
        save_ai_cache,
        upsert_sirah_edit,
    )
    from gemini import generate_sirah
    from security import (
        SlidingWindowRateLimiter,
        sanitize_font_sizes,
        sanitize_sirah_html,
        sanitize_url,
        validate_hijri_params,
        validate_iso_date,
    )

PUBLIC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public"))


def _parse_allowed_origins() -> tuple[list[str], bool]:
    raw = os.environ.get("ALLOWED_ORIGINS", "").strip()
    if not raw or raw == "*":
        return ["*"], False
    origins = [origin.strip() for origin in raw.split(",") if origin.strip()]
    if not origins or "*" in origins:
        return ["*"], False
    return origins, True


_allowed_origins, _allow_credentials = _parse_allowed_origins()

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)

ai_rate_limiter = SlidingWindowRateLimiter()


class SirahEdit(BaseModel):
    date_iso: str
    kategori: str = Field(default="Sirah Nabawiyah", max_length=80)
    judul: str = Field(..., max_length=200)
    konten_html: str = Field(..., max_length=10000)
    sumber: str = Field(..., max_length=200)
    url_sumber: str = Field(default="", max_length=500)
    font_sizes: dict[str, int | float] = Field(default_factory=dict)


@app.get("/api/health")
def health_check():
    return {"status": "ok"}


@app.get("/api/date/{date_iso}")
def get_by_gregorian(date_iso: str, response: Response):
    date_clean = validate_iso_date(date_iso)
    row = get_date_by_iso(date_clean)
    if not row:
        raise HTTPException(status_code=404, detail="Data tanggal tidak ditemukan.")
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return row


@app.get("/api/dates/range")
def get_dates_range(start: str, response: Response, days: int = 60):
    """Fetch up to 90 consecutive calendar days in one request for offline PWA precaching."""
    start_clean = validate_iso_date(start)
    if days < 1 or days > 90:
        raise HTTPException(status_code=400, detail="Jumlah hari harus antara 1 sampai 90.")
    start_dt = datetime.date.fromisoformat(start_clean)
    end_iso = (start_dt + datetime.timedelta(days=days - 1)).isoformat()
    rows = get_dates_in_range(start_clean, end_iso)
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return {"start": start_clean, "end": end_iso, "dates": rows}


@app.post("/api/sirah-simpan")
def simpan_sirah(data: SirahEdit):
    """Simpan atau update konten sirah untuk satu tanggal ke Neon PostgreSQL."""
    date_clean = validate_iso_date(data.date_iso)
    clean_kategori = data.kategori.strip() or "Sirah Nabawiyah"
    clean_judul = data.judul.strip()
    clean_konten = sanitize_sirah_html(data.konten_html)
    clean_sumber = data.sumber.strip()
    clean_url = sanitize_url(data.url_sumber)
    clean_font_sizes = sanitize_font_sizes(data.font_sizes)

    try:
        upsert_sirah_edit(
            date_iso=date_clean,
            kategori=clean_kategori,
            judul=clean_judul,
            konten_html=clean_konten,
            sumber=clean_sumber,
            url_sumber=clean_url,
            font_sizes=clean_font_sizes,
        )
        return {"success": True, "date_iso": date_clean}
    except DatabaseUnavailableError as exc:
        print(f"[sirah-simpan POST] DB error: {exc}")
        raise HTTPException(
            status_code=503,
            detail="Penyimpanan data sedang tidak bisa dijangkau. Silakan coba lagi sebentar.",
        ) from exc


@app.get("/api/sirah-simpan")
def load_sirah_tersimpan(date: str):
    """Muat konten sirah tersimpan dari Neon PostgreSQL."""
    date_clean = validate_iso_date(date)
    try:
        row = fetch_sirah_edit(date_clean)
    except DatabaseUnavailableError as exc:
        print(f"[sirah-simpan GET] DB error: {exc}")
        raise HTTPException(
            status_code=503,
            detail="Penyimpanan data sedang tidak bisa dijangkau. Silakan coba lagi sebentar.",
        ) from exc

    if not row:
        return {"exists": False}
    return {"exists": True, **row}


@app.delete("/api/sirah-simpan")
def hapus_sirah_tersimpan(date: str):
    """Hapus editan sirah tersimpan untuk satu tanggal dari Neon PostgreSQL."""
    date_clean = validate_iso_date(date)
    try:
        delete_sirah_edit(date_clean)
        return {"success": True}
    except DatabaseUnavailableError as exc:
        print(f"[sirah-simpan DELETE] DB error: {exc}")
        raise HTTPException(
            status_code=503,
            detail="Penyimpanan data sedang tidak bisa dijangkau. Silakan coba lagi sebentar.",
        ) from exc


def _get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


@app.get("/api/sirah")
def get_sirah_ai(bulan: str, tanggal: str, request: Request):
    canonical_bulan, day_int, hijri_key = validate_hijri_params(bulan, tanggal)

    # 1. Coba ambil dari cache database Neon dulu (Instan & Hemat API)
    try:
        cached = fetch_ai_cache(hijri_key)
        if cached:
            return cached
    except Exception as exc:
        print("Gagal membaca cache AI Neon:", exc)

    # 2. Terapkan rate-limiter hanya pada cache miss sebelum memanggil Gemini
    allowed, retry_after = ai_rate_limiter.check(_get_client_ip(request))
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Permintaan AI terlalu cepat. Silakan tunggu sebentar lalu coba lagi.",
            headers={"Retry-After": str(retry_after)},
        )

    # 3. Panggil API Gemini jika belum ada di cache
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(status_code=500, detail="Kunci layanan AI belum diatur di pengaturan server.")

    result = generate_sirah(canonical_bulan, day_int, api_key)

    # 4. Simpan hasil generate AI ke cache database Neon (non-fatal jika DB gagal)
    try:
        save_ai_cache(
            hijri_key=hijri_key,
            judul=result["Judul"],
            konten_html=result["kontent"],
            sumber=result["sumber"],
            url_sumber=result["url_sumber"],
        )
    except Exception as cache_err:
        print("Gagal menyimpan cache AI Neon:", cache_err)

    return result


# ============================================================
# LOCAL DEV STATIC SERVING (fallback non-/api untuk public/)
# ============================================================
@app.get("/", include_in_schema=False)
def serve_local_index():
    index_path = os.path.join(PUBLIC_DIR, "index.html")
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    raise HTTPException(status_code=404, detail="Not Found")


@app.get("/{file_path:path}", include_in_schema=False)
def serve_local_static(file_path: str):
    if file_path.startswith("api/") or file_path == "api":
        raise HTTPException(status_code=404, detail="Not Found")

    target_path = os.path.abspath(os.path.join(PUBLIC_DIR, file_path))
    if not (target_path == PUBLIC_DIR or target_path.startswith(PUBLIC_DIR + os.sep)):
        raise HTTPException(status_code=404, detail="Not Found")

    if os.path.isfile(target_path):
        if file_path == "sw.js":
            return FileResponse(
                target_path,
                media_type="application/javascript; charset=utf-8",
                headers={
                    "Cache-Control": "no-cache, no-store, must-revalidate",
                    "Service-Worker-Allowed": "/",
                },
            )
        if file_path == "manifest.json":
            return FileResponse(
                target_path,
                media_type="application/manifest+json; charset=utf-8",
                headers={"Cache-Control": "public, max-age=0, must-revalidate"},
            )
        return FileResponse(target_path)
    raise HTTPException(status_code=404, detail="Not Found")
