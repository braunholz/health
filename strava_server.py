#!/usr/bin/env python3
"""
Health Dashboard Server
Run:  python3 strava_server.py
Open: http://localhost:8765
"""
import json
import math
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from flask import Flask, jsonify, redirect, request, send_file

from config import env
from load_model import LoadModel

CLIENT_ID     = env("STRAVA_CLIENT_ID", required=True)
CLIENT_SECRET = env("STRAVA_CLIENT_SECRET", required=True)
PORT          = 8765
REDIRECT_URI  = f"http://localhost:{PORT}/callback"
DB_PATH       = Path(__file__).parent / "health.db"
HTML_PATH     = Path(__file__).parent / "dashboard.html"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)

app = Flask(__name__)

# Mutable sync state (protected by GIL for simple reads/writes)
_sync  = {"running": False, "fetched": 0, "stored": 0, "error": None}
_power = {"running": False, "total": 0, "done": 0, "error": None}

# Duration buckets for mean-maximal-power curve (seconds)
POWER_DURATIONS = [5, 10, 30, 60, 120, 180, 300, 600, 1200, 1800, 3600, 5400, 7200, 10800]


def _estimate_ftp(conn) -> float | None:
    """Current FTP from the shared load model (95% of best 20 min, last 12 months, bike only)."""
    return LoadModel(conn).ftp


def compute_np(watts: list) -> float | None:
    """Normalized Power: 30-second rolling mean → 4th-power average."""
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
    """Max rolling average over a window of `duration_secs` samples (1 Hz assumed)."""
    n = len(watts)
    if n < duration_secs:
        return None
    w = [x or 0.0 for x in watts]
    window = sum(w[:duration_secs])
    best   = window
    for i in range(duration_secs, n):
        window += w[i] - w[i - duration_secs]
        if window > best:
            best = window
    result = best / duration_secs
    return round(result, 1) if result > 0 else None


def _compute_efforts_from_stream(conn, activity_id: int, watts_stream: list):
    """Write best-avg-power efforts for all POWER_DURATIONS into power_efforts,
    and store Normalized Power in activity_metrics."""
    for dur in POWER_DURATIONS:
        w = best_avg_power(watts_stream, dur)
        if w is not None:
            conn.execute(
                "INSERT OR REPLACE INTO power_efforts VALUES (?,?,?)",
                (activity_id, dur, w)
            )
    np = compute_np(watts_stream)
    if np is not None:
        conn.execute(
            "INSERT OR REPLACE INTO activity_metrics VALUES (?,?,?)",
            (activity_id, np, _utcnow().isoformat())
        )


def _power_worker(token: str):
    _power.update({"running": True, "done": 0, "error": None})
    try:
        with db_connect() as conn:
            # Activities with power that have no cached stream yet
            rows = conn.execute("""
                SELECT a.id
                FROM activities a
                WHERE a.average_watts IS NOT NULL AND a.average_watts > 0
                  AND NOT EXISTS (
                      SELECT 1 FROM activity_streams s WHERE s.activity_id = a.id
                  )
                ORDER BY a.start_date_local DESC
            """).fetchall()

        _power["total"] = len(rows)

        for row in rows:
            aid = row["id"]
            try:
                raw = api_get(token, f"/activities/{aid}/streams",
                              {"keys": "watts", "key_by_type": "true"})
                watts_stream = (raw or {}).get("watts", {}).get("data", [])
                now = _utcnow().isoformat()
                with db_connect() as conn:
                    # Cache raw stream (null watts_json = no stream available)
                    conn.execute(
                        "INSERT OR REPLACE INTO activity_streams VALUES (?,?,?)",
                        (aid, json.dumps(watts_stream) if watts_stream else None, now)
                    )
                    if watts_stream:
                        _compute_efforts_from_stream(conn, aid, watts_stream)
                    else:
                        # Sentinel so we don't retry
                        conn.execute(
                            "INSERT OR IGNORE INTO power_efforts VALUES (?,?,?)",
                            (aid, -1, None)
                        )
            except Exception:
                pass
            _power["done"] += 1
            time.sleep(0.3)  # stay within 100 req/15 min

        cfg_set("last_power_fetch", _utcnow().isoformat())
    except Exception as e:
        _power["error"] = str(e)
    finally:
        _power["running"] = False


def _recompute_worker():
    """Recompute power_efforts from cached streams — no API calls needed."""
    _power.update({"running": True, "done": 0, "error": None})
    try:
        with db_connect() as conn:
            rows = conn.execute(
                "SELECT activity_id, watts_json FROM activity_streams WHERE watts_json IS NOT NULL"
            ).fetchall()
            _power["total"] = len(rows)
            # Clear existing efforts so we recalculate cleanly
            conn.execute("DELETE FROM power_efforts")
            conn.execute("DELETE FROM activity_metrics")

        for row in rows:
            aid    = row["activity_id"]
            watts  = json.loads(row["watts_json"])
            with db_connect() as conn:
                _compute_efforts_from_stream(conn, aid, watts)
            _power["done"] += 1

        cfg_set("last_power_fetch", _utcnow().isoformat())
    except Exception as e:
        _power["error"] = str(e)
    finally:
        _power["running"] = False


# ── Database ──────────────────────────────────────────────────────────────────

def db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def db_init():
    with db_connect() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS config (
            key   TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS power_efforts (
            activity_id INTEGER,
            duration    INTEGER,
            watts       REAL,
            PRIMARY KEY (activity_id, duration)
        );
        CREATE TABLE IF NOT EXISTS activity_streams (
            activity_id INTEGER PRIMARY KEY,
            watts_json  TEXT,        -- JSON array of per-second watts (null = no stream)
            fetched_at  TEXT
        );
        CREATE TABLE IF NOT EXISTS activity_metrics (
            activity_id INTEGER PRIMARY KEY,
            np_watts    REAL,
            computed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS health_metrics (
            date          TEXT PRIMARY KEY,   -- YYYY-MM-DD
            hrv_ms        REAL,               -- HRV SDNN in milliseconds
            resting_hr    REAL,               -- bpm
            sleep_hours   REAL,               -- hours
            steps         INTEGER,
            source        TEXT,               -- 'shortcut', 'manual', etc.
            imported_at   TEXT
        );
        CREATE TABLE IF NOT EXISTS gear (
            id              TEXT PRIMARY KEY,
            name            TEXT,
            brand_name      TEXT,
            model_name      TEXT,
            gear_type       TEXT,    -- 'bike' or 'shoe'
            frame_type      INTEGER, -- bike: 1=MTB 2=Cross 3=Road 4=TT 5=Triathlon 9=Gravel
            retired         INTEGER DEFAULT 0,
            primary_gear    INTEGER DEFAULT 0,
            strava_distance REAL,    -- total distance Strava reports (meters)
            raw_json        TEXT,
            synced_at       TEXT
        );
        CREATE TABLE IF NOT EXISTS activities (
            id                    INTEGER PRIMARY KEY,
            name                  TEXT,
            sport_type            TEXT,
            start_date            TEXT,
            start_date_local      TEXT,
            distance              REAL,
            moving_time           INTEGER,
            elapsed_time          INTEGER,
            total_elevation_gain  REAL,
            average_speed         REAL,
            max_speed             REAL,
            average_heartrate     REAL,
            max_heartrate         REAL,
            average_watts         REAL,
            max_watts             REAL,
            weighted_avg_watts    REAL,
            average_cadence       REAL,
            calories              REAL,
            kudos_count           INTEGER,
            suffer_score          REAL,
            achievement_count     INTEGER,
            pr_count              INTEGER,
            trainer               INTEGER,
            commute               INTEGER,
            description           TEXT,
            raw_json              TEXT,
            synced_at             TEXT
        );
        """)


def cfg_get(key: str, default=None):
    with db_connect() as conn:
        row = conn.execute("SELECT value FROM config WHERE key=?", (key,)).fetchone()
    return json.loads(row["value"]) if row else default


def cfg_set(key: str, value):
    with db_connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO config(key,value) VALUES(?,?)",
            (key, json.dumps(value))
        )


# ── Token management ──────────────────────────────────────────────────────────

def get_valid_token() -> str | None:
    entry = cfg_get("token")
    if not entry:
        return None
    if entry["expires_at"] < time.time() + 300:
        try:
            r = httpx.post("https://www.strava.com/oauth/token", data={
                "client_id":     CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "grant_type":    "refresh_token",
                "refresh_token": entry["refresh_token"],
            })
            r.raise_for_status()
            d = r.json()
            entry = {
                "access_token":  d["access_token"],
                "refresh_token": d["refresh_token"],
                "expires_at":    d["expires_at"],
            }
            cfg_set("token", entry)
        except Exception:
            return None
    return entry["access_token"]


# ── API ───────────────────────────────────────────────────────────────────────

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
            :id, :name, :sport_type, :start_date, :start_date_local,
            :distance, :moving_time, :elapsed_time, :total_elevation_gain,
            :average_speed, :max_speed, :average_heartrate, :max_heartrate,
            :average_watts, :max_watts, :weighted_avg_watts, :average_cadence,
            :calories, :kudos_count, :suffer_score, :achievement_count, :pr_count,
            :trainer, :commute, :description, :raw_json, :synced_at
        )
    """, {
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


def _sync_worker(token: str, full: bool):
    _sync.update({"running": True, "fetched": 0, "stored": 0, "error": None})
    try:
        after = None
        if not full:
            with db_connect() as conn:
                row = conn.execute(
                    "SELECT start_date FROM activities ORDER BY start_date DESC LIMIT 1"
                ).fetchone()
                if row and row["start_date"]:
                    dt = datetime.fromisoformat(row["start_date"].replace("Z", "+00:00"))
                    after = int(dt.timestamp())

        page = 1
        with db_connect() as conn:
            while True:
                params = {"page": page, "per_page": 200}
                if after:
                    params["after"] = after
                for attempt in range(3):
                    try:
                        batch = api_get(token, "/athlete/activities", params)
                        break
                    except (httpx.ReadTimeout, httpx.ConnectTimeout):
                        if attempt == 2:
                            raise
                        time.sleep(2)
                if not batch:
                    break
                for a in batch:
                    upsert_activity(conn, a)
                    _sync["stored"] += 1
                _sync["fetched"] += len(batch)
                if len(batch) < 200:
                    break
                page += 1

        cfg_set("last_sync", _utcnow().isoformat())
    except Exception as e:
        _sync["error"] = str(e)
    finally:
        _sync["running"] = False


# ── Routes ────────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return send_file(HTML_PATH)


@app.route("/auth")
def auth():
    url = (
        "https://www.strava.com/oauth/authorize"
        f"?client_id={CLIENT_ID}"
        f"&redirect_uri={REDIRECT_URI}"
        "&response_type=code"
        "&scope=activity:read_all,profile:read_all"
        "&approval_prompt=force"
    )
    return redirect(url)


@app.route("/callback")
def callback():
    code = request.args.get("code")
    if not code:
        return "Authorization failed — no code returned.", 400
    r = httpx.post("https://www.strava.com/oauth/token", data={
        "client_id":     CLIENT_ID,
        "client_secret": CLIENT_SECRET,
        "code":          code,
        "grant_type":    "authorization_code",
    })
    r.raise_for_status()
    d = r.json()
    cfg_set("token", {
        "access_token":  d["access_token"],
        "refresh_token": d["refresh_token"],
        "expires_at":    d["expires_at"],
    })
    athlete = d.get("athlete", {})
    cfg_set("athlete", {
        "id":        athlete.get("id"),
        "firstname": athlete.get("firstname"),
        "lastname":  athlete.get("lastname"),
        "profile":   athlete.get("profile"),
    })
    return redirect("/")


@app.route("/api/status")
def api_status():
    token   = get_valid_token()
    athlete = cfg_get("athlete")
    with db_connect() as conn:
        count        = conn.execute("SELECT COUNT(*) as n FROM activities").fetchone()["n"]
        streams_count = conn.execute("SELECT COUNT(*) as n FROM activity_streams").fetchone()["n"]
        # Last sync = later of (last time a sync attempt ran, even if nothing new
        # was found) and (last time an activity row was actually written) — so a
        # no-op sync still reads as recent instead of falling back to stale data.
        row = conn.execute("SELECT MAX(synced_at) as t FROM activities").fetchone()
        data_sync = row["t"] if row and row["t"] else None
        last_sync = max(filter(None, [cfg_get("last_sync"), data_sync]), default=None)
    return jsonify({
        "authed":            token is not None,
        "athlete":           athlete,
        "last_sync":         last_sync,
        "last_power_fetch":  cfg_get("last_power_fetch"),
        "count":             count,
        "streams_count":     streams_count,
        "sync":              dict(_sync),
        "power":             dict(_power),
    })


@app.route("/api/sync", methods=["POST"])
def api_sync():
    token = get_valid_token()
    if not token:
        return jsonify({"error": "Not authenticated"}), 401
    if _sync["running"]:
        return jsonify({"error": "Sync already running"}), 409
    body = request.get_json(silent=True) or {}
    threading.Thread(
        target=_sync_worker, args=(token, body.get("full", False)), daemon=True
    ).start()
    return jsonify({"started": True})


def _sport_clause(sports: list[str]) -> tuple[str, list]:
    """Return (sql_fragment, params) for a list of sport values."""
    sports = [s for s in sports if s and s != "all"]
    if not sports:
        return "", []
    if len(sports) == 1:
        return "sport_type = ?", sports
    ph = ",".join("?" * len(sports))
    return f"sport_type IN ({ph})", sports


@app.route("/api/activities")
def api_activities():
    sports = request.args.getlist("sport") or ["all"]
    year   = request.args.get("year", "all")
    days   = int(request.args.get("days", 0))
    limit  = int(request.args.get("limit", 5000))
    offset = int(request.args.get("offset", 0))
    search = request.args.get("q", "").strip()

    sport_sql, sport_params = _sport_clause(sports)
    where, params = [], []
    if sport_sql:
        where.append(sport_sql)
        params.extend(sport_params)
    if year != "all":
        where.append("strftime('%Y', start_date_local) = ?")
        params.append(str(year))
    if days > 0:
        where.append("date(start_date_local) >= date('now', ?)")
        params.append(f"-{days} days")
    if search:
        where.append("name LIKE ?")
        params.append(f"%{search}%")

    wc = ("WHERE " + " AND ".join(where)) if where else ""
    with db_connect() as conn:
        model = LoadModel(conn)
        rows = conn.execute(
            f"SELECT a.id,a.name,a.sport_type,a.start_date_local,a.distance,a.moving_time,"
            f"a.total_elevation_gain,a.average_heartrate,a.average_watts,a.kudos_count,"
            f"a.suffer_score,a.calories,a.average_speed,a.pr_count,a.achievement_count,"
            f"a.weighted_avg_watts,a.commute,a.raw_json,am.np_watts "
            f"FROM activities a LEFT JOIN activity_metrics am ON am.activity_id = a.id "
            f"{wc} ORDER BY a.start_date_local DESC LIMIT ? OFFSET ?",
            params + [limit, offset]
        ).fetchall()

    result = []
    for r in rows:
        d = dict(r)
        tss = model.activity(d)["tss"]
        d.pop("np_watts"); d.pop("raw_json"); d.pop("commute")
        d["tss"] = round(tss, 1) if tss is not None else None
        result.append(d)
    return jsonify(result)


@app.route("/api/stats")
def api_stats():
    sports = request.args.getlist("sport") or ["all"]
    year   = request.args.get("year", "all")
    days   = int(request.args.get("days", 0))

    sport_sql, sport_params = _sport_clause(sports)
    where, params = [], []
    if sport_sql:
        where.append(sport_sql)
        params.extend(sport_params)
    if year != "all":
        where.append("strftime('%Y', start_date_local) = ?")
        params.append(str(year))
    if days > 0:
        where.append("date(start_date_local) >= date('now', ?)")
        params.append(f"-{days} days")
    wc = ("WHERE " + " AND ".join(where)) if where else ""

    # YoY and by_year always span all years — only sport filter applies
    yoy_where, yoy_params = ([sport_sql], list(sport_params)) if sport_sql else ([], [])
    yoy_wc = ("WHERE " + " AND ".join(yoy_where)) if yoy_where else ""

    with db_connect() as conn:
        totals = conn.execute(f"""
            SELECT COUNT(*) as count,
                   COALESCE(SUM(distance),0) as distance,
                   COALESCE(SUM(moving_time),0) as moving_time,
                   COALESCE(SUM(total_elevation_gain),0) as elevation,
                   COALESCE(SUM(kudos_count),0) as kudos,
                   COALESCE(SUM(calories),0) as calories
            FROM activities {wc}
        """, params).fetchone()

        by_sport = conn.execute(f"""
            SELECT sport_type,
                   COUNT(*) as count,
                   COALESCE(SUM(distance),0) as distance,
                   COALESCE(SUM(moving_time),0) as moving_time,
                   COALESCE(SUM(total_elevation_gain),0) as elevation
            FROM activities {wc}
            GROUP BY sport_type ORDER BY count DESC
        """, params).fetchall()

        by_week = conn.execute(f"""
            SELECT strftime('%Y-W%W', start_date_local) as period,
                   sport_type,
                   COALESCE(SUM(distance),0) as distance,
                   COUNT(*) as count,
                   COALESCE(SUM(total_elevation_gain),0) as elevation,
                   COALESCE(SUM(moving_time),0) as moving_time
            FROM activities {wc}
            GROUP BY period, sport_type ORDER BY period
        """, params).fetchall()

        by_month = conn.execute(f"""
            SELECT strftime('%Y-%m', start_date_local) as period,
                   sport_type,
                   COALESCE(SUM(distance),0) as distance,
                   COUNT(*) as count,
                   COALESCE(SUM(total_elevation_gain),0) as elevation,
                   COALESCE(SUM(moving_time),0) as moving_time
            FROM activities {wc}
            GROUP BY period, sport_type ORDER BY period
        """, params).fetchall()

        by_year = conn.execute(f"""
            SELECT strftime('%Y', start_date_local) as period,
                   sport_type,
                   COALESCE(SUM(distance),0) as distance,
                   COUNT(*) as count,
                   COALESCE(SUM(total_elevation_gain),0) as elevation,
                   COALESCE(SUM(moving_time),0) as moving_time
            FROM activities {yoy_wc}
            GROUP BY period, sport_type ORDER BY period
        """, yoy_params).fetchall()

        yoy = conn.execute(f"""
            SELECT strftime('%Y', start_date_local) as year,
                   CAST(strftime('%m', start_date_local) AS INTEGER) as month,
                   COALESCE(SUM(distance),0) as distance,
                   COUNT(*) as count
            FROM activities {yoy_wc}
            GROUP BY year, month ORDER BY year, month
        """, yoy_params).fetchall()

        sports = conn.execute(
            "SELECT DISTINCT sport_type FROM activities "
            "WHERE sport_type IS NOT NULL ORDER BY sport_type"
        ).fetchall()
        years = conn.execute(
            "SELECT DISTINCT strftime('%Y', start_date_local) as y "
            "FROM activities WHERE start_date_local IS NOT NULL ORDER BY y DESC"
        ).fetchall()

        cur_month = _utcnow().strftime("%Y-%m")
        by_day_parts = ([sport_sql] if sport_sql else []) + [
            "strftime('%Y-%m', start_date_local) = ?"
        ]
        by_day_params = (list(sport_params) if sport_sql else []) + [cur_month]
        by_day = conn.execute(
            "SELECT date(start_date_local) as period, sport_type,"
            " COALESCE(SUM(distance),0) as distance, COUNT(*) as count,"
            " COALESCE(SUM(total_elevation_gain),0) as elevation,"
            " COALESCE(SUM(moving_time),0) as moving_time"
            f" FROM activities WHERE {' AND '.join(by_day_parts)}"
            " GROUP BY period, sport_type ORDER BY period",
            by_day_params,
        ).fetchall()

    return jsonify({
        "totals":   dict(totals),
        "by_sport": [dict(r) for r in by_sport],
        "by_day":   [dict(r) for r in by_day],
        "by_week":  [dict(r) for r in by_week],
        "by_month": [dict(r) for r in by_month],
        "by_year":  [dict(r) for r in by_year],
        "yoy":      [dict(r) for r in yoy],
        "sports":   [r["sport_type"] for r in sports],
        "years":    [r["y"] for r in years],
    })


@app.route("/api/recompute_power", methods=["POST"])
def api_recompute_power():
    if _power["running"]:
        return jsonify({"error": "Already running"}), 409
    threading.Thread(target=_recompute_worker, daemon=True).start()
    return jsonify({"started": True})


@app.route("/api/fetch_power", methods=["POST"])
def api_fetch_power():
    token = get_valid_token()
    if not token:
        return jsonify({"error": "Not authenticated"}), 401
    if _power["running"]:
        return jsonify({"error": "Already running"}), 409
    threading.Thread(target=_power_worker, args=(token,), daemon=True).start()
    return jsonify({"started": True})


@app.route("/api/power_curve")
def api_power_curve():
    sports = request.args.getlist('sport')
    year   = request.args.get('year', 'all')

    with db_connect() as conn:
        has_data = conn.execute(
            "SELECT 1 FROM power_efforts WHERE duration > 0 AND watts IS NOT NULL LIMIT 1"
        ).fetchone()

        if not has_data:
            return jsonify({"curves": {}, "ready": False})

        where  = ["pe.duration > 0", "pe.watts IS NOT NULL"]
        params: list = []
        if sports and sports != ['all']:
            where.append(f"a.sport_type IN ({','.join('?'*len(sports))})")
            params.extend(sports)
        if year and year != 'all':
            where.append("strftime('%Y', a.start_date_local) = ?")
            params.append(year)

        rows = conn.execute(f"""
            SELECT strftime('%Y', a.start_date_local) as year,
                   pe.duration, MAX(pe.watts) as watts,
                   pe.activity_id as id, a.name as name,
                   substr(a.start_date_local, 1, 10) as date
            FROM power_efforts pe
            JOIN activities a ON a.id = pe.activity_id
            WHERE {' AND '.join(where)}
            GROUP BY year, pe.duration
            ORDER BY year, pe.duration
        """, params).fetchall()

    curves: dict[str, list] = {}
    for r in rows:
        yr = r["year"]
        curves.setdefault(yr, []).append({"duration": r["duration"], "watts": r["watts"],
                                          "id": r["id"], "name": r["name"], "date": r["date"]})

    return jsonify({"curves": curves, "ready": True})


@app.route("/api/sync_gear", methods=["POST"])
def api_sync_gear():
    token = get_valid_token()
    if not token:
        return jsonify({"error": "Not authenticated"}), 401

    # Collect gear IDs from all synced activities (no extra scope needed)
    with db_connect() as conn:
        rows = conn.execute(
            "SELECT DISTINCT json_extract(raw_json, '$.gear_id') as gid "
            "FROM activities WHERE raw_json IS NOT NULL"
        ).fetchall()
    gear_ids = [r["gid"] for r in rows if r["gid"]]

    now    = _utcnow().isoformat()
    synced = 0
    with db_connect() as conn:
        for gid in gear_ids:
            try:
                d = api_get(token, f"/gear/{gid}")
            except Exception:
                continue
            # 'b' prefix = bike, 'g' prefix = shoe
            gear_type = "bike" if gid.startswith("b") else "shoe"
            conn.execute("""
                INSERT OR REPLACE INTO gear
                  (id, name, brand_name, model_name, gear_type, frame_type,
                   retired, primary_gear, strava_distance, raw_json, synced_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)
            """, (
                gid,
                d.get("name") or d.get("nickname"),
                d.get("brand_name"),
                d.get("model_name"),
                gear_type,
                d.get("frame_type"),
                int(d.get("retired") or False),
                int(d.get("primary") or False),
                d.get("distance"),
                json.dumps(d),
                now,
            ))
            synced += 1
            time.sleep(0.15)  # stay within rate limit

    return jsonify({"synced": synced})


@app.route("/api/gear")
def api_gear():
    with db_connect() as conn:
        gear_rows = conn.execute(
            "SELECT * FROM gear ORDER BY retired, gear_type, name"
        ).fetchall()

        result = []
        for g in gear_rows:
            gid = g["id"]

            totals = conn.execute("""
                SELECT COUNT(*) as count,
                       COALESCE(SUM(distance), 0) as distance,
                       COALESCE(SUM(moving_time), 0) as moving_time,
                       COALESCE(SUM(total_elevation_gain), 0) as elevation,
                       MIN(start_date_local) as first_used,
                       MAX(start_date_local) as last_used
                FROM activities
                WHERE json_extract(raw_json, '$.gear_id') = ?
            """, (gid,)).fetchone()

            monthly = conn.execute("""
                SELECT strftime('%Y-%m', start_date_local) as month,
                       COALESCE(SUM(distance), 0) as distance,
                       COUNT(*) as count
                FROM activities
                WHERE json_extract(raw_json, '$.gear_id') = ?
                GROUP BY month ORDER BY month
            """, (gid,)).fetchall()

            result.append({
                **dict(g),
                "activity_count":   totals["count"],
                "tracked_distance": totals["distance"],
                "moving_time":      totals["moving_time"],
                "elevation":        totals["elevation"],
                "first_used":       totals["first_used"],
                "last_used":        totals["last_used"],
                "monthly":          [dict(r) for r in monthly],
            })

    return jsonify(result)


@app.route("/api/health_import", methods=["POST"])
def api_health_import():
    """Receive daily health metrics from iOS Shortcut."""
    body = request.get_json(silent=True)
    if not body:
        return jsonify({"error": "No JSON body"}), 400

    date = body.get("date")
    if not date:
        date = _utcnow().date().isoformat()
    # Strip any time component if date came through as full ISO string
    date = str(date)[:10]

    # HRV: iOS HealthKit sends raw nanoseconds via Shortcuts variable.
    # Detect by magnitude and convert to milliseconds.
    hrv_raw = body.get("hrv")
    hrv_ms = None
    if hrv_raw is not None:
        hrv_raw = float(hrv_raw)
        if hrv_raw > 1e9:          # nanoseconds → seconds → ms
            hrv_ms = round(hrv_raw / 1e9 * 1000, 3)
        elif hrv_raw > 1e6:        # microseconds → ms
            hrv_ms = round(hrv_raw / 1e6 * 1000, 3)
        elif hrv_raw < 1:          # already in seconds → ms
            hrv_ms = round(hrv_raw * 1000, 3)
        else:                      # already ms
            hrv_ms = round(hrv_raw, 3)

    # Sleep: if value > 300 assume raw seconds, convert to hours
    sleep_raw = body.get("sleep_hours")
    sleep_hours = None
    if sleep_raw is not None:
        sleep_raw = float(sleep_raw)
        if sleep_raw > 300:
            sleep_hours = round(sleep_raw / 3600, 2)
        elif sleep_raw > 0:
            sleep_hours = round(sleep_raw, 2)

    with db_connect() as conn:
        conn.execute("""
            INSERT OR REPLACE INTO health_metrics
              (date, hrv_ms, resting_hr, sleep_hours, steps, source, imported_at)
            VALUES (?,?,?,?,?,?,?)
        """, (
            date,
            hrv_ms,
            body.get("resting_hr"),
            sleep_hours,
            body.get("steps"),
            body.get("source", "shortcut"),
            _utcnow().isoformat(),
        ))

    return jsonify({"ok": True, "date": date, "hrv_ms": hrv_ms, "sleep_hours": sleep_hours})


@app.route("/api/health")
def api_health():
    days = int(request.args.get("days", 365))
    end_date   = _utcnow().date()
    start_date = end_date - timedelta(days=days)
    with db_connect() as conn:
        rows = conn.execute("""
            SELECT date, hrv_ms, resting_hr, sleep_hours, steps
            FROM health_metrics
            WHERE date >= ? AND date <= ?
            ORDER BY date
        """, (start_date.isoformat(), end_date.isoformat())).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route("/api/pmc")
def api_pmc():
    days = int(request.args.get("days", 365))
    ftp_override = request.args.get("ftp")

    # Shared load model (load_model.py): same TSS as the static export
    with db_connect() as conn:
        model = LoadModel(conn, ftp_override)
        ftp = model.ftp
        daily_tss, _ = model.daily(conn)

    end_date   = _utcnow().date()
    start_date = end_date - timedelta(days=days)

    # Warm-up CTL/ATL from 90 days before the display window
    all_data_dates = sorted(daily_tss.keys())
    if all_data_dates:
        earliest = min(
            datetime.fromisoformat(all_data_dates[0]).date(),
            start_date - timedelta(days=90)
        )
    else:
        earliest = start_date - timedelta(days=90)

    ctl_k = 1 - math.exp(-1 / 42)
    atl_k = 1 - math.exp(-1 / 7)
    ctl = atl = 0.0

    result_dates, result_tss, result_ctl, result_atl, result_tsb = [], [], [], [], []

    d = earliest
    while d <= end_date:
        ds  = d.isoformat()
        tss = daily_tss.get(ds, 0.0)
        ctl = ctl + ctl_k * (tss - ctl)
        atl = atl + atl_k * (tss - atl)
        tsb = ctl - atl
        if d >= start_date:
            result_dates.append(ds)
            result_tss.append(round(tss, 1))
            result_ctl.append(round(ctl, 1))
            result_atl.append(round(atl, 1))
            result_tsb.append(round(tsb, 1))
        d += timedelta(days=1)

    # Fetch health metrics for the display window
    with db_connect() as conn:
        health_rows = conn.execute("""
            SELECT date, hrv_ms, resting_hr, sleep_hours
            FROM health_metrics
            WHERE date >= ? AND date <= ?
            ORDER BY date
        """, (start_date.isoformat(), end_date.isoformat())).fetchall()

    health_by_date = {r["date"]: dict(r) for r in health_rows}

    # Build HRV 30-day rolling average for readiness calculation
    hrv_values = {r["date"]: r["hrv_ms"] for r in health_rows if r["hrv_ms"]}
    hrv_baseline = {}  # 30-day rolling median per date
    sorted_hrv_dates = sorted(hrv_values.keys())
    for i, ds in enumerate(sorted_hrv_dates):
        window = [hrv_values[d] for d in sorted_hrv_dates[max(0, i-29):i+1]]
        hrv_baseline[ds] = sorted(window)[len(window) // 2]  # median

    result_hrv, result_rhr, result_sleep, result_readiness = [], [], [], []
    for ds in result_dates:
        h = health_by_date.get(ds, {})
        hrv  = h.get("hrv_ms")
        rhr  = h.get("resting_hr")
        slp  = h.get("sleep_hours")
        result_hrv.append(hrv)
        result_rhr.append(rhr)
        result_sleep.append(slp)

        # Readiness 0-100: HRV vs baseline (60%) + sleep score (40%)
        readiness = None
        if hrv and ds in hrv_baseline and hrv_baseline[ds] > 0:
            hrv_score = min(100, max(0, 50 + (hrv - hrv_baseline[ds]) / hrv_baseline[ds] * 150))
            sleep_score = min(100, max(0, (slp or 0) / 8 * 100)) if slp else 50
            readiness = round(hrv_score * 0.6 + sleep_score * 0.4, 1)
        result_readiness.append(readiness)

    return jsonify({
        "ftp":       ftp,
        "dates":     result_dates,
        "tss":       result_tss,
        "ctl":       result_ctl,
        "atl":       result_atl,
        "tsb":       result_tsb,
        "hrv":       result_hrv,
        "rhr":       result_rhr,
        "sleep":     result_sleep,
        "readiness": result_readiness,
    })


if __name__ == "__main__":
    db_init()
    print(f"\n  Health Dashboard → http://localhost:{PORT}\n")
    app.run(host="0.0.0.0", port=PORT, debug=False)
