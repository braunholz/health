// Port of export_static.py's fetch_* functions: builds the web dashboard's static data and the
// iOS app's JSON files from the athlete's SQLite database. Keep in step with the Python file.
import { J } from '../db.js';
import { runBest } from './run_best.js';
import { addDays, localDate, pyIsoNow, pyRound, utcDate, weekday } from '../util.js';
import { ACT_MODEL_COLS, BIKE, BIKE_PH, LoadModel, feedbackSettings } from './load_model.js';
import { computeVo2max } from './vo2max.js';
import { buildWorkouts } from './workouts.js';
import { countryForPoint, decodePolylineFirst, loadCountries } from './countries.js';
import { mergeGroups, mergeRows, mergedRow, mergedWatts, partIds } from './merge.js';
import { gearServices } from './gear_service.js';
import { SLEEP_KEYS, wristTempDeviations } from './health_ingest.js';
import { buildPower, coachDurability, coachPeaks } from './power_mmp.js';
import { excludedList, markMap, suspectIds } from './exclusions.js';

// coach.json health[] keys for the readiness (B10): column -> compact key. Keep in sync with COACH_NIGHT_KEYS in export_static.py.
const COACH_NIGHT_KEYS = {
  hrv_night_ms: 'hrvn', hr_night_min: 'hrmin', sleep_core_min: 'core', sleep_deep_min: 'deep', sleep_rem_min: 'rem',
  sleep_awake_min: 'awake', resp_rate: 'resp', wrist_temp_c: 'temp',
  // daily scores (B58): wake-ups, bed and wake time (minutes from midnight of the wake-up date), time in bed
  sleep_awakenings: 'wakes', sleep_onset_min: 'onset', sleep_wake_min: 'wake', sleep_inbed_min: 'inbed',
  // daytime heart rate (08:00-20:00, no workouts) and active energy per day
  hr_day_bpm: 'hrday', active_kcal: 'kcal',
};

const NOT_HIDDEN = ' AND a.id NOT IN (SELECT activity_id FROM hidden_activities)';   // activity_filters.py
const NOT_POWER = ' AND a.id NOT IN (SELECT activity_id FROM power_ignored_activities)';   // + rides marked exclude_metrics (B83)

// Planned vs done (B07): power rides of the last PS_DAYS days carry their 1 Hz watts stream as 30 s averages (`ps`) in
// coach.json, so the engine can score the intervals against the plan. Whole watts, half up (integer arithmetic:
// the Python export gives the same numbers). Streams are not in coach.json otherwise.
export const PS_DAYS = 15, PS_RES = 30;
export function watts30(w) {
  const out = [];
  for (let i = 0; i < w.length; i += PS_RES) {
    let s = 0, n = 0;
    for (let k = i; k < Math.min(w.length, i + PS_RES); k++) { s += Math.max(0, +w[k] || 0); n++; }
    out.push(Math.floor((2 * s + n) / (2 * n)));
  }
  return out;
}

const CTL_K = 1 - Math.exp(-1 / 42), ATL_K = 1 - Math.exp(-1 / 7);
const PMC_DAYS = [7, 30, 90, 180, 365, 1095, 3650];

/** {hidden copy: kept primary} for duplicates (dedupe.py duplicate_map) */
function duplicateMap(db) {
  return new Map(db.all('SELECT activity_id, primary_id FROM hidden_activities WHERE primary_id IS NOT NULL')
    .map((r) => [r.activity_id, r.primary_id]));
}
/** every hidden activity id (duplicates ∪ exclusions) */
function hiddenSet(db) { return new Set(db.all('SELECT activity_id FROM hidden_activities').map((r) => r.activity_id)); }
const npJoinOf = (db) => (db.hasTable('activity_metrics') ? 'LEFT JOIN activity_metrics m ON m.activity_id = a.id' : '');

export class Exporter {
  /**
   * @param db  SQL adapter
   * @param opts {now: Date, tz: 'Europe/Berlin', pages: whatsonzwift pages, geojson: () => string,
   *              envWeight, mapKey}
   */
  constructor(db, opts) {
    this.db = db;
    this.now = opts.now || new Date();
    this.tz = opts.tz || 'Europe/Berlin';
    this.localToday = localDate(this.now, this.tz);     // Python datetime.now() on the Mac
    this.utcToday = utcDate(this.now);                   // Python _utcnow().date() / SQLite date('now')
    this.opts = opts;
    this.m = new LoadModel(db, { today: this.localToday });
    [this.m.daily_all, this.m.daily_train] = this.m.daily(db);
    this.log = [];
  }

  status() {
    const db = this.db;
    const count = db.one('SELECT COUNT(*) AS n FROM activities').n;
    let athlete = null, configSync = null;
    const ra = db.one("SELECT value FROM config WHERE key='athlete'");
    if (ra) athlete = JSON.parse(ra.value);
    const rs = db.one("SELECT value FROM config WHERE key='last_sync'");
    if (rs) configSync = JSON.parse(rs.value);
    const dataSync = db.one('SELECT MAX(synced_at) AS t FROM activities')?.t || null;
    const cands = [configSync, dataSync].filter(Boolean).sort();
    return {
      authed: true, athlete, last_sync: cands.length ? cands[cands.length - 1] : null, count,
      streams_count: db.one('SELECT COUNT(*) AS n FROM activity_streams').n,
      sync: { running: false, fetched: 0, stored: 0, error: null },
      power: { running: false, total: 0, done: 0, error: null },
      source_health: this.syncHealth(),   // B11: the web banner (its `sync` key is the sync job state above)
    };
  }

  /** Sync health for the apps' stale-data banners (B11): when each source last worked. No secrets, no tokens. */
  syncHealth() {
    const db = this.db, strava = this.opts.strava || {}, polar = this.opts.polar || {};
    const cfg = db.one("SELECT value FROM config WHERE key='last_sync'");
    const last = db.one('SELECT started_at, ok FROM sync_log ORDER BY id DESC LIMIT 1');
    const act = db.one('SELECT MAX(start_date_local) AS t FROM activities WHERE id > 0');
    const hk = db.one("SELECT MAX(date) AS day, MAX(imported_at) AS received FROM health_metrics WHERE source LIKE 'ios_healthkit%'");
    return {
      strava: {
        enabled: !!strava.enabled, deauthorized: !!strava.deauthorized,
        last_ok: cfg ? JSON.parse(cfg.value) : null,                     // last successful sync (config.last_sync)
        last_attempt: last ? last.started_at : null, last_attempt_ok: last ? !!last.ok : null,
        last_activity: act ? act.t : null,
      },
      apple_health: { last_day: hk ? hk.day : null, received_at: hk ? hk.received : null },
      // B40: which optional sources this deployment offers (the web page shows "Connect Polar" only when `polar` is true); no secrets
      sources: { polar: !!polar.enabled, polar_connected: !!polar.connected },
    };
  }

  activities() {
    const db = this.db, m = this.m;
    const np = npJoinOf(db) ? 'am.np_watts' : 'NULL';
    const join = npJoinOf(db) ? 'LEFT JOIN activity_metrics am ON am.activity_id = a.id' : '';
    const rows = db.all(`
      SELECT a.id, a.name, a.sport_type, a.start_date_local,
             a.distance, a.moving_time, a.elapsed_time, a.total_elevation_gain,
             a.average_speed, a.max_speed, a.average_heartrate, a.max_heartrate,
             a.average_watts, a.max_watts, a.weighted_avg_watts, a.average_cadence,
             a.calories, a.kudos_count, a.suffer_score, a.achievement_count,
             a.pr_count, a.trainer, a.commute, a.description, ${np} AS np_watts,
             ${J('device_watts')} AS _dw, ${J('weighted_average_watts')} AS _wavg
      FROM activities a ${join}
      ORDER BY a.start_date_local DESC, a.id`);   // ties: rowid order, as on the Mac
    const dups = duplicateMap(db), hidden = hiddenSet(db);
    const visible = mergeRows(db, rows.filter((r) => !hidden.has(r.id)), (x) => m.activity(x).tss, hidden);
    const merged = new Map();
    for (const [k, p] of dups) { if (!merged.has(p)) merged.set(p, []); merged.get(p).push(k); }
    const out = [];
    const marks = markMap(db), suspect = suspectIds(visible);   // B83
    for (const d of visible) {
      if (marks.get(d.id) === 'exclude_metrics') d.excl = 'metrics';
      if (suspect.has(d.id)) d.suspect = true;
      if (merged.has(d.id)) d.merged = [...merged.get(d.id)].sort((x, y) => x - y);
      let tss;
      if ('_tss_parts' in d) { tss = d._tss_parts; delete d._tss_parts; } else tss = m.activity(d).tss;
      delete d.np_watts; delete d._dw; delete d._wavg;
      d.tss = tss != null ? pyRound(tss, 1) : null;
      out.push(d);
    }
    return out;
  }

  tracks() {
    const db = this.db;
    const rows = db.all(`
      SELECT id, json_extract(raw_json, '$.map.summary_polyline') AS poly
      FROM activities
      WHERE json_valid(raw_json) AND json_extract(raw_json, '$.map.summary_polyline') IS NOT NULL
        AND length(json_extract(raw_json, '$.map.summary_polyline')) > 5`);
    const hidden = hiddenSet(db);
    const groups = mergeGroups(db), parts = partIds(db, groups);   // merged: one joined track under the parent
    const order = new Map();
    for (const r of rows) if (!hidden.has(r.id) && !parts.has(r.id)) order.set(r.id, r.poly);
    for (const par of groups.keys()) {
      if (hidden.has(par)) continue;
      const comb = mergedRow(db, par, hidden, groups);
      let j = {};
      try { j = JSON.parse((comb && comb.raw_json) || '{}') || {}; } catch { j = {}; }
      const poly = (j.map || {}).summary_polyline;
      if (poly && poly.length > 5) order.set(par, poly);
    }
    this._trackOrder = [...order];
    const out = {};
    for (const [id, poly] of order) out[id] = poly;
    return out;
  }

  /** [track_meta, centroids]: country per track (cached in track_countries). */
  trackCountries() {
    const db = this.db;
    const cache = new Map(db.all('SELECT id, c, n FROM track_countries').map((r) => [r.id, { c: r.c, n: r.n }]));
    let polys = null, centroids = null;
    const cRow = db.one("SELECT value FROM kv WHERE key='country_centroids'");
    if (cRow) centroids = JSON.parse(cRow.value);
    const ensure = () => {
      if (!polys) {
        [polys, centroids] = loadCountries(this.opts.geojson());
        db.run("INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES('country_centroids', ?, ?)",
          JSON.stringify(centroids), pyIsoNow(this.now));
      }
    };
    if (!centroids) ensure();
    const meta = {};
    let fresh = 0;
    for (const [tid, poly] of this._trackOrder) {
      if (cache.has(tid)) { meta[tid] = cache.get(tid); continue; }
      const first = decodePolylineFirst(poly);
      if (!first) continue;
      ensure();
      const hit = countryForPoint(first[0], first[1], polys);
      if (hit) {
        meta[tid] = { c: hit[0], n: hit[1] };
        db.run('INSERT OR REPLACE INTO track_countries(id, c, n) VALUES (?,?,?)', tid, hit[0], hit[1]);
        fresh++;
      }
    }
    this.log.push(`${fresh} new country lookups`);
    return [meta, centroids];
  }

  powerCurve() {
    const db = this.db;
    if (!db.one('SELECT 1 AS x FROM power_efforts WHERE duration > 0 AND watts IS NOT NULL LIMIT 1')) return { raw: [], ready: false };
    const rows = db.all(`
      SELECT a.sport_type,
             strftime('%Y', a.start_date_local) as year,
             pe.duration, MAX(pe.watts) as watts,
             pe.activity_id as id, a.name as name,
             substr(a.start_date_local, 1, 10) as date
      FROM power_efforts pe
      JOIN activities a ON a.id = pe.activity_id
      WHERE pe.duration > 0 AND pe.watts IS NOT NULL${NOT_POWER}
      GROUP BY a.sport_type, year, pe.duration
      ORDER BY year, pe.duration`);
    const parts = partIds(db);                      // efforts of a merged part link to the parent
    return { raw: rows.map((r) => ({ ...r, id: parts.get(r.id) ?? r.id })), ready: true };
  }

  analytics() {
    const db = this.db, m = this.m;
    const out = { ftp: null, max_hr: null, ef: [], power: [], ready: false };
    out.max_hr = m.max_hr;
    const ftp = m.ftp;
    out.ftp = ftp;
    out.ftp_info = m.ftp_info;
    for (const r of db.iter(`
        SELECT a.id, a.sport_type, substr(a.start_date_local,1,10) AS d,
               a.moving_time, a.average_heartrate AS hr, m.np_watts AS np
        FROM activity_metrics m JOIN activities a ON a.id = m.activity_id
        WHERE m.np_watts > 0 AND a.average_heartrate > 0 AND a.moving_time >= 900${NOT_POWER}
        ORDER BY a.start_date_local`)) {
      out.ef.push({ id: r.id, sport_type: r.sport_type, start_date_local: r.d, np: pyRound(r.np, 1),
        hr: pyRound(r.hr, 1), mt: r.moving_time });
    }
    if (ftp) {
      const cuts = [0.55, 0.75, 0.90, 1.05, 1.20, 1.50].map((e) => ftp * e);
      for (const r of db.iter(`
          SELECT a.id, a.sport_type, substr(a.start_date_local,1,10) AS d, a.moving_time, s.watts_json
          FROM activity_streams s JOIN activities a ON a.id = s.activity_id
          WHERE s.watts_json IS NOT NULL AND a.sport_type IN (${BIKE_PH})${NOT_POWER}`, ...BIKE)) {
        let w;
        try { w = JSON.parse(r.watts_json); } catch { continue; }
        if (!w || !w.length) continue;
        const cnt = [0, 0, 0, 0, 0, 0, 0];
        for (let v of w) {
          v = v || 0;
          let z = 0;
          while (z < 6 && v >= cuts[z]) z++;
          cnt[z]++;
        }
        const scale = (r.moving_time || w.length) / w.length;
        out.power.push({ id: r.id, sport_type: r.sport_type, start_date_local: r.d, z: cnt.map((c) => pyRound(c * scale)) });
      }
    }
    const parts = partIds(db);                      // merged activity: zone seconds of all parts on the parent
    if (parts.size) {
      const byId = new Map(out.power.map((p) => [p.id, p]));
      for (const p of out.power.filter((x) => parts.has(x.id))) {
        const par = byId.get(parts.get(p.id));
        if (par) par.z = par.z.map((x, i) => x + p.z[i]);
        else byId.set(parts.get(p.id), { ...p, id: parts.get(p.id) });
      }
      out.power = [...byId].filter(([i]) => !parts.has(i)).map(([, p]) => p);
    }
    out.ready = !!(out.ef.length || out.power.length);
    return out;
  }

  coach(analytics) {
    const db = this.db, m = this.m;
    const zones = new Map((analytics.power || []).map((p) => [p.id, p.z]));
    const today = this.localToday;
    const monday = addDays(today, -weekday(today));
    const win = addDays(monday, -42);
    const seriesFrom = addDays(win, -35);
    const npJoin = npJoinOf(db), npCol = npJoin ? 'm.np_watts' : 'NULL';
    const rows = db.all(`
      SELECT a.id, a.name, a.sport_type, a.start_date_local, a.distance,
             a.moving_time, a.elapsed_time, a.total_elevation_gain,
             a.average_heartrate, a.max_heartrate, a.average_watts,
             a.average_cadence, a.suffer_score, a.commute, a.trainer,
             ${J('device_watts')} AS _dw, ${J('weighted_average_watts')} AS _wavg, ${J('kilojoules')} AS _kj,
             ${npCol} AS np_watts
      FROM activities a ${npJoin}
      WHERE a.start_date_local >= ?
      ORDER BY a.start_date_local`, win);
    const hidden = hiddenSet(db);
    const visible = mergeRows(db, rows.filter((r) => !hidden.has(r.id)), (x) => m.activity(x).tss, hidden);
    const acts = [];
    const psFrom = addDays(today, -PS_DAYS), groups = mergeGroups(db);
    for (const r of visible) {
      const mt = r.moving_time || 0;
      const x = m.activity(r);
      if ('_tss_parts' in r) x.tss = r._tss_parts;   // merged parts: load = sum of the parts
      if (x.tss == null) continue;
      const sport = r.sport_type, dist = r.distance || 0, hr = r.average_heartrate || 0;
      const realPower = x.real_power, npW = x.np, IF = x.IF;
      let cad = r.average_cadence;
      if (cad && (sport === 'Run' || sport === 'TrailRun')) cad = cad * 2;
      acts.push({
        id: r.id, name: r.name, sport_type: sport,
        start: r.start_date_local.slice(0, 16), date: r.start_date_local.slice(0, 10),
        kind: x.commute ? 'commute' : 'training',
        dist: pyRound(dist / 1000, 2), mt, et: r.elapsed_time || mt,
        elev: pyRound(r.total_elevation_gain || 0),
        hr: hr ? pyRound(hr, 1) : null,
        maxhr: r.max_heartrate || null,
        avgw: realPower ? pyRound(r.average_watts) : null,
        np: npW ? pyRound(npW) : null,
        if: IF ? pyRound(IF, 3) : null,
        vi: realPower && npW ? pyRound(npW / r.average_watts, 3) : null,
        tss: pyRound(x.tss, 1), method: x.method,
        kj: realPower && r._kj ? pyRound(r._kj) : null,
        ef: realPower && npW && hr ? pyRound(npW / hr, 3) : null,
        cad: cad ? pyRound(cad) : null,
        re: r.suffer_score || null,
        trainer: !!r.trainer || (sport || '').startsWith('Virtual'),
        z: zones.get(r.id) ?? null,
      });
      if (realPower && BIKE.includes(sport) && r.start_date_local.slice(0, 10) >= psFrom) {
        let w = null;
        try {
          if (groups.has(r.id)) w = mergedWatts(db, r.id, groups);
          else {
            const row = db.one('SELECT watts_json FROM activity_streams WHERE activity_id = ?', r.id);
            if (row && row.watts_json) w = JSON.parse(row.watts_json);
          }
        } catch { w = null; }
        if (w && w.length && w.some((v) => v > 0)) acts[acts.length - 1].ps = watts30(w);
      }
    }
    const daily = m.daily_all, dailyTrain = m.daily_train;
    let ctl = 0, atl = 0;
    const series = [];
    const keys = [...daily.keys()].sort();
    let d = keys.length ? keys[0] : seriesFrom;
    while (d <= today) {
      const t = daily.get(d) || 0;
      ctl += CTL_K * (t - ctl);
      atl += ATL_K * (t - atl);
      if (d >= seriesFrom) series.push({ date: d, tss: pyRound(t, 1), train: pyRound(dailyTrain.get(d) || 0, 1), ctl: pyRound(ctl, 2), atl: pyRound(atl, 2) });
      d = addDays(d, 1);
    }
    // 420 days: readiness baseline, 90-day trends and the same 28 days one year ago (B45); weight / VO2max when present
    const hcols = db.columns('health_metrics');
    const hextra = ['vo2max', 'weight_kg', ...Object.keys(COACH_NIGHT_KEYS)].filter((c) => hcols.has(c)).map((c) => `, ${c}`).join('');
    const health = db.all(`SELECT date, hrv_ms, resting_hr, sleep_hours, steps${hextra} FROM health_metrics
        WHERE date >= ? ORDER BY date`, addDays(today, -420))
      .map((r) => {
        const o = { date: r.date, hrv: r.hrv_ms, rhr: r.resting_hr, sleep: r.sleep_hours, steps: r.steps };
        if (hcols.has('vo2max')) o.vo2 = r.vo2max;
        if (hcols.has('weight_kg')) o.weight = r.weight_kg;
        // overnight detail (B10): only on nights that have a value, same compact names as export_static.py
        for (const [col, key] of Object.entries(COACH_NIGHT_KEYS)) if (hcols.has(col) && r[col] != null) o[key] = r[col];
        return o;
      });

    const since60 = addDays(today, -60);
    let powerRides60 = 0, hrOnly = false;
    for (const r of db.iter(`SELECT ${ACT_MODEL_COLS}, NULL AS np_watts
        FROM activities a WHERE a.start_date_local >= ? AND a.average_watts > 0${NOT_HIDDEN}`, since60)) {
      powerRides60 += m.activity(r).real_power ? 1 : 0;
    }
    const hrow = db.one("SELECT value FROM config WHERE key='coach_hr_only'");
    if (hrow) { try { hrOnly = !!JSON.parse(hrow.value); } catch { hrOnly = false; } }
    const appMode = feedbackSettings(db).hrmode;
    const modePref = appMode || (hrOnly ? 'hr' : 'auto');
    hrOnly = modePref === 'hr';

    const since = addDays(today, -90);
    const feedback = db.all(`SELECT json FROM coach_feedback
        WHERE (COALESCE(date, substr(created, 1, 10)) >= ? OR type IN ('pattern', 'core', 'lthr', 'hrmode', 'terms', 'focus', 'modules', 'style', 'crunch', 'rhythm', 'sport', 'runpace', 'venue', 'strength', 'long_day', 'hours_week'))
          AND type != 'home_location'
        ORDER BY created`, since).map((r) => JSON.parse(r.json));

    let workouts = [];
    try { workouts = buildWorkouts(db, m, this.opts.pages || []); } catch (e) { this.log.push(`workout library skipped: ${e}`); }

    return {
      health, feedback, workouts,
      ...(this.opts.weather ? { weather: this.opts.weather } : {}),   // forecast for the home location (B16); never the coordinates
      ftp: m.ftp, max_hr: m.max_hr, lthr: m.lthr, rest_hr: m.rest_hr,
      lthr_method: m.lthr_method, lthr_auto: m.lthr_auto, lthr_auto_method: m.lthr_auto_method, modePref,
      ftp_info: m.ftp_info,
      power_rides_60d: powerRides60, hrOnly,
      generated: today, window_start: win, activities: acts, series,
      runBest: runBest(db, addDays(today, -365), hidden),   // B85: best 5k / 10k / half / marathon efforts
    };
  }

  gear() {
    const db = this.db;
    const gearRows = db.all('SELECT * FROM gear ORDER BY retired, gear_type, name');
    // one grouped scan instead of two per gear item (rows-read budget)
    const totals = new Map(db.all(`
      SELECT ${J('gear_id', 'activities')} AS gid, COUNT(*) as count,
             COALESCE(SUM(distance), 0) as distance, COALESCE(SUM(moving_time), 0) as moving_time,
             COALESCE(SUM(total_elevation_gain), 0) as elevation,
             MIN(start_date_local) as first_used, MAX(start_date_local) as last_used
      FROM activities WHERE ${J('gear_id', 'activities')} IS NOT NULL GROUP BY gid`).map((r) => [r.gid, r]));
    const monthly = new Map();
    for (const r of db.all(`
      SELECT ${J('gear_id', 'activities')} AS gid, strftime('%Y-%m', start_date_local) as month,
             COALESCE(SUM(distance), 0) as distance, COUNT(*) as count
      FROM activities WHERE ${J('gear_id', 'activities')} IS NOT NULL GROUP BY gid, month ORDER BY gid, month`)) {
      if (!monthly.has(r.gid)) monthly.set(r.gid, []);
      monthly.get(r.gid).push({ month: r.month, distance: r.distance, count: r.count });
    }
    const services = gearServices(db);
    return gearRows.map((g) => {
      const t = totals.get(g.id) || { count: 0, distance: 0, moving_time: 0, elevation: 0, first_used: null, last_used: null };
      return { ...g, activity_count: t.count, tracked_distance: t.distance, moving_time: t.moving_time,
        elevation: t.elevation, first_used: t.first_used, last_used: t.last_used, monthly: monthly.get(g.id) || [],
        services: services.get(g.id) || [] };
    });
  }

  /** Shared health statistics for all PMC ranges (computed once; compute_pmc recomputes per range). */
  _healthStats() {
    if (this._hs) return this._hs;
    const rows = this.db.all('SELECT date, hrv_ms, resting_hr, sleep_hours, steps FROM health_metrics ORDER BY date');
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const hrv = new Map(rows.filter((r) => r.hrv_ms).map((r) => [r.date, r.hrv_ms]));
    const rhr = new Map(rows.filter((r) => r.resting_hr).map((r) => [r.date, r.resting_hr]));
    const sleep = new Map(rows.filter((r) => r.sleep_hours).map((r) => [r.date, r.sleep_hours]));
    const steps = new Map(rows.filter((r) => r.steps).map((r) => [r.date, r.steps]));
    const hrvDates = [...hrv.keys()].sort();
    const hrvVals = hrvDates.map((d) => hrv.get(d));
    const baseline = new Map();
    hrvDates.forEach((ds, i) => {
      const w = hrvVals.slice(Math.max(0, i - 29), i + 1).sort((a, b) => a - b);
      baseline.set(ds, w[w.length >> 1]);
    });
    this._hs = { rows, byDate, hrv, rhr, sleep, steps, baseline };
    return this._hs;
  }

  pmc(days) {
    const m = this.m, hs = this._healthStats();
    const dailyTss = m.daily_all;
    const endDate = this.utcToday;
    let startDate = days > 0 ? addDays(endDate, -days) : null;
    const allDates = [...dailyTss.keys()].sort();
    let earliest;
    if (allDates.length) {
      const warmup = startDate ? addDays(startDate, -90) : allDates[0];
      earliest = allDates[0] < warmup ? allDates[0] : warmup;
    } else earliest = startDate ? addDays(startDate, -90) : addDays(endDate, -90);
    if (startDate === null) startDate = earliest;
    let ctl = 0, atl = 0;
    const R = { dates: [], tss: [], ctl: [], atl: [], tsb: [] };
    for (let d = earliest; d <= endDate; d = addDays(d, 1)) {
      const t = dailyTss.get(d) || 0;
      ctl += CTL_K * (t - ctl);
      atl += ATL_K * (t - atl);
      if (d >= startDate) {
        R.dates.push(d); R.tss.push(pyRound(t, 1)); R.ctl.push(pyRound(ctl, 1));
        R.atl.push(pyRound(atl, 1)); R.tsb.push(pyRound(ctl - atl, 1));
      }
    }
    const rolling = (map, window = 30) => {
      const ds = [...map.keys()].sort(), vs = ds.map((d) => map.get(d)), res = new Map();
      ds.forEach((d, i) => {
        const w = vs.slice(Math.max(0, i - window + 1), i + 1), n = w.length;
        if (n < 2) { res.set(d, [n === 1 ? w[0] : null, null]); return; }
        const mu = w.reduce((a, b) => a + b, 0) / n;
        const v = w.reduce((a, x) => a + (x - mu) ** 2, 0) / (n - 1);
        res.set(d, [pyRound(mu, 2), pyRound(Math.sqrt(v), 2)]);
      });
      return res;
    };
    const trend = (map, lastN = 90) => {
      const items = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-lastN);
      if (items.length < 14) return [null, null];
      const n = items.length, xs = items.map((_, i) => i), ys = items.map((x) => x[1]);
      const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
      const sxx = xs.reduce((a, x) => a + x * x, 0);
      let sxy = 0; for (let i = 0; i < n; i++) sxy += xs[i] * ys[i];
      const den = n * sxx - sx * sx;
      if (den === 0) return [null, null];
      const slope = (n * sxy - sx * sy) / den, inter = (sy - slope * sx) / n;
      let ssr = 0, sst = 0;
      for (let i = 0; i < n; i++) { ssr += (ys[i] - (slope * xs[i] + inter)) ** 2; sst += (ys[i] - sy / n) ** 2; }
      return [pyRound(slope, 4), pyRound(sst > 0 ? 1 - ssr / sst : 0, 3)];
    };
    const pearson = (xs, ys) => {
      const n = xs.length;
      if (n < 10) return null;
      const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
      let num = 0, dx = 0, dy = 0;
      for (let i = 0; i < n; i++) num += (xs[i] - mx) * (ys[i] - my);
      for (const x of xs) dx += (x - mx) ** 2;
      for (const y of ys) dy += (y - my) ** 2;
      dx = Math.sqrt(dx); dy = Math.sqrt(dy);
      return dx * dy > 0 ? pyRound(num / (dx * dy), 3) : null;
    };
    const readiness = new Map();
    const res = { hrv: [], rhr: [], sleep: [], readiness: [] };
    for (const ds of R.dates) {
      const h = hs.byDate.get(ds) || {};
      const hrv = h.hrv_ms ?? null, rhr = h.resting_hr ?? null, slp = h.sleep_hours ?? null;
      res.hrv.push(hrv); res.rhr.push(rhr); res.sleep.push(slp);
      let rd = null;
      const b = hs.baseline.get(ds);
      if (hrv && b !== undefined && b > 0) {
        const hrvScore = Math.min(100, Math.max(0, 50 + (hrv - b) / b * 150));
        const sleepScore = slp ? Math.min(100, Math.max(0, (slp || 0) / 8 * 100)) : 50;
        rd = pyRound(hrvScore * 0.6 + sleepScore * 0.4, 1);
        readiness.set(ds, rd);
      }
      res.readiness.push(rd);
    }
    const band = (roll) => [R.dates.map((d) => (roll.get(d) || [null, null])[0]), R.dates.map((d) => (roll.get(d) || [null, null])[1])];
    if (!this._rollCache) this._rollCache = { hrv: rolling(hs.hrv), rhr: rolling(hs.rhr) };
    const [hrvMean, hrvStd] = band(this._rollCache.hrv);
    const [rhrMean, rhrStd] = band(this._rollCache.rhr);
    const [readMean, readStd] = band(rolling(readiness));
    const [hs1, hr1] = trend(hs.hrv), [rs1, rr1] = trend(hs.rhr), [ds1, dr1] = trend(readiness);
    const pairs = (a, b) => [...a.keys()].filter((d) => b.has(d)).map((d) => [a.get(d), b.get(d)]);
    const cHR = pairs(hs.hrv, hs.rhr), cHS = pairs(hs.hrv, hs.sleep), cRS = pairs(hs.rhr, hs.sleep), cHSt = pairs(hs.hrv, hs.steps);
    const lag = [];
    for (const d of [...dailyTss.keys()].sort()) { const nd = addDays(d, 1); if (hs.hrv.has(nd)) lag.push([dailyTss.get(d), hs.hrv.get(nd)]); }
    const P = (arr) => pearson(arr.map((x) => x[0]), arr.map((x) => x[1]));
    return {
      ftp: m.ftp, dates: R.dates, tss: R.tss, ctl: R.ctl, atl: R.atl, tsb: R.tsb,
      hrv: res.hrv, rhr: res.rhr, sleep: res.sleep, readiness: res.readiness,
      hrv_mean: hrvMean, hrv_std: hrvStd, rhr_mean: rhrMean, rhr_std: rhrStd, read_mean: readMean, read_std: readStd,
      hrv_trend: { slope: hs1, r2: hr1 }, rhr_trend: { slope: rs1, r2: rr1 }, read_trend: { slope: ds1, r2: dr1 },
      correlations: {
        hrv_rhr: P(cHR), hrv_sleep: P(cHS), rhr_sleep: P(cRS), hrv_steps: P(cHSt), tss_lag1_hrv: P(lag),
        n_hrv_rhr: cHR.length, n_hrv_sleep: cHS.length, n_rhr_sleep: cRS.length, n_hrv_steps: cHSt.length, n_tss_hrv: lag.length,
      },
    };
  }

  healthMetrics(days = 730) {
    const cols = this.db.columns('health_metrics');
    const extra = ['vo2max', 'weight_kg'].filter((c) => cols.has(c)).map((c) => `, ${c}`).join('');
    const sleep = SLEEP_KEYS.filter((c) => cols.has(c));
    const rows = this.db.all(`SELECT date, hrv_ms, resting_hr, sleep_hours, steps${extra}${sleep.map((c) => `, ${c}`).join('')} FROM health_metrics
        WHERE date >= date(?, ?) ORDER BY date`, this.utcToday, `-${days} days`);
    if (!sleep.length) return rows;
    // Sleep detail (B57): a key appears only on nights that have a value, so days without a watch stay as before.
    const dev = wristTempDeviations(rows);
    return rows.map((r) => {
      const o = {};
      for (const [k, v] of Object.entries(r)) if (v !== null || !SLEEP_KEYS.includes(k)) o[k] = v;
      if (dev.has(r.date)) o.wrist_temp_dev_c = dev.get(r.date);
      return o;
    });
  }

  /** Everything export_static.main() builds. Returns {static, app: {name: string}}. */
  build(coachEngineSrc) {
    const exportedAt = pyIsoNow(this.now);
    const status = this.status();
    const activities = this.activities();
    const powerCurve = this.powerCurve();
    const { data: power, filled } = buildPower(this.db, { today: this.localToday, envWeight: this.opts.envWeight || null });
    this.log.push(`${power.activities.length} rides with a power curve (${filled} computed now)`);
    const analytics = this.analytics();
    const coach = this.coach(analytics);
    coach.durab = coachDurability(power);          // B78: durability summary for the engine (model.durability)
    coach.peaks = coachPeaks(power);               // session formats: 90-day bests (1, 5, 20 min) for the limiter
    const gear = this.gear();
    const tracks = this.tracks();
    const [trackCountries, centroids] = this.trackCountries();
    const vo2 = computeVo2max(this.db, this.utcToday, this.opts.envWeight || null);
    const pmc = {};
    for (const d of PMC_DAYS) pmc[d] = this.pmc(d);
    const staticData = {
      status, activities, power_curve: powerCurve, power, analytics, coach, gear, pmc, vo2, tracks,
      track_countries: trackCountries, country_centroids: centroids, exported_at: exportedAt,
      map_key: this.opts.mapKey || '',
    };
    staticData.excluded = excludedList(this.db);
    // ── app files (build_app_files) ──
    const keep = ['id', 'name', 'sport_type', 'start_date_local', 'distance', 'moving_time',
      'total_elevation_gain', 'average_heartrate', 'average_watts', 'tss', 'commute', 'trainer', 'kudos_count'];
    const acts = activities.map((a) => {
      const o = {};
      for (const k of keep) o[k] = a[k] === undefined ? null : a[k];
      for (const k of ['distance', 'total_elevation_gain', 'average_heartrate', 'average_watts']) if (o[k] != null) o[k] = pyRound(o[k], 1);
      if (a.excl) o.excl = a.excl;            // B83: 'metrics' = ignored for FTP / curve / peaks
      if (a.suspect) o.suspect = true;        // B83: "maybe not you" hint
      return o;
    });
    const excluded = excludedList(this.db);   // B83: kept out of everything ("not mine" or by rule); the UI offers "Include again"
    const p = pmc[365] || {};
    const health = this.healthMetrics();
    const summary = {
      version: 1, exported_at: exportedAt, last_sync: status.last_sync, activity_count: status.count,
      ftp: coach.ftp, max_hr: coach.max_hr, lthr: coach.lthr, lthr_method: coach.lthr_method,
      pmc: { dates: p.dates, tss: p.tss, ctl: p.ctl, atl: p.atl, tsb: p.tsb },
      health, health_until: health.length ? health[health.length - 1].date : null, vo2,
      sync: this.syncHealth(), excluded,
      gear: gear.map((g) => { const o = { ...g }; delete o.monthly; delete o.raw_json; return o; }),
    };
    return {
      static: staticData,
      app: {
        'summary.json': JSON.stringify(summary),
        'coach.json': JSON.stringify(coach),
        'activities.json': JSON.stringify(acts),
        'tracks.json': JSON.stringify(tracks),
        'power.json': JSON.stringify(power),
        'coach_engine.js': coachEngineSrc,
      },
      info: { activities: activities.length, ftp: coach.ftp, lthr: coach.lthr, lthr_method: coach.lthr_method,
        ctl: coach.series.length ? coach.series[coach.series.length - 1].ctl : null, log: this.log },
    };
  }
}
