#!/usr/bin/env python3
"""
Import Garmin TCX files into strava.db.

Each .tcx (or .gpx) file becomes a row in `activities` with a negative integer
id derived from the filename, and a Google-encoded polyline written to
raw_json.map.summary_polyline so the Map tab can render it.

Usage:
  python3 import_tcx.py /path/to/folder
  python3 import_tcx.py /path/to/file.tcx [...]
"""
import hashlib
import json
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path(__file__).parent / "strava.db"

TCX_NS = "{http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2}"
GPX_NS = "{http://www.topografix.com/GPX/1/1}"
EXT_NS = "{http://www.garmin.com/xmlschemas/ActivityExtension/v2}"

SPORT_MAP = {
    "Running":   "Run",
    "Biking":    "Ride",
    "Cycling":   "Ride",
    "Other":     "Workout",
    "Swimming":  "Swim",
    "Hiking":    "Hike",
    "Walking":   "Walk",
}


def encode_polyline(points: list[tuple[float, float]]) -> str:
    """Google polyline encoding (lat, lon) — precision 5."""
    out, prev_lat, prev_lon = [], 0, 0
    for lat, lon in points:
        ilat, ilon = round(lat * 1e5), round(lon * 1e5)
        for v in (ilat - prev_lat, ilon - prev_lon):
            v = ~(v << 1) if v < 0 else (v << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1f)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


def parse_tcx(path: Path) -> dict | None:
    try:
        root = ET.parse(path).getroot()
    except Exception as e:
        print(f"  skip {path.name}: parse error {e}")
        return None

    act = root.find(f".//{TCX_NS}Activity")
    if act is None:
        return None
    sport_raw = act.get("Sport") or "Other"
    aid       = act.findtext(f"{TCX_NS}Id") or ""

    laps = act.findall(f"{TCX_NS}Lap")
    if not laps:
        return None

    total_secs = 0.0
    total_dist = 0.0
    total_cal  = 0.0
    hr_vals    = []
    max_hr     = 0
    speeds     = []

    points: list[tuple[float, float]] = []
    elevations: list[float] = []
    cadences   = []

    for lap in laps:
        try:
            total_secs += float(lap.findtext(f"{TCX_NS}TotalTimeSeconds") or 0)
            total_dist += float(lap.findtext(f"{TCX_NS}DistanceMeters") or 0)
            total_cal  += float(lap.findtext(f"{TCX_NS}Calories") or 0)
        except ValueError:
            pass
        ms = lap.findtext(f"{TCX_NS}MaximumSpeed")
        if ms:
            try: speeds.append(float(ms))
            except ValueError: pass
        avg_hr_el = lap.find(f"{TCX_NS}AverageHeartRateBpm/{TCX_NS}Value")
        if avg_hr_el is not None and avg_hr_el.text:
            try: hr_vals.append(float(avg_hr_el.text))
            except ValueError: pass
        max_hr_el = lap.find(f"{TCX_NS}MaximumHeartRateBpm/{TCX_NS}Value")
        if max_hr_el is not None and max_hr_el.text:
            try: max_hr = max(max_hr, int(max_hr_el.text))
            except ValueError: pass

        for tp in lap.findall(f"{TCX_NS}Track/{TCX_NS}Trackpoint"):
            pos = tp.find(f"{TCX_NS}Position")
            if pos is not None:
                lat_el = pos.find(f"{TCX_NS}LatitudeDegrees")
                lon_el = pos.find(f"{TCX_NS}LongitudeDegrees")
                if lat_el is not None and lon_el is not None:
                    try:
                        points.append((float(lat_el.text), float(lon_el.text)))
                    except (TypeError, ValueError):
                        pass
            alt = tp.findtext(f"{TCX_NS}AltitudeMeters")
            if alt:
                try: elevations.append(float(alt))
                except ValueError: pass
            cad = tp.findtext(f"{TCX_NS}Cadence")
            if cad:
                try: cadences.append(float(cad))
                except ValueError: pass

    # Start time: prefer Activity.Id, else first trackpoint Time
    start_dt = None
    if aid:
        try:
            start_dt = datetime.fromisoformat(aid.replace("Z", "+00:00"))
        except ValueError:
            pass
    if start_dt is None:
        first_t = act.find(f".//{TCX_NS}Trackpoint/{TCX_NS}Time")
        if first_t is not None and first_t.text:
            try:
                start_dt = datetime.fromisoformat(first_t.text.replace("Z", "+00:00"))
            except ValueError:
                pass
    if start_dt is None:
        return None
    start_dt = start_dt.astimezone(timezone.utc)

    # Elevation gain: sum of positive deltas
    elev_gain = 0.0
    for i in range(1, len(elevations)):
        d = elevations[i] - elevations[i - 1]
        if d > 0:
            elev_gain += d

    avg_speed = (total_dist / total_secs) if total_secs > 0 else None
    max_speed = max(speeds) if speeds else None
    avg_hr    = sum(hr_vals) / len(hr_vals) if hr_vals else None
    avg_cad   = sum(cadences) / len(cadences) if cadences else None

    polyline = encode_polyline(_simplify(points)) if points else ""

    return {
        "filename":   path.name,
        "sport_raw":  sport_raw,
        "start_dt":   start_dt,
        "distance":   total_dist or None,
        "duration":   int(total_secs) or None,
        "calories":   total_cal or None,
        "elev_gain":  elev_gain or None,
        "avg_speed":  avg_speed,
        "max_speed":  max_speed,
        "avg_hr":     avg_hr,
        "max_hr":     float(max_hr) if max_hr else None,
        "avg_cadence": avg_cad,
        "polyline":   polyline,
        "n_points":   len(points),
    }


def parse_gpx(path: Path) -> dict | None:
    """Best-effort GPX parser (used for the lone .gpx in the folder)."""
    try:
        root = ET.parse(path).getroot()
    except Exception:
        return None
    pts = []
    elevations = []
    times = []
    for trkpt in root.findall(f".//{GPX_NS}trkpt"):
        try:
            pts.append((float(trkpt.get("lat")), float(trkpt.get("lon"))))
        except (TypeError, ValueError):
            continue
        ele = trkpt.findtext(f"{GPX_NS}ele")
        if ele:
            try: elevations.append(float(ele))
            except ValueError: pass
        t = trkpt.findtext(f"{GPX_NS}time")
        if t:
            try: times.append(datetime.fromisoformat(t.replace("Z", "+00:00")))
            except ValueError: pass
    if not pts or not times:
        return None
    start_dt = times[0].astimezone(timezone.utc)
    duration = int((times[-1] - times[0]).total_seconds())
    # Distance via haversine
    import math
    total_dist = 0.0
    for i in range(1, len(pts)):
        lat1, lon1 = pts[i - 1]; lat2, lon2 = pts[i]
        dlat = math.radians(lat2 - lat1); dlon = math.radians(lon2 - lon1)
        a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
        total_dist += 2 * 6371000 * math.asin(math.sqrt(a))
    elev_gain = sum(max(0, elevations[i] - elevations[i - 1]) for i in range(1, len(elevations)))
    return {
        "filename": path.name, "sport_raw": "Other",
        "start_dt": start_dt, "distance": total_dist, "duration": duration,
        "calories": None, "elev_gain": elev_gain or None,
        "avg_speed": total_dist / duration if duration else None,
        "max_speed": None, "avg_hr": None, "max_hr": None, "avg_cadence": None,
        "polyline": encode_polyline(_simplify(pts)), "n_points": len(pts),
    }


def _simplify(points: list[tuple[float, float]], max_n: int = 600) -> list[tuple[float, float]]:
    """Keep at most max_n points by uniform decimation — good enough for a map view."""
    if len(points) <= max_n:
        return points
    step = len(points) / max_n
    return [points[int(i * step)] for i in range(max_n)] + [points[-1]]


def stable_id(filename: str) -> int:
    return -int.from_bytes(hashlib.md5(filename.encode()).digest()[:7], "big")


def to_row(p: dict) -> dict:
    sport = SPORT_MAP.get(p["sport_raw"], "Workout")
    dt    = p["start_dt"]
    name  = f"{dt.strftime('%H:%M')} {p['sport_raw']} (Garmin)"
    return {
        "id":                   stable_id(p["filename"]),
        "name":                 name,
        "sport_type":           sport,
        "start_date":           dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "start_date_local":     dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "distance":             p["distance"],
        "moving_time":          p["duration"],
        "elapsed_time":         p["duration"],
        "total_elevation_gain": p["elev_gain"],
        "average_speed":        p["avg_speed"],
        "max_speed":            p["max_speed"],
        "average_heartrate":    p["avg_hr"],
        "max_heartrate":        p["max_hr"],
        "average_watts":        None,
        "max_watts":            None,
        "weighted_avg_watts":   None,
        "average_cadence":      p["avg_cadence"],
        "calories":             p["calories"],
        "kudos_count":          0,
        "suffer_score":         None,
        "achievement_count":    0,
        "pr_count":             0,
        "trainer":              0,
        "commute":              0,
        "description":          "",
        "raw_json":             json.dumps({
            "source":   "garmin_tcx",
            "filename": p["filename"],
            "n_points": p["n_points"],
            "map":      {"summary_polyline": p["polyline"]} if p["polyline"] else {},
        }),
        "synced_at":            datetime.now(timezone.utc).isoformat(),
    }


def collect(paths: list[Path]) -> list[Path]:
    out = []
    for p in paths:
        if p.is_dir():
            for ext in ("*.tcx", "*.TCX", "*.gpx", "*.GPX"):
                out.extend(sorted(p.glob(ext)))
        elif p.is_file():
            out.append(p)
    return out


def main():
    if len(sys.argv) < 2:
        print("usage: import_tcx.py <file-or-folder> [...]"); sys.exit(1)
    files = collect([Path(a) for a in sys.argv[1:]])
    print(f"Found {len(files)} files")

    parsed = []
    for f in files:
        suffix = f.suffix.lower()
        p = parse_tcx(f) if suffix == ".tcx" else parse_gpx(f) if suffix == ".gpx" else None
        if p:
            parsed.append(p)

    print(f"Parsed {len(parsed)} activities")
    if not parsed:
        return

    by_year: dict[str, int] = {}
    with_poly = 0
    for p in parsed:
        y = p["start_dt"].strftime("%Y")
        by_year[y] = by_year.get(y, 0) + 1
        if p["polyline"]:
            with_poly += 1
    print("By year:", ", ".join(f"{y}={n}" for y, n in sorted(by_year.items())))
    print(f"With polyline: {with_poly}/{len(parsed)}")

    conn = sqlite3.connect(DB_PATH)
    for p in parsed:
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
            )
        """, to_row(p))
    conn.commit()
    conn.close()
    print(f"Upserted {len(parsed)} into {DB_PATH.name}.")


if __name__ == "__main__":
    main()
