#!/usr/bin/env python3
"""
Import FIT activity files (Garmin, Wahoo, Hammerhead, COROS, Zwift, MyWhoosh, ...) into strava.db.

Every session in a .fit / .fit.gz / .zip (Garmin "Export original") file becomes one row in
`activities` in the same shape daily_sync.py writes for Strava activities, plus the per-second
watts stream (`activity_streams`), best efforts (`power_efforts`) and NP (`activity_metrics`),
so load_model.py / export_static.py / workouts_lib.py treat it exactly like a Strava ride.

* Self-contained: the FIT decoder below needs only the standard library (the production venv
  has no FIT package). Enum names live in fit_profile.py (generated).
* Ids: negative, derived from file_id serial_number + time_created (+ session index), at most
  2^52 so they stay exact in JavaScript. Strava ids are positive, so they can never collide.
  Re-importing the same file gives the same id and upserts (idempotent).
* Duplicates: a FIT activity always stays its own row; Strava rows are never modified. When
  it overlaps another recording of the same session (typically the Strava copy of the same
  Garmin ride), reconcile() runs dedupe.py for the affected dates, which writes the pair to
  `activity_duplicates` and hides the lower-quality copy (real power > HR > completeness,
  power/HR only count with >= 75 % of the moving time; on a full tie the Strava row is kept).
  Works both ways: FIT first / Strava later is caught by the next dedupe run.
* Inbox: files dropped into inbox/fit/ are imported by import_inbox(conn) and moved to
  inbox/fit_archive/YYYY-MM/ (or inbox/fit_failed/ when unreadable). Nothing is deleted.

Usage:
  python3 fit_import.py ride.fit [more.fit ...] [--db strava.db] [--dry-run]
  python3 fit_import.py --inbox [--db strava.db] [--dry-run]
"""
import argparse
import gzip
import hashlib
import io
import json
import math
import os
import re
import shutil
import sqlite3
import struct
import sys
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import fit_profile as P

HERE        = Path(__file__).parent
DB_PATH     = HERE / "strava.db"
INBOX_DIR   = Path(os.environ.get("FIT_INBOX_DIR") or HERE / "inbox" / "fit")
ARCHIVE_DIR = INBOX_DIR.parent / "fit_archive"
FAILED_DIR  = INBOX_DIR.parent / "fit_failed"
DEFAULT_TZ  = os.environ.get("FIT_DEFAULT_TZ", "Europe/Berlin")   # only when the file has no local time

# Same durations and algorithms as daily_sync.py (kept in sync by hand: importing daily_sync
# would require the Strava credentials in .env).
POWER_DURATIONS = [5, 10, 30, 60, 120, 180, 300, 600, 1200, 1800, 3600, 5400, 7200, 10800]

FIT_EPOCH  = 631065600          # 1989-12-31T00:00:00Z
INTERP_MAX = 30                 # gaps up to this many seconds are interpolated, longer = pause
MIN_DURATION = 60               # sessions shorter than this are skipped
MAX_UNREAD = 0.10               # corrupt files: refuse if more than this share could not be read


class FitError(Exception):
    pass


# ══ 1. FIT decoder ═══════════════════════════════════════════════════════════════════════════
# Spec: FIT Protocol (Garmin FIT SDK). File = 12/14-byte header, records, 2-byte CRC; files may be
# chained. Record header bit 7 = compressed timestamp, bit 6 = definition, bit 5 = developer data.

# base type number (low 5 bits) -> (struct code, size, invalid value)
_BASE = {
    0: ("B", 1, 0xFF), 1: ("b", 1, 0x7F), 2: ("B", 1, 0xFF), 3: ("h", 2, 0x7FFF),
    4: ("H", 2, 0xFFFF), 5: ("i", 4, 0x7FFFFFFF), 6: ("I", 4, 0xFFFFFFFF), 7: ("s", 1, None),
    8: ("f", 4, "nan"), 9: ("d", 8, "nan"), 10: ("B", 1, 0), 11: ("H", 2, 0), 12: ("I", 4, 0),
    13: ("B", 1, 0xFF), 14: ("q", 8, 0x7FFFFFFFFFFFFFFF), 15: ("Q", 8, 0xFFFFFFFFFFFFFFFF),
    16: ("Q", 8, 0),
}

# Messages we decode: global number -> name. Everything else is skipped by size.
MSG = {0: "file_id", 12: "sport", 18: "session", 20: "record", 21: "event", 23: "device_info",
       26: "workout", 27: "workout_step", 34: "activity"}

# field number -> (name, scale, offset). Values are raw/scale - offset.
FIELDS = {
    "file_id":     {0: ("type", 1, 0), 1: ("manufacturer", 1, 0), 2: ("product", 1, 0),
                    3: ("serial_number", 1, 0), 4: ("time_created", 1, 0), 8: ("product_name", 1, 0)},
    "sport":       {0: ("sport", 1, 0), 1: ("sub_sport", 1, 0), 3: ("name", 1, 0)},
    "session":     {253: ("timestamp", 1, 0), 0: ("event", 1, 0), 2: ("start_time", 1, 0),
                    3: ("start_lat", 1, 0), 4: ("start_lon", 1, 0), 5: ("sport", 1, 0),
                    6: ("sub_sport", 1, 0), 7: ("total_elapsed_time", 1000, 0),
                    8: ("total_timer_time", 1000, 0), 9: ("total_distance", 100, 0),
                    11: ("total_calories", 1, 0), 14: ("avg_speed", 1000, 0),
                    15: ("max_speed", 1000, 0), 16: ("avg_heart_rate", 1, 0),
                    17: ("max_heart_rate", 1, 0), 18: ("avg_cadence", 1, 0),
                    20: ("avg_power", 1, 0), 21: ("max_power", 1, 0), 22: ("total_ascent", 1, 0),
                    23: ("total_descent", 1, 0), 34: ("normalized_power", 1, 0),
                    48: ("total_work", 1, 0), 110: ("sport_profile_name", 1, 0),
                    124: ("enhanced_avg_speed", 1000, 0), 125: ("enhanced_max_speed", 1000, 0)},
    "record":      {253: ("timestamp", 1, 0), 0: ("lat", 1, 0), 1: ("lon", 1, 0),
                    2: ("altitude", 5, 500), 3: ("heart_rate", 1, 0), 4: ("cadence", 1, 0),
                    5: ("distance", 100, 0), 6: ("speed", 1000, 0), 7: ("power", 1, 0),
                    73: ("enhanced_speed", 1000, 0), 78: ("enhanced_altitude", 5, 500)},
    "event":       {253: ("timestamp", 1, 0), 0: ("event", 1, 0), 1: ("event_type", 1, 0)},
    "device_info": {253: ("timestamp", 1, 0), 0: ("device_index", 1, 0), 1: ("device_type", 1, 0),
                    2: ("manufacturer", 1, 0), 3: ("serial_number", 1, 0), 4: ("product", 1, 0),
                    5: ("software_version", 100, 0), 25: ("source_type", 1, 0),
                    27: ("product_name", 1, 0)},
    "workout":     {4: ("sport", 1, 0), 6: ("num_valid_steps", 1, 0), 8: ("wkt_name", 1, 0)},
    # duration_value: ms for a time step, step to loop back to for a repeat step (target_value = repeat count)
    "workout_step": {254: ("message_index", 1, 0), 0: ("wkt_step_name", 1, 0), 1: ("duration_type", 1, 0),
                     2: ("duration_value", 1, 0), 3: ("target_type", 1, 0), 4: ("target_value", 1, 0),
                     5: ("custom_target_value_low", 1, 0), 6: ("custom_target_value_high", 1, 0),
                     7: ("intensity", 1, 0), 8: ("notes", 1, 0)},
    "activity":    {253: ("timestamp", 1, 0), 0: ("total_timer_time", 1000, 0),
                    1: ("num_sessions", 1, 0), 5: ("local_timestamp", 1, 0)},
}

_CRC_TABLE = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
              0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]


def fit_crc(data: bytes, crc: int = 0) -> int:
    for b in data:
        tmp = _CRC_TABLE[crc & 0xF]
        crc = (crc >> 4) & 0x0FFF
        crc = crc ^ tmp ^ _CRC_TABLE[b & 0xF]
        tmp = _CRC_TABLE[crc & 0xF]
        crc = (crc >> 4) & 0x0FFF
        crc = crc ^ tmp ^ _CRC_TABLE[(b >> 4) & 0xF]
    return crc


def _compile(arch: int, fdefs: list):
    """Build one struct for a definition: [(field_num, kind, count)], struct.Struct."""
    fmt, layout = ["<>"[arch]], []
    for num, size, btype in fdefs:
        code, bsize, inv = _BASE.get(btype & 0x1F, ("B", 1, 0xFF))
        if code == "s" or size % bsize:            # strings and misaligned fields -> raw bytes
            fmt.append(f"{size}s")
            layout.append((num, "str" if code == "s" else "raw", 1, None))
        else:
            n = size // bsize
            fmt.append(f"{n}{code}")
            layout.append((num, code, n, inv))
    return layout, struct.Struct("".join(fmt))


def _clean(code, inv, vals):
    out = []
    for v in vals:
        if inv == "nan":
            if v != v or v in (float("inf"), float("-inf")) or abs(v) > 3.0e38:
                v = None
        elif v == inv:
            v = None
        out.append(v)
    return out


def decode_fit(data: bytes) -> dict:
    """Decode the messages listed in MSG. Returns
    {'messages': {name: [ {field: value} ]}, 'warnings': [...], 'truncated': bool}.
    Raises FitError if the data is not a FIT file at all."""
    msgs = {n: [] for n in MSG.values()}
    warnings, truncated = [], False
    pos, nfiles, unread = 0, 0, 0
    while pos + 12 <= len(data):
        hsize = data[pos]
        if hsize not in (12, 14) or data[pos + 8:pos + 12] != b".FIT":
            if nfiles == 0:
                raise FitError("not a FIT file (bad header)")
            warnings.append(f"trailing garbage after FIT file #{nfiles} at byte {pos}")
            break
        data_size = struct.unpack_from("<I", data, pos + 4)[0]
        if hsize == 14:
            hcrc = struct.unpack_from("<H", data, pos + 12)[0]
            if hcrc and hcrc != fit_crc(data[pos:pos + 12]):
                warnings.append("header CRC mismatch")
        start, end = pos + hsize, pos + hsize + data_size
        if data_size == 0 or end > len(data):
            warnings.append("data size in header exceeds file length (truncated file)")
            truncated, end = True, len(data)
        elif end + 2 <= len(data):
            if struct.unpack_from("<H", data, end)[0] != fit_crc(data[pos:end]):
                warnings.append("file CRC mismatch")
        else:
            truncated = True
            warnings.append("file CRC missing (truncated file)")
        nfiles += 1
        stop = _decode_records(data, start, end, msgs, warnings)
        if stop is not None:
            truncated = True
            unread = max(unread, end - stop)
            break
        pos = end + 2
    if nfiles == 0:
        raise FitError("not a FIT file (too short)")
    return {"messages": msgs, "warnings": warnings, "truncated": truncated,
            "unread_share": round(unread / max(1, len(data)), 3)}


def _decode_records(data, pos, end, msgs, warnings):
    """Decode records in data[pos:end]. Returns None when complete, else the byte offset
    where decoding had to stop (truncated / corrupt)."""
    defs = {}
    last_ts = None
    while pos < end:
        hdr = data[pos]
        pos += 1
        if hdr & 0x80:                                    # compressed timestamp data message
            local, offset = (hdr >> 5) & 0x3, hdr & 0x1F
            if last_ts is not None:
                ts = (last_ts & ~0x1F) + offset
                if offset < (last_ts & 0x1F):
                    ts += 0x20
                last_ts = ts
            else:
                ts = None
            d = defs.get(local)
        elif hdr & 0x40:                                  # definition message
            local, dev = hdr & 0x0F, hdr & 0x20
            if pos + 5 > end:
                warnings.append(f"truncated definition at byte {pos}")
                return pos
            arch = data[pos + 1]
            gnum = struct.unpack_from("<>"[arch & 1] + "H", data, pos + 2)[0]
            nf = data[pos + 4]
            pos += 5
            if pos + 3 * nf > end:
                warnings.append(f"truncated definition at byte {pos}")
                return pos
            fdefs = [tuple(data[pos + 3 * i:pos + 3 * i + 3]) for i in range(nf)]
            pos += 3 * nf
            dev_size = 0
            if dev:
                if pos + 1 > end:
                    return pos
                nd = data[pos]
                pos += 1
                if pos + 3 * nd > end:
                    warnings.append(f"truncated definition at byte {pos}")
                    return pos
                dev_size = sum(data[pos + 3 * i + 1] for i in range(nd))
                pos += 3 * nd
            size = sum(f[1] for f in fdefs) + dev_size
            name = MSG.get(gnum)
            comp = _compile(arch & 1, fdefs) if name else (None, None)
            ts_off, off = None, 0                 # where field 253 sits, for skipped messages
            for fnum, fsize, _bt in fdefs:
                if fnum == 253 and fsize == 4:
                    ts_off = off
                off += fsize
            defs[local] = (name, size, comp[0], comp[1], (ts_off, "<>"[arch & 1] + "I"))
            continue
        else:
            local = hdr & 0x0F
            ts = None
            d = defs.get(local)
        if d is None:
            warnings.append(f"data message for undefined local type {local} at byte {pos - 1}; "
                            "rest of file unreadable")
            return pos - 1
        name, size, layout, st, (ts_off, ts_fmt) = d
        if pos + size > end:
            warnings.append(f"truncated record at byte {pos - 1}")
            return pos - 1
        if name is None:                              # not needed: skip, but keep the timestamp
            if ts_off is not None:                    # base for compressed timestamps
                v = struct.unpack_from(ts_fmt, data, pos + ts_off)[0]
                if v != 0xFFFFFFFF:
                    last_ts = v
            pos += size
            continue
        raw = st.unpack_from(data, pos)
        pos += size
        fmap = FIELDS[name]
        rec, i = {}, 0
        for num, code, n, inv in layout:
            if code == "str":
                v = raw[i].split(b"\x00", 1)[0].decode("utf-8", "replace") or None
                i += 1
            elif code == "raw":
                v = None
                i += 1
            else:
                vals = _clean(code, inv, raw[i:i + n])
                i += n
                v = vals[0] if n == 1 else (vals if any(x is not None for x in vals) else None)
            if num == 253 and isinstance(v, int):
                last_ts = v
            f = fmap.get(num)
            if f is None or v is None or isinstance(v, list):
                continue
            fname, scale, off = f
            rec[fname] = v / scale - off if (scale != 1 or off) else v
        if hdr & 0x80 and ts is not None and "timestamp" not in rec:
            rec["timestamp"] = ts
        msgs[name].append(rec)
    return None


# ══ 2. FIT -> activity mapping ═══════════════════════════════════════════════════════════════

def _fit_dt(ts) -> datetime | None:
    if ts is None:
        return None
    if ts < 0x10000000:            # "system time" (seconds since device power-on), not a date
        return None
    return datetime.fromtimestamp(FIT_EPOCH + ts, timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _semi(v):
    return v * (180.0 / 2 ** 31) if v is not None else None


# FIT sport / sub_sport -> (Strava sport_type, trainer, commute). Sub-sport rules win.
_SUB_RULES = {
    # (sport, sub_sport): result ; sport None = any sport
    ("cycling", "indoor_cycling"): ("VirtualRide", 1, 0),
    ("cycling", "virtual_activity"): ("VirtualRide", 1, 0),
    ("cycling", "spin"): ("VirtualRide", 1, 0),
    ("cycling", "mountain"): ("MountainBikeRide", 0, 0),
    ("cycling", "downhill"): ("MountainBikeRide", 0, 0),
    ("cycling", "bmx"): ("MountainBikeRide", 0, 0),
    ("cycling", "gravel_cycling"): ("GravelRide", 0, 0),
    ("cycling", "cyclocross"): ("GravelRide", 0, 0),
    ("cycling", "e_bike_mountain"): ("EMountainBikeRide", 0, 0),
    ("cycling", "e_bike_fitness"): ("EBikeRide", 0, 0),
    ("cycling", "hand_cycling"): ("Handcycle", 0, 0),
    ("cycling", "indoor_hand_cycling"): ("Handcycle", 1, 0),
    ("cycling", "commuting"): ("Ride", 0, 1),
    ("e_biking", "e_bike_mountain"): ("EMountainBikeRide", 0, 0),
    ("running", "trail"): ("TrailRun", 0, 0),
    ("running", "treadmill"): ("Run", 1, 0),
    ("running", "indoor_running"): ("Run", 1, 0),
    ("running", "virtual_activity"): ("VirtualRun", 1, 0),
    ("walking", "indoor_walking"): ("Walk", 1, 0),
    ("rowing", "indoor_rowing"): ("Rowing", 1, 0),
    ("rowing", "virtual_activity"): ("VirtualRow", 1, 0),
    ("fitness_equipment", "indoor_rowing"): ("Rowing", 1, 0),
    ("fitness_equipment", "indoor_cycling"): ("VirtualRide", 1, 0),
    ("fitness_equipment", "treadmill"): ("Run", 1, 0),
    ("fitness_equipment", "elliptical"): ("Elliptical", 1, 0),
    ("fitness_equipment", "stair_climbing"): ("StairStepper", 1, 0),
    ("fitness_equipment", "indoor_skiing"): ("NordicSki", 1, 0),
    ("fitness_equipment", "strength_training"): ("WeightTraining", 1, 0),
    ("training", "strength_training"): ("WeightTraining", 0, 0),
    ("training", "yoga"): ("Yoga", 0, 0),
    ("training", "pilates"): ("Pilates", 0, 0),
    ("training", "hiit"): ("HighIntensityIntervalTraining", 0, 0),
    ("cross_country_skiing", "backcountry"): ("BackcountrySki", 0, 0),
    ("alpine_skiing", "backcountry"): ("BackcountrySki", 0, 0),
    ("racket", "padel"): ("Padel", 0, 0),
    ("racket", "pickleball"): ("Pickleball", 0, 0),
    ("racket", "badminton"): ("Badminton", 0, 0),
    ("racket", "squash"): ("Squash", 0, 0),
    ("racket", "table_tennis"): ("TableTennis", 0, 0),
    ("racket", "racquetball"): ("Racquetball", 0, 0),
}
_SPORT_RULES = {
    "cycling": "Ride", "e_biking": "EBikeRide", "running": "Run", "walking": "Walk",
    "hiking": "Hike", "mountaineering": "Hike", "swimming": "Swim", "rowing": "Rowing",
    "cross_country_skiing": "NordicSki", "alpine_skiing": "AlpineSki", "snowboarding": "Snowboard",
    "paddling": "Canoeing", "kayaking": "Kayaking", "stand_up_paddleboarding": "StandUpPaddling",
    "inline_skating": "InlineSkate", "rock_climbing": "RockClimbing", "snowshoeing": "Snowshoe",
    "ice_skating": "IceSkate", "surfing": "Surfing", "windsurfing": "Windsurf",
    "kitesurfing": "Kitesurf", "sailing": "Sail", "golf": "Golf", "soccer": "Soccer",
    "tennis": "Tennis", "hiit": "HighIntensityIntervalTraining", "training": "Workout",
    "fitness_equipment": "Workout", "wheelchair_push_walk": "Wheelchair",
    "wheelchair_push_run": "Wheelchair", "floor_climbing": "StairStepper",
}

def map_sport(sport_num, sub_num) -> tuple:
    sport = P.SPORT.get(sport_num, "generic") if sport_num is not None else "generic"
    sub = P.SUB_SPORT.get(sub_num, "generic") if sub_num is not None else "generic"
    if (sport, sub) in _SUB_RULES:
        return _SUB_RULES[(sport, sub)] + (sport, sub)
    st = _SPORT_RULES.get(sport, "Workout")
    trainer = 1 if sub in ("treadmill", "indoor_cycling", "indoor_rowing", "virtual_activity",
                           "indoor_running", "indoor_walking") else 0
    return st, trainer, 0, sport, sub


_BRAND = {"garmin": "Garmin", "wahoo_fitness": "Wahoo", "hammerhead": "Hammerhead Karoo",
          "zwift": "Zwift", "mywhoosh": "MyWhoosh", "coros": "COROS", "suunto": "Suunto",
          "stryd": "Stryd", "strava": "Strava App", "sigmasport": "Sigma", "bryton": "Bryton",
          "trainer_road": "TrainerRoad", "the_sufferfest": "Wahoo SYSTM", "tacx": "Tacx",
          "development": "FIT", "dynastream": "Garmin", "dynastream_oem": "Garmin",
          "concept2": "Concept2", "wattbike": "Wattbike", "elite": "Elite", "magene": "Magene",
          "igpsport": "iGPSPORT", "lezyne": "Lezyne", "polar_electro": "Polar",
          "RGT_cycling": "RGT"}
_WAHOO_PRODUCT = {28: "ELEMNT", 31: "ELEMNT BOLT"}
_BIKE_DEVICE = re.compile(r"\b(Edge|ELEMNT|Karoo|Zwift|MyWhoosh|Bryton|Lezyne|iGPSPORT|Magene|Sigma)\b", re.I)


def _pretty_product(s: str) -> str:
    s = re.sub(r"([a-z])(\d)", r"\1 \2", s).replace("_", " ").split()
    out = []
    for t in s:
        if t == "fr":
            out.append("Forerunner")
        elif t in ("hr", "lte", "xt", "gps"):
            out.append(t.upper())
        elif any(c.isdigit() for c in t):
            out.append(t.upper())
        elif t in ("fenix", "epix"):
            out.append(t)
        else:
            out.append(t.capitalize())
    return " ".join(out)


def device_name(manufacturer, product, product_name=None) -> str | None:
    man = P.MANUFACTURER.get(manufacturer) if manufacturer is not None else None
    brand = _BRAND.get(man) or (man.replace("_", " ").title() if man else None)
    if product_name:
        if brand is None or brand.split()[0].lower() in product_name.lower():
            return product_name
        return f"{brand} {product_name}"
    if man in ("garmin", "dynastream", "dynastream_oem") and product in P.GARMIN_PRODUCT:
        return f"Garmin {_pretty_product(P.GARMIN_PRODUCT[product])}"
    if man == "wahoo_fitness" and product in _WAHOO_PRODUCT:
        return f"Wahoo {_WAHOO_PRODUCT[product]}"
    if man in ("zwift", "mywhoosh", "strava", "development", "trainer_road", "the_sufferfest"):
        return brand
    if brand:
        return f"{brand} #{product}" if product is not None else brand
    return None


def compute_np(watts: list) -> float | None:          # identical to daily_sync.compute_np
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


def best_avg_power(watts: list, duration_secs: int) -> float | None:   # = daily_sync.best_avg_power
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


def _timer_intervals(events, t0, t1):
    """Running-timer intervals from timer start/stop events (event 0; type 0=start,
    1=stop, 4=stop_all, 8=stop_disable, 9=stop_disable_all). Falls back to [t0, t1]."""
    ev = sorted((e["timestamp"], e.get("event_type")) for e in events
                if e.get("event") == 0 and e.get("timestamp") is not None
                and e.get("event_type") in (0, 1, 4, 8, 9))
    if not ev:
        return [(t0, t1)]
    out, running_since = [], None
    if ev[0][1] != 0:                       # first event is a stop -> timer ran from t0
        running_since = t0
    for ts, typ in ev:
        if typ == 0 and running_since is None:
            running_since = ts
        elif typ != 0 and running_since is not None:
            if ts > running_since:
                out.append((running_since, ts))
            running_since = None
    if running_since is not None and t1 > running_since:
        out.append((running_since, t1))
    return out or [(t0, t1)]


def resample(records, intervals):
    """1 Hz timeline of the timer-running time. Gaps <= INTERP_MAX s between records are
    filled by linear interpolation, longer gaps are treated as pauses (not in the stream,
    like Strava's streams which only contain recorded samples). Returns
    (seconds[list of ts], channels{name: list}) with power missing -> 0, others -> None."""
    secs = []
    recs = [r for r in records if r.get("timestamp") is not None]
    for a, b in intervals:
        inside = [r["timestamp"] for r in recs if a <= r["timestamp"] <= b]
        if not inside:
            continue
        prev = None
        for ts in inside:
            if prev is None:
                secs.append(ts)
            elif ts > prev:
                if ts - prev <= INTERP_MAX:
                    secs.extend(range(prev + 1, ts + 1))
                else:
                    secs.append(ts)
            prev = ts if prev is None or ts > prev else prev
    secs = sorted(set(secs))
    chans = {}
    for ch in ("power", "heart_rate", "speed", "cadence", "altitude", "distance"):
        pts = {}
        for r in recs:
            v = r.get(ch)
            if v is not None:
                pts[r["timestamp"]] = v
        if not pts:
            continue
        keys = sorted(pts)
        out, j = [], 0
        for s in secs:
            while j < len(keys) and keys[j] < s:
                j += 1
            if j < len(keys) and keys[j] == s:
                out.append(pts[s])
                continue
            lo = keys[j - 1] if j > 0 else None
            hi = keys[j] if j < len(keys) else None
            if lo is not None and hi is not None and hi - lo <= INTERP_MAX:
                f = (s - lo) / (hi - lo)
                out.append(pts[lo] + (pts[hi] - pts[lo]) * f)
            else:
                out.append(0 if ch == "power" else None)
        chans[ch] = out
    return secs, chans


def _elev_gain(alts, threshold=2.0):
    gain, ref = 0.0, None
    for a in alts:
        if a is None:
            continue
        if ref is None:
            ref = a
        elif a >= ref + threshold:
            gain += a - ref
            ref = a
        elif a <= ref - threshold:
            ref = a
    return gain


def _haversine(p, q):
    la1, lo1, la2, lo2 = map(math.radians, (p[0], p[1], q[0], q[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def _encode_polyline(points):
    from import_tcx import encode_polyline, _simplify
    return encode_polyline(_simplify(points)) if points else ""


def stable_id(key: str) -> int:
    """Negative id < 2^52 in magnitude (exact in JS doubles), never 0."""
    h = int.from_bytes(hashlib.sha1(key.encode()).digest()[:8], "big") & ((1 << 52) - 1)
    return -(h or 1)


def _local_offset(msgs, start: datetime) -> tuple:
    """(utc offset seconds, tz label). From activity.local_timestamp when present."""
    for a in msgs["activity"]:
        lt, ts = a.get("local_timestamp"), a.get("timestamp")
        if lt and ts and abs(lt - ts) <= 16 * 3600:
            off = int(round((lt - ts) / 900.0)) * 900          # quarter-hour precision
            return off, f"(GMT{'+' if off >= 0 else '-'}{abs(off) // 3600:02d}:{abs(off) % 3600 // 60:02d})"
    try:
        from zoneinfo import ZoneInfo
        off = int(start.astimezone(ZoneInfo(DEFAULT_TZ)).utcoffset().total_seconds())
        return off, f"(GMT{'+' if off >= 0 else '-'}{abs(off) // 3600:02d}:{abs(off) % 3600 // 60:02d}) {DEFAULT_TZ}"
    except Exception:
        return 0, "(GMT+00:00) UTC"


def _default_name(sport_type, local_dt, platform, wkt_name):
    if platform and wkt_name:
        return f"{platform} - {wkt_name}"
    h = local_dt.hour
    part = ("Night" if h < 5 else "Morning" if h < 11 else "Lunch" if h < 13 else
            "Afternoon" if h < 17 else "Evening" if h < 21 else "Night")
    label = {"VirtualRide": "Virtual Ride", "EBikeRide": "E-Bike Ride", "GravelRide": "Gravel Ride",
             "MountainBikeRide": "Mountain Bike Ride", "TrailRun": "Trail Run",
             "WeightTraining": "Weight Training"}.get(sport_type, sport_type)
    return f"{part} {label}"


def build_activities(fit: dict, file_name: str, file_sha1: str, allow_partial=False) -> list:
    """Map decoded FIT messages to activity dicts (one per non-transition session)."""
    m = fit["messages"]
    if fit.get("unread_share", 0) > MAX_UNREAD and not allow_partial:
        raise FitError(f"corrupt file: {fit['unread_share']:.0%} could not be read "
                       f"({fit['warnings'][-1] if fit['warnings'] else '?'}); "
                       "use --allow-partial to import what is readable")
    fid = m["file_id"][0] if m["file_id"] else {}
    ftype = fid.get("type")
    if ftype is not None and ftype != 4:
        raise FitError(f"not an activity file (file type {P.FILE_TYPE.get(ftype, ftype)})")
    records = [r for r in m["record"] if r.get("timestamp") is not None and _fit_dt(r["timestamp"])]
    if not records and not m["session"]:
        raise FitError("no records and no session in file")
    records.sort(key=lambda r: r["timestamp"])

    sessions = [s for s in m["session"] if s.get("sport") != 3]          # 3 = transition
    synthetic = False
    if not sessions:                                                     # truncated: no summary
        if not records:
            raise FitError("no session and no records")
        sp = m["sport"][0] if m["sport"] else {}
        sessions = [{"start_time": records[0]["timestamp"], "timestamp": records[-1]["timestamp"],
                     "sport": sp.get("sport"), "sub_sport": sp.get("sub_sport")}]
        synthetic = True

    man, prod = fid.get("manufacturer"), fid.get("product")
    dev = device_name(man, prod, fid.get("product_name"))
    if dev is None:
        for d in m["device_info"]:
            if d.get("device_index") == 0 and d.get("manufacturer") is not None:
                dev = device_name(d.get("manufacturer"), d.get("product"), d.get("product_name"))
                break
    if synthetic and sessions[0]["sport"] is None and dev and _BIKE_DEVICE.search(dev):
        sessions[0]["sport"] = 2           # no sport info left in a truncated bike-computer file
    man_name = P.MANUFACTURER.get(man)
    platform = {"zwift": "Zwift", "mywhoosh": "MyWhoosh"}.get(man_name)
    wkt_name = next((w.get("wkt_name") for w in m["workout"] if w.get("wkt_name")), None)

    sensors, power_source = [], None
    seen = set()
    for d in m["device_info"]:
        dtype = P.ANTPLUS_DEVICE_TYPE.get(d.get("device_type")) if d.get("source_type") in (0, 1) else None
        key = (d.get("manufacturer"), d.get("product"), d.get("serial_number"), dtype)
        if (d.get("device_index") == 0) or key in seen:
            continue
        seen.add(key)
        if dtype or d.get("manufacturer"):
            sensors.append({"type": dtype, "manufacturer": P.MANUFACTURER.get(d.get("manufacturer")),
                            "product": d.get("product_name") or d.get("product")})
        if dtype == "bike_power":
            power_source = "power_meter"
        elif dtype == "fitness_equipment" and power_source is None:
            power_source = "smart_trainer"

    serial, created = fid.get("serial_number"), fid.get("time_created")
    base_key = f"fit:{serial}:{created}" if (serial or created) else f"fitsha:{file_sha1}"

    out = []
    multi = len(sessions) > 1
    for idx, s in enumerate(sessions):
        t_start = s.get("start_time") or (records[0]["timestamp"] if records else None)
        if t_start is None or not _fit_dt(t_start):
            continue
        t_end = s.get("timestamp")
        if s.get("total_elapsed_time"):
            t_end = max(t_end or 0, int(t_start + s["total_elapsed_time"]))
        if multi:
            recs = [r for r in records if t_start <= r["timestamp"] <= (t_end or t_start)]
        else:
            recs = [r for r in records if r["timestamp"] >= t_start - 5] or records
        if not t_end:
            t_end = recs[-1]["timestamp"] if recs else t_start
        events = [e for e in m["event"] if e.get("timestamp") is not None
                  and t_start - 1 <= e["timestamp"] <= t_end + 1]
        intervals = _timer_intervals(events, t_start, t_end)
        secs, ch = resample(recs, intervals)

        sport_type, trainer, commute, fsport, fsub = map_sport(s.get("sport"), s.get("sub_sport"))
        has_gps = any(r.get("lat") is not None for r in recs)
        if fsport == "cycling" and not has_gps and not trainer and not (s.get("total_distance") or 0) > 100:
            trainer = 1                  # bike computer on a turbo trainer: no GPS, no distance
        elapsed = int(round(s.get("total_elapsed_time") or (t_end - t_start)))
        timer = s.get("total_timer_time")
        if elapsed < MIN_DURATION and (not timer or timer < MIN_DURATION):
            continue

        # moving time: seconds moving on the 1 Hz timeline (speed >= 0.5 m/s or pedalling/power)
        spd, pw, cad = ch.get("speed"), ch.get("power"), ch.get("cadence")
        es = [r.get("enhanced_speed") for r in recs]
        if any(v is not None for v in es):                       # enhanced speed wins
            _, ch2 = resample([{"timestamp": r["timestamp"], "speed": r.get("enhanced_speed")}
                               for r in recs], intervals)
            spd = ch2.get("speed") or spd
        if secs and (spd or pw or cad):
            moving = 0
            for i in range(len(secs)):
                if ((spd and (spd[i] or 0) >= 0.5) or (pw and (pw[i] or 0) > 0)
                        or (cad and (cad[i] or 0) > 0 and fsport in ("cycling", "e_biking"))):
                    moving += 1
        else:
            moving = int(round(timer or elapsed))
        if timer:
            moving = min(moving, int(round(timer)))
        moving = moving or int(round(timer or elapsed))

        # distance / elevation
        dist = s.get("total_distance")
        if dist is None:
            ds = [r.get("distance") for r in recs if r.get("distance") is not None]
            dist = (ds[-1] - ds[0]) if len(ds) > 1 else None
        pts = [(_semi(r["lat"]), _semi(r["lon"])) for r in recs
               if r.get("lat") is not None and r.get("lon") is not None
               and abs(r["lat"]) < 2 ** 30 and abs(r["lon"]) < 2 ** 31]
        if dist is None and len(pts) > 1:
            dist = sum(_haversine(pts[i - 1], pts[i]) for i in range(1, len(pts)))
        alts = [r.get("enhanced_altitude", r.get("altitude")) for r in recs]
        alts = [a for a in alts if a is not None and -500 < a < 9000]
        gain = s.get("total_ascent")
        if gain is None and alts:
            gain = round(_elev_gain(alts), 1)

        hrs = [r["heart_rate"] for r in recs if r.get("heart_rate")]
        avg_hr = s.get("avg_heart_rate") or (round(sum(hrs) / len(hrs), 1) if hrs else None)
        max_hr = s.get("max_heart_rate") or (max(hrs) if hrs else None)
        max_speed = s.get("enhanced_max_speed") or s.get("max_speed")
        if max_speed is None and spd:
            max_speed = max((v or 0) for v in spd) or None
        avg_speed = (dist / moving) if dist and moving else (
            s.get("enhanced_avg_speed") or s.get("avg_speed"))
        cads = [r["cadence"] for r in recs if r.get("cadence")]
        avg_cad = s.get("avg_cadence") or (round(sum(cads) / len(cads), 1) if cads else None)

        # power
        watts = [int(round(v or 0)) for v in pw] if pw else []
        has_power = any(v > 0 for v in watts)
        if not has_power:
            watts = []
        avg_w = round(sum(watts) / len(watts), 1) if watts else None
        max_w = max([r["power"] for r in recs if r.get("power") is not None] or [0]) or None
        np_w = compute_np(watts) if watts else None
        efforts = {d: w for d in POWER_DURATIONS
                   if watts and (w := best_avg_power(watts, d)) is not None}
        kj = (round(s["total_work"] / 1000, 1) if s.get("total_work")
              else round(sum(watts) / 1000, 1) if watts else None)

        start_dt = _fit_dt(t_start)
        off, tzlabel = _local_offset(m, start_dt)
        local_dt = start_dt + timedelta(seconds=off)
        aid = stable_id(base_key + (f":{idx}" if multi else ""))
        name = _default_name(sport_type, local_dt, platform, wkt_name)
        if multi:
            name += f" ({idx + 1}/{len(sessions)})"
        poly = _encode_polyline(pts)

        warnings = list(fit["warnings"])
        if synthetic:
            warnings.append("no session message: summary computed from records")
        row = {
            "id": aid, "name": name, "sport_type": sport_type,
            "start_date": _iso(start_dt), "start_date_local": _iso(local_dt),
            "distance": round(dist, 1) if dist is not None else None,
            "moving_time": moving, "elapsed_time": elapsed,
            "total_elevation_gain": round(gain, 1) if gain is not None else None,
            "average_speed": round(avg_speed, 3) if avg_speed else None,
            "max_speed": round(max_speed, 3) if max_speed else None,
            "average_heartrate": avg_hr, "max_heartrate": float(max_hr) if max_hr else None,
            "average_watts": avg_w, "max_watts": float(max_w) if (max_w and has_power) else None,
            "weighted_avg_watts": np_w, "average_cadence": avg_cad,
            "calories": s.get("total_calories"),
            "kudos_count": 0, "suffer_score": None, "achievement_count": 0, "pr_count": 0,
            "trainer": trainer, "commute": commute, "description": None,
        }
        raw = {k: row[k] for k in ("id", "name", "sport_type", "start_date", "start_date_local",
                                   "distance", "moving_time", "elapsed_time",
                                   "total_elevation_gain", "average_speed", "max_speed",
                                   "average_heartrate", "max_heartrate", "average_cadence",
                                   "average_watts", "max_watts", "calories")}
        raw.update({
            "source": "fit", "type": sport_type, "timezone": tzlabel, "utc_offset": float(off),
            "trainer": bool(trainer), "commute": bool(commute), "manual": False,
            "device_name": dev, "external_id": file_name,
            "has_heartrate": bool(hrs or avg_hr),
            "device_watts": has_power, "weighted_average_watts": np_w, "kilojoules": kj,
            "start_latlng": list(pts[0]) if pts else [], "end_latlng": list(pts[-1]) if pts else [],
            "elev_high": max(alts) if alts else None, "elev_low": min(alts) if alts else None,
            "map": {"summary_polyline": poly} if poly else {},
            "fit": {"file_sha1": file_sha1, "file_name": file_name,
                    "manufacturer": man_name or man, "product": prod, "serial_number": serial,
                    "time_created": _iso(_fit_dt(created)) if _fit_dt(created) else None,
                    "sport": fsport, "sub_sport": fsub, "session_index": idx,
                    "num_sessions": len(sessions), "power_source": power_source if has_power else None,
                    "device_np": s.get("normalized_power"), "device_avg_power": s.get("avg_power"),
                    "timer_time": timer, "stream_seconds": len(secs),
                    "truncated": bool(fit["truncated"] or synthetic), "warnings": warnings[:10],
                    "sensors": sensors[:12]},
        })
        out.append({"row": row, "raw": raw, "watts": watts, "np": np_w, "efforts": efforts,
                    "session_index": idx})
    if not out:
        raise FitError("no usable session (all shorter than 60 s or transitions)")
    return out


# ══ 3. Storage ═══════════════════════════════════════════════════════════════════════════════

ACT_COLS = ["id", "name", "sport_type", "start_date", "start_date_local", "distance",
            "moving_time", "elapsed_time", "total_elevation_gain", "average_speed", "max_speed",
            "average_heartrate", "max_heartrate", "average_watts", "max_watts",
            "weighted_avg_watts", "average_cadence", "calories", "kudos_count", "suffer_score",
            "achievement_count", "pr_count", "trainer", "commute", "description", "raw_json",
            "synced_at"]


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS activity_streams (
        activity_id INTEGER PRIMARY KEY, watts_json TEXT, fetched_at TEXT)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS power_efforts (
        activity_id INTEGER, duration INTEGER, watts REAL, PRIMARY KEY (activity_id, duration))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS activity_metrics (
        activity_id INTEGER PRIMARY KEY, np_watts REAL, computed_at TEXT)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS fit_imports (
        file_sha1          TEXT,
        session_index      INTEGER,
        file_name          TEXT,
        fit_id             INTEGER,   -- id the FIT session gets / would get
        activity_id        INTEGER,   -- row holding the data (= fit_id; duplicates: activity_duplicates)
        action             TEXT,      -- inserted | kept (complete import not replaced by a truncated copy)
        imported_at        TEXT,
        PRIMARY KEY (file_sha1, session_index))""")


def _now():
    return datetime.now(timezone.utc).isoformat()


def _write_power(conn, aid, watts, np_w, efforts, now):
    conn.execute("INSERT OR REPLACE INTO activity_streams VALUES (?,?,?)",
                 (aid, json.dumps(watts) if watts else None, now))
    conn.execute("DELETE FROM power_efforts WHERE activity_id = ?", (aid,))
    if watts:
        for d, w in efforts.items():
            conn.execute("INSERT OR REPLACE INTO power_efforts VALUES (?,?,?)", (aid, d, w))
        if np_w is not None:
            conn.execute("INSERT OR REPLACE INTO activity_metrics VALUES (?,?,?)", (aid, np_w, now))
    else:
        conn.execute("INSERT OR IGNORE INTO power_efforts VALUES (?,?,?)", (aid, -1, None))
        conn.execute("DELETE FROM activity_metrics WHERE activity_id = ?", (aid,))


def _keep_existing(conn, fid, raw) -> bool:
    """Same activity (same file_id) already imported from a complete file and this copy is
    truncated: keep the complete one."""
    if not raw["fit"]["truncated"]:
        return False
    r = conn.execute("SELECT json_extract(raw_json, '$.fit.truncated') FROM activities WHERE id = ?",
                     (fid,)).fetchone()
    return bool(r) and r[0] == 0


def store(conn, act, now=None) -> dict:
    """Insert/upsert one FIT activity as its own row (never touches other rows)."""
    now = now or _now()
    ensure_schema(conn)
    row, raw = act["row"], act["raw"]
    fid = row["id"]
    sha, idx = raw["fit"]["file_sha1"], act["session_index"]
    if _keep_existing(conn, fid, raw):
        action = "kept"
    else:
        rec = dict(row, raw_json=json.dumps(raw), synced_at=now)
        conn.execute(f"INSERT OR REPLACE INTO activities ({', '.join(ACT_COLS)}) VALUES "
                     f"({', '.join(':' + c for c in ACT_COLS)})", rec)
        _write_power(conn, fid, act["watts"], act["np"], act["efforts"], now)
        action = "inserted"
    conn.execute("INSERT OR REPLACE INTO fit_imports VALUES (?,?,?,?,?,?,?)",
                 (sha, idx, raw["fit"]["file_name"], fid, fid, action, now))
    return {"action": action, "activity_id": fid, "fit_id": fid,
            "start_date": row["start_date"]}


def reconcile(conn, since: str = None) -> dict:
    """Mark duplicate recordings via dedupe.py (same rule and table as the daily scan, so
    the two never disagree) for activities from `since` (ISO date; None = all), and return
    {fit_id: (status, other_id)} for FIT rows involved: status 'hidden' (FIT copy is the
    duplicate) or 'primary' (FIT copy hides the other recording)."""
    import dedupe
    dedupe.run(conn, since=since[:10] if since else None)   # creates activity_duplicates if missing
    out = {}
    for dup, prim, dsrc, psrc in conn.execute("""
            SELECT d.activity_id, d.duplicate_of,
                   json_extract(a.raw_json, '$.source'), json_extract(p.raw_json, '$.source')
            FROM activity_duplicates d JOIN activities a ON a.id = d.activity_id
            JOIN activities p ON p.id = d.duplicate_of"""):
        if dsrc == "fit":
            out[dup] = ("hidden", prim)
        if psrc == "fit":
            out.setdefault(prim, ("primary", dup))
    return out


def _dup_note(status) -> str:
    if not status:
        return ""
    return (f" · duplicate of {status[1]} (hidden)" if status[0] == "hidden"
            else f" · hides duplicate {status[1]}")


# ══ 4. Files, inbox, CLI ═════════════════════════════════════════════════════════════════════

def read_fit_blobs(path: Path) -> list:
    """[(name, bytes)] from .fit, .fit.gz or .zip (Garmin Connect 'Export original')."""
    data = path.read_bytes()
    if data[:2] == b"\x1f\x8b":
        return [(path.name[:-3] if path.name.lower().endswith(".gz") else path.name,
                 gzip.decompress(data))]
    if data[:4] == b"PK\x03\x04":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return [(Path(n).name, z.read(n)) for n in z.namelist()
                    if n.lower().endswith(".fit") and not n.startswith("__MACOSX")]
    return [(path.name, data)]


def import_file(conn, path: Path, now=None, allow_partial=False) -> list:
    """Import one file; returns one result dict per session. Raises FitError / OSError.
    Does not run duplicate detection: call reconcile() afterwards."""
    results = []
    blobs = read_fit_blobs(path)
    if not blobs:
        raise FitError("archive contains no .fit file")
    for name, data in blobs:
        sha = hashlib.sha1(data).hexdigest()
        fit = decode_fit(data)
        for act in build_activities(fit, name, sha, allow_partial):
            res = store(conn, act, now)
            res.update(file=name, summary=summarize(act))
            results.append(res)
    return results


def summarize(act) -> str:
    r, f = act["row"], act["raw"]["fit"]
    bits = [r["sport_type"] + (" (trainer)" if r["trainer"] else ""),
            r["start_date_local"][:16].replace("T", " "),
            f"{(r['distance'] or 0) / 1000:.1f} km",
            f"{r['moving_time'] // 60} min moving / {r['elapsed_time'] // 60} min",
            f"+{r['total_elevation_gain'] or 0:.0f} m"]
    if r["average_heartrate"]:
        bits.append(f"HR {r['average_heartrate']:.0f}/{r['max_heartrate'] or 0:.0f}")
    if act["watts"]:
        bits.append(f"{r['average_watts']:.0f} W avg, NP {act['np']}, max {r['max_watts']:.0f}, "
                    f"20' {act['efforts'].get(1200, '-')}")
    bits.append(act["raw"]["device_name"] or "unknown device")
    if f["truncated"]:
        bits.append("TRUNCATED")
    return " · ".join(bits)


def _move_unique(src: Path, dest_dir: Path) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / src.name
    k = 1
    while dest.exists():
        dest = dest_dir / f"{src.stem}.{k}{src.suffix}"
        k += 1
    shutil.move(str(src), str(dest))
    return dest


def _is_fit_name(p: Path) -> bool:
    n = p.name.lower()
    return p.is_file() and not n.startswith(".") and n.endswith((".fit", ".fit.gz", ".zip"))


def import_inbox(conn, inbox: Path = None, move: bool = True) -> list:
    """Import every .fit/.fit.gz/.zip in the inbox (oldest first), commit per file, then move
    it to fit_archive/YYYY-MM/ (or fit_failed/ if unreadable). Returns result dicts."""
    inbox = Path(inbox or INBOX_DIR)
    if not inbox.is_dir():
        return []
    files = sorted((p for p in inbox.iterdir() if _is_fit_name(p)), key=lambda p: p.stat().st_mtime)
    out = []
    for p in files:
        try:
            res = import_file(conn, p)
            conn.commit()
            if move:
                _move_unique(p, inbox.parent / "fit_archive" / datetime.now().strftime("%Y-%m"))
            out.extend(res)
        except Exception as exc:
            conn.rollback()
            if move:
                _move_unique(p, inbox.parent / "fit_failed")
            out.append({"file": p.name, "action": "failed", "error": str(exc)})
            print(f"  FIT {p.name}: FAILED ({exc})", file=sys.stderr)
    ok = [r for r in out if r.get("start_date")]
    if ok:
        dups = reconcile(conn, min(r["start_date"] for r in ok))
        conn.commit()
        for r in ok:
            r["duplicate"] = dups.get(r["activity_id"])
            print(f"  FIT {r['file']}: {r['action']} {r['activity_id']}{_dup_note(r['duplicate'])}"
                  f" · {r['summary']}")
    return out


def sync_hook(conn) -> None:
    """Called by daily_sync.py after new Strava activities were fetched: import the inbox
    (incl. duplicate marking for those dates). A Strava copy that arrives after its FIT file
    is paired by daily_sync's full dedupe run later in the same sync."""
    res = import_inbox(conn)
    if res:
        print(f"  FIT inbox: {len(res)} session(s) processed")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Import FIT activity files into strava.db")
    ap.add_argument("files", nargs="*", type=Path)
    ap.add_argument("--db", type=Path, default=DB_PATH)
    ap.add_argument("--dry-run", action="store_true", help="parse + show actions, write nothing")
    ap.add_argument("--inbox", action="store_true", help=f"process {INBOX_DIR}")
    ap.add_argument("--allow-partial", action="store_true",
                    help="import the readable part of corrupt files")
    a = ap.parse_args(argv)
    if not a.files and not a.inbox:
        ap.error("give FIT files or --inbox")
    failed = 0
    files = list(a.files)
    if a.dry_run:                    # work on an in-memory copy: dedupe.py commits by itself
        src = sqlite3.connect(a.db)
        conn = sqlite3.connect(":memory:")
        src.backup(conn)
        src.close()
        if a.inbox and INBOX_DIR.is_dir():
            files += sorted(p for p in INBOX_DIR.iterdir() if _is_fit_name(p))
    else:
        conn = sqlite3.connect(a.db)
        if a.inbox:
            failed += sum(r["action"] == "failed" for r in import_inbox(conn))
    try:
        done = []
        for p in files:
            try:
                done += [(p, r) for r in import_file(conn, p, allow_partial=a.allow_partial)]
                conn.commit()
            except Exception as exc:
                conn.rollback()
                failed += 1
                print(f"{p.name}: FAILED - {exc}")
        dups = reconcile(conn, min(r["start_date"] for _, r in done)) if done else {}
        conn.commit()
        for p, r in done:
            tag = "(dry-run) " if a.dry_run else ""
            print(f"{p.name} [{r['file']}]: {tag}{r['action']} id={r['activity_id']}"
                  f"{_dup_note(dups.get(r['activity_id']))}\n    {r['summary']}")
    finally:
        conn.close()
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
