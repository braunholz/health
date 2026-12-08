"""Power tab (B77): mean-maximal power (MMP) per ride on a dense duration grid, cached in table power_mmp,
and the power.json app file. Port of cloud/src/model/power_mmp.js (same grid, rounding and order; keep both in step).

  power_mmp(activity_id, after_kj, duration, watts)
    after_kj 0: best average power of the whole ride for each duration of MMP_DURS
    after_kj 1000/2000/3000: the same for KJ_DURS, counted only after that much work was done (durability)
    duration 0 (after_kj 0): marker row, watts = MMP_VER. A ride without usable watts has only the marker.
"""
import json
import math
import os
from datetime import date, timedelta
from itertools import accumulate
from operator import sub

from activity_filters import not_hidden_sql, not_power_sql
from merge_activities import part_ids

MMP_DURS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50, 60, 75, 90, 120, 150, 180, 240, 300, 360, 420, 480, 600, 720,
            900, 1200, 1500, 1800, 2400, 2700, 3600, 4500, 5400, 7200, 9000, 10800, 12600, 14400, 16200, 18000]
KJ_LEVELS = [1000, 2000, 3000]
KJ_DURS = [60, 300, 1200]
MMP_VER = 1
MMP_CAP = 150
BIKE = ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide")
DDL = """CREATE TABLE IF NOT EXISTS power_mmp (activity_id INTEGER NOT NULL, after_kj INTEGER NOT NULL DEFAULT 0,
    duration INTEGER NOT NULL, watts REAL, PRIMARY KEY (activity_id, after_kj, duration))"""


def _half(x):
    return math.floor(x + 0.5)


def prefix(watts):
    return list(accumulate((float(v) if v and v > 0 else 0.0 for v in watts), initial=0.0))


def _best(P, d, start=0):
    n = len(P) - 1
    if n - start < d:
        return None
    b = max(map(sub, P[start + d:], P[start:n - d + 1]))
    w = _half(b / d)
    return w if w > 0 else None


def mmp(watts, durs=MMP_DURS):
    P = prefix(watts)
    return [_best(P, d) for d in durs]


def durability(watts):
    P = prefix(watts)
    out = {}
    for kj in KJ_LEVELS:
        i = next((j for j, s in enumerate(P) if s >= kj * 1000), None)
        if i is None:
            break
        row = [_best(P, d, i) for d in KJ_DURS]
        if any(x is not None for x in row):
            out[kj] = row
    return out


def store_mmp(conn, aid, watts):
    conn.execute("DELETE FROM power_mmp WHERE activity_id = ?", (aid,))
    if watts:
        for d, w in zip(MMP_DURS, mmp(watts)):
            if w is not None:
                conn.execute("INSERT INTO power_mmp VALUES (?,?,?,?)", (aid, 0, d, w))
        for kj, row in durability(watts).items():
            for d, w in zip(KJ_DURS, row):
                if w is not None:
                    conn.execute("INSERT INTO power_mmp VALUES (?,?,?,?)", (aid, kj, d, w))
    conn.execute("INSERT INTO power_mmp VALUES (?,?,?,?)", (aid, 0, 0, MMP_VER))


def fill_power_mmp(conn, cap=MMP_CAP):
    conn.execute(DDL)
    ph = ",".join("?" * len(BIKE))
    todo = [r[0] for r in conn.execute(f"""
        SELECT s.activity_id FROM activity_streams s JOIN activities a ON a.id = s.activity_id
        WHERE s.watts_json IS NOT NULL AND a.sport_type IN ({ph})
          AND NOT EXISTS (SELECT 1 FROM power_mmp p WHERE p.activity_id = s.activity_id AND p.after_kj = 0 AND p.duration = 0 AND p.watts = ?)
        ORDER BY a.start_date_local DESC, a.id LIMIT ?""", (*BIKE, MMP_VER, cap)).fetchall()]
    for aid in todo:
        try:
            w = json.loads(conn.execute("SELECT watts_json FROM activity_streams WHERE activity_id = ?", (aid,)).fetchone()[0])
        except (TypeError, ValueError):
            w = None
        store_mmp(conn, aid, w if isinstance(w, list) else None)
    conn.commit()
    return len(todo)


def _weights(conn, env_weight):
    cols = {r[1] for r in conn.execute("PRAGMA table_info(health_metrics)")}
    series = [[r[0], r[1]] for r in conn.execute(
        "SELECT date, weight_kg FROM health_metrics WHERE weight_kg BETWEEN 30 AND 200 ORDER BY date")] if "weight_kg" in cols else []
    fallback, source = None, ("health" if series else None)
    row = conn.execute("SELECT value FROM config WHERE key = 'strava_weight'").fetchone()
    if row:
        try:
            v = float(json.loads(row[0])["kg"])
            if 30 <= v <= 200:
                fallback = v
        except (TypeError, ValueError, KeyError):
            pass
    if fallback is not None:
        source = source or "strava"
    elif env_weight:
        fallback, source = env_weight, source or "settings"
    return {"series": series, "fallback": fallback, "source": source}


def build_power(conn, today, env_weight=None, cap=MMP_CAP):
    """power.json (see power_mmp.js buildPower)."""
    if env_weight is None:
        try:
            env_weight = float(os.environ.get("BODY_WEIGHT_KG") or 0) or None
        except ValueError:
            env_weight = None
    filled = fill_power_mmp(conn, cap)
    parts = part_ids(conn)
    ph = ",".join("?" * len(BIKE))
    acts = {}
    for r in conn.execute(f"""
        SELECT a.id, substr(a.start_date_local, 1, 10), a.name, a.sport_type, a.trainer, a.moving_time, a.average_watts,
               (CASE WHEN json_valid(a.raw_json) THEN json_extract(a.raw_json, '$.kilojoules') END)
        FROM activities a
        WHERE a.sport_type IN ({ph}) AND EXISTS (SELECT 1 FROM power_mmp p WHERE p.activity_id = a.id AND p.duration > 0){not_power_sql(conn)}
        ORDER BY a.start_date_local, a.id""", BIKE):
        aid, date, name, sport, trainer, mt, aw, kj = r
        kj = float(kj) if kj is not None else ((aw * mt) / 1000 if aw and mt else None)
        acts[aid] = {"id": aid, "date": date, "name": name or "", "sport": sport,
                     "indoor": bool(trainer) or sport == "VirtualRide", "kj": _half(kj) if kj is not None and kj > 0 else None,
                     "mt": mt or 0, "p": [None] * len(MMP_DURS), "k": [None] * len(KJ_LEVELS)}
    di = {d: i for i, d in enumerate(MMP_DURS)}
    ki = {d: i for i, d in enumerate(KJ_DURS)}
    li = {k: i for i, k in enumerate(KJ_LEVELS)}
    for aid, kj, d, w in conn.execute(
            "SELECT activity_id, after_kj, duration, watts FROM power_mmp WHERE duration > 0 AND watts IS NOT NULL"):
        a = acts.get(aid)
        if not a:
            continue
        if kj == 0:
            if d in di:
                a["p"][di[d]] = w
        elif kj in li and d in ki:
            L = li[kj]
            if a["k"][L] is None:
                a["k"][L] = [None] * len(KJ_DURS)
            a["k"][L][ki[d]] = w

    def mx(x, y):
        return y if y is not None and (x is None or y > x) else x

    for pid, par in parts.items():
        a, p = acts.get(pid), acts.get(par)
        if not a:
            continue
        del acts[pid]
        if not p:
            acts[par] = {**a, "id": par}
            continue
        p["p"] = [mx(x, y) for x, y in zip(p["p"], a["p"])]
        p["k"] = [(([mx(x, y) for x, y in zip(row, a["k"][L])] if row else a["k"][L]) if a["k"][L] else row)
                  for L, row in enumerate(p["k"])]
        if a["kj"] is not None:
            p["kj"] = (p["kj"] or 0) + a["kj"]
        p["mt"] += a["mt"]
    out = []
    for a in sorted(acts.values(), key=lambda x: (x["date"], x["id"])):
        n = len(a["p"])
        while n > 0 and a["p"][n - 1] is None:
            n -= 1
        if not n:
            continue
        o = {"id": a["id"], "date": a["date"], "name": a["name"], "sport": a["sport"], "indoor": a["indoor"],
             "kj": a["kj"], "mt": a["mt"], "p": a["p"][:n]}
        if any(a["k"]):
            o["k"] = a["k"]
        out.append(o)
    return {"version": 1, "generated": today, "durations": MMP_DURS, "kj_levels": KJ_LEVELS, "kj_durations": KJ_DURS,
            "activities": out, "weight": _weights(conn, env_weight)}, filled


# B78: the compact durability summary for coach.json (`durab`): one row per ride of the last DURAB_DAYS days,
# [date, kj, best 5 min, best 20 min, best 5 min after 2000 kJ, best 20 min after 2000 kJ] (None where missing).
# Port of cloud/src/model/power_mmp.js coachDurability.
DURAB_DAYS = 180


def coach_durability(power):
    today = power["generated"]
    start = (date.fromisoformat(today) - timedelta(days=DURAB_DAYS - 1)).isoformat()
    i5, i20, L = MMP_DURS.index(300), MMP_DURS.index(1200), KJ_LEVELS.index(2000)
    j5, j20 = KJ_DURS.index(300), KJ_DURS.index(1200)

    def at(p, i):
        return p[i] if i < len(p) else None

    rows = []
    for a in power["activities"]:
        if not (start <= a["date"] <= today):
            continue
        k = a["k"][L] if a.get("k") else None
        rows.append([a["date"], a["kj"], at(a["p"], i5), at(a["p"], i20),
                     k[j5] if k else None, k[j20] if k else None])
    return {"v": 1, "days": DURAB_DAYS, "rows": rows}


# Session formats (variety): the 90-day bests for 1, 5 and 20 min for coach.json (`peaks`); the engine compares them with
# FTP to find the limiter. Derived from power.json, nothing new is stored. Port of cloud/src/model/power_mmp.js coachPeaks.
PEAKS_DAYS = 90


def coach_peaks(power):
    today = power["generated"]
    start = (date.fromisoformat(today) - timedelta(days=PEAKS_DAYS - 1)).isoformat()
    acts = [a for a in power["activities"] if start <= a["date"] <= today]

    def best(d):
        i, m = MMP_DURS.index(d), None
        for a in acts:
            w = a["p"][i] if i < len(a["p"]) else None
            if w is not None and (m is None or w > m):
                m = w
        return m
    return {"v": 1, "days": PEAKS_DAYS, "p60": best(60), "p300": best(300), "p1200": best(1200)}
