# Pacivo (repo: braunholz/health) — start here

Knowledge base for anyone working on this repo, human or agent. Read this file first; open the deep docs only for the section you need (grep the heading, read that range). Keep this file short: it is an index plus the rules that bite.

## What it is
Training coach for endurance athletes (cycling first). Data from Strava (API + webhook), Apple Health (iOS app upload), FIT/GPX/TCX imports. One shared coach engine produces the plan and every number; the iOS app and the web dashboard only render it.

## Map
| Area | Where | Notes |
|---|---|---|
| Coach engine (shared JS) | `coach_engine.js` | Runs in the Worker build, on the web (inlined) and in the iOS app (JavaScriptCore). Sections start with `// ── <name>` — grep those instead of reading the file. `model(c, today)` is the public view model. |
| Engine copy for the Worker | `cloud/assets/coach_engine.js.txt` | Generated: `python3 cloud/scripts/sync_assets.py .` |
| Backend (Cloudflare Worker) | `cloud/src/` (`index.js` routes, `athlete_do.js` Durable Object per athlete, `model/` export + load model, `strava*.js`, `polar.js` (B40), `weather.js`, `private_dashboard.js`) | Prod: `health-coach-api` (workers.dev + `braunholz.com/health/cb*`), staging: `health-coach-api-staging`. Architecture: `cloud/README.md` §Architecture. |
| Coach chat (B75) | `cloud/src/coach_chat.js` (+ routes in `index.js`, `athlete_do.js`), tests `cloud/tests/coach_chat.test.mjs` | Contract and limits: `cloud/README.md` §Coach chat. Engine runs in the Worker via generated `cloud/assets/coach_engine.mjs`. |
| Accounts on iOS (B36, B105) | `HealthDashboard/HealthDashboard/AccountSession.swift` (Keychain session, `APIAccess` base + auth for every athlete call, `AuthClient`, passkeys), `SignInView.swift` (`RootView` launch gate, sign-in flow), `AccountView.swift` (Settings › Account, delete account); backend `cloud/src/auth/` | Client flow: `cloud/README.md` §Accounts and sign-in; Debug vs Release data access: `docs/DEVELOPMENT.md` §8. Release has no key (`scripts/check_ios_release_keys.py` in CI); legacy data address only under `#if DEBUG`. |
| Data export (B50) | `cloud/src/data_export.js`, `cloud/tests/data_export.test.mjs`, iOS `DataExportView.swift` | Contract: `cloud/README.md` §Data export; what is stored: `docs/PRIVACY.md`. Anything new that stores user data goes into the export and PRIVACY. |
| App Store review kit (B107) | `docs/APP_REVIEW.md` (review notes, privacy label, age rating, store texts, checklist), review sign-in in `cloud/src/auth/index.js` (`REVIEW_EMAIL` + `REVIEW_CODE`, athlete `review`), seed `scripts/seed_review_athlete.py`, tests at the end of `cloud/tests/auth.test.mjs` | Re-seed before every submission. `cloud/README.md` §Accounts. |
| Marketing site (B55) | `site/` (source: `index.html`, `site/de/index.html`, `privacy.html`, `imprint.html`, `terms.html`, `site.css`, `img/`) → `cloud/assets/site_bundle.txt` (synced), served by `cloud/src/site.js`; beta sign-up in `DirectoryDO` | Only on braunholz.com exact paths; legal texts are drafts with `[[placeholders]]`. `cloud/README.md` §Website. |
| Power tab (B77) | `cloud/src/model/power_mmp.js` ↔ `power_mmp.py` (table `power_mmp`, app file power.json), engine `// ── Power profile (B77)` (`CoachEngine.power`), web `renderPower` in `dashboard.html`, tests `tests/test_coach_power.mjs`, `cloud/tests/power_mmp.test.mjs`, `tests/test_power_mmp.py` | Method: `docs/METHODOLOGY.md` §Power profile. |
| Sport mode (B85) | engine `// ── Running and sport mode (B85, B17)` (`CoachEngine.run`), coach.json `runBest` from `cloud/src/model/run_best.js` ↔ `export_static.py` `run_best`, tests `tests/test_coach_running.mjs`, `cloud/tests/run_best.test.mjs`; run session formats (B91) in `// ── Run session formats (B91)`, tests `tests/test_coach_run_variety.mjs` | Setting `sport` cycling / running / both, `runpace`. Method: `docs/METHODOLOGY.md` §Running, §Both sports. |
| Morning brief (B14 v2) | engine `// ── Morning brief (B14 v2)` (`model.brief`), tests `tests/test_coach_brief.mjs`; iOS `BriefTrigger.swift` (HealthKit wake), `BriefScheduler.swift` (window, fallback, settings) | Trigger, window, iOS limits, entitlement: `docs/DEVELOPMENT.md` §20. |
| Strength model (B93) | engine `// ── Strength profile and session model (B93)` (`_spClean`, `_spSession`, `_spRow`, `CoachEngine.strength`; placement in `_coachPlan` after the B18 block), feedback type `strength` (Worker `cleanStrength` in `cloud/src/model/load_model.js`, `athlete_do.js`; `load_model.clean_strength`, `health_inbox.py`; `feedback.php`), web `webStrengthHtml`, iOS `StrengthSettings.swift`, tests `tests/test_coach_strength_profile.mjs`, `cloud/tests/plan_feedback.test.mjs` | No profile = B18 templates unchanged. Method: `docs/METHODOLOGY.md` §Strength, core and mobility. |
| Exercise detail (B99) | engine `// ── Exercise detail (B99)` (`_exdLib` literal: steps, mistakes, keyframes; `_exdPose` IK, `_exdFigure`; `CoachEngine.exercise` / `exerciseJSON`, on demand, not in the model), web `openExerciseDetail` in `dashboard.html`, iOS `ExerciseDetail.swift` (opened from `ExtraSessionView`), tests `tests/test_coach_exercises.mjs` | Pose format and views: comment at the top of the engine section. |
| Session detail | `CoachEngine.workout.profile` (engine, `// ── Workout export`), web `openSessionDetail` / `sessionProfileSvg` in `dashboard.html`, iOS `SessionDetail.swift` (`SessionDetailSheet`, `SessionProfileView`) | Profile blocks = the exporter's steps; tests in `tests/test_workout_export.mjs`. |
| Web dashboard | `dashboard.html` (source) → `cloud/assets/dashboard.html` (synced) | One self-contained file; no external CSS/JS links except Plotly CDN. |
| iOS app | `HealthDashboard/HealthDashboard/*.swift`, widget in `HealthDashboardWidget/` | Coach tab: `CoachHero.swift`, `CoachToday.swift`, `CoachMore.swift`, `CoachSheets.swift`; Plan tab `PlanView.swift` (season card + timeline, month cards), `PlanWeekSheet.swift`; shared card pieces (eyebrow, list card, session badge and pills, load bar, phase colours, status tiles) in `DesignKit.swift`; models `CoachModels.swift` (all new fields optional). New files must be registered in `project.pbxproj`. Tabs in `ContentView.swift` (Coach, Fitness, Health, Plan, own More list: Activities, Map, Gear), all three main tabs in one page structure (DECISIONS 2026-12-14; status tiles `HeroTile` / `TileGrid`, `PageEyebrow`, `MoreDisclosure` in `DesignKit.swift`); Fitness tab `FitnessView.swift` (hero in `FitnessHero.swift`: form and fitness card, FTP / VO2max / run tiles, sheets from `model.fitnessTrend`; vs last year tiles and sheet in `YearCompare.swift`; load, time in zones from `model.zoneTime`, trends; pushes `PowerView.swift`); Health tab `HealthView.swift` (readiness hero, signal tiles `HealthTiles`, `HealthMetricSheet`). Coach chat (B75): `CoachChatView.swift` (composer bar, sheet, on-device dictation, quick feel prompt, settings section), `CoachChatClient.swift` (`app/coach_chat*` calls). |
| Watch app (B113) | `HealthDashboard/HealthDashboardWatch/` (app: today, steps, week, feedback), `HealthDashboard/HealthDashboardWatchWidget/` (complication); phone side in `HealthDashboard/HealthDashboard/`: `WatchSnapshot.swift` (shared model), `WatchSnapshotBuilder.swift`, `WatchBridge.swift` (WatchConnectivity), `AppleWorkout.swift` (WorkoutKit) | Only draws the phone's snapshot: no engine, network, sign-in or credentials on the watch (`scripts/check_ios_release_keys.py`). Targets, App IDs, limits: `docs/DEVELOPMENT.md` §21. |
| Legacy Mac/Python path | `export_static.py`, `load_model.py`, `health_inbox.py`, `health_receiver/*.php` | Kept in parity with the Worker (`scripts/ci_smoke.sh`). |
| Design tokens | `design/tokens.json` → `Tokens.swift`, `design/tokens.css` | `python3 scripts/gen_tokens.py [--check]`, `python3 scripts/check_contrast.py`. Direction: "Golden Hour v2" (see DECISIONS). |
| Methodology text | `docs/METHODOLOGY.md` → web "How it works" + `HowItWorks.swift` | `python3 scripts/sync_methodology.py [--check]`. |
| Dev process, envs, secrets, iOS configs, engine versioning | `docs/DEVELOPMENT.md` (numbered sections) | |
| Product decisions | `docs/DECISIONS.md` | One line per decision, newest first. |
| Knowledge-base check | `scripts/check_kb.py` | Run by `ci_smoke.sh`: fails if a path named here or in DECISIONS no longer exists. |

## Commands (run what you touched; the full set once before handing back)
```
TZ=Europe/Berlin node tests/test_coach_<area>.mjs          # engine suites; --update only for intended golden changes
cd cloud && node --no-warnings --test tests/*.test.mjs      # Worker
python3 tests/test_ftp_estimate.py; python3 tests/test_watts30.py; python3 tests/test_exclusions.py; python3 tests/test_read_guard.py
bash scripts/ci_smoke.sh                                    # Python export + Worker parity, tokens, contrast, methodology
python3 cloud/scripts/sync_assets.py . && git status        # must be clean after commit
python3 -c "import yaml,glob;[yaml.safe_load(open(f)) for f in glob.glob('.github/workflows/*.yml')]"
```
iOS cannot be built outside macOS: CI (`ci.yml`, iOS Debug + Release, only when `HealthDashboard/` changes) is the first compile.

## Rules that bite (learned the hard way)
1. **ENGINE_VERSION**: bump on every engine output change; API_COMPAT only on breaking changes (new fields are additive/optional). Parallel branches collide on the number — the later one renumbers and re-runs `--update`.
2. **CI step names containing `": "` must be quoted**, or `ci.yml` is invalid and no checks run at all.
3. After editing `coach_engine.js` or `dashboard.html`: run `sync_assets.py`; after `docs/METHODOLOGY.md`: `sync_methodology.py`; after `design/tokens.json`: `gen_tokens.py`.
4. **Parity**: anything the Worker exports must also come from `export_static.py`, or be listed in `cloud/scripts/parity.py` (`WORKER_ONLY`, `WORKER_ONLY_ANY`) with a reason.
5. **`.gitignore` ignores `tokens.json` everywhere** (old Strava tokens); `design/tokens.json` is re-included explicitly. Check `git check-ignore -v` when a new file "doesn't get committed".
6. **project.pbxproj**: new Swift files need PBXBuildFile + PBXFileReference + group + Sources entries with unique 24-hex IDs; verify every ID is defined once.
7. **Feedback types** live in four places: engine, Worker ingest (`athlete_do.js`), Python (`load_model.py`/`health_inbox.py`), PHP (`feedback.php`). Add to all or none.
8. Never in the repo, PRs, logs or chat: secrets (`.env`, `cloud/.secrets/`, tokens), real health data, real GPS tracks. Tests use synthetic data only (`scripts/synth_data.py`, fixtures).
9. Durations are written "40 min" / "1 h 05" (no `′`). Copy rules: `docs/METHODOLOGY.md` is factual; UI copy is short, plain, sentence case, no medical claims.
10. Push pace: few PRs at a time, no bursts (the GitHub account was flagged once after ~30 automated commits/day).
11. **Merging**: PRs whose body contains `<!-- automerge -->` are merged by `merge-bot.yml` when CI is green for their head commit; only the orchestrating session adds the marker (sub-agents never merge). A merge deploys staging and then production automatically (no approval step on GitHub Free). The gate is the staging smoke test (`scripts/smoke_deploy.sh`: healthz, `/version` engine + commit, auth guards; DEVELOPMENT §6): production deploys only when it is green, and a failing production smoke test rolls production back by itself. So CI and the smoke script must stay meaningful; a new public route or guard that production relies on belongs in the script.

## Working with agents (token budget)
- Brief with exact files/sections; agents read this file instead of exploring.
- A hook (`.claude/hooks/read_guard.py`, registered in `.claude/settings.json`) blocks whole-file reads over 350 lines (`PACIVO_MAX_READ_LINES`): grep the section, then Read with offset/limit; questions across many files go to an Explore agent on Haiku. Idea from spotify/portal-ai-plugins `shunt`, without its AiKA backend.
- One agent per file area at a time (`coach_engine.js` conflicts are the main cost).
- Haiku for mechanical sweeps, Sonnet by default, Opus for design decisions and tricky engine logic.
- Reports ≤ 15 lines. Screenshots ≤ 4, after the final change.

## Keeping this current
Whoever merges a PR that changes a rule, a command, a file location or a product decision updates this file or `docs/DECISIONS.md` in the same PR. Deep details go to `docs/DEVELOPMENT.md`, `docs/METHODOLOGY.md` or `cloud/README.md` — not here.
