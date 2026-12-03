// B84: the automatic virtual-ride rule needs a low average AND low peaks; old default migrated; FTP keeps interval sessions. Synthetic data only.
//   node --no-warnings --test tests/exclusion_rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { register } from 'node:module';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const { apply, getRules, matches, SEED_RULES } = await import('../src/model/exclusions.js');
const { LoadModel } = await import('../src/model/load_model.js');

function makeDO() {
  const sqlite = new DatabaseSync(':memory:');
  const sql = { exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {}, deleteAll: async () => {} }, blockConcurrencyWhile: (f) => f() };
  return new AthleteDO(ctx, { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin' });
}
function ride(db, id, date, sport, watts, eff20) {
  db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, moving_time, distance, average_watts, average_heartrate, max_heartrate, trainer, commute, raw_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'{"device_watts":true}')`,
    id, `Synthetic ${id}`, sport, date + 'T08:00:00Z', date + 'T09:00:00Z', 3600, 30000, watts, 140, 170, sport === 'VirtualRide' ? 1 : 0);
  if (eff20) db.run('INSERT INTO power_efforts VALUES (?,?,?)', id, 1200, eff20);
}
const OLD = '[{"sport": "VirtualRide", "max_avg_watts": 160}]';
const setRules = (db, v) => db.run('INSERT OR REPLACE INTO config(key, value) VALUES (?, ?)', 'exclude_rules', v);
function seed() {
  const d = makeDO(), db = d.db;
  for (let i = 0; i < 6; i++) ride(db, 100 + i, `2026-10-${String(2 + i * 4).padStart(2, '0')}`, 'Ride', 190, 230);
  ride(db, 901, '2026-11-10', 'VirtualRide', 150, 300);   // own interval session: low average, best 20 min 300 W
  ride(db, 900, '2026-11-12', 'VirtualRide', 140, 150);   // another person: low average and low peaks
  ride(db, 902, '2026-11-14', 'VirtualRide', 150, null);  // no peak data at all
  return d;
}
const ftp = (db) => new LoadModel(db, { today: '2026-11-20' }).ftp;

test('rule semantics: best 20 min / NP fallback', () => {
  const r = SEED_RULES[0];
  assert.equal(matches(r, { sport_type: 'VirtualRide', average_watts: 150, best20: 300, np: null }), false);
  assert.equal(matches(r, { sport_type: 'VirtualRide', average_watts: 150, best20: 150, np: null }), true);
  assert.equal(matches(r, { sport_type: 'VirtualRide', average_watts: 150, best20: null, np: 210 }), false);   // NP fallback
  assert.equal(matches(r, { sport_type: 'VirtualRide', average_watts: 150, best20: null, np: null }), true);   // unknown: avg decides
  assert.equal(matches({ sport: 'VirtualRide', max_avg_watts: 160 }, { sport_type: 'VirtualRide', average_watts: 150, best20: 300 }), true);   // old rule unchanged
});

test('B84 repro: old rule drops the interval session and lowers FTP; new default keeps it', () => {
  const d = seed(), db = d.db;
  setRules(db, '[{"sport": "VirtualRide", "max_avg_watts": 160, "legacy": true}]');   // old semantics (not migrated: extra key)
  apply(db);
  assert.deepEqual(db.all('SELECT activity_id FROM activity_excluded ORDER BY 1').map((r) => r.activity_id), [900, 901, 902]);
  const before = ftp(db);
  setRules(db, OLD);                                   // exactly the old default: migrated on apply
  apply(db);
  assert.deepEqual(getRules(db), SEED_RULES);
  assert.equal(db.one("SELECT value FROM config WHERE key = 'exclude_rules'").value, JSON.stringify(SEED_RULES).replace(/,/g, ', ').replace(/:/g, ': '));
  assert.deepEqual(db.all('SELECT activity_id FROM activity_excluded ORDER BY 1').map((r) => r.activity_id), [900, 902]);
  const after = ftp(db);
  assert.ok(after > before, `${before} -> ${after}`);
  assert.equal(Math.round(after), Math.round(300 * 0.95));   // best 20 min of the interval session
});

test('manual include/exclude still win over the rule', () => {
  const d = seed(), db = d.db;
  setRules(db, OLD);
  db.run("INSERT INTO activity_exclusion_overrides VALUES (900, 'include', NULL, 'x')");
  db.run("INSERT INTO activity_exclusion_overrides VALUES (901, 'exclude', NULL, 'x')");
  apply(db);
  assert.deepEqual(db.all('SELECT activity_id FROM activity_excluded ORDER BY 1').map((r) => r.activity_id), [901, 902]);
});
