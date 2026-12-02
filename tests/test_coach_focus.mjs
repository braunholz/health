// Focus profile and Coach modules (B62–B64): presets, per-module overrides, the terms default, rings per focus.
// Performance (the default) keeps the Coach tab as it was: same module order, everything visible, form ring.
//   TZ=Europe/Berlin node tests/test_coach_focus.mjs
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
const T0 = '2026-11-20';
const plain = (x) => JSON.parse(JSON.stringify(x));
let n = 0;
const fb = (type, created, extra) => ({ id: type, type, created, ...extra });
const mk = (...entries) => { const c = JSON.parse(JSON.stringify(FIX)); c.feedback = [...(c.feedback || []), ...entries]; return c; };
const focus = (v, t = '2026-11-19T10:00:00Z') => fb('focus', t, { value: v });
const ids = (M, vis) => M.layout.filter(m => !vis || m.visible).map(m => m.id);

const CURRENT = ['rings', 'scores', 'chatPrompt', 'today', 'week', 'insights', 'season', 'raceDay', 'loadChart',
                 'fuel', 'ftp', 'rides', 'pastWeeks', 'trends'];

// 1. Default = performance: the current order, everything visible, expert terms, form as ring 3
const D = plain(E.model(mk(), T0));
assert.equal(D.focus, 'performance'); assert.equal(D.terms, 'expert');
assert.deepEqual(ids(D), CURRENT); assert.deepEqual(ids(D, true), CURRENT);
assert.ok(D.layout.every(m => m.preset && typeof m.label === 'string'));
assert.deepEqual(D.rings.map(r => r.id), ['readiness', 'week', 'form']);
assert.equal(D.rings[0].value, D.readiness.score);
assert.equal(D.rings[1].value, D.glance.week.pct);
assert.equal(D.rings[2].value, D.glance.form.tsb);
assert.deepEqual(plain(E.model(mk(focus('performance')), T0)), D, 'explicit performance = default');
for (const r of D.rings) for (const k of ['id', 'label', 'value', 'max', 'caption', 'level']) assert.ok(k in r, `ring ${r.id} has ${k}`);
n += 10;

// 2. Fitness: plain terms by default, scores + week first, no load chart, strain vs target as ring 3
const Fi = plain(E.model(mk(focus('fitness')), T0));
assert.equal(Fi.focus, 'fitness'); assert.equal(Fi.terms, 'plain');
assert.deepEqual(ids(Fi).slice(0, 3), ['rings', 'scores', 'week']);
assert.ok(!ids(Fi, true).includes('loadChart'));
assert.deepEqual([...ids(Fi)].sort(), [...CURRENT].sort(), 'every module is in the layout');
assert.deepEqual(Fi.rings.map(r => r.id), ['readiness', 'week', 'strain']);
assert.equal(Fi.rings[2].value, Fi.scores.strain.score);
assert.doesNotMatch(JSON.stringify(Fi.rings), /\bTSS\b/);
assert.deepEqual(Fi.plan, plain(E.model(mk(fb('terms', '2026-11-18T10:00:00Z', { value: 'plain' })), T0)).plan, 'focus does not change the plan');
n += 9;

// 3. Health: scores first, training modules minimal, sleep + health trend rings
const H = plain(E.model(mk(focus('health')), T0));
assert.equal(H.terms, 'plain');
assert.equal(ids(H)[0], 'scores');
assert.ok(ids(H, true).includes('today') && ids(H, true).includes('week'));
for (const id of ['loadChart', 'ftp', 'pastWeeks', 'season', 'raceDay', 'fuel']) assert.ok(!ids(H, true).includes(id), `health hides ${id}`);
assert.deepEqual(H.rings.map(r => r.id), ['readiness', 'sleep', 'healthTrend']);
assert.equal(H.rings[1].value, H.scores.sleep.score);
const tr = H.rings[2];
assert.ok(tr.value == null || (tr.value >= 0 && tr.value <= 100));
// the 7-day average is the mean of the daily sleep scores
const days = [...Array(7)].map((_, i) => { const d = new Date(T0 + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - i); return d.toISOString().slice(0, 10); });
const sc = days.map(d => E.scores(mk(), d).sleep.score).filter(v => v != null);
if (sc.length >= 3) assert.equal(tr.value, Math.round(sc.reduce((a, b) => a + b, 0) / sc.length));
n += 12;

// 4. Terms: an explicit choice wins over the focus default, in both directions
assert.equal(E.model(mk(focus('fitness'), fb('terms', '2026-11-18T10:00:00Z', { value: 'expert' })), T0).terms, 'expert');
assert.equal(E.model(mk(fb('terms', '2026-11-18T10:00:00Z', { value: 'plain' })), T0).terms, 'plain');
assert.match(JSON.stringify(plain(E.model(mk(focus('fitness')), T0)).kpis), /load ramp|Load ramp/i, 'fitness words the model in plain terms');
assert.deepEqual(plain(E.focus.prefs(mk(focus('health')))), { focus: 'health', terms: 'plain', modules: {} });
n += 4;

// 5. Overrides: per module, newest entry wins as a whole, unknown ids and non-booleans ignored, null resets
const mods = (m, t = '2026-11-19T11:00:00Z') => fb('modules', t, m === null ? { value: null } : { modules: m });
const O = plain(E.model(mk(focus('fitness'), mods({ loadChart: true, fuel: false, bogus: true, today: 'no' })), T0));
const v = Object.fromEntries(O.layout.map(m => [m.id, m]));
assert.equal(v.loadChart.visible, true); assert.equal(v.loadChart.preset, false);
assert.equal(v.fuel.visible, false); assert.equal(v.today.visible, true); assert.ok(!('bogus' in v));
assert.deepEqual(ids(O), ids(Fi), 'overrides keep the preset order');
const newer = plain(E.model(mk(mods({ fuel: false }, '2026-11-19T11:00:00Z'), mods({ ftp: false }, '2026-11-19T12:00:00Z')), T0));
assert.deepEqual(newer.layout.filter(m => !m.visible).map(m => m.id), ['ftp']);
assert.deepEqual(plain(E.model(mk(mods({ fuel: false }), mods(null, '2026-11-19T12:00:00Z')), T0)).layout, D.layout);
n += 7;

// 6. Invalid focus values are ignored; the newest valid one wins
assert.deepEqual(plain(E.model(mk(focus('wellness')), T0)), D);
assert.equal(E.model(mk(focus('health', '2026-11-18T10:00:00Z'), focus('fitness', '2026-11-19T10:00:00Z'), focus('x', '2026-11-19T12:00:00Z')), T0).focus, 'fitness');
n += 2;

// 7. Settings data: three options, each with the modules its preset shows; public layout helper agrees with the model
assert.deepEqual(D.focusOptions.map(o => o.id), ['performance', 'fitness', 'health']);
assert.ok(D.focusOptions.every(o => o.text && o.modules.length > 3));
assert.ok(!D.focusOptions[2].modules.includes('FTP'));
assert.deepEqual(plain(E.focus.layout('health', {})), H.layout);
n += 4;

console.log(`focus ok (${n} checks)`);
