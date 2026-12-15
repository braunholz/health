// SQLite schema of one athlete's Durable Object. Table and column names are the same as
// the Mac's strava.db, so the exporter's SQL ports 1:1 and the migration is a plain copy.
// Multi-user: every athlete has their own Durable Object (= their own SQLite database),
// so rows need no athlete_id column.

// Schema versioning (details and rules: docs/DEVELOPMENT.md, "Durable Object schema migrations").
//   Versions 1-3 are the BASELINE: DDL below is idempotent (CREATE ... IF NOT EXISTS) and UPGRADES holds the
//   old destructive fix-ups. Every later change is an entry in MIGRATIONS (version 4, 5, ...), applied once,
//   in order, by migrate.js when an athlete's Durable Object wakes, and recorded in table schema_migrations.
//   Never edit or reorder an entry that has shipped. Fresh and upgraded databases must end up identical
//   (cloud/tests/migrations.test.mjs checks that).
export const BASELINE_VERSION = 3;

export const DDL = [
  `CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY, name TEXT, sport_type TEXT, start_date TEXT, start_date_local TEXT,
      distance REAL, moving_time INTEGER, elapsed_time INTEGER, total_elevation_gain REAL,
      average_speed REAL, max_speed REAL, average_heartrate REAL, max_heartrate REAL,
      average_watts REAL, max_watts REAL, weighted_avg_watts REAL, average_cadence REAL,
      calories REAL, kudos_count INTEGER, suffer_score REAL, achievement_count INTEGER,
      pr_count INTEGER, trainer INTEGER, commute INTEGER, description TEXT, raw_json TEXT,
      synced_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_act_start ON activities(start_date)`,
  `CREATE INDEX IF NOT EXISTS idx_act_local ON activities(start_date_local)`,
  `CREATE TABLE IF NOT EXISTS power_efforts (
      activity_id INTEGER, duration INTEGER, watts REAL, PRIMARY KEY (activity_id, duration))`,
  `CREATE TABLE IF NOT EXISTS activity_streams (
      activity_id INTEGER PRIMARY KEY, watts_json TEXT, fetched_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS activity_metrics (
      activity_id INTEGER PRIMARY KEY, np_watts REAL, computed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS gear (
      id TEXT PRIMARY KEY, name TEXT, brand_name TEXT, model_name TEXT, gear_type TEXT,
      frame_type INTEGER, retired INTEGER DEFAULT 0, primary_gear INTEGER DEFAULT 0,
      strava_distance REAL, raw_json TEXT, synced_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS health_metrics (
      date TEXT PRIMARY KEY, hrv_ms REAL, resting_hr REAL, sleep_hours REAL, steps INTEGER,
      source TEXT, imported_at TEXT, vo2max REAL, weight_kg REAL)`,
  `CREATE TABLE IF NOT EXISTS coach_feedback (
      id TEXT PRIMARY KEY, created TEXT, type TEXT, date TEXT, json TEXT, imported_at TEXT)`,
  // dedupe.py
  `CREATE TABLE IF NOT EXISTS activity_duplicates (
      activity_id INTEGER PRIMARY KEY, duplicate_of INTEGER, reason TEXT, detected_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS activity_duplicates_ignore (
      activity_id INTEGER NOT NULL, other_id INTEGER, note TEXT, created_at TEXT)`,
  // exclusions.py: rides that aren't the athlete's (rules in config 'exclude_rules' + manual overrides)
  `CREATE TABLE IF NOT EXISTS activity_excluded (
      activity_id INTEGER PRIMARY KEY, reason TEXT, rule TEXT, excluded_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS activity_exclusion_overrides (
      activity_id INTEGER PRIMARY KEY, action TEXT NOT NULL CHECK (action IN ('exclude', 'include')),
      note TEXT, created_at TEXT)`,
  // merge_activities.py: parts of one ride, shown as one activity (load = sum of the parts)
  `CREATE TABLE IF NOT EXISTS activity_merges (
      part_id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL, offset_seconds INTEGER NOT NULL DEFAULT 0,
      note TEXT, created_at TEXT)`,
  // fit_import.py / upload endpoint: original files (chunked; R2 once enabled)
  `CREATE TABLE IF NOT EXISTS files (
      sha1 TEXT PRIMARY KEY, name TEXT, size INTEGER, chunks INTEGER, content_type TEXT, uploaded_at TEXT,
      storage TEXT, status TEXT, result TEXT)`,
  `CREATE TABLE IF NOT EXISTS file_chunks (sha1 TEXT, idx INTEGER, data BLOB, PRIMARY KEY (sha1, idx))`,
  // bulk import (FIT now; GPX/TCX/CSV-aware ZIPs = B44): one job per upload, one queue row per file / archive entry
  `CREATE TABLE IF NOT EXISTS import_jobs (
      id TEXT PRIMARY KEY, created_at TEXT, updated_at TEXT, status TEXT, total INTEGER, done INTEGER,
      result TEXT)`,
  `CREATE TABLE IF NOT EXISTS import_queue (
      job_id TEXT, seq INTEGER, kind TEXT, file_key TEXT, path TEXT, entry TEXT, status TEXT, result TEXT,
      PRIMARY KEY (job_id, seq))`,
  // fit_import.py
  `CREATE TABLE IF NOT EXISTS fit_imports (
      file_sha1 TEXT, session_index INTEGER, file_name TEXT, fit_id INTEGER, activity_id INTEGER,
      action TEXT, imported_at TEXT, PRIMARY KEY (file_sha1, session_index))`,
  // ── cloud-only tables ──
  `CREATE TABLE IF NOT EXISTS track_countries (id INTEGER PRIMARY KEY, c TEXT, n TEXT)`,
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS outputs (
      name TEXT PRIMARY KEY, etag TEXT, content_type TEXT, size INTEGER, chunks INTEGER, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS output_chunks (name TEXT, idx INTEGER, data BLOB, PRIMARY KEY (name, idx))`,
  `CREATE TABLE IF NOT EXISTS sync_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT, finished_at TEXT, trigger TEXT,
      ok INTEGER, summary TEXT)`,
  // ── the single "hidden activities" rule (activity_filters.py) ──
  // duplicates (dedupe.py) ∪ excluded (exclusions.py). Merged parts are NOT hidden: their load
  // counts; only the display folds them into the parent (merge_activities.py, model/merge.js).
  `DROP VIEW IF EXISTS hidden_activities`,
  `CREATE VIEW hidden_activities AS
      SELECT activity_id, duplicate_of AS primary_id FROM activity_duplicates
      UNION
      SELECT activity_id, NULL AS primary_id FROM activity_excluded
        WHERE activity_id NOT IN (SELECT activity_id FROM activity_duplicates)`,
];

/** Numbered, additive migrations after the baseline: [{version, name, up: [sql, ...]}]. */
export const MIGRATIONS = [
  { version: 4, name: 'backup_log',
    up: [`CREATE TABLE IF NOT EXISTS backup_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, ok INTEGER, target TEXT, bytes INTEGER, note TEXT)`] },
  // B49 gear service log: parts changed per bike, with a distance interval (model/gear_service.js)
  { version: 5, name: 'gear_service',
    up: [`CREATE TABLE IF NOT EXISTS gear_service (
      id INTEGER PRIMARY KEY AUTOINCREMENT, gear_id TEXT NOT NULL,
      part TEXT NOT NULL CHECK (part IN ('chain', 'brake_pads', 'tyres', 'cassette', 'chainring', 'custom')),
      label TEXT, done_at TEXT NOT NULL, interval_km REAL, note TEXT, created_at TEXT)`,
    `CREATE INDEX IF NOT EXISTS idx_gear_service_gear ON gear_service(gear_id, done_at)`] },
  // B57 sleep detail + overnight vitals per night (model/health_ingest.js SLEEP_FIELDS): nullable columns, additive
  { version: 6, name: 'health_sleep_detail',
    up: ['sleep_core_min REAL', 'sleep_deep_min REAL', 'sleep_rem_min REAL', 'sleep_unspec_min REAL', 'sleep_awake_min REAL',
      'sleep_inbed_min REAL', 'sleep_awakenings INTEGER', 'sleep_onset_min REAL', 'sleep_wake_min REAL', 'resp_rate REAL',
      'spo2_pct REAL', 'wrist_temp_c REAL', 'hrv_night_ms REAL', 'hr_night_min REAL']
      .map((c) => `ALTER TABLE health_metrics ADD COLUMN ${c}`) },
  // B75 coach chat: one row per turn (role athlete | coach); tokens only on coach rows; pruned after 90 days (src/coach_chat.js)
  { version: 7, name: 'coach_chat',
    up: [`CREATE TABLE IF NOT EXISTS coach_chat (
      msg_id TEXT PRIMARY KEY, at TEXT NOT NULL, day TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('athlete', 'coach')),
      text TEXT NOT NULL, proposals TEXT, applied TEXT, tokens_in INTEGER, tokens_out INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_coach_chat_at ON coach_chat(at)`] },
  // B75 cost monitoring: which model answered (coach rows), so usage can be priced per model
  { version: 8, name: 'coach_chat_model', up: ['ALTER TABLE coach_chat ADD COLUMN model TEXT'] },
  // B21 weekly review: kind of a coach row (null = normal answer, 'review' = the Monday review, text holds its JSON)
  { version: 9, name: 'coach_chat_kind', up: ['ALTER TABLE coach_chat ADD COLUMN kind TEXT'] },
  // B58 daytime heart rate and active energy per day (model/health_ingest.js SLEEP_FIELDS): nullable, additive
  { version: 10, name: 'health_day_activity',
    up: ['hr_day_bpm REAL', 'active_kcal REAL'].map((c) => `ALTER TABLE health_metrics ADD COLUMN ${c}`) },
  // B50 data export: one row per export job; state = resumable ZIP/multipart progress, buf = bytes not yet uploaded (src/data_export.js)
  { version: 11, name: 'export_jobs',
    up: [`CREATE TABLE IF NOT EXISTS export_jobs (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL, state TEXT, buf BLOB, size INTEGER, error TEXT, expires_at TEXT NOT NULL)`] },
  // B40 Polar: nightly HRV as RMSSD (ms), a different metric from Apple's SDNN in hrv_ms / hrv_night_ms; kept apart so baselines do not mix
  { version: 12, name: 'health_hrv_rmssd', up: ['ALTER TABLE health_metrics ADD COLUMN hrv_rmssd_ms REAL'] },
  // B77 power tab: mean-maximal power per ride (model/power_mmp.js; derived from activity_streams, refilled incrementally)
  { version: 13, name: 'power_mmp',
    up: [`CREATE TABLE IF NOT EXISTS power_mmp (activity_id INTEGER NOT NULL, after_kj INTEGER NOT NULL DEFAULT 0,
      duration INTEGER NOT NULL, watts REAL, PRIMARY KEY (activity_id, after_kj, duration))`] },
  // B83 "not mine" / "ignore for power": the athlete's own marks on activities (model/exclusions.js setMark).
  // not_mine = hidden everywhere (like a rule exclusion); exclude_metrics = stays in lists and load, ignored for FTP / curve / peaks.
  // power_ignored_activities = everything the power metrics skip (hidden ∪ exclude_metrics).
  { version: 14, name: 'activity_marks',
    up: [`CREATE TABLE IF NOT EXISTS activity_marks (
      activity_id INTEGER PRIMARY KEY, reason TEXT NOT NULL CHECK (reason IN ('not_mine', 'exclude_metrics')), created_at TEXT)`,
    `CREATE VIEW IF NOT EXISTS power_ignored_activities AS
      SELECT activity_id FROM hidden_activities
      UNION SELECT activity_id FROM activity_marks WHERE reason = 'exclude_metrics'`] },
  // B106 consent log: append-only, latest row per kind decides (src/consent.js); exported (data_export.js consents.json)
  { version: 15, name: 'consents',
    up: [`CREATE TABLE IF NOT EXISTS consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, granted INTEGER NOT NULL, version TEXT NOT NULL, at TEXT NOT NULL, client TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_consents_kind ON consents(kind, id)`] },
];

export const SCHEMA_VERSION = Math.max(BASELINE_VERSION, ...MIGRATIONS.map((m) => m.version));

/** Statements run before DDL when upgrading from an older schema version. */
export const UPGRADES = {
  2: [`DROP TABLE IF EXISTS activity_excluded`],   // v1 had placeholder columns (always empty)
  3: [`DROP TABLE IF EXISTS import_queue`, `DROP TABLE IF EXISTS import_jobs`],   // v2 placeholders (empty)
};

/** Tables the migration may write (whitelist), with their primary-key-conflict behaviour. */
export const IMPORT_TABLES = [
  'config', 'activities', 'power_efforts', 'activity_streams', 'activity_metrics', 'gear',
  'health_metrics', 'coach_feedback', 'activity_duplicates', 'activity_duplicates_ignore',
  'activity_excluded', 'activity_exclusion_overrides', 'activity_marks', 'activity_merges', 'fit_imports', 'track_countries',
];
