// Health trends (B45): CoachEngine.trends on SYNTHETIC series (seeded, no real data).
//   TZ=Europe/Berlin node tests/test_health_trends.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const TODAY = '2026-11-20';

const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// rows for the last `days` days; f(i, r) gives the values i days ago (undefined/null fields are left out)
const series = (f, { days = 420, seed = 1, drop = 0 } = {}) => {
  const r = rng(seed), out = [];
  for (let i = days - 1; i >= 0; i--) {
    const row = { date: add(TODAY, -i) }, v = f(i, r);
    if (drop && r() < drop) continue;
    for (const k in v) if (v[k] != null) row[k] = v[k];
    out.push(row);
  }
  return out;
};
const T = (health) => E.trends({ health }, TODAY);
const by = (t, k) => t.metrics.find((m) => m.key === k);
const ramp = (i, len) => Math.max(0, len - i) / len;                      // 0 before the ramp, 1 today
const noisy = (i, r) => ({ hrv: 65 * Math.exp(0.1 * gauss(r)), rhr: 54 + 1.5 * gauss(r), sleep: 7.2 + 0.6 * gauss(r), weight: 72 + 0.3 * gauss(r) });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('flat: perfectly steady data is flat, with a usual range and no warning', () => {
  const t = T(series(() => ({ hrv: 65, rhr: 54, sleep: 7.2, weight: 72, vo2: 50 })));
  assert.equal(t.hasData, true);
  for (const k of ['hrv', 'rhr', 'sleep', 'weight']) { const m = by(t, k); assert.equal(m.status, 'ok'); assert.equal(m.dir, 'flat', k); assert.match(m.text, /steady/); assert.ok(m.band && m.spark.length === 90); }
  assert.equal(t.warning, null);
  assert.equal(t.summary, 'HRV, resting HR and sleep are steady. Nothing to change.');
  const sl = by(t, 'sleep'); assert.match(sl.valueText, /^\d h \d\d$/); assert.match(sl.usualText, /^\d h \d\d–\d h \d\d$/); assert.match(by(t, 'hrv').usualText, /^\d+–\d+ ms$/);
});

test('noisy flat: day-to-day noise is not called a trend (200 seeds, < 4% of cards, no warning)', () => {
  let n = 0, nonflat = 0, warnings = 0;
  for (let s = 1; s <= 200; s++) {
    const t = T(series(noisy, { seed: s }));
    for (const m of t.metrics) { n++; if (m.dir !== 'flat') nonflat++; }
    if (t.warning) warnings++;
  }
  assert.ok(nonflat / n < 0.04, `false positive rate ${nonflat / n}`);
  assert.equal(warnings, 0);
});

test('single odd day: one very high resting HR does not move the trend', () => {
  const t = T(series((i, r) => ({ ...noisy(i, r), rhr: i === 2 ? 95 : 54 + 1.5 * gauss(r) })));
  assert.equal(by(t, 'rhr').dir, 'flat');
});

test('slow rise: resting HR creeping up 5 bpm over 4 weeks is up, flagged amber, with a sentence', () => {
  const t = T(series((i, r) => ({ ...noisy(i, r), rhr: 54 + 1.2 * gauss(r) + 5 * ramp(i, 28) })));
  const m = by(t, 'rhr');
  assert.equal(m.dir, 'up'); assert.equal(m.level, 'a');
  assert.match(m.changeText, /^\+\d bpm$/);
  assert.match(m.text, /Resting HR is \d bpm higher this week than in the last 4 weeks/);
  assert.equal(m.drift, true);
  assert.equal(t.warning, null, 'one marker alone is no early warning');
  assert.match(t.summary, /Nothing to change yet/);
  assert.equal(by(t, 'hrv').dir, 'flat');
});

test('slow rise, improving direction: HRV up is green, weight up is neutral', () => {
  const t = T(series((i, r) => ({ ...noisy(i, r), hrv: 65 * Math.exp(0.08 * gauss(r)) * (1 + 0.15 * ramp(i, 28)), weight: 72 + 0.2 * gauss(r) + 1.5 * ramp(i, 28) })));
  assert.equal(by(t, 'hrv').dir, 'up'); assert.equal(by(t, 'hrv').level, 'g');
  assert.equal(by(t, 'weight').dir, 'up'); assert.equal(by(t, 'weight').level, 'n');
  assert.equal(t.warning, null);
});

test('combined drift: HRV down + resting HR up + shorter sleep gives one early warning', () => {
  const t = T(series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)) * (1 - 0.15 * ramp(i, 21)), rhr: 54 + 1.2 * gauss(r) + 5 * ramp(i, 21),
                                  sleep: 7.3 + 0.4 * gauss(r) - 1.0 * ramp(i, 21) })));
  assert.ok(t.warning, 'warning expected');
  assert.ok(t.warning.keys.length >= 2 && t.warning.keys.every((k) => ['hrv', 'rhr', 'sleep'].includes(k)));
  assert.equal(t.level, 'a');
  assert.match(t.warning.text, /resting HR/); assert.match(t.warning.text, /HRV is down/); assert.match(t.warning.text, /sleep is down \d+ min/); assert.match(t.warning.text, /The plan holds back harder weeks/);
  assert.match(t.summary, /^HRV, resting HR and sleep are all moving the wrong way\.$/);
  assert.doesNotMatch(JSON.stringify(t), /drifting|\d\.\d h\b/);
});

test('opposite drifts do not warn: HRV down but resting HR falling (a good sign)', () => {
  const t = T(series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)) * (1 - 0.15 * ramp(i, 21)), rhr: 54 + 1.2 * gauss(r) - 4 * ramp(i, 21), sleep: 7.3 + 0.4 * gauss(r) })));
  assert.equal(by(t, 'hrv').drift, true); assert.equal(by(t, 'rhr').drift, false);
  assert.equal(t.warning, null);
});

test('missing data: 40% of days missing still works; weight never measured has no card; sparse VO2max is handled', () => {
  const t = T(series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)), rhr: 54 + 1.2 * gauss(r), sleep: 7.3 + 0.4 * gauss(r), vo2: i % 9 === 0 ? 51 + 0.3 * gauss(r) : null }), { drop: 0.4, seed: 5 }));
  assert.ok(!by(t, 'weight'));
  for (const k of ['hrv', 'rhr', 'sleep']) assert.equal(by(t, k).status, 'ok', k);
  assert.ok(by(t, 'vo2'));
  assert.notEqual(by(t, 'vo2').status, 'stale');
  assert.equal(t.warning, null);
});

test('little data: 10 days say "not enough data yet", no direction, no warning', () => {
  const t = T(series(noisy, { days: 10 }));
  assert.equal(t.hasData, false);
  for (const m of t.metrics) { assert.equal(m.status, 'insufficient'); assert.equal(m.dir, null); assert.match(m.text, /^Not enough data yet/); }
  assert.equal(t.warning, null);
  assert.match(t.summary, /about three weeks/);
});

test('no health data at all, and a missing health field: empty result, no exception', () => {
  assert.equal(E.trends({}, TODAY).metrics.length, 0);
  assert.equal(E.trends({}, TODAY).hasData, false);
  assert.equal(E.trends({ health: [] }, TODAY).warning, null);
});

test('stale: no readings for a month is reported as such, not as a trend', () => {
  const t = T(series(noisy, { days: 420 }).filter((h) => h.date < add(TODAY, -30)));
  for (const m of t.metrics.filter((x) => x.key !== 'weight')) { assert.equal(m.status, 'stale', m.key); assert.match(m.text, /No recent/); }
  assert.equal(t.warning, null);
});

test('same period last year: shown when the data goes back, compared with the same 28 days', () => {
  const t = T(series((i, r) => ({ ...noisy(i, r), rhr: 54 + 1.0 * gauss(r) + (i < 200 ? -3 : 0) })));
  const m = by(t, 'rhr');
  assert.ok(m.lastYear); assert.equal(m.lastYear.dir, 'down'); assert.match(m.yearText, /lower than the same weeks a year ago/);
  assert.equal(by(t, 'hrv').lastYear.dir, 'flat'); assert.match(by(t, 'hrv').yearText, /About the same as a year ago/);
  const short = T(series(noisy, { days: 150 }));
  assert.equal(by(short, 'rhr').lastYear, null); assert.equal(by(short, 'rhr').yearText, null);
});

test('HRV works on a relative scale: a 20% drop on a low-HRV athlete is as visible as on a high one', () => {
  for (const base of [30, 110]) {
    const t = T(series((i, r) => ({ hrv: base * Math.exp(0.08 * gauss(r)) * (1 - 0.2 * ramp(i, 21)) })));
    assert.equal(by(t, 'hrv').dir, 'down', String(base));
  }
});

test('the model carries the same trends, and a combined drift holds a build week at maintain (visible note)', () => {
  const fx = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
  const run = (health) => E.model({ ...JSON.parse(JSON.stringify(fx)), health }, TODAY);
  const calm = run(series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)), rhr: 54 + 1.2 * gauss(r), sleep: 7.3 + 0.4 * gauss(r) })));
  assert.equal(calm.plan.typeLabel, 'Build week');
  assert.equal(calm.trends.warning, null);
  assert.deepEqual(JSON.parse(JSON.stringify(calm.trends)), JSON.parse(JSON.stringify(E.trends({ health: series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)), rhr: 54 + 1.2 * gauss(r), sleep: 7.3 + 0.4 * gauss(r) })) }, TODAY))));
  const worse = run(series((i, r) => ({ hrv: 65 * Math.exp(0.08 * gauss(r)), rhr: 54 + 1.2 * gauss(r) + 4 * ramp(i, 28), sleep: 7.3 + 0.4 * gauss(r) - 1.0 * ramp(i, 28) })));
  assert.equal(worse.plan.typeLabel, 'Maintain week');
  assert.ok(worse.plan.changes.some((c) => /Held at a maintain week instead of a build week/.test(c)));
  assert.ok(worse.plan.why.some((w) => /^Trend warning: /.test(w)));
  assert.equal(worse.readiness.level === 'r', false, 'this case must come from the trend rule, not from the readiness rule');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 6).join('\n     ')); }
}
if (failed) { console.error(failed + ' of ' + tests.length + ' failed'); process.exit(1); }
console.log('health trends: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
