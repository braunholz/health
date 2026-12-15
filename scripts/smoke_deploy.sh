#!/usr/bin/env bash
# Deploy gate smoke test (B87), used by .github/workflows/deploy.yml for staging AND production.
# Only PUBLIC routes are needed, no secret. Retries the whole check set with a growing pause (a new Worker version needs seconds to propagate).
#
# usage: scripts/smoke_deploy.sh [options] <base-url> [expected-engine-version]
#   --env NAME        expected "env" in /healthz and /version (staging | production); default: not checked
#   --commit SHA      expected commit in /version (the Worker is deployed with --var COMMIT:<sha>); default: not checked
#   --cb-url URL      also check that this private-dashboard URL answers 401 without credentials (production: https://braunholz.com/health/cb/)
#   --aasa-url URL    optional, manual: https://<rpId>/.well-known/apple-app-site-association must be 200 JSON with webcredentials (not in the workflow: needs the rpId host live and APPLE_TEAM_ID set)
#   --attempts N      default 6;  --delay S  first pause in seconds, grows by that much each attempt (default 4);  --max-ms N  slowest allowed answer (default 4000)
#   --dry-run         print what would be checked and exit 0 (no network);  -h | --help
# Without expected-engine-version the number is read from coach_engine.js in the repo.
# Optional, only with the environment variable SMOKE_READ_KEY (the READ_KEY of that Worker): GET /k/<key>/app/coach.json must be 200 JSON and / must be the dashboard.
# Exit 0 = all checks passed on one attempt; 1 = still failing after the last attempt (each failed check is printed with what was expected).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENVN=""; COMMIT=""; CB=""; AASA=""; ATT=6; DELAY=4; MAXMS=4000; DRY=0; BASE=""; ENG=""
usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENVN="$2"; shift 2;; --commit) COMMIT="$2"; shift 2;; --cb-url) CB="$2"; shift 2;; --aasa-url) AASA="$2"; shift 2;;
    --attempts) ATT="$2"; shift 2;; --delay) DELAY="$2"; shift 2;; --max-ms) MAXMS="$2"; shift 2;;
    --dry-run) DRY=1; shift;; -h|--help) usage; exit 0;;
    -*) echo "unknown option $1" >&2; usage >&2; exit 2;;
    *) if [ -z "$BASE" ]; then BASE="$1"; else ENG="$1"; fi; shift;;
  esac
done
[ -n "$BASE" ] || { usage >&2; exit 2; }
BASE="${BASE%/}"
if [ -z "$ENG" ]; then
  ENG="$(sed -n 's/^const ENGINE_VERSION = \([0-9][0-9]*\);.*/\1/p' "$ROOT/coach_engine.js" | head -1)"
  [ -n "$ENG" ] || { echo "cannot read ENGINE_VERSION from $ROOT/coach_engine.js" >&2; exit 2; }
fi

if [ "$DRY" = 1 ]; then
  echo "would check $BASE (up to $ATT attempts, ${DELAY}s growing pause, answers under ${MAXMS} ms):"
  echo "  /healthz     200, ok:true${ENVN:+, env=$ENVN}"
  echo "  /version     200, engine=$ENG, api_compat is a number${ENVN:+, env=$ENVN}${COMMIT:+, commit=$COMMIT}"
  echo "  /__smoke_unknown 404;  /admin/status 403 (no token);  /app/summary.json 404 (no key)"
  [ -n "$CB" ] && echo "  $CB  401 without credentials"
  [ -n "$AASA" ] && echo "  $AASA  200, application/json, webcredentials.apps"
  [ -n "${SMOKE_READ_KEY:-}" ] && echo "  /k/<SMOKE_READ_KEY>/app/coach.json 200, / is the dashboard"
  exit 0
fi

FAILS=()
fail() { FAILS+=("$1"); }
# get <path-or-url> -> sets CODE, BODY, MS (never aborts)
get() {
  local url="$1"; case "$url" in http*) ;; *) url="$BASE$url";; esac
  local out; out="$(curl -sS -m 20 -o /tmp/smoke_body.$$ -w '%{http_code} %{time_total}' "$url" 2>/tmp/smoke_err.$$)" || { CODE=0; BODY=""; MS=0; ERR="$(tr '\n' ' ' </tmp/smoke_err.$$)"; return; }
  CODE="${out%% *}"; MS="$(awk -v t="${out##* }" 'BEGIN{printf "%d", t*1000}')"; BODY="$(cat /tmp/smoke_body.$$)"; ERR=""
}
trap 'rm -f /tmp/smoke_body.$$ /tmp/smoke_err.$$' EXIT
want() { # want <path> <status> <what>
  get "$1"; [ "$CODE" = "$2" ] || fail "$3: GET $1 answered ${CODE:-none} (expected $2)${ERR:+ - $ERR}"
}
jnum() { printf '%s' "$BODY" | sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p"; }
jstr() { printf '%s' "$BODY" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }

run_checks() {
  FAILS=()
  get /healthz
  if [ "$CODE" != 200 ]; then fail "liveness: GET /healthz answered ${CODE:-none} (expected 200)${ERR:+ - $ERR}"
  else
    printf '%s' "$BODY" | grep -q '"ok":true' || fail "liveness: /healthz body has no \"ok\":true: $BODY"
    [ -z "$ENVN" ] || [ "$(jstr env)" = "$ENVN" ] || fail "environment: /healthz env is '$(jstr env)', expected '$ENVN' (wrong Worker?)"
    [ "$MS" -le "$MAXMS" ] || fail "speed: /healthz took ${MS} ms (limit ${MAXMS} ms)"
  fi
  get /version
  if [ "$CODE" != 200 ]; then fail "version: GET /version answered ${CODE:-none} (expected 200; old Worker still serving?)${ERR:+ - $ERR}"
  else
    [ "$(jnum engine)" = "$ENG" ] || fail "engine: the Worker serves ENGINE_VERSION '$(jnum engine)', the repo has $ENG (stale deploy or assets not synced)"
    [ -n "$(jnum api_compat)" ] || fail "version: no api_compat in $BODY"
    [ -z "$ENVN" ] || [ "$(jstr env)" = "$ENVN" ] || fail "environment: /version env is '$(jstr env)', expected '$ENVN'"
    [ -z "$COMMIT" ] || [ "$(jstr commit)" = "$COMMIT" ] || fail "commit: the Worker runs '$(jstr commit)', expected $COMMIT (an older version is still live)"
  fi
  want /__smoke_unknown 404 "unknown route"
  want /admin/status 403 "admin guard (no token must be refused)"
  want /app/summary.json 404 "data guard (no read key must not reveal data)"
  if [ -n "$CB" ]; then want "$CB" 401 "private dashboard guard (no credentials must give 401)"; fi
  if [ -n "$AASA" ]; then
    get "$AASA"
    if [ "$CODE" = 200 ]; then printf '%s' "$BODY" | grep -q '"webcredentials"' || fail "aasa: $AASA has no webcredentials: $BODY"; else fail "aasa: $AASA answered ${CODE:-none} (expected 200; APPLE_TEAM_ID / AUTH_RP_ID / route set?)"; fi
  fi
  if [ -n "${SMOKE_READ_KEY:-}" ]; then
    get "/k/${SMOKE_READ_KEY}/app/coach.json"
    if [ "$CODE" = 200 ]; then printf '%s' "$BODY" | head -c 1 | grep -q '{' || fail "data: coach.json is not JSON"; else fail "data: coach.json answered ${CODE:-none} (expected 200)"; fi
    get "/k/${SMOKE_READ_KEY}/"
    if [ "$CODE" = 200 ]; then printf '%s' "$BODY" | grep -q '<title>Pacivo</title>' || fail "dashboard: / has no Pacivo title"; else fail "dashboard: / answered ${CODE:-none} (expected 200)"; fi
  fi
}

for i in $(seq 1 "$ATT"); do
  run_checks
  if [ "${#FAILS[@]}" = 0 ]; then echo "smoke OK on $BASE (attempt $i/$ATT, engine $ENG)"; exit 0; fi
  echo "attempt $i/$ATT failed:" >&2; printf '  - %s\n' "${FAILS[@]}" >&2
  [ "$i" = "$ATT" ] || sleep $((DELAY * i))
done
echo "::error::smoke test failed on $BASE after $ATT attempts: ${FAILS[0]}"
exit 1
