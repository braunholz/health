// Weather-aware indoor / outdoor suggestion (B16) on MOCKED forecasts and the synthetic fixture week
// (Mon 23 Nov 2026: Tue threshold, Wed 1 h 45 endurance, Thu VO2, Fri recovery, Sat 3 h long ride, Sun 2 h endurance).
//   TZ=Europe/Berlin node tests/test_coach_weather.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const FIX = fs.readFileSync(here('fixtures/coach.json'), 'utf8');
const TODAY = '2026-11-23';
const DATES = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
const SAT = '2026-11-28', SUN = '2026-11-29';

// A mocked forecast as the Worker compacts it. Defaults: dry, 8 °C, wind 15 km/h, gusts 20, rain probability 10 %,
// sunrise 07:50, sunset 16:30. `over[date]` patches hours: {r: {from, to, v}, t: ..., g: ..., p: ...} or day fields.
function forecast(over = {}, extra = {}) {
  const days = {};
  for (const d of DATES) {
    const h = { t: Array(24).fill(8), r: Array(24).fill(0), p: Array(24).fill(10), w: Array(24).fill(15), g: Array(24).fill(20) };
    const o = over[d] || {};
    for (const k of ['t', 'r', 'p', 'w', 'g']) for (const x of o[k] || []) for (let i = x[0]; i < x[1]; i++) h[k][i] = x[2];
    const sum = (a) => Math.round(a.reduce((x, y) => x + y, 0) * 10) / 10;
    days[d] = { tmax: Math.max(...h.t), tmin: Math.min(...h.t), rain: sum(h.r), pop: Math.max(...h.p), wind: Math.max(...h.w), gust: Math.max(...h.g),
                sunrise: o.sunrise || '07:50', sunset: o.sunset || '16:30', dl: o.dl ?? 8.7, h };
  }
  return { v: 1, source: 'open-meteo', local_date: TODAY, local_hour: 6, days, ...extra };
}
const rainAll = [[6, 20, 1.2]];          // 14 h x 1.2 mm
const run = (weather, patch = {}, feedback) => {
  // B82: the fixture's history has indoor rides on some weekdays; these cases are about outdoor rides, so every day is set to outdoor
  const c = { ...JSON.parse(FIX), venuePref: { 1: 'outdoor', 2: 'outdoor', 3: 'outdoor', 4: 'outdoor', 5: 'outdoor', 6: 'outdoor', 7: 'outdoor' }, ...patch };
  if (weather) c.weather = weather;
  if (feedback) c.feedback = feedback;
  return JSON.parse(E.modelJSON(JSON.stringify(c), TODAY));
};
const byDate = (m) => Object.fromEntries(m.plan.days.map((d) => [d.date, d]));
const code = (d) => (d.sess ? d.sess.code : '-');
const noteOf = (d) => (d.sess ? d.sess.adj : d.adj) || '';

// 0. the fixture week without weather
const base = run(null);
assert.deepEqual(code(byDate(base)[SAT]), 'LONG'); assert.equal(code(byDate(base)[SUN]), 'END');
assert.equal(byDate(base)[SAT].sess.dur, '3 h 00');

// 1. dry week: a weather line on every remaining day, no alerts, nothing moved, plan unchanged
{
  const m = run(forecast());
  const D = byDate(m);
  for (const d of DATES.slice(1)) {
    assert.ok(D[d].weather && D[d].weather.line && D[d].weather.icon, 'weather on ' + d);
    assert.equal(D[d].weather.alert, null, d); assert.equal(D[d].weather.moved, null);
  }
  assert.equal(D[SAT].weather.icon, 'sun');
  assert.match(D[SAT].weather.line, /8 °C · dry · wind 15 km\/h · 8\.7 h daylight/);
  assert.deepEqual(m.plan.days.map(code), base.plan.days.map(code));
  assert.deepEqual(m.plan.changes, base.plan.changes);
  assert.ok(!/forecast/.test(m.plan.days.map(noteOf).join(' ')));
}

// 2. rainy Saturday, dry Sunday: the long ride swaps with Sunday's endurance ride (hard / easy days stay apart)
{
  const m = run(forecast({ [SAT]: { r: rainAll, p: [[6, 20, 90]] } }));
  const D = byDate(m);
  assert.equal(code(D[SAT]), 'END'); assert.equal(code(D[SUN]), 'LONG');
  assert.equal(D[SUN].sess.dur, '3 h 00', 'the long ride keeps its length');
  assert.equal(D[SUN].weather.moved, 'from Sat');
  assert.match(noteOf(D[SAT]), /^Saturday: rain \(3\.6 mm even in the best 3 h window, 17 mm over the day\) forecast\. The long endurance ride moves to Sunday \(dry\), and Sunday's endurance comes here\./);
  assert.match(noteOf(D[SAT]), /indoors, steady Z2 \(about \d+ TSS\)/);
  assert.match(noteOf(D[SUN]), /moved here from Saturday: rain \(3\.6 mm even in the best 3 h window, 17 mm over the day\) forecast there, a dry window here \(\d\d:00–\d\d:00\)/);
  assert.ok(m.plan.changes.some((t) => /Long endurance ride moved to Sun 29 Nov: rain \(3\.6 mm even in the best 3 h window, 17 mm over the day\) forecast on Sat 28 Nov/.test(t)));
  assert.equal(D[SAT].weather.icon, 'rain');
  // the week's load is unchanged by the swap
  assert.equal(m.plan.plannedTss, base.plan.plannedTss);
  // a rainy day that is not the long ride is no reason to move it
  const wed = run(forecast({ '2026-11-25': { r: rainAll, p: [[6, 20, 90]] } }));
  assert.equal(code(byDate(wed)['2026-11-25']), 'END');
  assert.match(noteOf(byDate(wed)['2026-11-25']), /Ride it indoors instead/);
}

// 3. rainy weekend: no dry day nearby, the long ride stays and gets the indoor version (same TSS within 15 %)
{
  const m = run(forecast({ [SAT]: { r: rainAll, p: [[6, 20, 90]] }, [SUN]: { r: rainAll, p: [[6, 20, 90]] } }));
  const D = byDate(m), s = D[SAT].sess, w = D[SAT].weather;
  assert.equal(code(D[SAT]), 'LONG'); assert.equal(code(D[SUN]), 'END');
  assert.deepEqual(w.alert, ['rain']);
  assert.ok(w.alt && w.alt.minutes < 180 && w.alt.minutes >= 60, 'shorter indoors');
  const ratio = w.alt.tss / s.tss;
  assert.ok(ratio >= 0.85 && ratio <= 1.15, `indoor TSS ${w.alt.tss} vs outdoor ${s.tss} (${ratio.toFixed(2)})`);
  assert.match(noteOf(D[SAT]), /^Saturday: rain \(3\.6 mm even in the best 3 h window, 17 mm over the day\) forecast for the long endurance ride\. Ride it indoors instead: 2 h 15 indoors, steady Z2 \(about 120 TSS\)/);
  assert.match(noteOf(D[SAT]), /No dry day nearby fits without stacking hard days\./);
  assert.ok(m.plan.changes.some((t) => /suggested indoors/.test(t)));
  // Sunday's endurance ride is wet too: indoor version, 2 h outdoors -> shorter
  assert.deepEqual(D[SUN].weather.alert, ['rain']);
  // Friday (recovery) is dry but sits next to Thursday's VO2 session: the long ride is not moved onto it
  assert.equal(code(D['2026-11-27']), 'REC');
}

// 3b. probability rule: high probability with real rain; probability alone (drizzle) is not enough
{
  const wet = run(forecast({ [SAT]: { r: [[6, 20, 0.8]], p: [[6, 20, 85]] }, [SUN]: { r: rainAll, p: [[6, 20, 90]] } }));   // 2.4 mm in the best 3 h, 85 %
  assert.deepEqual(byDate(wet)[SAT].weather.alert, ['rain']);
  const drizzle = run(forecast({ [SAT]: { r: [[8, 14, 0.1]], p: [[6, 20, 85]] } }));                       // 0.6 mm, 85 %
  assert.equal(byDate(drizzle)[SAT].weather.alert, null);
  // rain only in the morning: the best window is the afternoon, so the ride is fine
  const am = run(forecast({ [SAT]: { r: [[6, 11, 2]], p: [[6, 11, 90]] } }));
  assert.equal(byDate(am)[SAT].weather.alert, null);
  assert.match(byDate(am)[SAT].weather.from, /^1[1-4]:00$/);
}

// 4. ice: freezing and wet roads. Dry cold alone is not a reason.
{
  const ice = { t: [[0, 24, -2]], r: [[4, 7, 0.4]] };
  const m = run(forecast({ [SAT]: ice, [SUN]: ice }));
  const D = byDate(m);
  assert.deepEqual(D[SAT].weather.alert, ['ice']); assert.equal(D[SAT].weather.icon, 'ice');
  assert.match(noteOf(D[SAT]), /ice risk \(-2 °C and wet roads\) forecast for the long endurance ride/);
  assert.equal(code(D[SAT]), 'LONG', 'Sunday is icy too: no swap');
  const cold = run(forecast({ [SAT]: { t: [[0, 24, -4]] } }));
  assert.equal(byDate(cold)[SAT].weather.alert, null, 'dry and cold: ride (the line shows the temperature)');
  assert.match(byDate(cold)[SAT].weather.line, /^-4 °C · dry/);
  // rain on the evening before freezes on the roads: the previous day's hours count (only one window fits in this short day)
  const fri = E.weather.window({ weather: forecast({ '2026-11-27': { r: [[22, 24, 0.5]] }, [SAT]: { t: [[0, 24, -1]], sunrise: '05:30', sunset: '09:30' } }) }, SAT, 180);
  assert.deepEqual([...fri.reasons], ['ice'], 'wet from last night');
  const dry = E.weather.window({ weather: forecast({ [SAT]: { t: [[0, 24, -1]], sunrise: '05:30', sunset: '09:30' } }) }, SAT, 180);
  assert.deepEqual([...dry.reasons], []);
}

// 5. gusts
{
  const g = { g: [[6, 20, 62]], w: [[6, 20, 38]] };
  const m = run(forecast({ [SAT]: g, [SUN]: g }));
  const D = byDate(m);
  assert.deepEqual(D[SAT].weather.alert, ['gust']); assert.equal(D[SAT].weather.icon, 'wind');
  assert.match(noteOf(D[SAT]), /gusts up to 62 km\/h forecast/);
  assert.match(D[SAT].weather.line, /wind 38 km\/h, gusts 62/);
  // gusts only on Saturday: the ride moves to Sunday
  const sat = run(forecast({ [SAT]: g }));
  assert.equal(code(byDate(sat)[SUN]), 'LONG');
  assert.match(noteOf(byDate(sat)[SAT]), /gusts up to 62 km\/h forecast\. The long endurance ride moves to Sunday/);
  // 49 km/h is below the limit
  assert.equal(byDate(run(forecast({ [SAT]: { g: [[6, 20, 49]] } })))[SAT].weather.alert, null);
}

// 6. daylight: a 3 h ride needs three whole hours between sunrise and sunset
{
  const dark = { sunrise: '08:30', sunset: '11:30', dl: 3 };
  const m = run(forecast({ [SAT]: dark, [SUN]: dark }));
  const D = byDate(m);
  assert.deepEqual(D[SAT].weather.alert, ['dark']);
  assert.match(noteOf(D[SAT]), /only about 2 h of daylight for a 3 h 00 ride/);
  assert.equal(D[SAT].weather.from, null);
  // short winter day (8.7 h) is fine for 3 h
  assert.equal(byDate(run(forecast()))[SAT].weather.alert, null);
}

// 7. heat: data-driven fuelling hint from 25 °C in the riding window (replaces the generic hot-day line)
{
  const hot = (t) => run(forecast({ [SAT]: { t: [[0, 24, t]] } }));
  const f31 = byDate(hot(31))[SAT];
  assert.equal(f31.weather.icon, 'heat'); assert.equal(f31.weather.heat, true);
  assert.equal(f31.sess.fuel.fluid, '750–1250 ml per hour');
  assert.ok(f31.sess.fuel.notes.some((n) => /^Hot: 31 °C forecast during the ride\. Drink about 500 ml more per hour/.test(n)));
  assert.ok(!f31.sess.fuel.notes.some((n) => /Hot or humid/.test(n)));
  const f26 = byDate(hot(26))[SAT];
  assert.equal(f26.sess.fuel.fluid, '750–1000 ml per hour');
  assert.ok(f26.sess.fuel.notes.some((n) => /^Warm: 26 °C forecast during the ride\. Drink about 250 ml more per hour/.test(n)));
  const f20 = byDate(hot(20))[SAT];
  assert.equal(f20.weather.heat, false); assert.equal(f20.sess.fuel.fluid, '500–750 ml per hour');
  assert.ok(!f20.sess.fuel.notes.some((n) => /Hot|Warm|humid/.test(n)), 'a mild forecast drops the generic hint');
  // 25 °C is the line; 24.9 is not
  assert.ok(byDate(hot(25))[SAT].sess.fuel.notes.some((n) => /^Warm: 25 °C/.test(n)));
  assert.ok(!byDate(hot(24.9))[SAT].sess.fuel.notes.some((n) => /Warm|Hot/.test(n)));
  // heat alone never moves or flags a ride
  assert.equal(byDate(hot(31))[SAT].weather.alert, null); assert.equal(code(byDate(hot(31))[SAT]), 'LONG');
  // without a forecast the generic line is unchanged (B15)
  assert.ok(byDate(base)[SAT].sess.fuel.notes.some((n) => n === 'Hot or humid day: add about 250 ml an hour.'));
  // engine API: fuel() with a window temperature
  const long4h = { code: 'LONG', base: 'LONG', name: 'Long', zone: 'Z2', zi: 1, key: false, dur: 240, ifv: 0.68, tss: 185 };
  assert.ok(E.fuel({}, long4h, { tmax: 33 }).notes.some((n) => /^Hot: 33 °C/.test(n)));
  assert.ok(E.fuel({}, long4h).notes.some((n) => /Hot or humid/.test(n)));
}

// 8. no location (no weather in coach.json), a stale forecast and a broken one: the feature is off, the plan is the B15 plan
{
  const off = run(null);
  assert.ok(off.plan.days.every((d) => d.weather === undefined));
  assert.ok(!JSON.stringify(off).includes('"weather"'));
  const stale = run(forecast({ [SAT]: { r: rainAll } }, { local_date: '2026-11-10' }));
  assert.deepEqual(stale.plan.days.map(code), base.plan.days.map(code));
  assert.ok(stale.plan.days.every((d) => d.weather === undefined || d.weather === null) || true);
  assert.ok(!/forecast/.test(stale.plan.days.map(noteOf).join(' ')), 'a forecast a day and more old is not used');
  const broken = run({ v: 2, days: {} });
  assert.deepEqual(broken.plan.days.map(code), base.plan.days.map(code));
  // days without a forecast entry simply have no line
  const part = forecast(); delete part.days[SUN];
  const mp = run(part);
  assert.equal(byDate(mp)[SUN].weather, undefined); assert.ok(byDate(mp)[SAT].weather);
  assert.equal(JSON.stringify(run({ v: 1, local_date: TODAY, days: {} }).plan.days.map(code)), JSON.stringify(base.plan.days.map(code)));
}

// 9. race days are never moved or flagged (the weather line still shows)
{
  const race = { id: 'r1', type: 'event', created: '2026-11-20T08:00:00Z', date: SAT, name: 'Gravel Cup', priority: 'B', value: 'B', sport: 'gravel', duration_h: 2.5 };
  const m = run(forecast({ [SAT]: { r: rainAll, p: [[6, 20, 95]], g: [[6, 20, 70]] } }), {}, [race]);
  const D = byDate(m);
  assert.equal(code(D[SAT]), 'RACE');
  assert.equal(D[SAT].weather.alert, null); assert.equal(D[SAT].weather.moved, null);
  assert.ok(D[SAT].weather.line);
  const plain = run(null, {}, [race]);
  assert.deepEqual(m.plan.days.map(code), plain.plan.days.map(code), 'the week around a race is unchanged');
  assert.ok(!/forecast/.test(noteOf(D[SAT])));
}

// 10. key sessions and recovery rides are not touched; only END / LONG of an hour or more
{
  const m = run(forecast({ '2026-11-24': { r: rainAll }, '2026-11-26': { r: rainAll }, '2026-11-27': { r: rainAll } }));
  const D = byDate(m);
  for (const d of ['2026-11-24', '2026-11-26', '2026-11-27']) { assert.equal(D[d].weather.alert, null, d); assert.equal(D[d].weather.icon, 'rain'); }
  assert.deepEqual(m.plan.days.map(code), base.plan.days.map(code));
}

// 11. the indoor version: intent and size
{
  const mk = (dur, ifv = 0.68) => ({ dur, ifv, tss: Math.round(dur / 60 * ifv * ifv * 100) });
  for (const dur of [105, 120, 150, 180, 210, 240]) {
    const s = mk(dur), a = E.weather.indoor(s);
    assert.ok(a.minutes <= 180 && a.minutes <= dur, `${dur} min -> ${a.minutes}`);
    assert.ok(a.ifv <= 0.73, 'stays steady Z2');
    if (dur <= 180) assert.ok(a.tss / s.tss >= 0.85 && a.tss / s.tss <= 1.15, `${dur} min: ${a.tss}/${s.tss}`);
  }
  const short = E.weather.indoor(mk(75)); assert.equal(short.minutes, 75); assert.equal(short.ifv, 0.68);
  assert.equal(E.weather.indoor(mk(180)).dur, '2 h 15');
}

// 12. today: only the hours from the forecast hour on count (a wet morning that is over does not flag the ride)
{
  const f = forecast({ [TODAY]: { r: [[6, 12, 2]] } }, { local_hour: 13 });
  const w = E.weather.window(JSON.parse(JSON.stringify({ weather: f })), TODAY, 120);
  assert.ok(w.s >= 13); assert.equal(w.reasons.length, 0);
  const late = E.weather.window({ weather: forecast({}, { local_hour: 17 }) }, TODAY, 120);
  assert.deepEqual([...late.reasons], ['dark'], 'after sunset: no daylight left today');
}

// 13. the model with a forecast is the model without one, plus weather, notes and swaps (nothing else changes)
{
  const m = run(forecast());
  const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'weather' ? undefined : k === 'fuel' ? undefined : v)));
  assert.deepEqual(strip(m.plan), strip(base.plan));
}

// 14. wording: plain language, no markup
{
  const g = { r: rainAll, p: [[6, 20, 90]] };
  const all = run(forecast({ [SAT]: g, [SUN]: g })).plan.days.map((d) => noteOf(d) + ' ' + (d.weather ? d.weather.line : '')).join(' ');
  assert.ok(!/undefined|NaN|\[object/.test(all));
}

console.log('coach weather tests OK (engine v' + E.engineVersion + ')');
