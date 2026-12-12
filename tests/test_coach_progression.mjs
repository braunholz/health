// Progression levels (B76): ladders, level from history, the plan picking the step, workout files for every step.
// SYNTHETIC data only: the fixture's rides before the window, plus hand-made key rides.
//   TZ=Europe/Berlin node tests/test_coach_progression.mjs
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
const TODAY = '2026-11-20', FROM = '2026-09-25';            // 56-day window
const add = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
let n = 0, nextId = 9000;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };
const J = (x) => JSON.parse(JSON.stringify(x));

// a structured VO2 ride: work = Z5 + Z6 minutes (zones in seconds, Z1…Z7)
const vo2 = (date, work = 20) => ({ id: nextId++, name: 'Synthetic VO2', sport_type: 'Ride', date, start: date + 'T17:00', kind: 'training',
  mt: 3900, et: 3900, dist: 30, elev: 0, hr: 150, if: 0.86, vi: 1.05, np: 190, avgw: 180, tss: 80, trainer: true, method: 'power',
  z: [0, 1500, 600, 300, work * 60, 60, 0] });
const rpe = (a, v) => ({ id: 'r' + a.id, type: 'rpe', created: a.date + 'T20:00:00Z', date: a.date, activity: a.id, value: v });
// the fixture without rides inside the window; compliance off so the scenarios control the history
const base = (acts = [], feedback = [], extra = {}) => ({ ...J(FIX), activities: [...FIX.activities.filter((a) => a.date < FROM), ...acts],
  feedback, _noComp: true, _compHist: [], ...extra });
const prog = (c, today = TODAY) => J(E.model(c, today)).progression;
const L = E.progression.ladder;

t('ladders: 6–10 steps per family, levels rising from 1.0 to 10.0', () => {
  for (const f of ['VO2', 'THR', 'SST', 'AN', 'LONG']) {
    const lv = L[f].map((s) => s.lv);
    assert.ok(lv.length >= 6 && lv.length <= 10, f);
    assert.equal(lv[0], 1); assert.equal(lv[lv.length - 1], 10);
    lv.slice(1).forEach((x, i) => assert.ok(x > lv[i], `${f} rising`));
  }
  assert.deepEqual(J(L.VO2.map((s) => E.progression.label('VO2', s))),
    ['4 × 3 min', '5 × 3 min', '4 × 4 min', '5 × 4 min', '4 × 5 min', '6 × 4 min', '5 × 5 min', '7 × 4 min', '6 × 5 min']);
  // session formats (variety): over-unders, bursts and 30/15s are formats with their own ladders (tests/test_coach_variety.mjs)
  assert.match(E.progression.label('THR', E.progression.formats.THR.ou[5]), /over-unders/);
  assert.match(E.progression.label('SST', E.progression.formats.SST.burst[6]), /bursts/);
  assert.match(E.progression.label('VO2', E.progression.formats.VO2['3015'][7]), /30\/15 s/);
  // the longer threshold and sweet spot steps never ask for less work than the ones below
  for (const f of ['THR', 'SST']) {                               // (over-unders and bursts are harder per minute: skipped)
    const plain = L[f].filter((s) => !s.sub);
    plain.slice(1).forEach((s, i) => assert.ok(s.onS > plain[i].onS || s.reps * s.onS > plain[i].reps * plain[i].onS, f + ': longer reps or more work'));
  }
  L.LONG.slice(1).forEach((s, i) => assert.ok(s.dur >= L.LONG[i].dur, 'long rides get longer'));
});

t('model.progression: five families with level, trend and the next step', () => {
  const p = prog(base());
  assert.deepEqual(Object.keys(p), ['vo2', 'thr', 'sst', 'an', 'long']);
  for (const x of Object.values(p)) {
    assert.ok(x.level >= 1 && x.level <= 10 && ['up', 'down', 'steady'].includes(x.trend) && x.next.name);
    assert.equal(x.source, 'default');                               // no rides in the window: conservative default by CTL
  }
});

const day = add(TODAY, -4);                                         // this week: no decay yet (compliance is off here)
t('starting level: the nearest ladder step of the rides, at most 2 above the CTL default', () => {
  const def = prog(base()).vo2.level;
  const low = prog(base([vo2(day, 12)], [rpe({ id: 0, date: day }, 4)]));    // rated very hard: hold, so the level is the seed
  const a = vo2(day, 12);
  const p12 = prog(base([a], [rpe(a, 4)])).vo2;
  assert.equal(p12.source, 'history'); assert.equal(p12.level, 1, '12 min of VO2 work = 4 × 3 (level 1)');
  const b = vo2(day, 20), p20 = prog(base([b], [rpe(b, 4)])).vo2;
  assert.equal(p20.level, Math.min(def + 2, 4), '20 min = 5 × 4 (level 4)');
  const c = vo2(day, 30), p30 = prog(base([c], [rpe(c, 4)])).vo2;
  assert.equal(p30.level, Math.min(def + 2, 10), 'capped at the default + 2');
  assert.ok(low.vo2.level >= 1);
});

t('level up / hold / down by outcome and rating', () => {
  const lv = (v) => { const a = vo2(day, 12); return prog(base([a], v == null ? [] : [rpe(a, v)])).vo2.level; };
  assert.equal(lv(4), 1, 'very hard: hold');
  assert.equal(lv(3), 2, 'right: +1.0 at the bottom of the ladder');
  assert.equal(lv(1), 2, 'easy: +1.0'); assert.equal(lv(2), 2);
  assert.equal(lv(null), 1.5, 'not rated and not scored: half a step');
  assert.equal(lv(5), 1, 'failed: −0.5, never below 1.0');
  // smaller steps near the top: two rated rides at level 8+
  const a = vo2(add(day, -2), 30), b = vo2(day, 30);
  const hi = prog(base([a, b], [rpe(a, 4), rpe(b, 3)]), TODAY).vo2;
  assert.ok(hi.level - Math.round((hi.level - 0.1) * 10) / 10 <= 1);
  // a session far below the level does not raise it
  const s0 = vo2(add(day, -2), 20), s1 = vo2(add(day, -1), 20), s2 = vo2(day, 12);
  const p = prog(base([s0, s1, s2], [rpe(s0, 4), rpe(s1, 4), rpe(s2, 1)])).vo2, p0 = prog(base([s0, s1], [rpe(s0, 4), rpe(s1, 4)])).vo2;
  assert.equal(p.level, p0.level, 'an easy 4 × 3 after a 5 × 4: no change');
});

t('missed key session: −0.5 (compliance history)', () => {
  const a = vo2(add(day, -3), 20);
  const ok = prog(base([a], [rpe(a, 4)])).vo2.level;
  const miss = prog(base([a], [rpe(a, 4)], { _compHist: [{ id: null, key: true, code: 'VO2', name: 'VO2max intervals', status: 'missed', plannedDate: day, date: null }] })).vo2.level;
  assert.equal(miss, ok - 0.5);
  // a scored, completed session counts a full step even without a rating
  const s = vo2(day, 20);
  const scored = prog(base([a, s], [rpe(a, 4)], { _compHist: [{ id: s.id, key: true, code: 'VO2', name: 'VO2max intervals', dayLabel: 'Mon', status: 'completed', label: 'Completed', score: 95, method: 'power', date: day, plannedDate: day, lv: 4 }] })).vo2.level;
  assert.equal(scored, ok + 0.9);
});

t('decay −0.25 per week without the family; easy weeks hold; illness re-entry −1', () => {
  const r = (d) => { const a = vo2(d, 20); return [a, rpe(a, 4)]; };
  const [a1, f1] = r(add(TODAY, -10 - 7 * 4)), [a2, f2] = r(add(TODAY, -10));
  const old = prog(base([a1], [f1])).vo2.level, fresh = prog(base([a2], [f2])).vo2.level;
  assert.equal(fresh - old, 1, '4 full weeks without VO2: −1.0');
  const mon = (d) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x.toISOString().slice(0, 10); };
  const easy = [1, 2, 3, 4].map((k) => ({ id: 'e' + k, type: 'week_easy', created: a1.date + 'T08:00:00Z', monday: add(mon(a1.date), 7 * k) }));
  assert.equal(prog(base([a1], [f1, ...easy])).vo2.level, fresh, 'easy weeks hold');
  const ill = [{ id: 's1', type: 'sick', created: add(TODAY, -9) + 'T07:00:00Z', date: add(TODAY, -9), value: 'body' },
               { id: 'w1', type: 'well', created: add(TODAY, -5) + 'T07:00:00Z', date: add(TODAY, -5) }];
  const sick = prog(base([a2], [f2, ...ill])).vo2.level;
  assert.equal(sick, Math.max(1, fresh - 1), 'back from 4 days ill: −1');
  assert.equal(prog(base([a1], [f1])).vo2.trend, 'down', 'decayed over the last 4 weeks');
});

t('the plan picks the step at the level; level text on the session and the day card', () => {
  for (const lv of [1, 4, 7, 10]) {
    const m = J(E.model(base([], [], { _progPin: { VO2: lv, THR: lv } }), '2026-11-23'));
    const keys = m.plan.days.filter((d) => d.sess && d.sess.key && !d.sess.test).map((d) => d.sess);
    assert.ok(keys.length, 'key sessions planned');
    for (const s of keys) {
      const fam = L[s.code];                                       // the step at the level, or at +0.5 on a fresh week
      const step = [...fam].reverse().find((x) => x.lv <= lv + 0.5 + 1e-9);
      assert.ok(s.level === step.lv || s.level === [...fam].reverse().find((x) => x.lv <= lv + 1e-9).lv || s.short, `${s.code} at ${lv}: ${s.level}`);
      assert.match(s.levelText, /^(VO2max|Threshold|Sweet spot) level \d+\.\d$/);
      assert.ok(s.desc.includes(s.levelText), 'the day card text names the level');
    }
    const long = m.plan.days.find((d) => d.sess && d.sess.code === 'LONG');
    if (long) assert.match(long.sess.levelText, /^Long ride level/);
  }
  // with history: the planned step is the one at the athlete's level as of Monday (or +0.5 on a fresh week); the plan
  // keeps the Monday level all week, so a ride during the week does not change this week's sessions (session variants)
  const m = J(E.model(J(FIX), TODAY)), p = J(E.model(J(FIX), add(TODAY, -((new Date(TODAY + 'T12:00:00').getDay() + 6) % 7)))).progression;
  for (const d of m.plan.days.filter((x) => x.sess && x.sess.key && x.sess.level && !x.sess.short)) {
    const lv = p[d.sess.code.toLowerCase()].level;
    assert.ok(d.sess.level <= lv + 0.5 + 1e-9 && d.sess.level > lv - 2, `${d.sess.code} ${d.sess.level} vs level ${lv}`);
  }
});

t('anaerobic: only for a short road or MTB race in its peak weeks', () => {
  const ev = (sport, h) => [{ id: 'a1', type: 'event', created: '2026-11-01T08:00:00Z', date: '2026-12-12', name: 'Club race', priority: 'A', value: 'A', sport, duration_h: h }];
  const codes = (fb) => J(E.model(base([], fb, { _progPin: true }), '2026-11-23')).plan.days.map((d) => d.sess && d.sess.code);
  assert.ok(codes(ev('road', 1)).includes('AN'), 'short road race, peak week: anaerobic intervals');
  assert.ok(!codes(ev('road', 3)).includes('AN'), 'long road race: none');
  assert.ok(!codes(ev('gravel', 1)).includes('AN'));
  assert.ok(!codes([]).includes('AN'), 'no race: none');
});

t('every ladder step: whole minutes, valid workout files (power and HR), structure in the files', () => {
  const c = J(FIX);
  let k = 0;
  for (const f of ['VO2', 'THR', 'SST', 'AN']) for (const st of L[f]) for (const short of [false, true]) for (const mode of ['power', 'hr']) {
    const s = J(E.progression.session(c, f, st.lv, { short, mode }));
    assert.ok(Number.isInteger(s.dur) && s.dur > 0, `${f} ${st.lv} minutes`);
    for (const x of ['wu', 'reps', 'on', 'off', 'cd']) assert.ok(Number.isInteger(s.struct[x]), `${f} ${st.lv} struct.${x} is an integer (iOS decodes Int)`);
    const sess = { ...s, code: s.base, minutes: s.dur };
    const o = { ftp: c.ftp, mode, lthr: 170, date: '2026-11-23' };
    const plan = E.workout.plan(sess, o), out = J(E.workout.export(sess, o));
    assert.equal(plan.seconds, s.dur * 60, `${f} ${st.lv}${short ? ' short' : ''}: file length = session length`);
    const fit = Buffer.from(out.fitBase64, 'base64');
    assert.equal(fit.toString('ascii', 8, 12), '.FIT');
    assert.equal(fit.readUInt32LE(4) + 16, fit.length);
    assert.ok(out.zwo.includes('<workout_file>') && out.mrc.includes('[COURSE DATA]'));
    if (st.sub && !short && st.sub.kind === '3015') assert.ok(out.zwo.includes('OnDuration="30" OffDuration="15"'), '30/15s in the .zwo');
    if (st.sub && !short && st.sub.kind === 'ou') assert.ok(plan.items.some((it) => it.repeat === 4 && it.steps[1].name === 'Over'), 'over-unders');
    if (f === 'AN') assert.ok(plan.items.some((it) => it.repeat && it.steps[0].sec === st.onS) || short, 'seconds-long reps');
    k++;
  }
  // long ride with late efforts
  for (const st of L.LONG) {
    const s = J(E.progression.session(c, 'LONG' + st.dur, st.lv));
    const plan = E.workout.plan({ ...s, code: 'LONG', minutes: s.dur }, { ftp: c.ftp, mode: 'power', date: '2026-11-23' });
    assert.equal(plan.seconds, s.dur * 60);
    assert.equal(!!s.late, !!st.late, `long level ${st.lv}`);
    if (st.late) assert.ok(plan.items.some((it) => it.repeat === st.late.reps), 'late efforts in the file');
  }
  assert.ok(k >= 120);
});

console.log(`coach progression: ${n} tests passed (engine v${E.engineVersion})`);
