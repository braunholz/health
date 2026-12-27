// Planned vs done on done and past days (B112): once a day has a training, its sess is gone (the plan moves on);
// plan.days[].planned keeps the session as it was planned that morning, plannedLine says it in one line, and each
// done training gets vs (duration, load, and for a key session scored from the power stream the intervals).
// SYNTHETIC data only: the fixture plus hand-made 30 s power series, as in test_coach_compliance.mjs.
//   TZ=Europe/Berlin node tests/test_coach_planned_done.mjs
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
const FTP = FIX.ftp;
const add = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };

let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const series = (segs) => segs.flatMap(([min, f]) => Array.from({ length: Math.round(min * 2) }, () => Math.round(FTP * f * (1 + 0.03 * rnd()))));
const keyRide = ({ reps, on, off, p }, level) => {
  const s = [[15, 0.6]];
  for (let i = 0; i < reps; i++) { s.push([on, level * p]); if (i < reps - 1) s.push([off, 0.5]); }
  s.push([10, 0.5]);
  return series(s);
};
let nextId = 9000;
const ride = (date, ps) => {
  const mt = ps.length * 30, avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  return { id: nextId++, name: 'Synthetic ride', sport_type: 'Ride', start: date + 'T17:00', date, kind: 'training',
           dist: 30, mt, et: mt, elev: 0, hr: 140, maxhr: 175, avgw: Math.round(avg), np: Math.round(avg * 1.05),
           if: +(avg * 1.05 / FTP).toFixed(3), vi: 1.05, tss: Math.round(mt / 3600 * (avg * 1.05 / FTP) ** 2 * 100), method: 'power',
           kj: null, ef: null, cad: 88, re: null, trainer: true, z: null, ps };
};
const base = (...acts) => ({ ...JSON.parse(JSON.stringify(FIX)), _progPin: true,
  activities: [...FIX.activities.filter((a) => a.date < '2026-11-08'), ...acts] });
const run = (c, today, opts) => JSON.parse(E.modelJSON(JSON.stringify(c), today, opts ? JSON.stringify(opts) : undefined));
const dayOf = (m, d) => m.plan.days.find((x) => x.date === d);
let n = 0;
const ok = (name) => { n++; console.log('ok  ', name); };

// the threshold day of the week, and the session the athlete sees that morning (nothing ridden yet)
let thrDay = null, morning = null;
for (let d = '2026-11-16'; d <= '2026-11-18' && !thrDay; d = add(d, 1)) {
  const s = dayOf(run(base(), d), d).sess;
  if (s && s.code === 'THR') { thrDay = d; morning = s; }
}
assert.ok(thrDay && morning.struct, 'a threshold session is planned early in the week');
const R = ride(thrDay, keyRide(morning.struct, 0.99));

// 1. done today keeps the morning plan ─────────────────────────────────────────
{
  const m = run(base(R), thrDay), d = dayOf(m, thrDay);
  assert.equal(d.status, 'today-done');
  assert.equal(d.sess, null, 'sess semantics unchanged: nothing left to do today');
  assert.deepEqual(d.planned, morning, 'planned = exactly the session shown that morning');
  assert.equal(d.plannedLine, `Planned: ${morning.name} · ${morning.dur}`);
  for (const x of m.plan.days.filter((x) => x.status === 'today' || x.status === 'future')) {
    assert.equal(x.planned, undefined); assert.equal(x.plannedLine, undefined);
  }
  ok('done today: planned = the morning session, sess stays null, no planned on future days');
}

// 2. key session comparison ───────────────────────────────────────────────────
{
  const m = run(base(R), thrDay), a = dayOf(m, thrDay).done[0];
  assert.equal(a.compliance.status, 'completed');
  const v = a.vs;
  assert.ok(v, 'the done ride has a comparison');
  assert.equal(v.name, morning.name); assert.equal(v.plannedDate, thrDay); assert.equal(v.head, 'Done / planned');
  const row = (l) => v.rows.find((r) => r.label === l);
  assert.deepEqual(v.rows.map((r) => r.label), ['Duration', 'Training load', 'Intervals', 'Power vs target', 'Time in target range']);
  assert.equal(row('Duration').done, a.dur);
  assert.equal(row('Duration').planned, morning.dur);
  assert.equal(row('Training load').done, String(a.tss));
  assert.equal(row('Training load').planned, String(Math.round(morning.tss)));
  const st = morning.struct, iv = a.compliance.intervals;
  assert.deepEqual([row('Intervals').done, row('Intervals').planned], [String(st.reps), String(st.reps)]);
  assert.match(row('Power vs target').done, /^(9[5-9]|10[0-3])%$/); assert.equal(row('Power vs target').planned, '100%');
  assert.deepEqual([row('Time in target range').done, row('Time in target range').planned], [`${iv.inRangeMin} min`, `${st.reps * st.on} min`]);
  ok(`key session: ${v.rows.map((r) => `${r.label} ${r.done} / ${r.planned}`).join(', ')}`);
}

// 3. a past day of the week ───────────────────────────────────────────────────
{
  const later = add(thrDay, 2), m = run(base(R), later), d = dayOf(m, thrDay);
  assert.equal(d.status, 'past');
  assert.deepEqual(d.planned, morning, 'still the morning session two days later');
  assert.ok(d.done[0].vs && d.done[0].vs.rows.length === 5);
  // a past day without a ride keeps its plan too (what was missed)
  const missed = m.plan.days.find((x) => x.status === 'past' && !x.done.length && x.planned && x.planned.code !== 'REST');
  if (missed) assert.match(missed.plannedLine, /^Planned: .+ · /);
  // the season's week (Plan tab) shows the same
  const mon = m.plan.days[0].date, wk = JSON.parse(E.seasonWeekJSON(JSON.stringify(base(R)), mon, later));
  const sd = wk.days.find((x) => x.date === thrDay);
  assert.equal(sd.sess, null); assert.equal(sd.planned.name, morning.name); assert.equal(sd.plannedLine, d.plannedLine);
  ok('past day: planned kept on the Coach week and in the season week');
}

// 4. rest day planned ─────────────────────────────────────────────────────────
{
  const later = add(thrDay, 2), m = run(base(R), later);
  const rest = m.plan.days.find((x) => x.status === 'past' && x.planned && x.planned.code === 'REST');
  assert.ok(rest, 'a past rest day in the week');
  assert.equal(rest.plannedLine, 'Planned: Rest day');
  // a ride on a rest day gets no comparison (nothing was planned)
  const extra = ride(rest.date, series([[45, 0.6]]));
  const m2 = run(base(R, extra), later), r2 = dayOf(m2, rest.date);
  assert.equal(r2.plannedLine, 'Planned: Rest day'); assert.equal(r2.done[0].vs, undefined);
  ok('rest day: "Planned: Rest day", no comparison for a ride on it');
}

// 5. no plan: today not done, the morning fallback ───────────────────────────
{
  const m2 = run(base(), thrDay), d2 = dayOf(m2, thrDay);
  assert.equal(d2.status, 'today'); assert.equal(d2.planned, undefined); assert.ok(d2.sess);
  // only a short ride today and nothing else in the window: one re-run still finds this morning's plan
  const c3 = { ...base(), activities: [...FIX.activities.filter((a) => a.date < add(thrDay, -25)), ride(thrDay, series([[15, 0.6]]))] };
  const t3 = dayOf(run(c3, thrDay), thrDay), mo3 = dayOf(run({ ...c3, activities: c3.activities.filter((a) => a.date < thrDay) }, thrDay), thrDay).sess;
  assert.equal(t3.status, 'today-done'); assert.deepEqual(t3.planned, mo3);
  ok('no planned on an open today, the fallback re-run for a lone short ride');
}

// 6. German ───────────────────────────────────────────────────────────────────
{
  const m = run(base(R), add(thrDay, 2), { lang: 'de' }), d = dayOf(m, thrDay);
  assert.match(d.plannedLine, /^Geplant: /);
  const v = d.done[0].vs;
  assert.equal(v.head, 'Erledigt / geplant');
  assert.deepEqual(v.rows.map((r) => r.label), ['Dauer', 'Trainingslast', 'Intervalle', 'Leistung zum Ziel', 'Zeit im Zielbereich']);
  const rest = m.plan.days.find((x) => x.planned && x.planned.code === 'REST');
  assert.equal(rest.plannedLine, 'Geplant: Ruhetag');
  // every new or newly shown English text has a German table entry (planned sessions carry the morning's reasons)
  const en = run(base(R), add(thrDay, 2)), texts = [];
  for (const x of en.plan.days) {
    if (x.plannedLine) texts.push(x.plannedLine);
    if (x.planned) for (const k of ['name', 'desc', 'why', 'adj']) if (x.planned[k]) texts.push(x.planned[k]);
    for (const a of x.done) if (a.vs) texts.push(a.vs.head, ...a.vs.rows.map((r) => r.label));
  }
  const before = new Set(E.de.missing());
  texts.forEach((t) => E.de.str(t));
  const left = E.de.missing().filter((x) => !before.has(x));
  assert.equal(left.length, 0, 'no English left: ' + left.join(' | '));
  ok(`German: "${d.plannedLine}", ${v.rows.map((r) => `${r.label} ${r.done} / ${r.planned}`).join(', ')}`);
}

console.log(`\n${n} planned-vs-done checks passed (engine v${E.engineVersion ?? '?'})`);
