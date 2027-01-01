import json
import os
import urllib.error
import urllib.request

from fastapi import HTTPException

try:
    from api.security import sanitize_sirah_html, sanitize_url
except ImportError:
    from security import sanitize_sirah_html, sanitize_url

DEFAULT_GEMINI_MODELS = [
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
]

FALLBACK_HTTP_CODES = {404, 429, 500, 502, 503, 504}


def get_model_list() -> list[str]:
    """Return ordered, deduplicated Gemini models from GEMINI_MODELS env var or defaults."""
    raw = os.environ.get("GEMINI_MODELS", "")
    models: list[str] = []
    for item in raw.split(","):
        cleaned = item.strip()
        if cleaned and cleaned not in models:
            models.append(cleaned)
    return models if models else list(DEFAULT_GEMINI_MODELS)


def call_gemini(model: str, api_key: str, payload: dict) -> dict:
    """Invoke Gemini generateContent REST API with a 12s timeout."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=12) as response:
        return json.loads(response.read().decode("utf-8"))


def _strip_code_fence(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```json"):
        cleaned = cleaned[7:]
    elif cleaned.startswith("```"):
        cleaned = cleaned[3:]
    if cleaned.endswith("```"):
        cleaned = cleaned[:-3]
    return cleaned.strip()


def generate_sirah(bulan: str, tanggal: int, api_key: str) -> dict:
    """Generate a structured, sanitized Sirah Nabawiyah summary with multi-model fallback."""
    prompt = f"""Carikan satu peristiwa penting dari Sirah Nabawiyah yang terjadi di bulan {bulan} (untuk dikaitkan dengan tanggal {tanggal}). 
Berikan output HANYA dalam format JSON dengan struktur yang tepat seperti ini tanpa tambahan teks apapun di luar JSON:
{{
  "Judul": "Judul Peristiwa",
  "kontent": "Penjelasan inti maksimal 75 kata.",
  "sumber": "Nama Kitab Rujukan",
  "url_sumber": "URL validasi ke Google Books, Wikipedia, atau sumber terpercaya lainnya"
}}"""

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.4,
            "responseMimeType": "application/json",
        },
    }

    last_error_msg = None

    for model in get_model_list():
        try:
            result = call_gemini(model, api_key, payload)
            text_response = result["candidates"][0]["content"]["parts"][0]["text"]
            parsed_json = json.loads(_strip_code_fence(text_response))

            required_fields = ["Judul", "kontent", "sumber", "url_sumber"]
            for field in required_fields:
                if field not in parsed_json:
                    raise ValueError(f"Format JSON AI tidak lengkap, field '{field}' hilang")

            return {
                "Judul": str(parsed_json["Judul"]).strip(),
                "kontent": sanitize_sirah_html(str(parsed_json["kontent"])),
                "sumber": str(parsed_json["sumber"]).strip(),
                "url_sumber": sanitize_url(str(parsed_json["url_sumber"])),
                "_cached": False,
                "_model_used": model,
            }

        except urllib.error.HTTPError as e:
            error_body = e.read().decode("utf-8", errors="replace")
            print(f"[{model}] Google API Error ({e.code}):", error_body)

            try:
                error_json = json.loads(error_body)
                status = error_json.get("error", {}).get("status", "")
            except Exception:
                status = ""

            if e.code in FALLBACK_HTTP_CODES or status == "RESOURCE_EXHAUSTED":
                last_error_msg = error_body
                continue
            raise HTTPException(
                status_code=502,
                detail="Layanan AI sedang mengalami gangguan sementara. Silakan coba lagi sebentar.",
            )

        except json.JSONDecodeError:
            last_error_msg = f"[{model}] AI mengembalikan format teks biasa (bukan JSON)"
            print(last_error_msg)
            continue

        except Exception as e:
            last_error_msg = f"[{model}] {str(e)}"
            print(last_error_msg)
            continue

    print(f"[gemini] Semua model gagal. Error terakhir: {last_error_msg}")
    raise HTTPException(
        status_code=429,
        detail="Layanan AI sedang sibuk atau mencapai batas sementara. Silakan coba lagi beberapa menit lagi.",
    )
