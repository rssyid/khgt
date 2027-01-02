from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import threading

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

_sqlite_local = threading.local()

_neon_lock = threading.Lock()
_neon_local = threading.local()
_neon_conn = None
_neon_conn_url: str | None = None
_neon_conn_connect_fn = None


class DatabaseUnavailableError(Exception):
    """Raised when Neon PostgreSQL cannot be reached or is misconfigured."""


class _StaleConnectionRetry(Exception):
    """Internal signal to discard a broken reused Neon connection and reconnect once."""


def _build_sqlite_readonly_uri(db_path: str) -> str:
    return f"{Path(db_path).resolve().as_uri()}?mode=ro&immutable=1"


def _get_sqlite_connection() -> sqlite3.Connection:
    """Return a thread-local read-only immutable SQLite connection for kalender.db."""
    conn = getattr(_sqlite_local, "conn", None)
    cached_path = getattr(_sqlite_local, "db_path", None)
    if conn is not None and cached_path == DB_PATH:
        return conn

    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass

    conn = sqlite3.connect(_build_sqlite_readonly_uri(DB_PATH), uri=True)
    conn.row_factory = sqlite3.Row
    _sqlite_local.conn = conn
    _sqlite_local.db_path = DB_PATH
    return conn


def reset_sqlite_connection() -> None:
    """Close and clear the current thread's cached SQLite connection."""
    conn = getattr(_sqlite_local, "conn", None)
    _sqlite_local.conn = None
    _sqlite_local.db_path = None
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass


def _open_sqlite_cursor() -> sqlite3.Cursor:
    conn = _get_sqlite_connection()
    try:
        return conn.cursor()
    except sqlite3.ProgrammingError:
        reset_sqlite_connection()
        return _get_sqlite_connection().cursor()


def get_date_by_iso(date_iso: str) -> dict | None:
    """Fetch a single calendar date row from local read-only SQLite."""
    cursor = _open_sqlite_cursor()
    try:
        cursor.execute(
            "SELECT * FROM kalender_harian WHERE gregorian_date_iso = ?",
            (date_iso,),
        )
        row = cursor.fetchone()
        return dict(row) if row else None
    finally:
        cursor.close()


def get_dates_in_range(start_iso: str, end_iso: str) -> list[dict]:
    """Fetch calendar rows in an inclusive ISO date range from local read-only SQLite."""
    cursor = _open_sqlite_cursor()
    try:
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
        cursor.close()


def _is_undefined_table_error(exc: Exception) -> bool:
    return getattr(exc, "pgcode", None) == "42P01"


def _is_conn_open(conn) -> bool:
    if conn is None:
        return False
    try:
        return getattr(conn, "closed", 1) == 0
    except Exception:
        return False


def _safe_close(conn) -> None:
    if conn is None:
        return
    try:
        conn.close()
    except Exception:
        pass


def _safe_rollback(conn) -> bool:
    """Safely roll back a connection to clear aborted transactions. Returns True if still healthy."""
    if not _is_conn_open(conn):
        return False
    try:
        rollback = getattr(conn, "rollback", None)
        if callable(rollback):
            rollback()
        return _is_conn_open(conn)
    except Exception:
        return False


def _needs_post_use_rollback(conn) -> bool:
    """Detect real psycopg2 connections left in an open or aborted transaction."""
    info = getattr(conn, "info", None)
    tx_status = getattr(info, "transaction_status", None)
    if isinstance(tx_status, int) and not isinstance(tx_status, bool):
        return tx_status != 0
    return False


def _is_psycopg2_disconnect_error(exc: BaseException | None) -> bool:
    if exc is None or psycopg2 is None:
        return False
    disconnect_types = tuple(
        err
        for err in (
            getattr(psycopg2, "OperationalError", None),
            getattr(psycopg2, "InterfaceError", None),
        )
        if isinstance(err, type) and issubclass(err, BaseException)
    )
    if not disconnect_types:
        return False
    return isinstance(exc, disconnect_types) or isinstance(exc.__cause__, disconnect_types)


def _get_connect_timeout() -> int:
    timeout_raw = os.environ.get("NEON_CONNECT_TIMEOUT", "8")
    try:
        return max(1, int(timeout_raw))
    except ValueError:
        return 8


def reset_neon_connection() -> None:
    """Close and clear the cached module-level Neon connection."""
    global _neon_conn, _neon_conn_url, _neon_conn_connect_fn
    with _neon_lock:
        conn = _neon_conn
        _neon_conn = None
        _neon_conn_url = None
        _neon_conn_connect_fn = None
    _safe_close(conn)


def _checkout_neon_connection(neon_url: str, connect_fn):
    """Acquire a reusable module-level Neon connection or establish a fresh one."""
    global _neon_conn, _neon_conn_url, _neon_conn_connect_fn
    global _sirah_table_ready, _cache_table_ready

    stale_conn = None
    reused_conn = None

    with _neon_lock:
        if _neon_conn is not None:
            if (
                _neon_conn_url == neon_url
                and _neon_conn_connect_fn is connect_fn
                and _is_conn_open(_neon_conn)
            ):
                reused_conn = _neon_conn
                _neon_conn = None
            else:
                stale_conn = _neon_conn
                if _neon_conn_url != neon_url:
                    _sirah_table_ready = False
                    _cache_table_ready = False
                _neon_conn = None
                _neon_conn_url = None
                _neon_conn_connect_fn = None

    if stale_conn is not None:
        _safe_close(stale_conn)

    if reused_conn is not None:
        return reused_conn, True

    try:
        conn = connect_fn(
            neon_url,
            sslmode="require",
            connect_timeout=_get_connect_timeout(),
        )
    except Exception as exc:
        raise DatabaseUnavailableError(f"Koneksi Neon gagal: {exc}") from exc

    return conn, False


def _checkin_neon_connection(conn, neon_url: str, connect_fn) -> None:
    """Return a healthy Neon connection to the module-level cache, or close it."""
    global _neon_conn, _neon_conn_url, _neon_conn_connect_fn

    if not _is_conn_open(conn):
        _safe_close(conn)
        return

    extra_conn = None
    with _neon_lock:
        if _neon_conn is None and os.environ.get("DATABASE_URL") == neon_url:
            _neon_conn = conn
            _neon_conn_url = neon_url
            _neon_conn_connect_fn = connect_fn
        else:
            extra_conn = conn

    if extra_conn is not None:
        _safe_close(extra_conn)


@contextmanager
def neon_connection():
    """Context manager for reusable Neon PostgreSQL connections with bounded timeout and safe recovery."""
    neon_url = os.environ.get("DATABASE_URL")
    if not neon_url:
        raise DatabaseUnavailableError("DATABASE_URL belum disetel")
    if psycopg2 is None:
        raise DatabaseUnavailableError("Driver psycopg2 belum terpasang")

    connect_fn = psycopg2.connect
    conn, reused = _checkout_neon_connection(neon_url, connect_fn)
    _neon_local.last_reused = reused
    keep_conn = True

    try:
        yield conn
    except _StaleConnectionRetry:
        keep_conn = False
        raise
    except Exception as exc:
        if _is_psycopg2_disconnect_error(exc) or not _is_conn_open(conn):
            keep_conn = False
            if isinstance(exc, DatabaseUnavailableError):
                raise
            raise DatabaseUnavailableError(f"Operasi Neon gagal: {exc}") from exc
        if not _safe_rollback(conn):
            keep_conn = False
        raise
    else:
        if _needs_post_use_rollback(conn) and not _safe_rollback(conn):
            keep_conn = False
    finally:
        if keep_conn and _is_conn_open(conn):
            _checkin_neon_connection(conn, neon_url, connect_fn)
        else:
            _safe_close(conn)


def _execute_with_neon(operation, error_prefix: str | None = None):
    """Run a Neon DB operation, discarding and reconnecting once if a reused connection drops."""
    for attempt in range(2):
        _neon_local.last_reused = False
        try:
            with neon_connection() as conn:
                reused = bool(getattr(_neon_local, "last_reused", False))
                try:
                    return operation(conn)
                except Exception as exc:
                    if _is_psycopg2_disconnect_error(exc) or not _is_conn_open(conn):
                        if reused and attempt == 0:
                            raise _StaleConnectionRetry() from exc
                        if error_prefix:
                            raise DatabaseUnavailableError(f"{error_prefix}: {exc}") from exc
                        raise
                    if error_prefix:
                        raise DatabaseUnavailableError(f"{error_prefix}: {exc}") from exc
                    raise
        except _StaleConnectionRetry:
            continue
    raise DatabaseUnavailableError("Koneksi Neon gagal dipulihkan")  # pragma: no cover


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
    def _query(conn):
        cur = conn.cursor(cursor_factory=RealDictCursor)
        try:
            cur.execute("SELECT * FROM sirah_edits WHERE date_iso = %s", (date_iso,))
            return cur.fetchone()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                if not _safe_rollback(conn):
                    _safe_close(conn)
                return None
            raise
        finally:
            cur.close()

    row = _execute_with_neon(_query, "Gagal membaca sirah_edits")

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

    def _upsert(conn):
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
        finally:
            cur.close()

    _execute_with_neon(_upsert, "Gagal menyimpan sirah_edits")


def delete_sirah_edit(date_iso: str) -> None:
    """Delete saved sirah edit from Neon PostgreSQL."""
    def _delete(conn):
        cur = conn.cursor()
        try:
            cur.execute("DELETE FROM sirah_edits WHERE date_iso = %s", (date_iso,))
            conn.commit()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                if not _safe_rollback(conn):
                    _safe_close(conn)
                return
            raise
        finally:
            cur.close()

    _execute_with_neon(_delete, "Gagal menghapus sirah_edits")


def fetch_ai_cache(hijri_key: str) -> dict | None:
    """Fetch cached AI sirah entry from Neon PostgreSQL."""
    def _query(conn):
        cur = conn.cursor(cursor_factory=RealDictCursor)
        try:
            cur.execute(
                "SELECT * FROM sirah_ai_cache WHERE hijri_key = %s",
                (hijri_key,),
            )
            return cur.fetchone()
        except Exception as exc:
            if _is_undefined_table_error(exc):
                if not _safe_rollback(conn):
                    _safe_close(conn)
                return None
            raise
        finally:
            cur.close()

    cached = _execute_with_neon(_query, "Gagal membaca sirah_ai_cache")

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
    def _save(conn):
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

    _execute_with_neon(_save)
