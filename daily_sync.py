#!/usr/bin/env python3
"""
Unattended daily pipeline: refresh token → fetch new Strava activities →
import FIT files from inbox/fit/ (fit_import.py) → fetch power streams for
newly-powered activities → rebuild + FTP-upload the static dashboard.

Designed to be run headless (e.g. by a scheduled trigger), with no server
or browser involved. Safe to re-run — every step is idempotent.

Usage:
  python3 daily_sync.py
"""
import json
import subprocess
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

from config import env

HERE          = Path(__file__).parent
DB_PATH       = HERE / "strava.db"
TOKENS_FILE   = HERE / "tokens.json"
CLIENT_ID     = env("STRAVA_CLIENT_ID", required=True)
CLIENT_SECRET = env("STRAVA_CLIENT_SECRET", required=True)

POWER_DURATIONS = [5, 10, 30, 60, 120, 180, 300, 600, 1200, 1800, 3600, 5400, 7200, 10800]


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ── Token refresh ──────────────────────────────────────────────────────────────
def get_token() -> str:
    tokens = json.loads(TOKENS_FILE.read_text())
    entry = tokens.get(CLIENT_ID)
    if not entry:
        raise RuntimeError(f"No saved token for client_id {CLIENT_ID}")
    if entry["expires_at"] < time.time() + 300:
        r = httpx.post("https://www.strava.com/oauth/token", data={
            "client_id":     CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "grant_type":    "refresh_token",
            "refresh_token": entry["refresh_token"],
        })
        r.raise_for_status()
        d = r.json()
        tokens[CLIENT_ID] = entry = {
            "access_token":  d["access_token"],
            "refresh_token": d["refresh_token"],
            "expires_at":    d["expires_at"],
        }
        TOKENS_FILE.write_text(json.dumps(tokens, indent=2))
        print("  token refreshed")
    return entry["access_token"]


def api_get(token: str, path: str, params: dict = None):
    r = httpx.get(
        f"https://www.strava.com/api/v3{path}",
        headers={"Authorization": f"Bearer {token}"},
        params=params or {},
        timeout=60,
        follow_redirects=True,
    )
    r.raise_for_status()
    return r.json()


# ── Activity upsert ───────────────────────────────────────────────────────────
def upsert_activity(conn: sqlite3.Connection, a: dict):
    conn.execute("""
        INSERT OR REPLACE INTO activities (
            id, name, sport_type, start_date, start_date_local,
            distance, moving_time, elapsed_time, total_elevation_gain,
            average_speed, max_speed, average_heartrate, max_heartrate,
            average_watts, max_watts, weighted_avg_watts, average_cadence,
            calories, kudos_count, suffer_score, achievement_count, pr_count,
            trainer, commute, description, raw_json, synced_at
        ) VALUES (
            :id,:name,:sport_type,:start_date,:start_date_local,
            :distance,:moving_time,:elapsed_time,:total_elevation_gain,
            :average_speed,:max_speed,:average_heartrate,:max_heartrate,
            :average_watts,:max_watts,:weighted_avg_watts,:average_cadence,
            :calories,:kudos_count,:suffer_score,:achievement_count,:pr_count,
            :trainer,:commute,:description,:raw_json,:synced_at
        )""", {
        "id":                   a["id"],
        "name":                 a.get("name"),
        "sport_type":           a.get("sport_type") or a.get("type"),
        "start_date":           a.get("start_date"),
        "start_date_local":     a.get("start_date_local"),
        "distance":             a.get("distance"),
        "moving_time":          a.get("moving_time"),
        "elapsed_time":         a.get("elapsed_time"),
        "total_elevation_gain": a.get("total_elevation_gain"),
        "average_speed":        a.get("average_speed"),
        "max_speed":            a.get("max_speed"),
        "average_heartrate":    a.get("average_heartrate"),
        "max_heartrate":        a.get("max_heartrate"),
        "average_watts":        a.get("average_watts"),
        "max_watts":            a.get("max_watts"),
        "weighted_avg_watts":   a.get("weighted_avg_watts"),
        "average_cadence":      a.get("average_cadence"),
        "calories":             a.get("calories") or a.get("kilojoules"),
        "kudos_count":          a.get("kudos_count"),
        "suffer_score":         a.get("suffer_score"),
        "achievement_count":    a.get("achievement_count"),
        "pr_count":             a.get("pr_count"),
        "trainer":              int(bool(a.get("trainer"))),
        "commute":              int(bool(a.get("commute"))),
        "description":          a.get("description"),
        "raw_json":             json.dumps(a),
        "synced_at":            _utcnow().isoformat(),
    })


def fetch_new_activities(conn: sqlite3.Connection, token: str) -> int:
    row = conn.execute(          # Strava rows only: FIT/TCX imports have negative ids
        "SELECT start_date FROM activities WHERE id > 0 ORDER BY start_date DESC LIMIT 1"
    ).fetchone()
    after = None
    if row:
        dt = datetime.fromisoformat(row[0].replace("Z", "+00:00"))
        after = int(dt.timestamp())

    page = total = 0
    while True:
        page += 1
        params = {"page": page, "per_page": 200}
        if after:
            params["after"] = after
        batch = api_get(token, "/athlete/activities", params)
        if not batch:
            break
        for act in batch:
            upsert_activity(conn, act)
            total += 1
        if len(batch) < 200:
            break
    conn.commit()
    return total


# ── Power streams / curve ─────────────────────────────────────────────────────
def compute_np(watts: list) -> float | None:
    n = len(watts)
    if n < 30:
        return None
    w = [x or 0.0 for x in watts]
    window = sum(w[:30])
    rolling = [window / 30]
    for i in range(30, n):
        window += w[i] - w[i - 30]
        rolling.append(window / 30)
    return round((sum(x ** 4 for x in rolling) / len(rolling)) ** 0.25, 1)


def best_avg_power(watts: list, duration_secs: int) -> float | None:
    n = len(watts)
    if n < duration_secs:
        return None
    w = [x or 0.0 for x in watts]
    window = sum(w[:duration_secs])
    best = window
    for i in range(duration_secs, n):
        window += w[i] - w[i - duration_secs]
        if window > best:
            best = window
    result = best / duration_secs
    return round(result, 1) if result > 0 else None


def fetch_power_streams(conn: sqlite3.Connection, token: str) -> int:
    rows = conn.execute("""
        SELECT a.id FROM activities a
        WHERE a.average_watts IS NOT NULL AND a.average_watts > 0
          AND NOT EXISTS (SELECT 1 FROM activity_streams s WHERE s.activity_id = a.id)
        ORDER BY a.start_date_local DESC
    """).fetchall()

    done = 0
    for (aid,) in rows:
        try:
            raw = api_get(token, f"/activities/{aid}/streams",
                          {"keys": "watts", "key_by_type": "true"})
            watts_stream = (raw or {}).get("watts", {}).get("data", [])
        except Exception as exc:
            print(f"  ! stream fetch failed for {aid}: {exc}")
            time.sleep(0.3)
            continue

        now = _utcnow().isoformat()
        conn.execute(
            "INSERT OR REPLACE INTO activity_streams VALUES (?,?,?)",
            (aid, json.dumps(watts_stream) if watts_stream else None, now)
        )
        if watts_stream:
            for dur in POWER_DURATIONS:
                w = best_avg_power(watts_stream, dur)
                if w is not None:
                    conn.execute(
                        "INSERT OR REPLACE INTO power_efforts VALUES (?,?,?)",
                        (aid, dur, w)
                    )
            np = compute_np(watts_stream)
            if np is not None:
                conn.execute(
                    "INSERT OR REPLACE INTO activity_metrics VALUES (?,?,?)",
                    (aid, np, now)
                )
        else:
            conn.execute(
                "INSERT OR IGNORE INTO power_efforts VALUES (?,?,?)",
                (aid, -1, None)
            )
        conn.commit()
        done += 1
        time.sleep(0.3)  # stay within Strava's 100 req/15 min
    return done


# ── Main ───────────────────────────────────────────────────────────────────────
def fetch_athlete_weight(conn, token: str) -> None:
    """Body weight from the Strava profile (needs the profile:read_all scope) → config.
    Used by vo2max.py when Apple Health has no weight. Never blocks the sync."""
    try:
        r = httpx.get("https://www.strava.com/api/v3/athlete",
                      headers={"Authorization": f"Bearer {token}"}, timeout=20)
        kg = r.json().get("weight") if r.status_code == 200 else None
        if isinstance(kg, (int, float)) and 30 <= kg <= 200:
            conn.execute("INSERT OR REPLACE INTO config(key,value) VALUES('strava_weight', ?)",
                         (json.dumps({"kg": round(float(kg), 1), "date": _utcnow().date().isoformat()}),))
            print(f"  Strava weight {kg:.1f} kg")
    except Exception as exc:
        print(f"  Strava weight not available: {exc}", file=sys.stderr)


def main():
    print(f"[{_utcnow().isoformat()}] daily_sync starting")

    # Apple Health days uploaded by the iOS app → strava.db (never blocks the Strava sync)
    try:
        from health_inbox import import_inbox
        import_inbox(DB_PATH)
    except Exception as exc:
        print(f"  health inbox import failed: {exc}", file=sys.stderr)

    token = get_token()

    conn = sqlite3.connect(DB_PATH)
    new_count = fetch_new_activities(conn, token)
    print(f"  {new_count} new activit{'y' if new_count == 1 else 'ies'} synced")

    # FIT files in inbox/fit/ (Garmin/Wahoo/Zwift exports) → own activities; overlaps with
    # Strava copies are paired in activity_duplicates (here and by the dedupe run below)
    try:
        import fit_import
        fit_import.sync_hook(conn)
    except Exception as exc:
        print(f"  FIT import failed: {exc}", file=sys.stderr)

    power_count = fetch_power_streams(conn, token)
    print(f"  {power_count} power stream(s) fetched")

    fetch_athlete_weight(conn, token)

    # Rides that are not the athlete's (another person on the same account: VirtualRide < 160 W avg and < 200 W best 20 min) → activity_excluded.
    # Before dedupe, so a watch recording is not hidden behind an excluded ride (exclusions.py).
    try:
        from exclusions import apply as apply_exclusions
        n_ex, n_ex_new, _ = apply_exclusions(conn)
        print(f"  {n_ex} excluded activit{'y' if n_ex == 1 else 'ies'} ({n_ex_new} new)")
    except Exception as exc:
        print(f"  exclusion rules failed: {exc}", file=sys.stderr)

    # Same session recorded by two devices (Edge + watch, Zwift + watch) → mark the copy
    try:
        from dedupe import run as dedupe_run
        n_dup, n_new, _ = dedupe_run(conn, since=None)
        print(f"  {n_dup} duplicate activit{'y' if n_dup == 1 else 'ies'} hidden ({n_new} new)")
    except Exception as exc:
        print(f"  duplicate detection failed: {exc}", file=sys.stderr)

    conn.execute(
        "INSERT OR REPLACE INTO config(key,value) VALUES('last_sync', ?)",
        (json.dumps(_utcnow().isoformat()),)
    )
    conn.commit()
    conn.close()

    print("  rebuilding + uploading static dashboard…")
    result = subprocess.run(
        [sys.executable, str(HERE / "export_static.py")],
        cwd=HERE, capture_output=True, text=True,
    )
    print(result.stdout)
    if result.returncode != 0:
        print(result.stderr, file=sys.stderr)
        sys.exit(1)

    print(f"[{_utcnow().isoformat()}] daily_sync done")


if __name__ == "__main__":
    main()
