// Port of load_model.py (shared training-load model: FTP at date, power-calibrated LTHR,
// power TSS / hrTSS / duration estimate, commutes). Keep in step with the Python file.
import { J } from '../db.js';
import { addDays, bisectLeft, bisectRight, pyRound, sortedNum, truthy } from '../util.js';

export const BIKE = ['Ride', 'GravelRide', 'MountainBikeRide', 'VirtualRide'];
export const BIKE_PH = BIKE.map(() => '?').join(',');

/** Columns activity() needs, as SQL (raw_json fields pre-extracted). */
export const ACT_MODEL_COLS = `a.sport_type, a.start_date_local, a.moving_time, a.distance,
  a.average_heartrate, a.average_watts, a.commute,
  ${J('device_watts')} AS _dw, ${J('weighted_average_watts')} AS _wavg`;

export const LTHR_RANGE = [120, 210];
export const MODE_PREFS = ['auto', 'hr', 'power'];
export const TERMS_PREFS = ['expert', 'plain'];   // B65: engine-only setting
export const FOCUS_PREFS = ['performance', 'fitness', 'health'];   // B62: engine-only setting
export const STYLE_PREFS = ['balanced', 'polarised', 'sweetspot'];   // B80: engine-only settings
export const CRUNCH_PREFS = ['on', 'off'];
export const RHYTHM_PREFS = ['auto', '2+1', '3+1'];               // B81
export const SPORT_PREFS = ['cycling', 'running', 'both'];         // B85: sport mode
export const VENUE_PREFS = ['auto', 'indoor', 'outdoor'];                // B82: per weekday
export const RUNPACE_RANGE = [150, 600];                          // B85: run threshold pace override, seconds per km
/** B62 Coach module overrides: {id: boolean}, ids are short words (the engine ignores ids it does not know); null = invalid. */
export function cleanModules(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const out = {};
  for (const [k, v] of Object.entries(m).slice(0, 40)) if (/^[A-Za-z]{1,24}$/.test(k) && typeof v === 'boolean') out[k] = v;
  return out;
}

/** B82 indoor / outdoor per weekday: {"1".."7": 'auto'|'indoor'|'outdoor'}; unknown days and values are dropped, null = invalid. */
export function cleanVenue(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const out = {};
  for (const [k, v] of Object.entries(m)) if (/^[1-7]$/.test(k) && VENUE_PREFS.includes(v)) out[k] = v;
  return out;
}

/** B93 strength profile, same rules as _spClean in coach_engine.js and load_model.clean_strength: unknown keys and values dropped;
 *  null = not an object (invalid). where home|gym|both, gym bool, gymDays/days [1-7], equip (list), dbMax 1-80 kg, dbKind,
 *  kbKg up to 8 of 2-48 kg, minutes 15|30|45|60, focus (list), exp none|some|experienced, skip up to 40 ids [a-z0-9_]. */
export const STRENGTH_WHERE = ['home', 'gym', 'both'];
export const STRENGTH_EQUIP = ['mat', 'band', 'miniband', 'dumbbells', 'kettlebell', 'barbell', 'bench', 'pullup', 'swissball', 'trx', 'box', 'roller', 'rower', 'bodyweight'];
export const STRENGTH_FOCUS = ['core', 'strength', 'resilience', 'mobility', 'bone'];
export const STRENGTH_EXP = ['none', 'some', 'experienced'];
const STRENGTH_MIN = [15, 30, 45, 60];
const spDays = (v) => (Array.isArray(v) ? [...new Set(v.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b) : []);
const spKg = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.floor(v * 2 + 0.5) / 2 : null);
export function cleanStrength(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const pick = (v, L) => (L.includes(v) ? v : null);
  const list = (v, L) => (Array.isArray(v) ? L.filter((x) => v.includes(x)) : []);
  return {
    where: pick(p.where, STRENGTH_WHERE) || 'home', gym: p.gym === true, gymDays: spDays(p.gymDays),
    equip: list(p.equip, STRENGTH_EQUIP), dbMax: spKg(p.dbMax, 1, 80), dbKind: pick(p.dbKind, ['adjustable', 'fixed']),
    kbKg: Array.isArray(p.kbKg) ? [...new Set(p.kbKg.map((v) => spKg(v, 2, 48)).filter((v) => v != null))].sort((a, b) => a - b).slice(0, 8) : [],
    minutes: STRENGTH_MIN.includes(p.minutes) ? p.minutes : null, focus: list(p.focus, STRENGTH_FOCUS), exp: pick(p.exp, STRENGTH_EXP) || 'some',
    skip: Array.isArray(p.skip) ? [...new Set(p.skip.filter((x) => typeof x === 'string' && /^[a-z][a-z0-9_]{1,31}$/.test(x)))].slice(0, 40) : [],
    days: spDays(p.days),
  };
}

/** App settings sent as coach feedback: {type:'lthr', value: 120-210 | null} and
 *  {type:'hrmode', value:'auto'|'hr'|'power'}, {type:'terms', value:'expert'|'plain'},
 *  {type:'focus', value:'performance'|'fitness'|'health'}, {type:'style', value:'balanced'|'polarised'|'sweetspot'},
 *  {type:'crunch', value:'on'|'off'}, {type:'rhythm', value:'auto'|'2+1'|'3+1'}, {type:'sport', value:'cycling'|'running'|'both'},
 *  {type:'runpace', value: 150-600 s/km | null (automatic)}, {type:'venue', venue:{"1".."7": 'auto'|'indoor'|'outdoor'}}. Other types are not checked here. */
export function validSetting(e) {
  const t = e.type, v = e.value;
  if (t === 'lthr') return v === null || v === undefined
    || (typeof v === 'number' && v >= LTHR_RANGE[0] && v <= LTHR_RANGE[1]);
  if (t === 'hrmode') return MODE_PREFS.includes(v);
  if (t === 'terms') return TERMS_PREFS.includes(v);
  if (t === 'focus') return FOCUS_PREFS.includes(v);
  if (t === 'style') return STYLE_PREFS.includes(v);
  if (t === 'crunch') return CRUNCH_PREFS.includes(v);
  if (t === 'rhythm') return RHYTHM_PREFS.includes(v);
  if (t === 'sport') return SPORT_PREFS.includes(v);
  if (t === 'venue') return cleanVenue(e.venue) !== null;
  if (t === 'strength') return ('value' in e && v === null) || cleanStrength(e.strength) !== null;   // B93
  if (t === 'runpace') return v === null || v === undefined || (typeof v === 'number' && v >= RUNPACE_RANGE[0] && v <= RUNPACE_RANGE[1]);
  return true;
}

/** Newest valid 'lthr' / 'hrmode' entry from coach_feedback (load_model.feedback_settings). */
export function feedbackSettings(db) {
  const out = { lthr: null, hrmode: null };
  if (!db.hasTable('coach_feedback')) return out;
  for (const t of ['lthr', 'hrmode']) {
    for (const r of db.all('SELECT json FROM coach_feedback WHERE type=? ORDER BY created DESC', t)) {
      let e;
      try { e = JSON.parse(r.json); } catch { continue; }
      if (e && typeof e === 'object' && !Array.isArray(e) && validSetting(e)) {
        out[t] = t === 'lthr' ? { value: e.value ?? null } : e.value;
        break;
      }
    }
  }
  return out;
}

function median(v) {
  v = sortedNum(v);
  const n = v.length;
  return n % 2 ? v[n >> 1] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

// FTP estimate (B09). Keep in sync with load_model.py (parity test).
export const FTP_FACTORS = { 300: 0.72, 600: 0.85, 1200: 0.95, 1800: 0.98, 3600: 1.0 };   // FTP = best power x factor
const FTP_DECAY_START = 42, FTP_DECAY_WEEKLY = 0.01, FTP_DECAY_CAP = 0.10;
const FTP_QUALIFY = 0.95, FTP_BREAKTHROUGH_DAYS = 21, FTP_BREAKTHROUGH_GAIN = 1.02;
const ftpDecay = (age) => 1.0 - Math.min(FTP_DECAY_CAP, Math.max(0, age - FTP_DECAY_START) * FTP_DECAY_WEEKLY / 7);
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);

export class LoadModel {
  static LTHR_MIN_RIDES = 10;

  constructor(db, { ftpOverride = null, lthrOverride = null, today } = {}) {
    this.today = today;                                   // date.today() fallback (local date)
    const hrs = sortedNum(db.all(`SELECT max_heartrate FROM activities WHERE max_heartrate > 0
        AND id NOT IN (SELECT activity_id FROM hidden_activities)`)
      .map((r) => r.max_heartrate));
    this.max_hr = hrs.length ? Math.trunc(hrs[Math.trunc(hrs.length * 0.95)]) : 190;
    this.rest_hr = 50.0;
    if (db.hasTable('health_metrics')) {
      const rh = db.all('SELECT resting_hr FROM health_metrics WHERE resting_hr > 0 ORDER BY date DESC LIMIT 60')
        .map((r) => r.resting_hr);
      if (rh.length) this.rest_hr = sortedNum(rh)[rh.length >> 1];
    }
    this.lthr_default = pyRound(this.max_hr * 0.89);
    this.lthr = this.lthr_default;
    if (!ftpOverride && db.hasTable('config')) {           // manual FTP in config (like lthr_override)
      const row = db.one("SELECT value FROM config WHERE key='ftp_override'");
      if (row && row.value) {
        try { ftpOverride = JSON.parse(row.value); } catch { ftpOverride = row.value; }
      }
    }
    const fo = truthy(ftpOverride) ? Number(ftpOverride) : null;
    this.ftp_override = Number.isFinite(fo) && fo ? fo : null;

    this._p20 = [];          // [date, FTP estimate of the day's best effort], see FTP_FACTORS
    if (db.hasTable('power_efforts')) {
      const durs = Object.keys(FTP_FACTORS).map(Number);
      const best = new Map();
      for (const r of db.all(`
          SELECT substr(a.start_date_local, 1, 10) AS d, pe.duration AS dur, MAX(pe.watts) AS w
          FROM power_efforts pe JOIN activities a ON a.id = pe.activity_id
          WHERE pe.duration IN (${durs.map(() => '?').join(',')}) AND pe.watts > 0 AND a.sport_type IN (${BIKE_PH})
            AND a.id NOT IN (SELECT activity_id FROM power_ignored_activities)
          GROUP BY d, pe.duration`, ...durs, ...BIKE)) {
        best.set(r.d, Math.max(best.get(r.d) || 0, r.w * FTP_FACTORS[r.dur]));
      }
      this._p20 = [...best.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    }
    this._dates = this._p20.map((x) => x[0]);
    this._cache = new Map();
    this._infoCache = new Map();
    let last = db.one('SELECT MAX(start_date_local) AS m FROM activities')?.m;
    last = last ? last.slice(0, 10) : null;
    // "now" for the current estimate: today (so a pause without rides decays it), never before the last activity
    const ref = last ? (today && today > last ? today : last) : null;
    this.ftp_info = ref ? this.ftp_info_at(ref) : null;
    this.ftp = this.ftp_info ? this.ftp_info.ftp : null;

    const app = feedbackSettings(db).lthr;
    if (lthrOverride == null && app !== null) {
      lthrOverride = app.value;                           // set in the app; null = automatic
    } else if (lthrOverride == null && db.hasTable('config')) {
      const row = db.one("SELECT value FROM config WHERE key='lthr_override'");
      if (row && row.value) {
        try { lthrOverride = JSON.parse(row.value); } catch { lthrOverride = row.value; }
      }
    }
    const lo = truthy(lthrOverride) ? Number(lthrOverride) : null;
    this.lthr_override = Number.isFinite(lo) && lo ? lo : null;
    this._lthrReady = false;
    this._calibHrPoints(db);
    this._lthrCache = new Map();
    this._lthrReady = true;
    [this.lthr, this.lthr_method] = last ? this.lthr_at(last.slice(0, 10)) : [this.lthr_default, 'default'];
    // the calibrated value without any override ("Automatic" in the app settings)
    [this.lthr_auto, this.lthr_auto_method] = last ? this.lthr_calibrated(last.slice(0, 10)) : [this.lthr_default, 'default'];
  }

  _calibHrPoints(db) {
    const npJoin = db.hasTable('activity_metrics') ? 'LEFT JOIN activity_metrics m ON m.activity_id = a.id' : '';
    const npCol = npJoin ? 'm.np_watts' : 'NULL';
    this._lt_pts = []; this._hr_pts = [];
    const noPower = new Set(db.all('SELECT activity_id FROM power_ignored_activities').map((r) => r.activity_id));   // B83: exclude_metrics
    for (const r of db.iter(`
        SELECT a.id, ${ACT_MODEL_COLS}, a.max_heartrate, ${npCol} AS np_watts
        FROM activities a ${npJoin}
        WHERE a.start_date_local IS NOT NULL AND a.average_heartrate > 0
          AND a.sport_type IN (${BIKE_PH}) AND a.id NOT IN (SELECT activity_id FROM hidden_activities)
        ORDER BY a.start_date_local`, ...BIKE)) {
      const x = this.activity(r);
      const d = r.start_date_local.slice(0, 10), hr = r.average_heartrate, mt = r.moving_time || 0;
      if (x.method === 'power' && !noPower.has(r.id) && mt >= 1200 && x.IF && x.IF >= 0.3 && x.IF <= 1.3 && hr > this.rest_hr + 10) {
        this._lt_pts.push([d, this.rest_hr + (hr - this.rest_hr) / x.IF]);
      }
      if (!x.commute) this._hr_pts.push([d, hr, r.max_heartrate || 0, mt]);
    }
    this._lt_dates = this._lt_pts.map((p) => p[0]);
    this._hr_dates = this._hr_pts.map((p) => p[0]);
  }

  static _window(dates, endIso, days = 365) {
    const lo = addDays(endIso, -days);
    return [bisectRight(dates, lo), bisectRight(dates, endIso)];
  }

  lthr_power(d) {
    const N = LoadModel.LTHR_MIN_RIDES, pts = this._lt_pts;
    if (pts.length < N) return null;
    const [i, j] = LoadModel._window(this._lt_dates, d);
    if (j === 0 || this._lt_dates[0] > addDays(d, -90)) return null;
    const sel = j - i >= N ? pts.slice(i, j) : j >= N ? pts.slice(Math.max(0, j - N), j) : pts.slice(0, N);
    return median(sel.map((p) => p[1]));
  }

  lthr_hr_estimate(d) {
    const N = LoadModel.LTHR_MIN_RIDES, pts = this._hr_pts;
    if (pts.length < N) return null;
    const [i, j] = LoadModel._window(this._hr_dates, d);
    const sel = j - i >= N ? pts.slice(i, j) : j >= N ? pts.slice(Math.max(0, j - 3 * N), j) : pts.slice(0, 3 * N);
    const est = [];
    const mx = sortedNum(sel.filter((p) => p[2] > 0).map((p) => p[2]));
    if (mx.length >= N) est.push(0.89 * mx[Math.min(mx.length - 1, Math.trunc(mx.length * 0.95))]);
    const top = sortedNum(sel.filter((p) => p[3] >= 2400 && p[3] <= 5400).map((p) => p[1])).slice(-3);
    if (top.length === 3) est.push((top[0] + top[1] + top[2]) / 3);
    return est.length ? est.reduce((a, b) => a + b, 0) / est.length : null;
  }

  lthr_at(d) {
    if (this.lthr_override) return [pyRound(this.lthr_override), 'override'];
    return this.lthr_calibrated(d);
  }

  /** lthr_at without the override: 'power-calibrated' | 'hr-estimate' | 'default'. */
  lthr_calibrated(d) {
    if (!this._lthrCache.has(d)) {
      let v = this.lthr_power(d), how = 'power-calibrated';
      if (v == null) { v = this.lthr_hr_estimate(d); how = 'hr-estimate'; }
      if (v == null) { v = this.lthr_default; how = 'default'; }
      v = Math.min(Math.max(v, this.rest_hr + 30), this.max_hr);
      this._lthrCache.set(d, [pyRound(v), how]);
    }
    return this._lthrCache.get(d);
  }

  _efforts(endIso) {
    const lo = addDays(endIso, -365);
    return this._p20.slice(bisectLeft(this._dates, lo), bisectRight(this._dates, endIso));
  }

  /** Threshold estimate at date d and its confidence; see LoadModel.ftp_info_at in load_model.py. */
  ftp_info_at(d) {
    if (this.ftp_override) {
      return { ftp: this.ftp_override, raw: this.ftp_override, source: 'manual', confidence: 'manual',
               last_hard: null, age_days: null, hard_84d: 0, decay_pct: 0, breakthrough: null };
    }
    if (!this._p20.length) {
      return { ftp: null, raw: null, source: 'none', confidence: null,
               last_hard: null, age_days: null, hard_84d: 0, decay_pct: 0, breakthrough: null };
    }
    if (this._infoCache.has(d)) return this._infoCache.get(d);
    let eff = this._efforts(d);
    if (!eff.length) {     // nothing in the last year: the last year before the newest effort, aged from d
      const j = bisectRight(this._dates, d);
      eff = this._efforts(j > 0 ? this._dates[j - 1] : addDays(this._dates[0], 365));
    }
    const rows = eff.map(([ed, w]) => {
      const age = Math.max(0, dayDiff(d, ed));
      return { d: ed, age, est: w, wt: w * ftpDecay(age) };
    });
    const top = Math.max(...rows.map((r) => r.wt));
    const raw = Math.max(...rows.map((r) => r.est));
    const hard = rows.filter((r) => r.wt >= FTP_QUALIFY * top);
    let newest = hard[0];
    for (const r of hard) if (r.age < newest.age) newest = r;
    const n84 = hard.filter((r) => r.age <= 84).length;
    const confidence = newest.age <= 42 && n84 >= 2 ? 'high' : newest.age <= 84 ? 'medium' : 'low';
    let breakthrough = null;
    const recent = rows.filter((r) => r.age <= FTP_BREAKTHROUGH_DAYS), older = rows.filter((r) => r.age > FTP_BREAKTHROUGH_DAYS);
    if (recent.length && older.length) {
      const prior = Math.max(...older.map((r) => r.wt));
      let best = recent[0];
      for (const r of recent) if (r.wt > best.wt) best = r;
      if (best.wt > prior * FTP_BREAKTHROUGH_GAIN) breakthrough = { date: best.d, ftp: pyRound(best.wt, 1), prior: pyRound(prior, 1) };
    }
    const info = { ftp: pyRound(top, 1), raw: pyRound(raw, 1), source: 'auto', confidence,
                   last_hard: newest.d, age_days: newest.age, hard_84d: n84,
                   decay_pct: pyRound((1 - top / raw) * 100, 1), breakthrough };
    this._infoCache.set(d, info);
    return info;
  }

  ftp_at(d) { return this.ftp_info_at(d).ftp; }

  /** r: row with ACT_MODEL_COLS (+ np_watts). Returns {tss, method, IF, np, ftp, real_power, commute}. */
  activity(r) {
    const mt = r.moving_time || 0;
    const sport = r.sport_type || '';
    const hr = r.average_heartrate || 0;
    const dist = r.distance || 0;
    const realPower = BIKE.includes(sport) && truthy(r._dw) && (r.average_watts || 0) > 0;
    const commute = sport === 'EBikeRide' || truthy(r.commute)
      || (BIKE.includes(sport) && !realPower && mt < 40 * 60 && dist < 15000);
    const out = { tss: null, method: null, IF: null, np: null, ftp: null, real_power: realPower, commute };
    if (mt < 60) return out;
    const h = mt / 3600;
    const day = (r.start_date_local || '').slice(0, 10);
    const ftp = realPower ? this.ftp_at(day) : null;
    if (realPower && ftp) {
      const npW = r.np_watts || r._wavg || r.average_watts;
      const IF = npW / ftp;
      Object.assign(out, { tss: h * IF * IF * 100, method: 'power', IF, np: npW, ftp });
    } else if (hr > 0) {
      const lthr = this._lthrReady ? this.lthr_at(day || this.today)[0] : this.lthr;
      const ifh = Math.max(0.0, (hr - this.rest_hr) / Math.max(1.0, lthr - this.rest_hr));
      Object.assign(out, { tss: h * ifh * ifh * 100, method: 'hr', lthr });
    } else {
      Object.assign(out, { tss: h * (commute ? 20 : 40), method: 'est' });
    }
    return out;
  }

  /** [{date: tss}, {date: training tss without commutes}] over all visible activities. */
  daily(db) {
    const npJoin = db.hasTable('activity_metrics') ? 'LEFT JOIN activity_metrics m ON m.activity_id = a.id' : '';
    const npCol = npJoin ? 'm.np_watts' : 'NULL';
    const daily = new Map(), train = new Map();
    for (const r of db.iter(`
        SELECT ${ACT_MODEL_COLS}, ${npCol} AS np_watts
        FROM activities a ${npJoin}
        WHERE a.start_date_local IS NOT NULL
          AND a.id NOT IN (SELECT activity_id FROM hidden_activities)`)) {
      const x = this.activity(r);
      if (x.tss == null) continue;
      const d = r.start_date_local.slice(0, 10);
      daily.set(d, (daily.get(d) || 0) + x.tss);
      if (!x.commute) train.set(d, (train.get(d) || 0) + x.tss);
    }
    return [daily, train];
  }
}
