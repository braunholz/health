// Accounts, operations (B36 follow-ups): Resend mailer, per-athlete R2 keys + account wipe, cron over account athletes, Apple App Site Association.
// No network (fetch is mocked), synthetic data only.  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const { AthleteDO } = await import('../src/athlete_do.js');
const { Directory, directoryRpc } = await import('../src/auth/directory.js');
const { NodeSql } = await import('../src/db.js');
const { safeEqual } = await import('../src/crypto.js');
const { ResendMailer, getMailer, codeMessage, langOf } = await import('../src/auth/mailer.js');
const { Importer } = await import('../src/importer.js');

// ── 1. mailer ──
test('langOf: German preferred, English otherwise, English fallback', () => {
  assert.equal(langOf('de-DE,de;q=0.9,en;q=0.8'), 'de');
  assert.equal(langOf('en-US,en;q=0.9,de;q=0.5'), 'en');
  assert.equal(langOf('fr-FR'), 'en');
  assert.equal(langOf(''), 'en'); assert.equal(langOf(null), 'en'); assert.equal(langOf('*'), 'en');
});

test('code mail: EN and DE, plain text + simple HTML, no links, no images', () => {
  for (const lang of ['en', 'de']) {
    const m = codeMessage('123456', lang);
    assert.match(m.text, /123456/); assert.match(m.html, /123456/);
    assert.doesNotMatch(m.text + m.html, /https?:|<a |<img|<script|href|src=/i);
  }
  assert.match(codeMessage('123456', 'de').subject, /Code/); assert.match(codeMessage('123456', 'en').subject, /Your Pacivo code/);
  assert.match(codeMessage('123456', 'de').text, /Er gilt 10 Minuten/); assert.match(codeMessage('123456', 'xx').text, /10 minutes/);
});

test('ResendMailer posts to the Resend API with bearer key, sender, recipient and both bodies; errors throw without leaking the body', async () => {
  const calls = [];
  const ok = new ResendMailer('re_fake', 'Pacivo <login@example.test>', async (url, init) => { calls.push([url, init]); return new Response('{"id":"1"}', { status: 200 }); });
  await ok.send({ to: 'a@b.de', ...codeMessage('654321', 'de') });
  const [url, init] = calls[0], b = JSON.parse(init.body);
  assert.equal(url, 'https://api.resend.com/emails'); assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer re_fake');
  assert.deepEqual([b.from, b.to], ['Pacivo <login@example.test>', ['a@b.de']]);
  assert.match(b.text, /654321/); assert.match(b.html, /654321/);
  const bad = new ResendMailer('k', 'f', async () => new Response('{"message":"a@b.de invalid"}', { status: 422 }));
  await assert.rejects(() => bad.send({ to: 'a@b.de', subject: 's', text: 't' }), (e) => /422/.test(e.message) && !/a@b\.de/.test(e.message));
});

test('getMailer: resend needs key AND sender; log never in production', () => {
  assert.ok(getMailer({ MAILER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'x@y.z', ENVIRONMENT: 'production' }) instanceof ResendMailer);
  assert.equal(getMailer({ MAILER: 'resend', RESEND_API_KEY: 'k', ENVIRONMENT: 'production' }), null);
  assert.equal(getMailer({ MAILER: 'resend', MAIL_FROM: 'x@y.z', ENVIRONMENT: 'production' }), null);
  assert.equal(getMailer({ MAILER: 'log', ENVIRONMENT: 'production' }), null);
});

test('email/start picks the mail language from Accept-Language and answers 503 in production until Resend is configured', async () => {
  const dir = new Directory(new NodeSql(new DatabaseSync(':memory:')));
  const sent = [];
  const env = { ENVIRONMENT: 'production', AUTH_RP_ID: 'pacivo.test', AUTH_ORIGINS: 'https://pacivo.test', MAILER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a <b@c.de>',
    DIRECTORY: { idFromName: (n) => n, get: () => ({ fetch: (req) => directoryRpc(dir, req, safeEqual) }) } };
  const start = (e, lang) => worker.fetch(new Request('https://api.test/auth/email/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://pacivo.test', ...(lang ? { 'Accept-Language': lang } : {}) }, body: '{"email":"x@example.com"}' }), e, { waitUntil() {} });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, i) => { sent.push(JSON.parse(i.body)); return new Response('{}', { status: 200 }); };
  try {
    assert.equal((await start(env, 'de-DE,de;q=0.9')).status, 200);
    assert.equal((await start(env, undefined)).status, 200);
    assert.match(sent[0].subject, /Dein Pacivo-Code/); assert.match(sent[1].subject, /Your Pacivo code/);
    assert.equal((await start({ ...env, MAIL_FROM: undefined })).status, 503);
    assert.equal((await start({ ...env, RESEND_API_KEY: undefined })).status, 503);
  } finally { globalThis.fetch = realFetch; }
});

// ── 2. per-athlete R2 keys ──
function fakeR2() {
  const objs = new Map();
  return { objs, put: async (k, v) => { objs.set(k, new Uint8Array(v)); }, get: async (k) => { const b = objs.get(k); return b ? { body: new Blob([b]).stream(), arrayBuffer: async () => b.buffer } : null; },
    head: async (k) => objs.get(k) ? { size: objs.get(k).length } : null, delete: async (k) => { for (const x of [].concat(k)) objs.delete(x); },
    list: async ({ prefix }) => ({ objects: [...objs.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }) };
}
function makeDO(env = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const sql = { exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {}, deleteAll: async () => { ctx.wiped = true; } }, blockConcurrencyWhile: (f) => f() };
  return new AthleteDO(ctx, { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin', ...env });
}
const named = (d, name, path = '/health') => d.fetch(new Request(`https://athlete${path}`, { method: 'POST', headers: { 'X-Athlete': name } }));

test('originals: account athletes under files/<athlete>/<sha1>, the owner keeps files/<sha1>; wipe removes only that account', async () => {
  const FILES = fakeR2(), acc = 'u-abcdefgh1234', other = 'u-zzzzzzzz9999';
  const a = makeDO({ FILES }), o = makeDO({ FILES }), x = makeDO({ FILES });
  await named(a, acc); await named(o, 'default'); await named(x, other);
  assert.equal(a.fileScope(), acc); assert.equal(o.fileScope(), null);
  const data = new Uint8Array([1, 2, 3, 4]);
  await new Importer(a).files.put('abc123', 'r.fit', data);
  await new Importer(o).files.put('abc123', 'r.fit', data);
  await new Importer(x).files.put('abc123', 'r.fit', data);
  assert.deepEqual([...FILES.objs.keys()].sort(), [`files/${acc}/abc123`, `files/${other}/abc123`, 'files/abc123'].sort());
  assert.deepEqual([...await new Importer(a).files.get('abc123')], [1, 2, 3, 4]);       // read back through the same scope
  assert.deepEqual([...await new Importer(o).files.get('abc123')], [1, 2, 3, 4]);
  FILES.objs.set(`exports/${acc}/e.zip`, data); FILES.objs.set(`backups/${acc}/d.sql.gz`, data);
  const r = await a.fetch(new Request(`https://athlete/account/wipe?athlete=${acc}`, { method: 'POST' }));
  assert.equal(r.status, 200);
  assert.deepEqual([...FILES.objs.keys()].sort(), [`files/${other}/abc123`, 'files/abc123'].sort());
  assert.equal((await o.fetch(new Request('https://athlete/account/wipe?athlete=default', { method: 'POST' }))).status, 403);
});

test('X-Athlete from a client is overwritten by the Worker', async () => {
  const seen = [];
  const env = { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', READ_KEY: 'rk', ATHLETE: { idFromName: (n) => n, get: (n) => ({ fetch: async (req) => { seen.push([n, req.headers.get('X-Athlete')]); return new Response('{}'); } }) } };
  await worker.fetch(new Request('https://api.test/k/rk/app/summary.json', { headers: { 'X-Athlete': 'u-evilevilevil' } }), env, { waitUntil() {} });
  assert.deepEqual(seen, [['athlete:default', 'default']]);
});

// ── 3. cron over account athletes ──
function cronEnv(accountIds, extra = {}) {
  const dir = new Directory(new NodeSql(new DatabaseSync(':memory:')));
  accountIds.forEach((id) => dir.db.run('INSERT INTO accounts VALUES (?,?,?,?,?)', id, `${id}@example.test`, `h${id}`, `u-${id}`, 1));
  const calls = [];
  const env = { DEFAULT_ATHLETE: 'default', ATHLETES: 'default,friend',
    DIRECTORY: { idFromName: (n) => n, get: () => ({ fetch: (req) => directoryRpc(dir, req, safeEqual) }) },
    ATHLETE: { idFromName: (n) => n, get: (n) => ({ fetch: async (req) => { calls.push([n.replace('athlete:', ''), new URL(req.url).pathname]); return new Response('{}'); } }) }, ...extra };
  const tick = async (cron = '7 * * * *') => { const p = []; await worker.scheduled({ cron }, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); const c = calls.splice(0); return c; };
  return { env, tick, dir };
}

test('cron: owner athletes plus account athletes; rotating bounded slices; backup uses its own cursor', async () => {
  const ids = ['a1', 'a2', 'a3', 'a4', 'a5'];
  const { tick } = cronEnv(ids, { CRON_ACCOUNTS_PER_TICK: '2' });
  const names = (c) => c.map((x) => x[0]);
  assert.deepEqual(names(await tick()), ['default', 'friend', 'u-a1', 'u-a2']);
  assert.deepEqual(names(await tick()), ['default', 'friend', 'u-a3', 'u-a4']);
  assert.deepEqual(names(await tick()), ['default', 'friend', 'u-a5']);          // short page wraps
  assert.deepEqual(names(await tick()), ['default', 'friend', 'u-a1', 'u-a2']);
  const b = await tick('37 2 * * *');                                           // backup cursor is independent
  assert.deepEqual(b.map((x) => x[0]), ['default', 'friend', 'u-a1', 'u-a2']); assert.ok(b.every((x) => x[1] === '/cron_backup'));
});

test('cron: a directory failure does not stop the owner athletes; no directory = owner only', async () => {
  const { env, tick } = cronEnv(['a1']);
  env.DIRECTORY = { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('x', { status: 500 }) }) };
  const err = console.error; console.error = () => {};
  try { assert.deepEqual((await tick()).map((x) => x[0]), ['default', 'friend']); } finally { console.error = err; }
  delete env.DIRECTORY;
  assert.deepEqual((await tick()).map((x) => x[0]), ['default', 'friend']);
});

// ── 4. Apple App Site Association ──
test('AASA: JSON on the rpId host only, 404 without team id or on other hosts, no redirect', async () => {
  const env = { AUTH_RP_ID: 'pacivo.test', APPLE_TEAM_ID: 'ABCDE12345', APPLE_BUNDLE_IDS: 'com.example.App, com.example.App.dev' };
  const get = (e, host = 'pacivo.test', method = 'GET') => worker.fetch(new Request(`https://${host}/.well-known/apple-app-site-association`, { method }), e, { waitUntil() {} });
  const r = await get(env);
  assert.equal(r.status, 200); assert.match(r.headers.get('Content-Type'), /^application\/json/);
  assert.deepEqual(await r.json(), { webcredentials: { apps: ['ABCDE12345.com.example.App', 'ABCDE12345.com.example.App.dev'] } });
  assert.deepEqual((await (await get({ ...env, APPLE_BUNDLE_IDS: undefined })).json()).webcredentials.apps, ['ABCDE12345.com.braunholz.HealthDashboard']);
  assert.equal((await get({ ...env, APPLE_TEAM_ID: undefined })).status, 404);
  assert.equal((await get({ ...env, APPLE_TEAM_ID: 'bad' })).status, 404);
  assert.equal((await get({ ...env, AUTH_RP_ID: undefined })).status, 404);
  assert.equal((await get(env, 'other.test')).status, 404);
  assert.equal((await get(env, 'pacivo.test', 'POST')).status, 404);
});

test('DO /account/empty: true for a fresh athlete, false once it holds data', async () => {
  const d = makeDO({}), ask = async () => (await (await d.fetch(new Request('https://athlete/account/empty', { method: 'POST' }))).json()).empty;
  assert.equal(await ask(), true);
  d.db.run("INSERT INTO health_metrics (date, hrv_ms) VALUES ('2026-11-01', 50)");
  assert.equal(await ask(), false);
});
