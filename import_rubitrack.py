#!/usr/bin/env python3
"""
Import a rubiTrack 3+ NSKeyedArchiver bplist file into strava.db.

Each activity becomes a row in `activities` with a negative integer id derived
from its UUID — keeps it safely separated from Strava's positive ids and makes
re-imports idempotent.

Usage:
  python3 import_rubitrack.py /path/to/sports.rubitrack
"""
import hashlib
import io
import json
import plistlib
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from plistlib import UID
from zoneinfo import ZoneInfo

DB_PATH = Path(__file__).parent / "strava.db"
COCOA_EPOCH = datetime(2001, 1, 1, tzinfo=timezone.utc)

# rubiTrack activityType → Strava sport_type
SPORT_MAP = {
    "Biking":           "Ride",
    "Mountain Biking":  "MountainBikeRide",
    "Running":          "Run",
    "Swimming":         "Swim",
    "Hiking":           "Hike",
    "Walking":          "Walk",
    "Inline Skating":   "InlineSkate",
    "Skiing":           "AlpineSki",
    "Cross-Country Skiing": "NordicSki",
    "Rowing":           "Rowing",
    "Yoga":             "Yoga",
    "Gymnastics":       "Workout",
    "Badminton":        "Workout",
}


def deref(o, objs, depth=0, max_depth=12):
    """Recursively resolve UIDs in an NSKeyedArchiver $objects table."""
    if depth > max_depth:
        return f"<depth-cut {type(o).__name__}>"
    if isinstance(o, UID):
        return deref(objs[int(o)], objs, depth + 1, max_depth)
    if isinstance(o, dict):
        out = {}
        for k, v in o.items():
            if k == "$class":
                cls = objs[int(v)] if isinstance(v, UID) else None
                if isinstance(cls, dict):
                    out["__class__"] = cls.get("$classname")
                continue
            out[k] = deref(v, objs, depth + 1, max_depth)
        # Common Cocoa container patterns
        if isinstance(out.get("NS.objects"), list) and isinstance(out.get("NS.keys"), list):
            return dict(zip(out["NS.keys"], out["NS.objects"]))
        if set(out) <= {"NS.objects", "__class__"} and isinstance(out.get("NS.objects"), list):
            return out["NS.objects"]
        if "NS.string" in out:
            return out["NS.string"]
        if "NS.time" in out:
            return out
        return out
    if isinstance(o, list):
        return [deref(v, objs, depth + 1, max_depth) for v in o]
    return o


def to_dt(d_obj):
    if isinstance(d_obj, dict) and "NS.time" in d_obj:
        return COCOA_EPOCH + timedelta(seconds=d_obj["NS.time"])
    if isinstance(d_obj, (int, float)):
        return COCOA_EPOCH + timedelta(seconds=d_obj)
    return None


def stable_id(uuid_str: str) -> int:
    """Negative 56-bit int from MD5(uuid) — safely outside Strava's id space."""
    return -int.from_bytes(hashlib.md5(uuid_str.encode()).digest()[:7], "big")


def parse_file(path: Path):
    raw = plistlib.load(open(path, "rb"))
    objs = raw["$objects"]
    container = objs[1]
    keys = [k for k in container if k != "$class"]
    print(f"  {len(keys)} entries in container")

    rows = []
    skipped = 0
    for k in keys:
        obj = objs[int(container[k])]
        if not isinstance(obj, dict) or "NS.data" not in obj:
            skipped += 1
            continue
        inner = plistlib.load(io.BytesIO(obj["NS.data"]))
        iobjs = inner["$objects"]
        top = inner["$top"]
        if "activity" not in top:
            skipped += 1
            continue
        a = deref(iobjs[int(top["activity"])], iobjs, max_depth=4)
        if not isinstance(a, dict):
            skipped += 1
            continue

        dt_utc = to_dt(a.get("date"))
        if dt_utc is None:
            skipped += 1
            continue

        tz_name = a.get("timeZoneName") or "UTC"
        try:
            tz = ZoneInfo(tz_name)
            dt_local = dt_utc.astimezone(tz)
        except Exception:
            dt_local = dt_utc

        sport_raw  = a.get("activityType") or "Workout"
        sport_type = SPORT_MAP.get(sport_raw, "Workout")
        uid        = a.get("uniqueId") or k
        location   = a.get("location") or ""
        notes_obj  = a.get("notes")
        notes      = notes_obj.get("NSString", "") if isinstance(notes_obj, dict) else ""

        # Default name: "<weekday morning/afternoon/evening> <sport>" from local time
        hour = dt_local.hour
        tod  = "Morning" if hour < 12 else "Afternoon" if hour < 18 else "Evening"
        sport_label = sport_raw or "Workout"
        name = f"{tod} {sport_label}"
        if location:
            name += f" — {location}"

        rows.append({
            "id":                   stable_id(uid),
            "name":                 name,
            "sport_type":           sport_type,
            "start_date":           dt_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "start_date_local":     dt_local.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "distance":             float(a.get("ndistance") or a.get("nrawDistance") or 0) or None,
            "moving_time":          int(a.get("nduration") or 0) or None,
            "elapsed_time":         int(a.get("nrawDuration") or a.get("nduration") or 0) or None,
            "total_elevation_gain": float(a.get("nascent") or 0) or None,
            "average_speed":        float(a.get("naverageSpeed") or 0) or None,
            "max_speed":            float(a.get("nmaxSpeed") or 0) or None,
            "average_heartrate":    float(a.get("naverageHeartrate") or 0) or None,
            "max_heartrate":        float(a.get("nmaxHeartrate") or 0) or None,
            "average_watts":        float(a.get("naveragePower") or 0) or None,
            "max_watts":            float(a.get("nmaxPower") or 0) or None,
            "weighted_avg_watts":   None,
            "average_cadence":      float(a.get("naverageCadence") or 0) or None,
            "calories":             float(a.get("ncalories") or 0) or None,
            "kudos_count":          0,
            "suffer_score":         None,
            "achievement_count":    0,
            "pr_count":             0,
            "trainer":              0,
            "commute":              0,
            "description":          notes,
            "raw_json":             json.dumps({
                "source":          "rubitrack",
                "rubitrack_uuid":  uid,
                "rubitrack_type":  sport_raw,
                "location":        location,
                "timeZoneName":    tz_name,
            }),
            "synced_at":            datetime.now(timezone.utc).isoformat(),
        })

    print(f"  parsed {len(rows)} activities, skipped {skipped}")
    return rows


def upsert(rows):
    conn = sqlite3.connect(DB_PATH)
    conn.execute("BEGIN")
    n = 0
    for r in rows:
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
        """, r)
        n += 1
    conn.commit()
    conn.close()
    return n


def main():
    if len(sys.argv) < 2:
        print("usage: import_rubitrack.py <sports.rubitrack>")
        sys.exit(1)
    path = Path(sys.argv[1])
    if not path.exists():
        print(f"ERROR: {path} not found"); sys.exit(1)
    print(f"Reading {path.name} ({path.stat().st_size // 1024 // 1024} MB)…")
    rows = parse_file(path)
    if not rows:
        print("Nothing to import."); return
    by_year = {}
    for r in rows:
        y = r["start_date_local"][:4]
        by_year[y] = by_year.get(y, 0) + 1
    print("By year:", ", ".join(f"{y}={n}" for y, n in sorted(by_year.items())))
    n = upsert(rows)
    print(f"\n{n} activities upserted into {DB_PATH.name}.")


if __name__ == "__main__":
    main()
