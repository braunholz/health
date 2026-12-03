#!/usr/bin/env python3
"""One-time (idempotent) migration: strava.db working copy → the athlete's Durable Object.

  python3 scripts/prepare_db.py <strava.db> work.db [track_countries.json]   # first
  python3 scripts/migrate.py work.db https://health-coach-api.<sub>.workers.dev [sitemap.xml]

Every row goes through POST /admin/import as INSERT OR REPLACE (re-running is safe). With
--mirror the first batch of each table empties it first, so rows deleted on the Mac (e.g. a
duplicate un-marked) disappear in the cloud too — use it for the final cut-over import.
config key 'token' (an old Strava token) is never copied. Then the whatsonzwift sitemap cache
is loaded and a rebuild is triggered. ADMIN_TOKEN comes from the environment, else cloud/.secrets/admin_token.
"""
import json
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
MIRROR = "--mirror" in sys.argv
ARGS = [a for a in sys.argv[1:] if a != "--mirror"]
DB, BASE = ARGS[0], ARGS[1].rstrip("/")
SITEMAP = ARGS[2] if len(ARGS) > 2 else None
import os
ADMIN = (os.environ.get("ADMIN_TOKEN") or (HERE / ".secrets" / "admin_token").read_text()).strip()   # env wins (CI, staging seeding)
TABLES = ["config", "gear", "health_metrics", "coach_feedback", "activities", "activity_metrics", "power_efforts",
          "activity_streams", "activity_duplicates", "activity_duplicates_ignore", "activity_excluded",
          "activity_exclusion_overrides", "activity_marks", "activity_merges",
          "fit_imports", "track_countries"]
MAX_BYTES = 1_500_000


def post(path, obj, tries=4):
    data = json.dumps(obj).encode()
    for i in range(tries):
        try:
            req = urllib.request.Request(BASE + path, data=data, method="POST", headers={
                "Authorization": f"Bearer {ADMIN}", "Content-Type": "application/json", "User-Agent": "health-coach-migrate"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read())
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  retry {path}: {e}")
            time.sleep(2 * (i + 1))


conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
have = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
total = 0
for t in TABLES:
    if t not in have:
        continue
    cols = [r[1] for r in conn.execute(f"PRAGMA table_info({t})")]
    where = " WHERE key NOT IN ('token')" if t == "config" else ""
    batch, size, n = [], 0, 0
    for row in conn.execute(f"SELECT {','.join(cols)} FROM {t}{where}"):
        row = list(row)
        sz = sum(len(v) if isinstance(v, str) else 8 for v in row) + 16
        if batch and size + sz > MAX_BYTES:
            post("/admin/import", {"table": t, "columns": cols, "rows": batch, "truncate": MIRROR and n == 0})
            n += len(batch)
            batch, size = [], 0
        batch.append(row); size += sz
    if batch or (MIRROR and n == 0):
        post("/admin/import", {"table": t, "columns": cols, "rows": batch, "truncate": MIRROR and n == 0})
        n += len(batch)
    total += n
    print(f"  {t}: {n} rows")
if SITEMAP:
    print("  sitemap:", post("/admin/kv", {"key": "whatsonzwift_xml", "value": Path(SITEMAP).read_text(encoding="utf-8")}))
print(f"{total} rows imported; rebuilding…")
print(json.dumps(post("/admin/rebuild", {}), indent=1)[:1500])
