// Season plan (B59): model.season (weeks ahead to the last A/B race, or 12 weeks), CoachEngine.seasonWeek and the
// plan inputs block / week_easy / long_day / hours_week / move / skip, on the synthetic fixture.
//   TZ=Europe/Berlin node tests/test_coach_season.mjs            check the rules
//   TZ=Europe/Berlin node tests/test_coach_season.mjs --print    print the projected weeks of each scenario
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
const TODAY = '2026-11-23';                                // a Monday: week 0 is planned in full
const T0 = '2026-11-20T08:00:00Z';
const PRINT = process.argv.includes('--print');
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: T0, date, name: extra.name || `${prio} ${sport}`, priority: prio, value: prio, sport, ...extra });
const fb = (id, type, extra) => ({ id, type, created: T0, ...extra });
// progression levels pinned to the pre-B76 steps: these checks are about the season planner (B76 has its own suite)
const run = (feedback, today = TODAY) => {
  const c = JSON.parse(FIX); c.feedback = feedback; c._progPin = true;
  const m = JSON.parse(JSON.stringify(E.model(c, today)));
  m._days = JSON.parse(JSON.stringify(c._seasonDays));
  return m;
};
const KEY = ['VO2', 'THR', 'SST', 'AN'];
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };
const show = (name, m) => {
  if (!PRINT) return;
  console.log(`\n${name}`);
  for (const w of m.season.weeks) console.log(`  ${w.monday} ${(w.phase || '-').padEnd(8)} ${w.weekType.padEnd(9)} target ${String(w.targetTss).padStart(3)} planned ${String(w.plannedTss).padStart(3)} ` +
    `${String(w.plannedHours).padStart(4)} h  CTL ${w.ctl}  ACWR ${w.acwr}  | ${w.short}${w.notes.length ? '  · ' + w.notes.join(' · ') : ''}`);
};
// generic safety checks on every week of a season
const safe = (m) => {
  for (const w of m.season.weeks) {
    const days = m._days[w.monday];
    assert.equal(days.length, 7);
    assert.ok(w.short.length <= 40, `short label ≤ 40: ${w.short}`);
    days.forEach((d, i) => {
      const hard = x => x && x.sess && (KEY.includes(x.sess.code) || (x.sess.race && x.sess.zi === 4));
      if (i < 6 && d.status !== 'past' && days[i + 1].status !== 'past')
        assert.ok(!(hard(d) && hard(days[i + 1])), `no two hard days in a row: ${d.date}`);
      if (i < 6 && hard(d) && !d.sess.race) {
        const nx = days[i + 1];
        assert.ok(!(nx.sess && nx.sess.race && nx.event && nx.event.priority !== 'C'), `no hard session the day before a race: ${d.date}`);
      }
      if (d.off && !(d.sess && d.sess.race)) assert.ok(!d.sess || d.sess.code === 'REST', `nothing planned on a blocked / skipped day: ${d.date}`);
    });
    if (w.projected) {
      assert.ok(w.acwr == null || w.acwr <= 1.5, `projected ACWR ≤ 1.5 (${w.monday}: ${w.acwr})`);
      assert.ok(w.dCtl <= 5, `projected fitness ramp ≤ 5 per week (${w.monday}: ${w.dCtl})`);
      if (w.targetTss > 0) assert.ok(Math.abs(w.plannedTss / w.targetTss - 1) <= 0.10, `planned within ±10% of the target (${w.monday}: ${w.plannedTss} / ${w.targetTss})`);
    }
  }
  for (const mo of m.season.months) assert.ok(mo.short.length <= 40, mo.short);
};

// ── no race: 12 weeks, the usual rhythm ──
const plain = run([]);
show('no race', plain);
t('no race: 12 weeks from this Monday, basis default', () => {
  const S = plain.season;
  assert.equal(S.horizonWeeks, 12); assert.equal(S.weeks.length, 12); assert.equal(S.basis, 'default'); assert.equal(S.race, null);
  assert.equal(S.from, TODAY); assert.equal(S.weeks[11].monday, '2027-02-08'); assert.equal(S.to, '2027-02-14');
  assert.ok(S.weeks.every(w => w.phase === null));
  assert.ok(S.notes.some(x => /No A or B race planned/.test(x)));
  assert.ok(S.recent.weekTss > 0 && S.recent.weeks === 4);
  safe(plain);
});
t('week 0 is the Coach tab week', () => {
  const w0 = plain.season.weeks[0], P = plain.plan;
  assert.equal(w0.current, true); assert.equal(w0.projected, false);
  assert.equal(w0.weekType, P.type); assert.equal(w0.targetTss, P.target); assert.equal(w0.plannedTss, P.expected);
  assert.deepEqual(w0.keySessions.filter(k => !k.done).map(k => [k.date, k.code]),
                   P.days.filter(d => d.sess && d.sess.key).map(d => [d.date, d.sess.code]));
  assert.deepEqual(plain._days[TODAY].map(d => d.sess ? d.sess.code : null), P.days.map(d => d.sess ? d.sess.code : null));
  assert.deepEqual(plain._days[TODAY].map(d => d.sess ? d.sess.minutes : null), P.days.map(d => d.sess ? d.sess.minutes : null));
});
t('week 0 mid-week: done rides count, the rest is the Coach tab', () => {
  const m = run([], '2026-11-25');
  const w0 = m.season.weeks[0];
  assert.equal(w0.monday, TODAY); assert.equal(w0.plannedTss, m.plan.expected); assert.equal(w0.targetTss, m.plan.target);
  assert.deepEqual(m._days[TODAY].map(d => d.sess ? d.sess.code : null), m.plan.days.map(d => d.sess ? d.sess.code : null));
  safe(m);
});
t('recovery rhythm: at most three build weeks in a row, then a recovery week', () => {
  const types = plain.season.weeks.map(w => w.weekType);
  let run3 = 0;
  for (const x of types) { run3 = x === 'build' ? run3 + 1 : 0; assert.ok(run3 <= 3, types.join(' ')); }
  assert.ok(types.filter(x => x === 'recovery').length >= 2, types.join(' '));
  const rec = plain.season.weeks.find(w => w.recovery);
  assert.equal(rec.keySessions.length, 0); assert.equal(rec.longRide, null);
  assert.ok(rec.plannedTss < 0.7 * plain.season.weeks[rec.index - 1].plannedTss, 'recovery week clearly lighter');
});
t('months: weeks grouped by the month of their Thursday', () => {
  const M = plain.season.months;
  assert.deepEqual(M.map(x => x.month), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.equal(M.reduce((x, m) => x + m.weeks.length, 0), 12);
  assert.equal(M[1].plannedTss, plain.season.weeks.filter(w => M[1].weeks.includes(w.monday)).reduce((x, w) => x + w.plannedTss, 0));
  assert.equal(M[1].label, 'December 2026');
});
t('seasonWeek: the days of a week; null outside the season; JSON entry point', () => {
  const c = JSON.parse(FIX); c.feedback = []; c._progPin = true;
  const r = E.seasonWeek(c, '2026-12-16', TODAY);                // any day of the week
  assert.equal(r.monday, '2026-12-14'); assert.equal(r.days.length, 7); assert.equal(r.week.monday, '2026-12-14');
  assert.deepEqual(JSON.parse(JSON.stringify(r.days)), plain._days['2026-12-14']);
  assert.ok(r.days.some(d => d.sess && d.sess.desc && d.sess.minutes > 0));
  assert.equal(E.seasonWeek(JSON.parse(FIX), '2028-01-03', TODAY), null);
  assert.equal(E.seasonWeek(JSON.parse(FIX), 'nonsense', TODAY), null);
  assert.deepEqual(JSON.parse(E.seasonWeekJSON(JSON.stringify({ ...JSON.parse(FIX), _progPin: true }), '2026-12-14', TODAY)).days, plain._days['2026-12-14']);
});

// ── an A race (and a B race on the way) ──
const race = run([ev('a1', '2027-03-28', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 }),
                  ev('b1', '2027-02-21', 'B', 'road', { name: 'Spring Classic', duration_h: 3 })]);
show('A race 28 Mar, B race 21 Feb', race);
t('A race: the season runs to the race week plus a recovery week', () => {
  const S = race.season;
  assert.equal(S.basis, 'race'); assert.equal(S.race.name, 'Gravel Epic');
  assert.equal(S.weeks[S.weeks.length - 1].monday, '2027-03-29'); assert.equal(S.horizonWeeks, 19);
  safe(race);
});
t('A race: phases base → build → peak → taper → race → recovery', () => {
  const seq = race.season.weeks.map(w => w.phase).filter((p, i, a) => p !== a[i - 1]);
  assert.deepEqual(seq, ['base', 'build', 'peak', 'taper', 'race', 'recovery']);
  const rw = race.season.weeks.find(w => w.phase === 'race');
  assert.equal(rw.race.name, 'Gravel Epic'); assert.equal(rw.typeLabel, 'Race week'); assert.match(rw.short, /Gravel Epic/);
  const d = race._days[rw.monday];
  assert.equal(d[6].sess.code, 'RACE'); assert.equal(d[5].sess.code, 'PRE'); assert.equal(d[4].sess.code, 'REST');
  const tp = race.season.weeks.find(w => w.phase === 'taper');
  assert.equal(tp.weekType, 'taper'); assert.equal(tp.longRide, null, 'no long ride in the taper');
  const pk = race.season.weeks.filter(w => w.phase === 'peak');
  assert.ok(pk.every(w => w.weekType === 'peak'));
  assert.ok(pk.some(w => w.longRide && w.longRide.minutes >= 210), 'race simulation: long ride close to the race');
  assert.equal(race.season.weeks[race.season.weeks.length - 1].weekType, 'recovery');
  const bw = race.season.weeks.find(w => w.races.some(r => r.name === 'Spring Classic'));
  assert.ok(bw && bw.race.priority === 'B');
  assert.deepEqual(race.season.months.find(m => m.month === '2027-03').races.map(r => r.name), ['Gravel Epic']);
});
t('A race: build weeks use the race emphasis (gravel: sweet spot + a gravel session (B78), longer long rides)', () => {
  const b = race.season.weeks.filter(w => w.phase === 'build' && w.weekType === 'build' && !w.races.length);
  assert.ok(b.length >= 2);
  for (const w of b) assert.ok(w.keySessions.every(k => ['SST', 'THR', 'GRV'].includes(k.code)), w.monday);
  assert.ok(b.some(w => w.keySessions.some(k => k.code === 'GRV')), 'gravel family in the build');
  assert.ok(b.some(w => w.longRide && w.longRide.minutes >= 210));
});
t('a race far out: capped at 26 weeks, with a note', () => {
  const m = run([ev('a1', '2027-09-12', 'A', 'road')]);
  assert.equal(m.season.weeks.length, 26); assert.ok(m.season.notes.some(x => /26 weeks/.test(x)));
});

// ── holiday mid-build ──
const hol = run([fb('h1', 'block', { from: '2026-12-12', to: '2026-12-27', reason: 'holiday' })]);
show('holiday 12–27 Dec', hol);
t('holiday block: no training on blocked days, break weeks, then a re-entry week', () => {
  safe(hol);
  const W = Object.fromEntries(hol.season.weeks.map(w => [w.monday, w]));
  for (const mon of ['2026-12-14', '2026-12-21']) {
    assert.equal(W[mon].weekType, 'break'); assert.equal(W[mon].plannedTss, 0); assert.equal(W[mon].plannedHours, 0);
    assert.match(W[mon].short, /^Holiday/); assert.equal(W[mon].userAdjusted.blockedDays, 7);
    assert.ok(hol._days[mon].every(d => d.off && /^Holiday/.test(d.off) && d.sess.code === 'REST' && !d.extra));
  }
  const before = W['2026-12-07'];                                  // Sat + Sun blocked
  assert.equal(before.userAdjusted.blockedDays, 2);
  assert.ok(hol._days['2026-12-07'].slice(5).every(d => d.sess.code === 'REST'));
  assert.ok(before.notes.some(x => /2 days blocked/.test(x)));
  const re = W['2026-12-28'];
  assert.equal(re.userAdjusted.reentry, true); assert.equal(re.typeLabel, 'Re-entry week'); assert.equal(re.weekType, 'maintain');
  assert.ok(re.keySessions.length <= 1 && re.keySessions.every(k => k.code !== 'VO2'), 'one key session, no VO2max');
  assert.ok(re.notes.some(x => /Re-entry after your 16-day break/.test(x)));
  assert.ok(W['2027-01-04'].weekType !== 'recovery', 'no ACWR "spike" from the holiday');
  assert.ok(re.ctl < W['2026-12-07'].ctl, 'fitness decays during the break');
});
t('block scaled target: the days left carry their share, nothing is made up', () => {
  const ref = plain.season.weeks.find(w => w.monday === '2026-12-07');
  const b = hol.season.weeks.find(w => w.monday === '2026-12-07');
  assert.ok(b.targetTss < ref.targetTss, `${b.targetTss} vs ${ref.targetTss}`);
  assert.ok(b.plannedTss <= 0.75 * ref.plannedTss, `${b.plannedTss} vs ${ref.plannedTss}`);
});
t('block in the current week shows on the Coach tab too', () => {
  const m = run([fb('h1', 'block', { from: '2026-11-26', to: '2026-11-29', reason: 'travel' })]);
  const d = Object.fromEntries(m.plan.days.map(x => [x.weekday, x]));
  for (const k of ['Thu', 'Fri', 'Sat', 'Sun']) { assert.equal(d[k].sess.code, 'REST'); assert.match(d[k].sess.adj, /^Travel \(26 Nov–29 Nov\): no training planned/); assert.equal(d[k].sess.why, 'Travel: no training planned.'); }
  assert.ok(m.plan.why.some(x => /4 days blocked this week \(travel\)/.test(x)));
  assert.equal(m.season.weeks[0].userAdjusted.blockedDays, 4);
  safe(m);
});
t('an illness block of 3+ days also gets a re-entry week', () => {
  const m = run([fb('i1', 'block', { from: '2026-12-02', to: '2026-12-05', reason: 'illness' })]);
  const w = m.season.weeks.find(x => x.monday === '2026-12-07');
  assert.ok(w.weekType !== 'build'); assert.ok(w.keySessions.every(k => k.code !== 'VO2'));
});
t('a race inside a block stays, with a note', () => {
  const m = run([ev('c1', '2026-12-19', 'B', 'road', { name: 'Xmas Crit', duration_h: 1.5 }), fb('h1', 'block', { from: '2026-12-17', to: '2026-12-20', reason: 'travel' })]);
  const d = m._days['2026-12-14'];
  assert.equal(d[5].sess.code, 'RACE'); assert.match(d[5].adj, /inside your travel block: races stay in the plan/);
  assert.ok(m.season.weeks.find(w => w.monday === '2026-12-14').notes.some(x => /races stay in the plan/.test(x)));
});

// ── travel week with fewer hours ──
const trav = run([fb('t1', 'hours_week', { monday: '2026-12-14', hours: 4 })]);
show('4 h in the week of 14 Dec', trav);
t('hours this week: the week fits the time, with a plain note', () => {
  safe(trav);
  const w = trav.season.weeks.find(x => x.monday === '2026-12-14');
  assert.ok(w.plannedHours <= 4, String(w.plannedHours)); assert.equal(w.userAdjusted.hours, 4); assert.equal(w.userAdjusted.hoursCut, true);
  assert.ok(w.notes.some(x => /^Fitted to your 4 h:/.test(x)), w.notes.join(' | '));
  assert.ok(w.targetTss <= w.plannedTss + 1, 'the target follows the hours');
  assert.equal(trav.season.weeks.find(x => x.monday === '2026-12-07').userAdjusted.hours, null, 'only that week');
  assert.deepEqual(trav.season.inputs.hoursWeeks, [{ monday: '2026-12-14', hours: 4 }]);
});
t('default hours apply to every week, the current one included', () => {
  const m = run([fb('hd', 'hours_week', { hours: 6 })]);
  for (const w of m.season.weeks) assert.ok(w.plannedHours <= 6 + 1e-9, `${w.monday}: ${w.plannedHours}`);
  assert.ok(m.plan.notes.some(x => /Fitted to your 6 h this week/.test(x)));
  assert.equal(m.season.inputs.hoursDefault, 6);
  safe(m);
});
t('zero hours: no training that week, races aside', () => {
  const m = run([fb('h0', 'hours_week', { monday: '2026-12-14', hours: 0 })]);
  assert.equal(m.season.weeks.find(x => x.monday === '2026-12-14').plannedHours, 0);
});

// ── long-ride day ──
t('long-ride day: Sunday in every week with a long ride, intervals never the day after', () => {
  const m = run([fb('l1', 'long_day', { weekday: 7 })]);
  safe(m);
  const withLong = m.season.weeks.filter(w => w.longRide);
  assert.ok(withLong.length >= 6);
  for (const w of withLong) assert.equal(w.longRide.weekday, 'Sun', w.monday);
  const cur = m.plan.days.find(d => d.sess && d.sess.code === 'LONG');
  assert.equal(cur.weekday, 'Sun', 'the Coach tab week follows the preference too');
  assert.equal(m.season.inputs.longDay, 7);
});
t('long-ride day midweek: an easy day after it, key sessions apart', () => {
  const m = run([fb('l1', 'long_day', { weekday: 3 })]);
  safe(m);
  for (const w of m.season.weeks.filter(x => x.longRide)) {
    const d = m._days[w.monday];
    assert.equal(w.longRide.weekday, 'Wed', w.monday);
    assert.ok(!KEY.includes(d[3].sess.code), `${w.monday}: no intervals the day after the long ride`);
  }
  const back = run([fb('l1', 'long_day', { weekday: 3 }), fb('l1', 'long_day', { value: null })]);
  assert.deepEqual(back.season, plain.season, 'deleting the preference restores the plan');
});

// ── easy week ──
t('week_easy: that week becomes a recovery week; race and taper weeks stay', () => {
  const m = run([fb('e1', 'week_easy', { monday: '2026-12-02' })]);           // any day of the week
  const w = m.season.weeks.find(x => x.monday === '2026-11-30');
  assert.equal(w.weekType, 'recovery'); assert.equal(w.userAdjusted.easy, true);
  assert.ok(w.notes.some(x => /You marked this week as easy/.test(x)));
  const r = run([ev('a1', '2027-01-17', 'A', 'road', { name: 'Hill Race' }), fb('e1', 'week_easy', { monday: '2027-01-11' })]);
  const rw = r.season.weeks.find(x => x.monday === '2027-01-11');
  assert.equal(rw.weekType, 'taper'); assert.ok(rw.notes.some(x => /not applied: race and taper weeks stay/.test(x)));
  const cur = run([fb('e0', 'week_easy', { monday: TODAY })]);
  assert.equal(cur.plan.type, 'recovery'); assert.ok(cur.plan.why.some(x => /you marked this week as easy/.test(x)));
});

// ── moves and skips ──
t('move: a valid move is done as asked', () => {
  const m = run([fb('m1', 'move', { from: '2026-12-08', to: '2026-12-07' })]);       // Tue key → Mon (rest day swaps in)
  const d = m._days['2026-12-07'], w = m.season.weeks.find(x => x.monday === '2026-12-07');
  assert.ok(KEY.includes(d[0].sess.code)); assert.match(d[0].adj, /moved to Monday as you asked/); assert.equal(d[1].sess.code, 'REST');
  assert.equal(w.userAdjusted.moved, 1); safe(m);
});
t('move: two hard days in a row → moved to the nearest safe day, with a note', () => {
  const m = run([fb('m1', 'move', { from: '2026-12-24', to: '2026-12-23' })]);       // Thu key → Wed (Tue is a key day)
  const w = m.season.weeks.find(x => x.monday === '2026-12-21');
  assert.ok(w.notes.some(x => /instead of Wednesday: it would put two hard days in a row/.test(x)), w.notes.join(' | '));
  safe(m);
});
t('move: into a race opener → refused or moved elsewhere, races fixed', () => {
  const m = run([ev('b1', '2026-12-20', 'B', 'road', { name: 'B Crit', duration_h: 1.5 }), fb('m1', 'move', { from: '2026-12-15', to: '2026-12-19' })]);
  const d = m._days['2026-12-14'];
  assert.equal(d[5].sess.code, 'PRE'); assert.equal(d[6].sess.code, 'RACE');
  assert.ok(m.season.weeks.find(x => x.monday === '2026-12-14').notes.some(x => /race days and the days around a race are fixed/.test(x)));
  safe(m);
  const r2 = run([ev('b1', '2026-12-20', 'B', 'road', { name: 'B Crit', duration_h: 1.5 }), fb('m2', 'move', { from: '2026-12-20', to: '2026-12-18' })]);
  assert.equal(r2._days['2026-12-14'][6].sess.code, 'RACE', 'a race never moves');
});
t('move: across weeks is refused with a note; a move in the past is ignored', () => {
  const m = run([fb('m1', 'move', { from: '2026-12-19', to: '2026-12-22' })]);
  const w = m.season.weeks.find(x => x.monday === '2026-12-14');
  assert.ok(w.notes.some(x => /stays on Saturday, not moved to Tue 22 Dec: sessions move within their week only/.test(x)), w.notes.join(' | '));
  assert.equal(w.userAdjusted.moveRejected, 1);
  const past = run([fb('m1', 'move', { from: '2026-11-10', to: '2026-11-11' })]);
  assert.deepEqual(past.season, plain.season);
});
t('skip: that day is rest, the key session finds another safe day', () => {
  const m = run([fb('s1', 'skip', { date: '2026-12-10' })]);                       // Thu key day
  const d = m._days['2026-12-07'];
  assert.equal(d[3].sess.code, 'REST'); assert.equal(d[3].off, 'Skipped as you asked: rest day.');
  assert.equal(m.season.weeks.find(x => x.monday === '2026-12-07').userAdjusted.skipped, 1);
  safe(m);
});
t('move in the current week shows on the Coach tab', () => {
  const m = run([fb('m1', 'move', { from: '2026-11-24', to: '2026-11-23' })]);
  const mon = m.plan.days[0], tue = m.plan.days[1];
  assert.ok(KEY.includes(mon.sess.code)); assert.ok(!KEY.includes(tue.sess.code));
  assert.ok(m.plan.changes.some(x => /moved to Monday as you asked/.test(x)));
  assert.equal(m.season.weeks[0].userAdjusted.moved, 1);
});

// ── regressions from real data (B59 review): illness, a CTL ~46 athlete, planned vs target ──
const rhythm = (m) => m.season.weeks.filter(w => w.projected).map(w => w.weekType);
const noFlip = (types, what) => {
  // no build → maintain → build zig-zag, at most three build weeks in a row, a recovery week at least every 5 weeks
  for (let i = 1; i + 1 < types.length; i++) assert.ok(!(types[i - 1] === 'build' && types[i] === 'maintain' && types[i + 1] === 'build'), `${what}: ${types.join(' ')}`);
  let b = 0, sinceRec = 0;
  for (const x of types) { b = x === 'build' ? b + 1 : 0; sinceRec = x === 'recovery' ? 0 : sinceRec + 1; assert.ok(b <= 3 && sinceRec <= 5, `${what}: ${types.join(' ')}`); }
};
const sick = run([{ id: 'sk', type: 'sick', created: '2026-11-28T07:00:00Z', date: '2026-11-28', value: 'neck' }], '2026-11-30');
show('sick (neck) on Sat 28 Nov, not well yet, today Mon 30 Nov', sick);
t('illness: the projection assumes you are well by next Monday, then a re-entry week', () => {
  safe(sick);
  const W = sick.season.weeks;
  assert.equal(W[0].weekType, 'recovery', 'this week: the Coach tab (ill)');
  assert.equal(W[1].typeLabel, 'Re-entry week'); assert.ok(W[1].notes.some(x => /Re-entry after being ill/.test(x)));
  assert.ok(W[1].keySessions.length === 0);
  assert.ok(sick.season.notes.some(x => x === "Assumes you're well again by Mon 7 Dec. Tell the app when you are, and the weeks ahead update."));
  for (const w of W.slice(1)) assert.ok(sick._days[w.monday].every(d => d.ill !== 'neck' && d.ill !== 'body'), `no sick days projected (${w.monday})`);
  for (const w of W.slice(2)) assert.ok(sick._days[w.monday].every(d => !d.ill), `no illness after the re-entry week (${w.monday})`);
  assert.equal(W[2].weekType, 'build', 'building again after the re-entry week');
  assert.ok(W.slice(2, 5).filter(w => w.weekType === 'recovery').length === 0, 'no chain of recovery weeks');
  noFlip(rhythm(sick).slice(1), 'after illness');
  const builds = W.filter(w => w.projected && w.weekType === 'build');
  assert.ok(builds[builds.length - 1].targetTss > builds[0].targetTss, 'targets rise over the weeks');
  const well = run([{ id: 'sk', type: 'sick', created: '2026-11-28T07:00:00Z', date: '2026-11-28', value: 'neck' },
                    { id: 'wl', type: 'well', created: '2026-11-29T07:00:00Z', date: '2026-11-29' }], '2026-11-30');
  assert.ok(!well.season.notes.some(x => /Assumes you're well/.test(x)), 'no assumption once you said you are well');
});
const c46 = run([], '2026-11-30');
show('no race, today Mon 30 Nov (CTL about 48)', c46);
t('no race, CTL in the 40s: build, build, build, recovery with gently rising targets', () => {
  safe(c46);
  const types = rhythm(c46);
  noFlip(types, 'CTL 48');
  assert.ok(!types.includes('maintain'), types.join(' '));
  assert.ok(types.filter(x => x === 'recovery').length >= 2, types.join(' '));
  const W = c46.season.weeks.filter(w => w.projected);
  for (const w of W.filter(x => x.weekType === 'build'))
    assert.ok(w.dCtl <= 4 && w.acwr <= 1.4, `gentle rise: ${w.monday} +${w.dCtl} CTL, ACWR ${w.acwr}`);    // build ramp; holding fitness (7 × CTL) may lift ACWR a little over 1.3
  const blocks = []; let cur = [];
  for (const w of W) { if (w.weekType === 'build') cur.push(w.targetTss); else { if (cur.length) blocks.push(cur); cur = []; } }
  if (cur.length) blocks.push(cur);
  for (const b of blocks) assert.ok(b[b.length - 1] >= b[0], `targets rise within a build block: ${b.join(' → ')}`);
  assert.ok(W[W.length - 1].ctl > W[0].ctl, 'fitness rises over the 12 weeks');
});
t('planned within ±10% of the target in every projected week (fixture, CTL 48, illness, races, inputs)', () => {
  for (const m of [plain, c46, sick, race, hol, trav]) for (const w of m.season.weeks.filter(x => x.projected && x.targetTss > 0))
    assert.ok(Math.abs(w.plannedTss / w.targetTss - 1) <= 0.10, `${w.monday}: ${w.plannedTss} / ${w.targetTss}`);
  const rec = c46.season.weeks.filter(w => w.projected && w.weekType === 'recovery');
  assert.ok(rec.every(w => w.plannedTss <= w.targetTss * 1.1), 'recovery weeks are no heavier than their target');
});

// ── inputs: invalid ones are ignored; the plan without inputs is unchanged ──
t('invalid inputs are ignored', () => {
  const m = run([fb('b', 'block', { from: '2026-12-20', to: '2026-12-01' }), fb('b2', 'block', { from: '2026-12-01', to: '2027-03-01' }),
                 fb('l', 'long_day', { weekday: 9 }), fb('h', 'hours_week', { hours: 99 }), fb('m', 'move', { from: 'x', to: '2026-12-01' }),
                 fb('s', 'skip', { date: 'soon' }), fb('e', 'week_easy', { monday: null })]);
  assert.deepEqual(m.season, plain.season); assert.deepEqual(m.plan, plain.plan);
});
t('inputs echo for the UI: current and future entries only', () => {
  const m = run([fb('h1', 'block', { from: '2026-12-12', to: '2026-12-27', reason: 'holiday' }), fb('old', 'block', { from: '2026-10-01', to: '2026-10-05' }),
                 fb('s1', 'skip', { date: '2026-12-10' }), fb('e1', 'week_easy', { monday: '2027-01-04' })]);
  const I = m.season.inputs;
  assert.deepEqual(I.blocks.map(b => b.id), ['h1']); assert.equal(I.blocks[0].days, 16);
  assert.deepEqual(I.skips, ['2026-12-10']); assert.deepEqual(I.easyWeeks, ['2027-01-04']);
});
t('ramp: the projection never ramps faster than the engine allows', () => {
  for (const m of [plain, race, hol, trav]) for (const w of m.season.weeks.filter(x => x.projected)) {
    const prev = m.season.weeks[w.index - 1];
    if (w.weekType === 'build' && prev.weekType !== 'break') assert.ok(w.targetTss <= 7 * (prev.ctl + 6 * 4) + 1, `${w.monday}`);
  }
});

console.log(`coach season: ${n} tests passed (engine v${E.engineVersion})`);
