#!/usr/bin/env python3
"""
Apple Health XML importer.

Reads apple_health_export/export.xml (extracted from the Health app export ZIP),
aggregates HRV, resting heart rate, sleep, and steps by day, and upserts them
into the health_metrics table in strava.db.

Usage:
  python3 import_health.py /path/to/export.xml
  python3 import_health.py          # defaults to /tmp/health_export.xml
"""
import sqlite3
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

DB_PATH  = Path(__file__).parent / "strava.db"
if not DB_PATH.exists():
    DB_PATH = Path(__file__).parent / "health.db"

XML_PATH = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp/health_export.xml")

# Record types we care about
HRV_TYPE   = "HKQuantityTypeIdentifierHeartRateVariabilitySDNN"
RHR_TYPE   = "HKQuantityTypeIdentifierRestingHeartRate"
SLEEP_TYPE = "HKCategoryTypeIdentifierSleepAnalysis"
STEP_TYPE  = "HKQuantityTypeIdentifierStepCount"

# Sleep values that count as actual sleep (not "in bed" or "awake")
SLEEP_VALUES = {
    "HKCategoryValueSleepAnalysisAsleep",           # older format
    "HKCategoryValueSleepAnalysisAsleepCore",
    "HKCategoryValueSleepAnalysisAsleepDeep",
    "HKCategoryValueSleepAnalysisAsleepREM",
}


def parse_dt(s: str) -> datetime:
    """Parse Apple Health date strings like '2024-01-15 07:30:00 +0100'."""
    s = s.strip()
    # Replace ' +' with '+' and ' -' with '-' for fromisoformat compat
    # Format: '2024-01-15 07:30:00 +0100'
    try:
        return datetime.strptime(s, "%Y-%m-%d %H:%M:%S %z")
    except ValueError:
        return datetime.fromisoformat(s)


def day_of(dt: datetime) -> str:
    """Return YYYY-MM-DD in local time of the datetime."""
    return dt.strftime("%Y-%m-%d")


def parse_xml(xml_path: Path):
    """Stream-parse export.xml and return aggregated daily metrics."""
    # Per-day accumulators
    hrv_by_day:   dict[str, list[float]]        = defaultdict(list)
    rhr_by_day:   dict[str, float]              = {}
    sleep_by_day: dict[str, float]              = defaultdict(float)   # seconds
    steps_by_day: dict[str, float]              = defaultdict(float)

    total = 0
    print(f"Parsing {xml_path} …")

    for event, elem in ET.iterparse(str(xml_path), events=["start"]):
        if elem.tag != "Record":
            elem.clear()
            continue

        rtype = elem.get("type", "")
        total += 1
        if total % 500_000 == 0:
            print(f"  {total:,} records processed …")

        # ── HRV ──────────────────────────────────────────────────────────────
        if rtype == HRV_TYPE:
            val = elem.get("value")
            end = elem.get("endDate") or elem.get("startDate")
            if val and end:
                try:
                    hrv_by_day[day_of(parse_dt(end))].append(float(val))
                except (ValueError, AttributeError):
                    pass

        # ── Resting HR ───────────────────────────────────────────────────────
        elif rtype == RHR_TYPE:
            val = elem.get("value")
            end = elem.get("endDate") or elem.get("startDate")
            if val and end:
                try:
                    rhr_by_day[day_of(parse_dt(end))] = float(val)
                except (ValueError, AttributeError):
                    pass

        # ── Sleep ─────────────────────────────────────────────────────────────
        elif rtype == SLEEP_TYPE:
            val   = elem.get("value", "")
            start = elem.get("startDate")
            end   = elem.get("endDate")
            if val in SLEEP_VALUES and start and end:
                try:
                    dt_start = parse_dt(start)
                    dt_end   = parse_dt(end)
                    duration_s = (dt_end - dt_start).total_seconds()
                    if 0 < duration_s < 86400:   # sanity: < 24 h
                        # Assign to the day the sleep session ends (wake-up day)
                        sleep_by_day[day_of(dt_end)] += duration_s
                except (ValueError, AttributeError):
                    pass

        # ── Steps ─────────────────────────────────────────────────────────────
        elif rtype == STEP_TYPE:
            val   = elem.get("value")
            start = elem.get("startDate")
            if val and start:
                try:
                    steps_by_day[day_of(parse_dt(start))] += float(val)
                except (ValueError, AttributeError):
                    pass

        elem.clear()

    print(f"  Done — {total:,} total records scanned")

    # Merge all days
    all_days = (
        set(hrv_by_day) | set(rhr_by_day) | set(sleep_by_day) | set(steps_by_day)
    )
    print(f"  {len(all_days):,} distinct days with health data")

    rows = []
    for day in sorted(all_days):
        hrv    = round(sum(hrv_by_day[day]) / len(hrv_by_day[day]), 3) if hrv_by_day.get(day) else None
        rhr    = rhr_by_day.get(day)
        sleep  = round(sleep_by_day[day] / 3600, 3) if sleep_by_day.get(day) else None
        steps  = int(steps_by_day[day]) if steps_by_day.get(day) else None
        rows.append((day, hrv, rhr, sleep, steps))

    return rows


def import_rows(rows: list):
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

    upserted = 0
    for day, hrv, rhr, sleep, steps in rows:
        # Only update fields that have data; don't overwrite existing non-null values with null
        conn.execute("""
            INSERT INTO health_metrics (date, hrv_ms, resting_hr, sleep_hours, steps, source, imported_at)
            VALUES (?, ?, ?, ?, ?, 'apple_health', ?)
            ON CONFLICT(date) DO UPDATE SET
                hrv_ms      = COALESCE(excluded.hrv_ms,      hrv_ms),
                resting_hr  = COALESCE(excluded.resting_hr,  resting_hr),
                sleep_hours = COALESCE(excluded.sleep_hours, sleep_hours),
                steps       = COALESCE(excluded.steps,       steps),
                source      = 'apple_health',
                imported_at = excluded.imported_at
        """, (day, hrv, rhr, sleep, steps, now))
        upserted += 1

    conn.commit()
    conn.close()
    print(f"  {upserted:,} days upserted into {DB_PATH.name}")


def main():
    if not XML_PATH.exists():
        print(f"ERROR: {XML_PATH} not found")
        sys.exit(1)

    rows = parse_xml(XML_PATH)

    # Print sample
    print("\nSample (last 10 days with data):")
    print(f"  {'Date':<12} {'HRV ms':>8} {'RHR':>6} {'Sleep h':>8} {'Steps':>8}")
    for day, hrv, rhr, sleep, steps in rows[-10:]:
        print(f"  {day:<12} {hrv or '—':>8} {rhr or '—':>6} {sleep or '—':>8} {steps or '—':>8}")

    print(f"\nImporting into {DB_PATH.name} …")
    import_rows(rows)
    print("Done.")


if __name__ == "__main__":
    main()
