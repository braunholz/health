// FTP estimate with decay, confidence and breakthrough (B09): the Worker port of load_model.py on the SAME
// synthetic scenarios as tests/test_ftp_estimate.py (tests/fixtures/ftp_scenarios.json).  node --test cloud/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { LoadModel } from '../src/model/load_model.js';
import { addDays } from '../src/util.js';

const FIX = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/ftp_scenarios.json', import.meta.url), 'utf8'));
const TODAY = FIX.today;
const near = (a, b, tol = 0.11) => a != null && Math.abs(a - b) <= tol;

const build = (efforts) => {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  const ins = (id, day) => db.run("INSERT INTO activities (id, sport_type, start_date_local, moving_time, distance, raw_json) VALUES (?, 'Ride', ?, 3600, 30000, '{}')", id, `${day}T08:00:00`);
  efforts.forEach(([ago, dur, w], i) => {
    ins(i + 1, addDays(TODAY, -ago));
    db.run('INSERT INTO power_efforts VALUES (?,?,?)', i + 1, dur, w);
  });
  if (!efforts.length) ins(1, TODAY);
  return db;
};

for (const [name, sc] of Object.entries(FIX.scenarios)) {
  test(`scenario ${name}`, () => {
    const m = new LoadModel(build(sc.efforts), { ftpOverride: sc.ftp_override ?? null, today: TODAY });
    const info = m.ftp_info;
    assert.equal(m.ftp, info.ftp);
    for (const [k, v] of Object.entries(sc.expect)) {
      const got = k === 'last_hard_days' ? info.age_days : info[k];
      if (typeof v === 'number') assert.ok(near(got, v), `${name}.${k}: ${got} != ${v}`);
      else if (v && typeof v === 'object') {
        for (const [kk, vv] of Object.entries(v)) {
          if (typeof vv === 'number') assert.ok(near(got[kk], vv), `${name}.${k}.${kk}: ${got[kk]} != ${vv}`);
          else assert.equal(got[kk], vv);
        }
      } else assert.equal(got, v, `${name}.${k}`);
    }
  });
}

test('decay is gentle: nothing for 6 weeks, then 1 % per week', () => {
  const m = new LoadModel(build([[0, 1200, 250]]), { today: TODAY });
  assert.equal(m.ftp_info.ftp, 237.5);
  for (const [days, v] of [[42, 237.5], [49, 235.1], [70, 228.0]]) assert.ok(near(m.ftp_info_at(addDays(TODAY, days)).ftp, v), String(days));
});

test('plain recent 20-min best is still 95 %; manual wins over a breakthrough and via config', () => {
  assert.equal(new LoadModel(build([[10, 1200, 200]]), { today: TODAY }).ftp, 190);
  const m = new LoadModel(build([[2, 1200, 300], [90, 1200, 220]]), { ftpOverride: 200, today: TODAY });
  assert.equal(m.ftp, 200); assert.equal(m.ftp_info.breakthrough, null); assert.equal(m.ftp_info.confidence, 'manual');
  const db = build([[2, 1200, 300]]);
  db.run("INSERT INTO config (key, value) VALUES ('ftp_override', '210')");
  assert.equal(new LoadModel(db, { today: TODAY }).ftp, 210);
});

test('history: a later effort does not change the estimate of an earlier date', () => {
  const m = new LoadModel(build([[200, 1200, 220], [5, 1200, 260]]), { today: TODAY });
  assert.ok(near(m.ftp_at(addDays(TODAY, -150)), 206.6));
});
