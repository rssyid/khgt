from contextlib import contextmanager
import json
import os
import sqlite3

try:
    import psycopg2
    from psycopg2.extras import RealDictCursor
except ImportError:  # Local environments without psycopg2-binary (e.g., Python 3.14 test env)
    psycopg2 = None
    RealDictCursor = None

try:
    from api.security import sanitize_font_sizes, sanitize_sirah_html, sanitize_url
except ImportError:
    from security import sanitize_font_sizes, sanitize_sirah_html, sanitize_url

DB_PATH = os.path.join(os.path.dirname(__file__), "kalender.db")

_sirah_table_ready = False
_cache_table_ready = False


class DatabaseUnavailableError(Exception):
    """Raised when Neon PostgreSQL cannot be reached or is misconfigured."""


def get_date_by_iso(date_iso: str) -> dict | None:
    """Fetch a single calendar date row from local read-only SQLite."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM kalender_harian WHERE gregorian_date_iso = ?",
            (date_iso,),
        )
        row = cursor.fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_dates_in_range(start_iso: str, end_iso: str) -> list[dict]:
    """Fetch calendar rows in an inclusive ISO date range from local read-only SQLite."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT * FROM kalender_harian
            WHERE gregorian_date_iso BETWEEN ? AND ?
            ORDER BY gregorian_date_iso ASC
            """,
            (start_iso, end_iso),
        )
        return [dict(row) for row in cursor.fetchall()]
    finally:
        conn.close()


def _is_undefined_table_error(exc: Exception) -> bool:
    return getattr(exc, "pgcode", None) == "42P01"


@contextmanager
def neon_connection():
    """Context manager for Neon PostgreSQL connections with bounded timeout and guaranteed close."""
    neon_url = os.environ.get("DATABASE_URL")
    if not neon_url:
        raise DatabaseUnavailableError("DATABASE_URL belum disetel")
    if psycopg2 is None:
        raise DatabaseUnavailableError("Driver psycopg2 belum terpasang")

    timeout_raw = os.environ.get("NEON_CONNECT_TIMEOUT", "8")
    try:
        connect_timeout = max(1, int(timeout_raw))
    except ValueError:
        connect_timeout = 8

    conn = None
    try:
        conn = psycopg2.connect(
            neon_url,
            sslmode="require",
            connect_timeout=connect_timeout,
        )
    except Exception as exc:
        raise DatabaseUnavailableError(f"Koneksi Neon gagal: {exc}") from exc

    try:
        yield conn
    except Exception as exc:
        if psycopg2 is not None and isinstance(
            exc, (psycopg2.OperationalError, psycopg2.InterfaceError)
        ):
            raise DatabaseUnavailableError(f"Operasi Neon gagal: {exc}") from exc
        raise
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def ensure_sirah_table(conn) -> None:
    global _sirah_table_ready
    if _sirah_table_ready:
        return
    cur = conn.cursor()
    try:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS sirah_edits (
                date_iso TEXT PRIMARY KEY,
                kategori TEXT DEFAULT 'Sirah Nabawiyah',
                judul TEXT,
                konten_html TEXT,
                sumber TEXT,
                url_sumber TEXT DEFAULT '',
                font_sizes TEXT DEFAULT '{}',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cur.execute(
            "ALTER TABLE sirah_edits ADD COLUMN IF NOT EXISTS kategori TEXT DEFAULT 'Sirah Nabawiyah'"
        )
        cur.execute(
            "ALTER TABLE sirah_edits ADD COLUMN IF NOT EXISTS url_sumber TEXT DEFAULT ''"
        )
        cur.execute(
            "ALTER TABLE sirah_edits ADD COLUMN IF NOT EXISTS font_sizes TEXT DEFAULT '{}'"
        )
        conn.commit()
        _sirah_table_ready = True
    finally:
        cur.close()


def ensure_cache_table(conn) -> None:
    global _cache_table_ready
    if _cache_table_ready:
        return
    cur = conn.cursor()
    try:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS sirah_ai_cache (
                hijri_key TEXT PRIMARY KEY,
                judul TEXT,
                konten_html TEXT,
                sumber TEXT,
                url_sumber TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()
        _cache_table_ready = True
    finally:
        cur.close()


def fetch_sirah_edit(date_iso: str) -> dict | None:
    """Load saved sirah edit from Neon PostgreSQL. Raises DatabaseUnavailableError on failure."""
    with neon_connection() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        try:
            cur.execute("SELECT * FROM sirah_edits WHERE date_iso = %s", (date_iso,))
            row = cur.fetchone()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                return None
            raise DatabaseUnavailableError(f"Gagal membaca sirah_edits: {exc}") from exc
        finally:
            cur.close()

    if not row:
        return None

    data = dict(row)
    raw_sizes = data.get("font_sizes")
    parsed_sizes = {}
    if isinstance(raw_sizes, str) and raw_sizes.strip():
        try:
            parsed_sizes = sanitize_font_sizes(json.loads(raw_sizes))
        except json.JSONDecodeError:
            parsed_sizes = {}
    elif isinstance(raw_sizes, dict):
        parsed_sizes = sanitize_font_sizes(raw_sizes)

    data["konten_html"] = sanitize_sirah_html(data.get("konten_html") or "")
    data["url_sumber"] = sanitize_url(data.get("url_sumber") or "")
    data["font_sizes"] = parsed_sizes
    return data


def upsert_sirah_edit(
    date_iso: str,
    kategori: str,
    judul: str,
    konten_html: str,
    sumber: str,
    url_sumber: str = "",
    font_sizes: dict | None = None,
) -> None:
    """Save or update sirah edit in Neon PostgreSQL."""
    clean_sizes_json = json.dumps(sanitize_font_sizes(font_sizes))
    with neon_connection() as conn:
        ensure_sirah_table(conn)
        cur = conn.cursor()
        try:
            cur.execute(
                """
                INSERT INTO sirah_edits (
                    date_iso, kategori, judul, konten_html, sumber, url_sumber, font_sizes, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP)
                ON CONFLICT (date_iso) DO UPDATE
                SET kategori     = EXCLUDED.kategori,
                    judul        = EXCLUDED.judul,
                    konten_html  = EXCLUDED.konten_html,
                    sumber       = EXCLUDED.sumber,
                    url_sumber   = EXCLUDED.url_sumber,
                    font_sizes   = EXCLUDED.font_sizes,
                    updated_at   = CURRENT_TIMESTAMP
                """,
                (
                    date_iso,
                    kategori,
                    judul,
                    konten_html,
                    sumber,
                    url_sumber,
                    clean_sizes_json,
                ),
            )
            conn.commit()
        except Exception as exc:
            raise DatabaseUnavailableError(f"Gagal menyimpan sirah_edits: {exc}") from exc
        finally:
            cur.close()


def delete_sirah_edit(date_iso: str) -> None:
    """Delete saved sirah edit from Neon PostgreSQL."""
    with neon_connection() as conn:
        cur = conn.cursor()
        try:
            cur.execute("DELETE FROM sirah_edits WHERE date_iso = %s", (date_iso,))
            conn.commit()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                return
            raise DatabaseUnavailableError(f"Gagal menghapus sirah_edits: {exc}") from exc
        finally:
            cur.close()


def fetch_ai_cache(hijri_key: str) -> dict | None:
    """Fetch cached AI sirah entry from Neon PostgreSQL."""
    with neon_connection() as conn:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        try:
            cur.execute(
                "SELECT * FROM sirah_ai_cache WHERE hijri_key = %s",
                (hijri_key,),
            )
            cached = cur.fetchone()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                return None
            raise DatabaseUnavailableError(f"Gagal membaca sirah_ai_cache: {exc}") from exc
        finally:
            cur.close()

    if not cached:
        return None
    return {
        "Judul": cached.get("judul") or "",
        "kontent": sanitize_sirah_html(cached.get("konten_html") or ""),
        "sumber": cached.get("sumber") or "",
        "url_sumber": sanitize_url(cached.get("url_sumber") or ""),
        "_cached": True,
    }


def save_ai_cache(
    hijri_key: str,
    judul: str,
    konten_html: str,
    sumber: str,
    url_sumber: str,
) -> None:
    """Persist AI-generated sirah entry into Neon PostgreSQL cache."""
    with neon_connection() as conn:
        ensure_cache_table(conn)
        cur = conn.cursor()
        try:
            cur.execute(
                """
                INSERT INTO sirah_ai_cache (hijri_key, judul, konten_html, sumber, url_sumber)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (hijri_key) DO NOTHING
                """,
                (hijri_key, judul, konten_html, sumber, url_sumber),
            )
            conn.commit()
        finally:
            cur.close()
