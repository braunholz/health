// Threshold estimate in the coach engine (B09): confidence in the output, breakthrough note, FTP test prompt,
// manual override and race-week rules. SYNTHETIC fixture + hand-made ftp_info objects (load_model.ftp_info_at shape).
//   TZ=Europe/Berlin node tests/test_coach_ftp.mjs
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
const TODAY = '2026-11-23';                                   // a Monday: the whole week is planned
const info = (o) => ({ ftp: 210.8, raw: 210.8, source: 'auto', confidence: 'high', last_hard: '2026-11-18', age_days: 5,
                       hard_84d: 4, decay_pct: 0, breakthrough: null, ...o });
const run = (ftp_info, { feedback = [], patch = {}, today = TODAY } = {}) => {
  const c = { ...JSON.parse(FIX), feedback, ...patch };
  if (ftp_info !== undefined) c.ftp_info = ftp_info;
  return JSON.parse(E.modelJSON(JSON.stringify(c), today));
};
const ev = (id, date, prio, sport, extra = {}) => ({ id, type: 'event', created: '2026-11-20T08:00:00Z', date, name: `${prio} ${sport}`,
  priority: prio, value: prio, sport, ...extra });
const tests = (m) => m.plan.days.filter(d => d.sess && d.sess.test);
const LOW = info({ confidence: 'low', last_hard: '2026-08-10', age_days: 105, hard_84d: 0, decay_pct: 8.8 });

// no ftp_info (older export): nothing changes, no new fields
const plain = run(undefined);
assert.equal(plain.ftpInfo, undefined); assert.equal(tests(plain).length, 0);
assert.ok(!plain.plan.days.some(d => d.sess && 'test' in d.sess));

// stable: high confidence is shown, no test, same plan as without ftp_info
const stable = run(info({}));
assert.equal(stable.ftpInfo.confidence, 'high'); assert.equal(stable.ftpInfo.testSuggested, false);
assert.match(stable.ftpInfo.note, /^Reliable: 4 hard efforts in the last 12 weeks, the latest 5 days ago/);
assert.match(stable.sub, /FTP 211 W \(confidence high\)/);
assert.deepEqual(stable.plan.days.map(d => d.sess && d.sess.code), plain.plan.days.map(d => d.sess && d.sess.code));
assert.equal(tests(stable).length, 0);

// medium
assert.equal(run(info({ confidence: 'medium', age_days: 60, hard_84d: 1 })).ftpInfo.confidence, 'medium');

// detraining gap: low confidence -> exactly one 20-min test replaces the threshold session, with a plain reason
const gap = run(LOW);
assert.equal(gap.ftpInfo.confidence, 'low'); assert.equal(gap.ftpInfo.testSuggested, true);
assert.match(gap.ftpInfo.note, /last hard effort was 3 months ago.*lowered by 8.8%/);
const t = tests(gap);
assert.equal(t.length, 1, 'one test per week');
assert.equal(t[0].sess.key, true); assert.equal(t[0].sess.name, 'FTP test (20 min)'); assert.equal(t[0].sess.code, 'THR');
assert.equal(t[0].sess.minutes, 60); assert.deepEqual(t[0].sess.struct, { wu: 30, reps: 1, on: 20, off: 0, cd: 10, p: 1 });
assert.ok(!t[0].sess.workouts, 'no 2x20 workout suggestions for a test');
assert.match(t[0].sess.desc, /95% of the 20-minute average power/);
assert.match(t[0].sess.adj, /Test day/);
assert.ok(gap.plan.why.some(w => /\*\*FTP test\*\* instead of the threshold intervals: your last hard effort was 3 months ago, so your FTP of 211 W is a guess/.test(w)));
assert.ok(!gap.plan.days.some(d => d.sess && d.sess.name === 'Threshold intervals'), 'the test replaces the threshold session');
assert.ok(gap.plan.days.filter(d => d.sess && d.sess.key).length <= 2);
// the test is not stacked next to another hard day
const idx = gap.plan.days.findIndex(d => d.sess && d.sess.test);
for (const j of [idx - 1, idx + 1]) { const n = gap.plan.days[j]; if (n && n.sess) assert.ok(!['VO2', 'THR', 'SST'].includes(n.sess.code) || n.sess.test, 'no hard neighbour'); }

// breakthrough: note on the plan and in ftpInfo, FTP not questioned
const bt = run(info({ breakthrough: { date: '2026-11-19', ftp: 256.5, prior: 226.1 }, ftp: 256.5, age_days: 4 }), { patch: { ftp: 256.5 } });
assert.match(bt.ftpInfo.breakthrough, /New best effort on .*: FTP raised from 226 to 257 W right away\./);
assert.ok(bt.plan.notes.some(n => /FTP raised from 226 to 257 W/.test(n)));
assert.equal(tests(bt).length, 0);
// an old breakthrough (> 3 weeks) is not announced any more
assert.equal(run(info({ breakthrough: { date: '2026-10-01', ftp: 250, prior: 220 } })).ftpInfo.breakthrough, null);

// manual override: never a test, shown as set by you, even when the numbers look stale
const man = run(info({ source: 'manual', confidence: 'manual', age_days: null, last_hard: null }));
assert.equal(man.ftpInfo.confidence, 'manual'); assert.equal(man.ftpInfo.testSuggested, false);
assert.match(man.ftpInfo.note, /Set by you/); assert.match(man.sub, /\(set manually\)/);
assert.equal(tests(man).length, 0);

// no power / no FTP at all: no test, no ftpInfo
assert.equal(run(info({ source: 'none', ftp: null })).ftpInfo, undefined);

// heart-rate mode: no test (needs a power meter)
const hr = run(LOW, { feedback: [{ id: 'm', type: 'hrmode', created: '2026-11-20T08:00:00Z', value: 'hr' }] });
assert.equal(tests(hr).length, 0); assert.equal(hr.ftpInfo.testSuggested, false);

// race week / taper / race close: low confidence, but no test, with a plain note
const raceWeek = run(LOW, { feedback: [ev('a1', '2026-11-29', 'A', 'gravel', { duration_h: 5 })] });
assert.equal(raceWeek.plan.typeLabel, 'Race week');
assert.equal(tests(raceWeek).length, 0); assert.equal(raceWeek.ftpInfo.testSuggested, false);
assert.ok(raceWeek.plan.notes.some(n => /uncertain, but no test this week \(race week or taper\)/.test(n)));
const taper = run(LOW, { feedback: [ev('a1', '2026-12-04', 'A', 'gravel', { duration_h: 5 })] });
assert.equal(tests(taper).length, 0);
const bRace = run(LOW, { feedback: [ev('b1', '2026-12-06', 'B', 'road', { duration_h: 2 })] });
assert.equal(tests(bRace).length, 0, 'no test within 2 weeks of a B race');
const farRace = run(LOW, { feedback: [ev('a1', '2027-03-20', 'A', 'gravel', { duration_h: 5 })] });
assert.equal(tests(farRace).length, 1, 'a test is fine in base phase months before the race');
// illness this week: no test
const sick = run(LOW, { feedback: [{ id: 's1', type: 'sick', created: '2026-11-23T07:00:00Z', date: '2026-11-23', value: 'neck' }] });
assert.equal(tests(sick).length, 0);

console.log('coach FTP tests OK');
