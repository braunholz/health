// Planned vs done (B07): watts30 (30 s averages of the 1 Hz watts stream, `ps` in coach.json) on the vectors shared with
// the Python export (tests/fixtures/watts30.json), and `ps` in the Worker's coach.json for recent power rides only.
//   node --no-warnings --test tests/watts30.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { Exporter, PS_RES, watts30 } from '../src/model/export.js';

const FIX = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/watts30.json', import.meta.url), 'utf8'));

test('watts30 equals the Python export on the shared vectors', () => {
  assert.equal(PS_RES, FIX.res);
  for (const c of FIX.cases) assert.deepEqual(watts30(c.w), c.ps, c.name);
});

test('coach.json: ps on power rides of the last 15 days only', () => {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  const NOW = new Date('2026-11-28T10:00:00Z');
  const add = (id, date, sport, watts) => {
    db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, distance, moving_time, elapsed_time,
            total_elevation_gain, average_watts, average_heartrate, trainer, commute, raw_json)
            VALUES (?, 'r', ?, ?, ?, 30000, ?, ?, 0, 200, 140, 1, 0, '{"device_watts":true}')`,
      id, sport, date + 'T10:00:00Z', date + 'T11:00:00', watts.length, watts.length);
    db.run('INSERT INTO activity_streams (activity_id, watts_json, fetched_at) VALUES (?, ?, ?)', id, JSON.stringify(watts), 'x');
  };
  const w = [...Array(3600).keys()].map((i) => (i < 1800 ? 100 : 250));
  add(1, '2026-11-25', 'Ride', w);                  // recent power ride: gets ps
  add(2, '2026-11-01', 'Ride', w);                  // older than 15 days: no ps
  add(3, '2026-11-26', 'Run', w);                   // not a bike
  const ex = new Exporter(db, { now: NOW, tz: 'Europe/Berlin', pages: [], geojson: () => '{"type":"FeatureCollection","features":[]}' });
  const coach = JSON.parse(ex.build('').app['coach.json']);
  const by = Object.fromEntries(coach.activities.map((a) => [a.id, a]));
  assert.equal(by[1].ps.length, 120);
  assert.deepEqual([by[1].ps[0], by[1].ps[59], by[1].ps[60], by[1].ps[119]], [100, 100, 250, 250]);
  assert.equal(by[2] && by[2].ps, undefined);
  assert.equal(by[3] && by[3].ps, undefined);
});
