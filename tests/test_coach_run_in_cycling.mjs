// Runs in a cycling plan (B116): a run is judged by the run thresholds in every sport mode, the wording fits the sport,
// training on a rest day gets an assessment (day.unplanned), and the plan really reacts to unusual running.
// SYNTHETIC data only: the fixture (rides only) plus hand-made runs.
//   TZ=Europe/Berlin node tests/test_coach_run_in_cycling.mjs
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
let n = 0, id = 7000;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const BIKE = 158, RUN = BIKE + 5, REST = 51.7;                     // no hard runs: run LTHR = bike + 5
const run = (date, o = {}) => {
  const a = { id: ++id, name: 'Synthetic run', sport_type: 'Run', start: date + 'T10:00', date, kind: 'training', dist: 7.9, mt: 2820, et: 2900,
              elev: 170, hr: 148, maxhr: 161, avgw: null, np: null, if: null, vi: null, method: 'hr', kj: null, ef: null, cad: 160, re: null, trainer: false, z: null, ...o };
  if (a.tss == null) a.tss = Math.round(a.mt / 36 * (a.hr ? ((a.hr - REST) / (BIKE - REST)) ** 2 : 0.45));   // as the export does: bike LTHR
  return a;
};
const ride = (date, o = {}) => run(date, { name: 'Synthetic ride', sport_type: 'Ride', dist: 28, hr: 128, mt: 3900, tss: 45, cad: 85, ...o });
// the fixture up to `today`, with extra trainings in the activities and the load series
const mk = (today, extra = [], fb = []) => {
  const c = JSON.parse(FIX);
  Object.assign(c, { lthr: BIKE, lthr_auto: BIKE, max_hr: 187, generated: today, feedback: fb });
  c.activities = [...c.activities.filter((a) => a.date < today), ...extra].sort((a, b) => a.start.localeCompare(b.start));
  const more = {}; extra.forEach((a) => { more[a.date] = (more[a.date] || 0) + a.tss; });
  const kC = 1 - Math.exp(-1 / 42), kA = 1 - Math.exp(-1 / 7), out = [];
  for (const x of c.series.filter((r) => r.date <= today)) {
    const p = out[out.length - 1], tss = (x.date === today ? 0 : x.tss) + (more[x.date] || 0);
    out.push(p ? { ...x, tss, train: tss, ctl: p.ctl + kC * (tss - p.ctl), atl: p.atl + kA * (tss - p.atl) } : { ...x });
  }
  c.series = out;
  return c;
};
const M = (c, d, lang) => J(E.model(J(c), d, lang ? { lang } : undefined));
const day = (m, d) => m.plan.days.find((x) => x.date === d);
const act = (m, i) => m.activityWeeks.flatMap((w) => w.acts).find((a) => a.id === i);
const MON = '2026-11-23', TUE = '2026-11-24', WED = '2026-11-25', SUN = '2026-11-29';

t('rest day, uneven run near the tempo border, no recent runs: run words, soft verdict, legs line, and a plan that reacts', () => {
  const before = M(mk(MON), MON);
  assert.equal(day(before, MON).sess.code, 'REST'); assert.ok(day(before, TUE).sess.key, 'a key session is planned for Tuesday');
  const a = run(MON), m = M(mk(MON, [a]), MON), d = day(m, MON);
  assert.equal(m.sport, 'cycling'); assert.equal(m.thresholds.run.lthr, RUN);
  assert.equal(d.done[0].type, 'Steady to tempo run');
  assert.equal(m.todayCard.reason, '47 min run on a rest day, steady to tempo. Give your legs a rest now.');
  assert.ok(m.todayCard.reason.length <= 90);
  const u = d.unplanned, txt = u.lines.join(' ');
  assert.equal(u.kind, 'rest'); assert.equal(u.title, 'Run on a rest day');
  assert.match(txt, /91% of your run threshold \(163 bpm\): steady to tempo\. That threshold is estimated from the bike/);
  assert.match(txt, /first run in 4 weeks/);
  // every claim about the plan is true
  assert.match(txt, /The threshold session moves from Tue to Thu\./);
  assert.ok(!day(m, TUE).sess.key); assert.equal(day(m, '2026-11-26').sess.code, day(before, TUE).sess.code);
  assert.match(txt, /No strength or core work today/); assert.ok(day(before, MON).extra); assert.equal(day(m, MON).extra, null);
  assert.ok(!day(m, TUE).extra || day(m, TUE).extra.code !== 'STR', 'nothing heavy the day after');
  assert.match(txt, /Tomorrow stays easy/);
  assert.doesNotMatch(JSON.stringify([m.todayCard, u, m.brief, act(m, a.id)]), /ridden|\bride\b|riding/i);
  // climbing: the pace is not used, and the verdict says so
  assert.ok(act(m, a.id).verdict.some((v) => /170 m of climbing/.test(v.text)));
  assert.match(act(m, a.id).line3, /^HR 148 \(91% run LTHR\)/);
  assert.deepEqual(act(m, a.id).zones, [1410, 1410, 0], 'between two zones: half in each');
});

t('easy, tempo, threshold and hard run by run LTHR; no run falls out of the label rule', () => {
  const type = (hr, o = {}) => { const a = run(MON, { hr, ...o }); return act(M(mk(MON, [a]), MON), a.id); };
  assert.equal(type(130).type, 'Recovery run');
  assert.equal(type(141).type, 'Easy run');                             // 86.5 %
  assert.equal(type(151).type, 'Tempo run');                            // 92.6 %
  assert.equal(type(154).type, 'Tempo to threshold run');               // 94.5 %
  const thr = type(160);                                                // sets run LTHR itself (>= 98 % of the bike)
  assert.equal(thr.type, 'Threshold run'); assert.equal(thr.key, true); assert.deepEqual(thr.zones, [0, 0, 2820]);
  assert.equal(type(141, { mt: 95 * 60 }).type, 'Long run');
  assert.equal(type(141).key, false); assert.equal(type(151).key, false);
});

t('a short easy run on a rest day changes nothing it does not claim', () => {
  const m = M(mk(MON, [run(MON, { mt: 1500, dist: 4, elev: 10, hr: 132 })]), MON), txt = day(m, MON).unplanned.lines.join(' ');
  assert.doesNotMatch(txt, /impact|legs/); assert.ok(day(m, TUE).sess.key, 'the key session stays on Tuesday');
  assert.doesNotMatch(txt, /moves|drops out/);
});

t('a hard run on a rest day: no key session the next day, used to running or not', () => {
  const old = [28, 24, 20, 16, 12, 8, 4].map((k) => run(add(MON, -k), { hr: 135, elev: 20, dist: 8, mt: 2800 }));
  const m = M(mk(MON, [...old, run(MON, { hr: 162 })]), MON);
  assert.ok(!day(m, TUE).sess.key);
});

t('several recent runs of the same length: no impact line, the key session stays', () => {
  const old = [27, 24, 20, 16, 12, 8, 4].map((k) => run(add(MON, -k), { hr: 140, elev: 20, dist: 8, mt: 2800 }));
  const m = M(mk(MON, [...old, run(MON, { hr: 140 })]), MON), txt = day(m, MON).unplanned.lines.join(' ');
  assert.doesNotMatch(txt, /impact|No strength/); assert.match(m.todayCard.reason, /^47 min run on a rest day, easy\. Eat well/);
  assert.ok(day(m, TUE).sess.key);
  const two = M(mk(MON, [...old.slice(5), run(MON)]), MON);
  assert.match(day(two, MON).unplanned.lines.join(' '), /Only 2 runs in the 4 weeks before/);
  const longer = M(mk(MON, [...old, run(MON, { mt: 4200, hr: 140 })]), MON);
  assert.match(day(longer, MON).unplanned.lines.join(' '), /Clearly longer than your other runs/);
});

t('a run on a key day and in place of an easy ride: said as a swap, the key session moved or dropped as claimed', () => {
  for (const d of [TUE, WED]) {
    const was = M(mk(d), d), m = M(mk(d, [run(d)]), d), x = day(m, d), p = day(was, d).sess, txt = x.unplanned.lines.join(' ');
    assert.notEqual(p.code, 'REST');
    assert.equal(x.unplanned.kind, 'swap'); assert.equal(x.planned.name, p.name);
    assert.match(m.todayCard.reason, /^47 min run instead of the ride, steady to tempo\./);
    assert.ok(m.todayCard.reason.length <= 90);
    const keys = (q) => q.plan.days.filter((y) => y.date >= d && y.sess && y.sess.key).map((y) => y.date + y.sess.code);
    assert.equal(/moves from|drops out/.test(txt), keys(was).join() !== keys(m).join(), txt);
    for (const [, wd] of txt.matchAll(/moves from \w+ to (\w+)\./g)) assert.ok(m.plan.days.find((y) => y.weekday === wd).sess.key, wd);
  }
});

t('a run without heart rate: no intensity claimed, still a run', () => {
  const a = run(MON, { hr: null, maxhr: null, method: 'duration' }), m = M(mk(MON, [a]), MON), x = act(m, a.id);
  assert.equal(x.type, 'Run'); assert.equal(m.todayCard.reason, '47 min run on a rest day. Give your legs a rest now.');
  assert.match(x.verdict[0].text, /^No pace or heart rate/);
});

t('a flat run with a known threshold pace is judged by pace', () => {
  const c = mk(MON, [run(MON, { elev: 20, dist: 10, mt: 2820, hr: 148 })]); c.runBest = [['2026-11-01', '10k', 2700]];
  const m = M(c, MON), v = m.activityWeeks[0].acts.find((a) => a.sport === 'Run');
  assert.match(v.verdict[0].text, /^Average graded pace/); assert.equal(v.type, 'Threshold run');
});

t('a ride on a rest day still says ridden; other sports say trained', () => {
  const m = M(mk(MON, [ride(MON)]), MON);
  assert.match(m.todayCard.reason, /^1 h 05 ridden on a rest day\. Eat well and rest up\./);
  assert.equal(day(m, MON).unplanned.title, 'Ride on a rest day');
  assert.doesNotMatch(day(m, MON).unplanned.lines.join(' '), /legs|run\b/);
  const s = M(mk(MON, [ride(MON, { sport_type: 'Hike', mt: 3 * 3600, dist: 12, hr: 120 })]), MON);
  assert.match(s.todayCard.reason, /trained on a rest day/); assert.doesNotMatch(s.activityWeeks[0].acts[0].type, /ride/i);
});

t('Sunday run: Monday is known, has no key session or heavy strength, and the load counts', () => {
  const long = { id: 'ld', type: 'long_day', created: '2026-11-01T08:00:00Z', weekday: 3, value: 3 };   // moves the week template around
  for (const fb of [[], [long]]) {
    const c = mk(SUN, [run(SUN)], fb), m = M(c, SUN), none = M(mk(SUN, [], fb), SUN);
    assert.ok(m.nowCtx.tomorrow, 'tomorrow comes from the next week');
    const next = mk(SUN, [run(SUN)], fb), mm = M(next, '2026-11-30');
    const d = day(mm, '2026-11-30');
    assert.ok(!(d.sess && d.sess.key)); assert.ok(!d.extra || !['STR', 'MAINT', 'DELOAD'].includes(d.extra.code), JSON.stringify(d.extra && d.extra.code));
    assert.ok(m.season.weeks[0].tsb < none.season.weeks[0].tsb || day(none, SUN).sess, 'the run is in the projected fatigue');
    const u = day(m, SUN).unplanned;
    if (u) assert.match(u.lines.join(' '), /Next week's plan already counts today's load/);
  }
});

// Every forward-looking claim against the next day's model on the same data (nothing new came in overnight)
const WDE = { Mon: 'Mo', Tue: 'Di', Wed: 'Mi', Thu: 'Do', Fri: 'Fr', Sat: 'Sa', Sun: 'So' };
const HEAVY = (S) => [ride(add(S, -1), { hr: 150, mt: 9000, tss: 150, dist: 70 }), ride(add(S, -2), { hr: 150, mt: 9000, tss: 150, dist: 70 }), ride(add(S, -3), { hr: 158, mt: 5400, tss: 140, dist: 50 })];
const isEasy = (s) => !!s && /^(REC|END)/.test(s.code);
t('Sunday claims hold in Monday\'s model: rest days and other days, light, heavy and very heavy weeks, low readiness, EN and DE', () => {
  let rest = 0, none = 0, key = 0;
  for (const S of ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', SUN]) for (const load of [0, 1, 2, 3]) for (const long of [null, 7, 1, 3]) {
    const extra = load === 0 ? [] : load === 3 ? HEAVY(S).slice(1) : [...HEAVY(S), ...(load === 2 ? [ride(S, { hr: 150, mt: 9000, tss: 150, dist: 70 })] : [])];
    const c = mk(S, [...extra, run(S)], long ? [{ id: 'ld', type: 'long_day', created: '2026-10-01T08:00:00Z', weekday: long, value: long }] : []);
    if (load === 3) c.health = c.health.map((h) => (h.date > add(S, -6) && h.hrv ? { ...h, hrv: h.hrv * 0.6 } : h));   // Monday sees a low HRV trend
    const m = M(c, S), mon = M(c, add(S, 1)), d0 = mon.plan.days[0], k = mon.plan.days.find((x) => x.sess && x.sess.key), tag = `${S} load ${load} long ${long}`;
    const tm = m.nowCtx.tomorrow, own = mon.nowCtx;
    assert.deepEqual([tm.state, tm.name, tm.minutes, tm.key], [own.state, own.name, own.minutes, own.key], tag);
    const u = day(m, S).unplanned; if (!u) continue;
    if (day(m, S).planned.code === 'REST') rest++;
    const line = u.lines.at(-1), said = line.match(/As things stand: (.+)\.$/); assert.ok(said, `${tag}: ${line}`);
    const want = [d0.sess.code === 'REST' ? 'rest day tomorrow' : isEasy(d0.sess) ? 'easy day tomorrow' : null, k ? `next key session on ${k.weekday}` : 'no key session next week'].filter(Boolean);
    assert.equal(said[1], want.join(', '), tag); if (k) key++; else none++;
    const de = day(M(c, S, 'de'), S).unplanned.lines.at(-1), wantDe = [d0.sess.code === 'REST' ? 'morgen Ruhetag' : isEasy(d0.sess) ? 'morgen ein lockerer Tag' : null,
      k ? `nächste Schlüsseleinheit am ${WDE[k.weekday]}` : 'nächste Woche keine Schlüsseleinheit'].filter(Boolean);
    assert.ok(de.endsWith(`Nach jetzigem Stand: ${wantDe.join(', ')}.`), `${tag}: ${de}`);
  }
  assert.ok(rest >= 5 && none >= 3 && key >= 3, `covers rest-day Sundays (${rest}), weeks without (${none}) and with (${key}) a key session`);
});
t('claims on the other days hold in the next day\'s model', () => {
  let n1 = 0;
  for (const w of ['2026-11-02', '2026-11-09', '2026-11-16', MON]) for (let i = 0; i < 6; i++) for (const heavy of [false, true]) {
    const d = add(w, i), c = mk(d, [...(heavy ? HEAVY(d) : []), run(d)]), m = M(c, d), u = day(m, d).unplanned; if (!u) continue;
    const txt = u.lines.join(' '), nx = M(c, add(d, 1)), s = nx.plan.days[i + 1].sess, tag = `${d} ${heavy}: ${txt}`; n1++;
    if (/Tomorrow is a rest day/.test(txt)) assert.equal(s.code, 'REST', tag);
    if (/Tomorrow stays easy/.test(txt)) assert.ok(isEasy(s), tag);
    for (const [, wd] of txt.matchAll(/moves from \w+ to (\w+)\./g)) assert.ok(nx.plan.days.find((x) => x.weekday === wd).sess.key, tag);
    for (const [, wd] of txt.matchAll(/planned for (Mon|Tue|Wed|Thu|Fri|Sat|Sun) drops out/g)) assert.ok(day(m, nx.plan.days.find((x) => x.weekday === wd).date).sess, tag);
    if (/No strength or core work today/.test(txt)) assert.equal(nx.plan.days[i].extra, null, tag);
    const keys = (q) => q.plan.days.filter((x) => x.date > d && x.sess && x.sess.key).map((x) => x.date + x.sess.code).join();
    assert.equal(keys(nx), keys(m), tag);
  }
  assert.ok(n1 >= 10, String(n1));
});

t('past days keep the assessment without claims about changes', () => {
  const m = M(mk(WED, [run(MON)]), WED), u = day(m, MON).unplanned;
  assert.equal(u.title, 'Run on a rest day'); assert.doesNotMatch(u.lines.join(' '), /moves|Tomorrow|rest of the week/);
});

t('heart-rate zones have no gaps: each zone starts where the one before ends (bike and run)', () => {
  for (const lthr of [141, 155, 158, 168, 177]) {
    const c = mk(MON); c.lthr = c.lthr_auto = lthr; const m = M(c, MON);
    for (const hr of [m.runZones.hr, m.zones.hr]) {
      const b = hr.map(([, x]) => x.match(/\d+/g).map(Number));
      for (let i = 1; i < b.length; i++) assert.equal(b[i][0], b[i - 1][b[i - 1].length - 1], JSON.stringify(hr));
    }
  }
});

t('load numbers stay as exported in cycling mode', () => {
  const a = run(MON), c = mk(MON, [a]), m = M(c, MON);
  assert.equal(day(m, MON).done[0].tss, a.tss); assert.equal(m.glance.form.ctl, Math.round(c.series[c.series.length - 1].ctl));
});

t('German: no English left, verbs of the sport', () => {
  const cs = [mk(MON, [run(MON)]), mk(TUE, [run(TUE)]), mk(WED, [run(WED)]), mk(SUN, [run(SUN)]), mk(MON, [ride(MON)]), mk(MON, [run(MON, { hr: null })]),
    mk(MON, [run(add(MON, -9)), run(MON, { hr: 160 })])], miss = new Set(E.de.missing());
  for (const c of cs) {
    const m = M(c, c.generated, 'de'), d = day(m, c.generated);
    assert.match(m.todayCard.reason, d.done[0].sport === 'Run' ? /gelaufen/ : /gefahren/); assert.ok(m.todayCard.reason.length <= 90, m.todayCard.reason);
    assert.ok(d.done[0].typeLabel);
  }
  const left = E.de.missing().filter((x) => !miss.has(x) && !/^[a-z-]+$|^Synthetic/.test(x));   // identifiers and activity names
  assert.deepEqual(J(left), []);
  const m = M(cs[0], MON, 'de');
  assert.equal(m.todayCard.reason, 'Am Ruhetag 47 min gelaufen, zügig bis Tempo. Gönn deinen Beinen jetzt Ruhe.');
  assert.equal(day(m, MON).done[0].typeLabel, 'Zügiger Dauerlauf'); assert.equal(day(m, MON).unplanned.title, 'Lauf am Ruhetag');
});

t('without runs nothing changes: no assessment, no legs rule, ride labels as before', () => {
  const m = M(JSON.parse(FIX), '2026-11-27');
  assert.ok(m.activityWeeks.flatMap((w) => w.acts).every((a) => !/run/i.test(a.type)));
  assert.ok(!m.plan.notes.some((x) => /after the run/.test(x)));
});

console.log(`\nruns in a cycling plan: ${n} tests passed (engine v${E.engineVersion})`);
