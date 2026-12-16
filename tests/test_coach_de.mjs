// German engine texts (B26): model(), seasonWeek(), raceDay() and power() with { lang: 'de' }. SYNTHETIC data only.
// Every string of the output must be German (no English sentence left), structure and identifiers stay as in English,
// English (the default) is unchanged, and terms = plain works on the German text.
//   TZ=Europe/Berlin node tests/test_coach_de.mjs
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
const J = (x) => JSON.parse(JSON.stringify(x));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const fb = (type, value, extra = {}) => ({ id: type + String(value), type, created: T0, value, ...extra });
const ev = (date, sport, h, prio = 'A', name) => ({ id: 'e-' + date + sport, type: 'event', created: T0, date, name: name || `Test ${sport} race`, priority: prio, value: prio, sport, duration_h: h });
const mk = (feedback = [], patch = {}) => { const c = JSON.parse(FIX); c.feedback = [...(c.feedback || []), ...feedback]; return Object.assign(c, patch); };
// B85: synthetic runs (Tue / Thu / Sun) and best efforts for the running and both scenarios
const withRuns = (c) => {
  let id = 900;
  for (let d = c.window_start; d <= '2026-11-22'; d = add(d, 1)) {
    const wd = new Date(d + 'T12:00:00Z').getUTCDay();
    if (![0, 2, 4].includes(wd)) continue;
    const km = wd === 0 ? 14 : 8, p = wd === 4 ? 290 : 330;
    c.activities.push({ id: ++id, name: 'Synthetic run', sport_type: 'Run', start: d + 'T07:00', date: d, kind: 'training', dist: km, mt: km * p, et: km * p,
      elev: 40, hr: wd === 4 ? 165 : 148, maxhr: 175, avgw: null, np: null, if: null, vi: null, tss: 50, method: 'hr', kj: null, ef: null, cad: 170, re: null, trainer: false, z: null });
  }
  c.activities.sort((a, b) => a.start.localeCompare(b.start));
  c.runBest = [['2026-10-20', '10k', 2700], ['2026-11-01', '5k', 1290]];
  return c;
};
const evd = (date, sport, rd, prio = 'A', name) => ({ id: 'e-' + date + sport, type: 'event', created: T0, date, name: name || `Test ${sport} race`, priority: prio, value: prio, sport, race_distance: rd });
const durab = (long, pct) => {
  const rows = [[add(TODAY, -10), 900, 340, 300, null, null]];
  for (let i = 0; i < long; i++) rows.push([add(TODAY, -15 - 7 * i), 2600, 300, 260, Math.round(340 * pct / 100), Math.round(300 * pct / 100)]);
  return { v: 1, days: 180, rows: rows.sort((a, b) => a[0].localeCompare(b[0])) };
};

// ── walking helpers ──
const strings = (v, path, out) => {
  if (typeof v === 'string') out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) strings(v[k], `${path}.${k}`, out);
  return out;
};
const shape = (v) => Array.isArray(v) ? v.map(shape) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).map(k => [k, shape(v[k])])) : typeof v;
const ENGLISH = /\b(the|your|you|and|today|tomorrow|yesterday|with|for|is|are|were|from|this|that|week|weeks|easy|hard|day|days|session|sessions|before|after)\b/i;
// identifiers and user data that stay as they are
const OK_NAME = /^(Synthetic|Test )|^(Ride|Run|VirtualRide|WeightTraining|Workout|Zwift|MyWhoosh)\b/;
const SKIP_PATH = /\.(id|code|key|kind|base|type|status|state|url|route|date|monday|from|to|sport|phase|level|effect|mode|terms|style|rhythm|weekType|confidence|method|chart|basis|eventRole|grade|platform|paceMethod|lthrMethod|paceConfidence|raceDistance|dist|family|venue|source|setting|options|holdBack|lang)(\[\d+\])?$|\.phases\[\d+\]$|\.sheet$/;
let checked = 0, bad = 0;
const noEnglish = (o, label) => {
  for (const [p, s] of strings(J(o), label, [])) {
    if (/\.(name|names)$/.test(p) && OK_NAME.test(s)) continue;
    if (SKIP_PATH.test(p)) continue;
    checked++;
    const rest = s.replace(/Test \w+ race/g, '').replace(/Synthetic [\w ]+/g, '');
    if (ENGLISH.test(rest)) { bad++; if (bad < 25) console.error('English left:', p, '→', s); }
  }
};
// identifier fields must be equal in en and de
const ID_KEYS = new Set(['id', 'key', 'kind', 'code', 'base', 'type', 'date', 'monday', 'from', 'to', 'sport', 'phase', 'level', 'effect', 'mode', 'terms', 'style', 'rhythm', 'route', 'weekType', 'phases', 'sheet', 'confidence', 'method', 'chart', 'basis', 'eventRole', 'grade', 'paceMethod', 'lthrMethod', 'paceConfidence', 'raceDistance', 'dist', 'family', 'venue', 'source', 'setting', 'options']);
const sameIds = (en, de, p = '') => {
  if (Array.isArray(en)) return en.forEach((x, i) => sameIds(x, de[i], `${p}[${i}]`));
  if (en && typeof en === 'object') return Object.keys(en).forEach(k => {
    if (ID_KEYS.has(k) && typeof en[k] === 'string') assert.equal(de[k], en[k], `${p}.${k} changed`);
    else sameIds(en[k], de[k], `${p}.${k}`);
  });
};

// ── scenarios ──
// B86: the score drill-down texts need stages, wake-ups, bed times, daytime heart rate: synthetic nights on top of the fixture
const fullHealth = (c) => {
  c.health = c.health.map((h, i) => ({ ...h, core: 250 + (i % 5) * 4, deep: 70 + (i % 4) * 3, rem: 95 + (i % 3) * 5, awake: 15 + (i % 6) * 6, wakes: 1 + (i % 4),
    onset: -60 + (i % 5) * 12, wake: 420 + (i % 4) * 9, hrday: 70 + (i % 7), rhr: h.rhr || 50, steps: h.steps || 8000 + (i % 9) * 900 }));
  return c;
};
const SCEN = {
  fixture: () => mk(),
  scoresFull: () => fullHealth(mk()),
  plain: () => mk([fb('terms', 'plain')]),
  granfondo: () => mk([ev(add(TODAY, 20), 'granfondo', 5, 'A', 'Test Gran Fondo')]),
  road10: () => mk([ev(add(TODAY, 10), 'road', 3, 'A', 'Test Classic'), ev(add(TODAY, 3), 'road', 1.5, 'C', 'Test Crit')]),
  gravel: () => mk([ev(add(TODAY, 8 * 7 - 1), 'gravel', 6, 'A', 'Test Gravel Epic')], { durab: durab(3, 84) }),
  gravelPeak: () => mk([ev(add(TODAY, 4 * 7 - 1), 'gravel', 6, 'A', 'Test Gravel Epic')], { durab: durab(4, 91) }),
  run: () => mk([ev(add(TODAY, 30), 'run', 2, 'A', 'Test Half')]),
  mtb: () => mk([ev(add(TODAY, 60), 'mtb', 2, 'B', 'Test MTB Cup')]),
  style: () => mk([fb('style', 'polarised'), fb('crunch', 'on'), fb('rhythm', '3+1')]),
  sweet: () => mk([fb('style', 'sweetspot'), fb('rhythm', '2+1')]),
  venueIn: () => mk([{ id: 'venue', type: 'venue', created: T0, venue: { 1: 'indoor', 2: 'indoor', 3: 'indoor', 4: 'indoor', 5: 'indoor', 6: 'indoor', 7: 'indoor' } }]),
  venueOut: () => mk([{ id: 'venue', type: 'venue', created: T0, venue: { 1: 'outdoor', 2: 'outdoor', 3: 'outdoor', 4: 'outdoor', 5: 'outdoor', 6: 'outdoor', 7: 'outdoor' } }]),
  sick: () => mk([{ id: 's', type: 'sick', created: T0, date: TODAY, value: 'body' }]),
  feel: () => mk([{ id: 'f', type: 'feel', created: T0, date: TODAY, value: 2, tags: ['legs', 'stress'] }]),
  running: () => withRuns(mk([fb('sport', 'running')])),
  runHalf: () => withRuns(mk([fb('sport', 'running'), evd(add(TODAY, 40), 'run', 'hm', 'A', 'Test Half'), evd(add(TODAY, 12), 'trail', '10k', 'B', 'Test Trail')])),
  runNew: () => mk([fb('sport', 'running'), { id: 'a', type: 'avail', created: T0, date: add(TODAY, 1), minutes: 30 }]),
  both: () => withRuns(mk([fb('sport', 'both')])),
  bothTri: () => withRuns(mk([fb('sport', 'both'), evd(add(TODAY, 50), 'triathlon', 'olympic', 'A', 'Test Tri'), evd(add(TODAY, 20), 'duathlon', 'sprint', 'B', 'Test Du')])),
  time: () => mk([{ id: 'a', type: 'avail', created: T0, date: TODAY, minutes: 0 }, { id: 'a2', type: 'avail', created: T0, date: add(TODAY, 2), minutes: 45 },
    { id: 'b', type: 'block', created: T0, from: add(TODAY, 3), to: add(TODAY, 9), reason: 'holiday' }, { id: 'h', type: 'hours_week', created: T0, hours: 4 }]),
};
const DAYS = [0, 2, 5, 9, 14, 21, 35].map(i => add('2026-11-16', i));
// B86: readiness reactions, feel check-ins, illness, cut hours, blocked days and race weeks were English in German mode; these scenarios depend on the day
const lowHrv = (c, lvl) => { c.health = c.health.map((h, i, a) => i >= a.length - 3 ? { ...h, hrv: h.hrv * (lvl === 'r' ? 0.55 : 0.78), rhr: (h.rhr || 52) + (lvl === 'r' ? 9 : 5), sleep: Math.max(4, h.sleep - (lvl === 'r' ? 1.8 : 0.8)) } : h); return c; };
const feelOn = (d, value, tags) => ({ id: 'f', type: 'feel', created: T0, date: d, value, ...(tags ? { tags } : {}) });
const SCEN_DAY = {
  red: () => lowHrv(mk(), 'r'),
  amber: () => lowHrv(mk(), 'a'),
  redBoth: () => withRuns(lowHrv(mk([fb('sport', 'both')]), 'r')),
  redRun: () => withRuns(lowHrv(mk([fb('sport', 'running')]), 'r')),
  amberRun: () => withRuns(lowHrv(mk([fb('sport', 'running')]), 'a')),
  feelTags: (d) => mk([feelOn(d, 2, ['legs', 'stress'])]),
  feelOff: (d) => mk([feelOn(d, 1)]),
  feelGreenRed: (d) => lowHrv(mk([feelOn(d, 5)]), 'r'),
  feelRun: (d) => withRuns(mk([fb('sport', 'running'), feelOn(d, 2)])),
  feelBoth: (d) => withRuns(lowHrv(mk([fb('sport', 'both'), feelOn(d, 2)]), 'a')),
  sickDay: (d) => mk([{ id: 's', type: 'sick', created: T0, date: d, value: 'body' }]),
  sickHead: (d) => mk([{ id: 's', type: 'sick', created: T0, date: d, value: 'head' }]),
  hoursCut: () => mk([{ id: 'h', type: 'hours_week', created: T0, hours: 3 }]),
  hoursRun: () => withRuns(mk([fb('sport', 'running'), { id: 'h', type: 'hours_week', created: T0, hours: 2.5 }])),
  blocked: (d) => mk([{ id: 'a', type: 'avail', created: T0, date: d, minutes: 0 }, { id: 'b', type: 'block', created: T0, from: add(d, 1), to: add(d, 5), reason: 'holiday' }]),
  raceWeekRed: (d) => lowHrv(mk([ev(add(d, 4), 'road', 3, 'A', 'Test Classic')]), 'r'),
  raceToday: (d) => lowHrv(mk([ev(d, 'road', 3, 'A', 'Test Classic')]), 'r'),
  raceRun: (d) => withRuns(mk([fb('sport', 'running'), evd(add(d, 5), 'run', 'hm', 'A', 'Test Half')])),
  noHealth: () => mk([], { health: [] }),
  fewHealth: () => mk([], { health: mk().health.slice(-3) }),
};
const DAYS_RX = [2, 4, 5, 6, 9].map(i => add('2026-11-16', i));
for (const [name, f] of Object.entries(SCEN_DAY)) {
  t(`${name} (B86): German output on ${DAYS_RX.length} days, no English left`, () => {
    for (const day of DAYS_RX) {
      const mkc = () => f(day);
      const en = J(E.model(mkc(), day)), de = J(E.model(mkc(), day, { lang: 'de' }));
      assert.deepEqual(shape(de), shape(en), `structure differs (${name} ${day})`);
      sameIds(en, de, 'model');
      noEnglish(de, `model(${name} ${day})`);
      for (const w of (en.season && en.season.weeks || []).slice(0, 2)) { const sw = E.seasonWeek(mkc(), w.monday, day, { lang: 'de' }); if (sw) noEnglish(sw, `seasonWeek(${name} ${day})`); }
      for (const e of mkc().feedback.filter(x => x.type === 'event')) { const rd = E.raceDay(mkc(), e.id, day, { lang: 'de' }); if (rd) noEnglish(rd, `raceDay(${name} ${day})`); }
    }
  });
}
t('variable sentences (B86): who, session name and weekday are translated on their own', () => {
  const S = (x) => E.de.str(x, []);
  assert.equal(S('Readiness is low: easy spin or rest instead of the planned endurance.'), 'Die Bereitschaft ist niedrig: locker ausrollen oder Pause statt der geplanten Einheit (Grundlagenausdauer).');
  assert.equal(S('You said you have heavy legs and are stressed: do the session, but cut the main set by a third and stop if power fades or heart rate runs unusually high.'),
    'Du hast gesagt, dass du schwere Beine hast und gestresst bist: mach die Einheit, kürze aber den Hauptteil um ein Drittel und brich ab, wenn die Leistung nachlässt oder die Herzfrequenz ungewöhnlich hoch ist.');
  assert.equal(S('You feel off and your recovery markers are down: good that today is easy.'), 'Du fühlst dich nicht gut und deine Erholungswerte sind niedrig: gut, dass heute locker ist.');
  assert.equal(S('Readiness is low, so we move the threshold intervals to Sat 28 Nov. Easy spin or rest today.'),
    'Die Bereitschaft ist niedrig, daher verschieben wir die Einheit (Schwellenintervalle) auf Sa 28. Nov. Heute locker ausrollen oder Pause.');
  assert.equal(S('Readiness is low: no good day left for the threshold intervals on its own. Easy spin or rest today.'),
    'Die Bereitschaft ist niedrig: Kein guter Tag mehr für die Einheit (Schwellenintervalle) allein. Heute locker ausrollen oder Pause.');
  assert.ok(/…$/.test(S('You feel great, but recovery signals are down. Keep it easy, and short if your legs feel…')), 'a clipped sentence stays clipped');
  { const mm = E.de.missing().filter(x => !/^[a-z][a-z-]*$/.test(x) && !/Synthetic|Test /.test(x)); if (mm.length) console.log("MISSING", JSON.stringify(mm)); assert.equal(mm.length, 0); }
});

for (const [name, mkc] of Object.entries(SCEN)) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) continue;   // ONLY=venue: just those scenarios
  t(`${name}: German output on ${DAYS.length} days, no English left, structure and identifiers as in English`, () => {
    for (const day of DAYS) {
      const en = J(E.model(mkc(), day)), de = J(E.model(mkc(), day, { lang: 'de' }));
      assert.deepEqual(shape(de), shape(en), `structure differs (${name} ${day})`);
      sameIds(en, de, 'model');
      assert.deepEqual(J(E.model(mkc(), day, { lang: 'en' })), en, `lang en differs from the default (${name} ${day})`);
      assert.deepEqual(J(E.model({ ...mkc(), lang: 'de' }, day)), de, 'c.lang = de equals the option');
      noEnglish(de, `model(${name} ${day})`);
      const wk = en.season && en.season.weeks && en.season.weeks.slice(0, 3);
      for (const w of wk || []) {
        const sw = E.seasonWeek(mkc(), w.monday, day, { lang: 'de' });
        if (sw) { noEnglish(sw, `seasonWeek(${name} ${w.monday})`); sameIds(J(E.seasonWeek(mkc(), w.monday, day)), J(sw), 'week'); }
      }
      for (const e of mkc().feedback.filter(f => f.type === 'event')) {
        const rd = E.raceDay(mkc(), e.id, day, { lang: 'de' });
        if (rd) noEnglish(rd, `raceDay(${name} ${day})`);
      }
    }
  });
}

t('dates, weekdays and numbers are localised', () => {
  const de = J(E.model(mk(), TODAY, { lang: 'de' })), en = J(E.model(mk(), TODAY));
  assert.ok(strings(en, '', []).some(([, s]) => /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.test(s)), 'the English output uses English weekdays');
  assert.ok(!strings(de, '', []).some(([, s]) => /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.test(s)), 'no English weekday left');
  assert.ok(strings(de, '', []).some(([, s]) => /\b(Mo|Di|Mi|Do|Fr|Sa|So) \d+\. (Jan|Feb|Mär|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)\b/.test(s)));
  assert.ok(!strings(de, '', []).some(([p, s]) => /\d\.\d/.test(s) && /text|reason|why|line|sub/.test(p) && !/\d\.\d\.\d/.test(s) && !/https?:/.test(s)), 'German decimal comma');
  assert.equal(E.de.str('Sat 5 Dec', []), 'Sa 5. Dez');
  assert.equal(E.de.str('Week of 30 March', []), 'Woche vom 30. März');
  assert.equal(E.de.str('Sleep was 6 h 30.', []), 'Der Schlaf dauerte 6 h 30.');
  assert.equal(E.de.str('11,243 steps', []), '11.243 Schritte');
});

t('weekday lists and event names inside sentences', () => {
  assert.equal(E.de.str('Fitted to your 5 h: no ride on Wed, Fri and Sun, short key sessions, a shorter long ride.', []),
    'An deine 5 h angepasst: keine Fahrt am Mi, Fr und So, kurze Schlüsseleinheiten, eine kürzere lange Fahrt.');
  assert.equal(E.de.str('Test Classic: pacing, fuel plan and checklist are ready.', ['Test Classic']),
    'Test Classic: Pacing, Verpflegungsplan und Checkliste sind bereit.');
  assert.equal(E.de.str('Rest day.', []), 'Ruhetag.');
});

t('terms = plain in German: no TSS / CTL / ATL / TSB / ACWR / IF left, plain words instead', () => {
  const JARGON = /\b(TSS|CTL|ATL|TSB|ACWR|IF|NP|VI)\b|Intensitätsfaktor/;
  for (const name of ['plain', 'granfondo']) for (const day of DAYS.slice(0, 4)) {
    const c = () => { const x = SCEN[name](); x.feedback.push(fb('terms', 'plain')); return x; };
    const de = J(E.model(c(), day, { lang: 'de' }));
    for (const [p, s] of strings(de, 'model', [])) if (JARGON.test(s)) assert.fail(`${p}: ${s}`);
    assert.deepEqual(shape(de), shape(J(E.model(SCEN[name](), day, { lang: 'de' }))), 'plain keeps the structure');
    assert.ok(de.kpis.some(k => k.label === 'Fitness'));
    noEnglish(de, `plain(${name} ${day})`);
  }
  const ex = J(E.model(mk([fb('terms', 'expert')]), TODAY, { lang: 'de' }));
  assert.ok(strings(ex, '', []).some(([, s]) => /\b(TSS|CTL|TSB|ACWR)\b/.test(s)), 'expert keeps the terms');
  assert.equal(E.plain('Fitness (CTL) 64, Form (TSB) +3, 120 TSS', 'de'), 'Fitness 64, Frische +3, 120 Lastpunkte');
  assert.equal(E.plain('120 TSS'), '120 load points');
});

t('power(): German texts, plain words, English unchanged', () => {
  const D = [5, 60, 300, 1200, 3600];
  const ride = (id, date, p, extra = {}) => ({ id, date, name: `Synthetic ${id}`, sport: 'Ride', indoor: false, kj: 1500, mt: 7200, p, ...extra });
  const shaped = (s5, s60, s300, s1200) => [Math.round(s5 * 75), Math.round(s60 * 75), Math.round(s300 * 75), Math.round(s1200 * 75), Math.round(s1200 * 75 * 0.95)];
  const pj = (acts) => ({ v: 1, generated: TODAY, durations: D, activities: acts, kj_levels: [1000, 2000, 3000], kj_durations: [60, 300, 1200],
    weight: { series: [['2025-01-01', 75]], fallback: null, source: 'health' } });
  const acts = [ride(1, add(TODAY, -3), shaped(12, 7, 4.3, 3.6), { kj: 2600, k: [null, [null, 280, 250], null] }), ride(2, add(TODAY, -20), shaped(11, 6.8, 4.1, 3.5)),
    ride(3, add(TODAY, -40), shaped(10, 6.5, 4, 3.4), { kj: 2400, k: [null, [null, 270, 240], null] }), ride(4, add(TODAY, -60), shaped(11, 6, 3.8, 3.3))];
  const en = J(E.power(pj(acts), { today: TODAY, window: '90d', ftp: 250, compare: 'prev' }));
  for (const terms of ['expert', 'plain']) {
    const de = J(E.power(pj(acts), { today: TODAY, window: '90d', ftp: 250, compare: 'prev', lang: 'de', terms }));
    assert.deepEqual(shape(de), shape(en));
    noEnglish(de, `power(${terms})`);
    assert.ok(/Modellierter FTP|Fahrten/.test(de.text), de.text);
  }
  const none = J(E.power(pj([]), { today: TODAY, lang: 'de' }));
  assert.equal(none.text, 'Keine Fahrten mit Leistung in den letzten 90 Tagen.');
  assert.equal(J(E.power({ ...pj([]), durations: [] }, { today: TODAY, lang: 'de' })).text, 'Noch keine Fahrten mit Leistungsmesser.');
  assert.deepEqual(J(E.power(pj(acts), { today: TODAY, window: '42d', sport: 'road' })), J(E.power(pj(acts), { today: TODAY, window: '42d', sport: 'road', lang: 'en' })));
});

t('JSON entry points take the language as an option', () => {
  const c = JSON.stringify(mk([ev(add(TODAY, 20), 'granfondo', 5, 'A', 'Test Gran Fondo')]));
  const m = JSON.parse(E.modelJSON(c, TODAY, JSON.stringify({ lang: 'de' })));
  assert.equal(m.headline ? typeof m.headline : 'string', 'string');
  assert.deepEqual(JSON.parse(E.modelJSON(c, TODAY)), JSON.parse(E.modelJSON(c, TODAY, '{}')));
  const wk = m.season.weeks[0];
  const sw = JSON.parse(E.seasonWeekJSON(c, wk.monday, TODAY, JSON.stringify({ lang: 'de' })));
  assert.ok(sw && sw.days.length === 7);
  const id = JSON.parse(c).feedback.find(f => f.type === 'event').id;
  const rd = JSON.parse(E.raceDayJSON(c, id, TODAY, JSON.stringify({ lang: 'de' })));
  assert.ok(rd);
  noEnglish(rd, 'raceDayJSON');
});

t('score drill-down (B86): every explain sentence and chart label is German, numbers localised', () => {
  const day = '2026-11-20', en = J(E.model(fullHealth(mk()), day)), de = J(E.model(fullHealth(mk()), day, { lang: 'de' }));
  let seen = 0;
  for (const k of ['sleep', 'strain', 'stress', 'energy']) {
    assert.equal(de.scores[k].history.length, 30);
    assert.deepEqual(de.scores[k].history, en.scores[k].history, 'history rows are numbers and dates: unchanged');
    de.scores[k].drivers.forEach((d, i) => {
      const e = en.scores[k].drivers[i];
      assert.deepEqual(d.plot.keys, e.plot.keys); assert.equal(d.plot.fmt, e.plot.fmt);
      if (e.explain) { seen++; assert.notEqual(d.explain, e.explain, `${k}/${e.name} explain not translated`); }
      d.plot.labels.forEach((l, j) => assert.notEqual(l, e.plot.labels[j] === 'Training' || e.plot.labels[j] === 'Stress' || e.plot.labels[j] === 'Strain' ? 'x' : e.plot.labels[j], `${k} label ${l}`));
      if (e.plot.refLabel) assert.notEqual(d.plot.refLabel, e.plot.refLabel);
    });
  }
  assert.ok(seen >= 8, `${seen} explain sentences covered`);
  assert.match(de.scores.sleep.drivers[0].explain, /Nächten/);
  assert.match(de.scores.sleep.drivers.find(d => d.name === 'Schlafschuld').effect, /^(positive|neutral|negative)$/);
});

t('nothing left untranslated that the table could know', () => {
  const miss = E.de.missing().filter(s => !/Synthetic|Test /.test(s) && !/^[a-z][a-z-]*$/.test(s));      // identifiers (auto, fresh, power-calibrated …) stay as they are
  assert.equal(miss.length, 0, `sentences without a German text: add them to _DE_RAW in coach_engine.js\n${miss.join('\n')}`);
  assert.ok(E.de.table() > 500);
});

console.log(`\n${n} tests, ${checked} strings checked`);
assert.equal(bad, 0, `${bad} English strings in German mode`);
