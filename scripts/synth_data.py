#!/usr/bin/env python3
"""Generate a SYNTHETIC athlete as a strava.db-compatible SQLite file.

  python3 scripts/synth_data.py OUT.db [--end YYYY-MM-DD] [--days 400] [--seed 7]

Used for (a) the CI smoke run of export_static.py --local, (b) the Worker model tests and
(c) seeding the staging Worker (cloud/scripts/migrate.py). It contains NO real data: every
number comes from a seeded random generator, names are generic. Real health data must never
be copied outside production (docs/DEVELOPMENT.md, "Data rules").

Same --end / --seed / --days always produce the same file (deterministic), so test fixtures
and golden outputs stay stable.
"""
import argparse
import json
import math
import random
import sqlite3
from datetime import date, datetime, timedelta, timezone

DURATIONS = [1, 5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600]

DDL = """
CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE power_efforts (activity_id INTEGER, duration INTEGER, watts REAL, PRIMARY KEY (activity_id, duration));
CREATE TABLE activity_streams (activity_id INTEGER PRIMARY KEY, watts_json TEXT, fetched_at TEXT);
CREATE TABLE activity_metrics (activity_id INTEGER PRIMARY KEY, np_watts REAL, computed_at TEXT);
CREATE TABLE health_metrics (date TEXT PRIMARY KEY, hrv_ms REAL, resting_hr REAL, sleep_hours REAL, steps INTEGER,
    source TEXT, imported_at TEXT, vo2max REAL, weight_kg REAL);
CREATE TABLE gear (id TEXT PRIMARY KEY, name TEXT, brand_name TEXT, model_name TEXT, gear_type TEXT, frame_type INTEGER,
    retired INTEGER DEFAULT 0, primary_gear INTEGER DEFAULT 0, strava_distance REAL, raw_json TEXT, synced_at TEXT);
CREATE TABLE activities (id INTEGER PRIMARY KEY, name TEXT, sport_type TEXT, start_date TEXT, start_date_local TEXT,
    distance REAL, moving_time INTEGER, elapsed_time INTEGER, total_elevation_gain REAL, average_speed REAL,
    max_speed REAL, average_heartrate REAL, max_heartrate REAL, average_watts REAL, max_watts REAL,
    weighted_avg_watts REAL, average_cadence REAL, calories REAL, kudos_count INTEGER, suffer_score REAL,
    achievement_count INTEGER, pr_count INTEGER, trainer INTEGER, commute INTEGER, description TEXT,
    raw_json TEXT, synced_at TEXT);
"""


def polyline(points):
    """Google encoded polyline (precision 5)."""
    out, plat, plon = [], 0, 0
    for lat, lon in points:
        la, lo = round(lat * 1e5), round(lon * 1e5)
        for v in (la - plat, lo - plon):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = la, lo
    return "".join(out)


def make_track(rng, n=40):
    # a wobbly loop somewhere in the open ocean-free middle of nowhere (synthetic, not a real route)
    lat0, lon0 = 48.0 + rng.random() * 0.2, 9.0 + rng.random() * 0.2
    r = 0.02 + rng.random() * 0.05
    return [(lat0 + r * math.sin(2 * math.pi * i / n) * (1 + 0.1 * rng.random()),
             lon0 + r * math.cos(2 * math.pi * i / n) * (1 + 0.1 * rng.random())) for i in range(n + 1)]


def normalized_power(w):
    if len(w) < 30:
        return sum(w) / max(len(w), 1)
    roll, s = [], sum(w[:30])
    roll.append(s / 30)
    for i in range(30, len(w)):
        s += w[i] - w[i - 30]
        roll.append(s / 30)
    return (sum(x ** 4 for x in roll) / len(roll)) ** 0.25


def best_efforts(w):
    pref = [0]
    for x in w:
        pref.append(pref[-1] + x)
    out = {}
    for d in DURATIONS:
        if d <= len(w):
            out[d] = max((pref[i + d] - pref[i]) / d for i in range(0, len(w) - d + 1, max(1, d // 10)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--end", default=date.today().isoformat())
    ap.add_argument("--days", type=int, default=400)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--streams", type=int, default=60, help="how many of the newest rides get a second-by-second watts stream")
    a = ap.parse_args()

    rng = random.Random(a.seed)
    end = date.fromisoformat(a.end)
    start = end - timedelta(days=a.days)
    stamp = datetime.combine(end, datetime.min.time(), tzinfo=timezone.utc).isoformat()

    import os
    if os.path.exists(a.out):
        os.remove(a.out)
    db = sqlite3.connect(a.out)
    db.executescript(DDL)

    ftp = 235.0
    db.execute("INSERT INTO config VALUES ('athlete', ?)", (json.dumps(
        {"id": 999000001, "firstname": "Demo", "lastname": "Athlete", "weight": 72.0, "ftp": 240}),))
    db.execute("INSERT INTO config VALUES ('last_sync', ?)", (json.dumps(stamp),))
    db.execute("INSERT INTO gear VALUES ('b900001','Demo Road Bike','Synth','Roadster 1','bike',3,0,1,?,?,?)",
               (4_200_000.0, "{}", stamp))
    db.execute("INSERT INTO gear VALUES ('b900002','Demo Gravel Bike','Synth','Gravelo 2','bike',9,0,0,?,?,?)",
               (1_100_000.0, "{}", stamp))

    aid, rides = 9_000_000_000, []
    d = start
    while d <= end:
        wd = d.weekday()
        n_rides = 0
        if wd in (1, 3):
            n_rides = 1 if rng.random() < 0.8 else 0
        elif wd in (5, 6):
            n_rides = 1 if rng.random() < 0.85 else 0
        elif wd == 2 and rng.random() < 0.3:
            n_rides = 1
        # winter: indoor, shorter; summer: outdoor, longer
        for _ in range(n_rides):
            aid += 1
            summer = 4 <= d.month <= 9
            weekend = wd >= 5
            indoor = (not summer and rng.random() < 0.6) or (not weekend and rng.random() < 0.4)
            dur = int((5400 + rng.random() * 5400) if (weekend and not indoor) else (2700 + rng.random() * 2400))
            ifac = 0.60 + rng.random() * 0.25 if dur > 5000 else 0.70 + rng.random() * 0.25
            avg_w = ftp * ifac * 0.93
            hour = 7 + rng.randrange(0, 10)
            local = datetime(d.year, d.month, d.day, hour, rng.randrange(0, 60))
            rides.append(dict(id=aid, d=d, local=local, dur=dur, indoor=indoor, avg_w=avg_w, ifac=ifac))
        d += timedelta(days=1)

    newest = {r["id"] for r in rides[-a.streams:]}
    for r in rides:
        indoor, dur = r["indoor"], r["dur"]
        sport = "VirtualRide" if indoor else "Ride"
        speed = (30.0 if indoor else 25.0 + rng.random() * 6) / 3.6 * (0.8 + 0.4 * r["ifac"])
        dist = speed * dur
        elev = 0 if indoor else dist / 1000 * (8 + rng.random() * 12)
        avg_hr = 112 + 55 * r["ifac"] + rng.random() * 6
        max_w = r["avg_w"] * (2.2 + rng.random() * 1.3)
        np_w = r["avg_w"] * (1.03 + rng.random() * 0.08)
        raw = {"device_watts": True, "weighted_average_watts": round(np_w), "gear_id": "b900002" if not indoor and r["d"].month in (3, 4, 10) else "b900001"}
        track = None if indoor else polyline(make_track(rng))
        if track:
            raw["map"] = {"summary_polyline": track}
        local, utc = r["local"], r["local"] - timedelta(hours=1)
        db.execute("""INSERT INTO activities VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
            r["id"], f"{'Zwift session' if indoor else 'Synthetic ride'} {r['id'] % 1000}", sport,
            utc.strftime("%Y-%m-%dT%H:%M:%SZ"), local.strftime("%Y-%m-%dT%H:%M:%SZ"),
            round(dist, 1), dur, dur + (0 if indoor else rng.randrange(60, 600)), round(elev, 1),
            round(speed, 2), round(speed * 1.6, 2), round(avg_hr, 1), round(avg_hr + 28, 1),
            round(r["avg_w"], 1), round(max_w, 1), round(np_w, 1), round(82 + rng.random() * 10, 1),
            round(r["avg_w"] * dur / 1000 * 1.05), rng.randrange(0, 12), round(40 + 90 * r["ifac"] * dur / 3600, 1),
            rng.randrange(0, 3), rng.randrange(0, 2), int(indoor), 0, None, json.dumps(raw), stamp))
        db.execute("INSERT INTO activity_metrics VALUES (?,?,?)", (r["id"], round(np_w, 1), stamp))
        if r["id"] in newest:
            w = [max(0, int(r["avg_w"] * (0.75 + 0.5 * abs(math.sin(i / 90.0)) + rng.gauss(0, 0.08)))) for i in range(dur)]
            db.execute("INSERT INTO activity_streams VALUES (?,?,?)", (r["id"], json.dumps(w), stamp))
            db.execute("UPDATE activity_metrics SET np_watts=? WHERE activity_id=?", (round(normalized_power(w), 1), r["id"]))
            eff = best_efforts(w)
        else:   # older rides: efforts derived from the average, no stream stored
            eff = {dd: r["avg_w"] * (1.0 + 0.9 * math.exp(-dd / 300.0)) for dd in DURATIONS if dd <= dur}
        db.executemany("INSERT INTO power_efforts VALUES (?,?,?)", [(r["id"], k, round(v, 1)) for k, v in eff.items()])

    # B85: a few runs in the last 120 days (own random stream: the rides above stay as they were), with Strava-style
    # best_efforts in raw_json (5k / 10k / half) so the run thresholds and coach.json runBest have data
    rr = random.Random(a.seed + 85)
    rd = max(start, end - timedelta(days=120))
    rid = 9_000_000
    while rd <= end:
        if rr.random() < 0.18:
            rid += 1
            km = round(5 + rr.random() * 9, 2)
            pace = 290 + rr.random() * 50                     # s/km
            dur = int(km * pace)
            local = datetime(rd.year, rd.month, rd.day, 7 + rr.randrange(0, 11), rr.randrange(0, 60))
            utc = local - timedelta(hours=1)
            hr = 140 + rr.random() * 22
            be = [{"name": "5k", "distance": 5000, "elapsed_time": int(5 * pace * (0.93 + rr.random() * 0.05)), "moving_time": int(5 * pace * 0.95)}]
            if km >= 10:
                be.append({"name": "10k", "distance": 10000, "elapsed_time": int(10 * pace * (0.96 + rr.random() * 0.04)), "moving_time": int(10 * pace * 0.97)})
            raw = {"best_efforts": be}
            db.execute("""INSERT INTO activities VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                rid, f"Synthetic run {rid % 1000}", "Run", utc.strftime("%Y-%m-%dT%H:%M:%SZ"), local.strftime("%Y-%m-%dT%H:%M:%SZ"),
                km * 1000, dur, dur + rr.randrange(0, 120), round(km * (5 + rr.random() * 10), 1),
                round(1000 / pace, 2), round(1000 / pace * 1.3, 2), round(hr, 1), round(hr + 15, 1),
                None, None, None, 84.0, None, 0, round(40 + dur / 60, 1), 0, 0, 0, 0, None, json.dumps(raw), stamp))
        rd += timedelta(days=1)

    d = start
    kg, vo2 = 72.0, 51.0
    while d <= end:
        if rng.random() < 0.92:   # a few missing days
            kg += rng.gauss(0, 0.08)
            db.execute("INSERT INTO health_metrics VALUES (?,?,?,?,?,?,?,?,?)", (
                d.isoformat(), round(62 + rng.gauss(0, 7), 1), round(51 + rng.gauss(0, 2.5), 1),
                round(7.2 + rng.gauss(0, 0.7), 2), int(9000 + rng.gauss(0, 2500)), "synthetic", stamp,
                round(vo2 + rng.gauss(0, 0.4), 1) if d.day % 9 == 0 else None, round(kg, 1)))
        d += timedelta(days=1)

    db.commit()
    n = db.execute("SELECT COUNT(*) FROM activities").fetchone()[0]
    h = db.execute("SELECT COUNT(*) FROM health_metrics").fetchone()[0]
    db.close()
    print(f"synthetic athlete written: {a.out} ({n} rides, {h} health days, {start}..{end}, seed {a.seed})")


if __name__ == "__main__":
    main()
