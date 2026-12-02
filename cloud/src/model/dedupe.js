// Port of dedupe.py: the same session recorded by two devices → hide the weaker copy in
// activity_duplicates. Never deletes activities. Keep in step with the Python file.
import { addDays, cmp, maxBy, pyIsoNow, pyRound } from '../util.js';
import { mergeGroups } from './merge.js';
import { apply as applyExclusions } from './exclusions.js';

const MIN_OVERLAP = 0.5, MIN_OVERLAP_GENERIC = 0.8, MIN_OVERLAP_S = 120, COMPLETE = 0.9, COVER = 0.75;
const FAMILY = {};
for (const [fam, sports] of Object.entries({
  cycling: ['Ride', 'GravelRide', 'MountainBikeRide', 'VirtualRide', 'EBikeRide', 'EMountainBikeRide', 'Velomobile', 'Handcycle'],
  running: ['Run', 'TrailRun', 'VirtualRun'],
  rowing: ['Rowing', 'VirtualRow'],
  swimming: ['Swim'],
  walking: ['Walk', 'Hike'],
  skiing: ['AlpineSki', 'BackcountrySki', 'NordicSki', 'Snowboard', 'RollerSki'],
  paddling: ['Kayaking', 'Canoeing', 'StandUpPaddling'],
  generic: ['Workout', 'HighIntensityIntervalTraining'],
})) for (const s of sports) FAMILY[s] = fam;
const DEVICE_PRIORITY = ['garmin edge', 'wahoo elemnt', 'wahoo', 'hammerhead', 'zwift', 'mywhoosh', 'exr',
  'garmin forerunner', 'garmin fenix', 'garmin', 'apple watch', 'strava app', 'gpx', 'rubitrack'];

const FILE_SOURCES = new Set(['fit', 'gpx', 'tcx']);
const family = (sport) => FAMILY[sport || ''] ?? ((sport || '').toLowerCase() || null);
function deviceRank(dev) {
  const d = (dev || '').toLowerCase();
  const i = DEVICE_PRIORITY.findIndex((p) => d.includes(p));
  return i < 0 ? DEVICE_PRIORITY.length : i;
}

function load(db, since) {
  let q = `SELECT id, sport_type, start_date, elapsed_time, moving_time, average_heartrate, average_watts, raw_json
           FROM activities WHERE start_date IS NOT NULL
             AND id NOT IN (SELECT activity_id FROM activity_excluded)`;   // excluded rides are never paired
  const args = [];
  if (since) { q += ' AND start_date >= ?'; args.push(since); }
  const acts = [];
  for (const r of db.iter(q, ...args)) {
    const dur = r.elapsed_time || r.moving_time || 0;
    if (dur <= 0) continue;
    let j, s;
    try {
      j = JSON.parse(r.raw_json || '{}') || {};
      s = Date.parse(r.start_date) / 1000;
      if (!Number.isFinite(s)) continue;
    } catch { continue; }
    const dev = j.device_name || j.source || '';
    const fam = family(r.sport_type);
    acts.push({
      id: r.id, sport: r.sport_type, fam, s, e: s + dur, dur, mt: r.moving_time || dur, dev,
      power: !!j.device_watts && (r.average_watts || 0) > 0 && fam === 'cycling',
      hr: (r.average_heartrate || 0) > 0,
      fit: FILE_SOURCES.has(j.source),     // a file copy of a recording: FIT, GPX or TCX import (never preferred over the Strava copy on a tie)
    });
  }
  acts.sort((a, b) => a.s - b.s);
  return acts;
}

function ignores(db) {
  const single = new Set(), pairs = new Set();
  for (const r of db.all('SELECT activity_id, other_id FROM activity_duplicates_ignore')) {
    if (r.other_id == null) single.add(r.activity_id);
    else pairs.add([r.activity_id, r.other_id].sort((x, y) => x - y).join(':'));
  }
  for (const ms of mergeGroups(db).values()) {         // parts of one merged activity
    const ids = ms.map((m) => m[0]);
    for (let i = 0; i < ids.length; i++) for (let k = i + 1; k < ids.length; k++) pairs.add([ids[i], ids[k]].sort((x, y) => x - y).join(':'));
  }
  return [single, pairs];
}

function match(a, b) {
  const ov = Math.min(a.e, b.e) - b.s;
  if (ov < MIN_OVERLAP_S) return null;
  const ratio = ov / Math.min(a.dur, b.dur);
  let need, fam;
  if (a.fam === b.fam) { need = MIN_OVERLAP; fam = a.fam; }
  else if (a.fam === 'generic' || b.fam === 'generic') { need = MIN_OVERLAP_GENERIC; fam = a.fam === 'generic' ? b.fam : a.fam; }
  else return null;
  if (ratio < need) return null;
  if (a.dev && a.dev === b.dev && a.fit === b.fit) {
    const sameUpload = b.s - a.s <= 120 && Math.abs(a.dur - b.dur) <= 0.05 * Math.max(a.dur, b.dur);
    if (!sameUpload) return null;
  }
  return [ratio, fam];
}

const sinceTs = (since) => Date.parse(since.slice(0, 10) + 'T00:00:00Z') / 1000;

/** {secondaryId: [primaryId, reason]} — pure, no writes. */
export function detect(db, since = null) {
  const lo = since ? addDays(since.slice(0, 10), -1) + 'T00:00:00Z' : null;
  const acts = load(db, lo);
  const [single, pairIgn] = ignores(db);
  const byId = new Map(acts.map((a) => [a.id, a]));
  const parent = new Map();
  const find = (x) => {
    while ((parent.get(x) ?? x) !== x) {
      const p = parent.get(x);
      parent.set(x, parent.get(p) ?? p);
      x = parent.get(x);
    }
    return x;
  };
  const why = new Map(), seen = new Set();
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    if (single.has(a.id)) continue;
    for (let k = i + 1; k < acts.length; k++) {
      const b = acts[k];
      if (b.s >= a.e) break;
      if (single.has(b.id) || pairIgn.has([a.id, b.id].sort((x, y) => x - y).join(':'))) continue;
      const m = match(a, b);
      if (m) {
        const ra = find(a.id), rb = find(b.id);
        if (ra !== rb) parent.set(rb, ra);
        seen.add(a.id); seen.add(b.id);
        for (const x of [a.id, b.id]) if (m[0] > (why.get(x)?.[0] ?? 0)) why.set(x, m);
      }
    }
  }
  const groups = new Map();
  for (const x of seen) { const r = find(x); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(x); }
  let out = new Map();
  for (const members of groups.values()) {
    const ms = members.map((x) => byId.get(x));
    const longest = Math.max(...ms.map((m) => m.mt)) || 1;
    const score = (m) => {
      const covers = m.mt >= COVER * longest;
      const comp = m.mt >= COMPLETE * longest ? 1.0 : m.mt / longest;
      return [m.power && covers, m.hr && covers, comp, -deviceRank(m.dev), !m.fit, m.mt, -m.id];
    };
    const prim = maxBy(ms, score);
    const sp = score(prim), others = ms.filter((m) => m !== prim).map(score);
    const basis = sp[0] && !others.every((o) => o[0]) ? 'power'
      : sp[1] && !others.every((o) => o[1]) ? 'hr'
        : others.some((o) => o[2] < sp[2]) ? 'completeness' : 'device';
    for (const m of ms) {
      if (m === prim) continue;
      const [ratio, fam] = why.get(m.id) ?? [0, m.fam];
      out.set(m.id, [prim.id, `overlap ${pyRound(ratio * 100)}% ${fam}; ${m.dev || '?'} vs ${prim.dev || '?'}; kept by ${basis}`]);
    }
  }
  if (since) {
    const t = sinceTs(since);
    out = new Map([...out].filter(([k, v]) => byId.get(k).s >= t || byId.get(v[0]).s >= t));
  }
  return out;
}

/** Detect and store duplicates (idempotent). Returns [nDuplicates, nAdded, nRemoved]. */
export function run(db, since = null, now = new Date()) {
  try { applyExclusions(db, now); } catch (e) { console.warn('exclusions not applied', String(e)); }
  const found = detect(db, since);
  let old;
  if (since) {
    const lo = addDays(since.slice(0, 10), -1) + 'T00:00:00Z';
    const scope = new Set(db.all('SELECT id FROM activities WHERE start_date >= ?', lo).map((r) => r.id));
    old = new Map(db.all('SELECT activity_id, duplicate_of FROM activity_duplicates')
      .filter((r) => scope.has(r.activity_id)).map((r) => [r.activity_id, r.duplicate_of]));
  } else {
    old = new Map(db.all('SELECT activity_id, duplicate_of FROM activity_duplicates').map((r) => [r.activity_id, r.duplicate_of]));
  }
  const gone = [...old.keys()].filter((k) => !found.has(k));
  for (const k of gone) db.run('DELETE FROM activity_duplicates WHERE activity_id = ?', k);
  const ts = pyIsoNow(now).replace(/\.\d+/, '');
  let added = 0;
  for (const [k, [p, reason]] of found) {
    if (old.get(k) === p) db.run('UPDATE activity_duplicates SET reason = ? WHERE activity_id = ?', reason, k);
    else { db.run('INSERT OR REPLACE INTO activity_duplicates VALUES (?,?,?,?)', k, p, reason, ts); added++; }
  }
  return [found.size, added, gone.length];
}
