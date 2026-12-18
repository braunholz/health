// Strava push subscription (B51): Worker route, event validation and the Durable Object's event handling.
// node --test cloud/tests/   Synthetic data only. Strava is a mocked global fetch (any unmocked URL fails the test); no network.
// The Durable Object under test is the real AthleteDO class on node:sqlite with a fake ctx; rebuild() is replaced by a counter.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const { AthleteDO } = await import('../src/athlete_do.js');
const W = await import('../src/strava_webhook.js');
const { UPSERT_ACTIVITY, activityRow } = await import('../src/strava.js');

const HOST = 'https://health-coach-api.post-071.workers.dev';
const URL_WH = `${HOST}/strava/webhook`;
const VERIFY = 'synthetic-verify-token';
const OWNER = 4242, SUB = 777;
const ENC_KEY = Buffer.alloc(32, 7).toString('base64');     // synthetic AES key
const API = 'https://www.strava.com/api/v3';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

// ── fake DO context on node:sqlite ──
function makeDO(envExtra = {}) {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = {
    databaseSize: 0,
    exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; },
  };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  const env = { ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', SYNC_ENABLED: 'on', STRAVA_REFRESH: 'off', TIMEZONE: 'Europe/Berlin',
    TOKEN_ENC_KEY: ENC_KEY, STRAVA_VERIFY_TOKEN: VERIFY, ...envExtra };
  const d = new AthleteDO(ctx, env);
  d.rebuilds = 0;
  d.rebuild = async () => { d.rebuilds++; d.kvPut('dirty', false); d.kvPut('last_build', { at: new Date().toISOString(), local_date: TODAY }); return { ok: true }; };
  d.alarmAt = () => alarm;
  d.db.run("INSERT INTO config(key,value) VALUES('athlete', ?)", JSON.stringify({ id: OWNER, firstname: 'Synthetic' }));
  d.db.run("INSERT INTO config(key,value) VALUES('last_sync', ?)", JSON.stringify(new Date().toISOString()));   // regular sync not due
  d.kvPut('last_build', { at: new Date().toISOString(), local_date: TODAY });
  return d;
}

// ── mocked Strava ──
const strava = { calls: [], activities: {}, streams: {}, athlete: { status: 200, body: { id: OWNER } }, limit429: false, usage: null };
const realFetch = globalThis.fetch;
const reply = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
function installFetch() {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    strava.calls.push(u.replace(API, ''));
    assert.ok(u.startsWith(API), `unexpected network call ${u}`);
    assert.equal(init.headers.Authorization, 'Bearer synthetic-access');
    if (strava.limit429) return reply(429, { message: 'Rate Limit Exceeded' });
    const hdr = strava.usage ? { 'x-ratelimit-usage': strava.usage[0], 'x-ratelimit-limit': strava.usage[1] } : {};
    let m;
    if ((m = u.match(/\/activities\/(\d+)\/streams/))) {
      const s = strava.streams[m[1]];
      return s ? reply(200, { watts: { data: s } }, hdr) : reply(404, { message: 'Record Not Found' }, hdr);
    }
    if ((m = u.match(/\/activities\/(\d+)$/))) {
      const a = strava.activities[m[1]];
      return a ? reply(200, a, hdr) : reply(404, { message: 'Record Not Found' }, hdr);
    }
    if (u.endsWith('/athlete')) return reply(strava.athlete.status, strava.athlete.body, hdr);
    if (u.includes('/athlete/activities')) return reply(200, new URL(u).searchParams.get('page') === '1' ? (strava.list || []) : [], hdr);
    throw new Error(`unmocked Strava URL ${u}`);
  };
}
const activity = (id, extra = {}) => ({ id, name: `Synthetic ride ${id}`, sport_type: 'Ride', type: 'Ride', start_date: '2026-11-28T08:00:00Z',
  start_date_local: '2026-11-28T09:00:00Z', distance: 40000, moving_time: 3600, elapsed_time: 3700, total_elevation_gain: 300, average_speed: 11,
  max_speed: 15, average_watts: 200, device_watts: true, kilojoules: 720, calories: 650, description: 'synthetic',
  segment_efforts: [{ id: 1, name: 'seg' }], splits_metric: [{ a: 1 }], embed_token: 'synthetic-embed', map: { id: 'a1', summary_polyline: 'abcdefgh', polyline: 'x'.repeat(200) }, ...extra });
const WATTS = Array.from({ length: 120 }, (_, i) => 150 + (i % 50));

let d;
beforeEach(async () => {
  strava.calls = []; strava.activities = {}; strava.streams = {}; strava.athlete = { status: 200, body: { id: OWNER } }; strava.limit429 = false; strava.usage = null;
  installFetch();
  d = makeDO();
  await d.store.put('strava_oauth', { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_at: Math.floor(Date.now() / 1000) + 7200 });
});
afterEach(() => { globalThis.fetch = realFetch; });

const ev = (o = {}) => ({ object_type: 'activity', aspect_type: 'create', object_id: 111, owner_id: OWNER, subscription_id: SUB, event_time: 1_800_000_000, updates: {}, ...o });
const receive = (dd, e, t) => W.receiveEvent(dd, W.parseEvent(JSON.stringify(e)) ?? assert.fail('invalid test event'), t);   // as the Worker normalizes it
const nowMs = Date.now();
const rows = (q, ...p) => d.db.all(q, ...p);
const status = async () => (await (await d.fetch(new Request('https://athlete/admin/status', { method: 'POST' }))).json());

// ── Worker side ──
const waits = [];
const env = (extra = {}, stub) => ({ ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', READ_KEY: 'synthetic-read-key', STRAVA_VERIFY_TOKEN: VERIFY,
  ATHLETE: { idFromName: (n) => n, get: () => stub || { fetch: async () => new Response('{"ok":true}') } }, ...extra });
const go = (url, init = {}, e = env()) => worker.fetch(new Request(url, init), e, { waitUntil: (p) => waits.push(p) });
const post = (body, e, url = URL_WH, headers = {}) => go(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }, e);
const challenge = (q, e) => go(`${URL_WH}?${new URLSearchParams(q)}`, {}, e);

test('validation GET: right token -> 200 {"hub.challenge"}', async () => {
  const r = await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': '15f7d1a91c1f40f8a748fd134752feb3', 'hub.verify_token': VERIFY });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('Content-Type'), /application\/json/);
  assert.deepEqual(await r.json(), { 'hub.challenge': '15f7d1a91c1f40f8a748fd134752feb3' });
});

test('validation GET: wrong / missing / near-miss token -> 403, missing mode or challenge -> 400', async () => {
  for (const t of ['wrong', '', VERIFY + 'x', VERIFY.slice(0, -1), VERIFY.toUpperCase()]) {
    const r = await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': 'c', 'hub.verify_token': t });
    assert.equal(r.status, 403, `token "${t}"`);
    assert.ok(!(await r.text()).includes('"hub.challenge"'));
  }
  assert.equal((await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': 'c' })).status, 403);
  assert.equal((await challenge({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY })).status, 400);
  assert.equal((await challenge({ 'hub.challenge': 'c', 'hub.verify_token': VERIFY })).status, 400);
  assert.equal((await challenge({ 'hub.mode': 'unsubscribe', 'hub.challenge': 'c', 'hub.verify_token': VERIFY })).status, 400);
});

test('validation GET: the challenge is echoed as JSON data only (no injection)', async () => {
  const r = await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': '"}</script><x', 'hub.verify_token': VERIFY });
  assert.deepEqual(await r.json(), { 'hub.challenge': '"}</script><x' });
});

test('secret missing or blank -> 503 for GET and POST, whatever the request says', async () => {
  for (const e of [env({ STRAVA_VERIFY_TOKEN: undefined }), env({ STRAVA_VERIFY_TOKEN: '' }), env({ STRAVA_VERIFY_TOKEN: '  ' })]) {
    assert.equal((await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': 'c', 'hub.verify_token': '' }, e)).status, 503);
    assert.equal((await challenge({ 'hub.mode': 'subscribe', 'hub.challenge': 'c', 'hub.verify_token': VERIFY }, e)).status, 503);
    assert.equal((await post(ev(), e)).status, 503);
  }
});

test('route exists on the workers.dev host only: not under /k/<key>, not on braunholz.com or other hosts', async () => {
  let called = 0;
  const e = env({ CB_AUTH_SHA256: 'a'.repeat(64) }, { fetch: async () => { called++; return new Response('{}'); } });
  const q = { 'hub.mode': 'subscribe', 'hub.challenge': 'c', 'hub.verify_token': VERIFY };
  for (const base of ['https://braunholz.com', 'https://www.braunholz.com', 'https://example.com', 'http://localhost:8787']) {
    const r = await go(`${base}/strava/webhook?${new URLSearchParams(q)}`, {}, e);
    assert.notEqual(r.status, 200, base);
    assert.ok(!(await r.text()).includes('hub.challenge'), base);
  }
  assert.equal((await go(`${HOST}/k/synthetic-read-key/strava/webhook?${new URLSearchParams(q)}`, {}, e)).status, 404);
  assert.equal((await go(`${HOST}/strava/webhook/extra?${new URLSearchParams(q)}`, {}, e)).status, 404);
  assert.equal((await go('https://health-coach-api-staging.post-071.workers.dev/strava/webhook?' + new URLSearchParams(q), {}, e)).status, 200);   // staging host is workers.dev too (no secret there -> 503)
  assert.equal(called, 0);
});

test('other methods -> 405', async () => {
  for (const m of ['PUT', 'DELETE', 'PATCH']) assert.equal((await go(URL_WH, { method: m, body: '{}' })).status, 405, m);
  assert.equal((await go(URL_WH, { method: 'HEAD' })).status, 405);
});

test('POST is acknowledged at once: the answer does not wait for the athlete (and so not for Strava)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  let started = false;
  const stub = { fetch: async () => { started = true; await gate; return new Response('{"ok":true}'); } };
  const before = waits.length;
  const r = await post(ev(), env({}, stub));          // would hang here if the answer awaited the athlete
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.ok(started, 'work was handed to the athlete');
  assert.equal(waits.length, before + 1, 'via ctx.waitUntil');
  release(); await Promise.all(waits);
  assert.deepEqual(strava.calls, [], 'the Worker itself never calls Strava');
});

test('POST: a failing athlete does not change the 200 (and never throws out of waitUntil)', async () => {
  const stub = { fetch: async () => { throw new Error('boom'); } };
  const r = await post(ev(), env({}, stub));
  assert.equal(r.status, 200);
  await Promise.all(waits);
});

test('POST: wrong subscription id is ignored with 200 (never reaches the athlete); right one passes; unset = no check', async () => {
  const seen = [];
  const stub = { fetch: async (req) => { seen.push(JSON.parse(await req.text())); return new Response('{}'); } };
  let r = await post(ev({ subscription_id: 999 }), env({ STRAVA_SUBSCRIPTION_ID: String(SUB) }, stub));
  assert.equal(r.status, 200); assert.equal((await r.json()).ignored, true);
  await Promise.all(waits); assert.equal(seen.length, 0);
  r = await post(ev(), env({ STRAVA_SUBSCRIPTION_ID: ` ${SUB} ` }, stub));
  await Promise.all(waits); assert.equal(seen.length, 1);
  r = await post(ev({ subscription_id: 12345 }), env({}, stub));
  await Promise.all(waits); assert.equal(seen.length, 2);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['aspect_type', 'authorized_false', 'event_time', 'object_id', 'object_type', 'owner_id', 'subscription_id']);
});

test('POST: malformed bodies -> 400, oversized -> 413, none reach the athlete', async () => {
  let called = 0;
  const e = env({}, { fetch: async () => { called++; return new Response('{}'); } });
  const bad = ['', 'not json', '[]', 'null', '"x"', '123', '{}', '{"object_type":"activity"}',
    JSON.stringify(ev({ object_type: 'gear' })), JSON.stringify(ev({ aspect_type: 'purge' })),
    JSON.stringify(ev({ object_id: '111' })), JSON.stringify(ev({ object_id: 0 })), JSON.stringify(ev({ object_id: -5 })), JSON.stringify(ev({ object_id: 1.5 })),
    JSON.stringify(ev({ object_id: 2 ** 60 })), JSON.stringify(ev({ owner_id: null })), JSON.stringify(ev({ owner_id: 'me' })),
    JSON.stringify(ev({ subscription_id: undefined })), JSON.stringify(ev({ event_time: 'now' })), JSON.stringify(ev({ event_time: -1 })),
    JSON.stringify(ev({ updates: [1] })), JSON.stringify(ev({ updates: 'x' })), JSON.stringify(ev({ updates: { a: { b: 1 } } })),
    JSON.stringify(ev({ updates: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i])) })),
    '{"object_type":"activity","aspect_type":"create","object_id":1,"owner_id":2,"subscription_id":3,'];
  for (const b of bad) assert.equal((await post(b, e)).status, 400, b.slice(0, 60));
  assert.equal((await post(JSON.stringify(ev({ updates: { title: 'x'.repeat(5000) } })), e)).status, 413);          // Content-Length known
  const big = new Request(URL_WH, { method: 'POST', body: new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1000))); c.close(); } }), duplex: 'half' });
  assert.equal((await worker.fetch(big, e, { waitUntil() {} })).status, 413);                                      // chunked, no Content-Length
  await Promise.all(waits); assert.equal(called, 0);
});

test('POST: a valid athlete-type and every aspect shape passes validation', async () => {
  let called = 0;
  const e = env({}, { fetch: async () => { called++; return new Response('{}'); } });
  for (const b of [ev({ aspect_type: 'update' }), ev({ aspect_type: 'delete' }), ev({ object_type: 'athlete', aspect_type: 'update', updates: { authorized: 'false' } }),
    { ...ev(), updates: undefined, event_time: undefined }, ev({ updates: { title: 'New', private: 'true', n: 3, z: null } })]) {
    assert.equal((await post(b, e)).status, 200);
  }
  await Promise.all(waits); assert.equal(called, 5);
});

test('parseEvent keeps only the known fields and reads authorized=false', () => {
  const p = W.parseEvent(JSON.stringify({ ...ev({ object_type: 'athlete', aspect_type: 'update', updates: { authorized: 'false' } }), evil: '<script>', extra: { a: 1 } }));
  assert.deepEqual(p, { object_type: 'athlete', aspect_type: 'update', object_id: 111, owner_id: OWNER, subscription_id: SUB, event_time: 1_800_000_000, authorized_false: true });
  assert.equal(W.parseEvent(JSON.stringify(ev({ updates: { authorized: 'true' } }))).authorized_false, false);
});

test('full path: Worker -> real athlete DO, event logged, 200 first', async () => {
  const stub = { fetch: (req) => d.fetch(req) };
  const r = await post(ev(), env({}, stub));
  assert.equal(r.status, 200);
  await Promise.all(waits);
  assert.equal((await status()).webhook.events[0].result, 'queued');
});

// ── Durable Object side ──
test('unknown owner: ignored, nothing queued, no Strava call, no log line (only a counter)', async () => {
  const r = await receive(d, ev({ owner_id: 1 }), nowMs);
  assert.equal(r.ignored, 'other owner');
  assert.deepEqual(d.kvGet('webhook_pending'), null);
  assert.equal(d.alarmAt(), null);
  assert.equal((await status()).webhook.events.length, 0);
  assert.equal((await status()).webhook.ignored.count, 1);
  await W.webhookStep(d, nowMs + 10_000);
  assert.deepEqual(strava.calls, []);
});

test('athlete id not known yet (profile never synced): ignored, nothing queued', async () => {
  d.db.run("DELETE FROM config WHERE key='athlete'");
  assert.equal((await receive(d, ev(), nowMs)).ignored, 'athlete id unknown');
  assert.equal(d.kvGet('webhook_pending'), null);
});

test('create: fetches the activity + watts stream, stores it like the sync, trims DetailedActivity bloat', async () => {
  strava.activities[111] = activity(111); strava.streams[111] = WATTS;
  await receive(d, ev(), nowMs);
  assert.equal(d.alarmAt(), nowMs + W.FETCH_DELAY_MS, 'DO alarm armed, nothing fetched yet');
  assert.deepEqual(strava.calls, []);
  const out = await W.webhookStep(d, nowMs + 2500);
  assert.equal(out.changed, 1);
  assert.deepEqual(strava.calls, ['/activities/111', '/activities/111/streams?keys=watts&key_by_type=true']);
  const a = rows('SELECT * FROM activities WHERE id=111')[0];
  assert.equal(a.name, 'Synthetic ride 111'); assert.equal(a.calories, 720, 'kilojoules like the sync, not the DetailedActivity kcal'); assert.equal(a.trainer, 0);
  const raw = JSON.parse(a.raw_json);
  for (const k of ['segment_efforts', 'splits_metric', 'embed_token']) assert.ok(!(k in raw), k);
  assert.equal(raw.map.summary_polyline, 'abcdefgh'); assert.ok(!('polyline' in raw.map));
  assert.equal(rows('SELECT COUNT(*) AS n FROM activity_streams WHERE activity_id=111')[0].n, 1);
  assert.ok(rows('SELECT * FROM power_efforts WHERE activity_id=111 AND duration=60').length === 1);
  assert.ok(rows('SELECT np_watts FROM activity_metrics WHERE activity_id=111')[0].np_watts > 100);
  assert.equal((await status()).webhook.events[0].result, 'stored + stream');
  assert.deepEqual(d.kvGet('webhook_pending'), {});
});

test('create: a ride without power gets no stream call; an existing stream is not fetched again on update', async () => {
  strava.activities[112] = activity(112, { average_watts: undefined, device_watts: undefined });
  await receive(d, ev({ object_id: 112 }), nowMs); await W.webhookStep(d, nowMs + 3000);
  assert.deepEqual(strava.calls, ['/activities/112']);
  strava.calls = []; strava.activities[111] = activity(111); strava.streams[111] = WATTS;
  await receive(d, ev({ object_id: 111 }), nowMs); await W.webhookStep(d, nowMs + 3000);
  strava.calls = [];
  await receive(d, ev({ object_id: 111, aspect_type: 'update', event_time: 1_800_000_050 }), nowMs + 4000); await W.webhookStep(d, nowMs + 7000);
  assert.deepEqual(strava.calls, ['/activities/111']);
});

test('update: refreshes the row in place (idempotent, one row), result "updated"', async () => {
  strava.activities[111] = activity(111); strava.streams[111] = WATTS;
  await receive(d, ev(), nowMs); await W.webhookStep(d, nowMs + 3000);
  strava.activities[111] = activity(111, { name: 'Renamed' });
  await receive(d, ev({ aspect_type: 'update', event_time: 1_800_000_100, updates: { title: 'Renamed' } }), nowMs + 5000);
  await W.webhookStep(d, nowMs + 8000);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 1);
  assert.equal(rows('SELECT name FROM activities WHERE id=111')[0].name, 'Renamed');
  assert.deepEqual((await status()).webhook.events.map((e) => e.result), ['updated', 'stored + stream']);
});

test('repeated identical event (Strava retry) is one log line and one fetch', async () => {
  strava.activities[111] = activity(111, { average_watts: undefined });
  await receive(d, ev(), nowMs);
  assert.equal((await receive(d, ev(), nowMs + 300)).duplicate, true);
  await receive(d, ev({ aspect_type: 'update', event_time: 1_800_000_001 }), nowMs + 400);   // different event, same activity: one fetch
  await W.webhookStep(d, nowMs + 3000);
  assert.equal(strava.calls.filter((c) => c === '/activities/111').length, 1);
  assert.equal((await status()).webhook.events.length, 2);
});

test('exclusion rules and dedupe run like in the sync (virtual ride below 160 W hidden; same session from two devices paired)', async () => {
  d.db.run("INSERT OR REPLACE INTO config(key,value) VALUES('exclude_rules', ?)", JSON.stringify([{ sport: 'VirtualRide', max_avg_watts: 160 }]));
  strava.activities[201] = activity(201, { sport_type: 'VirtualRide', type: 'VirtualRide', average_watts: 120, trainer: true });
  strava.streams[201] = WATTS;
  strava.activities[202] = activity(202, { average_watts: 210, name: 'Same session, device A', start_date: '2026-11-27T08:00:00Z', start_date_local: '2026-11-27T09:00:00Z' });
  strava.activities[203] = activity(203, { average_watts: 210, name: 'Same session, device B', start_date: '2026-11-27T08:00:30Z', start_date_local: '2026-11-27T09:00:30Z' });
  strava.streams[202] = WATTS; strava.streams[203] = WATTS;
  for (const id of [201, 202, 203]) await receive(d, ev({ object_id: id, event_time: 1_800_000_000 + id }), nowMs);
  await W.webhookStep(d, nowMs + 3000);
  assert.deepEqual(rows('SELECT activity_id FROM activity_excluded').map((r) => r.activity_id), [201]);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activity_duplicates')[0].n, 1, 'one of 202 / 203 is the duplicate');
  assert.equal(rows('SELECT COUNT(*) AS n FROM hidden_activities')[0].n, 2);
});

test('delete: Strava says 404 -> activity and its derived rows are removed', async () => {
  strava.activities[111] = activity(111); strava.streams[111] = WATTS;
  await receive(d, ev(), nowMs); await W.webhookStep(d, nowMs + 3000);
  d.db.run("INSERT INTO activity_exclusion_overrides VALUES (111,'exclude','x','2026-01-01')");
  d.db.run("INSERT INTO activity_merges VALUES (111,999,0,NULL,'2026-01-01')");
  delete strava.activities[111];
  await receive(d, ev({ aspect_type: 'delete', event_time: 1_800_000_200, updates: {} }), nowMs + 5000);
  const out = await W.webhookStep(d, nowMs + 8000);
  assert.equal(out.changed, 1);
  for (const t of ['activities', 'power_efforts', 'activity_streams', 'activity_metrics', 'activity_exclusion_overrides']) {
    assert.equal(rows(`SELECT COUNT(*) AS n FROM ${t} WHERE ${t === 'activities' ? 'id' : 'activity_id'}=111`)[0].n, 0, t);
  }
  assert.equal(rows('SELECT COUNT(*) AS n FROM activity_merges')[0].n, 0);
  assert.equal((await status()).webhook.events[0].result, 'deleted');
  // idempotent: the same delete again changes nothing and does not throw
  await receive(d, ev({ aspect_type: 'delete', event_time: 1_800_000_201 }), nowMs + 9000);
  await W.webhookStep(d, nowMs + 12_000);
  assert.equal((await status()).webhook.events[0].result, 'deleted (was not stored)');
});

test('delete event for an activity Strava still has (forged / stale): nothing is deleted, the row is refreshed instead', async () => {
  strava.activities[111] = activity(111, { average_watts: undefined });
  await receive(d, ev(), nowMs); await W.webhookStep(d, nowMs + 3000);
  await receive(d, ev({ aspect_type: 'delete', event_time: 1_800_000_300 }), nowMs + 5000);
  await W.webhookStep(d, nowMs + 8000);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id=111')[0].n, 1);
});

test('delete never touches non-Strava (negative id) rows; update/create of an unknown id keeps local data after 3 tries', async () => {
  d.db.run("INSERT INTO activities (id, name, start_date, raw_json) VALUES (-5, 'fit file', '2026-11-01T08:00:00Z', '{}')");
  assert.equal(W.removeActivity(d, -5), null);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id=-5')[0].n, 1);
  d.db.run("INSERT INTO activities (id, name, start_date, raw_json) VALUES (300, 'kept', '2026-11-01T08:00:00Z', '{}')");
  await receive(d, ev({ object_id: 300, aspect_type: 'update' }), nowMs);
  for (let i = 1; i <= 3; i++) await W.webhookStep(d, nowMs + i * 5000);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id=300')[0].n, 1);
  assert.equal((await status()).webhook.events[0].result, 'not found at Strava (kept as is)');
  assert.deepEqual(d.kvGet('webhook_pending'), {});
});

test('rate limit (429): activity stays pending, nothing stored, nothing lost; the next run picks it up', async () => {
  strava.activities[111] = activity(111, { average_watts: undefined });
  strava.limit429 = true;
  await receive(d, ev(), nowMs);
  const out = await W.webhookStep(d, nowMs + 3000);
  assert.equal(out.pending, 1);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 0);
  assert.equal((await status()).webhook.events[0].result, 'pending: rate limited');
  assert.equal(d.alarmAt(), nowMs + W.FETCH_DELAY_MS, 'no retry storm: no new alarm for the retry (cron picks it up)');
  strava.limit429 = false;
  await d.tick('cron');                                   // next cron run (real clock): retries
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id=111')[0].n, 1);
  assert.equal((await status()).webhook.events[0].result, 'stored');
  assert.deepEqual(d.kvGet('webhook_pending'), {});
});

test('rate budget used up (recorded usage near the 15-min limit): no Strava call at all, activity pending', async () => {
  d.kvPut('strava_rate', { usage: [95, 500], limit: [100, 1000], at: Date.now() });
  strava.activities[111] = activity(111);
  await receive(d, ev(), Date.now());
  await W.webhookStep(d, Date.now() + 3000);
  assert.deepEqual(strava.calls, []);
  assert.equal(Object.keys(d.kvGet('webhook_pending')).length, 1);
  assert.equal((await status()).webhook.events[0].result, 'pending: rate limited');
});

test('server error: pending with the message, dropped as failed after 5 attempts (hourly sync still covers it)', async () => {
  const f = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith('/activities/111') ? reply(500, { message: 'oops' }) : f(url));
  await receive(d, ev(), nowMs);
  for (let i = 1; i <= 4; i++) { await W.webhookStep(d, nowMs + i * 5000); assert.match((await status()).webhook.events[0].result, /^pending: GET \/activities\/111: HTTP 500/); }
  await W.webhookStep(d, nowMs + 30_000);
  assert.match((await status()).webhook.events[0].result, /^failed: /);
  assert.deepEqual(d.kvGet('webhook_pending'), {});
});

test('stream failure does not lose the activity (the sync fills streams in later)', async () => {
  strava.activities[111] = activity(111);                 // powered, but the stream endpoint answers 404 -> empty stream like the sync does
  await receive(d, ev(), nowMs); await W.webhookStep(d, nowMs + 3000);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id=111')[0].n, 1);
});

test('SYNC_ENABLED=off: events are logged as skipped, Strava is never called', async () => {
  d = makeDO({ SYNC_ENABLED: 'off' });
  strava.activities[111] = activity(111);
  await receive(d, ev(), nowMs); await W.webhookStep(d, nowMs + 3000);
  assert.deepEqual(strava.calls, []);
  assert.equal(d.alarmAt(), null);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 0);
  assert.equal((await status()).webhook.events[0].result, 'skipped: sync off');
});

test('debounce: several events in one window -> one fetch batch, one rebuild; nothing before the window ends', async () => {
  const t0 = Date.now() - 600_000;                       // events in the past so the real-clock tick below sees the window as over
  for (const id of [1, 2, 3]) { strava.activities[id] = activity(id, { average_watts: undefined, start_date: `2026-11-2${id}T08:00:00Z`, start_date_local: `2026-11-2${id}T09:00:00Z` }); await receive(d, ev({ object_id: id, event_time: 1_800_000_000 + id }), t0 + id * 500); }
  assert.equal(d.alarmAt(), t0 + 500 + W.FETCH_DELAY_MS);
  await d.ctx.storage.deleteAlarm();                     // the alarm fires (a running alarm has no pending alarm)
  const a = await W.webhookStep(d, t0 + 4000);
  assert.equal(a.changed, 3);
  assert.equal(a.rebuild, 'waiting');
  assert.equal(d.kvGet('webhook_rebuild_at'), t0 + 4000 + W.REBUILD_DEBOUNCE_MS);
  assert.equal(d.alarmAt(), t0 + 4000 + W.REBUILD_DEBOUNCE_MS, 'alarm re-armed for the end of the window');
  // another event inside the window does not move the window
  strava.activities[4] = activity(4, { average_watts: undefined });
  await receive(d, ev({ object_id: 4 }), t0 + 20_000); await W.webhookStep(d, t0 + 23_000);
  assert.equal(d.kvGet('webhook_rebuild_at'), t0 + 4000 + W.REBUILD_DEBOUNCE_MS);
  assert.equal(d.kvGet('dirty'), null); assert.equal(d.rebuilds, 0);
  assert.equal((await W.webhookStep(d, t0 + 50_000)).rebuild, 'waiting');
  assert.equal(d.rebuilds, 0);
  // window over (real clock is past it): one rebuild for all four
  const tick = await d.tick('alarm');
  assert.equal(tick.webhook.rebuild, 'due');
  assert.equal(d.rebuilds, 1);
  assert.equal(d.kvGet('webhook_rebuild_at'), null);
  await d.tick('alarm'); assert.equal(d.rebuilds, 1, 'no second rebuild');
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 4);
});

test('no event, no change: tick does nothing webhook-related and arms no alarm', async () => {
  const r = await d.tick('cron');
  assert.equal(r.webhook, undefined); assert.equal(d.alarmAt(), null); assert.deepEqual(strava.calls, []);
});

test('deauthorization: confirmed by Strava (401) -> syncing stops, recorded in status, later events skipped; new tokens clear it', async () => {
  strava.athlete = { status: 401, body: { message: 'Authorization Error' } };
  strava.activities[111] = activity(111);
  await receive(d, ev({ object_type: 'athlete', aspect_type: 'update', object_id: OWNER, updates: { authorized: 'false' } }), nowMs);
  await receive(d, ev({ object_id: 111, event_time: 1_800_000_999 }), nowMs + 100);        // queued behind it
  const out = await W.webhookStep(d, nowMs + 3000);
  assert.equal(out.deauth, 'confirmed');
  const st = (await status()).webhook;
  assert.ok(st.deauthorized.at);
  assert.deepEqual(st.events.map((e) => e.result).sort(), ['deauthorized: syncing stopped', 'skipped: deauthorized']);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 0);
  // sync is off from now on: an overdue cron does not call Strava
  d.db.run("UPDATE config SET value=? WHERE key='last_sync'", JSON.stringify('2020-01-01T00:00:00+00:00'));
  strava.calls = [];
  const t = await d.tick('cron');
  assert.equal(t.synced, false); assert.deepEqual(strava.calls, []);
  assert.equal((await receive(d, ev({ object_id: 5, event_time: 5 }), nowMs + 9000)).result, 'skipped: deauthorized');
  assert.ok(d.health().problems.some((p) => /deauthorized/.test(p)));
  // re-authorizing (new tokens via the admin endpoint) lifts it
  const r = await d.fetch(new Request('https://athlete/admin/strava_tokens', { method: 'POST', body: JSON.stringify({ access_token: 'a', refresh_token: 'b', expires_at: 1 }) }));
  assert.equal(r.status, 200);
  assert.equal(d.kvGet('strava_deauth'), null);
});

test('deauthorization event that Strava does not confirm (token still valid) is ignored: syncing continues', async () => {
  await receive(d, ev({ object_type: 'athlete', aspect_type: 'update', object_id: OWNER, updates: { authorized: 'false' } }), nowMs);
  const out = await W.webhookStep(d, nowMs + 3000);
  assert.equal(out.deauth, 'not confirmed');
  assert.equal(d.kvGet('strava_deauth'), null);
  assert.match((await status()).webhook.events[0].result, /^ignored: token still valid/);
});

test('deauthorization check under rate limit stays pending; other athlete updates and non-owner deauth are ignored', async () => {
  strava.limit429 = true;
  await receive(d, ev({ object_type: 'athlete', aspect_type: 'update', object_id: OWNER, updates: { authorized: 'false' } }), nowMs);
  await W.webhookStep(d, nowMs + 3000);
  assert.ok(d.kvGet('webhook_deauth_check')); assert.equal(d.kvGet('strava_deauth'), null);
  assert.equal((await receive(d, ev({ object_type: 'athlete', aspect_type: 'update', object_id: OWNER, owner_id: 1, updates: { authorized: 'false' }, event_time: 9 }), nowMs)).ignored, 'other owner');
  const r = await receive(d, ev({ object_type: 'athlete', aspect_type: 'update', object_id: OWNER, updates: { title: 'x' }, event_time: 10 }), nowMs);
  assert.equal(r.result, 'ignored: athlete update');
});

test('/admin/status: webhook block with the last 20 events, newest first, no secrets', async () => {
  strava.activities = {}; d.kvPut('webhook_log', []);
  for (let i = 1; i <= 25; i++) await receive(d, ev({ object_id: 1000 + i, aspect_type: i % 2 ? 'update' : 'create', event_time: i }), nowMs + i);
  const s = await status();
  assert.equal(s.webhook.events.length, 20);
  assert.equal(s.webhook.events[0].id, 1025); assert.equal(s.webhook.events[19].id, 1006);
  assert.deepEqual(Object.keys(s.webhook.events[0]).sort(), ['at', 'id', 'result', 'type']);
  assert.equal(s.webhook.events[0].type, 'activity.update');
  assert.equal(s.webhook.verify_token_configured, true); assert.equal(s.webhook.athlete_id_known, true);
  assert.ok(!JSON.stringify(s).includes(VERIFY));
});

test('pending queue is capped (the hourly sync catches up on the rest)', async () => {
  for (let i = 1; i <= W.PENDING_MAX + 5; i++) await receive(d, ev({ object_id: 5000 + i, event_time: i }), nowMs);
  assert.equal(Object.keys(d.kvGet('webhook_pending')).length, W.PENDING_MAX);
  assert.match((await status()).webhook.events[0].result, /^dropped: too many pending/);
});

test('the internal /ingest/strava_event route is not reachable through the public Worker', async () => {
  let called = 0;
  const e = env({ ADMIN_TOKEN: 'synthetic-admin' }, { fetch: async () => { called++; return new Response('{}'); } });
  for (const p of ['/ingest/strava_event', '/k/synthetic-read-key/ingest/strava_event', '/app/strava_event.php']) {
    const r = await go(HOST + p, { method: 'POST', body: JSON.stringify(ev()) }, e);
    assert.ok([403, 404, 405].includes(r.status), `${p} -> ${r.status}`);
  }
  assert.equal(called, 0);
});

test('sync safety net: a stored activity Strava no longer lists is removed after a 404; one still reachable stays; once per 20 h', async () => {
  const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 19) + 'Z';
  const now = new Date();
  for (const [id, n] of [[501, 2], [502, 3], [503, 4], [504, 90]]) {
    const a = activity(id, { start_date: day(n), start_date_local: day(n) });
    d.db.run(UPSERT_ACTIVITY, ...activityRow(a, now));
  }
  strava.list = [activity(501, { start_date: day(2) })];        // 502 deleted on Strava, 503 hidden from the list but still there, 504 outside the window
  strava.activities = { 503: activity(503) };
  d.kvPut('athlete_checked', Date.now());                        // keep the test to the activity calls
  const out = await d.sync('cron');
  assert.equal(out.error, null);
  assert.equal(out.deleted, 1);
  assert.deepEqual(rows('SELECT id FROM activities WHERE id > 0 ORDER BY id').map(r => r.id), [501, 503, 504]);
  assert.ok(strava.calls.includes('/activities/502') && !strava.calls.includes('/activities/504'));   // only the missing one is checked
  strava.calls = [];
  await d.sync('cron');                                          // within 20 h: no second listing of the window
  assert.ok(!strava.calls.some(c => /^\/activities\/\d+$/.test(c)));          // no 404 checks again
});
