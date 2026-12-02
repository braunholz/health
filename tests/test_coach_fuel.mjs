// Session fuelling (B15): sess.fuel for planned sessions and races, on SYNTHETIC sessions and the synthetic fixture.
//   TZ=Europe/Berlin node tests/test_coach_fuel.mjs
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

// synthetic sessions as the planner builds them: minutes, IF, and the flags the plan sets
const sess = (o) => ({ code: 'END', base: 'END', name: 'Synthetic', zone: 'Z2', zi: 1, key: false, dur: 60, ifv: 0.68, tss: 0, ...o });
const easy45 = sess({ dur: 45, ifv: 0.68 });
const endur2h = sess({ dur: 120, ifv: 0.68 });
const long4h = sess({ code: 'LONG', base: 'LONG', name: 'Long endurance ride', dur: 240, ifv: 0.68 });
const hard75 = sess({ code: 'THR', base: 'THR', name: 'Threshold intervals', dur: 75, ifv: 0.86, key: true });
const race5h = sess({ code: 'RACE', base: 'RACE', name: 'A gravel race', dur: 300, ifv: 0.75, race: true, sport: 'bike', prio: 'A' });
const raceRun2h = sess({ code: 'RACE', base: 'RACE', name: 'B run', dur: 120, ifv: 0.80, race: true, sport: 'run', prio: 'B' });

// 1. short easy ride: no food, water
{
  const f = E.fuel({}, easy45);
  assert.equal(f.carbs, 'No food needed'); assert.equal(f.fluid, null); assert.equal(f.totalG, null);
  assert.match(f.plan, /^Water is enough/); assert.equal(f.timing, null); assert.equal(f.pre, null); assert.equal(f.notes.length, 0);
}

// 2. two-hour endurance: 30–45 g/h, a bottle, a snack before, fluid 500–750 ml/h
{
  const f = E.fuel({}, endur2h);
  assert.equal(f.carbs, '30–45 g carbs per hour');
  assert.equal(f.fluid, '500–750 ml per hour');
  assert.match(f.plan, /^1 bottle of sports drink \(500 ml, about 30 g\) per hour/);
  assert.match(f.timing, /first 20–30 min/);
  assert.match(f.pre, /snack 1–2 h before/);
  assert.equal(f.totalG, 60, 'the plan adds up: one bottle (30 g) an hour for two hours, no gels at this rate');
}

// 3. four-hour long ride: 60–75 g/h, gels from the second hour, a meal before, the same plan for the whole ride
{
  const f = E.fuel({}, long4h);
  assert.equal(f.carbs, '60–75 g carbs per hour');
  assert.match(f.plan, /\+ 2 gels \(about 25 g each\)/);
  assert.match(f.timing, /first hour on the drink alone, gels from the second hour on/);
  assert.match(f.pre, /meal 2–3 h before/);
  assert.equal(f.totalG, 320, 'the plan is 80 g an hour (30 g drink + 2 gels) over four hours');
  assert.ok(!f.notes.some((n) => /Gut training/.test(n)), 'no gut-training note without an A race ahead');
  // with an A race about seven weeks away (build phase), the long ride carries the gut-training note
  const withRace = E.fuel({ _phase: { key: 'build', ev: { name: 'Gravel Epic', prio: 'A' }, daysToRace: 48 } }, long4h);
  assert.ok(withRace.notes.some((n) => /Gut training: practise this plan on long rides before Gravel Epic/.test(n)));
  // in the base phase the low end of the band is used, and no gut note yet
  const base = E.fuel({ _phase: { key: 'base', ev: { name: 'Gravel Epic', prio: 'A' }, daysToRace: 120 } }, long4h);
  assert.equal(base.carbs, '60–75 g carbs per hour'); assert.ok(!base.notes.some((n) => /Gut training/.test(n)));
}

// 4. hard intervals, 75 min: 45–60 g/h, one gel, a small snack before
{
  const f = E.fuel({}, hard75);
  assert.equal(f.carbs, '45–60 g carbs per hour');
  assert.match(f.plan, /\+ 1 gel \(about 25 g each\), plus water to about 750 ml\./);
  assert.match(f.pre, /small carb snack 30–60 min before/);
  assert.equal(f.fluid, '500–750 ml per hour');
  assert.equal(f.totalG, 70, 'the plan is 55 g an hour (30 g drink + 1 gel) over 75 min');
}

// 5. race day: the race-day table (the same numbers as the race note), A race uses the top of the band
{
  const f = E.fuel({}, race5h);
  assert.equal(f.carbs, '80–90 g carbs per hour');
  assert.match(f.plan, /\+ 2 gels/);
  assert.match(f.pre, /2–3 h before/);
  assert.ok(f.notes.some((n) => /The day before: carb-rich meals/.test(n)));
  assert.ok(f.notes.some((n) => /Race day: use only what you have practised/.test(n)));
  const r = E.fuel({}, raceRun2h);
  assert.equal(r.carbs, '45–60 g carbs per hour', 'a run race of two hours uses the run table');
  assert.ok(!r.notes.some((n) => /Race day: use only/.test(n)), 'the practice note is for A races');
  const short = E.fuel({}, sess({ code: 'RACE', base: 'RACE', dur: 45, ifv: 0.9, race: true, sport: 'bike', prio: 'C' }));
  assert.equal(short.carbs, 'Sips only'); assert.equal(short.totalG, null);
}

// 6. rest days have no fuel
assert.equal(E.fuel({}, sess({ code: 'REST', base: 'REST', dur: 0 })), null);

// 7. the model: every planned session carries fuel (rest days and planless days do not)
{
  const c = JSON.parse(FIX);
  const m = JSON.parse(E.modelJSON(JSON.stringify(c), TODAY));
  let n = 0;
  for (const d of m.plan.days) {
    if (!d.sess) continue;
    if (d.sess.code === 'REST') { assert.equal(d.sess.fuel, null, d.date); continue; }
    assert.ok(d.sess.fuel && typeof d.sess.fuel.carbs === 'string' && typeof d.sess.fuel.plan === 'string', 'fuel on ' + d.date);
    n++;
  }
  assert.ok(n >= 3, 'the fixture week has sessions with fuel');
}

// 8. every field is plain text (no brand names, no medical wording)
{
  const all = [easy45, endur2h, long4h, hard75, race5h, raceRun2h].map((s) => JSON.stringify(E.fuel({}, s))).join(' ');
  assert.ok(!/\b(maurten|precision fuel|sis|science in sport|gu energy|isotonic)\b|diagnos|treat/i.test(all), 'generic wording only');
}

console.log('coach fuelling tests OK (engine v' + E.engineVersion + ')');
