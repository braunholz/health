#!/usr/bin/env python3
"""VO2max: cycling estimate from 5-min power, merged with Apple Watch's running estimate.

Cycling estimate (per week)
  Best 5-min power of the last 90 days, from bike rides with a real power meter
  (Strava device_watts; e-bikes and running power never count), divided by body
  weight, averaged over two published formulas:
      ACSM / Golden Cheetah:  10.8 x W/kg + 7
      intervals.icu:          8.87 x W/kg + 16.6
  Body weight = median weight of the 60 days before from Apple Health or entered
  in the iPhone app (nearest known weight otherwise), then the Strava profile
  weight, then BODY_WEIGHT_KG from .env.

Apple estimate
  Apple Watch VO2max (outdoor runs, walks, hikes) as synced from the iPhone.

Merge
  Both methods read low in fit people, but by different amounts, so they are not
  averaged. The cycling estimate anchors the level; Apple's values are shifted by
  the median gap between the two over the weeks where both exist (calibration)
  and fill weeks without a hard ride in the last 90 days.
"""
import bisect
import os
import statistics
from datetime import date, timedelta

BIKE = ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide")
WINDOW = 90           # days a 5-min effort stays valid
MIN_PAIRS = 4         # weeks with both estimates needed to calibrate Apple


def _cols(conn, table):
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}


def _has(conn, table):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()


def estimate(p5, kg):
    """ml/kg/min from 5-min watts and body weight (mean of ACSM and intervals.icu)."""
    wkg = p5 / kg
    return round(((10.8 * wkg + 7) + (8.87 * wkg + 16.6)) / 2, 1)


def compute_vo2max(conn, today=None, env_weight=None):
    today = today or date.today()
    if env_weight is None:
        try:
            env_weight = float(os.environ.get("BODY_WEIGHT_KG") or 0) or None
        except ValueError:
            env_weight = None

    efforts = []                                   # (date, watts, name, id)
    if _has(conn, "power_efforts"):
        ph = ",".join("?" * len(BIKE))
        efforts = [(r[0], r[1], r[2], r[3]) for r in conn.execute(f"""
            SELECT substr(a.start_date_local,1,10), pe.watts, a.name, a.id
            FROM power_efforts pe JOIN activities a ON a.id = pe.activity_id
            WHERE pe.duration = 300 AND pe.watts > 0 AND a.sport_type IN ({ph})
              AND json_extract(a.raw_json, '$.device_watts') = 1
            ORDER BY 1""", BIKE)]

    weights, apple = [], []
    if _has(conn, "health_metrics"):
        cols = _cols(conn, "health_metrics")
        if "weight_kg" in cols:
            weights = [(r[0], r[1]) for r in conn.execute(
                "SELECT date, weight_kg FROM health_metrics WHERE weight_kg BETWEEN 30 AND 200 ORDER BY date")]
        if "vo2max" in cols:
            apple = [(r[0], r[1]) for r in conn.execute(
                "SELECT date, vo2max FROM health_metrics WHERE vo2max BETWEEN 15 AND 95 ORDER BY date")]

    strava_kg = None
    if _has(conn, "config"):
        row = conn.execute("SELECT value FROM config WHERE key = 'strava_weight'").fetchone()
        if row:
            try:
                import json
                strava_kg = float(json.loads(row[0])["kg"])
            except (ValueError, KeyError, TypeError):
                strava_kg = None

    wdates = [d for d, _ in weights]

    def weight_at(iso):
        if weights:
            lo = (date.fromisoformat(iso) - timedelta(days=60)).isoformat()
            i, j = bisect.bisect_left(wdates, lo), bisect.bisect_right(wdates, iso)
            if j > i:
                return statistics.median(w for _, w in weights[i:j]), "health"
            k = bisect.bisect_right(wdates, iso)          # nearest earlier, else first later
            return (weights[k - 1][1] if k else weights[0][1]), "health"
        if strava_kg:
            return strava_kg, "strava"
        if env_weight:
            return env_weight, "settings"
        return None, None

    edates = [e[0] for e in efforts]
    adates = [d for d, _ in apple]
    if not efforts and not apple:
        return {"weeks": [], "latest": None}

    first = min([d for d in (edates[:1] + adates[:1])])
    start = date.fromisoformat(first)
    start -= timedelta(days=start.weekday())                 # Monday
    weeks = []
    mon = start
    while mon <= today:
        end = min(mon + timedelta(days=6), today).isoformat()
        lo = (date.fromisoformat(end) - timedelta(days=WINDOW - 1)).isoformat()
        i, j = bisect.bisect_left(edates, lo), bisect.bisect_right(edates, end)
        best = max(efforts[i:j], key=lambda e: e[1], default=None)
        kg, ksrc = weight_at(end)
        cyc = estimate(best[1], kg) if best and kg else None
        # Apple: the week's mean, else the newest value of the last 30 days
        a_i = bisect.bisect_left(adates, mon.isoformat())
        a_j = bisect.bisect_right(adates, end)
        if a_j > a_i:
            ap = round(statistics.mean(v for _, v in apple[a_i:a_j]), 1)
        else:
            k = bisect.bisect_right(adates, end)
            ap = apple[k - 1][1] if k and adates[k - 1] >= (date.fromisoformat(end) - timedelta(days=30)).isoformat() else None
        weeks.append({"mon": mon.isoformat(), "cyc": cyc, "apple": ap,
                      "p5": round(best[1]) if best else None, "effort": best[0] if best else None,
                      "kg": round(kg, 1) if kg else None})
        mon += timedelta(days=7)

    # Calibration: median (cycling - Apple) over weeks with both, newest 52 such weeks
    pairs = [w["cyc"] - w["apple"] for w in weeks if w["cyc"] is not None and w["apple"] is not None][-52:]
    offset = round(statistics.median(pairs), 1) if len(pairs) >= MIN_PAIRS else None
    for w in weeks:
        w["apple_cal"] = round(w["apple"] + offset, 1) if (w["apple"] is not None and offset is not None) else None
        if w["cyc"] is not None:
            w["merged"], w["src"] = w["cyc"], "cycling"
        elif w["apple_cal"] is not None:
            w["merged"], w["src"] = w["apple_cal"], "apple"
        elif w["apple"] is not None and not pairs:
            w["merged"], w["src"] = w["apple"], "apple_raw"
        else:
            w["merged"], w["src"] = None, None
    weeks = [w for w in weeks if any(w[k] is not None for k in ("cyc", "apple", "merged", "p5"))]

    cur = weeks[-1] if weeks else None
    last_eff = efforts[-1][0] if efforts else None
    best_now = None
    if cur and cur["effort"]:
        best_now = next((e for e in reversed(efforts) if e[0] == cur["effort"]), None)
    kg_now, ksrc_now = weight_at(today.isoformat())
    latest = {
        "value": cur["merged"] if cur else None,
        "source": cur["src"] if cur else None,
        "week": cur["mon"] if cur else None,
        "cycling": cur["cyc"] if cur else None,
        "p5": cur["p5"] if cur else None,
        "effort_date": best_now[0] if best_now else None,
        "effort_name": best_now[2] if best_now else None,
        "effort_id": best_now[3] if best_now else None,
        "apple": apple[-1][1] if apple else None,
        "apple_date": apple[-1][0] if apple else None,
        "offset": offset, "pairs": len(pairs),
        "weight_kg": round(kg_now, 1) if kg_now else None, "weight_source": ksrc_now,
        "last_effort": last_eff, "window_days": WINDOW,
    }
    return {"weeks": weeks, "latest": latest}


if __name__ == "__main__":
    import sqlite3, json, sys
    conn = sqlite3.connect(sys.argv[1] if len(sys.argv) > 1 else "strava.db")
    r = compute_vo2max(conn, env_weight=float(sys.argv[2]) if len(sys.argv) > 2 else None)
    print(json.dumps(r["latest"], indent=1))
    for w in r["weeks"][-6:]:
        print(w)
    print(len(r["weeks"]), "weeks")
