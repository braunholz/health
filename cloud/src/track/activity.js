// Parsed GPX / TCX track → the same activity record fit/activity.js produces (row + raw + watts + NP + efforts),
// so storeFit(), dedupe and the model treat all three alike (backlog B44).
import { pyRound } from '../util.js';
import { bestAvgPower, computeNp, POWER_DURATIONS } from '../strava.js';
import { DEFAULT_TZ, defaultName, elevGain, encodePolyline, gmt, haversine, iso, maxOf, resample, simplify, stableId, tzOffsetSeconds } from '../fit/activity.js';
import { TrackError } from './parse.js';

const MIN_DURATION = 60, MIN_GAP = 30, MOVING_SPEED = 0.5, MAX_SPEED = 45, WINDOW = 3;

// ── sport mapping ───────────────────────────────────────────────────────────────────────────────────
// keys: lower-case, letters and digits only. Values: Strava sport_type. Covers Strava's own names (activities.csv
// "Activity Type", GPX <type>), TCX Sport values and the usual GPX words.
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const SPORTS = {};
const add = (type, ...keys) => { SPORTS[norm(type)] = type; for (const k of keys) SPORTS[norm(k)] = type; };
add('Ride', 'cycling', 'biking', 'bike', 'road_biking', 'road cycling', '1');
add('VirtualRide', 'virtual cycling', 'indoor cycling', 'indoor_cycling', 'virtual_activity');
add('GravelRide', 'gravel cycling', 'gravel_cycling', 'cyclocross');
add('MountainBikeRide', 'mountain biking', 'mountain_biking', 'mtb', 'mountainbike');
add('EBikeRide', 'e biking', 'e_bike', 'ebiking'); add('EMountainBikeRide'); add('Handcycle'); add('Velomobile');
add('Run', 'running', 'jogging', 'treadmill', 'treadmill running', '9');
add('TrailRun', 'trail running'); add('VirtualRun');
add('Walk', 'walking'); add('Hike', 'hiking', 'mountaineering');
add('Swim', 'swimming', 'open water swimming', 'pool swimming'); add('Rowing', 'indoor rowing'); add('VirtualRow');
add('NordicSki', 'cross country skiing', 'cross_country_skiing'); add('AlpineSki', 'alpine skiing', 'downhill skiing'); add('BackcountrySki');
add('Snowboard', 'snowboarding'); add('Snowshoe', 'snowshoeing'); add('IceSkate', 'ice skating'); add('InlineSkate', 'inline skating');
add('RollerSki'); add('Canoeing', 'paddling'); add('Kayaking'); add('StandUpPaddling', 'stand up paddleboarding'); add('Surfing');
add('Kitesurf', 'kitesurfing'); add('Windsurf', 'windsurfing'); add('Sail', 'sailing'); add('Golf'); add('Soccer', 'football'); add('Tennis');
add('Elliptical'); add('StairStepper', 'stair stepper', 'stair-stepper'); add('WeightTraining', 'weight training', 'strength training');
add('Yoga'); add('Pilates'); add('Crossfit', 'CrossFit'); add('Workout', 'other', 'training'); add('Wheelchair');
add('HighIntensityIntervalTraining', 'hiit'); add('RockClimbing', 'rock climbing'); add('Skateboard');
add('Padel'); add('Pickleball'); add('Badminton'); add('Squash'); add('TableTennis', 'table tennis'); add('Racquetball');
const SPORT_FAMILY = (t) => (/Ride$|^Handcycle$|^Velomobile$/.test(t) ? 'cycling' : /Run$/.test(t) ? 'running' : t);

export const sportFromText = (s) => SPORTS[norm(s)] ?? null;
const VIRTUAL_PLATFORM = /zwift|mywhoosh|rouvy|rgt cycling|trainerroad|sufferfest|wahoo systm|bkool|fulgaz|tacx training|kinomap|onelap/i;
const inWatopia = (lat, lon) => lat > -12.5 && lat < -10.5 && lon > 166 && lon < 168;       // Zwift's Watopia (near Solomon Islands)
const TRAINER_SPORTS = new Set(['VirtualRide', 'VirtualRun', 'VirtualRow']);

// ── geometry ────────────────────────────────────────────────────────────────────────────────────────
const validPos = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

/** Longest gap (s) between points that still counts as one continuous recording: 30 s, or 5x the usual sampling
 *  interval for files recorded sparsely (e.g. one point a minute). Beyond it the time is a pause / signal loss. */
function gapLimit(tsec) {
  const dts = [];
  for (let i = 1; i < tsec.length; i++) if (tsec[i] > tsec[i - 1]) dts.push(tsec[i] - tsec[i - 1]);
  if (!dts.length) return MIN_GAP;
  dts.sort((a, b) => a - b);
  return Math.min(600, Math.max(MIN_GAP, 5 * dts[dts.length >> 1]));
}

/** Speed (m/s) per point: the logged speed channel, else displacement over a window of about +-3 s (distance channel,
 *  then GPS). A window, not point-to-point, keeps GPS jitter at a standstill below the 0.5 m/s moving threshold.
 *  NaN where it can't be told. */
function pointSpeeds(tsec, lat, lon, dist, spd, gap) {
  const n = tsec.length, out = new Float64Array(n).fill(NaN);
  if (spd) { for (let i = 0; i < n; i++) if (Number.isFinite(spd[i]) && spd[i] >= 0) out[i] = spd[i]; return out; }
  const useDist = dist && dist.filter(Number.isFinite).length > n / 2;
  const idx = [];
  for (let i = 0; i < n; i++) if (useDist ? Number.isFinite(dist[i]) : lat && validPos(lat[i], lon[i])) idx.push(i);
  if (idx.length < 2) return out;
  const T = (k) => tsec[idx[k]];
  const disp = useDist ? (a, b) => dist[b] - dist[a] : (a, b) => haversine([lat[a], lon[a]], [lat[b], lon[b]]);
  for (let k = 0; k < idx.length; k++) {
    let a = k, b = k;
    while (a > 0 && T(k) - T(a - 1) <= WINDOW && T(a) - T(a - 1) <= gap) a--;
    while (b + 1 < idx.length && T(b + 1) - T(k) <= WINDOW && T(b + 1) - T(b) <= gap) b++;
    while (T(b) - T(a) < 2 * WINDOW) {                  // sparse sampling: widen to the neighbours that are still contiguous
      if (b + 1 < idx.length && T(b + 1) - T(b) <= gap) b++;
      else if (a > 0 && T(a) - T(a - 1) <= gap) a--;
      else break;
    }
    if (a === b) continue;
    const dt = T(b) - T(a);
    if (dt > 0) out[idx[k]] = Math.max(0, disp(idx[a], idx[b])) / dt;
  }
  return out;
}

function movingAverage(a, w = 5) {
  const out = [], h = w >> 1;
  for (let i = 0; i < a.length; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - h); k <= Math.min(a.length - 1, i + h); k++) { s += a[k]; c++; }
    out.push(s / c);
  }
  return out;
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const okHr = (v) => (Number.isFinite(v) && v >= 25 && v <= 250 ? v : null);
const okCad = (v) => (Number.isFinite(v) && v >= 0 && v <= 250 ? v : null);
const okPwr = (v) => (Number.isFinite(v) && v >= 0 && v <= 3000 ? v : null);
const okAlt = (v) => (Number.isFinite(v) && v > -500 && v < 9000 ? v : null);

/** Sort by time, drop untimed points and repeated timestamps. Returns index order. */
function order(tr) {
  const idx = [];
  for (let i = 0; i < tr.n; i++) if (Number.isFinite(tr.t[i])) idx.push(i);
  let sorted = true;
  for (let k = 1; k < idx.length; k++) if (tr.t[idx[k]] < tr.t[idx[k - 1]]) { sorted = false; break; }
  if (!sorted) idx.sort((a, b) => tr.t[a] - tr.t[b] || a - b);
  const out = [];
  for (const i of idx) if (!out.length || tr.t[i] !== tr.t[out[out.length - 1]]) out.push(i);
  return out;
}

/**
 * One parsed Track → {row, raw, watts, np, efforts, session_index} (as fit/activity.buildActivities does) or throws TrackError.
 * ctx: {kind, fileName, fileSha1, creator, device, truncated, index, count, csv?: {id, name, type, gear, ...}}
 */
export async function buildTrackActivity(tr, ctx) {
  const ord = order(tr);
  if (ord.length < 2) throw new TrackError(tr.t.some(Number.isFinite) ? 'fewer than 2 timed points' : 'no timestamps (route or planned track, not a recording)', !tr.t.some(Number.isFinite));
  const col = (c) => (tr[c] ? ord.map((i) => tr[c][i]) : null);
  const t = col('t'), tsec = t.map((x) => x / 1000);
  const lat = col('lat'), lon = col('lon'), ele = col('ele'), dist = col('dist'), hrC = col('hr'), cadC = col('cad'), pwrC = col('pwr'), spdC = col('spd'), tmpC = col('atemp');
  const n = ord.length;
  const startMs = Math.round(t[0] / 1000) * 1000, endMs = Math.round(t[n - 1] / 1000) * 1000;
  const elapsed = Math.round((endMs - startMs) / 1000);
  const timer = tr.laps.length && tr.laps.some((l) => l.time > 0) ? tr.laps.reduce((a, l) => a + (l.time > 0 ? l.time : 0), 0) : null;
  if (elapsed < MIN_DURATION && (!timer || timer < MIN_DURATION)) throw new TrackError(`shorter than ${MIN_DURATION} s`);

  // logged values with sanity limits; speed from the file or derived
  const pw = pwrC ? pwrC.map(okPwr) : null, hrs = hrC ? hrC.map(okHr) : null, cd = cadC ? cadC.map(okCad) : null;
  const gap = gapLimit(tsec);
  const spdPt = pointSpeeds(tsec, lat, lon, dist, spdC, gap);
  const recs = [];
  for (let i = 0; i < n; i++) {
    recs.push({ timestamp: Math.round(tsec[i]), power: pw ? pw[i] : null, heart_rate: hrs ? hrs[i] : null, cadence: cd ? cd[i] : null,
      speed: Number.isFinite(spdPt[i]) ? spdPt[i] : null, altitude: ele ? okAlt(ele[i]) : null, distance: null });
  }
  const [secs, ch] = resample(recs, [[recs[0].timestamp, recs[n - 1].timestamp]], gap);

  // positions
  const hasGps = !!lat && lat.some((v, i) => validPos(v, lon[i]));
  const pts = hasGps ? lat.map((v, i) => [v, lon[i]]).filter((p) => validPos(p[0], p[1])) : [];

  // sport
  const csv = ctx.csv || null;
  const text = `${ctx.creator || ''} ${ctx.device || ''} ${tr.name || ''}`;
  let sportType = (csv && sportFromText(csv.type)) || null, guessed = false;
  const csvType = !!sportType;
  if (!sportType) sportType = sportFromText(ctx.kind === 'tcx' ? tr.sport : tr.type);
  if (!csvType && (!sportType || sportType === 'Workout')) {   // TCX "Other" / GPX without type: say what the data says
    const sp = ch.speed ? ch.speed.filter((v) => v !== null) : [];
    const avgMoving = sp.length ? mean(sp.filter((v) => v >= MOVING_SPEED)) : 0;
    if (pw && pw.some((v) => v > 0)) { sportType = 'Ride'; guessed = true; }
    else if (avgMoving >= 4.5) { sportType = 'Ride'; guessed = true; }     // 16 km/h average while moving
    else sportType ||= 'Workout';
  }
  const virtualPlatform = VIRTUAL_PLATFORM.test(text) || (hasGps && pts.length && inWatopia(pts[0][0], pts[0][1]));
  if (!csvType && virtualPlatform) {
    if (sportType === 'Ride') sportType = 'VirtualRide';
    else if (sportType === 'Run') sportType = 'VirtualRun';
  }
  const fsport = SPORT_FAMILY(sportType);
  let trainer = TRAINER_SPORTS.has(sportType) ? 1 : 0;
  const commute = csv && /^(true|1|yes)$/i.test(csv.commute || '') ? 1 : 0;

  // distance
  let d = null;
  const lapDist = tr.laps.reduce((a, l) => a + (l.dist > 0 ? l.dist : 0), 0);
  if (lapDist > 0) d = lapDist;
  else if (dist) { const ds = dist.filter(Number.isFinite); if (ds.length > 1 && ds[ds.length - 1] >= ds[0]) d = ds[ds.length - 1] - ds[0]; }
  if (d === null && pts.length > 1) {                           // GPS: count only steps while moving (jitter at a standstill adds nothing)
    d = 0;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      if (!validPos(lat[i], lon[i])) continue;
      if (prev >= 0) {
        const dt = tsec[i] - tsec[prev], step = haversine([lat[prev], lon[prev]], [lat[i], lon[i]]);
        if (dt > 0 && step / dt <= 60 && (dt > gap || (Number.isFinite(spdPt[i]) ? spdPt[i] : step / dt) >= MOVING_SPEED)) d += step;
      }
      prev = i;
    }
  }
  if (fsport === 'cycling' && !hasGps && !trainer && !((d || 0) > 100)) trainer = 1;

  // moving time (same rule as the FIT path), capped by the recorded timer time
  const spd = ch.speed, wch = ch.power, cad = ch.cadence;
  let moving;
  if (secs.length && (spd || wch || cad)) {
    moving = 0;
    for (let i = 0; i < secs.length; i++) {
      if ((spd && (spd[i] || 0) >= MOVING_SPEED) || (wch && (wch[i] || 0) > 0) || (cad && (cad[i] || 0) > 0 && fsport === 'cycling')) moving++;
    }
  } else moving = Math.round(timer || elapsed);
  if (timer) moving = Math.min(moving, Math.round(timer));
  moving = moving || Math.round(timer || elapsed);

  // elevation: smoothed, then 2 m hysteresis (GPS elevation is noisy; the FIT path uses barometer values directly)
  const alts = ele ? ele.map(okAlt).filter((a) => a !== null) : [];
  const gain = alts.length ? pyRound(elevGain(movingAverage(alts, 5)), 1) : null;

  const hrv = hrs ? hrs.filter((v) => v !== null && v > 0) : [];
  const avgHr = hrv.length ? pyRound(mean(hrv), 1) : null, maxHr = hrv.length ? maxOf(hrv) : null;
  const cadv = cd ? cd.filter((v) => v !== null && v > 0) : [];
  const avgCad = cadv.length ? pyRound(mean(cadv), 1) : null;
  let watts = wch ? wch.map((v) => pyRound(v || 0)) : [];
  const hasPower = watts.some((v) => v > 0);
  if (!hasPower) watts = [];
  const rawPw = pw ? pw.filter((v) => v !== null) : [];
  const avgW = watts.length ? pyRound(mean(watts), 1) : null;
  const maxW = hasPower && rawPw.length ? maxOf(rawPw) || null : null;
  const np = watts.length ? computeNp(watts) : null;
  const efforts = {};
  if (watts.length) for (const dur of POWER_DURATIONS) { const w = bestAvgPower(watts, dur); if (w !== null) efforts[dur] = w; }
  const kj = watts.length ? pyRound(watts.reduce((a, b) => a + b, 0) / 1000, 1) : null;
  const lapMax = Math.max(0, ...tr.laps.map((l) => (l.maxSpeed > 0 && l.maxSpeed <= MAX_SPEED ? l.maxSpeed : 0)));
  const sv = spd ? spd.filter((v) => v !== null && v <= MAX_SPEED) : [];
  const maxSpeed = lapMax || (sv.length ? maxOf(sv) : null);
  const cal = tr.laps.reduce((a, l) => a + (l.cal > 0 ? l.cal : 0), 0);

  // time zone: files carry UTC only → the app's default zone, like a FIT file without local_timestamp
  let off = 0, tzlabel = '(GMT+00:00) UTC';
  try { off = tzOffsetSeconds(startMs, DEFAULT_TZ); tzlabel = `${gmt(off)} ${DEFAULT_TZ}`; } catch { /* keep UTC */ }
  const localMs = startMs + off * 1000;
  const multi = ctx.count > 1;
  const aid = await stableId(`${ctx.kind}:${ctx.fileSha1}${multi ? `:${ctx.index}` : ''}`);
  let name = (csv && csv.name) || tr.name || defaultName(sportType, localMs, null, null);
  if (multi && !(csv && csv.name)) name += ` (${ctx.index + 1}/${ctx.count})`;
  const poly = pts.length ? encodePolyline(simplify(pts)) : '';
  const warnings = [];
  if (ctx.truncated) warnings.push('XML ends early (truncated file): imported what is readable');
  if (guessed) warnings.push('sport guessed from the data');
  if (tr.laps.length === 0 && ctx.kind === 'tcx') warnings.push('no Lap summary');
  const virtual = TRAINER_SPORTS.has(sportType);
  const row = {
    id: aid, name, sport_type: sportType, start_date: iso(startMs), start_date_local: iso(localMs),
    distance: d !== null ? pyRound(d, 1) : null, moving_time: moving, elapsed_time: elapsed,
    total_elevation_gain: gain, average_speed: d && moving ? pyRound(d / moving, 3) : null, max_speed: maxSpeed ? pyRound(maxSpeed, 3) : null,
    average_heartrate: avgHr, max_heartrate: maxHr, average_watts: avgW, max_watts: maxW, weighted_avg_watts: np,
    average_cadence: avgCad, calories: cal > 0 ? pyRound(cal) : null, kudos_count: 0, suffer_score: null, achievement_count: 0, pr_count: 0,
    trainer, commute, description: (csv && csv.description) || null,
  };
  const raw = {};
  for (const k of ['id', 'name', 'sport_type', 'start_date', 'start_date_local', 'distance', 'moving_time', 'elapsed_time',
    'total_elevation_gain', 'average_speed', 'max_speed', 'average_heartrate', 'max_heartrate', 'average_cadence',
    'average_watts', 'max_watts', 'calories']) raw[k] = row[k];
  const tmp = tmpC ? tmpC.filter(Number.isFinite) : [];
  Object.assign(raw, {
    source: ctx.kind, type: sportType, timezone: tzlabel, utc_offset: off, trainer: !!trainer, commute: !!commute, manual: false,
    device_name: ctx.device || null, external_id: ctx.fileName, has_heartrate: hrv.length > 0,
    device_watts: hasPower && !virtual,                           // virtual (Zwift & co.) power is not a power meter reading
    weighted_average_watts: np, kilojoules: kj,
    start_latlng: pts.length ? [...pts[0]] : [], end_latlng: pts.length ? [...pts[pts.length - 1]] : [],
    elev_high: alts.length ? maxOf(alts) : null, elev_low: alts.length ? alts.reduce((a, b) => (b < a ? b : a), alts[0]) : null,
    map: poly ? { summary_polyline: poly } : {},
    file_import: { kind: ctx.kind, file_sha1: ctx.fileSha1, file_name: ctx.fileName, creator: ctx.creator || null, track_index: ctx.index,
      num_tracks: ctx.count, points: n, timer_time: timer, stream_seconds: secs.length, power_virtual: hasPower && virtual,
      truncated: !!ctx.truncated, warnings: warnings.slice(0, 10) },
  });
  if (tmp.length) raw.average_temp = pyRound(mean(tmp));
  if (csv) {
    if (csv.id) raw.strava_activity_id = csv.id;
    if (csv.gear) raw.gear_name = csv.gear;
    if (csv.gear_id) raw.gear_id = csv.gear_id;
  }
  return { row, raw, watts, np, efforts, session_index: ctx.index };
}
