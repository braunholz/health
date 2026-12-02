#!/bin/bash
# Installs the Health Coach background sync on this Mac (run once from Terminal):
#   bash scripts/install_sync_agent.sh
# It checks every hour whether the iPhone app asked for a sync and runs the
# daily sync once a day. Remove with: bash scripts/install_sync_agent.sh --remove
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.braunholz.healthcoach.sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if [[ "${1:-}" == "--remove" ]]; then
  rm -f "$PLIST"; echo "Removed $LABEL"; exit 0
fi

echo "Setting up Python environment in $REPO/.venv …"
/usr/bin/env python3 -m venv "$REPO/.venv"
"$REPO/.venv/bin/pip" install --quiet --upgrade pip
"$REPO/.venv/bin/pip" install --quiet -r "$REPO/requirements.txt"
mkdir -p "$REPO/logs" "$HOME/Library/LaunchAgents"

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$REPO/.venv/bin/python</string>
    <string>$REPO/sync_watch.py</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$REPO/logs/sync_watch.log</string>
  <key>StandardErrorPath</key><string>$REPO/logs/sync_watch.log</string>
</dict>
</plist>
PL

launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Installed. It runs now and then every hour. Log: $REPO/logs/sync_watch.log"
