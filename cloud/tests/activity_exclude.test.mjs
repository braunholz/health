// B83 "not mine" / "ignore for power": route, rebuild effect on FTP / curve / PMC / zones, reversibility, suspect hint, export. Synthetic data only.
//   node --no-warnings --test tests/activity_exclude.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { sha256hex } from '../src/crypto.js';
import { Exporter } from '../src/model/export.js';
import { excludedList, suspectIds } from '../src/model/exclusions.js';
import { buildDocuments } from '../src/data_export.js';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const worker = (await import('../src/index.js')).default;

const NOW = new Date('2026-11-28T10:00:00Z');
const GEO = JSON.stringify({ type: 'FeatureCollection', features: [] });

function makeDO() {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} }, blockConcurrencyWhile: (f) => f() };
  const d = new AthleteDO(ctx, { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin' });
  d.alarmAt = () => alarm;
  return d;
}
const call = (d, body) => d.fetch(new Request('https://athlete/ingest/activity_exclude', { method: 'POST', body: JSON.stringify(body) }));

function ride(db, id, date, sport, { watts = 200, hr = 140, secs = 3600, eff = null } = {}) {
  db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, moving_time, distance, average_watts, average_heartrate, max_heartrate, trainer, commute, raw_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'{"device_watts":true}')`,
    id, `Synthetic ${id}`, sport, date + 'T08:00:00Z', date + 'T09:00:00Z', secs, 30000, watts, hr, hr ? hr + 30 : null, sport === 'VirtualRide' ? 1 : 0);
  if (eff) db.run('INSERT INTO power_efforts VALUES (?,?,?)', id, 1200, eff);
}
function seedAthlete(d) {
  const db = d.db;
  for (let i = 0; i < 12; i++) ride(db, 100 + i, `2026-${i < 6 ? '09' : '10'}-${String(1 + (i % 6) * 4).padStart(2, '0')}`, 'Ride', { watts: 190, hr: 140, eff: 250 });
  ride(db, 900, '2026-11-20', 'VirtualRide', { watts: 150, hr: 0, secs: 7200, eff: 420 });   // someone else on the same account
  db.run('INSERT INTO activity_streams VALUES (?,?,?)', 900, JSON.stringify(Array(600).fill(400)), 'x');
}
const build = (d) => new Exporter(d.db, { now: NOW, tz: 'Europe/Berlin', pages: [], geojson: () => GEO }).build('');
const view = (d) => {
  const r = build(d), s = JSON.parse(r.app['summary.json']), a = JSON.parse(r.app['activities.json']), pw = JSON.parse(r.app['power.json']);
  const c20 = r.static.power_curve.raw.filter((x) => x.duration === 1200).map((x) => x.watts);
  return { ftp: s.ftp, ctl: s.pmc.ctl.at(-1), ids: a.map((x) => x.id), row: a.find((x) => x.id === 900), excluded: s.excluded, c20: Math.max(...c20),
    mmpIds: pw.activities.map((x) => x.id), zonesIds: r.static.analytics.power.map((x) => x.id) };
};

test('rebuild effect: exclude_metrics keeps list + load, not_mine removes everything, null restores exactly', async () => {
  const d = makeDO(); seedAthlete(d);
  const v0 = view(d);                                        // before: the foreign ride is in
  assert.ok(v0.ids.includes(900) && v0.mmpIds.includes(900) && v0.c20 === 420);
  assert.deepEqual(v0.excluded, []);

  let r = await call(d, { id: 900, reason: 'exclude_metrics' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, id: 900, reason: 'exclude_metrics' });
  assert.equal(d.kvGet('dirty'), true); assert.ok(d.alarmAt() > 0);          // a rebuild is scheduled
  const row = d.db.one('SELECT * FROM activity_marks WHERE activity_id = 900');
  assert.equal(row.reason, 'exclude_metrics'); assert.match(row.created_at, /^\d{4}-\d\d-\d\dT/);
  const v1 = view(d);
  assert.ok(v1.ids.includes(900) && v1.row.excl === 'metrics');              // still in the list ...
  assert.ok(v1.row.tss > 0);                                                 // ... and in the load (CTL moves only through the lower FTP)
  assert.equal(v1.c20, 250); assert.ok(v1.ftp < v0.ftp);                     // but not in the FTP / curve
  assert.ok(!v1.mmpIds.includes(900) && !v1.zonesIds.includes(900));          // nor in power.json / zones
  assert.deepEqual(v1.excluded, []);

  r = await call(d, { id: 900, reason: 'not_mine' });
  assert.equal(r.status, 200);
  const v2 = view(d);
  assert.ok(!v2.ids.includes(900));                                          // gone from activities.json
  assert.ok(v2.ctl < v1.ctl);                                                // and from the load
  assert.equal(v2.ftp, v1.ftp); assert.equal(v2.c20, 250);
  assert.equal(v2.excluded.length, 1); assert.equal(v2.excluded[0].id, 900); assert.equal(v2.excluded[0].reason, 'not_mine');
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_marks').n, 1);   // one mark per ride, reason replaced

  r = await call(d, { id: 900, reason: null });                              // "Include again"
  assert.equal(r.status, 200);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_marks').n, 0);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_excluded').n, 0);
  const v3 = view(d);
  assert.deepEqual({ ...v3, row: undefined }, { ...v0, row: undefined });    // identical to before (reversible)
});

test('a ride hidden by a rule: include again writes an override that wins; marking replaces it', async () => {
  const d = makeDO(); seedAthlete(d);
  d.db.run("INSERT INTO config(key, value) VALUES ('exclude_rules', ?)", JSON.stringify([{ sport: 'VirtualRide', max_avg_watts: 160, max_best20_watts: 500 }]));
  const { apply } = await import('../src/model/exclusions.js'); apply(d.db, NOW);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_excluded').n, 1);
  assert.equal(excludedList(d.db)[0].reason, 'rule');
  await call(d, { id: 900, reason: null });
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_excluded').n, 0);
  assert.equal(d.db.one('SELECT action FROM activity_exclusion_overrides WHERE activity_id = 900').action, 'include');
  await call(d, { id: 900, reason: 'not_mine' });
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_exclusion_overrides').n, 0);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_excluded').n, 1);
});

test('route validation: bad reason / missing id -> 400, unknown activity -> 404, nothing written', async () => {
  const d = makeDO(); seedAthlete(d);
  for (const b of [{ id: 900, reason: 'nope' }, { id: 900, reason: 5 }, { reason: 'not_mine' }, { id: '900', reason: 'not_mine' }, null]) assert.equal((await call(d, b)).status, 400, JSON.stringify(b));
  assert.equal((await call(d, { id: 12345, reason: 'not_mine' })).status, 404);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_marks').n, 0);
});

test('suspect hint: virtual ride without HR or with an efficiency far off the 90-day median; never an exclusion', async () => {
  const d = makeDO(); seedAthlete(d);
  ride(d.db, 901, '2026-11-21', 'VirtualRide', { watts: 150, hr: 120 });     // EF 1.25 vs own 190/140 = 1.36: normal
  ride(d.db, 902, '2026-11-22', 'VirtualRide', { watts: 280, hr: 120 });     // EF 2.33: far off
  ride(d.db, 903, '2026-11-23', 'Ride', { watts: 100, hr: 0 });              // not virtual: not flagged
  const flagged = (await Promise.resolve(JSON.parse(build(d).app['activities.json']))).filter((x) => x.suspect).map((x) => x.id).sort();
  assert.deepEqual(flagged, [900, 902]);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM activity_excluded').n, 0);
  // too little history: nothing is flagged
  assert.equal(suspectIds([{ id: 1, sport_type: 'VirtualRide', start_date_local: '2026-11-01T09:00:00', average_watts: 150, average_heartrate: 0 }]).size, 0);
});

test('data export includes the marks', async () => {
  const d = makeDO(); seedAthlete(d);
  await call(d, { id: 900, reason: 'exclude_metrics' });
  const ex = JSON.parse(buildDocuments(d.db, { athlete: 'default', now: NOW }).docs['exclusions.json']);
  assert.deepEqual(ex.marks.map((m) => [m.activity_id, m.reason]), [[900, 'exclude_metrics']]);
});

test('worker routes: upload token and cb Basic Auth reach /ingest/activity_exclude; GET is refused; no token -> 403', async () => {
  const seen = [];
  const sha = await sha256hex('upl-token'), cb = await sha256hex('tester:pw');
  const env = { UPLOAD_TOKEN_SHA256: sha, CB_AUTH_SHA256: cb, DEFAULT_ATHLETE: 'default', ENVIRONMENT: 'staging',
    ATHLETE: { idFromName: (n) => n, get: () => ({ fetch: async (req) => { seen.push({ path: new URL(req.url).pathname, body: await req.text() }); return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }); } }) } };
  const go = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
  const body = JSON.stringify({ id: 900, reason: 'not_mine' });
  let r = await go('https://example.workers.dev/app/activity_exclude', { method: 'POST', body, headers: { 'X-Upload-Token': 'upl-token' } });
  assert.equal(r.status, 200); assert.equal(seen.at(-1).path, '/ingest/activity_exclude'); assert.equal(seen.at(-1).body, body);
  r = await go('https://example.workers.dev/app/activity_exclude', { method: 'POST', body });
  assert.equal(r.status, 403);
  r = await go('https://example.workers.dev/app/activity_exclude', { method: 'GET', headers: { 'X-Upload-Token': 'upl-token' } });
  assert.equal(r.status, 405);
  const auth = 'Basic ' + Buffer.from('tester:pw').toString('base64');
  r = await go('https://braunholz.com/health/cb/app/activity_exclude', { method: 'POST', body, headers: { Authorization: auth, 'X-Pacivo': '1' } });
  assert.equal(r.status, 200); assert.equal(seen.at(-1).path, '/ingest/activity_exclude');
  r = await go('https://braunholz.com/health/cb/app/activity_exclude', { method: 'POST', body, headers: { Authorization: auth } });
  assert.equal(r.status, 403);                                                 // needs X-Pacivo
});
