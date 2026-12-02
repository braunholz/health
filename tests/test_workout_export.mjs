// Workout files (B06): the planned session as FIT workout / Zwift .zwo / .mrc, written by coach_engine.js (the same
// code the web dashboard and the iOS app run). The FIT files are decoded with the Worker's decoder (cloud/src/fit)
// to check messages, durations, targets and both CRCs.
//   TZ=Europe/Berlin node tests/test_workout_export.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { decodeFit, fitCrc } from '../cloud/src/fit/decode.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const FIX = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
const FTP = 250, L = 170, DATE = '2026-12-01';
const P = { ftp: FTP, mode: 'power', lthr: L, date: DATE };
const H = { ftp: FTP, mode: 'hr', lthr: L, date: DATE };

const decode = (u8) => decodeFit(Uint8Array.from(u8));
const steps = (d) => d.messages.workout_step;
// repeat steps expanded into the sequence the head unit plays
const play = (d) => {
  const st = steps(d), seq = [], at = [];            // at[i]: where step i starts in the played sequence
  st.forEach((s, i) => {
    at[i] = seq.length;
    if (s.duration_type === 6) {                      // repeat: loop steps duration_value..i-1, target_value times in all
      const body = seq.splice(at[s.duration_value]);
      for (let r = 0; r < s.target_value; r++) seq.push(...body);
    } else seq.push(s);
  });
  return seq;
};
const total = (d) => play(d).reduce((a, s) => a + s.duration_value / 1000, 0);
const rng = (s) => [s.custom_target_value_low, s.custom_target_value_high];

// ── sessions: hand-made, in the shape the engine emits ────────────────────────
const thr = { code: 'THR', name: 'Threshold intervals', minutes: 15 + 3 * (12 + 4) + 7, desc: 'x', struct: { wu: 15, reps: 3, on: 12, off: 4, cd: 7, p: 0.98, lo: 0.95, hi: 1.02 } };
const vo2 = { code: 'VO2', name: 'VO2max intervals', minutes: 15 + 5 * 8 + 10, desc: 'x', struct: { wu: 15, reps: 5, on: 4, off: 4, cd: 10, p: 1.12, lo: 1.06, hi: 1.18 } };
const end = { code: 'END', name: 'Endurance', minutes: 120, desc: 'x' };

test('threshold 3 x 12 (power): structure, duration, watts');
{
  const f = E.workout.fit(thr, P), d = decode(f);
  assert.deepEqual(d.warnings, []);
  assert.equal(d.messages.file_id[0].type, 5);                       // workout
  assert.equal(d.messages.workout[0].sport, 2);                      // cycling
  assert.equal(d.messages.workout[0].wkt_name, 'Threshold intervals 2026-12-01');
  assert.equal(d.messages.workout[0].num_valid_steps, steps(d).length);
  // warm-up, work, recovery, repeat, cool-down
  assert.deepEqual(steps(d).map((s) => s.duration_type), [0, 0, 0, 6, 0]);
  assert.deepEqual(steps(d).map((s) => s.message_index), [0, 1, 2, 3, 4]);
  const rep = steps(d)[3];
  assert.deepEqual([rep.duration_value, rep.target_value], [1, 3]);  // back to step 1, three times
  assert.equal(total(d), thr.minutes * 60);
  const work = steps(d)[1];
  assert.equal(work.duration_value, 12 * 60 * 1000);
  assert.equal(work.target_type, 4);                                 // power
  assert.deepEqual(rng(work), [Math.round(FTP * 0.95) + 1000, Math.round(FTP * 1.02) + 1000]);   // 238–255 W, +1000
  assert.equal(work.intensity, 0); assert.equal(steps(d)[2].intensity, 4); assert.equal(steps(d)[0].intensity, 2); assert.equal(steps(d)[4].intensity, 3);
  assert.deepEqual(play(d).map((s) => s.wkt_step_name).slice(0, 4), ['Warm-up', 'Work', 'Easy', 'Work']);
  // CRCs: header (bytes 0–11) and file
  const dv = new DataView(f.buffer);
  assert.equal(dv.getUint16(12, true), fitCrc(f, 0, 12));
  assert.equal(dv.getUint16(f.length - 2, true), fitCrc(f, 0, f.length - 2));
  assert.equal(dv.getUint32(4, true), f.length - 16);
}
test('VO2 5 x 4: 4 min reps at 106-118 % FTP, hard recoveries at half FTP');
{
  const d = decode(E.workout.fit(vo2, P));
  assert.deepEqual(d.warnings, []);
  assert.equal(total(d), vo2.minutes * 60);
  const [wu, work, rec, rep, cd] = steps(d);
  assert.deepEqual([work.duration_value, rec.duration_value, rep.target_value], [240000, 240000, 5]);
  assert.deepEqual(rng(work), [265 + 1000, 295 + 1000]);
  assert.deepEqual(rng(rec), [Math.round(FTP * 0.45) + 1000, Math.round(FTP * 0.55) + 1000]);
  assert.equal(wu.duration_value, 15 * 60000); assert.equal(cd.duration_value, 10 * 60000);
}
test('endurance 2 h: warm-up, one 1 h 50 steady range, cool-down, no repeat');
{
  const d = decode(E.workout.fit(end, P));
  assert.deepEqual(d.warnings, []);
  assert.deepEqual(steps(d).map((s) => s.duration_value / 60000), [5, 110, 5]);
  assert.ok(!steps(d).some((s) => s.duration_type === 6));
  assert.deepEqual(rng(steps(d)[1]), [Math.round(FTP * 0.62) + 1000, Math.round(FTP * 0.75) + 1000]);
}
test('HR mode: heart-rate targets (bpm + 100), VO2 by feel with a note');
{
  const d = decode(E.workout.fit(thr, H));
  const work = steps(d)[1];
  assert.equal(work.target_type, 1);                                 // heart rate
  assert.deepEqual(rng(work), [Math.round(L * 0.95) + 100, Math.round(L * 1.00) + 100]);   // 162–170 bpm
  assert.equal(steps(d)[0].target_type, 1);
  const v = decode(E.workout.fit(vo2, H));
  assert.equal(steps(v)[1].target_type, 2);                          // open: RPE, HR lags
  assert.match(steps(v)[1].notes, /HR above 170 bpm by the end of each rep/);
  assert.equal(total(v), vo2.minutes * 60);
  // no FTP at all behaves like HR mode
  assert.equal(steps(decode(E.workout.fit(end, { lthr: L, date: DATE })))[1].target_type, 1);
}
test('reduced readiness: two thirds of the reps; FTP test: one open 20 min step');
{
  const d = decode(E.workout.fit(vo2, { ...P, reduced: true }));
  assert.equal(steps(d)[3].target_value, 3);
  assert.equal(total(d), (15 + 3 * 8 + 10) * 60);
  const test = { code: 'THR', name: 'FTP test (20 min)', minutes: 60, test: true, desc: 'x', struct: { wu: 30, reps: 1, on: 20, off: 0, cd: 10, p: 1.0 } };
  const t = decode(E.workout.fit(test, P));
  assert.deepEqual(steps(t).map((s) => s.duration_value / 60000), [30, 20, 10]);
  assert.equal(steps(t)[1].target_type, 2);
  assert.match(E.workout.zwo(test, P), /<FreeRide Duration="1200"/);
}
test('rest days and unknown sessions give nothing');
{
  assert.equal(E.workout.fit({ code: 'REST', name: 'Rest day', minutes: 0 }, P), null);
  assert.equal(E.workout.zwo({ code: 'REST', name: 'Rest day', minutes: 0 }, P), null);
  assert.equal(E.workoutExportJSON(JSON.stringify({ code: 'REST', minutes: 0 }), '{}'), 'null');
}
test('zwo: structure and escaping');
{
  const z = E.workout.zwo({ ...thr, desc: 'a < b & c' }, P);
  assert.match(z, /<Warmup Duration="900" PowerLow="0.50" PowerHigh="0.75"\/>/);
  assert.match(z, /<IntervalsT Repeat="3" OnDuration="720" OffDuration="240" OnPower="0.98" OffPower="0.55"\/>/);
  assert.match(z, /<Cooldown Duration="420" PowerLow="0.70" PowerHigh="0.45"\/>/);
  assert.match(z, /<description>a &lt; b &amp; c<\/description>/);
  assert.equal(E.workout.zwo(thr, H), E.workout.zwo(thr, P), 'zwo is relative to FTP in both modes');
}
test('mrc: minutes and percent of FTP');
{
  const m = E.workout.mrc(end, P).split('\n');
  const data = m.slice(m.indexOf('[COURSE DATA]') + 1, m.indexOf('[END COURSE DATA]'));
  assert.deepEqual(data, ['0.00\t50', '5.00\t75', '5.00\t68', '115.00\t68', '115.00\t70', '120.00\t45']);
}

// ── everything the engine plans, in both modes ────────────────────────────────
test('every planned session of the engine (power and HR mode) encodes and round-trips');
{
  let n = 0;
  const seen = new Set();
  for (const modePref of ['power', 'hr']) {
    for (const today of ['2026-11-16', '2026-11-20', '2026-11-24', '2026-12-02']) {
      const c = { ...FIX, modePref };
      const m = JSON.parse(E.modelJSON(JSON.stringify(c), today));
      for (const day of m.plan.days) {
        const s = day.sess;
        if (!s) continue;
        const o = { ftp: m.ftp, mode: m.mode, lthr: m.lthr, date: day.date, reduced: !!s.reduced };
        const out = JSON.parse(E.workoutExportJSON(JSON.stringify(s), JSON.stringify(o)));
        if (s.code === 'REST') { assert.equal(out, null); continue; }
        const f = Buffer.from(out.fitBase64, 'base64');
        const d = decode(f);
        assert.deepEqual(d.warnings, [], s.code);
        assert.equal(total(d), s.minutes * 60, `${s.code} ${s.minutes} min`);
        assert.equal(out.seconds, s.minutes * 60);
        assert.equal(out.targets, m.mode);
        assert.ok(out.zwo.includes('<workout_file>') && out.mrc.includes('[COURSE DATA]'));
        seen.add(m.mode + ':' + s.code); n++;
      }
    }
  }
  assert.ok(n >= 12, `sessions checked: ${n}`);
  for (const k of ['power:THR', 'hr:THR', 'power:LONG', 'hr:REC']) assert.ok(seen.has(k), `${k} planned: ${[...seen]}`);
}
test('OPEN and PRE sessions add up to their minutes');
{
  for (const [code, minutes] of [['OPEN', 50], ['PRE', 40]]) {
    const s = { code, name: code, minutes, desc: 'x' };
    for (const o of [P, H]) {
      const d = decode(E.workout.fit(s, o));
      assert.deepEqual(d.warnings, []);
      assert.ok(Math.abs(total(d) - minutes * 60) <= 1, `${code} ${total(d)}`);
    }
  }
  const d = decode(E.workout.fit({ code: 'OPEN', name: 'o', minutes: 50 }, P));
  assert.equal(steps(d).filter((s) => s.duration_type === 6)[0].target_value, 3);
}
test('non-ASCII names are cut on a character boundary');
{
  const d = decode(E.workout.fit({ ...end, name: 'Grundlage Äöü ' + 'ß'.repeat(60) }, P));
  assert.deepEqual(d.warnings, []);
  assert.ok(d.messages.workout[0].wkt_name.startsWith('Grundlage Äöü ßßß'));
  assert.ok(!d.messages.workout[0].wkt_name.includes('�'));
}
console.log('workout export ok');

function test(name) { console.log('  ' + name); }
