#!/usr/bin/env python3
"""
Local sync server for the static dashboard.

Run once, leave running in the background.  Then click "Resync" in the
dashboard at braunholz.com/health/ — the button calls this server via SSE,
which fetches new Strava activities, rebuilds the HTML, and uploads it.

Usage:
  python3 sync_server.py          # default port 7384
  python3 sync_server.py --port 7385
"""
import json
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
from flask import Flask, Response, jsonify

from config import env

PORT = 7384
HERE = Path(__file__).parent

CLIENT_ID     = env("STRAVA_CLIENT_ID", required=True)
CLIENT_SECRET = env("STRAVA_CLIENT_SECRET", required=True)
TOKENS_FILE   = HERE / "tokens.json"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)

app = Flask(__name__)


@app.after_request
def add_cors(r):
    """Allow braunholz.com and localhost to call this server."""
    r.headers["Access-Control-Allow-Origin"]          = "*"
    r.headers["Access-Control-Allow-Methods"]         = "GET, OPTIONS"
    r.headers["Access-Control-Allow-Headers"]         = "Content-Type"
    r.headers["Access-Control-Allow-Private-Network"] = "true"  # Chrome PNA
    return r


# ── Token helpers ─────────────────────────────────────────────────────────────
def _load_tokens() -> dict:
    return json.loads(TOKENS_FILE.read_text()) if TOKENS_FILE.exists() else {}


def _save_tokens(t: dict):
    TOKENS_FILE.write_text(json.dumps(t, indent=2))


def get_token(client_id: str, client_secret: str) -> str | None:
    tokens = _load_tokens()
    entry  = tokens.get(client_id)
    if not entry:
        return None
    if entry["expires_at"] < time.time() + 300:
        r = httpx.post("https://www.strava.com/oauth/token", data={
            "client_id":     client_id,
            "client_secret": client_secret,
            "grant_type":    "refresh_token",
            "refresh_token": entry["refresh_token"],
        })
        r.raise_for_status()
        d = r.json()
        tokens[client_id] = entry = {
            "access_token":  d["access_token"],
            "refresh_token": d["refresh_token"],
            "expires_at":    d["expires_at"],
        }
        _save_tokens(tokens)
    return entry["access_token"]


# ── Strava activity upsert ────────────────────────────────────────────────────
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


# ── Routes ────────────────────────────────────────────────────────────────────
@app.route("/ping")
def ping():
    return jsonify({"ok": True})


@app.route("/sync")
def sync():
    """SSE stream: fetch new Strava activities → rebuild + upload dashboard."""
    def generate():
        def msg(text: str) -> str:
            return f"data: {text}\n\n"

        yield msg("⟳ Refreshing Strava token…")
        try:
            token = get_token(CLIENT_ID, CLIENT_SECRET)
        except Exception as exc:
            yield msg(f"✗ Token refresh failed: {exc}")
            yield msg("DONE_ERROR")
            return

        if not token:
            yield msg("✗ No saved token — open the local dashboard first to authorise.")
            yield msg("DONE_ERROR")
            return
        yield msg("  Token ok")

        # ── Fetch new activities ──────────────────────────────────────────────
        db_path = HERE / "strava.db"
        conn    = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row

        row = conn.execute(
            "SELECT start_date FROM activities ORDER BY start_date DESC LIMIT 1"
        ).fetchone()
        after = None
        if row:
            dt    = datetime.fromisoformat(row["start_date"].replace("Z", "+00:00"))
            after = int(dt.timestamp())
            yield msg(f"  Last known activity: {dt.strftime('%Y-%m-%d %H:%M')} UTC")

        yield msg("⟳ Fetching activities from Strava API…")
        page = total = 0
        try:
            while True:
                page += 1
                params = {"page": page, "per_page": 200}
                if after:
                    params["after"] = after
                r = httpx.get(
                    "https://www.strava.com/api/v3/athlete/activities",
                    headers={"Authorization": f"Bearer {token}"},
                    params=params, timeout=60, follow_redirects=True,
                )
                r.raise_for_status()
                batch = r.json()
                if not batch:
                    break
                for act in batch:
                    upsert_activity(conn, act)
                    total += 1
                    yield msg(
                        f"  + {act['start_date_local'][:10]}  "
                        f"{act.get('sport_type','?'):<15}  {act['name']}"
                    )
                if len(batch) < 200:
                    break
            conn.commit()
        except Exception as exc:
            yield msg(f"✗ Fetch error: {exc}")
        finally:
            conn.close()

        yield msg(f"✓ {total} new activit{'y' if total == 1 else 'ies'} saved")

        # ── Rebuild + upload ──────────────────────────────────────────────────
        yield msg("⟳ Rebuilding static dashboard…")
        proc = subprocess.Popen(
            [sys.executable, str(HERE / "export_static.py")],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        for line in proc.stdout:
            stripped = line.rstrip()
            if stripped:
                yield msg("  " + stripped)
        proc.wait()

        if proc.returncode == 0:
            yield msg("✓ Dashboard uploaded to braunholz.com/health/")
            yield msg("DONE_OK")
        else:
            yield msg(f"✗ export_static.py exited with code {proc.returncode}")
            yield msg("DONE_ERROR")

    return Response(
        generate(),
        content_type="text/event-stream",
        headers={
            "Cache-Control":   "no-cache",
            "X-Accel-Buffering": "no",   # disable nginx buffering if proxied
        },
    )


if __name__ == "__main__":
    port = PORT
    for i, arg in enumerate(sys.argv[1:]):
        if arg == "--port" and i + 2 < len(sys.argv):
            port = int(sys.argv[i + 2])

    print(f"╔══════════════════════════════════════════════════════╗")
    print(f"║  Local sync server  →  http://127.0.0.1:{port}        ║")
    print(f"║  Keep this running, then click Resync in the         ║")
    print(f"║  dashboard at braunholz.com/health/                  ║")
    print(f"╚══════════════════════════════════════════════════════╝")
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
