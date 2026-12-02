// summary.json "sync" block (B11): when each source last worked, for the apps' stale-data banners.
//   node --no-warnings --test tests/summary_sync.test.mjs        (in-memory SQLite, no network)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { Exporter } from '../src/model/export.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const GEO = JSON.stringify({ type: 'FeatureCollection', features: [] });

function harness(opts = {}) {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  return { db, ex: new Exporter(db, { now: NOW, tz: 'Europe/Berlin', pages: [], geojson: () => GEO, ...opts }) };
}
const summaryOf = (ex) => JSON.parse(ex.build('').app['summary.json']);

test('empty database: sync block is present with nulls, no throw', () => {
  const { ex } = harness({ strava: { enabled: true, deauthorized: false } });
  const s = summaryOf(ex).sync;
  assert.deepEqual(s.strava, { enabled: true, deauthorized: false, last_ok: null, last_attempt: null,
    last_attempt_ok: null, last_activity: null });
  assert.deepEqual(s.apple_health, { last_day: null, received_at: null });
});

test('last successful sync, last attempt (ok and failed), last Strava activity date', () => {
  const { db, ex } = harness({ strava: { enabled: true } });
  db.run("INSERT INTO config(key, value) VALUES ('last_sync', ?)", JSON.stringify('2026-11-28T09:00:00.000000+00:00'));
  db.run('INSERT INTO sync_log(started_at, finished_at, trigger, ok, summary) VALUES (?,?,?,?,?)',
    '2026-11-28T09:00:00.000000+00:00', '2026-11-28T09:00:05.000000+00:00', 'cron', 1, '{}');
  db.run('INSERT INTO sync_log(started_at, finished_at, trigger, ok, summary) VALUES (?,?,?,?,?)',
    '2026-11-28T10:00:00.000000+00:00', '2026-11-28T10:00:01.000000+00:00', 'cron', 0, '{"error":"HTTP 500"}');
  db.run('INSERT INTO activities (id, name, start_date, start_date_local) VALUES (?,?,?,?)',
    42, 'Morning ride', '2026-11-27T06:00:00Z', '2026-11-27T07:00:00Z');
  db.run('INSERT INTO activities (id, name, start_date, start_date_local) VALUES (?,?,?,?)',
    -7, 'FIT import', '2026-11-28T06:00:00Z', '2026-11-28T07:00:00Z');   // imports (negative ids) are not Strava rows
  const s = summaryOf(ex).sync.strava;
  assert.equal(s.last_ok, '2026-11-28T09:00:00.000000+00:00');
  assert.equal(s.last_attempt, '2026-11-28T10:00:00.000000+00:00');
  assert.equal(s.last_attempt_ok, false);
  assert.equal(s.last_activity, '2026-11-27T07:00:00Z');
});

test('deauthorized and sync-off flags come from the caller; disabled sync reports enabled false', () => {
  const { ex } = harness({ strava: { enabled: false, deauthorized: true } });
  const s = summaryOf(ex).sync.strava;
  assert.equal(s.enabled, false);
  assert.equal(s.deauthorized, true);
});

test('Apple Health: last day and receive time of the iOS uploads only', () => {
  const { db, ex } = harness();
  const ins = (date, source, imported) => db.run(
    'INSERT INTO health_metrics (date, hrv_ms, resting_hr, sleep_hours, steps, source, imported_at) VALUES (?,?,?,?,?,?,?)',
    date, 50, 55, 7.5, 9000, source, imported);
  ins('2026-11-25', 'ios_healthkit:Watch', '2026-11-26T06:00:00.000000+00:00');
  ins('2026-11-27', 'ios_healthkit:Watch', '2026-11-28T06:30:00.000000+00:00');
  ins('2026-11-28', 'import_json', '2026-11-28T08:00:00.000000+00:00');   // not from the app: ignored
  const h = summaryOf(ex).sync.apple_health;
  assert.equal(h.last_day, '2026-11-27');
  assert.equal(h.received_at, '2026-11-28T06:30:00.000000+00:00');
});

test('the sync block carries no tokens or secrets', () => {
  const { db, ex } = harness({ strava: { enabled: true } });
  db.run("INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES ('strava_oauth', ?, ?)",
    JSON.stringify({ access_token: 'SECRET-ACCESS-123', refresh_token: 'SECRET-REFRESH-456' }), NOW.toISOString());
  const block = JSON.stringify(summaryOf(ex).sync);
  assert.ok(!/SECRET|token|refresh|access/i.test(block), block);
});

test('static status (web dashboard) carries the same health under source_health, sync job state untouched', () => {
  const { ex } = harness({ strava: { enabled: true, deauthorized: true } });
  const st = ex.status();
  assert.equal(st.source_health.strava.deauthorized, true);
  assert.deepEqual(st.source_health, summaryOf(ex).sync);
  assert.deepEqual(st.sync, { running: false, fetched: 0, stored: 0, error: null });
});
