// Port of exclusions.py: rides that aren't the athlete's (e.g. someone else on Zwift) →
// activity_excluded, from config 'exclude_rules' + manual overrides. Run BEFORE dedupe.
import { J } from '../db.js';
import { pyRound } from '../util.js';

export const RULES_KEY = 'exclude_rules';
// exclusions.py seeds [{"sport": "VirtualRide", "max_avg_watts": 160}] — Christopher's household rule.
// His migrated config carries that rule; any other athlete starts with no rules (multi-user).
export const DEFAULT_RULES = [];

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
  return JSON.parse(row.value || '[]');
}

export function matches(rule, a) {
  const sport = rule.sport;
  if (sport !== undefined && sport !== null && !(Array.isArray(sport) ? sport : [sport]).includes(a.sport_type)) return false;
  const w = a.average_watts;
  if ('max_avg_watts' in rule && (w === null || w <= 0 || w >= rule.max_avg_watts)) return false;
  if ('min_avg_watts' in rule && (w === null || w < rule.min_avg_watts)) return false;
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
  for (const k of ['device', 'name_contains', 'before', 'after']) if (k in rule) parts.push(`${k} ${rule[k]}`);
  return parts.join(', ') || 'all';
}

/** Map activity_id → [reason, rule_json] that should be excluded now. */
export function evaluate(db) {
  const rules = getRules(db);
  const over = new Map(db.all('SELECT activity_id, action, note FROM activity_exclusion_overrides')
    .map((r) => [r.activity_id, [r.action, r.note]]));
  const out = new Map();
  for (const a of db.iter(`SELECT id, sport_type, average_watts, name, substr(start_date_local, 1, 10) AS date,
      ${J('device_name', 'activities')} AS device FROM activities`)) {
    const o = over.get(a.id);
    if (o && o[0] === 'include') continue;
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
