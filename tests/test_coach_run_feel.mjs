// How a run felt (B117): the rating moves the label by at most one step near a zone border or while the threshold is an
// estimate; several consistent ratings adjust the run threshold that is only taken from the bike; bike training is untouched.
// SYNTHETIC data only: the fixture (rides only) plus hand-made runs.
//   TZ=Europe/Berlin node tests/test_coach_run_feel.mjs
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
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const J = (x) => JSON.parse(JSON.stringify(x));
let n = 0, id = 8000;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const BIKE = 155, BASE = 160, MAX = 187, MON = '2026-11-23';
const run = (date, o = {}) => ({ id: ++id, name: 'Synthetic run', sport_type: 'Run', start: date + 'T10:00', date, kind: 'training', dist: 7.6, mt: 2760, et: 2800,
  elev: 160, hr: 146, maxhr: 158, avgw: null, np: null, if: null, vi: null, method: 'hr', kj: null, ef: null, cad: 160, re: null, trainer: false, z: null, tss: 58, ...o });
const rate = (a, value, o = {}) => ({ id: 'rpe-' + a.id, type: 'rpe', created: a.date + 'T18:00:00Z', date: a.date, activity: a.id, value, ...o });
const mk = (extra = [], fb = [], o = {}) => {
  const c = JSON.parse(FIX), today = o.generated || MON;
  Object.assign(c, { lthr: BIKE, lthr_auto: BIKE, max_hr: MAX, generated: today, feedback: fb, health: [] }, o);
  c.activities = [...c.activities.filter((a) => a.date < today), ...extra].sort((a, b) => a.start.localeCompare(b.start));
  const more = {}; extra.forEach((a) => { more[a.date] = (more[a.date] || 0) + a.tss; });               // the runs' load, as in an export
  c.series = c.series.filter((r) => r.date <= today).map((r) => (more[r.date] ? { ...r, tss: r.tss + more[r.date], train: (r.train || 0) + more[r.date] } : r));
  return c;
};
const M = (c, lang) => J(E.model(J(c), c.generated, lang ? { lang } : undefined));
const act = (m, i) => m.activityWeeks.flatMap((w) => w.acts).find((a) => a.id === i);
const txt = (a) => a.verdict.map((v) => v.text).join(' ');
const thr = (c) => J(E.run.thresholds(J(c), c.generated));
const one = (o, v, extra = [], lang, co) => { const a = run(MON, o), m = M(mk([...extra, a], [...(extra.length ? RACES : []), ...(v == null ? [] : [rate(a, v)])], co), lang); return { a: act(m, a.id), m }; };
// k rated runs, 5 days apart, the newest 2 days ago
const series = (k, v, o = {}, gap = 5) => { const R = [...Array(k)].map((_, i) => run(add(MON, -2 - gap * i), typeof o === 'function' ? o(i) : o)); return [R, R.map((a, i) => rate(a, typeof v === 'function' ? v(i) : v))]; };
const L = (k, v, o, co, gap) => { const [R, F] = series(k, v, o, gap); return thr(mk(R, F, co)); };

t('the example: 46 min at 91 % of a threshold taken from the bike, felt easy', () => {
  const no = one({}, null).a, { a, m } = one({}, 1);
  assert.equal(no.type, 'Steady to tempo run'); assert.deepEqual(no.zones, [1380, 1380, 0]);
  assert.equal(a.type, 'Easy run'); assert.deepEqual(a.zones, [2760, 0, 0]);
  assert.match(txt(a), /91% of your run threshold \(160 bpm\): steady to tempo\. That threshold is estimated from the bike.* You rated it easy, so the verdict is easy\./);
  assert.match(m.todayCard.reason, /^46 min run on a rest day, easy\./);
  assert.deepEqual([m.thresholds.run.lthr, m.thresholds.run.lthrMethod], [BASE, 'from-bike'], 'one answer leaves the threshold alone');
  assert.equal(m.thresholds.run.lthrAdj, undefined);
  // caution stays: what the run means for the legs and the plan does not depend on the rating
  const q = one({}, null).m;
  assert.deepEqual(m.plan.days.map((d) => d.sess && d.sess.code), q.plan.days.map((d) => d.sess && d.sess.code));
});

t('hard at the border goes up one step; moderate and could not finish leave the label', () => {
  assert.equal(one({}, 3).a.type, 'Tempo run'); assert.equal(one({}, 4).a.type, 'Tempo run');
  assert.match(txt(one({}, 4).a), /You rated it very hard, so the verdict is tempo\./);
  for (const v of [2, 5]) { const x = one({}, v).a; assert.equal(x.type, 'Steady to tempo run'); assert.doesNotMatch(txt(x), /You rated/); }
  assert.match(txt(one({ hr: 138 }, 1).a), /You rated it easy, which fits\./);
});

// four runs of 32 min on the days of a run race: the run threshold is measured (165), so only borders move
const HARD = () => [28, 21, 14, 7].map((k) => run(add(MON, -k), { hr: 165, mt: 1920, dist: 6, elev: 20 }));
const race = (date, sport = 'run') => ({ id: 'race-' + date, type: 'event', created: '2026-09-01T08:00:00Z', date, value: 'B', priority: 'B', sport, race_distance: sport === 'run' ? '10k' : undefined });
const RACES = [28, 21, 14, 7].map((k) => race(add(MON, -k)));
t('contradiction: clear numbers win over the rating, and the text says so', () => {
  const x = one({ hr: 165 }, 1, HARD());
  assert.equal(x.m.thresholds.run.lthrMethod, 'runs'); assert.equal(x.a.type, 'Threshold run'); assert.equal(x.a.key, true);
  assert.match(txt(x.a), /You rated it easy, but the heart rate is clearly in this zone, so the verdict stays\./);
  const y = one({ hr: 132 }, 3, HARD());
  assert.equal(y.a.type, 'Recovery run'); assert.match(txt(y.a), /You rated it hard, but the heart rate is clearly.*Heat, hills or tired legs/);
  const z = one({ hr: 150.5 }, 1, HARD());                                // 91.2 %: tempo, within 2 % of the border below
  assert.equal(z.a.type, 'Steady to tempo run'); assert.match(txt(z.a), /You rated it easy and it was close to the zone border, so the verdict is steady to tempo\. A rating moves/);
  assert.equal(one({ hr: 154 }, 1, HARD()).a.type, 'Tempo run');           // 93.3 %: too far from it
});

t('never more than one step, in either direction; long runs do not go up; a rating never lifts the hard-day rules', () => {
  const T = ['Recovery run', 'Easy run', 'Steady to tempo run', 'Tempo run', 'Tempo to threshold run', 'Threshold run', 'Hard run'];
  for (let hr = 125; hr <= 151; hr++) for (const v of [1, 2, 3, 4, 5]) {
    const a = one({ hr }, null).a, b = one({ hr }, v).a, d = T.indexOf(b.type) - T.indexOf(a.type);
    assert.ok(Math.abs(d) <= 1 && !(v === 1 && d > 0) && !((v === 3 || v === 4) && d < 0) && !((v === 2 || v === 5) && d), `${hr} ${v}: ${a.type} → ${b.type}`);
    assert.equal(b.key, a.key);
  }
  const long = one({ hr: 140, mt: 6000, dist: 16 }, 3).a;
  assert.equal(long.type, 'Long run'); assert.match(txt(long), /Long runs get hard through their length/);
  assert.equal(one({ hr: 165 }, 1, HARD()).a.key, true);
});

t('pace verdicts: the same rule on a known threshold pace', () => {
  const c = (v) => { const a = run(MON, { elev: 20, dist: 8.87, mt: 2700, hr: null, maxhr: null }), x = mk([a], v ? [rate(a, v)] : []); x.runBest = [['2026-11-01', '10k', 2700]]; return act(M(x), a.id); };
  const a = c(), b = c(1);
  assert.match(txt(a), /^Average graded pace/); assert.notEqual(a.type, b.type); assert.match(txt(b), /close to the zone border/);
});

t('threshold: one and two answers do nothing, three move it by 2 bpm, more by up to 5, never further than those runs say', () => {
  assert.deepEqual([1, 2].map((k) => L(k, 1).lthrMethod), ['from-bike', 'from-bike']);
  const l3 = L(3, 1); assert.deepEqual([l3.lthr, l3.lthrMethod, l3.lthrAdj.bpm, l3.lthrAdj.runs], [162, 'from-feel', 2, 3]);
  assert.equal(L(6, 1).lthr, 162);                                                                        // 146 is 2 bpm above 90 % of 160
  assert.deepEqual([3, 4, 5, 6].map((k) => L(k, 1, { hr: 150 }).lthr), [162, 163, 164, 165]);
  assert.equal(L(8, 1, { hr: 150 }).lthr, 165);                                                           // cap: + 5
  assert.equal(L(8, 1, { hr: 150 }, { max_hr: 171 }).lthr, 162);                                          // 95 % of max HR
  assert.equal(L(8, 1, { hr: 150 }, { max_hr: 160 }).lthrMethod, 'from-bike');
});

// hard at an easy heart rate, by someone who runs regularly (unrated runs before), flat
const OLD = () => [-20, -22, -24, -34, -36, -38].map((k) => run(add(MON, k), { hr: 130 }));
const down = (k, v = 3, o = {}, co) => { const [R, F] = series(k, v, { hr: 139, elev: 20, maxhr: 150, ...o }); return thr(mk([...OLD(), ...R], F, co)); };
t('threshold: the other direction, not below the bike threshold; hills, long runs, intervals and unused legs do not count', () => {
  assert.equal(down(2).lthr, 160); assert.equal(down(3).lthr, 158); assert.equal(down(3).lthrAdj.bpm, -2); assert.equal(down(7).lthr, BIKE);
  assert.equal(down(7, 3, { hr: 143 }).lthr, 159, 'just below 90 %: hardly anything');
  for (const o of [{ elev: 160 }, { mt: 4200 }, { maxhr: 165 }, { hr: 120 }]) assert.equal(down(6, 3, o).lthrMethod, 'from-bike', JSON.stringify(o));
  assert.equal(down(6, 5).lthrMethod, 'from-bike');
  const [R, F] = series(3, 3, { hr: 139, elev: 20, maxhr: 150 }, 12);      // three runs in 4 weeks: legs not used to running
  assert.equal(thr(mk(R, F)).lthrMethod, 'from-bike');
});

t('mixed answers do not move it; one outlier in four is tolerated', () => {
  assert.equal(L(6, (i) => (i % 2 ? 1 : 3)).lthrMethod, 'from-bike');
  assert.equal(L(5, (i) => (i < 3 ? 1 : 2)).lthrMethod, 'from-bike');
  assert.equal(L(4, (i) => (i < 3 ? 1 : 2)).lthr, 162);
  assert.equal(L(6, 1, { hr: 135 }).lthrMethod, 'from-bike', 'easy runs that felt easy say nothing new');
});

t('window and spread: older answers fade, three days in a row are not enough, two runs on one day count once', () => {
  assert.equal(L(3, 1, {}, {}, 2).lthrMethod, 'from-bike'); assert.equal(L(3, 1, {}, {}, 4).lthr, 162);
  assert.equal(L(3, 1, {}, {}, 20).lthrMethod, 'from-bike', 'the third is 42 days old');
  const [R, F] = series(2, 1, {}, 10), twin = run(R[0].date);
  assert.equal(thr(mk([...R, twin], [...F, rate(twin, 1)])).lthrMethod, 'from-bike');
});

t('days with illness, a bad feeling or tired legs, and red readiness do not count', () => {
  const [R, F] = series(3, 1), d = R[1].date, no = (f) => assert.equal(thr(mk(R, [...F, ...f])).lthrMethod, 'from-bike', JSON.stringify(f));
  no([{ id: 'f', type: 'feel', created: d + 'T07:00:00Z', date: d, value: 2 }]);
  no([{ id: 'f', type: 'feel', created: d + 'T07:00:00Z', date: d, value: 3, tags: ['legs'] }]);
  no([{ id: 's', type: 'sick', created: d + 'T07:00:00Z', date: d, value: 'neck' }, { id: 'w', type: 'well', created: d + 'T20:00:00Z', date: add(d, 1) }]);
  assert.equal(thr(mk(R, [...F, { id: 'f', type: 'feel', created: d + 'T07:00:00Z', date: d, value: 4 }])).lthr, 162);
  const H = [...Array(100)].map((_, i) => ({ date: add(MON, -i), hrv: 60 + (i % 5), rhr: 50, sleep: 7.5 }));
  assert.equal(thr(mk(R, F, { health: H })).lthr, 162);
  H.find((h) => h.date === d).rhr = 62;
  assert.equal(thr(mk(R, F, { health: H })).lthrMethod, 'from-bike');
});

t('reset: a race, a new bike threshold, a deleted or changed answer', () => {
  const [R, F] = series(4, 1);
  const h = thr(mk([...R, run(add(MON, -1), { hr: 164, mt: 1920 })], [...F, race(add(MON, -1))])); assert.deepEqual([h.lthr, h.lthrMethod, h.lthrAdj], [164, 'runs', null]);
  assert.equal(thr(mk(R, [...F, { id: 'lthr', type: 'lthr', created: add(MON, -1) + 'T08:00:00Z', value: 155 }])).lthrMethod, 'from-bike');
  assert.equal(thr(mk(R, [...F, { id: 'lthr', type: 'lthr', created: add(MON, -40) + 'T08:00:00Z', value: 155 }])).lthr, 162);
  const G = F.slice(0, 3);
  assert.equal(thr(mk(R, G)).lthr, 162);
  assert.equal(thr(mk(R, [...G, rate(R[0], null, { created: MON + 'T09:00:00Z' })])).lthrMethod, 'from-bike');
  const del = { ...rate(R[0], 1), created: MON + 'T09:00:00Z' }; delete del.value;                // as the app sends it
  assert.equal(thr(mk(R, [...G, del])).lthrMethod, 'from-bike');
  assert.equal(thr(mk(R, [...G, rate(R[0], 3, { created: MON + 'T09:00:00Z' })])).lthrMethod, 'from-bike');
});

// ── one run against the estimate: a held average is a lower bound ──
const ONE = (hr, v, o = {}, fb = []) => { const a = run(MON, { hr, elev: 20, maxhr: null, ...o }); return thr(mk([...OLD(), a], [...fb, ...(v ? [rate(a, v)] : [])])); };
t('one run without proof of a hard effort can only raise the threshold, within the caps', () => {
  for (const v of [null, 1, 2, 3, 5]) for (let hr = 120; hr <= 185; hr++) {
    const x = ONE(hr, v), want = Math.min(Math.max(BASE, hr), BIKE + 12);
    assert.deepEqual([x.lthr, x.lthrMethod], [want, want > BASE ? 'from-run' : 'from-bike'], `${hr} ${v}`);
  }
  assert.equal(thr(mk([run(MON, { hr: 175 })], [], { max_hr: 170 })).lthr, 165, '97 % of max HR');
  assert.equal(ONE(165, null, { mt: 1000 }).lthr, BASE); assert.equal(ONE(165, null, { mt: 5000 }).lthr, BASE);
});
t('a race or a very hard run lowers it a little, only near the limit; easy, hilly, short, long or interval runs do not', () => {
  const R0 = [race(MON)];
  assert.deepEqual([ONE(152, 4).lthr, ONE(152, 4).lthrMethod], [156, 'runs']); assert.equal(ONE(152, null, {}, R0).lthr, 156);
  assert.equal(ONE(158, null, {}, R0).lthr, 158); assert.equal(ONE(144, 4).lthr, BASE);
  const mid = ONE(148, 4); assert.deepEqual([mid.lthrMethod, mid.lthrAdj.bpm], ['from-run', -3]);
  for (let hr = 120; hr <= 160; hr++) assert.ok(ONE(hr, 4).lthr >= BASE - 4 && ONE(hr, 4).lthr >= Math.min(BASE, hr));
  for (const [v, o, fb] of [[4, { elev: 160 }], [4, { mt: 1500 }], [4, { mt: 4000 }], [1, {}, R0], [2, {}, R0], [null, {}, [race(MON, 'road')]], [null, { mt: 4000 }, R0],
    [4, {}, [{ id: 'f', type: 'feel', created: MON + 'T07:00:00Z', date: MON, value: 2 }]], [4, {}, [{ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: 'running' }]]])
    assert.equal(ONE(152, v, o, fb).lthr, BASE, JSON.stringify([v, o, fb]));
  const m = one({ hr: 165, elev: 20 }, 1);                                   // easy above the estimate: the athlete's word still counts
  assert.equal(m.m.thresholds.run.lthrMethod, 'from-run'); assert.equal(m.a.type, 'Tempo to threshold run');
  assert.match(m.m.thresholds.run.lthrSource, /^the highest average heart rate you held in a run, 5 bpm above/);
  const x = run(add(MON, -3), { hr: 152, elev: 20 }), c = mk([...OLD(), x, run(MON, { hr: 159, elev: 20 })], [rate(x, 4)]);
  assert.equal(thr(c).lthr, 159, 'the average held in another run stays the lower bound');
});
t('no cliffs: 1 bpm more in one run, or in all of them, never moves the threshold by more than 1 bpm', () => {
  const smooth = (f, tag) => { let p = null, top = 0; for (let hr = 115; hr <= 180; hr += 0.5) { const L1 = f(hr); if (p != null) top = Math.max(top, Math.abs(L1 - p)); p = L1; } assert.ok(top <= 1, `${tag}: ${top}`); };
  for (const v of [null, 1, 2, 3, 4, 5]) for (const fb of [[], [race(MON)]]) smooth((hr) => ONE(hr, v, {}, fb).lthr, `one run rated ${v} race ${fb.length}`);
  for (const v of [1, 2, 3, 4, 5]) for (const k of [3, 5, 7]) {
    smooth((hr) => { const [R, F] = series(k, v, { hr, elev: 20, maxhr: null }); return thr(mk([...OLD(), ...R], F)).lthr; }, `all ${k} rated ${v}`);
    for (const w of [1, 2, 3, 4]) for (const h of [139, 148]) smooth((hr) => { const [R, F] = series(k, (i) => (i === 1 ? w : v), (i) => ({ hr: i === 1 ? hr : h, elev: 20, maxhr: null })); return thr(mk([...OLD(), ...R], F)).lthr; }, `one of ${k} at ${h}, ${w} against ${v}`);
  }
});
t('running and both mode: load follows the threshold, without a jump at 98 % of the bike threshold', () => {
  for (const sport of ['running', 'both']) {
    const S = [{ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: sport }];
    const tss = (hr) => { const a = run(MON, { hr, sport_type: 'TrailRun' }); return act(M(mk([...OLD(), a], S)), a.id).tss; };
    const T = [149, 150, 151, 152, 153, 154, 155].map(tss);
    T.slice(1).forEach((x, i) => assert.ok(x >= T[i] && x - T[i] <= 2, `${sport} ${T}`));
  }
});

t('the order of answers and entries does not matter; the same data gives the same model', () => {
  const [R, F] = series(5, 1), a = M(mk(R, F));
  assert.deepEqual(M(mk(R, [...F].reverse())), a);
  const G = F.map((f, i) => ({ ...f, created: add(MON, -1) + `T1${(i * 3) % 5}:00:00Z` })); assert.equal(thr(mk(R, G)).lthr, 162);
  assert.deepEqual(M(mk([...R].reverse(), F)), a);
});

t('the effect is shown: source text, zones, labels; bpm and runs are true', () => {
  const [R, F] = series(6, 1), m = M(mk(R, F)), r = m.thresholds.run;
  assert.equal(r.lthrSource, 'adjusted by how your runs felt (bike threshold HR + 5, raised by 2 bpm after 6 easy runs)');
  assert.deepEqual(r.lthrAdj, { bpm: 2, runs: 6, base: BASE });
  assert.deepEqual(m.runZones.hr[1], ['Z2', '138–146']); assert.equal(m.thresholds.bike ? m.lthr : BIKE, BIKE);
  assert.match(txt(act(m, R[0].id)), /90% of your run threshold \(162 bpm\): steady to tempo\. That threshold is estimated from the bike and adjusted by how your runs felt/);
});

t('bike training is untouched: levels, targets, rhythm and sessions with and without ratings of ordinary runs', () => {
  const [R] = series(6, 1), hard = run(add(MON, -4), { hr: 154, mt: 2400 });
  for (const sport of ['cycling', 'both']) for (const runs of [R, [...R, hard]]) {
    const S = [{ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: sport }];
    const bike = (m) => ({ lv: m.progression, days: m.plan.days.filter((d) => d.sess && d.sess.sport !== 'run').map((d) => [d.date, d.sess.name, d.sess.desc, d.sess.level]), rh: m.rhythm, str: m.plan.days.map((d) => d.extra && d.extra.name), lthr: m.lthr });
    const base = bike(M(mk(runs, S)));
    assert.ok(base.days.length);
    for (const v of [1, 3, 5]) assert.deepEqual(bike(M(mk(runs, [...S, ...runs.map((a) => rate(a, v))]))), base, `${sport} ${v}`);
  }
});

t('askFeel: every run of 20 min or more in every sport mode, on the day and in the list; not rides, commutes or short runs', () => {
  for (const sport of ['cycling', 'running', 'both']) {
    const a = run(MON), s = run(MON, { mt: 900, dist: 3, start: MON + 'T18:00' }), k = run(MON, { kind: 'commute' }), m = M(mk([a, s, k], [{ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: sport }]));
    const all = m.activityWeeks.flatMap((w) => w.acts);
    assert.deepEqual(all.filter((x) => x.askFeel).map((x) => x.id), [a.id]);
    assert.deepEqual(m.plan.days.find((d) => d.date === MON).done.filter((x) => x.askFeel).map((x) => x.id), [a.id]);
  }
});

t('running modes: one coach object kept across answers (web) gives the same loads as a fresh one (iOS, Worker)', () => {
  const [R, F] = series(5, 1), S = (v) => ({ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: v });
  const c = mk(R, [S('running')]); E.model(c, MON);
  for (const fb of [[S('running'), ...F], [S('both')], [S('cycling'), ...F]]) {
    c.feedback = fb; assert.deepEqual(J(E.model(c, MON)), M(mk(R, fb)));
  }
});

t('a planned key run keeps its verdict: the average hides the intervals', () => {
  const S = [{ id: 'sport', type: 'sport', created: '2026-09-01T08:00:00Z', value: 'running' }, { id: 'runpace', type: 'runpace', created: '2026-09-01T08:00:00Z', value: 300 }];
  const a = run(MON, { dist: 8, mt: 2600, elev: 10 }), f = (v) => act(M(mk([a], v ? [...S, rate(a, v)] : S)), a.id);
  assert.equal(f().key, true); assert.equal(f(3).type, f().type); assert.equal(f(1).type, f().type);
});

t('German: every new sentence is translated', () => {
  const miss = new Set(E.de.missing()), [R, F] = series(6, 1), dn = series(6, 3, { hr: 139, elev: 20, maxhr: 150 });
  for (const [o, v, x] of [[{}, 1], [{}, 3], [{}, 4], [{ hr: 138 }, 1], [{ hr: 165 }, 1, HARD()], [{ hr: 132 }, 4, HARD()], [{ hr: 150.5 }, 1, HARD()], [{ hr: 140, mt: 6000 }, 3], [{ hr: 165 }, 3, HARD()]]) one(o, v, x, 'de');
  one({ hr: 165 }, 1, [], 'de'); { const a = run(MON, { hr: 148, elev: 20 }); M(mk([...OLD(), a], [rate(a, 4)]), 'de'); }
  const m = M(mk(R, F), 'de'); M(mk([...OLD(), ...dn[0]], dn[1]), 'de');
  assert.deepEqual(J(E.de.missing().filter((x) => !miss.has(x) && !/^[a-z-]+$|^Synthetic/.test(x))), []);
  assert.equal(m.thresholds.run.lthrSource, 'angepasst nach dem Gefühl deiner Läufe (Schwellen-HF Rad + 5, nach 6 lockeren Läufen um 2 bpm angehoben)');
  const d = one({}, 1, [], 'de').a;
  assert.equal(d.typeLabel, 'Lockerer Lauf'); assert.match(txt(d), /Du hast den Lauf als locker bewertet, deshalb lautet die Einordnung „locker“\./);
  if (process.env.SHOW) console.log(txt(one({}, null, [], 'de').a), '\n', txt(d), '\n', txt(one({}, 1).a), '\n', txt(act(m, R[0].id)));
});

console.log(`\nhow a run felt: ${n} tests passed (engine v${E.engineVersion})`);
