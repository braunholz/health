#!/usr/bin/env python3
"""Import tests against a scratch athlete (never the real one): single FIT files, a nested ZIP
with activities.csv, and a chunked upload.  python3 scripts/test_import.py <base> <samples dir> <zip>"""
import json, sys, time, urllib.request
from pathlib import Path
HERE = Path(__file__).resolve().parent.parent
BASE, SAMPLES, ZIP = sys.argv[1].rstrip("/"), Path(sys.argv[2]), Path(sys.argv[3])
ADMIN = (HERE / ".secrets" / "admin_token").read_text().strip()
ATH = "athlete=test-import"

def call(path, data=None, method="POST", ctype="application/octet-stream"):
    sep = "&" if "?" in path else "?"
    req = urllib.request.Request(f"{BASE}{path}{sep}{ATH}", data=data, method=method,
                                 headers={"Authorization": f"Bearer {ADMIN}", "Content-Type": ctype, "User-Agent": "t"})
    try:
        with urllib.request.urlopen(req, timeout=170) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e: return {"http": e.code, "body": e.read()[:300].decode()}

def wait(job):
    for _ in range(60):
        st = call(f"/admin/ingest/import_status/{job}", method="GET")
        if st.get("status") == "done": return st
        time.sleep(2)
    return st

for f in ["Edge810-Vector-2013-08-16-15-35-10.fit", "null_compressed_speed_dist.fit", "Settings.fit", "nick.fit"]:
    st = call(f"/admin/ingest/import?name={f}", (SAMPLES / f).read_bytes())
    if st.get("status") != "done": st = wait(st["job"])
    print(f, "→", st.get("summary"), [(r.get("action"), r.get("sport_type"), r.get("error")) for r in st.get("results", [])])
# re-import = idempotent
st = call("/admin/ingest/import?name=again.fit", (SAMPLES / "Edge810-Vector-2013-08-16-15-35-10.fit").read_bytes())
print("re-import →", st.get("summary"))
# nested ZIP, single request
st = call(f"/admin/ingest/import?name={ZIP.name}", ZIP.read_bytes())
st = wait(st["job"])
print("zip →", st.get("summary"), json.dumps([(r.get("file"), r.get("action"), r.get("name"), r.get("reason") or r.get("error")) for r in st["results"]], ensure_ascii=False))
# chunked upload of the same ZIP in 100 kB parts
up = call("/admin/ingest/import_start", json.dumps({"name": "chunked.zip"}).encode(), ctype="application/json")
data, part, n = ZIP.read_bytes(), 0, 100_000
for i in range(0, len(data), n):
    r = call(f"/admin/ingest/import_part/{up['upload_id']}/{part}", data[i:i + n]); part += 1
bad = call(f"/admin/ingest/import_part/{up['upload_id']}/0", b"x")
st = wait(call(f"/admin/ingest/import_finish/{up['upload_id']}", b"")["job"])
print("chunked →", part, "parts; out-of-order part:", bad.get("http"), bad.get("body", "")[:60], "; summary", st.get("summary"))
s = call("/admin/status", method="GET")
print("test athlete:", s["counts"], "build:", (s.get("last_build") or {}).get("activities"))
