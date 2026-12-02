// Build all outputs locally with Node's SQLite on a COPY of strava.db (parity testing).
//   node scripts/local_build.mjs <copy-of-strava.db> <outdir> [nowISO] [sitemap.xml] [track_countries.json]
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { Exporter } from '../src/model/export.js';
import { generateHtml } from '../src/model/html.js';
import { parseSitemap } from '../src/model/workouts.js';

const [dbPath, outDir, nowIso, sitemap, tcJson] = process.argv.slice(2);
const A = new URL('../assets/', import.meta.url).pathname;
const db = new NodeSql(new DatabaseSync(dbPath));
migrate(db);
if (tcJson && fs.existsSync(tcJson)) {
  const tc = JSON.parse(fs.readFileSync(tcJson, 'utf8'));
  for (const [id, v] of Object.entries(tc)) db.run('INSERT OR REPLACE INTO track_countries(id,c,n) VALUES (?,?,?)', Number(id), v.c, v.n);
}
const pages = sitemap && fs.existsSync(sitemap) ? parseSitemap(fs.readFileSync(sitemap, 'utf8')) : [];
const t0 = performance.now();
const ex = new Exporter(db, { now: nowIso ? new Date(nowIso) : new Date(), tz: 'Europe/Berlin', pages,
  geojson: () => fs.readFileSync(A + 'countries.geojson.txt', 'utf8') });
const engine = fs.readFileSync(A + 'coach_engine.js.txt', 'utf8');
const res = ex.build(engine);
const t1 = performance.now();
const html = generateHtml(res.static, { dashboard: fs.readFileSync(A + 'dashboard.html', 'utf8'), engine,
  override: fs.readFileSync(A + 'static_override.html', 'utf8') });
fs.mkdirSync(outDir, { recursive: true });
for (const [n, s] of Object.entries(res.app)) fs.writeFileSync(path.join(outDir, n), s);
fs.writeFileSync(path.join(outDir, 'static.json'), JSON.stringify(res.static));
fs.writeFileSync(path.join(outDir, 'index.html'), html);
console.log(JSON.stringify({ ms: Math.round(t1 - t0), ...res.info }));
