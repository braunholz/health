#!/usr/bin/env python3
"""B83 marks (exclusions.py set_mark / suspect_ids, activity_filters.not_power_sql) on a synthetic database.
Mirrors cloud/tests/activity_exclude.test.mjs.   python3 tests/test_exclusions.py"""
import subprocess
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import exclusions as X  # noqa: E402
from activity_filters import hidden_ids, power_ignored_ids  # noqa: E402
from load_model import LoadModel  # noqa: E402

tmp = Path(tempfile.mkdtemp())
db = tmp / "strava.db"
subprocess.run([sys.executable, str(ROOT / "scripts" / "synth_data.py"), str(db), "--end", "2026-11-20"], check=True, capture_output=True)
conn = sqlite3.connect(db)
conn.row_factory = sqlite3.Row
X.set_rules(conn, [])                                   # no automatic rule: only the athlete's marks count here

# a foreign ride: a huge 20-min effort on the newest bike day
new = conn.execute("""SELECT a.id, a.start_date_local FROM activities a JOIN power_efforts pe ON pe.activity_id = a.id
                      WHERE a.sport_type IN ('Ride','VirtualRide') ORDER BY a.start_date_local DESC LIMIT 1""").fetchone()
fid = new["id"]
conn.execute("UPDATE power_efforts SET watts = 700 WHERE activity_id = ? AND duration IN (300, 600, 1200, 1800, 3600)", (fid,))
conn.commit()

base = LoadModel(conn).ftp
assert base and base > 450, base                        # the foreign effort distorts the threshold

assert X.set_mark(conn, fid, "exclude_metrics")
assert LoadModel(conn).ftp < base                       # ignored for FTP ...
assert fid not in hidden_ids(conn) and fid in power_ignored_ids(conn)    # ... but still visible (list + load)
assert X.mark_map(conn) == {fid: "exclude_metrics"}
assert X.excluded_list(conn) == []

assert X.set_mark(conn, fid, "not_mine")
assert fid in hidden_ids(conn) and LoadModel(conn).ftp < base
assert [e["id"] for e in X.excluded_list(conn)] == [fid] and X.excluded_list(conn)[0]["reason"] == "not_mine"
assert conn.execute("SELECT COUNT(*) FROM activity_marks").fetchone()[0] == 1

assert X.set_mark(conn, fid, None)                      # include again: fully reversible
assert not hidden_ids(conn) & {fid} and not power_ignored_ids(conn) & {fid}
assert LoadModel(conn).ftp == base
assert X.set_mark(conn, -1, "not_mine") is False
try:
    X.set_mark(conn, fid, "nope")
    raise SystemExit("bad reason accepted")
except ValueError:
    pass

# a rule-hidden ride: include again writes an override that wins; a mark replaces it
conn.execute("UPDATE activities SET sport_type = 'VirtualRide', average_watts = 120 WHERE id = ?", (fid,))
conn.execute("UPDATE power_efforts SET watts = 120 WHERE activity_id = ?", (fid,))        # low peaks too (B84 rule)
X.set_rules(conn, [{"sport": "VirtualRide", "max_avg_watts": 160}]); X.apply(conn)
assert fid in hidden_ids(conn) and X.excluded_list(conn)[0]["reason"] == "rule"
X.set_mark(conn, fid, None)
assert fid not in hidden_ids(conn)
assert conn.execute("SELECT action FROM activity_exclusion_overrides WHERE activity_id = ?", (fid,)).fetchone()[0] == "include"
X.set_mark(conn, fid, "not_mine")
assert fid in hidden_ids(conn) and conn.execute("SELECT COUNT(*) FROM activity_exclusion_overrides").fetchone()[0] == 0

# B84: old default migrated; strong peaks keep an indoor interval ride in (mirrors cloud/tests/exclusion_rules.test.mjs)
conn.execute("DELETE FROM activity_exclusion_overrides")
conn.execute("DELETE FROM activity_marks")
conn.execute("UPDATE activities SET sport_type = 'Ride' WHERE id = ?", (fid,))
iid = conn.execute("SELECT id FROM activities WHERE id != ? AND sport_type = 'Ride' ORDER BY id LIMIT 1", (fid,)).fetchone()[0]
conn.execute("UPDATE activities SET sport_type = 'VirtualRide', average_watts = 150 WHERE id = ?", (iid,))
conn.execute("INSERT OR REPLACE INTO power_efforts VALUES (?, 1200, 300)", (iid,))
conn.execute("UPDATE activities SET sport_type = 'VirtualRide', average_watts = 140 WHERE id = ?", (fid,))
conn.execute("INSERT OR REPLACE INTO power_efforts VALUES (?, 1200, 150)", (fid,))
conn.execute("INSERT OR REPLACE INTO config(key, value) VALUES ('exclude_rules', ?)", ('[{"sport": "VirtualRide", "max_avg_watts": 160}]',))
conn.commit()
assert X.get_rules(conn) == X.DEFAULT_RULES and "max_best20_watts" in X.DEFAULT_RULES[0]   # migrated
X.apply(conn)
ex = {r[0] for r in conn.execute("SELECT activity_id FROM activity_excluded")}
assert fid in ex and iid not in ex, (fid, iid, ex)      # low peaks excluded, interval session kept
assert X.matches({"sport": "VirtualRide", "max_avg_watts": 160}, {"sport_type": "VirtualRide", "average_watts": 150, "best20": 300})
assert not X.matches(X.DEFAULT_RULES[0], {"sport_type": "VirtualRide", "average_watts": 150, "best20": None, "np": 210})   # NP fallback
assert X.matches(X.DEFAULT_RULES[0], {"sport_type": "VirtualRide", "average_watts": 150, "best20": None, "np": None})
X.set_rules(conn, []); X.apply(conn)

# suspect hint (same cases as the JS test)
def row(i, d, sport, w, hr):
    return {"id": i, "sport_type": sport, "start_date_local": d + "T09:00:00", "average_watts": w, "average_heartrate": hr}
own = [row(100 + i, f"2026-10-{1 + i:02d}", "Ride", 190, 140) for i in range(8)]
rows = own + [row(900, "2026-11-20", "VirtualRide", 150, 0), row(901, "2026-11-21", "VirtualRide", 150, 120),
              row(902, "2026-11-22", "VirtualRide", 280, 120), row(903, "2026-11-23", "Ride", 100, 0)]
assert X.suspect_ids(rows) == {900, 902}, X.suspect_ids(rows)
assert X.suspect_ids(rows[8:]) == set()                 # too little history
print("exclusions ok")
