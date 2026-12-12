// Morning brief (B14 v2): model.brief on SYNTHETIC nights (seeded, no real data). Fresh vs stale data, adjusted vs not,
// rest and race day, heart-rate mode, plain terms and German.
//   TZ=Europe/Berlin node tests/test_coach_brief.mjs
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

const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const series = (f, { days = 100, seed = 1, end = TODAY } = {}) => {
  const r = rng(seed), out = [];
  for (let i = days - 1; i >= 0; i--) {
    const v = f(i, r), row = { date: add(end, -i) };
    for (const k in v) if (v[k] != null) row[k] = v[k];
    out.push(row);
  }
  return out;
};
// a steady athlete; the last night sits on the usual values (no noise), so "green" does not depend on the seed
const base = (i, r) => {
  const z = i === 0 ? () => 0 : () => gauss(r);
  return { hrvn: 62 * Math.exp(0.04 * z()), hrv: 66 * Math.exp(0.12 * z()), hrmin: 44 + 1 * z(), rhr: 50 + 1.2 * z(),
           sleep: 7.3 + 0.3 * z(), core: 250 + 10 * z(), deep: 70 + 5 * z(), rem: 95 + 5 * z(), awake: 25 + 3 * z() };
};
const lowHrv = (i, r) => { const o = base(i, r); if (i < 7) o.hrvn *= 0.72; return o; };
const shortNight = (i, r) => { const o = base(i, r); if (i === 0) o.sleep = 6.2; if (i > 0 && i < 7) o.sleep = 6.6; return o; };
const pref = (type, value) => ({ id: `p-${type}`, type, created: '2026-11-01T10:00:00Z', value });
const run = ({ health = series(base), feedback = [], day = TODAY, lang, events } = {}) =>
  E.model({ ...FIX, _fmtPin: true, health, feedback: [...(FIX.feedback || []), ...feedback], ...(events ? { events } : {}) }, day, lang ? { lang } : undefined);
const B = (o) => { const b = run(o).brief; if (process.env.SHOW) console.log(JSON.stringify([b.title, ...b.lines])); return b; };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
// copy rules for every brief: at most 4 lines, short, no emoji, no prime for minutes, no medical words
const rules = (b, label) => {
  assert.ok(b && typeof b.title === 'string' && b.title.length && b.title.length <= 60, `${label}: title ${b && b.title}`);
  assert.ok(Array.isArray(b.lines) && b.lines.length <= 4, `${label}: ${b.lines.length} lines`);
  for (const t of [b.title, ...b.lines]) {
    assert.ok(t.length <= 90, `${label}: too long: ${t}`);
    assert.ok(!/′|\p{Extended_Pictographic}/u.test(t), `${label}: ${t}`);
    assert.ok(!/diagnos|disease|infection|illness detected/i.test(t), `${label}: ${t}`);
  }
};

test('fresh night, green: readiness with its driver, sleep against the need, the session with target and time', () => {
  const b = B();
  rules(b, 'fresh');
  assert.equal(b.fresh, true); assert.equal(b.adjusted, false); assert.equal(b.lastHealth, TODAY);
  assert.match(b.title, /^Ready \d+ · Threshold \d+×\d+ min$/);
  assert.equal(b.lines[0], 'Readiness good: HRV normal');
  assert.match(b.lines[1], /^Sleep \d h( \d[05])? of \d h( \d[05])?$/);
  assert.match(b.lines[2], /^\d+×\d+ min at \d+–\d+ W · (\d h( \d\d)?|\d+ min)$/);
  assert.equal(b.lines.length, 3);
});

test('sleep debt is named only when it is there', () => {
  const b = B({ health: series(shortNight) });
  rules(b, 'debt');
  const sl = b.lines.find((l) => l.startsWith('Sleep'));
  assert.match(sl, /^Sleep 6 h 10 of 7 h( \d[05])? · debt \d\.\d h$/);
});

test('low HRV on a key day: the brief shows the adjusted session and says why', () => {
  const m = run({ health: series(lowHrv) }), b = m.brief;
  rules(b, 'red');
  const d = m.plan.days.find((x) => x.date === TODAY);
  assert.notEqual(d.sess.code, 'THR');
  assert.equal(b.adjusted, true); assert.equal(b.reason, 'HRV low');
  assert.match(b.lines[0], /^Readiness low: HRV low/);
  assert.match(b.lines[b.lines.length - 1], /^Adjusted: easy spin instead of threshold(, moved to (Mon|Tue|Wed|Thu|Fri|Sat|Sun))? · HRV low$/);
  assert.match(b.title, /^Recover \d+ · /);
  assert.ok(!/Threshold/.test(b.title), b.title);
});

test('feeling off counts as the reason when the data is fine', () => {
  const b = B({ feedback: [{ id: 'f1', type: 'feel', created: TODAY + 'T06:00:00Z', date: TODAY, value: 1, tags: [] }] });
  rules(b, 'feel');
  assert.equal(b.lines[0], 'Readiness good: HRV normal');
  assert.equal(b.adjusted, true); assert.equal(b.reason, 'you feel off');
});

test('sick: rest, said plainly', () => {
  const b = B({ feedback: [{ id: 's1', type: 'sick', created: TODAY + 'T07:00:00Z', date: TODAY, value: 'body' }] });
  rules(b, 'sick');
  assert.equal(b.adjusted, true);
  assert.ok(b.lines.includes('Adjusted: rest today · you reported being sick'), JSON.stringify(b.lines));
  assert.match(b.title, /Rest day$/);
});

test('stale data: says since when, no readiness or sleep line, never pretends', () => {
  const b = B({ health: series(base, { end: add(TODAY, -3) }) });
  rules(b, 'stale');
  assert.equal(b.fresh, false); assert.equal(b.lastHealth, add(TODAY, -3));
  assert.equal(b.lines[0], 'No health data since Sat 21 Nov');
  assert.ok(!b.lines.some((l) => /^(Readiness|Sleep)/.test(l)), JSON.stringify(b.lines));
  assert.ok(!/^Ready|^Ease off|^Recover/.test(b.title), b.title);
});

test('last night missing (data until yesterday): one clear line, readiness from what is known', () => {
  const b = B({ health: series(base, { end: add(TODAY, -1) }) });
  rules(b, 'no night');
  assert.equal(b.fresh, false);
  assert.equal(b.lines[0], 'No sleep data from last night yet');
  assert.ok(!b.lines.some((l) => /^Sleep/.test(l)));
});

test('no health data at all', () => {
  const b = B({ health: [] });
  rules(b, 'none');
  assert.equal(b.lines[0], 'No health data yet'); assert.equal(b.fresh, false); assert.equal(b.lastHealth, null);
});

test('no time today (hours): rest day in the title, no session line, the change named', () => {
  const b = B({ feedback: [{ id: 'a1', type: 'avail', created: TODAY + 'T06:00:00Z', date: TODAY, minutes: 0 }] });
  rules(b, 'rest');
  assert.match(b.title, /· Rest day$/);
  assert.ok(!b.lines.some((l) => / W · | bpm · /.test(l)), JSON.stringify(b.lines));
  assert.equal(b.adjusted, true);
  assert.ok(b.lines.at(-1).startsWith('Adjusted: '), JSON.stringify(b.lines));
});

test('short on time: the shortened session and the change', () => {
  const b = B({ feedback: [{ id: 'a1', type: 'avail', created: TODAY + 'T06:00:00Z', date: TODAY, minutes: 45 }] });
  rules(b, 'short');
  assert.equal(b.adjusted, true);
  assert.match(b.lines.at(-1), /^Adjusted: (short version to fit your 45 min|cut to \d+ min to fit your time|only 45 min)/);
});

test('race day: "Race day: <name>" as the title', () => {
  const ev = { id: 'r1', name: 'Test Gran Fondo', date: TODAY, priority: 'A', sport: 'granfondo', duration_h: 4 };
  const b = B({ feedback: [{ id: 'ev-r1', type: 'event', created: '2026-11-01T10:00:00Z', ...ev, id: 'ev-r1' }], events: [ev] });
  rules(b, 'race');
  assert.equal(b.title, 'Race day: Test Gran Fondo');
});

test('heart-rate mode: targets in bpm, no watts', () => {
  const b = B({ feedback: [pref('hrmode', 'hr')] });
  rules(b, 'hr');
  assert.match(b.lines[2], /^\d+×\d+ min at \d+–\d+ bpm · /);
  assert.ok(!b.lines.some((l) => / W\b/.test(l)), JSON.stringify(b.lines));
});

test('German: every line translated, numbers localised', () => {
  for (const [label, o] of [['fresh', {}], ['red', { health: series(lowHrv) }], ['debt', { health: series(shortNight) }],
    ['stale', { health: series(base, { end: add(TODAY, -3) }) }], ['no night', { health: series(base, { end: add(TODAY, -1) }) }],
    ['sick', { feedback: [{ id: 's1', type: 'sick', created: TODAY + 'T07:00:00Z', date: TODAY, value: 'neck' }] }],
    ['feel', { feedback: [{ id: 'f1', type: 'feel', created: TODAY + 'T06:00:00Z', date: TODAY, value: 1, tags: [] }] }],
    ['hr', { feedback: [pref('hrmode', 'hr')] }]]) {
    const en = B(o), de = B({ ...o, lang: 'de' });
    rules(de, `de ${label}`);
    assert.equal(de.lines.length, en.lines.length);
    for (const t of [de.title, ...de.lines])
      assert.ok(!/\b(Readiness|Sleep|Ready|Recover|Ease off|Adjusted|instead|at|under|over|debt|No health|last night|Threshold|easy spin|you)\b/.test(t), `${label}: ${t}`);
  }
  const de = B({ lang: 'de' });
  assert.match(de.title, /^Bereit \d+ · Schwelle \d+×\d+ min$/);
  assert.equal(de.lines[0], 'Bereitschaft gut: HRV normal');
  assert.match(de.lines[1], /^Schlaf \d h( \d\d)? von \d h( \d\d)?$/);
  const debt = B({ health: series(shortNight), lang: 'de' }).lines.find((l) => l.startsWith('Schlaf'));
  assert.match(debt, /Schuld \d,\d h$/);
  assert.match(B({ health: series(lowHrv), lang: 'de' }).lines.at(-1), /^Angepasst: locker ausrollen statt Schwelle/);
});

test('plain terms: same brief shape, no jargon', () => {
  const b = B({ feedback: [pref('terms', 'plain')] });
  rules(b, 'plain');
  for (const t of [b.title, ...b.lines]) assert.ok(!/\b(TSS|CTL|ATL|TSB|ACWR|IF|NP)\b/.test(t), t);
});

test('every day of the fixture weeks gives a valid brief (en and de)', () => {
  for (let i = -3; i < 10; i++) {
    const day = add(TODAY, i), h = series(base, { end: day });
    rules(run({ day, health: h }).brief, day);
    rules(run({ day, health: h, lang: 'de' }).brief, `de ${day}`);
  }
});

test('German briefs on every day of the week (red and feeling off): every line with words differs from English', () => {
  for (let i = 0; i < 7; i++) {
    const day = add(TODAY, i);
    for (const o of [{ health: series(lowHrv, { end: day }) },
      { health: series(base, { end: day }), feedback: [{ id: 'f1', type: 'feel', created: day + 'T06:00:00Z', date: day, value: 1, tags: [] }] }]) {
      const en = B({ ...o, day }), de = B({ ...o, day, lang: 'de' });
      [en.title, ...en.lines].forEach((t, k) => {
        const g = [de.title, ...de.lines][k];
        if (/[A-Za-z]{3}/.test(t.replace(/\b(min|HRV|VO2max|bpm)\b/g, ''))) assert.notEqual(g, t, `${day}: untranslated: ${t}`);
      });
    }
  }
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 4).join('\n     ')); }
}
if (failed) process.exit(1);
console.log('morning brief: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
