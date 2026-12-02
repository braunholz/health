// Race day (B73): model.raceDay and CoachEngine.raceDay on the synthetic fixture.
//   TZ=Europe/Berlin node tests/test_coach_raceday.mjs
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
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: T0, date, name: extra.name || `${prio} ${sport}`, priority: prio, value: prio, sport, ...extra });
const mk = (feedback, patch = {}) => { const c = JSON.parse(FIX); c.feedback = feedback; Object.assign(c, patch); return c; };
const model = (c, d = TODAY) => JSON.parse(JSON.stringify(E.model(c, d)));
const wxHot = (date, t) => ({ v: 1, source: 'open-meteo', local_date: TODAY, local_hour: 6, days: { [date]: {
  tmax: t, tmin: t - 8, rain: 0, pop: 5, wind: 10, gust: 15, sunrise: '05:30', sunset: '21:00', dl: 15.5,
  h: { t: Array(24).fill(t), r: Array(24).fill(0), p: Array(24).fill(5), w: Array(24).fill(10), g: Array(24).fill(15) } } } });
const strings = (o, path = '') => { // every short string ≤ 90, detail lines ≤ 160
  if (typeof o === 'string') assert.ok(o.length <= (/\.lines\./.test(path) || /\.notes\./.test(path) ? 160 : 90), `${path}: ${o}`);
  else if (Array.isArray(o)) o.forEach((x, i) => strings(x, `${path}.${i}`));
  else if (o && typeof o === 'object') for (const k of Object.keys(o)) strings(o[k], `${path}.${k}`);
};
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };
const FTP = JSON.parse(FIX).ftp;

t('no race: model.raceDay is null, no insight', () => {
  const m = model(mk([])); assert.equal(m.raceDay, null);
  assert.ok(!m.insights.some(i => /^race:/.test(i.route || '')));
});
t('A race in 10 days: full guide, no insight yet (> 7 days)', () => {
  const c = mk([ev('a1', '2026-12-03', 'A', 'road', { name: 'Spring Classic', duration_h: 3 })]);
  const m = model(c), r = m.raceDay;
  assert.equal(r.id, 'a1'); assert.equal(r.daysTo, 10); assert.equal(r.priority, 'A');
  assert.match(r.countdown.text, /^10 days to go/); assert.equal(r.countdown.phase, 'peak'); assert.equal(r.countdown.taper, 'Taper starts in 2 days');
  assert.ok(r.countdown.week.length > 0);
  assert.equal(r.pacing.mode, 'power');
  const [lo, hi] = r.pacing.ifBand; assert.ok(lo < hi && hi <= 1.0);
  assert.equal(r.pacing.segments.map(s => s.key).join(), 'flat,climb,last');
  const flat = r.pacing.segments[0], climb = r.pacing.segments[1];
  assert.ok(+flat.if.split('–')[1] <= +climb.if.split('–')[1] && flat.watts.endsWith(' W') && /bpm$/.test(flat.hr));
  assert.match(r.fuel.carbs, /^80–90 g\/h/); assert.equal(r.fuel.fluid, '500–750 ml/h'); assert.equal(r.fuel.sodium, '300–600 mg/h');
  assert.equal(r.fuel.heat, null, 'no forecast 10 days out');
  assert.equal(r.fuel.perHour[0].hour, 'Hour 1'); assert.match(r.fuel.perHour[1].text, /gel/);
  assert.match(r.fuel.load.twoDays, /^2 days before: 6–8 g carbs per kg/); assert.match(r.fuel.load.dayBefore, /^Day before: 6–8 g/);
  assert.equal(r.weather, null);
  assert.equal(r.checklist.dayBefore.length, 5); assert.ok(r.checklist.morning.some(x => /Warm-up/.test(x) && / W/.test(x)));
  assert.ok(!m.insights.some(i => /^race:/.test(i.route || '')));
  strings(r, 'r');
  assert.deepEqual(JSON.parse(JSON.stringify(E.raceDay(mk(c.feedback), 'a1', TODAY))), r, 'raceDay(c, id) equals model.raceDay');
});
t('A race beyond 21 days: model.raceDay null, raceDay(id) still works', () => {
  const c = mk([ev('a2', '2027-01-15', 'A', 'gravel')]);
  assert.equal(model(c).raceDay, null);
  const r = E.raceDay(mk(c.feedback), 'a2', TODAY); assert.equal(r.daysTo, 53); assert.equal(r.countdown.phase, 'build');
  assert.equal(E.raceDay(mk(c.feedback), 'nope', TODAY), null);
  assert.equal(E.raceDay(mk(c.feedback), 'a2', '2027-01-16'), null, 'past race');
});
t('B race tomorrow: insight with race route, mini-taper, middle of the band', () => {
  const m = model(mk([ev('b1', '2026-11-24', 'B', 'road', { duration_h: 2.5 })])), r = m.raceDay;
  assert.equal(r.daysTo, 1); assert.equal(r.countdown.phase, 'minitaper'); assert.equal(r.countdown.text.split(' · ')[0], 'Tomorrow');
  const ins = m.insights.find(i => i.key === 'raceday'); assert.equal(ins.route, 'race:b1'); assert.equal(ins.title, 'Race tomorrow'); assert.ok(m.insights.length <= 3);
  assert.match(r.fuel.carbs, /^60–80 g\/h \(aim 70\)/);
  assert.match(r.countdown.week, /opener/i);
  strings(m.insights, 'ins');
});
t('race day itself and the 7-day edge', () => {
  assert.equal(model(mk([ev('b3', TODAY, 'B', 'road')])).insights.find(i => i.key === 'raceday').title, 'Race day today');
  assert.equal(model(mk([ev('a3', '2026-11-30', 'A', 'road')])).insights.find(i => i.key === 'raceday').title, 'Race in 7 days');
  assert.ok(!model(mk([ev('a4', '2026-12-01', 'A', 'road')])).insights.some(i => /^race:/.test(i.route || '')));
  assert.equal(model(mk([ev('c1', '2026-11-25', 'C', 'road')])).raceDay, null, 'C races have no race-day screen');
});
t('HR-only athlete: heart rate and feel, no watts', () => {
  const c = mk([ev('h1', '2026-12-01', 'A', 'road', { duration_h: 2 })], { modePref: 'hr', hrOnly: true });
  const r = model(c).raceDay;
  assert.equal(r.pacing.mode, 'hr'); r.pacing.segments.forEach(s => { assert.equal(s.watts, null); assert.match(s.hr, /^\d+–\d+ bpm$/); });
  assert.match(r.pacing.summary, /bpm/); assert.ok(!r.checklist.morning.some(x => / W\b/.test(x)));
  const lthr = model(c).lthr, top = +r.pacing.segments[1].hr.match(/–(\d+)/)[1]; assert.ok(top <= Math.round(lthr * 0.97) + 1);
});
t('hot forecast: more fluid and sodium, heat line, weather block', () => {
  const c = mk([ev('a5', '2026-11-26', 'A', 'road', { duration_h: 3 })], { weather: wxHot('2026-11-26', 33) });
  const r = model(c).raceDay;
  assert.equal(r.fuel.heat.level, 2); assert.match(r.fuel.heat.line, /^Hot, 33 °C/);
  assert.equal(r.fuel.fluid, '750–1250 ml/h'); assert.equal(r.fuel.sodium, '600–1000 mg/h');
  assert.ok(r.weather && r.weather.heat && /33 °C/.test(r.weather.line)); assert.ok(r.checklist.dayBefore.some(x => /sunscreen/.test(x)));
  const warm = model(mk([ev('a6', '2026-11-26', 'A', 'road', { duration_h: 3 })], { weather: wxHot('2026-11-26', 27) })).raceDay;
  assert.equal(warm.fuel.heat.level, 1); assert.equal(warm.fuel.sodium, '500–700 mg/h');
  strings(r, 'hot');
});
t('long gravel race 5 h vs 1 h crit', () => {
  const g = model(mk([ev('g1', '2026-12-02', 'A', 'gravel', { duration_h: 5, elevation_m: 2500 })])).raceDay;
  const k = model(mk([ev('k1', '2026-12-02', 'B', 'road', { duration_h: 1 })])).raceDay;
  assert.ok(g.pacing.ifBand[1] < k.pacing.ifBand[0] + 0.2 && g.pacing.ifBand[1] < k.pacing.ifBand[1], 'longer race: lower intensity');
  assert.equal(g.pacing.segments[2].label, 'Last hour'); assert.equal(k.pacing.segments[2].label, 'Last 10 min');
  assert.match(g.fuel.carbs, /^80–90/); assert.equal(g.fuel.perHour[0].text.includes('gels start in hour 2'), true);
  assert.match(g.fuel.perHour[1].hour, /^Hours 2–5$/); assert.match(g.fuel.total, /5 bottles/);
  assert.ok(g.checklist.dayBefore[0].includes('sealant'));
  assert.match(k.fuel.carbs, /^30–60 g\/h/); assert.equal(k.fuel.load.twoDays, null); assert.match(k.fuel.load.dayBefore, /^Normal/);
  assert.ok(k.pacing.ifBand[1] <= 1.05);
  assert.ok(g.checklist.morning.some(x => /2 × 1 min/.test(x)) && k.checklist.morning.some(x => /3 × 1 min/.test(x)));
  assert.ok(!/medical|doctor|treat|cure/i.test(JSON.stringify([g, k])), 'no medical claims');
  strings(g, 'g'); strings(k, 'k');
});
console.log(`\n${n} race-day checks passed`);
