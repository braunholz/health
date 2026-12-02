#!/usr/bin/env python3
"""Generate src/fit/profile.js from the Python project's fit_profile.py (enum names).
  python3 scripts/gen_fit_profile_js.py ../src
"""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
import fit_profile as P
out = ["// Generated from fit_profile.py by scripts/gen_fit_profile_js.py — do not edit."]
for name in ("MANUFACTURER", "GARMIN_PRODUCT", "SPORT", "SUB_SPORT", "ANTPLUS_DEVICE_TYPE", "FILE_TYPE"):
    d = getattr(P, name)
    out.append(f"export const {name} = {json.dumps({str(k): v for k, v in d.items()}, ensure_ascii=False)};")
(Path(__file__).resolve().parent.parent / "src" / "fit" / "profile.js").write_text("\n".join(out) + "\n", encoding="utf-8")
print("ok", len(out) - 1, "tables")
