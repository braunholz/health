// Port of exclusions.py: rides that aren't the athlete's (e.g. someone else on Zwift) →
// activity_excluded, from config 'exclude_rules' + manual overrides. Run BEFORE dedupe.
import { J } from '../db.js';
import { addDays, median, pyRound } from '../util.js';

export const RULES_KEY = 'exclude_rules';
// exclusions.py seeds RULES_DEFAULT (low-power, low-peak virtual rides = another person on the same account).
// A migrated config carries that rule; any other athlete starts with no rules (multi-user).
export const DEFAULT_RULES = [];
export const SEED_RULES = [{ sport: 'VirtualRide', max_avg_watts: 160, max_best20_watts: 200 }];
// B84: the first version of the seeded rule had no peak condition and dropped the athlete's own indoor interval workouts.
const OLD_SEED_RULES = [{ sport: 'VirtualRide', max_avg_watts: 160 }];

/** Python json.dumps(obj, sort_keys=True) for plain JSON values (separators ', ' / ': ', ASCII). */
export function pyDumps(v, sortKeys = false) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NaN';
  if (typeof v === 'string') return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  if (Array.isArray(v)) return '[' + v.map((x) => pyDumps(x, sortKeys)).join(', ') + ']';
  const keys = Object.keys(v);
  if (sortKeys) keys.sort();
  return '{' + keys.map((k) => pyDumps(k) + ': ' + pyDumps(v[k], sortKeys)).join(', ') + '}';
}

const nowIso = (now) => now.toISOString().replace(/\.\d+Z$/, '+00:00');

export function getRules(db) {
  const row = db.one('SELECT value FROM config WHERE key = ?', RULES_KEY);
  if (!row) {
    db.run('INSERT INTO config(key, value) VALUES (?, ?)', RULES_KEY, pyDumps(DEFAULT_RULES));
    return DEFAULT_RULES.map((r) => ({ ...r }));
  }
  const rules = JSON.parse(row.value || '[]');
  if (pyDumps(rules, true) === pyDumps(OLD_SEED_RULES, true)) {      // B84: exactly the old seeded rule -> the new one
    db.run('UPDATE config SET value = ? WHERE key = ?', pyDumps(SEED_RULES), RULES_KEY);
    return SEED_RULES.map((r) => ({ ...r }));
  }
  return rules;
}

export function matches(rule, a) {
  const sport = rule.sport;
  if (sport !== undefined && sport !== null && !(Array.isArray(sport) ? sport : [sport]).includes(a.sport_type)) return false;
  const w = a.average_watts;
  if ('max_avg_watts' in rule && (w === null || w <= 0 || w >= rule.max_avg_watts)) return false;
  if ('min_avg_watts' in rule && (w === null || w < rule.min_avg_watts)) return false;
  // B84: strong peaks = the athlete's own interval session. Best 20 min (power_efforts / power_mmp), else NP; no peak data at all: not decided here.
  if ('max_best20_watts' in rule) {
    const peak = a.best20 ?? a.np ?? null;
    if (peak !== null && peak >= rule.max_best20_watts) return false;
  }
  if ('device' in rule && !(a.device || '').toLowerCase().includes(String(rule.device).toLowerCase())) return false;
  if ('name_contains' in rule && !(a.name || '').toLowerCase().includes(String(rule.name_contains).toLowerCase())) return false;
  if ('before' in rule && !((a.date || '') < rule.before)) return false;
  if ('after' in rule && !((a.date || '') >= rule.after)) return false;
  return true;
}

function describe(rule) {
  const parts = [];
  if ('sport' in rule) parts.push(typeof rule.sport === 'string' ? rule.sport : rule.sport.join('/'));
  if ('max_avg_watts' in rule) parts.push(`avg < ${rule.max_avg_watts} W`);
  if ('min_avg_watts' in rule) parts.push(`avg >= ${rule.min_avg_watts} W`);
  if ('max_best20_watts' in rule) parts.push(`best 20 min < ${rule.max_best20_watts} W`);
  for (const k of ['device', 'name_contains', 'before', 'after']) if (k in rule) parts.push(`${k} ${rule[k]}`);
  return parts.join(', ') || 'all';
}

/** Map activity_id → [reason, rule_json] that should be excluded now. */
export function evaluate(db) {
  const rules = getRules(db);
  const over = new Map(db.all('SELECT activity_id, action, note FROM activity_exclusion_overrides')
    .map((r) => [r.activity_id, [r.action, r.note]]));
  const marks = markMap(db);
  const out = new Map();
  for (const a of db.iter(`SELECT id, sport_type, average_watts, name, substr(start_date_local, 1, 10) AS date,
      ${J('device_name', 'activities')} AS device,
      COALESCE((SELECT watts FROM power_efforts WHERE activity_id = activities.id AND duration = 1200),
               (SELECT watts FROM power_mmp WHERE activity_id = activities.id AND after_kj = 0 AND duration = 1200)) AS best20,
      COALESCE((SELECT np_watts FROM activity_metrics WHERE activity_id = activities.id), weighted_avg_watts) AS np
      FROM activities`)) {
    const o = over.get(a.id);
    if (o && o[0] === 'include') continue;
    if (marks.get(a.id) === 'not_mine') { out.set(a.id, ['manual: not_mine', 'manual']); continue; }   // B83: the athlete's own mark
    if (o && o[0] === 'exclude') { out.set(a.id, [`manual${o[1] ? ': ' + o[1] : ''}`, 'manual']); continue; }
    for (const rule of rules) {
      if (matches(rule, a)) {
        const w = a.average_watts;
        out.set(a.id, [w ? `rule: ${describe(rule)} (avg ${pyRound(w)} W)` : `rule: ${describe(rule)}`, pyDumps(rule, true)]);
        break;
      }
    }
  }
  return out;
}

/** Sync activity_excluded with rules + overrides (idempotent). Returns [n, added, removed]. */
export function apply(db, now = new Date()) {
  const want = evaluate(db);
  const have = new Map(db.all('SELECT activity_id, reason, rule FROM activity_excluded').map((r) => [r.activity_id, [r.reason, r.rule]]));
  const gone = [...have.keys()].filter((k) => !want.has(k));
  for (const k of gone) db.run('DELETE FROM activity_excluded WHERE activity_id = ?', k);
  let added = 0;
  for (const [k, [reason, rule]] of want) {
    const h = have.get(k);
    if (h) { if (h[0] !== reason || h[1] !== rule) db.run('UPDATE activity_excluded SET reason = ?, rule = ? WHERE activity_id = ?', reason, rule, k); }
    else { db.run('INSERT INTO activity_excluded VALUES (?,?,?,?)', k, reason, rule, nowIso(now)); added++; }
  }
  return [want.size, added, gone.length];
}

// ── B83: the athlete's own marks (activity_marks) ──
export const MARK_REASONS = ['not_mine', 'exclude_metrics'];

/** Map activity_id → 'not_mine' | 'exclude_metrics' (empty before the table exists). */
export function markMap(db) {
  return db.hasTable('activity_marks') ? new Map(db.all('SELECT activity_id, reason FROM activity_marks').map((r) => [r.activity_id, r.reason])) : new Map();
}

/**
 * Mark an activity (reason 'not_mine' | 'exclude_metrics') or clear the mark (reason null = "include again"), then re-sync activity_excluded.
 * Reversible; nothing is deleted. A ride that a rule would exclude gets an 'include' override when the mark is cleared.
 * Returns {id, reason} or null when the activity does not exist. Throws RangeError for an unknown reason.
 */
export function setMark(db, id, reason, now = new Date()) {
  if (reason !== null && !MARK_REASONS.includes(reason)) throw new RangeError('reason must be not_mine, exclude_metrics or null');
  if (!db.one('SELECT 1 AS x FROM activities WHERE id = ?', id)) return null;
  db.run('DELETE FROM activity_marks WHERE activity_id = ?', id);
  db.run('DELETE FROM activity_exclusion_overrides WHERE activity_id = ?', id);
  if (reason) db.run('INSERT INTO activity_marks VALUES (?,?,?)', id, reason, nowIso(now));
  else if (evaluate(db).has(id)) db.run("INSERT INTO activity_exclusion_overrides VALUES (?, 'include', ?, ?)", id, 'include again', nowIso(now));
  apply(db, now);
  return { id, reason };
}

/** [{id, date, name, sport, reason, at}] for the activities the athlete (or a rule) keeps out of everything; the UI offers "Include again". */
export function excludedList(db) {
  return db.all(`SELECT e.activity_id AS id, substr(a.start_date_local, 1, 10) AS date, a.name AS name, a.sport_type AS sport,
      e.reason AS why, e.excluded_at AS at FROM activity_excluded e JOIN activities a ON a.id = e.activity_id
      ORDER BY a.start_date_local DESC, a.id`)
    .map((r) => ({ id: r.id, date: r.date, name: r.name, sport: r.sport, reason: r.why.startsWith('rule') ? 'rule' : 'not_mine', at: r.at }));
}

/** Ids of activities marked exclude_metrics, sorted. */
export function metricsExcludedIds(db) {
  return [...markMap(db)].filter(([, r]) => r === 'exclude_metrics').map(([k]) => k).sort((a, b) => a - b);
}

export const SUSPECT_DAYS = 90, SUSPECT_MIN_BASE = 5, SUSPECT_EF_OFF = 0.3;
const VIRTUAL = ['VirtualRide'];
/**
 * "Maybe not you" hint (B83): ids of virtual rides with power whose heart rate is missing, or whose efficiency factor
 * (avg watts / avg HR) is more than 30 % off the median of the athlete's rides in the 90 days before. Needs >= 5 such rides as the
 * baseline (otherwise nothing is flagged). Only a flag for the UI; nothing is excluded. rows: visible activities (id, sport_type,
 * start_date_local, average_heartrate, average_watts). Mirror: exclusions.py suspect_ids().
 */
export function suspectIds(rows) {
  const base = rows.filter((r) => r.average_heartrate > 0 && r.average_watts > 0 && r.start_date_local)
    .map((r) => ({ id: r.id, d: r.start_date_local.slice(0, 10), ef: r.average_watts / r.average_heartrate }));
  const out = new Set();
  for (const r of rows) {
    if (!VIRTUAL.includes(r.sport_type) || !(r.average_watts > 0) || !r.start_date_local) continue;
    const d = r.start_date_local.slice(0, 10), lo = addDays(d, -SUSPECT_DAYS);
    const ref = base.filter((b) => b.id !== r.id && b.d >= lo && b.d <= d);
    if (ref.length < SUSPECT_MIN_BASE) continue;
    if (!(r.average_heartrate > 0)) { out.add(r.id); continue; }
    const med = median(ref.map((b) => b.ef));
    if (Math.abs(r.average_watts / r.average_heartrate / med - 1) > SUSPECT_EF_OFF) out.add(r.id);
  }
  return out;
}
