// Session formats (variety): VO2max, threshold, sweet spot, anaerobic and gravel rotate across formats with their own ladders on the
// shared level scale; the rotation is weighted by phase, race demand and the power-curve limiter. SYNTHETIC data only
// (tests/fixtures/coach.json, hand-made events, peaks and 30 s power series).
//   TZ=Europe/Berlin node tests/test_coach_variety.mjs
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
const J = (x) => JSON.parse(JSON.stringify(x));
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const P = E.progression, F = P.formats, ORDER = P.formatOrder;
const CLASSIC = { VO2: 'long', THR: 'long', SST: 'steady', AN: 'reps', GRV: '3030' };
const FLOOR = { VO2: 1.0, THR: 0.92, SST: 0.85, AN: 1.0, GRV: 0.80 };            // the family's lower bound (fraction of FTP)
const WEXP = { AN: 2, GRV: 2 };                                // AN and GRV weight the intensity squared
const SHORT = ['3015', '3030', '4020', '6060'];
const sess = (fam, fmt, lv, o = {}) => P.session(FIX, fam, lv, { fmt, ...o });
const prof = (s, o = {}) => E.workout.profile({ ...s, minutes: s.dur }, { ftp: FTP, lthr: 170, mode: 'power', ...o });
// time-in-zone work: seconds above the family's floor, weighted by intensity
const work = (fam, s) => prof(s).segs.filter((g) => g.lvl >= FLOOR[fam] - 1e-9).reduce((a, g) => a + g.sec * g.lvl ** (WEXP[fam] || 1), 0);
const LV = { VO2: [1, 2, 3, 4, 5, 6, 7, 8.5, 10], THR: [1, 2, 3, 4.5, 5.5, 7, 8, 10], SST: [1, 2.5, 4, 5, 6.5, 8, 10], AN: [1, 2, 3, 4, 5, 6, 7, 8.5, 10],
  GRV: [1, 2, 3, 4.5, 6, 7, 8.5, 10] };

// a fixture athlete at fixed levels (VO2 4.5, THR 4.5) whose formats rotate; compliance off so each week is its own plan
const athlete = (extra = {}) => ({ ...J(FIX), _progPin: { VO2: 4.5, THR: 4.5, SST: 4 }, _fmtPin: false, _noComp: true, ...extra });
const keyWeek = (c, mon) => J(E.model(c, mon)).plan.days.filter((d) => d.sess && ['VO2', 'THR', 'SST'].includes(d.sess.code)).map((d) => d.sess);
const MON0 = '2026-11-30';
const weeks = (k) => Array.from({ length: k }, (_, i) => add(MON0, 7 * i));

t('every format has a full ladder on the shared level scale, and every rep plus recovery adds up to whole minutes', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) {
    const L = F[fam][f];
    assert.deepEqual(J(L.map((s) => s.lv)), LV[fam], `${fam} ${f} levels`);
    for (const s of L) assert.equal(s.fmt, f);
  }
  assert.deepEqual(J(P.ladder.VO2), J(F.VO2.long)); assert.deepEqual(J(P.ladder.THR), J(F.THR.long));
  assert.deepEqual(J(P.ladder.AN), J(F.AN.reps)); assert.deepEqual(J(P.ladder.GRV), J(F.GRV['3030']));
});

const VAR = P.variants, SLOTS = P.slots;
t('load equivalence: every variant of every format within ±20 % work and ±15 min of the classic step at every level', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) for (const [i, lv] of LV[fam].entries()) {
    const b = sess(fam, CLASSIC[fam], lv);
    assert.ok(VAR[fam][f][i].length >= SLOTS[fam][f] && SLOTS[fam][f] >= 1);
    for (let v = 0; v < VAR[fam][f][i].length; v++) {
      const a = sess(fam, f, lv, { variant: v }), r = work(fam, a) / work(fam, b);
      assert.ok(r >= 0.8 && r <= 1.2, `${fam} ${f} level ${lv} variant ${v}: work ratio ${r.toFixed(2)}`);
      assert.ok(Math.abs(a.dur - b.dur) <= 15, `${fam} ${f} level ${lv} variant ${v}: ${a.dur} vs ${b.dur} min`);
    }
  }
});

t('near-identical sessions: the fuzzy signature of the 12-week rule', () => {
  const V = (reps, on, x = {}) => ({ fmt: 'long', reps, onS: on * 60, offS: 240, ...x });
  const S = (fmt, sets, n, kind, a, b) => ({ fmt, reps: sets, onS: n * (a + b), offS: 180, sub: { n, aS: a, bS: b, kind } });
  const near = [[V(4, 5), V(4, 5.5)], [V(6, 5), V(6, 5.5)], [V(2, 19, { fmt: 'steady' }), V(2, 21, { fmt: 'steady' })], [V(3, 24, { fmt: 'steady' }), V(3, 25, { fmt: 'steady' })],
    [V(4, 14, { fmt: 'steady' }), V(4, 15, { fmt: 'steady' })], [V(2, 15), V(2, 16)], [V(2, 17), V(2, 18)],
    [S('3030', 2, 15, '3030', 30, 30), S('3030', 2, 16, '3030', 30, 30)], [S('3030', 2, 20, '3030', 30, 30), S('3030', 2, 21, '3030', 30, 30)],
    [S('burst', 3, 4, 'burst', 285, 15), S('burst', 3, 4, 'burst', 290, 10)], [S('surge', 2, 5, 'surge', 150, 30), S('surge', 2, 5, 'surge', 160, 20)],
    [S('hs', 4, 1, 'hs', 60, 240), S('hs', 4, 1, 'hs', 90, 210)],
    [{ fmt: 'desc', blocks: [{ reps: 1, onS: 1200 }, { reps: 1, onS: 720 }, { reps: 1, onS: 480 }] }, { fmt: 'desc', blocks: [{ reps: 1, onS: 1200 }, { reps: 1, onS: 780 }, { reps: 1, onS: 480 }] }]];
  for (const [a, b] of near) { assert.ok(P.near(a, b), JSON.stringify([a, b])); assert.ok(!P.differs(a, b)); }
  const apart = [[V(4, 5), V(3, 6.5)], [V(4, 5), V(4, 5, { fmt: 'hs' })], [S('ou', 3, 5, 'ou', 120, 60), S('ou', 3, 5, 'ou', 60, 60)],
    [S('burst', 3, 4, 'burst', 225, 15), S('burst', 3, 4, 'burst', 165, 15)], [V(3, 12), V(5, 8)]];
  for (const [a, b] of apart) assert.ok(!P.near(a, b), JSON.stringify([a, b]));
});

t('variants of one level differ meaningfully; no near-identical variants of a format at neighbouring levels', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) VAR[fam][f].forEach((L, i) => {
    L.forEach((a, x) => L.slice(x + 1).forEach((b) => assert.ok(P.differs(a, b), `${fam} ${f} ${a.lv}: ${P.label(fam, a)} vs ${P.label(fam, b)}`)));
    if (VAR[fam][f][i + 1]) VAR[fam][f][i + 1].forEach((b) => L.forEach((a) =>
      assert.ok(!P.near({ ...a, fmt: f }, { ...b, fmt: f }), `${fam} ${f}: ${P.label(fam, a)} (${a.lv}) ~ ${P.label(fam, b)} (${b.lv})`)));
  });
});

t('shapes a coach would write: descending blocks, hard starts', () => {
  for (const L of VAR.THR.desc) for (const s of L) {
    const m = s.blocks.map((b) => b.onS / 60), d = m.slice(1).map((x, i) => m[i] - x);
    assert.ok(P.descOk(m), m.join('-'));
    assert.ok(m[m.length - 1] >= 6 && m[m.length - 1] >= 0.35 * m[0] && Math.min(...d) >= 2 && Math.max(...d) <= 2 * Math.min(...d) && (m.length > 2 || m[0] <= 2 * m[1]), m.join('-'));
  }
  for (const bad of [[20, 16, 4], [16, 15, 5], [16, 10, 4], [14, 12, 4], [25, 5], [18, 8, 5], [22, 20, 6], [22, 18, 5]]) assert.ok(!P.descOk(bad), bad.join('-'));
  for (const L of VAR.VO2.hs) for (const s of L) assert.ok(s.sub.aS <= s.onS / 3, `${s.sub.aS} s start in ${s.onS} s`);
});

const POOL = Object.fromEntries(Object.keys(ORDER).map((fam) => [fam, LV[fam].map((_, i) => ORDER[fam].reduce((a, f) => a + VAR[fam][f][i].length, 0))]));
const POOL_MIN = { VO2: 28, THR: 28, SST: 28, GRV: 20, AN: 12 };
t('pool: at least 28 different workouts per family at every level (gravel 20, anaerobic 12); no structure twice in a format ladder; caps cover 13 weeks', () => {
  for (const fam of Object.keys(ORDER)) {
    let tot = 0;
    for (const f of ORDER[fam]) {
      const sigs = VAR[fam][f].flat().map((s) => P.signature(s));
      assert.equal(new Set(sigs).size, sigs.length, `${fam} ${f}: a structure twice`);
      VAR[fam][f].forEach((L, i) => assert.equal(P.signature(L[0]), P.signature(F[fam][f][i]), 'slot 0 is the ladder step'));
      tot += SLOTS[fam][f];
    }
    POOL[fam].forEach((n, i) => assert.ok(n >= POOL_MIN[fam], `${fam} level ${LV[fam][i]}: ${n} workouts`));
    // a format comes at most SLOTS times in 13 weeks; together they cover the 12 weeks before plus this one, so the
    // least-recently-used fallback (tested below) never repeats a bike key session within 12 weeks
    assert.ok(tot >= 13, `${fam}: ${tot}`);
  }
});

t('profile: the segments add up to the session minutes for every format, level, mode, venue and the short version', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) for (const lv of LV[fam]) for (const mode of ['power', 'hr'])
    for (const venue of [null, 'indoor', 'outdoor']) for (const short of [false, true]) for (let variant = 0; variant < VAR[fam][f][LV[fam].indexOf(lv)].length; variant++) {
      const s = sess(fam, f, lv, { mode, venue, short, variant }), p = prof(s, { mode });
      assert.equal(p.seconds, s.dur * 60, `${fam} ${f} ${lv} ${mode} ${venue} ${short}`);
      assert.equal(p.segs.reduce((a, g) => a + g.sec, 0), s.dur * 60);
      assert.equal(s.struct.fmt, f); assert.equal(s.format.id, f);
      if (short) assert.ok(s.name.endsWith(' (short)'));
    }
});

t('names, labels and struct: each format has its own name; blocks carry an aggregate for older readers', () => {
  const names = new Set(), all = (fam, f) => LV[fam].flatMap((lv, i) => VAR[fam][f][i].map((_, v) => sess(fam, f, lv, { variant: v })));
  for (const fam of ['VO2', 'THR', 'SST']) for (const f of ORDER[fam]) all(fam, f).forEach((s) => names.add(s.name.replace(/ [\d-]+$/, '')));
  assert.equal(names.size, ORDER.VO2.length + ORDER.THR.length + ORDER.SST.length + 1);   // VO2 mix: mixed set and pyramid
  assert.ok(all('THR', 'desc').every((s) => /^Threshold \d+(-\d+)+$/.test(s.name)));
  assert.ok(all('VO2', 'mix').some((s) => s.name === 'VO2max pyramid') && all('VO2', 'mix').some((s) => s.name === 'VO2max mixed set'));
  for (const [fam, f] of [['VO2', 'mix'], ['THR', 'desc'], ['VO2', 'vdesc'], ['VO2', 'tv'], ['THR', 'tprog'], ['THR', 'tv2']]) for (const s of all(fam, f)) {
    const st = s.struct;
    assert.ok(Array.isArray(st.blocks) && st.blocks.length >= 2 && st.gapS >= 0);
    assert.equal(st.reps, st.blocks.reduce((a, b) => a + b.reps, 0));
    assert.ok(Number.isInteger(st.on) && Number.isInteger(st.off) && st.on >= 1, 'aggregate on / off are whole minutes');
    assert.ok(st.lo <= st.p && st.p <= st.hi);
  }
  assert.match(P.label('VO2', F.VO2['4020'][0]), /40\/20 s/); assert.match(P.label('VO2', F.VO2['6060'][0]), /60\/60 s/);
  assert.match(P.label('THR', F.THR.tprog[0]), /progressive$/); assert.match(P.label('SST', F.SST.cad[0]), /60–70 rpm$/);
});

t('heart-rate mode: the short-short VO2max formats are by feel; descending blocks keep heart-rate bands', () => {
  for (const f of SHORT) {
    const s = sess('VO2', f, 5, { mode: 'hr' });
    assert.match(s.hr, /^by feel/); assert.match(s.desc, /Go by feel/); assert.equal(s.pw, null);
  }
  const p = sess('VO2', '3030', 5);                               // power mode: the HR check says by feel too
  assert.match(p.hr, /^by feel/);
  const d = sess('THR', 'desc', 5, { mode: 'hr' });
  assert.equal((d.desc.match(/\d+–\d+ bpm/g) || []).length, d.struct.blocks.length, d.desc);
  assert.match(sess('VO2', 'hs', 5, { mode: 'hr' }).desc, /very hard \(RPE 9\), then hard/);
});

t('outdoors: blocks keep their structure; sets with 30/30s get the clock note', () => {
  const m = sess('VO2', 'mix', 2, { venue: 'outdoor' }), d = sess('THR', 'desc', 3, { venue: 'outdoor' });
  assert.match(m.desc, /30 s at .* then \d+ × \d+ min/); assert.match(m.desc, /time the efforts by the clock/);
  assert.doesNotMatch(d.desc, /efforts of/); assert.match(d.desc, /stay inside the range/);
});

t('workout files: a blocks session exports a valid .zwo, a FIT file and a reduced (amber) version', () => {
  for (const [fam, f, lv] of [['VO2', 'mix', 2], ['VO2', 'mix', 7], ['THR', 'desc', 4.5], ['VO2', 'hs', 5], ['SST', 'prog', 4]]) {
    const s = { ...sess(fam, f, lv), minutes: sess(fam, f, lv).dur };
    const z = E.workout.zwo(s, { ftp: FTP });
    assert.match(z, /^<workout_file>[\s\S]*<\/workout_file>\n$/);
    const body = z.slice(z.indexOf('<workout>') + 9, z.indexOf('</workout>'));
    const tags = body.match(/<[^>]+>/g);
    assert.ok(tags.every((x) => /^<(Warmup|Cooldown|SteadyState|IntervalsT) [^<>]*\/>$/.test(x)), 'only self-closing steps');
    const sec = tags.reduce((a, x) => { const d = +(/Duration="(\d+)"/.exec(x) || [0, 0])[1], r = +(/Repeat="(\d+)"/.exec(x) || [0, 0])[1];
      return a + (r ? r * (+/OnDuration="(\d+)"/.exec(x)[1] + +/OffDuration="(\d+)"/.exec(x)[1]) : d); }, 0);
    assert.equal(sec, s.minutes * 60, `${fam} ${f}: .zwo adds up`);
    const fit = E.workout.fit(s, { ftp: FTP, date: '2026-12-01' });
    assert.ok(fit.length > 100 && String.fromCharCode(...fit.slice(8, 12)) === '.FIT');
    const red = E.workout.plan({ ...s, reduced: true }, { ftp: FTP });
    assert.ok(red.seconds < s.minutes * 60, `${fam} ${f}: reduced is shorter`);
  }
});

t('compliance: a ride that matches a blocks session scores as completed', () => {
  const base = (...acts) => ({ ...J(FIX), _progPin: true, _fmtPin: { THR: 'desc', VO2: 'mix' },
    activities: [...FIX.activities.filter((a) => a.date < '2026-11-08'), ...acts] });
  const run = (c, today) => J(E.model(c, today));
  let day = null, st = null;
  for (let d = '2026-11-16'; d <= '2026-11-20' && !day; d = add(d, 1)) {
    const s = run(base(), d).plan.days.find((x) => x.date === d).sess;
    if (s && (s.code === 'THR' || s.code === 'VO2') && s.struct && s.struct.blocks) { day = d; st = s.struct; }
  }
  assert.ok(day, 'a blocks session is planned');
  const segs = [[st.wu, 0.6]];
  st.blocks.forEach((b, j) => {
    for (let i = 0; i < b.reps; i++) {
      if (b.sub) for (let k = 0; k < b.sub.n; k++) segs.push([b.sub.aS / 60, b.sub.aP], [b.sub.bS / 60, b.sub.bP]);
      else segs.push([b.onS / 60, b.p]);
      if (b.offS) segs.push([b.offS / 60, 0.5]);
    }
    if (j < st.blocks.length - 1 && st.gapS) segs.push([st.gapS / 60, 0.5]);
  });
  segs.push([st.cd, 0.5]);
  const ps = segs.flatMap(([m, f]) => Array.from({ length: Math.round(m * 2) }, () => Math.round(FTP * f)));
  const mt = ps.length * 30, avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  const ride = { id: 7777, name: 'Synthetic ride', sport_type: 'Ride', start: day + 'T17:00', date: day, kind: 'training', dist: 30, mt, et: mt, elev: 0,
    hr: 150, maxhr: 175, avgw: Math.round(avg), np: Math.round(avg * 1.08), if: +(avg * 1.08 / FTP).toFixed(3), vi: 1.08,
    tss: Math.round(mt / 3600 * (avg * 1.08 / FTP) ** 2 * 100), method: 'power', kj: null, ef: null, cad: 88, re: null, trainer: true, z: null, ps };
  const m = run(base(ride), add(day, 1));
  const r = m.compliance.sessions.find((x) => x.id === 7777);
  assert.ok(r, 'scored'); assert.equal(r.status, 'completed', r.line); assert.ok(r.score >= 85, r.line);
  assert.equal(r.intervals.planned, st.reps); assert.equal(r.intervals.done, st.reps);
});

const W12 = weeks(12).map((mon) => ({ mon, ks: keyWeek(athlete(), mon) }));
const occ = (code) => W12.flatMap((w) => w.ks.filter((s) => s.code === code).map((s) => s.format.id));
t('12 build / maintain weeks: no format twice in a row, at least 3 formats in any 4, the right mix in every window', () => {
  const types = W12.map((w) => J(E.model(athlete(), w.mon)).plan.type || 'build');
  assert.ok(types.every((x) => ['build', 'maintain'].includes(x)), types.join(' '));
  const V = occ('VO2'), T = occ('THR');
  assert.equal(V.length, 12); assert.equal(T.length, 12);
  for (const L of [V, T]) L.slice(1).forEach((f, i) => assert.notEqual(f, L[i], `repeat: ${L.join(' ')}`));
  for (let i = 0; i + 4 <= 12; i++) {
    const v = V.slice(i, i + 4), th = T.slice(i, i + 4);
    assert.ok(new Set(v).size >= 3 && new Set(th).size >= 3, `${v} / ${th}`);
    assert.ok(v.some((f) => SHORT.includes(f)), `VO2 short-short in ${v}`);
    assert.ok(v.some((f) => ['long', 'hs', 'mix', 'kick', 'vdesc', 'tv'].includes(f)), `VO2 long reps or hard starts in ${v}`);
    // over-unders (or criss-cross, the long over-under) and a mixed one (descending, surges, progressive blocks, VO2max finisher)
    assert.ok(th.some((f) => ['ou', 'cc'].includes(f)) && th.some((f) => ['desc', 'surge', 'tprog', 'tv2'].includes(f)), `THR over-unders and a mixed one in ${th}`);
  }
  assert.ok(new Set(V).size >= 5 && new Set(T).size >= 4);
});

t('stable across reloads; the Plan tab shows varied future weeks; a second session of a family takes the next format', () => {
  assert.deepEqual(keyWeek(athlete(), MON0).map((s) => s.name), keyWeek(athlete(), MON0).map((s) => s.name));
  assert.deepEqual(keyWeek(athlete(), add(MON0, 2)).map((s) => s.format.id), W12[0].ks.map((s) => s.format.id), 'same week, later day');
  const m = J(E.model(athlete({ _noComp: false }), MON0));         // the season needs the full model
  const fut = m.season.weeks.flatMap((w) => (w.keySessions || []).filter((k) => k.code === 'VO2').map((k) => k.name));
  assert.ok(new Set(fut).size >= 3, fut.join(' | '));
  // time-crunched sweet spot style: a build week with two threshold-family sessions
  const r = P.rotation(athlete(), 'THR', MON0, MON0);
  assert.ok(r.alt && r.alt !== r.f);
});

// ── race demand and the limiter ────────────────────────────────────────────────
const ev = (sport, h, km, elev) => ({ id: 'e1', type: 'event', created: '2026-11-01T10:00:00Z', date: '2027-02-07', name: 'Test race', priority: 'A', value: 'A',
  sport, duration_h: h, ...(km ? { distance_km: km, elevation_m: elev } : {}) });
const mixN = (k) => (extra, fam) => weeks(k).map((mon) => P.rotation({ ...J(FIX), _noComp: true, ...extra }, fam, mon, mon).f);
const mix8 = mixN(8), mix12 = mixN(12);
const count = (L, set) => L.filter((f) => set.includes(f)).length;
const RACES = { punchy: ev('road', 1.2), tt: ev('tt', 1), climbs: ev('granfondo', 5, 140, 3000) };
const MIX = Object.fromEntries(Object.entries(RACES).map(([k, e]) => [k, { VO2: mix8({ feedback: [...(FIX.feedback || []), e] }, 'VO2'),
                                                                           THR: mix8({ feedback: [...(FIX.feedback || []), e] }, 'THR') }]));
t('race demand: a punchy short road race, a time trial and a hilly gran fondo give clearly different mixes over 8 weeks', () => {
  assert.equal(P.raceKind({ sport: 'road', hours: 1.2 }), 'punchy'); assert.equal(P.raceKind({ sport: 'tt', hours: 1 }), 'tt');
  assert.equal(P.raceKind({ sport: 'granfondo', hours: 5, km: 140, elev: 3000 }), 'climbs');
  assert.equal(P.raceKind({ sport: 'gravel', hours: 6, km: 150, elev: 600 }), 'flatlong');
  const { punchy: pu, tt, climbs: cl } = MIX, SS = ['3015', '3030', '4020', '6060'];
  assert.ok(count(pu.VO2, SS) >= 2 * Math.max(1, count(tt.VO2, SS)), `short-short punchy vs TT: ${JSON.stringify(MIX)}`);
  assert.ok(count(pu.VO2, [...SS, 'kick', 'mix']) >= count(tt.VO2, [...SS, 'kick', 'mix']) + 3, JSON.stringify(MIX));
  assert.ok(count(tt.VO2, ['long', 'hs', 'vdesc', 'tv']) >= count(pu.VO2, ['long', 'hs', 'vdesc', 'tv']) + 2, JSON.stringify(MIX));
  assert.ok(count(pu.THR, ['surge', 'tv2']) >= count(tt.THR, ['surge', 'tv2']) + 2, JSON.stringify(MIX));
  assert.ok(count(tt.THR, ['long', 'sup', 'tprog', 'ttt']) >= count(pu.THR, ['long', 'sup', 'tprog', 'ttt']) + 2, JSON.stringify(MIX));
  assert.ok(count(cl.THR, ['long', 'desc', 'sup', 'tprog', 'ttt']) >= count(pu.THR, ['long', 'desc', 'sup', 'tprog', 'ttt']) + 2, JSON.stringify(MIX));
  assert.ok(count(tt.THR, ['surge']) <= 1 && count(cl.THR, ['surge']) <= 1, JSON.stringify(MIX));
  const f = ['2027-01-11', '2027-01-18'].flatMap((mon) => J(E.model({ ...J(FIX), _noComp: true, feedback: [...(FIX.feedback || []), RACES.punchy] }, mon))
    .plan.days.map((d) => d.sess && d.sess.format).filter(Boolean));                                        // peak weeks
  assert.ok(f.some((x) => /your race has short climbs and attacks/.test(x.why)), JSON.stringify(f));
});

const peaks = (r5) => ({ v: 1, days: 90, p60: Math.round(FTP * r5 * 1.73), p300: Math.round(FTP * r5), p1200: Math.round(FTP * 1.02) });
const LIM = { low: mix12({ peaks: peaks(1.08) }, 'VO2'), high: mix12({ peaks: peaks(1.32) }, 'VO2'), none: mix12({}, 'VO2') };
t('limiter: low 5-min power against FTP gets more long reps and hard starts than a strong 5-min power over 12 weeks', () => {
  assert.equal(P.rotation({ ...J(FIX), peaks: peaks(1.08), _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'vo2');
  assert.equal(P.rotation({ ...J(FIX), peaks: peaks(1.32), _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'thr');
  assert.equal(P.rotation({ ...J(FIX), peaks: { ...peaks(1.2), p60: Math.round(FTP * 1.2 * 1.45) }, _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'ana');
  assert.ok(count(LIM.low, ['long', 'hs']) >= count(LIM.high, ['long', 'hs']) + 2, JSON.stringify(LIM));
  // a stale curve (no 20-min effort near FTP) names no limiter
  assert.equal(P.rotation({ ...J(FIX), peaks: { ...peaks(1.08), p1200: Math.round(FTP * 0.85) }, _noComp: true }, 'VO2', MON0, MON0).limiter.key, null);
  const w = J(E.model({ ...J(FIX), peaks: peaks(1.08), _noComp: true }, MON0)).plan.days.map((d) => d.sess && d.sess.format).filter(Boolean);
  assert.ok(w.every((x) => typeof x.why === 'string' && x.why.endsWith('.')));
});

t('no profile data: phase and race weighting only, no errors, German texts complete', () => {
  const c = { ...J(FIX), _noComp: true }; delete c.peaks; delete c.durab; delete c.power;
  assert.deepEqual(mix12(c, 'VO2'), LIM.none);
  const EN = /\b(the|with|easy|each|then|your|week|rotation|race|after|between|warm-up|cool-down|hard starts|pyramid|surges)\b/;
  for (const mon of weeks(8)) for (const fb of [[], [RACES.punchy], [RACES.climbs]]) {
    const cc = { ...c, feedback: [...(FIX.feedback || []), ...fb] };
    const en = J(E.model(cc, mon)), de = J(E.model(cc, mon, { lang: 'de' }));
    en.plan.days.forEach((d, i) => {
      const a = d.sess, b = de.plan.days[i].sess;
      if (!a || !a.format) return;
      for (const k of ['desc', 'name']) { assert.notEqual(b[k], a[k], k); assert.doesNotMatch(b[k], EN, b[k]); }
      assert.doesNotMatch(b.format.why, EN, b.format.why); assert.equal(b.format.id, a.format.id);
      if (/[a-z]{3}/.test(a.format.label)) assert.notEqual(b.format.label, a.format.label);
    });
  }
});

// ── no session twice within 12 weeks ──────────────────────────────────────────
const sig = (s) => s.code + '|' + s.struct.fmt + '|' + P.signature({ ...s.struct, onS: s.struct.onS != null ? s.struct.onS : s.struct.on * 60,
  offS: s.struct.offS != null ? s.struct.offS : s.struct.off * 60 });
const same = (a, b) => a.code === b.code && P.near(a.struct, b.struct);       // near-identical counts as a repeat
const run24 = (lvAt) => weeks(24).map((mon, i) => keyWeek(athlete({ _progPin: { VO2: lvAt(i), THR: lvAt(i), SST: lvAt(i) } }), mon));
t('no session twice within 12 weeks (near-identical counts): 24 weeks with the level stuck, rising slowly, at 1 and at 10', () => {
  for (const [name, W] of [['stuck', run24(() => 4.5)], ['rising', run24((i) => Math.min(10, 3 + 0.25 * i))], ['low', run24(() => 1)], ['top', run24(() => 10)]]) {
    W.forEach((ks, i) => ks.forEach((s) => {
      for (let j = Math.max(0, i - 12); j < i; j++)
        assert.ok(!W[j].some((x) => same(x, s)), `${name}: week ${i} repeats week ${j}: ${s.name} ${sig(s)} ~ ${W[j].map(sig).join(' ')}`);
    }));
    assert.ok(W.flat().length >= 30, `${name}: ${W.map((ks) => ks.length).join('')}`);   // later weeks: the fixture's load has decayed, one key session
  }
});

t('the same week keeps the same sessions on every reload and later in the week; a new ride does not shuffle them', () => {
  const ids = (ks) => ks.map((s) => sig(s));
  for (const mon of weeks(3)) {
    assert.deepEqual(ids(keyWeek(athlete(), mon)), ids(keyWeek(athlete(), mon)));
    const later = J(E.model(athlete(), add(mon, 1))).plan.days.filter((d) => d.date > add(mon, 1) && d.sess && d.sess.format).map((d) => sig(d.sess));
    assert.ok(later.every((x) => ids(keyWeek(athlete(), mon)).includes(x)), mon);
  }
  // a ride arriving (an easy spin on Monday) leaves this week's key sessions as they were
  const spin = { id: 99001, name: 'Synthetic ride', sport_type: 'Ride', start: MON0 + 'T07:00', date: MON0, kind: 'training', dist: 20, mt: 2400, et: 2400,
    elev: 0, hr: 120, maxhr: 140, avgw: 120, np: 125, if: 0.59, vi: 1.04, tss: 23, method: 'power', kj: 290, ef: null, cad: 90, re: null, trainer: true, z: null };
  const withRide = keyWeek(athlete({ activities: [...FIX.activities, spin] }), add(MON0, 1)), before = keyWeek(athlete(), add(MON0, 1));
  assert.deepEqual(withRide.map((s) => `${s.code}|${s.struct.fmt}|${s.format.variant}`), before.map((s) => `${s.code}|${s.struct.fmt}|${s.format.variant}`));
});

t('taper weeks keep the classic format while it has variants free; then another format (flagged); a format never exceeds its cap', () => {
  const st = P.rotationState('THR'), picks = [];
  for (let i = 0; i < 8; i++) picks.push(J(P.rotationStep(st, 'THR', 'taper')));
  const nL = SLOTS.THR.long;
  assert.ok(picks.slice(0, nL).every((x, i) => x.f === 'long' && x.k === i));
  for (const x of picks.slice(nL)) { assert.equal(x.lru, true); assert.notEqual(x.f, 'long'); }
  for (let i = 0; i < 40; i++) picks.push(J(P.rotationStep(st, 'THR', 'none')));
  picks.forEach((x, i) => { const w = picks.slice(Math.max(0, i - 12), i + 1).filter((y) => y.f === x.f);
    assert.ok(w.length <= SLOTS.THR[x.f], `${x.f} ${w.length} times in 13 weeks`);
    assert.deepEqual(w.map((y) => y.k), w.map((_, j) => w[0].k + j), 'consecutive counts, so different variants at one level'); });
});

t('morning brief: a pyramid or descending set reads as its block list, in German too', () => {
  const c = { ...J(FIX), _fmtPin: { THR: 'desc', VO2: 'mix' } };
  const en = J(E.model(c, '2026-11-21')).brief, de = J(E.model(c, '2026-11-21', { lang: 'de' })).brief;
  assert.match(en.title, /Threshold \d+(-\d+)+ min$/); assert.match(de.title, /Schwelle \d+(-\d+)+ min$/);
  for (const l of de.lines) assert.doesNotMatch(l, /\b(at|the|your)\b/, l);
});

// ── gravel (GRV) and anaerobic (AN) formats (B90 follow-up) ─────────────────────
t('gravel and anaerobic: shapes a coach would write; every format has its own name', () => {
  const all = (fam, f) => VAR[fam][f].flat();
  for (const s of all('AN', 'hold')) assert.ok(s.sub.aS <= s.onS / 3, `attack ${s.sub.aS} s in ${s.onS} s`);
  for (const s of all('AN', 'sets')) assert.ok(s.sub.aS <= (s.sub.aS + s.sub.bS) / 3 + 1e-9, `${s.sub.aS}/${s.sub.bS}`);
  for (const s of [...all('GRV', 'sprint'), ...all('GRV', 'tsurge')]) assert.ok(s.sub.bS <= (s.sub.aS + s.sub.bS) / 3, `${s.sub.bS} s kick every ${s.sub.aS + s.sub.bS} s`);
  for (const s of all('GRV', 'torque')) { assert.ok(s.onS >= 180 && s.cad && s.cad[1] - s.cad[0] === 10, P.label('GRV', s)); }
  for (const s of all('AN', 'adesc')) {                        // descending in even steps, the same in every round
    const L = s.blocks.map((b) => b.onS), m = L.slice(0, L.findIndex((x, j) => j > 0 && x > L[j - 1]) > 0 ? L.findIndex((x, j) => j > 0 && x > L[j - 1]) : L.length);
    const d = m.slice(1).map((x, i) => m[i] - x);
    assert.ok(d.every((x) => x > 0 && x === d[0]), m.join('-'));
    assert.ok(s.blocks.every((b, j) => b.p >= s.blocks[j - (j % m.length)].p), 'targets rise through a round');
  }
  for (const s of all('AN', 'apyr')) { const L = J(s.blocks.map((b) => b.onS)); assert.deepEqual(L, [...L].reverse(), L.join('-')); }
  const names = (fam) => new Set(ORDER[fam].flatMap((f) => LV[fam].flatMap((lv, i) => VAR[fam][f][i].map((_, v) => sess(fam, f, lv, { variant: v }).name.replace(/ \d+\/\d+$/, '')))));
  assert.deepEqual([...names('GRV')].sort(), ['Gravel surges', 'Low-cadence torque', 'Sweet spot into surges', 'Sweet spot with sprints', 'Tempo with surges']);
  assert.deepEqual([...names('AN')].sort(), ['Anaerobic descending', 'Anaerobic intervals', 'Anaerobic pyramid', 'Anaerobic sets', 'Attack and hold']);
  const ss = new Set(LV.GRV.flatMap((lv, i) => VAR.GRV.ss[i].map((_, v) => sess('GRV', 'ss', lv, { variant: v }).name)));
  assert.ok(ss.size >= 3, [...ss].join(' | '));                // 20/40, 40/20 and 15/15 surge sets
  for (const [fam, f] of [['GRV', 'sfin'], ['AN', 'adesc'], ['AN', 'apyr']]) for (const s of LV[fam].map((lv) => sess(fam, f, lv))) {
    assert.ok(Array.isArray(s.struct.blocks) && s.struct.blocks.length >= 2); assert.equal(s.struct.reps, s.struct.blocks.reduce((a, b) => a + b.reps, 0));
  }
  // heart-rate mode: surge sets and anaerobic efforts by feel, the hold and the steady gravel formats by bands; German complete
  assert.match(sess('GRV', 'ss', 6, { mode: 'hr' }).hr, /^by feel/); assert.match(sess('AN', 'sets', 6, { mode: 'hr' }).hr, /^by feel/);
  assert.match(sess('AN', 'hold', 6, { mode: 'hr' }).hr, /bpm on the hold$/); assert.match(sess('GRV', 'tsurge', 6, { mode: 'hr' }).hr, /^\d+–\d+ bpm$/);
  for (const fam of ['GRV', 'AN']) for (const f of ORDER[fam]) for (const mode of ['power', 'hr']) {
    const s = sess(fam, f, 6, { mode, variant: 1 });
    for (const k of ['desc', 'name']) { const d = E.de.str(s[k]); assert.notEqual(d, s[k]); assert.doesNotMatch(d, /\b(the|with|easy|each|then|your|after|between|warm-up|cool-down|surges?|attack)\b/, d); }
  }
});

// a gravel A race on Sat 6 Mar (the fixture plan of the report: low-cadence torque as the key session in almost every week)
const GEV = { id: 'g1', type: 'event', created: '2026-11-01T10:00:00Z', date: '2027-03-06', name: 'Gravel race', priority: 'A', value: 'A', sport: 'gravel', duration_h: 6 };
const gravel = (extra = {}) => ({ ...J(FIX), feedback: [...(FIX.feedback || []), GEV], _noComp: true, ...extra });
const grvWeeks = (c, from, k) => Array.from({ length: k }, (_, i) => add(from, 7 * i)).map((mon) => ({ mon,
  s: J(E.model(c, mon)).plan.days.map((d) => d.sess).find((x) => x && x.code === 'GRV') || null }));
const grvCheck = (W, name) => {
  const G = W.filter((w) => w.s);
  G.forEach((w, i) => G.slice(0, i).forEach((x) => assert.ok(!same(x.s, w.s), `${name}: ${w.mon} repeats ${x.mon}: ${w.s.name} ${sig(w.s)}`)));
  W.forEach((w, i) => { if (i && w.s && W[i - 1].s) assert.notEqual(w.s.format.id, W[i - 1].s.format.id, `${name}: ${W[i - 1].mon} and ${w.mon} both ${w.s.format.id}`); });
  return G;
};
t('gravel A race over 12 weeks: no gravel session twice (near-identical counts), no format back to back, the rotation is varied', () => {
  // levels from the fixture's history (the reported plan) and pinned levels
  const H = grvCheck(grvWeeks(gravel(), '2026-12-07', 12), 'history');
  assert.ok(H.length >= 7, H.map((w) => w.mon).join(' '));
  assert.ok(new Set(H.map((w) => w.s.format.id)).size >= 5, H.map((w) => w.s.format.id).join(' '));
  const Pn = grvCheck(grvWeeks(gravel({ _progPin: { VO2: 4.5, THR: 4.5, SST: 4, GRV: 4.5 }, _fmtPin: false }), '2026-11-30', 12), 'pinned');
  assert.ok(Pn.length >= 7 && new Set(Pn.map((w) => w.s.format.id)).size >= 5, Pn.map((w) => w.s.format.id).join(' '));
  for (const w of Pn) { assert.equal(w.s.format.id, w.s.struct.fmt); assert.ok(w.s.format.why && w.s.format.why.endsWith('.')); }
  // the rotation itself: 12 weeks in a row, never back to back, at least three formats in any four
  const R = weeks(12).map((mon) => P.rotation(gravel(), 'GRV', mon, mon).f);
  R.slice(1).forEach((f, i) => assert.notEqual(f, R[i], R.join(' ')));
  for (let i = 0; i + 4 <= 12; i++) assert.ok(new Set(R.slice(i, i + 4)).size >= 3, R.join(' '));
  // the same week on a later day keeps its gravel session
  const mon = H[2].mon, later = J(E.model(gravel(), add(mon, 1))).plan.days.map((d) => d.sess).find((x) => x && x.code === 'GRV');
  if (later) assert.equal(sig(later), sig(H[2].s));
});

t('anaerobic: a punchy road race puts anaerobic sessions in the peak weeks, each a different format and workout', () => {
  const pun = { id: 'e1', type: 'event', created: '2026-11-01T10:00:00Z', date: '2027-02-07', name: 'Test race', priority: 'A', value: 'A', sport: 'road', duration_h: 1 };
  const R = weeks(12).map((mon) => P.rotation({ ...J(FIX), _noComp: true, feedback: [...(FIX.feedback || []), pun] }, 'AN', mon, mon).f);
  R.slice(1).forEach((f, i) => assert.notEqual(f, R[i], R.join(' ')));
  for (let i = 0; i + 4 <= 12; i++) assert.ok(new Set(R.slice(i, i + 4)).size >= 3, R.join(' '));
  const st = P.rotationState('AN'), picks = [];
  for (let i = 0; i < 40; i++) picks.push(J(P.rotationStep(st, 'AN', 'none')));
  picks.forEach((x, i) => assert.ok(picks.slice(Math.max(0, i - 12), i + 1).filter((y) => y.f === x.f).length <= SLOTS.AN[x.f]));
});

if (process.env.SHOW) console.log(JSON.stringify({ MIX, LIM }, null, 1));
console.log(`\nsession formats: ${n} tests passed (engine v${E.engineVersion})`);
