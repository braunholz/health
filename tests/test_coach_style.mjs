// Training style, time-crunched mode (B80) and the adaptive recovery rhythm (B81). SYNTHETIC data only: the fixture,
// plus a hand-made load series, Apple Health rows and session ratings for the rhythm.
//   TZ=Europe/Berlin node tests/test_coach_style.mjs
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
const TODAY = '2026-11-23', T0 = '2026-11-20T08:00:00Z';
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };
const set = (type, value) => ({ id: type, type, created: T0, value });
const run = (feedback = [], patch = {}, today = TODAY) => {
  const c = { ...JSON.parse(FIX), ...patch };
  c.feedback = [...(c.feedback || []), ...feedback];
  return JSON.parse(E.modelJSON(JSON.stringify(c), today));
};
const keys = (m) => m.plan.days.filter(d => d.sess && d.sess.key).map(d => d.sess.code);
const hours = (m) => m.plan.days.reduce((x, d) => x + (d.sess ? d.sess.minutes || 0 : 0), 0) / 60;

// ── B80: style ──────────────────────────────────────────────────────────────────
const BAL = run(), POL = run([set('style', 'polarised')]), SST = run([set('style', 'sweetspot')]);

t('balanced is the default: same plan as without the setting, no style line', () => {
  assert.equal(BAL.week.style, 'balanced');
  assert.deepEqual(run([set('style', 'balanced')]).plan, BAL.plan);
  assert.ok(!BAL.plan.why.some(x => /style|Time-crunched/.test(x)));
  assert.deepEqual(keys(BAL).sort(), ['THR', 'VO2']);
  assert.deepEqual(BAL.week.styleOptions.map(o => o.key), ['balanced', 'polarised', 'sweetspot']);
});

t('distribution: shares add up, minutes and target per style', () => {
  for (const [m, tg] of [[BAL, [0.8, 0.1, 0.1]], [POL, [0.8, 0.05, 0.15]], [SST, [0.7, 0.22, 0.08]]]) {
    const d = m.week.dist;
    assert.ok(Math.abs(d.low + d.mid + d.high - 1) <= 0.011, JSON.stringify(d));
    assert.deepEqual([d.target.low, d.target.mid, d.target.high], tg);
    assert.ok(d.minutes.low > 0 && d.minutes.high > 0);
  }
  assert.ok(BAL.season.weeks.every(w => w.dist === null || (w.dist.low != null && w.dist.low > 0.5)));
});

t('polarised: VO2max + threshold, no sweet spot, no late efforts, almost no Z3', () => {
  assert.deepEqual(keys(POL).sort(), ['THR', 'VO2']);
  assert.ok(POL.plan.days.every(d => !d.sess || !d.sess.late));
  assert.ok(POL.week.dist.mid <= 0.05, JSON.stringify(POL.week.dist));
  assert.ok(POL.plan.why.some(x => /^Polarised style: .*strictly in Z1–Z2/.test(x)));
  assert.ok(POL.plan.why.some(x => /target about 80 \/ 5 \/ 15/.test(x)));
  for (const w of POL.season.weeks.filter(w => w.weekType === 'build')) assert.ok(w.keySessions.every(k => k.code !== 'SST'));
});

t('sweet spot: a sweet spot key session, more Z3 than balanced, fewer VO2max', () => {
  assert.ok(keys(SST).includes('SST'));
  assert.ok(SST.week.dist.mid > BAL.week.dist.mid);
  const vo2 = m => m.season.weeks.reduce((x, w) => x + w.keySessions.filter(k => k.code === 'VO2').length, 0);
  assert.ok(vo2(SST) < vo2(BAL), `${vo2(SST)} vs ${vo2(BAL)}`);
  assert.ok(SST.plan.why.some(x => /^Sweet spot style/.test(x)));
});

// ── B80: time-crunched ──────────────────────────────────────────────────────────
t('time-crunched: suggested at about 4 h a week, never switched on by itself', () => {
  assert.equal(BAL.week.crunchSuggested, true);
  assert.equal(BAL.week.crunchApplied, false);
  assert.match(BAL.week.crunchNote, /time-crunched mode may suit you/);
  assert.equal(run([{ id: 'h', type: 'hours_week', created: T0, hours: 10 }]).week.crunchSuggested, false);
});

const CR = run([set('crunch', 'on')]);
t('time-crunched build week: 3 key sessions, fewer hours, long ride 2 h–2 h 30, no recovery spins', () => {
  assert.equal(CR.plan.type, 'build');
  assert.equal(CR.week.crunchApplied, true);
  assert.equal(keys(CR).length, 3);
  assert.ok(hours(CR) < hours(BAL) - 2, `${hours(CR)} vs ${hours(BAL)}`);
  const L = CR.plan.days.map(d => d.sess).find(s => s && s.code === 'LONG');
  assert.ok(L.minutes >= 120 && L.minutes <= 150);
  assert.ok(CR.plan.days.every(d => !d.sess || (d.sess.code !== 'REC' && (d.sess.code !== 'END' || d.sess.minutes <= 60))));
  assert.ok(CR.plan.why.some(x => /^Time-crunched: 3 key sessions/.test(x)));
  assert.ok(CR.plan.target <= BAL.plan.target);
  // no two key days in a row, no key day after the long ride
  const D = CR.plan.days.map(d => d.sess ? (d.sess.key ? 'K' : d.sess.code) : '-');
  for (let i = 1; i < 7; i++) assert.ok(!(D[i] === 'K' && (D[i - 1] === 'K' || D[i - 1] === 'LONG')), D.join(' '));
  // the projected weeks: still 3 keys in build weeks, recovery weeks unchanged (no keys)
  for (const w of CR.season.weeks.slice(1)) assert.equal(w.keySessions.length, w.weekType === 'build' ? 3 : w.weekType === 'recovery' ? 0 : w.keySessions.length);
  assert.ok(CR.season.weeks.filter(w => w.weekType === 'build').every(w => w.plannedHours < 8));
});

t('time-crunched with polarised: the third key session is anaerobic, never sweet spot', () => {
  const m = run([set('crunch', 'on'), set('style', 'polarised')]);
  assert.deepEqual(keys(m).sort(), ['AN', 'THR', 'VO2']);
  assert.ok(m.plan.days.every(d => !d.sess || !d.sess.late));
});

t('time-crunched: the long-ride day setting is kept', () => {
  const m = run([set('crunch', 'on'), { id: 'ld', type: 'long_day', created: T0, weekday: 6 }]);
  assert.equal(m.plan.days.find(d => d.sess && d.sess.code === 'LONG').weekday, 'Sat');
  assert.ok(keys(m).length >= 2);
});

t('crunch off / unknown values are ignored', () => {
  assert.deepEqual(run([set('crunch', 'off')]).plan, BAL.plan);
  assert.deepEqual(run([set('style', 'hiit'), set('crunch', 'yes'), set('rhythm', '5+1')]).plan, BAL.plan);
});

// ── B81: rhythm ─────────────────────────────────────────────────────────────────
// 15 weeks before TODAY: R, then blocks of 3 build weeks and 1 recovery week, and the current block's 2 build weeks.
const PAT = ['R', 'B', 'B', 'B', 'R', 'B', 'B', 'B', 'R', 'B', 'B', 'B', 'R', 'B', 'B'];
const MON0 = add(TODAY, -7 * PAT.length);
function synth({ scale = 0.6, hrv = () => 60, rhr = () => 50, sleep = () => 7.2, health = true, rpe = null } = {}) {
  const c = JSON.parse(FIX);
  const kC = 1 - Math.exp(-1 / 42), kA = 1 - Math.exp(-1 / 7);
  let ctl = 55 * scale, atl = 55 * scale;
  const series = [], hl = [], acts = [], fb = [];
  const proto = c.activities.find(a => a.id === 9000000214);          // a synthetic VO2max ride
  PAT.forEach((p, w) => {
    const pos = p === 'R' ? 0 : PAT.slice(0, w + 1).reverse().findIndex(x => x === 'R');   // 1, 2, 3 in a block
    const tss = (p === 'R' ? 35 : 75 + 12 * pos + 3 * w) * scale;
    for (let i = 0; i < 7; i++) {
      const d = add(MON0, 7 * w + i);
      ctl += (tss - ctl) * kC; atl += (tss - atl) * kA;
      series.push({ date: d, tss, train: tss, ctl: +ctl.toFixed(2), atl: +atl.toFixed(2) });
      if (health) hl.push({ date: d, hrv: hrv(w, pos, p), rhr: rhr(w, pos, p), sleep: sleep(w, pos, p), steps: 8000 });
    }
    if (rpe && p === 'B' && pos <= 2) {
      const id = 9100000000 + w, d = add(MON0, 7 * w + 1);
      acts.push({ ...proto, id, name: `Synthetic key ${w}`, date: d, start: `${d}T09:00` });
      fb.push({ id: `rpe${w}`, type: 'rpe', created: `${d}T20:00:00Z`, activity: id, value: rpe(w, pos) });
    }
  });
  return { ...c, series, health: hl, activities: [...acts, ...c.activities.filter(a => a.date >= add(TODAY, -42))], feedback: fb };
}
const model = (c, fb = []) => JSON.parse(E.modelJSON(JSON.stringify({ ...c, feedback: [...c.feedback, ...fb] }), TODAY));

t('synthetic series: build weeks raise fitness by 2+, recovery weeks lower it', () => {
  const c = synth(), by = Object.fromEntries(c.series.map(x => [x.date, x]));
  PAT.forEach((p, w) => {
    if (w === 0) return;
    const d = by[add(MON0, 7 * w + 6)].ctl - by[add(MON0, 7 * w - 1)].ctl;
    assert.ok(p === 'B' ? d >= 2 : d < 2, `${w} ${p} ${d}`);
  });
});

t('sparse data: no health and no ratings → 3+1 (default)', () => {
  const m = model(synth({ health: false }));
  assert.deepEqual([m.week.rhythm.n, m.week.rhythm.label, m.week.rhythm.source], [3, '3+1', 'default']);
  assert.equal(m.season.rhythm.label, '3+1');
});

t('HRV down > 5 % in week 2 of the last blocks → 2+1, and the 3rd build week becomes recovery', () => {
  const c = synth({ hrv: (w, pos) => (w < 12 && pos === 2 ? 54 : 60) });
  const m = model(c);
  assert.deepEqual([m.week.rhythm.n, m.week.rhythm.source], [2, 'auto']);
  assert.match(m.week.rhythm.why, /^your HRV dropped in week 2 of /);
  assert.equal(m.plan.type, 'recovery');
  assert.ok(m.plan.why.some(x => /2 build weeks in a row: time to absorb the work \(2\+1 rhythm: your HRV dropped/.test(x)), m.plan.why.join('\n'));
  assert.match(m.season.weeks[0].reason, /2\+1 rhythm/);
  // projected weeks follow 2+1: never three build weeks in a row
  const T = m.season.weeks.map(w => w.weekType).join(' ');
  assert.ok(!/build build build/.test(T), T);
  // override: 3+1 keeps the build going
  const o = model(c, [set('rhythm', '3+1')]);
  assert.deepEqual([o.week.rhythm.n, o.week.rhythm.source, o.week.rhythm.setting], [3, 'manual', '3+1']);
  assert.notEqual(o.plan.type, 'recovery');
  assert.ok(/build build build/.test(o.season.weeks.map(w => w.weekType).join(' ')));
});

t('stable HRV, RHR and sleep → 3+1 (auto, readiness held)', () => {
  const m = model(synth());
  assert.deepEqual([m.week.rhythm.n, m.week.rhythm.source], [3, 'auto']);
  assert.match(m.week.rhythm.why, /held through week 2/);
  assert.notEqual(m.plan.type, 'recovery');
  // override 2+1 forces the recovery week now
  const o = model(synth(), [set('rhythm', '2+1')]);
  assert.equal(o.week.rhythm.n, 2); assert.equal(o.plan.type, 'recovery');
});

t('resting HR up 3 bpm in week 2 → 2+1', () => {
  const m = model(synth({ rhr: (w, pos) => (w < 12 && pos === 2 ? 54 : 50) }));
  assert.equal(m.week.rhythm.n, 2); assert.match(m.week.rhythm.why, /resting heart rate rose/);
});

t('RPE of the key sessions up a step in week 2 (no health data) → 2+1', () => {
  const m = model(synth({ health: false, rpe: (w, pos) => (pos === 2 ? 4 : 2) }));
  assert.equal(m.week.rhythm.n, 2); assert.match(m.week.rhythm.why, /key sessions felt harder/);
});

t('only one strained block → 3+1', () => {
  const m = model(synth({ hrv: (w, pos) => (w === 10 && pos === 2 ? 54 : 60) }));
  assert.equal(m.week.rhythm.n, 3); assert.match(m.week.rhythm.why, /only 1 of the last/);
});

t('high fitness, clean through week 3 → 4+1; not below CTL 70', () => {
  const hi = model(synth({ scale: 1 }));
  assert.ok(hi.season.weeks[0].ctl >= 70 || hi.week.rhythm.n === 4);
  assert.deepEqual([hi.week.rhythm.n, hi.week.rhythm.label], [4, '4+1']);
  assert.match(hi.week.rhythm.why, /through week 3/);
  assert.equal(model(synth()).week.rhythm.n, 3);
});

t('safety wins: illness makes the week a recovery week whatever the rhythm', () => {
  const m = model(synth({ scale: 1 }), [{ id: 's', type: 'sick', created: T0, date: TODAY, value: 'body' }]);
  assert.equal(m.week.rhythm.n, 4); assert.equal(m.plan.type, 'recovery');
});

console.log(`coach style: ${n} tests passed (engine v${E.engineVersion})`);
