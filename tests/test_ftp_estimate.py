"""FTP estimate with decay, confidence and breakthrough (B09): load_model.LoadModel on SYNTHETIC histories.
The same scenarios (tests/fixtures/ftp_scenarios.json) run in the Worker port: cloud/tests/ftp_estimate.test.mjs.
  python3 tests/test_ftp_estimate.py
"""
import json
import os
import sqlite3
import sys
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from load_model import LoadModel          # noqa: E402
from synth_data import DDL                # noqa: E402

FIX = json.load(open(os.path.join(ROOT, "tests", "fixtures", "ftp_scenarios.json")))
TODAY = date.fromisoformat(FIX["today"])


def build(efforts, extra_days=0):
    """In-memory DB: one bike ride per effort (id 1..n) with its power effort, plus the ride of today
    so the model sees data up to 'today' (extra_days=0 means: last ride = the newest effort)."""
    conn = sqlite3.connect(":memory:")
    conn.executescript(DDL)
    for i, (ago, dur, w) in enumerate(efforts, 1):
        d = (TODAY - timedelta(days=ago)).isoformat()
        conn.execute("INSERT INTO activities (id, sport_type, start_date_local, moving_time, distance, raw_json) "
                     "VALUES (?, 'Ride', ?, 3600, 30000, '{}')", (i, d + "T08:00:00"))
        conn.execute("INSERT INTO power_efforts VALUES (?, ?, ?)", (i, dur, w))
    if not efforts:
        conn.execute("INSERT INTO activities (id, sport_type, start_date_local, moving_time, distance, raw_json) "
                     "VALUES (1, 'Ride', ?, 3600, 30000, '{}')", (TODAY.isoformat() + "T08:00:00",))
    return conn


def check(name, sc):
    conn = build(sc["efforts"])
    m = LoadModel(conn, ftp_override=sc.get("ftp_override"), today=TODAY)
    info, exp = m.ftp_info, sc["expect"]
    assert m.ftp == info["ftp"], name
    for k, v in exp.items():
        if k == "last_hard_days":
            got = info["age_days"]
        else:
            got = info[k]
        if isinstance(v, float):
            assert got is not None and abs(got - v) <= 0.11, f"{name}.{k}: {got} != {v}"
        elif isinstance(v, dict):
            assert got and all((abs(got[kk] - vv) <= 0.11) if isinstance(vv, float) else got[kk] == vv
                               for kk, vv in v.items()), f"{name}.{k}: {got} != {v}"
        else:
            assert got == v, f"{name}.{k}: {got} != {v}"
    print("ok", name, info["ftp"], info["confidence"])


for n, sc in FIX["scenarios"].items():
    check(n, sc)

# detraining is gentle: -1 % per week after 6 weeks, from the newest effort that still counts
m = LoadModel(build([[0, 1200, 250]]), today=TODAY)
base = m.ftp_info["ftp"]
assert base == 237.5
for days, lo in ((42, 237.5), (49, 235.1), (70, 228.0)):
    assert abs(m.ftp_info_at((TODAY + timedelta(days=days)).isoformat())["ftp"] - lo) <= 0.11, days
# old behaviour for a plain, recent 20-min best: 95 %
assert LoadModel(build([[10, 1200, 200]]), today=TODAY).ftp == 190.0
# a manual value wins over a breakthrough and via config
m = LoadModel(build([[2, 1200, 300], [90, 1200, 220]]), ftp_override=200, today=TODAY)
assert m.ftp == 200 and m.ftp_info["breakthrough"] is None and m.ftp_info["confidence"] == "manual"
conn = build([[2, 1200, 300]])
conn.execute("INSERT INTO config VALUES ('ftp_override', '210')")
assert LoadModel(conn, today=TODAY).ftp == 210
# historical dates (TSS of old rides) are not affected by later efforts
m = LoadModel(build([[200, 1200, 220], [5, 1200, 260]]), today=TODAY)
assert abs(m.ftp_at((TODAY - timedelta(days=150)).isoformat()) - 206.6) <= 0.11
print("ftp estimate tests ok")
