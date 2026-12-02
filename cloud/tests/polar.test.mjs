// Polar AccessLink (B40): OAuth flow, transaction pull (2 exercises, one duplicate of a Strava ride), sleep / recharge mapping with
// Apple Health precedence, webhook signature, disconnect, off without secrets.  node --test cloud/tests/
// Synthetic data only; Polar is a mocked global fetch (an unmocked URL fails the test); real AthleteDO on node:sqlite with a fake ctx.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const { AthleteDO } = await import('../src/athlete_do.js');
const P = await import('../src/polar.js');
const { fitCrc } = await import('../src/fit/decode.js');
const { sha256hex } = await import('../src/crypto.js');

const HOST = 'https://health-coach-api.post-071.workers.dev';
const ENC_KEY = Buffer.alloc(32, 9).toString('base64');
const SECRETS = { POLAR_CLIENT_ID: 'syn-client', POLAR_CLIENT_SECRET: 'syn-secret', POLAR_WEBHOOK_SECRET: 'syn-hook-secret' };
const API = 'https://www.polaraccesslink.com/v3';
const UID = 1234567;
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

// ── synthetic FIT file: file_id + records + session (little endian, no developer fields) ──
function fit(startUnix, secs, hr, distM) {
  const FE = 631065600, t0 = startUnix - FE;
  const buf = [];
  const def = (local, global, fields) => buf.push(0x40 | local, 0, 0, global & 255, global >> 8, fields.length, ...fields.flatMap(([n, sz, bt]) => [n, sz, bt]));
  const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  def(0, 0, [[0, 1, 0], [1, 2, 0x84], [4, 4, 0x86]]);
  buf.push(0, 4, ...u16(123), ...u32(t0));
  def(1, 20, [[253, 4, 0x86], [3, 1, 2], [5, 4, 0x86]]);
  for (let s = 0; s <= secs; s += 5) buf.push(1, ...u32(t0 + s), hr, ...u32(Math.round(distM * 100 * s / secs)));
  def(2, 18, [[253, 4, 0x86], [2, 4, 0x86], [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86], [5, 1, 0], [16, 1, 2], [17, 1, 2]]);
  buf.push(2, ...u32(t0 + secs), ...u32(t0), ...u32(secs * 1000), ...u32(secs * 1000), ...u32(distM * 100), 2, hr, hr + 20);
  const data = Uint8Array.from(buf);
  const head = new Uint8Array(14);
  head[0] = 14; head[1] = 0x10; head[2] = 0x6c; head[3] = 0x08;
  new DataView(head.buffer).setUint32(4, data.length, true);
  head.set([0x2e, 0x46, 0x49, 0x54], 8);
  new DataView(head.buffer).setUint16(12, fitCrc(head, 0, 12), true);
  const all = new Uint8Array(14 + data.length + 2);
  all.set(head); all.set(data, 14);
  new DataView(all.buffer).setUint16(14 + data.length, fitCrc(all, 0, 14 + data.length), true);
  return all;
}
const T_A = Math.floor(Date.parse('2026-11-30T07:00:00Z') / 1000), T_B = Math.floor(Date.parse('2026-12-01T16:00:00Z') / 1000);

function makeDO(envExtra = {}) {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { databaseSize: 0, exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  const env = { ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', SYNC_ENABLED: 'off', TIMEZONE: 'Europe/Berlin', TOKEN_ENC_KEY: ENC_KEY, ...SECRETS, ...envExtra };
  const d = new AthleteDO(ctx, env);
  d.rebuild = async () => { d.kvPut('dirty', false); d.kvPut('last_build', { at: new Date().toISOString(), local_date: TODAY }); return { ok: true }; };
  d.alarmAt = () => alarm;
  d.kvPut('last_build', { at: new Date().toISOString(), local_date: TODAY });
  return d;
}

// ── mocked Polar ──
const reply = (status, body, headers = {}) => new Response(body === undefined ? null : (body instanceof Uint8Array ? body : JSON.stringify(body)), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const pol = { calls: [], register: 200, limit429: false, token: { access_token: 'syn-access', token_type: 'bearer', expires_in: 315359999, x_user_id: UID },
  exercises: [], activities: [], sleep: [], recharge: [], commits: [], txEmpty: false, headers: {} };
const realFetch = globalThis.fetch;
function installFetch() {
  Object.assign(pol, { calls: [], register: 200, limit429: false, exercises: [], activities: [], sleep: [], recharge: [], commits: [], txEmpty: false, headers: {} });
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), m = init.method || 'GET';
    pol.calls.push(`${m} ${u.replace(API, '')}`);
    if (u === 'https://polarremote.com/v2/oauth2/token') {
      assert.equal(init.headers.Authorization, `Basic ${Buffer.from('syn-client:syn-secret').toString('base64')}`);
      const b = new URLSearchParams(init.body);
      assert.equal(b.get('grant_type'), 'authorization_code');
      return b.get('code') === 'good-code' ? reply(200, pol.token) : reply(400, { error: 'invalid_grant' });
    }
    assert.ok(u.startsWith(API), `unexpected network call ${u}`);
    if (pol.limit429) return reply(429, { message: 'rate' });
    assert.equal(init.headers.Authorization, 'Bearer syn-access');
    const h = pol.headers;
    if (m === 'POST' && u === `${API}/users`) { assert.deepEqual(Object.keys(JSON.parse(init.body)), ['member-id']); return reply(pol.register, {}); }
    if (m === 'DELETE' && u === `${API}/users/${UID}`) return reply(204);
    if (m === 'POST' && u.endsWith('/exercise-transactions')) return pol.txEmpty || !pol.exercises.length ? reply(204) : reply(201, { 'transaction-id': 7, 'resource-uri': `${API}/users/${UID}/exercise-transactions/7` }, h);
    if (m === 'GET' && u.endsWith('/exercise-transactions/7')) return reply(200, { exercises: pol.exercises.map((e) => `${API}/users/${UID}/exercise-transactions/7/exercises/${e.id}`) }, h);
    let x;
    if ((x = u.match(/exercises\/(\w+)\/fit$/))) { const e = pol.exercises.find((e) => e.id === x[1]); return e.fit ? new Response(e.fit, { status: 200 }) : reply(404, {}); }
    if ((x = u.match(/exercises\/(\w+)$/))) return reply(200, pol.exercises.find((e) => e.id === x[1]).summary, h);
    if (m === 'PUT') { pol.commits.push(u.replace(API, '')); return reply(204); }
    if (m === 'POST' && u.endsWith('/activity-transactions')) return pol.activities.length ? reply(201, { 'transaction-id': 9, 'resource-uri': `${API}/users/${UID}/activity-transactions/9` }, h) : reply(204);
    if (u.endsWith('/activity-transactions/9')) return reply(200, { 'activity-log': pol.activities.map((_, i) => `${API}/users/${UID}/activity-transactions/9/activities/${i}`) }, h);
    if ((x = u.match(/activities\/(\d+)$/))) return reply(200, pol.activities[Number(x[1])], h);
    if (u === `${API}/users/sleep`) return reply(200, { nights: pol.sleep }, h);
    if (u === `${API}/users/nightly-recharge`) return reply(200, { recharges: pol.recharge }, h);
    throw new Error(`unmocked Polar call ${m} ${u}`);
  };
}

let d;
beforeEach(async () => { installFetch(); d = makeDO(); });
afterEach(() => { globalThis.fetch = realFetch; });
const rows = (q, ...p) => d.db.all(q, ...p);
const connect = async () => (await d.fetch(new Request('https://athlete/ingest/polar_connect', { method: 'POST', body: JSON.stringify({ code: 'good-code', redirect_uri: `${HOST}/polar/callback` }) }))).json();
const status = async () => (await (await d.fetch(new Request('https://athlete/admin/status', { method: 'POST' }))).json());
const tokenSecret = () => d.kvGet('polar_oauth');

// ── Worker side ──
const waits = [];
const stubOf = (dd) => ({ fetch: (req) => dd.fetch(req) });
const env = (dd, extra = {}) => ({ ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', UPLOAD_TOKEN_SHA256: '', TOKEN_ENC_KEY: ENC_KEY, ...SECRETS,
  ATHLETE: { idFromName: (n) => n, get: () => stubOf(dd) }, ...extra });
const go = (url, init = {}, e) => worker.fetch(new Request(url, init), e, { waitUntil: (p) => waits.push(p) });
const sign = (body, secret = SECRETS.POLAR_WEBHOOK_SECRET) => createHmac('sha256', secret).update(body).digest('hex');

test('OAuth: owner connect gives a signed Polar URL, callback exchanges the code, registers the user, stores the token encrypted', async () => {
  const e = env(d, { UPLOAD_TOKEN_SHA256: await sha256hex('syn-upload') });
  const r = await go(`${HOST}/app/polar/connect`, { method: 'POST', headers: { 'X-Upload-Token': 'syn-upload' } }, e);
  assert.equal(r.status, 200);
  const { url } = await r.json();
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://flow.polar.com/oauth2/authorization');
  assert.equal(u.searchParams.get('client_id'), 'syn-client');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('redirect_uri'), `${HOST}/polar/callback`);
  const state = u.searchParams.get('state');
  // no token -> 403; the GET spelling redirects
  assert.equal((await go(`${HOST}/app/polar/connect`, { method: 'POST' }, e)).status, 403);
  const red = await go(`${HOST}/app/polar/connect`, { headers: { 'X-Upload-Token': 'syn-upload' } }, e);
  assert.equal(red.status, 302); assert.match(red.headers.get('Location'), /^https:\/\/flow\.polar\.com\//);
  // forged / expired state
  assert.equal((await go(`${HOST}/polar/callback?code=good-code&state=${state}x`, {}, e)).status, 400);
  assert.equal((await go(`${HOST}/polar/callback?code=good-code&state=garbage`, {}, e)).status, 400);
  assert.equal(await P.verifyState(e, state, Date.now() + 11 * 60e3), null);
  assert.equal(pol.calls.length, 0);
  // wrong host is not served
  assert.equal((await go(`https://example.com/polar/callback?code=c&state=${state}`, {}, e)).status, 404);
  // the real callback
  const cb = await go(`${HOST}/polar/callback?code=good-code&state=${state}`, {}, e);
  assert.equal(cb.status, 200);
  assert.deepEqual(pol.calls, ['POST https://polarremote.com/v2/oauth2/token', 'POST /users']);
  const stored = tokenSecret();
  assert.equal(stored.v, 1, 'sealed');
  assert.ok(!JSON.stringify(stored).includes('syn-access'));
  assert.equal((await d.store.get('polar_oauth')).user_id, UID);
  assert.equal((await status()).polar.connected, true);
  assert.ok(d.alarmAt(), 'first pull is queued');
  // denied by the user
  const e2 = await go(`${HOST}/polar/callback?error=access_denied&state=${state}`, {}, e);
  assert.equal(e2.status, 400);
});

test('OAuth: an already registered user (409) still connects; a bad code or failed registration does not', async () => {
  pol.register = 409;
  assert.equal((await connect()).ok, true);
  await d.fetch(new Request('https://athlete/ingest/polar_disconnect', { method: 'POST' }));
  pol.register = 500;
  assert.equal((await connect()).ok, false);
  assert.equal(await d.store.get('polar_oauth'), null);
  const r = await d.fetch(new Request('https://athlete/ingest/polar_connect', { method: 'POST', body: JSON.stringify({ code: 'bad' }) }));
  assert.equal(r.status, 502);
});

test('transaction pull: 2 exercises (one duplicates a Strava ride), activity, sleep, recharge', async () => {
  await connect();
  // a Strava copy of exercise A (same session)
  d.db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, distance, moving_time, elapsed_time, average_heartrate, raw_json)
    VALUES (555, 'Strava ride', 'Ride', ?, ?, 20000, 1800, 1800, 140, '{}')`, new Date(T_A * 1000).toISOString(), new Date(T_A * 1000).toISOString());
  pol.exercises = [
    { id: 'aaa111', fit: fit(T_A, 1800, 140, 20000), summary: { id: 'aaa111', device: 'Polar Vantage V3', sport: 'CYCLING' } },
    { id: 'bbb222', fit: fit(T_B, 1200, 120, 9000), summary: { id: 'bbb222', device: 'Polar Vantage V3', sport: 'CYCLING' } },
  ];
  pol.activities = [{ date: '2026-12-01', 'active-steps': 7421, 'active-calories': 512, calories: 2400 }];
  pol.sleep = [{ date: '2026-12-01', sleep_start_time: '2026-11-30T23:12:00+01:00', sleep_end_time: '2026-12-01T06:50:00+01:00',
    light_sleep: 14400, deep_sleep: 5400, rem_sleep: 6000, total_interruption_duration: 1200 }];
  pol.recharge = [{ date: '2026-12-01', heart_rate_avg: 49, heart_rate_variability_avg: 61.5, breathing_rate_avg: 14.2, beat_to_beat_avg: 1200 }];
  const out = await P.polarPull(d, 'admin');
  assert.equal(out.error, null);
  assert.equal(out.exercises, 2); assert.equal(out.imported, 2);
  const acts = rows("SELECT id, json_extract(raw_json,'$.polar.exercise_id') AS pid FROM activities WHERE id < 0 ORDER BY start_date");
  assert.deepEqual(acts.map((a) => a.pid), ['aaa111', 'bbb222']);
  const dups = rows('SELECT activity_id, duplicate_of FROM activity_duplicates');
  assert.equal(dups.length, 1, 'exactly one hidden copy');
  assert.deepEqual([dups[0].activity_id, dups[0].duplicate_of].sort(), [acts[0].id, 555].sort());
  assert.equal(rows('SELECT * FROM hidden_activities WHERE activity_id = ?', acts[1].id).length, 0, 'the new ride stays visible');
  // each transaction committed once; calls used the right order
  assert.deepEqual(pol.commits, [`/users/${UID}/exercise-transactions/7`, `/users/${UID}/activity-transactions/9`]);
  const h = rows("SELECT * FROM health_metrics WHERE date='2026-12-01'")[0];
  assert.equal(h.source, 'polar');
  assert.equal(h.steps, 7421); assert.equal(h.active_kcal, 512);
  assert.equal(h.hrv_rmssd_ms, 61.5); assert.equal(h.hrv_ms, null); assert.equal(h.hrv_night_ms, null); assert.equal(h.resting_hr, null); assert.equal(h.hr_night_min, 49); assert.equal(h.resp_rate, 14.2);
  assert.equal(h.sleep_hours, (14400 + 5400 + 6000) / 3600);
  assert.equal(h.sleep_deep_min, 90); assert.equal(h.sleep_rem_min, 100); assert.equal(h.sleep_core_min, 240); assert.equal(h.sleep_awake_min, 20);
  assert.equal(h.sleep_inbed_min, 458); assert.equal(h.sleep_onset_min, -48); assert.equal(h.sleep_wake_min, 410);
  assert.equal(d.kvGet('dirty'), true);
  const st = (await status()).polar;
  assert.equal(st.connected, true); assert.equal(st.error, null); assert.ok(st.last_pull); assert.equal(st.counts.imported, 2);
  // a second pull: nothing new (204), still fine and idempotent
  pol.exercises = []; pol.activities = [];
  const again = await P.polarPull(d, 'cron');
  assert.equal(again.error, null); assert.equal(again.exercises, 0);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities WHERE id < 0')[0].n, 2);
  assert.equal(rows('SELECT COUNT(*) AS n FROM health_metrics')[0].n, 1);
});

test('health precedence: Apple Health values are never overwritten by Polar; Polar fills gaps; Apple overwrites Polar later', async () => {
  await connect();
  d.db.run("INSERT INTO health_metrics (date, hrv_ms, resting_hr, sleep_hours, source, imported_at) VALUES ('2026-12-01', 80, 44, 7.9, 'ios_healthkit', 'x')");
  pol.sleep = [{ date: '2026-12-01', light_sleep: 10000, deep_sleep: 5000, rem_sleep: 5000, total_interruption_duration: 600 }];
  pol.recharge = [{ date: '2026-12-01', heart_rate_avg: 55, heart_rate_variability_avg: 40 },
    { date: '2026-11-29', heart_rate_avg: 52, heart_rate_variability_avg: 50 }];
  await P.polarPull(d, 'admin');
  let h = rows("SELECT * FROM health_metrics WHERE date='2026-12-01'")[0];
  assert.equal(h.hrv_ms, 80); assert.equal(h.resting_hr, 44); assert.equal(h.sleep_hours, 7.9);   // Apple wins
  assert.equal(h.hrv_rmssd_ms, 40);
  assert.equal(h.source, 'ios_healthkit');
  assert.equal(h.sleep_deep_min, 83.33);                                                        // gap filled
  const other = rows("SELECT * FROM health_metrics WHERE date='2026-11-29'")[0];
  assert.equal(other.source, 'polar'); assert.equal(other.hrv_rmssd_ms, 50); assert.equal(other.hrv_ms, null);
  // Polar-only rows may be refined by later Polar pulls
  pol.recharge = [{ date: '2026-11-29', heart_rate_avg: 53, heart_rate_variability_avg: 51 }];
  await P.polarPull(d, 'admin');
  assert.equal(rows("SELECT hrv_rmssd_ms FROM health_metrics WHERE date='2026-11-29'")[0].hrv_rmssd_ms, 51);
  // Apple Health upload afterwards overwrites Polar (its upsert is COALESCE(new, old))
  const { upsertHealthDays } = await import('../src/model/health_ingest.js');
  upsertHealthDays(d.db, [{ date: '2026-11-29', hrv_ms: 70 }], 'ios_healthkit', 'y');
  assert.equal(rows("SELECT hrv_ms, source FROM health_metrics WHERE date='2026-11-29'")[0].hrv_ms, 70);
});

test('pull errors: rate limit keeps the pull queued and is shown; 401 stops pulling; a missing FIT is skipped and committed', async () => {
  await connect();
  pol.limit429 = true;
  const rl = await P.polarPull(d, 'admin');
  assert.match(rl.error, /rate limit/);
  assert.equal(d.kvGet('pending').polar, true);
  assert.equal((await status()).polar.rate_limited, true);
  pol.limit429 = false;
  pol.exercises = [{ id: 'nofit1', fit: null, summary: { id: 'nofit1' } }];
  const ok = await P.polarPull(d, 'admin');
  assert.equal(ok.error, null); assert.equal(ok.skipped, 1); assert.equal(pol.commits.length, 1);
  assert.equal(rows('SELECT COUNT(*) AS n FROM activities')[0].n, 0);
  // 401: token revoked
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, i) => (String(u).includes('/exercise-transactions') ? reply(401, {}) : orig(u, i));
  const un = await P.polarPull(d, 'admin');
  assert.match(un.error, /unauthorized/);
  const st = (await status()).polar;
  assert.equal(st.unauthorized, true); assert.equal(st.connected, false);
  assert.equal(await P.polarStep(d, 'cron'), null, 'no more pulls until reconnect');
});

test('tick: a due pull runs before the Strava sync; not due and not queued = nothing', async () => {
  await connect();
  pol.recharge = [{ date: '2026-12-01', heart_rate_avg: 50, heart_rate_variability_avg: 60 }];
  const r = await d.tick('cron');
  assert.equal(r.polar.error, null); assert.equal(r.polar.days, 1);
  const calls = pol.calls.length;
  const r2 = await d.tick('cron');
  assert.equal(r2.polar, undefined); assert.equal(pol.calls.length, calls);
});

test('webhook: signature required, PING ok, event queues a pull for the right user only', async () => {
  await connect();
  const e = env(d);
  const url = `${HOST}/polar/webhook`;
  const body = JSON.stringify({ event: 'EXERCISE', user_id: UID, entity_id: 'aaa', timestamp: '2026-12-01T10:00:00', url: `${API}/users/${UID}/exercise-transactions` });
  const post = (b, sig, extra = e) => go(url, { method: 'POST', headers: { 'Polar-Webhook-Signature': sig ?? '', 'Content-Type': 'application/json' }, body: b }, extra);
  assert.equal((await post(body, undefined)).status, 403);
  assert.equal((await post(body, sign(body, 'wrong'))).status, 403);
  assert.equal((await post(body, sign(body).toUpperCase())).status, 200);          // hex case does not matter
  assert.equal((await post(body, sign(body + ' '))).status, 403);                  // signature covers the exact bytes
  assert.equal((await post(JSON.stringify({ event: 'PING', timestamp: 'x' }), sign(JSON.stringify({ event: 'PING', timestamp: 'x' })))).status, 200);
  assert.equal((await post('not json', sign('not json'))).status, 400);
  assert.equal((await post(' '.repeat(9000), sign(' '.repeat(9000)))).status, 413);
  assert.equal((await go(url, { method: 'GET' }, e)).status, 405);
  assert.equal((await go('https://example.com/polar/webhook', { method: 'POST', body }, e)).status, 404);
  assert.equal((await go(url, { method: 'POST', body, headers: { 'Polar-Webhook-Signature': sign(body) } }, env(d, { POLAR_WEBHOOK_SECRET: '' }))).status, 503);
  await Promise.all(waits.splice(0));
  d.kvPut('pending', {});
  assert.equal((await post(body, sign(body))).status, 200);
  await Promise.all(waits.splice(0));
  assert.equal(d.kvGet('pending').polar, true);
  assert.equal((await status()).polar.last_event.event, 'EXERCISE');
  // another Polar user id is ignored
  d.kvPut('pending', {});
  const other = JSON.stringify({ event: 'SLEEP', user_id: 999 });
  await post(other, sign(other)); await Promise.all(waits.splice(0));
  assert.ok(!d.kvGet('pending').polar);
  assert.equal((await status()).polar.ignored, 1);
});

test('disconnect: owner route deregisters at Polar, forgets the token, keeps imported data', async () => {
  await connect();
  d.db.run("INSERT INTO health_metrics (date, hrv_ms, source) VALUES ('2026-12-01', 60, 'polar')");
  const e = env(d, { UPLOAD_TOKEN_SHA256: await sha256hex('syn-upload') });
  assert.equal((await go(`${HOST}/app/polar/disconnect`, { method: 'GET', headers: { 'X-Upload-Token': 'syn-upload' } }, e)).status, 405);
  const r = await go(`${HOST}/app/polar/disconnect`, { method: 'POST', headers: { 'X-Upload-Token': 'syn-upload' } }, e);
  assert.equal(r.status, 200);
  assert.ok(pol.calls.includes(`DELETE /users/${UID}`));
  assert.equal(d.kvGet('polar_oauth'), null);
  assert.equal((await status()).polar.connected, false);
  assert.equal(rows('SELECT COUNT(*) AS n FROM health_metrics')[0].n, 1);
  assert.equal(await P.polarStep(d, 'cron'), null);
});

test('disabled when POLAR_CLIENT_ID / SECRET are unset: routes 503/404, no pulls, no flag; flag on when set', async () => {
  const off = { POLAR_CLIENT_ID: '', POLAR_CLIENT_SECRET: '' };
  const dd = makeDO(off);
  const e = env(dd, { ...off, UPLOAD_TOKEN_SHA256: await sha256hex('syn-upload') });
  assert.equal((await go(`${HOST}/app/polar/connect`, { method: 'POST', headers: { 'X-Upload-Token': 'syn-upload' } }, e)).status, 503);
  assert.equal((await go(`${HOST}/polar/callback?code=c&state=s`, {}, e)).status, 404);
  assert.equal((await go(`${HOST}/polar/webhook`, { method: 'POST', body: '{}' }, e)).status, 503);
  assert.equal(await P.polarStep(dd, 'cron'), null);
  assert.equal((await (await dd.fetch(new Request('https://athlete/admin/status', { method: 'POST' }))).json()).polar.enabled, false);
  assert.equal(pol.calls.length, 0);
  // the summary.json flag for the web page
  for (const [dod, want] of [[dd, false], [d, true]]) {
    const { Exporter } = await import('../src/model/export.js');
    const x = new Exporter(dod.db, { now: new Date(), polar: { enabled: P.polarEnabled(dod.env), connected: P.polarConnected(dod) } });
    const sync = x.syncHealth();
    assert.equal(sync.sources.polar, want); assert.equal(sync.sources.polar_connected, false);
  }
});
