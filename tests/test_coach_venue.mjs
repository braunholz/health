// Indoor / outdoor per weekday (B82): history default, explicit setting, key-session wording, long-ride cap, workout files.
// SYNTHETIC data only (the fixture, with its trainer flags rewritten).
//   TZ=Europe/Berlin node tests/test_coach_venue.mjs [--update]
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
const TODAY = '2026-11-23', T0 = '2026-11-20T08:00:00Z';   // a Monday
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const wdOf = (d) => (new Date(d + 'T12:00:00').getDay() + 6) % 7 + 1;
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };
// trainer(a) decides the trainer flag of every ride in the last 8 weeks; `setting` = {weekday: indoor|outdoor|auto}
const run = (trainer = () => false, setting = null, patch = {}) => {
  const c = { ...JSON.parse(FIX), _fmtPin: true, ...patch };   // classic formats: the venue wording of uniform reps (formats: test_coach_variety)
  c.activities = c.activities.map(a => a.kind === 'training' ? { ...a, trainer: !!trainer(a), sport_type: trainer(a) ? 'VirtualRide' : 'Ride' } : a);
  c.feedback = [...(c.feedback || [])];
  if (setting) c.feedback.push({ id: 'venue', type: 'venue', created: T0, venue: setting });
  return JSON.parse(E.modelJSON(JSON.stringify(c), TODAY));
};
const day = (m, wd) => m.plan.days.find(d => wdOf(d.date) === wd);
const keyDays = (m) => m.plan.days.filter(d => d.sess && d.sess.key);
const longDay = (m) => m.plan.days.find(d => d.sess && d.sess.code === 'LONG');

const OUT = run();
t('no rides indoors: every bike day is outdoor, source history or default', () => {
  assert.ok(OUT.week.venue.days.every(v => v.venue === 'outdoor'));
  assert.ok(OUT.week.venue.days.every(v => ['history', 'default'].includes(v.source)));
  assert.ok(OUT.plan.days.filter(d => d.sess && d.sess.minutes).every(d => d.sess.venue === 'outdoor'));
  assert.deepEqual(OUT.week.venue.setting, {});
});

t('history default: a weekday with 3+ rides and half or more on the trainer is indoor', () => {
  const m = run(a => a.date >= '2026-09-28' && wdOf(a.date) === 2);        // every Tuesday ride indoors
  const v = m.week.venue.days[1];
  assert.ok(v.rides >= 3, JSON.stringify(v));
  assert.equal(v.venue, 'indoor'); assert.equal(v.source, 'history');
  assert.match(v.text, /^Indoor: \d+ of your last \d+ rides on this weekday were indoors$/);
  assert.equal(m.week.venue.days[0].venue, 'outdoor');
  const s = day(m, 2).sess;
  if (s && s.minutes) assert.equal(s.venue, 'indoor');
});

t('too few rides on a weekday: outdoor by default', () => {
  const m = run(a => true, null, {});
  const few = m.week.venue.days.filter(v => v.rides < 3);
  assert.ok(few.length > 0 && few.every(v => v.venue === 'outdoor' && v.source === 'default'), JSON.stringify(few));
});

t('explicit setting beats history; auto and bad values are ignored', () => {
  const m = run(() => true, { 2: 'outdoor', 3: 'indoor', 4: 'auto', 5: 'sideways' });
  assert.equal(m.week.venue.days[1].venue, 'outdoor'); assert.equal(m.week.venue.days[1].source, 'setting');
  assert.equal(m.week.venue.days[2].venue, 'indoor'); assert.equal(m.week.venue.days[2].source, 'setting');
  assert.equal(m.week.venue.days[3].source === 'setting', false);
  assert.equal(m.week.venue.days[4].source === 'setting', false);
  assert.deepEqual(m.week.venue.setting, { 2: 'outdoor', 3: 'indoor' });
  assert.match(m.week.venue.days[1].text, /set in your settings/);
});

t('the newest venue entry wins as a whole', () => {
  const c = JSON.parse(FIX);
  c.feedback = [...(c.feedback || []), { id: 'venue', type: 'venue', created: '2026-11-19T08:00:00Z', venue: { 1: 'indoor' } },
                { id: 'venue2', type: 'venue', created: T0, venue: { 2: 'indoor' } }];
  const m = JSON.parse(E.modelJSON(JSON.stringify(c), TODAY));
  assert.deepEqual(m.week.venue.setting, { 2: 'indoor' });
});

const ALLIN = run(() => false, { 1: 'indoor', 2: 'indoor', 3: 'indoor', 4: 'indoor', 5: 'indoor', 6: 'indoor', 7: 'indoor' });
const ALLOUT = run(() => false, { 1: 'outdoor', 2: 'outdoor', 3: 'outdoor', 4: 'outdoor', 5: 'outdoor', 6: 'outdoor', 7: 'outdoor' });

t('key sessions: indoor = ERG wording with exact numbers, outdoor = efforts within a ride on a steady climb or flat road', () => {
  const ki = keyDays(ALLIN), ko = keyDays(ALLOUT);
  assert.ok(ki.length >= 2 && ko.length === ki.length);
  for (const d of ki) { assert.equal(d.sess.venue, 'indoor'); assert.match(d.sess.desc, /Indoors: ERG mode/); assert.doesNotMatch(d.sess.desc, /steady climb or flat road/); }
  for (const d of ko) { assert.equal(d.sess.venue, 'outdoor'); assert.match(d.sess.desc, /Outdoors: /); assert.doesNotMatch(d.sess.desc, /ERG/); }
  const thr = ko.find(d => d.sess.code === 'THR') || ko[0];
  assert.match(thr.sess.desc, /\d+ efforts of .* each on a steady climb or flat road/);
});

t('outdoor targets are about 3 % FTP wider on each side, structure and minutes are unchanged', () => {
  const ftp = JSON.parse(FIX).ftp;
  for (const d of keyDays(ALLOUT)) {
    const a = d.sess, b = keyDays(ALLIN).find(x => x.date === d.date).sess;
    assert.equal(a.minutes, b.minutes); assert.deepEqual(a.struct, b.struct);
    const [alo, ahi] = a.pw.match(/\d+/g).map(Number), [blo, bhi] = b.pw.match(/\d+/g).map(Number);
    assert.ok(Math.abs((blo - alo) - ftp * 0.03) <= 1.01 && Math.abs((ahi - bhi) - ftp * 0.03) <= 1.01, `${a.pw} vs ${b.pw}`);
  }
});

t('sub-minute efforts outdoors keep their set and get the clock-and-rolling-terrain note', () => {
  const c = JSON.parse(FIX);
  const out = E.progression.session(c, 'VO2', 8.5, { venue: 'outdoor', fmt: '3015' }), ind = E.progression.session(c, 'VO2', 8.5, { venue: 'indoor', fmt: '3015' });
  assert.match(out.desc, /30 s at .* time the efforts by the clock/);
  assert.equal(out.dur, ind.dur); assert.deepEqual(out.struct, ind.struct);
  assert.doesNotMatch(out.desc, /efforts of/);
  assert.equal(E.progression.session(c, 'THR', 4.5, { venue: 'outdoor' }).venue, 'outdoor');
  assert.equal(E.progression.session(c, 'REST', 1, { venue: 'outdoor' }).venue, undefined);
});

t('long ride: outdoor on a weekend on auto, indoor only by setting and then at most 2 h 30 with a note', () => {
  const auto = run(() => true);                                    // everything indoors in history
  const l = longDay(auto);
  assert.ok(l, 'a long ride this week');
  assert.ok(wdOf(l.date) >= 6 ? l.sess.venue === 'outdoor' : true);
  const m = run(() => false, { 1: 'indoor', 2: 'indoor', 3: 'indoor', 4: 'indoor', 5: 'indoor', 6: 'indoor', 7: 'indoor' });
  const li = longDay(m);
  assert.equal(li.sess.venue, 'indoor');
  assert.ok(li.sess.minutes <= 150, String(li.sess.minutes));
  assert.match(li.sess.desc, /^Indoors: fan on/);
  const planned = longDay(OUT).sess.minutes;
  if (planned > 150) assert.match(li.sess.desc, /Capped at 2 h 30 indoors/);
  assert.match(longDay(OUT).sess.desc, /^Outdoors\./);
});

t('rest days have no venue; the weather logic leaves indoor rides alone', () => {
  assert.ok(ALLIN.plan.days.filter(d => d.sess && !d.sess.minutes).every(d => !d.sess.venue));
});

t('workout export: venue is reported, outdoor FIT/zwo ranges are wider than indoor', () => {
  const si = keyDays(ALLIN)[0], so = keyDays(ALLOUT).find(d => d.date === si.date);
  const o = { ftp: JSON.parse(FIX).ftp, mode: 'power', date: si.date };
  const xi = E.workout.export(si.sess, o), xo = E.workout.export(so.sess, o);
  assert.equal(xi.venue, 'indoor'); assert.equal(xo.venue, 'outdoor');
  const pi = E.workout.plan(si.sess, o), po = E.workout.plan(so.sess, o);
  const work = p => p.items.flatMap(i => i.repeat ? i.steps : [i]).find(s => s.name === 'Work' || s.name === 'On' || s.name === 'Sweet spot');
  const wi = work(pi), wo = work(po);
  assert.ok(wi && wo);
  assert.ok(wo.pw[0] < wi.pw[0] && wo.pw[1] > wi.pw[1]);
});

t('weather: an indoor-planned endurance ride is not flagged for rain, an outdoor one is', () => {
  const days = {}, mkW = () => {
    const h = { t: Array(24).fill(8), r: Array(24).fill(1.2), p: Array(24).fill(90), w: Array(24).fill(15), g: Array(24).fill(20) };
    const D = {}; for (let i = 0; i < 7; i++) D[add(TODAY, i)] = { tmax: 8, tmin: 8, rain: 17, pop: 90, wind: 15, gust: 20, sunrise: '07:50', sunset: '16:30', dl: 8.7, h };
    return { v: 1, source: 'open-meteo', local_date: TODAY, local_hour: 6, days: D };
  };
  const all = v => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, v]));
  const a = run(() => false, all('indoor'), { weather: mkW() }), b = run(() => false, all('outdoor'), { weather: mkW() });
  const wx = m => m.plan.days.filter(d => d.sess && d.sess.minutes && d.weather && d.weather.alert).length;
  assert.equal(wx(a), 0); assert.ok(wx(b) > 0);
});

t('the setting changes nothing else about load: week target and key codes are the same', () => {
  assert.deepEqual(keyDays(ALLIN).map(d => d.sess.code), keyDays(ALLOUT).map(d => d.sess.code));
  assert.equal(ALLIN.plan.target, ALLOUT.plan.target);
});

// golden: the venue block and the wording of the key sessions, for both venues
const snap = { venueDays: OUT.week.venue.days, indoorKeys: keyDays(ALLIN).map(d => [d.date, d.sess.name, d.sess.pw, d.sess.desc]),
               outdoorKeys: keyDays(ALLOUT).map(d => [d.date, d.sess.name, d.sess.pw, d.sess.desc]),
               indoorLong: longDay(ALLIN).sess.desc, outdoorLong: longDay(ALLOUT).sess.desc };
const gp = here('golden/venue.json');
if (process.argv.includes('--update') || !fs.existsSync(gp)) { fs.writeFileSync(gp, JSON.stringify(snap, null, 1) + '\n'); console.log('golden written'); }
else assert.deepEqual(JSON.parse(fs.readFileSync(gp, 'utf8')), snap, 'golden differs (--update if intended)');
console.log(`coach venue: ${n} tests passed (engine v${E.ENGINE_VERSION || '?'})`);
