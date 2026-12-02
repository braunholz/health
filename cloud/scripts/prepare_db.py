#!/usr/bin/env python3
"""Make a cloud-ready working copy of strava.db (never touches the original).

  python3 scripts/prepare_db.py <source strava.db> <out work.db> [track_countries.json]

* JavaScript numbers are exact only up to 2^53. 881 legacy rubitrack / Garmin-TCX imports have
  negative ids beyond that (down to -7.2e16); the browser and JavaScriptCore already round them.
  They are remapped to  -(|id| mod P)  with P = 4503599627370449 (prime < 2^52) — the same range
  fit_import.py uses — in every table that references activity ids. Old → new is kept in id_map.
  The mapping is deterministic, so re-running the migration is idempotent.
* track_countries.json (export_static.py's local, git-ignored cache) is imported as table track_countries when the file exists.
"""
import json
import os
import shutil
import sqlite3
import sys

P = 4503599627370449
SAFE = 2 ** 53 - 1


def new_id(i):
    return -(abs(i) % P) if i is not None and abs(i) > SAFE else i


def main(src, out, tc=None):
    s = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    d = sqlite3.connect(out)
    s.backup(d)                       # consistent copy, source opened read-only
    s.close()
    big = [r[0] for r in d.execute("SELECT id FROM activities WHERE abs(id) > ?", (SAFE,))]
    mapping = {o: new_id(o) for o in big}
    taken = {r[0] for r in d.execute("SELECT id FROM activities WHERE abs(id) <= ?", (SAFE,))}
    if len(set(mapping.values())) != len(mapping) or taken & set(mapping.values()):
        sys.exit("id remap collision — choose another modulus")
    d.execute("CREATE TABLE IF NOT EXISTS id_map (old_id TEXT PRIMARY KEY, new_id INTEGER)")
    d.executemany("INSERT OR REPLACE INTO id_map VALUES (?,?)", [(str(o), n) for o, n in mapping.items()])
    refs = [("activities", "id"), ("power_efforts", "activity_id"), ("activity_streams", "activity_id"),
            ("activity_metrics", "activity_id"), ("activity_duplicates", "activity_id"),
            ("activity_duplicates", "duplicate_of"), ("activity_duplicates_ignore", "activity_id"),
            ("activity_duplicates_ignore", "other_id"), ("activity_excluded", "activity_id"),
            ("activity_exclusion_overrides", "activity_id"), ("activity_marks", "activity_id"), ("activity_merges", "part_id"),
            ("activity_merges", "parent_id"),
            ("fit_imports", "fit_id"), ("fit_imports", "activity_id")]
    tables = {r[0] for r in d.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for t, c in refs:
        if t in tables:
            d.executemany(f"UPDATE {t} SET {c} = ? WHERE {c} = ?", [(n, o) for o, n in mapping.items()])
    if "coach_feedback" in tables:
        for fid, js in d.execute("SELECT id, json FROM coach_feedback").fetchall():
            e = json.loads(js)
            if isinstance(e.get("activity"), int) and e["activity"] in mapping:
                e["activity"] = mapping[e["activity"]]
                d.execute("UPDATE coach_feedback SET json=? WHERE id=?", (json.dumps(e), fid))
    d.execute("CREATE TABLE IF NOT EXISTS track_countries (id INTEGER PRIMARY KEY, c TEXT, n TEXT)")
    if tc and os.path.exists(tc):              # optional: the cache is git-ignored and may be absent
        cache = json.load(open(tc))
        d.executemany("INSERT OR REPLACE INTO track_countries VALUES (?,?,?)",
                      [(new_id(int(k)), v.get("c"), v.get("n")) for k, v in cache.items()])
    d.commit()
    print(f"{len(mapping)} ids remapped; work copy {out}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
