#!/usr/bin/env bash
# Download the public FIT sample files used by tests/test_fit_import.py into tests/fit_samples/
# (not committed: ~2.5 MB, MIT-licensed test data of python-fitparse, pinned to one commit).
set -euo pipefail
cd "$(dirname "$0")"
REV=d88bb6997138c38d0c578aeaaf4108df0711d1f6
BASE="https://raw.githubusercontent.com/dtcooper/python-fitparse/$REV/tests/files"
FILES=(
  Edge810-Vector-2013-08-16-15-35-10.fit       # outdoor ride, Garmin Vector pedals (power)
  2019-02-17-062644-ELEMNT-297E-195-0.fit      # long outdoor ride, Wahoo ELEMNT, power + café stop
  null_compressed_speed_dist.fit               # Zwift virtual ride (power)
  sample-activity-indoor-trainer.fit           # Edge 800 on a turbo trainer (power, no GPS)
  activity-small-fenix2-run.fit                # run, fenix 2
  developer-types-sample.fit                   # run with Stryd running power
  20170518-191602-1740899583.fit               # indoor rowing
  sample_mulitple_header.fit                   # triathlon: chained FIT files, 5 sessions
  coros-pace-2-cycling-misaligned-fields.fit   # COROS, malformed field sizes
  nick.fit                                     # Sigma ride, file truncated at the very end
  strava-android-app-201.10-b1218918.fit       # corrupt (undefined local message mid-file)
  activity-unexpected-eof.fit                  # truncated tiny file
  Settings.fit                                 # not an activity
)
mkdir -p fit_samples
for f in "${FILES[@]}"; do
  [ -s "fit_samples/$f" ] || curl -fsSL "$BASE/$f" -o "fit_samples/$f"
done
echo "$(ls fit_samples | wc -l) files in $(pwd)/fit_samples"
