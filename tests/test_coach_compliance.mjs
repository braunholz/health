// Planned vs done (B07): compliance scoring of rides against the coach's plan, on SYNTHETIC 30 s power series
// (activities[].ps) and hand-made activities. The planned session of each day is whatever the engine planned that
// morning, so each scenario first asks the engine what is planned and then rides (or does not ride) it.
//   TZ=Europe/Berlin node tests/test_coach_compliance.mjs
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
const FTP = FIX.ftp;                                   // 210.8 W
const TODAY = '2026-11-20';
const add = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };

// ── synthetic data ────────────────────────────────────────────────────────────
// segments: [[minutes, fraction of FTP], …] → 30 s averages in whole watts, deterministic ±1.5 % wobble
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const series = (segs) => segs.flatMap(([min, f]) => Array.from({ length: Math.round(min * 2) }, () => Math.round(FTP * f * (1 + 0.03 * rnd()))));
// levels are fractions of the TARGET power (struct.p), the rest of the ride is warm-up / recovery in % FTP
const key = ({ wu = 15, reps, on, off, cd = 10, p }, levels, { offF = 0.5 } = {}) => {
  const s = [[wu, 0.6]];
  for (let i = 0; i < reps; i++) {
    const L = Array.isArray(levels) ? levels[i] : levels;
    if (L == null) { s.push([on, offF]); }
    else if (Array.isArray(L)) s.push(...L.map(([m, f]) => [m, f * p]));          // [[minutes, f], …] inside one interval
    else s.push([on, L * p]);
    if (i < reps - 1) s.push([off, offF]);
  }
  s.push([cd, 0.5]);
  return series(s);
};
let nextId = 5000;
const ride = (date, ps, extra = {}) => {
  const mt = ps.length * 30, avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  return { id: nextId++, name: 'Synthetic ride', sport_type: 'Ride', start: date + 'T17:00', date, kind: 'training',
           dist: 30, mt, et: mt, elev: 0, hr: 140, maxhr: 175, avgw: Math.round(avg), np: Math.round(avg * 1.05),
           if: +(avg * 1.05 / FTP).toFixed(3), vi: 1.05, tss: Math.round(mt / 3600 * (avg * 1.05 / FTP) ** 2 * 100), method: 'power',
           kj: null, ef: null, cad: 88, re: null, trainer: true, z: null, ps, ...extra };
};
// fixture without its last two weeks of rides: the scenarios supply those
// levels pinned to the pre-B76 steps (2 × 20 threshold): these scenarios test scoring, not progression (B76)
const base = (...acts) => ({ ...JSON.parse(JSON.stringify(FIX)), _progPin: true,
  activities: [...FIX.activities.filter((a) => a.date < '2026-11-08'), ...acts] });
const run = (c, today = TODAY) => JSON.parse(E.modelJSON(JSON.stringify(c), today));
const plannedAt = (c, day, today = day) => run(c, today).plan.days.find((d) => d.date === day).sess;
// first day (from `from`) on which the engine plans a session with this code, given the rides so far
const dayWith = (c, code, from, to) => { for (let d = from; d <= to; d = add(d, 1)) { const s = plannedAt(c, d); if (s && s.code === code) return d; } return null; };
const comp = (m, id) => m.compliance && m.compliance.sessions.find((r) => r.id === id);

const A0 = '2026-11-09', Z0 = add(TODAY, 0);
const thrDay = dayWith(base(), 'THR', '2026-11-16', '2026-11-18');
assert.ok(thrDay, 'a threshold session is planned in the window');
const THR = plannedAt(base(), thrDay).struct;
assert.deepEqual([THR.reps, THR.on], [2, 20]);
assert.ok(THR.lo < THR.p && THR.p < THR.hi, 'struct carries the target range');

// 1. nailed ───────────────────────────────────────────────────────────────────
{
  const r = ride(thrDay, key(THR, 0.99));
  const m = run(base(r));
  const x = comp(m, r.id);
  assert.equal(x.status, 'completed'); assert.ok(x.score >= 90, 'score ' + x.score);
  assert.equal(x.moved, undefined); assert.equal(x.plannedDate, thrDay); assert.equal(x.code, 'THR');
  assert.match(x.line, /^2 of 2 intervals at 99% of target\. 4\d of 40 min in the target range\.$/);
  assert.deepEqual(x.intervals.pct.length, 2);
  // shown on the activity (Coach: recent sessions) and in the day's done list
  const act = m.activityWeeks.flatMap((w) => w.acts).find((a) => a.id === r.id);
  assert.equal(act.compliance.label, 'Completed');
  assert.equal(m.plan.days.find((d) => d.date === thrDay).done[0].compliance.status, 'completed');
  assert.equal(m.compliance.keyCompleted, 1);
}

// 2. faded last interval ───────────────────────────────────────────────────────
{
  const r = ride(thrDay, key(THR, [0.99, 0.91]));
  const x = comp(run(base(r)), r.id);
  assert.match(x.line, /^2 of 2 intervals, 1 at 99% of target; the last faded to 91%\./);
  assert.notEqual(x.status, 'missed'); assert.ok(x.score < 90 && x.score > 50, 'score ' + x.score);
}

// 3. cut short: second interval stopped after 8 of 20 minutes → under 65% of the duration: not an interval ────
{
  const r = ride(thrDay, key(THR, [0.99, [[8, 0.99], [12, 0.5 / THR.p]]]));
  const x = comp(run(base(r)), r.id);
  assert.equal(x.status, 'partly'); assert.equal(x.intervals.done, 1);
  assert.match(x.line, /^1 of 2 intervals at 99% of target\./);
  assert.ok(x.score < 60, 'score ' + x.score);
  // 14 of 20 minutes counts as an interval, but says it was cut short
  const r2 = ride(thrDay, key(THR, [0.99, [[14, 0.99], [6, 0.5 / THR.p]]]));
  const y = comp(run(base(r2)), r2.id);
  assert.match(y.line, /^2 of 2 intervals, 1 at 99% of target; the last was cut short after 14 of 20 min\./);
  assert.equal(y.status, 'partly');
  // no effort at all
  const r3 = ride(thrDay, series([[75, 0.68]]));
  const z = comp(run(base(r3)), r3.id);
  assert.equal(z.status, 'tooeasy'); assert.equal(z.label, 'Too easy');   // ridden, but without the work: not "Missed" (UX 2)
  assert.equal(z.short, 'No effort at target power found'); assert.match(z.line, /^No sustained effort at target found \(looked for 20 min at about 207 W\)\./);
}

// 4. short drops inside an interval are tolerated (a 30 s dip does not split it); too low is not "in target" ─────
{
  const L = [[9, 0.99], [0.5, 0.7], [10.5, 0.99]];
  const r = ride(thrDay, key(THR, [L, 0.99]));
  const x = comp(run(base(r)), r.id);
  assert.equal(x.intervals.done, 2); assert.equal(x.status, 'completed');
  const r2 = ride(thrDay, key(THR, 0.90));                  // 2 × 20 at 90 % of the target: ridden, but too low
  const y = comp(run(base(r2)), r2.id);
  assert.equal(y.intervals.done, 2); assert.equal(y.status, 'partly'); assert.ok(y.score < 60);
}

// 5. too hard on an easy day ───────────────────────────────────────────────────
const endDay = dayWith(base(), 'END', '2026-11-16', '2026-11-19');
assert.ok(endDay);
const END = plannedAt(base(), endDay);
{
  const easy = ride(endDay, series([[10, 0.55], [END.minutes - 10, 0.68]]));
  const ok = comp(run(base(easy)), easy.id);
  assert.equal(ok.status, 'completed'); assert.ok(ok.score >= 95); assert.match(ok.line, new RegExp(`^${END.minutes} of ${END.minutes} min, easy as planned`));
  const hard = ride(endDay, series([[10, 0.6], [END.minutes - 10, 0.82]]));   // tempo all the way on an easy day (not hard enough to pass for a key session)
  const m = run(base(hard));
  const x = comp(m, hard.id);
  assert.equal(x.status, 'toohard'); assert.equal(x.label, 'Too hard'); assert.equal(x.level, 'r');
  assert.match(x.line, /^Planned endurance \(\d+ min, easy\), but \d+% of the ride was above \d+ W, over the easy cap of 158 W\. Keep it truly easy\.$/);
  // the next easy session reminds of the cap (only when the ride is recent)
  const after = run(base(hard), add(endDay, 1));
  const notes = after.plan.days.filter((d) => d.sess && ['END', 'LONG', 'REC'].includes(d.sess.code) && d.date > endDay).map((d) => d.sess.adj || '');
  assert.ok(notes.some((n) => /Your last easy ride \(.*\) was too hard/.test(n)), notes.join(' | '));
}

// 6. HR-only ride (no power): duration plus "was it hard work at all" ─────────────────────────────────────
{
  const hr = (date, mt, hrv, extra = {}) => ({ ...ride(date, [], {}), ps: undefined, np: null, avgw: null, if: null, vi: null, ef: null,
    method: 'hr', mt, et: mt, hr: hrv, tss: 80, ...extra });
  const hard = hr(thrDay, 70 * 60, 166);
  const x = comp(run(base(hard)), hard.id);
  assert.equal(x.method, 'hr'); assert.equal(x.status, 'completed');
  assert.match(x.line, /^70 of 75 min, ridden as hard work, average heart rate 166 bpm\. Interval detail needs a power stream\.$/);
  const easy = hr(thrDay, 70 * 60, 128);
  const y = comp(run(base(easy)), easy.id);
  assert.equal(y.status, 'tooeasy'); assert.equal(y.label, 'Too easy'); assert.match(y.line, /too easy for threshold intervals/);
  assert.equal(y.short, '70 of 75 min · too easy for threshold');
  const short = hr(thrDay, 30 * 60, 166);
  assert.equal(comp(run(base(short)), short.id).status, 'partly');
  // easy day, heart rate far above the Z2 cap
  const hotEasy = hr(endDay, END.minutes * 60, 160);
  const z = comp(run(base(hotEasy)), hotEasy.id);
  assert.equal(z.status, 'toohard'); assert.match(z.line, /the average heart rate was 160 bpm while easy rides stay below \d+ bpm/);
  assert.ok(!/\([^()]*\(/.test(z.line), 'no nested brackets: ' + z.line);
}

// 7. moved to the next day ───────────────────────────────────────────────────────────────────────────
{
  // threshold planned on thrDay; nobody rides it that day, the rider does it the day after (the plan on that
  // morning plans something else: a ride on an easy day that holds yesterday's work counts as the moved session)
  const r = ride(add(thrDay, 1), key(THR, 0.99));
  const m = run(base(r), add(thrDay, 3));
  const x = comp(m, r.id);
  assert.ok(x, 'the ride is scored');
  assert.equal(x.code, 'THR'); assert.equal(x.status, 'completed');
  assert.notEqual(plannedAt(base(), add(thrDay, 1)).code, 'THR', 'the day after has no threshold planned itself');
  assert.equal(x.moved, true); assert.equal(x.plannedDate, thrDay); assert.match(x.line, /^Moved from \w{3} \d+ \w{3}\. 2 of 2 intervals/);
  assert.equal(x.date, add(thrDay, 1));
  // nothing was ridden: no ride, so the planned key session shows up as missed (once the grace day is over)
  const other = ride(add(thrDay, -4), series([[60, 0.68]]));       // some other ride keeps the window active (no rides at all: nothing is scored)
  const m2 = run(base(other), add(thrDay, 3));
  const miss = m2.compliance && m2.compliance.sessions.find((s) => s.plannedDate === thrDay && s.id == null);
  assert.ok(miss && miss.status === 'missed' && miss.level === 'r', 'no ride, no move: missed');
  assert.match(miss.line, /^No threshold intervals ridden on /);
  assert.equal(m2.plan.days.find((d) => d.date === thrDay).compliance.status, 'missed');
  // the same session ridden on its own day is not reported as missed as well
  const own = run(base(other, ride(thrDay, key(THR, 0.99))), add(thrDay, 3));
  assert.ok(!own.compliance.sessions.some((s) => s.plannedDate === thrDay && s.id == null));
}

// 8. no plan: rides on a rest day, or a plan-less window, are not scored and nothing breaks ───────────────
{
  const restDay = (() => { for (let d = A0; d <= '2026-11-19'; d = add(d, 1)) { const s = plannedAt(base(), d); if (s && s.code === 'REST') return d; } return null; })();
  if (restDay) {
    const r = ride(restDay, series([[60, 0.7]]));
    assert.equal(comp(run(base(r)), r.id), undefined, 'no planned session, nothing to score');
  }
  const m = run(base());                               // no rides in the window at all
  assert.equal(m.compliance, undefined);
  // no FTP at all (heart-rate coaching): the power series cannot be scored, the model still runs
  const noFtp = run({ ...base(ride(thrDay, key(THR, 0.99))), ftp: 0 });
  assert.ok(noFtp.plan.days.length === 7);
}

// 9. coach reaction ───────────────────────────────────────────────────────────────────────────────────
{
  // two missed (too weak) threshold sessions in a row → the next one is 2 % lower, with a note
  const d1 = thrDay, d2 = dayWith(base(ride(d1, key(THR, 0.90))), 'THR', add(d1, 1), add(d1, 6));
  assert.ok(d2, 'threshold planned again');
  const r1 = ride(d1, key(THR, 0.90)), r2 = ride(d2, key(THR, 0.90));
  const c = base(r1, r2), after = add(d2, 1);
  const m = run(c, after);
  assert.equal(comp(m, r1.id).status, 'partly'); assert.equal(comp(m, r2.id).status, 'partly');
  const nxt = m.plan.days.filter((d) => d.date >= after && d.sess && d.sess.code === 'THR')[0];
  const before = run({ ...c, activities: c.activities.filter((a) => a.id !== r1.id && a.id !== r2.id) }, after);
  const nb = before.plan.days.filter((d) => d.date >= after && d.sess && d.sess.code === 'THR')[0];
  assert.ok(nxt && nb, 'threshold planned after the two weak sessions');
  assert.ok(nxt.sess.struct.p < nb.sess.struct.p, 'targets lowered');
  assert.match(nxt.sess.adj, /Targets 2% lower: your last two threshold intervals sessions/);
  // one weak session: same targets (the "easy" rating that would raise them is ignored), with a note
  const fb = [{ id: 'r', type: 'rpe', created: d1 + 'T20:00:00Z', date: d1, activity: r1.id, value: 1 }];
  const one = run({ ...base(r1), feedback: fb }, add(d1, 1));
  const n1 = one.plan.days.filter((d) => d.date > d1 && d.sess && d.sess.code === 'THR')[0];
  assert.ok(n1, 'threshold planned after one weak session');
  assert.match(n1.sess.adj, /Same targets as last time \(2 of 2 intervals on /); assert.ok(!/higher/.test(n1.sess.adj));
    // nailed: no change, a note says so
  const good = ride(d1, key(THR, 0.99));
  const g = run(base(good), '2026-11-23');                 // next week: the threshold session is due again
  const ng = g.plan.days.filter((d) => d.sess && d.sess.code === 'THR')[0];
  assert.ok(ng, 'threshold planned after a nailed session');
  assert.match(ng.sess.adj, /You nailed your last threshold intervals session/);
}

console.log('coach compliance ok (engine v' + E.engineVersion + ')');
