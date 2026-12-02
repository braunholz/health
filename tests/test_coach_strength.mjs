// Core, strength and mobility sessions (B18): library, templates per phase, progression over weeks, recovery-week
// deload and the rating nudge. Synthetic fixture only.
//   TZ=Europe/Berlin node tests/test_coach_strength.mjs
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
const TODAY = '2026-11-23';                       // Monday after the export (as in test_coach_events)
const T0 = '2026-11-20T08:00:00Z';
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: T0, date, name: extra.name || `${prio} ${sport} ${date}`,
  priority: prio, value: prio, sport, ...extra });
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// a fixture with no strength history, optional strength activities (Wednesday of each given week offset, weeks back from today)
const strengthAct = (id, date) => ({ id, name: `Gym ${date}`, sport_type: 'WeightTraining', start: `${date}T18:00`, date, kind: 'training',
  dist: 0, mt: 2700, et: 2700, elev: 0, hr: null, maxhr: null, avgw: null, np: null, if: null, vi: null, tss: 25, method: 'hr',
  kj: null, ef: null, cad: null, re: null, trainer: false, z: null });
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const base = (feedback = [], acts = [], today = TODAY, extra = {}) => {
  const c = { ...JSON.parse(JSON.stringify(FIX)), ...extra };
  c.activities = c.activities.filter(a => !['WeightTraining', 'Workout'].includes(a.sport_type)).concat(acts);
  c.feedback = feedback;
  return JSON.parse(E.modelJSON(JSON.stringify(c), today));
};
const extras = (m) => m.plan.days.filter(d => d.extra);
const codeOf = (d) => d.extra.code;
const strDose = (m) => { const d = extras(m).find(x => x.extra.code === 'STR'); return d ? d.extra.exercises.find(e => e.id === 'goblet_squat').reps : null; };

// ── library and templates ─────────────────────────────────────────────────────
test('the library has the cyclist exercises from the backlog, each with name, cue, equipment and focus', () => {
  const want = ['plank', 'side_plank', 'dead_bug', 'bird_dog', 'glute_bridge', 'single_leg_bridge', 'copenhagen', 'clamshell',
    'goblet_squat', 'split_squat', 'bulgarian_split_squat', 'step_up', 'rdl_single', 'hip_hinge', 'calf_raise', 'push_up', 'row',
    'hip_flexor', 'thoracic_rotation', 'hip_switch'];
  for (const k of want) assert.ok(E.strengthSession && k, k);
  const ids = new Set();
  for (const k of ['CORE', 'STR', 'MAINT', 'MOB']) E.strengthSession(k, 0).exercises.forEach(e => ids.add(e.id));
  for (const k of ['plank', 'side_plank', 'dead_bug', 'bird_dog', 'glute_bridge', 'copenhagen', 'goblet_squat', 'rdl_single',
    'bulgarian_split_squat', 'push_up', 'row', 'calf_raise', 'hip_flexor', 'thoracic_rotation', 'hip_switch', 'cat_cow',
    'clamshell', 'single_leg_bridge', 'split_squat', 'step_up', 'hip_hinge']) assert.ok(ids.has(k), `${k} is in no template`);
  for (const k of ['CORE', 'STR', 'MAINT', 'MOB']) for (const e of E.strengthSession(k, 0).exercises) {
    assert.ok(e.name && e.cue && e.equip && e.focus, `${e.id}: name, cue, equipment and focus`);
    assert.ok(e.cue.length < 110 && !e.cue.includes('\n'), `${e.id}: one-line cue`);
    assert.match(e.dose, /^\d+ × \d+/, `${e.id}: sets × reps or time`);
  }
});

test('templates: core 20 min with 3 rounds, strength 30–40 min, maintenance shorter, mobility about 15 min', () => {
  for (const st of [0, 1, 2]) {
    const core = E.strengthSession('CORE', st), str = E.strengthSession('STR', st), maint = E.strengthSession('MAINT', st), mob = E.strengthSession('MOB', st);
    assert.ok(core.minutes >= 18 && core.minutes <= 25, `core ${core.minutes} min at step ${st}`);
    assert.equal(core.rounds, 3);
    assert.ok(str.minutes >= 30 && str.minutes <= 40, `strength ${str.minutes} min at step ${st}`);
    assert.ok(maint.minutes < str.minutes && maint.minutes >= 18, `maintenance ${maint.minutes} min`);
    assert.ok(mob.minutes >= 10 && mob.minutes <= 18, `mobility ${mob.minutes} min`);
    assert.equal(str.code, 'STR'); assert.equal(maint.code, 'STR'); assert.equal(mob.code, 'MOB'); assert.equal(core.code, 'CORE');
  }
});

// ── templates per phase (through the model) ──────────────────────────────────
test('base or no race: the first session of the week is progressive strength, the others core', () => {
  const m = base();
  const xs = extras(m).map(codeOf);
  assert.ok(xs.length >= 2, `plain week has core: ${xs}`);
  assert.equal(xs.filter(c => c === 'STR').length, 1, `one strength session: ${xs}`);
  assert.ok(xs.filter(c => c === 'CORE').length === xs.length - 1, xs.join(','));
  const st = extras(m).find(d => d.extra.code === 'STR');
  assert.match(st.extra.desc, /Progressive: step 1 of 3/);
  assert.ok(!st.extra.maintenance);
});

test('build (a race in about 8 weeks): one maintenance strength session, the rest core', () => {
  const m = base([ev('a1', '2027-01-20', 'A', 'gravel', { duration_h: 5 })]);
  assert.equal(m.phase.key, 'build');
  const xs = extras(m);
  assert.ok(xs.length >= 2);
  const st = xs.filter(d => d.extra.code === 'STR');
  assert.equal(st.length, 1); assert.equal(st[0].extra.maintenance, true); assert.equal(st[0].extra.name, 'Strength maintenance');
  assert.ok(xs.filter(d => d.extra.code === 'CORE').length === xs.length - 1);
});

test('peak and race season: mobility only, no core and no strength', () => {
  const m = base([ev('a2', '2026-12-13', 'A', 'gravel', { duration_h: 5 })]);            // 20 days out: peak
  assert.equal(m.phase.key, 'peak');
  assert.ok(extras(m).length >= 1);
  assert.ok(extras(m).every(d => d.extra.code === 'MOB'), extras(m).map(codeOf).join(','));
});

test('race week: mobility only', () => {
  const m = base([ev('a3', '2026-11-29', 'A', 'gravel', { duration_h: 5 })]);
  assert.equal(m.phase.key, 'raceweek');
  assert.ok(extras(m).every(d => d.extra.code === 'MOB'));
  assert.ok(!extras(m).some(d => ['Sat', 'Fri', 'Sun'].includes(d.weekday)), 'no mobility on the race or around it either');
});

// ── recovery-week deload ──────────────────────────────────────────────────────
test('a recovery week (ill this week, back on the easy side) is mobility only and marked as a deload', () => {
  const fb = [{ id: 's1', type: 'sick', created: T0, date: '2026-11-20', value: 'neck' }, { id: 'w1', type: 'well', created: T0, date: '2026-11-22' }];
  const m = base(fb);
  assert.equal(m.plan.type, 'recovery');
  const xs = extras(m);
  assert.ok(xs.length >= 1);
  assert.ok(xs.every(d => d.extra.code === 'MOB' && d.extra.deload === true), xs.map(codeOf).join(','));
  assert.ok(xs.every(d => d.extra.minutes <= 18));
});

// ── progression across weeks ──────────────────────────────────────────────────
// strength in the last n weeks (Wednesdays, counted back from last week): the goblet squat reps step up every two weeks
const weeksWithStrength = (n) => Array.from({ length: n }, (_, k) => strengthAct(`9${k}0001`, addDays('2026-11-18', -7 * k)));
test('progression: one step every two weeks of strength work, capped at two steps', () => {
  const reps = [0, 1, 2, 3, 4, 5, 6].map(n => strDose(base([], weeksWithStrength(n))));
  // goblet squat reps: 0–1 weeks of strength: base; 2–3: one step up; 4 and more: two steps (the cap)
  assert.equal(reps[0], reps[1], 'no step after one week');
  assert.ok(reps[2] > reps[1] && reps[3] === reps[2], `step after two weeks: ${reps.join(' | ')}`);
  assert.ok(reps[4] > reps[3] && reps[5] === reps[4] && reps[6] === reps[5], `step after four weeks and then capped: ${reps.join(' | ')}`);
});

test('progression: a week without strength breaks the run', () => {
  const acts = [strengthAct('9a', '2026-11-18'), strengthAct('9b', '2026-11-04')];       // last week and three weeks back
  const m1 = base([], [strengthAct('9c', '2026-11-18')]);
  const m2 = base([], acts);
  assert.equal(strDose(m1), strDose(base([], [])), 'one week of strength is still step 0');
  assert.equal(strDose(m2), strDose(m1), 'a gap week resets the run');
});

// ── the rating nudge ──────────────────────────────────────────────────────────
test('rating nudge: an easy last strength session makes the next one a step harder, couldn\'t-finish two steps easier', () => {
  const last = strengthAct('990001', '2026-11-22');                                       // yesterday
  const plain = strDose(base([], [last]));
  const easy = strDose(base([{ id: 'r1', type: 'rpe', created: T0, date: '2026-11-22', activity: 990001, value: 1 }], [last]));
  // couldn't finish: two steps down, so it is tested after four weeks of strength (two steps up from the history)
  const hist = weeksWithStrength(4);
  const histPlain = strDose(base([], hist.concat(last)));
  const hard = strDose(base([{ id: 'r2', type: 'rpe', created: T0, date: '2026-11-22', activity: 990001, value: 5 }], hist.concat(last)));
  const f = (s) => parseInt(s, 10);
  assert.ok(f(easy) > f(plain), `easy ${easy} vs plain ${plain}`);
  assert.ok(f(hard) < f(histPlain), `couldn't finish ${hard} vs plain ${histPlain}`);
  const note = base([{ id: 'r1', type: 'rpe', created: T0, date: '2026-11-22', activity: 990001, value: 1 }], [last]).plan.notes;
  assert.ok(note.some(n => /step harder/.test(n)), 'the nudge is said in the notes');
});

test('rating nudge only touches the next strength session of the week', () => {
  const last = strengthAct('990001', '2026-11-22');
  const m = base([{ id: 'r1', type: 'rpe', created: T0, date: '2026-11-22', activity: 990001, value: 1 }], [last]);
  const plain = base([], [last]);
  const core = (x) => x.plan.days.filter(d => d.extra && d.extra.code === 'CORE').map(d => d.extra.exercises.map(e => e.dose).join(';'));
  assert.deepEqual(core(m), core(plain), 'core sessions keep their dose');
  assert.notEqual(strDose(m), strDose(plain), 'the strength session takes the nudge');
});

// ── the planned sessions never put strength the day before a key session ──────
test('no strength session the day before a key session, across weeks', () => {
  for (let k = 0; k < 40; k += 2) {
    const today = addDays('2026-10-19', k);
    for (const fb of [[], [ev('a4', addDays(today, 30), 'A', 'gravel', { duration_h: 5 })]]) {
      const m = base(fb, [], today);
      m.plan.days.forEach((d, i) => {
        const next = m.plan.days[i + 1];
        if (d.extra && d.extra.code === 'STR' && next && next.sess && next.sess.key)
          assert.fail(`${today} ${d.weekday}: strength before a key session`);
      });
    }
  }
});

test('the extra exposes its exercises and total time', () => {
  const m = base();
  const x = extras(m)[0].extra;
  assert.ok(Array.isArray(x.exercises) && x.exercises.length >= 6);
  assert.ok(x.minutes >= 18 && x.minutes <= 40);
  assert.equal(typeof x.dur, 'string');
  assert.ok(x.exercises.every(e => typeof e.name === 'string' && typeof e.dose === 'string' && typeof e.cue === 'string'));
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 4).join('\n     ')); }
}
if (failed) { console.error(failed + ' of ' + tests.length + ' failed'); process.exit(1); }
console.log('coach strength: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
