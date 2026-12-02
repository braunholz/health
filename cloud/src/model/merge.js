// Port of merge_activities.py's read side: activity parts shown as ONE activity under the parent
// (summed distance/time, weighted averages, joined track, concatenated power stream). Load stays
// the sum of the parts (LoadModel.daily is unchanged). Keep in step with the Python file.
import { J } from '../db.js';
import { pyRound } from '../util.js';

const SUM_COLS = ['distance', 'moving_time', 'total_elevation_gain', 'calories', 'kudos_count',
  'achievement_count', 'pr_count', 'suffer_score'];
const AVG_COLS = ['average_heartrate', 'average_watts', 'average_cadence'];
const NP_COLS = ['weighted_avg_watts', 'np_watts'];
const MAX_COLS = ['max_speed', 'max_heartrate', 'max_watts'];
const truthy = (v) => !(v === null || v === undefined || v === 0 || v === '' || v === false);

/** Map parent_id → [[member_id, offset_seconds], …] parent first, rest by stored start. */
export function mergeGroups(db) {
  if (!db.hasTable('activity_merges')) return new Map();
  const g = new Map();
  for (const r of db.all(`SELECT m.part_id, m.parent_id, m.offset_seconds FROM activity_merges m
      LEFT JOIN activities a ON a.id = m.part_id ORDER BY m.parent_id, a.start_date`)) {
    if (!g.has(r.parent_id)) g.set(r.parent_id, []);
    g.get(r.parent_id).push([r.part_id, r.offset_seconds || 0]);
  }
  for (const [par, ms] of g) {               // stable: parent first
    const p = ms.filter((m) => m[0] === par), rest = ms.filter((m) => m[0] !== par);
    g.set(par, [...p, ...rest]);
  }
  return g;
}

/** Map member_id → parent_id for the non-parent members. */
export function partIds(db, groups = mergeGroups(db)) {
  const out = new Map();
  for (const [par, ms] of groups) for (const [m] of ms) if (m !== par) out.set(m, par);
  return out;
}

const parse = (ts) => (ts ? Date.parse(ts) : null);
const fmt = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function decodePolyline(s) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  while (i < s.length) {
    const vals = [];
    for (let k = 0; k < 2; k++) {
      let shift = 0, res = 0, b;
      do { b = s.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      vals.push(res & 1 ? ~(res >> 1) : res >> 1);
    }
    lat += vals[0]; lon += vals[1];
    pts.push([lat / 1e5, lon / 1e5]);
  }
  return pts;
}

export function encodePolyline(pts) {
  let out = '', plat = 0, plon = 0;
  for (const [lat, lon] of pts) {
    const ilat = pyRound(lat * 1e5), ilon = pyRound(lon * 1e5);
    for (let v of [ilat - plat, ilon - plon]) {
      v = v < 0 ? ~(v << 1) : v << 1;
      while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
      out += String.fromCharCode(v + 63);
    }
    plat = ilat; plon = ilon;
  }
  return out;
}

const stripPart = (name) => (name || '').replace(/\s*(\(?\d+\s*\/\s*\d+\)?|\b(part|teil)\s*\d+)\s*$/i, '').trim();

/** rows: full activity rows (+ np_watts, _offset). One combined row under the earliest member's id. */
export function combine(rows0) {
  const start = (r) => parse(r.start_date) + r._offset * 1000;
  const rows = [...rows0].sort((a, b) => start(a) - start(b));
  const first = rows[0];
  const out = {};
  for (const [k, v] of Object.entries(first)) if (!k.startsWith('_')) out[k] = v;
  const starts = rows.map(start);
  const ends = rows.map((r, i) => starts[i] + (r.elapsed_time || r.moving_time || 0) * 1000);
  out.start_date = fmt(starts[0]);
  if (first.start_date_local) out.start_date_local = fmt(parse(first.start_date_local) + first._offset * 1000);
  out.elapsed_time = Math.trunc((Math.max(...ends) - starts[0]) / 1000);
  const names = rows.map((r) => stripPart(r.name));
  out.name = new Set(names).size === 1 && names[0] ? names[0] : rows.map((r) => r.name || '?').join(' + ');
  for (const c of SUM_COLS) if (c in first) {
    const vals = rows.map((r) => r[c]).filter((v) => v !== null && v !== undefined);
    out[c] = vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  }
  const wsum = (c) => rows.filter((r) => truthy(r[c])).map((r) => [r.moving_time || 0, r[c]]);
  for (const c of AVG_COLS) if (c in first) {
    const v = wsum(c), W = v.reduce((a, x) => a + x[0], 0);
    out[c] = v.length && W ? v.reduce((a, x) => a + x[0] * x[1], 0) / W : null;
  }
  for (const c of NP_COLS) if (c in first) {
    const v = wsum(c), W = v.reduce((a, x) => a + x[0], 0);
    out[c] = v.length && W ? (v.reduce((a, x) => a + x[0] * x[1] ** 4, 0) / W) ** 0.25 : null;
  }
  for (const c of MAX_COLS) if (c in first) {
    const vals = rows.map((r) => r[c]).filter((v) => v !== null && v !== undefined);
    out[c] = vals.length ? Math.max(...vals) : null;
  }
  if (out.moving_time && out.distance != null && 'average_speed' in out) out.average_speed = out.distance / out.moving_time;
  for (const c of ['commute', 'trainer']) if (c in first) out[c] = rows.every((r) => truthy(r[c])) ? 1 : 0;
  if ('description' in first) out.description = rows.filter((r) => r.description).map((r) => r.description).join('\n') || null;
  if ('raw_json' in first) {
    const js = rows.map((r) => { try { return JSON.parse(r.raw_json || '{}') || {}; } catch { return {}; } });
    const j = { ...js[0] };
    for (const k of ['name', 'distance', 'moving_time', 'elapsed_time', 'total_elevation_gain', 'start_date',
      'start_date_local', 'average_watts', 'average_heartrate']) if (k in out) j[k] = out[k];
    const kj = js.map((x) => x.kilojoules);
    j.kilojoules = kj.every((k) => k !== null && k !== undefined) ? kj.reduce((a, b) => a + b, 0) : null;
    j.device_watts = js.every((x) => truthy(x.device_watts));
    if (js[js.length - 1].end_latlng && js[js.length - 1].end_latlng.length) j.end_latlng = js[js.length - 1].end_latlng;
    const polys = js.map((x) => (x.map || {}).summary_polyline);
    if (polys.some((p) => p)) {
      const pts = polys.filter((p) => p).flatMap((p) => decodePolyline(p));
      j.map = { ...(j.map || {}), summary_polyline: encodePolyline(pts) };
    }
    j.merged_parts = rows.map((r) => r.id);
    out.raw_json = JSON.stringify(j);
  }
  out.parts = rows.map((r) => r.id);
  return out;
}

function fullRows(db, ids) {
  if (!ids.length) return new Map();
  const npJoin = db.hasTable('activity_metrics') ? 'LEFT JOIN activity_metrics m ON m.activity_id = a.id' : '';
  const rows = db.all(`SELECT a.*, ${npJoin ? 'm.np_watts' : 'NULL'} AS np_watts,
      ${J('device_watts')} AS _dw, ${J('weighted_average_watts')} AS _wavg
      FROM activities a ${npJoin} WHERE a.id IN (${ids.map(() => '?').join(',')})`, ...ids);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Model columns (pre-extracted raw_json fields) of a combined row. */
function modelExtras(comb) {
  let j = {};
  try { j = JSON.parse(comb.raw_json || '{}') || {}; } catch { j = {}; }
  return { _dw: truthy(j.device_watts) ? 1 : 0, _wavg: j.weighted_average_watts ?? null, _kj: j.kilojoules ?? null };
}

/** Combined row for a group parent (members in skip left out), or null. */
export function mergedRow(db, parent, skip = new Set(), groups = mergeGroups(db)) {
  const ms = (groups.get(parent) || []).filter(([m]) => !skip.has(m));
  const full = fullRows(db, ms.map(([m]) => m));
  const rows = ms.filter(([m]) => full.has(m)).map(([m, o]) => ({ ...full.get(m), _offset: o }));
  return rows.length ? combine(rows) : null;
}

/** Fold merge groups in a list of rows (merge_rows). Adds 'parts' and, with tssFn, '_tss_parts'. */
export function mergeRows(db, rows, tssFn = null, skip = new Set()) {
  const groups = mergeGroups(db);
  if (!groups.size) return rows.map((r) => ({ ...r }));
  const owner = new Map();
  for (const [par, ms] of groups) for (const [m] of ms) owner.set(m, par);
  const out = [], done = new Set();
  for (const r0 of rows) {
    const r = { ...r0 };
    const par = owner.get(r.id);
    if (par === undefined) { out.push(r); continue; }
    if (done.has(par)) continue;
    done.add(par);
    const ms = groups.get(par).filter(([m]) => !skip.has(m));
    const full = fullRows(db, ms.map(([m]) => m));
    const members = ms.filter(([m]) => full.has(m)).map(([m, o]) => ({ ...full.get(m), _offset: o }));
    if (!members.length) continue;
    const comb = combine(members), ex = modelExtras(comb);
    const row = {};
    for (const k of Object.keys(r)) row[k] = k in ex ? ex[k] : comb[k] ?? null;
    row.id = comb.id;
    row.parts = comb.parts;
    if (tssFn) {
      const t = members.map(tssFn).filter((x) => x !== null && x !== undefined);
      row._tss_parts = t.length ? t.reduce((a, b) => a + b, 0) : null;
    }
    out.push(row);
  }
  return out;
}

/** Concatenated watts stream of a group (corrected start order), or null if a member has none. */
export function mergedWatts(db, parent, groups = mergeGroups(db)) {
  const ms = groups.get(parent);
  if (!ms) return null;
  const starts = new Map(db.all(`SELECT id, start_date FROM activities WHERE id IN (${ms.map(() => '?').join(',')})`,
    ...ms.map(([m]) => m)).map((r) => [r.id, parse(r.start_date)]));
  const out = [];
  for (const [m] of [...ms].sort((a, b) => (starts.get(a[0]) + a[1] * 1000) - (starts.get(b[0]) + b[1] * 1000))) {
    const row = db.one('SELECT watts_json FROM activity_streams WHERE activity_id = ?', m);
    if (!row || !row.watts_json) return null;
    for (const v of JSON.parse(row.watts_json)) out.push(v);
  }
  return out;
}
