#!/usr/bin/env python3
"""Merge activity parts into one activity (backlog B31).

A ride is sometimes stored as two (or more) activities: the recorder was stopped
and restarted, the battery died and the phone took over, or a GPX upload was
split. This tool joins such parts WITHOUT touching the Strava rows (a re-sync
cannot undo it, nothing is deleted):

    activity_merges(part_id INTEGER PRIMARY KEY,  -- every member, the parent included
                    parent_id INTEGER NOT NULL,   -- member that starts first (after correction)
                    offset_seconds INTEGER,       -- added to the stored start (time-zone fix)
                    note TEXT, created_at TEXT)

Effect (export_static.py, workouts_lib.py, dedupe.py):
  * lists / map / coach show ONE activity under the parent id: name without the
    "1/2" suffix, earliest (corrected) start, summed distance / moving time /
    elevation / energy, elapsed = first start .. last end, moving-time-weighted
    averages (HR, power, cadence), 4th-power mean of NP, max of maxima, joined
    GPS track, power streams concatenated (only if every part has one);
  * load: each part keeps its own TSS and the group's TSS is the SUM of the
    parts (LoadModel.daily is unchanged, so CTL/ATL do not move; the activity
    list and coach show that sum on the parent);
  * dedupe never pairs two members of one group.

Time-zone fix: some old GPX files were stored with local time as UTC; then one
part looks hours off. --check tries whole-hour corrections (+-1..3 h) and reports
the gap with and without; --merge only applies a correction you pass explicitly.

Usage:
  python3 merge_activities.py [strava.db] --check A B [--tz-fix-hours N]
  python3 merge_activities.py [strava.db] --merge A B [C ...] [--tz-fix-hours N] [--note TEXT] [--force]
  python3 merge_activities.py [strava.db] --unmerge ID      # dissolve the group containing ID
  python3 merge_activities.py [strava.db] --list
--tz-fix-hours N is added to A's stored start (A = first id given).
"""
import json
import math
import re
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

DB_PATH = Path(__file__).parent / "strava.db"

MAX_GAP_S = 30 * 60        # later part must start within 30 min after the earlier one ended
MAX_OVERLAP_S = 60         # ... and may overlap it by at most 1 min
MAX_DIST_M = 1000          # end of one part -> start of the next
MAX_TZ_H = 3               # whole-hour corrections tried by --check

SCHEMA = """
CREATE TABLE IF NOT EXISTS activity_merges (
    part_id        INTEGER PRIMARY KEY,
    parent_id      INTEGER NOT NULL,
    offset_seconds INTEGER NOT NULL DEFAULT 0,
    note           TEXT,
    created_at     TEXT
);
"""

SUM_COLS = ("distance", "moving_time", "total_elevation_gain", "calories", "kudos_count",
            "achievement_count", "pr_count", "suffer_score")
AVG_COLS = ("average_heartrate", "average_watts", "average_cadence")     # weighted by moving time
NP_COLS = ("weighted_avg_watts", "np_watts")                             # 4th-power mean
MAX_COLS = ("max_speed", "max_heartrate", "max_watts")


def ensure_tables(conn):
    conn.executescript(SCHEMA)


def _has_table(conn, name):
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                             (name,)).fetchone())


# ── read side (used by export_static / workouts_lib / dedupe) ─────────────────
def merge_groups(conn):
    """{parent_id: [(member_id, offset_seconds), ...]} ordered parent first; {} if no table."""
    if not _has_table(conn, "activity_merges"):
        return {}
    g = {}
    for pid, par, off in conn.execute(
            "SELECT m.part_id, m.parent_id, m.offset_seconds FROM activity_merges m "
            "LEFT JOIN activities a ON a.id = m.part_id ORDER BY m.parent_id, a.start_date"):
        g.setdefault(par, []).append((pid, off or 0))
    for par, ms in g.items():
        ms.sort(key=lambda m: (m[0] != par,))   # parent first, rest by stored start
    return g


def part_ids(conn):
    """{member_id: parent_id} for the non-parent members (they are folded into the parent)."""
    return {m: par for par, ms in merge_groups(conn).items() for m, _ in ms if m != par}


def _parse(ts):
    return datetime.fromisoformat(ts.replace("Z", "+00:00")) if ts else None


def _fmt(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def decode_polyline(s):
    pts, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        vals = []
        for _ in range(2):
            shift = res = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                res |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            vals.append(~(res >> 1) if res & 1 else res >> 1)
        lat += vals[0]
        lon += vals[1]
        pts.append((lat / 1e5, lon / 1e5))
    return pts


def encode_polyline(pts):
    out, plat, plon = [], 0, 0
    for lat, lon in pts:
        ilat, ilon = round(lat * 1e5), round(lon * 1e5)
        for v in (ilat - plat, ilon - plon):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        plat, plon = ilat, ilon
    return "".join(out)


def _strip_part(name):
    return re.sub(r"\s*(\(?\d+\s*/\s*\d+\)?|\b(part|teil)\s*\d+)\s*$", "", name or "", flags=re.I).strip()


def combine(rows):
    """rows: full activity dicts (activities.* + np_watts + '_offset'), ordered by corrected
    start. Returns one activity dict under the first row's id (see module doc for the rules)."""
    rows = sorted(rows, key=lambda r: _parse(r["start_date"]) + timedelta(seconds=r["_offset"]))
    first = rows[0]
    out = {k: v for k, v in first.items() if not k.startswith("_")}
    starts = [_parse(r["start_date"]) + timedelta(seconds=r["_offset"]) for r in rows]
    ends = [s + timedelta(seconds=r["elapsed_time"] or r["moving_time"] or 0) for s, r in zip(starts, rows)]
    out["start_date"] = _fmt(starts[0])
    if first.get("start_date_local"):
        out["start_date_local"] = _fmt(_parse(first["start_date_local"]) + timedelta(seconds=first["_offset"]))
    out["elapsed_time"] = int((max(ends) - starts[0]).total_seconds())
    names = [_strip_part(r["name"]) for r in rows]
    out["name"] = names[0] if len(set(names)) == 1 and names[0] else " + ".join(r["name"] or "?" for r in rows)
    for c in SUM_COLS:
        if c in first:
            vals = [r.get(c) for r in rows if r.get(c) is not None]
            out[c] = sum(vals) if vals else None
    wsum = lambda c: [((r.get("moving_time") or 0), r[c]) for r in rows if r.get(c)]
    for c in AVG_COLS:
        if c in first:
            v = wsum(c)
            out[c] = sum(w * x for w, x in v) / sum(w for w, _ in v) if v and sum(w for w, _ in v) else None
    for c in NP_COLS:
        if c in first:
            v = wsum(c)
            out[c] = ((sum(w * x ** 4 for w, x in v) / sum(w for w, _ in v)) ** 0.25
                      if v and sum(w for w, _ in v) else None)
    for c in MAX_COLS:
        if c in first:
            vals = [r[c] for r in rows if r.get(c) is not None]
            out[c] = max(vals) if vals else None
    if out.get("moving_time") and out.get("distance") is not None and "average_speed" in out:
        out["average_speed"] = out["distance"] / out["moving_time"]
    for c in ("commute", "trainer"):
        if c in first:
            out[c] = int(all(r.get(c) for r in rows))
    if "description" in first:
        out["description"] = "\n".join(r["description"] for r in rows if r.get("description")) or None
    if "raw_json" in first:
        js = [json.loads(r.get("raw_json") or "{}") for r in rows]
        j = dict(js[0])
        for k in ("name", "distance", "moving_time", "elapsed_time", "total_elevation_gain",
                  "start_date", "start_date_local", "average_watts", "average_heartrate"):
            if k in out:
                j[k] = out[k]
        kj = [x.get("kilojoules") for x in js]
        j["kilojoules"] = sum(kj) if all(k is not None for k in kj) else None
        j["device_watts"] = all(x.get("device_watts") for x in js)
        if js[-1].get("end_latlng"):
            j["end_latlng"] = js[-1]["end_latlng"]
        polys = [(x.get("map") or {}).get("summary_polyline") for x in js]
        if any(polys):
            pts = [p for s in polys if s for p in decode_polyline(s)]
            j["map"] = {**(j.get("map") or {}), "summary_polyline": encode_polyline(pts)}
        j["merged_parts"] = [r["id"] for r in rows]
        out["raw_json"] = json.dumps(j)
    out["parts"] = [r["id"] for r in rows]
    return out


def _full_rows(conn, ids):
    np_join = "LEFT JOIN activity_metrics m ON m.activity_id = a.id" if _has_table(conn, "activity_metrics") else ""
    np_col = "m.np_watts" if np_join else "NULL"
    old = conn.row_factory
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(f"SELECT a.*, {np_col} AS np_watts FROM activities a {np_join} "
                            f"WHERE a.id IN ({','.join('?' * len(ids))})", list(ids)).fetchall()
    finally:
        conn.row_factory = old
    return {r["id"]: dict(r) for r in rows}


def merged_row(conn, parent, skip=()):
    """Combined full activity dict for a group parent (members in `skip` left out)."""
    ms = [(m, o) for m, o in merge_groups(conn).get(parent, []) if m not in skip]
    full = _full_rows(conn, [m for m, _ in ms])
    rows = [{**full[m], "_offset": o} for m, o in ms if m in full]
    return combine(rows) if rows else None


def merge_rows(conn, rows, tss_fn=None, skip=()):
    """Fold merge groups in a list of activity rows (sqlite Rows or dicts). The combined row
    takes the place of the first member met, has the same keys as the input rows plus
    'parts' (member ids) and, with tss_fn, '_tss_parts' (sum of the members' TSS).
    Members in `skip` (hidden ids) are ignored. Rows outside any group pass unchanged."""
    groups = merge_groups(conn)
    if not groups:
        return [dict(r) for r in rows]
    owner = {m: par for par, ms in groups.items() for m, _ in ms}
    out, done = [], set()
    for r in rows:
        r = dict(r)
        par = owner.get(r["id"])
        if par is None:
            out.append(r)
            continue
        if par in done:
            continue
        done.add(par)
        ms = [(m, o) for m, o in groups[par] if m not in skip]
        full = _full_rows(conn, [m for m, _ in ms])
        members = [{**full[m], "_offset": o} for m, o in ms if m in full]
        if not members:
            continue
        comb = combine(members)
        row = {k: comb.get(k) for k in r}
        row["id"] = comb["id"]
        row["parts"] = comb["parts"]
        if tss_fn:
            t = [tss_fn(x) for x in members]
            t = [x for x in t if x is not None]
            row["_tss_parts"] = sum(t) if t else None
        out.append(row)
    return out


def merged_watts(conn, parent):
    """Concatenated 1 Hz power stream of a group (corrected start order), or None if a member
    has no stream. Gaps between parts are not filled (streams cover recorded time only)."""
    ms = merge_groups(conn).get(parent)
    if not ms or not _has_table(conn, "activity_streams"):
        return None
    starts = {r[0]: _parse(r[1]) for r in conn.execute(
        f"SELECT id, start_date FROM activities WHERE id IN ({','.join('?' * len(ms))})", [m for m, _ in ms])}
    out = []
    for m, o in sorted(ms, key=lambda x: starts[x[0]] + timedelta(seconds=x[1])):
        row = conn.execute("SELECT watts_json FROM activity_streams WHERE activity_id = ?", (m,)).fetchone()
        if not row or not row[0]:
            return None
        out.extend(json.loads(row[0]))
    return out


# ── check / merge / unmerge ───────────────────────────────────────────────────
def _haversine(p, q):
    la1, lo1, la2, lo2 = map(math.radians, (*p, *q))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def _info(conn, aid):
    r = conn.execute("""SELECT id, name, sport_type, start_date, elapsed_time, moving_time, raw_json,
                               distance FROM activities WHERE id = ?""", (aid,)).fetchone()
    if not r:
        raise SystemExit(f"activity {aid} not found")
    j = json.loads(r[6] or "{}")
    ext = j.get("external_id") or ""
    dev = j.get("device_name") or (f"file upload ({ext})" if ext else None) or j.get("source") or "?"
    return {"id": r[0], "name": r[1], "sport": r[2], "start": _parse(r[3]), "dur": r[4] or r[5] or 0,
            "dist": r[7], "dev": dev, "file": bool(re.search(r"\.(gpx|tcx|fit)$", ext, re.I)) and not j.get("device_name"),
            "s_ll": j.get("start_latlng") or None, "e_ll": j.get("end_latlng") or None,
            "gear": j.get("gear_id"), "manual": j.get("manual")}


def _gap(a, b, off_a, off_b):
    """(first, second, gap_s, dist_m) after applying offsets."""
    sa, sb = a["start"] + timedelta(seconds=off_a), b["start"] + timedelta(seconds=off_b)
    (x, sx), (y, sy) = sorted(((a, sa), (b, sb)), key=lambda t: t[1])
    gap = (sy - (sx + timedelta(seconds=x["dur"]))).total_seconds()
    dist = _haversine(x["e_ll"], y["s_ll"]) if x["e_ll"] and y["s_ll"] else None
    return x, y, gap, dist


def check(conn, a_id, b_id, tz_fix_hours=None):
    """Continuity report for two activities. tz_fix_hours None = search whole-hour
    corrections on either side; a number = evaluate exactly that correction on A."""
    from dedupe import FAMILY
    from activity_filters import hidden_ids
    a, b = _info(conn, a_id), _info(conn, b_id)
    raw = _gap(a, b, 0, 0)
    if tz_fix_hours is not None:
        cands = [(int(tz_fix_hours * 3600), 0)]
    else:
        cands = [(0, 0)] + [(h * 3600, 0) for h in range(-MAX_TZ_H, MAX_TZ_H + 1) if h] \
                         + [(0, h * 3600) for h in range(-MAX_TZ_H, MAX_TZ_H + 1) if h]
    ok_gap = lambda g: -MAX_OVERLAP_S <= g <= MAX_GAP_S
    scored = [(c, _gap(a, b, *c)) for c in cands]
    # prefer: a valid gap > no correction needed > correcting a file upload (GPX local-time bug)
    #         > smallest gap > smallest correction
    fixes_device = lambda c: bool(c[0] and not a["file"]) or bool(c[1] and not b["file"])
    best_c, best = min(scored, key=lambda t: (not ok_gap(t[1][2]), t[0] != (0, 0) and ok_gap(raw[2]),
                                              fixes_device(t[0]), abs(t[1][2]), abs(t[0][0]) + abs(t[0][1])))
    first, second, gap, dist = best
    reasons, ok = [], True
    fam = lambda s: FAMILY.get(s or "", (s or "").lower())
    if fam(a["sport"]) != fam(b["sport"]):
        ok = False
        reasons.append(f"different sports ({a['sport']} vs {b['sport']})")
    else:
        reasons.append(f"same sport family ({a['sport']}/{b['sport']})")
    if ok_gap(gap):
        reasons.append(f"gap {gap:+.0f} s within [-{MAX_OVERLAP_S} s, {MAX_GAP_S // 60} min]")
    else:
        ok = False
        reasons.append(f"gap {gap:+.0f} s outside [-{MAX_OVERLAP_S} s, {MAX_GAP_S // 60} min]")
    if dist is None:
        ok = False
        reasons.append("no GPS end/start position -> continuity unverified (use --force only if sure)")
    elif dist <= MAX_DIST_M:
        reasons.append(f"end->start distance {dist:.0f} m <= {MAX_DIST_M} m")
    else:
        ok = False
        reasons.append(f"end->start distance {dist:.0f} m > {MAX_DIST_M} m")
    off_a, off_b = best_c
    if off_a or off_b:
        who = a if off_a else b
        h = (off_a or off_b) / 3600
        hint = " (file upload without device: local time stored as UTC is a known GPX issue)" if who["file"] else \
               " (WARNING: corrected part is not a file upload -- check carefully)"
        reasons.append(f"needs time-zone fix {h:+.0f} h on {who['id']}{hint}")
        if off_b and tz_fix_hours is None:
            reasons.append(f"run --merge {b['id']} {a['id']} --tz-fix-hours {h:+.0f}")
    hidden = hidden_ids(conn)
    for x in (a, b):
        if x["id"] in hidden:
            ok = False
            reasons.append(f"{x['id']} is hidden (duplicate or excluded)")
    owner = {m: p for p, ms in merge_groups(conn).items() for m, _ in ms}
    for x in (a, b):
        if x["id"] in owner:
            reasons.append(f"{x['id']} already in merge group {owner[x['id']]}")
    if a["gear"] and b["gear"] and a["gear"] != b["gear"]:
        reasons.append(f"WARNING different gear ({a['gear']} vs {b['gear']})")
    return {"a": a, "b": b, "raw_gap": raw[2], "raw_dist": raw[3], "offset_a": off_a, "offset_b": off_b,
            "first": first["id"], "second": second["id"], "gap": gap, "dist": dist,
            "mergeable": ok, "reasons": reasons}


def print_check(res):
    for k in ("a", "b"):
        x = res[k]
        end = x["start"] + timedelta(seconds=x["dur"])
        print(f"  {k.upper()} {x['id']} {x['sport']:<10} {_fmt(x['start'])} .. {_fmt(end)} "
              f"({x['dur']} s, {(x['dist'] or 0) / 1000:.1f} km)  device: {x['dev']}  \"{x['name']}\"")
    rd = f"{res['raw_dist']:.0f} m" if res["raw_dist"] is not None else "n/a"
    print(f"  as stored:      gap {res['raw_gap']:+.0f} s, end->start {rd}")
    if res["offset_a"] or res["offset_b"]:
        d = f"{res['dist']:.0f} m" if res["dist"] is not None else "n/a"
        print(f"  with tz fix (A {res['offset_a'] / 3600:+.0f} h, B {res['offset_b'] / 3600:+.0f} h): "
              f"gap {res['gap']:+.0f} s, end->start {d}; order {res['first']} -> {res['second']}")
    print(f"  verdict: {'MERGE-ABLE' if res['mergeable'] else 'NOT merge-able'}")
    for r in res["reasons"]:
        print(f"    - {r}")


def merge(conn, ids, tz_fix_hours=0, note=None, force=False):
    """Merge ids (>= 2) into one group; tz_fix_hours is added to ids[0]. Returns parent id."""
    ensure_tables(conn)
    ids = list(dict.fromkeys(ids))
    if len(ids) < 2:
        raise SystemExit("need at least two activities")
    offs = {i: 0 for i in ids}
    offs[ids[0]] = int(round((tz_fix_hours or 0) * 3600))
    for i in ids[1:]:
        res = check(conn, ids[0], i, tz_fix_hours or 0)
        if not res["mergeable"] and not force:
            print_check(res)
            raise SystemExit("refused (not merge-able); --force to override")
    owner = {m: p for p, ms in merge_groups(conn).items() for m, _ in ms}
    for i in ids:                               # joining an existing group: keep its offsets
        if i in owner:
            for m, o in merge_groups(conn)[owner[i]]:
                offs.setdefault(m, o)
    starts = {r[0]: _parse(r[1]) + timedelta(seconds=offs[r[0]]) for r in conn.execute(
        f"SELECT id, start_date FROM activities WHERE id IN ({','.join('?' * len(offs))})", list(offs))}
    parent = min(offs, key=lambda m: starts[m])
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    conn.executemany("DELETE FROM activity_merges WHERE part_id = ?", [(m,) for m in offs])
    conn.executemany("INSERT INTO activity_merges VALUES (?,?,?,?,?)",
                     [(m, parent, o, note, now) for m, o in offs.items()])
    conn.commit()
    return parent


def unmerge(conn, aid):
    ensure_tables(conn)
    row = conn.execute("SELECT parent_id FROM activity_merges WHERE part_id = ? OR parent_id = ?",
                       (aid, aid)).fetchone()
    if not row:
        return 0
    n = conn.execute("DELETE FROM activity_merges WHERE parent_id = ?", (row[0],)).rowcount
    conn.commit()
    return n


def main(argv):
    nums = [a for a in argv if re.fullmatch(r"-?\d+(\.\d+)?", a)]
    opt = lambda k: argv[argv.index(k) + 1] if k in argv and argv.index(k) + 1 < len(argv) else None
    db = next((a for a in argv if not a.startswith("--") and a not in nums and a != opt("--note")), str(DB_PATH))
    tz = float(opt("--tz-fix-hours")) if opt("--tz-fix-hours") else None
    ids = [int(a) for a in nums if a != opt("--tz-fix-hours")]
    conn = sqlite3.connect(db)
    if "--check" in argv:
        print_check(check(conn, ids[0], ids[1], tz))
    elif "--merge" in argv:
        p = merge(conn, ids, tz or 0, opt("--note"), "--force" in argv)
        print(f"merged {ids} -> parent {p}")
        r = merged_row(conn, p)
        print(f"  {r['start_date_local']} \"{r['name']}\" {r['distance'] / 1000:.1f} km, "
              f"moving {r['moving_time']} s, elapsed {r['elapsed_time']} s, {r['total_elevation_gain']:.0f} m")
    elif "--unmerge" in argv:
        print(f"removed {unmerge(conn, ids[0])} merge rows")
    else:
        for par, ms in merge_groups(conn).items():
            r = merged_row(conn, par)
            print(f"  {par}: {[m for m, _ in ms]} offsets {[o for _, o in ms]}  "
                  f"{(r or {}).get('start_date_local')} \"{(r or {}).get('name')}\"")


if __name__ == "__main__":
    main(sys.argv[1:])
