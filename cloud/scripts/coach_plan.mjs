// Run the shared coach engine on a coach.json (like the iOS app / browser) and print the model.
//   TZ=Europe/Berlin node scripts/coach_plan.mjs <coach_engine.js> <coach.json> [today]
import fs from 'node:fs';
import vm from 'node:vm';
const [eng, cj, today] = process.argv.slice(2);
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(eng, 'utf8'), ctx);
const c = JSON.parse(fs.readFileSync(cj, 'utf8'));
const t = today || new Date().toLocaleDateString('en-CA');
const M = ctx.CoachEngine.model(c, t);
process.stdout.write(JSON.stringify(M));
