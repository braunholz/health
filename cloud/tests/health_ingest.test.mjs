// Apple Health ingest (B57 sleep detail): old and new payloads, null handling, validation, outputs, export.
// node --test cloud/tests/   Synthetic data only; the Durable Object is the real AthleteDO on node:sqlite with a fake ctx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const { Exporter } = await import('../src/model/export.js');
const { NodeSql } = await import('../src/db.js');
const H = await import('../src/model/health_ingest.js');

function makeDO() {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { databaseSize: 0, exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  const d = new AthleteDO(ctx, { ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin' });
  return d;
}
const post = async (d, body) => { const r = await d.ingestHealth(body); return [r.status, await r.json()]; };
const row = (d, date) => d.db.one('SELECT * FROM health_metrics WHERE date = ?', date);

const NIGHT = { date: '2026-11-20', hrv_ms: 61.5, resting_hr: 50.2, sleep_hours: 7.4, steps: 9100.6,
  sleep_core_min: 250, sleep_deep_min: 70, sleep_rem_min: 95, sleep_unspec_min: 0, sleep_awake_min: 28, sleep_inbed_min: 470,
  sleep_awakenings: 3, sleep_onset_min: -48, sleep_wake_min: 412, resp_rate: 14.6, spo2_pct: 96.4, wrist_temp_c: 34.8,
  hrv_night_ms: 68.2, hrv_rmssd_ms: 55.5, hr_night_min: 46, hr_day_bpm: 72.4, active_kcal: 640 };

test('migration 6 adds every sleep column, all nullable', () => {
  const d = makeDO();
  const cols = d.db.columns('health_metrics');
  for (const k of H.SLEEP_KEYS) assert.ok(cols.has(k), k);
  assert.ok(H.SLEEP_KEYS.length >= 14);
});

test('old app payload (6 fields, no sleep detail) still works and leaves the new columns null', async () => {
  const d = makeDO();
  const [status, body] = await post(d, { source: 'iphone', days: [{ date: '2026-11-19', hrv_ms: 58, resting_hr: 51, sleep_hours: 7.1, steps: 8000.4, vo2max: 50.1, weight_kg: 72.3 }] });
  assert.equal(status, 200); assert.equal(body.days, 1);
  const r = row(d, '2026-11-19');
  assert.deepEqual([r.hrv_ms, r.resting_hr, r.sleep_hours, r.steps, r.vo2max, r.weight_kg], [58, 51, 7.1, 8000, 50.1, 72.3]);
  for (const k of H.SLEEP_KEYS) assert.equal(r[k], null, k);
  assert.equal(r.source, 'ios_healthkit:iphone');
});

test('new payload stores all sleep fields; counts are whole numbers', async () => {
  const d = makeDO();
  const [status] = await post(d, { source: 'iphone', days: [{ ...NIGHT, sleep_awakenings: 3.7 }] });
  assert.equal(status, 200);
  const r = row(d, NIGHT.date);
  for (const k of H.SLEEP_KEYS) if (k !== 'sleep_awakenings') assert.equal(r[k], NIGHT[k], k);
  assert.equal(r.sleep_awakenings, 3);
  assert.equal(r.steps, 9100);
});

test('a day with only sleep detail is accepted; empty or invalid days are not', async () => {
  const d = makeDO();
  assert.equal((await post(d, { days: [{ date: '2026-11-20', spo2_pct: 95 }] }))[0], 200);
  assert.equal(row(d, '2026-11-20').spo2_pct, 95);
  assert.equal((await post(d, { days: [{ date: '2026-11-21' }] }))[0], 400);               // nothing to store
  assert.equal((await post(d, { days: [{ date: 'x', spo2_pct: 95 }, null, 5] }))[0], 400); // bad date / junk entries
  assert.equal((await post(d, { nope: 1 }))[0], 400);                                       // not a payload
  assert.equal((await post(d, null))[0], 400);
});

test('null, missing, string and out-of-range values never overwrite or get stored', async () => {
  const d = makeDO();
  await post(d, { days: [NIGHT] });
  // a later partial upload (e.g. phone without access to temperature, nulls from the app) keeps the earlier values
  await post(d, { days: [{ date: NIGHT.date, hrv_ms: 70, wrist_temp_c: null, spo2_pct: null, resp_rate: 'abc', sleep_deep_min: 5000, hr_night_min: -3, hr_day_bpm: 400, active_kcal: -5 }] });
  const r = row(d, NIGHT.date);
  assert.equal(r.hrv_ms, 70);                               // new value wins
  assert.equal(r.wrist_temp_c, NIGHT.wrist_temp_c);         // null keeps the old one
  assert.equal(r.spo2_pct, NIGHT.spo2_pct);
  assert.equal(r.resp_rate, NIGHT.resp_rate);               // not a number
  assert.equal(r.sleep_deep_min, NIGHT.sleep_deep_min);     // out of range: ignored
  assert.equal(r.hr_night_min, NIGHT.hr_night_min);
  assert.equal(r.hr_day_bpm, NIGHT.hr_day_bpm);             // out of range: ignored
  assert.equal(r.active_kcal, NIGHT.active_kcal);
  // numeric strings are accepted like the base fields; out-of-range values on a fresh night stay null
  await post(d, { days: [{ date: '2026-11-22', spo2_pct: '97.5', wrist_temp_c: 99, resp_rate: 0 }] });
  const s = row(d, '2026-11-22');
  assert.equal(s.spo2_pct, 97.5); assert.equal(s.wrist_temp_c, null); assert.equal(s.resp_rate, null);
});

test('uploading the same night again replaces stage values (the 7-day resend picks up late watch data)', async () => {
  const d = makeDO();
  await post(d, { days: [{ date: NIGHT.date, sleep_core_min: 200, sleep_awakenings: 1 }] });
  await post(d, { days: [{ date: NIGHT.date, sleep_core_min: 250, sleep_awakenings: 3 }] });
  const r = row(d, NIGHT.date);
  assert.deepEqual([r.sleep_core_min, r.sleep_awakenings], [250, 3]);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM health_metrics').n, 1);
});

test('parseHealthDays keeps only known, valid fields', () => {
  const days = H.parseHealthDays({ days: [{ date: '2026-11-20', spo2_pct: 96, evil: 1, 'x; DROP TABLE a': 1, sleep_core_min: 12.345 }] });
  assert.deepEqual(days, [{ date: '2026-11-20', spo2_pct: 96, sleep_core_min: 12.35 }]);
  assert.equal(H.parseHealthDays({}), null);
});

test('wrist temperature deviation: median of the previous nights, needs 5, ignores gaps in data', () => {
  const rows = [];
  for (let i = 1; i <= 8; i++) rows.push({ date: `2026-11-${String(i).padStart(2, '0')}`, wrist_temp_c: 34.5 + (i % 2 ? 0.1 : -0.1) });
  rows.push({ date: '2026-11-09', wrist_temp_c: null });
  rows.push({ date: '2026-11-10', wrist_temp_c: 35.5 });
  const dev = H.wristTempDeviations(rows);
  assert.equal(dev.has('2026-11-05'), false);               // only 4 earlier nights
  assert.equal(dev.has('2026-11-06'), true);
  assert.equal(dev.has('2026-11-09'), false);               // no temperature that night
  assert.equal(dev.get('2026-11-10'), 1);                   // 35.5 - median(34.4/34.6 x4) = 1.0
  // nights older than 30 days are not part of the baseline
  assert.equal(H.wristTempDeviations([...[1, 2, 3, 4, 5].map((i) => ({ date: `2026-09-0${i}`, wrist_temp_c: 30 })), { date: '2026-11-10', wrist_temp_c: 35 }]).size, 0);
});

test('app output (summary.json health): old rows unchanged, sleep keys only on nights that have them, deviation added', async () => {
  const d = makeDO();
  const days = [];
  for (let i = 1; i <= 7; i++) days.push({ date: `2026-11-0${i}`, sleep_hours: 7, wrist_temp_c: 34.5 });
  days.push({ date: '2026-11-08', hrv_ms: 60, sleep_hours: 7.2, wrist_temp_c: 35.0, sleep_deep_min: 80, spo2_pct: 96 });
  days.push({ date: '2026-11-09', hrv_ms: 62 });                                        // watch-less night
  await post(d, { days });
  const ex = new Exporter(d.db, { now: new Date('2026-11-10T08:00:00Z') });
  const health = ex.healthMetrics();
  const by = Object.fromEntries(health.map((r) => [r.date, r]));
  assert.deepEqual(Object.keys(by['2026-11-09']).sort(), ['date', 'hrv_ms', 'resting_hr', 'sleep_hours', 'steps', 'vo2max', 'weight_kg'].sort());
  assert.equal(by['2026-11-08'].sleep_deep_min, 80);
  assert.equal(by['2026-11-08'].spo2_pct, 96);
  assert.equal('sleep_core_min' in by['2026-11-08'], false);     // null stays out
  assert.equal(by['2026-11-08'].wrist_temp_dev_c, 0.5);
  assert.equal('wrist_temp_dev_c' in by['2026-11-03'], false);   // not enough earlier nights yet
});

test('backup / export dump contains the new columns and restores with their values', async () => {
  const d = makeDO();
  await post(d, { days: [NIGHT] });
  const sql = await d.exportDump(false).text();
  for (const k of H.SLEEP_KEYS) assert.ok(sql.includes(`"${k}"`), `dump lacks ${k}`);
  const copy = new DatabaseSync(':memory:');
  copy.exec(sql);
  const r = copy.prepare('SELECT * FROM health_metrics WHERE date = ?').get(NIGHT.date);
  assert.equal(r.sleep_rem_min, 95); assert.equal(r.wrist_temp_c, 34.8); assert.equal(r.sleep_awakenings, 3);
});

test('admin import (Mac mirror / merge_back) accepts the new columns', () => {
  const d = makeDO();
  d.importRows({ table: 'health_metrics', columns: ['date', 'spo2_pct'], rows: [['2026-11-20', 95.5]] });
  assert.equal(row(d, '2026-11-20').spo2_pct, 95.5);
});

test('coach.json health[] (readiness, B10): compact overnight keys only on nights that have them', async () => {
  const d = makeDO();
  await post(d, { days: [NIGHT, { date: '2026-11-19', hrv_ms: 58, resting_hr: 51, sleep_hours: 7.1 }] });
  const ex = new Exporter(d.db, { now: new Date('2026-11-21T08:00:00Z') });
  const health = ex.coach({ power: [], ef: [], rows: [] }).health;
  const by = Object.fromEntries(health.map((r) => [r.date, r]));
  assert.deepEqual(Object.keys(by['2026-11-19']).sort(), ['date', 'hrv', 'rhr', 'sleep', 'steps', 'vo2', 'weight']);
  const n = by['2026-11-20'];
  assert.deepEqual([n.hrvn, n.hrmin, n.core, n.deep, n.rem, n.awake, n.resp, n.temp], [68.2, 46, 250, 70, 95, 28, 14.6, 34.8]);
  assert.equal(n.hrv, 61.5);                                  // the daytime value stays separate
  assert.deepEqual([n.wakes, n.onset, n.wake, n.inbed], [3, -48, 412, 470]);   // daily scores (B58)
  for (const k of ['spo2', 'wrist_temp_dev_c', 'sleep_awakenings']) assert.equal(k in n, false, k);
});
