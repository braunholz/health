// Season plan inputs (B59): block, week_easy, long_day, hours_week, move, skip. The Worker stores them cleaned,
// with the same rules as the Mac inbox (load_model.clean_plan); the coach export keeps the persistent ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function makeDO() {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { databaseSize: 0, exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  return new AthleteDO(ctx, { ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin' });
}
const C = '2026-11-30T08:00:00Z';
const CASES = [
  { id: 'b1', type: 'block', created: C, from: '2026-12-12', to: '2026-12-27', reason: 'holiday', date: '2020-01-01' },
  { id: 'b2', type: 'block', created: C, from: '2026-12-12', to: '2026-12-12', reason: 'beach' },     // unknown reason → other
  { id: 'b3', type: 'block', created: C, from: '2026-12-12', to: '2027-03-01' },                      // > 60 days: dropped
  { id: 'b4', type: 'block', created: C, from: '2026-12-12', to: '2026-12-01' },                      // reversed: dropped
  { id: 'e1', type: 'week_easy', created: C, monday: '2026-12-07' },
  { id: 'e2', type: 'week_easy', created: C, monday: '2026-02-30' },                                  // not a date: dropped
  { id: 'l1', type: 'long_day', created: C, weekday: 7 },
  { id: 'l2', type: 'long_day', created: C, weekday: null },
  { id: 'l3', type: 'long_day', created: C, weekday: 8 },                                             // dropped
  { id: 'h1', type: 'hours_week', created: C, hours: '6.3' },                                          // default, quarter hours
  { id: 'h2', type: 'hours_week', created: C, monday: '2026-12-14', hours: 5 },
  { id: 'h3', type: 'hours_week', created: C, hours: 41 },                                            // dropped
  { id: 'm1', type: 'move', created: C, from: '2026-12-15', to: '2026-12-13' },
  { id: 'm2', type: 'move', created: C, from: '2026-12-15', to: '2026-12-15' },                       // dropped
  { id: 's1', type: 'skip', created: C, date: '2026-12-10' },
  { id: 's2', type: 'skip', created: C },                                                            // dropped
  { id: 'x1', type: 'block', created: C, value: null },                                               // delete marker
];

test('plan feedback: cleaned and stored, junk dropped', async () => {
  const d = makeDO();
  const r = await d.ingestFeedback({ entries: CASES });
  const b = await r.json();
  assert.equal(r.status, 200);
  const rows = Object.fromEntries(d.db.all('SELECT id, type, date, json FROM coach_feedback').map(x => [x.id, { ...x, j: JSON.parse(x.json) }]));
  assert.deepEqual(Object.keys(rows).sort(), ['b1', 'b2', 'e1', 'h1', 'h2', 'l1', 'l2', 'm1', 's1', 'x1']);
  assert.equal(b.entries, 10);
  assert.deepEqual(rows.b1.j, { id: 'b1', type: 'block', created: C, from: '2026-12-12', to: '2026-12-27', date: '2026-12-27', reason: 'holiday' });
  assert.equal(rows.b1.date, '2026-12-27', 'a block is kept while it matters (date = last day)');
  assert.equal(rows.b2.j.reason, 'other');
  assert.equal(rows.h1.j.hours, 6.25); assert.equal(rows.h1.date, null);
  assert.equal(rows.h2.date, '2026-12-14');
  assert.equal(rows.l2.j.weekday, null);
  assert.equal(rows.m1.date, '2026-12-15', 'a move is kept until the later of its two days');
  assert.equal(rows.s1.date, '2026-12-10');
  assert.deepEqual(rows.x1.j, { id: 'x1', type: 'block', created: C, value: null });
});

test('plan feedback: the Mac inbox (load_model.clean_plan) cleans exactly like the Worker', async () => {
  const d = makeDO();
  await d.ingestFeedback({ entries: CASES });
  const js = Object.fromEntries(d.db.all('SELECT id, json FROM coach_feedback').map(x => [x.id, JSON.parse(x.json)]));
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from load_model import clean_plan
out = {}
for e in json.loads(sys.stdin.read()):
    r = clean_plan(e)
    if r is not None:
        out[e["id"]] = r
print(json.dumps(out))`], { input: JSON.stringify(CASES), cwd: ROOT }).toString());
  assert.deepEqual(Object.keys(py).sort(), Object.keys(js).sort());
  for (const k of Object.keys(js)) assert.deepEqual(py[k], js[k], k);
});

// Focus (B62): 'focus' takes one of three values; 'modules' keeps only {id: boolean}; null resets to the preset.
const FOCUS_CASES = [
  { id: 'focus', type: 'focus', created: C, value: 'fitness' },
  { id: 'f2', type: 'focus', created: C, value: 'wellness' },                                          // dropped
  { id: 'modules', type: 'modules', created: C, date: '2026-12-01', modules: { loadChart: false, fuel: true, 'x-y': true, today: 'no' } },
  { id: 'mo2', type: 'modules', created: C, modules: 'fuel' },                                        // dropped
  { id: 'mo3', type: 'modules', created: C, value: null },
];
test('focus settings: cleaned like the Mac inbox, junk dropped', async () => {
  const d = makeDO();
  const r = await d.ingestFeedback({ entries: FOCUS_CASES });
  assert.equal(r.status, 200);
  const rows = Object.fromEntries(d.db.all('SELECT id, json FROM coach_feedback').map(x => [x.id, JSON.parse(x.json)]));
  assert.deepEqual(Object.keys(rows).sort(), ['focus', 'mo3', 'modules']);
  assert.equal(rows.focus.value, 'fitness');
  assert.deepEqual(rows.modules, { id: 'modules', type: 'modules', created: C, modules: { loadChart: false, fuel: true } });
  assert.deepEqual(rows.mo3, { id: 'mo3', type: 'modules', created: C, value: null });
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from load_model import valid_setting
print(json.dumps([e["id"] for e in json.loads(sys.stdin.read()) if valid_setting(e)]))`], { input: JSON.stringify(FOCUS_CASES), cwd: ROOT }).toString());
  assert.deepEqual(py.sort(), ['focus', 'mo3', 'modules']);
});

// Training style, time-crunched (B80) and recovery rhythm (B81): one known value each, or the entry is dropped.
const STYLE_CASES = [
  { id: 'style', type: 'style', created: C, value: 'polarised' },
  { id: 's2', type: 'style', created: C, value: 'hiit' },                                             // dropped
  { id: 'crunch', type: 'crunch', created: C, value: 'on' },
  { id: 'c2', type: 'crunch', created: C, value: true },                                              // dropped
  { id: 'rhythm', type: 'rhythm', created: C, value: '2+1' },
  { id: 'r2', type: 'rhythm', created: C, value: '4+1' },                                             // dropped (auto only)
];
test('style, crunch and rhythm settings: cleaned like the Mac inbox, junk dropped', async () => {
  const d = makeDO();
  const r = await d.ingestFeedback({ entries: STYLE_CASES });
  assert.equal(r.status, 200);
  const rows = Object.fromEntries(d.db.all('SELECT id, json FROM coach_feedback').map(x => [x.id, JSON.parse(x.json)]));
  assert.deepEqual(Object.keys(rows).sort(), ['crunch', 'rhythm', 'style']);
  assert.deepEqual([rows.style.value, rows.crunch.value, rows.rhythm.value], ['polarised', 'on', '2+1']);
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from load_model import valid_setting
print(json.dumps([e["id"] for e in json.loads(sys.stdin.read()) if valid_setting(e)]))`], { input: JSON.stringify(STYLE_CASES), cwd: ROOT }).toString());
  assert.deepEqual(py.sort(), ['crunch', 'rhythm', 'style']);
});

// Indoor / outdoor per weekday (B82): one entry holds the whole map; unknown days and values are dropped, a non-map drops the entry.
const VENUE_CASES = [
  { id: 'venue', type: 'venue', created: C, date: '2020-01-01', venue: { 1: 'indoor', 2: 'outdoor', 3: 'auto', 8: 'indoor', 4: 'sideways' } },
  { id: 'v2', type: 'venue', created: C, venue: 'indoor' },                                           // dropped
  { id: 'v3', type: 'venue', created: C },                                                           // dropped
];
test('venue setting: cleaned like the Mac inbox, bad days and values dropped, no date kept', async () => {
  const d = makeDO();
  const r = await d.ingestFeedback({ entries: VENUE_CASES });
  assert.equal(r.status, 200);
  const rows = Object.fromEntries(d.db.all('SELECT id, json FROM coach_feedback').map(x => [x.id, JSON.parse(x.json)]));
  assert.deepEqual(Object.keys(rows), ['venue']);
  assert.deepEqual(rows.venue.venue, { 1: 'indoor', 2: 'outdoor', 3: 'auto' });
  assert.equal(rows.venue.date, undefined);
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from load_model import valid_setting, clean_venue
es = json.loads(sys.stdin.read())
print(json.dumps({"ok": [e["id"] for e in es if valid_setting(e)], "days": clean_venue(es[0]["venue"])}))`], { input: JSON.stringify(VENUE_CASES), cwd: ROOT }).toString());
  assert.deepEqual(py.ok, ['venue']);
  assert.deepEqual(py.days, rows.venue.venue);
});

// Strength profile (B92): one entry holds the whole profile; unknown keys and values dropped, a non-object drops the entry,
// value null clears it. Worker, Mac inbox (Python), PHP receiver and the engine clean it the same way.
const STRENGTH_CASES = [
  { id: 'strength', type: 'strength', created: C, date: '2020-01-01', strength: { where: 'both', gym: true, gymDays: [4, 2, 9, 2], equip: ['rower', 'dumbbells', 'sofa'],
    dbMax: 22.3, dbKind: 'adjustable', kbKg: [16, 12, 12.2, 60], minutes: 45, focus: ['bone', 'core', 'fun'], exp: 'pro', skip: ['overhead', 'BAD', 'x', 'goblet_squat'],
    days: [1, 0], extra: 1 } },
  { id: 's2', type: 'strength', created: C, strength: 'gym' },                                       // dropped
  { id: 's3', type: 'strength', created: C },                                                        // dropped
  { id: 's4', type: 'strength', created: C, value: null },                                           // cleared
];
const STRENGTH_WANT = { where: 'both', gym: true, gymDays: [2, 4], equip: ['dumbbells', 'rower'], dbMax: 22.5, dbKind: 'adjustable', kbKg: [12, 16], minutes: 45,
  focus: ['core', 'bone'], exp: 'some', skip: ['overhead', 'goblet_squat'], days: [1] };
test('strength profile: cleaned the same by the Worker, the Mac inbox, the PHP receiver and the engine', async () => {
  const d = makeDO();
  const r = await d.ingestFeedback({ entries: STRENGTH_CASES });
  assert.equal(r.status, 200);
  const rows = Object.fromEntries(d.db.all('SELECT id, json FROM coach_feedback').map(x => [x.id, JSON.parse(x.json)]));
  assert.deepEqual(Object.keys(rows).sort(), ['s4', 'strength']);
  assert.deepEqual(rows.strength.strength, STRENGTH_WANT);
  assert.equal(rows.strength.date, undefined);
  assert.equal(rows.s4.value, null);
  const py = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from load_model import valid_setting, clean_strength
es = json.loads(sys.stdin.read())
print(json.dumps({"ok": [e["id"] for e in es if valid_setting(e)], "p": clean_strength(es[0]["strength"])}))`], { input: JSON.stringify(STRENGTH_CASES), cwd: ROOT }).toString());
  assert.deepEqual(py.ok, ['strength', 's4']);
  assert.deepEqual(py.p, STRENGTH_WANT);
  let php = null;
  try { execFileSync('php', ['-v']); php = true; } catch { php = false; }
  if (php) {
    const out = JSON.parse(execFileSync('php', ['-r', `
$src = file_get_contents(${JSON.stringify(ROOT + 'health_receiver/feedback.php')});
$start = strpos($src, 'function sp_days'); $end = strpos($src, 'function iso_day');
eval(substr($src, $start, $end - $start));
$e = json_decode(stream_get_contents(STDIN), true);
echo json_encode(clean_strength($e[0]['strength']));`], { input: JSON.stringify(STRENGTH_CASES) }).toString());
    assert.deepEqual(out, STRENGTH_WANT);
  }
  const vm = await import('node:vm'), fs = await import('node:fs');
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(ROOT + 'coach_engine.js', 'utf8'), ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.CoachEngine.strength.clean(STRENGTH_CASES[0].strength))), STRENGTH_WANT);
});
