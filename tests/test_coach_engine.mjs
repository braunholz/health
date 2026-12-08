// Coach-engine regression: run coach_engine.js on a fixed, SYNTHETIC coach.json for a fixed day and
// compare the model with the committed golden output.
//   TZ=Europe/Berlin node tests/test_coach_engine.mjs            compare (CI)
//   TZ=Europe/Berlin node tests/test_coach_engine.mjs --update   rewrite the golden after an INTENDED change
// Regenerate the fixture with scripts/synth_data.py + export_static.py --local (see docs/DEVELOPMENT.md).
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const TODAY = '2026-11-20';
const GOLDEN = here('golden/coach_model.json');

if ((process.env.TZ || '') !== 'Europe/Berlin') { console.error('run with TZ=Europe/Berlin'); process.exit(2); }

const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(here('../coach_engine.js'), 'utf8'), ctx);
const E = ctx.CoachEngine;
const coach = JSON.parse(fs.readFileSync(here('fixtures/coach.json'), 'utf8'));
const model = JSON.parse(JSON.stringify(E.model(coach, TODAY)));

// the version marker must exist and be a positive integer (the iOS app checks apiCompat)
assert.ok(Number.isInteger(E.apiCompat) && E.apiCompat >= 1, 'CoachEngine.apiCompat missing');
assert.ok(Number.isInteger(E.engineVersion) && E.engineVersion >= 1, 'CoachEngine.engineVersion missing');
// the string-in/string-out entry point the app uses must give the same result
assert.deepEqual(JSON.parse(E.modelJSON(JSON.stringify(coach), TODAY)), model);

// B25: every week carries the share-card numbers (training only, no health fields, 7 day strip)
for (const w of model.weeks) {
  const sh = w.share;
  assert.ok(sh && sh.days.length === 7, 'week.share missing for ' + w.mon);
  assert.ok(sh.km >= 0 && sh.elev >= 0 && typeof sh.hours === 'string');
  assert.deepEqual(Object.keys(sh).sort(), ['days', 'elev', 'hours', 'km', 'longest', 'rides', 'runs']);
}

if (process.argv.includes('--update')) {
  fs.writeFileSync(GOLDEN, JSON.stringify(model, null, 1) + '\n');
  console.log('golden updated:', GOLDEN);
} else {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  try { assert.deepEqual(model, golden); }
  catch (e) {
    console.error('Coach engine output differs from tests/golden/coach_model.json.\nIf the change is intended: TZ=Europe/Berlin node tests/test_coach_engine.mjs --update, and bump ENGINE_VERSION (and API_COMPAT if the contract broke).');
    console.error(String(e.message).split('\n').slice(0, 30).join('\n'));
    process.exit(1);
  }
  console.log('coach engine matches golden (engine v' + E.engineVersion + ', apiCompat ' + E.apiCompat + ')');
}
