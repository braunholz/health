// Weekly review (B21): Monday trigger once per week, skips (no data, cap, chat off), stored with kind review, proposals validated + applicable, admin trigger.
// Mocked fetch (no network, no key), in-memory SQLite, synthetic fixture (tests/fixtures/coach.json).  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO, cleanFeedback } = await import('../src/athlete_do.js');
const { coachChatRoute, coachUsage } = await import('../src/coach_chat.js');
const { weeklyReview, REVIEW_TOOL } = await import('../src/coach_review.js');
const FIXTURE = readFileSync(fileURLToPath(new URL('../../tests/fixtures/coach.json', import.meta.url)), 'utf8');
const NOW = new Date('2026-11-27T10:00:00Z');
const MON = new Date('2026-11-23T06:30:00Z');       // Monday 07:30 Berlin; last week (16-22 Nov) has activities in the fixture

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
function mockModel(input) {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'review', input }], usage: { input_tokens: 3000, output_tokens: 300 } }), { status: 200 });
  };
}
const review = (over = {}) => ({ headline: 'Solid week: both key rides done, sleep a bit short.', what_went_well: ['Threshold ride hit the target', 'Easy days stayed easy', 'third (dropped)'],
  watch: ['Sleep averaged under 7 h'], next_week: ['Keep Tuesday easy', 'Long ride Saturday'], proposals: [
    { label: 'Easy week', detail: 'Recovery week from 30 Nov', entries: [{ type: 'week_easy', value: { monday: '2026-11-30' } }] },
    { label: 'Bad one', entries: [{ type: 'block', value: { from: 'nonsense' } }] },
    { label: 'Third (dropped)', entries: [{ type: 'skip', value: { date: '2026-11-25' } }] }], ...over });
const deps = { cleanFeedback };
const hist = (d) => coachChatRoute(d, new Request('https://athlete/ingest/coach_chat'), new URL('https://athlete/ingest/coach_chat'), deps, MON).then((r) => r.json());

test('Monday after 06:00 local stores one review with kind, once per week; before 06:00 and other days skip', async () => {
  const d = makeDO(); await seed(d); calls.length = 0; mockModel(review());
  assert.equal((await weeklyReview(d, deps, new Date('2026-11-23T04:30:00Z'))).status, 'skipped:not_monday_morning', '05:30 Berlin');
  assert.equal((await weeklyReview(d, deps, new Date('2026-11-24T08:00:00Z'))).status, 'skipped:not_monday_morning', 'Tuesday');
  assert.equal(calls.length, 0);
  const r = await weeklyReview(d, deps, MON);
  assert.equal(r.status, 'stored'); assert.equal(calls.length, 1);
  assert.equal(calls[0].body.tools[0].name, 'review'); assert.deepEqual(calls[0].body.tool_choice, { type: 'auto' });
  assert.deepEqual(calls[0].body.tools[0], REVIEW_TOOL);
  assert.match(calls[0].body.messages[0].content, /"last_week":\{"monday":"2026-11-16"/);
  assert.equal((await weeklyReview(d, deps, new Date('2026-11-23T11:00:00Z'))).status, 'skipped:done_this_week');
  assert.equal(calls.length, 1, 'once per week');
  const h = (await hist(d)).messages;
  assert.equal(h.length, 1); assert.equal(h[0].kind, 'review'); assert.equal(h[0].role, 'coach');
  assert.equal(h[0].review.headline, 'Solid week: both key rides done, sleep a bit short.');
  assert.equal(h[0].review.what_went_well.length, 2); assert.deepEqual(h[0].review.next_week, ['Keep Tuesday easy', 'Long ride Saturday']);
  assert.match(h[0].text, /^Solid week/);
  const row = d.db.one('SELECT kind, tokens_in, tokens_out FROM coach_chat'); assert.deepEqual({ ...row }, { kind: 'review', tokens_in: 3000, tokens_out: 300 });
  assert.equal(coachUsage(d).months[0].replies, 1, 'counts toward usage');
});

test('proposals are validated (bad and surplus dropped) and apply through the normal route', async () => {
  const d = makeDO(); await seed(d); mockModel(review());
  const r = await weeklyReview(d, deps, MON); assert.equal(r.proposals, 1);
  const m = (await hist(d)).messages[0];
  assert.equal(m.proposals.length, 1); assert.equal(m.proposals[0].entries[0].type, 'week_easy');
  const a = await coachChatRoute(d, new Request('https://athlete/ingest/coach_chat_apply', { method: 'POST', body: JSON.stringify({ msg_id: m.msg_id, proposal_ids: ['p1'] }) }), new URL('https://athlete/ingest/coach_chat_apply'), deps, MON).then((x) => x.json());
  assert.equal(a.ok, true); assert.deepEqual(a.applied, ['p1']);
  assert.equal(d.db.all("SELECT id FROM coach_feedback WHERE type='week_easy'").length, 1);
});

test('no data last week -> skipped (final for the week, no call); monthly cap -> skipped; chat off -> skipped', async () => {
  const d = makeDO(); await seed(d); calls.length = 0; mockModel(review());
  const mon2 = new Date('2026-11-30T06:30:00Z');       // last week 23-29 Nov: no activity, no health, no notes
  assert.equal((await weeklyReview(d, deps, mon2)).status, 'skipped:no_data');
  assert.equal(d.kvGet('review_week'), '2026-11-30'); assert.equal(calls.length, 0);
  const c = makeDO({ COACH_MONTHLY_TOKENS: '1000' }); await seed(c);
  c.db.run("INSERT INTO coach_chat (msg_id, at, day, role, text, tokens_in, tokens_out) VALUES ('x', ?, '2026-11-02', 'coach', 'hi', 900, 200)", '2026-11-02T10:00:00.000Z');
  assert.equal((await weeklyReview(c, deps, MON)).status, 'skipped:limit'); assert.equal(calls.length, 0);
  const o = makeDO({ COACH_CHAT: 'off' }); await seed(o);
  assert.equal((await weeklyReview(o, deps, MON)).status, 'skipped:chat_off');
  assert.equal(d.db.all('SELECT * FROM coach_chat').length, 0);
});

test('a failed model call stores nothing and retries on the next run', async () => {
  const d = makeDO(); await seed(d);
  globalThis.fetch = async () => new Response('{}', { status: 400 });
  assert.equal((await weeklyReview(d, deps, MON)).status, 'unavailable');
  assert.equal(d.kvGet('review_week'), null);
  mockModel(review());
  assert.equal((await weeklyReview(d, deps, new Date('2026-11-23T07:30:00Z'))).status, 'stored');
});

test('admin trigger: /admin/coach_review?now= ignores the Monday rule and the weekly marker', async () => {
  const d = makeDO(); await seed(d); mockModel(review());
  const go = (now) => d.fetch(new Request(`https://athlete/admin/coach_review?athlete=x&now=${now}`, { method: 'POST' })).then((r) => r.json());
  const a = await go('2026-11-25T12:00:00Z');          // a Wednesday: this week's Monday is 23 Nov, last week 16 Nov
  assert.equal(a.ok, true); assert.equal(a.status, 'stored');
  const b = await go('2026-11-25T12:05:00Z'); assert.equal(b.status, 'stored', 'forced: not limited to once a week');
  assert.equal(d.kvGet('review_week'), null, 'force does not use up the weekly slot');
  assert.equal((await d.fetch(new Request('https://athlete/admin/coach_review?now=garbage', { method: 'POST' }))).status, 400);
});
