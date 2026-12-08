// Power tab (B77): MMP per ride (prefix sums) against a brute-force reference, durability after kJ, the incremental
// fill of power_mmp (cap per build, marker rows, refill on a new stream) and power.json from the Exporter. Synthetic data only.
//   node --no-warnings --test tests/power_mmp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { storeStream } from '../src/strava.js';
import { buildPower, coachPeaks, durability, fillPowerMmp, KJ_DURS, MMP_DURS, MMP_VER, mmp } from '../src/model/power_mmp.js';

const FIX = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/power_mmp.json', import.meta.url), 'utf8'));

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function stream(n, seed) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => (r() < 0.02 ? null : Math.round(180 + 80 * Math.sin(i / 70) + 120 * (r() < 0.05 ? r() * 6 : r()))));
}
function brute(w, d) {
  if (w.length < d) return null;
  let b = -1;
  for (let i = 0; i + d <= w.length; i++) { let s = 0; for (let k = i; k < i + d; k++) s += Math.max(0, w[k] || 0); if (s > b) b = s; }
  const x = Math.floor(b / d + 0.5);
  return x > 0 ? x : null;
}

test('mmp equals brute force on every grid duration the ride covers', () => {
  const w = stream(2500, 3);
  const m = mmp(w);
  MMP_DURS.forEach((d, i) => assert.equal(m[i], d <= 2500 ? brute(w, d) : null, `d=${d}`));
  assert.ok(MMP_DURS.length >= 38 && MMP_DURS[0] === 1 && MMP_DURS.at(-1) === 18000);
});

test('shared vectors with the Python port (tests/fixtures/power_mmp.json)', () => {
  for (const c of FIX.cases) {
    assert.deepEqual(mmp(c.w), c.mmp, c.name);
    assert.deepEqual(durability(c.w), c.dur, c.name);
  }
});

test('durability: best 1/5/20 min after 1000 / 2000 kJ', () => {
  const w = Array(4 * 3600).fill(200);                         // 720 kJ per hour
  for (let i = 3 * 3600; i < 3 * 3600 + 300; i++) w[i] = 320;   // a 5-min effort after 2160 kJ
  const d = durability(w);
  assert.deepEqual(Object.keys(d).map(Number), [1000, 2000]);  // 4 h at 200 W ≈ 2.9 MJ: 3000 kJ is never reached
  assert.equal(d[2000][KJ_DURS.indexOf(300)], 320);
  assert.equal(d[1000][KJ_DURS.indexOf(1200)], Math.floor((300 * 320 + 900 * 200) / 1200 + 0.5));
});

function seed(db, id, date, sport, watts) {
  db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, moving_time, average_watts, trainer, commute, raw_json)
          VALUES (?, ?, ?, ?, ?, ?, 200, 0, 0, '{"device_watts":true,"kilojoules":900}')`,
    id, `Synthetic ${id}`, sport, date + 'T09:00:00Z', date + 'T10:00:00', watts ? watts.length : 3600);
  if (watts !== undefined) db.run('INSERT INTO activity_streams VALUES (?,?,?)', id, watts ? JSON.stringify(watts) : null, 'x');
}

test('incremental fill: newest first, capped, marker rows, bikes only; a new stream refills', () => {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  assert.ok(db.hasTable('power_mmp'));
  for (let i = 1; i <= 5; i++) seed(db, i, `2026-0${i}-10`, 'Ride', stream(900 + i * 100, i));
  seed(db, 6, '2026-06-01', 'Run', stream(600, 6));
  assert.equal(fillPowerMmp(db, 2), 2);
  assert.deepEqual(db.all('SELECT DISTINCT activity_id AS id FROM power_mmp ORDER BY id').map((r) => r.id), [4, 5]);
  assert.equal(fillPowerMmp(db, 10), 3);
  assert.equal(fillPowerMmp(db, 10), 0);                            // everything has its marker
  assert.equal(db.one('SELECT watts FROM power_mmp WHERE activity_id = 1 AND duration = 0').watts, MMP_VER);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM power_mmp WHERE activity_id = 6').n, 0);   // runs are not curves
  // a new stream through the sync path replaces the rows right away
  const w = Array(1200).fill(400);
  storeStream(db, 3, w, new Date('2026-11-20T10:00:00Z'));
  assert.equal(db.one('SELECT watts FROM power_mmp WHERE activity_id = 3 AND after_kj = 0 AND duration = 600').watts, 400);
  storeStream(db, 2, [], new Date('2026-11-20T10:00:00Z'));          // no stream: only the marker stays
  assert.equal(db.one('SELECT COUNT(*) AS n FROM power_mmp WHERE activity_id = 2').n, 1);
});

test('power.json: compact arrays, hidden rides out, merged parts folded into the parent, weight history', () => {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  seed(db, 1, '2026-10-01', 'GravelRide', stream(3000, 1));
  seed(db, 2, '2026-10-02', 'VirtualRide', stream(1000, 2));
  seed(db, 3, '2026-10-03', 'Ride', stream(1000, 3));
  seed(db, 4, '2026-10-03', 'Ride', Array(400).fill(900));
  db.run("INSERT INTO activity_merges (part_id, parent_id, offset_seconds) VALUES (4, 3, 1200)");
  db.run("INSERT INTO activity_excluded (activity_id, reason) VALUES (2, 'test')");
  db.run("INSERT INTO health_metrics (date, weight_kg) VALUES ('2026-09-01', 71.5), ('2026-10-01', 70.8), ('2026-10-02', 12)");
  const { data, filled } = buildPower(db, { today: '2026-11-20' });
  assert.equal(filled, 4);
  assert.deepEqual(data.durations, MMP_DURS);
  const ids = data.activities.map((a) => a.id);
  assert.ok(!ids.includes(2) && !ids.includes(4), JSON.stringify(ids));
  const g = data.activities.find((a) => a.id === 1), r = data.activities.find((a) => a.id === 3);
  assert.equal(g.sport, 'GravelRide'); assert.equal(g.indoor, false); assert.equal(g.kj, 900);
  assert.equal(g.p.length, MMP_DURS.indexOf(2700) + 1);              // trimmed after the longest covered duration
  assert.equal(r.p[MMP_DURS.indexOf(300)], 900);                     // the part's effort counts for the parent
  assert.equal(r.kj, 1800);
  assert.deepEqual(data.weight.series, [['2026-09-01', 71.5], ['2026-10-01', 70.8]]);
  assert.equal(data.weight.source, 'health');
});

test('coachPeaks: 90-day bests for 1, 5 and 20 min (session formats), short p arrays and older rides ignored', () => {
  const P = (date, w60, w300, w1200) => { const p = MMP_DURS.map(() => null);
    p[MMP_DURS.indexOf(60)] = w60; p[MMP_DURS.indexOf(300)] = w300; if (w1200 != null) p[MMP_DURS.indexOf(1200)] = w1200;
    return { date, p: p.slice(0, w1200 != null ? MMP_DURS.indexOf(1200) + 1 : MMP_DURS.indexOf(300) + 1) }; };
  const power = { generated: '2026-11-20', activities: [P('2026-11-10', 400, 300, 260), P('2026-08-01', 500, 350, 280), P('2026-10-01', 420, 290)] };
  assert.deepEqual(coachPeaks(power), { v: 1, days: 90, p60: 420, p300: 300, p1200: 260 });
  assert.deepEqual(coachPeaks({ generated: '2026-11-20', activities: [] }), { v: 1, days: 90, p60: null, p300: null, p1200: null });
});
