// Strength profile and the pattern-based session model (B93): equipment filtering, gym days, substitutions, periodisation,
// placement, length, skip list, rotation, indoor rowing, defaults (no profile = B18 unchanged) and German. Synthetic fixture only.
//   TZ=Europe/Berlin node tests/test_coach_strength_profile.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine, S = E.strength;
const FIX = fs.readFileSync(here('fixtures/coach.json'), 'utf8');
const TODAY = '2026-11-23', T0 = '2026-11-20T08:00:00Z';
const LIB = S.library();
const J = (o) => JSON.parse(JSON.stringify(o));
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const ev = (date, extra = {}) => ({ id: 'e' + date, type: 'event', created: T0, date, name: 'Test A gravel', priority: 'A', value: 'A', sport: 'gravel', duration_h: 5, ...extra });
const prof = (p) => ({ id: 'strength', type: 'strength', created: T0, strength: p });
const strengthAct = (id, date) => ({ id, name: `Gym ${date}`, sport_type: 'WeightTraining', start: `${date}T18:00`, date, kind: 'training',
  dist: 0, mt: 2700, et: 2700, elev: 0, hr: null, maxhr: null, avgw: null, np: null, if: null, vi: null, tss: 25, method: 'hr',
  kj: null, ef: null, cad: null, re: null, trainer: false, z: null });
const run = (feedback = [], { today = TODAY, acts = [], lang } = {}) => {
  const c = JSON.parse(FIX);
  c.activities = c.activities.filter(a => !['WeightTraining', 'Workout'].includes(a.sport_type)).concat(acts);
  c.feedback = feedback;
  return J(E.model(c, today, lang ? { lang } : {}));
};
const extras = (m) => m.plan.days.filter(d => d.extra);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const BW = { where: 'home', equip: ['bodyweight'], minutes: 30 };
const GYM = { where: 'both', gym: true, gymDays: [2, 4], equip: ['dumbbells', 'bench'], dbMax: 20, minutes: 45, exp: 'some' };
const KBR = { where: 'home', equip: ['kettlebell', 'rower', 'mat'], kbKg: [12, 16], minutes: 30, exp: 'experienced', focus: ['strength'] };
const needs = (id, key) => (LIB[id].req || '').split('|').every(g => g.split('+').includes(key));      // the exercise cannot be done without `key`

// ── library and equipment ─────────────────────────────────────────────────────
test('library: every exercise has a pattern, level, cue and only known neighbours; the graph links the classic swaps', () => {
  for (const [id, e] of Object.entries(LIB)) {
    assert.ok(e.pattern && e.level >= 1 && e.level <= 3, id);
    for (const n of e.sub) assert.ok(LIB[n], `${id} → ${n}`);
  }
  const linked = (a, b) => LIB[a].sub.includes(b) || LIB[b].sub.includes(a);
  for (const [a, b] of [['goblet_squat', 'split_squat'], ['split_squat', 'bw_squat'], ['kb_swing', 'db_rdl'], ['db_rdl', 'glute_bridge'], ['pallof', 'bird_dog']])
    assert.ok(linked(a, b), `${a} ⇄ ${b}`);
  const pats = new Set(Object.values(LIB).map(e => e.pattern));
  for (const p of ['squat', 'hinge', 'single', 'push', 'pull', 'carry', 'anti_ext', 'anti_rot', 'anti_lat', 'rotation', 'mobility', 'power']) assert.ok(pats.has(p), p);
});

test('equipment filtering: nothing that needs dumbbells, kettlebells, a barbell or a gym without them, over 10 weeks', () => {
  for (let w = 0; w < 10; w++) {
    const m = run([prof(BW)], { today: addDays(TODAY, 7 * w) });
    for (const d of extras(m)) for (const e of d.extra.exercises) {
      assert.equal(e.id === 'goblet_squat' || LIB[e.id].load === 'ext', false, `${d.date} ${e.id} needs a weight`);
      for (const k of ['dumbbells', 'kettlebell', 'barbell', 'gym', 'rower', 'swissball', 'band']) assert.ok(!needs(e.id, k), `${d.date} ${e.id} needs ${k}`);
    }
  }
  const kb = S.session('STR', KBR, { weeks: 6, v: 300 });
  assert.ok(kb.exercises.every(e => !needs(e.id, 'dumbbells') && !needs(e.id, 'gym')), kb.exercises.map(e => e.id).join());
  assert.ok(kb.exercises.some(e => LIB[e.id].req.includes('kettlebell') || /kettlebell/.test(e.load)), 'the kettlebell is used: ' + kb.exercises.map(e => e.id + ' ' + e.load).join(' | '));
});

test('gym-only exercises only on gym days; with "gym" as the only place, heavy sessions only on gym days', () => {
  for (let w = 0; w < 8; w++) {
    for (const p of [GYM, { ...GYM, where: 'gym' }]) {
      const m = run([prof(p)], { today: addDays(TODAY, 7 * w) });
      for (const d of extras(m)) {
        const wd = new Date(d.date + 'T12:00:00').getDay() || 7, gymDay = p.gymDays.includes(wd);
        if (d.extra.place === 'gym') assert.ok(gymDay, `${d.date} gym session on a non-gym day`);
        if (!gymDay) assert.ok(d.extra.exercises.every(e => !needs(e.id, 'gym') && !needs(e.id, 'barbell')), `${d.date}: ${d.extra.exercises.map(e => e.id)}`);
        if (p.where === 'gym' && d.extra.code === 'STR' && !m.plan.notes.some(n => /No gym day fits/.test(n))) assert.ok(gymDay, `${d.date} strength off the gym days`);
      }
    }
  }
});

test('substitution: neighbours that fit the day, never the exercise itself, nothing the equipment rules out', () => {
  const s = S.subs('goblet_squat', BW).map(x => x.id);
  assert.ok(s.includes('split_squat') && s.includes('bw_squat') || s.includes('bulgarian_split_squat'), s.join());
  assert.ok(!s.includes('goblet_squat') && !s.includes('back_squat') && !s.includes('leg_press'));
  const k = J(S.subs('kb_swing', { where: 'home', equip: ['dumbbells'] }).map(x => x.id));
  assert.deepEqual(k.slice(0, 2), ['db_rdl', 'glute_bridge']);
  const p = S.subs('pallof', BW).map(x => x.id);
  assert.ok(p.includes('bird_dog'));
  const g = S.subs('back_squat', GYM, true).map(x => x.id);
  assert.ok(g.includes('goblet_squat') && g.includes('leg_press'));
  for (const d of extras(run([prof(GYM)]))) for (const e of d.extra.exercises) assert.ok(Array.isArray(e.subs) && e.subs.length <= 3 && !e.subs.some(x => x.id === e.id));
});

// ── periodisation ─────────────────────────────────────────────────────────────
const kinds = (m) => extras(m).map(d => d.extra.block);
test('periodisation: base foundation then heavy, build maintenance, peak and race week mobility, recovery deload', () => {
  const base = run([prof(BW)]);
  assert.deepEqual(kinds(base).sort(), ['aa', 'aa'], 'base, no strength history: two foundation sessions');
  const hist = [0, 1, 2].map(k => strengthAct(`88${k}`, addDays('2026-11-18', -7 * k)));
  assert.ok(kinds(run([prof(BW)], { acts: hist })).every(b => b === 'max'), 'after 3 weeks of strength: heavy');
  assert.deepEqual(kinds(run([prof({ ...BW, exp: 'none' })], { acts: hist })).sort(), ['aa', 'aa'], 'new to weights: 4 foundation weeks');
  const build = run([prof(BW), ev('2027-01-20')]);
  assert.equal(build.phase.key, 'build');
  assert.deepEqual(kinds(build).sort(), ['core', 'maint']);
  const peak = run([prof(BW), ev('2026-12-13')]);
  assert.equal(peak.phase.key, 'peak');
  assert.ok(kinds(peak).length >= 1 && kinds(peak).every(b => b === 'mob'));
  const rw = run([prof(BW), ev('2026-11-29')]);
  assert.ok(kinds(rw).every(b => b === 'mob'));
  const easy = run([prof(BW), { id: 'we', type: 'week_easy', created: T0, monday: TODAY }]);
  assert.equal(easy.plan.type, 'recovery');
  assert.deepEqual(kinds(easy).sort(), ['deload', 'mob']);
  const only = run([prof({ ...BW, focus: ['core'] }), { id: 'c', type: 'core', created: T0, value: 3 }]);
  assert.deepEqual(kinds(only).sort(), ['aa', 'core', 'core'], 'core focus: one strength session');
});

test('power moves only for experienced athletes (pogo hops also with the bone focus), never in foundation weeks or with jumping skipped', () => {
  const hist = [0, 1, 2].map(k => strengthAct(`77${k}`, addDays('2026-11-18', -7 * k)));
  const pw = (p) => extras(run([prof(p)], { acts: hist })).some(d => d.extra.exercises.some(e => e.pattern === 'power' || e.power));
  assert.ok(pw({ ...BW, exp: 'experienced', focus: ['strength'] }));
  assert.ok(!pw({ ...BW, exp: 'some', focus: ['strength'] }));
  assert.ok(pw({ ...BW, exp: 'some', focus: ['bone'] }));
  assert.ok(!pw({ ...BW, exp: 'experienced', focus: ['strength'], skip: ['jumping'] }));
  assert.ok(!extras(run([prof({ ...BW, exp: 'experienced', focus: ['strength'] })])).some(d => d.extra.exercises.some(e => e.power)), 'foundation weeks');
});

// ── placement ─────────────────────────────────────────────────────────────────
test('placement over 30 days: heavy never the day before a key session, 48 h between sessions, preferred days win', () => {
  for (let k = 0; k < 30; k += 3) {
    const today = addDays('2026-10-19', k);
    for (const fb of [[prof(BW)], [prof(GYM)], [prof(BW), ev(addDays(today, 60))]]) {
      const m = run(fb, { today });
      const idx = m.plan.days.map((d, i) => (d.extra ? i : -1)).filter(i => i >= 0);
      for (const i of idx) {
        const d = m.plan.days[i], next = m.plan.days[i + 1];
        if (d.extra.code === 'STR') assert.ok(!(next && next.sess && next.sess.key), `${today} ${d.weekday}: heavy before a key session`);
      }
      for (let a = 1; a < idx.length; a++) assert.ok(idx[a] - idx[a - 1] >= 2, `${today}: two sessions within 48 h`);
    }
  }
  const pref = run([prof({ ...BW, days: [5] })]);                       // Friday: not before a key session in the fixture week
  assert.ok(extras(pref).some(d => d.weekday === 'Fri'), extras(pref).map(d => d.weekday).join());
});

test('a strength session yesterday (Sunday) keeps Monday free of heavy work', () => {
  const m = run([prof(BW)], { acts: [strengthAct('5551', '2026-11-22')] });
  const mon = m.plan.days[0];
  assert.ok(!(mon.extra && mon.extra.code === 'STR'));
});

// ── length, skip list, rotation ───────────────────────────────────────────────
test('length: every session fits the preferred length (core ≤ 30, mobility ≤ 20, maintenance and deload ≤ 30 min)', () => {
  for (const minutes of [15, 30, 45, 60]) for (const p of [BW, GYM, KBR]) for (const kind of ['STR', 'MAINT', 'DELOAD', 'CORE', 'MOB']) for (const weeks of [0, 5]) {
    const s = S.session(kind, { ...p, minutes }, { weeks, v: 2900, gym: p === GYM });
    const cap = kind === 'CORE' ? Math.min(minutes, 30) : kind === 'MOB' ? Math.min(minutes, 20) : kind === 'STR' ? minutes : Math.min(minutes, 30);
    assert.ok(s.minutes <= cap + 4, `${kind} ${minutes} min: ${s.minutes} (${s.exercises.length} exercises)`);
    assert.ok(s.exercises.filter(e => !e.warm).length >= 2, `${kind} ${minutes}: at least two exercises`);
    // heavy weeks use the time; foundation weeks (short rests, lighter) stay around 40 min on purpose
    if (kind === 'STR' && minutes >= 45) assert.ok(s.minutes >= (weeks ? minutes : 45) - 15, `${kind} ${minutes}: uses the time (${s.minutes})`);
  }
});

test('skip list: exercise ids and body areas never appear', () => {
  const skip = ['overhead', 'deep_knee', 'floor', 'push_up', 'split_squat'];
  for (let w = 0; w < 6; w++) for (const p of [BW, GYM]) {
    const m = run([prof({ ...p, skip })], { today: addDays(TODAY, 7 * w) });
    for (const d of extras(m)) for (const e of d.extra.exercises) {
      assert.ok(!skip.includes(e.id) && !LIB[e.id].areas.some(a => skip.includes(a)), `${d.date} ${e.id}`);
      for (const s of e.subs) assert.ok(!skip.includes(s.id) && !LIB[s.id].areas.some(a => skip.includes(a)), `sub ${s.id}`);
    }
  }
});

test('rotation: no identical core session within 6 weeks; main lifts stay for a 4-week block, then rotate', () => {
  const sig = (s) => JSON.stringify(s.exercises.map(e => [e.id, e.dose]));
  for (const p of [BW, GYM]) {
    const core = [0, 1, 2, 3, 4, 5].map(w => sig(S.session('CORE', p, { v: 2904 + w })));
    assert.equal(new Set(core).size, 6, `${p.where}: ${core.length} weeks`);
    const lifts = (v) => S.session('STR', p, { weeks: 5, v, gym: p === GYM }).exercises.filter(e => ['squat', 'single', 'hinge'].includes(e.pattern)).map(e => e.id).join();
    assert.equal(lifts(2904), lifts(2907), `${p.where}: same lifts within the block`);
  }
  const blocks = new Set([2904, 2908, 2912, 2916].map(v => S.session('STR', GYM, { weeks: 5, v, gym: true }).exercises.map(e => e.id).join()));
  assert.ok(blocks.size >= 2, 'lifts rotate between blocks');
  const a = S.session('STR', GYM, { weeks: 5, v: 2904, k: 0, gym: true }), b = S.session('STR', GYM, { weeks: 5, v: 2904, k: 1, gym: true });
  assert.notEqual(sig(a), sig(b), 'two strength sessions in a week: A and B');
});

// ── output, rowing, defaults, German ──────────────────────────────────────────
test('output: name, why, place, sets × reps, load guidance, rest and pairs', () => {
  const hist = [0, 1, 2].map(k => strengthAct(`66${k}`, addDays('2026-11-18', -7 * k)));
  const m = run([prof(GYM)], { acts: hist });
  const st = extras(m).find(d => d.extra.code === 'STR');
  assert.ok(st && st.extra.why && st.extra.place && st.extra.block === 'max' && /^Strength: heavy/.test(st.extra.name));
  for (const e of st.extra.exercises) {
    assert.match(e.dose, /^(\d+ × |5 min)/);
    assert.ok(e.load && typeof e.load === 'string');
    if (!e.warm) assert.ok(e.group && (e.rest === 0 || e.restText), `${e.id} group and rest`);
  }
  const main = st.extra.exercises.find(e => e.pattern === 'squat' || e.pattern === 'single');
  assert.match(main.dose, /× 4–6|× 8–12/);
  assert.match(main.load, /reps in reserve|lowering/);
});

test('indoor rowing: an easy-row alternative on easy days only with a rower; load from duration and effort', () => {
  const z2 = S.row('z2', 60), i = S.row('int', 75);
  assert.equal(z2.tss, 49); assert.equal(z2.minutes, 60);
  assert.ok(i.tss > 35 && i.tss < 50 && i.minutes === 46);
  assert.equal(S.row('z2', 180).minutes, 60, 'at most an hour');
  const m = run([prof(KBR)]);
  const rows = m.plan.days.filter(d => d.sess && d.sess.row);
  assert.ok(rows.length >= 1);
  for (const d of rows) assert.ok(['END', 'REC', 'ENDR', 'RECR'].includes(d.sess.code) || (d.sess.key && (!m.phase || m.phase.key === 'base')), d.sess.code);
  assert.ok(!run([prof(BW)]).plan.days.some(d => d.sess && d.sess.row), 'no rower, no rowing');
  assert.ok(!run([]).plan.days.some(d => d.sess && d.sess.row), 'no profile, no rowing');
  const st = S.session('STR', KBR, { weeks: 5, v: 2904 });
  assert.equal(st.exercises[0].id, 'row_warm', 'the rower is the warm-up');
});

test('defaults: no profile (or a cleared one) is exactly the B18 plan; model.strength shows the defaults', () => {
  const plain = run([]), cleared = run([prof(BW), { id: 'strength', type: 'strength', created: '2026-11-21T08:00:00Z', value: null }]);
  assert.deepEqual(cleared.plan, plain.plan);
  assert.equal(plain.strength.set, false);
  assert.equal(plain.strength.count, 2);
  assert.deepEqual(J(plain.strength.stored), J(S.clean({})));
  assert.ok(extras(plain).every(d => d.extra.place === undefined && d.extra.block === undefined), 'B18 output has no profile fields');
  assert.ok(run([prof(BW)]).strength.set);
  assert.deepEqual(plain.strength.options.minutes, [15, 30, 45, 60]);
});

test('German: the strength sessions, rowing and settings labels are complete', () => {
  run([prof(BW)], { lang: 'de' });                                       // warm the table
  const before = new Set(E.de.missing());
  const fresh = [];
  for (const p of [BW, GYM, KBR, { ...KBR, exp: 'some', focus: ['bone', 'mobility', 'resilience'] }])
    for (const fb of [[], [ev('2027-01-20')], [ev('2026-12-13')], [{ id: 'we', type: 'week_easy', created: T0, monday: TODAY }]]) {
      const m = run([prof(p), ...fb], { lang: 'de' });
      for (const d of extras(m)) for (const t of [d.extra.name, d.extra.desc, d.extra.why, ...d.extra.exercises.flatMap(e => [e.name, e.cue, e.load, e.equip, e.focus, e.dose, e.restText || ''])])
        assert.ok(!/\b(the|your|and|with|reps|per side|Rest|weight|Hold|easy)\b/.test(t), `English left: ${t}`);
      for (const d of m.plan.days) if (d.sess && d.sess.row) assert.ok(!/\b(Rower|easy|About)\b/.test(d.sess.row.text), d.sess.row.text);
      assert.ok(!/\b(Home|gym|week|pieces)\b/.test(m.strength.summary), m.strength.summary);
      for (const o of Object.values(m.strength.options)) if (Array.isArray(o)) for (const x of o) if (x && x.label) fresh.push(x.label);
    }
  const miss = J(E.de.missing().filter(x => !before.has(x)));
  assert.deepEqual(miss, []);
  assert.ok(fresh.includes('Kurzhanteln') && fresh.includes('Rudergerät') && fresh.includes('Tiefe Kniebeuge'));
});

// ── Plan tab: future weeks carry the full extra session (not only name and minutes) ──
test('season days: a future week extra has desc and exercises, same fields as the current week', () => {
  const c = JSON.parse(FIX); c.feedback = [prof(GYM)];
  const m = J(E.model(c, TODAY));
  const weeks = m.season.weeks.filter(w => !w.current).slice(0, 4);
  let n = 0;
  for (const w of weeks) {
    const sw = J(E.seasonWeek(c, w.monday, TODAY));
    for (const d of sw.days.filter(d => d.extra)) {
      n++;
      assert.ok(d.extra.desc && d.extra.exercises && d.extra.exercises.length, `${d.date} extra has no detail`);
      assert.equal(typeof d.extra.dur, 'string');
    }
  }
  assert.ok(n > 0, 'no future extras found');
  const cur = m.plan.days.find(d => d.extra), sd = J(E.seasonWeek(c, m.plan.days[0].date, TODAY));
  if (cur && sd) { const x = sd.days.find(d => d.date === cur.date); if (x && x.extra) assert.deepEqual(Object.keys(x.extra).sort(), Object.keys(cur.extra).sort()); }
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 6).join('\n     ')); }
}
if (failed) { console.error(failed + ' of ' + tests.length + ' failed'); process.exit(1); }
console.log('coach strength profile: ' + tests.length + ' tests passed (engine v' + E.engineVersion + ')');
