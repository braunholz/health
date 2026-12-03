#!/usr/bin/env python3
"""Duplicate activity detection (backlog B02).

The same session is sometimes recorded by two devices (Garmin Edge + Apple
Watch, Zwift + watch, an old Forerunner next to the Edge, a later re-upload…)
and arrives as two rows in ``activities``. Counting both doubles TSS/CTL/ATL,
distance and time. This module never deletes anything: it writes one row per
*secondary* recording to

    activity_duplicates(activity_id INTEGER PRIMARY KEY,   -- the hidden copy
                        duplicate_of INTEGER,              -- the kept primary
                        reason TEXT, detected_at TEXT)

and readers exclude ``activity_id``s in that table (load_model.LoadModel.daily,
export_static, workouts_lib).

Match rule (two activities are the same session when ALL hold):
  * time windows [start_date, start_date + elapsed_time] (UTC) overlap by
    >= 50 % of the shorter one and by >= 2 min;
  * same sport family (cycling incl. VirtualRide / E-bike, running, rowing,
    swimming, walking/hiking, skiing, ...). A generic "Workout" /
    "HighIntensityIntervalTraining" (watch running next to Zwift) matches any
    family, but only with >= 80 % overlap;
  * not recorded by the same device (one device cannot record two sessions at
    once; same-device overlaps are manual entries with default times or split
    recordings) -- unless start within 2 min and duration within 5 % (re-upload),
    or one side is a file import (raw_json.source in fit | gpx | tcx: fit_import.py, B44).
Matched pairs are grouped (union-find); per group the primary is chosen by:
real power meter (device_watts) > heart rate > most complete (moving time
within 10 % of the longest counts as complete) > device priority > not a FIT
import (equal quality: keep the Strava row) > longer.
Power / HR only count for a recording with >= 75 % of the group's longest
moving time, so a 20-min watch fragment never hides the 80-min Edge ride.

Excluded activities (exclusions.py, e.g. another person's Zwift rides) are never paired:
run() first re-applies the exclusion rules, and _load() skips ids in
activity_excluded (activity_filters.hidden_ids_sql(duplicates=False)). Members of
one merge group (merge_activities.py) are never paired with each other.

Manual override: ``activity_duplicates_ignore(activity_id, other_id, note,
created_at)``. A row with other_id NULL keeps that activity out of
de-duplication entirely; a row with other_id set only forbids that pair.

Usage:
  python3 dedupe.py [strava.db] [--since YYYY-MM-DD] [--list]
  python3 dedupe.py [strava.db] --ignore ID [OTHER_ID] [--note TEXT]
"""
import json
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

DB_PATH = Path(__file__).parent / "strava.db"

MIN_OVERLAP = 0.5          # of the shorter activity
MIN_OVERLAP_GENERIC = 0.8  # when one side is a generic workout
MIN_OVERLAP_S = 120
COMPLETE = 0.9             # moving time >= 90 % of the group's longest = complete
COVER = 0.75               # power / HR only win if that recording has >= 75 % of the longest

FAMILY = {}
for fam, sports in {
    "cycling": ("Ride", "GravelRide", "MountainBikeRide", "VirtualRide", "EBikeRide",
                "EMountainBikeRide", "Velomobile", "Handcycle"),
    "running": ("Run", "TrailRun", "VirtualRun"),
    "rowing":  ("Rowing", "VirtualRow"),
    "swimming": ("Swim",),
    "walking": ("Walk", "Hike"),
    "skiing":  ("AlpineSki", "BackcountrySki", "NordicSki", "Snowboard", "RollerSki"),
    "paddling": ("Kayaking", "Canoeing", "StandUpPaddling"),
    "generic": ("Workout", "HighIntensityIntervalTraining"),
}.items():
    for s in sports:
        FAMILY[s] = fam

# Lower index = preferred when power / HR / completeness tie.
DEVICE_PRIORITY = ("garmin edge", "wahoo elemnt", "wahoo", "hammerhead", "zwift", "mywhoosh",
                   "exr", "garmin forerunner", "garmin fenix", "garmin", "apple watch",
                   "strava app", "gpx", "rubitrack")

SCHEMA = """
CREATE TABLE IF NOT EXISTS activity_duplicates (
    activity_id  INTEGER PRIMARY KEY,
    duplicate_of INTEGER,
    reason       TEXT,
    detected_at  TEXT
);
CREATE TABLE IF NOT EXISTS activity_duplicates_ignore (
    activity_id INTEGER NOT NULL,
    other_id    INTEGER,
    note        TEXT,
    created_at  TEXT
);
"""


def ensure_tables(conn):
    conn.executescript(SCHEMA)


def _family(sport):
    return FAMILY.get(sport or "", (sport or "").lower() or None)


def _device_rank(dev):
    d = (dev or "").lower()
    for i, p in enumerate(DEVICE_PRIORITY):
        if p in d:
            return i
    return len(DEVICE_PRIORITY)


def _load(conn, since=None):
    from activity_filters import not_hidden_sql
    q = f"""SELECT id, sport_type, start_date, elapsed_time, moving_time,
                  average_heartrate, average_watts, raw_json
           FROM activities WHERE start_date IS NOT NULL{not_hidden_sql(conn, "id", duplicates=False)}"""
    args = ()
    if since:
        q += " AND start_date >= ?"
        args = (since,)
    acts = []
    for r in conn.execute(q, args):
        aid, sport, sd, et, mt, hr, w, raw = r
        dur = et or mt or 0
        if dur <= 0:
            continue
        try:
            j = json.loads(raw or "{}")
            s = datetime.fromisoformat(sd.replace("Z", "+00:00")).timestamp()
        except Exception:
            continue
        dev = j.get("device_name") or j.get("source") or ""
        acts.append({
            "id": aid, "sport": sport, "fam": _family(sport), "s": s, "e": s + dur,
            "dur": dur, "mt": mt or dur, "dev": dev,
            "power": bool(j.get("device_watts")) and (w or 0) > 0 and _family(sport) == "cycling",
            "hr": (hr or 0) > 0,
            "fit": j.get("source") in ("fit", "gpx", "tcx"),   # fit_import.py / B44: a file copy of a recording
        })
    acts.sort(key=lambda a: a["s"])
    return acts


def _ignores(conn):
    single, pairs = set(), set()
    for a, b in conn.execute("SELECT activity_id, other_id FROM activity_duplicates_ignore"):
        if b is None:
            single.add(a)
        else:
            pairs.add(frozenset((a, b)))
    try:                                   # parts of one merged activity (merge_activities.py)
        from merge_activities import merge_groups
        for members in merge_groups(conn).values():
            ids = [m[0] for m in members]
            pairs.update(frozenset((x, y)) for i, x in enumerate(ids) for y in ids[i + 1:])
    except Exception:
        pass
    return single, pairs


def _match(a, b):
    """(overlap_ratio, family) if a and b are the same session, else None. a starts first."""
    ov = min(a["e"], b["e"]) - b["s"]
    if ov < MIN_OVERLAP_S:
        return None
    ratio = ov / min(a["dur"], b["dur"])
    fa, fb = a["fam"], b["fam"]
    if fa == fb:
        need, fam = MIN_OVERLAP, fa
    elif "generic" in (fa, fb):
        need, fam = MIN_OVERLAP_GENERIC, fb if fa == "generic" else fa
    else:
        return None
    if ratio < need:
        return None
    # same device: not two sessions at once -- except a FIT file import (fit_import.py) next to
    # the Strava upload of the same recording, which is exactly that device twice
    if a["dev"] and a["dev"] == b["dev"] and a["fit"] == b["fit"]:
        same_upload = (b["s"] - a["s"] <= 120
                       and abs(a["dur"] - b["dur"]) <= 0.05 * max(a["dur"], b["dur"]))
        if not same_upload:
            return None
    return ratio, fam


def detect(conn, since=None):
    """Return {secondary_id: (primary_id, reason)} for activities starting at/after `since`
    (ISO date; None = all). Pure, no writes."""
    lo = None
    if since:   # include activities that started a little earlier and may overlap
        lo = (datetime.fromisoformat(since[:10]) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    acts = _load(conn, lo)
    single, pair_ign = _ignores(conn)
    by_id = {a["id"]: a for a in acts}
    parent = {}

    def find(x):
        while parent.get(x, x) != x:
            parent[x] = parent.get(parent[x], parent[x])
            x = parent[x]
        return x

    why, seen = {}, set()
    for i, a in enumerate(acts):
        if a["id"] in single:
            continue
        for b in acts[i + 1:]:
            if b["s"] >= a["e"]:
                break
            if b["id"] in single or frozenset((a["id"], b["id"])) in pair_ign:
                continue
            m = _match(a, b)
            if m:
                ra, rb = find(a["id"]), find(b["id"])
                if ra != rb:
                    parent[rb] = ra
                seen.update((a["id"], b["id"]))
                for x in (a["id"], b["id"]):
                    if m[0] > why.get(x, (0,))[0]:
                        why[x] = m

    groups = {}
    for x in seen:
        groups.setdefault(find(x), set()).add(x)

    out = {}
    for members in groups.values():
        ms = [by_id[x] for x in members]
        longest = max(m["mt"] for m in ms) or 1

        def score(m):
            covers = m["mt"] >= COVER * longest      # a short fragment never wins on sensors
            comp = 1.0 if m["mt"] >= COMPLETE * longest else m["mt"] / longest
            return (m["power"] and covers, m["hr"] and covers, comp,
                    -_device_rank(m["dev"]), not m["fit"], m["mt"], -m["id"])   # tie: keep Strava

        prim = max(ms, key=score)
        sp, others = score(prim), [score(m) for m in ms if m is not prim]
        basis = ("power" if sp[0] and not all(o[0] for o in others) else
                 "hr" if sp[1] and not all(o[1] for o in others) else
                 "completeness" if any(o[2] < sp[2] for o in others) else "device")
        for m in ms:
            if m is prim:
                continue
            ratio, fam = why.get(m["id"], (0, m["fam"]))
            out[m["id"]] = (prim["id"], f"overlap {ratio:.0%} {fam}; "
                                         f"{m['dev'] or '?'} vs {prim['dev'] or '?'}; kept by {basis}")
    if since:   # only report groups touching the requested window
        out = {k: v for k, v in out.items()
               if by_id[k]["s"] >= datetime.fromisoformat(since[:10]).replace(tzinfo=timezone.utc).timestamp()
               or by_id[v[0]]["s"] >= datetime.fromisoformat(since[:10]).replace(tzinfo=timezone.utc).timestamp()}
    return out


def run(conn, since=None):
    """Detect and store duplicates. Idempotent; with `since` only rows for activities in
    that window are rewritten. Returns (n_duplicates, n_added, n_removed)."""
    ensure_tables(conn)
    try:                                   # excluded rides must be known before pairing
        from exclusions import apply as apply_exclusions
        apply_exclusions(conn)
    except Exception as exc:
        print(f"  exclusions not applied: {exc}", file=sys.stderr)
    found = detect(conn, since)
    if since:
        lo = (datetime.fromisoformat(since[:10]) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        scope = {r[0] for r in conn.execute(
            "SELECT id FROM activities WHERE start_date >= ?", (lo,))}
        old = {r[0]: r[1] for r in conn.execute(
            "SELECT activity_id, duplicate_of FROM activity_duplicates") if r[0] in scope}
    else:
        old = {r[0]: r[1] for r in conn.execute(
            "SELECT activity_id, duplicate_of FROM activity_duplicates")}
    gone = [k for k in old if k not in found]
    conn.executemany("DELETE FROM activity_duplicates WHERE activity_id = ?", [(k,) for k in gone])
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    added = 0
    for k, (p, reason) in found.items():
        if old.get(k) == p:
            conn.execute("UPDATE activity_duplicates SET reason = ? WHERE activity_id = ?", (reason, k))
        else:
            conn.execute("INSERT OR REPLACE INTO activity_duplicates VALUES (?,?,?,?)", (k, p, reason, now))
            added += 1
    conn.commit()
    return len(found), added, len(gone)


def duplicate_map(conn):
    """{secondary_id: primary_id}; {} when dedupe has never run."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' "
                        "AND name='activity_duplicates'").fetchone():
        return {}
    return {r[0]: r[1] for r in conn.execute("SELECT activity_id, duplicate_of FROM activity_duplicates")}


def ignore(conn, activity_id, other_id=None, note=None):
    """Un-mark a false positive (the next run() keeps it un-marked)."""
    ensure_tables(conn)
    conn.execute("INSERT INTO activity_duplicates_ignore VALUES (?,?,?,?)",
                 (activity_id, other_id, note, datetime.now(timezone.utc).isoformat(timespec="seconds")))
    conn.commit()
    run(conn)


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    opt = lambda k: argv[argv.index(k) + 1] if k in argv and argv.index(k) + 1 < len(argv) else None
    db = args[0] if args and not args[0].lstrip("-").isdigit() else str(DB_PATH)
    conn = sqlite3.connect(db)
    if "--ignore" in argv:
        i = argv.index("--ignore")
        ids = [int(x) for x in argv[i + 1:i + 3] if x.lstrip("-").isdigit()]
        ignore(conn, ids[0], ids[1] if len(ids) > 1 else None, opt("--note"))
        print(f"ignored {ids}")
    n, added, removed = run(conn, opt("--since"))
    print(f"{n} duplicate activities ({added} new, {removed} removed)")
    if "--list" in argv:
        for r in conn.execute("""
                SELECT d.activity_id, a.start_date_local, a.sport_type, d.duplicate_of,
                       p.sport_type, d.reason
                FROM activity_duplicates d JOIN activities a ON a.id = d.activity_id
                LEFT JOIN activities p ON p.id = d.duplicate_of ORDER BY a.start_date_local"""):
            print(f"  {r[1][:16]} {r[0]} {r[2]} -> {r[3]} {r[4]} | {r[5]}")


if __name__ == "__main__":
    main(sys.argv[1:])
