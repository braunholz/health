#!/usr/bin/env python3
"""Download the Worker's outputs for the parity check (optionally rebuilding at a fixed time).

  python3 scripts/fetch_outputs.py <base url> <outdir> [now ISO]
"""
import json
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
BASE, OUT = sys.argv[1].rstrip("/"), Path(sys.argv[2])
NOW = sys.argv[3] if len(sys.argv) > 3 else None
ADMIN = (HERE / ".secrets" / "admin_token").read_text().strip()
KEY = (HERE / ".secrets" / "read_key").read_text().strip()
UA = {"User-Agent": "health-coach-parity"}


def get(path, **kw):
    req = urllib.request.Request(BASE + path, headers={**UA, **kw.get("headers", {})}, data=kw.get("data"),
                                 method=kw.get("method", "GET"))
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


if NOW:
    r = get("/admin/rebuild", method="POST", data=json.dumps({"now": NOW}).encode(),
            headers={"Authorization": f"Bearer {ADMIN}", "Content-Type": "application/json"})
    print("rebuild:", r.decode()[:300])
OUT.mkdir(parents=True, exist_ok=True)
for f in ("summary.json", "coach.json", "activities.json", "tracks.json", "coach_engine.js"):
    (OUT / f).write_bytes(get(f"/k/{KEY}/app/{f}"))
html = get(f"/k/{KEY}/").decode("utf-8")
(OUT / "index.html").write_text(html, encoding="utf-8")
i = html.index("window._STATIC = ") + len("window._STATIC = ")
j = html.index(";\nwindow._STATIC_MODE")
(OUT / "static.json").write_text(html[i:j], encoding="utf-8")
print("saved to", OUT)
