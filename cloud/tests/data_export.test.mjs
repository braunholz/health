// Data export (B50): ZIP content, no secrets, auth, rate limit, expiry, R2 files under both key schemes, resumable steps.
// In-memory SQLite + in-memory R2 stand-in, synthetic data only.  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { sha256hex } from '../src/crypto.js';
import { listZip, readEntry, memSource } from '../src/zip.js';
import { LIMITS, crc32 } from '../src/data_export.js';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const worker = (await import('../src/index.js')).default;

function fakeR2() {
  const objs = new Map(), ups = new Map();
  const mk = (k, u) => ({ uploadPart: async (n, b) => { u.parts.set(n, new Uint8Array(b)); return { partNumber: n, etag: `e${n}` }; },
    complete: async (parts) => { const bs = parts.map((p) => u.parts.get(p.partNumber)); const all = new Uint8Array(bs.reduce((s, b) => s + b.length, 0)); let o = 0; for (const b of bs) { all.set(b, o); o += b.length; } objs.set(k, all); u.done = true; },
    abort: async () => { u.aborted = true; }, uploadId: u.id });
  return { objs, ups,
    put: async (k, v) => { objs.set(k, new Uint8Array(v)); },
    get: async (k) => { const b = objs.get(k); return b ? { body: new Blob([b]).stream(), arrayBuffer: async () => b.buffer } : null; },
    head: async (k) => objs.get(k) ? { size: objs.get(k).length } : null,
    delete: async (k) => { for (const x of [].concat(k)) objs.delete(x); },
    list: async ({ prefix }) => ({ objects: [...objs.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
    createMultipartUpload: async (k) => { const u = { id: `u${ups.size + 1}`, parts: new Map() }; ups.set(u.id, u); return mk(k, u); },
    resumeMultipartUpload: (k, id) => mk(k, ups.get(id)) };
}

function makeDO(env = {}) {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} }, blockConcurrencyWhile: (f) => f() };
  const d = new AthleteDO(ctx, { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin', ...env });
  d.rebuild = async () => ({ ok: true }); d.weather = async () => ({ changed: false });
  d.alarmAt = () => alarm;
  return d;
}
const bytes = (n, seed) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
const sha = async (u8) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', u8))].map((x) => x.toString(16).padStart(2, '0')).join('');

async function seed(d, athlete) {
  const db = d.db;
  db.run('INSERT INTO activities (id, name, sport_type, start_date, start_date_local, distance, moving_time, raw_json) VALUES (?,?,?,?,?,?,?,?)',
    1, 'Synthetic, "quoted" ride', 'Ride', '2026-11-01T08:00:00Z', '2026-11-01T09:00:00Z', 42000, 5400,
    JSON.stringify({ id: 1, name: 'x', map: { summary_polyline: 'SECRETROUTE' }, start_latlng: [48.1, 9.1], access_token: 'tok_leak_1', gear_id: 'b1' }));
  db.run('INSERT INTO health_metrics (date, hrv_ms, resting_hr, sleep_hours, steps) VALUES (?,?,?,?,?)', '2026-11-01', 55, 48, 7.5, 9000);
  db.run("INSERT INTO coach_feedback (id, created, type, date, json) VALUES ('f1','2026-11-02T10:00:00Z','feel','2026-11-02',?)", JSON.stringify({ id: 'f1', type: 'feel', date: '2026-11-02', value: 3, api_key: 'sk-leak' }));
  db.run("INSERT INTO coach_feedback (id, created, type, date, json) VALUES ('p1','2026-11-03T10:00:00Z','block','2026-11-10',?)", JSON.stringify({ id: 'p1', type: 'block', from: '2026-11-08', to: '2026-11-10', reason: 'travel' }));
  db.run("INSERT INTO coach_feedback (id, created, type, date, json) VALUES ('s1','2026-11-03T11:00:00Z','lthr','2026-11-03',?)", JSON.stringify({ id: 's1', type: 'lthr', value: 168 }));
  db.run("INSERT INTO coach_chat (msg_id, at, day, role, text) VALUES ('m1','2026-11-04T10:00:00Z','2026-11-04','athlete','hello coach')");
  db.run("INSERT INTO gear (id, name, gear_type, raw_json) VALUES ('b1','Synthetic bike','bike',?)", JSON.stringify({ id: 'b1', refresh_token: 'rt_leak' }));
  db.run("INSERT INTO gear_service (gear_id, part, done_at, interval_km) VALUES ('b1','chain','2026-10-01',3000)");
  db.run("INSERT OR REPLACE INTO config(key,value) VALUES ('athlete', ?)", JSON.stringify({ id: 7, firstname: 'Syn', client_secret: 'cs_leak' }));
  db.run("INSERT OR REPLACE INTO config(key,value) VALUES ('strava_access_token_copy', '\"leak\"')");
  d.kvPut('strava_oauth', { iv: 'x', ct: 'ENCRYPTED_TOKEN_BLOB' }); d.kvPut('strava_app', { iv: 'x', ct: 'ENCRYPTED_SECRET_BLOB' });
  // originals: DO chunks, R2 per-athlete key, R2 legacy global key, one missing
  const f = { chunk: bytes(3000, 1), mine: bytes(9_000_000, 2), legacy: bytes(1500, 3) };
  const row = (sha1, name, size, storage) => db.run("INSERT INTO files (sha1, name, size, chunks, content_type, uploaded_at, storage, status) VALUES (?,?,?,?,?,?,?,'done')", sha1, name, size, 1, 'application/octet-stream', `2026-11-0${name.length % 9 + 1}T00:00:00Z`, storage);
  const k = { chunk: await sha(f.chunk), mine: await sha(f.mine), legacy: await sha(f.legacy) };
  row(k.chunk, 'chunk.fit', f.chunk.length, 'do'); db.run('INSERT INTO file_chunks VALUES (?,?,?)', k.chunk, 0, f.chunk);
  row(k.mine, 'per-athlete.fit', f.mine.length, 'r2'); d.env.FILES.objs.set(`files/${athlete}/${k.mine}`, f.mine);
  row(k.legacy, 'legacy-key.gpx', f.legacy.length, 'r2'); d.env.FILES.objs.set(`files/${k.legacy}`, f.legacy);
  row('0'.repeat(40), 'gone.tcx', 10, 'r2');
  return { f, k };
}
async function runJob(d) { for (let i = 0; i < 50 && d.alarmAt() !== null; i++) { await d.ctx.storage.deleteAlarm(); await d.alarm(); } }
const call = (d, path, method = 'POST') => d.fetch(new Request(`https://athlete${path}`, { method }));
async function zipOf(env, athlete, id) {
  const u8 = env.FILES.objs.get(`exports/${athlete}/${id}.zip`);
  const src = memSource(u8), ents = await listZip(src), out = {};
  for (const e of ents) out[e.name] = await readEntry(src, e);
  return { ents, out, u8 };
}
const text = (u8) => new TextDecoder().decode(u8);

test('crc32 matches the known check value', () => assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926));

test('export: all files present, content right, originals from DO + both R2 key schemes, no secrets, GPS only in originals', async () => {
  const FILES = fakeR2(); LIMITS.stepBytes = 1;                       // one original per step: exercises resume + multipart tail
  const d = makeDO({ FILES }), { f, k } = await seed(d, 'default');
  const r = await (await call(d, '/ingest/export_start?athlete=default')).json();
  assert.equal(r.status, 'running');
  await runJob(d);
  LIMITS.stepBytes = 48 * 1024 * 1024;
  const st = await (await call(d, `/ingest/export/${r.id}?status=1`, 'GET')).json();
  assert.equal(st.status, 'done'); assert.equal(st.progress.files_total, 4);
  const { out, u8 } = await zipOf({ FILES }, 'default', r.id);
  assert.equal(st.size, u8.length);
  for (const n of ['README.txt', 'activities.csv', 'activities.json', 'health_daily.csv', 'feedback.json', 'coach_chat.json', 'settings.json', 'plan_inputs.json', 'gear.json', 'consents.json', 'files_index.json'])
    assert.ok(n in out, `${n} missing`);
  assert.match(text(out['README.txt']), /GDPR/);
  assert.match(text(out['activities.csv']), /"Synthetic, ""quoted"" ride"/);
  assert.equal(JSON.parse(text(out['activities.json']))[0].strava_raw.gear_id, 'b1');
  assert.match(text(out['health_daily.csv']), /2026-11-01,55,48/);
  assert.equal(JSON.parse(text(out['feedback.json'])).length, 3);
  assert.deepEqual(JSON.parse(text(out['plan_inputs.json'])).map((e) => e.type), ['block']);
  assert.equal(JSON.parse(text(out['settings.json'])).settings.lthr.value, 168);
  assert.equal(JSON.parse(text(out['coach_chat.json']))[0].text, 'hello coach');
  assert.equal(JSON.parse(text(out['gear.json'])).service_log[0].part, 'chain');
  const names = Object.keys(out).filter((n) => n.startsWith('files/'));
  assert.equal(names.length, 4);
  const byName = (s) => out[names.find((n) => n.endsWith(s))];
  assert.deepEqual(byName('chunk.fit'), f.chunk); assert.deepEqual(byName('per-athlete.fit'), f.mine); assert.deepEqual(byName('legacy-key.gpx'), f.legacy);
  assert.equal(byName('gone.tcx').length, 0);
  assert.equal(JSON.parse(text(out['files_index.json'])).filter((x) => !x.included).length, 1);
  // secrets and location: scan every text file (originals are binary uploads and excluded)
  for (const [n, b] of Object.entries(out)) if (!n.startsWith('files/')) {
    const t = text(b);
    assert.doesNotMatch(t, /tok_leak|sk-leak|rt_leak|cs_leak|ENCRYPTED_|SECRETROUTE|access_token|refresh_token|client_secret|api_key|strava_access_token_copy|"leak"/, n);
    assert.doesNotMatch(t, /latlng|polyline/, n);
  }
  assert.ok(FILES.ups.get('u1').done && !FILES.ups.get('u1').aborted && FILES.ups.get('u1').parts.size >= 2);
  assert.equal((await d.db.one('SELECT buf FROM export_jobs WHERE id=?', r.id)).buf, null);
});

test('python zipfile accepts the archive (real-world reader)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const FILES = fakeR2(), d = makeDO({ FILES }); await seed(d, 'default');
  const r = await (await call(d, '/ingest/export_start?athlete=default')).json(); await runJob(d);
  const dir = mkdtempSync(join(tmpdir(), 'exp-')), f = join(dir, 'e.zip');
  writeFileSync(f, FILES.objs.get(`exports/default/${r.id}.zip`));
  const p = spawnSync('python3', ['-I', '-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(len(z.namelist()))', f]);
  if (p.error) return;                                                // no python on this machine
  assert.equal(p.status, 0, String(p.stderr)); assert.equal(Number(p.stdout), 16);
});

test('rate limit: 2 per rolling day, a running job is returned instead of a new one; failure marks the job', async () => {
  const FILES = fakeR2(), d = makeDO({ FILES });
  const a = await (await call(d, '/ingest/export_start?athlete=default')).json();
  assert.equal((await (await call(d, '/ingest/export_start?athlete=default')).json()).id, a.id);   // still running: same job
  await runJob(d);
  const b = await call(d, '/ingest/export_start?athlete=default'); assert.equal(b.status, 202);
  await runJob(d);
  const c = await call(d, '/ingest/export_start?athlete=default'); assert.equal(c.status, 429);
  d.db.run("UPDATE export_jobs SET created_at='2020-01-01T00:00:00Z'");                              // older than a day: allowed again
  assert.equal((await call(d, '/ingest/export_start?athlete=default')).status, 202);
  const d2 = makeDO({ FILES: undefined }); assert.equal((await call(d2, '/ingest/export_start?athlete=default')).status, 503);
  const d3 = makeDO({ FILES: fakeR2() }); await call(d3, '/ingest/export_start?athlete=default');
  d3.env.FILES.createMultipartUpload = async () => { throw new Error('r2 down'); }; await runJob(d3);
  assert.equal((await (await call(d3, `/ingest/export/${(d3.db.one('SELECT id FROM export_jobs')).id}`, 'GET')).json()).status, 'failed');
});

test('download: attachment headers; expiry gives 410; cron prunes R2 object and row', async () => {
  const FILES = fakeR2(), d = makeDO({ FILES });
  const r = await (await call(d, '/ingest/export_start?athlete=default')).json();
  assert.equal((await call(d, `/ingest/export/${r.id}`, 'GET')).status, 200);                        // running: status JSON
  await runJob(d);
  const z = await call(d, `/ingest/export/${r.id}`, 'GET');
  assert.equal(z.headers.get('Content-Type'), 'application/zip'); assert.match(z.headers.get('Content-Disposition'), /^attachment; filename="pacivo-export-\d{4}-\d\d-\d\d\.zip"$/);
  assert.equal((await z.arrayBuffer()).byteLength, FILES.objs.get(`exports/default/${r.id}.zip`).length);
  assert.equal((await call(d, '/ingest/export/nope', 'GET')).status, 404);
  d.db.run("UPDATE export_jobs SET expires_at='2020-01-01T00:00:00Z'");
  assert.equal((await call(d, `/ingest/export/${r.id}`, 'GET')).status, 410);
  assert.ok(FILES.objs.has(`exports/default/${r.id}.zip`));
  await d.tick('cron');
  assert.ok(!FILES.objs.has(`exports/default/${r.id}.zip`)); assert.equal(d.db.one('SELECT COUNT(*) AS n FROM export_jobs').n, 0);
});

test('Worker auth: upload token and cb write path work, read key / nothing / wrong token do not; /me needs a session', async () => {
  const FILES = fakeR2(), d = makeDO({ FILES });
  const env = { ATHLETE: { idFromName: (n) => n, get: () => d }, UPLOAD_TOKEN_SHA256: await sha256hex('tok'), READ_KEY: 'rk', DEFAULT_ATHLETE: 'default', FILES };
  const req = (path, method, h = {}) => new Request(`https://api.example.com${path}`, { method, headers: h });
  assert.equal((await worker.fetch(req('/app/export', 'POST'), env, {})).status, 403);
  assert.equal((await worker.fetch(req('/app/export', 'POST', { 'X-Upload-Token': 'bad' }), env, {})).status, 403);
  assert.equal((await worker.fetch(req('/k/rk/app/export', 'POST'), env, {})).status, 403);
  assert.equal((await worker.fetch(req('/me/export', 'POST'), env, {})).status, 401);
  assert.equal((await worker.fetch(req('/app/export', 'GET', { 'X-Upload-Token': 'tok' }), env, {})).status, 405);
  const ok = await worker.fetch(req('/app/export', 'POST', { 'X-Upload-Token': 'tok' }), env, {});
  assert.equal(ok.status, 202); const { id } = await ok.json();
  await runJob(d);
  assert.equal((await worker.fetch(req(`/app/export/${id}`, 'GET'), env, {})).status, 403);          // download needs auth too
  const dl = await worker.fetch(req(`/app/export/${id}`, 'GET', { 'X-Upload-Token': 'tok' }), env, {});
  assert.equal(dl.status, 200); assert.match(dl.headers.get('Content-Disposition'), /attachment/);
  const { athleteWrite } = await import('../src/index.js');                                         // cb Basic-Auth path = default athlete
  const cbRes = await athleteWrite(env, '/app/export', req('/health/cb/app/export', 'POST'), new URL('https://braunholz.com/health/cb/app/export'), async () => 'default');
  assert.equal(cbRes.status, 202);
});
