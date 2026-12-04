// Daily scores (B58): sleep, strain, stress, energy from CoachEngine on SYNTHETIC data (seeded, no real data).
//   TZ=Europe/Berlin node tests/test_coach_scores.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const TODAY = '2026-11-24';
const NOON = `${TODAY}T12:00:00`;
const J = (x) => JSON.parse(JSON.stringify(x));     // plain objects of this realm

const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const series = (f, days = 100, seed = 1) => {
  const r = rng(seed), out = [];
  for (let i = days - 1; i >= 0; i--) { const v = f(i, r), row = { date: add(TODAY, -i) }; for (const k in v) if (v[k] != null) row[k] = v[k]; out.push(row); }
  return out;
};
// steady athlete with every field: stages, wake-ups, bed / wake times, daytime HRV and heart rate, steps
const full = (i, r) => ({
  hrvn: 62 * Math.exp(0.04 * gauss(r)), hrv: 66 * Math.exp(0.12 * gauss(r)), hrmin: 44 + gauss(r), rhr: 50 + gauss(r),
  sleep: 7.6 + 0.3 * gauss(r), core: 260 + 10 * gauss(r), deep: 75 + 5 * gauss(r), rem: 100 + 5 * gauss(r), awake: 20 + 3 * gauss(r),
  wakes: 2, onset: -60 + 10 * gauss(r), wake: 420 + 10 * gauss(r), inbed: 480, hrday: 68 + 2 * gauss(r), steps: 9000 + 800 * gauss(r),
});
const strip = (keys) => (i, r) => { const o = full(i, r); for (const k of keys) delete o[k]; return o; };
const load = (tssToday = 0) => series((i) => ({ tss: i === 0 ? tssToday : i % 7 === 3 ? 0 : 60, train: 0, ctl: 50, atl: 50 }))
  .map(({ date, tss, train, ctl, atl }) => ({ date, tss, train, ctl, atl }));
const H0 = series(full);
const withToday = (H, patch) => H.map((h) => (h.date === TODAY ? { ...h, ...patch } : h));
const SC = (health, { tss = 0, plan = null, now = NOON, ser } = {}) => J(
  E.scores({ health: health.map((h) => ({ ...h })), series: ser || load(tss) }, TODAY, { now, plan }));
const C = { low: 0, medium: 1, high: 2 };
const shape = (s, k) => {
  for (const f of ['score', 'label', 'confidence', 'drivers', 'text']) assert.ok(f in s, `${k}.${f}`);
  assert.ok(s.text.length <= 90, `${k}.text: ${s.text}`);
  for (const d of s.drivers) {
    for (const f of ['name', 'value', 'effect', 'text']) assert.ok(f in d, `${k} driver ${f}`);
    assert.ok(d.text.length <= 90, `${k} driver: ${d.text}`);
    assert.ok(['positive', 'neutral', 'negative'].includes(d.effect));
  }
  if (s.score != null) assert.ok(s.score >= 0 && s.score <= 100, `${k} ${s.score}`);
};

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('full data: four scores with drivers, sleep from all five drivers, high confidence', () => {
  const s = SC(H0);
  for (const k of ['sleep', 'strain', 'stress', 'energy']) { shape(s[k], k); assert.notEqual(s[k].score, null, k); }
  assert.deepEqual(s.sleep.drivers.map((d) => d.name), ['Duration', 'Sleep debt', 'Deep + REM', 'Interruptions', 'Consistency']);
  assert.equal(s.sleep.confidence, 'high');
  assert.ok(s.sleep.score >= 80, `good night ${s.sleep.score}`);
  assert.equal(s.stress.confidence, 'high');
  assert.deepEqual(s.stress.drivers.map((d) => d.name), ['Daytime HRV', 'Daytime heart rate']);
  assert.ok(s.stress.score < 60, `normal day stress ${s.stress.score}`);
});

test('no stage data: score from what exists, lower confidence, no stage driver', () => {
  const a = SC(H0), b = SC(series(strip(['core', 'deep', 'rem'])));
  assert.notEqual(b.sleep.score, null);
  assert.ok(!b.sleep.drivers.some((d) => d.name === 'Deep + REM'));
  assert.ok(C[b.sleep.confidence] < C[a.sleep.confidence]);
  assert.ok(Math.abs(a.sleep.score - b.sleep.score) <= 10);
});

test('no HRV: stress from daytime heart rate alone; with neither it is null with a reason', () => {
  const a = SC(series(strip(['hrv', 'hrvn'])));
  assert.notEqual(a.stress.score, null);
  assert.ok(C[a.stress.confidence] < C.high);
  const b = SC(series(strip(['hrv', 'hrvn', 'hrday'])));
  assert.equal(b.stress.score, null); assert.equal(b.stress.confidence, 'none');
  assert.match(b.stress.text, /needs daytime HRV or heart rate/);
  assert.notEqual(b.sleep.score, null); assert.notEqual(b.energy.score, null);   // the rest still works
});

test('stress rises with a low daytime HRV and a high daytime heart rate', () => {
  const a = SC(H0), b = SC(withToday(H0, { hrv: 35, hrday: 85 }));
  assert.ok(b.stress.score >= 60 && b.stress.score > a.stress.score + 20, `${a.stress.score} -> ${b.stress.score}`);
  assert.equal(b.stress.label, 'High');
  assert.doesNotMatch(JSON.stringify(b.stress), /illness|disease|diagnos|anxiety/i);
});

test('travel day with little sleep: poor sleep, more debt, a lower energy bank', () => {
  const a = SC(H0), b = SC(withToday(H0, { sleep: 3.6, core: 150, deep: 25, rem: 40, awake: 45, wakes: 7, onset: 150, wake: 370 }));
  assert.ok(b.sleep.score < 40, `travel night ${b.sleep.score}`); assert.equal(b.sleep.label, 'Poor');
  assert.equal(b.sleep.drivers[0].effect, 'negative');
  assert.match(b.sleep.text, /^Poor: /);
  assert.ok(b.energy.score < a.energy.score - 10, `${a.energy.score} -> ${b.energy.score}`);
});

test('sleep need rises after a hard training day', () => {
  const ser = load(0).map((x) => (x.date === add(TODAY, -1) ? { ...x, tss: 200 } : { ...x, tss: 0 }));
  const easy = load(0).map((x) => ({ ...x, tss: 0 }));
  const a = SC(H0, { ser: easy }), b = SC(H0, { ser });
  assert.ok(b.sleep.need > a.sleep.need, `${a.sleep.need} -> ${b.sleep.need}`);
  assert.ok(b.sleep.score <= a.sleep.score);
});

test('strain: log-like in the load, steps above baseline count conservatively', () => {
  const s0 = SC(H0, { tss: 0 }).strain.score, s1 = SC(H0, { tss: 50 }).strain.score;
  const s2 = SC(H0, { tss: 100 }).strain.score, s3 = SC(H0, { tss: 300 }).strain.score;
  assert.ok(s0 <= 5 && s0 < s1 && s1 < s2 && s2 < s3 && s3 <= 100, `${s0} ${s1} ${s2} ${s3}`);
  assert.ok(s2 - s1 < s1 - s0, 'diminishing: the first 50 TSS add more than the next 50');
  const walk = SC(withToday(H0, { steps: 25000 }), { tss: 0 }).strain;
  assert.ok(walk.score > s0 && walk.score <= 50, `busy day on foot ${walk.score}`);
  assert.equal(SC(withToday(H0, { steps: 9500 }), { tss: 0 }).strain.score, s0);   // an ordinary day adds nothing
});

test('strain target: hard training day vs rest day, eased by readiness when the caller passes it', () => {
  const hard = SC(H0, { tss: 140, plan: { tss: 140, rest: false, level: 'g' } }).strain;
  const rest = SC(H0, { tss: 140, plan: { tss: 0, rest: true, level: 'g' } }).strain;
  assert.deepEqual([rest.target.low, rest.target.high], [0, 20]);
  assert.ok(hard.target.low > 40 && hard.target.high > hard.target.low, JSON.stringify(hard.target));
  assert.ok(hard.score >= hard.target.low && hard.score <= hard.target.high);
  assert.match(hard.text, /target range/);
  assert.match(rest.text, /Above the rest-day range/);
  const eased = SC(H0, { tss: 0, plan: { tss: 140, rest: false, level: 'r' } }).strain;
  assert.ok(eased.target.high < hard.target.low + 5, JSON.stringify(eased.target));
  assert.match(SC(H0, { tss: 0, plan: { tss: 0, rest: true } }).strain.text, /rest-day range/);
});

test('energy bank drains through the day and with strain', () => {
  const at = (h, tss = 0) => SC(H0, { tss, now: `${TODAY}T${String(h).padStart(2, '0')}:00:00` }).energy;
  const m = at(8), n = at(14), e = at(22);
  assert.ok(m.score > n.score && n.score > e.score, `${m.score} ${n.score} ${e.score}`);
  assert.equal(n.at, '14:00');
  assert.ok(at(14, 150).score < n.score - 15);
  assert.ok(m.score >= 70 && m.label === 'High', `morning ${m.score}`);
});

test('sparse history (7 nights or fewer): low sleep confidence', () => {
  const s = SC(H0.slice(-6));
  assert.notEqual(s.sleep.score, null);
  assert.equal(s.sleep.confidence, 'low');
  assert.equal(s.stress.score, null);                       // no baseline yet
  assert.match(s.stress.text, /2 weeks/);
});

test('no data: every score null with a reason', () => {
  const s = E.scores({ health: [], series: [] }, TODAY, { now: NOON });
  for (const k of ['sleep', 'strain', 'stress', 'energy']) {
    shape(s[k], k);
    assert.equal(s[k].score, null, k); assert.equal(s[k].confidence, 'none'); assert.ok(s[k].text.length > 10);
  }
});

test('model.scores on the fixture day carries all four and the plan-based strain target', () => {
  const FIX = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
  const m = E.model(FIX, '2026-11-20');
  for (const k of ['sleep', 'strain', 'stress', 'energy']) shape(m.scores[k], k);
  assert.ok(m.scores.strain.target, 'target from the planned session');
  assert.equal(m.scores.energy.at, '21:00');                // a past day is shown as of the evening
  const r1 = E.readiness(JSON.parse(JSON.stringify(FIX)), '2026-11-20');
  assert.equal(m.readiness.score, r1.score);                 // readiness unchanged by the scores
});

// ── effect labels (B86): a cost never "helps" because its number is small ──
const withSleep = (f) => series((i, r) => { const o = full(i, r); o.sleep = f(i); return o; });
const debtOf = (s) => parseFloat(s.sleep.drivers.find((d) => d.name === 'Sleep debt').value);
const effOf = (s, k, name) => s[k].drivers.find((d) => d.name === name).effect;

test('sleep debt: under 0.5 h helps, up to 2.5 h neutral (1.7 h is not "Helps"), above weighs', () => {
  const near = SC(withSleep((i) => (i < 7 ? 7.57 : 7.6))), some = SC(withSleep((i) => (i < 7 ? 7.36 : 7.6))), big = SC(withSleep((i) => (i < 7 ? 7.0 : 7.6)));
  assert.ok(debtOf(near) < 0.5, `debt ${debtOf(near)}`);
  assert.equal(effOf(near, 'sleep', 'Sleep debt'), 'positive');
  assert.ok(Math.abs(debtOf(some) - 1.7) < 0.2, `debt ${debtOf(some)}`);
  assert.equal(effOf(some, 'sleep', 'Sleep debt'), 'neutral');
  assert.ok(debtOf(big) > 2.5, `debt ${debtOf(big)}`);
  assert.equal(effOf(big, 'sleep', 'Sleep debt'), 'negative');
  assert.ok(Math.abs(debtOf(big) - 4.2) < 0.3, `debt ${debtOf(big)}`);
});

test('stress drivers: usual reads neutral, calm helps, a demanding day weighs', () => {
  const eff = (patch) => SC(withToday(H0, patch)).stress.drivers.map((d) => d.effect);
  const usual = SC(withToday(H0, { hrv: 66, hrday: 68, rhr: 50 }));
  assert.deepEqual(usual.stress.drivers.map((d) => d.effect), ['neutral', 'neutral']);
  assert.ok(eff({ hrv: 110, hrday: 60 }).every((e) => e === 'positive'));
  assert.ok(eff({ hrv: 30, hrday: 95 }).every((e) => e === 'negative'));
});

test('benefit drivers keep the sub-score labels: a great night helps, a short one weighs', () => {
  assert.equal(effOf(SC(H0), 'sleep', 'Duration'), 'positive');
  assert.equal(effOf(SC(withToday(H0, { sleep: 5 })), 'sleep', 'Duration'), 'negative');
});

// ── history (B86) ──
const HS = (health, opts = {}) => J(E.scores({ health: health.map((h) => ({ ...h })), series: load(0) }, TODAY, { now: NOON, history: true, ...opts }));

test('history: 30 consecutive days ending today, raw values per driver, today equals the score', () => {
  const s = HS(H0);
  for (const k of ['sleep', 'strain', 'stress', 'energy']) {
    const h = s[k].history;
    assert.equal(h.length, 30, k);
    assert.equal(h[29].date, TODAY);
    for (let i = 0; i < 30; i++) assert.equal(h[i].date, add(TODAY, i - 29), `${k} date ${i}`);
    assert.equal(h[29].score, s[k].score, `${k} today`);
    assert.ok(!('raw' in s[k]), 'raw is internal');
  }
  const r = s.sleep.history[29];
  for (const f of ['hours', 'need', 'debt', 'deepRem', 'usual', 'awake', 'wakes', 'bed', 'wake', 'spread']) assert.ok(typeof r[f] === 'number', `sleep.${f}`);
  assert.equal(s.stress.history[29].hrv > 0, true);
  for (const f of ['start', 'idle', 'dStrain', 'dStress']) assert.ok(typeof s.energy.history[29][f] === 'number', `energy.${f}`);
  for (const k of ['sleep', 'strain', 'stress', 'energy']) for (const d of s[k].drivers) {
    assert.ok(d.plot && d.plot.keys.length, `${k}/${d.name} plot`);
    for (const f of d.plot.keys) assert.ok(s[k].history.some((x) => typeof x[f] === 'number'), `${k}.${f} has values`);
    assert.ok(d.explain && d.explain.length <= 100, `${k}/${d.name} explain: ${d.explain}`);
  }
});

test('history: missing days are gaps (score null, no values), never zeros', () => {
  const gap = (a, b) => H0.filter((h) => h.date < add(TODAY, a) || h.date > add(TODAY, b));
  const s = HS(gap(-6, -4));
  for (const n of [4, 5, 6]) {
    const row = s.sleep.history[29 - n];
    assert.equal(row.date, add(TODAY, -n));
    assert.equal(row.score, null);
    assert.deepEqual(Object.keys(row).sort(), ['date', 'score']);
    assert.equal(s.stress.history[29 - n].score, null);
  }
  assert.notEqual(s.sleep.history[29 - 3].score, null);
  assert.ok(s.sleep.history.every((x) => x.score === null || x.score > 0));
  const dur = s.sleep.drivers.find((d) => d.name === 'Duration');
  assert.match(dur.explain, /^\d+ of the last 27 nights/);       // gaps do not count as nights
});

test('history is off by default and in the model; the fixture model carries it for all four scores', () => {
  assert.ok(!('history' in SC(H0).sleep));
  const FIX = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
  const m = J(E.model(FIX, '2026-11-20'));
  for (const k of ['sleep', 'strain', 'stress', 'energy']) {
    assert.equal(m.scores[k].history.length, 30, k);
    assert.equal(m.scores[k].history[29].date, '2026-11-20');
  }
  assert.ok(m.scores.strain.history[29].tlow != null, 'today has the target band');
  assert.ok(m.scores.strain.history.slice(0, 29).every((x) => !('tlow' in x)));
});

let fail = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); } catch (e) { fail++; console.error('FAIL', name, '\n', e.message); }
}
if (fail) process.exit(1);
console.log(`daily scores: ${tests.length} tests passed (engine v${E.engineVersion})`);
