// Short copy for the Coach tab's first screen (UX 2): maximum lengths of every short field, copy rules and the
// copy bugs, over many SYNTHETIC scenarios (the fixture on every day of two weeks, races of every kind, FTP
// confidence levels, readiness states, feelings and illness, rides that were too easy / too hard / too long,
// no time, fuelling on long rides and race days).
//   TZ=Europe/Berlin node tests/test_coach_copy.mjs
// Limits (characters): todayCard.headline 40, todayCard.reason 90, todayCard.chips[] 40 (max 4), todayCard.next.title 40 / sub 60,
// (the block is called todayCard because model.today is the ISO date the apps already decode as a String)
// sess.why 90, compliance.short 60, ftpInfo.short 40 (+ shortNote 40), weeks[].chips[] 40 (max 4), phase.short 40,
// insights[] max 3, title 28, text 90.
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
const T0 = '2026-11-20T08:00:00Z';
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const clone = () => JSON.parse(JSON.stringify(FIX));

// ── scenarios ─────────────────────────────────────────────────────────────────
const SC = [];
const scen = (name, today, patch = {}) => { const c = { ...clone(), ...patch }; SC.push({ name, today, c }); return c; };
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: T0, date, name: extra.name || `${prio} ${sport} ${date}`, priority: prio, value: prio, sport, ...extra });
const fb = (...f) => ({ feedback: f });

// plain fixture, every day from Mon 16 Nov to Sun 29 Nov (today with a ride done, rest days, key days, whole week planned)
for (let i = 0; i < 14; i++) scen(`fixture ${add('2026-11-16', i)}`, add('2026-11-16', i));

// events (B08): every phase, B and C races, two races together, illness around a race, no time
const events = [
  ['A race this Sunday (gravel 5 h)', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5, elevation_m: 1800 })]],
  ['A race in 3 weeks (road)', [ev('a1', '2026-12-13', 'A', 'road', { name: 'Road Classic', distance_km: 100, elevation_m: 900 })]],
  ['A race in 3 weeks (gravel 5 h)', [ev('a1', '2026-12-13', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })]],
  ['A race in 8 weeks (gravel 6 h)', [ev('a1', '2027-01-17', 'A', 'gravel', { name: 'Winter Gravel', duration_h: 6 })]],
  ['A race in 15 weeks, long name', [ev('a1', '2027-02-28', 'A', 'gravel', { name: 'Gravel Fondo Schwarzwald Extreme Edition', duration_h: 5 })]],
  ['A run race', [ev('a1', '2026-12-13', 'A', 'run', { name: 'City Half Marathon', duration_h: 1.7 })]],
  ['B race Saturday', [ev('b1', '2026-11-28', 'B', 'road', { name: 'Club Race', duration_h: 2.5 })]],
  ['C race Thursday', [ev('c1', '2026-11-26', 'C', 'tt', { name: 'Club TT', duration_h: 0.67 })]],
  ['B race 8 days before an A race', [ev('b1', '2026-11-28', 'B', 'road', { name: 'Tune-up Race', duration_h: 2 }), ev('a1', '2026-12-06', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })]],
  ['C race the day before an A race', [ev('c1', '2026-11-28', 'C', 'road', { name: 'Crit', duration_h: 1 }), ev('a1', '2026-11-29', 'A', 'road', { name: 'Big Race', duration_h: 3 })]],
  ['A race 3 days ago (recovery)', [ev('a1', '2026-11-20', 'A', 'road', { name: 'Last Race', duration_h: 3 })]],
  ['A race today', [ev('a1', '2026-11-23', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 4 })]],
  ['A race, cold in race week', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 }), { id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'neck' }]],
  ['A race, fever in race week', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 }), { id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'body' }]],
  ['A race, no time on Fri and Sat', [ev('a1', '2026-11-29', 'A', 'road', { name: 'Big Race', duration_h: 3 }),
    { id: 'v1', type: 'avail', created: T0, date: '2026-11-26', minutes: 0 }, { id: 'v2', type: 'avail', created: T0, date: '2026-11-28', minutes: 0 }]],
];
for (const [n, f] of events) for (const t of ['2026-11-23', '2026-11-25', '2026-11-27', '2026-11-29']) scen(`${n} @${t}`, t, fb(...f));

// FTP (B09): every confidence, manual, breakthrough, a test in the plan, heart-rate mode
const info = (o) => ({ ftp: 210.8, raw: 210.8, source: 'auto', confidence: 'high', last_hard: '2026-11-18', age_days: 5, hard_84d: 4, decay_pct: 0, breakthrough: null, ...o });
const FTPS = {
  high: info({}), medium1: info({ confidence: 'medium', age_days: 21, hard_84d: 1 }), medium2: info({ confidence: 'medium', age_days: 30, hard_84d: 2 }),
  low: info({ confidence: 'low', last_hard: '2026-08-10', age_days: 105, hard_84d: 0, decay_pct: 8.8 }),
  manual: info({ source: 'manual', confidence: 'manual' }),
  breakthrough: info({ breakthrough: { date: '2026-11-21', ftp: 218, prior: 210 } }),
};
for (const [k, v] of Object.entries(FTPS)) scen(`FTP ${k}`, '2026-11-23', { ftp_info: v });
scen('FTP low, cold', '2026-11-23', { ftp_info: FTPS.low, ...fb({ id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'neck' }) });
scen('FTP low, heart-rate mode', '2026-11-23', { ftp_info: FTPS.low, modePref: 'hr' });
scen('FTP low, A race in race week', '2026-11-23', { ftp_info: FTPS.low, ...fb(ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })) });
scen('heart-rate mode', '2026-11-23', { modePref: 'hr' });
scen('heart-rate mode, A race this week', '2026-11-25', { modePref: 'hr', ...fb(ev('a1', '2026-11-29', 'A', 'road', { name: 'Big Race', duration_h: 3 })) });

// readiness (B10): red / amber nights, strain signals, low confidence, feelings, illness, no time
const withToday = (patch, day = '2026-11-23') => {
  const c = clone(), last = c.health[c.health.length - 1];
  const rows = c.health.filter(h => h.date < day);
  const base = rows.slice(-1)[0] || last;
  rows.push({ date: day, hrv: base.hrv, rhr: base.rhr, sleep: base.sleep, steps: 5000, ...patch });
  c.health = rows; return c;
};
const addScenario = (name, today, c) => SC.push({ name, today, c });
addScenario('readiness: short night', '2026-11-23', withToday({ sleep: 5.0 }));
addScenario('readiness: HRV far below normal', '2026-11-23', withToday({ hrv: 38, rhr: 58, sleep: 6.0 }));
addScenario('readiness: resting HR up', '2026-11-23', withToday({ rhr: 61 }));
addScenario('readiness: everything low (red)', '2026-11-23', withToday({ hrv: 30, rhr: 64, sleep: 4.5 }));
addScenario('readiness: red on a key day', '2026-11-24', withToday({ hrv: 30, rhr: 64, sleep: 4.5 }, '2026-11-24'));
addScenario('readiness: amber on a key day', '2026-11-24', withToday({ sleep: 5.8 }, '2026-11-24'));
addScenario('readiness: amber on the long ride day', '2026-11-22', withToday({ sleep: 5.8 }, '2026-11-22'));
{ // strain: breathing rate and wrist temperature off together, with a baseline for both
  const c = withToday({ resp: 18.5, temp: 0.9 });
  c.health.forEach((h, i) => { if (h.date < '2026-11-23') { h.resp = 14.5 + (i % 3) * 0.2; h.temp = 0.1 + (i % 4) * 0.05; } });
  addScenario('readiness: strain signals', '2026-11-23', c);
}
addScenario('readiness: low confidence (little data)', '2026-11-23', { ...clone(), health: clone().health.slice(-9) });
{ const c = withToday({ sleep: 5.0 }); c.health = c.health.slice(-12); addScenario('readiness: low confidence, short night', '2026-11-23', c); }
const feel = (v, tags = []) => fb({ id: 'f1', type: 'feel', created: '2026-11-23T06:00:00Z', date: '2026-11-23', value: v, tags });
scen('feel worse', '2026-11-23', feel(2));
scen('feel off with tags', '2026-11-23', feel(3, ['legs', 'stress']));
scen('feel great, fixture readiness', '2026-11-23', feel(5));
scen('feel great, red readiness', '2026-11-23', { ...withToday({ hrv: 30, rhr: 64, sleep: 4.5 }), ...feel(5) });
scen('feel worse on a key day', '2026-11-24', fb({ id: 'f1', type: 'feel', created: '2026-11-24T06:00:00Z', date: '2026-11-24', value: 2, tags: [] }));
for (const v of ['neck', 'body', 'return']) scen(`sick: ${v}`, '2026-11-23', fb({ id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: v }));
scen('no time today', '2026-11-24', fb({ id: 'v1', type: 'avail', created: T0, date: '2026-11-24', minutes: 0 }));
scen('40 minutes on a key day', '2026-11-24', fb({ id: 'v1', type: 'avail', created: T0, date: '2026-11-24', minutes: 40 }));
scen('25 minutes on a key day', '2026-11-24', fb({ id: 'v1', type: 'avail', created: T0, date: '2026-11-24', minutes: 25 }));
scen('core target 0', '2026-11-23', fb({ id: 'k1', type: 'core', created: T0, value: 0 }));

// compliance (B07): synthetic rides on the days before today
const FTP = FIX.ftp;
const series = (segs) => segs.flatMap(([min, f]) => Array.from({ length: Math.round(min * 2) }, (_, i) => Math.round(FTP * f * (1 + 0.01 * Math.sin(i)))));
let nextId = 9000;
const ride = (date, ps, extra = {}) => {
  const mt = ps.length * 30, avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  return { id: nextId++, name: 'Synthetic ride', sport_type: 'Ride', start: date + 'T17:00', date, kind: 'training', dist: 30, mt, et: mt, elev: 0, hr: 140, maxhr: 175,
           avgw: Math.round(avg), np: Math.round(avg * 1.05), if: +(avg * 1.05 / FTP).toFixed(3), vi: 1.05,
           tss: Math.round(mt / 3600 * (avg * 1.05 / FTP) ** 2 * 100), method: 'power', kj: null, ef: null, cad: 88, re: null, trainer: true, z: null, ps, ...extra };
};
const hrRide = (date, min, hr) => ({ ...ride(date, [], {}), ps: undefined, np: null, avgw: null, if: null, vi: null, method: 'hr', mt: min * 60, et: min * 60, hr, tss: 80 });
const base = (...acts) => ({ ...clone(), activities: [...FIX.activities.filter(a => a.date < '2026-11-08'), ...acts] });
{
  const key2 = (f) => series([[15, 0.6], [20, f], [5, 0.5], [20, f], [10, 0.5]]);
  const sc = (n, today, acts, patch = {}) => addScenario(n, today, { ...base(...acts), ...patch });
  sc('rides: key done on power', '2026-11-20', [ride('2026-11-17', key2(0.98)), ride('2026-11-19', series([[60, 0.6]]))]);
  sc('rides: key too easy on power', '2026-11-20', [ride('2026-11-17', series([[75, 0.6]]))]);
  sc('rides: key cut short', '2026-11-20', [ride('2026-11-17', series([[15, 0.6], [20, 0.98], [5, 0.5], [8, 0.98], [10, 0.5]]))]);
  sc('rides: easy day far too hard', '2026-11-20', [ride('2026-11-18', series([[105, 0.88]]))]);
  sc('rides: easy day longer than planned', '2026-11-20', [ride('2026-11-18', series([[200, 0.6]]))]);
  sc('rides: key on summary only, over length', '2026-11-20', [hrRide('2026-11-17', 120, 166)]);
  sc('rides: key on summary only, too easy', '2026-11-20', [hrRide('2026-11-17', 70, 120)]);
  sc('rides: key on summary only, short', '2026-11-20', [hrRide('2026-11-17', 30, 166)]);
  sc('rides: nothing ridden for a week', '2026-11-20', []);
  sc('rides: nothing ridden, later', '2026-11-23', []);
  sc('rides: two weak threshold sessions', '2026-11-20', [ride('2026-11-17', series([[75, 0.65]])), ride('2026-11-18', series([[75, 0.65]]))]);
  sc('rides: today done', '2026-11-19', [ride('2026-11-19', series([[60, 0.6]]))]);
  sc('rides: today done, key', '2026-11-19', [ride('2026-11-19', key2(0.98))]);
  sc('rides: today done, hot easy ride', '2026-11-19', [ride('2026-11-19', series([[105, 0.88]]))]);
  sc('rides: hot easy ride, next day', '2026-11-20', [ride('2026-11-19', series([[105, 0.88]]))]);
  sc('rides: hot easy ride, heart-rate mode', '2026-11-20', [hrRide('2026-11-19', 90, 165)], { modePref: 'hr' });
}
// a grey-zone / hard-heavy / low-mix history (insights) and a trend warning
{
  const c = clone();
  c.health.forEach(h => { if (h.date >= '2026-10-25') { h.hrv *= 0.78; h.rhr += 5; h.sleep -= 0.9; } });
  addScenario('trends: HRV, resting HR and sleep drifting', '2026-11-23', c);
}

// ── checks ────────────────────────────────────────────────────────────────────
const ROUTES = /^(readiness|form|week|fuel|workouts|trends|ftp|day:\d{4}-\d{2}-\d{2}|race:[\w-]+)$/;
const strs = (o, path = '', out = []) => {
  if (typeof o === 'string') out.push([path, o]);
  else if (Array.isArray(o)) o.forEach((v, i) => strs(v, `${path}[${i}]`, out));
  else if (o && typeof o === 'object') for (const k of Object.keys(o)) strs(o[k], `${path}.${k}`, out);
  return out;
};
const nested = (t) => /\([^()]*\(/.test(t);
const MED = /\b(diagnos\w*|illness detected|overtrain\w*|infection|disease|burnout|depress\w*|anxiety)\b/i;
const JARGON = /\b(TSS|CTL|ATL|TSB|ACWR)\b|\bIF\b/;
let count = { models: 0, shorts: 0, comp: 0, why: 0 };
const seen = { levels: new Set(), insightKeys: new Set(), tooeasy: 0, headlines: new Set(), chipsMax: 0 };
const within = (name, path, v, max) => { assert.equal(typeof v, 'string', `${name}: ${path} must be a string, got ${v}`); assert.ok(v.length > 0 && v.length <= max, `${name}: ${path} is ${v.length} > ${max} characters: "${v}"`); count.shorts++; };

for (const { name, today, c } of SC) {
  let m;
  try { m = JSON.parse(E.modelJSON(JSON.stringify(c), today)); } catch (e) { throw new Error(`${name}: ${e.stack}`); }
  count.models++;
  // today
  assert.ok(m.todayCard, `${name}: todayCard missing`); assert.match(m.today, /^\d{4}-\d{2}-\d{2}$/, 'model.today stays the ISO date');
  within(name, 'today.headline', m.todayCard.headline, 40);
  within(name, 'today.reason', m.todayCard.reason, 90);
  assert.ok(Array.isArray(m.todayCard.chips) && m.todayCard.chips.length <= 4, `${name}: chips`);
  m.todayCard.chips.forEach((t, i) => within(name, `today.chips[${i}]`, t, 40));
  seen.chipsMax = Math.max(seen.chipsMax, m.todayCard.chips.length); seen.headlines.add(m.todayCard.headline);
  if (m.todayCard.next) {
    assert.match(m.todayCard.next.weekday, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/, name);
    within(name, 'today.next.title', m.todayCard.next.title, 40);
    assert.ok(typeof m.todayCard.next.sub === 'string' && m.todayCard.next.sub.length <= 60, `${name}: next.sub "${m.todayCard.next.sub}"`); count.shorts++;
    assert.ok(m.todayCard.next.weekday !== m.plan.days.find(d => d.isToday).weekday, `${name}: next is after today`);
  }
  assert.ok(!JARGON.test(m.todayCard.headline), `${name}: no jargon in the headline: ${m.todayCard.headline}`);
  // insights
  assert.ok(Array.isArray(m.insights) && m.insights.length <= 3, `${name}: at most 3 insights`);
  let lastRank = 0; const keys = new Set();
  for (const x of m.insights) {
    assert.ok(['r', 'a'].includes(x.level), `${name}: insight level ${x.level}`);
    const rk = x.level === 'r' ? 0 : 1; assert.ok(rk >= lastRank, `${name}: red before amber`); lastRank = rk;
    assert.ok(!keys.has(x.key), `${name}: duplicate insight ${x.key}`); keys.add(x.key); seen.insightKeys.add(x.key); seen.levels.add(x.level);
    within(name, `insights.${x.key}.title`, x.title, 28); within(name, `insights.${x.key}.text`, x.text, 90);
    assert.match(x.route, ROUTES, `${name}: route ${x.route}`);
  }
  // sessions
  m.plan.days.forEach((d) => {
    if (d.sess) {
      if (d.status === 'today' || d.status === 'future') { within(name, `days.${d.weekday}.sess.why`, d.sess.why, 90); count.why++; }
      else assert.ok(d.sess.why == null, `${name}: no why on past days`);
      if (d.sess.why) {
        assert.ok(!nested(d.sess.why) && !/′/.test(d.sess.why), `${name}: ${d.weekday} why: ${d.sess.why}`);
        assert.ok(!MED.test(d.sess.why), `${name}: medical claim: ${d.sess.why}`);
      }
      // copy bugs: a Z1 recovery spin never says Z2; a card read on its own day never says "tomorrow morning"
      if (d.sess.code === 'REC' && d.sess.adj) assert.ok(!/\bZ2\b/.test(d.sess.adj), `${name}: ${d.weekday} REC adj says Z2: ${d.sess.adj}`);
      if (d.sess.adj) assert.ok(!/tomorrow morning/i.test(d.sess.adj), `${name}: ${d.weekday} adj says tomorrow morning: ${d.sess.adj}`);
    }
    if (d.adj) assert.ok(!/tomorrow morning/i.test(d.adj), name);
  });
  // compliance
  const comps = [m.plan.days.flatMap(d => [d.compliance, ...d.done.map(x => x.compliance)]), (m.compliance ? m.compliance.sessions : []),
                 m.activityWeeks.flatMap(w => w.acts.map(a => a.compliance))].flat().filter(Boolean);
  for (const x of comps) {
    within(name, `compliance.short (${x.status})`, x.short, 60); count.comp++;
    assert.ok(!nested(x.short) && !/′/.test(x.short), `${name}: ${x.short}`);
    assert.ok(!nested(x.line), `${name}: nested brackets in compliance line: ${x.line}`);
    assert.ok(['completed', 'partly', 'missed', 'toohard', 'tooeasy'].includes(x.status), `${name}: status ${x.status}`);
    assert.equal(x.label, { completed: 'Completed', partly: 'Partly done', missed: 'Missed', toohard: 'Too hard', tooeasy: 'Too easy' }[x.status]);
    if (x.status === 'missed') assert.equal(x.id, null, `${name}: "Missed" is only for sessions nobody rode`);
    if (x.status === 'tooeasy') seen.tooeasy++;
    const over = /^(?:Moved from [^.]*\. )?(\d+) of (\d+) min/.exec(x.line);
    if (over) assert.ok(+over[1] <= +over[2], `${name}: over-length wording: ${x.line}`);
    const over2 = /^(?:Moved · )?(\d+) of (\d+) min/.exec(x.short);
    if (over2) assert.ok(+over2[1] <= +over2[2], `${name}: over-length wording: ${x.short}`);
  }
  // ftp, weeks, phase
  if (m.ftpInfo) { within(name, 'ftpInfo.short', m.ftpInfo.short, 40); within(name, 'ftpInfo.shortNote', m.ftpInfo.shortNote, 40); }
  else assert.ok(!c.ftp_info || c.ftp_info.source === 'none', name);
  for (const w of m.weeks) { assert.ok(Array.isArray(w.chips) && w.chips.length <= 4, `${name}: week chips`); w.chips.forEach((t, i) => within(name, `weeks[${w.label}].chips[${i}]`, t, 40)); }
  if (m.phase) within(name, 'phase.short', m.phase.short, 40);
  // copy rules over every new short string, and nested brackets in every sentence the plan writes
  const shorts = [m.todayCard.headline, m.todayCard.reason, ...m.todayCard.chips, ...(m.todayCard.next ? [m.todayCard.next.title, m.todayCard.next.sub] : []),
                  ...m.insights.flatMap(x => [x.title, x.text]), ...m.weeks.flatMap(w => w.chips), ...(m.phase ? [m.phase.short] : []),
                  ...(m.ftpInfo ? [m.ftpInfo.short, m.ftpInfo.shortNote] : [])];
  for (const t of shorts) {
    assert.ok(!/′/.test(t), `${name}: "${t}" uses ′ (write "40 min")`);
    assert.ok(!nested(t), `${name}: nested brackets: ${t}`);
    assert.ok(!/\*\*/.test(t), `${name}: markdown in a short string: ${t}`);
    assert.ok(!MED.test(t), `${name}: medical claim: ${t}`);
  }
  for (const [p, t] of [...strs(m.plan.days.map(d => [d.adj, d.sess && d.sess.adj, d.sess && d.sess.capNote])), ...strs(m.plan.why), ...strs(m.plan.notes), ...strs(m.plan.changes)])
    assert.ok(!nested(t), `${name}: nested brackets in ${p}: ${t}`);
}

// ── specific outputs on the fixture (Fri 20 Nov: amber because of one short night, a Z1 spin before Saturday's threshold) ──
{
  const m = JSON.parse(E.modelJSON(JSON.stringify({ ...FIX, _fmtPin: true }), '2026-11-20'));   // classic formats (variety pinned)
  assert.equal(m.todayCard.headline, 'Easy day: keep it light.');
  assert.equal(m.todayCard.reason, "Sleep was 6 h 24. Spin easy, 90+ rpm, so tomorrow's threshold session lands.");
  assert.deepEqual(m.todayCard.chips.slice(0, 2), ['Power < 116 W', 'HR < 136 bpm']);
  assert.ok(m.todayCard.chips.includes('Last ride too hard · stay under 116 W'));
  assert.deepEqual(m.todayCard.next, { weekday: 'Sat', title: 'Threshold intervals', sub: '1 h 05 · key session' });   // B76: threshold level 3.0 (2 × 15 min)
  const fri = m.plan.days.find(d => d.weekday === 'Fri'), sat = m.plan.days.find(d => d.weekday === 'Sat');
  assert.equal(fri.sess.code, 'REC');
  assert.match(fri.sess.adj, /keep it very easy \(Z1\)/); assert.ok(!/Z2/.test(fri.sess.adj), 'a Z1 spin never says Z2');
  assert.match(fri.sess.adj, /too hard: the intensity factor was 1\.06 while easy rides stay below 0\.80/); assert.ok(!nested(fri.sess.adj));
  assert.match(sat.sess.adj, /that morning\. The plan re-checks/); assert.ok(!/tomorrow/.test(sat.sess.adj));
  assert.equal(sat.sess.why, 'Only if you wake up fresh. We re-check that morning.');
  // the Tue 17 ride was ridden but too easy: "Too easy", not "Missed"
  const tue = m.compliance.sessions.find(r => r.date === '2026-11-17');
  assert.equal(tue.status, 'tooeasy'); assert.equal(tue.label, 'Too easy'); assert.equal(tue.level, 'a');
  assert.equal(tue.short, '45 of 65 min · too easy for threshold');   // B76: that week's threshold step (level as of Monday) was 65 min
  // 82 of 70 min reads "82 min (planned 70)"
  const over = m.compliance.sessions.find(r => /^82 min/.test(r.line));
  assert.ok(over, 'over-length ride'); assert.match(over.line, /^82 min \(planned 57\), ridden as hard work/); assert.equal(over.short, '82 min (planned 57), hard · no power for interval check');
  assert.deepEqual(m.insights.map(x => [x.key, x.level, x.route]), [['mix', 'r', 'form'], ['missed', 'a', 'day:2026-11-17']]);
  assert.equal(m.insights[0].text, '31% of 6 weeks in Z3 (aim for 10%). Keep easy days under 158 W.');
  assert.ok(m.weeks.every(w => Array.isArray(w.chips)));
}
// race, FTP and phase wording
{
  const run = (extra, today) => JSON.parse(E.modelJSON(JSON.stringify({ ...clone(), ...extra }), today));
  const m = run({ ftp_info: info({ confidence: 'medium', age_days: 21, hard_84d: 1 }), ...fb(ev('a1', '2027-02-28', 'A', 'gravel', { name: 'Gravel Fondo Schwarzwald', duration_h: 5 })) }, '2026-11-20');
  assert.equal(m.ftpInfo.short, 'FTP 211 W · medium confidence'); assert.equal(m.ftpInfo.shortNote, '1 hard effort in 12 weeks');
  assert.equal(m.phase.short, 'Base · 15 weeks · Sun 28 Feb');
  const race = run(fb(ev('a1', '2026-11-23', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 4 })), '2026-11-23');
  assert.equal(race.todayCard.headline, 'Race day: Gravel Epic'); assert.equal(race.phase.short, 'Race day');
  const sick = run(fb({ id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'body' }), '2026-11-23');
  assert.equal(sick.todayCard.headline, "Rest: you said you're sick."); assert.ok(!MED.test(sick.todayCard.reason));
  const low = run({ ftp_info: FTPS.low }, '2026-11-23');
  assert.ok(low.insights.some(x => x.key === 'ftp' && x.route === 'ftp' && /A 20 min test is planned on [A-Z][a-z]+day/.test(x.text)), JSON.stringify(low.insights));
  const done = run(base(ride('2026-11-19', series([[60, 0.6]]))), '2026-11-19');
  assert.equal(done.todayCard.headline, 'Done for today');
}
// coverage: the scenarios reach the interesting branches
assert.ok(SC.length >= 120, 'scenarios: ' + SC.length);
assert.ok(seen.tooeasy > 0, 'a too-easy ride occurs');
for (const k of ['mix', 'missed', 'ftp']) assert.ok(seen.insightKeys.has(k), `insight ${k} occurs`);
assert.ok(seen.insightKeys.has('trends') || seen.insightKeys.has('strain'), 'a readiness / trend insight occurs');
assert.ok(seen.headlines.size >= 12, 'headline variety: ' + [...seen.headlines].join(' | '));
console.log(`coach copy ok: ${count.models} scenarios, ${count.shorts} short fields within their limits, ${count.comp} compliance results, ${count.why} session reasons (engine v${E.engineVersion})`);
