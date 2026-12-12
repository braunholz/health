// Power tab (B77): mean-maximal power (MMP) per activity on a dense duration grid, cached in table power_mmp,
// and the power.json app file. Port: power_mmp.py (same grid, same rounding, same order; keep both in step).
//   power_mmp(activity_id, after_kj, duration, watts)
//     after_kj 0: best average power of the whole ride for each duration of MMP_DURS
//     after_kj 1000/2000/3000: the same for KJ_DURS, counted only after that much work was done (durability)
//     duration 0 (after_kj 0): marker row, watts = MMP_VER. A ride without usable watts has only the marker.
import { BIKE, BIKE_PH } from './load_model.js';
import { partIds } from './merge.js';

// ~40 points from 1 s to 5 h, log-spaced in spirit, on round numbers that riders know (5 s, 1 min, 5 min, 20 min, 1 h)
export const MMP_DURS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50, 60, 75, 90, 120, 150, 180, 240, 300, 360, 420, 480, 600, 720,
  900, 1200, 1500, 1800, 2400, 2700, 3600, 4500, 5400, 7200, 9000, 10800, 12600, 14400, 16200, 18000];
export const KJ_LEVELS = [1000, 2000, 3000];
export const KJ_DURS = [60, 300, 1200];
export const MMP_VER = 1;
export const MMP_CAP = 150;          // rides computed per build (the rest follow on the next builds)
const NOT_HIDDEN = ' AND a.id NOT IN (SELECT activity_id FROM power_ignored_activities)';   // hidden ∪ marked exclude_metrics (B83)

const half = (x) => Math.floor(x + 0.5);      // whole watts, half up (Python: math.floor(x + 0.5))

/** Prefix sums of a 1 Hz watts stream (null / negative -> 0). */
export function prefix(watts) {
  const P = new Float64Array(watts.length + 1);
  for (let i = 0; i < watts.length; i++) { const v = +watts[i]; P[i + 1] = P[i] + (v > 0 ? v : 0); }
  return P;
}
/** Best average watts over d seconds starting at or after sample `from`; null when too short or zero. O(n). */
function best(P, d, from = 0) {
  const n = P.length - 1;
  if (n - from < d) return null;
  let b = -1;
  for (let i = from; i + d <= n; i++) { const s = P[i + d] - P[i]; if (s > b) b = s; }
  const w = half(b / d);
  return w > 0 ? w : null;
}
/** MMP for every duration of `durs` (null when the ride is shorter or has no power). */
export function mmp(watts, durs = MMP_DURS) { const P = prefix(watts); return durs.map((d) => best(P, d)); }
/** {after_kj: [w per KJ_DURS]} for the levels the ride reached (work = sum of watts × 1 s). */
export function durability(watts) {
  const P = prefix(watts), out = {};
  for (const kj of KJ_LEVELS) {
    let i = 0;
    while (i < P.length && P[i] < kj * 1000) i++;
    if (i >= P.length) break;
    const row = KJ_DURS.map((d) => best(P, d, i));
    if (row.some((x) => x !== null)) out[kj] = row;
  }
  return out;
}

/** Replace the cached rows of one activity (call with null/[] when the ride has no watts). */
export function storeMmp(db, aid, watts) {
  db.run('DELETE FROM power_mmp WHERE activity_id = ?', aid);
  if (watts && watts.length) {
    mmp(watts).forEach((w, i) => { if (w !== null) db.run('INSERT INTO power_mmp VALUES (?,?,?,?)', aid, 0, MMP_DURS[i], w); });
    for (const [kj, row] of Object.entries(durability(watts))) {
      row.forEach((w, i) => { if (w !== null) db.run('INSERT INTO power_mmp VALUES (?,?,?,?)', aid, Number(kj), KJ_DURS[i], w); });
    }
  }
  db.run('INSERT INTO power_mmp VALUES (?,?,?,?)', aid, 0, 0, MMP_VER);
}

/** Incremental fill: bike rides with a stream and no current marker, newest first, at most `cap`. Returns the count. */
export function fillPowerMmp(db, cap = MMP_CAP) {
  const todo = db.all(`
    SELECT s.activity_id AS id FROM activity_streams s JOIN activities a ON a.id = s.activity_id
    WHERE s.watts_json IS NOT NULL AND a.sport_type IN (${BIKE_PH})
      AND NOT EXISTS (SELECT 1 FROM power_mmp p WHERE p.activity_id = s.activity_id AND p.after_kj = 0 AND p.duration = 0 AND p.watts = ?)
    ORDER BY a.start_date_local DESC, a.id LIMIT ?`, ...BIKE, MMP_VER, cap);
  for (const r of todo) {
    let w = null;
    try { w = JSON.parse(db.one('SELECT watts_json FROM activity_streams WHERE activity_id = ?', r.id).watts_json); } catch { w = null; }
    storeMmp(db, r.id, Array.isArray(w) ? w : null);
  }
  return todo.length;
}

/** Weight for W/kg: Apple Health / app weights (30-200 kg), else Strava profile, else settings. */
function weights(db, envWeight) {
  const cols = db.hasTable('health_metrics') ? db.columns('health_metrics') : new Set();
  const series = cols.has('weight_kg')
    ? db.all('SELECT date, weight_kg FROM health_metrics WHERE weight_kg BETWEEN 30 AND 200 ORDER BY date').map((r) => [r.date, r.weight_kg]) : [];
  let fallback = null, source = series.length ? 'health' : null;
  const row = db.one("SELECT value FROM config WHERE key = 'strava_weight'");
  if (row) { try { const v = Number(JSON.parse(row.value).kg); if (Number.isFinite(v) && v >= 30 && v <= 200) fallback = v; } catch { /* ignore */ } }
  if (fallback !== null) source = source || 'strava';
  else if (envWeight) { fallback = envWeight; source = source || 'settings'; }
  return { series, fallback, source };
}

/** power.json: per-ride MMP (compact arrays on MMP_DURS), durability rows, and the weight history. */
export function buildPower(db, { today, envWeight = null, cap = MMP_CAP } = {}) {
  const filled = fillPowerMmp(db, cap);
  const parts = partIds(db);                                 // a merged part counts for its parent (element-wise best)
  const acts = new Map();
  for (const r of db.all(`
      SELECT a.id, substr(a.start_date_local, 1, 10) AS date, a.name, a.sport_type AS sport, a.trainer,
             a.moving_time AS mt, a.average_watts AS aw,
             (CASE WHEN json_valid(a.raw_json) THEN json_extract(a.raw_json, '$.kilojoules') END) AS kj
      FROM activities a
      WHERE a.sport_type IN (${BIKE_PH}) AND EXISTS (SELECT 1 FROM power_mmp p WHERE p.activity_id = a.id AND p.duration > 0)${NOT_HIDDEN}
      ORDER BY a.start_date_local, a.id`, ...BIKE)) {
    const kj = r.kj != null ? Number(r.kj) : (r.aw && r.mt ? (r.aw * r.mt) / 1000 : null);
    acts.set(r.id, { id: r.id, date: r.date, name: r.name || '', sport: r.sport,
      indoor: !!r.trainer || r.sport === 'VirtualRide', kj: kj != null && kj > 0 ? half(kj) : null, mt: r.mt || 0,
      p: MMP_DURS.map(() => null), k: KJ_LEVELS.map(() => null) });
  }
  const di = new Map(MMP_DURS.map((d, i) => [d, i])), ki = new Map(KJ_DURS.map((d, i) => [d, i])), li = new Map(KJ_LEVELS.map((k, i) => [k, i]));
  for (const r of db.all('SELECT activity_id AS id, after_kj AS kj, duration AS d, watts AS w FROM power_mmp WHERE duration > 0 AND watts IS NOT NULL')) {
    const a = acts.get(r.id);
    if (!a) continue;
    if (r.kj === 0) { if (di.has(r.d)) a.p[di.get(r.d)] = r.w; }
    else if (li.has(r.kj) && ki.has(r.d)) {
      const L = li.get(r.kj);
      if (!a.k[L]) a.k[L] = KJ_DURS.map(() => null);
      a.k[L][ki.get(r.d)] = r.w;
    }
  }
  for (const [pid, par] of parts) {                           // fold parts into the parent
    const a = acts.get(pid), p = acts.get(par);
    if (!a) continue;
    acts.delete(pid);
    if (!p) { acts.set(par, { ...a, id: par }); continue; }
    p.p = p.p.map((x, i) => (a.p[i] != null && (x == null || a.p[i] > x) ? a.p[i] : x));
    p.k = p.k.map((row, L) => (a.k[L] ? (row ? row.map((x, i) => (a.k[L][i] != null && (x == null || a.k[L][i] > x) ? a.k[L][i] : x)) : a.k[L]) : row));
    if (a.kj != null) p.kj = (p.kj || 0) + a.kj;
    p.mt += a.mt;
  }
  const out = [];
  for (const a of [...acts.values()].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.id - y.id))) {
    let n = a.p.length;
    while (n > 0 && a.p[n - 1] == null) n--;
    if (!n) continue;
    const o = { id: a.id, date: a.date, name: a.name, sport: a.sport, indoor: a.indoor, kj: a.kj, mt: a.mt, p: a.p.slice(0, n) };
    if (a.k.some((x) => x)) o.k = a.k;
    out.push(o);
  }
  return {
    data: { version: 1, generated: today, durations: MMP_DURS, kj_levels: KJ_LEVELS, kj_durations: KJ_DURS,
      activities: out, weight: weights(db, envWeight) },
    filled,
  };
}

// B78: the compact durability summary for coach.json (`durab`): one row per ride of the last DURAB_DAYS days,
// [date, kj, best 5 min, best 20 min, best 5 min after 2000 kJ, best 20 min after 2000 kJ] (null where missing).
// The engine (CoachEngine `_durability`) turns it into model.durability. Port: power_mmp.py coach_durability.
export const DURAB_DAYS = 180;
export function coachDurability(power) {
  const today = power.generated;
  const from = new Date(Date.parse(today + 'T12:00:00Z') - (DURAB_DAYS - 1) * 864e5).toISOString().slice(0, 10);
  const i5 = MMP_DURS.indexOf(300), i20 = MMP_DURS.indexOf(1200), L = KJ_LEVELS.indexOf(2000);
  const j5 = KJ_DURS.indexOf(300), j20 = KJ_DURS.indexOf(1200);
  const v = (x) => (x == null ? null : x);
  const rows = power.activities.filter((a) => a.date >= from && a.date <= today).map((a) => {
    const k = a.k && a.k[L];
    return [a.date, v(a.kj), v(a.p[i5]), v(a.p[i20]), k ? v(k[j5]) : null, k ? v(k[j20]) : null];
  });
  return { v: 1, days: DURAB_DAYS, rows };
}

// Session formats (variety): the 90-day bests for 1, 5 and 20 min for coach.json (`peaks`); the engine compares them with
// FTP to find the limiter (CoachEngine `_fmtLimiter`). Derived from power.json, nothing new is stored. Port: power_mmp.py coach_peaks.
export const PEAKS_DAYS = 90;
export function coachPeaks(power) {
  const today = power.generated;
  const from = new Date(Date.parse(today + 'T12:00:00Z') - (PEAKS_DAYS - 1) * 864e5).toISOString().slice(0, 10);
  const A = power.activities.filter((a) => a.date >= from && a.date <= today);
  const best = (d) => { const i = MMP_DURS.indexOf(d); let m = null; for (const a of A) { const w = a.p[i]; if (w != null && (m == null || w > m)) m = w; } return m; };
  return { v: 1, days: PEAKS_DAYS, p60: best(60), p300: best(300), p1200: best(1200) };
}
