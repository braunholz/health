import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { decodeFit } from '../src/fit/decode.js';
import { buildActivities } from '../src/fit/activity.js';
const dir = process.argv[2], out = {};
for (const f of fs.readdirSync(dir).sort()) {
  const data = new Uint8Array(fs.readFileSync(path.join(dir, f)));
  const sha = crypto.createHash('sha1').update(data).digest('hex');
  try {
    const acts = await buildActivities(decodeFit(data), f, sha);
    out[f] = acts.map((a) => ({ row: a.row, raw: a.raw, watts: a.watts, np: a.np, efforts: a.efforts, idx: a.session_index }));
  } catch (e) { out[f] = { error: `${e.constructor.name}: ${e.message}` }; }
}
fs.writeFileSync(process.argv[3], JSON.stringify(out));
