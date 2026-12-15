// Coach chat (B75): message -> proposals -> apply -> feedback stored + rebuild; limits, errors, history, wipe, prompt content.
// Mocked fetch (no network, no key), in-memory SQLite, synthetic fixture (tests/fixtures/coach.json).  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO, cleanFeedback } = await import('../src/athlete_do.js');
const { CHAT_TYPES, SHAPES, systemPrompt, coachChatRoute, coachUsage } = await import('../src/coach_chat.js');
const FIXTURE = readFileSync(fileURLToPath(new URL('../../tests/fixtures/coach.json', import.meta.url)), 'utf8');
const NOW = new Date('2026-11-27T10:00:00Z');       // a Friday; the fixture's last day

function makeDO(env = {}) {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { databaseSize: 0, exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  const d = new AthleteDO(ctx, { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin', COACH_CHAT: 'on', ANTHROPIC_API_KEY: 'test-key', ...env });
  d.chatSleep = async () => {};
  d.rebuilds = 0;
  // stand-in for the export: coach.json = the fixture with the stored feedback rows (what Exporter does)
  d.rebuild = async () => { d.rebuilds++; await d.putOutput('coach.json', JSON.stringify({ ...JSON.parse(FIXTURE), feedback: d.db.all('SELECT json FROM coach_feedback ORDER BY created').map((r) => JSON.parse(r.json)) }), NOW); d.kvPut('last_build', { at: new Date(NOW.getTime() + d.rebuilds * 1000).toISOString() }); return { ok: true }; };
  return d;
}
async function seed(d) { await d.putOutput('coach.json', FIXTURE, NOW); d.kvPut('last_build', { at: NOW.toISOString() }); }

const calls = [];
function mockModel(...replies) {
  const q = [...replies];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = q.length > 1 ? q.shift() : q[0];
    if (r instanceof Error) throw r;
    if (typeof r === 'number') return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error' } }), { status: r });
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: r }], usage: { input_tokens: 1200, output_tokens: 80 } }), { status: 200 });
  };
}
const toolInput = (over = {}) => ({ reply: 'Got it. I will keep Thursday to Saturday free.', proposals: [{ label: 'Block Thu-Sat (travel)', detail: 'Saturday long ride moves to Sunday.',
  entries: [{ type: 'block', value: { from: '2026-12-03', to: '2026-12-05', reason: 'travel' } }] }], followup: null, ...over });
const post = (d, path, body, method = 'POST') => coachChatRoute(d, new Request(`https://athlete/ingest/${path}`, { method, body: body ? JSON.stringify(body) : null }), new URL(`https://athlete/ingest/${path}`), { cleanFeedback }, NOW).then((r) => r.json());
const get = (d, q = '') => coachChatRoute(d, new Request('https://athlete/ingest/coach_chat'), new URL(`https://athlete/ingest/coach_chat${q}`), { cleanFeedback }, NOW).then((r) => r.json());
const msg = (d, m = 'Travelling Thursday to Saturday', extra = {}) => post(d, 'coach_chat', { message: m, ...extra });

test('message -> proposals -> apply: feedback stored, rebuild run, engine note, idempotent', async () => {
  const d = makeDO(); await seed(d); calls.length = 0;
  mockModel(toolInput());
  const r = await msg(d, 'Travelling Thursday to Saturday', { context: { tab: 'plan', week: '2026-11-30' }, voice: true });
  assert.equal(r.ok, true);
  assert.match(r.msg_id, /^m-/);
  assert.equal(r.proposals.length, 1);
  assert.equal(r.proposals[0].id, 'p1');
  assert.equal(r.proposals[0].entries[0].type, 'block');
  assert.deepEqual(r.proposals[0].entries[0].value, { from: '2026-12-03', to: '2026-12-05', reason: 'travel', date: '2026-12-05' });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].init.headers['x-api-key'], 'test-key');
  assert.equal(calls[0].init.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(calls[0].body.tool_choice, { type: 'auto' }, 'Sonnet/Opus 5.5 reject forced tool use');
  assert.equal(calls[0].body.max_tokens, 2000);
  assert.deepEqual(calls[0].body.output_config, { effort: 'low' });
  assert.equal(calls[0].body.thinking, undefined);
  assert.equal(calls[0].body.model, 'claude-sonnet-5-5');
  const u = coachUsage(d);
  assert.equal(u.months[0].replies, 1); assert.equal(u.months[0].models[0].model, 'claude-sonnet-5-5');
  assert.equal(u.months[0].cost_usd, 0.0032, '1200 in x $2 + 80 out x $10 per million');
  assert.equal(d.db.all('SELECT * FROM coach_feedback').length, 0, 'nothing changes before the tap');

  const a = await post(d, 'coach_chat_apply', { msg_id: r.msg_id, proposal_ids: ['p1'] });
  assert.equal(a.ok, true); assert.deepEqual(a.applied, ['p1']);
  const fb = d.db.all('SELECT id, type, json FROM coach_feedback');
  assert.equal(fb.length, 1); assert.equal(fb[0].type, 'block');
  assert.equal(JSON.parse(fb[0].json).from, '2026-12-03');
  assert.equal(d.rebuilds, 1, 'rebuild triggered');
  assert.equal(d.kvGet('dirty'), true); assert.ok(d.kvGet('pending').rebuild);
  assert.equal(typeof a.note, 'string'); assert.match(a.note, /^Week of 30 Nov/);

  const again = await post(d, 'coach_chat_apply', { msg_id: r.msg_id, proposal_ids: ['p1'] });
  assert.deepEqual(again, { ok: true, applied: ['p1'], note: null });
  assert.equal(d.db.all('SELECT * FROM coach_feedback').length, 1); assert.equal(d.rebuilds, 1);
  assert.equal((await post(d, 'coach_chat_apply', { msg_id: 'm-nope', proposal_ids: ['p1'] })).error, 'unknown msg_id');

  const h = await get(d);
  assert.deepEqual(h.messages.map((m) => m.role), ['athlete', 'coach']);
  assert.deepEqual(h.messages[1].applied, ['p1']);
  assert.equal(h.messages[1].proposals[0].label, 'Block Thu-Sat (travel)');
});

test('invalid proposals are dropped; reply is cleaned; max 3', async () => {
  const d = makeDO(); await seed(d);
  const good = (n) => ({ label: `ok ${n}`, entries: [{ type: 'skip', value: { date: `2026-12-0${n}` } }] });
  mockModel(toolInput({ reply: '**Sure** thing. ' + 'x'.repeat(600), proposals: [
    { label: 'bad type', entries: [{ type: 'lthr', value: { value: 150 } }] },
    { label: 'bad range', entries: [{ type: 'block', value: { from: '2026-12-10', to: '2026-12-01' } }] },
    { label: 'half bad', entries: [{ type: 'skip', value: { date: '2026-12-02' } }, { type: 'feel', value: {} }] },
    { label: 'far date', entries: [{ type: 'skip', value: { date: '2031-12-02' } }] },
    { label: 'delete unknown', entries: [{ id: 'nope', type: 'block', value: null }] },
    good(1), good(2), good(3), good(4)] }));
  const r = await msg(d);
  assert.equal(r.ok, true);
  assert.deepEqual(r.proposals.map((p) => p.label), ['ok 1', 'ok 2', 'ok 3']);
  assert.ok(r.reply.length <= 400); assert.ok(!r.reply.includes('*'));
});

test('proposals beyond 3 are cut and a note entry is accepted', async () => {
  const d = makeDO(); await seed(d);
  const note = { label: 'Note', entries: [{ type: 'note', value: { date: '2026-11-27', text: 'Legs heavy' } }] };
  mockModel(toolInput({ proposals: [note, note, note, note] }));
  const r = await msg(d, 'legs heavy');
  assert.equal(r.proposals.length, 3);
  const a = await post(d, 'coach_chat_apply', { msg_id: r.msg_id, proposal_ids: ['p1'] });
  assert.equal(JSON.parse(d.db.one("SELECT json FROM coach_feedback WHERE type='note'").json).text, 'Legs heavy');
  assert.equal(a.note, null, 'a note touches no week');
});

test('model error -> unavailable (also 529 twice, bad payload); one retry on 529', async () => {
  const d = makeDO(); await seed(d); calls.length = 0;
  mockModel(new Error('boom'));
  assert.deepEqual(await msg(d), { ok: false, error: 'unavailable' });
  mockModel(529); calls.length = 0;
  assert.equal((await msg(d)).error, 'unavailable'); assert.equal(calls.length, 2);
  mockModel(529, toolInput()); calls.length = 0;
  assert.equal((await msg(d)).ok, true); assert.equal(calls.length, 2);
  mockModel({ reply: '   ' });
  assert.equal((await msg(d)).error, 'unavailable');
  assert.equal(d.db.all('SELECT * FROM coach_chat').length, 2, 'failed calls store nothing');
});

test('a 400 from the API is recorded as last_error; a text-only answer is a reply without proposals', async () => {
  const d = makeDO(); await seed(d);
  globalThis.fetch = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'tool_choice not supported' } }), { status: 400 });
  assert.equal((await msg(d)).error, 'unavailable');
  const le = coachUsage(d).last_error;
  assert.equal(le.status, 400); assert.match(le.text, /tool_choice not supported/);
  globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Rest today, then easy.' }], usage: { input_tokens: 900, output_tokens: 20 } }), { status: 200 });
  const r = await msg(d, 'What should I do today?');
  assert.equal(r.ok, true); assert.equal(r.reply, 'Rest today, then easy.'); assert.deepEqual(r.proposals, []);
});

test('limits: daily messages and monthly token cap; chat_off', async () => {
  const d = makeDO({ COACH_MONTHLY_TOKENS: '3000' }); await seed(d);
  mockModel(toolInput({ proposals: [] }));
  assert.equal((await msg(d)).ok, true);                                   // 1280 tokens
  assert.equal((await msg(d)).ok, true);                                   // 2560
  assert.equal((await msg(d)).ok, true);                                   // 3840 >= cap
  assert.equal((await msg(d)).error, 'limit');
  const d2 = makeDO(); await seed(d2); mockModel(toolInput({ proposals: [] }));
  for (let i = 0; i < 60; i++) d2.db.run("INSERT INTO coach_chat (msg_id, at, day, role, text) VALUES (?,?,?,?,?)", `m-${i}`, NOW.toISOString(), '2026-11-27', 'athlete', 'hi');
  assert.equal((await msg(d2)).error, 'limit');
  for (const env of [{ COACH_CHAT: 'off' }, { COACH_CHAT: undefined }, { ANTHROPIC_API_KEY: undefined }]) {
    calls.length = 0; const o = makeDO(env); await seed(o);
    assert.deepEqual(await msg(o), { ok: false, error: 'chat_off' }); assert.equal(calls.length, 0);
  }
  assert.equal((await post(d2, 'coach_chat', { message: '' })).ok, false);
});

test('history GET (limit, order) and DELETE; 90-day retention pruned on write; wipe removes chat', async () => {
  const d = makeDO(); await seed(d); mockModel(toolInput({ proposals: [] }));
  d.db.run("INSERT INTO coach_chat (msg_id, at, day, role, text) VALUES ('m-old', ?, '2026-08-01', 'athlete', 'old')", '2026-08-01T10:00:00.000Z');
  d.db.run("INSERT INTO coach_chat (msg_id, at, day, role, text) VALUES ('m-new', ?, '2026-10-01', 'athlete', 'recent')", '2026-10-01T10:00:00.000Z');
  await msg(d, 'one'); await msg(d, 'two');
  assert.equal(d.db.one("SELECT COUNT(*) AS n FROM coach_chat WHERE msg_id='m-old'").n, 0, 'older than 90 days pruned');
  const h = await get(d, '?limit=3');
  assert.equal(h.messages.length, 3); assert.equal(h.messages[2].role, 'coach'); assert.ok(h.messages[0].at <= h.messages[2].at);
  assert.equal((await get(d)).messages.length, 5);
  assert.deepEqual(await post(d, 'coach_chat', null, 'DELETE'), { ok: true });
  assert.equal((await get(d)).messages.length, 0);
  await msg(d, 'again');
  const r = await d.fetch(new Request('https://athlete/admin/wipe', { method: 'POST' }));
  assert.equal(r.status, 200);
  assert.equal(d.db.one('SELECT COUNT(*) AS n FROM coach_chat').n, 0);
});

test('prompt: no GPS or names, resolves weekday dates, small, types match the validator', async () => {
  const d = makeDO(); await seed(d); calls.length = 0; mockModel(toolInput({ proposals: [] }));
  await msg(d, 'can I swap Saturday to Sunday?', { context: { tab: 'coach' } });
  const b = calls[0].body, all = b.system + JSON.stringify(b.messages);
  assert.ok(all.length / 4 < 2500, `prompt ~${Math.round(all.length / 4)} tokens`);
  assert.doesNotMatch(all, /polyline|latlng|"lat"|"lon"|gps|Zwift session/i);
  const sys = systemPrompt('2026-12-01');
  assert.match(sys, /Today is Tue 2026-12-01/);
  assert.match(sys, /Thu 2026-12-03/); assert.match(sys, /Sun 2026-12-06/); assert.match(sys, /Thu 2026-12-10/);
  assert.match(b.messages.at(-1).content, /"today":"2026-11-27"/);
  assert.match(b.messages.at(-1).content, /"week":\[/, 'this week comes from the engine model');
  assert.match(b.messages.at(-1).content, /screen coach/);
  // every type has a shape line, is a feedback type, and a sample passes the shared validator
  const samples = { feel: { date: '2026-11-27', value: 3 }, rpe: { activity: 1, value: 2 }, sick: { date: '2026-11-27', value: 'neck' }, well: { date: '2026-11-27' },
    avail: { date: '2026-11-27', minutes: 45 }, event: { date: '2027-05-01', name: 'Race', priority: 'A', sport: 'road' }, block: { from: '2026-12-03', to: '2026-12-05' },
    week_easy: { monday: '2026-12-07' }, long_day: { weekday: 7 }, hours_week: { hours: 6 }, move: { from: '2026-12-05', to: '2026-12-06' }, skip: { date: '2026-12-03' }, note: { date: '2026-11-27', text: 'x' } };
  for (const t of CHAT_TYPES) { assert.ok(SHAPES[t], t); assert.ok(cleanFeedback({ id: `t-${t}`, type: t, ...samples[t] }), `sample for ${t} must validate`); }
});

test('apply of a delete proposal removes an open block via value null', async () => {
  const d = makeDO(); await seed(d);
  await d.ingestFeedback({ entries: [{ id: 'block-x', type: 'block', created: '2026-11-26T08:00:00Z', from: '2026-12-03', to: '2026-12-05', reason: 'travel' }] });
  mockModel(toolInput({ proposals: [{ label: 'Cancel block', entries: [{ id: 'block-x', type: 'block', value: null }] }] }));
  const r = await msg(d, 'cancel my trip');
  assert.equal(r.proposals[0].entries[0].value, null);
  await post(d, 'coach_chat_apply', { msg_id: r.msg_id, proposal_ids: ['p1'] });
  assert.equal(JSON.parse(d.db.one("SELECT json FROM coach_feedback WHERE id='block-x'").json).value, null);
});

// ── consent (B106) ──
const consent = (d, body) => d.fetch(new Request('https://athlete/ingest/consent', { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : null })).then((r) => r.json());
const accountDO = () => { const d = makeDO(); d.kvPut('athlete_key', 'u-abcdef123456'); return d; };

test('consent: an account without consent gets 428 and no call to Anthropic; granting opens it, withdrawing closes it', async () => {
  const d = accountDO(); await seed(d); calls.length = 0;
  mockModel(toolInput());
  const res = await coachChatRoute(d, new Request('https://athlete/ingest/coach_chat', { method: 'POST', body: JSON.stringify({ message: 'hi' }) }), new URL('https://athlete/ingest/coach_chat'), { cleanFeedback }, NOW);
  assert.equal(res.status, 428);
  assert.equal((await res.json()).error, 'consent_required');
  assert.equal(calls.length, 0);
  let c = await consent(d, { kind: 'ai_coach_anthropic', granted: true, version: '2026-12-15', client: 'web' });
  assert.equal(c.consents.ai_coach_anthropic.current, true);
  assert.equal(c.consents.ai_coach_anthropic.client, 'web');
  assert.equal((await msg(d)).ok, true);
  assert.equal(calls.length, 1);
  c = await consent(d, { kind: 'ai_coach_anthropic', granted: false });
  assert.equal(c.consents.ai_coach_anthropic.granted, false);
  assert.equal((await coachChatRoute(d, new Request('https://x', { method: 'POST', body: JSON.stringify({ message: 'hi' }) }), new URL('https://athlete/ingest/coach_chat'), { cleanFeedback }, NOW)).status, 428);
  assert.equal(calls.length, 1);
  assert.equal(d.db.all('SELECT * FROM consents').length, 2);       // append-only log
});

test('consent: an older text version is not current; bad input is refused', async () => {
  const d = accountDO();
  const c = await consent(d, { kind: 'ai_coach_anthropic', granted: true, version: '2026-01-01' });
  assert.equal(c.consents.ai_coach_anthropic.granted, true);
  assert.equal(c.consents.ai_coach_anthropic.current, false);
  assert.equal(c.consents.health_data, null);
  for (const bad of [{ kind: 'x', granted: true }, { kind: 'health_data', granted: 'yes' }, { kind: 'health_data', granted: true, version: 'v1' }])
    assert.equal((await d.fetch(new Request('https://athlete/ingest/consent', { method: 'POST', body: JSON.stringify(bad) }))).status, 400);
  assert.equal((await consent(d, { kind: 'health_data', granted: true })).consents.health_data.current, true);
});

test('consent: the owner athlete keeps working; its earlier use is logged once as legacy', async () => {
  const d = makeDO(); await seed(d); mockModel(toolInput());
  assert.equal((await msg(d)).ok, true);
  assert.equal((await msg(d)).ok, true);
  const rows = d.db.all('SELECT kind, version, client FROM consents');
  assert.deepEqual(rows.map((r) => [r.kind, r.version, r.client]), [['ai_coach_anthropic', 'legacy', 'server']]);
  assert.equal((await consent(d)).consents.ai_coach_anthropic.current, true);
});
