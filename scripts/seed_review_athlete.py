#!/usr/bin/env python3
"""Seed (or refresh) the synthetic App Review athlete "review" on a Worker (B107). No real data, ever (CLAUDE.md rule 8).

  ADMIN_TOKEN=... python3 scripts/seed_review_athlete.py https://<worker host> [--today YYYY-MM-DD] [--seed 107] [--dry-run]

Credential: the Worker's ADMIN_TOKEN (env ADMIN_TOKEN, else cloud/.secrets/admin_token). Only the admin routes can address another athlete
(`?athlete=review`); the app's upload token and a user session only reach their own athlete. Target staging or production, one at a time.

What it does (idempotent: every run replaces the athlete's data, so the plan always looks current; re-run before each submission and
whenever the demo is older than about two weeks):
  1. scripts/synth_data.py builds ~16 weeks (112 days) of rides and runs ending today (activities, power efforts, streams, gear).
     Those tables go to POST /admin/import?athlete=review with truncate (mirror), like cloud/scripts/migrate.py.
  2. Apple Health days (HRV, resting HR, sleep with stages, steps, weight, VO2max) go through POST /admin/ingest/health?athlete=review,
     the same route the iOS app uploads to.
  3. Coach feedback through /admin/ingest/feedback: an A race (gravel, about 10 weeks out), a strength profile, sport and focus settings.
  4. POST /admin/rebuild?athlete=review.
The cron does NOT move the data forward (a weekly shift is not worth the code): re-seed manually before each submission.
"""
import argparse
import json
import os
import random
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ATHLETE = "review"
DAYS = 112                      # 16 weeks
RACE_IN_DAYS = 70               # about 10 weeks out, moved to the following Saturday
TABLES = ["config", "gear", "activities", "activity_metrics", "power_efforts", "activity_streams", "coach_feedback", "health_metrics"]
SKIP_ROWS = {"health_metrics"}  # emptied here, refilled through the real ingest route (step 2)
MAX_BYTES = 1_500_000


def health_days(today, seed):
    """16 weeks of Apple-Health-like days with sleep stages. Deterministic for (today, seed)."""
    rng = random.Random(seed)
    out, kg = [], 72.0
    for i in range(DAYS, -1, -1):
        d = today - timedelta(days=i)
        if rng.random() > 0.94:                      # a few days without a watch
            continue
        kg += rng.gauss(0, 0.07)
        total = max(5.0, 7.3 + rng.gauss(0, 0.6))    # hours asleep
        asleep = total * 60
        deep, rem = asleep * (0.16 + rng.gauss(0, 0.02)), asleep * (0.21 + rng.gauss(0, 0.02))
        core = asleep - deep - rem
        onset = -int(rng.gauss(55, 25))              # minutes before midnight of the wake-up date
        awake = int(rng.uniform(12, 40))
        row = {
            "date": d.isoformat(), "hrv_ms": round(62 + rng.gauss(0, 6), 1), "resting_hr": round(50 + rng.gauss(0, 2), 1),
            "sleep_hours": round(total, 2), "steps": int(max(1500, 9000 + rng.gauss(0, 2500))), "weight_kg": round(kg, 1),
            "sleep_core_min": round(core), "sleep_deep_min": round(deep), "sleep_rem_min": round(rem), "sleep_awake_min": awake,
            "sleep_inbed_min": round(asleep + awake), "sleep_awakenings": rng.randrange(0, 5),
            "sleep_onset_min": onset, "sleep_wake_min": onset + round(asleep + awake),
            "resp_rate": round(14 + rng.gauss(0, 0.6), 1), "spo2_pct": round(min(100, 96.5 + rng.gauss(0, 0.8)), 1),
            "wrist_temp_c": round(35.6 + rng.gauss(0, 0.25), 2), "hrv_night_ms": round(66 + rng.gauss(0, 7), 1),
            "hr_night_min": round(46 + rng.gauss(0, 2), 1),
        }
        if d.day % 4 == 0:
            row["vo2max"] = round(52 + (DAYS - i) / DAYS * 1.2 + rng.gauss(0, 0.3), 1)
        out.append(row)
    return out


def feedback_entries(today):
    created = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    race = today + timedelta(days=RACE_IN_DAYS)
    race += timedelta(days=(5 - race.weekday()) % 7)         # the Saturday on or after
    return [
        {"id": "review-race-a", "type": "event", "created": created, "date": race.isoformat(), "name": "Demo Gravel Classic",
         "priority": "A", "value": "A", "sport": "gravel", "distance_km": 110, "elevation_m": 1500, "duration_h": 4.5},
        {"id": "review-strength", "type": "strength", "created": created, "strength": {
            "where": "both", "gym": False, "gymDays": [], "equip": ["mat", "band", "dumbbells", "kettlebell"], "dbMax": 20,
            "dbKind": "adjustable", "kbKg": [12, 16], "minutes": 30, "focus": ["core", "resilience"], "exp": "some", "days": [2, 4], "skip": []}},
        {"id": "review-sport", "type": "sport", "created": created, "value": "cycling"},
        {"id": "review-focus", "type": "focus", "created": created, "value": "performance"},
    ]


def synth_db(path, today, seed):
    subprocess.run([sys.executable, str(ROOT / "scripts" / "synth_data.py"), path, "--end", today.isoformat(), "--days", str(DAYS), "--seed", str(seed)],
                   check=True, stdout=subprocess.DEVNULL)


EMPTY_COLS = {"coach_feedback": ["id"], "health_metrics": ["date"]}   # tables the synthetic db lacks / skips: emptied by an empty truncating import


def table_batches(conn, t, have):
    if t in SKIP_ROWS or t not in have:
        yield EMPTY_COLS.get(t, ["rowid"]), []
        return
    cols = [r[1] for r in conn.execute(f"PRAGMA table_info({t})")]
    batch, size = [], 0
    for row in conn.execute(f"SELECT {','.join(cols)} FROM {t}" + (" WHERE key NOT IN ('token')" if t == "config" else "")):
        row = list(row)
        sz = sum(len(v) if isinstance(v, str) else 8 for v in row) + 16
        if batch and size + sz > MAX_BYTES:
            yield cols, batch
            batch, size = [], 0
        batch.append(row); size += sz
    yield cols, batch


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("base")
    ap.add_argument("--today", default=None, help="YYYY-MM-DD (default: today, Europe/Berlin is close enough)")
    ap.add_argument("--seed", type=int, default=107)
    ap.add_argument("--dry-run", action="store_true", help="build the data and print what would be sent; no network")
    a = ap.parse_args()
    today = date.fromisoformat(a.today) if a.today else date.today()
    base = a.base.rstrip("/")
    admin = ""
    if not a.dry_run:
        admin = (os.environ.get("ADMIN_TOKEN") or (ROOT / "cloud" / ".secrets" / "admin_token").read_text()).strip()

    def post(path, obj, tries=4):
        if a.dry_run:
            return {"ok": True, "dry_run": True}
        data = json.dumps(obj).encode()
        for i in range(tries):
            try:
                req = urllib.request.Request(f"{base}{path}{'&' if '?' in path else '?'}athlete={ATHLETE}", data=data, method="POST", headers={
                    "Authorization": f"Bearer {admin}", "Content-Type": "application/json", "User-Agent": "pacivo-review-seed"})
                with urllib.request.urlopen(req, timeout=120) as r:
                    return json.loads(r.read())
            except Exception as e:
                if i == tries - 1:
                    raise
                print(f"  retry {path}: {e}")
                time.sleep(2 * (i + 1))

    with tempfile.TemporaryDirectory() as tmp:
        db = os.path.join(tmp, "review.db")
        synth_db(db, today, a.seed)
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        have = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for t in TABLES:
            n = 0
            for cols, batch in table_batches(conn, t, have):
                post("/admin/import", {"table": t, "columns": cols, "rows": batch, "truncate": n == 0})
                n += len(batch)
            print(f"  {t}: {n} rows")
        conn.close()

    days = health_days(today, a.seed + 1)
    for i in range(0, len(days), 40):
        post("/admin/ingest/health", {"days": days[i:i + 40], "source": "review-seed"})
    print(f"  health days: {len(days)}")
    fb = feedback_entries(today)
    print("  feedback:", post("/admin/ingest/feedback", {"entries": fb}))
    print("rebuild:", json.dumps(post("/admin/rebuild", {"now": datetime.now(timezone.utc).isoformat()}))[:300])
    print(f"seeded athlete '{ATHLETE}' on {base}{' (dry run)' if a.dry_run else ''}; A race {fb[0]['date']}")


if __name__ == "__main__":
    main()
