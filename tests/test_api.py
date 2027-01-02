from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
import sqlite3
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.error

from fastapi.testclient import TestClient

from api import db as api_db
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


class TestSqliteReadOnlyReuse(unittest.TestCase):
    def tearDown(self):
        api_db.reset_sqlite_connection()

    def test_readonly_thread_local_reuse_and_concurrent_reads(self):
        api_db.reset_sqlite_connection()
        row_a = api_db.get_date_by_iso("2026-12-08")
        conn_a = api_db._get_sqlite_connection()
        row_b = api_db.get_date_by_iso("2070-01-13")
        conn_b = api_db._get_sqlite_connection()

        self.assertIsNotNone(row_a)
        self.assertEqual(row_a["gregorian_date_iso"], "2026-12-08")
        self.assertEqual(row_b["hijri_date_raw"], "1 Zulhijah 1492")
        self.assertIs(conn_a, conn_b)

        with self.assertRaises(sqlite3.OperationalError):
            conn_a.execute("CREATE TABLE should_fail (id INT)")

        def _worker(date_iso):
            res = api_db.get_date_by_iso(date_iso)
            rng = api_db.get_dates_in_range(date_iso, date_iso)
            api_db.reset_sqlite_connection()
            return res["gregorian_date_iso"], len(rng)

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(
                pool.map(
                    _worker,
                    ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"],
                )
            )
        self.assertEqual(
            results,
            [
                ("2026-12-01", 1),
                ("2026-12-02", 1),
                ("2026-12-03", 1),
                ("2026-12-04", 1),
            ],
        )


class TestNeonConnectionReuse(unittest.TestCase):
    class FakeOperationalError(Exception):
        pass

    class FakeInterfaceError(Exception):
        pass

    class FakeProgrammingError(Exception):
        def __init__(self, msg, pgcode=None):
            super().__init__(msg)
            self.pgcode = pgcode

    def setUp(self):
        api_db.reset_neon_connection()
        api_db._sirah_table_ready = False
        api_db._cache_table_ready = False

    def tearDown(self):
        api_db.reset_neon_connection()
        api_db._sirah_table_ready = False
        api_db._cache_table_ready = False

    def _make_fake_conn(
        self,
        *,
        execute_error=None,
        row=None,
        rollback_error=None,
        tx_status_after_execute=None,
    ):
        class FakeCursor:
            def __init__(self, parent):
                self.parent = parent
                self.closed = False

            def execute(self, sql, params=None):
                self.parent.executed.append((sql, params))
                if self.parent.execute_error is not None:
                    raise self.parent.execute_error
                if self.parent.tx_status_after_execute is not None:
                    self.parent.info.transaction_status = self.parent.tx_status_after_execute

            def fetchone(self):
                return self.parent.row

            def close(self):
                self.closed = True

        class FakeConnection:
            def __init__(self):
                self.closed = 0
                self.close_calls = 0
                self.rollback_calls = 0
                self.commit_calls = 0
                self.executed = []
                self.execute_error = execute_error
                self.rollback_error = rollback_error
                self.row = row
                self.tx_status_after_execute = tx_status_after_execute
                self.info = SimpleNamespace(
                    transaction_status=0 if tx_status_after_execute is not None else None
                )

            def cursor(self, cursor_factory=None):
                return FakeCursor(self)

            def commit(self):
                self.commit_calls += 1
                if self.info.transaction_status is not None:
                    self.info.transaction_status = 0

            def rollback(self):
                self.rollback_calls += 1
                if self.rollback_error is not None:
                    raise self.rollback_error
                if self.info.transaction_status is not None:
                    self.info.transaction_status = 0

            def close(self):
                self.close_calls += 1
                self.closed = 1

        return FakeConnection()

    def _make_fake_psycopg2(self, connect_fn):
        return SimpleNamespace(
            connect=connect_fn,
            OperationalError=self.FakeOperationalError,
            InterfaceError=self.FakeInterfaceError,
        )

    def test_neon_connection_reuses_same_conn_and_resets_on_url_change(self):
        conns = [self._make_fake_conn(), self._make_fake_conn(), self._make_fake_conn()]
        connect_calls = []

        def fake_connect(url, **kwargs):
            connect_calls.append((url, kwargs))
            return conns[len(connect_calls) - 1]

        fake_pg = self._make_fake_psycopg2(fake_connect)

        with (
            patch.object(api_db, "psycopg2", fake_pg),
            patch.dict(os.environ, {"DATABASE_URL": "postgres://db-a"}),
        ):
            with api_db.neon_connection() as c1:
                self.assertIs(c1, conns[0])
            self.assertEqual(conns[0].closed, 0)

            with api_db.neon_connection() as c2:
                self.assertIs(c2, conns[0])
            self.assertEqual(len(connect_calls), 1)

            with patch.dict(os.environ, {"DATABASE_URL": "postgres://db-b"}):
                with api_db.neon_connection() as c3:
                    self.assertIs(c3, conns[1])
                self.assertEqual(conns[0].closed, 1)
                self.assertEqual(len(connect_calls), 2)

            api_db.reset_neon_connection()
            self.assertEqual(conns[1].closed, 1)

            with api_db.neon_connection() as c4:
                self.assertIs(c4, conns[2])
            self.assertEqual(len(connect_calls), 3)

    def test_neon_connection_reconnects_when_closed_or_disconnected(self):
        conns = [
            self._make_fake_conn(),
            self._make_fake_conn(),
            self._make_fake_conn(),
            self._make_fake_conn(),
        ]
        connect_calls = []

        def fake_connect(url, **kwargs):
            connect_calls.append(url)
            return conns[len(connect_calls) - 1]

        fake_pg = self._make_fake_psycopg2(fake_connect)

        with (
            patch.object(api_db, "psycopg2", fake_pg),
            patch.dict(os.environ, {"DATABASE_URL": "postgres://db-main"}),
        ):
            # 1. Closed cached connection triggers reconnect
            with api_db.neon_connection() as c1:
                self.assertIs(c1, conns[0])
            conns[0].closed = 1

            with api_db.neon_connection() as c2:
                self.assertIs(c2, conns[1])
            self.assertEqual(len(connect_calls), 2)

            # 2. OperationalError drops conn[1] and next call reconnects to conn[2]
            with self.assertRaises(DatabaseUnavailableError):
                with api_db.neon_connection() as c_op:
                    self.assertIs(c_op, conns[1])
                    raise self.FakeOperationalError("server closed connection")
            self.assertEqual(conns[1].closed, 1)

            with api_db.neon_connection() as c3:
                self.assertIs(c3, conns[2])
            self.assertEqual(len(connect_calls), 3)

            # 3. InterfaceError drops conn[2] and next call reconnects to conn[3]
            with self.assertRaises(DatabaseUnavailableError):
                with api_db.neon_connection() as c_iface:
                    self.assertIs(c_iface, conns[2])
                    raise self.FakeInterfaceError("connection already closed")
            self.assertEqual(conns[2].closed, 1)

            with api_db.neon_connection() as c4:
                self.assertIs(c4, conns[3])
            self.assertEqual(len(connect_calls), 4)

    def test_fetch_sirah_edit_auto_reconnects_on_stale_connection_and_503_when_down(self):
        sample_row = {
            "date_iso": "2026-12-08",
            "kategori": "Sirah Nabawiyah",
            "judul": "Peristiwa Uji",
            "konten_html": "<p>Aman</p>",
            "sumber": "(Ibnu Hisyam)",
            "url_sumber": "https://example.com",
            "font_sizes": '{"judul": 26}',
        }
        conn1 = self._make_fake_conn(row=sample_row, tx_status_after_execute=2)
        conn2 = self._make_fake_conn(row=sample_row)
        conn3 = self._make_fake_conn(row=sample_row)
        pool = [conn1, conn2, conn3]
        connect_count = 0

        def fake_connect(url, **kwargs):
            nonlocal connect_count
            connect_count += 1
            if connect_count <= len(pool):
                return pool[connect_count - 1]
            raise self.FakeOperationalError("Neon unreachable")

        fake_pg = self._make_fake_psycopg2(fake_connect)

        with (
            patch.object(api_db, "psycopg2", fake_pg),
            patch.dict(os.environ, {"DATABASE_URL": "postgres://db-main"}),
        ):
            # Warm up conn1 (also verifies INTRANS post-use rollback back to IDLE)
            first = api_db.fetch_sirah_edit("2026-12-08")
            self.assertEqual(first["judul"], "Peristiwa Uji")
            self.assertEqual(first["font_sizes"], {"judul": 26})
            self.assertEqual(conn1.rollback_calls, 1)
            self.assertEqual(conn1.info.transaction_status, 0)
            self.assertEqual(connect_count, 1)

            # Reused conn1 drops with OperationalError -> auto-discard + reconnect to conn2
            conn1.execute_error = self.FakeOperationalError("SSL SYSCALL EOF")
            second = api_db.fetch_sirah_edit("2026-12-08")
            self.assertEqual(second["judul"], "Peristiwa Uji")
            self.assertEqual(conn1.closed, 1)
            self.assertEqual(connect_count, 2)

            # Reused conn2 drops with InterfaceError -> auto-discard + reconnect to conn3
            conn2.execute_error = self.FakeInterfaceError("connection already closed")
            third = api_db.fetch_sirah_edit("2026-12-08")
            self.assertEqual(third["judul"], "Peristiwa Uji")
            self.assertEqual(conn2.closed, 1)
            self.assertEqual(connect_count, 3)

            # Reused conn3 drops AND Neon cannot reconnect -> DatabaseUnavailableError (HTTP 503)
            conn3.execute_error = self.FakeOperationalError("timeout")
            client = TestClient(api_index.app)
            res = client.get("/api/sirah-simpan?date=2026-12-08")
            self.assertEqual(res.status_code, 503)
            self.assertEqual(conn3.closed, 1)
            self.assertEqual(connect_count, 4)

    def test_transaction_error_rolls_back_and_keeps_healthy_conn_reusable(self):
        conn1 = self._make_fake_conn()
        conn2 = self._make_fake_conn()
        pool = [conn1, conn2]
        connect_count = 0

        def fake_connect(url, **kwargs):
            nonlocal connect_count
            connect_count += 1
            return pool[connect_count - 1]

        fake_pg = self._make_fake_psycopg2(fake_connect)

        with (
            patch.object(api_db, "psycopg2", fake_pg),
            patch.dict(os.environ, {"DATABASE_URL": "postgres://db-main"}),
        ):
            # 1. Transaction error triggers rollback, connection remains open and reusable
            with self.assertRaises(self.FakeProgrammingError):
                with api_db.neon_connection() as c:
                    raise self.FakeProgrammingError("syntax error")
            self.assertEqual(conn1.rollback_calls, 1)
            self.assertEqual(conn1.closed, 0)

            with api_db.neon_connection() as c_reused:
                self.assertIs(c_reused, conn1)
            self.assertEqual(connect_count, 1)

            # 2. UndefinedTable (42P01) in fetch_sirah_edit rolls back and returns None cleanly
            conn1.execute_error = self.FakeProgrammingError("missing table", pgcode="42P01")
            self.assertIsNone(api_db.fetch_sirah_edit("2026-12-08"))
            self.assertEqual(conn1.rollback_calls, 2)
            self.assertEqual(conn1.closed, 0)

            # 3. Failed rollback discards conn1 and next call opens conn2
            conn1.execute_error = None
            conn1.rollback_error = self.FakeOperationalError("broken during rollback")
            with self.assertRaises(self.FakeProgrammingError):
                with api_db.neon_connection() as c:
                    raise self.FakeProgrammingError("tx failed")
            self.assertEqual(conn1.closed, 1)

            with api_db.neon_connection() as c_new:
                self.assertIs(c_new, conn2)
            self.assertEqual(connect_count, 2)


class TestVercelConfig(unittest.TestCase):
    def test_vercel_json_regions_and_cache_routes(self):
        vercel_path = os.path.abspath(
            os.path.join(os.path.dirname(__file__), "..", "vercel.json")
        )
        with open(vercel_path, "r", encoding="utf-8") as fh:
            cfg = json.load(fh)

        self.assertEqual(cfg.get("regions"), ["sin1"])

        routes = cfg.get("routes", [])
        src_index = {route["src"]: idx for idx, route in enumerate(routes)}
        route_by_src = {route["src"]: route for route in routes}

        for expected_src in (
            "/api/(.*)",
            "/sw\\.js",
            "/manifest\\.json",
            "/vendor/(.*)",
            "/icons/(.*)",
            "/back\\.png",
            "/(.*)",
        ):
            self.assertIn(expected_src, route_by_src)

        catch_all_idx = src_index["/(.*)"]
        self.assertEqual(catch_all_idx, len(routes) - 1)
        self.assertLess(src_index["/vendor/(.*)"], catch_all_idx)
        self.assertLess(src_index["/icons/(.*)"], catch_all_idx)
        self.assertLess(src_index["/back\\.png"], catch_all_idx)

        self.assertEqual(route_by_src["/api/(.*)"]["dest"], "api/index.py")

        sw_route = route_by_src["/sw\\.js"]
        self.assertEqual(sw_route["dest"], "/public/sw.js")
        self.assertEqual(
            sw_route["headers"]["Cache-Control"], "no-cache, no-store, must-revalidate"
        )
        self.assertEqual(sw_route["headers"]["Service-Worker-Allowed"], "/")

        manifest_route = route_by_src["/manifest\\.json"]
        self.assertEqual(manifest_route["dest"], "/public/manifest.json")
        self.assertEqual(
            manifest_route["headers"]["Content-Type"],
            "application/manifest+json; charset=utf-8",
        )
        self.assertEqual(
            manifest_route["headers"]["Cache-Control"],
            "public, max-age=0, must-revalidate",
        )

        vendor_route = route_by_src["/vendor/(.*)"]
        self.assertEqual(vendor_route["dest"], "/public/vendor/$1")
        self.assertEqual(
            vendor_route["headers"]["Cache-Control"],
            "public, max-age=31536000, immutable",
        )

        icons_route = route_by_src["/icons/(.*)"]
        self.assertEqual(icons_route["dest"], "/public/icons/$1")
        self.assertEqual(
            icons_route["headers"]["Cache-Control"],
            "public, max-age=604800, stale-while-revalidate=86400",
        )

        back_route = route_by_src["/back\\.png"]
        self.assertEqual(back_route["dest"], "/public/back.png")
        self.assertEqual(
            back_route["headers"]["Cache-Control"],
            "public, max-age=604800, stale-while-revalidate=86400",
        )


if __name__ == "__main__":
    unittest.main()
