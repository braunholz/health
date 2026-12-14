// Gravel and durability (B78): durability gate and levels, the gravel family in the plan, race-scaled late efforts,
// cadence targets in the workout files, road races unchanged. SYNTHETIC data only (fixture + hand-made durab rows).
//   TZ=Europe/Berlin node tests/test_coach_gravel.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { decodeFit } from '../cloud/src/fit/decode.js';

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
const ev = (date, sport, h, prio = 'A') => ({ id: 'e1', type: 'event', created: T0, date, name: `Synthetic ${sport}`, priority: prio, value: prio, sport, duration_h: h });
const run = (feedback = [], patch = {}, today = TODAY) => {
  const c = { ...JSON.parse(FIX), ...patch };
  c.feedback = feedback;
  return JSON.parse(E.modelJSON(JSON.stringify(c), today));
};
// durab rows: [date, kj, p5, p20, a5, a20]; `long` rides past 2000 kJ hold `pct` of the fresh 300 W (20 min) / 340 W (5 min)
const durab = (long, pct, { prevLong = 0, prevPct = pct } = {}) => {
  const rows = [[add(TODAY, -10), 900, 340, 300, null, null]];
  for (let i = 0; i < long; i++) rows.push([add(TODAY, -15 - 7 * i), 2600, 300, 260, Math.round(340 * pct / 100), Math.round(300 * pct / 100)]);
  for (let i = 0; i < prevLong; i++) rows.push([add(TODAY, -100 - 7 * i), 2600, 340, 300, Math.round(340 * prevPct / 100), Math.round(300 * prevPct / 100)]);
  return { v: 1, days: 180, rows: rows.sort((a, b) => a[0].localeCompare(b[0])) };
};
const keys = (m) => m.plan.days.filter(d => d.sess && d.sess.key).map(d => d.sess.code);
const longOf = (m) => m.plan.days.map(d => d.sess).find(s => s && s.code === 'LONG');
const BUILD = add(TODAY, 8 * 7 - 1);            // A race 8 weeks out (Sunday): build phase

t('durability: absent without power data, gated below 3 long rides', () => {
  assert.equal(run().durability, undefined);
  const d = run([], { durab: durab(2, 96) }).durability;
  assert.equal(d.ready, false); assert.equal(d.level, null); assert.equal(d.pct20After2000, null);
  assert.equal(d.rides, 2); assert.match(d.text, /Needs 3 rides past 2000 kJ .*\(2 so far\)/);
});

t('durability: levels g / a / r from the 20-min share, trend against the 90 days before', () => {
  const g = run([], { durab: durab(3, 97) }).durability;
  assert.deepEqual([g.ready, g.level, g.pct20After2000, g.pct5After2000, g.rides, g.trend], [true, 'g', 97, 97, 3, null]);
  assert.equal(run([], { durab: durab(4, 90) }).durability.level, 'a');
  const r = run([], { durab: durab(3, 84, { prevLong: 3, prevPct: 92 }) }).durability;
  assert.deepEqual([r.level, r.trend], ['r', 'down']); assert.match(r.trendText, /92%/); assert.match(r.text, /late efforts/);
  assert.equal(run([], { durab: durab(3, 95, { prevLong: 3, prevPct: 89 }) }).durability.trend, 'up');
});

t('durability: the same numbers from power.json attached as c.power', () => {
  const D = [300, 1200], acts = durab(3, 90).rows.map(([date, kj, p5, p20, a5, a20], i) => ({ id: i + 1, date, kj, p: [p5, p20],
    ...(a5 != null ? { k: [null, [null, a5, a20], null] } : {}) }));
  const d = run([], { power: { durations: D, kj_levels: [1000, 2000, 3000], kj_durations: [60, 300, 1200], activities: acts } }).durability;
  assert.deepEqual([d.ready, d.level, d.pct20After2000], [true, 'a', 90]);
});

t('gravel A race (build): one gravel session in the second key slot, explanation, grv level', () => {
  const m = run([ev(BUILD, 'gravel', 6)]);
  assert.equal(m.phase.key, 'build');
  assert.deepEqual(keys(m), ['SST', 'GRV']);
  assert.ok(m.plan.why.some(x => /^For your 6 h gravel race: surges and late efforts build fatigue resistance\./.test(x)));
  assert.ok(m.progression.grv && m.progression.grv.levelText.startsWith('Gravel level'));
  const g = m.plan.days.find(d => d.sess && d.sess.code === 'GRV').sess;
  assert.ok(g.struct && g.levelText && g.why);
});

t('weak durability: the gravel session comes first and its surge formats lead the rotation (a weighting, not a fixed pick)', () => {
  const m = run([ev(BUILD, 'gravel', 6)], { durab: durab(3, 84) });
  assert.deepEqual(keys(m), ['GRV', 'SST']);
  assert.ok(m.plan.days.find(d => d.sess && d.sess.code === 'GRV').sess.format);
  assert.ok(m.plan.why.some(x => /fatigue resistance is low .*84%.*so surges and the long ride's late efforts come first/.test(x)));
  // 12 weeks of the rotation in the build: weak durability brings more surge formats than good durability
  const fmts = (d) => Array.from({ length: 12 }, (_, i) => add(TODAY, 7 * i)).map(w => {
    const c = { ...JSON.parse(FIX), feedback: [ev(add(TODAY, 16 * 7 - 1), 'gravel', 6)], durab: d };
    return E.progression.rotation(c, 'GRV', w, TODAY).f; });
  const surge = (L) => L.filter(f => ['3030', 'ss', 'sfin'].includes(f)).length, W = fmts(durab(3, 84)), G = fmts(durab(3, 97));
  assert.ok(surge(W) > surge(G), `${W.join(' ')} / ${G.join(' ')}`);
  assert.ok(new Set(W).size >= 4, W.join(' '));
  // good durability keeps the ladder's choice and order
  assert.deepEqual(keys(run([ev(BUILD, 'gravel', 6)], { durab: durab(3, 97) })), ['SST', 'GRV']);
});

t('long ride: late sweet spot efforts scale with the race length', () => {
  const late = (h, sport = 'gravel') => { const s = longOf(run([ev(BUILD, sport, h)])); return s.late ? [s.late.reps, s.late.on, s.late.kind] : null; };
  assert.deepEqual(late(3.5), [2, 10, 'sst']);
  assert.deepEqual(late(4.5), [2, 15, 'sst']);
  assert.deepEqual(late(5.5), [2, 20, 'sst']);
  assert.deepEqual(late(7), [3, 15, 'sst']);
  const s = longOf(run([ev(BUILD, 'gravel', 7)]));
  assert.match(s.desc, /In the last hour: 3 × 15 min at sweet spot/);
  assert.ok(s.minutes >= 150);
});

t('long ride cut to fit your time drops the race late efforts', () => {
  const m0 = run([ev(BUILD, 'gravel', 6)]), L = m0.plan.days.find(d => d.sess && d.sess.code === 'LONG');
  const m = run([ev(BUILD, 'gravel', 6), { id: 'av', type: 'avail', created: T0, date: L.date, minutes: 140 }]);
  const s = m.plan.days.find(d => d.date === L.date).sess;
  assert.deepEqual([s.code, s.minutes], ['LONG', 140]);
  assert.equal(s.late, undefined); assert.doesNotMatch(s.desc, /last hour/); assert.match(s.why, /no late efforts/);
});

t('road race (3 h): no gravel family, no race late efforts; a 5 h road race gets them (event of 4 h or more)', () => {
  const m = run([ev(BUILD, 'road', 3)]);
  assert.deepEqual(keys(m), ['THR', 'VO2']);
  assert.ok(!m.plan.why.some(x => /^For your/.test(x)));
  assert.equal(m.progression.grv, undefined);
  const m5 = run([ev(BUILD, 'road', 5)]);
  assert.ok(keys(m5).includes('GRV'));
  assert.ok(!keys(run([ev(BUILD, 'tt', 4.5)])).includes('GRV'), 'time trials never');
});

t('taper and race week: no gravel session', () => {
  for (const d of [add(TODAY, 6), add(TODAY, 9)]) assert.ok(!keys(run([ev(d, 'gravel', 6)])).includes('GRV'), d);
});

// ── workout files ──
const C = JSON.parse(FIX), FTP = 250, P = { ftp: FTP, mode: 'power', lthr: 170, date: '2026-12-01' };
const asExport = (s) => ({ code: s.base, name: s.name, minutes: s.dur, desc: s.desc, struct: s.struct });
const play = (d) => {
  const st = d.messages.workout_step, seq = [], at = [];
  st.forEach((s, i) => { at[i] = seq.length; if (s.duration_type === 6) { const b = seq.splice(at[s.duration_value]); for (let r = 0; r < s.target_value; r++) seq.push(...b); } else seq.push(s); });
  return seq;
};

t('low-cadence torque: cadence in the session, FIT secondary target and .zwo; .mrc unchanged', () => {
  const s = E.progression.session(C, 'GRV', 1, { fmt: 'torque' });
  assert.equal(s.name, 'Low-cadence torque'); assert.equal(s.cadence, '50–60 rpm');
  assert.deepEqual(Array.from(s.struct.cad), [50, 60]); assert.match(s.desc, /50–60 rpm, seated/);
  const x = asExport(s), d = decodeFit(Uint8Array.from(E.workout.fit(x, P)));
  assert.deepEqual(d.warnings, []);
  const work = d.messages.workout_step.filter(w => w.wkt_step_name === 'Work');
  assert.equal(work.length, 1);
  assert.deepEqual([work[0].secondary_target_type, work[0].secondary_custom_target_value_low, work[0].secondary_custom_target_value_high], [3, 50, 60]);
  assert.equal(work[0].target_type, 4);                                        // power stays the primary target
  assert.ok(d.messages.workout_step.filter(w => w.wkt_step_name !== 'Work').every(w => w.secondary_target_type == null || w.secondary_target_type === 255));
  assert.equal(play(d).reduce((a, w) => a + w.duration_value / 1000, 0), x.minutes * 60);
  assert.match(E.workout.zwo(x, P), /<IntervalsT Repeat="3" OnDuration="240" OffDuration="180" OnPower="0\.88" OffPower="0\.55" Cadence="55"\/>/);
  assert.match(E.workout.mrc(x, P).split('[COURSE DATA]')[1], /^\n[\d.\t\n]+\[END COURSE DATA\]\n$/);   // minutes + % only
  // sessions without a cadence keep the FIT layout without the secondary fields
  const v = decodeFit(Uint8Array.from(E.workout.fit(asExport(E.progression.session(C, 'VO2', 4)), P)));
  assert.ok(v.messages.workout_step.every(w => w.secondary_target_type === undefined));
});

t('every gravel format and step: valid files, durations add up, names per format', () => {
  const names = new Set();
  for (const fmt of E.progression.formatOrder.GRV) E.progression.ladder.GRV.forEach(st => {
    const s = E.progression.session(C, 'GRV', st.lv, { fmt }), x = asExport(s);
    names.add(s.name);
    assert.equal(s.level, st.lv); assert.ok(s.key);
    const d = decodeFit(Uint8Array.from(E.workout.fit(x, P)));
    assert.deepEqual(d.warnings, [], s.name);
    assert.equal(play(d).reduce((a, w) => a + w.duration_value / 1000, 0), x.minutes * 60, `${s.name} ${st.lv}`);
    assert.ok(E.workout.zwo(x, P).includes('<workout>')); assert.ok(E.workout.mrc(x, P).includes('[COURSE DATA]'));
    const h = E.progression.session(C, 'GRV', st.lv, { mode: 'hr' });
    assert.equal(h.pw, null); assert.ok(h.hr && h.desc);
  });
  assert.deepEqual([...names].filter(x => !/^Gravel surges (20\/40|40\/20|15\/15)$/.test(x)).sort(),
    ['Gravel surges 30/30', 'Low-cadence torque', 'Sweet spot into surges', 'Sweet spot with sprints', 'Tempo with surges']);
  const L = E.progression.ladder.GRV.map(s => s.lv);
  assert.ok(L.length >= 6 && L.length <= 8 && L[0] === 1 && L[L.length - 1] === 10);
  assert.deepEqual(Array.from(E.progression.ladder.GRV, s => E.progression.label('GRV', s)),
    ['2 × 6 × 30/30 s', '2 × 8 × 30/30 s', '2 × 10 × 30/30 s', '3 × 8 × 30/30 s', '3 × 10 × 30/30 s', '4 × 8 × 30/30 s', '4 × 10 × 30/30 s', '4 × 12 × 30/30 s']);
});

console.log(`coach gravel: ${n} tests passed (engine v${E.engineVersion})`);
