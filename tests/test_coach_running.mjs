// Sport mode: running and both (B85, B17). SYNTHETIC data only: the fixture plus hand-made runs and best efforts.
//   TZ=Europe/Berlin node tests/test_coach_running.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E0 = ctx.CoachEngine;
const J0 = (x) => x == null ? x : JSON.parse(JSON.stringify(x));
// plain objects of this realm (the engine runs in its own vm context)
const E = { ...E0, run: Object.fromEntries(Object.entries(E0.run).map(([k, f]) => [k, typeof f === 'function' ? (...a) => J0(f(...a)) : f])),
            workout: { plan: (...a) => J0(E0.workout.plan(...a)), export: (...a) => J0(E0.workout.export(...a)) } };
const FIX = fs.readFileSync(here('fixtures/coach.json'), 'utf8');
const TODAY = '2026-11-23', T0 = '2026-11-20T08:00:00Z';
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const J = (x) => JSON.parse(JSON.stringify(x));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const set = (type, value) => ({ id: 's-' + type, type, created: T0, value });
const ev = (date, sport, rd, prio = 'A', name) => ({ id: 'e-' + date + sport, type: 'event', created: T0, date, name: name || `Test ${sport}`, priority: prio, value: prio, sport, race_distance: rd });
// runs on Tue / Thu / Sun (Thu a tempo run), 8–14 km
const runs = (c, until = '2026-11-22') => {
  let id = 900;
  for (let d = c.window_start; d <= until; d = add(d, 1)) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay();
    if (![0, 2, 4].includes(wd)) continue;
    const km = wd === 0 ? 14 : 8, p = wd === 4 ? 290 : 330;
    c.activities.push({ id: ++id, name: 'Synthetic run', sport_type: 'Run', start: d + 'T07:00', date: d, kind: 'training', dist: km, mt: km * p, et: km * p,
      elev: 40, hr: wd === 4 ? 165 : 148, maxhr: 175, avgw: null, np: null, if: null, vi: null, tss: 50, method: 'hr', kj: null, ef: null, cad: 170, re: null, trainer: false, z: null });
  }
  c.activities.sort((a, b) => a.start.localeCompare(b.start));
  return c;
};
const mk = (fb = [], opt = {}) => {
  const c = JSON.parse(FIX);
  c.feedback = [...(c.feedback || []), ...fb];
  if (opt.runs !== false) runs(c);
  if (opt.best !== false) c.runBest = [['2026-10-20', '10k', 2700], ['2026-11-01', '5k', 1290]];
  return c;
};
const HARD = s => !!s && (s.key || (s.race && s.zone === 'Race' && s.code === 'RACE'));
const noBackToBack = (days, label) => {
  for (let i = 1; i < days.length; i++) {
    const a = days[i - 1].sess, b = days[i].sess;
    if (days[i - 1].status === 'past' || !a || !b) continue;
    assert.ok(!(a.key && b.key), `${label}: hard days back to back (${days[i - 1].date} ${a.code}, ${days[i].date} ${b.code})`);
  }
};

// ── thresholds ──────────────────────────────────────────────────────────────────
t('threshold pace from best efforts (Riegel to 60 min), override wins, heart-rate estimate without best efforts', () => {
  const c = mk();
  const rt = E.run.thresholds(c, TODAY);
  const p10 = 3600 / (10 * Math.pow(3600 / 2700, 1 / 1.06)), p5 = 3600 / (5 * Math.pow(3600 / 1290, 1 / 1.06));
  assert.equal(rt.pace, Math.round(Math.min(p10, p5)));
  assert.deepEqual([rt.method, rt.confidence], ['best-efforts', 'high']);
  assert.equal(rt.source.dist, p5 < p10 ? '5k' : '10k');
  assert.equal(E.run.thresholds(mk([set('runpace', 255)]), TODAY).pace, 255);
  assert.equal(E.run.thresholds(mk([set('runpace', 255), { ...set('runpace', null), id: 's-runpace2', created: '2026-11-21T08:00:00Z' }]), TODAY).method, 'best-efforts');
  assert.equal(E.run.thresholds(mk([set('runpace', 900)]), TODAY).method, 'best-efforts', 'out-of-range override ignored');
  const hr = E.run.thresholds(mk([], { best: false }), TODAY);
  assert.equal(hr.method, 'hr-estimate'); assert.equal(hr.confidence, 'low');
  assert.ok(hr.pace > 200 && hr.pace < 330, hr.pace);
  const none = E.run.thresholds(mk([], { best: false, runs: false }), TODAY);
  assert.equal(none.pace, null);
  // old best efforts (over 180 days) do not count
  const old = mk([], { runs: false }); old.runBest = [['2026-03-01', '5k', 1100]];
  assert.equal(E.run.thresholds(old, TODAY).pace, null);
});
t('run LTHR: bike LTHR + 5; an average held in a run raises it, never lowers it (B117)', () => {
  const c = mk();
  const rt = E.run.thresholds(c, TODAY);
  assert.deepEqual([rt.lthr, rt.lthrMethod], [Math.round(Math.min(c.lthr + 5, c.max_hr * 0.95)), 'from-bike'], 'runs at 165 bpm at most');
  const up = mk(); up.activities.find(a => a.sport_type === 'Run' && a.mt >= 1200 && a.mt <= 4500).hr = 176;
  assert.deepEqual([E.run.thresholds(up, TODAY).lthr, E.run.thresholds(up, TODAY).lthrMethod], [176, 'from-run']);
  const easy = mk(); easy.activities.forEach(a => { if (a.sport_type === 'Run') a.hr = 140; });
  const r2 = E.run.thresholds(easy, TODAY);
  assert.deepEqual([r2.lthr, r2.lthrMethod], [Math.round(Math.min(c.lthr + 5, c.max_hr * 0.95)), 'from-bike']);
});

// ── load ────────────────────────────────────────────────────────────────────────
t('rTSS from pace (graded), hrTSS for trail runs and runs without pace', () => {
  const rt = { pace: 270, lthr: 170, rest: 50 };
  const at = E.run.tss({ sport_type: 'Run', mt: 3600, dist: 3600 / 270, elev: 0 }, rt);
  assert.equal(at.method, 'pace'); assert.ok(Math.abs(at.tss - 100) < 0.5, at.tss);
  const easy = E.run.tss({ sport_type: 'Run', mt: 3600, dist: 3600 / 340, elev: 0 }, rt);
  assert.ok(Math.abs(easy.tss - 100 * (270 / 340) ** 2) < 0.5, easy.tss);
  const hilly = E.run.tss({ sport_type: 'Run', mt: 3600, dist: 3600 / 340, elev: 400 }, rt);
  assert.ok(hilly.tss > easy.tss, 'climbing raises the load');
  const ngp = E.run.tss({ sport_type: 'Run', mt: 3600, dist: 10, ngp: 270 }, rt);
  assert.ok(Math.abs(ngp.tss - 100) < 0.5, 'normalised graded pace wins');
  const trail = E.run.tss({ sport_type: 'TrailRun', mt: 3600, dist: 9, hr: 160 }, rt);
  assert.equal(trail.method, 'hr'); assert.ok(Math.abs(trail.tss - 100 * ((160 - 50) / 120) ** 2) < 0.5);
  assert.equal(E.run.tss({ sport_type: 'Run', mt: 3600, dist: 0 }, { ...rt, pace: null }), null);
});
t('load per sport: running mode puts rTSS into the series, cycling mode keeps it', () => {
  const cy = J(E.model(mk(), TODAY)), ru = J(E.model(mk([set('sport', 'running')]), TODAY));
  for (const m of [cy, ru]) {
    assert.deepEqual(Object.keys(m.load).sort(), ['bike', 'combined', 'run']);
    assert.ok(m.load.run.ctl > 5 && m.load.bike.ctl > 5);
    assert.ok(m.load.run.avgWeekMin > 100, m.load.run.avgWeekMin);
  }
  assert.equal(cy.load.combined.ctl, J(E.model(JSON.parse(FIX), TODAY)).load.combined.ctl, 'cycling mode: the series as exported');
  assert.notEqual(ru.load.combined.ctl, cy.load.combined.ctl, 'running mode: rTSS instead of the export numbers');
  assert.equal(ru.load.run.ctl, cy.load.run.ctl, 'the run family is the same number in both modes');
});

// ── zones and sessions ──────────────────────────────────────────────────────────
t('run zones: 6 pace zones from threshold pace, 5 HR zones from run LTHR', () => {
  const z = E.run.zones({ pace: 300, lthr: 170 });
  assert.equal(z.pace.length, 6); assert.equal(z.hr.length, 5);
  assert.deepEqual(z.pace[3], ['Z4', '4:57–5:16 /km', 'Threshold']);
  assert.equal(z.pace[0][1], '≥ 6:25 /km'); assert.equal(z.hr[4][1], '> 170');
  assert.deepEqual(E.run.zones({ pace: null, lthr: 170 }).pace, []);
});
t('run sessions: ladders climb, pace and HR targets, distance reps from the pace', () => {
  const rt = { pace: 270, lthr: 168, rest: 50 }, c = { ftp: 200, max_hr: 190 };
  const lab = lv => { const s = E.run.session(c, 'RVO2', lv, rt); return [s.name, s.struct.reps, s.struct.m || null]; };
  assert.deepEqual(lab(1), ['30/30 run intervals', 2, null]);
  assert.deepEqual(lab(3), ['VO2max repeats', 6, 800]);
  assert.deepEqual(lab(5), ['VO2max repeats', 5, 1000]);
  const thr = E.run.session(c, 'RTHR', 1, rt), thr10 = E.run.session(c, 'RTHR', 10, rt);
  assert.deepEqual([thr.struct.reps, thr.struct.on, thr10.struct.reps, thr10.struct.on], [3, 8, 2, 20]);
  assert.equal(thr.sport, 'run'); assert.ok(thr.key);
  assert.deepEqual(thr.targets.pace, { lo: Math.round(270 / 1.01), hi: Math.round(270 / 0.97) });
  assert.deepEqual(thr.targets.hr, { lo: Math.round(168 * 0.95), hi: 168 });
  const v = E.run.session(c, 'RVO2', 4, rt);
  assert.equal(v.struct.onS, Math.round(1000 / 1000 * 270 / 1.06), '1000 m at VO2max pace');
  const lr = E.run.session(c, 'LONGR', 7, rt);
  assert.equal(lr.name, 'Progression long run'); assert.ok(lr.late && lr.late.on === 15);
  assert.match(E.run.session(c, 'LONGR', 9, rt).desc, /Fast finish: the last 20 min at/);
  const nopace = E.run.session(c, 'RTHR', 3, { pace: null, lthr: 168, rest: 50 });
  assert.equal(nopace.pace, null); assert.match(nopace.desc, /160–168 bpm \(RPE 7\)/);
  for (const code of ['RECR', 'ENDR40', 'OPENR', 'PRER', 'RTMP', 'RHIL']) assert.equal(E.run.session(c, code, 3, rt).sport, 'run');
});
t('run workout export: FIT with a speed range (running), no .zwo / .mrc', () => {
  const s = E.run.session({ ftp: 200, max_hr: 190 }, 'RTHR', 3, { pace: 270, lthr: 168, rest: 50 });
  const ex = E.workout.export({ ...s, minutes: s.dur }, { date: '2026-12-01' });
  assert.deepEqual([ex.targets, ex.sport, ex.zwo, ex.mrc], ['pace', 'run', null, null]);
  const fit = Buffer.from(ex.fitBase64, 'base64');
  assert.equal(fit.toString('latin1', 8, 12), '.FIT');
  const p = E.workout.plan({ ...s, minutes: s.dur }, {});
  assert.ok(p.run && p.tp === 270);
  const hr = E.workout.export({ ...s, minutes: s.dur }, { mode: 'hr' });
  assert.equal(hr.targets, 'hr');
});

// ── plan per mode ───────────────────────────────────────────────────────────────
t('cycling mode (default) is unchanged by the sport setting', () => {
  const a = J(E.model(mk(), TODAY)), b = J(E.model(mk([set('sport', 'cycling')]), TODAY));
  assert.deepEqual(a, b);
  assert.equal(a.sport, 'cycling');
  assert.ok(a.plan.days.every(d => !d.sess || d.sess.sport !== 'run'));
  assert.equal(a.sportLayout.power, true); assert.equal(a.runProgression, undefined);
  // an unknown value is ignored
  assert.deepEqual(J(E.model(mk([set('sport', 'swimming')]), TODAY)), a);
});
t('running mode: run-only week, two key runs and a long run, no hard days back to back, run-day limit', () => {
  for (const day of [TODAY, add(TODAY, 7), add(TODAY, 14)]) {
    const m = J(E.model(mk([set('sport', 'running')]), day));
    const ss = m.plan.days.filter(d => d.status !== 'past' && d.sess && d.sess.code !== 'REST').map(d => d.sess);
    assert.ok(ss.every(s => s.sport === 'run'), ss.map(s => s.code).join());
    noBackToBack(m.plan.days, `running ${day}`);
    assert.ok(m.plan.days.filter(d => d.sess && d.sess.sport === 'run').length <= 5, 'run CTL 26: at most 4–5 run days');
    if (m.plan.type === 'build' && day === TODAY) {
      assert.equal(ss.filter(s => s.key).length, 2);
      assert.equal(ss.filter(s => s.code === 'LONGR').length, 1);
    }
    assert.equal(m.sportLayout.power, false); assert.equal(m.runProgression.length, 5);
    assert.ok(m.plan.why.some(x => /^Running focus/.test(x)));
    assert.ok(!m.plan.days.some(d => d.sess && d.sess.test), 'no FTP test in running mode');
  }
});
t('running mode ramp guard: run minutes at most +10 % on the last 4 weeks, long run at most 30 %', () => {
  const m = J(E.model(mk([set('sport', 'running')]), TODAY));
  const run = m.plan.days.filter(d => d.sess && d.sess.sport === 'run');
  const total = run.reduce((x, d) => x + d.sess.minutes, 0), long = run.find(d => d.sess.code === 'LONGR');
  assert.ok(total <= Math.max(90, Math.round(m.load.run.avgWeekMin * 1.1)) + 1, `${total} > cap`);
  if (long) assert.ok(long.sess.minutes <= Math.max(45, 0.3 / 0.7 * (total - long.sess.minutes)) + 5);
  // a cyclist new to running: 90 min, one key run, at most 3 run days
  const nw = J(E.model(mk([set('sport', 'running')], { runs: false, best: false }), TODAY));
  const nr = nw.plan.days.filter(d => d.sess && d.sess.sport === 'run');
  assert.ok(nr.length <= 3 && nr.filter(d => d.sess.key).length <= 1, nr.map(d => d.sess.code).join());
  assert.ok(nr.reduce((x, d) => x + d.sess.minutes, 0) <= 90);
  assert.ok(nw.plan.why.some(x => /^New to running/.test(x)));
});
t('both mode: bike and run in one week, never two hard days in a row across sports (also the season weeks)', () => {
  const c = () => mk([set('sport', 'both')]);
  const m = J(E.model(c(), TODAY));
  const ss = m.plan.days.filter(d => d.sess && d.sess.code !== 'REST').map(d => d.sess);
  assert.ok(ss.some(s => s.sport === 'run') && ss.some(s => s.sport === 'bike'));
  assert.ok(ss.some(s => s.key && s.sport === 'run') && ss.some(s => s.key && s.sport === 'bike'), 'one key session each');
  noBackToBack(m.plan.days, 'both');
  for (const w of m.season.weeks.slice(0, 6)) {
    const sw = J(E.seasonWeek(c(), w.monday, TODAY));
    if (sw) noBackToBack(sw.days, `season ${w.monday}`);
  }
});
t('both mode: a brick (bike → short run) in build weeks before a triathlon, none in cycling mode', () => {
  const tri = ev(add(TODAY, 7 * 7), 'triathlon', 'olympic', 'A', 'Test Tri');
  const m = J(E.model(mk([set('sport', 'both'), tri]), TODAY));
  assert.equal(m.phase.key, 'build');
  const b = m.plan.days.find(d => d.sess && d.sess.brick);
  assert.ok(b, 'brick planned'); assert.equal(b.sess.code, 'LONG'); assert.equal(b.sess.brick.run, 15);
  assert.match(b.sess.desc, /Brick: straight off the bike, 15 min easy run/);
  assert.ok(m.plan.why.some(x => /^Brick for Test Tri/.test(x)));
  assert.ok(!J(E.model(mk([tri]), TODAY)).plan.days.some(d => d.sess && d.sess.brick));
  const ex = m.events.find(e => e.name === 'Test Tri');
  assert.deepEqual([ex.raceDistance, ex.distanceKm, ex.hours], ['olympic', 51.5, 2.6]);
});
t('run races: distance presets, hours from the threshold pace, longer taper for a marathon, run emphasis in running mode', () => {
  const hm = ev(add(TODAY, 40), 'run', 'hm', 'A', 'Test Half'), mar = ev(add(TODAY, 60), 'run', 'm', 'B', 'Test Marathon');
  const m = J(E.model(mk([set('sport', 'running'), hm, mar]), TODAY));
  const H = m.events.find(e => e.name === 'Test Half'), M = m.events.find(e => e.name === 'Test Marathon');
  assert.equal(H.distanceKm, 21.1); assert.ok(H.hours > 1.3 && H.hours < 1.8, H.hours);
  assert.equal(H.taperDays, 10);
  assert.ok(M.hours > 2.8, M.hours);
  assert.ok(m.plan.why.some(x => /Focus for Test Half: tempo, threshold and the long run/.test(x)), m.plan.why.join('\n'));
  // cycling mode: a run A race keeps its old emphasis (heart rate, threshold and VO2max)
  const cy = J(E.model(mk([hm]), TODAY));
  assert.ok(cy.plan.why.some(x => /threshold and VO2max, by heart rate/.test(x)));
});
t('model fields for the app: sport, thresholds, zones, per-session sport and pace targets', () => {
  const m = J(E.model(mk([set('sport', 'running')]), TODAY));
  assert.equal(m.sport, 'running');
  assert.deepEqual(m.sportOptions.map(o => o.key), ['cycling', 'running', 'both']);
  assert.ok(m.thresholds.bike.ftp > 0 && m.thresholds.bike.lthr > 0);
  assert.equal(m.thresholds.run.paceMethod, 'best-efforts'); assert.match(m.thresholds.run.paceText, /^\d:\d\d \/km$/);
  assert.equal(m.runZones.pace.length, 6);
  const k = m.plan.days.find(d => d.sess && d.sess.key);
  assert.equal(k.sess.sport, 'run'); assert.ok(k.sess.targets.pace.lo < k.sess.targets.pace.hi);
  const rest = m.plan.days.find(d => d.sess && d.sess.code === 'REST');
  if (rest) assert.equal(rest.sess.sport, null);
  const de = J(E.model(mk([set('sport', 'running')]), TODAY, { lang: 'de' }));
  assert.equal(de.sportOptions[1].label, 'Laufen');
  assert.equal(de.plan.days.find(d => d.sess && d.sess.code === 'LONGR').sess.name.startsWith('Langer'), true);
});

// ── follow-ups: run compliance, both-mode fallbacks, season weeks ───────────────
const rid = (() => { let i = 5000; return () => ++i; })();
const runAct = (date, o) => ({ id: rid(), name: 'Synthetic run', sport_type: 'Run', start: date + 'T07:00', date, kind: 'training', dist: 0, mt: 3000, et: 3000,
  elev: 0, hr: null, maxhr: 175, avgw: null, np: null, if: null, vi: null, tss: 50, method: 'hr', kj: null, ef: null, cad: 170, re: null, trainer: false, z: null, ...o });
const planDay = (m, date) => m.plan.days.find(d => d.date === date);
// the planned session of `date` as the plan said that morning, and the model a day later with `act` added
const scored = (mode, date, mkAct, fb = []) => {
  const c0 = mk([set('sport', mode), ...fb]);
  const sess = planDay(J(E.model(c0, date)), date).sess, rt = J(E.model(c0, date)).thresholds.run;
  const act = mkAct(sess, rt);
  const c1 = mk([set('sport', mode), ...fb]); c1.activities.push(act); c1.activities.sort((a, b) => a.start.localeCompare(b.start));
  const m = J(E.model(c1, add(date, 1)));
  const d = planDay(m, date), rec = d && d.done.find(x => x.id === act.id);
  return { sess, act, m, rec: rec && rec.compliance, c1 };
};
// average speed the session needs (warm-up and cool-down at 80 %, work at the target, jog recoveries at 70 % of threshold speed)
const needPace = (st, T) => { const f = st.sub ? (st.sub.aP * st.sub.aS + st.sub.bP * st.sub.bS) / (st.sub.aS + st.sub.bS) : st.p, wu = (st.wu + st.cd) * 60, w = st.reps * st.onS, o = st.reps * st.offS;
  return T / ((wu * 0.8 + w * f + o * 0.7) / (wu + w + o)); };
t('run compliance: key run scored from the average pace against what the work blocks need', () => {
  const date = '2026-11-24';                                   // planned: threshold run
  const ok = scored('running', date, (s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / (needPace(s.struct, rt.pace) / 1.03), hr: 160 }));
  assert.equal(ok.sess.code, 'RTHR');
  assert.equal(ok.rec.status, 'completed'); assert.equal(ok.rec.method, 'pace'); assert.equal(ok.rec.sport, 'run'); assert.ok(ok.rec.score >= 85, ok.rec.score);
  assert.match(ok.rec.line, /average pace \d:\d\d \/km \(about \d:\d\d \/km needed for the work blocks\)/);
  const easy = scored('running', date, (s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / 390, hr: 140 }));
  assert.equal(easy.rec.status, 'tooeasy'); assert.match(easy.rec.line, /too easy for the work blocks/);
  const short = scored('running', date, (s, rt) => runAct(date, { mt: 20 * 60, dist: 20 * 60 / (needPace(s.struct, rt.pace) / 1.03), hr: 160 }));
  assert.equal(short.rec.status, 'partly');
  // graded pace: the same average pace with a lot of climbing counts as faster
  const hill = scored('running', date, (s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / (needPace(s.struct, rt.pace) * 1.08), elev: 400, hr: 160 }));
  assert.equal(hill.rec.status, 'completed');
  // no pace (no distance): heart rate against run LTHR; no heart rate either: time only
  const hr = scored('running', date, (s) => runAct(date, { mt: s.minutes * 60, dist: 0, hr: 168 }));
  assert.deepEqual([hr.rec.method, hr.rec.status], ['hr', 'completed']);
  const hrEasy = scored('running', date, (s) => runAct(date, { mt: s.minutes * 60, dist: 0, hr: 135 }));
  assert.equal(hrEasy.rec.status, 'tooeasy');
  const time = scored('running', date, (s) => runAct(date, { mt: s.minutes * 60, dist: 0, hr: null }));
  assert.deepEqual([time.rec.method, time.rec.status], ['time', 'completed']);
});
t('run compliance: easy and long runs (too hard by pace), a missed key run, rides and runs never mixed up', () => {
  const date = '2026-11-25';                                   // planned: easy run
  const ok = scored('running', date, (s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / 330, hr: 140 }), []);
  assert.equal(ok.sess.code, 'ENDR'); assert.equal(ok.rec.status, 'completed'); assert.match(ok.rec.line, /easy as planned \(average pace/);
  const fast = scored('running', date, (s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / 255, hr: 170 }));
  assert.equal(fast.rec.status, 'toohard'); assert.match(fast.rec.line, /easy runs stay slower than \d:\d\d \/km/);
  // a key run nobody ran: a missed record the day after the next
  const c = mk([set('sport', 'running')]);
  const m = J(E.model(c, '2026-11-26'));                       // Tuesday's threshold run was not run
  const miss = m.plan.days.find(d => d.compliance && d.compliance.code === 'RTHR');
  assert.ok(miss && miss.compliance.status === 'missed' && miss.compliance.sport === 'run', JSON.stringify(m.plan.days.map(d => d.compliance)));
  assert.match(miss.compliance.line, /^No key run on /);
  // cycling mode: a run on a ride day is not scored (as before), a ride is still scored
  const cy = mk(); cy.activities.push(runAct('2026-11-24', {})); cy.activities.sort((a, b) => a.start.localeCompare(b.start));
  const cm = J(E.model(cy, '2026-11-25'));
  assert.ok(planDay(cm, '2026-11-24').done.filter(x => x.sport === 'Run').every(x => !x.compliance));
});
t('run compliance feeds the run levels like rides do (completed up, too easy and missed down) and not the ride progression', () => {
  const date = '2026-11-24', soft = c => { c.activities.forEach(a => { if (a.sport_type === 'Run') a.hr = 140; }); return c; };   // no hard runs: levels start at the CTL default
  const lvl = (m, f) => m.runProgression.find(r => r.family === f).level;
  const sc = (mkAct) => { const c0 = soft(mk([set('sport', 'running')])), s0 = planDay(J(E.model(c0, date)), date).sess, rt = J(E.model(c0, date)).thresholds.run;
    const act = mkAct(s0, rt), c1 = soft(mk([set('sport', 'running')])); c1.activities.push(act); c1.activities.sort((a, b) => a.start.localeCompare(b.start));
    return J(E.model(c1, add(date, 1))); };
  const base = J(E.model(soft(mk([set('sport', 'running')])), '2026-11-25'));
  const ok = sc((s, rt) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / (needPace(s.struct, rt.pace) / 1.03), hr: 160 }));
  const easy = sc((s) => runAct(date, { mt: s.minutes * 60, dist: s.minutes * 60 / 390, hr: 140 }));
  assert.ok(lvl(ok, 'RTHR') > lvl(base, 'RTHR'), `completed: ${lvl(ok, 'RTHR')} vs ${lvl(base, 'RTHR')}`);
  assert.ok(lvl(easy, 'RTHR') < lvl(base, 'RTHR'), `too easy: ${lvl(easy, 'RTHR')} vs ${lvl(base, 'RTHR')}`);
  for (const f of ['RVO2', 'RTMP', 'RHIL']) assert.equal(lvl(ok, f), lvl(base, f), `${f} follows its own records`);
  // a key run nobody ran lowers its family
  const miss = J(E.model(soft(mk([set('sport', 'running')])), '2026-11-26'));
  assert.ok(lvl(miss, 'RTHR') < lvl(miss, 'RVO2'), `${lvl(miss, 'RTHR')} vs ${lvl(miss, 'RVO2')}`);
  // the bike progression ignores run records
  assert.deepEqual(J(ok.progression || null), J(base.progression || null));
});
t('bricks are scored per part: the ride against the long ride without the run, the run as a short easy run', () => {
  const tri = ev(add(TODAY, 7 * 7), 'triathlon', 'olympic', 'A', 'Test Tri');
  const c0 = mk([set('sport', 'both'), tri]);
  const day = planDay(J(E.model(c0, TODAY)), '2026-11-28'), s = day.sess;
  assert.ok(s.brick && s.code === 'LONG'); const rideMin = s.minutes - s.brick.run;
  const c1 = mk([set('sport', 'both'), tri]);
  const ride = { ...c1.activities.find(a => /Ride/.test(a.sport_type) && a.mt > 3600), id: rid(), date: '2026-11-28', start: '2026-11-28T08:00', kind: 'training', mt: rideMin * 60, et: rideMin * 60, ps: null, if: 0.62, hr: 125 };
  const run = runAct('2026-11-28', { start: '2026-11-28T08:00', id: rid(), mt: s.brick.run * 60, dist: s.brick.run * 60 / 345, hr: 140 });
  c1.activities.push(ride, run); c1.activities.sort((a, b) => a.start.localeCompare(b.start));
  const m = J(E.model(c1, '2026-11-29')), d = planDay(m, '2026-11-28');
  const cr = d.done.find(x => x.id === ride.id).compliance, cu = d.done.find(x => x.id === run.id).compliance;
  assert.equal(cr.code, 'LONG'); assert.match(cr.line, new RegExp(`${rideMin} min|${rideMin} of ${rideMin}`));
  assert.equal(cr.status, 'completed', 'the ride part is not short of the run minutes');
  assert.equal(cu.code, 'BRICK'); assert.equal(cu.status, 'completed'); assert.equal(cu.sport, 'run');
  assert.match(cu.line, new RegExp(`${s.brick.run} min \\(planned ${s.brick.run}\\)|${s.brick.run} of ${s.brick.run} min|${s.brick.run} min`));
});

// ── B89: the other sport's activity on a planned day is a swap ──────────────────
const RUNRACE = ev(add(TODAY, 7 * 7), 'run', '10k', 'A', 'Test 10k');
const rideAct = (date, mins) => ({ ...mk().activities.find(a => /Ride/.test(a.sport_type) && a.mt > 3600), id: rid(), date, start: date + 'T08:00', kind: 'training', mt: mins * 60, et: mins * 60, ps: null, if: 0.6, hr: 125 });
const withAct = (mode, act, fb = []) => { const c = mk([set('sport', mode), ...fb]); c.activities.push(act); c.activities.sort((a, b) => a.start.localeCompare(b.start)); return c; };
const recOf = (mode, act, fb = []) => { const m = J(E.model(withAct(mode, act, fb), add(act.date, 1))), d = planDay(m, act.date); return { m, d, rec: d.done.find(x => x.id === act.id).compliance }; };
const planOf = (fb, date) => planDay(J(E.model(mk([set('sport', 'both'), ...fb]), date)), date).sess;
t('swap: a run on a planned easy ride and a ride on a planned easy run are counted as easy days (both mode)', () => {
  const dl = '2026-11-28', sl = planOf([RUNRACE], dl);                   // planned: long ride (180 min)
  assert.ok(sl.sport === 'bike' && !sl.key, JSON.stringify(sl));
  const { rec } = recOf('both', runAct(dl, { mt: 165 * 60, dist: 165 * 60 / 345, hr: 140 }), [RUNRACE]);
  assert.ok(rec && rec.swap === true && rec.sport === 'run' && rec.status === 'completed' && rec.key === false && rec.code === 'SWAP', JSON.stringify(rec));
  assert.match(rec.line, /^Run instead of the planned ride: counted as an easy day \(165 of 180 min\)\.$/);
  const short = recOf('both', runAct(dl, { mt: 45 * 60, dist: 6, hr: 120 }), [RUNRACE]).rec;
  assert.equal(short.status, 'partly'); assert.ok(short.score < 50, JSON.stringify(short));
  const de = '2026-11-25', se = planOf([RUNRACE], de);                   // planned: easy run
  assert.ok(se.sport === 'run' && !se.key);
  const r2 = recOf('both', rideAct(de, 45), [RUNRACE]).rec;
  assert.ok(r2.swap && r2.sport === 'bike' && r2.status === 'completed' && r2.score === 100, JSON.stringify(r2));
  assert.match(r2.line, /^Ride instead of the planned run: counted as an easy day/);
});
t('swap: a run on a planned key ride is partly done at best; a ride on a planned key run likewise; levels stay put', () => {
  const dk = '2026-11-24', sk = planOf([], dk);
  assert.ok(sk.sport === 'bike' && sk.key);
  const a = recOf('both', runAct(dk, { mt: sk.minutes * 60, dist: sk.minutes * 60 / 330, hr: 165 }));
  assert.ok(a.rec.swap && a.rec.status === 'partly' && a.rec.score <= 60 && a.rec.key === false, JSON.stringify(a.rec));
  assert.match(a.rec.line, /^Run instead of the planned ride \(key session\): key work not done/);
  const sr = planOf([RUNRACE], dk);
  assert.ok(sr.sport === 'run' && sr.key);
  const b = recOf('both', rideAct(dk, sr.minutes + 20), [RUNRACE]);
  assert.ok(b.rec.swap && b.rec.sport === 'bike' && b.rec.status === 'partly' && b.rec.score <= 60, JSON.stringify(b.rec));
  assert.match(b.rec.line, /^Ride instead of the planned run \(key session\)/);
  // the planned key session is neither missed nor does any level change (ride or run)
  const lv = m => m.runProgression.filter(r => r.family !== 'RLONG').map(r => r.family + r.level).join();   // the long run level reads the longest run itself
  const miss = m => m.plan.days.some(d => d.compliance && d.compliance.status === 'missed' && d.compliance.plannedDate === dk);
  const later = add(dk, 3);
  // (40 min: a longer run lifts run fitness over 25, where the default starting level is one higher)
  const base = J(E.model(mk([set('sport', 'both')]), later)), sw = J(E.model(withAct('both', runAct(dk, { mt: 40 * 60, dist: 6, hr: 165 })), later));
  assert.ok(miss(base), 'without any activity the key ride is missed'); assert.ok(!miss(sw), 'a swapped key ride is not a missed key ride');
  // the run does not touch the run levels; the ride level only misses the penalty of a missed key ride (it does not rise)
  assert.equal(lv(sw), lv(base)); assert.ok(sw.progression.thr.level >= base.progression.thr.level && sw.progression.thr.level <= base.progression.thr.level + 0.5, `${sw.progression.thr.level} vs ${base.progression.thr.level}`);
  assert.deepEqual([sw.progression.vo2, sw.progression.an], [base.progression.vo2, base.progression.an]);
  const base2 = J(E.model(mk([set('sport', 'both'), RUNRACE]), later)), sw2 = J(E.model(withAct('both', rideAct(dk, 60), [RUNRACE]), later));
  assert.ok(!miss(sw2));
  const rl = (m, f) => m.runProgression.find(r => r.family === f).level;
  assert.ok(rl(sw2, 'RTHR') >= rl(base2, 'RTHR') && rl(sw2, 'RTHR') <= rl(base2, 'RTHR') + 0.5);   // the swapped key run is not penalised as missed, not raised
  for (const f of ['RVO2', 'RTMP', 'RHIL', 'RLONG']) assert.equal(rl(sw2, f), rl(base2, f));
});
t('swap: not in cycling or running mode, not on a rest day, not when the planned sport was done too', () => {
  const date = '2026-11-28';
  const cy = J(E.model(withAct('cycling', runAct(date, { mt: 2400 })), add(date, 1)));
  assert.ok(planDay(cy, date).done.filter(x => x.sport === 'Run').every(x => !x.compliance));
  const rest = J(E.model(withAct('both', runAct('2026-11-25', { mt: 2400 })), '2026-11-26'));
  assert.ok(planDay(rest, '2026-11-25').done.filter(x => x.sport === 'Run').every(x => !x.compliance || !x.compliance.swap));
  const c = withAct('both', runAct(date, { mt: 2400, dist: 7, hr: 140 })); c.activities.push(rideAct(date, 40)); c.activities.sort((a, b) => a.start.localeCompare(b.start));
  const both = planDay(J(E.model(c, add(date, 1))), date);
  assert.ok(both.done.every(x => !(x.compliance && x.compliance.swap)), 'two sessions: the planned sport was done');
});

// ── both mode: a replaced run stays a run ───────────────────────────────────────
t('both mode: a run replaced by illness, low readiness or fewer hours becomes an easy run or rest, not a bike session', () => {
  const sick = { id: 'sk', type: 'sick', created: '2026-11-25T06:00:00Z', date: '2026-11-25', value: 'neck' };
  const m = J(E.model(mk([set('sport', 'both'), sick]), '2026-11-25'));
  assert.equal(planDay(m, '2026-11-25').sess.code, 'RECR', 'the planned easy run becomes a recovery run');
  const k = J(E.model(mk([set('sport', 'both'), { ...sick, id: 'sk2', date: '2026-11-26', created: '2026-11-26T06:00:00Z' }]), '2026-11-26'));
  const kd = planDay(k, '2026-11-26');
  assert.ok(['RECR', 'REST'].includes(kd.sess.code), `a key run on a sick day: easy run or rest, got ${kd.sess.code}`);
  assert.match(planDay(m, '2026-11-25').sess.adj || '', /easy jog at most/);
  // no run in the last 6 weeks: the bike fallback as before
  const nr = J(E.model(mk([set('sport', 'both'), sick], { runs: false }), '2026-11-25'));
  assert.equal(planDay(nr, '2026-11-25').sess.code, 'REC');
  // a tight hours week and the load target: no run turns into a bike spin
  const h = J(E.model(mk([set('sport', 'both'), { id: 'hw', type: 'hours_week', created: T0, value: 3, hours: 3 }]), TODAY));
  assert.ok(h.plan.days.filter(d => d.sess && d.sess.base !== 'REST').length > 0);
  const lowFeel = { id: 'f1', type: 'feel', created: '2026-11-26T06:00:00Z', date: '2026-11-26', value: 1 };
  const lfs = planDay(J(E.model(mk([set('sport', 'both'), lowFeel]), '2026-11-26')), '2026-11-26').sess;
  assert.ok(!(lfs.code === 'REC'), `low feel on a key day: not a bike spin (${lfs.code})`);
  // cycling mode keeps its bike fallback
  const cyc = J(E.model(mk([sick]), '2026-11-25'));
  assert.ok(planDay(cyc, '2026-11-25').sess.code === 'REC' || planDay(cyc, '2026-11-25').sess.code === 'REST');
});

// ── season weeks carry the sport ────────────────────────────────────────────────
t('season weeks: sessions carry sport and pace, week summaries carry hoursBySport (same total as plannedHours)', () => {
  for (const mode of ['running', 'both', 'cycling']) {
    const c = () => mk([set('sport', mode)]);
    const m = J(E.model(c(), TODAY));
    for (const w of m.season.weeks.slice(0, 5)) {
      assert.ok(w.hoursBySport && w.hoursBySport.bike >= 0 && w.hoursBySport.run >= 0, `${mode} ${w.monday}`);
      assert.ok(Math.abs(w.hoursBySport.bike + w.hoursBySport.run - w.plannedHours) <= 0.2, `${mode} ${w.monday}: ${JSON.stringify(w.hoursBySport)} vs ${w.plannedHours}`);
      const sw = J(E.seasonWeek(c(), w.monday, TODAY));
      assert.deepEqual(sw.week.hoursBySport, w.hoursBySport);
      for (const d of sw.days.filter(x => x.sess)) {
        if (d.sess.code === 'REST') { assert.equal(d.sess.sport, null); continue; }
        assert.ok(['bike', 'run', 'multi'].includes(d.sess.sport), `${d.date} ${d.sess.code}`);
        if (['RVO2', 'RTHR', 'RTMP', 'RHIL', 'ENDR', 'LONGR', 'RECR'].includes(d.sess.code)) { assert.equal(d.sess.sport, 'run'); if (d.sess.minutes) assert.ok(d.sess.pace !== undefined || m.thresholds.run.pace == null || d.sess.code === 'RHIL', `${d.sess.code} pace`); }
      }
    }
    if (mode === 'running') assert.ok(m.season.weeks[0].hoursBySport.bike === 0 && m.season.weeks[0].hoursBySport.run > 0);
    if (mode === 'cycling') assert.ok(m.season.weeks.every(w => w.hoursBySport.run === 0));
    if (mode === 'both') assert.ok(m.season.weeks.some(w => w.hoursBySport.bike > 0 && w.hoursBySport.run > 0));
  }
  // the brick week splits the long ride and its run
  const tri = ev(add(TODAY, 7 * 7), 'triathlon', 'olympic', 'A', 'Test Tri');
  const sw = J(E.seasonWeek(mk([set('sport', 'both'), tri]), TODAY, TODAY)), b = sw.days.find(d => d.sess && d.sess.brick);
  assert.ok(b && b.sess.sport === 'bike' && b.sess.brick.run === 15);
  const de = J(E.seasonWeek(mk([set('sport', 'running')]), TODAY, TODAY, { lang: 'de' }));
  assert.equal(de.days.find(d => d.sess && d.sess.code === 'LONGR').sess.sport, 'run');
});

t('time in zones (Fitness tab): power from ride zones, heart rate by session average, runs against run threshold HR', () => {
  const m = J(E.model(mk([set('sport', 'both')]), TODAY));
  const ws = m.zoneTime.windows;
  assert.deepEqual(ws.map(w => w.days), [7, 28, 42]);
  for (const w of ws) {
    const from = add(TODAY, -(w.days - 1));
    assert.equal(w.from, from);
    const tr = m.activityWeeks.flatMap(x => x.acts).filter(a => a.kind === 'training' && a.date >= from && a.date <= TODAY);
    if (w.power) assert.equal(w.power.length, 7);
    if (w.hr) assert.equal(w.hr.length, 5);
    assert.ok(w.runHr && w.runHr.length === 5 && w.hrRuns > 0, 'runs in both mode land in run HR zones');
    // a 148 bpm easy run sits below Z4 of the run threshold HR, the 165 bpm tempo run above Z1
    const sum = x => (x || []).reduce((a, b) => a + b, 0);
    assert.ok(sum(w.runHr) > 0 && w.runHr.every(v => v >= 0));
    assert.ok(w.hrRuns <= tr.filter(a => /Run/.test(a.sport)).length);
  }
  assert.ok(ws[0].hrRuns <= ws[1].hrRuns && ws[1].hrRuns <= ws[2].hrRuns, 'longer windows hold more sessions');
  assert.equal(J(E.model(mk([], { runs: false }), TODAY)).zoneTime.windows[2].runHr, null, 'no runs: no run HR zones');
});

console.log(`\n${n} tests passed`);
