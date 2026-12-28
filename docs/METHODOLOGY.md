# How the numbers are made

This page explains how each number in the app and on the web dashboard is calculated: the method in plain words, the constants used, the data it needs, its limits, and how it was checked. It is the source of truth. The web "How it works" page and the iOS Settings screen are generated from this file (`scripts/sync_methodology.py`), so change it here and run the script.

These are training estimates, not medical measurements or advice. Not medical advice. Check with a doctor before making medical decisions. Constants marked **(chosen, may be tuned)** are judgement calls, not published standards; they can change when more data is available. Describes engine v8 (`ENGINE_VERSION` in `coach_engine.js`).

## Training load: TSS, fitness (CTL), fatigue (ATL), form (TSB)

**What it means.** TSS (training stress score) is one number per ride for how hard it was. Fitness (CTL) is a slow average of daily load, fatigue (ATL) a fast one, and form (TSB) is fitness minus fatigue: negative when you are carrying fatigue, positive when fresh.

**Method.**
- Per ride: TSS = hours × IF² × 100, where IF is the intensity factor.
- With a power meter: IF = normalized power ÷ FTP on the day of the ride. Normalized power comes from the 1 Hz stream when available, otherwise the weighted or average watts.
- Without power but with heart rate: IF = (HR − rest HR) ÷ (LTHR − rest HR), the same scale as the threshold heart rate below. Rest HR is the median of the last 60 resting heart rate readings (default 50 bpm).
- Neither: 40 TSS per hour (commutes 20). Activities under one minute count as nothing.
- Daily load sums all rides that are not duplicates or excluded. Commutes count in the load, but not in the training-only series.
- Each day: CTL += (1 − e^(−1/42)) × (TSS − CTL); ATL += (1 − e^(−1/7)) × (TSS − ATL). TSB = CTL − ATL. The time constants (42 and 7 days) are the common convention in cycling software.
- Weekly ramp: the change in CTL over the week. Above +7 is flagged as too steep; +2 to +7 is shown as a productive build. **(+7 threshold: chosen, may be tuned.)**
- Acute:chronic workload ratio (ACWR): 7-day load ÷ (28-day load ÷ 4). Used by the plan (see below). It is a simple ratio, not a validated injury predictor.
- Monotony: mean ÷ standard deviation of the daily load within a week (shown in the week view).
- Form zones for the form gauge (TSB): −30 or below overreaching, to −10 productive, to +5 neutral, to +25 fresh, above +25 very fresh (fitness is being lost). The week ring is training load done as a share of the week's target, with the remaining plan shown as a second arc.

**Data.** Rides from Strava or imported files (FIT, GPX, TCX), with power or heart rate when present. Apple Health is not used for load.

**Limits.** Fitness and fatigue depend entirely on the load entered; a missing ride or a wrong FTP shifts every value after it. The series starts 90 days before the range shown, so the first displayed values are not a cold start. When the page is opened after the export, days without rides are decayed forward.

**Validation.** The Python exporter and the Worker compute the same series; `scripts/ci_smoke.sh` compares them on a synthetic database. The coach golden file (`tests/test_coach_engine.mjs`) pins the outputs.

## Glossary: expert terms and plain words

**What it means.** Settings > "Show training terms" switches the app and the web dashboard between the usual training terms (Expert, the default) and everyday words (Plain). Only the words change; every number, rule and plan stays the same. This page always uses the technical terms.

**Terms.**
- TSS (training stress score) → training load (load points): one number per ride for how hard it was.
- CTL (chronic training load) → fitness: your average load over about six weeks.
- ATL (acute training load) → fatigue: your average load over the last week.
- TSB (training stress balance) → freshness: fitness minus fatigue; positive means rested, very negative means tired.
- ACWR (acute:chronic workload ratio) → load ramp: this week's load compared with your usual; above about 1.3 is a steep rise.
- IF (intensity factor) → intensity: how hard a ride was compared with your threshold; 1.00 is a ride at threshold all the way.
- NP and VI → weighted power and variability: power evened out for surges, and how uneven the ride was.
- FTP stays as it is and is explained once: the power you can hold for about an hour.

**Limits.** Plain mode rewrites the words after the plan is made, so it cannot change a decision. Texts typed by you, such as notes and race names, are never changed.

## Focus

**What it means.** Settings > "Focus" picks what the Coach tab shows first: Performance (everything, the default), Fitness (scores and the week first, no load chart, plain words) or Health (sleep, stress and energy first, few training modules). "Customise Coach" switches single modules on or off.

**Rings.** The first ring is always readiness. Performance: week and form. Fitness: week and strain against today's target range. Health: last night's sleep score and the sleep score averaged over the last 7 nights (at least 3 nights with a score).

**Terms.** Fitness and Health use plain words unless you chose the terms yourself; your own choice always wins.

**Limits.** The focus only changes what is shown and in which order. The plan, readiness and every number are the same for all three.

## FTP and its confidence

**What it means.** FTP is the power you could hold for about an hour. The app estimates it from your best efforts, not from a single test.

**Method.**
- Each ride gives an estimate for each duration: best mean power × factor. Factors: 5 min × 0.72, 10 min × 0.85, 20 min × 0.95, 30 min × 0.98, 60 min × 1.0. **(factors: chosen, may be tuned; the 20-min factor matches the 95% rule of the FTP test.)**
- Efforts up to 6 weeks old count fully. After that they lose 1% per week, down to at most 10% lower. **(decay start, rate and floor: chosen, may be tuned.)**
- FTP = the best decayed estimate of the last 365 days. A new best effort raises it at once; a pause lowers it slowly.
- A "hard effort" is one within 5% of that best. **(5%: chosen, may be tuned.)**
- Confidence: **high** if the newest hard effort is at most 6 weeks old and there are at least two hard efforts in 12 weeks; **medium** if the newest is at most 12 weeks old; **low** otherwise.
- Breakthrough: a best effort within the last 21 days that beats all older efforts by more than 2% is shown as a new FTP. **(21 days and 2%: chosen, may be tuned.)**
- A value you set yourself always wins and is never changed automatically.

**Data.** Power from rides with a real power meter (e-bikes and running power are excluded).

**Limits.** Without recent hard efforts the estimate decays and is marked uncertain. Trainer and outdoor power differ. The estimate is only as good as the efforts recorded.

**Validation.** `tests/test_ftp_estimate.py` and `cloud/tests/ftp_estimate.test.mjs` run the same synthetic scenarios (`tests/fixtures/ftp_scenarios.json`) in Python and in the Worker. `tests/test_coach_ftp.mjs` checks the coach's use of the confidence.

## Threshold heart rate (LTHR)

**What it means.** Lactate threshold heart rate (LTHR) is the heart rate at about FTP. It sets the heart-rate zones and the heart-rate TSS.

**Method.** In order of preference:
1. **Power-calibrated.** For each ride with power, at least 20 minutes, IF between 0.3 and 1.3, and average HR more than 10 bpm above rest: implied LTHR = rest HR + (average HR − rest HR) ÷ IF. The value is the median over the last 365 days, once there are at least 10 such rides and at least 90 days of power history.
2. **Heart-rate estimate** (no usable power history). The average of two numbers: 0.89 × the 95th percentile of ride maximum HR, and the mean of the three highest average HRs of rides of 40 to 90 minutes. Needs at least 10 rides. **(0.89 factor: a common rule of thumb.)**
3. **Default:** 89% of max HR. Max HR is the 95th percentile of recorded ride maximums (default 190), because raw maximums include sensor spikes.

The result is kept between rest HR + 30 and max HR. You can set a value between 120 and 210 bpm; "automatic" goes back to the calculated one.

**Limits.** Average HR during a ride is a blunt signal (heat, caffeine, fatigue and cardiac drift all move it). Hence the 0.3–1.3 IF filter and the median.

**Validation.** Calibration points are in the golden fixture (`tests/fixtures/coach.json`); the Python and Worker implementations are compared in `scripts/ci_smoke.sh`.

## Heart-rate-only mode

**What it means.** When there is no usable power, key sessions are prescribed by heart rate and by how the effort felt, not by watts.

**When.** No FTP, the setting "heart rate" is chosen, or no ride with power in about the last 60 days (automatic mode).

**Method.**
- Zones are percentages of LTHR: Z1 below 81%, Z2 81–89%, Z3 89–95% (tempo and sweet spot), Z4 95–100% (threshold), Z5 above 100%. **(zone cut points: chosen, may be tuned.)**
- VO2max repetitions go by feel, with heart rate as a check, because heart rate lags behind short hard efforts.
- A ride is classed by its heart-rate IF: 0.83 or more is a hard ride; below 0.60 recovery; below 0.76 endurance; otherwise tempo. Long rides are kept apart. **(cut points: chosen.)**
- Time in zones uses the whole-ride average HR: below 0.84, 0.84–0.88, and above 0.88 of IF. These cut points were fitted so that 122 rides with power and HR give about the same zone shares as their power data (57/16/27% against 55/17/27%).
- No FTP test is suggested in this mode.

**Limits.** Average HR cannot separate VO2max work from threshold work, so hard rides are labelled only "hard". Time in zones is an approximation.

**Validation.** The heart-rate scenario in `tests/test_coach_compliance.mjs` and the heart-rate rides in the golden fixture.

## VO2max estimate

**What it means.** An estimate of maximal oxygen uptake (ml/kg/min) from your best 5-minute power, merged with Apple's estimate. It is not a measured VO2max.

**Method.**
- Cycling: the best 5-minute power of the last 90 days from rides with a real power meter, divided by body weight, averaged over two published formulas: 10.8 × W/kg + 7 (ACSM, as used by Golden Cheetah) and 8.87 × W/kg + 16.6 (intervals.icu).
- Body weight: the median of the 60 days before from Apple Health, else the Strava profile weight, else the value in settings.
- Apple: the weekly mean of Apple Watch estimates from outdoor runs, walks and hikes (or the newest value of the last 30 days).
- Merge: the cycling estimate sets the level. Apple's values are shifted by the median gap between the two (over up to 52 weeks where both exist, at least 4 weeks needed). The two methods are not averaged, because in fit people each reads low by a different amount.

**Data.** Power rides (not e-bikes or running power), Apple Health weight and VO2max, Strava profile weight.

**Limits.** Both estimates assume population relations, and they move slowly. Read them as a trend over months. Power from a short ride or a single hard effort can move the value. Weight errors move it directly.

**Validation.** `vo2max.py` and `cloud/src/model/vo2max.js` use the same constants. `scripts/ci_smoke.sh` compares the output with the Python exporter. There is no separate golden test for the estimate.

## Power profile

**What it means.** The Power tab shows your best power for every duration from 1 second to 5 hours (the power curve), a model fitted to it (critical power, W′, modelled FTP), how you compare with a rating table in W/kg, your rider type, how much power you keep late in long rides, your new bests and how your best efforts changed month by month.

**Method.**
- Curve: for each ride with a power meter, the best average power over 40 durations from 1 s to 5 h (mean-maximal power, MMP), from the second-by-second stream with running sums (one pass per duration). The curve of a time window is the best value per duration over the rides in it. Merged rides count as one ride (best of the parts).
- Windows: all time, last 42 or 90 days, this season (from 1 November), this year, last year or a custom range, against all time, the previous period of the same length or another window. Filters: all bike, road, gravel, MTB, indoor (virtual rides and trainer rides).
- W/kg: power divided by the latest body weight on or before the day of the effort (Apple Health or the app), else the Strava profile weight, else the value in settings.
- Critical power, 2 parameters: work = CP × t + W′, a least-squares line through the best efforts of 2 to 20 min (Monod and Scherrer 1965). CP is the power you can sustain for a long time; W′ is the work you can do above it before you are empty.
- Omni-domain model, 1 s to 5 h: P(t) = W′/t × (1 − e^(−t × (Pmax − CP)/W′)) + CP, minus A × ln(t/1800) beyond 30 min (OmPD, Puccio and colleagues 2023). Pmax is the peak power, A the slow decline of long efforts. It is fitted by relative least squares to the upper envelope of the curve: points more than 4% below the model count as sub-maximal efforts and get almost no weight (4 rounds; sprints up to 15 s always count). **(4% and the rounds: chosen, may be tuned.)**
- Decline A: kept between 3% and 13% of CP, so the model's 60 min power is 91–98% of CP. When no effort of 40 min or more sits on the fitted curve (long rides were steady, not all-out), A is not fitted and takes 6% of CP (60 min ≈ 96% of CP). Without this bound, a steady 60 min ride bent the model down: on the synthetic test athlete (an all-out 20 min of 320 W, a steady gravel hour of 230 W, an easy indoor hour) the old fit gave 273 W instead of about 300 W, and 185 W from indoor rides alone. **(3%, 13% and 6%: chosen from the usual 60 min / CP ratio of 0.90–0.98, may be tuned.)**
- Modelled FTP: the model's power at 60 min, but never more than 3% below a tested effort of the window: best 20 min × 0.95, 30 min × 0.98 or 60 min × 1.0, the factors of the plan's FTP (with an all-out hour on the curve, only the measured 60 min counts). When the window has no hard threshold effort (none on the curve, or none within 5% of an older one), the best tested effort of the last 182 days before the window's end counts instead, losing 1% a week after 6 weeks (at most 10%), as in the plan's FTP; its confidence is then low. The text says what the number rests on, for example the model, or "From your 20 min 320 W on 11 Oct (95%)" in the test data. It is shown next to the plan's FTP; the plan keeps its own estimate (see FTP and its confidence). **(3%: chosen, may be tuned.)**
- Fit confidence: high when the window has near-maximal efforts (within 5% of the model) in all four ranges (1–15 s, 30 s–2 min, 3–8 min, 10–40 min), the fit error is at most 4% and there are at least 6 rides; medium with at most one range missing and an error up to 7%; low otherwise.
- Profile: 5 s, 1 min, 5 min and FTP in W/kg, placed between the top and bottom rows of a Coggan-style power profile table (Allen and Coggan, Training and Racing with a Power Meter), separate for men and women (setting; default men). The range is split into 8 equal bands from untrained to world class. **(The table values are approximate.)**
- Rider type from the shape of the profile (scores 0–1 per duration): sprinter when 5 s and 1 min stand out, pursuiter when 1 min and 5 min stand out, time trialist when FTP stands out; all-rounder when no shape is at least 0.08 ahead. Strengths and limiters: durations at least 0.05 above or below your own average score. **(0.08 and 0.05: chosen, may be tuned.)**
- Durability: for every ride, the best 1, 5 and 20 min after 1000, 2000 and 3000 kJ of work (sum of watts × seconds), as a percentage of the fresh best of the same window. 95% or more is shown as a strength, below 88% as a limiter. **(Thresholds chosen, may be tuned.)**
- Records: the best of the last 90 days for a duration counts as a new best when it beats every earlier ride (a first ride is no record), marked when it is from the last 28 days, with the ride and the gain over the previous best. Three scopes: all time; the last 12 months, so one old season (for example years-old indoor numbers) does not hide every recent best; and, with the filter on all bike, all time within road, gravel, MTB and indoor, like the per-sport records on Strava. The Coach text names the 12-month count first, for example "3 bests of the last 12 months in 90 days. Gravel: 4 new bests."
- Trend: the best 1, 5, 20 and 60 min of each of the last 12 months.

**Data.** Second-by-second power streams of bike rides (Strava, FIT files), cached per ride as table `power_mmp` and published as `power.json`; body weight.

**Limits.** The curve only knows what you rode: a duration you never rode hard sits low, and the model and the rating use it as it is. Indoor and outdoor power meters can differ by a few percent. Without weight there is no W/kg and no profile. Durability after merged rides counts each part from zero.

**Validation.** `tests/test_coach_power.mjs` (known CP, W′ and Pmax recovered from a synthetic curve; a steady long ride does not drag the FTP; FTP from tested and older efforts; windows, filters, profile, rider type, durability, records, trend). `cloud/tests/power_mmp.test.mjs` and `tests/test_power_mmp.py` (MMP against a brute-force reference, shared vectors with the Python port, incremental fill). `scripts/ci_smoke.sh` compares `power.json` from the Worker and the Python exporter.

## Readiness and confidence

**What it means.** A daily guide from overnight heart-rate variability (HRV), lowest overnight heart rate and sleep, read against your own normal range. It suggests how much to train, not whether to.

**Method.**
- Baseline: days 8 to 67 before today. HRV is taken on the natural log scale; the normal range is the mean ± 0.5 standard deviation. **(0.5 SD: a common smallest-meaningful-change rule, chosen.)** At least 20 baseline days are needed.
- HRV source: overnight HRV is used when it has a baseline and at least 4 readings this week; otherwise Apple's daytime spot readings. The two scales are never mixed.
- Core signals, each green, amber or red:
  - 7-day HRV mean: red below −1 SD, amber below −0.5 SD.
  - Last night's HRV: red below −2 SD, amber below −1 SD.
  - Lowest overnight HR (or resting HR, without overnight data): amber at +3 bpm against the baseline, red at +5 bpm; amber also when the last 3 days average +3 bpm.
  - Sleep: red under 5.5 h, amber under 6.5 h, or a 7-day average under 6.5 h. **(thresholds: chosen, may be tuned.)**
- Strain signals, only when the night has the data, each compared with your own baseline: breathing rate +1 breath/min (at least 14 baseline nights); wrist temperature +0.5 °C against the previous 30-day median (at least 5 nights); deep plus REM share 8 points below usual, or awake share 5 points above usual (at least 14 nights). Strain signals never turn red. One alone is a note; two or more count as one amber.
- Level: red if any core signal is red or there are three or more ambers; amber if any signal is amber; otherwise green.
- Confidence starts at high and drops for: spot HRV instead of overnight (at most medium); fewer than 5 (medium) or 4 (low) HRV readings this week; a noisy spot series (SD of ln above 0.3); a baseline under 30 days; no HRV reading for last night. Under 20 baseline days there is no readiness at all.
- Effect on the plan: low confidence softens the reaction; red acts as amber for the key session; the Monday week-type downgrade is skipped.
- Score 0–100 (the readiness ring). Each core signal gets a sub-score on a straight-line scale through fixed points: 70 exactly where the signal turns amber, 50 where it turns red, about 85 at your usual value, 100 when clearly better than usual. 7-day HRV: −1 SD = 50, −0.5 SD = 70, usual = 85, +0.5 SD = 100. Last night's HRV: −2 SD = 50, −1 SD = 70, usual = 85, +1 SD = 100. Heart rate: +5 bpm = 50, +3 bpm = 70, usual = 85, −3 bpm = 100; a 3-day rise can pull it to amber, not to red. Sleep: 5.5 h = 50, 6.5 h = 70, 7.5 h = 90, 8 h = 100, capped by the 7-day average (6.5 h = 70, 7 h or more = no cap, never below 50). **(curve points: chosen, may be tuned.)**
- Weighted mean: 7-day HRV 0.35, last night's HRV 0.20, heart rate 0.20, sleep 0.25, renormalised over the signals that exist. **(weights: chosen, may be tuned.)**
- Weakest link: score = 0.6 × weighted mean + 0.4 × the lowest sub-score, but never more than the lowest sub-score + 20, so one red signal alone can never read as ready. Counted strain signals take 5 points each, at most 10. **(chosen, may be tuned.)**
- Bands: 70–100 Ready, 50–69 Ease off, below 50 Recover, in the same colours as the level. For now the level above stays in charge of the plan and the score is kept inside the band of the level, so the number and the plan never disagree (on the test data the unclamped score falls in the same band on 49 of 60 days; where it differs it is milder, mostly after one short night). With low confidence the score is marked as approximate (shown with "~"). The readiness sheet lists each signal with its value, your normal range, its sub-score and a short sentence, plus the last 14 days.

**Data.** Apple Health HRV (overnight and spot), resting and overnight heart rate, sleep duration and stages, breathing rate and wrist temperature when the watch provides them.

**Limits.** HRV is noisy and depends on many things other than training. The guide is a pattern signal only. The app says nothing about causes and makes no diagnosis.

**Validation.** `tests/test_coach_readiness.mjs` (20 tests), `tests/test_coach_readiness_score.mjs` (21 tests: bands, the clamp, weakest link, missing inputs, low confidence, monotonic in each input) and `cloud/tests/health_ingest.test.mjs` for the stored fields.

## Daily scores: sleep, strain, stress, energy

**What it means.** Four numbers from 0 to 100 for today, each with the reasons behind it and a confidence. They describe the day; the plan still follows the readiness above, which does not use them.

**Method.**
- Each score is built from a few drivers. Every driver gets a sub-score from 0 to 100, and the score is their weighted average over the drivers that have data. Baselines are your own history, never population norms, except where noted.
- Sleep: hours asleep against your need (the median of your last 30 nights, at least 7 h and at most 9 h; 7.5 h with fewer than 7 nights), plus up to 45 min after a hard training day. Weights: duration 40%, sleep debt over the last 7 nights 20%, deep + REM share against your own usual 15%, time awake and wake-ups 15%, spread of bed and wake times over 7 nights 10%. A short night cannot be hidden by the rest: the score is at most the duration sub-score plus 25. Bands: 85 Great, 70 Good, 50 Fair, below Poor.
- Strain: today's load in TSS plus activity the training log does not have. Steps above 1.25 times your usual daily count add 2 TSS per 1000 steps, at most 40, so only a clearly busier day on foot counts. The total goes on a log-like scale (50 TSS is about 37, 100 about 55, 200 about 76, 300 about 90): the first hour of effort adds more than the fifth. The target range is 70–125% of today's planned session, which already reflects your readiness; on a rest day it is 0–20.
- Stress (daytime): today's daytime HRV readings against your last 60 days, and daytime heart rate above your resting rate against your usual gap, when the data has it. Lower HRV and a higher heart rate read as more stress. Bands: below 35 Low, 35–59 Medium, 60 and up High. Training raises both, so the text says so on a training day.
- Energy bank: starts at wake-up from recovery (the mean of the readiness and sleep scores) and drains through the day: 2.5 points per waking hour, 0.35 times today's strain, and a share of the stress above 35. It is computed for the current time; a past day is shown as of 21:00.
- Effect labels on a driver: "Helps" / "Weighs" / "Neutral". Benefit drivers (duration, deep + REM, interruptions, consistency, recovery) follow their sub-score: 80 and up helps, under 60 weighs. A cost never helps just because its number is small: sleep debt helps only under 0.5 h, is neutral up to 2.5 h and weighs above; the stress signals weigh from a sub-score of 60 and help up to 30. The score itself is unchanged by the labels.
- Drill-down: every driver opens its last 30 days (one value per day, a day without data is a gap, never a zero) with one plain sentence: sleep duration against the need line, sleep debt over the 7 nights up to each day, deep + REM against your usual, awake time, bed and wake times; daily strain with today's target range (earlier targets are not stored); stress signals against your usual; the energy parts. The days are the same per-day numbers as today's score, so the history agrees with the sheet.

**Confidence.** Sleep: lower without sleep stages or with under 2 weeks of nights, low with 7 nights or fewer. Strain: lower without a steps baseline. Stress: medium on HRV readings alone (they are noisy), high with both signals. Energy takes the lower confidence of its inputs. Without the data a score is empty and says what it needs.

**Data.** Apple Health sleep (hours, stages, awake time, wake-ups, bed and wake times), daytime HRV, resting and daytime heart rate, steps; TSS from the training log.

**Limits.** These are rough day-to-day guides, not measurements. Stage splits and HRV spot readings are watch estimates. Stress here means load on the body as heart rate and HRV show it; it says nothing about causes or health.

**Validation.** `tests/test_coach_scores.mjs` (full data, no stages, no HRV, short travel night, hard day against rest day target, sparse history, no data).

## Health trends and early warning

**What it means.** This week against your usual: HRV, resting heart rate, sleep, weight and VO2max, shown as cards on the Health tab (web and iOS, from the same computation). Each card has one number and one usual range; sleep is written as hours and minutes ("7 h 12", change "−25 min").

**Method.**
- Windows end today and are nested: the last 7 days against the last 28; the last 28 against the last 90; the last 28 against the same 28 days a year ago.
- Baseline band: the 3 months before the current week, mean ± 0.5 SD. **(chosen, may be tuned.)**
- Single days never count. Daily values are clipped to the mean ± 3 SD first.
- A change is shown as real only if it is at least the largest of: 0.5 × the day-to-day SD (smallest worthwhile change), 2.5 × the standard error of the difference, and a per-metric floor: HRV 3%, resting HR 1 bpm, sleep 15 min, weight 0.3 kg, VO2max 0.5 ml/kg/min. **(floors: chosen, may be tuned.)**
- Too few readings give "Not enough data yet" (minimums per window: 4, 14 and 40 readings for HRV, resting HR and sleep; fewer for weight and VO2max). No reading for 10 days (weight 30, VO2max 60) gives "No recent readings".
- Recovery warning: two or more of HRV, resting HR and sleep moving the wrong way, with none moving the right way in the other window. **(rule: chosen.)** One marker alone moving the wrong way is shown on its card only; the plan does not react to it.
- Effect on the plan: only a build week becomes a maintain week. It is never made stronger, and it is evaluated on Monday with the readiness check. The plan shows a "Trend warning" line and records the change.
- Wording describes patterns ("often a sign of built-up fatigue, stress or getting sick") and says what to do ("keep easy days easy"). It never diagnoses. The sleep goal in the wording is 7 h 30, the same as the engine's sleep need.

**Limits.** Trends need months of data. A change in device, sleep or travel can look like a trend.

**Validation.** `tests/test_health_trends.mjs` (14 tests, including flat, noisy-flat over 200 seeds, slow rise, combined drift, missing and stale data).

## Plan logic: week types, key sessions, races and taper

**What it means.** Each week gets a type, a load target and up to two key sessions. Races reshape the weeks around them.

**Week type** (from the start of the week):
- Recovery if form (TSB) is below −25, ACWR is above 1.5, or the build streak has reached your recovery rhythm (2, 3 or 4 build weeks in a row; 3 by default, see Recovery rhythm). **(chosen, may be tuned.)**
- Build if TSB is above −12 and ACWR is at most 1.3. **(chosen.)**
- Otherwise maintain.
- Downgrades: low readiness or a red HRV trend on Monday turns build into maintain (recovery if already maintain). A drifting trend turns build into maintain. Illness turns any week into recovery.

**Load target.** Weekly TSS target = max(3.5 × CTL, 7 × (CTL + 6 × k)), with k = +3 build, 0 maintain, −4 recovery, and k = +1 peak. Taper: 50% of 7 × CTL in race week, 70% in the taper, plus the race's expected load. **(multipliers: chosen, may be tuned.)** Commutes count against the target.

**Fit to the target.** The week's planned load is brought to the target: endurance rides are scaled first. When the week still plans more than 5% over its target (an easy week at low fitness, where the rides have minimum lengths), it gets lighter step by step: shorter endurance rides, endurance days become recovery spins, openers become spins, spins become rest days, key sessions their short versions, the long ride 2 hours, and at most one key session is dropped. Race days and the days around a race stay. **(chosen.)**

**Key sessions.** The training style decides which (see Training style). Balanced, the default, uses two types: VO2max intervals (106–118% FTP, 15 min warm-up, 10 min cool-down) and threshold (95–102% FTP). A sweet-spot session (88–94%) is used for some event types, an anaerobic session for short road and MTB races. The number and length of the intervals come from your progression level (see Progression levels). Short versions keep the intensity with fewer repetitions in taper. Endurance is 62–75% FTP, recovery below 55%. Which key session comes first depends on how much high-intensity work was done recently. **(all intensity and duration values: chosen.)**

**Season phase** relative to the next A race, counting days to the race: race day; race week (6 days or fewer); taper (the last 7 to 10 days, by event length: 10 days from 4 h, 8 days from 2 h, otherwise 7); peak (the 14 days before the taper); build (the 56 days before the peak); base before that. After an A race, recovery lasts 2 to 5 easy days depending on expected load against fitness (expected load ÷ CTL, rounded). **(chosen.)**

**Event load estimate.** Duration from the entry, or distance ÷ typical speed (road 32 km/h, gran fondo 27, gravel 23, MTB 15, time trial 38, run 10) plus climbing; IF by length (95% up to 1 h, 88% to 2 h, 83% to 3 h, 78% to 5 h, 72% above; plus 3 points for time trials). TSS = hours × IF² × 100. **(chosen.)**

**B and C races.** A B race gets a short lighter lead-in and easy days after; inside an A race's taper it becomes the last hard effort; near an A race it is ridden easy or skipped. A C race is a normal hard training day.

**FTP test.** When FTP confidence is low and no race, taper, illness or heart-rate mode is in the way, a 20-minute test replaces the threshold session. The new FTP is 95% of the 20-minute average. A ramp test (75% of your best minute) is also accepted on a smart trainer.

**Core, strength and mobility.** The core target (2 a week by default, 0 to 4 in the settings) sets how many extra sessions a week gets. They go on easy days first, at least 48 hours apart, never the day before a key session, and not on race day or the two days before it. What a session is depends on the season. Base, or no race yet: the first one of the week is progressive strength (about 33 to 39 min), the rest are core circuits (about 20 to 25 min, three rounds). Build: the strength session is maintenance (two sets, about 23 min). Peak, taper, race week, the days after a race and recovery weeks: mobility only (about 14 min), which is also the deload. The dose steps up one step every two weeks in a row with strength work, up to two steps (more reps, or a longer hold); a week without strength starts the count again. A strength session rated easy (1–2) in the last 10 days makes the next one a step harder, a hard one (4) a step easier, and one you could not finish (5) two steps easier. **(chosen: the exercises, sets, reps, holds, rest times, the step sizes and the rating nudge.)**

**Limits.** Plans are rules, not a coach's judgement. They depend on the FTP, the heart-rate zones and the data you record. Feel ratings adjust the targets, but only within a small range.

**Validation.** The coach golden file (`tests/test_coach_engine.mjs`, engine v8), `tests/test_coach_events.mjs` (14 race scenarios), `tests/test_coach_ftp.mjs` and `tests/test_coach_strength.mjs` (templates per phase, progression, recovery deload, rating nudge).

## Strength, core and mobility

**Without a profile** the plan keeps the sessions described under Plan logic (bodyweight, the core target as the count). **With a strength profile** (Settings → Strength and equipment) every session is built for the equipment of its day from movement patterns, not from fixed lists. The profile holds where you train (home, gym or both), a gym membership and the realistic gym days, the equipment at home (mat, resistance and mini bands, dumbbells with the heaviest weight, kettlebells with their weights, barbell and rack, bench, pull-up bar, Swiss ball, suspension trainer, step or box, foam roller, rowing machine, or bodyweight only), the session length (15, 30, 45 or 60 min), the focus (core and stability, strength for power, injury resilience, mobility, bone health), experience with weights (new, some, experienced), exercises or body areas to skip (overhead, deep knee bend, floor work, jumping, kneeling, heavy load on the spine, weight on the wrists) and preferred days. The number of sessions stays the core target (0 to 4, 2 by default). A gym day counts as full equipment: machines, cables, barbells and a rower.

**Library and substitutions.** Every exercise has a movement pattern (squat, hinge, single-leg, push, pull, carry, anti-extension, anti-rotation, anti-lateral flexion, rotation, hip, calf, power, mobility), the equipment it needs, a level from 1 to 3, whether it is one-sided, the body areas the skip list can exclude, a one-line cue and its neighbours in a substitution graph (for example goblet squat, split squat and box squat; kettlebell swing, Romanian deadlift and glute bridge; Pallof press with a band or cable and bird dog). An exercise is used only when its equipment is there that day, it is not on the skip list and its level suits your experience (new to weights: levels 1 and 2). Each exercise in a session lists up to three swaps: its neighbours first, then other exercises of the same pattern, all checked against the same rules.

**Sessions.** Strength sessions pair a lower-body lift with an upper-body or trunk exercise (A1 then A2, then rest) in this order of slots: squat or single-leg, pull, hinge, calf, single-leg, push, trunk, carry; a short session keeps the first slots. Each slot takes the exercise that can carry the most load that day (barbell, then machine, then dumbbells or kettlebell, then single-leg bodyweight, then bodyweight). Doses by block: foundation 2–3 × 12–15 at 3–4 reps in reserve (RPE 6–7), 60 s rest; heavy 3–4 × 4–6 at about 2 reps in reserve (RPE 8), 2 min 30 s after each pair; maintenance 2 × 4–6 at 2–3 reps in reserve; deload 2 × 6–8 at about half the usual weight. Without a weight, a lift is 8–12 per side with a slow 3 s lowering, stopped 1–2 reps before form breaks; calf raises take 10–20. No 1RM test is needed: load is set by reps in reserve. Experienced athletes with the strength or bone focus get a short power block first (squat jumps, box jumps or kettlebell swings, 3 × 5 with full rest; pogo hops also for some experience with the bone focus); never in foundation weeks, a deload or a 15-minute session, and never with jumping skipped. Core sessions are circuits of anti-extension, anti-rotation, anti-lateral flexion, hip, carry or rotation and one more trunk exercise, 2 to 4 rounds. Mobility sessions use the mobility drills, the foam roller first when you have one. A rower at home or a gym day replaces the general warm-up with 5 min of easy rowing. Every session is fitted to the length you chose: the last slots go first, then sets drop to two and rests shorten; heavy sessions with time left get extra sets on the main lifts (up to 4) and a short mobility cool-down. Core sessions stay at or below 30 min, mobility at or below 20 min, maintenance and deload at or below 30 min. Foundation sessions stay around 40 min even with a longer length, because their rests are short.

**Periodisation.** Base phase, or no race: up to two strength sessions a week (one when the focus is only core or mobility), the rest core (the last one mobility with the mobility focus). The first 3 weeks of a run of strength weeks (4 when new to weights) are foundation (anatomical adaptation), then heavy (maximal strength). Build: one short heavy maintenance session, the rest core. Recovery week: one deload session, the rest mobility (mobility only after an illness). Peak, taper, race week and the days after a race: mobility only. The progression step (0 to 2, one step every two weeks in a row with strength work) and the rating nudge from Plan logic apply to the first strength session of the week: from step 1 foundation adds a third set, at step 2 heavy adds a fourth (not when new to weights); core adds 5 s per hold or one rep per step.

**Placement.** At least 48 hours between any two sessions. A heavy session (strength, maintenance, deload) never goes on the day before a key session or on the Monday after a strength session on Sunday. Its preferred day is the day of a key session, after the ride or run (hard days hard, easy days easy), then a rest day, then an easy day; the long-ride day comes last. Core and mobility go on rest and easy days first. Preferred days come first within those rules, gym days come first for heavy sessions, and with the gym as the only place heavy sessions go on gym days only; when no gym day fits, the plan says so and gives a home version. A session goes only on a day with enough time left.

**Rotation.** Main lifts stay the same for a block of 4 weeks (counted from a fixed Monday) and then rotate among the heaviest options; a second strength session in the week is the B version. Heavy strength progresses by repeating the same lifts with more load, which is why they stay for a block. Core circuits keep their exercises for 3 weeks and change their format every week (3 rounds of 30 s or 8 reps, 2 rounds of 45 s or 10, 4 rounds of 20 s or 6), so no core session repeats within 6 weeks when any slot has a second option.

**Indoor rowing.** With a rower at home (or on a gym day) easy rides and runs get an alternative: an easy row of the same length, at most 60 min, 18–22 strokes per minute in your Z2. In the base phase a key session also gets one: 10 min easy, 5 × 4 min hard (RPE 7–8) with 2 min easy, 8 min easy. The load estimate is the hrTSS formula with the effort as intensity: hours × IF² × 100, IF 0.70 for easy and 0.90 for the hard minutes (an easy hour is 49 TSS, the interval session 43). Rowing is never planned instead of a key session on its own: the bike or run session stays the plan, the row is the fallback for bad weather, travel or no bike.

**Exercise detail.** Tapping an exercise opens how to do it: 3 to 5 steps (setup, movement, breathing or tempo), 2 or 3 common execution mistakes, each as "watch out: … → instead …", the one-line cue, the dose and rest of the session and the swaps for your equipment, in English and German. A simple line figure shows the movement between 2 or 3 key positions (for example standing and the bottom of a squat), drawn from the side, from the front or from above as suits the movement, in a slow loop of about 2–3 s per rep; with reduced motion the key positions are shown side by side. Knees and elbows are placed by two-bone inverse kinematics from the hips and shoulders to the feet and hands, so bones keep their length in every frame and joints only bend the natural way; a few turns a flat drawing cannot show (clamshell, 90/90, open book, a knee lifted toward the viewer) are drawn as a projection. The texts describe technique only; they are not medical advice. **(chosen: the key positions, the wording and the loop timing.)**

**Sources.** Heavy strength with few reps added to endurance training improved cycling economy and performance without a gain in body mass in well-trained cyclists (Rønnestad and colleagues); a strength programme improved running economy in distance runners (Beattie and colleagues). The block order (anatomical adaptation, then maximal strength, then maintenance) follows common periodisation practice. **(chosen: the library, slots, doses, rests, block lengths, the rotation periods, the rowing IF values and the session length limits.)**

**Validation.** `tests/test_coach_strength_profile.mjs`: equipment filtering over 10 weeks, gym-only exercises only on gym days, substitutions, every phase, placement over 30 days (never before a key session, 48 h apart), every length, the skip list, rotation, rowing load, the defaults (no profile = the plan above, unchanged) and German. `tests/test_coach_exercises.mjs`: every exercise of both libraries has steps, mistakes and at least two key positions in both languages; in every frame of every animation the bones keep their length, limbs reach their targets, side views bend knees forward and elbows backward, nothing goes below the floor, planted feet stay planted and two-sided moves keep both sides together.

## Progression levels

**What it means.** Each energy system has a ladder of workouts ordered by difficulty, each tagged with a level from 1.0 to 10.0. Your level per family comes from your recent sessions, and the plan picks the workout at that level, so key sessions grow instead of repeating. Intensities stay % of FTP as before; the level changes the number and length of the efforts.

**Ladders.** VO2max (long intervals): 4 × 3 min (1), 5 × 3 (2), 4 × 4 (3), 5 × 4 (4), 4 × 5 (5), 6 × 4 (6), 5 × 5 (7), 7 × 4 (8.5), 6 × 5 (10). Threshold (long blocks): 3 × 10 (1), 3 × 12 (2), 2 × 15 (3), 2 × 20 (4.5), 3 × 15 (5.5), 4 × 12 (7), 2 × 25 (8), 2 × 30 (10). Sweet spot (steady): 3 × 10 (1), 3 × 12 (2.5), 3 × 15 (4), 2 × 20 (5), 3 × 20 (6.5), 2 × 30 (8), 3 × 25 (10). These are the classic formats; the other formats below have ladders on the same levels. Anaerobic (short climbs and attacks, 120–170% FTP): 8 × 30 s (1) up to 6 × 2 min (10), with 3.5 to 5 min easy between. Long ride: 2 h Z2 (1) up to 5 h with 3 × 20 min sweet spot in the last hour (10); the planned duration stays what the week's load needs, the level adds the late efforts that fit it. Short versions use the step below. **(chosen.)**

**Your level** (from the last 8 weeks, only data before today; no stored state):
- Start: past rides of a family are mapped to the nearest ladder step by their work minutes (time in the zone of that family); the median of those steps is the starting level, at most 2 above a default by fitness (CTL below 25: 1, below 40: 2, below 55: 3, below 70: 4, else 5). Without rides of a family the default applies.
- Each session of the family: completed and rated about right (or scored completed without a rating) +1.0 up to level 3, falling to +0.5 from level 8; rated easy (1–2) +1.0; rated very hard (4) or partly done: hold; could not finish (5), no work found or missed: −0.5. A ride without a compliance score or a rating counts half a step. A session more than one level below yours does not raise it.
- Each full week without the family: −0.25. Recovery weeks (weekly load below 60% of 7 × CTL), weeks you marked easy and weeks with 3 or more ill or blocked days hold. After 3 or more days ill: −1 for every family.
- Trend: the change over the last 28 days (up or down by 0.5 or more).

**The plan.** Each key slot takes the workout at your level; on a fresh week (TSB +5 or more) half a level higher. A day with reduced (amber) readiness keeps the workout and cuts its main set by a third (see Readiness). Which families the week uses is unchanged, except that a short road or MTB race (up to 1 h 30) puts the anaerobic session in place of threshold in its peak weeks. **(chosen.)**

**Limits.** The mapping from past rides uses time in zones, not the exact intervals, so the starting level is an estimate; it settles after a few planned sessions are scored and rated.

**Validation.** `tests/test_coach_progression.mjs` (ladders, level up, hold, down, decay, illness, starting level, the plan using the level, workout files for every step).

**Formats and rotation.** The same level can be trained with different session formats. VO2max, threshold and sweet spot sessions change format from week to week instead of repeating one workout; your level per family is shared by all its formats, so a harder format does not cost or earn a level on its own.

**Formats.** VO2max: long intervals (above); hard starts, 3–7 × 4–5 min starting with 1 min at about 125% FTP and settling at about 108% (after Rønnestad et al. 2020); 30/15s, 2–4 sets of 10–16 × (30 s at about 120%, 15 s easy) with about 3 min between sets (Rønnestad et al. 2015); 30/30s, 2–4 sets of 10–13 × (30 s at about 120%, 30 s at 55%) (the 30-30 format described by Billat); 40/20s, 2–4 sets of 8–12 × (40 s at about 117%, 20 s easy); a mixed set, one 30/30 set then 2–6 × 3 min at 112%, alternating by level with a pyramid (1-2-3-4-3-2-1 min up to 3-4-5-6-5-4-3 min at 112%, each rep followed by the same time easy). Threshold: long blocks (above); over-unders, 2–4 × (3–7 × 2 min at 95% / 1 min at 105%); descending blocks, two to four blocks of falling length with rising targets (93%, 95%, 98%, 102% counted back from the last), from 14-10-6 min to 25-20-15 min; threshold with a 30 s surge at about 120% every 3 or 4 min; short reps above threshold, 5–7 × 5–8 min at about 102% with 2–3 min easy. Sweet spot: steady (above); with a 15 s burst at 130% every 4–5 min; progressive, the first half of each block at 88% and the second at 94%. New in the larger pool: VO2max 60/60s (sets of 1 min at about 115%, 1 min easy); VO2max with kicks (3–6 min at about 110% ending with a 30 s kick at about 130%); descending VO2max reps (e.g. 6-5-4-3-2 or 2 × 4-3-2-1 min, targets rising from about 104% to 120% on the last); threshold into VO2max (8–12 min at threshold, 5 min easy, then VO2max reps). Threshold: progressive blocks (each block in thirds at 95, 100 and 103%); criss-cross (20–40 min continuous, 2–4 min at 92% and 1–2 min at about 103%); tempo to threshold (a long block at about 92% whose last 6–12 min, at most a third, are at threshold); threshold with a VO2max finisher (2–4 threshold reps, then 2–5 × 1–2 min hard). Sweet spot: tempo / sweet spot changes (3–6 min at 85%, 1–3 min at 95%); low cadence (60–70 rpm, seated); sweet spot with a threshold finish (the last 2–8 min, at most a third, at about 98%). Only the classic ladders are written out; every other format's ladder (its step closest to the classic one) and all variants are generated from a grid of shapes. Every format's step at a level does within 20% of the work of the classic step at that level (seconds above the family's floor, 100% FTP for VO2max, 92% for threshold, 85% for sweet spot, weighted by intensity), and the session is within 15 min of the classic one. Heart-rate mode: the 30/15s, 30/30s and 40/20s are ridden by feel (heart rate cannot follow efforts this short); the other formats keep heart-rate bands, descending blocks one band per block. **(chosen.)**

**Rotation.** Each format gets a weight: phase × race demand × limiter. Base weeks lean on 30/15s, 30/30s, hard starts, long threshold blocks and over-unders; build and peak weeks, and weeks without an A race, use the full mix. Race demand comes from the A race of the season phase: punchy (criterium or road race up to 1 h 30, any road race without long climbs, MTB, gravel with short climbs) favours 30/30s, 40/20s, 30/15s, mixed sets, threshold surges and over-unders; long climbs (gran fondo with 12 m of climbing per km or more, or without elevation, road or gravel races of 3 h or more with 15 m/km or more) favour long intervals, hard starts, long and descending threshold blocks and short reps above threshold; time trial and triathlon favour long intervals, long blocks, short reps above threshold and over-unders; long and mostly flat (gravel of 4 h or more under 10 m/km, flat gran fondo) favours long blocks and threshold surges. Of the newer formats, punchy races favour kicks, 60/60s, threshold into VO2max and the VO2max finisher; long climbs and time trials favour progressive blocks, criss-cross and tempo to threshold; long and flat races tempo to threshold; a fair or low durability number the VO2max finisher and the sweet spot threshold finish. Build weeks use the race factor to the power 0.75, peak weeks all of it, base weeks none. The limiter compares your 90-day bests with FTP and with a typical rider from the profile table of the Power tab (midpoints: 5-min power about 1.20 × FTP, 1-min power about 1.73 × 5-min power): 5-min power more than 5% below that favours long intervals and hard starts; more than 5% above favours long, descending and short-above-threshold blocks and steady or progressive sweet spot; 1-min power more than 8% below favours 30/15s, 30/30s and 40/20s; the largest gap wins. It is only used with a 20-min best of at least 95% of FTP in the same 90 days. A fair or low durability number favours threshold surges and mixed sets. The weights feed a weighted round-robin that runs week by week from a fixed start date, so a week always gets the same format (also the future weeks of the Plan tab): never last week's format, at least three formats in any four weeks, and both kinds of VO2max work (short efforts, longer reps) and both over-unders (or criss-cross) and descending, progressive, surge or finisher blocks at least once in any four weeks unless the race or limiter weight pushes one below 20%. A second session of a family in the same week takes the next format. Taper and race weeks keep the classic formats. Each session names its format and the main reason for it. **(chosen; weights may be tuned.)**

**No session twice within 12 weeks.** Each format has up to eight structurally different versions per level (variants) from the grid, for example VO2max long intervals 5 × 4, 10 × 2, 7 × 3 or 3 × 5.5 min at the same level; over-unders 2/1, 3/1, 1/1 or 1.5/0.5 min; descending blocks 20-12-8, 16-14-10, 13-11-9-7 or 22-17 min. Versions of one level differ meaningfully: another pattern inside the rep (over-under or criss-cross ratio, a surge or burst every 3, 4–5 or 6 min, a progressive split, 30/30 sets or plain blocks), another number of blocks, or a rep count that differs together with a rep length at least 20% apart; no version is near-identical (same rep or set count, every length within 15%) to a version of the same format one level up or down. Shapes follow coaching sense: descending blocks end with at least 6 min and 35% of the first block, every drop is at least 2 min and the largest at most twice the smallest, two blocks at most 2 : 1; a hard start, kick or finish is at most a third of the rep. Every version is within 20% of the classic step's work (within 15% where the grid allows) and 15 min of its duration. This gives 29–35 different VO2max, 36–47 threshold and 30–37 sweet spot workouts at every level. A session is the family, the format and the structure, and a near-identical one counts as the same (targets, venue, power or heart-rate mode, the short version and the amber cut do too). The rotation lets a format come at most as often in 13 weeks as it has versions at your level (and the step below, for the short version), and its n-th time takes version n (counted round its versions), so a format twice within 12 weeks at one level is two different versions. The plan keeps the level as of Monday for the whole week, so a ride during the week does not change the week's sessions (the level shown in Progress still moves with each ride); the compliance window starts 10 days before that Monday so the Monday level is the same on every day of the week. What was planned before is not stored: the rotation is replayed week by week from a fixed start date at your ladder step, so the same week always gets the same session, and the future weeks of the Plan tab follow the same rule at the level they plan with. Taper and race weeks keep the classic format while it has versions free, else another format (the one used longest ago). With 12 of about 30 workouts blocked, race demand and the limiter still shape the mix. **(chosen; weights may be tuned.)**

**Gravel and anaerobic formats.** The gravel family (above, under Gravel and durability) and the anaerobic family rotate with the same machinery and rules: never last week's format, at least three formats in any four weeks, no session twice within 12 weeks (near-identical counts), the week frozen at its Monday level, taper and race weeks the classic format. Anaerobic: full-recovery reps (the classic ladder, 8 × 30 s to 6 × 2 min), sets of short efforts (15–45 s hard with at least twice as long easy, e.g. 3 × 6 × 20/40 s), attack and hold (a 15 or 30 s attack at 140–150%, at most a third of the rep, then just above threshold to the end of a 1–5 min rep), descending efforts in even steps with rising targets (e.g. 2 × 60-45-30-15 s or 90-60-30 s) and a pyramid (e.g. 20-40-60-40-20 s); targets by effort length, from about 160% FTP for 15–20 s to 120% for 2 min. Because both families mix very different intensities, their work counts seconds × intensity² above a floor (100% FTP for anaerobic, 80% for gravel), close to how training stress weights efforts; every version is within 20% of the classic step's work and 15 min of its duration. Gravel categories for the any-four-weeks rule: surge sets (30/30s, other surge sets, sweet spot into surges) and steady work with kicks (torque, tempo with surges, sweet spot with sprints). Weights: punchy races favour surge sets and sprints, long climbs torque, long flat races tempo with surges and sweet spot into surges; a low 5-min power the 30/30s, a high one the steady formats; a fair or low durability number the surge formats. Anaerobic: punchy races favour attack and hold and short sets. This gives 30–37 gravel and 12–31 anaerobic workouts per level. **(chosen; weights may be tuned.)**

**Run formats.** The four run key families rotate the same way, on their own ladders and their own rotation (a bike and a run family never share a state, so in Bike and run weeks each sport rotates on its own). VO2max: track reps (the classic ladder, 800–1200 m), 30/30s (sets of 30 s fast, 30 s jog), 60/60s, short reps (400–600 m, or sets of 400–500 m), timed reps (2–4 min), a pyramid (1-2-3-2-1 min or 400-800-1200-800-400 m, the short reps a little faster), descending reps (5-4-3-2-1 min or 1200-1000-800-600-400 m, every drop the same, faster each rep), long reps (1600–2400 m or 5–8 min at 5k to 10k effort), a mixed set (long reps, then 200–400 m faster) and float reps (the recovery is steady running, not a jog). Threshold: cruise intervals (the classic ladder, 6–10 min reps), long blocks (one continuous block of 15–40 min, or 2–4 blocks broken by a 1-min jog), distance reps (1000–3000 m with 1–2 min jog), over-unders (1–3 min just faster than threshold, then just slower), threshold and marathon pace in turns (3–8 min each), a progression run (from just above marathon pace, the last part at threshold, at most a third), descending blocks (e.g. 12-9-6 min, a little faster each block) and threshold with a fast finish (threshold reps, then 3–8 × 1–2 min at VO2max pace). Tempo: steady (the classic ladder), marathon-pace blocks (marathon pace and tempo in turns), a progression tempo run, pickups (a 30–60 s pickup every 4–6 min), tempo reps (5–15 min with 1 min jog), tempo with a threshold finish (at most a third), tempo and strides, and cut-downs (blocks a little shorter and faster each time). Hills: hill reps (the classic ladder, 1–3 min), short hill reps (45–90 s on a steep hill), long hill reps (3–6 min), hill sprints (10–15 s, walk down) followed by hill reps, hill circuits (hard up, a steady loop over the top and back down) and a hill pyramid. Recoveries are jogs (walk-backs after hill sprints): about 1 : 1 for reps up to 90 s, then about 3 : 4 (at most 3 min), half the rep time in pyramids and descending sets. Targets are pace ranges from your threshold pace; without one, heart rate and RPE, and reps or fast parts of 90 s or less by feel; hills by effort. Work and length are compared at a nominal threshold pace of 4:14 /km, and hill efforts count with an effort level (hill sprints 130%, 45–90 s reps 112%, 1–3 min 110%, longer 106% of threshold speed); floors: 100% of threshold speed for VO2max and hills, 90% for threshold, 85% for tempo. Every version is within 20% of the classic step's work and 15 min of its duration; two sessions both by distance (or both by time) compare the same at any pace, while a time-based version against the distance-based classic shifts with your pace (a slower runner's distance reps take longer). Versions of one level differ by pattern, block count, or a rep count together with a rep length more than 15% apart; no version is near-identical to one of the same format within two ladder steps, nor to a version of another format of the family at any level when both are by distance or both by time (5 × 1000 m on a track and 5 × 4 min on any loop are different workouts). This gives 23–35 VO2max, 21–41 threshold, 23–34 tempo and 21–26 hill workouts at every level. **(chosen.)**

**Run rotation.** Weight = phase × run race × limiter, as for the bike. Base weeks lean on 30/30s, 60/60s, timed reps and float reps, cruise intervals and long blocks, steady tempo, tempo reps and strides, hill sprints. The race comes from the A race of the season phase: short (5k, 10k, duathlon) favours short reps, 30/30s, 60/60s, pyramids and mixed sets, over-unders, distance reps and the fast finish, pickups and strides, short hill reps and hill sprints; half marathon (and 70.3 triathlons) favours long blocks, distance reps, threshold and marathon pace, progression runs, steady and marathon-pace tempo, long hill reps; marathon (and full triathlons) favours long VO2max reps and float reps, threshold and marathon pace, progression runs, long blocks, marathon-pace blocks and progression tempo, long hill reps and circuits; trail (and road runs with 25 m of climbing per km or more) favours timed reps, progression runs, long hill reps, circuits and hill pyramids. The limiter is your own Riegel exponent from the best efforts of the last 180 days (the shortest and the longest distance, at least twice as long): typically about 1.06; 1.03 or less means your longer races are strong for your 5k pace, so speed is the limiter (short reps, 30/30s, mixed sets, over-unders, the fast finish, pickups, hill sprints); 1.10 or more means you slow more than usual over distance, so endurance is the limiter (long reps, float reps, long blocks, progression runs, marathon-pace blocks, long hill reps and circuits). Without two such distances there is no run limiter: phase and race only. Rules as for the bike: never last week's format (also right after a level change: the week then takes the second pick), at least three formats in any four weeks at a level, no session twice within 12 weeks, the plan's level is the run level as of Monday, taper and race weeks keep the classic format. **(chosen; weights may be tuned.)**

**Limits.** The weights are a coaching judgement, not a fitted model. The limiter needs recent all-out efforts; 90-day bests from easy riding underestimate short power, which is why it waits for a hard 20-min effort. The rotation is replayed per ladder step: right after a level change, the short version of the new step can meet a session of the old step, and the run level must not rise more than two ladder steps within 12 weeks for the no-repeat rule to hold across levels. The long run keeps its own ladder (with its progression and fast-finish endings).

**Validation.** `tests/test_coach_variety.mjs` (every format's ladder on the shared levels, load and duration against the classic step at every level, profile minutes, names and blocks, heart-rate and outdoor texts, workout files and the reduced version, compliance of a blocks session, 12 weeks without repeats and with the right mix in every 4, every variant's load and duration, near-identical pairs, variants of a level that differ, descending and hard-start shapes, at least 28 workouts per family at every level, format caps, no session twice within 12 weeks over 24 weeks with the level stuck, rising, at 1 and at 10, stable weeks, punchy road race against time trial against hilly gran fondo, low against high 5-min power, no power data, German). `tests/test_coach_run_variety.mjs` (run formats: ladders at every level, load and duration against the classic step at the nominal pace and, both by distance or both by time, at 3:30 and 5:30 /km, coach shapes, at least 20 workouts per family and level, profile minutes for every version in pace and heart-rate mode, the amber cut, FIT files, 24 weeks level-stuck and level-rising without a repeat, never back to back, at least 3 formats in 4 weeks, stable weeks, both mode, 5k against marathon, the limiter, taper, German, compliance on pace, the morning brief).

## Gravel and durability

**What it means.** Durability (also called fatigue resistance) is how much of your power you still have after hours of riding. Two riders with the same FTP can finish a long race very differently: the one whose power fades less late in the race does better. Research on professional and trained cyclists shows that power after 2000–3000 kJ of work drops by different amounts in different riders, that this drop is not predicted well by fresh tests, and that it can be trained (Maunder et al., Sports Medicine 2021; Spragg, Leo and Swart, Medicine & Science in Sports & Exercise 2023; Leo et al., European Journal of Applied Physiology 2022).

**Durability number.** From your power data: the best 20 min (and 5 min) you rode after 2000 kJ of work in a ride, as a percentage of your fresh best 20 min (and 5 min) in the same 90 days. It needs at least 3 rides past 2000 kJ with power in 90 days; with fewer, the coach shows how many it has instead of a number. Levels as in the Power tab: 95% or more is good, 88–94% fair, below 88% low. The trend compares with the 90 days before (up or down by 3 points or more). **(Thresholds chosen, may be tuned.)**

**Gravel sessions.** A family of its own in the progression ladders, rotating across formats like VO2max, threshold and sweet spot (see Formats and rotation): 30/30 surges (the classic ladder, from 2 × 6 to 4 × 12 × (30 s at about 120% FTP, 30 s easy), 5 min between sets); low-cadence torque (2–10 × 3–16 min at 85–90% FTP, seated, at 50–60, 55–65 or 60–70 rpm); tempo with a 20–30 s surge at 115–120% every 2–5 min; sweet spot with a 10–15 s sprint at 140–150% every 1.5–3 min; other surge sets (20/40 s at about 130%, 40/20 s at about 115%, 15/15 s at about 125%); and sweet spot straight into 30/30s (1–4 rounds of 6–20 min at about 90% followed at once by 3–8 × 30/30 s, the surges on tired legs). They copy what gravel races ask for: repeated accelerations, steep or rough climbs in a big gear, and steady power with short kicks. Workout files carry the cadence target where the format has one (FIT, Zwift .zwo; .mrc has no cadence field). **(chosen.)**

**The plan.** When your A race is a gravel race, or any event of 4 hours or more (not runs or time trials), build and peak weeks put one gravel session in the second key slot instead of the less specific one, and the long ride gets sweet spot efforts in its last hour scaled to the race length: 2 × 10 min under 4 h, 2 × 15 min up to 5 h, 2 × 20 min up to 6 h, 3 × 15 min beyond (only when the long ride is at least 2 h 30; a ride cut shorter to fit your time drops them). With a fair or low durability number the gravel session is placed first and the rotation weights its surge formats up (30/30s, other surge sets, sweet spot into surges); it does not fix one format. Recovery, taper and race weeks, illness, your available time and the hard-day spacing rules work as before. **(chosen.)**

**Limits.** Durability needs long rides with a power meter; indoor and outdoor meters can differ by a few percent. The best effort after 2000 kJ is often not an all-out effort, so a low number can also mean you simply rode easy late in your long rides.

**Validation.** `tests/test_coach_gravel.mjs` (durability gate and levels, gravel race picks the gravel family, weak durability weights the surge formats, late efforts scale with race length, cadence in the workout files for every gravel format, road races unchanged).

## Training style and time-crunched mode

**What it means.** A setting for how the intensity of a week is spread, and a mode for weeks with little time. The safety rules (form, load ratio, illness, readiness, ramp limits) are the same in every style.

**Styles** (setting, default balanced):
- Balanced: VO2max and threshold intervals; threshold first after six weeks with more than 15% of the time in Z4 and above. Target mix about 80 / 10 / 10 (easy / Z3 / Z4+).
- Polarised: VO2max and threshold intervals; every other ride strictly in Z1–Z2, no sweet spot or tempo, also no late efforts in the long ride. Target mix about 80 / 5 / 15. In race-focus weeks the race-specific sessions stay; sweet spot becomes threshold or VO2max. **(chosen.)**
- Sweet spot: sweet spot and threshold (sweet spot and VO2max after six weeks with less than 8% in Z4+); the long ride keeps its late efforts. Target mix about 70 / 22 / 8. Suits low volume. The grey-zone warning starts at 30% Z3 instead of 20%. **(chosen.)**

**Time-crunched** (on or off, default off; suggested, never switched on by itself, when the last four weeks averaged 6 hours or less, or your weekly hours setting is 6 or less): build and maintain weeks only. A build week gets three key sessions (the third: sweet spot in balanced, threshold or VO2max in sweet spot, anaerobic in polarised) on the day before the long ride and every second day back, never on Monday or the day after the long ride. Maintain weeks keep two. The long ride is 2 hours (at most 2 h 30), endurance rides are not made longer than their template and there are no recovery spins. The load target and the ramp guard are the same; when the shorter week holds less load than the target, the target becomes what the week holds. **(chosen.)**

**Planned distribution.** `model.week.dist` gives the week's minutes and shares in easy (Z1–Z2), Z3 and Z4+: ridden sessions by their zones, planned sessions by their structure (the work part of key sessions: sweet spot and torque or tempo gravel sessions count as Z3, the rest as Z4+; the long ride's late efforts Z3; openers Z4+; races Z3; everything else easy). It is an estimate from the plan, not a measurement.

**Validation.** `tests/test_coach_style.mjs`: key sessions and distribution per style, time-crunched hours, key count and spacing.

## Recovery rhythm

**What it means.** How many build weeks come before a recovery week: 2+1, 3+1 or, rarely, 4+1. Set it yourself (2+1 or 3+1) or leave it on Auto.

**Auto.** The coach looks at the build blocks (two or more weeks in a row in which fitness rose by 2 or more) that started in the last 12 weeks, and compares week 2 (and week 3) of each block with its week 1:
- HRV (weekly mean) more than 5% lower, resting heart rate 3 bpm or more higher, or sleep 0.5 h or more shorter;
- the rating (RPE) of the key sessions 1 step or more higher;
- the share of completed key sessions down by half or more (only with two or more scored key sessions in both weeks).

A block counts when at least one of these has data in both weeks; the last three such blocks decide. Fewer than two blocks: 3+1 (the default). Two or more blocks with a drop in week 2: 2+1. No drop at all, fitness (CTL) 70 or more and two blocks without a drop through week 3: 4+1. Otherwise 3+1. **(all thresholds: chosen, may be tuned.)**

**What it changes.** Only the length of the build streak. Deep fatigue, load spikes, illness, low readiness and drifting trends still make a week easier, whatever the rhythm. The season plan uses the same rhythm for the weeks ahead. The recovery week's reason names the rhythm and why.

**Limits.** Weekly means of HRV, resting heart rate and sleep move for many reasons (travel, stress, illness). The rule looks for a pattern over several blocks, not a single week.

**Validation.** `tests/test_coach_style.mjs`: synthetic HRV, resting heart rate and RPE patterns, the override and the sparse-data default.

## Indoor or outdoor per weekday

**What it means.** Each weekday can be set to Indoor, Outdoor or Auto (Settings > Training). Every bike session in the plan carries the venue, and the key sessions and the long ride are written for it. Load, minutes and the progression level of a session do not depend on the venue, except for the long ride indoors.

**Auto.** Looks at your last 8 weeks of rides on that weekday: with 3 or more rides and half or more of them on the trainer, the day is Indoor, otherwise Outdoor. A long ride on Saturday or Sunday stays Outdoor on Auto; only the setting puts it indoors.

**Indoor.** Exact durations and targets for ERG mode; recoveries may be a little shorter if you feel good. The long ride is capped at 2 h 30 with a note (the late efforts follow the shorter ride). The workout files offered are FIT, Zwift (.zwo) and ERG (.mrc).

**Outdoor.** Intervals are written as efforts within a ride, each on a steady climb or flat road; the target range is about 3% of FTP wider on each side. Sets of efforts under a minute (30/30, sprints, anaerobic) keep their structure, with a note to time them by the clock and recover by feel. The workout file offered is FIT, with the same wider ranges.

**Weather.** Only outdoor rides are moved for rain, ice, wind or short days.

**Validation.** `tests/test_coach_venue.mjs`: history default, explicit setting, wording and ranges by venue, long-ride cap, workout export; `cloud/tests/plan_feedback.test.mjs`: the setting is stored cleaned.

## Running

**What it means.** Settings → Training → Sport: Cycling (the default, the plan as before), Running or Bike and run. Running plans run-only weeks with their own thresholds, zones, load and sessions. Thresholds, zones, load, sessions and progression are kept per sport, so swimming can be added the same way later.

**Threshold pace.** The pace you could hold for about an hour, in min/km. Your own setting wins. Otherwise the fastest of your Strava best efforts (5k, 10k, half marathon, marathon) of the last 180 days, converted with Riegel's formula (time grows with distance to the power 1.06). Without best efforts: your runs with heart rate, the pace on the flat times your heart-rate intensity (heart rate above resting, against threshold), the median of the three fastest (confidence low). Without any of these, run targets go by heart rate and feel.

**Run threshold heart rate.** The starting point is cycling threshold + 5 bpm (at most 95% of max HR): running uses more muscle, so heart rate usually sits higher. The 5 bpm are **chosen**, the real difference varies between athletes, so zones from it are approximate and the texts say so. Your runs of 20–75 min in the last 90 days correct it:
- *Upwards.* An average heart rate you held in a run is a lower bound: the threshold is at least about that high. An average above the estimate raises it to that value, however the run felt, up to cycling threshold + 12 bpm and 97% of max HR. An average below the estimate says nothing, because most runs are easier than threshold.
- *Downwards* only after a run that was demonstrably close to your limit: 30–60 min, on the day of a run race in your plan (unless you rated it easy or moderate), or rated very hard in Cycling mode. A very hard rating does not count with more than 10 m of climbing per km, with at most 2 runs in the 4 weeks before, or on days with illness, a bad feeling or red readiness; in Running and Bike-and-run mode hard runs are intervals, whose average is low, so only races count. "Hard" alone does not count, because that is how a run at 95% of the estimate should feel. The weight of such a run grows from 0 at 90% of the estimate to 1 at 100%, so it lowers the threshold by at most 2.5% (about 4 bpm).
- *Several rated runs* move it by at most 5 bpm (How the run felt, below).

One beat more or less in a run never moves the threshold by more than about one beat. **(rules and numbers: chosen.)** The threshold counts as measured, with narrower zone borders, only when a run close to your limit at 95% of the estimate or more sets it.

**Zones.** Pace, as a share of threshold speed: Z1 recovery under 78%, Z2 easy 78–88%, Z3 tempo 88–95%, Z4 threshold 95–101%, Z5 VO2max 101–111%, Z6 speed above. Heart rate, % of run threshold: Z1 under 85, Z2 85 to 90, Z3 90 to 95, Z4 95 to 100, Z5 above; each zone starts where the one before ends, so every heart rate belongs to a zone. These are the cut points of Joe Friel's running zones (85–89, 90–94, 95–99% of threshold; his cycling zones start Z2 at 81%), which he sets from a separate test per sport.

**How hard a run was.** In every sport mode a run is judged by the run thresholds, never by the cycling ones or by max HR. There is no stream for runs, so the verdict is for the whole run. It uses the graded pace when the threshold pace has high or medium confidence and the course has at most 10 m of climbing per km; otherwise the average heart rate; otherwise a rough pace. Close to a zone border the label names both sides ("Steady to tempo run", "Tempo to threshold run") and the time counts half in each band: within 2% of run threshold heart rate while that is an estimate, 1% when it is measured, and at 86–90% of threshold speed (83–90% when runs are planned, because an interval run averages that). **(margins: chosen.)**

**How the run felt.** After every run of 20 min or more, in every sport mode, the app asks how it felt: easy, moderate, hard, very hard, couldn't finish. The answer can be changed or cleared later on the activity. It is used for two things, both with limits **(all numbers: chosen)**.

*The label of that run.* "Easy" points to the easier side, "hard" and "very hard" to the harder side; "moderate" and "couldn't finish" give no direction. The label and the time in the intensity bands move by at most one step, and only when the threshold is an estimate (heart rate threshold not measured, rough pace) or the run is within 2% of the zone border on that side. Otherwise the numbers win and the text says so: a run at 100% of a threshold measured in a race or a very hard run stays a threshold run, however easy it felt. "Hard" does not move runs of 90 min or more (length makes them hard), and no rating moves a planned key run (its average hides the intervals). Whether a run counts as a hard day for the plan follows the numbers alone.

*The estimated run threshold.* Cycling threshold + 5 bpm is checked against how runs felt. A run that felt easy above 90% of it suggests that it is too low, by 1 bpm for each bpm above 90%; a run that felt hard at 80–90% suggests that it is too high, by the distance to the nearer end of that range. One easy, moderate or hard answer never changes it (a single very hard run can, see above):
- at least 3 different days agree, two of them 7 days or more apart; one day in four may disagree, and what further days say against it is subtracted: a cold, a hot week or a tiring block should not decide it;
- only runs of the last 42 days count (the window of runs the coach has), so the adjustment fades when the answers get old;
- 2 bpm for 3 days, 1 bpm more for each further day, at most 5 bpm: day-to-day heart rate at the same effort already differs by a few beats, and the estimate itself is only + 5. It never moves further than each of those runs supports, never above cycling threshold + 12 bpm or 95% of max HR, never below the cycling threshold;
- left out: runs under 20 or over 75 min, days when you were ill or coming back, felt worse or reported heavy legs, soreness, stress or bad sleep, and days with red readiness. "Hard" has more causes than heart rate, so it also does not count with more than 10 m of climbing per km, from 60 min on, when the maximum heart rate reached the threshold (intervals), or with at most 2 runs in the 4 weeks before (legs not used to running). Heat is not recorded with an activity, so it cannot be left out.

A higher average held in a run replaces the adjustment; a race or very hard run pulls it towards its own average. Changing the cycling threshold in the settings starts it anew. The source line then reads "adjusted by how your runs felt", with the bpm and the number of runs. It stays an estimate. Ratings of runs never change the targets or levels of bike sessions.

**Runs in a cycling plan.** The load number (TSS) shows effort, not the impact on the legs. In Cycling mode a run of 20 min or more counts as a hard day for the legs when it averaged threshold or harder, or when running is unusual for you (at most 2 runs in the 4 weeks before, or more than 30% longer than your longest run of the last 30 days) and it lasted 40 min or more, was near tempo or harder, or climbed more than 15 m per km. Then no key session and no heavy strength is planned for the next day (also from Sunday to Monday), and no strength or core work for the same day. **(limits: chosen.)** In a cohort of about 5,200 runners, single runs more than 10% longer than the longest of the last 30 days went along with more overuse injuries (British Journal of Sports Medicine, 2025); that is an association in runners, not a proven limit for cyclists.

**Load (rTSS).** Hours × IF² × 100 with IF = threshold pace / graded pace. Graded pace is normalised graded pace when the activity has it, otherwise the average pace with 0.5 km added per 100 m of climbing. Trail runs and runs without pace use heart rate (hrTSS against run threshold). In Running and Bike-and-run mode these numbers replace the cycling-based estimates for runs, and fitness and fatigue follow. In Cycling mode the load of a run stays the one from the cycling threshold: with the estimated + 5 bpm it is about 9% higher than with the run threshold for a tempo run (about 6 TSS for 45 min, 0.1 fitness points), which is less than the uncertainty of that estimate, and every other chart uses the same number. Fitness, fatigue and form are also shown per sport (each sport's load alone; the plan uses the combined numbers).

**Sessions.** Easy run, recovery run, easy run with strides, pre-race shakeout, long run (with a progression or fast-finish ending at higher levels), tempo run (20 → 50 min), cruise intervals (3 × 8 → 2 × 20 min at threshold), VO2max (30/30s, then 6 × 800 m → 6 × 1200 m) and hill repeats (6 × 1 → 8 × 3 min). These are the classic ladders; the key runs rotate across formats from week to week (see Formats and rotation, run formats). Each has a ladder of levels like the bike sessions; the level starts from running fitness and rises half a level per hard run of the last 8 weeks (at most 3). Targets are a pace range and a heart-rate range; workout files (.fit) carry a speed range from your threshold pace, or heart rate without one.

**Running weeks.** Two key runs and a long run, easy runs in between, never two hard days in a row and no key run the day after the long run. Safety rules for the impact of running **(chosen, may be tuned)**:
- run days per week by running fitness: 3 below 15, 4 below 30, 5 below 45, otherwise 6;
- run minutes at most 10% above the average of the last 4 weeks (at least 90 min): easy runs shrink first, then key runs take their short version, then the long run, then easy runs are dropped;
- the long run at most 30% of the week's running;
- new to running (running fitness under 10): one key run a week.

**Races.** Run and trail races take a standard distance (5k, 10k, half, marathon); without a duration, the time comes from your threshold pace (Riegel). The taper is 7 days, 10 for a half marathon, 14 for a marathon: volume down, intensity kept. In Running mode a half marathon or longer focuses on tempo, threshold and the long run.

**Limits.** Best efforts come only with activities fetched in detail (new runs via the Strava webhook). Grade adjustment without a stream is a rough estimate. A run has no stream, so planned-versus-done scoring uses duration plus the average pace (or average heart rate): interval detail inside a run is not checked.

**Validation.** `tests/test_coach_running.mjs`: thresholds from synthetic best efforts, rTSS and hrTSS, the ramp guard, running weeks, unchanged cycling mode; `tests/test_coach_run_in_cycling.mjs`: labels, zones, wording and the plan's reaction to runs in Cycling mode; `tests/test_coach_run_feel.mjs`: ratings at and away from the zone borders, the threshold adjustment with its limits, exclusions and resets, bike training unchanged.

## Both sports

**What it means.** Bike and run in one plan: one weekly load budget for both sports (the combined fitness), one key session per sport, the long ride and a long run (the day after the long ride), an easy run midweek. Hard sessions are never on consecutive days, whatever the sport. The same run-day and run-volume limits as in Running mode apply, with fewer run days (2 below running fitness 20, 3 below 40, otherwise 4).

**Races.** Triathlon (sprint, olympic, 70.3, full) and duathlon (sprint, standard) are race types. In build and peak weeks before one, the long ride ends with a brick: 10–20 min easy running straight off the bike. A run race puts the run key session first.

**A run instead of the ride, a ride instead of the run.** When the day has a planned session of one sport and you did only the other sport (20 min or more), the activity is scored as a swap, by duration against the planned minutes: an easy day counts as done from 85 % of the minutes, a key session is at best partly done (score at most 60, the key work was not done). The line says so ("Run instead of the planned ride: counted as an easy day"). A swap never raises or lowers a level, and it is not a missed key session; ride targets and run levels keep following their own sport's records. Rest days, bricks (both sports done) and the cycling and running modes are unchanged: the other sport only adds load there.

**Limits.** Swimming is not planned yet; a triathlon is prepared on bike and run.

**Validation.** `tests/test_coach_running.mjs`: no hard days back to back across sports (this week and the season weeks), the brick before a triathlon.

## Season plan

**What it means.** The weeks from this Monday to your last A or B race plus one recovery week (at least 12 weeks, at most 26): the phase, week type, load target, planned hours, key sessions, long ride and races of each week, and a summary per month. Tap a week for its days.

**Method.** This week is the Coach tab's week, unchanged. Every later week is planned by the same rules on its Monday, on a projected load series: the days before it carry the planned load of the weeks before it (the sessions plus your usual commuting, none on blocked days), as if you ride the plan. So the week types, the recovery week after three build weeks, the phases toward an A race (base, build, peak, taper, race week, recovery), the taper and the race-day rules are the same as on the Coach tab. In the projection a planned build week counts as a build week for that rhythm; on the Coach tab a week counts when your fitness (CTL) rose by 2 or more. Future weeks update after every ride. A week belongs to the month of its Thursday. **(the 12 and 26 week limits: chosen.)**

**Projected weeks differ in four ways** (the Coach tab decides from what has really happened, a projection from a plan that is followed):
- An illness you have not closed with "well again" is assumed over by next Monday; the week after it is a re-entry week (the usual easy days back, no intervals until they are done), and the plan says "Assumes you're well again by …".
- The build goes on while form (TSB) stays above −20 instead of −12 and the load ratio (ACWR) at most 1.5: the fatigue of a planned build block is expected. A ramp guard instead holds each build week so that next Monday's load ratio stays at most 1.25 (over the days you could train), but never below holding fitness (7 × CTL). This gives build, build, build, recovery with gently rising targets. **(chosen.)**
- Planned load stays within ±10% of the target: besides the lighter steps above, a week that plans too little gets longer endurance rides (up to 2 hours) and a long ride up to 25% longer. The Coach tab does not do this, so missed load is never crammed in mid-week.
- A week with days fixed by a race, or days you blocked or skipped, gets the target that those days allow.

**What a projection leaves out.** Readiness, how you feel, illness you have not reported, the weather and FTP tests are not known ahead; they change a week only when it comes.

**Your inputs.** Each is stored as feedback and checked by the engine; when an input cannot be followed safely, the plan says so in plain words.
- Blocked days (holiday, travel, illness, other; 1 to 60 days): no training on those days, and the week's target shrinks with the days left (nothing is made up later). Races inside a block stay in the plan.
- After a break of 7 days or more (3 days when ill), the next week is a re-entry week: at most a maintain week with one key session (no VO2max yet). Around a break or an illness you reported, the load ratio (ACWR) uses only the days you could train, so the first week back does not look like a load spike. **(chosen.)**
- An easy week: that week becomes a recovery week. Race and taper weeks stay as they are.
- Hours for a week (or for every week): the week is fitted to the time, least important first: shorter endurance rides, then endurance days, recovery spins, short key sessions, a long ride of at most 2 hours, and finally a key session. Races stay. Hours per weekday are the existing weekly availability pattern.
- Long-ride day: the week's long ride goes on that day, the day after it is easy, and the key sessions stay apart and never follow the long ride.
- Move a session to another day of the same week: it swaps with that day's session when the week stays safe: no two hard days in a row, no intervals the day after a long ride, no hard session the day before an A or B race, race days and the days around a race fixed, and the day must have the time. Otherwise it goes to the nearest day that works, or it stays, with a note.
- Skip a day: it becomes a rest day and the rest of the week is planned as for a day without time (a key session moves to another safe day when there is one).

**Limits.** The ramp limits are the plan's own: about +3 fitness points a week in a build week (+4 toward a race), recovery when the load ratio passes 1.5, and in projected weeks the ramp guard above. The recovery rhythm is three build weeks, then a recovery week; the engine does not yet adapt it to age or training history.

**Validation.** `tests/test_coach_season.mjs`: this week equals the Coach tab, phases toward an A race, the recovery rhythm, a holiday mid-build, a week with fewer hours, moves and skips (valid, adjusted, refused), ramp and load-ratio limits on every projected week, planned load within ±10% of the target in every projected week, illness reported before the week without "well again", a CTL-40s athlete without races (build, build, build, recovery), no race (12 weeks), long-ride day, invalid inputs ignored.

## Compliance: planned vs done

**What it means.** For each of the last 10 days with a planned key session, how closely the ride matched the plan.

**Method.**
- The planned session is what the plan said that morning, rebuilt from only the data known then.
- Matching: a training ride of 20 minutes or more is scored against the planned session for its day. A key session from the day before or the day after can be used instead when the ride shows that work. Rest days, races, openers and FTP tests are not scored. Runs are scored against planned runs only (and rides against planned rides): a key run from the whole run's average graded pace against the average the session needs (warm-up and cool-down easy, work blocks at the target, jogs between) and its duration, an easy or long run from its duration and whether the average pace stayed slower than the fastest easy pace (heart rate against run threshold when there is no pace). A completed key run raises its run level like a completed key ride, a run without the work or a missed key run lowers it by half a level. A brick is scored per part: the ride against the long ride without the run minutes, the short run as an easy run. In Bike-and-run mode a run replaced by illness, low readiness or fewer hours becomes an easy run or a rest day, not a bike session, unless you have not run in the last 6 weeks.
- Key sessions: a work interval is a run at 88% of target power or more, with gaps of up to 60 s allowed, lasting at least 65% of the planned minutes. Score = 75% interval quality (97% of target = full, 80% = none, times the share of planned duration) + 25% time in the target range. **(all thresholds: chosen, may be tuned.)**
- Endurance, long and recovery sessions: duration plus an intensity cap (75% of FTP for endurance, 55% for recovery, plus 5%). Too hard when more than 20% of the ride is above the cap (30% for long rides).
- Status: completed, partly done, missed, or too hard.
- Reaction (key sessions only): after the last two rides of a session family were not completed, targets drop by 2%; a nailed session keeps its targets.

- Done and past days keep their plan: once a day has a training, the plan moves on to the next day, but the day still shows the session planned that morning (from the same rebuilt plans, no extra planning run). Each done training is compared with the session it was scored against: duration and training load, and for a key session with a power stream the intervals done, their average power against target and the time in the target range. Training on a planned rest day has no comparison but a short assessment (so does a run instead of the ride in Cycling mode): how hard it was, what it means for the legs, and what changed. The changes come from planning the day again without the training and comparing the two plans. On Sunday the look at the next week comes from Monday's own planning rules on today's data, not from the season projection, and it is worded as provisional: a night of poor recovery can still change it. The morning's weather forecast is not stored, so a session the forecast moved indoors or to another day can differ from what was shown.

**Data.** Power streams at 30-second averages (`watts30`), for rides from the last 15 days. The Worker has no heart-rate stream, so heart-rate rides are scored from duration and average HR.

**Limits.** Short pieces of intervals, a different bike or terrain, or a missing stream can change the score. Missed sessions are not used to change the planned targets.

**Validation.** `tests/test_coach_compliance.mjs` (nailed, faded, cut short, too hard, moved, missed, heart-rate, reaction), `tests/test_coach_planned_done.mjs` (planned session on done and past days, comparison), `tests/test_watts30.py` and `cloud/tests/watts30.test.mjs` (shared vectors).

## Weather: indoor or outdoor

**What it means.** If you set a home location (Settings > Weather), the coach reads the forecast for the next 7 days and tells you when an outdoor endurance or long ride (an hour or more) is a bad idea, with an indoor version or a dry day instead. Without a location there is no weather at all.

**Source and privacy.** Open-Meteo (free, no account), asked by your server for hourly temperature, rain, rain probability, wind and gusts, plus sunrise and sunset. The location is rounded to 2 decimals (about 1 km) on the phone, before anything is stored or sent; the exact position never leaves it. Only the forecast is published in the coach data, never the coordinates. The forecast is cached for about 3 hours.

**Riding window.** The best stretch of whole hours between sunrise and sunset that is as long as the session (today only from the hour of the forecast on). The numbers on the day card are those of that window.

**An outdoor ride is unfit** when even the best window has: heavy rain (5 mm or more, or an average rain probability of 70% or more with at least 2 mm), ice risk, gusts of 50 km/h or more, or fewer hours of daylight than the ride needs. Ice risk means a minimum of 1 °C or lower with at least 0.3 mm of rain in the 8 hours before or during the ride. **(all limits: chosen, conservative, may be tuned.)**

**What the coach does.** First it looks for a dry day within 3 days to swap with (the long ride with an easy or endurance day), only if hard and easy days stay apart: the new day has no hard day next to it, no race is near, and it has the time. Otherwise it suggests the indoor version of the same session: steady Z2, 85 to 115% of the outdoor TSS, at most 3 hours (a 3-hour ride becomes about 2h15). Race days, openers and key sessions are never moved or flagged.

**Heat.** From 25 °C in the riding window the fuelling note is built from the forecast: warm (25 to 29 °C) about 250 ml more fluid per hour and 500 to 700 mg sodium per hour; hot (30 °C and above) about 500 ml more and 600 to 1000 mg. Without a forecast the generic hot-day line stays. **(chosen; general guidance, not medical advice.)**

**Limits.** Forecasts are wrong, and hourly rain is a model value for one point. The rules ignore wind direction, surface (gravel dries slower than tarmac), your gear and how much rain you tolerate. You decide.

**Validation.** `tests/test_coach_weather.mjs` (dry week, rainy Saturday with a dry Sunday, rainy weekend, ice, gusts, daylight, heat, race day, no location) and `cloud/tests/weather.test.mjs` (rounding, cache, failure, privacy), all on mocked forecasts.

## Race day

**What it means.** For each A or B race the coach builds one race-day guide: a countdown with the taper status and what the current week does, a pacing guide, a fuel plan, a checklist for the day before and the race morning, and the forecast for race day. It appears for the next A or B race within 21 days, and an insight points to it from 7 days out. It is a guide, not a prescription: how you feel on the day beats any number.

**Pacing.** The anchor is the expected intensity factor (IF) of the race, which falls with its length (see Races above). Overall band: IF minus 0.04 to plus 0.01. Flat and rolling: IF minus 0.05 to minus 0.01. Climbs: IF to IF plus 0.06, never above 1.00 (1.05 for a race of an hour or less). Last hour (last 10 minutes of a short race): IF minus 0.03 to plus 0.03. Watts are FTP times IF. Heart rate bands are percent of threshold HR by duration: up to 1 h 95 to 102, up to 2 h 90 to 97, up to 3 h 87 to 94, up to 5 h 83 to 90, longer 80 to 88; flat uses the lower half, climbs and the finish the upper half. Without an FTP (or for a run) only heart rate and effort are given. **(chosen.)**

**Fuel.** Carbohydrates per hour use the race table of the session fuelling logic (A race: top of the band, B race: middle), as one 500 ml bottle (30 g) plus 25 g gels; for races of 3 h and longer the first hour is the bottle alone. Fluid 500 to 750 ml per hour and sodium 300 to 600 mg per hour; with a forecast within 7 days, 25 to 29 degrees C gives 750 to 1000 ml and 500 to 700 mg, 30 degrees and above 750 to 1250 ml and 600 to 1000 mg. Carbohydrate loading: 6 to 8 g per kg body weight, low in fibre, the day before a race of 1.5 h or more, and two days before as well from 3 h. Breakfast 2 to 3 h before with 1 to 2 g per kg. **(chosen.)**

**Checklist and warm-up.** Bike, kit, fuel and sleep the day before; breakfast timing and a warm-up built like the pre-race opener (easy riding, 2 to 4 short builds to race effort, 2 sprints in short races) on the race morning.

**Limits.** Generic amounts, no brands, no body-weight maths without your weight; practise the plan in training. The forecast only exists 7 days ahead.

**Validation.** `tests/test_coach_raceday.mjs` (A race in 10 days, B race tomorrow, no race, heart-rate-only athlete, hot forecast, 5 h gravel race against a 1 h crit).

## Now message

**What it means.** One short line on top of the Coach tab that fits the time of day: today's plan in the morning, when to eat before the session, whether there is still time for it, how to recover after it, and when to wind down and sleep.

**Method.** The model carries the facts of the day (`nowCtx`): the session and its length, the usual start time, when today's training ended, whether to hold back, the usual bedtime and wake time, and tomorrow's session. The app and the web page ask the engine for the line with their own clock; the first match wins:
- Night (past bedtime, or after midnight before the morning starts one hour before the usual wake time, 04:00–07:00 at the latest): time to sleep, "bedtime is overdue" when the bedtime is known, with the next session.
- Evening (the hour before bedtime): wind down, with the bedtime and tomorrow's session.
- Sick: rest, no training (a cold above the neck: an easy spin at most). Race day. Session done: refuel in the first hour after it, then an easy evening. Rest day.
- Session still to do: today's plan until 3 h before the usual start, then a proper meal 2–3 h before (only a light snack for an easy session under 75 min), kit ready in the last hour, then "still time" until the latest start (the session ends 2 h before bedtime), after that "let it go". With low readiness, feeling off, a cold or easing back in after illness there is no "still time" push.
- Usual start: median start of your training on the same weekday (at least 3 in 8 weeks), else of all training (at least 5), to 15 min. Bedtime: usual wake time minus your sleep need minus 15 min to fall asleep (at least 4 of the last 14 nights with a wake time), else the median time you fell asleep; kept between 20:30 and 00:30. Without sleep times 22:30 is used for the timing and no bedtime is named.
- Each line says until when it holds, so the clients refresh it then and when they come back to the foreground.

**Limits.** The start time is a habit, not a calendar entry; 2–3 h for a meal and 2 h between the end of a session and bedtime are common rules of thumb **(chosen, may be tuned)**. The line gives no medical advice.

**Validation.** `tests/test_coach_now.mjs` (every branch at fixed times, the refresh boundary, the day after the model day, held back, race day, German, durations, and `nowCtx` from synthetic sleep and training times, sickness, a finished session).

## Duplicate detection

**What it means.** The same ride recorded by two devices (for example a bike computer and a watch) would count twice. The app pairs these and counts one.

**Method.** Two activities are the same session when all hold:
- their time windows overlap by at least 50% of the shorter one and at least 2 minutes;
- they are the same sport family; a generic workout matches others only with at least 80% overlap;
- they were recorded by different devices, unless one is a re-upload (start within 2 min and duration within 5%) or a file import.

Within a group the kept record is, in order: a real power meter, then heart rate, then the most complete (moving time at least 90% of the longest), then device priority, then the Strava record over a file import when they are otherwise equal, then the longer one. Power and HR only count from a record with at least 75% of the longest moving time. **(thresholds: chosen, may be tuned.)**

Nothing is deleted. The hidden copies are listed in a table, and every reader skips them. A manual rule can keep an activity out of pairing, or forbid one pair.

**Limits.** Two devices recording genuinely different parts of a day can look alike. The rules can then pair them wrongly, which is why manual overrides exist.

**Validation.** `tests/test_fit_import.py` (re-running dedupe gives the same pairs) and `cloud/tests/strava_webhook.test.mjs`.

## Exclusions

**What it means.** Rides that are not yours (for example a virtual ride by someone else on your account) are kept out of every statistic.

**Method.** The default rule hides virtual rides with an average power below 160 W and a best 20-minute power below 200 W, so an indoor interval session with strong efforts stays in. Rules are configurable by sport, power range, device, name, or date range. Exclusions are applied before duplicate detection, so a watch recording next to an excluded ride still counts. Nothing is deleted. A manual include or exclude always wins over a rule. **(160 W and 200 W: a decision by the owner, may be tuned.)**

**Limits.** An easy, low-power virtual ride by you is hidden too. Use a manual include to keep it.

**Validation.** `cloud/tests/strava_webhook.test.mjs` (a virtual ride below 160 W is hidden; a same-session pair is linked).

## Sleep detail

**What it means.** The night's sleep from Apple Health: how long, in which stages, and how it was broken up.

**Method.**
- Sleep samples count as asleep if they are core, deep, REM or unspecified asleep. In-bed time and awake time are kept separately.
- Each night is filed under the wake-up date. Samples of 24 hours or more are ignored.
- Stored per night: stage minutes (core, deep, REM, unspecified, awake, in bed), awakenings, onset and wake clock times, breathing rate, blood oxygen, wrist temperature, overnight HRV and lowest overnight HR.
- Ranges are checked on upload (for example, a stage value must be 0 to 1440 minutes); an out-of-range value is treated as missing and never overwrites a stored one.

**Limits.** Stage splits come from the watch's estimate, not from a sleep study. Deep and REM shares are estimates, and they vary between devices and firmware.

**Validation.** `cloud/tests/health_ingest.test.mjs` (field ranges and storage rules).
