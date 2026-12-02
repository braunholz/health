"""Planned vs done (B07): export_static.watts30 (30 s averages of the 1 Hz watts stream, `ps` in coach.json) on shared
vectors; the Worker runs the same file in cloud/tests/watts30.test.mjs.
  python3 tests/test_watts30.py
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ.setdefault("FTP_HOST", "invalid.invalid")      # config import only; nothing connects
os.environ.setdefault("FTP_USER", "none")
os.environ.setdefault("FTP_PASS", "none")
from export_static import PS_RES, watts30   # noqa: E402

FIX = json.load(open(os.path.join(ROOT, "tests", "fixtures", "watts30.json")))
assert PS_RES == FIX["res"] == 30
for c in FIX["cases"]:
    got = watts30(c["w"])
    assert got == c["ps"], (c["name"], got, c["ps"])
print(f"watts30: {len(FIX['cases'])} vectors ok")
