// FIT messages → activity rows — port of fit_import.py section 2 (build_activities).
import { pyRound } from '../util.js';
import { FitError } from './decode.js';
import * as P from './profile.js';
import { bestAvgPower, computeNp, POWER_DURATIONS } from '../strava.js';

export const FIT_EPOCH = 631065600;
const INTERP_MAX = 30, MIN_DURATION = 60, MAX_UNREAD = 0.10;
export const DEFAULT_TZ = 'Europe/Berlin';

const fitDt = (ts) => (ts === null || ts === undefined || ts < 0x10000000 ? null : (FIT_EPOCH + ts) * 1000);
export const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const semi = (v) => (v !== null && v !== undefined ? v * (180.0 / 2 ** 31) : null);
const truthy = (v) => !(v === null || v === undefined || v === 0 || v === '' || v === false);
const or = (...vs) => { for (const v of vs) if (truthy(v)) return v; return vs[vs.length - 1]; };

const SUB_RULES = {
  'cycling|indoor_cycling': ['VirtualRide', 1, 0], 'cycling|virtual_activity': ['VirtualRide', 1, 0], 'cycling|spin': ['VirtualRide', 1, 0],
  'cycling|mountain': ['MountainBikeRide', 0, 0], 'cycling|downhill': ['MountainBikeRide', 0, 0], 'cycling|bmx': ['MountainBikeRide', 0, 0],
  'cycling|gravel_cycling': ['GravelRide', 0, 0], 'cycling|cyclocross': ['GravelRide', 0, 0], 'cycling|e_bike_mountain': ['EMountainBikeRide', 0, 0],
  'cycling|e_bike_fitness': ['EBikeRide', 0, 0], 'cycling|hand_cycling': ['Handcycle', 0, 0], 'cycling|indoor_hand_cycling': ['Handcycle', 1, 0],
  'cycling|commuting': ['Ride', 0, 1], 'e_biking|e_bike_mountain': ['EMountainBikeRide', 0, 0], 'running|trail': ['TrailRun', 0, 0],
  'running|treadmill': ['Run', 1, 0], 'running|indoor_running': ['Run', 1, 0], 'running|virtual_activity': ['VirtualRun', 1, 0],
  'walking|indoor_walking': ['Walk', 1, 0], 'rowing|indoor_rowing': ['Rowing', 1, 0], 'rowing|virtual_activity': ['VirtualRow', 1, 0],
  'fitness_equipment|indoor_rowing': ['Rowing', 1, 0], 'fitness_equipment|indoor_cycling': ['VirtualRide', 1, 0],
  'fitness_equipment|treadmill': ['Run', 1, 0], 'fitness_equipment|elliptical': ['Elliptical', 1, 0],
  'fitness_equipment|stair_climbing': ['StairStepper', 1, 0], 'fitness_equipment|indoor_skiing': ['NordicSki', 1, 0],
  'fitness_equipment|strength_training': ['WeightTraining', 1, 0], 'training|strength_training': ['WeightTraining', 0, 0],
  'training|yoga': ['Yoga', 0, 0], 'training|pilates': ['Pilates', 0, 0], 'training|hiit': ['HighIntensityIntervalTraining', 0, 0],
  'cross_country_skiing|backcountry': ['BackcountrySki', 0, 0], 'alpine_skiing|backcountry': ['BackcountrySki', 0, 0],
  'racket|padel': ['Padel', 0, 0], 'racket|pickleball': ['Pickleball', 0, 0], 'racket|badminton': ['Badminton', 0, 0],
  'racket|squash': ['Squash', 0, 0], 'racket|table_tennis': ['TableTennis', 0, 0], 'racket|racquetball': ['Racquetball', 0, 0],
};
const SPORT_RULES = {
  cycling: 'Ride', e_biking: 'EBikeRide', running: 'Run', walking: 'Walk', hiking: 'Hike', mountaineering: 'Hike', swimming: 'Swim',
  rowing: 'Rowing', cross_country_skiing: 'NordicSki', alpine_skiing: 'AlpineSki', snowboarding: 'Snowboard', paddling: 'Canoeing',
  kayaking: 'Kayaking', stand_up_paddleboarding: 'StandUpPaddling', inline_skating: 'InlineSkate', rock_climbing: 'RockClimbing',
  snowshoeing: 'Snowshoe', ice_skating: 'IceSkate', surfing: 'Surfing', windsurfing: 'Windsurf', kitesurfing: 'Kitesurf',
  sailing: 'Sail', golf: 'Golf', soccer: 'Soccer', tennis: 'Tennis', hiit: 'HighIntensityIntervalTraining', training: 'Workout',
  fitness_equipment: 'Workout', wheelchair_push_walk: 'Wheelchair', wheelchair_push_run: 'Wheelchair', floor_climbing: 'StairStepper',
};

export function mapSport(sportNum, subNum) {
  const sport = sportNum !== null && sportNum !== undefined ? P.SPORT[sportNum] ?? 'generic' : 'generic';
  const sub = subNum !== null && subNum !== undefined ? P.SUB_SPORT[subNum] ?? 'generic' : 'generic';
  const r = SUB_RULES[`${sport}|${sub}`];
  if (r) return [...r, sport, sub];
  const trainer = ['treadmill', 'indoor_cycling', 'indoor_rowing', 'virtual_activity', 'indoor_running', 'indoor_walking'].includes(sub) ? 1 : 0;
  return [SPORT_RULES[sport] ?? 'Workout', trainer, 0, sport, sub];
}

const BRAND = { garmin: 'Garmin', wahoo_fitness: 'Wahoo', hammerhead: 'Hammerhead Karoo', zwift: 'Zwift', mywhoosh: 'MyWhoosh',
  coros: 'COROS', suunto: 'Suunto', stryd: 'Stryd', strava: 'Strava App', sigmasport: 'Sigma', bryton: 'Bryton',
  trainer_road: 'TrainerRoad', the_sufferfest: 'Wahoo SYSTM', tacx: 'Tacx', development: 'FIT', dynastream: 'Garmin',
  dynastream_oem: 'Garmin', concept2: 'Concept2', wattbike: 'Wattbike', elite: 'Elite', magene: 'Magene', igpsport: 'iGPSPORT',
  lezyne: 'Lezyne', polar_electro: 'Polar', RGT_cycling: 'RGT' };
const WAHOO_PRODUCT = { 28: 'ELEMNT', 31: 'ELEMNT BOLT' };
const BIKE_DEVICE = /\b(Edge|ELEMNT|Karoo|Zwift|MyWhoosh|Bryton|Lezyne|iGPSPORT|Magene|Sigma)\b/i;
const pyTitle = (s) => s.replace(/[A-Za-z]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
const capitalize = (t) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();

function prettyProduct(s) {
  return s.replace(/([a-z])(\d)/g, '$1 $2').replaceAll('_', ' ').split(/\s+/).filter(Boolean).map((t) => {
    if (t === 'fr') return 'Forerunner';
    if (['hr', 'lte', 'xt', 'gps'].includes(t)) return t.toUpperCase();
    if (/\d/.test(t)) return t.toUpperCase();
    if (t === 'fenix' || t === 'epix') return t;
    return capitalize(t);
  }).join(' ');
}

export function deviceName(manufacturer, product, productName = null) {
  const man = manufacturer !== null && manufacturer !== undefined ? P.MANUFACTURER[manufacturer] ?? null : null;
  const brand = BRAND[man] || (man ? pyTitle(man.replaceAll('_', ' ')) : null);
  if (productName) {
    if (brand === null || productName.toLowerCase().includes(brand.split(/\s+/)[0].toLowerCase())) return productName;
    return `${brand} ${productName}`;
  }
  if (['garmin', 'dynastream', 'dynastream_oem'].includes(man) && P.GARMIN_PRODUCT[product] !== undefined) return `Garmin ${prettyProduct(P.GARMIN_PRODUCT[product])}`;
  if (man === 'wahoo_fitness' && WAHOO_PRODUCT[product]) return `Wahoo ${WAHOO_PRODUCT[product]}`;
  if (['zwift', 'mywhoosh', 'strava', 'development', 'trainer_road', 'the_sufferfest'].includes(man)) return brand;
  if (brand) return product !== null && product !== undefined ? `${brand} #${product}` : brand;
  return null;
}

function timerIntervals(events, t0, t1) {
  const ev = events.filter((e) => e.event === 0 && e.timestamp != null && [0, 1, 4, 8, 9].includes(e.event_type))
    .map((e) => [e.timestamp, e.event_type]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (!ev.length) return [[t0, t1]];
  const out = [];
  let since = ev[0][1] !== 0 ? t0 : null;
  for (const [ts, typ] of ev) {
    if (typ === 0 && since === null) since = ts;
    else if (typ !== 0 && since !== null) { if (ts > since) out.push([since, ts]); since = null; }
  }
  if (since !== null && t1 > since) out.push([since, t1]);
  return out.length ? out : [[t0, t1]];
}

export function resample(records, intervals, interpMax = INTERP_MAX) {
  const recs = records.filter((r) => r.timestamp != null);
  const set = new Set();
  for (const [a, b] of intervals) {
    let prev = null;
    for (const r of recs) {
      const ts = r.timestamp;
      if (ts < a || ts > b) continue;
      if (prev === null) set.add(ts);
      else if (ts > prev) {
        if (ts - prev <= interpMax) for (let s = prev + 1; s <= ts; s++) set.add(s);
        else set.add(ts);
      }
      prev = prev === null || ts > prev ? ts : prev;
    }
  }
  const secs = [...set].sort((x, y) => x - y);
  const chans = {};
  for (const ch of ['power', 'heart_rate', 'speed', 'cadence', 'altitude', 'distance']) {
    const pts = new Map();
    for (const r of recs) if (r[ch] !== null && r[ch] !== undefined) pts.set(r.timestamp, r[ch]);
    if (!pts.size) continue;
    const keys = [...pts.keys()].sort((x, y) => x - y);
    const out = [];
    let j = 0;
    for (const s of secs) {
      while (j < keys.length && keys[j] < s) j++;
      if (j < keys.length && keys[j] === s) { out.push(pts.get(s)); continue; }
      const lo = j > 0 ? keys[j - 1] : null, hi = j < keys.length ? keys[j] : null;
      if (lo !== null && hi !== null && hi - lo <= interpMax) out.push(pts.get(lo) + (pts.get(hi) - pts.get(lo)) * ((s - lo) / (hi - lo)));
      else out.push(ch === 'power' ? 0 : null);
    }
    chans[ch] = out;
  }
  return [secs, chans];
}

export function elevGain(alts, threshold = 2.0) {
  let gain = 0.0, ref = null;
  for (const a of alts) {
    if (a === null) continue;
    if (ref === null) ref = a;
    else if (a >= ref + threshold) { gain += a - ref; ref = a; }
    else if (a <= ref - threshold) ref = a;
  }
  return gain;
}
export function haversine(p, q) {
  const r = (x) => x * Math.PI / 180;
  const [la1, lo1, la2, lo2] = [r(p[0]), r(p[1]), r(q[0]), r(q[1])];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
export function encodePolyline(points) {
  let out = '', pl = 0, po = 0;
  for (const [lat, lon] of points) {
    const a = pyRound(lat * 1e5), b = pyRound(lon * 1e5);
    for (let v of [a - pl, b - po]) {
      v = v < 0 ? ~(v << 1) : v << 1;
      while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
      out += String.fromCharCode(v + 63);
    }
    pl = a; po = b;
  }
  return out;
}
export function simplify(points, maxN = 600) {
  if (points.length <= maxN) return points;
  const step = points.length / maxN, out = [];
  for (let i = 0; i < maxN; i++) out.push(points[Math.trunc(i * step)]);
  out.push(points[points.length - 1]);
  return out;
}

/** Negative id < 2^52 in magnitude (exact in JS), never 0 — same as fit_import.stable_id. */
export async function stableId(key) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(key)));
  let v = 0n;
  for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(h[i]);
  v &= (1n << 52n) - 1n;
  return -Number(v || 1n);
}

export function tzOffsetSeconds(ms, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => Number(p.find((x) => x.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 1000);
}
export const gmt = (off) => `(GMT${off >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(off) / 3600)).padStart(2, '0')}:${String(Math.floor((Math.abs(off) % 3600) / 60)).padStart(2, '0')})`;
function localOffset(msgs, startMs) {
  for (const a of msgs.activity) {
    const lt = a.local_timestamp, ts = a.timestamp;
    if (lt && ts && Math.abs(lt - ts) <= 16 * 3600) {
      const off = pyRound((lt - ts) / 900.0) * 900;
      return [off, gmt(off)];
    }
  }
  try { const off = tzOffsetSeconds(startMs, DEFAULT_TZ); return [off, `${gmt(off)} ${DEFAULT_TZ}`]; } catch { return [0, '(GMT+00:00) UTC']; }
}
export function defaultName(sportType, localMs, platform, wkt) {
  if (platform && wkt) return `${platform} - ${wkt}`;
  const h = new Date(localMs).getUTCHours();
  const part = h < 5 ? 'Night' : h < 11 ? 'Morning' : h < 13 ? 'Lunch' : h < 17 ? 'Afternoon' : h < 21 ? 'Evening' : 'Night';
  const label = { VirtualRide: 'Virtual Ride', EBikeRide: 'E-Bike Ride', GravelRide: 'Gravel Ride', MountainBikeRide: 'Mountain Bike Ride',
    TrailRun: 'Trail Run', WeightTraining: 'Weight Training' }[sportType] ?? sportType;
  return `${part} ${label}`;
}
export const maxOf = (arr) => arr.reduce((a, b) => (b > a ? b : a), arr[0]);

/** One {row, raw, watts, np, efforts, session_index} per non-transition session. */
export async function buildActivities(fit, fileName, fileSha1, allowPartial = false) {
  const m = fit.messages;
  if ((fit.unread_share || 0) > MAX_UNREAD && !allowPartial) {
    throw new FitError(`corrupt file: ${pyRound(fit.unread_share * 100)}% could not be read (${fit.warnings.length ? fit.warnings[fit.warnings.length - 1] : '?'}); use --allow-partial to import what is readable`);
  }
  const fid = m.file_id[0] || {};
  const ftype = fid.type;
  if (ftype !== undefined && ftype !== null && ftype !== 4) throw new FitError(`not an activity file (file type ${P.FILE_TYPE[ftype] ?? ftype})`);
  const records = m.record.filter((r) => r.timestamp != null && fitDt(r.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  if (!records.length && !m.session.length) throw new FitError('no records and no session in file');
  let sessions = m.session.filter((s) => s.sport !== 3);
  let synthetic = false;
  if (!sessions.length) {
    if (!records.length) throw new FitError('no session and no records');
    const sp = m.sport[0] || {};
    sessions = [{ start_time: records[0].timestamp, timestamp: records[records.length - 1].timestamp, sport: sp.sport ?? null, sub_sport: sp.sub_sport ?? null }];
    synthetic = true;
  }
  const man = fid.manufacturer ?? null, prod = fid.product ?? null;
  let dev = deviceName(man, prod, fid.product_name ?? null);
  if (dev === null) {
    for (const d of m.device_info) {
      if (d.device_index === 0 && d.manufacturer != null) { dev = deviceName(d.manufacturer, d.product ?? null, d.product_name ?? null); break; }
    }
  }
  if (synthetic && sessions[0].sport == null && dev && BIKE_DEVICE.test(dev)) sessions[0].sport = 2;
  const manName = man !== null ? P.MANUFACTURER[man] ?? null : null;
  const platform = { zwift: 'Zwift', mywhoosh: 'MyWhoosh' }[manName] ?? null;
  const wkt = (m.workout.find((w) => w.wkt_name) || {}).wkt_name ?? null;
  const sensors = [];
  let powerSource = null;
  const seen = new Set();
  for (const d of m.device_info) {
    const dtype = [0, 1].includes(d.source_type) ? P.ANTPLUS_DEVICE_TYPE[d.device_type] ?? null : null;
    const key = JSON.stringify([d.manufacturer ?? null, d.product ?? null, d.serial_number ?? null, dtype]);
    if (d.device_index === 0 || seen.has(key)) continue;
    seen.add(key);
    if (dtype || d.manufacturer) sensors.push({ type: dtype, manufacturer: d.manufacturer != null ? P.MANUFACTURER[d.manufacturer] ?? null : null, product: d.product_name || (d.product ?? null) });
    if (dtype === 'bike_power') powerSource = 'power_meter';
    else if (dtype === 'fitness_equipment' && powerSource === null) powerSource = 'smart_trainer';
  }
  const serial = fid.serial_number ?? null, created = fid.time_created ?? null;
  const pyStr = (v) => (v === null ? 'None' : String(v));
  const baseKey = truthy(serial) || truthy(created) ? `fit:${pyStr(serial)}:${pyStr(created)}` : `fitsha:${fileSha1}`;

  const out = [];
  const multi = sessions.length > 1;
  for (let idx = 0; idx < sessions.length; idx++) {
    const s = sessions[idx];
    const tStart = s.start_time || (records.length ? records[0].timestamp : null);
    if (tStart == null || !fitDt(tStart)) continue;
    let tEnd = s.timestamp ?? null;
    if (truthy(s.total_elapsed_time)) tEnd = Math.max(tEnd || 0, Math.trunc(tStart + s.total_elapsed_time));
    let recs;
    if (multi) recs = records.filter((r) => tStart <= r.timestamp && r.timestamp <= (tEnd || tStart));
    else { recs = records.filter((r) => r.timestamp >= tStart - 5); if (!recs.length) recs = records; }
    if (!tEnd) tEnd = recs.length ? recs[recs.length - 1].timestamp : tStart;
    const events = m.event.filter((e) => e.timestamp != null && tStart - 1 <= e.timestamp && e.timestamp <= tEnd + 1);
    const intervals = timerIntervals(events, tStart, tEnd);
    const [secs, ch] = resample(recs, intervals);
    let [sportType, trainer, commute, fsport, fsub] = mapSport(s.sport ?? null, s.sub_sport ?? null);
    const hasGps = recs.some((r) => r.lat != null);
    if (fsport === 'cycling' && !hasGps && !trainer && !((s.total_distance || 0) > 100)) trainer = 1;
    const elapsed = Math.trunc(pyRound(or(s.total_elapsed_time, tEnd - tStart)));
    const timer = s.total_timer_time ?? null;
    if (elapsed < MIN_DURATION && (!truthy(timer) || timer < MIN_DURATION)) continue;
    let spd = ch.speed, pw = ch.power, cad = ch.cadence;
    if (recs.some((r) => r.enhanced_speed != null)) {
      const [, ch2] = resample(recs.map((r) => ({ timestamp: r.timestamp, speed: r.enhanced_speed ?? null })), intervals);
      spd = ch2.speed || spd;
    }
    let moving;
    if (secs.length && (spd || pw || cad)) {
      moving = 0;
      for (let i = 0; i < secs.length; i++) {
        if ((spd && (spd[i] || 0) >= 0.5) || (pw && (pw[i] || 0) > 0)
          || (cad && (cad[i] || 0) > 0 && (fsport === 'cycling' || fsport === 'e_biking'))) moving++;
      }
    } else moving = Math.trunc(pyRound(or(timer, elapsed)));
    if (truthy(timer)) moving = Math.min(moving, Math.trunc(pyRound(timer)));
    moving = moving || Math.trunc(pyRound(or(timer, elapsed)));

    let dist = s.total_distance ?? null;
    if (dist === null) {
      const ds = recs.filter((r) => r.distance != null).map((r) => r.distance);
      dist = ds.length > 1 ? ds[ds.length - 1] - ds[0] : null;
    }
    const pts = recs.filter((r) => r.lat != null && r.lon != null && Math.abs(r.lat) < 2 ** 30 && Math.abs(r.lon) < 2 ** 31)
      .map((r) => [semi(r.lat), semi(r.lon)]);
    if (dist === null && pts.length > 1) { dist = 0; for (let i = 1; i < pts.length; i++) dist += haversine(pts[i - 1], pts[i]); }
    const alts = recs.map((r) => ('enhanced_altitude' in r ? r.enhanced_altitude : r.altitude ?? null)).filter((a) => a !== null && a > -500 && a < 9000);
    let gain = s.total_ascent ?? null;
    if (gain === null && alts.length) gain = pyRound(elevGain(alts), 1);
    const hrs = recs.filter((r) => truthy(r.heart_rate)).map((r) => r.heart_rate);
    const avgHr = or(s.avg_heart_rate, hrs.length ? pyRound(hrs.reduce((a, b) => a + b, 0) / hrs.length, 1) : null);
    const maxHr = or(s.max_heart_rate, hrs.length ? maxOf(hrs) : null);
    let maxSpeed = or(s.enhanced_max_speed, s.max_speed ?? null);
    if (maxSpeed == null && spd) maxSpeed = spd.reduce((a, v) => Math.max(a, v || 0), 0) || null;
    const avgSpeed = truthy(dist) && truthy(moving) ? dist / moving : or(s.enhanced_avg_speed, s.avg_speed ?? null);
    const cads = recs.filter((r) => truthy(r.cadence)).map((r) => r.cadence);
    const avgCad = or(s.avg_cadence, cads.length ? pyRound(cads.reduce((a, b) => a + b, 0) / cads.length, 1) : null);
    let watts = pw ? pw.map((v) => pyRound(v || 0)) : [];
    const hasPower = watts.some((v) => v > 0);
    if (!hasPower) watts = [];
    const avgW = watts.length ? pyRound(watts.reduce((a, b) => a + b, 0) / watts.length, 1) : null;
    const pws = recs.filter((r) => r.power != null).map((r) => r.power);
    const maxW = (pws.length ? maxOf(pws) : 0) || null;
    const npW = watts.length ? computeNp(watts) : null;
    const efforts = {};
    if (watts.length) for (const d of POWER_DURATIONS) { const w = bestAvgPower(watts, d); if (w !== null) efforts[d] = w; }
    const kj = truthy(s.total_work) ? pyRound(s.total_work / 1000, 1) : watts.length ? pyRound(watts.reduce((a, b) => a + b, 0) / 1000, 1) : null;
    const startMs = fitDt(tStart);
    const [off, tzlabel] = localOffset(m, startMs);
    const localMs = startMs + off * 1000;
    const aid = await stableId(baseKey + (multi ? `:${idx}` : ''));
    let name = defaultName(sportType, localMs, platform, wkt);
    if (multi) name += ` (${idx + 1}/${sessions.length})`;
    const poly = pts.length ? encodePolyline(simplify(pts)) : '';
    const warnings = [...fit.warnings];
    if (synthetic) warnings.push('no session message: summary computed from records');
    const row = {
      id: aid, name, sport_type: sportType, start_date: iso(startMs), start_date_local: iso(localMs),
      distance: dist !== null ? pyRound(dist, 1) : null, moving_time: moving, elapsed_time: elapsed,
      total_elevation_gain: gain !== null ? pyRound(gain, 1) : null,
      average_speed: truthy(avgSpeed) ? pyRound(avgSpeed, 3) : null, max_speed: truthy(maxSpeed) ? pyRound(maxSpeed, 3) : null,
      average_heartrate: avgHr ?? null, max_heartrate: truthy(maxHr) ? maxHr : null,
      average_watts: avgW, max_watts: maxW && hasPower ? maxW : null, weighted_avg_watts: npW, average_cadence: avgCad ?? null,
      calories: s.total_calories ?? null, kudos_count: 0, suffer_score: null, achievement_count: 0, pr_count: 0,
      trainer, commute, description: null,
    };
    const raw = {};
    for (const k of ['id', 'name', 'sport_type', 'start_date', 'start_date_local', 'distance', 'moving_time', 'elapsed_time',
      'total_elevation_gain', 'average_speed', 'max_speed', 'average_heartrate', 'max_heartrate', 'average_cadence',
      'average_watts', 'max_watts', 'calories']) raw[k] = row[k];
    Object.assign(raw, {
      source: 'fit', type: sportType, timezone: tzlabel, utc_offset: off, trainer: !!trainer, commute: !!commute, manual: false,
      device_name: dev, external_id: fileName, has_heartrate: !!(hrs.length || truthy(avgHr)), device_watts: hasPower,
      weighted_average_watts: npW, kilojoules: kj,
      start_latlng: pts.length ? [...pts[0]] : [], end_latlng: pts.length ? [...pts[pts.length - 1]] : [],
      elev_high: alts.length ? maxOf(alts) : null, elev_low: alts.length ? alts.reduce((a, b) => (b < a ? b : a), alts[0]) : null,
      map: poly ? { summary_polyline: poly } : {},
      fit: { file_sha1: fileSha1, file_name: fileName, manufacturer: manName || man, product: prod, serial_number: serial,
        time_created: fitDt(created) ? iso(fitDt(created)) : null, sport: fsport, sub_sport: fsub, session_index: idx,
        num_sessions: sessions.length, power_source: hasPower ? powerSource : null, device_np: s.normalized_power ?? null,
        device_avg_power: s.avg_power ?? null, timer_time: timer, stream_seconds: secs.length,
        truncated: !!(fit.truncated || synthetic), warnings: warnings.slice(0, 10), sensors: sensors.slice(0, 12) },
    });
    out.push({ row, raw, watts, np: npW, efforts, session_index: idx });
  }
  if (!out.length) throw new FitError('no usable session (all shorter than 60 s or transitions)');
  return out;
}
