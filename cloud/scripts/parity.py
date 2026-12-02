#!/usr/bin/env python3
"""Compare the Worker's outputs with export_static.py's (same DB copy, same 'now').

  python3 scripts/parity.py <python dir: static.json + app files> <worker dir>
Numbers equal within 1e-9 relative; dict key order ignored; lists compared element-wise
(power_curve.raw as a set). Prints a summary per section and the first differences.
"""
import json
import math
import sys
from pathlib import Path

A, B = Path(sys.argv[1]), Path(sys.argv[2])
TOL = float(sys.argv[3]) if len(sys.argv) > 3 else 1e-9


# Keys only the Worker emits on purpose (the Python/Mac export is legacy and doesn't need them).
WORKER_ONLY = {"status": {"source_health"}, "summary.json": {"sync"}}  # per path; sync health (B11)
# B40: `sources.polar` / `sources.polar_connected` live inside source_health / sync (both Worker-only above): Polar exists only in the Worker, the legacy Python export has no Polar connection.
# Keys the Worker adds anywhere (e.g. in every health row); the legacy Python export omits them.
WORKER_ONLY_ANY = {"wrist_temp_dev_c", "hrv_rmssd_ms"}  # B57: night temperature vs. median of previous nights


def diff(a, b, path, out, limit=8):
    if len(out) >= limit:
        return
    if isinstance(a, bool) or isinstance(b, bool):
        if a != b:
            out.append(f"{path}: {a!r} != {b!r}")
        return
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if not (a == b or math.isclose(a, b, rel_tol=TOL, abs_tol=TOL)):
            out.append(f"{path}: {a!r} != {b!r}")
        return
    if type(a) != type(b):
        out.append(f"{path}: type {type(a).__name__} {a!r:.60} != {type(b).__name__} {b!r:.60}")
        return
    if isinstance(a, dict):
        ka, kb = set(map(str, a)), set(map(str, b)) - WORKER_ONLY.get(path, set()) - WORKER_ONLY_ANY
        if ka != kb:
            out.append(f"{path}: keys only-py {sorted(ka - kb)[:5]} only-worker {sorted(kb - ka)[:5]}")
        bb = {str(k): v for k, v in b.items()}
        for k, v in a.items():
            if str(k) in bb:
                diff(v, bb[str(k)], f"{path}.{k}", out, limit)
        return
    if isinstance(a, list):
        if len(a) != len(b):
            out.append(f"{path}: len {len(a)} != {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out, limit)
        return
    if a != b:
        out.append(f"{path}: {a!r:.80} != {b!r:.80}")


def section(name, a, b):
    out = []
    diff(a, b, name, out)
    print(f"{'OK  ' if not out else 'DIFF'} {name}")
    for o in out:
        print("      ", o)
    return not out


sa = json.loads((A / "static.json").read_text())
sb = json.loads((B / "static.json").read_text())
ok = True
for k in sa:
    if k in ("exported_at",):
        continue
    a, b = sa[k], sb.get(k)
    if k == "power_curve" and a and b:
        key = lambda r: (r["sport_type"], r["year"], r["duration"])
        a = {**a, "raw": sorted(a["raw"], key=key)}
        b = {**b, "raw": sorted(b["raw"], key=key)}
    if k == "pmc":
        for d in a:
            ok &= section(f"pmc[{d}]", a[d], b.get(d))
        continue
    if k == "coach":
        for ck in a:
            ok &= section(f"coach.{ck}", a[ck], b.get(ck))
        continue
    ok &= section(k, a, b)
for f in ("summary.json", "coach.json", "activities.json", "tracks.json", "power.json"):
    a, b = json.loads((A / f).read_text()), json.loads((B / f).read_text())
    if f == "summary.json":
        a.pop("exported_at"); b.pop("exported_at")
    ok &= section(f, a, b)
ok &= section("coach_engine.js", (A / "coach_engine.js").read_text(), (B / "coach_engine.js").read_text())
print("PARITY", "OK" if ok else "DIFFERENCES")
