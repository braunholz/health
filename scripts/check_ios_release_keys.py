#!/usr/bin/env python3
"""Release iOS builds carry no data key (B36, App Store readiness).

Fails when
  - Release.xcconfig does not clear DATA_BASE_URL / DEV_UPLOAD_TOKEN / STAGING_READ_KEY after `#include? "Local.xcconfig"`,
    or mentions PROD_READ_KEY,
  - the Xcode project still compiles Secrets.swift (the production upload token),
  - Swift code uses the legacy credentials (AppConfig.uploadToken / AppConfig.dataBaseURL / X-Upload-Token / HCDataBaseURL /
    legacyBase) outside an `#if DEBUG` block,
  - the watch app or its complication (B113) could carry or use a credential or the network: they only get a snapshot from the
    phone, so their code and the shared WatchSnapshot.swift name no URL, URLSession, Keychain, session token, location or account
    API, their Info.plist has no address or key entry, and every file they compile is one of those checked here.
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
WATCH_DIRS = ("HealthDashboardWatch", "HealthDashboardWatchWidget")
for f in [f for d in ("HealthDashboard", "HealthDashboardWidget", *WATCH_DIRS) for f in sorted((APP / d).glob("*.swift"))]:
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

# Watch app and complication (B113)
WATCH_FORBIDDEN = re.compile(r"URLSession|URLRequest|https?://|NWConnection|Sec(Item|Random)|kSec|SessionVault|StoredSession|APIAccess|AppConfig|"
                             r"AuthClient|CoreLocation|CLLocation|\b(token|apiKey|readKey|password|email|latitude|longitude|polyline)\b", re.I)
WATCH_SHARED = {"WatchSnapshot.swift", "Tokens.swift"}      # compiled from the app folder into the watch targets
watch_files = [f for d in WATCH_DIRS for f in sorted((APP / d).glob("*.swift"))]
if len({f.parent for f in watch_files}) != len(WATCH_DIRS):
    errors.append("watch app: a source folder is missing or empty, the check would pass without looking at anything")
for f in watch_files + [APP / "HealthDashboard" / n for n in sorted(WATCH_SHARED)]:
    for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
        m = WATCH_FORBIDDEN.search(re.sub(r"(^|\s)//.*$", "", line))
        if m:
            errors.append(f"{f.relative_to(ROOT)}:{n}: the watch gets no credentials, network or location ({m.group(0)})")
for d in WATCH_DIRS:
    keys = re.findall(r"<key>(HC\w+|NSAppTransportSecurity)</key>", (APP / d / "Info.plist").read_text(encoding="utf-8"))
    if keys != ["HCAppGroup"]:
        errors.append(f"{d}/Info.plist: only HCAppGroup is allowed, found {keys}")
    target = re.search(rf"/\* {d} \*/ = \{{\s*isa = PBXNativeTarget;.*?(\w{{24}}) /\* Sources \*/", pbx, re.S)
    phase = target and re.search(rf"{target.group(1)} /\* Sources \*/ = \{{.*?files = \((.*?)\);", pbx, re.S)
    compiled = set(re.findall(r"/\* (\S+) in Sources \*/", phase.group(1))) if phase else set()
    extra = compiled - {f.name for f in watch_files} - WATCH_SHARED
    if not compiled or extra:
        errors.append(f"project.pbxproj: target {d} compiles unchecked files: {sorted(extra) or 'none found'}")

for e in errors:
    print(f"::error::{e}")
print("ok: Release iOS build has no read key or upload token" if not errors else f"{len(errors)} problem(s)")
sys.exit(1 if errors else 0)
