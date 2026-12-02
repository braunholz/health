#!/usr/bin/env python3
"""ROLLBACK helper: copy what only the cloud has back into the Mac's strava.db.

  python3 scripts/merge_back.py <cloud_export.db> <strava.db> [--apply]

Run on the Mac AFTER the Worker's sync is switched off. Without --apply it only reports.
Copies (INSERT OR REPLACE / upsert):
  * health_metrics, coach_feedback       (uploaded by the app after cut-over)
  * FIT-imported activities (raw_json.source = 'fit') + their streams, power efforts, NP,
    fit_imports rows                     (FIT ids are < 2^52, identical on both sides)
  * activity_exclusion_overrides, activity_merges, config 'exclude_rules'
Strava activities are NOT copied: the Mac's daily_sync re-fetches them from Strava.
Make a backup of strava.db first (cp strava.db strava.db.before-merge-back).
"""
import sqlite3, sys
src, dst, apply = sys.argv[1], sys.argv[2], "--apply" in sys.argv
s = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
d = sqlite3.connect(dst)


def cols(conn, t):
    return [r[1] for r in conn.execute(f"PRAGMA table_info({t})")]


def has(conn, t):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (t,)).fetchone()


def copy(t, where="", args=()):
    if not has(s, t) or not has(d, t):
        return 0
    c = [x for x in cols(s, t) if x in set(cols(d, t))]
    rows = s.execute(f"SELECT {','.join(c)} FROM {t} {where}", args).fetchall()
    if apply:
        d.executemany(f"INSERT OR REPLACE INTO {t} ({','.join(c)}) VALUES ({','.join('?' * len(c))})", rows)
    return len(rows)


fit_ids = [r[0] for r in s.execute("SELECT id FROM activities WHERE json_extract(raw_json,'$.source')='fit'")]
ph = ",".join("?" * len(fit_ids)) or "NULL"
report = {
    "health_metrics": copy("health_metrics"),
    "coach_feedback": copy("coach_feedback"),
    "fit activities": copy("activities", f"WHERE id IN ({ph})", fit_ids),
    "fit streams": copy("activity_streams", f"WHERE activity_id IN ({ph})", fit_ids),
    "fit power_efforts": copy("power_efforts", f"WHERE activity_id IN ({ph})", fit_ids),
    "fit metrics": copy("activity_metrics", f"WHERE activity_id IN ({ph})", fit_ids),
    "fit_imports": copy("fit_imports"),
    "exclusion overrides": copy("activity_exclusion_overrides"),
    "merges": copy("activity_merges"),
    "exclude_rules": copy("config", "WHERE key='exclude_rules'"),
}
if apply:
    d.commit()
print(("applied: " if apply else "dry run (use --apply): "), report)
