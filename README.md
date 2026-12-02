# health
Merging workout and health data to draw conclusions.

## FIT import (Garmin, Wahoo, Hammerhead, COROS, Zwift, MyWhoosh)
Drop `.fit`, `.fit.gz` or Garmin "Export original" `.zip` files into `inbox/fit/`; `daily_sync.py`
imports them (`fit_import.py`) and moves them to `inbox/fit_archive/YYYY-MM/` (unreadable ones to
`inbox/fit_failed/`). A FIT ride that is also on Strava stays its own activity; dedupe.py pairs the
two in `activity_duplicates` and hides the weaker recording (power > HR > completeness). Manual use: `python3 fit_import.py ride.fit [--dry-run]`.
Tests: `bash tests/fetch_fit_samples.sh && python3 tests/test_fit_import.py`.

## Workout files: send the plan to your bike computer or trainer app (B06)
Every planned session with a structure (warm-up, intervals, endurance, openers, FTP test) can be downloaded from the Coach tab (web:
**Send to device: .fit .zwo .mrc** on the day card; iPhone app: **Send workout to your device** on the day card, which opens the share sheet).
Rest days have no file. The files carry the plan as it is that day (short versions, the reduced main set on amber readiness, adjusted targets).

| File | For | Targets |
| --- | --- | --- |
| `.fit` (workout) | Garmin, Wahoo, Hammerhead, other FIT workout readers | power as a watt range (FTP x the engine's % range, e.g. 238-255 W), or a heart-rate range (bpm) in heart-rate mode; intervals as repeat steps; open target for FTP tests and VO2max reps in HR mode (by feel, with the HR check in the step note) |
| `.zwo` | Zwift | power relative to the FTP set in Zwift (so it works without an FTP here) |
| `.mrc` | ERG players that read MRC (TrainerRoad-style `% of FTP`, GoldenCheetah, MyWhoosh/others that import it) | minutes and % of FTP |

How to load them (the device side is outside this repo and was not tested on real devices; names of menus can change between firmware / app versions):
- **Garmin Edge / watch**: connect over USB and copy the `.fit` into `/Garmin/NewFiles` (Edge) and eject; the device imports it and it appears under Training > Workouts.
  On devices that have a `/Garmin/Workouts` folder, copy it there. Garmin Connect (web) > Training > Workouts > Import (file upload) also takes FIT workouts; it then syncs to the device.
- **Wahoo ELEMNT**: the ELEMNT app has no documented "open this FIT file" import for workouts. Reliable routes: import the file into a platform that syncs structured workouts to
  ELEMNT (TrainingPeaks, intervals.icu, Today's Plan, Wahoo SYSTM) and let it sync to the head unit; or try ELEMNT app > Workouts > add / import from the share sheet if your app version offers it.
  Sending the plan straight to Wahoo's or Garmin's calendar through their APIs is not part of this feature (partner access needed): follow-up.
- **Zwift**: put the `.zwo` into `Documents/Zwift/Workouts/<your Zwift id>/` (Windows `Documents\Zwift\Workouts\<id>`, macOS `~/Documents/Zwift/Workouts/<id>`); restart Zwift, the workout is under Custom Workouts.
  iOS: share to Files, then copy it to the Zwift folder on a computer (Zwift on iOS has no file import).
- **FIT / ERG on a smart trainer app**: apps that read `.mrc` / `.fit` workouts import them from their own workout menu; the FIT power targets are absolute watts for the FTP the coach used that day.

How it works: one implementation in `coach_engine.js` (`CoachEngine.workout`: plan to steps, FIT encoder, .zwo, .mrc), used by `dashboard.html` and, in JavaScriptCore, by
`HealthDashboard/Workouts.swift`. Details and tests: `docs/DEVELOPMENT.md`, section 14.
