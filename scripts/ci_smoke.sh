#!/usr/bin/env bash
# CI / local smoke run on a SYNTHETIC database (never real data, never the FTP upload path):
#   1. generate a synthetic strava.db in a scratch copy of the repo
#   2. export_static.py --local  (the Python exporter, no FTP)
#   3. the Worker's JavaScript model on the same database (node:sqlite) and a Python-vs-JS parity compare
# usage: scripts/ci_smoke.sh        (from anywhere; needs python3 and node >= 22)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# "How it works" (web tab + iOS text) is generated from docs/METHODOLOGY.md: fail when out of date (B23)
python3 "$ROOT/scripts/sync_methodology.py" --check
# Design tokens (V1): Tokens.swift / tokens.css generated from design/tokens.json, WCAG contrast of every text and graphic token
python3 "$ROOT/scripts/gen_tokens.py" --check
python3 "$ROOT/scripts/check_contrast.py"
python3 "$ROOT/scripts/check_kb.py"
# Illustrations (V7): iOS IllustrationView and the web ILLUS_PATHS draw the same paths
python3 "$ROOT/scripts/check_illustrations.py"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
NOW="2026-11-20"

# scratch copy: export_static.py reads ./strava.db and writes its cache (data/track_countries.json) in place
mkdir -p "$WORK/repo"
(cd "$ROOT" && git ls-files -z --cached --others --exclude-standard | grep -zv '^HealthDashboard/' | xargs -0 -I{} cp --parents {} "$WORK/repo/")
cd "$WORK/repo"
python3 scripts/synth_data.py strava.db --end "$NOW"
# B83: one ride "not mine", one "ignore for power": Python and Worker must agree on every output
python3 - <<'PY'
import sqlite3, exclusions as X
c = sqlite3.connect("strava.db")
ids = [r[0] for r in c.execute("SELECT id FROM activities WHERE sport_type = 'Ride' AND average_watts > 0 ORDER BY start_date_local DESC LIMIT 30")]
assert len(ids) >= 12
X.set_mark(c, ids[3], "not_mine"); X.set_mark(c, ids[8], "exclude_metrics")
PY
python3 tests/test_exclusions.py
python3 tests/test_read_guard.py
cp strava.db "$WORK/work.db"

# FTP_* are dummies only so config import succeeds; --local never opens a connection
export FTP_HOST=invalid.invalid FTP_USER=none FTP_PASS=none TZ=Europe/Berlin
python3 export_static.py --local > "$WORK/export.log"
tail -3 "$WORK/export.log"
test -s health_export.html
# the static page must carry its data (the injection marker once went missing and the page was empty)
python3 - <<'PY'
h = open("health_export.html", encoding="utf-8").read()
assert "<!-- STATIC_DATA -->" not in h, "static page: marker left in place (data not injected)"
i = h.index("window._STATIC = ")
assert h.index("// ── Language (B26)") > i, "static page: data must come before the dashboard script"
assert '"activities"' in h[i:i + 400000] and "window._apiFetch" in h, "static page: no data / _apiFetch override"
print("static page ok")
PY
for f in summary.json activities.json coach.json tracks.json power.json coach_engine.js; do test -s "app_export/$f" || { echo "missing $f"; exit 1; }; done
python3 - <<'PY'
import json
s = json.load(open("app_export/summary.json"))
assert s["activity_count"] > 100, s["activity_count"]
c = json.load(open("app_export/coach.json"))
assert c.get("ftp") and c.get("workouts") is not None, "coach.json is empty"
assert c.get("runBest"), "coach.json runBest is empty (B85: synthetic runs carry best_efforts)"
print("python export ok:", s["activity_count"], "activities, ftp", round(c["ftp"]))
PY

# Worker model (JS) on the same data, same instant, compare with Python
mkdir -p "$WORK/ref" && cp app_export/* "$WORK/ref/"
python3 - "$WORK/ref" <<'PY'
import json, sys
h = open("health_export.html", encoding="utf-8").read()
i = h.index("window._STATIC = ") + len("window._STATIC = ")
json.dump(json.JSONDecoder().raw_decode(h[i:])[0], open(sys.argv[1] + "/static.json", "w"))
PY
EXPORTED_AT="$(python3 -c "import json;print(json.load(open('app_export/summary.json'))['exported_at'])")"
(cd cloud && node --no-warnings scripts/local_build.mjs "$WORK/work.db" "$WORK/out" "$EXPORTED_AT")
# tolerance 0.011: Python rounds half-even, JS half-up (differences of one unit in the 2nd decimal)
python3 cloud/scripts/parity.py "$WORK/ref" "$WORK/out" 0.011 | tee "$WORK/parity.log" | grep -E "^(DIFF|OK  )" | sort | uniq -c | sort -rn | head -5
if grep -q "PARITY DIFFERENCES" "$WORK/parity.log"; then cat "$WORK/parity.log"; exit 1; fi
echo "smoke ok"
