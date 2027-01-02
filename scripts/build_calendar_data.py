#!/usr/bin/env python3
"""Generate compact offline calendar module public/khgt-calendar.js from api/kalender.db."""

from __future__ import annotations

from datetime import date, timedelta
import json
from pathlib import Path
import sqlite3
import sys

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = REPO_ROOT / "api" / "kalender.db"
DEFAULT_OUT_PATH = REPO_ROOT / "public" / "khgt-calendar.js"

# JavaScript Date.prototype.getUTCDay() order: 0 = Sunday ("Ahad") .. 6 = Saturday ("Sabtu")
WEEKDAYS_JS_ORDER = [
    "Ahad",
    "Senin",
    "Selasa",
    "Rabu",
    "Kamis",
    "Jumat",
    "Sabtu",
]
WEEKDAY_TO_INDEX = {name: idx for idx, name in enumerate(WEEKDAYS_JS_ORDER)}


def load_rows(db_path: Path) -> list[dict]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            """
            SELECT
                gregorian_date_iso,
                gregorian_year,
                gregorian_month,
                gregorian_day,
                hijri_year,
                hijri_month,
                hijri_month_num,
                hijri_day,
                weekday_name_id,
                event_name
            FROM kalender_harian
            ORDER BY gregorian_date_iso ASC
            """
        ).fetchall()
        return [dict(row) for row in rows]
    finally:
        conn.close()


def extract_model(rows: list[dict]) -> dict:
    if not rows:
        raise ValueError("kalender_harian table is empty")

    min_date_iso = rows[0]["gregorian_date_iso"]
    max_date_iso = rows[-1]["gregorian_date_iso"]
    start_date = date.fromisoformat(min_date_iso)
    start_weekday = (start_date.weekday() + 1) % 7

    first_hijri_year = rows[0]["hijri_year"]
    first_hijri_month = rows[0]["hijri_month_num"]
    if rows[0]["hijri_day"] != 1:
        raise ValueError(f"Expected first row to have hijri_day=1, got {rows[0]['hijri_day']}")

    month_lengths: list[int] = []
    cur_ym: tuple[int, int] | None = None
    cur_len = 0

    hijri_month_names: dict[int, str] = {}
    events_by_pair: dict[tuple[int, int], str | None] = {}
    weekday_shifts: list[list[int]] = []

    for offset, row in enumerate(rows):
        expected_date = start_date + timedelta(days=offset)
        if row["gregorian_date_iso"] != expected_date.isoformat():
            raise ValueError(
                f"Non-contiguous gregorian_date_iso at offset {offset}: "
                f"expected {expected_date.isoformat()}, got {row['gregorian_date_iso']}"
            )
        if (
            row["gregorian_year"],
            row["gregorian_month"],
            row["gregorian_day"],
        ) != (expected_date.year, expected_date.month, expected_date.day):
            raise ValueError(f"Gregorian component mismatch at {row['gregorian_date_iso']}")

        # Track Hijri month lengths and progression
        ym = (row["hijri_year"], row["hijri_month_num"])
        if ym != cur_ym:
            if cur_ym is not None:
                if cur_len not in (29, 30):
                    raise ValueError(f"Unsupported Hijri month length {cur_len} for {cur_ym}")
                month_lengths.append(cur_len)
                prev_y, prev_m = cur_ym
                exp_ym = (prev_y + 1, 1) if prev_m == 12 else (prev_y, prev_m + 1)
                if ym != exp_ym:
                    raise ValueError(f"Unexpected Hijri month jump from {cur_ym} to {ym}")
            cur_ym = ym
            cur_len = 1
            if row["hijri_day"] != 1:
                raise ValueError(f"Expected hijri_day=1 at {row['gregorian_date_iso']}")
        else:
            cur_len += 1
            if row["hijri_day"] != cur_len:
                raise ValueError(
                    f"Unexpected hijri_day at {row['gregorian_date_iso']}: "
                    f"expected {cur_len}, got {row['hijri_day']}"
                )

        # Track Hijri month names (1..12)
        m_num = row["hijri_month_num"]
        m_name = row["hijri_month"]
        if m_num in hijri_month_names and hijri_month_names[m_num] != m_name:
            raise ValueError(
                f"Inconsistent hijri_month for {m_num}: {hijri_month_names[m_num]!r} vs {m_name!r}"
            )
        hijri_month_names[m_num] = m_name

        # Track events keyed by (hijri_month_num, hijri_day)
        ev_key = (m_num, row["hijri_day"])
        ev_val = row["event_name"]
        if ev_key in events_by_pair and events_by_pair[ev_key] != ev_val:
            raise ValueError(
                f"Event conflict for Hijri {ev_key} on {row['gregorian_date_iso']}: "
                f"{events_by_pair[ev_key]!r} vs {ev_val!r}"
            )
        events_by_pair[ev_key] = ev_val

        # Auto-detect weekday_name_id anomalies relative to standard Gregorian weekday
        actual_wd = row["weekday_name_id"]
        if actual_wd not in WEEKDAY_TO_INDEX:
            raise ValueError(f"Unknown weekday_name_id {actual_wd!r} at {row['gregorian_date_iso']}")
        expected_dow = (start_weekday + offset) % 7
        actual_dow = WEEKDAY_TO_INDEX[actual_wd]
        delta = (actual_dow - expected_dow) % 7
        if delta != 0:
            if (
                weekday_shifts
                and weekday_shifts[-1][1] + 1 == offset
                and weekday_shifts[-1][2] == delta
            ):
                weekday_shifts[-1][1] = offset
            else:
                weekday_shifts.append([offset, offset, delta])

    if cur_len not in (29, 30):
        raise ValueError(f"Unsupported final Hijri month length {cur_len} for {cur_ym}")
    month_lengths.append(cur_len)

    if sorted(hijri_month_names.keys()) != list(range(1, 13)):
        raise ValueError(f"Expected Hijri months 1..12, got {sorted(hijri_month_names.keys())}")

    hijri_months_list = [hijri_month_names[i] for i in range(1, 13)]
    month_lengths_str = "".join("0" if length == 30 else "9" for length in month_lengths)

    # Group (hijri_month_num, hijri_day) pairs by event_name in deterministic order
    event_groups_map: dict[str, list[str]] = {}
    event_pair_count = 0
    for (m_num, day) in sorted(events_by_pair.keys()):
        ev_val = events_by_pair[(m_num, day)]
        if ev_val is None:
            continue
        event_pair_count += 1
        event_groups_map.setdefault(ev_val, []).append(f"{m_num}-{day}")
    event_groups = [[name, " ".join(keys)] for name, keys in event_groups_map.items()]

    return {
        "min_date": min_date_iso,
        "max_date": max_date_iso,
        "start_year": start_date.year,
        "start_month": start_date.month,
        "start_day": start_date.day,
        "start_weekday": start_weekday,
        "start_hijri_year": first_hijri_year,
        "start_hijri_month": first_hijri_month,
        "month_lengths": month_lengths_str,
        "hijri_months": hijri_months_list,
        "weekdays": WEEKDAYS_JS_ORDER,
        "weekday_shifts": weekday_shifts,
        "event_groups": event_groups,
        "event_pair_count": event_pair_count,
        "total_rows": len(rows),
    }


def verify_model(model: dict, rows: list[dict]) -> None:
    """Verify 100% round-trip fidelity of the compact model against every DB row."""
    month_lengths = model["month_lengths"]
    month_starts = [0]
    for ch in month_lengths:
        month_starts.append(month_starts[-1] + (30 if ch == "0" else 29))

    if month_starts[-1] != len(rows):
        raise AssertionError(f"Encoded day count {month_starts[-1]} != DB row count {len(rows)}")

    events_lookup: dict[str, str] = {}
    for name, keys_str in model["event_groups"]:
        for key in keys_str.split(" "):
            events_lookup[key] = name

    start_date = date.fromisoformat(model["min_date"])
    for offset, expected in enumerate(rows):
        lo, hi = 0, len(month_lengths) - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            if month_starts[mid + 1] <= offset:
                lo = mid + 1
            elif month_starts[mid] > offset:
                hi = mid - 1
            else:
                lo = mid
                break

        total_months = (model["start_hijri_month"] - 1) + lo
        hijri_year = model["start_hijri_year"] + (total_months // 12)
        hijri_month_num = (total_months % 12) + 1
        hijri_month = model["hijri_months"][hijri_month_num - 1]
        hijri_day = offset - month_starts[lo] + 1

        dow = (model["start_weekday"] + offset) % 7
        for s_start, s_end, delta in model["weekday_shifts"]:
            if s_start <= offset <= s_end:
                dow = (dow + delta) % 7
                break
        weekday_name_id = model["weekdays"][dow]
        event_name = events_lookup.get(f"{hijri_month_num}-{hijri_day}")

        d = start_date + timedelta(days=offset)
        decoded = {
            "gregorian_date_iso": d.isoformat(),
            "gregorian_year": d.year,
            "gregorian_month": d.month,
            "gregorian_day": d.day,
            "hijri_year": hijri_year,
            "hijri_month": hijri_month,
            "hijri_month_num": hijri_month_num,
            "hijri_day": hijri_day,
            "weekday_name_id": weekday_name_id,
            "event_name": event_name,
        }
        if decoded != expected:
            raise AssertionError(
                f"Round-trip mismatch at offset {offset} ({expected['gregorian_date_iso']}): "
                f"decoded={decoded!r}, expected={expected!r}"
            )


def render_js(model: dict) -> str:
    j = lambda obj: json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    hijri_months_expr = (
        f'{j(",".join(model["hijri_months"]))}.split(",")'
        if all("," not in name for name in model["hijri_months"])
        else j(model["hijri_months"])
    )
    weekdays_expr = (
        f'{j(",".join(model["weekdays"]))}.split(",")'
        if all("," not in name for name in model["weekdays"])
        else j(model["weekdays"])
    )
    return f"""// Auto-generated by scripts/build_calendar_data.py from api/kalender.db.
(function (root, factory) {{
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.KHGTCalendar = factory();
}})(typeof globalThis !== "undefined" ? globalThis : this, function () {{
  "use strict";
  const MIN_DATE = {j(model["min_date"])};
  const MAX_DATE = {j(model["max_date"])};
  const MIN_UTC = Date.UTC({model["start_year"]}, {model["start_month"] - 1}, {model["start_day"]});
  const START_DOW = {model["start_weekday"]};
  const START_HY = {model["start_hijri_year"]};
  const START_HM = {model["start_hijri_month"]};
  const ISO_RE = /^(\\d{{4}})-(\\d{{2}})-(\\d{{2}})$/;
  const HIJRI_MONTHS = {hijri_months_expr};
  const WEEKDAYS = {weekdays_expr};
  const WEEKDAY_SHIFTS = {j(model["weekday_shifts"])};
  const MONTH_LENGTHS = {j(model["month_lengths"])};
  const EVENT_GROUPS = {j(model["event_groups"])};

  const EVENTS = Object.create(null);
  for (const [name, keys] of EVENT_GROUPS) {{
    for (const k of keys.split(" ")) EVENTS[k] = name;
  }}

  const MONTH_COUNT = MONTH_LENGTHS.length;
  const MONTH_STARTS = new Int32Array(MONTH_COUNT + 1);
  for (let i = 0; i < MONTH_COUNT; i++) {{
    MONTH_STARTS[i + 1] = MONTH_STARTS[i] + (MONTH_LENGTHS[i] === "0" ? 30 : 29);
  }}
  const TOTAL_DAYS = MONTH_STARTS[MONTH_COUNT];

  function getDateByIso(dateIso) {{
    if (typeof dateIso !== "string") return null;
    const m = ISO_RE.exec(dateIso);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const utc = Date.UTC(y, mo - 1, d);
    const dt = new Date(utc);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;

    const offset = (utc - MIN_UTC) / 86400000;
    if (offset < 0 || offset >= TOTAL_DAYS) return null;

    let lo = 0, hi = MONTH_COUNT - 1;
    while (lo <= hi) {{
      const mid = (lo + hi) >>> 1;
      if (MONTH_STARTS[mid + 1] <= offset) lo = mid + 1;
      else if (MONTH_STARTS[mid] > offset) hi = mid - 1;
      else {{ lo = mid; break; }}
    }}

    const tm = START_HM - 1 + lo;
    const hy = START_HY + Math.floor(tm / 12);
    const hm = (tm % 12) + 1;
    const hd = offset - MONTH_STARTS[lo] + 1;

    let dow = (START_DOW + offset) % 7;
    for (const [start, end, delta] of WEEKDAY_SHIFTS) {{
      if (offset >= start && offset <= end) {{
        dow = (dow + delta) % 7;
        break;
      }}
    }}

    const ev = EVENTS[hm + "-" + hd];
    return {{
      gregorian_date_iso: dateIso,
      gregorian_year: y,
      gregorian_month: mo,
      gregorian_day: d,
      hijri_year: hy,
      hijri_month: HIJRI_MONTHS[hm - 1],
      hijri_month_num: hm,
      hijri_day: hd,
      weekday_name_id: WEEKDAYS[dow],
      event_name: ev === undefined ? null : ev,
    }};
  }}

  return {{ MIN_DATE, MAX_DATE, getDateByIso }};
}});
"""


def main() -> int:
    rows = load_rows(DEFAULT_DB_PATH)
    model = extract_model(rows)
    verify_model(model, rows)
    js_content = render_js(model)
    DEFAULT_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    DEFAULT_OUT_PATH.write_text(js_content, encoding="utf-8")
    byte_size = len(js_content.encode("utf-8"))
    print(
        f"Generated {DEFAULT_OUT_PATH.relative_to(REPO_ROOT)} "
        f"({byte_size} bytes, {model['total_rows']} days, "
        f"{len(model['month_lengths'])} Hijri months, "
        f"{model['event_pair_count']} event pairs, "
        f"{len(model['weekday_shifts'])} weekday anomaly range(s))"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
