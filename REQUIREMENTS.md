# Health Agent — Requirements & Conventions

A capture of every decision, requirement, and convention established for this
project. Refactor against this list — if a future change violates one of these
rules, that is the moment to either update the rule or push back on the change.

Last updated: 2026-05-07.

## 1. Goals & scope

- **Audience**: one user (Christopher), one private deployment.
- **Purpose**: long-running personal training/health dashboard covering Strava
  activities, Apple Health metrics, gear, training load, and a global activity
  map.
- **Coverage**: all activity data from 2008 onwards. Pre-Strava era is filled
  from rubiTrack and Garmin exports.
- Architecture is deliberately small; do not introduce SPA frameworks, build
  tooling, or microservices. Extra surface area is over-engineering for one
  user.

## 2. Data sources

| Source | Format | Importer | Coverage |
|---|---|---|---|
| Strava API | JSON | `sync_server.py` (live), `strava_server.py` (local server) | 2013-08 → present |
| iOS Shortcut | JSON POST → `/api/health_import` | `strava_server.py` | daily HRV/RHR/sleep/steps |
| Health Auto Export | JSON file (iCloud `24_gesundheit/health_exports`) | `import_health_json.py` | rolling 30-day windows |
| Apple Health export | XML (`export.xml`) | `import_health.py` | full archive (fallback) |
| rubiTrack | Apple binary plist (NSKeyedArchiver) | `import_rubitrack.py` | 2008-01 → 2012-11 |
| Garmin 310XT | TCX/GPX | `import_tcx.py` | gap fills (e.g., Jan–Apr 2013) |

**Source files** sit in iCloud at:
- `~/Library/Mobile Documents/com~apple~CloudDocs/24_gesundheit/health_exports/HealthExport_*.json`
- `~/Library/Mobile Documents/com~apple~CloudDocs/10_Sport/sports.rubitrack`
- `~/Library/Mobile Documents/com~apple~CloudDocs/10_Sport/Garmin 310XT History/*.TCX`

**Imports must:**
- Be idempotent — re-running an import yields the same DB state.
- Delete successfully consumed Health Auto Export JSON files from iCloud after
  import (single-use exports rotate by timestamp).
- Back up `strava.db` before any first-time bulk insert (`strava.db.before-<tag>`).

## 3. Data model & storage

- **Primary DB**: `strava.db` (SQLite). `health.db` exists but is empty —
  preserved for legacy compatibility, not used.
- **Tables**: `activities`, `activity_streams`, `activity_metrics`,
  `power_efforts`, `gear`, `health_metrics`, `config`. Schema lives in
  `strava_server.py:db_init()`.
- **`activities.id` partitioning**:
  - **Positive int** → Strava activity (the Strava ID itself).
  - **Negative int** → imported (rubiTrack, Garmin TCX, or future sources).
  - Negative IDs are derived deterministically:
    `id = -int.from_bytes(md5(unique_key)[:7], 'big')` (56-bit, won't collide
    with Strava's positive 64-bit IDs and is stable across re-runs).
- **`activities.raw_json`** carries source-specific metadata. Required key for
  imported rows: `{"source": "rubitrack" | "garmin_tcx" | "strava", ...}`.
  Strava's raw_json is the full API response (includes `map.summary_polyline`).
- **Polylines** live at `raw_json.map.summary_polyline` (Google polyline,
  precision 5). Imports must encode their tracks into this format so the map
  treats them uniformly.
- **Caches** sit under `data/`:
  - `data/countries.geojson` — Natural Earth 110m (checked in).
  - `data/track_countries.json` — `{track_id: {c, n}}` PIP results, written
    on demand. Local and git-ignored; a missing file is fine (it is rebuilt).

## 4. Architecture

- **`strava_server.py`** — local Flask server on port 8765. Handles OAuth,
  Strava sync, power-stream fetching, PMC computation, and writes from the
  iOS Shortcut. Used during local development.
- **`sync_server.py`** — small Flask server on port 7384. Exposes an SSE
  `/sync` endpoint that the public static dashboard's "Resync" button calls.
  It refreshes the Strava token, fetches new activities, and runs
  `export_static.py`.
- **`export_static.py`** — bakes the entire DB into a single self-contained
  HTML and uploads it via FTPS to `braunholz.com/health/`. Also handles the
  bake-time country PIP, PMC pre-computation per range, and polyline export.
- **`config.py`** — tiny `.env` loader. No external dotenv dep.

Servers are started manually (`python3 strava_server.py`, `python3 sync_server.py`).
There is no daemon manager.

## 5. Frontend (`dashboard.html`)

Single-file HTML. Vanilla JS, no build step, no framework. Plotly 2.35.2 and
Leaflet 1.9.4 are the only runtime libraries (both via CDN with SRI).

### Tabs

| Tab | Page id | Default zoom |
|---|---|---|
| Activities | `dashboard` | All |
| Health | `training-page` | 1Y |
| Map | `map-page` | All |
| Gear | `gear-page` | Active |

### Zoom button conventions

- All time-window zoom buttons share the `.pmc-range-btn` CSS class.
- De-activation queries are scoped to the page (e.g., `#dashboard .pmc-range-btn`)
  so multiple range groups don't fight.
- **Activities**: 1W · 1M · 3M · 6M · 1Y · All — applies to all KPIs and
  charts. Year dropdown and rolling range are mutually exclusive (picking one
  resets the other to its "all" state).
- **Health**: 1W · 1M · 3M · 6M · 1Y · All — applies to PMC, TSS, HRV, RHR,
  readiness, and sleep charts. Correlations and 30-day rolling baselines stay
  computed from full history (statistical sanity).
- **Map**: 1M · 3M · 6M · 1Y · 5Y · All. (1W skipped — zoom levels finer than
  a month aren't useful on a global map.)

### Charts that intentionally span all years (not zoomed)

- Year-over-year monthly distance (`#chart-yoy`) — hidden entirely when a
  rolling window is active.
- Yearly breakdown (`#yearly-breakdown`) — only shown when granularity = yearly
  AND no rolling window.
- Power curve (`#chart-power-curve`) — labelled "by year" so context is obvious.
- Correlations (`#chart-correlations`) — subtitle says "Pearson r over full
  history".

### Daily granularity

The "This month" granularity always shows the current calendar month in daily
buckets, regardless of any rolling-window selection. This is a special view,
not a 30-day window.

### Map specifics

- OpenStreetMap raster tiles. Canvas renderer (`preferCanvas: true`).
- Polylines coloured by sport via `sportColor()`.
- **Country pills**: aggregated km per country at country centroid. Visible
  only at zoom ≤ 5 (`COUNTRY_LABEL_MAX_ZOOM`); above that, polylines speak
  for themselves.
- **Virtual sports excluded** from both polyline rendering and country
  aggregation: `VirtualRide`, `VirtualRun`, `VirtualRow`. Reason: Zwift's
  Watopia world is anchored near (-21.7°, 166.2°) and was getting classified
  as New Caledonia.
- **Track simplification**: TCX importer caps at 600 points per track via
  uniform decimation. Strava `summary_polyline` is already heavily simplified.

### Activity table

- **Strava links**: when `id > 0`, the activity name becomes a link to
  `https://www.strava.com/activities/{id}` (new tab, dotted underline).
  Imported (negative) IDs stay plain text — there is no Strava page for them.

### Map info popups

- **Use `L.popup`, not `L.tooltip`.** Tooltips with `sticky:true,
  interactive:true` still close when the cursor leaves the source polyline,
  which kills clicking the Strava link. Popups stay open until explicitly
  dismissed.
- Hover delay of **350 ms** before a popup opens (so panning the map doesn't
  flash popups).
- Popup options: `closeButton: true`, `autoClose: true` (hovering another
  polyline replaces it), `closeOnClick: false` (map clicks don't close it
  while the user is reaching for the link).
- Popup contents: name, date, sport, distance, duration, and an "Open on
  Strava ↗" link when `id > 0`.

## 6. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Python 3.13 | Native datetime/zoneinfo |
| Server | Flask 3.1+ | Two small servers (strava + sync) |
| HTTP client | httpx 0.27+ | |
| DB | SQLite (single file) | |
| FTP | stdlib `ftplib.FTP_TLS` | |
| Charts | Plotly 2.35.2 (CDN, SRI) | Stay on 2.x; 3.0 has breaking changes |
| Maps | Leaflet 1.9.4 (CDN, SRI) | OSM tiles |
| Frontend | vanilla JS, single HTML | Do not introduce React/Vue/Svelte/etc. |

`requirements.txt` is intentionally minimal: `flask`, `httpx`. Anything
imported from elsewhere must move into `requirements.txt`. Do not pull in
`pandas`, `numpy`, `streamlit`, `statsmodels`, `shapely` — current functionality
runs without them.

### Code conventions

- Always `datetime.now(timezone.utc)` — never `datetime.utcnow()` (deprecated
  in 3.13, hard error in 3.15+).
- Module-level helper `_utcnow()` is fine but consistency matters within each
  file.
- Type hints encouraged but not required.
- No new comments unless the *why* is non-obvious. Don't narrate the *what* —
  identifiers do that.

## 7. Credentials & secrets

- Loaded via `config.env(KEY, required=True)` from `.env`.
- `.env` is gitignored (`!.env.example` is not).
- **Never commit credentials.** If they leak in a commit, force-push to
  rewrite history before the secret is rotated. (FTP password and Strava
  client_secret have both been through this — Strava was rotated as a result.)
- All clients/services in scope:
  - `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`
  - `FTP_HOST`, `FTP_USER`, `FTP_PASS`, `FTP_REMOTE_DIR`

## 8. Deployment

- **Site**: `https://braunholz.com/health/`
- **Upload**: FTPS to `wp12390803.server-he.de` → `www/health/index.html`.
- One file. No backend on the server. Bundle size ≈ 5.6 MB
  (gzip-compressible to ~1.7 MB if the host serves gzip).
- The `Resync` button in the deployed dashboard hits the user's local
  `sync_server.py` (`http://127.0.0.1:7384/sync`) via SSE, which fetches new
  Strava activities and re-runs `export_static.py`. Requires the local server
  to be running.

## 9. Operational defaults

- **DB backups** before destructive imports: `cp strava.db strava.db.before-<tag>`.
- **Idempotency**: re-running any importer must converge on the same DB state.
- **Cache invalidation**: country PIP results are cached by track id. New
  tracks are geocoded; existing entries are reused. Cache is safe to delete —
  the next bake will regenerate it.
- **Force-push policy**: only with explicit user confirmation, and only against
  unpushed-or-recently-pushed commits where the only collaborator is the user.

## 10. Sport-type mapping

| Source label | Strava `sport_type` |
|---|---|
| `Biking` (rubiTrack/TCX) | `Ride` |
| `Cycling` (TCX) | `Ride` |
| `Mountain Biking` (rubiTrack) | `MountainBikeRide` |
| `Running` | `Run` |
| `Swimming` | `Swim` |
| `Hiking` | `Hike` |
| `Walking` | `Walk` |
| `Inline Skating` | `InlineSkate` |
| `Skiing` | `AlpineSki` |
| `Cross-Country Skiing` | `NordicSki` |
| `Rowing` | `Rowing` |
| `Yoga` | `Yoga` |
| `Gymnastics`, `Badminton`, anything else | `Workout` |

## 11. Health-data quirks

- **HRV unit auto-detection** in `/api/health_import`: nanoseconds, microseconds,
  seconds, and milliseconds are all accepted. iOS HealthKit sometimes sends
  raw nanoseconds via the Shortcut variable.
- **Sleep stage parsing** (Health Auto Export JSON): match the numeric `value`
  field, **not** the `label`. The export tool mislabels Core (4) and Deep (5)
  as `"unknown"`. Asleep values to count: `{1, 3, 4, 5, 6}` (Asleep deprecated,
  AsleepUnspecified, AsleepCore, AsleepDeep, AsleepREM).
- **Local-day assignment**: convert UTC timestamps to local time via the export's
  `timeZoneName` before truncating to a date. Sleep is assigned to the wake-up
  day (the day the sleep session ends).

## 12. Performance targets

| Metric | Target | Today |
|---|---|---|
| Bundle size | < 8 MB | 5.6 MB |
| Bundle size (gzipped) | < 2 MB | ~1.7 MB |
| Map first paint | < 2 s on broadband | ✓ |
| Country PIP at bake time | < 60 s for full archive | ~5–10 s for ~3k tracks |
| Activity table render | < 200 ms for 50 rows | ✓ |

If polylines push bundle size past 8 MB, split tracks out into a separate
`tracks.json` fetched lazily when the Map tab is opened.

## 13. Future improvements (not yet implemented)

- Decode rubiTrack `compressedTrackData` to extract pre-2013 GPS tracks.
- May–Jul 2013 gap in activity history — no source files exist; would require
  manual entry.
- Apache ECharts as a Plotly alternative (smaller, crisper) — only if Plotly
  becomes a real bottleneck.
- PWA wrapper for the static dashboard (manifest + service worker, ~30 lines).
- Cloudflare Pages / Vercel deploy as a replacement for FTP.
- Move static deployment to a real host with auto-gzip and cache-control
  headers; add a service worker for offline use.
