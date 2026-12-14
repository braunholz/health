// Exercise detail (B99): every exercise of the B18 and B93 libraries has steps, common mistakes and a line figure with at least
// two keyframes, in English and German; the figure is anatomically plausible (bones keep their length in every frame of the
// animation, every limb reaches its target, side views bend the knee forward and the elbow backward, nothing sinks into the
// floor, planted feet stay planted, two-sided moves keep both sides together) and the payload stays small. Synthetic only.
//   TZ=Europe/Berlin node tests/test_coach_exercises.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine, X = E.exercises, LIB = X.lib(), J = X.joints, L = X.len;
const ids = X.ids(), strengthIds = Object.keys(E.strength.library());
const I = Object.fromEntries(J.map((k, i) => [k, i]));
let n = 0;
const fails = new Set();
const ok = (c, m) => { if (!c) fails.add(m.replace(/\(.*\)$/, '').replace(/ \d+:/, ':')); n++; };

// 1. coverage: both libraries, nothing extra
ok(ids.length === strengthIds.length && strengthIds.every(id => ids.includes(id)), `library covers every exercise (${ids.length} vs ${strengthIds.length})`);
ok(E.exercise('nope') === null, 'unknown id → null');

// 2. content
const sentence = s => typeof s === 'string' && s.length > 8 && /[.]$/.test(s) && !/′/.test(s);
for (const id of ids) {
  const D = LIB[id];
  ok(D.st.length >= 3 && D.st.length <= 5, `${id}: 3–5 steps`);
  ok(D.st.every(([en, de]) => sentence(en) && sentence(de) && en !== de), `${id}: every step in English and German`);
  ok(D.mi.length >= 2 && D.mi.length <= 3, `${id}: 2–3 mistakes`);
  ok(D.mi.every(m => m.length === 4 && m.every(s => typeof s === 'string' && s.length > 3 && !/[.]$/.test(s))), `${id}: mistakes have watch out / instead in both languages`);
  ok(D.alt.length === 2 && D.alt.every(s => s.length > 10), `${id}: animation label in both languages`);
  for (const lang of ['en', 'de']) {
    const x = E.exercise(id, { lang });
    ok(x.steps.length === D.st.length && x.mistakes.length === D.mi.length, `${id} ${lang}: steps and mistakes in the output`);
    const rx = lang === 'de' ? /^Achtung: .+ → stattdessen .+\.$/ : /^Watch out: .+ → instead .+\.$/;
    ok(x.mistakes.every(m => rx.test(m)), `${id} ${lang}: mistakes read "${lang === 'de' ? 'Achtung … → stattdessen …' : 'Watch out … → instead …'}"`);
    ok(x.name && x.cue && x.equip && x.alt.startsWith('Animation: '), `${id} ${lang}: name, cue, equipment, label`);
  }
}
// German: everything the detail shows comes from the table or the library (no English left)
for (const id of ids) { const x = E.exercise(id, { lang: 'de', profile: { equip: ['dumbbells', 'band', 'bench', 'kettlebell', 'swissball', 'trx', 'box', 'roller'] } }); x.swaps.forEach(s => ok(s.name && s.equip, `${id}: swap ${s.id} named`)); }
{ const miss = E.de.missing().filter(s => !/^[a-z][a-z-]*$/.test(s)); ok(miss.length === 0, 'German detail has no missing translations: ' + JSON.stringify(miss)); }

// swaps: the session row's list wins; without it the profile's equipment decides (bodyweight only: no dumbbell moves)
{
  const a = E.exercise('goblet_squat', { subs: [{ id: 'bw_squat' }, 'split_squat', 'nope'] });
  ok(JSON.stringify(a.swaps.map(s => s.id)) === '["bw_squat","split_squat"]', 'row swaps kept in order, unknown dropped');
  const b = E.exercise('goblet_squat', {});
  ok(b.swaps.length > 0 && b.swaps.every(s => !LIB[s.id] || !/dumbbells|kettlebell|barbell/.test(E.strength.library()[s.id].req)), 'bodyweight swaps without a profile');
  ok(E.exercise('row_warm', {}).swaps.length === 0, 'warm-up drills have no swaps');
}

// 3. figure
const dist = (f, a, b) => Math.hypot(f.j[2 * I[a]] - f.j[2 * I[b]], f.j[2 * I[a] + 1] - f.j[2 * I[b] + 1]);
const BONES = [['pN', 'kN', L.th, 'kN'], ['kN', 'aN', L.sh, 'kN'], ['pF', 'kF', L.th, 'kF'], ['kF', 'aF', L.sh, 'kF'],
  ['sN', 'eN', L.ua, 'eN'], ['eN', 'hN', L.fa, 'eN'], ['sF', 'eF', L.ua, 'eF'], ['eF', 'hF', L.fa, 'eF'], ['pelvis', 'neck', L.trunk], ['neck', 'head', L.head]];
const cross = (f, a, b, c) => {          // > 0: c lies counter-clockwise of a→b
  const ax = f.j[2 * I[a]], ay = f.j[2 * I[a] + 1], bx = f.j[2 * I[b]] - ax, by = f.j[2 * I[b] + 1] - ay, cx = f.j[2 * I[c]] - ax, cy = f.j[2 * I[c] + 1] - ay;
  return (bx * cy - by * cx) / (Math.hypot(bx, by) || 1);
};
let maxJson = 0, frames = 0;
for (const id of ids) {
  const D = LIB[id], x = E.exercise(id), F = x.figure, side = (D.v || 's') === 's', fl = D.flip ? -1 : 1;
  ok(D.k.length >= 2 && F.frames.length === D.k.length && F.path.length === D.k.length - 1, `${id}: at least two keyframes, one sampled segment per pair`);
  ok(D.k.every(k => k.length >= 12 && k.length <= 16 && k.slice(0, 12).every(v => typeof v === 'number' && isFinite(v))), `${id}: keyframes are complete`);
  const ovKeys = new Set((D.o || []).flatMap(o => Object.keys(o || {})));
  for (const k of ovKeys) ok((D.o || []).length === D.k.length && D.o.every(o => o && o[k]), `${id}: explicit ${k} in every keyframe`);
  // every limb reaches its target in every keyframe (else IK would shorten it silently)
  D.k.forEach((k, i) => { const m = X.pose(id, k, (D.o || [])[i]).miss; for (const [l, d] of Object.entries(m)) ok(d <= 0.05, `${id} keyframe ${i}: ${l} reaches its target (off by ${d.toFixed(2)})`); });
  const all = F.path.flat().concat(F.frames);
  frames += all.length;
  for (const f of all) {
    ok(f.j.length === 2 * J.length && f.j.every(v => isFinite(v)), `${id}: 17 joints`);
    for (const [a, b, len, mid] of BONES) {
      if (mid && ovKeys.has(mid)) continue;                                   // projected turn (clamshell, 90/90, open book …)
      ok(Math.abs(dist(f, a, b) - len) <= 0.25, `${id}: ${a}–${b} stays ${len} (is ${dist(f, a, b).toFixed(2)})`);
    }
    if (side) {
      for (const [p, k, a, key] of [['pN', 'kN', 'aN', 'kN'], ['pF', 'kF', 'aF', 'kF']]) if (!ovKeys.has(key)) ok(cross(f, p, a, k) * fl >= -0.2, `${id}: ${k} bends forward, never backward`);
      for (const [s, e, h, key] of [['sN', 'eN', 'hN', 'eN'], ['sF', 'eF', 'hF', 'eF']]) if (!ovKeys.has(key)) ok(cross(f, s, h, e) * fl <= 0.2, `${id}: ${e} bends the natural way`);
    }
    if (F.view !== 't') {
      for (let i = 1; i < f.j.length; i += 2) ok(f.j[i] >= -0.6, `${id}: ${J[i >> 1]} stays above the floor (${f.j[i]})`);
      ok(f.j[1] - L.hr >= -0.6, `${id}: head above the floor`);
    }
  }
  // planted: an ankle or hand with the same target in every keyframe stays there through the whole animation
  for (const [jn, ix] of [['aN', 4], ['aF', 6]]) {
    const same = D.k.every(k => Math.abs(k[ix] - D.k[0][ix]) < 1e-9 && Math.abs(k[ix + 1] - D.k[0][ix + 1]) < 1e-9);
    if (!same) continue;
    for (const f of F.path.flat()) ok(Math.hypot(f.j[2 * I[jn]] - fl * D.k[0][ix], f.j[2 * I[jn] + 1] - D.k[0][ix + 1]) <= 0.15, `${id}: ${jn} stays planted`);
  }
  // two-sided moves (sides 1, side view, not walking): both legs and both arms move together
  const e = ctx.CoachEngine.strength.library()[id];
  if (side && !e.unilateral && !['farmer_carry', 'dead_bug', 'bird_dog'].includes(id) && ctx.CoachEngine.exercise(id).steps && (LIB[id].sym !== false))
    for (const f of F.frames) for (const [a, b] of [['aN', 'aF'], ['hN', 'hF']]) ok(dist(f, a, b) <= 3.2, `${id}: ${a} and ${b} move together (${dist(f, a, b).toFixed(1)})`);
  ok(F.box[2] > F.box[0] && F.box[3] > F.box[1] && F.rep >= 1200 && F.rep <= 4000, `${id}: bounds and a 1.2–4 s rep`);
  maxJson = Math.max(maxJson, E.exerciseJSON(id, '{"lang":"de"}').length);
}
ok(maxJson < 16000, `one exercise is under 16 kB of JSON (largest ${maxJson})`);
// JSON entry point (iOS) matches the object API
ok(JSON.parse(E.exerciseJSON('plank', '{"lang":"de"}')).name === E.exercise('plank', { lang: 'de' }).name, 'exerciseJSON = exercise');
if (fails.size) { console.error([...fails].join('\n')); assert.fail(`${fails.size} kinds of failure`); }
console.log(`exercise detail: ${ids.length} exercises, ${frames} frames checked, largest ${maxJson} B; ${n} checks passed`);
