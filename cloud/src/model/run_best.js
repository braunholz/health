// Run best efforts for the coach (B85): coach.json `runBest` = [[date, key, seconds], …], the 3 fastest 5k / 10k /
// half-marathon / marathon efforts per distance from the last 365 days of runs. Source: Strava's `best_efforts` in
// raw_json (DetailedActivity; the webhook keeps a compact copy for runs). Same rules as run_best in export_static.py.
import { J } from '../db.js';

export const RUN_BEST_KEYS = { '5k': '5k', '10k': '10k', 'Half-Marathon': 'hm', Marathon: 'm' };
const RUN_TYPES = ['Run', 'TrailRun', 'VirtualRun'];
const ORDER = ['5k', '10k', 'hm', 'm'];

/** [[date, key, seconds], …] from rows {date, best_efforts (JSON text or array)} (pure; also used by tests). */
export function runBestFrom(rows) {
  const by = {};
  for (const r of rows) {
    let be = r.best_efforts;
    if (typeof be === 'string') { try { be = JSON.parse(be); } catch { be = null; } }
    if (!Array.isArray(be)) continue;
    for (const e of be) {
      const k = e && RUN_BEST_KEYS[e.name], s = e && e.elapsed_time;
      if (!k || !Number.isInteger(s) || s <= 0) continue;
      (by[k] = by[k] || []).push([r.date, k, s]);
    }
  }
  const out = [];
  for (const k of ORDER) (by[k] || []).sort((a, b) => a[2] - b[2] || a[0].localeCompare(b[0])).slice(0, 3).forEach((x) => out.push(x));
  return out.sort((a, b) => a[0].localeCompare(b[0]) || ORDER.indexOf(a[1]) - ORDER.indexOf(b[1]) || a[2] - b[2]);
}

/** coach.json runBest from the database: runs since `since` (YYYY-MM-DD), hidden activities left out. */
export function runBest(db, since, hidden) {
  const rows = db.all(`SELECT a.id, substr(a.start_date_local, 1, 10) AS date, ${J('best_efforts')} AS best_efforts
      FROM activities a WHERE a.start_date_local >= ? AND a.sport_type IN (${RUN_TYPES.map(() => '?').join(', ')})
      ORDER BY a.start_date_local`, since, ...RUN_TYPES);
  return runBestFrom(rows.filter((r) => !hidden.has(r.id) && r.best_efforts != null));
}

/** Webhook (DetailedActivity): the compact best_efforts kept in raw_json for runs (name, distance, times only). */
export function compactBestEfforts(a) {
  if (!a || !RUN_TYPES.includes(a.sport_type) || !Array.isArray(a.best_efforts)) return null;
  const out = a.best_efforts.filter((e) => e && RUN_BEST_KEYS[e.name])
    .map((e) => ({ name: e.name, distance: e.distance, elapsed_time: e.elapsed_time, moving_time: e.moving_time }));
  return out.length ? out : null;
}
