#!/usr/bin/env python3
"""Import Apple Health days uploaded by the iOS app into strava.db.

The app POSTs daily HRV / resting HR / sleep / steps / VO2max / weight to health_upload.php on the
web space, which stores them in /<FTP_REMOTE_DIR>/app/inbox/*.json. This module
fetches those files via FTP, upserts them into health_metrics (newest upload wins
per value, missing values never erase existing ones), keeps a local copy in
health_inbox_archive/ and deletes the files on the server.

Run standalone (python3 health_inbox.py) or via daily_sync.py.
"""
import io
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import export_static as es
from load_model import PLAN_TYPES, clean_event, clean_modules, clean_note, clean_plan, clean_strength, clean_venue, valid_setting

HERE = Path(__file__).parent
DB_PATH = HERE / "strava.db"
ARCHIVE = HERE / "health_inbox_archive"
FIELDS = ("hrv_ms", "resting_hr", "sleep_hours", "steps", "vo2max", "weight_kg")
# sleep detail and overnight vitals (B57), per night; same names as cloud/src/model/health_ingest.js
SLEEP_FIELDS = ("sleep_core_min", "sleep_deep_min", "sleep_rem_min", "sleep_unspec_min", "sleep_awake_min",
                "sleep_inbed_min", "sleep_awakenings", "sleep_onset_min", "sleep_wake_min", "resp_rate", "spo2_pct",
                "wrist_temp_c", "hrv_night_ms", "hr_night_min", "hr_day_bpm", "active_kcal")


def _upsert(conn: sqlite3.Connection, days: list, source: str, now: str) -> int:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS health_metrics (
            date TEXT PRIMARY KEY, hrv_ms REAL, resting_hr REAL, sleep_hours REAL,
            steps INTEGER, source TEXT, imported_at TEXT)""")
    have = {r[1] for r in conn.execute("PRAGMA table_info(health_metrics)")}
    for col in ("vo2max", "weight_kg") + SLEEP_FIELDS:   # added Nov 2026 (VO2max merge, sleep detail)
        if col not in have:
            conn.execute(f"ALTER TABLE health_metrics ADD COLUMN {col} {'INTEGER' if col == 'sleep_awakenings' else 'REAL'}")
    n = 0
    for d in days:
        date = d.get("date")
        if not isinstance(date, str) or len(date) != 10:
            continue
        vals = {k: d.get(k) if isinstance(d.get(k), (int, float)) else None for k in FIELDS + SLEEP_FIELDS}
        if all(v is None for v in vals.values()):
            continue
        if vals["steps"] is not None:
            vals["steps"] = int(vals["steps"])
        if vals["sleep_awakenings"] is not None:
            vals["sleep_awakenings"] = int(vals["sleep_awakenings"])
        cols = list(vals)                      # fixed names from the constants above, never from the upload
        conn.execute(f"""
            INSERT INTO health_metrics (date, {', '.join(cols)}, source, imported_at)
            VALUES (?{', ?' * len(cols)}, ?, ?)
            ON CONFLICT(date) DO UPDATE SET
                {', '.join(f'{c} = COALESCE(excluded.{c}, {c})' for c in cols)},
                source      = excluded.source,
                imported_at = excluded.imported_at
        """, (date, *vals.values(), source, now))
        n += 1
    return n


def _store_feedback(conn: sqlite3.Connection, entries: list, now: str) -> int:
    """Coach feedback from the app (availability, feel, illness, ratings, settings). Same id = same
    entry. Settings ('lthr' threshold HR 120-210 bpm or null = automatic, 'hrmode' auto/hr/power, 'terms' expert/plain,
    'focus' performance/fitness/health, 'modules' {id: bool}, 'style' balanced/polarised/sweetspot, 'crunch' on/off,
    'rhythm' auto/2+1/3+1, 'sport' cycling/running/both, 'runpace' 150-600 s/km or null, 'venue' {weekday: auto/indoor/outdoor},
    'strength' {strength: profile} or value null (B92))
    with an invalid value are dropped; the newest valid one overrides config (load_model.py)."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS coach_feedback (
            id TEXT PRIMARY KEY, created TEXT, type TEXT, date TEXT, json TEXT, imported_at TEXT)""")
    n = 0
    for e in entries:
        if not isinstance(e, dict) or not e.get("id") or not e.get("type"):
            continue
        if e["type"] == "home_location":                 # weather location (B16): handled by the Worker only, never stored here
            continue
        if not valid_setting(e):
            print(f"  health inbox: ignoring invalid {e['type']} setting {e.get('value')!r}")
            continue
        if e["type"] == "event":                         # races (B08): cleaned like the Worker does
            e = clean_event(e)
            if e is None:
                continue
        elif e["type"] == "note":                        # coach chat note: cleaned like the Worker does
            e = clean_note(e)
            if e is None:
                continue
        elif e["type"] == "modules" and e.get("value", 0) is not None:   # B62: keep only {id: bool}
            e = {**e, "modules": clean_modules(e.get("modules"))}
            e.pop("date", None)
        elif e["type"] == "venue":                       # B82: keep only valid weekdays and values
            e = {**e, "venue": clean_venue(e.get("venue"))}
            e.pop("date", None)
        elif e["type"] == "strength":                    # B92: the cleaned profile, or value null (cleared)
            e = {k: v for k, v in e.items() if k != "date"}
            e = {**e, "value": None} if "value" in e and e["value"] is None else {**e, "strength": clean_strength(e.get("strength"))}
            if "value" in e and e["value"] is None:
                e.pop("strength", None)
        elif e["type"] in PLAN_TYPES:                    # season plan inputs (B59): cleaned like the Worker does
            e = clean_plan(e)
            if e is None:
                continue
        conn.execute("""
            INSERT INTO coach_feedback (id, created, type, date, json, imported_at) VALUES (?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET created=excluded.created, type=excluded.type, date=excluded.date,
                                          json=excluded.json, imported_at=excluded.imported_at""",
            (str(e["id"])[:60], e.get("created"), e["type"], e.get("date"), json.dumps(e), now))
        n += 1
    return n


def import_inbox(db_path: Path = DB_PATH, delete_remote: bool = True) -> int:
    """Returns the number of day rows written."""
    remote = f"/{es.FTP_REMOTE_DIR}/app/inbox"
    ftp = es.ftp_connect()
    try:
        try:
            names = sorted(n for n in ftp.nlst(remote)
                           if n.rsplit("/", 1)[-1].startswith(("health_", "feedback_")) and n.endswith(".json"))
        except Exception:
            names = []
        if not names:
            print("  health inbox: empty")
            return 0
        blobs = []
        for name in names:
            buf = io.BytesIO()
            ftp.retrbinary(f"RETR {name}", buf.write)
            blobs.append((name, buf.getvalue()))

        ARCHIVE.mkdir(exist_ok=True)
        now = datetime.now(timezone.utc).isoformat()
        conn = sqlite3.connect(db_path)
        written = 0
        try:
            for name, blob in blobs:                      # oldest upload first → newest wins
                (ARCHIVE / Path(name).name).write_bytes(blob)
                try:
                    payload = json.loads(blob)
                except ValueError:
                    print(f"  health inbox: skipping unreadable {Path(name).name}")
                    continue
                if Path(name).name.startswith("feedback_"):
                    _store_feedback(conn, payload.get("entries") or [], now)
                    continue
                written += _upsert(conn, payload.get("days") or [],
                                   f"ios_healthkit:{payload.get('source', 'app')}"[:60], now)
            conn.commit()
        finally:
            conn.close()

        if delete_remote:                                 # only after a successful commit
            for name, _ in blobs:
                ftp.delete(name)
        print(f"  health inbox: {len(blobs)} upload(s), {written} day row(s) imported")
        return written
    finally:
        try:
            ftp.quit()
        except Exception:
            pass


if __name__ == "__main__":
    import_inbox()
