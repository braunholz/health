// Now message (B110): CoachEngine.now on SYNTHETIC contexts and models (no real data) at fixed local times.
// Every branch of the priority order, the refresh boundary (until), German, durations as "40 min" / "1 h 05",
// and model.nowCtx from synthetic sleep times, training start times, sickness, a race and a finished session.
//   TZ=Europe/Berlin node tests/test_coach_now.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const FIX = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
const TODAY = '2026-11-24';                       // a Tuesday with a key session (threshold) in the fixture plan
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// a synthetic context, the way model.nowCtx carries it
const X = (o = {}) => ({ date: TODAY, lang: 'en', state: 'session', name: 'Threshold 3×12 min', minutes: 75, key: true, start: '17:30',
  doneAt: null, holdBack: null, bed: '22:45', wake: '06:30', tomorrow: { state: 'session', name: 'Endurance', minutes: 120, key: false, start: '09:00' }, ...o });
const at = (x, hm, o) => { const r = E.now(x, `${x.date || TODAY}T${hm}`, o); if (process.env.SHOW && r) console.log(hm.padEnd(6), JSON.stringify(r)); return r; };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
// copy rules: one short line, no emoji, no prime for minutes, no medical words, durations as "40 min" / "1 h 05"
const rules = (r, label) => {
  assert.ok(r && typeof r.text === 'string' && r.text.length > 0 && r.text.length <= 110, `${label}: ${r && r.text}`);
  assert.ok(!/′|\p{Extended_Pictographic}/u.test(r.text), `${label}: ${r.text}`);
  assert.ok(!/diagnos|disease|infection|fever/i.test(r.text), `${label}: ${r.text}`);
  assert.ok(!/\d+h\b|\d+ ?mins?\b(?!.)|\d:\d\d h/.test(r.text), `${label}: duration format: ${r.text}`);
  assert.match(r.until, /^\d{2}:\d{2}$/, `${label}: until ${r.until}`);
  assert.ok(typeof r.kind === 'string' && r.kind, label);
};

test('session later today: plan, prepare (meal 2–3 h before), kit ready, still time, too late', () => {
  const x = X();
  let r = at(x, '08:00'); rules(r, 'plan');
  assert.deepEqual([r.kind, r.text, r.until], ['plan', 'Today: Threshold 3×12 min · 1 h 15 · usually around 17:30.', '14:30']);
  r = at(x, '15:00'); rules(r, 'prepare');
  assert.deepEqual([r.kind, r.text, r.until], ['prepare', 'Threshold 3×12 min in about 3 h: eat a proper meal now, then only a light snack.', '16:30']);
  r = at(x, '17:00'); rules(r, 'soon');
  assert.deepEqual([r.kind, r.text, r.until], ['prepare', 'Threshold 3×12 min soon: snack, bottles and kit ready.', '18:15']);
  r = at(x, '18:30'); rules(r, 'late');      // done 2 h before bed: 22:45 − 2 h − 1 h 15 = 19:30
  assert.deepEqual([r.kind, r.text, r.until], ['late', 'Still time for Threshold 3×12 min: start by 19:30.', '19:30']);
  r = at(x, '20:00'); rules(r, 'skip');
  assert.deepEqual([r.kind, r.text, r.until], ['skip', 'Too late for Threshold 3×12 min today: let it go and rest well.', '21:45']);
});

test('easy short session: a light snack is enough; no usual start: morning line until noon', () => {
  const x = X({ name: 'Recovery spin', minutes: 40, key: false });
  assert.equal(at(x, '15:30').text, 'Recovery spin in about 2 h: a light snack beforehand is enough.');
  assert.equal(at(x, '17:00').text, 'Recovery spin soon: bottle and kit ready.');
  const y = X({ start: null, name: 'Endurance', minutes: 65, key: false });
  let r = at(y, '07:30'); rules(r, 'no start');
  assert.deepEqual([r.kind, r.text, r.until], ['plan', 'Today: Endurance · 1 h 05. A light snack beforehand is enough.', '12:00']);
  r = at(X({ start: null }), '09:00');
  assert.equal(r.text, 'Today: Threshold 3×12 min · 1 h 15. Eat a proper meal 2–3 h before you start.');
  r = at(y, '13:00');
  assert.deepEqual([r.kind, r.text], ['late', 'Still time for Endurance: start by 19:30.']);
});

test('session done: refuel in the first hour, then an easy evening', () => {
  const x = X({ state: 'done', doneAt: '12:40' });
  let r = at(x, '13:00'); rules(r, 'refuel');
  assert.deepEqual([r.kind, r.text, r.until], ['refuel', 'Done for today: refuel within the hour, carbs and protein.', '13:40']);
  r = at(x, '14:00'); rules(r, 'recover');
  assert.deepEqual([r.kind, r.text, r.until], ['recover', 'Done for today: easy evening, eat well and get to bed on time.', '21:45']);
  assert.equal(at(X({ state: 'done', doneAt: null }), '10:00').kind, 'recover');
});

test('rest day, with and without a session tomorrow', () => {
  let r = at(X({ state: 'rest', name: null, minutes: null, key: false }), '10:00'); rules(r, 'rest');
  assert.deepEqual([r.kind, r.text], ['rest', 'Rest day: take it easy. Tomorrow: Endurance · 2 h.']);
  r = at(X({ state: 'rest', name: null, minutes: null, tomorrow: { state: 'rest' } }), '10:00');
  assert.equal(r.text, 'Rest day: take it easy, sleep is training too.');
});

test('evening: wind down with the bedtime from sleep data and tomorrow; without sleep data no time is named', () => {
  let r = at(X(), '22:00'); rules(r, 'wind');
  assert.deepEqual([r.kind, r.text, r.until], ['winddown', 'Time to wind down: bed around 22:45. Tomorrow: Endurance · 2 h.', '22:45']);
  r = at(X({ bed: null, wake: null }), '22:00');
  assert.deepEqual([r.kind, r.text, r.until], ['winddown', 'Time to wind down for the night. Tomorrow: Endurance · 2 h.', '23:00']);
  r = at(X({ tomorrow: { state: 'rest' } }), '22:00');
  assert.equal(r.text, 'Time to wind down: bed around 22:45. Tomorrow is a rest day.');
});

test('night: bedtime is overdue, then time to sleep after midnight with what is up next', () => {
  let r = at(X(), '23:10'); rules(r, 'overdue');
  assert.deepEqual([r.kind, r.text, r.until], ['sleep', 'Bedtime is overdue: time to sleep. Tomorrow: Endurance · 2 h.', '05:30']);
  r = at(X({ bed: null, wake: null }), '23:30');
  assert.equal(r.text, "It's late: time to sleep. Tomorrow: Endurance · 2 h.");
  // the model of the day before, after midnight: tomorrow's session is up next
  r = E.now(X(), `${add(TODAY, 1)}T01:15`); rules(r, 'after midnight');
  assert.equal(r.text, 'Bedtime is overdue: time to sleep. Up next: Endurance · 2 h.');
  // a model built for the new day, after midnight
  r = at(X({ bed: null, wake: null }), '02:00');
  assert.equal(r.text, 'Time to sleep. Up next: Threshold 3×12 min · 1 h 15.');
  // a late bedtime (00:15): still winding down just before midnight
  r = at(X({ bed: '00:15' }), '23:50');
  assert.deepEqual([r.kind, r.until], ['winddown', '00:15']);
  assert.equal(at(X({ bed: '00:15' }), '00:20').kind, 'sleep');
});

test('held back: sick means rest, a cold an easy spin at most, low readiness or feeling off no push', () => {
  let r = at(X({ holdBack: 'sick' }), '10:00'); rules(r, 'sick');
  assert.deepEqual([r.kind, r.text], ['rest', 'You reported being sick: rest today, no training.']);
  assert.equal(at(X({ holdBack: 'mild' }), '10:00').text, 'You reported a cold: rest, or an easy spin at most.');
  r = at(X({ holdBack: 'easy' }), '08:00');
  assert.equal(r.text, 'Today: Threshold 3×12 min · 1 h 15 · usually around 17:30. Keep it easy.');
  r = at(X({ holdBack: 'easy' }), '18:45');
  assert.deepEqual([r.kind, r.text], ['late', 'No pressure today: keep Threshold 3×12 min easy, or let it go.']);
  assert.ok(!/Still time/.test(r.text));
  // sleep still wins at night
  assert.equal(at(X({ holdBack: 'sick' }), '23:30').kind, 'sleep');
});

test('race day', () => {
  const r = at(X({ state: 'race', name: 'Test Gran Fondo', minutes: 240, key: false }), '07:00'); rules(r, 'race');
  assert.deepEqual([r.kind, r.text], ['race', 'Race day: Test Gran Fondo. Familiar food, kit checked, start steady.']);
  assert.equal(at(X({ tomorrow: { state: 'race', name: 'Test Gran Fondo' } }), '22:10').text,
    'Time to wind down: bed around 22:45. Tomorrow: race day, Test Gran Fondo.');
});

test('the day after the model day uses tomorrow; other days and missing input give null', () => {
  let r = E.now(X(), `${add(TODAY, 1)}T05:45`);
  assert.deepEqual([r.kind, r.text, r.until], ['plan', 'Today: Endurance · 2 h · usually around 09:00.', '06:00']);
  r = E.now(X(), `${add(TODAY, 1)}T08:30`);
  assert.deepEqual([r.kind, r.text], ['prepare', 'Endurance soon: snack, bottles and kit ready.']);
  assert.equal(E.now(X(), `${add(TODAY, 2)}T08:00`), null);
  assert.equal(E.now(X(), `${add(TODAY, -1)}T08:00`), null);
  assert.equal(E.now({}, `${TODAY}T08:00`), null);
  assert.equal(E.now(X(), 'not a time'), null);
  // a Date works too (local clock); the JSON entry point for the app
  assert.equal(E.now(X(), new Date(2026, 10, 24, 8, 0)).kind, 'plan');
  assert.deepEqual(JSON.parse(E.nowJSON(JSON.stringify({ nowCtx: X() }), `${TODAY}T20:00`, '{}')).kind, 'skip');
});

test('German: every branch translated, times and durations kept', () => {
  const cases = [[X(), '08:00'], [X(), '15:00'], [X(), '17:00'], [X(), '18:30'], [X(), '20:00'], [X({ name: 'Recovery spin', minutes: 40, key: false }), '15:30'],
    [X({ name: 'Recovery spin', minutes: 40, key: false }), '17:00'], [X({ start: null }), '09:00'], [X({ start: null, minutes: 40, key: false }), '09:00'],
    [X({ state: 'done', doneAt: '12:40' }), '13:00'], [X({ state: 'done' }), '14:00'], [X({ state: 'rest', name: null }), '10:00'],
    [X({ state: 'rest', name: null, tomorrow: { state: 'rest' } }), '10:00'], [X(), '22:00'], [X({ bed: null }), '22:00'], [X({ tomorrow: { state: 'rest' } }), '22:00'],
    [X(), '23:10'], [X({ bed: null }), '23:30'], [X({ bed: null, wake: null }), '02:00'], [X({ holdBack: 'sick' }), '10:00'], [X({ holdBack: 'mild' }), '10:00'],
    [X({ holdBack: 'easy' }), '08:00'], [X({ holdBack: 'easy' }), '18:45'], [X({ state: 'race', name: 'Test Gran Fondo' }), '07:00'],
    [X({ tomorrow: { state: 'race', name: 'Test Gran Fondo' } }), '22:10'], [X({ state: 'rest', tomorrow: { state: 'rest' } }), '01:00']];
  const before = new Set(E.de.missing());
  for (const [x, t] of cases) {
    const en = at(x, t), de = at(x, t, { lang: 'de' });
    rules(de, `de ${t}`);
    assert.notEqual(de.text, en.text, `untranslated: ${en.text}`);
    assert.equal(de.kind, en.kind); assert.equal(de.until, en.until);
    for (const tok of en.text.match(/\d{2}:\d{2}|\d+ h \d{2}|\d+ min|\d+ h\b/g) || []) assert.ok(de.text.includes(tok), `${tok} missing in: ${de.text}`);
  }
  const miss = [...E.de.missing()].filter(m => !before.has(m));
  assert.equal(miss.length, 0, 'no German for: ' + miss.join(' | '));
  assert.equal(at(X(), '22:00', { lang: 'de' }).text, 'Zeit, runterzufahren: ins Bett gegen 22:45. Morgen: Endurance · 2 h.');
  assert.equal(at(X(), '18:30', { lang: 'de' }).text, 'Noch Zeit für Threshold 3×12 min: Start bis 19:30.');
  // the language of the context when no option is given
  assert.equal(at(X({ lang: 'de' }), '23:10').text, 'Deine Schlafenszeit ist vorbei: Zeit zu schlafen. Morgen: Endurance · 2 h.');
});

// ── model.nowCtx from synthetic data ──
const nights = (n, onset, wake, sleep) => Array.from({ length: n }, (_, i) => ({ date: add(TODAY, -i), onset, wake, sleep, hrv: 60, rhr: 50 }));
const tueRide = (k, hm) => ({ ...FIX.activities[FIX.activities.length - 1], id: 8800000 + k, name: `Synthetic ride ${k}`, date: add(TODAY, -7 * k), start: `${add(TODAY, -7 * k)}T${hm}` });
const run = ({ health = FIX.health, activities = FIX.activities, feedback = [], events, lang, day = TODAY } = {}) =>
  E.model({ ...FIX, _fmtPin: true, health, activities, feedback: [...(FIX.feedback || []), ...feedback], ...(events ? { events } : {}) }, day, lang ? { lang } : undefined);

test('model.nowCtx: today, tomorrow, usual start on this weekday, bedtime from wake time and sleep need', () => {
  const acts = [...FIX.activities.filter(a => a.date < add(TODAY, -60)), tueRide(1, '18:05'), tueRide(2, '17:50'), tueRide(3, '18:20'), tueRide(4, '18:00')];
  const M = run({ health: [...FIX.health.filter(h => h.date < add(TODAY, -14)), ...nights(14, -50, 395, 7.5)].sort((a, b) => a.date.localeCompare(b.date)), activities: acts });
  const x = M.nowCtx;
  assert.equal(x.date, TODAY); assert.equal(x.lang, 'en');
  assert.equal(x.state, 'session'); assert.ok(x.name && x.minutes > 0, JSON.stringify(x));
  assert.equal(x.start, '18:00');                                       // median of the Tuesday starts, to 15 min
  assert.equal(x.wake, '06:30');                                        // 06:35 to 15 min
  assert.match(x.bed, /^(2[0-3]|00):[0-5]\d$/);
  const need = M.scores && M.scores.sleep && M.scores.sleep.need;
  if (need) {                                                           // wake − need − 15 min
    const b = (390 + 1440 - Math.round(need * 60) - 15), r = Math.round(b / 15) * 15;
    assert.equal(x.bed, `${String(Math.floor(r / 60) % 24).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}`);
  } else assert.equal(x.bed, '23:15');                                  // median onset −50 → 23:10, to 15 min
  assert.ok(x.tomorrow && ['session', 'rest', 'race'].includes(x.tomorrow.state));
  const r = E.now(M, `${TODAY}T15:30`); rules(r, 'model');
  assert.equal(r.kind, 'prepare');
});

test('model.nowCtx: no sleep times → no bedtime; sick feedback → held back', () => {
  const M = run({ feedback: [{ id: 's1', type: 'sick', created: TODAY + 'T07:00:00Z', date: TODAY, value: 'body' }] });
  assert.equal(M.nowCtx.bed, null);
  assert.equal(M.nowCtx.holdBack, 'sick');
  assert.equal(E.now(M, `${TODAY}T11:00`).text, 'You reported being sick: rest today, no training.');
  const F = run({ feedback: [{ id: 'f1', type: 'feel', created: TODAY + 'T06:00:00Z', date: TODAY, value: 1, tags: [] }] });
  assert.equal(F.nowCtx.holdBack, 'easy');
});

test('model.nowCtx: finished session today, race day, German model', () => {
  const done = { ...FIX.activities[FIX.activities.length - 1], id: 8899999, name: 'Synthetic ride today', date: TODAY, start: `${TODAY}T07:10`, mt: 3600 };
  const D = run({ activities: [...FIX.activities, done] });
  assert.equal(D.nowCtx.state, 'done'); assert.equal(D.nowCtx.doneAt, '08:10');
  assert.equal(E.now(D, `${TODAY}T08:30`).kind, 'refuel');
  const ev = { id: 'r1', name: 'Test Gran Fondo', date: TODAY, priority: 'A', sport: 'granfondo', duration_h: 4 };
  const R = run({ feedback: [{ id: 'ev-r1', type: 'event', created: '2026-11-01T10:00:00Z', ...ev, id: 'ev-r1' }], events: [ev] });
  assert.equal(R.nowCtx.state, 'race'); assert.equal(R.nowCtx.name, 'Test Gran Fondo');
  assert.equal(E.now(R, `${TODAY}T07:00`).text, 'Race day: Test Gran Fondo. Familiar food, kit checked, start steady.');
  const G = run({ lang: 'de' });
  assert.equal(G.nowCtx.lang, 'de'); assert.equal(G.nowCtx.state, 'session');
  const t = E.now(G, `${TODAY}T20:30`);
  assert.ok(/^(Zu spät für|Noch Zeit für)/.test(t.text), t.text);
  assert.ok(t.text.includes(G.nowCtx.name), t.text);                    // the German session name, kept as it is
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 4).join('\n     ')); }
}
if (failed) process.exit(1);
console.log('now message: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
