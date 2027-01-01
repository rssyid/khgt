import io
import json
import os
import sqlite3
import unittest
from unittest.mock import patch
import urllib.error

from fastapi.testclient import TestClient

from api import index as api_index
from api.db import DB_PATH, DatabaseUnavailableError
from api.security import SlidingWindowRateLimiter, sanitize_sirah_html, sanitize_url


class TestKalenderDatabase(unittest.TestCase):
    def test_kalender_db_integrity(self):
        conn = sqlite3.connect(DB_PATH)
        try:
            dup_count = conn.execute(
                """
                SELECT count(*) FROM (
                    SELECT gregorian_date_iso FROM kalender_harian
                    GROUP BY gregorian_date_iso HAVING count(*) > 1
                )
                """
            ).fetchone()[0]
            self.assertEqual(dup_count, 0)

            y1970_count = conn.execute(
                "SELECT count(*) FROM kalender_harian WHERE gregorian_year = 1970"
            ).fetchone()[0]
            self.assertEqual(y1970_count, 0)

            row_2070 = conn.execute(
                "SELECT hijri_date_raw FROM kalender_harian WHERE gregorian_date_iso = '2070-01-13'"
            ).fetchone()
            self.assertEqual(row_2070, ("1 Zulhijah 1492",))

            indexes = [
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='index'"
                ).fetchall()
            ]
            self.assertIn("idx_kalender_gregorian_date", indexes)
        finally:
            conn.close()


class TestSecurityHelpers(unittest.TestCase):
    def test_sanitize_sirah_html_strips_xss_and_keeps_formatting(self):
        dirty = (
            '<p onclick="alert(1)">Kisah <b>penting</b> <i>di</i> <u>Madinah</u>'
            '<br><script>alert("xss")</script>'
            '<img src=x onerror=alert(1)>'
            '<iframe src="https://evil.example"></iframe></p>'
        )
        cleaned = sanitize_sirah_html(dirty)
        self.assertNotIn("<script", cleaned)
        self.assertNotIn("alert(", cleaned)
        self.assertNotIn("onclick", cleaned)
        self.assertNotIn("onerror", cleaned)
        self.assertNotIn("<img", cleaned)
        self.assertNotIn("<iframe", cleaned)
        self.assertIn("<p>", cleaned)
        self.assertIn("<b>penting</b>", cleaned)
        self.assertIn("<i>di</i>", cleaned)
        self.assertIn("<u>Madinah</u>", cleaned)
        self.assertIn("<br>", cleaned)

        div_html = 'Paragraf 1<div onclick="bad()">Paragraf 2<script>evil()</script></div><div>Paragraf 3</div>'
        div_cleaned = sanitize_sirah_html(div_html)
        self.assertEqual(div_cleaned, "Paragraf 1<p>Paragraf 2</p><p>Paragraf 3</p>")
        self.assertNotIn("onclick", div_cleaned)
        self.assertNotIn("evil", div_cleaned)

        nested_div = sanitize_sirah_html("<div>Baris 1<div>Baris 2</div></div>")
        self.assertEqual(nested_div, "<p>Baris 1<br>Baris 2</p>")

    def test_sanitize_url(self):
        self.assertEqual(
            sanitize_url("https://id.wikipedia.org/wiki/Hijrah"),
            "https://id.wikipedia.org/wiki/Hijrah",
        )
        self.assertEqual(sanitize_url("javascript:alert(1)"), "")
        self.assertEqual(sanitize_url("data:text/html,<script>"), "")
        self.assertEqual(sanitize_url("not-a-url"), "")


class TestApiEndpoints(unittest.TestCase):
    def setUp(self):
        api_index.ai_rate_limiter.reset()
        self.client = TestClient(api_index.app)

    def test_health_check(self):
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"status": "ok"})

    def test_get_date_valid_invalid_and_not_found(self):
        res = self.client.get("/api/date/2026-12-08")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("cache-control"), "public, max-age=31536000, immutable")
        self.assertEqual(res.json()["gregorian_date_iso"], "2026-12-08")

        res_bad_fmt = self.client.get("/api/date/not-a-date")
        self.assertEqual(res_bad_fmt.status_code, 400)

        res_bad_cal = self.client.get("/api/date/2026-02-31")
        self.assertEqual(res_bad_cal.status_code, 400)

        res_missing = self.client.get("/api/date/1990-01-01")
        self.assertEqual(res_missing.status_code, 404)

    def test_sirah_simpan_crud_and_503_on_db_failure(self):
        store = {}

        def fake_upsert(date_iso, kategori, judul, konten_html, sumber, url_sumber="", font_sizes=None):
            store[date_iso] = {
                "date_iso": date_iso,
                "kategori": kategori,
                "judul": judul,
                "konten_html": konten_html,
                "sumber": sumber,
                "url_sumber": url_sumber,
                "font_sizes": font_sizes or {},
            }

        def fake_fetch(date_iso):
            return store.get(date_iso)

        def fake_delete(date_iso):
            store.pop(date_iso, None)

        with (
            patch.object(api_index, "upsert_sirah_edit", side_effect=fake_upsert),
            patch.object(api_index, "fetch_sirah_edit", side_effect=fake_fetch),
            patch.object(api_index, "delete_sirah_edit", side_effect=fake_delete),
        ):
            post_res = self.client.post(
                "/api/sirah-simpan",
                json={
                    "date_iso": "2026-12-08",
                    "kategori": "Sirah Nabawiyah",
                    "judul": "Peristiwa Uji",
                    "konten_html": '<p>Isi <b>aman</b><script>alert(1)</script></p>',
                    "sumber": "(Ibnu Hisyam)",
                    "url_sumber": "https://id.wikipedia.org/wiki/Sirah_Nabawiyah",
                    "font_sizes": {"judul": 28, "konten": 18, "evil": 99},
                },
            )
            self.assertEqual(post_res.status_code, 200)
            self.assertEqual(post_res.json(), {"success": True, "date_iso": "2026-12-08"})

            get_res = self.client.get("/api/sirah-simpan?date=2026-12-08")
            self.assertEqual(get_res.status_code, 200)
            body = get_res.json()
            self.assertTrue(body["exists"])
            self.assertEqual(body["konten_html"], "<p>Isi <b>aman</b></p>")
            self.assertEqual(body["url_sumber"], "https://id.wikipedia.org/wiki/Sirah_Nabawiyah")
            self.assertEqual(body["font_sizes"], {"judul": 28, "konten": 18})

            del_res = self.client.delete("/api/sirah-simpan?date=2026-12-08")
            self.assertEqual(del_res.status_code, 200)

            get_after = self.client.get("/api/sirah-simpan?date=2026-12-08")
            self.assertEqual(get_after.json(), {"exists": False})

        with (
            patch.object(api_index, "upsert_sirah_edit", side_effect=DatabaseUnavailableError("down")),
            patch.object(api_index, "fetch_sirah_edit", side_effect=DatabaseUnavailableError("down")),
            patch.object(api_index, "delete_sirah_edit", side_effect=DatabaseUnavailableError("down")),
        ):
            self.assertEqual(
                self.client.post(
                    "/api/sirah-simpan",
                    json={
                        "date_iso": "2026-12-08",
                        "kategori": "Sirah Nabawiyah",
                        "judul": "Judul",
                        "konten_html": "<p>Isi</p>",
                        "sumber": "(Kitab)",
                    },
                ).status_code,
                503,
            )
            self.assertEqual(self.client.get("/api/sirah-simpan?date=2026-12-08").status_code, 503)
            self.assertEqual(self.client.delete("/api/sirah-simpan?date=2026-12-08").status_code, 503)

    def test_get_sirah_validation_cache_fallback_and_rate_limit(self):
        # 1. Invalid month / day
        self.assertEqual(self.client.get("/api/sirah?bulan=InvalidBulan&tanggal=10").status_code, 400)
        self.assertEqual(self.client.get("/api/sirah?bulan=Muharam&tanggal=35").status_code, 400)

        # 2. Cache hit does not call Gemini
        cached_payload = {
            "Judul": "Tahun Baru Hijriah",
            "kontent": "<p>Ringkasan</p>",
            "sumber": "Sirah Ibnu Hisyam",
            "url_sumber": "https://example.com/sirah",
            "_cached": True,
        }
        with (
            patch.object(api_index, "fetch_ai_cache", return_value=cached_payload),
            patch.object(api_index, "generate_sirah") as mock_gen,
        ):
            res = self.client.get("/api/sirah?bulan=Muharam&tanggal=1")
            self.assertEqual(res.status_code, 200)
            self.assertTrue(res.json()["_cached"])
            mock_gen.assert_not_called()

        # 3. Cache miss + DB cache failure still falls through to Gemini multi-model fallback (404 -> 429 -> 200)
        def make_http_error(code: int, body: str):
            return urllib.error.HTTPError(
                url="https://generativelanguage.googleapis.com/test",
                code=code,
                msg="err",
                hdrs=None,
                fp=io.BytesIO(body.encode("utf-8")),
            )

        call_models = []

        def fake_call_gemini(model, api_key, payload):
            call_models.append(model)
            if len(call_models) == 1:
                raise make_http_error(404, '{"error": {"status": "NOT_FOUND"}}')
            if len(call_models) == 2:
                raise make_http_error(429, '{"error": {"status": "RESOURCE_EXHAUSTED"}}')
            ai_json = {
                "Judul": "Peristiwa Fallback",
                "kontent": 'Ringkasan <b>penting</b><script>bad()</script>',
                "sumber": "Ar-Rahiq al-Makhtum",
                "url_sumber": "javascript:alert(1)",
            }
            return {
                "candidates": [{"content": {"parts": [{"text": json.dumps(ai_json)}]}}]
            }

        with (
            patch.dict(os.environ, {"GEMINI_API_KEY": "test-key", "GEMINI_MODELS": "m1,m2,m3"}),
            patch.object(api_index, "fetch_ai_cache", side_effect=DatabaseUnavailableError("down")),
            patch.object(api_index, "save_ai_cache", side_effect=DatabaseUnavailableError("down")),
            patch("api.gemini.call_gemini", side_effect=fake_call_gemini),
        ):
            res = self.client.get("/api/sirah?bulan=Safar&tanggal=5")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertEqual(call_models, ["m1", "m2", "m3"])
            self.assertEqual(data["_model_used"], "m3")
            self.assertEqual(data["kontent"], "Ringkasan <b>penting</b>")
            self.assertEqual(data["url_sumber"], "")

        # 4. Rate limiter blocks repeated cache misses
        strict_limiter = SlidingWindowRateLimiter(window_seconds=60, max_requests=2)
        with (
            patch.object(api_index, "ai_rate_limiter", strict_limiter),
            patch.dict(os.environ, {"GEMINI_API_KEY": "test-key"}),
            patch.object(api_index, "fetch_ai_cache", return_value=None),
            patch.object(api_index, "save_ai_cache", return_value=None),
            patch.object(
                api_index,
                "generate_sirah",
                return_value={
                    "Judul": "Uji",
                    "kontent": "Teks",
                    "sumber": "Kitab",
                    "url_sumber": "",
                    "_cached": False,
                    "_model_used": "m1",
                },
            ),
        ):
            self.assertEqual(self.client.get("/api/sirah?bulan=Rajab&tanggal=1").status_code, 200)
            self.assertEqual(self.client.get("/api/sirah?bulan=Rajab&tanggal=2").status_code, 200)
            res_limited = self.client.get("/api/sirah?bulan=Rajab&tanggal=3")
            self.assertEqual(res_limited.status_code, 429)
            self.assertIsNotNone(res_limited.headers.get("retry-after"))

        # 5. Exhausted Gemini models return user-friendly Indonesian message without raw JSON leak
        def always_429(model, api_key, payload):
            raise make_http_error(429, '{"error": {"code": 429, "status": "RESOURCE_EXHAUSTED"}}')

        with (
            patch.dict(os.environ, {"GEMINI_API_KEY": "test-key", "GEMINI_MODELS": "m1,m2"}),
            patch.object(api_index, "fetch_ai_cache", return_value=None),
            patch("api.gemini.call_gemini", side_effect=always_429),
        ):
            res_exhausted = self.client.get("/api/sirah?bulan=Safar&tanggal=6")
            self.assertEqual(res_exhausted.status_code, 429)
            detail = res_exhausted.json()["detail"]
            self.assertNotIn("RESOURCE_EXHAUSTED", detail)
            self.assertNotIn("{", detail)
            self.assertIn("Layanan AI", detail)

    def test_get_dates_range(self):
        res = self.client.get("/api/dates/range?start=2026-12-01&days=10")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("cache-control"), "public, max-age=31536000, immutable")
        body = res.json()
        self.assertEqual(body["start"], "2026-12-01")
        self.assertEqual(body["end"], "2026-12-10")
        self.assertEqual(len(body["dates"]), 10)
        self.assertEqual(body["dates"][0]["gregorian_date_iso"], "2026-12-01")
        self.assertEqual(body["dates"][-1]["gregorian_date_iso"], "2026-12-10")

        self.assertEqual(self.client.get("/api/dates/range?start=invalid&days=10").status_code, 400)
        self.assertEqual(self.client.get("/api/dates/range?start=2026-12-01&days=0").status_code, 400)
        self.assertEqual(self.client.get("/api/dates/range?start=2026-12-01&days=91").status_code, 400)

    def test_local_static_serving_and_path_guards(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/tailwind.css").status_code, 200)
        self.assertEqual(self.client.get("/styles.css").status_code, 200)
        self.assertEqual(self.client.get("/theme.js").status_code, 200)
        self.assertEqual(self.client.get("/app.js").status_code, 200)
        self.assertEqual(self.client.get("/vendor/html-to-image.min.js").status_code, 200)

        res_manifest = self.client.get("/manifest.json")
        self.assertEqual(res_manifest.status_code, 200)
        self.assertIn("application/manifest+json", res_manifest.headers.get("content-type", ""))
        self.assertIn("must-revalidate", res_manifest.headers.get("cache-control", ""))

        res_sw = self.client.get("/sw.js")
        self.assertEqual(res_sw.status_code, 200)
        self.assertIn("no-cache", res_sw.headers.get("cache-control", ""))
        self.assertEqual(res_sw.headers.get("service-worker-allowed"), "/")

        self.assertEqual(self.client.get("/icons/icon-192.png").status_code, 200)
        self.assertEqual(self.client.get("/icons/icon-maskable-192.png").status_code, 200)
        self.assertEqual(self.client.get("/icons/apple-touch-icon.png").status_code, 200)
        self.assertEqual(self.client.get("/back.png").status_code, 200)
        self.assertEqual(self.client.get("/api/tidak-ada").status_code, 404)
        self.assertEqual(self.client.get("/../requirements.txt").status_code, 404)


if __name__ == "__main__":
    unittest.main()
