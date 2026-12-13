#!/usr/bin/env python3
"""
Static dashboard exporter + FTP uploader.

Reads the local SQLite database, generates a fully self-contained HTML file
with all data baked in (no backend required), then uploads it to
braunholz.com/health/ via FTPS.

Usage:
  python3 export_static.py           # export + upload
  python3 export_static.py --local   # export only, save to health_export.html
"""
import ftplib
import io
import json
import math
import sqlite3
import ssl
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from config import env
from activity_filters import hidden_ids, not_hidden_sql, not_power_sql
from dedupe import duplicate_map
from exclusions import excluded_list, mark_map, suspect_ids
from merge_activities import merge_groups, merge_rows, merged_watts, part_ids
from load_model import LoadModel, feedback_settings
from power_mmp import build_power, coach_durability, coach_peaks

# ── Config ─────────────────────────────────────────────────────────────────────
FTP_HOST       = env("FTP_HOST", required=True)
FTP_USER       = env("FTP_USER", required=True)
FTP_PASS       = env("FTP_PASS", required=True)
FTP_REMOTE_DIR = env("FTP_REMOTE_DIR", "www/health")

HERE     = Path(__file__).parent
DB_PATH  = HERE / "strava.db"
if not DB_PATH.exists() or DB_PATH.stat().st_size == 0:
    DB_PATH = HERE / "health.db"
HTML_IN  = HERE / "dashboard.html"
STATIC_MARKER = "<!-- STATIC_DATA -->"   # where the static data + _apiFetch override go (also used by cloud/src/model/html.js)
HTML_OUT = HERE / "health_export.html"
ENGINE_JS = HERE / "coach_engine.js"       # shared coaching logic (web + iOS app)
APP_OUT  = HERE / "app_export"             # JSON files the iOS app reads


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ── Database ───────────────────────────────────────────────────────────────────
def db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def table_exists(conn, name: str) -> bool:
    return bool(conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone())


# ── Data extraction ────────────────────────────────────────────────────────────
_MODEL = None


def get_load_model() -> LoadModel:
    """One LoadModel (+ its daily load) per export run, shared by every view."""
    global _MODEL
    if _MODEL is None:
        with db_connect() as conn:
            _MODEL = LoadModel(conn)
            _MODEL.daily_all, _MODEL.daily_train = _MODEL.daily(conn)
    return _MODEL


def fetch_status() -> dict:
    with db_connect() as conn:
        count = conn.execute("SELECT COUNT(*) as n FROM activities").fetchone()["n"]
        athlete, config_sync = None, None
        streams_count = 0
        if table_exists(conn, "config"):
            row = conn.execute("SELECT value FROM config WHERE key='athlete'").fetchone()
            if row:
                athlete = json.loads(row["value"])
            row = conn.execute("SELECT value FROM config WHERE key='last_sync'").fetchone()
            if row:
                config_sync = json.loads(row["value"])
        # Last sync = later of (last time a sync attempt ran, even if nothing new
        # was found) and (last time an activity row was actually written) — so a
        # no-op sync still reads as recent instead of falling back to stale data.
        row = conn.execute("SELECT MAX(synced_at) as t FROM activities").fetchone()
        data_sync = row["t"] if row and row["t"] else None
        last_sync = max(filter(None, [config_sync, data_sync]), default=None)
        if table_exists(conn, "activity_streams"):
            streams_count = conn.execute(
                "SELECT COUNT(*) as n FROM activity_streams"
            ).fetchone()["n"]
    return {
        "authed":        True,
        "athlete":       athlete,
        "last_sync":     last_sync,
        "count":         count,
        "streams_count": streams_count,
        "sync":          {"running": False, "fetched": 0, "stored": 0, "error": None},
        "power":         {"running": False, "total": 0, "done": 0, "error": None},
    }


def fetch_activities() -> list:
    m = get_load_model()
    with db_connect() as conn:
        rows = conn.execute("""
            SELECT a.id, a.name, a.sport_type, a.start_date_local,
                   a.distance, a.moving_time, a.elapsed_time, a.total_elevation_gain,
                   a.average_speed, a.max_speed, a.average_heartrate, a.max_heartrate,
                   a.average_watts, a.max_watts, a.weighted_avg_watts, a.average_cadence,
                   a.calories, a.kudos_count, a.suffer_score, a.achievement_count,
                   a.pr_count, a.trainer, a.commute, a.description, a.raw_json, am.np_watts
            FROM activities a
            LEFT JOIN activity_metrics am ON am.activity_id = a.id
            ORDER BY a.start_date_local DESC
        """).fetchall() if table_exists(conn, "activity_metrics") else conn.execute("""
            SELECT a.id, a.name, a.sport_type, a.start_date_local,
                   a.distance, a.moving_time, a.elapsed_time, a.total_elevation_gain,
                   a.average_speed, a.max_speed, a.average_heartrate, a.max_heartrate,
                   a.average_watts, a.max_watts, a.weighted_avg_watts, a.average_cadence,
                   a.calories, a.kudos_count, a.suffer_score, a.achievement_count,
                   a.pr_count, a.trainer, a.commute, a.description, a.raw_json, NULL as np_watts
            FROM activities a
            ORDER BY a.start_date_local DESC
        """).fetchall()
        dups = duplicate_map(conn)          # {hidden copy: kept primary}, see dedupe.py
        hidden = hidden_ids(conn)           # duplicates + excluded rides (activity_filters.py)
        rows = [r for r in rows if r["id"] not in hidden]
        rows = merge_rows(conn, rows, lambda x: m.activity(x)["tss"], skip=hidden)  # merge_activities.py

    merged = {}
    for k, p in dups.items():
        merged.setdefault(p, []).append(k)
    result = []
    with db_connect() as conn:
        marks = mark_map(conn)                          # B83
    suspect = suspect_ids(rows)
    for d in rows:
        if marks.get(d["id"]) == "exclude_metrics":
            d["excl"] = "metrics"
        if d["id"] in suspect:
            d["suspect"] = True
        if d["id"] in merged:
            d["merged"] = sorted(merged[d["id"]])
        tss = d.pop("_tss_parts") if "_tss_parts" in d else m.activity(d)["tss"]
        d.pop("np_watts"); d.pop("raw_json")
        d["tss"] = round(tss, 1) if tss is not None else None
        result.append(d)
    return result


def fetch_tracks() -> dict:
    """Return {activity_id: polyline_str} for activities with map data."""
    with db_connect() as conn:
        rows = conn.execute("""
            SELECT id, json_extract(raw_json, '$.map.summary_polyline') AS poly
            FROM activities
            WHERE json_extract(raw_json, '$.map.summary_polyline') IS NOT NULL
              AND length(json_extract(raw_json, '$.map.summary_polyline')) > 5
        """).fetchall()
        hidden = hidden_ids(conn)           # duplicates (same route twice) + excluded rides
        parts = part_ids(conn)              # merged activities: one joined track under the parent
        out = {r["id"]: r["poly"] for r in rows if r["id"] not in hidden and r["id"] not in parts}
        for par in merge_groups(conn):
            if par in hidden:
                continue
            j = json.loads(merge_rows(conn, [{"id": par, "raw_json": None}], skip=hidden)[0]["raw_json"] or "{}")
            poly = (j.get("map") or {}).get("summary_polyline")
            if poly and len(poly) > 5:
                out[par] = poly
    return out


# ── Country lookup (point-in-polygon against Natural Earth 110m) ──────────────
COUNTRIES_GEOJSON = HERE / "data" / "countries.geojson"
TRACK_COUNTRIES_CACHE = HERE / "data" / "track_countries.json"


def _decode_polyline_first(s: str):
    """Decode just the first point of a Google polyline — much faster than full decode."""
    if not s or len(s) < 2:
        return None
    lat = lon = 0
    i = 0
    for axis in range(2):
        result, shift = 0, 0
        while i < len(s):
            b = ord(s[i]) - 63
            i += 1
            result |= (b & 0x1f) << shift
            shift += 5
            if b < 0x20:
                break
        delta = ~(result >> 1) if (result & 1) else (result >> 1)
        if axis == 0:
            lat += delta
        else:
            lon += delta
    return (lat / 1e5, lon / 1e5)


def _bbox(rings):
    """Bbox (lon_min, lat_min, lon_max, lat_max) for a list of [[lon,lat],…] rings."""
    lon_min = lat_min = float("inf")
    lon_max = lat_max = float("-inf")
    for ring in rings:
        for lon, lat in ring:
            if lon < lon_min: lon_min = lon
            if lon > lon_max: lon_max = lon
            if lat < lat_min: lat_min = lat
            if lat > lat_max: lat_max = lat
    return (lon_min, lat_min, lon_max, lat_max)


def _point_in_ring(x: float, y: float, ring: list) -> bool:
    """Ray casting; ring is [[lon, lat], …] (closed)."""
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _ring_centroid(ring: list) -> tuple[float, float] | None:
    """Centroid of a polygon ring via the shoelace area-weighted formula."""
    n = len(ring)
    if n < 3:
        return None
    a = cx = cy = 0.0
    for i in range(n):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        cross = x1 * y2 - x2 * y1
        a  += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    if a == 0:
        return None
    a /= 2
    return (cx / (6 * a), cy / (6 * a))


def load_countries() -> tuple[list, dict]:
    """Return (country_polys, centroids).

    country_polys: list of (iso2, name, bbox, [polygon, …]) where each polygon is a list of rings
    centroids: {iso2: [lat, lon]}
    """
    if not COUNTRIES_GEOJSON.exists():
        return [], {}
    g = json.loads(COUNTRIES_GEOJSON.read_text())
    polys = []
    centroids = {}
    for feat in g["features"]:
        p = feat["properties"]
        iso2 = p.get("ISO_A2") or p.get("POSTAL") or p.get("ADM0_A3")
        name = p.get("NAME_EN") or p.get("NAME") or p.get("ADMIN")
        if not iso2 or iso2 == "-99":
            continue
        geom = feat["geometry"]
        polygons = []
        if geom["type"] == "Polygon":
            polygons = [geom["coordinates"]]
        elif geom["type"] == "MultiPolygon":
            polygons = geom["coordinates"]
        else:
            continue
        # bbox over all outer rings
        outer_rings = [poly[0] for poly in polygons]
        bbox = _bbox(outer_rings)
        polys.append((iso2, name, bbox, polygons))

        # Centroid of the largest polygon (avoids weighting by tiny islands)
        largest = max(polygons, key=lambda poly: len(poly[0]))
        c = _ring_centroid(largest[0])
        if c:
            centroids[iso2] = [round(c[1], 4), round(c[0], 4)]  # [lat, lon]
    return polys, centroids


def country_for_point(lat: float, lon: float, polys: list) -> tuple[str, str] | None:
    for iso2, name, bbox, polygons in polys:
        lon_min, lat_min, lon_max, lat_max = bbox
        if not (lon_min <= lon <= lon_max and lat_min <= lat <= lat_max):
            continue
        for poly in polygons:
            outer = poly[0]
            if _point_in_ring(lon, lat, outer):
                # Check holes
                in_hole = False
                for hole in poly[1:]:
                    if _point_in_ring(lon, lat, hole):
                        in_hole = True
                        break
                if not in_hole:
                    return (iso2, name)
    return None


def compute_track_countries(tracks: dict) -> tuple[dict, dict]:
    """Return (track_meta, country_centroids).

    track_meta: {id: {"c": iso2, "n": name}}
    country_centroids: {iso2: [lat, lon]}
    """
    if not COUNTRIES_GEOJSON.exists():
        print("  (no countries.geojson — skipping country lookup)")
        return {}, {}

    polys, centroids = load_countries()
    print(f"  {len(polys)} countries loaded for PIP")

    cache = {}
    if TRACK_COUNTRIES_CACHE.exists():
        try:
            cache = json.loads(TRACK_COUNTRIES_CACHE.read_text())
        except Exception:
            cache = {}

    meta = {}
    new_lookups = 0
    for tid, poly in tracks.items():
        key = str(tid)
        if key in cache:
            meta[tid] = cache[key]
            continue
        first = _decode_polyline_first(poly)
        if not first:
            continue
        lat, lon = first
        hit = country_for_point(lat, lon, polys)
        if hit:
            meta[tid] = {"c": hit[0], "n": hit[1]}
            cache[key] = meta[tid]
            new_lookups += 1

    if new_lookups:
        TRACK_COUNTRIES_CACHE.parent.mkdir(parents=True, exist_ok=True)
        TRACK_COUNTRIES_CACHE.write_text(json.dumps(cache))
        print(f"  {new_lookups} new lookups (cached → {TRACK_COUNTRIES_CACHE.name})")
    else:
        print(f"  all {len(meta)} tracks served from cache")

    return meta, centroids


def fetch_power_curve() -> dict:
    with db_connect() as conn:
        if not table_exists(conn, "power_efforts"):
            return {"raw": [], "ready": False}
        has_data = conn.execute(
            "SELECT 1 FROM power_efforts WHERE duration > 0 AND watts IS NOT NULL LIMIT 1"
        ).fetchone()
        if not has_data:
            return {"raw": [], "ready": False}
        # Keep only the best effort per (sport, year, duration) -- with the
        # activity it came from, so the chart can link to it on Strava.
        parts = part_ids(conn)              # efforts of a merged part link to the parent
        rows = conn.execute(f"""
            SELECT a.sport_type,
                   strftime('%Y', a.start_date_local) as year,
                   pe.duration, MAX(pe.watts) as watts,
                   pe.activity_id as id, a.name as name,
                   substr(a.start_date_local, 1, 10) as date
            FROM power_efforts pe
            JOIN activities a ON a.id = pe.activity_id
            WHERE pe.duration > 0 AND pe.watts IS NOT NULL{not_power_sql(conn)}
            GROUP BY a.sport_type, year, pe.duration
            ORDER BY year, pe.duration
        """).fetchall()
    return {"raw": [{**dict(r), "id": parts.get(r["id"], r["id"])} for r in rows], "ready": True}


def fetch_power() -> dict:
    """power.json (B77): per-ride mean-maximal power, durability and weight history (power_mmp.py)."""
    with db_connect() as conn:
        if not table_exists(conn, "activity_streams"):
            return {"version": 1, "generated": datetime.now().date().isoformat(), "durations": [], "kj_levels": [],
                    "kj_durations": [], "activities": [], "weight": {"series": [], "fallback": None, "source": None}}
        data, filled = build_power(conn, datetime.now().date().isoformat())
    print(f"  {len(data['activities'])} rides with a power curve ({filled} computed now)")
    return data


def fetch_analytics() -> dict:
    """Data for efficiency factor + zone charts.

    ef:    one row per activity with real power (NP) and average HR.
    power: seconds per Coggan zone (Z1-Z7) per bike activity, from the cached
           1 Hz watts stream, relative to FTP (best 20 min of the last 12 months
           on bike types x 0.95).
    max_hr: robust estimate (95th percentile of per-activity max HR; the raw
           maximum contains sensor spikes of 240-254 bpm).
    """
    BIKE = ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide")
    out = {"ftp": None, "max_hr": None, "ef": [], "power": [], "ready": False}
    with db_connect() as conn:
        if not table_exists(conn, "activity_metrics"):
            return out
        m = get_load_model()
        out["max_hr"] = m.max_hr
        ph = ",".join("?" * len(BIKE))
        ftp = m.ftp
        out["ftp"] = ftp
        out["ftp_info"] = m.ftp_info

        hide = not_power_sql(conn)          # duplicates + excluded rides + rides marked exclude_metrics (B83)
        for r in conn.execute(f"""
            SELECT a.id, a.sport_type, substr(a.start_date_local,1,10) AS d,
                   a.moving_time, a.average_heartrate AS hr, m.np_watts AS np
            FROM activity_metrics m JOIN activities a ON a.id = m.activity_id
            WHERE m.np_watts > 0 AND a.average_heartrate > 0 AND a.moving_time >= 900{hide}
            ORDER BY a.start_date_local
        """):
            out["ef"].append({"id": r["id"], "sport_type": r["sport_type"],
                              "start_date_local": r["d"], "np": round(r["np"], 1),
                              "hr": round(r["hr"], 1), "mt": r["moving_time"]})

        if ftp:
            edges = [0.55, 0.75, 0.90, 1.05, 1.20, 1.50]
            cuts = [ftp * e for e in edges]
            for r in conn.execute(f"""
                SELECT a.id, a.sport_type, substr(a.start_date_local,1,10) AS d,
                       a.moving_time, s.watts_json
                FROM activity_streams s JOIN activities a ON a.id = s.activity_id
                WHERE s.watts_json IS NOT NULL AND a.sport_type IN ({ph}){hide}
            """, BIKE):
                try:
                    w = json.loads(r["watts_json"])
                except Exception:
                    continue
                if not w:
                    continue
                cnt = [0] * 7
                for v in w:
                    v = v or 0
                    z = 0
                    while z < 6 and v >= cuts[z]:
                        z += 1
                    cnt[z] += 1
                scale = (r["moving_time"] or len(w)) / len(w)
                out["power"].append({"id": r["id"], "sport_type": r["sport_type"],
                                     "start_date_local": r["d"],
                                     "z": [round(c * scale) for c in cnt]})
        parts = part_ids(conn)              # merged activity: zone seconds of all parts on the parent
        if parts:
            by_id = {p["id"]: p for p in out["power"]}
            for p in [p for p in out["power"] if p["id"] in parts]:
                par = by_id.get(parts[p["id"]])
                if par:
                    par["z"] = [x + y for x, y in zip(par["z"], p["z"])]
                else:
                    by_id[parts[p["id"]]] = {**p, "id": parts[p["id"]]}
            out["power"] = [p for i, p in by_id.items() if i not in parts]
    out["ready"] = bool(out["ef"] or out["power"])
    return out


PS_DAYS, PS_RES = 15, 30
BIKE_SPORTS = ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide")


def watts30(w):
    """Planned vs done (B07): a 1 Hz watts stream as 30 s averages in whole watts, half up (integer arithmetic,
    same numbers as the Worker's watts30 in cloud/src/model/export.js). Rides of the last PS_DAYS days carry
    this as `ps` in coach.json so the engine can score intervals against the plan."""
    out = []
    for i in range(0, len(w), PS_RES):
        ch = [max(0, v or 0) for v in w[i:i + PS_RES]]
        n = len(ch)
        out.append((2 * sum(ch) + n) // (2 * n))
    return out


RUN_BEST_KEYS = {"5k": "5k", "10k": "10k", "Half-Marathon": "hm", "Marathon": "m"}
RUN_BEST_ORDER = ["5k", "10k", "hm", "m"]


def run_best(conn, since: str) -> list:
    """B85 coach.json runBest: [[date, key, seconds], ...], the 3 fastest 5k / 10k / half / marathon efforts per
    distance from runs since `since` (Strava best_efforts in raw_json). Same rules as cloud/src/model/run_best.js."""
    by = {}
    for r in conn.execute(f"""
            SELECT substr(a.start_date_local, 1, 10) AS date, a.raw_json FROM activities a
            WHERE a.start_date_local >= ? AND a.sport_type IN ('Run', 'TrailRun', 'VirtualRun'){not_hidden_sql(conn)}
            ORDER BY a.start_date_local""", (since,)):
        try:
            be = (json.loads(r["raw_json"] or "{}") or {}).get("best_efforts")
        except (TypeError, ValueError, AttributeError):
            be = None
        if not isinstance(be, list):
            continue
        for e in be:
            k = RUN_BEST_KEYS.get(e.get("name")) if isinstance(e, dict) else None
            s = e.get("elapsed_time") if k else None
            if not k or not isinstance(s, int) or isinstance(s, bool) or s <= 0:
                continue
            by.setdefault(k, []).append([r["date"], k, s])
    out = []
    for k in RUN_BEST_ORDER:
        out += sorted(by.get(k, []), key=lambda x: (x[2], x[0]))[:3]
    return sorted(out, key=lambda x: (x[0], RUN_BEST_ORDER.index(x[1]), x[2]))


def fetch_coach(analytics: dict) -> dict:
    """Coach tab: per-activity KPIs for the current + 6 previous weeks and the
    daily load series (TSS / CTL / ATL), both from the shared load model
    (see load_model.py)."""
    m = get_load_model()
    ftp, max_hr, lthr, rest_hr = m.ftp, m.max_hr, m.lthr, m.rest_hr
    zones  = {p["id"]: p["z"] for p in analytics.get("power", [])}
    today  = datetime.now().date()
    monday = today - timedelta(days=today.weekday())
    win    = monday - timedelta(days=42)          # 6 full weeks before this week
    series_from = win - timedelta(days=35)        # room for 28-day ACWR

    with db_connect() as conn:
        np_join = ("LEFT JOIN activity_metrics m ON m.activity_id = a.id"
                   if table_exists(conn, "activity_metrics") else "")
        np_col  = "m.np_watts" if np_join else "NULL"
        rows = conn.execute(f"""
            SELECT a.id, a.name, a.sport_type, a.start_date_local, a.distance,
                   a.moving_time, a.elapsed_time, a.total_elevation_gain,
                   a.average_heartrate, a.max_heartrate, a.average_watts,
                   a.average_cadence, a.suffer_score, a.commute, a.trainer,
                   a.raw_json, {np_col} AS np_watts
            FROM activities a {np_join}
            WHERE a.start_date_local >= ?
            ORDER BY a.start_date_local
        """, (win.isoformat(),)).fetchall()
        hidden = hidden_ids(conn)           # duplicates (dedupe.py) + excluded rides (exclusions.py)
        rows = [r for r in rows if r["id"] not in hidden]
        rows = merge_rows(conn, rows, lambda x: m.activity(x)["tss"], skip=hidden)  # merge_activities.py

    acts = []
    ps_from = (today - timedelta(days=PS_DAYS)).isoformat()
    with db_connect() as c0:
        groups = merge_groups(c0)
    for r in rows:
        mt = r["moving_time"] or 0
        x = m.activity(r)
        if "_tss_parts" in r:               # merged parts: load = sum of the parts (as LoadModel.daily)
            x["tss"] = r["_tss_parts"]
        if x["tss"] is None:
            continue
        try:
            j = json.loads(r["raw_json"] or "{}")
        except Exception:
            j = {}
        sport, dist, hr = r["sport_type"], r["distance"] or 0, r["average_heartrate"] or 0
        real_power, commute, np_w, IF = x["real_power"], x["commute"], x["np"], x["IF"]
        tss, method = x["tss"], x["method"]
        d = r["start_date_local"][:10]
        cad = r["average_cadence"]
        if cad and sport in ("Run", "TrailRun"):
            cad = cad * 2
        acts.append({
            "id": r["id"], "name": r["name"], "sport_type": sport,
            "start": r["start_date_local"][:16], "date": d,
            "kind": "commute" if commute else "training",
            "dist": round(dist / 1000, 2), "mt": mt, "et": r["elapsed_time"] or mt,
            "elev": round(r["total_elevation_gain"] or 0),
            "hr": round(hr, 1) if hr else None,
            "maxhr": r["max_heartrate"] or None,
            "avgw": round(r["average_watts"]) if real_power else None,
            "np": round(np_w) if np_w else None,
            "if": round(IF, 3) if IF else None,
            "vi": round(np_w / r["average_watts"], 3) if real_power and np_w else None,
            "tss": round(tss, 1), "method": method,
            "kj": round(j["kilojoules"]) if real_power and j.get("kilojoules") else None,
            "ef": round(np_w / hr, 3) if real_power and np_w and hr else None,
            "cad": round(cad) if cad else None,
            "re": r["suffer_score"] or None,
            "trainer": bool(r["trainer"]) or sport.startswith("Virtual"),
            "z": zones.get(r["id"]),
        })
        if real_power and sport in BIKE_SPORTS and d >= ps_from:
            w = None
            try:
                with db_connect() as c2:
                    if r["id"] in groups:
                        w = merged_watts(c2, r["id"])
                    elif table_exists(c2, "activity_streams"):
                        row = c2.execute("SELECT watts_json FROM activity_streams WHERE activity_id = ?", (r["id"],)).fetchone()
                        w = json.loads(row[0]) if row and row[0] else None
            except Exception:
                w = None
            if w and any((v or 0) > 0 for v in w):
                acts[-1]["ps"] = watts30(w)

    daily, daily_train = m.daily_all, m.daily_train
    ctl_k, atl_k = 1 - math.exp(-1 / 42), 1 - math.exp(-1 / 7)
    ctl = atl = 0.0
    series = []
    d = datetime.fromisoformat(min(daily)).date() if daily else series_from
    while d <= today:
        ds = d.isoformat()
        t  = daily.get(ds, 0.0)
        ctl += ctl_k * (t - ctl)
        atl += atl_k * (t - atl)
        if d >= series_from:
            series.append({"date": ds, "tss": round(t, 1),
                           "train": round(daily_train.get(ds, 0.0), 1),
                           "ctl": round(ctl, 2), "atl": round(atl, 2)})
        d += timedelta(days=1)

    # Apple Health days for the readiness check (HRV baseline needs ~70 days) and the trends (B45: 90 days plus
    # the same 28 days one year ago, so 420 days; weight and VO2max only when the columns exist)
    health = []
    with db_connect() as conn:
        if table_exists(conn, "health_metrics"):
            have = {r[1] for r in conn.execute("PRAGMA table_info(health_metrics)")}
            extra = "".join(f", {c}" for c in ("vo2max", "weight_kg", *COACH_NIGHT_KEYS) if c in have)
            health = []
            for r in conn.execute(f"""
                    SELECT date, hrv_ms, resting_hr, sleep_hours, steps{extra} FROM health_metrics
                    WHERE date >= ? ORDER BY date""", ((today - timedelta(days=420)).isoformat(),)):
                row = {"date": r["date"], "hrv": r["hrv_ms"], "rhr": r["resting_hr"],
                       "sleep": r["sleep_hours"], "steps": r["steps"]}
                if "vo2max" in have:
                    row["vo2"] = r["vo2max"]
                if "weight_kg" in have:
                    row["weight"] = r["weight_kg"]
                # overnight detail for the readiness (B10): only on nights that have a value
                for col, key in COACH_NIGHT_KEYS.items():
                    if col in have and r[col] is not None:
                        row[key] = r[col]
                health.append(row)

    # Coach feedback from the app: the last 90 days, plus the newest weekly pattern / core setting
    # Power or heart-rate coaching (coach_engine.js _mode): rides with real power in the last 60 days,
    # and an optional switch to force heart-rate mode (config key coach_hr_only = true). The newest
    # 'hrmode' setting from the app (coach_feedback) overrides the config key: 'hr' forces heart rate,
    # 'power' prefers power, 'auto' decides from the data (load_model.feedback_settings).
    since60 = (today - timedelta(days=60)).isoformat()
    power_rides_60d = 0
    hr_only = False
    with db_connect() as conn:
        for r in conn.execute(f"""
                SELECT a.sport_type, a.start_date_local, a.moving_time, a.distance,
                       a.average_heartrate, a.average_watts, a.commute, a.raw_json, NULL AS np_watts
                FROM activities a WHERE a.start_date_local >= ? AND a.average_watts > 0{not_hidden_sql(conn)}""", (since60,)):
            power_rides_60d += bool(m.activity(r)["real_power"])
        if table_exists(conn, "config"):
            row = conn.execute("SELECT value FROM config WHERE key='coach_hr_only'").fetchone()
            if row:
                try:
                    hr_only = bool(json.loads(row["value"]))
                except Exception:
                    hr_only = False
        app_mode = feedback_settings(conn)["hrmode"]
    mode_pref = app_mode or ("hr" if hr_only else "auto")
    hr_only = mode_pref == "hr"

    with db_connect() as conn:                       # B85: run best efforts
        run_best_rows = run_best(conn, (today - timedelta(days=365)).isoformat())

    feedback = []
    with db_connect() as conn:
        if table_exists(conn, "coach_feedback"):
            since = (today - timedelta(days=90)).isoformat()
            rows = conn.execute("""
                SELECT json FROM coach_feedback
                WHERE (COALESCE(date, substr(created, 1, 10)) >= ? OR type IN ('pattern', 'core', 'lthr', 'hrmode', 'terms', 'focus', 'modules', 'style', 'crunch', 'rhythm', 'sport', 'runpace', 'venue', 'strength', 'long_day', 'hours_week'))
                  AND type != 'home_location'
                ORDER BY created""", (since,)).fetchall()
            feedback = [json.loads(r["json"]) for r in rows]

    # Indoor workouts you rode (Zwift, MyWhoosh), measured from your power data → matched to planned sessions
    workouts = []
    try:
        from workouts_lib import build as build_workouts
        with db_connect() as conn:
            if table_exists(conn, "activity_streams"):
                workouts = build_workouts(conn, m)
    except Exception as exc:
        print(f"  workout library skipped: {exc}")

    return {"health": health, "feedback": feedback, "workouts": workouts,
            "ftp": ftp, "max_hr": max_hr, "lthr": lthr, "rest_hr": rest_hr,
            "lthr_method": m.lthr_method, "power_rides_60d": power_rides_60d, "hrOnly": hr_only,
            "lthr_auto": m.lthr_auto, "lthr_auto_method": m.lthr_auto_method, "modePref": mode_pref,
            "ftp_info": m.ftp_info,
            "generated": today.isoformat(), "window_start": win.isoformat(),
            "activities": acts, "series": series, "runBest": run_best_rows}


def fetch_gear() -> list:
    with db_connect() as conn:
        if not table_exists(conn, "gear"):
            return []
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
                # B49 service log lives in the Worker's database (gear_service); this export has no such table,
                # the empty list keeps the gear shape identical to cloud/src/model/export.js (parity check)
                "services":         [],
            })
    return result


def compute_pmc(days: int) -> dict:
    """PMC (CTL / ATL / TSB) + health metrics, on the shared load model."""
    m = get_load_model()
    ftp = m.ftp
    with db_connect() as conn:
        health_rows = conn.execute("""
            SELECT date, hrv_ms, resting_hr, sleep_hours, steps
            FROM health_metrics
            ORDER BY date
        """).fetchall() if table_exists(conn, "health_metrics") else []

    daily_tss: dict[str, float] = dict(m.daily_all)

    end_date   = _utcnow().date()
    start_date = (end_date - timedelta(days=days)) if days > 0 else None

    all_dates = sorted(daily_tss.keys())
    if all_dates:
        earliest_data = datetime.fromisoformat(all_dates[0]).date()
        warmup = (start_date - timedelta(days=90)) if start_date else earliest_data
        earliest = min(earliest_data, warmup)
    else:
        earliest = (start_date - timedelta(days=90)) if start_date else end_date - timedelta(days=90)

    if start_date is None:
        start_date = earliest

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

    # Health metrics
    health_by_date = {r["date"]: dict(r) for r in health_rows}
    hrv_values = {r["date"]: r["hrv_ms"] for r in health_rows if r["hrv_ms"]}
    hrv_baseline = {}
    for i, ds in enumerate(sorted(hrv_values)):
        window = [hrv_values[d] for d in sorted(hrv_values)][max(0, i - 29):i + 1]
        hrv_baseline[ds] = sorted(window)[len(window) // 2]

    # Rolling 30-day mean + stdev for HRV, RHR, readiness (full history)
    def rolling_stats(values_dict: dict, window: int = 30) -> dict:
        """Return {date: (mean, stdev)} over a rolling window."""
        sorted_dates = sorted(values_dict)
        vals_list    = [values_dict[d] for d in sorted_dates]
        result       = {}
        for i, ds in enumerate(sorted_dates):
            w = vals_list[max(0, i - window + 1):i + 1]
            n = len(w)
            if n < 2:
                result[ds] = (w[0] if n == 1 else None, None)
                continue
            mean = sum(w) / n
            var  = sum((x - mean) ** 2 for x in w) / (n - 1)
            result[ds] = (round(mean, 2), round(math.sqrt(var), 2))
        return result

    # Linear trend over last N days — returns (slope_per_day, r_squared) or (None, None)
    def linear_trend(values_dict: dict, last_n: int = 90):
        sorted_items = [(d, v) for d, v in sorted(values_dict.items())][-last_n:]
        if len(sorted_items) < 14:
            return None, None
        n  = len(sorted_items)
        xs = list(range(n))
        ys = [v for _, v in sorted_items]
        sx, sy = sum(xs), sum(ys)
        sxx    = sum(x * x for x in xs)
        sxy    = sum(xs[i] * ys[i] for i in range(n))
        denom  = n * sxx - sx * sx
        if denom == 0:
            return None, None
        slope = (n * sxy - sx * sy) / denom
        inter = (sy - slope * sx) / n
        ss_res = sum((ys[i] - (slope * xs[i] + inter)) ** 2 for i in range(n))
        ss_tot = sum((y - sy / n) ** 2 for y in ys)
        r2     = 1 - ss_res / ss_tot if ss_tot > 0 else 0
        return round(slope, 4), round(r2, 3)

    rhr_values = {r["date"]: r["resting_hr"] for r in health_rows if r["resting_hr"]}
    hrv_roll   = rolling_stats(hrv_values)
    rhr_roll   = rolling_stats(rhr_values)

    # Build readiness dict first (needs baseline)
    readiness_values: dict[str, float] = {}
    result_hrv, result_rhr, result_sleep, result_readiness = [], [], [], []
    for ds in result_dates:
        h   = health_by_date.get(ds, {})
        hrv = h.get("hrv_ms")
        rhr = h.get("resting_hr")
        slp = h.get("sleep_hours")
        result_hrv.append(hrv)
        result_rhr.append(rhr)
        result_sleep.append(slp)
        readiness = None
        if hrv and ds in hrv_baseline and hrv_baseline[ds] > 0:
            hrv_score   = min(100, max(0, 50 + (hrv - hrv_baseline[ds]) / hrv_baseline[ds] * 150))
            sleep_score = min(100, max(0, (slp or 0) / 8 * 100)) if slp else 50
            readiness   = round(hrv_score * 0.6 + sleep_score * 0.4, 1)
            readiness_values[ds] = readiness
        result_readiness.append(readiness)

    readiness_roll = rolling_stats(readiness_values)

    # Rolling band arrays aligned to result_dates
    def band_arrays(roll_dict, dates):
        means, stds = [], []
        for ds in dates:
            ms = roll_dict.get(ds, (None, None))
            means.append(ms[0])
            stds.append(ms[1])
        return means, stds

    hrv_mean, hrv_std           = band_arrays(hrv_roll, result_dates)
    rhr_mean, rhr_std           = band_arrays(rhr_roll, result_dates)
    read_mean, read_std         = band_arrays(readiness_roll, result_dates)

    # Trend lines (last 90 days)
    hrv_slope,  hrv_r2          = linear_trend(hrv_values)
    rhr_slope,  rhr_r2          = linear_trend(rhr_values)
    read_slope, read_r2         = linear_trend(readiness_values)

    # Correlations from full history
    def pearson(xs, ys):
        n = len(xs)
        if n < 10:
            return None
        mx, my = sum(xs) / n, sum(ys) / n
        num  = sum((xs[i] - mx) * (ys[i] - my) for i in range(n))
        dx   = math.sqrt(sum((x - mx) ** 2 for x in xs))
        dy   = math.sqrt(sum((y - my) ** 2 for y in ys))
        return round(num / (dx * dy), 3) if dx * dy > 0 else None

    sleep_vals = {r["date"]: r["sleep_hours"] for r in health_rows if r["sleep_hours"]}
    steps_vals = {r["date"]: r["steps"]       for r in health_rows if r["steps"]}

    common_hrv_rhr  = [(hrv_values[d], rhr_values[d])  for d in hrv_values if d in rhr_values]
    common_hrv_slp  = [(hrv_values[d], sleep_vals[d])  for d in hrv_values if d in sleep_vals]
    common_rhr_slp  = [(rhr_values[d], sleep_vals[d])  for d in rhr_values if d in sleep_vals]
    common_hrv_step = [(hrv_values[d], steps_vals[d])  for d in hrv_values if d in steps_vals]

    # 1-day lag: yesterday's TSS → today's HRV
    sorted_tss_days = sorted(daily_tss)
    lag_tss_hrv = [(daily_tss[d], hrv_values[next_d])
                   for i, d in enumerate(sorted_tss_days)
                   if (next_d := (datetime.fromisoformat(d) + timedelta(days=1)).strftime("%Y-%m-%d"))
                   in hrv_values]

    correlations = {
        "hrv_rhr":       pearson([x[0] for x in common_hrv_rhr],  [x[1] for x in common_hrv_rhr]),
        "hrv_sleep":     pearson([x[0] for x in common_hrv_slp],  [x[1] for x in common_hrv_slp]),
        "rhr_sleep":     pearson([x[0] for x in common_rhr_slp],  [x[1] for x in common_rhr_slp]),
        "hrv_steps":     pearson([x[0] for x in common_hrv_step], [x[1] for x in common_hrv_step]),
        "tss_lag1_hrv":  pearson([x[0] for x in lag_tss_hrv],     [x[1] for x in lag_tss_hrv]),
        "n_hrv_rhr":     len(common_hrv_rhr),
        "n_hrv_sleep":   len(common_hrv_slp),
        "n_rhr_sleep":   len(common_rhr_slp),
        "n_hrv_steps":   len(common_hrv_step),
        "n_tss_hrv":     len(lag_tss_hrv),
    }

    return {
        "ftp":          ftp,
        "dates":        result_dates,
        "tss":          result_tss,
        "ctl":          result_ctl,
        "atl":          result_atl,
        "tsb":          result_tsb,
        "hrv":          result_hrv,
        "rhr":          result_rhr,
        "sleep":        result_sleep,
        "readiness":    result_readiness,
        "hrv_mean":     hrv_mean,
        "hrv_std":      hrv_std,
        "rhr_mean":     rhr_mean,
        "rhr_std":      rhr_std,
        "read_mean":    read_mean,
        "read_std":     read_std,
        "hrv_trend":    {"slope": hrv_slope,  "r2": hrv_r2},
        "rhr_trend":    {"slope": rhr_slope,  "r2": rhr_r2},
        "read_trend":   {"slope": read_slope, "r2": read_r2},
        "correlations": correlations,
    }


# ── JS injected as a separate <script> before the dashboard's own block ──────────
# We define window._apiFetch here; the original apiFetch in the dashboard script
# is replaced (see generate_html) with a one-liner that calls window._apiFetch,
# so our version always wins regardless of script order.
JS_OVERRIDE = """\
<script>
// ── Static data (generated by export_static.py) ───────────────────────────────
window._STATIC = __STATIC_DATA__;
window._STATIC_MODE = true;

// ── Static apiFetch — serves pre-embedded data, no backend needed ─────────────
window._apiFetch = async function apiFetch(url, opts = {}) {
  if (opts.method === 'POST') return null;          // sync/fetch buttons: no-op
  const [path, qs] = url.split('?');
  const params = new URLSearchParams(qs || '');

  if (path === '/api/status')      return window._STATIC.status;
  if (path === '/api/power_curve') return _computePowerCurve(params);
  if (path === '/api/gear')        return window._STATIC.gear;
  if (path === '/api/analytics')   return window._STATIC.analytics || null;
  if (path === '/api/coach')       return window._STATIC.coach || null;

  if (path === '/api/pmc') {
    const days = parseInt(params.get('days')) || 3650;
    const key  = [7, 30, 90, 180, 365, 1095, 3650].find(d => d >= days) || 3650;
    return window._STATIC.pmc[key];
  }
  if (path === '/api/stats')      return _computeStats(params);
  if (path === '/api/activities') return _filterActivities(params);
  return null;
}

// ── Power curve computation (filters raw efforts by sport / year) ─────────────
function _computePowerCurve(params) {
  const pc = window._STATIC.power_curve;
  if (!pc || !pc.ready || !pc.raw.length) return {curves: {}, ready: false};
  const sports = params.getAll('sport');
  const year   = params.get('year') || 'all';
  const allSports = !sports.length || sports[0] === 'all';
  const allYears  = !year || year === 'all';
  const best = {};   // {year: {duration: {w, id, name, date}}}
  for (const r of pc.raw) {
    if (!allSports && !sports.includes(r.sport_type)) continue;
    if (!allYears  && r.year !== year) continue;
    if (!best[r.year]) best[r.year] = {};
    const cur = best[r.year][r.duration];
    if (cur === undefined || r.watts > cur.w)
      best[r.year][r.duration] = {w: r.watts, id: r.id, name: r.name, date: r.date};
  }
  const curves = {};
  for (const [yr, durMap] of Object.entries(best)) {
    curves[yr] = Object.entries(durMap)
      .map(([d, e]) => ({duration: +d, watts: e.w, id: e.id, name: e.name, date: e.date}))
      .sort((a, b) => a.duration - b.duration);
  }
  return {curves, ready: Object.keys(curves).length > 0};
}

// ── Client-side filtering helpers ─────────────────────────────────────────────
function _matchSport(act, sports) {
  if (!sports.length || sports[0] === 'all') return true;
  return sports.includes(act.sport_type);
}
function _matchYear(act, year) {
  if (!year || year === 'all') return true;
  return act.start_date_local && act.start_date_local.startsWith(year);
}
function _matchDays(act, days) {
  if (!days || days <= 0) return true;
  if (!act.start_date_local) return false;
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - days);
  return new Date(act.start_date_local.slice(0, 10)) >= cutoff;
}
function _filterActivities(params) {
  const sports = params.getAll('sport');
  const year   = params.get('year') || 'all';
  const days   = parseInt(params.get('days')) || 0;
  return window._STATIC.activities.filter(
    a => _matchSport(a, sports) && _matchYear(a, year) && _matchDays(a, days)
  );
}

// ── Client-side stats computation (mirrors strava_server.py /api/stats) ───────
function _computeStats(params) {
  const sports   = params.getAll('sport');
  const year     = params.get('year') || 'all';
  const days     = parseInt(params.get('days')) || 0;
  const filtered = window._STATIC.activities.filter(
    a => _matchSport(a, sports) && _matchYear(a, year) && _matchDays(a, days)
  );
  // YoY / by_year always span all years — only sport filter applies
  const sportOnly = window._STATIC.activities.filter(a => _matchSport(a, sports));

  const totals = filtered.reduce((acc, a) => {
    acc.count++;
    acc.distance    += a.distance              || 0;
    acc.moving_time += a.moving_time           || 0;
    acc.elevation   += a.total_elevation_gain  || 0;
    acc.kudos       += a.kudos_count           || 0;
    acc.calories    += a.calories              || 0;
    return acc;
  }, { count: 0, distance: 0, moving_time: 0, elevation: 0, kudos: 0, calories: 0 });

  // Group by sport
  const sportMap = {};
  filtered.forEach(a => {
    const s = a.sport_type || 'Other';
    if (!sportMap[s]) sportMap[s] = { sport_type: s, count: 0, distance: 0, moving_time: 0, elevation: 0 };
    sportMap[s].count++;
    sportMap[s].distance    += a.distance             || 0;
    sportMap[s].moving_time += a.moving_time          || 0;
    sportMap[s].elevation   += a.total_elevation_gain || 0;
  });
  const by_sport = Object.values(sportMap).sort((a, b) => b.count - a.count);

  // Period key helpers — match SQLite strftime behaviour
  function weekKey(dt) {
    // Return the ISO date of the Monday of the week containing dt.
    // Sorts lexicographically, works across year boundaries, Plotly reads it as a date.
    const d   = new Date(dt.slice(0, 10) + 'T00:00:00');
    const day = d.getDay();                        // 0=Sun … 6=Sat
    d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));  // rewind to Monday
    return d.toISOString().slice(0, 10);
  }
  function monthKey(dt) { return dt.slice(0, 7); }
  function yearKey(dt)  { return dt.slice(0, 4); }

  function groupBy(acts, keyFn) {
    const m = {};
    acts.forEach(a => {
      if (!a.start_date_local) return;
      const k   = keyFn(a.start_date_local);
      const s   = a.sport_type || 'Other';
      const key2 = k + '|||' + s;
      if (!m[key2]) m[key2] = { period: k, sport_type: s, distance: 0, count: 0, elevation: 0, moving_time: 0, hr_avgs: [], hr_max: 0 };
      m[key2].distance    += a.distance             || 0;
      m[key2].count++;
      m[key2].elevation   += a.total_elevation_gain || 0;
      m[key2].moving_time += a.moving_time          || 0;
      if (a.average_heartrate > 0) m[key2].hr_avgs.push(a.average_heartrate);
      if (a.max_heartrate > m[key2].hr_max) m[key2].hr_max = a.max_heartrate;
    });
    return Object.values(m).sort((a, b) => a.period.localeCompare(b.period));
  }

  const by_week  = groupBy(filtered,  weekKey);
  const by_month = groupBy(filtered,  monthKey);
  const by_year  = groupBy(sportOnly, yearKey);

  // YoY: year + month
  const yoyMap = {};
  sportOnly.forEach(a => {
    if (!a.start_date_local) return;
    const yr  = a.start_date_local.slice(0, 4);
    const mo  = parseInt(a.start_date_local.slice(5, 7));
    const key = yr + '|||' + mo;
    if (!yoyMap[key]) yoyMap[key] = { year: yr, month: mo, distance: 0, count: 0 };
    yoyMap[key].distance += a.distance || 0;
    yoyMap[key].count++;
  });
  const yoy = Object.values(yoyMap).sort(
    (a, b) => a.year !== b.year ? a.year.localeCompare(b.year) : a.month - b.month
  );

  // Daily: current calendar month, sport-filtered, no year filter
  const _now = new Date();
  const _curPrefix = `${_now.getFullYear()}-${String(_now.getMonth()+1).padStart(2,'0')}`;
  const thisMonth = sportOnly.filter(a => a.start_date_local && a.start_date_local.startsWith(_curPrefix));
  const by_day = groupBy(thisMonth, dt => dt.slice(0, 10));

  const all   = window._STATIC.activities;
  const sports_list = [...new Set(all.map(a => a.sport_type).filter(Boolean))].sort();
  const years_list  = [...new Set(all.map(a => a.start_date_local && a.start_date_local.slice(0, 4)).filter(Boolean))].sort().reverse();

  return { totals, by_sport, by_day, by_week, by_month, by_year, yoy, sports: sports_list, years: years_list };
}
</script>
"""


def generate_html(activities, status, power_curve, gear, pmc_ranges, tracks,
                  track_countries, country_centroids, exported_at, analytics=None,
                  coach=None, vo2=None, power=None) -> str:
    static_data = {
        "status":            status,
        "activities":        activities,
        "power_curve":       power_curve,
        "power":             power,
        "analytics":         analytics,
        "coach":             coach,
        "gear":              gear,
        "pmc":               pmc_ranges,
        "vo2":               vo2,
        "tracks":            tracks,
        "track_countries":   track_countries,
        "country_centroids": country_centroids,
        "exported_at":       exported_at,
        "map_key":           env("CARTO_API_KEY", "") or "",
    }
    with db_connect() as conn:
        static_data["excluded"] = excluded_list(conn)    # B83

    html = HTML_IN.read_text(encoding="utf-8")
    # Inline the shared coach engine (the iOS app loads the same file from app/)
    html = html.replace("<script>/*__COACH_ENGINE__*/</script>",
                        "<script>\n" + ENGINE_JS.read_text(encoding="utf-8") + "\n</script>", 1)

    # Inject static data + window._apiFetch at the marker, ahead of the dashboard's main <script> block
    injection = JS_OVERRIDE.replace(
        "__STATIC_DATA__",
        json.dumps(static_data, separators=(",", ":"), ensure_ascii=False),
    )
    # Stable marker in dashboard.html (before the main script); the Worker's generateHtml uses the same one
    assert STATIC_MARKER in html, f"{STATIC_MARKER} missing in {HTML_IN}"
    html = html.replace(STATIC_MARKER, injection, 1)

    # Replace the original apiFetch definition so it defers to our static version.
    # This ensures our window._apiFetch wins regardless of script-block order.
    original_apifetch = (
        "async function apiFetch(url, opts = {}) {\n"
        "  try {\n"
        "    const r = await fetch(url, {\n"
        "      headers: { 'Content-Type': 'application/json' },\n"
        "      ...opts,\n"
        "    });\n"
        "    if (!r.ok) {\n"
        "      console.error(url, r.status, await r.text());\n"
        "      return null;\n"
        "    }\n"
        "    return r.json();\n"
        "  } catch (e) {\n"
        "    console.error(url, e);\n"
        "    return null;\n"
        "  }\n"
        "}"
    )
    html = html.replace(
        original_apifetch,
        "async function apiFetch(url, opts = {}) { return window._apiFetch(url, opts); }",
        1,
    )

    # Hide the live-sync buttons in static mode (last-sync info shown via #sync-status instead)
    html = html.replace(
        '<button class="btn btn-ghost btn-sm" id="btn-sync-inc"',
        '<button class="btn btn-ghost btn-sm" id="btn-sync-inc" style="display:none"',
        1,
    )
    html = html.replace(
        '<button class="btn btn-ghost btn-sm" id="btn-sync-full"',
        '<button class="btn btn-ghost btn-sm" id="btn-sync-full" style="display:none"',
        1,
    )
    # Hide power-stream and gear-sync admin buttons
    html = html.replace('id="btn-recompute-power"', 'id="btn-recompute-power" style="display:none"')
    html = html.replace('id="btn-fetch-power"',     'id="btn-fetch-power" style="display:none"')
    html = html.replace('onclick="syncGear()"',     'onclick="syncGear()" style="display:none"')

    return html


# ── FTP upload ─────────────────────────────────────────────────────────────────
def ftp_connect() -> ftplib.FTP_TLS:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode    = ssl.CERT_NONE
    ftp = ftplib.FTP_TLS(context=ctx)
    ftp.connect(FTP_HOST, 21, timeout=30)
    ftp.auth()
    ftp.login(FTP_USER, FTP_PASS)
    ftp.prot_p()
    ftp.set_pasv(True)
    return ftp


def ftp_mkdirs(ftp: ftplib.FTP_TLS, path: str):
    parts, current = path.strip("/").split("/"), ""
    for part in parts:
        current += "/" + part
        try:
            ftp.mkd(current)
        except ftplib.error_perm:
            pass  # already exists


# coach.json health[] keys for the readiness (B10): column -> compact key (cloud/src/model/export.js: COACH_NIGHT_KEYS)
COACH_NIGHT_KEYS = {"hrv_night_ms": "hrvn", "hr_night_min": "hrmin", "sleep_core_min": "core", "sleep_deep_min": "deep",
                    "sleep_rem_min": "rem", "sleep_awake_min": "awake", "resp_rate": "resp", "wrist_temp_c": "temp",
                    # daily scores (B58): wake-ups, bed / wake time (min from midnight of the wake-up date), time in bed
                    "sleep_awakenings": "wakes", "sleep_onset_min": "onset", "sleep_wake_min": "wake", "sleep_inbed_min": "inbed",
                    # daytime heart rate (08:00-20:00, no workouts) and active energy per day
                    "hr_day_bpm": "hrday", "active_kcal": "kcal"}
SLEEP_DETAIL_FIELDS = ("sleep_core_min", "sleep_deep_min", "sleep_rem_min", "sleep_unspec_min", "sleep_awake_min",
                       "sleep_inbed_min", "sleep_awakenings", "sleep_onset_min", "sleep_wake_min", "resp_rate",
                       "spo2_pct", "wrist_temp_c", "hrv_night_ms", "hr_night_min", "hr_day_bpm", "active_kcal")   # B57/B58, see health_inbox.py


def fetch_health_metrics(days: int = 730) -> list:
    with db_connect() as conn:
        if not table_exists(conn, "health_metrics"):
            return []
        have = {r[1] for r in conn.execute("PRAGMA table_info(health_metrics)")}
        sleep = [c for c in SLEEP_DETAIL_FIELDS if c in have]
        extra = "".join(f", {c}" for c in ("vo2max", "weight_kg") + tuple(sleep) if c in have)
        rows = conn.execute(f"""
            SELECT date, hrv_ms, resting_hr, sleep_hours, steps{extra} FROM health_metrics
            WHERE date >= date('now', ?) ORDER BY date""", (f"-{days} days",)).fetchall()
    # sleep detail appears only on nights that have a value (same as the Worker's output)
    return [{k: v for k, v in dict(r).items() if v is not None or k not in SLEEP_DETAIL_FIELDS} for r in rows]


def fetch_vo2max() -> dict:
    """Weekly VO2max: cycling estimate merged with Apple Watch (see vo2max.py)."""
    from vo2max import compute_vo2max
    with db_connect() as conn:
        return compute_vo2max(conn, today=_utcnow().date())


def build_app_files(activities, status, gear, pmc_ranges, tracks, coach, exported_at, vo2=None, power=None) -> dict:
    """JSON files for the iOS app, published next to the web dashboard (app/)."""
    keep = ("id", "name", "sport_type", "start_date_local", "distance", "moving_time",
            "total_elevation_gain", "average_heartrate", "average_watts", "tss",
            "commute", "trainer", "kudos_count")
    acts = [{k: a.get(k) for k in keep} for a in activities]
    for a in acts:
        for k in ("distance", "total_elevation_gain", "average_heartrate", "average_watts"):
            if a[k] is not None:
                a[k] = round(a[k], 1)
    for a, src in zip(acts, activities):          # B83: 'metrics' = ignored for FTP / curve / peaks; "maybe not you" hint
        if src.get("excl"):
            a["excl"] = src["excl"]
        if src.get("suspect"):
            a["suspect"] = True
    with db_connect() as conn:
        excluded = excluded_list(conn)
    pmc = pmc_ranges.get(365) or {}
    health = fetch_health_metrics()
    summary = {
        "version": 1,
        "exported_at": exported_at,
        "last_sync": status.get("last_sync"),
        "activity_count": status.get("count"),
        "ftp": coach.get("ftp"), "max_hr": coach.get("max_hr"),
        "lthr": coach.get("lthr"), "lthr_method": coach.get("lthr_method"),
        "pmc": {k: pmc.get(k) for k in ("dates", "tss", "ctl", "atl", "tsb")},
        "health": health,
        "health_until": health[-1]["date"] if health else None,
        "vo2": vo2,
        "excluded": excluded,
        "gear": [{k: v for k, v in g.items() if k not in ("monthly", "raw_json")} for g in gear],
    }
    dump = lambda o: json.dumps(o, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return {
        "summary.json":    dump(summary),
        "coach.json":      dump(coach),
        "activities.json": dump(acts),
        "tracks.json":     dump(tracks),
        "power.json":      dump(power),
        "coach_engine.js": ENGINE_JS.read_bytes(),
    }


def upload(html_content: str, app_files: dict | None = None):
    print(f"Connecting to {FTP_HOST}…")
    ftp = ftp_connect()
    ftp_mkdirs(ftp, FTP_REMOTE_DIR)
    data        = html_content.encode("utf-8")
    remote_path = f"/{FTP_REMOTE_DIR}/index.html"
    ftp.storbinary(f"STOR {remote_path}", io.BytesIO(data))
    print(f"  Uploaded {len(data)//1024} KB → {remote_path}")
    if app_files:
        ftp_mkdirs(ftp, f"{FTP_REMOTE_DIR}/app")
        for name, blob in app_files.items():
            ftp.storbinary(f"STOR /{FTP_REMOTE_DIR}/app/{name}", io.BytesIO(blob))
        print(f"  Uploaded app data: {', '.join(f'{n} {len(b)//1024} KB' for n, b in app_files.items())}")
    ftp.quit()


# ── Main ───────────────────────────────────────────────────────────────────────
def main():
    local_only = "--local" in sys.argv or "-l" in sys.argv

    if not DB_PATH.exists():
        print(f"ERROR: Database not found ({DB_PATH})")
        sys.exit(1)

    exported_at = _utcnow().isoformat()
    print(f"Reading from {DB_PATH.name}…")

    try:        # B84: re-evaluate exclusion rules (peak data may have arrived); duplicates depend on exclusions
        import exclusions
        from dedupe import run as dedupe_run
        _c = sqlite3.connect(DB_PATH)
        _n, _added, _removed = exclusions.apply(_c)
        if _added or _removed:
            dedupe_run(_c)
        _c.close()
    except Exception as exc:
        print(f"  exclusion rules not applied: {exc}", file=sys.stderr)

    print("  status…")
    status = fetch_status()
    print(f"  {status['count']} activities")

    print("  activities…")
    activities = fetch_activities()

    print("  power curve…")
    power_curve = fetch_power_curve()

    print("  power profile (MMP)…")
    power = fetch_power()

    print("  analytics (EF + zones)…")
    analytics = fetch_analytics()
    print(f"  FTP {analytics['ftp']} W · max HR {analytics['max_hr']} · "
          f"{len(analytics['ef'])} EF rows · {len(analytics['power'])} power-zone rows")

    print("  coach…")
    coach = fetch_coach(analytics)
    coach["durab"] = coach_durability(power)      # B78: durability summary for the engine (model.durability)
    coach["peaks"] = coach_peaks(power)           # session formats: 90-day bests (1, 5, 20 min) for the limiter
    print(f"  {len(coach['activities'])} activities since {coach['window_start']} · "
          f"LTHR {coach['lthr']} bpm ({coach['lthr_method']}) · {coach['power_rides_60d']} power rides in 60 d")

    print("  gear…")
    gear = fetch_gear()

    print("  tracks…")
    tracks = fetch_tracks()
    print(f"  {len(tracks)} polylines")

    print("  countries…")
    track_countries, country_centroids = compute_track_countries(tracks)
    print(f"  {len(track_countries)} tracks geocoded · {len(country_centroids)} countries")

    print("  VO2max…")
    vo2 = fetch_vo2max()
    lv = vo2.get("latest") or {}
    print(f"  VO2max {lv.get('value')} ({lv.get('source')}) · weight {lv.get('weight_kg')} kg "
          f"({lv.get('weight_source')}) · Apple offset {lv.get('offset')}")

    pmc_ranges = {}
    for days in [7, 30, 90, 180, 365, 1095, 3650]:
        print(f"  PMC ({days}d)…")
        pmc_ranges[days] = compute_pmc(days)

    print("  Building HTML…")
    html = generate_html(activities, status, power_curve, gear, pmc_ranges, tracks,
                         track_countries, country_centroids, exported_at, analytics, coach, vo2, power)

    HTML_OUT.write_text(html, encoding="utf-8")
    app_files = build_app_files(activities, status, gear, pmc_ranges, tracks, coach, exported_at, vo2, power)
    APP_OUT.mkdir(exist_ok=True)
    for name, blob in app_files.items():
        (APP_OUT / name).write_bytes(blob)
    size_kb = len(html.encode()) // 1024
    print(f"  Saved {size_kb} KB → {HTML_OUT.name}")

    if not local_only:
        upload(html, app_files)
        print(f"\nDone!  https://braunholz.com/health/")
    else:
        print(f"\nDone (local).  Open: {HTML_OUT}")


if __name__ == "__main__":
    main()
