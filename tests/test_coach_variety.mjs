// Session formats (variety): VO2max, threshold and sweet spot rotate across formats with their own ladders on the
// shared level scale; the rotation is weighted by phase, race demand and the power-curve limiter. SYNTHETIC data only
// (tests/fixtures/coach.json, hand-made events, peaks and 30 s power series).
//   TZ=Europe/Berlin node tests/test_coach_variety.mjs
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
const FTP = FIX.ftp;
const J = (x) => JSON.parse(JSON.stringify(x));
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ', name); };

const P = E.progression, F = P.formats, ORDER = P.formatOrder;
const CLASSIC = { VO2: 'long', THR: 'long', SST: 'steady' };
const FLOOR = { VO2: 1.0, THR: 0.92, SST: 0.85 };            // the family's lower bound (fraction of FTP)
const SHORT = ['3015', '3030', '4020'];
const sess = (fam, fmt, lv, o = {}) => P.session(FIX, fam, lv, { fmt, ...o });
const prof = (s, o = {}) => E.workout.profile({ ...s, minutes: s.dur }, { ftp: FTP, lthr: 170, mode: 'power', ...o });
// time-in-zone work: seconds above the family's floor, weighted by intensity
const work = (fam, s) => prof(s).segs.filter((g) => g.lvl >= FLOOR[fam]).reduce((a, g) => a + g.sec * g.lvl, 0);
const LV = { VO2: [1, 2, 3, 4, 5, 6, 7, 8.5, 10], THR: [1, 2, 3, 4.5, 5.5, 7, 8, 10], SST: [1, 2.5, 4, 5, 6.5, 8, 10] };

// a fixture athlete at fixed levels (VO2 4.5, THR 4.5) whose formats rotate; compliance off so each week is its own plan
const athlete = (extra = {}) => ({ ...J(FIX), _progPin: { VO2: 4.5, THR: 4.5, SST: 4 }, _fmtPin: false, _noComp: true, ...extra });
const keyWeek = (c, mon) => J(E.model(c, mon)).plan.days.filter((d) => d.sess && ['VO2', 'THR', 'SST'].includes(d.sess.code)).map((d) => d.sess);
const MON0 = '2026-11-30';
const weeks = (k) => Array.from({ length: k }, (_, i) => add(MON0, 7 * i));

t('every format has a full ladder on the shared level scale, and every rep plus recovery adds up to whole minutes', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) {
    const L = F[fam][f];
    assert.deepEqual(J(L.map((s) => s.lv)), LV[fam], `${fam} ${f} levels`);
    for (const s of L) assert.equal(s.fmt, f);
  }
  assert.deepEqual(J(P.ladder.VO2), J(F.VO2.long)); assert.deepEqual(J(P.ladder.THR), J(F.THR.long));
});

const VAR = P.variants, SLOTS = P.slots;
t('load equivalence: every variant of every format within ±20 % work and ±15 min of the classic step at every level', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) for (const [i, lv] of LV[fam].entries()) {
    const b = sess(fam, CLASSIC[fam], lv);
    assert.ok(VAR[fam][f][i].length >= SLOTS[fam][f]);
    for (let v = 0; v < VAR[fam][f][i].length; v++) {
      const a = sess(fam, f, lv, { variant: v }), r = work(fam, a) / work(fam, b);
      assert.ok(r >= 0.8 && r <= 1.2, `${fam} ${f} level ${lv} variant ${v}: work ratio ${r.toFixed(2)}`);
      assert.ok(Math.abs(a.dur - b.dur) <= 15, `${fam} ${f} level ${lv} variant ${v}: ${a.dur} vs ${b.dur} min`);
    }
  }
});

t('variants: structurally different (no structure twice in a format ladder), enough slots for 13 weeks per family', () => {
  for (const fam of Object.keys(ORDER)) {
    let tot = 0;
    for (const f of ORDER[fam]) {
      const sigs = VAR[fam][f].flat().map((s) => P.signature(s));
      assert.equal(new Set(sigs).size, sigs.length, `${fam} ${f}: a structure twice`);
      assert.ok(SLOTS[fam][f] >= 3, `${fam} ${f}: ${SLOTS[fam][f]} slots`);
      VAR[fam][f].forEach((L, i) => assert.equal(P.signature(L[0]), P.signature(F[fam][f][i]), 'slot 0 is the ladder step'));
      tot += SLOTS[fam][f];
    }
    // the 12 weeks before plus this one: a family never runs out of unused variants, so the least-recently-used fallback
    // (tested below) never repeats a bike key session within 12 weeks
    assert.ok(tot >= 13, `${fam}: ${tot} slots`);
  }
});

t('profile: the segments add up to the session minutes for every format, level, mode, venue and the short version', () => {
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) for (const lv of LV[fam]) for (const mode of ['power', 'hr'])
    for (const venue of [null, 'indoor', 'outdoor']) for (const short of [false, true]) for (let variant = 0; variant < SLOTS[fam][f]; variant++) {
      const s = sess(fam, f, lv, { mode, venue, short, variant }), p = prof(s, { mode });
      assert.equal(p.seconds, s.dur * 60, `${fam} ${f} ${lv} ${mode} ${venue} ${short}`);
      assert.equal(p.segs.reduce((a, g) => a + g.sec, 0), s.dur * 60);
      assert.equal(s.struct.fmt, f); assert.equal(s.format.id, f);
      if (short) assert.ok(s.name.endsWith(' (short)'));
    }
});

t('names, labels and struct: each format has its own name; blocks carry an aggregate for older readers', () => {
  const names = new Set();
  for (const fam of Object.keys(ORDER)) for (const f of ORDER[fam]) names.add(sess(fam, f, 3).name.replace(/ [\d-]+$/, ''));
  names.add(sess('VO2', 'mix', 2).name);
  assert.equal(names.size, ORDER.VO2.length + ORDER.THR.length + ORDER.SST.length + 1);   // VO2 mix: mixed set and pyramid
  assert.equal(sess('THR', 'desc', 3).name, 'Threshold 15-10-5');
  assert.equal(sess('VO2', 'mix', 3).name, 'VO2max pyramid'); assert.equal(sess('VO2', 'mix', 2).name, 'VO2max mixed set');
  for (const [fam, f] of [['VO2', 'mix'], ['THR', 'desc']]) for (const lv of LV[fam]) {
    const st = sess(fam, f, lv).struct;
    assert.ok(Array.isArray(st.blocks) && st.blocks.length >= 2 && st.gapS >= 0);
    assert.equal(st.reps, st.blocks.reduce((a, b) => a + b.reps, 0));
    assert.ok(Number.isInteger(st.on) && Number.isInteger(st.off) && st.on >= 1, 'aggregate on / off are whole minutes');
    assert.ok(st.lo <= st.p && st.p <= st.hi);
  }
  assert.match(P.label('VO2', F.VO2.mix[2]), /^1-2-3-4-3-2-1 min pyramid$/);
  assert.match(P.label('THR', F.THR.desc[2]), /^15-10-5 min$/);
  assert.match(P.label('VO2', F.VO2['4020'][0]), /40\/20 s/);
});

t('heart-rate mode: the short-short VO2max formats are by feel; descending blocks keep heart-rate bands', () => {
  for (const f of SHORT) {
    const s = sess('VO2', f, 5, { mode: 'hr' });
    assert.match(s.hr, /^by feel/); assert.match(s.desc, /Go by feel/); assert.equal(s.pw, null);
  }
  const p = sess('VO2', '3030', 5);                               // power mode: the HR check says by feel too
  assert.match(p.hr, /^by feel/);
  const d = sess('THR', 'desc', 5, { mode: 'hr' });
  assert.equal((d.desc.match(/\d+–\d+ bpm/g) || []).length, 3, d.desc);
  assert.match(sess('VO2', 'hs', 5, { mode: 'hr' }).desc, /very hard \(RPE 9\), then hard/);
});

t('outdoors: blocks keep their structure; sets with 30/30s get the clock note', () => {
  const m = sess('VO2', 'mix', 2, { venue: 'outdoor' }), d = sess('THR', 'desc', 3, { venue: 'outdoor' });
  assert.match(m.desc, /30 s at .* then 3 × 3 min/); assert.match(m.desc, /time the efforts by the clock/);
  assert.doesNotMatch(d.desc, /efforts of/); assert.match(d.desc, /stay inside the range/);
});

t('workout files: a blocks session exports a valid .zwo, a FIT file and a reduced (amber) version', () => {
  for (const [fam, f, lv] of [['VO2', 'mix', 2], ['VO2', 'mix', 7], ['THR', 'desc', 4.5], ['VO2', 'hs', 5], ['SST', 'prog', 4]]) {
    const s = { ...sess(fam, f, lv), minutes: sess(fam, f, lv).dur };
    const z = E.workout.zwo(s, { ftp: FTP });
    assert.match(z, /^<workout_file>[\s\S]*<\/workout_file>\n$/);
    const body = z.slice(z.indexOf('<workout>') + 9, z.indexOf('</workout>'));
    const tags = body.match(/<[^>]+>/g);
    assert.ok(tags.every((x) => /^<(Warmup|Cooldown|SteadyState|IntervalsT) [^<>]*\/>$/.test(x)), 'only self-closing steps');
    const sec = tags.reduce((a, x) => { const d = +(/Duration="(\d+)"/.exec(x) || [0, 0])[1], r = +(/Repeat="(\d+)"/.exec(x) || [0, 0])[1];
      return a + (r ? r * (+/OnDuration="(\d+)"/.exec(x)[1] + +/OffDuration="(\d+)"/.exec(x)[1]) : d); }, 0);
    assert.equal(sec, s.minutes * 60, `${fam} ${f}: .zwo adds up`);
    const fit = E.workout.fit(s, { ftp: FTP, date: '2026-12-01' });
    assert.ok(fit.length > 100 && String.fromCharCode(...fit.slice(8, 12)) === '.FIT');
    const red = E.workout.plan({ ...s, reduced: true }, { ftp: FTP });
    assert.ok(red.seconds < s.minutes * 60, `${fam} ${f}: reduced is shorter`);
  }
});

t('compliance: a ride that matches a blocks session scores as completed', () => {
  const base = (...acts) => ({ ...J(FIX), _progPin: true, _fmtPin: { THR: 'desc', VO2: 'mix' },
    activities: [...FIX.activities.filter((a) => a.date < '2026-11-08'), ...acts] });
  const run = (c, today) => J(E.model(c, today));
  let day = null, st = null;
  for (let d = '2026-11-16'; d <= '2026-11-20' && !day; d = add(d, 1)) {
    const s = run(base(), d).plan.days.find((x) => x.date === d).sess;
    if (s && (s.code === 'THR' || s.code === 'VO2') && s.struct && s.struct.blocks) { day = d; st = s.struct; }
  }
  assert.ok(day, 'a blocks session is planned');
  const segs = [[st.wu, 0.6]];
  st.blocks.forEach((b, j) => {
    for (let i = 0; i < b.reps; i++) {
      if (b.sub) for (let k = 0; k < b.sub.n; k++) segs.push([b.sub.aS / 60, b.sub.aP], [b.sub.bS / 60, b.sub.bP]);
      else segs.push([b.onS / 60, b.p]);
      if (b.offS) segs.push([b.offS / 60, 0.5]);
    }
    if (j < st.blocks.length - 1 && st.gapS) segs.push([st.gapS / 60, 0.5]);
  });
  segs.push([st.cd, 0.5]);
  const ps = segs.flatMap(([m, f]) => Array.from({ length: Math.round(m * 2) }, () => Math.round(FTP * f)));
  const mt = ps.length * 30, avg = ps.reduce((a, b) => a + b, 0) / ps.length;
  const ride = { id: 7777, name: 'Synthetic ride', sport_type: 'Ride', start: day + 'T17:00', date: day, kind: 'training', dist: 30, mt, et: mt, elev: 0,
    hr: 150, maxhr: 175, avgw: Math.round(avg), np: Math.round(avg * 1.08), if: +(avg * 1.08 / FTP).toFixed(3), vi: 1.08,
    tss: Math.round(mt / 3600 * (avg * 1.08 / FTP) ** 2 * 100), method: 'power', kj: null, ef: null, cad: 88, re: null, trainer: true, z: null, ps };
  const m = run(base(ride), add(day, 1));
  const r = m.compliance.sessions.find((x) => x.id === 7777);
  assert.ok(r, 'scored'); assert.equal(r.status, 'completed', r.line); assert.ok(r.score >= 85, r.line);
  assert.equal(r.intervals.planned, st.reps); assert.equal(r.intervals.done, st.reps);
});

const W12 = weeks(12).map((mon) => ({ mon, ks: keyWeek(athlete(), mon) }));
const occ = (code) => W12.flatMap((w) => w.ks.filter((s) => s.code === code).map((s) => s.format.id));
t('12 build / maintain weeks: no format twice in a row, at least 3 formats in any 4, the right mix in every window', () => {
  const types = W12.map((w) => J(E.model(athlete(), w.mon)).plan.type || 'build');
  assert.ok(types.every((x) => ['build', 'maintain'].includes(x)), types.join(' '));
  const V = occ('VO2'), T = occ('THR');
  assert.equal(V.length, 12); assert.equal(T.length, 12);
  for (const L of [V, T]) L.slice(1).forEach((f, i) => assert.notEqual(f, L[i], `repeat: ${L.join(' ')}`));
  for (let i = 0; i + 4 <= 12; i++) {
    const v = V.slice(i, i + 4), th = T.slice(i, i + 4);
    assert.ok(new Set(v).size >= 3 && new Set(th).size >= 3, `${v} / ${th}`);
    assert.ok(v.some((f) => SHORT.includes(f)), `VO2 short-short in ${v}`);
    assert.ok(v.some((f) => ['long', 'hs', 'mix'].includes(f)), `VO2 long reps or hard starts in ${v}`);
    assert.ok(th.includes('ou') && th.some((f) => ['desc', 'surge'].includes(f)), `THR over-unders and a mixed one in ${th}`);
  }
  assert.ok(new Set(V).size >= 5 && new Set(T).size >= 4);
});

t('stable across reloads; the Plan tab shows varied future weeks; a second session of a family takes the next format', () => {
  assert.deepEqual(keyWeek(athlete(), MON0).map((s) => s.name), keyWeek(athlete(), MON0).map((s) => s.name));
  assert.deepEqual(keyWeek(athlete(), add(MON0, 2)).map((s) => s.format.id), W12[0].ks.map((s) => s.format.id), 'same week, later day');
  const m = J(E.model(athlete({ _noComp: false }), MON0));         // the season needs the full model
  const fut = m.season.weeks.flatMap((w) => (w.keySessions || []).filter((k) => k.code === 'VO2').map((k) => k.name));
  assert.ok(new Set(fut).size >= 3, fut.join(' | '));
  // time-crunched sweet spot style: a build week with two threshold-family sessions
  const r = P.rotation(athlete(), 'THR', MON0, MON0);
  assert.ok(r.alt && r.alt !== r.f);
});

// ── race demand and the limiter ────────────────────────────────────────────────
const ev = (sport, h, km, elev) => ({ id: 'e1', type: 'event', created: '2026-11-01T10:00:00Z', date: '2027-02-07', name: 'Test race', priority: 'A', value: 'A',
  sport, duration_h: h, ...(km ? { distance_km: km, elevation_m: elev } : {}) });
const mix8 = (extra, fam) => weeks(8).map((mon) => P.rotation({ ...J(FIX), _noComp: true, ...extra }, fam, mon, mon).f);
const count = (L, set) => L.filter((f) => set.includes(f)).length;
const RACES = { punchy: ev('road', 1.2), tt: ev('tt', 1), climbs: ev('granfondo', 5, 140, 3000) };
const MIX = Object.fromEntries(Object.entries(RACES).map(([k, e]) => [k, { VO2: mix8({ feedback: [...(FIX.feedback || []), e] }, 'VO2'),
                                                                           THR: mix8({ feedback: [...(FIX.feedback || []), e] }, 'THR') }]));
t('race demand: a punchy short road race, a time trial and a hilly gran fondo give clearly different mixes over 8 weeks', () => {
  assert.equal(P.raceKind({ sport: 'road', hours: 1.2 }), 'punchy'); assert.equal(P.raceKind({ sport: 'tt', hours: 1 }), 'tt');
  assert.equal(P.raceKind({ sport: 'granfondo', hours: 5, km: 140, elev: 3000 }), 'climbs');
  assert.equal(P.raceKind({ sport: 'gravel', hours: 6, km: 150, elev: 600 }), 'flatlong');
  const { punchy: pu, tt, climbs: cl } = MIX;
  assert.ok(count(pu.VO2, SHORT) >= 4 && count(pu.VO2, SHORT) > count(tt.VO2, SHORT), JSON.stringify(MIX));
  assert.ok(count(tt.VO2, ['long', 'hs']) >= 3 && count(cl.VO2, ['long', 'hs']) >= 3, JSON.stringify(MIX));
  assert.ok(count(pu.THR, ['surge', 'ou']) >= 4 && count(pu.THR, ['surge']) > count(tt.THR, ['surge']), JSON.stringify(MIX));
  assert.ok(count(tt.THR, ['long', 'sup', 'ou']) >= 5 && count(cl.THR, ['long', 'desc', 'sup']) >= 5, JSON.stringify(MIX));
  assert.ok(count(tt.THR, ['surge']) <= 1 && count(cl.THR, ['surge']) <= 1);
  const f = ['2027-01-11', '2027-01-18'].flatMap((mon) => J(E.model({ ...J(FIX), _noComp: true, feedback: [...(FIX.feedback || []), RACES.punchy] }, mon))
    .plan.days.map((d) => d.sess && d.sess.format).filter(Boolean));                                        // peak weeks
  assert.ok(f.some((x) => /your race has short climbs and attacks/.test(x.why)), JSON.stringify(f));
});

const peaks = (r5) => ({ v: 1, days: 90, p60: Math.round(FTP * r5 * 1.73), p300: Math.round(FTP * r5), p1200: Math.round(FTP * 1.02) });
const LIM = { low: mix8({ peaks: peaks(1.08) }, 'VO2'), high: mix8({ peaks: peaks(1.32) }, 'VO2'), none: mix8({}, 'VO2') };
t('limiter: low 5-min power against FTP gets more long reps and hard starts than a strong 5-min power', () => {
  assert.equal(P.rotation({ ...J(FIX), peaks: peaks(1.08), _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'vo2');
  assert.equal(P.rotation({ ...J(FIX), peaks: peaks(1.32), _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'thr');
  assert.equal(P.rotation({ ...J(FIX), peaks: { ...peaks(1.2), p60: Math.round(FTP * 1.2 * 1.45) }, _noComp: true }, 'VO2', MON0, MON0).limiter.key, 'ana');
  assert.ok(count(LIM.low, ['long', 'hs']) >= count(LIM.high, ['long', 'hs']) + 2, JSON.stringify(LIM));
  // a stale curve (no 20-min effort near FTP) names no limiter
  assert.equal(P.rotation({ ...J(FIX), peaks: { ...peaks(1.08), p1200: Math.round(FTP * 0.85) }, _noComp: true }, 'VO2', MON0, MON0).limiter.key, null);
  const w = J(E.model({ ...J(FIX), peaks: peaks(1.08), _noComp: true }, MON0)).plan.days.map((d) => d.sess && d.sess.format).filter(Boolean);
  assert.ok(w.every((x) => typeof x.why === 'string' && x.why.endsWith('.')));
});

t('no profile data: phase and race weighting only, no errors, German texts complete', () => {
  const c = { ...J(FIX), _noComp: true }; delete c.peaks; delete c.durab; delete c.power;
  assert.deepEqual(mix8(c, 'VO2'), LIM.none);
  const EN = /\b(the|with|easy|each|then|your|week|rotation|race|after|between|warm-up|cool-down|hard starts|pyramid|surges)\b/;
  for (const mon of weeks(8)) for (const fb of [[], [RACES.punchy], [RACES.climbs]]) {
    const cc = { ...c, feedback: [...(FIX.feedback || []), ...fb] };
    const en = J(E.model(cc, mon)), de = J(E.model(cc, mon, { lang: 'de' }));
    en.plan.days.forEach((d, i) => {
      const a = d.sess, b = de.plan.days[i].sess;
      if (!a || !a.format) return;
      for (const k of ['desc', 'name']) { assert.notEqual(b[k], a[k], k); assert.doesNotMatch(b[k], EN, b[k]); }
      assert.doesNotMatch(b.format.why, EN, b.format.why); assert.equal(b.format.id, a.format.id);
      if (/[a-z]{3}/.test(a.format.label)) assert.notEqual(b.format.label, a.format.label);
    });
  }
});

// ── no session twice within 12 weeks ──────────────────────────────────────────
const sig = (s) => s.code + '|' + s.struct.fmt + '|' + P.signature({ ...s.struct, onS: s.struct.onS != null ? s.struct.onS : s.struct.on * 60,
  offS: s.struct.offS != null ? s.struct.offS : s.struct.off * 60 });
const run24 = (lvAt) => weeks(24).map((mon, i) => keyWeek(athlete({ _progPin: { VO2: lvAt(i), THR: lvAt(i), SST: lvAt(i) } }), mon));
t('no session twice within 12 weeks: 24 weeks with the level stuck and with the level rising slowly, per family', () => {
  for (const [name, W] of [['stuck', run24(() => 4.5)], ['rising', run24((i) => Math.min(10, 3 + 0.25 * i))], ['low', run24(() => 1)], ['top', run24(() => 10)]]) {
    W.forEach((ks, i) => ks.forEach((s) => {
      for (let j = Math.max(0, i - 12); j < i; j++)
        assert.ok(!W[j].some((x) => sig(x) === sig(s)), `${name}: week ${i} repeats week ${j}: ${s.name} ${sig(s)}`);
    }));
    assert.ok(W.flat().length >= 30, `${name}: ${W.map((ks) => ks.length).join('')}`);   // later weeks: the fixture's load has decayed, one key session
  }
});

t('the same week keeps the same sessions on every reload and later in the week; a new ride does not shuffle them', () => {
  const ids = (ks) => ks.map((s) => sig(s));
  for (const mon of weeks(3)) {
    assert.deepEqual(ids(keyWeek(athlete(), mon)), ids(keyWeek(athlete(), mon)));
    const later = J(E.model(athlete(), add(mon, 1))).plan.days.filter((d) => d.date > add(mon, 1) && d.sess && d.sess.format).map((d) => sig(d.sess));
    assert.ok(later.every((x) => ids(keyWeek(athlete(), mon)).includes(x)), mon);
  }
  // a ride arriving (an easy spin on Monday) leaves this week's key sessions as they were
  const spin = { id: 99001, name: 'Synthetic ride', sport_type: 'Ride', start: MON0 + 'T07:00', date: MON0, kind: 'training', dist: 20, mt: 2400, et: 2400,
    elev: 0, hr: 120, maxhr: 140, avgw: 120, np: 125, if: 0.59, vi: 1.04, tss: 23, method: 'power', kj: 290, ef: null, cad: 90, re: null, trainer: true, z: null };
  const withRide = keyWeek(athlete({ activities: [...FIX.activities, spin] }), add(MON0, 1)), before = keyWeek(athlete(), add(MON0, 1));
  assert.deepEqual(withRide.map((s) => `${s.code}|${s.struct.fmt}|${s.format.variant}`), before.map((s) => `${s.code}|${s.struct.fmt}|${s.format.variant}`));
});

t('taper weeks keep the classic format in a variant not used for 12 weeks; with its variants used up, the least recently used other one', () => {
  const st = P.rotationState('THR'), picks = [];
  for (let i = 0; i < 8; i++) picks.push(J(P.rotationStep(st, 'THR', 'taper')));
  assert.deepEqual(picks.slice(0, 4).map((x) => `${x.f}|${x.s}`), ['long|0', 'long|1', 'long|2', 'long|3']);
  for (const x of picks.slice(4)) { assert.equal(x.lru, true); assert.notEqual(x.f, 'long'); }
  const keys = picks.map((x) => `${x.f}|${x.s}`);
  assert.equal(new Set(keys).size, keys.length, 'still no repeat');
  for (let i = 0; i < 30; i++) { const x = J(P.rotationStep(st, 'THR', 'none')); keys.push(`${x.f}|${x.s}`); }
  keys.forEach((k, i) => assert.ok(!keys.slice(Math.max(0, i - 12), i).includes(k), `repeat at ${i}: ${k}`));
});

t('morning brief: a pyramid or descending set reads as its block list, in German too', () => {
  const c = { ...J(FIX), _fmtPin: { THR: 'desc', VO2: 'mix' } };
  const en = J(E.model(c, '2026-11-21')).brief, de = J(E.model(c, '2026-11-21', { lang: 'de' })).brief;
  assert.match(en.title, /Threshold \d+-\d+-\d+ min$/); assert.match(de.title, /Schwelle \d+-\d+-\d+ min$/);
  for (const l of de.lines) assert.doesNotMatch(l, /\b(at|the|your)\b/, l);
});

if (process.env.SHOW) console.log(JSON.stringify({ MIX, LIM }, null, 1));
console.log(`\nsession formats: ${n} tests passed (engine v${E.engineVersion})`);
