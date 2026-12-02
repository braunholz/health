// Apple Health day rows: validation, upsert and derived values (pure functions on the db adapter from db.js,
// testable on node:sqlite). The wire format is the one the iOS app POSTs to health_upload.php:
//   {"source": "iphone", "days": [{"date": "YYYY-MM-DD", <any of the fields below>}]}
// Every field is optional; a missing / null / invalid field never overwrites a stored value (COALESCE),
// so old app versions (6 fields) and new ones (sleep detail) both work against the same Worker.

/** Original daily values (app versions up to Nov 2026). Not range-checked, as before. */
export const BASE_FIELDS = ['hrv_ms', 'resting_hr', 'sleep_hours', 'steps', 'vo2max', 'weight_kg'];

/**
 * Sleep detail and overnight vitals (B57), one value per night, filed under the wake-up date.
 * Value = [min, max]; a number outside the range is treated as missing (never stored).
 *   *_min fields are minutes. sleep_onset_min / sleep_wake_min are minutes since 00:00 local time of the
 *   wake-up date (onset is negative when the person fell asleep the evening before: 23:12 -> -48), so they
 *   need no time zone. wrist_temp_c is the absolute sleeping wrist temperature; the deviation from the
 *   personal baseline is derived on output (wristTempDeviations).
 */
export const SLEEP_FIELDS = {
  sleep_core_min: [0, 1440], sleep_deep_min: [0, 1440], sleep_rem_min: [0, 1440],
  sleep_unspec_min: [0, 1440], sleep_awake_min: [0, 1440], sleep_inbed_min: [0, 1440],
  sleep_awakenings: [0, 200], sleep_onset_min: [-1440, 1440], sleep_wake_min: [-1440, 1440],
  resp_rate: [4, 60], spo2_pct: [50, 100], wrist_temp_c: [20, 42],
  hrv_night_ms: [1, 400], hr_night_min: [20, 200],
  hrv_rmssd_ms: [1, 400],                // B40 Polar nightly HRV (RMSSD), never mixed into the SDNN fields
  // daily scores (B58), per day: average heart rate 08:00-20:00 outside workouts (bpm), active energy (kcal)
  hr_day_bpm: [30, 220], active_kcal: [0, 10000],
};
export const SLEEP_KEYS = Object.keys(SLEEP_FIELDS);
const INT_KEYS = new Set(['steps', 'sleep_awakenings']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const numeric = (v) => isNum(v) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

/** Valid day rows from a request body: {days:[{date, ...numbers}]}. Returns null when the body has no days array. */
export function parseHealthDays(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.days)) return null;
  const days = [];
  for (const d of data.days) {
    if (!d || typeof d !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) continue;
    const row = { date: d.date };
    for (const k of BASE_FIELDS) if (numeric(d[k])) row[k] = Number(d[k]);
    for (const [k, [lo, hi]] of Object.entries(SLEEP_FIELDS)) {
      if (!numeric(d[k])) continue;
      const n = Number(d[k]);
      if (n >= lo && n <= hi) row[k] = Math.round(n * 100) / 100;
    }
    if (Object.keys(row).length > 1) days.push(row);
  }
  return days;
}

const ALL = [...BASE_FIELDS, ...SLEEP_KEYS];
export const ALL_HEALTH_FIELDS = ALL;
const UPSERT = `INSERT INTO health_metrics (date, ${ALL.join(', ')}, source, imported_at)
  VALUES (?${', ?'.repeat(ALL.length)}, ?, ?)
  ON CONFLICT(date) DO UPDATE SET
    ${ALL.map((k) => `${k} = COALESCE(excluded.${k}, ${k})`).join(',\n    ')},
    source = excluded.source, imported_at = excluded.imported_at`;

/** Upsert parsed days. Column names come from the constants above, never from the request. */
export function upsertHealthDays(db, days, source, ts) {
  for (const d of days) {
    const v = ALL.map((k) => {
      if (!(k in d)) return null;
      return INT_KEYS.has(k) ? Math.trunc(d[k]) : d[k];
    });
    db.run(UPSERT, d.date, ...v, source, ts);
  }
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const dayNum = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);

/**
 * Sleeping wrist temperature minus the personal baseline: the median of the same person's previous nights
 * (up to the 30 calendar days before, at least 5 values). `rows` ascending by date, each with date and
 * wrist_temp_c. Returns Map date -> deviation in degrees C (2 decimals); nights without a baseline or
 * without a temperature are absent.
 */
export function wristTempDeviations(rows) {
  const out = new Map();
  const hist = [];                                  // [dayNumber, temp] of earlier nights
  for (const r of rows) {
    const t = r.wrist_temp_c;
    if (t == null) continue;
    const n = dayNum(r.date);
    const base = hist.filter(([dn]) => dn < n && dn >= n - 30).map(([, x]) => x);
    if (base.length >= 5) out.set(r.date, Math.round((t - median(base)) * 100) / 100);
    hist.push([n, t]);
  }
  return out;
}
