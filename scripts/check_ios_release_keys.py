#!/usr/bin/env python3
"""Release iOS builds carry no data key (B36, App Store readiness).

Fails when
  - Release.xcconfig does not clear DATA_BASE_URL / DEV_UPLOAD_TOKEN / STAGING_READ_KEY after `#include? "Local.xcconfig"`,
    or mentions PROD_READ_KEY,
  - the Xcode project still compiles Secrets.swift (the production upload token),
  - Swift code uses the legacy credentials (AppConfig.uploadToken / AppConfig.dataBaseURL / X-Upload-Token / HCDataBaseURL /
    legacyBase) outside an `#if DEBUG` block.
Run by CI (ci.yml, job "secrets"); no arguments.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "HealthDashboard"
errors = []

rel = (APP / "Config" / "Release.xcconfig").read_text(encoding="utf-8")
code = "\n".join(l.split("//", 1)[0] if not l.lstrip().startswith("#") else l for l in rel.splitlines())
if "PROD_READ_KEY" in code:
    errors.append("Release.xcconfig: PROD_READ_KEY must not exist (Release has no read key)")
inc = code.find('#include? "Local.xcconfig"')
after = code[inc:] if inc >= 0 else code
for name in ("DATA_BASE_URL", "DEV_UPLOAD_TOKEN", "STAGING_READ_KEY"):
    if not re.search(rf"^\s*{name}\s*=\s*$", after, re.M):
        errors.append(f"Release.xcconfig: {name} must be set empty after the Local.xcconfig include")

pbx = (APP / "HealthDashboard.xcodeproj" / "project.pbxproj").read_text(encoding="utf-8")
if "Secrets.swift" in pbx:
    errors.append("project.pbxproj: Secrets.swift is compiled into the app (it held the production upload token)")

LEGACY = re.compile(r"AppConfig\.uploadToken|AppConfig\.dataBaseURL|X-Upload-Token|HCDataBaseURL|HCUploadTokenOverride|\blegacyBase\b")
for f in sorted((APP / "HealthDashboard").glob("*.swift")) + sorted((APP / "HealthDashboardWidget").glob("*.swift")):
    stack = []                       # one entry per open #if: True when that branch is Debug-only
    for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
        s = line.strip()
        if s.startswith("#if"):
            stack.append(s == "#if DEBUG")
            continue
        if s.startswith("#else") or s.startswith("#elseif"):
            if stack: stack[-1] = False
            continue
        if s.startswith("#endif"):
            if stack: stack.pop()
            continue
        if s.startswith("//") or any(stack):
            continue
        body = line.split("//", 1)[0]
        if LEGACY.search(body):
            errors.append(f"{f.relative_to(ROOT)}:{n}: legacy credential outside #if DEBUG: {s[:100]}")

for e in errors:
    print(f"::error::{e}")
print("ok: Release iOS build has no read key or upload token" if not errors else f"{len(errors)} problem(s)")
sys.exit(1 if errors else 0)
