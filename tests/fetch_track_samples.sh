#!/usr/bin/env bash
# Download the public GPX / TCX sample files used by cloud/tests/import_gpx_tcx.test.mjs into tests/track_samples/
# (not committed: ~6 MB, both repositories pinned to one commit; licenses: gpxpy Apache-2.0, tcxreader MIT).
set -euo pipefail
cd "$(dirname "$0")"
GPXPY=120b03988024816a789458383eb9e2fea3b4b3b1
TCXREADER=4b0daf5211a7848695918dd84c27ff44891d2e93
mkdir -p track_samples
get() { [ -s "track_samples/$2" ] || curl -fsSL "$1" -o "track_samples/$2"; }
G="https://raw.githubusercontent.com/tkrajina/gpxpy/$GPXPY/test_files"
T="https://raw.githubusercontent.com/alenrajsp/tcxreader/$TCXREADER/tcxreader/tests/data"
get "$G/cerknicko-jezero.gpx"            cerknicko-jezero.gpx          # GPSBabel, 7 hiking tracks (sparse, ~1 point a minute)
get "$G/korita-zbevnica.gpx"             korita-zbevnica.gpx           # GPSBabel, partly untimed tracks
get "$G/cerknicko-without-times.gpx"     cerknicko-without-times.gpx   # no timestamps at all -> skipped
get "$T/15.tcx"                          15.tcx                        # 116 km ride, Garmin Edge 500, HR, 5 MB / 7.8k points
get "$T/cross-country-skiing_activity_1.tcx" cross-country-skiing_activity_1.tcx   # vivoactive HR, Sport=Other, run cadence
get "$T/mapmyride_biking.tcx"            mapmyride_biking.tcx          # MapMyRide: leading points without position
get "$T/sup_activity_1.tcx"              sup_activity_1.tcx            # stand-up paddling, Sport=Other
echo "$(ls track_samples | wc -l) files in $(pwd)/track_samples"
