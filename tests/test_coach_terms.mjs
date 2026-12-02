// Plain-language terms (B65): in 'plain' mode no user-facing string of the model, the season weeks or race day
// contains TSS / CTL / ATL / TSB / ACWR / IF / NP / VI; numbers and structure are the same as in expert mode.
//   TZ=Europe/Berlin node tests/test_coach_terms.mjs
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
const JARGON = /\b(TSS|CTL|ATL|TSB|ACWR|IF|NP|VI)\b|intensity factor/;
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const clone = (terms, extra) => {
  const c = JSON.parse(JSON.stringify(FIX));
  if (terms) c.feedback = [...(c.feedback || []), { id: 'terms', type: 'terms', created: '2026-11-19T10:00:00Z', value: terms }];
  return extra ? extra(c) : c;
};
const plain = (x) => JSON.parse(JSON.stringify(x));
function strings(v, path, out) {
  if (typeof v === 'string') out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) strings(v[k], `${path}.${k}`, out);
  return out;
}
const shape = (v) => Array.isArray(v) ? v.map(shape) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).map(k => [k, shape(v[k])])) : typeof v;
const nums = (v) => strings(v, '', []).map(([, s]) => (s.match(/-?\d+(\.\d+)?/g) || []).join(','));

const T0 = '2026-11-20';
const withRace = (c) => { c.events = [{ id: 'r1', name: 'Test Gran Fondo', date: add(T0, 20), priority: 'A', sport: 'granfondo', duration_h: 5 }];
  c.feedback = [...(c.feedback || []), { id: 'ev-r1', type: 'event', created: '2026-11-01T10:00:00Z', date: add(T0, 20), name: 'Test Gran Fondo', priority: 'A', sport: 'granfondo', duration_h: 5 }]; return c; };

let checked = 0, found = 0;
for (const [label, mk] of [['fixture', (t) => clone(t)], ['race', (t) => clone(t, withRace)]]) {
  for (let i = 0; i < 8; i++) {
    const day = add(T0, i * 3);
    const ex = plain(E.model(mk('expert'), day)), pl = plain(E.model(mk('plain'), day));
    // expert is the default: explicit and absent setting give the same model
    assert.deepEqual(ex, plain(E.model(mk(null), day)), `expert differs from default (${label} ${day})`);
    assert.deepEqual(shape(pl), shape(ex), `structure differs in plain mode (${label} ${day})`);
    for (const [p, s] of strings(pl, 'model', [])) { checked++; if (JARGON.test(s)) { found++; console.error('jargon:', p, '→', s); } }
    if (i === 0) {
      assert.ok(strings(ex, '', []).some(([, s]) => JARGON.test(s)), 'expert mode should still use the terms');
      assert.match(pl.sub, /FTP, the power you can hold for about an hour, \d+ W|Heart-rate mode/);
      assert.ok(pl.kpis.some(k => k.label === 'Fitness'));
    }
    const M = E.model(mk('plain'), day);
    const wk = pl.season && pl.season.weeks && pl.season.weeks[0];
    if (wk) { const sw = plain(E.seasonWeek(mk('plain'), wk.monday, day)); for (const [p, s] of strings(sw, 'week', [])) { checked++; if (JARGON.test(s)) { found++; console.error('jargon:', p, '→', s); } } }
    if (label === 'race') {
      const rd = plain(E.raceDay(mk('plain'), 'r1', day)); if (rd) for (const [p, s] of strings(rd, 'raceDay', [])) { checked++; if (JARGON.test(s)) { found++; console.error('jargon:', p, '→', s); } }
    }
  }
}
assert.equal(found, 0, `${found} jargon strings in plain mode`);
// invalid values are ignored
assert.deepEqual(plain(E.model(clone('loud'), T0)), plain(E.model(clone(null), T0)));
console.log(`plain terms ok (${checked} strings checked)`);
