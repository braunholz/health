// Gear service log (B49): distance since a service, status thresholds, write validation and the
// hidden-activities rule, on node:sqlite with synthetic rows only. node --test cloud/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { applyGearOp, GearError, gearServices, kmSince, statusOf, DEFAULT_INTERVAL_KM } from '../src/model/gear_service.js';

const setup = () => {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  db.run("INSERT INTO gear (id, name, gear_type) VALUES ('b1', 'Synthetic bike', 'bike')");
  return db;
};
const ride = (db, id, day, meters, gear = 'b1') =>
  db.run('INSERT INTO activities (id, name, start_date_local, distance, raw_json) VALUES (?,?,?,?,?)',
    id, `ride ${id}`, `${day}T08:00:00Z`, meters, JSON.stringify({ gear_id: gear }));
const NOW = '2026-11-28T10:00:00Z';

test('kmSince sums only rides on or after the service day', () => {
  const rides = [{ day: '2026-03-01', meters: 40000 }, { day: '2026-03-10', meters: 25000 }, { day: '2026-03-20', meters: 15500 }];
  assert.equal(kmSince(rides, '2026-03-10'), 40.5);
  assert.equal(kmSince(rides, '2026-04-01'), 0);
  assert.equal(kmSince([], '2026-01-01'), 0);
});

test('statusOf: none without an interval, ok below 80 %, soon from 80 %, due from 100 %', () => {
  assert.deepEqual(statusOf(500, null), { km_remaining: null, pct: null, status: 'none' });
  assert.equal(statusOf(799, 1000).status, 'ok');          // 79.9 % is still below the 80 % line
  assert.equal(statusOf(500, 1000).status, 'ok');
  assert.equal(statusOf(800, 1000).status, 'soon');
  assert.equal(statusOf(999.9, 1000).status, 'soon');
  const due = statusOf(1000, 1000);
  assert.deepEqual([due.status, due.km_remaining, due.pct], ['due', 0, 100]);
  assert.equal(statusOf(1250, 1000).km_remaining, 0);
});

test('add uses the default interval per part and rejects bad input', () => {
  const db = setup();
  const r = applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '2026-03-01' }, NOW);
  assert.equal(db.one('SELECT interval_km FROM gear_service WHERE id = ?', r.id).interval_km, DEFAULT_INTERVAL_KM.chain);
  const custom = applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'custom', label: 'Bottom bracket', done_at: '2026-03-01' }, NOW);
  assert.equal(db.one('SELECT interval_km FROM gear_service WHERE id = ?', custom.id).interval_km, null);
  assert.throws(() => applyGearOp(db, { op: 'add', gear_id: 'nope', part: 'chain', done_at: '2026-03-01' }, NOW), GearError);
  assert.throws(() => applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'saddle', done_at: '2026-03-01' }, NOW), GearError);
  assert.throws(() => applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '01.03.2026' }, NOW), GearError);
  assert.throws(() => applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'custom', done_at: '2026-03-01' }, NOW), GearError);
  assert.throws(() => applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '2026-03-01', interval_km: -5 }, NOW), GearError);
});

test('update changes only the given fields; delete removes the entry', () => {
  const db = setup();
  const { id } = applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'brake_pads', done_at: '2026-03-01', note: 'front + rear' }, NOW);
  applyGearOp(db, { op: 'update', id, interval_km: 1500 }, NOW);
  const row = db.one('SELECT * FROM gear_service WHERE id = ?', id);
  assert.deepEqual([row.interval_km, row.note, row.done_at], [1500, 'front + rear', '2026-03-01']);
  applyGearOp(db, { op: 'delete', id }, NOW);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM gear_service').n, 0);
  assert.throws(() => applyGearOp(db, { op: 'delete', id }, NOW), GearError);
});

test('services: km since counts only the bike, after done_at, and skips hidden activities', () => {
  const db = setup();
  db.run("INSERT INTO gear (id, name, gear_type) VALUES ('b2', 'Other bike', 'bike')");
  ride(db, 1, '2026-02-20', 90000);            // before the service: not counted
  ride(db, 2, '2026-03-02', 30000);
  ride(db, 3, '2026-03-05', 20000);
  ride(db, 4, '2026-03-06', 50000, 'b2');      // other bike
  ride(db, 5, '2026-03-07', 60000);            // hidden below
  db.run("INSERT INTO activity_excluded (activity_id, reason, rule, excluded_at) VALUES (5, 'test', 'test', 'x')");
  applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '2026-03-01' }, NOW);
  const list = gearServices(db).get('b1');
  assert.equal(list.length, 1);
  assert.equal(list[0].km_since, 50);
  assert.equal(list[0].status, 'ok');          // 50 of 2500
  assert.equal(list[0].current, true);
});

test('current marks the newest entry per part; custom parts are kept apart by label', () => {
  const db = setup();
  applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '2026-01-10' }, NOW);
  applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'chain', done_at: '2026-03-10' }, NOW);
  applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'custom', label: 'A', done_at: '2026-02-01' }, NOW);
  applyGearOp(db, { op: 'add', gear_id: 'b1', part: 'custom', label: 'B', done_at: '2026-02-01' }, NOW);
  const list = gearServices(db).get('b1');
  assert.deepEqual(list.map((s) => s.current), [true, true, true, false]);   // newest first: chain 03-10, B, A, chain 01-10
  assert.equal(list[0].done_at, '2026-03-10');
});
