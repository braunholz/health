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
t('run LTHR: hardest 20–75 min run, else bike LTHR + 5', () => {
  const c = mk();
  const rt = E.run.thresholds(c, TODAY);
  assert.deepEqual([rt.lthr, rt.lthrMethod], [165, 'runs']);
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

console.log(`\n${n} tests passed`);
