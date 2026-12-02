#!/usr/bin/env python3
"""Download the athlete's full database dump (GET /admin/export) and rebuild it as a SQLite file.

  python3 scripts/export_backup.py <base url> <out.db> [--files]
The dump is plain SQL (CREATE + INSERT); --files also includes uploaded original files.
"""
import sqlite3, sys, urllib.request
from pathlib import Path
HERE = Path(__file__).resolve().parent.parent
base, out = sys.argv[1].rstrip("/"), Path(sys.argv[2])
admin = (HERE / ".secrets" / "admin_token").read_text().strip()
q = "?files=1" if "--files" in sys.argv else ""
req = urllib.request.Request(f"{base}/admin/export{q}", headers={"Authorization": f"Bearer {admin}", "User-Agent": "health-coach-backup"})
sql = urllib.request.urlopen(req, timeout=300).read().decode("utf-8")
out.with_suffix(".sql").write_text(sql, encoding="utf-8")
if out.exists():
    sys.exit(f"{out} exists — choose a new file")
c = sqlite3.connect(out)
c.executescript(sql)
print({t: c.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0] for t in ("activities", "health_metrics", "coach_feedback", "fit_imports")})
