// Readiness confidence and HRV method (B10): CoachEngine readiness on SYNTHETIC nights (seeded, no real data).
//   TZ=Europe/Berlin node tests/test_coach_readiness.mjs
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
const TODAY = '2026-11-24';                       // a Tuesday with a key session in the fixture plan

const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// rows for the last `days` days; f(i, r) gives the values i days ago (null/undefined fields are left out), rows may be dropped
const series = (f, { days = 100, seed = 1, drop = () => false } = {}) => {
  const r = rng(seed), out = [];
  for (let i = days - 1; i >= 0; i--) {
    const v = f(i, r);
    if (drop(i)) continue;
    const row = { date: add(TODAY, -i) };
    for (const k in v) if (v[k] != null) row[k] = v[k];
    out.push(row);
  }
  return out;
};
const model = (health, feedback = []) => E.model({ ...FIX, health, feedback }, TODAY);
const R = (health, feedback) => model(health, feedback).readiness;
const item = (m, k) => m.items.find((i) => i.key === k);
const todayDay = (m) => m.plan.days.find((d) => d.date === TODAY);

// a steady athlete: overnight HRV ~ 62 ms (low noise), spot HRV ~ 66 ms (high noise), plus the other nights' data
const base = (i, r) => ({
  hrvn: 62 * Math.exp(0.04 * gauss(r)), hrv: 66 * Math.exp(0.12 * gauss(r)),
  hrmin: 44 + 1 * gauss(r), rhr: 50 + 1.2 * gauss(r), sleep: 7.3 + 0.3 * gauss(r),
  core: 250 + 10 * gauss(r), deep: 70 + 5 * gauss(r), rem: 95 + 5 * gauss(r), awake: 25 + 3 * gauss(r),
  resp: 14.2 + 0.2 * gauss(r), temp: 35.6 + 0.1 * gauss(r),
});
const spotOnly = (i, r) => { const o = base(i, r); for (const k of ['hrvn', 'hrmin', 'core', 'deep', 'rem', 'awake', 'resp', 'temp']) delete o[k]; return o; };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('overnight HRV is preferred, with a high confidence and the overnight labels', () => {
  const m = R(series(base));
  assert.equal(m.hrvMethod, 'overnight');
  assert.equal(m.confidence, 'high'); assert.equal(m.confidenceNote, '');
  assert.equal(m.level, 'g'); assert.equal(m.strain, false);
  assert.match(item(m, 'hrv7').label, /^Overnight HRV/);
  assert.equal(item(m, 'rhr').label, 'Lowest overnight heart rate');
  assert.ok(Math.abs(parseInt(item(m, 'hrv').value) - 62) < 8);          // the overnight scale, not the 66 ms spot scale
  for (const k of ['resp', 'temp', 'sleepq']) assert.equal(item(m, k).level, 'g', k);
});

test('only spot samples: the old method, confidence capped at medium and explained', () => {
  const m = R(series(spotOnly));
  assert.equal(m.hrvMethod, 'spot'); assert.equal(m.confidence, 'medium');
  assert.match(m.confidenceNote, /spot samples/);
  assert.equal(item(m, 'hrv7').label, 'HRV, 7-day average'); assert.equal(item(m, 'rhr').label, 'Resting heart rate');
  assert.equal(item(m, 'resp'), undefined);
});

test('a real overnight drop is seen: HRV 25% below the normal range gives red', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i < 7) o.hrvn *= 0.72; return o; }));
  assert.equal(item(m, 'hrv7').level, 'r'); assert.equal(m.level, 'r'); assert.equal(m.confidence, 'high');
});

test('overnight is steadier than spot: same-size noise, fewer false alarms (200 seeds)', () => {
  let ov = 0, sp = 0;
  for (let s = 1; s <= 200; s++) {
    const h = series(base, { seed: s, days: 80 });
    const o = E.model({ ...FIX, health: h }, TODAY).readiness;
    const p = E.model({ ...FIX, health: h.map(({ hrvn, hrmin, ...x }) => x) }, TODAY).readiness;
    if (item(o, 'hrv7').level !== 'g') ov++;
    if (item(p, 'hrv7') && item(p, 'hrv7').level !== 'g') sp++;
  }
  assert.ok(ov <= sp, `overnight ${ov} vs spot ${sp}`);
  assert.ok(ov / 200 < 0.12, `overnight false alarms ${ov / 200}`);
});

test('noisy spot samples (daily scatter ~35%): confidence drops to low', () => {
  const m = R(series((i, r) => { const o = spotOnly(i, r); o.hrv = 66 * Math.exp(0.35 * gauss(r)); return o; }));
  assert.equal(m.hrvMethod, 'spot'); assert.equal(m.confidence, 'low');
  assert.match(m.confidenceNote, /vary a lot/);
  assert.match(m.summary, /^Readiness is uncertain today: /);
});

test('respiration +1 /min or wrist temperature +0.5 C alone is a note, not a level change', () => {
  const r1 = R(series((i, r) => { const o = base(i, r); if (i === 0) o.resp = 15.6; return o; }));
  assert.equal(r1.strain, true); assert.equal(item(r1, 'resp').level, 'n'); assert.equal(r1.level, 'g');
  assert.match(item(r1, 'resp').detail, /not enough on its own/); assert.match(r1.summary, /Note: Breathing rate/);
  const t1 = R(series((i, r) => { const o = base(i, r); if (i === 0) o.temp = 36.3; return o; }));
  assert.equal(item(t1, 'temp').level, 'n'); assert.equal(t1.level, 'g');
  assert.equal(item(t1, 'temp').value, '+0.7 °C');
});

test('respiration and temperature together are one amber "under strain" signal', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i === 0) { o.resp = 15.6; o.temp = 36.3; } return o; }));
  assert.equal(item(m, 'resp').level, 'a'); assert.equal(item(m, 'temp').level, 'a');
  assert.equal(m.level, 'a'); assert.match(m.summary, /body is under strain/);
  assert.equal(m.confidence, 'high');
});

test('small deviations (+0.4 C, +0.6 /min) are not flagged', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i === 0) { o.resp = 14.8; o.temp = 36.0; } return o; }));
  assert.equal(m.strain, false); assert.equal(m.level, 'g');
});

test('poor sleep stages (little deep + REM, lots awake) are flagged as sleep quality', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i === 0) { o.deep = 25; o.rem = 40; o.awake = 90; o.core = 330; } return o; }));
  assert.equal(item(m, 'sleepq').level, 'n'); assert.match(item(m, 'sleepq').detail, /less deep and REM sleep and more time awake/);
});

test('overnight lowest HR 6 bpm above baseline is red; without overnight data resting HR does the same job', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i === 0) o.hrmin += 6; return o; }));
  assert.equal(item(m, 'rhr').level, 'r'); assert.equal(m.level, 'r');
  const s = R(series((i, r) => { const o = spotOnly(i, r); if (i === 0) o.rhr += 6; return o; }));
  assert.equal(item(s, 'rhr').level, 'r');
});

test('missing nights: 3 of the last 7 overnight values gone lowers confidence and says why', () => {
  const m = R(series(base, { drop: (i) => i === 1 || i === 3 || i === 5 }));
  assert.equal(m.hrvMethod, 'overnight'); assert.equal(m.confidence, 'medium');
  assert.match(m.confidenceNote, /only 4 HRV readings this week/);
});

test('only 2 HRV readings this week: low confidence, with the reason in the summary', () => {
  const m = R(series(base, { drop: (i) => i >= 2 && i <= 6 }));
  assert.equal(m.confidence, 'low');
  assert.match(m.summary, /^Readiness is uncertain today: only 2 HRV readings this week/);
});

test('no reading for last night: confidence one step lower', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i === 0) { delete o.hrvn; delete o.hrmin; } return o; }));
  assert.equal(m.confidence, 'medium'); assert.match(m.confidenceNote, /no HRV reading for last night/);
});

test('overnight data that is new (< 20 nights) falls back to spot samples', () => {
  const m = R(series((i, r) => { const o = base(i, r); if (i >= 12) { delete o.hrvn; delete o.hrmin; } return o; }));
  assert.equal(m.hrvMethod, 'spot'); assert.equal(m.confidence, 'medium');
});

test('new user with 9 days of data: no readiness, no guess, a clear reason', () => {
  const m = R(series(base, { days: 9 }));
  assert.equal(m.hasData, false); assert.equal(m.level, 'n'); assert.equal(m.confidence, 'low');
  assert.match(m.summary, /only 9 days of HRV so far/);
  assert.ok(!todayDay(model(series(base, { days: 9 }))).sess.adj);
});

test('short baseline (25 days) works but is medium confidence', () => {
  const m = R(series(base, { days: 33 }));
  assert.equal(m.hasData, true); assert.equal(m.confidence, 'medium'); assert.match(m.confidenceNote, /rests on only 2\d days/);
});

test('low confidence softens the plan: a red reading acts as amber (session cut by a third, not moved)', () => {
  const drop = (i, r) => { const o = base(i, r); if (i < 7) o.hrvn *= 0.72; return o; };
  const high = model(series(drop));                                    // high confidence, red: key session moves
  assert.equal(high.readiness.level, 'r');
  assert.equal(todayDay(high).sess.code, 'REC');
  // the same red signal on weak evidence: last night missing and a 25-day baseline
  const lowH = series(drop, { days: 33, drop: (i) => i === 0 });
  const low = model(lowH);
  assert.equal(low.readiness.level, 'r'); assert.equal(low.readiness.confidence, 'low');
  assert.equal(todayDay(low).sess.key, true); assert.equal(todayDay(low).sess.reduced, true);
  assert.match(todayDay(low).sess.adj, /evidence is weak/);
});

test('low confidence amber only informs; the session stays unchanged', () => {
  const amber = (i, r) => { const o = base(i, r); o.sleep = i < 7 ? 6.1 : 7.3; return o; };
  const high = model(series(amber));
  assert.equal(high.readiness.level, 'a'); assert.equal(todayDay(high).sess.reduced, true);
  const low = model(series((i, r) => { const o = amber(i, r); if (i === 0) { delete o.hrvn; delete o.hrmin; } return o; }, { days: 33 }));
  assert.equal(low.readiness.confidence, 'low');
  assert.equal(low.readiness.level, 'a'); assert.ok(!todayDay(low).sess.reduced); assert.match(todayDay(low).sess.adj, /evidence is weak/);
});

test('how you feel still counts on low confidence', () => {
  const fb = [{ id: 'f1', type: 'feel', created: TODAY + 'T06:00:00Z', date: TODAY, value: 1, tags: [] }];
  const m = model(series(base, { drop: (i) => i >= 2 && i <= 6 }), fb);
  assert.equal(m.readiness.confidence, 'low');
  const d = todayDay(m);
  assert.ok(d.sess.code === 'REC' || d.sess.reduced === true || /feel|said/i.test(d.sess.adj || ''), JSON.stringify(d.sess.adj));
});

test('the model carries confidence, note, strain flag and method for the apps', () => {
  const m = model(series(base)).readiness;
  for (const k of ['confidence', 'confidenceNote', 'strain', 'hrvMethod']) assert.ok(k in m, k);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 4).join('\n     ')); }
}
if (failed) process.exit(1);
console.log('readiness confidence: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
