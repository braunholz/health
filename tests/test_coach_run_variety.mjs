// Run session formats (B91): the four run key families (VO2max, threshold, tempo, hills) rotate across formats with their
// own ladders on the shared level scale, weighted by phase, run race distance and the best-effort limiter. SYNTHETIC data
// only (tests/fixtures/coach.json plus hand-made runs, best efforts and events).
//   TZ=Europe/Berlin node tests/test_coach_run_variety.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine, R = E.run, P = E.progression;
const FIX = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
const J = (x) => JSON.parse(JSON.stringify(x));
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const FAMS = ['RVO2', 'RTHR', 'RTMP', 'RHIL'], ORDER = R.formatOrder, V = R.variants, CL = R.classic;
const LV = Object.fromEntries(FAMS.map((f) => [f, J(R.ladder[f].map((s) => s.lv))]));
const FLOOR = { RVO2: 1.0, RTHR: 0.90, RTMP: 0.85, RHIL: 1.0 };
const NOM = 254, RT = (pace) => ({ pace, lthr: 172, rest: 50 });
const sess = (fam, fmt, lv, o = {}) => J(R.session(FIX, fam, lv, RT(o.pace === undefined ? NOM : o.pace), { fmt, ...o }));
const prof = (s, pace = NOM) => J(E.workout.profile({ ...s, minutes: s.dur }, { mode: pace ? 'pace' : 'hr' }));
// time in zone: seconds above the family's floor weighted by intensity (fraction of threshold speed; hills: effort level)
const work = (fam, s, pace) => prof(s, pace).segs.filter((g) => g.lvl >= FLOOR[fam] - 1e-9).reduce((a, g) => a + g.sec * g.lvl, 0);
const isDist = (st) => !!(st.m || (st.blocks && st.blocks.every((b) => b.m)));
const isTime = (st) => !st.m && !(st.blocks && st.blocks.some((b) => b.m));
const all = (fam, f, o = {}) => LV[fam].flatMap((lv, i) => V[fam][f][i].map((_, v) => ({ lv, i, v, s: sess(fam, f, lv, { variant: v, ...o }) })));

t('every run format has a full ladder on the shared level scale with at least one variant at every level; slot 0 of the classic format is the classic step', () => {
  for (const fam of FAMS) {
    for (const f of ORDER[fam]) {
      assert.deepEqual(J(R.formats[fam][f].map((s) => s.lv)), LV[fam], `${fam} ${f} levels`);
      V[fam][f].forEach((L, i) => assert.ok(L.length >= 1, `${fam} ${f} level ${LV[fam][i]}: no variant`));
    }
    assert.deepEqual(J(R.formats[fam][CL[fam]]), J(R.ladder[fam]));
  }
});

t('load equivalence: every variant within ±20 % time in zone and ±15 min of the classic step (nominal pace); distance against distance and time against time at 3:30 and 5:30 /km too', () => {
  let pairs = 0;
  for (const fam of FAMS) for (const f of ORDER[fam]) for (const { lv, v, s } of all(fam, f)) {
    const b = sess(fam, CL[fam], lv), r = work(fam, s) / work(fam, b);
    assert.ok(r >= 0.8 && r <= 1.2, `${fam} ${f} level ${lv} variant ${v}: work ratio ${r.toFixed(2)}`);
    assert.ok(Math.abs(s.dur - b.dur) <= 15, `${fam} ${f} level ${lv} variant ${v}: ${s.dur} vs ${b.dur} min`);
    for (const pace of [210, 330]) {
      const a = sess(fam, f, lv, { variant: v, pace }), c = sess(fam, CL[fam], lv, { pace });
      if (!((isDist(a.struct) && isDist(c.struct)) || (isTime(a.struct) && isTime(c.struct)))) continue;
      const q = work(fam, a, pace) / work(fam, c, pace); pairs++;
      assert.ok(q >= 0.8 && q <= 1.2, `${fam} ${f} level ${lv} variant ${v} at ${pace} s/km: work ratio ${q.toFixed(2)}`);
    }
  }
  assert.ok(pairs > 500, `${pairs} same-basis pairs`);
});

t('coach-sensible shapes: jog recoveries, finishes at most a third, descending sets in even steps, short hill sprints', () => {
  for (const fam of FAMS) for (const f of ORDER[fam]) for (const L of V[fam][f]) for (const s of L) {
    const B = s.blocks || [s];
    for (const b of B) {
      const u = b.sub;
      if (fam === 'RVO2' && !u) assert.ok(b.offS >= 0.4 * b.onS && b.offS <= 1.6 * Math.max(b.onS, 60), `${fam} ${f}: ${b.onS} s on, ${b.offS} s jog`);
      if (u && ['3030', '6060'].includes(u.kind)) assert.equal(u.aS, u.bS);                   // equal fast and jog
      if (u && ['rprog', 'rtthr'].includes(u.kind)) assert.ok(u.bS <= (u.aS + u.bS) / 3 + 1e-9, `${f}: finish ${u.bS} s of ${u.aS + u.bS} s`);
      if (b.hill && !u) assert.ok(b.offS >= b.onS || b.onS <= 20, `${fam} ${f}: jog down ${b.offS} s after ${b.onS} s up`);
      if (b.hill && b.p >= 1.3) assert.ok(b.onS <= 15, 'hill sprints are short');
    }
    if (['vdesc', 'tdesc', 'cdesc'].includes(s.bk)) {
      const L1 = B.map((b) => b.m || b.onS), k = L1.findIndex((x, j) => j > 0 && x > L1[j - 1]), one = k > 0 ? L1.slice(0, k) : L1;
      assert.ok(one.length >= 3 && one.slice(1).every((x, j) => one[j] - x === one[0] - one[1] && x < one[j]), `${f}: ${one.join('-')} is not even`);
      assert.ok(B.slice(1, one.length).every((b, j) => b.p >= B[j].p), `${f}: targets rise`);
    }
  }
});

const POOL = Object.fromEntries(FAMS.map((fam) => [fam, LV[fam].map((_, i) => ORDER[fam].reduce((a, f) => a + V[fam][f][i].length, 0))]));
const CAPS = Object.fromEntries(FAMS.map((fam) => [fam, LV[fam].map((_, i) => ORDER[fam].reduce((a, f) => a + Math.min(V[fam][f][i].length, V[fam][f][Math.max(0, i - 1)].length), 0))]));
t('pool: at least 20 different workouts per family at every level; no structure twice in a format ladder or across formats; caps cover 13 weeks at every level', () => {
  for (const fam of FAMS) {
    for (const f of ORDER[fam]) { const sigs = V[fam][f].flat().map((s) => P.signature(s)); assert.equal(new Set(sigs).size, sigs.length, `${fam} ${f}: a structure twice`); }
    POOL[fam].forEach((x, i) => assert.ok(x >= 20, `${fam} level ${LV[fam][i]}: ${x} workouts`));
    CAPS[fam].forEach((x, i) => assert.ok(x >= 13, `${fam} level ${LV[fam][i]}: caps ${x}`));
    // variants of one level differ; no near-identical variant of another format of the family within one ladder step
    const flat = ORDER[fam].flatMap((f) => V[fam][f].flatMap((L, i) => L.map((s) => ({ f, i, s }))));
    // (the classic ladder's own neighbouring steps, 2 × 18 → 2 × 20 min threshold, 40 → 45 min tempo, are progression steps as before)
    const step0 = (x) => x.f === CL[fam] && P.signature(x.s) === P.signature(R.ladder[fam][x.i]);
    for (const a of flat) for (const b of flat) if (a !== b && Math.abs(a.i - b.i) <= 1 && (a.f !== b.f || a.i !== b.i) && !(step0(a) && step0(b)))
      assert.ok(!P.near({ ...a.s, fmt: 'x' }, { ...b.s, fmt: 'x' }) || (a.f !== b.f && isDist(a.s) !== isDist(b.s)), `${fam}: ${a.f} ${R.label(fam, a.s)} (${a.i}) ~ ${b.f} ${R.label(fam, b.s)} (${b.i})`);
    // across formats at any level (same basis)
    for (const a of flat) for (const b of flat) if (a.f !== b.f && isDist(a.s) === isDist(b.s)) assert.ok(!P.near({ ...a.s, fmt: 'x' }, { ...b.s, fmt: 'x' }), `${fam}: ${a.f} ${R.label(fam, a.s)} ~ ${b.f} ${R.label(fam, b.s)}`);
  }
});

t('profile: the steps add up to the session minutes for every format, level, variant, pace and heart rate, and the short version; amber cuts the main set', () => {
  for (const fam of FAMS) for (const f of ORDER[fam]) for (const pace of [NOM, null]) for (const short of [false, true]) for (const { lv, v, s } of all(fam, f, { pace, short })) {
    const p = prof(s, pace);
    assert.equal(p.seconds, s.dur * 60, `${fam} ${f} ${lv}/${v} ${pace} ${short}`);
    assert.equal(p.sport, 'run');
    assert.equal(s.format.id, f); assert.equal(s.struct.fmt, f); assert.equal(s.struct.sport, 'run');
    assert.ok(typeof s.struct.p === 'number' && (!s.struct.blocks || s.struct.blocks.every((b) => typeof b.p === 'number')), 'p is a number (the app decodes it)');
    if (short) assert.ok(s.name.endsWith(' (short)'));
    assert.equal(s.tss, Math.round(s.dur / 60 * s.ifv * s.ifv * 100));
    if (!short && v === 0) { const red = J(E.workout.plan({ ...s, minutes: s.dur, reduced: true }, {})); assert.ok(red.seconds < s.dur * 60, `${fam} ${f}: amber is shorter`); }
  }
});

t('workout files: blocks, patterns and hills export a FIT run workout', () => {
  for (const [fam, f, lv] of [['RVO2', 'pyr', 4], ['RVO2', 'mix', 6], ['RVO2', 'float', 3], ['RTHR', 'desc', 5], ['RTHR', 'ou', 4], ['RTHR', 'alt', 6], ['RTMP', 'tstr', 3], ['RHIL', 'spr', 5], ['RHIL', 'circ', 4], ['RHIL', 'hpyr', 2]]) {
    const s = { ...sess(fam, f, lv), minutes: sess(fam, f, lv).dur };
    const fit = E.workout.fit(s, { date: '2026-12-01' });
    assert.ok(fit.length > 100 && String.fromCharCode(...fit.slice(8, 12)) === '.FIT', `${fam} ${f}`);
    assert.equal(E.workout.zwo(s, {}), null);
  }
});

// ── the rotation in the plan (running mode, synthetic runs five days a week) ─────────────────────────────────────────
const T0 = '2026-11-20T08:00:00Z', set = (type, value) => ({ id: 's-' + type, type, created: T0, value });
const ev = (date, sport, rd, prio = 'A') => ({ id: 'e-' + date + sport + rd, type: 'event', created: T0, date, name: `Test ${rd || sport}`, priority: prio, value: prio, sport, race_distance: rd });
const runs = (c, until = '2026-11-29') => {
  let id = 900;
  for (let d = c.window_start; d <= until; d = add(d, 1)) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay();
    if (![0, 2, 3, 4, 6].includes(wd)) continue;                   // five runs a week, so the week's key runs keep their full length
    const km = wd === 0 ? 18 : 11, p = wd === 4 ? 290 : 330;
    c.activities.push({ id: ++id, name: 'Synthetic run', sport_type: 'Run', start: d + 'T07:00', date: d, kind: 'training', dist: km, mt: km * p, et: km * p,
      elev: 40, hr: wd === 4 ? 165 : 148, maxhr: 175, avgw: null, np: null, if: null, vi: null, tss: 50, method: 'hr', kj: null, ef: null, cad: 170, re: null, trainer: false, z: null });
  }
  c.activities.sort((a, b) => a.start.localeCompare(b.start));
  return c;
};
const BASE = runs(J(FIX)), UNTIL = {};
// the runner keeps running five days a week up to the day before `mon` (x.until), so the week's key runs keep their length
const runner = (sport = 'running', fb = [], x = {}) => ({ ...(x.until ? (UNTIL[x.until] = UNTIL[x.until] || runs(J(FIX), x.until)) : J(BASE)), feedback: [...(FIX.feedback || []), set('sport', sport), ...fb], runBest: [['2026-10-20', '10k', 2700], ['2026-11-01', '5k', 1290]],
  _noComp: true, _runLvPin: { RVO2: 4, RTHR: 4, RTMP: 4, RHIL: 4 }, ...x });
const MON0 = '2026-11-30', weeks = (k) => Array.from({ length: k }, (_, i) => add(MON0, 7 * i));
// one model per week: the key run sessions of the plan, and every run family's format of that week (c._rfmt after the model)
const week = (c, mon) => { const m = J(E.model(c, mon)); return { m, f: J(c._rfmt), k: J(c._rfmtK), lv: J(c._lvlRunW), bike: J(c._fmt),
  ks: m.plan.days.filter((d) => d.sess && d.sess.sport === 'run' && d.sess.key && d.sess.struct).map((d) => d.sess) }; };
// the session each family would have that week (its format, its count mod the variants at the week's level)
const famSess = (w, fam, pace) => { const i = R.ladder[fam].reduce((a, s, j) => (s.lv <= w.lv[fam] + 1e-9 ? j : a), 0), L = V[fam][w.f[fam]][i];
  return sess(fam, w.f[fam], w.lv[fam], { variant: w.k[fam] % L.length, pace }); };
const PACE = J(R.thresholds(runner(), MON0)).pace;
// near-identical in any format (5 × 1000 m on a track and 5 × 4 min on any loop count as different workouts)
const same = (a, b) => a.code === b.code && (a.struct.fmt === b.struct.fmt || isDist(a.struct) === isDist(b.struct)) && P.near({ ...a.struct, fmt: 'x' }, { ...b.struct, fmt: 'x' });

// the level by date (the plan reads it as of each Monday, the rotation for last week too)
const wk = (d) => Math.round((Date.parse(d) - Date.parse(MON0)) / 6048e5);
const run24 = (lvAt) => weeks(24).map((mon) => week(runner('running', [], { until: add(mon, -1), _runLvPin: (d) => { const L = lvAt(wk(d)); return { RVO2: L, RTHR: L, RTMP: L, RHIL: L }; } }), mon));
const W24 = { stuck: run24(() => 4), rising: run24((i) => Math.min(10, Math.max(3, 3 + 0.25 * i))) };   // as the bike test: 3 to 9 over 24 weeks
t('24 weeks level-stuck and level-rising: no run session twice within 12 weeks (near-identical across formats counts), in the plan and for every family', () => {
  for (const [name, W] of Object.entries(W24)) {
    // (rising: full sessions only. The short version is the step below in the same slot of this week's replay, so right
    // after a level change it can meet a full session of the old level; the bike rotation has the same rule)
    const ks = (w) => w.ks.filter((s) => name === 'stuck' || !s.short);
    W.forEach((w, i) => ks(w).forEach((s) => { for (let j = Math.max(0, i - 12); j < i; j++)
      assert.ok(!ks(W[j]).some((x) => same(x, s)), `${name}: week ${i} repeats week ${j}: ${s.name} ${R.label(s.code, s.struct)}`); }));
    assert.ok(W.flat().length && W.reduce((a, w) => a + w.ks.length, 0) >= 30, `${name}: ${W.map((w) => w.ks.length).join('')}`);
    for (const fam of FAMS) {
      const S = W.map((w) => ({ code: fam, struct: famSess(w, fam, PACE).struct }));
      S.forEach((s, i) => { for (let j = Math.max(0, i - 12); j < i; j++) assert.ok(!same(S[j], s), `${name} ${fam}: week ${i} ~ week ${j}: ${R.label(fam, s.struct)}`); });
      const F = W.map((w) => w.f[fam]);
      F.slice(1).forEach((f, i) => assert.notEqual(f, F[i], `${name} ${fam}: ${F.join(' ')}`));
      // at least three formats in any four weeks (at one level; right after a level change the replay of the new step takes over)
      if (name === 'stuck') for (let i = 0; i + 4 <= F.length; i++) assert.ok(new Set(F.slice(i, i + 4)).size >= 3, `${name} ${fam}: ${F.slice(i, i + 4)}`);
    }
  }
});

t('the plan: run key sessions carry their format; the same week keeps its sessions on every reload and later in the week', () => {
  const w = W24.stuck[0];
  assert.ok(w.ks.length >= 2 && w.ks.every((s) => s.format && s.format.id === s.struct.fmt && /\.$/.test(s.format.why || '.')), JSON.stringify(w.ks.map((s) => s.format)));
  const sig = (ks) => ks.map((s) => `${s.code}|${s.struct.fmt}|${s.format.variant}`);
  assert.deepEqual(sig(week(runner(), MON0).ks), sig(w.ks));
  const later = J(E.model(runner(), add(MON0, 2))).plan.days.filter((d) => d.date > add(MON0, 2) && d.sess && d.sess.format && d.sess.sport === 'run').map((d) => `${d.sess.code}|${d.sess.struct.fmt}|${d.sess.format.variant}`);
  assert.ok(later.every((x) => sig(w.ks).includes(x)), later.join(' '));
});

t('both mode: bike and run rotate on their own (the bike formats as in cycling mode, the run formats as in running mode)', () => {
  for (const mon of weeks(6)) {
    const px = { _progPin: { VO2: 4.5, THR: 4.5, SST: 4 }, _fmtPin: false };                   // the same bike levels in every mode
    const b = week(runner('both', [], px), mon), cy = week(runner('cycling', [], px), mon), ru = week(runner('running', [], px), mon);
    assert.deepEqual(b.bike, cy.bike, mon); assert.deepEqual(b.f, ru.f, mon);
  }
  const ks = J(E.model(runner('both'), MON0)).plan.days.filter((d) => d.sess && d.sess.key && d.sess.format).map((d) => d.sess);
  assert.ok(ks.some((s) => s.sport === 'run') && ks.some((s) => s.sport !== 'run'), ks.map((s) => s.code).join(' '));
});

// ── race distance and the limiter ───────────────────────────────────────────────────────────────────────────────────────
const mix12 = (fb, x = {}) => { const W = weeks(12).map((mon) => week(runner('running', fb, x), mon)); return Object.fromEntries(FAMS.map((f) => [f, W.map((w) => w.f[f])])); };
const count = (L, S) => L.filter((f) => S.includes(f)).length;
const SPEED = { RVO2: ['3030', '6060', 'short', 'mix', 'pyr'], RTHR: ['ou', 'fin', 'km'], RTMP: ['fart', 'tstr', 'reps'], RHIL: ['6090', 'spr', 'reps'] };
const ENDUR = { RVO2: ['long', 'time', 'vdesc', 'float'], RTHR: ['cont', 'alt', 'prog', 'desc'], RTMP: ['mp', 'prog', 'tthr', 'steady', 'cut'], RHIL: ['long', 'circ'] };
const MIX = { '5k': mix12([ev('2027-03-07', 'run', '5k')]), m: mix12([ev('2027-03-07', 'run', 'm')]) };
t('race distance: a 5k and a marathon give clearly different mixes over 12 weeks (speed formats vs endurance formats per family)', () => {
  assert.equal(R.raceKind({ sport: 'run', raceDistance: '5k', hours: 0.4 }), 'short'); assert.equal(R.raceKind({ sport: 'run', raceDistance: 'm', hours: 3.5 }), 'mara');
  assert.equal(R.raceKind({ sport: 'run', raceDistance: 'hm', hours: 1.7 }), 'half'); assert.equal(R.raceKind({ sport: 'trail', hours: 3 }), 'trail');
  assert.equal(R.raceKind({ sport: 'road', hours: 3 }), null);
  const { '5k': a, m: b } = MIX, d = {};
  for (const fam of FAMS) {
    d[fam] = [count(a[fam], SPEED[fam]) - count(b[fam], SPEED[fam]), count(b[fam], ENDUR[fam]) - count(a[fam], ENDUR[fam])];
    assert.ok(d[fam][0] >= 2 && d[fam][1] >= 2, `${fam}: ${JSON.stringify({ '5k': a[fam], m: b[fam] })}`);
  }
  assert.ok(FAMS.reduce((x, f) => x + d[f][0] + d[f][1], 0) >= 20, JSON.stringify(d));
  const why = weeks(12).flatMap((mon) => week(runner('running', [ev('2027-03-07', 'run', '5k')]), mon).ks.map((s) => s.format.why));
  assert.ok(why.some((x) => /your race is short and fast/.test(x)), why.join(' | '));
});

const rb = (k5, k10, hm) => [['2026-11-01', '5k', k5], ['2026-10-20', '10k', k10], ...(hm ? [['2026-10-05', 'hm', hm]] : [])];
t('limiter: your own Riegel exponent from best efforts; speed-limited runners get more speed formats than endurance-limited ones', () => {
  const lim = (B) => J(R.limiter({ runBest: B }, MON0));
  assert.equal(lim(rb(1290, 2600, 5650)).key, 'rspd'); assert.equal(lim(rb(1200, 2600, 6000)).key, 'rend'); assert.equal(lim(rb(1290, 2700)).key, null);
  assert.equal(lim([['2026-11-01', '5k', 1290]]).key, null);                                  // one distance: phase and race only
  const sp = mix12([], { runBest: rb(1290, 2600, 5650) }), en = mix12([], { runBest: rb(1200, 2600, 6000) });
  assert.ok(count(sp.RVO2, SPEED.RVO2) >= count(en.RVO2, SPEED.RVO2) + 2, JSON.stringify({ sp: sp.RVO2, en: en.RVO2 }));
  assert.ok(count(en.RTHR, ENDUR.RTHR) >= count(sp.RTHR, ENDUR.RTHR) + 2, JSON.stringify({ sp: sp.RTHR, en: en.RTHR }));
});

t('taper weeks keep the classic format while it has variants free, then another one (flagged); a format never exceeds its cap', () => {
  for (const fam of FAMS) {
    const st = R.rotationState(fam), picks = [], li = 3;
    for (let i = 0; i < 6; i++) picks.push(J(R.rotationStep(st, fam, 'taper', li)));
    const nC = Math.min(V[fam][CL[fam]][li].length, V[fam][CL[fam]][li - 1].length);
    assert.ok(picks.slice(0, nC).every((x, i) => x.f === CL[fam] && x.k === i), JSON.stringify(picks));
    for (let i = 0; i < 40; i++) picks.push(J(R.rotationStep(st, fam, 'none', li)));
    picks.forEach((x, i) => { const w = picks.slice(Math.max(0, i - 12), i + 1).filter((y) => y.f === x.f);
      assert.ok(w.length <= Math.min(V[fam][x.f][li].length, V[fam][x.f][li - 1].length), `${fam} ${x.f} ${w.length} times in 13 weeks`); });
  }
});

// ── consumers ───────────────────────────────────────────────────────────────────────────────────────────────────────────
t('German: every run format text has a German version (pace and heart rate), and the plan in German has no English left', () => {
  for (const fam of FAMS) for (const f of ORDER[fam]) for (const pace of [NOM, null]) for (const { s } of all(fam, f, { pace })) {
    for (const x of [s.name, s.desc, s.format.label, s.hr]) E.de.str(x);
    E.de.str(R.label(fam, s.struct));
  }
  const miss = E.de.missing().filter((x) => !/Synthetic|Test /.test(x) && !/^[a-z][a-z-]*$/.test(x));
  assert.equal(miss.length, 0, miss.join('\n'));
  const EN = /\b(the|with|easy|each|then|your|jog|reps|race|after|between|building|pickup|float|hill|uphill|pyramid|faster|strides)\b/;
  for (const mon of weeks(4)) for (const fb of [[], [ev('2027-03-07', 'run', '5k')], [ev('2027-03-07', 'run', 'm')]]) {
    const de = J(E.model(runner('running', fb), mon, { lang: 'de' }));
    for (const d of de.plan.days) { const s = d.sess; if (!s || !s.format || s.sport !== 'run') continue;
      for (const x of [s.name, s.desc, s.format.label, s.format.why].filter(Boolean)) assert.doesNotMatch(x, EN, x); }
  }
});

t('compliance: a run that matches a descending threshold session scores as completed on pace', () => {
  const W0 = '2026-11-16', acts = BASE.activities.filter((a) => a.date < W0);          // a week inside the fixture's data
  const c0 = (x = {}) => ({ ...runner('running', [], { _rfmtPin: { RTHR: 'desc', RVO2: 'pyr' }, _noComp: false }), activities: J(acts), ...x });
  let d = null, s = null;
  for (let x = W0; x <= add(W0, 6) && !d; x = add(x, 1)) { const q = J(E.model(c0(), x)).plan.days.find((y) => y.date === x).sess;
    if (q && q.code === 'RTHR' && q.struct && q.struct.blocks) { d = x; s = q; } }
  assert.ok(d, 'a descending threshold run is planned');
  const st = s.struct, T = st.tp;
  const wk = st.blocks.reduce((a, b) => a + b.reps * b.onS, 0), wf = st.blocks.reduce((a, b) => a + b.reps * b.onS * b.p, 0) / wk;
  const off = st.blocks.reduce((a, b) => a + b.reps * b.offS, 0) + (st.blocks.length - 1) * st.gapS, wu = (st.wu + st.cd) * 60;
  const e = (wu * 0.8 + wk * wf + off * 0.7) / (wu + wk + off), mt = s.minutes * 60;
  const run = { id: 7790, name: 'Synthetic run', sport_type: 'Run', start: d + 'T07:00', date: d, kind: 'training', dist: +(mt / (T / e)).toFixed(2), mt, et: mt, elev: 0,
    hr: 160, maxhr: 180, avgw: null, np: null, if: null, vi: null, tss: 60, method: 'hr', kj: null, ef: null, cad: 170, re: null, trainer: false, z: null };
  const m = J(E.model(c0({ activities: [...J(acts), run] }), add(d, 1)));
  const r = m.compliance.sessions.find((x) => x.id === 7790);
  assert.ok(r, 'scored'); assert.equal(r.code, 'RTHR'); assert.equal(r.status, 'completed', r.line); assert.equal(r.method, 'pace');
});

t('morning brief: a run pyramid reads as its distances, in German too', () => {
  // (the brief comes with the full model)
  const W0 = '2026-11-16', c = { ...runner('running', [], { _rfmtPin: { RVO2: 'pyr', RTHR: 'desc' }, _noComp: false }), activities: J(BASE.activities.filter((a) => a.date < W0)) };
  let hit = null;
  for (let d = W0; d <= add(W0, 6) && !hit; d = add(d, 1)) { const m = J(E.model(c, d)); const s = m.plan.days.find((x) => x.date === d).sess;
    if (s && s.format && ['pyr', 'desc'].includes(s.format.id)) hit = { d, en: m.brief, de: J(E.model(c, d, { lang: 'de' })).brief }; }
  assert.ok(hit, 'a pyramid or descending day');
  assert.match(hit.en.title, /(VO2max|Threshold) \d+(-\d+)+ (m|min)$/, hit.en.title);
  assert.match(hit.de.title, /(VO2max|Schwelle) \d+(-\d+)+ (m|min)$/, hit.de.title);
  for (const l of hit.de.lines) assert.doesNotMatch(l, /\b(at|the|your)\b/, l);
});

if (process.env.SHOW) console.log(JSON.stringify({ POOL, CAPS, MIX, PACE }, null, 1));
console.log(`\nrun session formats: ${n} tests passed (engine v${E.engineVersion})`);
