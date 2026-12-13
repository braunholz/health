// Readiness score 0-100 and the glance block (UX PR 1): CoachEngine on SYNTHETIC nights (seeded, no real data).
//   TZ=Europe/Berlin node tests/test_coach_readiness_score.mjs
// Checks: bands, the phase-1 clamp into the band of the rule-based level, the weakest link, missing inputs,
// low confidence, monotonic in each input, the contributors (substance for the detail sheet), the 14-day
// history and glance.week / glance.form.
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
const FIX_TODAY = '2026-11-20';                    // the golden day
const TODAY = '2026-11-24';

const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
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
// a fresh object every call: the engine caches its health index on the input
const RS = (health, day = TODAY) => E.readiness({ health: health.map((h) => ({ ...h })) }, day);
const ct = (s, k) => s.contributors.find((x) => x.key === k);
const BAND = { g: [70, 100], a: [50, 69], r: [0, 49] };
const inBand = (s) => s.score >= BAND[s.level][0] && s.score <= BAND[s.level][1];

// steady athlete: overnight HRV ~ 62 ms, lowest HR ~ 44 bpm, ~7.3 h sleep, stages, breathing and temperature
const base = (i, r) => ({
  hrvn: 62 * Math.exp(0.04 * gauss(r)), hrv: 66 * Math.exp(0.12 * gauss(r)),
  hrmin: 44 + 1 * gauss(r), rhr: 50 + 1.2 * gauss(r), sleep: 7.3 + 0.3 * gauss(r),
  core: 250 + 10 * gauss(r), deep: 70 + 5 * gauss(r), rem: 95 + 5 * gauss(r), awake: 25 + 3 * gauss(r),
  resp: 14.2 + 0.2 * gauss(r), temp: 35.6 + 0.1 * gauss(r),
});
const spotOnly = (i, r) => { const o = base(i, r); for (const k of ['hrvn', 'hrmin', 'core', 'deep', 'rem', 'awake', 'resp', 'temp']) delete o[k]; return o; };
const H0 = series(base);
// H0 with today's (i = 0) row changed
const withToday = (patch) => H0.map((h) => (h.date === TODAY ? { ...h, ...patch } : h));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('bands: a normal day is Ready (70+), a bad one Recover (< 50), a short night Ease off', () => {
  const g = RS(H0);
  assert.equal(g.level, 'g'); assert.equal(g.band, 'g'); assert.equal(g.bandLabel, 'Ready');
  assert.ok(g.score >= 70 && g.score <= 100, `normal day ${g.score}`);
  assert.equal(g.approx, false);
  const a = RS(withToday({ sleep: 6.0 }));
  assert.equal(a.level, 'a'); assert.equal(a.band, 'a'); assert.equal(a.bandLabel, 'Ease off');
  assert.ok(a.score >= 50 && a.score <= 69, `short night ${a.score}`);
  const r = RS(H0.map((h) => (h.date >= add(TODAY, -6) ? { ...h, hrvn: h.hrvn * 0.72, hrmin: h.date === TODAY ? h.hrmin + 6 : h.hrmin } : h)));
  assert.equal(r.level, 'r'); assert.equal(r.band, 'r'); assert.equal(r.bandLabel, 'Recover');
  assert.ok(r.score < 50, `bad day ${r.score}`);
});

test('the golden fixture day: amber level, score clamped from 79 to 69 (number and plan agree)', () => {
  const m = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY).readiness;
  assert.equal(m.level, 'a'); assert.equal(m.band, 'a');
  assert.equal(m.raw, 79); assert.equal(m.score, 69);
  assert.equal(ct(m, 'sleep').level, 'a'); assert.equal(ct(m, 'hrv7').level, 'g');
});

test('clamp: the score is always inside the band of the level (fixture, 60 days; 40 synthetic seeds)', () => {
  let n = 0, clamped = 0;
  for (let d = '2026-09-22'; d <= FIX_TODAY; d = add(d, 1)) {
    const s = E.readiness({ health: FIX.health }, d);
    if (s.score == null) continue;
    n++; if (s.score !== s.raw) clamped++;
    assert.ok(inBand(s), `${d}: level ${s.level} score ${s.score}`);
    assert.equal(s.band, s.level);
  }
  assert.ok(n >= 55, `days with a score ${n}`); assert.ok(clamped > 0 && clamped < n / 2, `clamped ${clamped} of ${n}`);
  for (let seed = 1; seed <= 40; seed++) {
    const s = RS(series((i, r) => { const o = base(i, r); if (i < 3) o.sleep -= 1.5 * r(); if (i === 0) o.hrvn *= 0.8 + 0.3 * r(); return o; }, { seed, days: 80 }));
    assert.ok(inBand(s), `seed ${seed}: level ${s.level} score ${s.score} raw ${s.raw}`);
  }
});

test('weakest link: one poor signal pulls the score below the weighted mean; a red one never reads as green', () => {
  const s = RS(withToday({ sleep: 5.2 }));                 // very short night, HRV and HR fine
  const sub = Object.fromEntries(s.contributors.filter((c) => c.weight > 0).map((c) => [c.key, c]));
  const weighted = Object.values(sub).reduce((x, c) => x + c.weight * c.score, 0);
  assert.ok(sub.sleep.score < 50, `sleep sub-score ${sub.sleep.score}`);
  assert.ok(s.raw < weighted - 5, `raw ${s.raw} vs weighted ${weighted.toFixed(1)}`);
  assert.ok(s.raw <= sub.sleep.score + 20 && s.raw < 70, `raw ${s.raw}`);
  assert.equal(s.level, 'r'); assert.ok(s.score <= 49);
  // the same mean spread over one bad signal scores lower than an even, slightly low day
  const spread = RS(withToday({ sleep: 5.8 })), even = RS(withToday({ sleep: 6.9, hrmin: H0[H0.length - 1].hrmin + 1.5 }));
  assert.ok(spread.raw < even.raw, `spread ${spread.raw} vs even ${even.raw}`);
});

test('Health hero (B92): contributors carry usual range, status and a plain action; sleep is written as hours and minutes', () => {
  const g = RS(H0), b = RS(withToday({ sleep: 4.6 }));
  assert.equal(g.action, 'Train as planned.'); assert.ok(b.action && b.action !== g.action);
  for (const c of g.contributors) { assert.ok(['good', 'amber', 'red', 'note'].includes(c.status), c.key); assert.ok(c.action && c.action.length <= 90, c.key); }
  const h7 = ct(g, 'hrv7'); assert.ok(h7.lo > 0 && h7.hi > h7.lo && h7.unit === 'ms'); assert.equal(h7.status, 'good');
  const sl = ct(b, 'sleep'); assert.match(sl.value, /^4 h 36$/); assert.equal(sl.status, 'red'); assert.equal(sl.unit, 'h');
  assert.match(ct(g, 'sleep').detail, /7-day average \d h \d\d/); assert.ok(ct(g, 'sleep').lo > 6 && ct(g, 'sleep').hi < 9);
  assert.equal(ct(g, 'rhr').lo, null); assert.ok(ct(g, 'rhr').hi > 40);
});
test('missing inputs: weights are renormalised over what exists', () => {
  const noSleep = RS(H0.map(({ sleep, ...h }) => h));
  assert.equal(ct(noSleep, 'sleep'), undefined);
  const w = noSleep.contributors.reduce((x, c) => x + c.weight, 0);
  assert.ok(Math.abs(w - 1) < 0.015, `weights sum ${w}`);
  assert.ok(noSleep.score >= 70);
  const full = RS(H0);
  assert.ok(Math.abs(full.contributors.reduce((x, c) => x + c.weight, 0) - 1) < 0.015);
  assert.equal(ct(full, 'hrv7').weight, 0.35); assert.equal(ct(full, 'sleep').weight, 0.25);
  for (const k of ['resp', 'temp', 'sleepq']) assert.equal(ct(full, k).weight, 0, k);
  // no HRV reading last night: no "hrv" contributor, the others carry the score
  const noNight = RS(withToday({ hrvn: null, hrv: null }));
  assert.equal(ct(noNight, 'hrv'), undefined); assert.ok(noNight.score != null);
});

test('no data: no health, too short a baseline, or a latest row without any core number', () => {
  const none = E.readiness({ health: [] }, TODAY);
  assert.equal(none.score, null); assert.equal(none.band, 'n'); assert.equal(none.bandLabel, null);
  assert.deepEqual([...none.contributors], []);
  const young = RS(H0.slice(-15));
  assert.equal(young.hasData, false); assert.equal(young.score, null);
  const empty = RS(H0.filter((h) => h.date < add(TODAY, -6)).concat([{ date: TODAY, steps: 9000, weight: 70 }]));
  assert.equal(empty.hasData, true); assert.equal(empty.score, null);
  assert.equal(empty.confidence, 'low'); assert.equal(empty.approx, true);
  assert.equal(empty.band, empty.level); assert.ok(empty.bandLabel);
});

test('low confidence: score is shown as approximate, medium and high are not', () => {
  const low = RS(series((i, r) => { const o = spotOnly(i, r); o.hrv = 66 * Math.exp(0.35 * gauss(r)); return o; }));
  assert.equal(low.confidence, 'low'); assert.equal(low.approx, true); assert.ok(low.score != null);
  const med = RS(series(spotOnly));
  assert.equal(med.confidence, 'medium'); assert.equal(med.approx, false);
  assert.equal(RS(H0).approx, false);
});

// monotonic: worse input -> score and raw never go up. Each sweep changes one input of today's row (or the week).
const sweep = (name, values, patch) => test(`monotonic in ${name}`, () => {
  let prev = null;
  for (const v of values) {
    const s = RS(patch(v));
    assert.ok(s.score != null, `${name}=${v}`);
    if (prev) {
      assert.ok(s.score <= prev.score, `${name}=${v}: score ${s.score} > ${prev.score}`);
      assert.ok(s.raw <= prev.raw, `${name}=${v}: raw ${s.raw} > ${prev.raw}`);
    }
    prev = s;
  }
});
const last = H0[H0.length - 1];
sweep('last night\'s HRV (down)', [90, 75, 65, 60, 55, 50, 45, 40, 35, 30, 25], (v) => withToday({ hrvn: v }));
sweep('the week\'s HRV (down)', [1.15, 1.05, 1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.6],
  (f) => H0.map((h) => (h.date >= add(TODAY, -6) ? { ...h, hrvn: h.hrvn * f } : h)));
sweep('lowest overnight HR (up)', [-4, -2, 0, 1, 2, 3, 4, 5, 6, 8, 12], (d) => withToday({ hrmin: last.hrmin + d }));
sweep('resting HR without overnight data (up)', [-4, 0, 2, 3, 4, 5, 6, 9],
  (d) => H0.map(({ hrmin, ...h }) => (h.date === TODAY ? { ...h, rhr: 50 + d } : h)));
sweep('sleep last night (down)', [9, 8, 7.5, 7, 6.6, 6.4, 6, 5.6, 5.4, 5, 4, 3], (v) => withToday({ sleep: v }));
sweep('the week\'s sleep (down)', [0.6, 0.3, 0, -0.3, -0.6, -0.9, -1.2, -1.6],
  (d) => H0.map((h) => (h.date >= add(TODAY, -6) ? { ...h, sleep: h.sleep + d } : h)));
sweep('breathing rate with another strain flag (up)', [13.5, 14.2, 15, 15.4, 16, 17],
  (v) => withToday({ resp: v, temp: 36.3 }));
sweep('wrist temperature with a short night (up)', [35.4, 35.6, 36.0, 36.2, 36.4, 37.0],
  (v) => withToday({ temp: v, sleep: 6.2 }));

test('strain flags: one alone changes nothing, counted flags take 5 points each', () => {
  const ok = RS(H0), one = RS(withToday({ resp: 15.6 }));
  assert.equal(one.level, 'g'); assert.equal(one.raw, ok.raw);
  assert.equal(ct(one, 'resp').level, 'n'); assert.match(ct(one, 'resp').detail, /Alone, no change to the plan\./);
  assert.equal(ct(one, 'resp').penalty, undefined);
  const two = RS(withToday({ resp: 15.6, temp: 36.3 }));
  assert.equal(two.level, 'a'); assert.equal(two.raw, ok.raw - 10);
  assert.equal(ct(two, 'resp').penalty, 5); assert.equal(ct(two, 'temp').penalty, 5);
  const three = RS(withToday({ resp: 15.6, temp: 36.3, deep: 25, rem: 40, awake: 90, core: 330 }));
  assert.equal(three.raw, ok.raw - 10, 'at most 10 points');
  assert.equal(three.contributors.reduce((x, c) => x + (c.penalty || 0), 0), 10);
});

test('contributors carry the substance for the detail sheet', () => {
  const fx = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY).readiness;
  const all = [fx, RS(H0), RS(series(spotOnly)), RS(withToday({ sleep: 5, hrmin: last.hrmin + 6, resp: 16, temp: 36.4, deep: 25, rem: 40, awake: 90, core: 330 })),
               RS(H0.map((h) => (h.date === TODAY ? { ...h, hrmin: 45.5 } : h.date >= add(TODAY, -2) ? { ...h, hrmin: 49.5 } : h)))];
  for (const s of all) {
    for (const c of s.contributors) {
      for (const f of ['key', 'label', 'value', 'detail', 'level']) assert.ok(typeof c[f] === 'string' && c[f].length, `${c.key}.${f}`);
      assert.ok(c.detail.length <= 90, `${c.key}: ${c.detail.length} chars: ${c.detail}`);
      assert.ok(/[.]$/.test(c.detail), `${c.key}: ends with a full stop: ${c.detail}`);
      assert.ok(!/\(.*\(/.test(c.detail), 'no nested parentheses');
      assert.ok(Number.isInteger(c.score) && c.score >= 0 && c.score <= 100, `${c.key} score ${c.score}`);
      assert.ok(['g', 'a', 'r', 'n'].includes(c.level));
      if (['hrv7', 'hrv', 'rhr'].includes(c.key)) assert.ok(c.normal, `${c.key} normal range`);
    }
  }
  assert.equal(ct(fx, 'hrv7').normal, '56–64 ms');
  assert.match(ct(fx, 'hrv7').detail, /^Above your normal 56–64 ms/);
  assert.match(ct(fx, 'rhr').detail, /^\+2 bpm vs your usual 51 bpm\.$/);
  assert.match(ct(fx, 'sleep').detail, /^Short night\. 7-day average 6 h 50\.$/);
  const trend = all[4];
  assert.match(ct(trend, 'rhr').detail, /higher over the last 3 days/);
  assert.equal(ct(trend, 'rhr').level, 'a'); assert.ok(ct(trend, 'rhr').score < 70);
});

test('history: 14 days, oldest first, today last and equal to the score; in the band of each day', () => {
  const m = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY).readiness;
  assert.equal(m.history.length, 14);
  assert.equal(m.history[0].date, add(FIX_TODAY, -13)); assert.equal(m.history[13].date, FIX_TODAY);
  for (let i = 1; i < 14; i++) assert.equal(m.history[i].date, add(m.history[i - 1].date, 1));
  assert.equal(m.history[13].score, m.score); assert.equal(m.history[13].band, m.band);
  for (const h of m.history) if (h.score != null) assert.ok(h.score >= BAND[h.band][0] && h.score <= BAND[h.band][1], JSON.stringify(h));
  const fresh = E.model({ ...JSON.parse(JSON.stringify(FIX)), health: [] }, FIX_TODAY).readiness;
  assert.equal(fresh.score, null);
  assert.ok(fresh.history.every((h) => h.score === null && h.band === 'n'));
});

test('glance.week on the fixture week: 27% done, 68% with the plan, 1 of 3 key sessions', () => {
  const m = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY);
  assert.deepEqual({ ...m.glance.week }, { pct: 27, plannedPct: 68, done: 153, target: 574, expected: 389, keyDone: 1, keyPlanned: 3 });   // B76: threshold level 3.0; session variants change the minutes
  assert.equal(m.glance.week.done, m.plan.doneTss); assert.equal(m.glance.week.target, m.plan.target);
  assert.equal(m.glance.week.expected, m.plan.expected);
});

test('fitnessTrend (Fitness hero, engine 40): fitness now vs 6 weeks ago, 43 daily values ending today', () => {
  const m = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY), T = m.fitnessTrend;
  assert.equal(T.ctl, m.glance.form.ctl);
  assert.equal(T.spark.length, 43);
  assert.equal(Math.round(T.spark[42]), T.ctl);
  assert.equal(Math.round(T.spark[0]), T.ctl42);
  assert.ok(Math.abs(T.delta42 - (T.spark[42] - T.spark[0])) <= 0.15);
});

test('glance.form: zones with fixed limits, agreeing with the form KPI', () => {
  const m = E.model(JSON.parse(JSON.stringify(FIX)), FIX_TODAY);
  assert.deepEqual({ ...m.glance.form }, { tsb: 13, zone: 'fresh', label: 'Fresh', ctl: 60, ctlDelta7: -0.9 });
  const at = (tsb) => {
    const c = JSON.parse(JSON.stringify(FIX)); c._noComp = true;
    const row = c.series.find((x) => x.date === FIX_TODAY); row.ctl = 60; row.atl = 60 - tsb;
    const mm = E.model(c, FIX_TODAY);
    return { f: mm.glance.form, kpi: mm.kpis.find((k) => k.key === 'tsb') };
  };
  const cases = [[-45, 'overreaching'], [-30, 'overreaching'], [-29.6, 'productive'], [-10, 'productive'], [-9.5, 'neutral'],
                 [0, 'neutral'], [5, 'neutral'], [5.4, 'fresh'], [25, 'fresh'], [25.4, 'detraining'], [40, 'detraining']];
  const kpiSub = { overreaching: 'overreaching', productive: 'productive fatigue', neutral: 'neutral', fresh: 'fresh', detraining: 'fresh' };
  for (const [tsb, zone] of cases) {
    const { f, kpi } = at(tsb);
    assert.equal(f.zone, zone, `tsb ${tsb}`);
    assert.equal(f.tsb, Math.round(tsb));
    assert.equal(kpi.sub, kpiSub[zone], `kpi agrees at ${tsb}`);
    assert.ok(f.label.length <= 12);
  }
});

test('nested model runs (compliance replay) skip the history', () => {
  const c = JSON.parse(JSON.stringify(FIX)); c._noComp = true;
  assert.equal(E.model(c, FIX_TODAY).readiness.history, undefined);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.error('FAIL', name, '\n     ', e.message.split('\n').slice(0, 6).join('\n      ')); }
}
if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
console.log('readiness score + glance: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
