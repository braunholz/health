// Coach-engine scenarios for races and events (B08): the synthetic fixture plus event feedback entries.
//   TZ=Europe/Berlin node tests/test_coach_events.mjs            check rules + compare with tests/golden/coach_events.json
//   TZ=Europe/Berlin node tests/test_coach_events.mjs --update   rewrite the golden after an INTENDED change
//   TZ=Europe/Berlin node tests/test_coach_events.mjs --print    print the compact week plans (for PR descriptions)
// The plain golden (tests/test_coach_engine.mjs) stays event-free: without events the plan must not change.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const GOLDEN = here('golden/coach_events.json');
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }

const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const FIX = fs.readFileSync(here('fixtures/coach.json'), 'utf8');
const TODAY = '2026-11-23';                      // a Monday after the export: the whole week is planned
const T0 = '2026-11-20T08:00:00Z';
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: T0, date, name: extra.name || `${prio} ${sport} ${date}`,
  priority: prio, value: prio, sport, ...extra });
const run = (feedback, today = TODAY, patch = {}) => {
  const c = { ...JSON.parse(FIX), ...patch };
  c.feedback = feedback;
  return JSON.parse(E.modelJSON(JSON.stringify(c), today));
};
const days = (m) => Object.fromEntries(m.plan.days.map(d => [d.weekday, d]));
const code = (d) => d.sess ? d.sess.code : '-';
const compact = (m) => ({
  type: m.plan.typeLabel, target: m.plan.target, phase: m.phase ? `${m.phase.label}: ${m.phase.text}` : null,
  days: m.plan.days.map(d => `${d.weekday} ${d.sess ? `${d.sess.code}${d.sess.minutes ? ' ' + d.sess.minutes : ''}${d.sess.short ? ' short' : ''}` : '-'}` +
                             `${d.extra ? ' +core' : ''}${d.eventRole ? ` [${d.eventRole}]` : ''}`),
  notes: m.plan.days.filter(d => (d.sess && d.sess.adj) || d.adj).map(d => `${d.weekday}: ${(d.sess && d.sess.adj) || d.adj}`),
  why: m.plan.why.filter(t => /race|Season|Taper|Peak|Build week|Recovery week|run/i.test(t)),
});

const S = {};
const check = (name, fb, fn, today) => { const m = run(fb, today); fn(m, days(m)); S[name] = compact(m); };

// ── no events: identical to the plain model (also with a deleted event in the feedback) ──
const plain = run([]);
assert.equal(plain.events, undefined); assert.equal(plain.phase, undefined);
assert.deepEqual(run([ev('e1', '2026-11-29', 'A', 'gravel'), { id: 'e1', type: 'event', created: '2026-11-21T08:00:00Z', value: null }]), plain,
  'a deleted event must leave the plan byte-identical');
assert.deepEqual(run([{ ...ev('e1', '2026-11-29', 'A', 'gravel'), value: null }]), plain);

// ── A race in 1 week (this Sunday): race week ──
check('A race this Sunday (gravel, 5 h)', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5, elevation_m: 1800 })], (m, d) => {
  assert.equal(m.plan.type, 'taper'); assert.equal(m.plan.typeLabel, 'Race week');
  assert.equal(m.phase.key, 'raceweek'); assert.equal(m.phase.weeksToRace, 1);
  assert.equal(code(d.Sun), 'RACE'); assert.equal(d.Sun.event.name, 'Gravel Epic');
  assert.equal(code(d.Sat), 'PRE'); assert.equal(code(d.Fri), 'REST'); assert.ok(d.Thu.sess.key && d.Thu.sess.short);
  assert.match(d.Sat.sess.adj, /Saturday is short with a few openers because of Sunday's race/);
  assert.match(d.Wed.sess.adj, /Wednesday is short and easy because of Sunday's race/);
  assert.ok(m.plan.notes.some(n => /Fuelling for Gravel Epic: 80–90 g carbs per hour/.test(n)));
  assert.ok(!d.Sat.extra && !d.Fri.extra && !d.Sun.extra, 'no core right before the race');
  const keys = m.plan.days.filter(x => x.sess && x.sess.key).length;
  assert.ok(keys <= 2, 'at most two short key sessions in race week');
});

// ── A race in 3 weeks: peak ──
check('A race in 3 weeks (road, 3 h)', [ev('a1', '2026-12-13', 'A', 'road', { name: 'Road Classic', distance_km: 100, elevation_m: 900 })], (m, d) => {
  assert.equal(m.phase.key, 'peak'); assert.equal(m.phase.weeksToRace, 3);
  assert.equal(m.plan.type, 'peak');
  const keys = m.plan.days.filter(x => x.sess && x.sess.key).map(x => x.sess.code);
  assert.ok(keys.includes('VO2'), 'road race peak: VO2max');
});

check('A race in 3 weeks (gravel, 5 h): race simulation', [ev('a1', '2026-12-13', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })], (m, d) => {
  assert.equal(m.plan.type, 'peak');
  const L = m.plan.days.find(x => x.sess && x.sess.code === 'LONG');
  assert.ok(L && L.sess.minutes >= 210, 'long ride close to race duration'); assert.match(L.sess.adj, /Race simulation/);
});

// ── A race in 8 weeks: build, gravel emphasis ──
check('A race in 8 weeks (gravel, 6 h)', [ev('a1', '2027-01-17', 'A', 'gravel', { name: 'Winter Gravel', duration_h: 6 })], (m, d) => {
  assert.equal(m.phase.key, 'build'); assert.equal(m.phase.weeksToRace, 8);
  assert.ok(m.plan.why.some(t => /Build|Focus for Winter Gravel|Season: \*\*Build\*\*/.test(t)));
});

// ── A race in 16 weeks: base (plan unchanged apart from the explanation) ──
check('A race in 16 weeks (granfondo)', [ev('a1', '2027-03-14', 'A', 'granfondo', { name: 'Spring Fondo', duration_h: 5 })], (m) => {
  assert.equal(m.phase.key, 'base'); assert.equal(m.phase.weeksToRace, 16);
  assert.deepEqual(m.plan.days.map(code), plain.plan.days.map(code), 'base phase keeps the normal plan');
});

// ── B race on Saturday: mini-taper, opener, recovery ──
check('B race Saturday (road, 2.5 h)', [ev('b1', '2026-11-28', 'B', 'road', { name: 'Club Race', duration_h: 2.5 })], (m, d) => {
  assert.notEqual(m.plan.type, 'taper');
  assert.equal(code(d.Sat), 'RACE'); assert.equal(code(d.Fri), 'PRE'); assert.equal(code(d.Thu), 'END');
  assert.ok(['REC', 'REST', 'END'].includes(code(d.Sun)) && !d.Sun.sess.key);
  assert.ok(!d.Fri.sess.key && !d.Thu.sess.key);
});

// ── C race on Thursday: a hard training day, no taper, no hard day next to it ──
check('C race Thursday (TT, 40 min)', [ev('c1', '2026-11-26', 'C', 'tt', { name: 'Club TT', duration_h: 0.67 })], (m, d) => {
  assert.equal(code(d.Thu), 'RACE'); assert.ok(!d.Wed.sess.key && !d.Fri.sess.key, 'no key next to the C race');
  assert.notEqual(code(d.Wed), 'PRE', 'no opener / taper for a C race');
});

// ── Two events close together ──
check('B race 8 days before an A race', [ev('b1', '2026-11-28', 'B', 'road', { name: 'Tune-up Race', duration_h: 2 }),
                                         ev('a1', '2026-12-06', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })], (m, d) => {
  assert.equal(m.plan.type, 'taper');
  assert.equal(code(d.Sat), 'RACE'); assert.match(d.Sat.sess.adj, /last hard effort of your taper/);
  assert.notEqual(code(d.Fri), 'PRE', 'no own mini-taper inside the A taper');
  const b = m.events.find(e => e.id === 'b1'); assert.equal(b.mode, 'taper');
});
check('C race the day before an A race', [ev('c1', '2026-11-28', 'C', 'road', { name: 'Crit', duration_h: 1 }),
                                          ev('a1', '2026-11-29', 'A', 'road', { name: 'Big Race', duration_h: 3 })], (m, d) => {
  assert.equal(code(d.Sun), 'RACE'); assert.equal(code(d.Sat), 'PRE', 'A wins: the day before stays the opener');
  assert.match(d.Sat.sess.adj, /too close to your A race/);
});

// ── Illness during the taper ──
check('Cold (neck) in race week', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 }),
                                   { id: 'sick-1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'neck' }], (m, d) => {
  assert.equal(m.plan.type, 'recovery', 'illness wins over the taper');
  assert.ok(m.plan.days.every(x => !x.sess || !x.sess.key), 'no intervals while ill');
  assert.equal(code(d.Sun), 'RACE'); assert.match(d.Sun.sess.adj, /only start if they stay above the neck/);
});
check('Fever (body) in race week', [ev('a1', '2026-11-29', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 }),
                                    { id: 'sick-1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'body' }], (m, d) => {
  assert.equal(code(d.Sun), 'REST'); assert.match(d.Sun.sess.adj, /No racing with fever/);
  assert.equal(d.Sun.event.name, 'Gravel Epic');
});

// ── No-time days in race week ──
check('No time Thu + Sat in race week', [ev('a1', '2026-11-29', 'A', 'road', { name: 'Big Race', duration_h: 3 }),
                                         { id: 'avail-2026-11-26', type: 'avail', created: T0, date: '2026-11-26', minutes: 0 },
                                         { id: 'avail-2026-11-28', type: 'avail', created: T0, date: '2026-11-28', minutes: 0 }], (m, d) => {
  assert.equal(code(d.Sat), 'REST'); assert.equal(code(d.Fri), 'PRE', 'opener moves to Friday');
  assert.equal(code(d.Thu), 'REST'); assert.equal(code(d.Sun), 'RACE');
  assert.ok(m.plan.changes.some(t => /Opener moved/.test(t)));
});

// ── After an A race (last Sunday): recovery ──
check('A race last Sunday (gravel, 5 h)', [ev('a1', '2026-11-22', 'A', 'gravel', { name: 'Gravel Epic', duration_h: 5 })], (m, d) => {
  assert.equal(m.plan.type, 'recovery'); assert.equal(m.phase.key, 'recovery');
  assert.equal(code(d.Mon), 'REST'); assert.ok(!d.Tue.sess.key && !d.Wed.sess.key);
  assert.match(m.plan.why.join(' '), /Recovery week\*\* after Gravel Epic/);
});

// ── A run in 8 weeks: heart-rate mode ──
check('A half marathon in 8 weeks (run)', [ev('r1', '2027-01-17', 'A', 'run', { name: 'Half Marathon', distance_km: 21.1 })], (m) => {
  assert.equal(m.mode, 'hr'); assert.match(m.modeNote, /A race is a run/);
  assert.ok(m.plan.days.some(x => x.sess && x.sess.alt && /run/.test(x.sess.alt)));
});

if (process.argv.includes('--print')) {
  for (const [k, v] of Object.entries(S)) {
    console.log(`\n### ${k}\n${v.type} · target ${v.target} TSS${v.phase ? ` · ${v.phase}` : ''}\n${v.days.join(' | ')}`);
    v.notes.forEach(n => console.log('  - ' + n));
  }
}
if (process.argv.includes('--update')) {
  fs.writeFileSync(GOLDEN, JSON.stringify(S, null, 1) + '\n');
  console.log('golden updated:', GOLDEN);
} else if (!process.argv.includes('--print')) {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  try { assert.deepEqual(S, golden); }
  catch (e) {
    console.error('Event scenarios differ from tests/golden/coach_events.json. If intended: TZ=Europe/Berlin node tests/test_coach_events.mjs --update');
    console.error(String(e.message).split('\n').slice(0, 40).join('\n'));
    process.exit(1);
  }
  console.log(`event scenarios OK (${Object.keys(S).length} scenarios)`);
}
