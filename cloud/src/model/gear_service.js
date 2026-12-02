// Gear service log (B49): which part of which bike was changed when, and how far the bike has gone since.
// Distance since a service = the summed distance of that bike's rides dated on or after done_at, hidden
// activities excluded (the shared rule, schema.js hidden_activities). Merged parts count, as everywhere else.
import { J } from '../db.js';

export const PARTS = ['chain', 'brake_pads', 'tyres', 'cassette', 'chainring', 'custom'];
// Starting intervals when a part is logged without one. Other parts have no reminder unless an interval is given.
export const DEFAULT_INTERVAL_KM = { brake_pads: 1000, chain: 2500, tyres: 4000, cassette: 8000 };
export const SOON_FRACTION = 0.8;
const MAX_INTERVAL_KM = 200000;

export class GearError extends Error {}

const round1 = (x) => Math.round(x * 10) / 10;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** Kilometres ridden on rides dated on or after doneAt. rides: [{day: 'YYYY-MM-DD', meters}]. */
export function kmSince(rides, doneAt) {
  let meters = 0;
  for (const r of rides) if (r.day >= doneAt) meters += r.meters || 0;
  return meters / 1000;
}

/** Remaining km, percent used and status for one interval: none (no reminder), ok, soon (>= 80 %), due (>= 100 %). */
export function statusOf(km, intervalKm) {
  if (!intervalKm) return { km_remaining: null, pct: null, status: 'none' };
  const frac = km / intervalKm;
  return {
    km_remaining: round1(Math.max(0, intervalKm - km)),
    pct: Math.round(frac * 100),
    status: km >= intervalKm ? 'due' : frac >= SOON_FRACTION ? 'soon' : 'ok',
  };
}

/** Rides per bike, hidden activities removed: Map gear_id -> [{day, meters}]. */
export function ridesByGear(db) {
  const out = new Map();
  const rows = db.all(`
    SELECT ${J('gear_id')} AS gid, substr(a.start_date_local, 1, 10) AS day, COALESCE(SUM(a.distance), 0) AS meters
    FROM activities a
    WHERE a.id NOT IN (SELECT activity_id FROM hidden_activities)
    GROUP BY gid, day`);
  for (const r of rows) {
    if (r.gid == null) continue;
    if (!out.has(r.gid)) out.set(r.gid, []);
    out.get(r.gid).push({ day: r.day, meters: r.meters });
  }
  return out;
}

/** The services of every bike, newest first, each with km since / remaining / status. `current` = the latest entry per part. */
export function gearServices(db) {
  const rides = ridesByGear(db);
  const byGear = new Map();
  for (const row of db.all('SELECT * FROM gear_service ORDER BY done_at, id')) {
    const km = kmSince(rides.get(row.gear_id) || [], row.done_at);
    const view = { id: row.id, part: row.part, label: row.label, done_at: row.done_at, interval_km: row.interval_km,
      note: row.note, km_since: round1(km), ...statusOf(km, row.interval_km) };
    if (!byGear.has(row.gear_id)) byGear.set(row.gear_id, []);
    byGear.get(row.gear_id).push(view);
  }
  for (const list of byGear.values()) {
    const latest = new Map();                        // part (and label for custom parts) -> its newest entry
    for (const s of list) latest.set(s.part === 'custom' ? `custom|${s.label}` : s.part, s.id);
    for (const s of list) s.current = latest.get(s.part === 'custom' ? `custom|${s.label}` : s.part) === s.id;
    list.reverse();
  }
  return byGear;
}

/** Plain-object form for the list endpoint: {gear_id: [services]}. */
export function gearServicesObject(db) {
  return Object.fromEntries(gearServices(db));
}

const optText = (v, max, field) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw new GearError(`${field} must be text`);
  return v.trim().slice(0, max) || null;
};
const optInterval = (v) => {
  if (v == null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > MAX_INTERVAL_KM) {
    throw new GearError(`interval_km must be a number between 0 and ${MAX_INTERVAL_KM}, or null`);
  }
  return v;
};
const checkPart = (v) => {
  if (!PARTS.includes(v)) throw new GearError(`part must be one of ${PARTS.join(', ')}`);
  return v;
};
const checkDate = (v) => {
  if (!isDate(v)) throw new GearError('done_at must be a date, YYYY-MM-DD');
  return v;
};

/**
 * Apply one write from the app. data.op = 'add' | 'update' | 'delete'.
 *   add:    {gear_id, part, label?, done_at, interval_km?, note?}  (interval defaults per part; null = no reminder)
 *   update: {id, part?, label?, done_at?, interval_km?, note?}     (only the fields given change)
 *   delete: {id}
 * Throws GearError on bad input. Returns {id} for add/update, {deleted: id} for delete.
 */
export function applyGearOp(db, data, nowIso) {
  if (!data || typeof data !== 'object') throw new GearError('expected a JSON object');
  const op = data.op;
  if (op === 'add') {
    const gearId = typeof data.gear_id === 'string' ? data.gear_id.trim() : '';
    if (!gearId || !db.one('SELECT id FROM gear WHERE id = ?', gearId)) throw new GearError('unknown gear_id');
    const part = checkPart(data.part);
    const label = optText(data.label, 60, 'label');
    if (part === 'custom' && !label) throw new GearError('label is required for a custom part');
    const interval = 'interval_km' in data ? optInterval(data.interval_km) : (DEFAULT_INTERVAL_KM[part] ?? null);
    db.run(`INSERT INTO gear_service (gear_id, part, label, done_at, interval_km, note, created_at) VALUES (?,?,?,?,?,?,?)`,
      gearId, part, label, checkDate(data.done_at), interval, optText(data.note, 200, 'note'), nowIso);
    return { id: db.one('SELECT last_insert_rowid() AS id').id };
  }
  if (op === 'update') {
    const cur = db.one('SELECT * FROM gear_service WHERE id = ?', Number(data.id));
    if (!cur) throw new GearError('service entry not found');
    const next = {
      part: 'part' in data ? checkPart(data.part) : cur.part,
      label: 'label' in data ? optText(data.label, 60, 'label') : cur.label,
      done_at: 'done_at' in data ? checkDate(data.done_at) : cur.done_at,
      interval_km: 'interval_km' in data ? optInterval(data.interval_km) : cur.interval_km,
      note: 'note' in data ? optText(data.note, 200, 'note') : cur.note,
    };
    if (next.part === 'custom' && !next.label) throw new GearError('label is required for a custom part');
    db.run('UPDATE gear_service SET part=?, label=?, done_at=?, interval_km=?, note=? WHERE id=?',
      next.part, next.label, next.done_at, next.interval_km, next.note, cur.id);
    return { id: cur.id };
  }
  if (op === 'delete') {
    const id = Number(data.id);
    if (!db.one('SELECT id FROM gear_service WHERE id = ?', id)) throw new GearError('service entry not found');
    db.run('DELETE FROM gear_service WHERE id = ?', id);
    return { deleted: id };
  }
  throw new GearError('op must be add, update or delete');
}
