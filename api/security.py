from collections import deque
import datetime
import html
from html.parser import HTMLParser
import os
import re
import threading
import time
from urllib.parse import urlparse

from fastapi import HTTPException

ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

HIJRI_MONTH_ALIASES = {
    "muharam": "Muharam",
    "muharram": "Muharam",
    "safar": "Safar",
    "shafar": "Safar",
    "rabiul awal": "Rabiul Awal",
    "rabi'ul awal": "Rabiul Awal",
    "rabiulawal": "Rabiul Awal",
    "rabi al-awal": "Rabiul Awal",
    "rabiul akhir": "Rabiul Akhir",
    "rabi'ul akhir": "Rabiul Akhir",
    "rabiulakhir": "Rabiul Akhir",
    "rabi al-akhir": "Rabiul Akhir",
    "jumadil awal": "Jumadil Awal",
    "jumadilawal": "Jumadil Awal",
    "jumadil akhir": "Jumadil Akhir",
    "jumadilakhir": "Jumadil Akhir",
    "rajab": "Rajab",
    "syaban": "Syaban",
    "sya'ban": "Syaban",
    "shaban": "Syaban",
    "sha'ban": "Syaban",
    "ramadan": "Ramadan",
    "ramadhan": "Ramadan",
    "syawal": "Syawal",
    "syawwal": "Syawal",
    "shawwal": "Syawal",
    "zulkaidah": "Zulkaidah",
    "dzulkaidah": "Zulkaidah",
    "zulqa'dah": "Zulkaidah",
    "dzulqa'dah": "Zulkaidah",
    "zulqaidah": "Zulkaidah",
    "dzulqaidah": "Zulkaidah",
    "zulhijah": "Zulhijah",
    "zulhijjah": "Zulhijah",
    "dzulhijah": "Zulhijah",
    "dzulhijjah": "Zulhijah",
}

ALLOWED_HTML_TAGS = {"p", "br", "b", "strong", "i", "em", "u"}
VOID_HTML_TAGS = {"br"}
BLOCKED_CONTENT_TAGS = {"script", "style", "iframe", "object", "embed", "noscript"}
ALLOWED_FONT_FIELDS = {"kategori", "judul", "konten", "sumber"}


def validate_iso_date(date_str: str) -> str:
    """Validate YYYY-MM-DD calendar date and return trimmed string."""
    cleaned = (date_str or "").strip()
    if not ISO_DATE_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail="Format tanggal belum sesuai. Gunakan format YYYY-MM-DD.",
        )
    try:
        datetime.date.fromisoformat(cleaned)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail="Tanggal kalender tidak ditemukan. Periksa kembali tanggal yang dipilih.",
        ) from exc
    return cleaned


def validate_hijri_params(bulan: str, tanggal: str) -> tuple[str, int, str]:
    """Validate Hijri month name and day (1..30), returning (canonical_bulan, day, hijri_key)."""
    normalized_month = " ".join((bulan or "").strip().lower().split())
    canonical_bulan = HIJRI_MONTH_ALIASES.get(normalized_month)
    if not canonical_bulan:
        raise HTTPException(status_code=400, detail="Nama bulan Hijriah tidak dikenali.")

    day_str = (tanggal or "").strip()
    if not day_str.isdigit():
        raise HTTPException(status_code=400, detail="Tanggal Hijriah harus berupa angka 1 sampai 30.")
    day_int = int(day_str)
    if day_int < 1 or day_int > 30:
        raise HTTPException(status_code=400, detail="Tanggal Hijriah harus antara 1 sampai 30.")

    hijri_key = f"{canonical_bulan.lower()}_{day_int}"
    return canonical_bulan, day_int, hijri_key


class _SirahHTMLSanitizer(HTMLParser):
    """Strip unsafe tags and all attributes, keeping only safe inline/paragraph formatting."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._open_stack: list[tuple[str, str | None]] = []
        self._blocked_stack: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        tag_l = tag.lower()
        if tag_l in BLOCKED_CONTENT_TAGS:
            self._blocked_stack.append(tag_l)
            return
        if self._blocked_stack:
            return
        if tag_l == "div":
            inside_p = any(emitted == "p" for _, emitted in self._open_stack)
            if not inside_p:
                self._parts.append("<p>")
                self._open_stack.append(("div", "p"))
            else:
                self._parts.append("<br>")
                self._open_stack.append(("div", None))
            return
        if tag_l in ALLOWED_HTML_TAGS:
            self._parts.append(f"<{tag_l}>")
            if tag_l not in VOID_HTML_TAGS:
                self._open_stack.append((tag_l, tag_l))

    def handle_startendtag(self, tag: str, attrs) -> None:
        tag_l = tag.lower()
        if self._blocked_stack or tag_l in BLOCKED_CONTENT_TAGS:
            return
        if tag_l in VOID_HTML_TAGS:
            self._parts.append(f"<{tag_l}>")

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if self._blocked_stack:
            if tag_l in self._blocked_stack:
                idx = len(self._blocked_stack) - 1 - self._blocked_stack[::-1].index(tag_l)
                del self._blocked_stack[idx:]
            return
        if tag_l == "div" or (tag_l in ALLOWED_HTML_TAGS and tag_l not in VOID_HTML_TAGS):
            if any(raw == tag_l for raw, _ in self._open_stack):
                while self._open_stack:
                    raw, emitted = self._open_stack.pop()
                    if emitted is not None:
                        self._parts.append(f"</{emitted}>")
                    if raw == tag_l:
                        break

    def handle_data(self, data: str) -> None:
        if self._blocked_stack:
            return
        self._parts.append(html.escape(data, quote=False))

    def get_sanitized(self) -> str:
        while self._open_stack:
            _, emitted = self._open_stack.pop()
            if emitted is not None:
                self._parts.append(f"</{emitted}>")
        return "".join(self._parts)


def sanitize_sirah_html(raw_html: str | None) -> str:
    """Sanitize sirah HTML content to allow only safe formatting tags without attributes."""
    if not raw_html:
        return ""
    parser = _SirahHTMLSanitizer()
    parser.feed(str(raw_html))
    parser.close()
    return parser.get_sanitized()


def sanitize_url(url: str | None) -> str:
    """Allow only http/https URLs up to 500 characters; otherwise return empty string."""
    cleaned = (url or "").strip()
    if not cleaned or len(cleaned) > 500:
        return ""
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return ""
    return cleaned


def sanitize_font_sizes(font_sizes: dict | None) -> dict[str, int]:
    """Validate and clamp font size overrides (8..48px) for allowed sirah fields."""
    if not isinstance(font_sizes, dict):
        return {}
    clean: dict[str, int] = {}
    for key, val in font_sizes.items():
        if key not in ALLOWED_FONT_FIELDS:
            continue
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            continue
        clamped = max(8, min(48, int(round(val))))
        clean[key] = clamped
    return clean


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding window rate limiter per client key."""

    def __init__(self, window_seconds: int = 60, max_requests: int | None = None) -> None:
        self._window_seconds = window_seconds
        self._max_requests = max_requests
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _limit(self) -> int:
        if self._max_requests is not None:
            return max(1, self._max_requests)
        raw = os.environ.get("AI_RATE_LIMIT_PER_MIN", "10")
        try:
            return max(1, int(raw))
        except ValueError:
            return 10

    def check(self, client_key: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self._window_seconds
        limit = self._limit()

        with self._lock:
            q = self._hits.setdefault(client_key, deque())
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, int(self._window_seconds - (now - q[0])) + 1)
                return False, retry_after
            q.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
