#!/usr/bin/env python3
"""Power tab (B77): power_mmp.py on the shared vectors (tests/fixtures/power_mmp.json, also checked by
cloud/tests/power_mmp.test.mjs) and against a brute-force reference.   python3 tests/test_power_mmp.py"""
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from power_mmp import MMP_DURS, durability, mmp  # noqa: E402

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
print(f"power_mmp ok: {len(fix['cases'])} shared cases")
