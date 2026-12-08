#!/usr/bin/env python3
"""Power tab (B77): power_mmp.py on the shared vectors (tests/fixtures/power_mmp.json, also checked by
cloud/tests/power_mmp.test.mjs) and against a brute-force reference.   python3 tests/test_power_mmp.py"""
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from power_mmp import MMP_DURS, coach_peaks, durability, mmp  # noqa: E402

fix = json.loads((ROOT / "tests" / "fixtures" / "power_mmp.json").read_text())
for c in fix["cases"]:
    assert mmp(c["w"]) == c["mmp"], c["name"]
    assert {str(k): v for k, v in durability(c["w"]).items()} == c["dur"], c["name"]
w = fix["cases"][1]["w"]
for d, got in zip(MMP_DURS, mmp(w)):
    if d > len(w):
        assert got is None
        continue
    vals = [max(0.0, float(x or 0)) for x in w]
    best = max(sum(vals[i:i + d]) for i in range(0, len(vals) - d + 1, 1 if d < 120 else 7))
    assert got >= math.floor(best / d + 0.5), (d, got)


# session formats: 90-day bests for 1, 5 and 20 min (same vectors as cloud/tests/power_mmp.test.mjs coachPeaks)
def _p(d, w60, w300, w1200=None):
    p = [None] * len(MMP_DURS)
    p[MMP_DURS.index(60)], p[MMP_DURS.index(300)] = w60, w300
    if w1200 is not None:
        p[MMP_DURS.index(1200)] = w1200
    return {"date": d, "p": p[:MMP_DURS.index(1200 if w1200 is not None else 300) + 1]}


pw = {"generated": "2026-11-20", "activities": [_p("2026-11-10", 400, 300, 260), _p("2026-08-01", 500, 350, 280), _p("2026-10-01", 420, 290)]}
assert coach_peaks(pw) == {"v": 1, "days": 90, "p60": 420, "p300": 300, "p1200": 260}
assert coach_peaks({"generated": "2026-11-20", "activities": []}) == {"v": 1, "days": 90, "p60": None, "p300": None, "p1200": None}
print(f"power_mmp ok: {len(fix['cases'])} shared cases")
