#!/usr/bin/env python3
"""
Apple Health JSON importer (Health Auto Export / similar app format).

Reads a HealthExport_*.json file and upserts daily HRV, RHR, sleep, and steps
into the health_metrics table in strava.db.

Usage:
  python3 import_health_json.py /path/to/HealthExport_*.json [...more files]
"""
import json
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

DB_PATH = Path(__file__).parent / "strava.db"
if not DB_PATH.exists():
    DB_PATH = Path(__file__).parent / "health.db"

# HealthKit HKCategoryValueSleepAnalysis numeric codes — the export tool
# mislabels stages 4/5/6 as "unknown" but the value is correct, so key on this.
#   1 = Asleep (deprecated)
#   3 = AsleepUnspecified
#   4 = AsleepCore
#   5 = AsleepDeep
#   6 = AsleepREM
SLEEP_ASLEEP_VALUES = {1, 3, 4, 5, 6}


def parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def local_day(s: str) -> str:
    """Convert ISO datetime → YYYY-MM-DD in local time (system tz)."""
    return parse_iso(s).astimezone().strftime("%Y-%m-%d")


def aggregate(path: Path) -> list[tuple]:
    data = json.loads(path.read_text())

    hrv:   dict[str, float] = {}
    rhr:   dict[str, float] = {}
    steps: dict[str, float] = {}
    sleep: dict[str, float] = defaultdict(float)  # seconds

    # Daily-aggregated metrics
    for m in data.get("metrics", []):
        mid = m.get("id")
        for p in m.get("data_points", []):
            day = local_day(p.get("start_date") or p.get("timestamp"))
            v = p.get("value")
            if v is None:
                continue
            if mid == "HKQuantityTypeIdentifierHeartRateVariabilitySDNN":
                hrv[day] = float(v)
            elif mid == "HKQuantityTypeIdentifierRestingHeartRate":
                rhr[day] = float(v)
            elif mid == "HKQuantityTypeIdentifierStepCount":
                steps[day] = float(v)

    # Raw sleep — sum 'asleep*' segment durations into the wake-up day
    for cat in data.get("category_metrics", []):
        if cat.get("category") != "Sleep":
            continue
        for p in cat.get("data_points", []):
            if p.get("value") not in SLEEP_ASLEEP_VALUES:
                continue
            try:
                start = parse_iso(p["start_date"])
                end   = parse_iso(p["end_date"])
            except Exception:
                continue
            dur = (end - start).total_seconds()
            if not (0 < dur < 86400):
                continue
            # Use noon as day boundary: segments ending after noon are the start
            # of the *next* night's session, so assign them to the next calendar day.
            # This matches Apple Health's behaviour of attributing a full sleep
            # session to the wake-up date.
            end_local = end.astimezone()
            if end_local.hour >= 12:
                day = (end_local + timedelta(days=1)).strftime("%Y-%m-%d")
            else:
                day = end_local.strftime("%Y-%m-%d")
            sleep[day] += dur

    days = set(hrv) | set(rhr) | set(steps) | set(sleep)
    rows = []
    for d in sorted(days):
        rows.append((
            d,
            round(hrv[d], 3) if d in hrv else None,
            rhr.get(d),
            round(sleep[d] / 3600, 3) if sleep.get(d) else None,
            int(steps[d]) if d in steps else None,
        ))
    return rows


def upsert(rows: list[tuple]):
    now = datetime.now(timezone.utc).isoformat()
    conn = sqlite3.connect(DB_PATH)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS health_metrics (
            date        TEXT PRIMARY KEY,
            hrv_ms      REAL,
            resting_hr  REAL,
            sleep_hours REAL,
            steps       INTEGER,
            source      TEXT,
            imported_at TEXT
        )
    """)
    n = 0
    for day, hrv, rhr, sleep, steps in rows:
        conn.execute("""
            INSERT INTO health_metrics
              (date, hrv_ms, resting_hr, sleep_hours, steps, source, imported_at)
            VALUES (?, ?, ?, ?, ?, 'apple_health_json', ?)
            ON CONFLICT(date) DO UPDATE SET
                hrv_ms      = COALESCE(excluded.hrv_ms,      hrv_ms),
                resting_hr  = COALESCE(excluded.resting_hr,  resting_hr),
                sleep_hours = COALESCE(excluded.sleep_hours, sleep_hours),
                steps       = COALESCE(excluded.steps,       steps),
                source      = 'apple_health_json',
                imported_at = excluded.imported_at
        """, (day, hrv, rhr, sleep, steps, now))
        n += 1
    conn.commit()
    conn.close()
    return n


def main():
    paths = [Path(p) for p in sys.argv[1:]]
    if not paths:
        print("usage: import_health_json.py <file.json> [...]"); sys.exit(1)
    grand = 0
    for p in paths:
        if not p.exists():
            print(f"  skip (missing): {p}"); continue
        print(f"\nReading {p.name} …")
        rows = aggregate(p)
        print(f"  {len(rows)} days with data — first {rows[0][0] if rows else '—'} … last {rows[-1][0] if rows else '—'}")
        for day, hrv, rhr, sleep, steps in rows[-7:]:
            print(f"    {day}  HRV={hrv}  RHR={rhr}  Sleep={sleep}h  Steps={steps}")
        n = upsert(rows)
        print(f"  upserted {n} rows into {DB_PATH.name}")
        grand += n
    print(f"\nDone. {grand} total upserts.")


if __name__ == "__main__":
    main()
