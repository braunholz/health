// GPX / TCX import (backlog B44) on node:sqlite: tokenizer, parsers, activity mapping, ZIP + activities.csv, gz, dedupe.
//   node --no-warnings --test cloud/tests/        (public samples: bash tests/fetch_track_samples.sh; those checks are skipped without them)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gzipSync, crc32 } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { NodeSql } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { Importer, parseStravaCsv } from '../src/importer.js';
import { saxParse } from '../src/track/xml.js';
import { parseGpx, parseTcx } from '../src/track/parse.js';
import { buildTrackActivity } from '../src/track/activity.js';

const FX = fileURLToPath(new URL('./fixtures/track/', import.meta.url));
const SAMPLES = fileURLToPath(new URL('../../tests/track_samples/', import.meta.url));
const fx = (n) => new Uint8Array(readFileSync(FX + n));
const sample = (n) => new Uint8Array(readFileSync(SAMPLES + n));
const haveSamples = existsSync(SAMPLES + '15.tcx');
const NOW = new Date('2026-11-28T10:00:00Z');
const enc = (s) => new TextEncoder().encode(s);

function harness() {
  const db = new NodeSql(new DatabaseSync(':memory:'));
  migrate(db);
  const athlete = { db, ctx: { storage: { transactionSync: (f) => f() } }, env: {}, kvPut() {} };
  return { db, imp: new Importer(athlete) };
}
async function importFile(imp, name, bytes) {
  const { job } = await imp.upload(name, bytes);
  let guard = 0;
  while (await imp.step(NOW)) if (++guard > 50) throw new Error('import does not finish');
  return imp.status(job);
}
/** stored (uncompressed) ZIP writer: [{name, data}] → bytes */
function zip(files) {
  const parts = [], cd = [];
  let off = 0;
  const u16 = (v) => Uint8Array.of(v & 255, v >> 8), u32 = (v) => Uint8Array.of(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  for (const { name, data } of files) {
    const nm = enc(name), crc = crc32(data);
    const lh = [u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(nm.length), u16(0), nm, data];
    cd.push([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nm]);
    const len = lh.reduce((a, b) => a + b.length, 0);
    parts.push(...lh); off += len;
  }
  const cdStart = off, cdBytes = cd.flat();
  const cdLen = cdBytes.reduce((a, b) => a + b.length, 0);
  parts.push(...cdBytes, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cdLen), u32(cdStart), u16(0));
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}
const build = async (u8, kind, ctx = {}) => {
  const p = kind === 'gpx' ? parseGpx(u8) : parseTcx(u8);
  return Promise.all(p.tracks.map((t, i) => buildTrackActivity(t, { kind, fileName: 'f', fileSha1: 'sha' + i, creator: p.creator, device: p.device,
    truncated: p.truncated, index: i, count: p.tracks.length, ...ctx })));
};
const near = (v, exp, tol, what) => assert.ok(Math.abs(v - exp) <= tol, `${what}: ${v} not within ${tol} of ${exp}`);

// ── tokenizer ───────────────────────────────────────────────────────────────────────────────────────
test('xml: prefixes, entities, CDATA, comments, self-closing, attributes with > inside', () => {
  const ev = [];
  const r = saxParse(enc('<?xml version="1.0"?><!-- c <x> --><!DOCTYPE a [<!ENTITY x "y">]><a:r k="1&gt;0" j=\'2\'><b>x &amp; &#65;&#x42;</b><c/><d><![CDATA[<z>&amp;]]></d><e title="a>b"/></a:r>'), {
    open: (n, a) => ev.push(['o', n, JSON.stringify(a)]), close: (n, t) => ev.push(['c', n, t]),
  });
  assert.equal(r.complete, true);
  assert.deepEqual(ev, [['o', 'r', '{"k":"1>0","j":"2"}'], ['o', 'b', '{}'], ['c', 'b', 'x & AB'], ['o', 'c', '{}'], ['c', 'c', ''],
    ['o', 'd', '{}'], ['c', 'd', '<z>&amp;'], ['o', 'e', '{"title":"a>b"}'], ['c', 'e', ''], ['c', 'r', '']]);
});

test('xml: tags and multi-byte characters split across 1 MB slices, truncated file reports incomplete', () => {
  const pad = 'é'.repeat(200_000);                                  // 2 bytes each: the slice boundary falls inside a character and a tag
  let doc = '<r>';
  for (let i = 0; i < 24; i++) doc += `<v i="${i}">${pad.slice(0, 60_000 + i * 997)}</v>`;
  const full = enc(doc + '</r>');
  assert.ok(full.length > 2 * (1 << 20));
  const seen = [];
  const r = saxParse(full, { close: (n, t) => { if (n === 'v') seen.push(t.length); } });
  assert.equal(r.complete, true);
  assert.deepEqual(seen, Array.from({ length: 24 }, (_, i) => 60_000 + i * 997));
  const cut = saxParse(full.subarray(0, full.length - 30_000), { close() {} });
  assert.equal(cut.complete, false);
  assert.throws(() => saxParse(enc('not xml at all'), {}), /not an XML/);
});

// ── parsers + mapping on committed fixtures ─────────────────────────────────────────────────────────
test('GPX Strava-style outdoor ride: power meter, standstill jitter and an auto-pause are handled', async () => {
  const [a] = await build(fx('strava_ride.gpx'), 'gpx');
  const r = a.row;
  assert.equal(r.name, 'Morning Ride & Coffee');
  assert.equal(r.sport_type, 'Ride'); assert.equal(r.trainer, 0);
  assert.equal(r.start_date, '2024-06-01T07:00:00Z');
  assert.equal(r.start_date_local, '2024-06-01T09:00:00Z');         // Europe/Berlin (CEST) default zone
  near(r.elapsed_time, 1221, 3, 'elapsed');
  near(r.moving_time, 1000, 15, 'moving time (120 s pause and 100 s standstill excluded)');
  near(r.distance, 7600, 60, 'distance (GPS jitter at the standstill adds nothing)');
  near(r.total_elevation_gain, 60, 6, 'elevation gain (0.8 m noise smoothed)');
  assert.ok(r.average_heartrate > 140 && r.max_heartrate <= 200);
  assert.equal(r.average_cadence, 88);
  assert.equal(a.raw.device_watts, true);
  near(r.average_watts, 163, 8, 'avg power incl. zeros'); assert.equal(r.max_watts, 220);
  assert.ok(r.weighted_avg_watts > r.average_watts && a.np === r.weighted_avg_watts);
  assert.ok(a.watts.length > 1000 && a.efforts[5] >= a.efforts[60] && a.efforts[60] >= a.efforts[300]);
  assert.equal(a.raw.average_temp, 17);
  assert.equal(a.raw.source, 'gpx');
  assert.ok(a.raw.map.summary_polyline.length > 100 && a.raw.start_latlng[0] > 48.8);
  assert.ok(a.row.id < 0 && Number.isSafeInteger(a.row.id));
});

test('GPX Zwift ride exported by Strava: VirtualRide, trainer, power not flagged as device power', async () => {
  const [a] = await build(fx('zwift_ride.gpx'), 'gpx');
  assert.equal(a.row.sport_type, 'VirtualRide'); assert.equal(a.row.trainer, 1);
  assert.equal(a.raw.device_watts, false); assert.equal(a.raw.file_import.power_virtual, true);
  near(a.row.average_watts, 210, 12, 'avg power'); assert.ok(a.np > 200); assert.ok(a.watts.length >= 590);
  near(a.row.distance, 5400, 80, 'distance');
});

test('TCX run: lap summary, trackpoint distance, HR, run cadence, device name', async () => {
  const [a] = await build(fx('garmin_run.tcx'), 'tcx');
  assert.equal(a.row.sport_type, 'Run'); assert.equal(a.row.distance, 1800);
  near(a.row.moving_time, 596, 6, 'moving'); near(a.row.elapsed_time, 595, 6, 'elapsed');
  assert.equal(a.row.average_heartrate, 155); assert.equal(a.row.max_heartrate, 160); assert.equal(a.row.average_cadence, 86);
  assert.equal(a.row.calories, 120); assert.equal(a.row.max_speed, 3.4);
  assert.equal(a.raw.device_name, 'Forerunner 245'); assert.equal(a.raw.device_watts, false); assert.equal(a.watts.length, 0);
  assert.equal(a.row.start_date, '2024-06-03T05:45:00Z');
});

test('TCX indoor ride without positions: Watts + Cadence + distance from two laps', async () => {
  const [a] = await build(fx('trainer_ride.tcx'), 'tcx');
  assert.equal(a.row.sport_type, 'Ride'); assert.equal(a.row.distance, 8100);
  assert.equal(a.raw.device_watts, true); near(a.row.average_watts, 225, 12, 'avg power'); assert.equal(a.row.average_cadence, 92);
  assert.deepEqual(a.raw.map, {}); assert.deepEqual(a.raw.start_latlng, []);
  near(a.row.moving_time, 896, 6, 'moving');
});

test('route without timestamps is skipped, truncated file imports what is readable, bad XML fails', async () => {
  assert.throws(() => parseGpx(enc('<gpx><wpt lat="1" lon="2"/></gpx>')), /no track points/);
  const { imp } = harness();
  const r1 = await importFile(imp, 'route.gpx', fx('route_no_times.gpx'));
  assert.deepEqual(r1.results.map((x) => x.action), ['skipped']); assert.match(r1.results[0].reason, /no timestamps/);
  const whole = fx('strava_ride.gpx');
  const r2 = await importFile(imp, 'cut.gpx', whole.subarray(0, Math.floor(whole.length * 0.6)));
  assert.equal(r2.results[0].action, 'inserted');
  const row = imp.db.one('SELECT raw_json, elapsed_time FROM activities');
  assert.equal(JSON.parse(row.raw_json).file_import.truncated, true);
  assert.ok(row.elapsed_time > 400 && row.elapsed_time < 1100);
  const r3 = await importFile(imp, 'bad.tcx', enc('this is not xml'));
  assert.equal(r3.results[0].action, 'failed');
  const r4 = await importFile(imp, 'short.gpx', enc('<gpx><trk><trkseg><trkpt lat="1" lon="1"><time>2024-01-01T00:00:00Z</time></trkpt><trkpt lat="1.0001" lon="1"><time>2024-01-01T00:00:20Z</time></trkpt></trkseg></trk></gpx>'));
  assert.equal(r4.results[0].action, 'failed'); assert.match(r4.results[0].error, /shorter than 60 s/);
});

// ── importer: files, gz, ZIP, CSV, dedupe ───────────────────────────────────────────────────────────
test('importer: .gpx, .gpx.gz and .tcx.gz are stored; the same recording twice is one activity', async () => {
  const { imp, db } = harness();
  const a = await importFile(imp, 'ride.gpx', fx('strava_ride.gpx'));
  assert.equal(a.summary.inserted, 1); assert.equal(a.results[0].sport_type, 'Ride');
  const b = await importFile(imp, 'ride.gpx.gz', new Uint8Array(gzipSync(fx('strava_ride.gpx'))));
  assert.equal(b.results[0].activity_id, a.results[0].activity_id);
  const c = await importFile(imp, 'run.tcx.gz', new Uint8Array(gzipSync(fx('garmin_run.tcx'))));
  assert.equal(c.results[0].action, 'inserted'); assert.equal(c.results[0].sport_type, 'Run');
  assert.equal(db.one('SELECT COUNT(*) AS n FROM activities').n, 2);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM power_efforts WHERE activity_id = ? AND watts IS NOT NULL', a.results[0].activity_id).n > 5, true);
  assert.ok(db.one('SELECT np_watts FROM activity_metrics WHERE activity_id = ?', a.results[0].activity_id).np_watts > 150);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM fit_imports').n, 2);
  assert.equal(JSON.parse(db.one('SELECT watts_json AS w FROM activity_streams WHERE activity_id = ?', a.results[0].activity_id).w).length > 1000, true);
});

test('importer: Strava export ZIP (nested ZIP, activities.csv overrides name / type / gear, .gz entries)', async () => {
  const { imp, db } = harness();
  db.run("INSERT INTO gear (id, name, brand_name, model_name, gear_type) VALUES ('b123', 'Canyon Grail', 'Canyon', 'Grail', 'bike')");
  const csv = 'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Distance,Commute,Activity Gear,Filename,Distance\n' +
    '111,"Jun 1, 2024, 7:00:00 AM","Gravel with, comma",Gravel Ride,"line1\nline2",1221,7.6,false,Canyon Grail,activities/111.gpx.gz,7600\n' +
    '222,"Jun 2, 2024, 5:30:00 PM",Zwift Group,Virtual Ride,,600,5.4,false,,activities/222.gpx,5400\n' +
    '333,"Jun 3, 2024, 5:45:00 AM",Run to work,Run,,600,1.8,true,Unknown Shoes,activities/333.tcx.gz,1800\n';
  const names = parseStravaCsv(csv);
  assert.equal(names['activities/111.gpx.gz'].gear, 'Canyon Grail'); assert.equal(names['activities/111.gpx.gz'].name, 'Gravel with, comma');
  const inner = zip([{ name: 'activities/333.tcx.gz', data: new Uint8Array(gzipSync(fx('garmin_run.tcx'))) }]);
  const outer = zip([
    { name: 'export_1/activities.csv', data: enc(csv) },
    { name: 'export_1/activities/111.gpx.gz', data: new Uint8Array(gzipSync(fx('strava_ride.gpx'))) },
    { name: 'export_1/activities/222.gpx', data: fx('zwift_ride.gpx') },
    { name: 'export_1/more.zip', data: inner },
    { name: 'export_1/media/photo.jpg', data: Uint8Array.of(1, 2, 3) },
    { name: '__MACOSX/export_1/._activities.csv', data: Uint8Array.of(0) },
  ]);
  const res = await importFile(imp, 'strava_export.zip', outer);
  assert.equal(res.status, 'done');
  assert.deepEqual([res.summary.inserted, res.summary.failed, res.summary.skipped], [3, 0, 0]);
  const by = Object.fromEntries(db.all('SELECT name, sport_type, trainer, commute, description, raw_json FROM activities').map((r) => [r.name, { ...r, raw: JSON.parse(r.raw_json) }]));
  assert.equal(by['Gravel with, comma'].sport_type, 'GravelRide');           // csv type beats the file's "cycling"
  assert.equal(by['Gravel with, comma'].raw.gear_id, 'b123'); assert.equal(by['Gravel with, comma'].raw.strava_activity_id, 111);
  assert.equal(by['Gravel with, comma'].description, 'line1\nline2');
  assert.equal(by['Zwift Group'].sport_type, 'VirtualRide'); assert.equal(by['Zwift Group'].trainer, 1); assert.equal(by['Zwift Group'].raw.device_watts, false);
  assert.equal(by['Run to work'].commute, 1); assert.equal(by['Run to work'].raw.gear_name, 'Unknown Shoes'); assert.equal(by['Run to work'].raw.gear_id, undefined);
});

function stravaRow(db, id, start, elapsed, extra = {}, moving = elapsed - 20) {
  const raw = { source: undefined, device_name: 'Garmin Edge 530', device_watts: true, ...extra };
  db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, distance, moving_time, elapsed_time, average_heartrate,
    average_watts, trainer, commute, raw_json, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,0,0,?,?)`, id, 'Strava copy', 'Ride', start, start, 7600, moving, elapsed,
    extra.hr ?? 150, extra.watts ?? 170, JSON.stringify(raw), '2026-01-01');
}
const hidden = (db) => Object.fromEntries(db.all('SELECT activity_id, duplicate_of FROM activity_duplicates').map((r) => [r.activity_id, r.duplicate_of]));

test('dedupe: a GPX of a ride that Strava already has is hidden, the Strava row stays primary', async () => {
  const { imp, db } = harness();
  stravaRow(db, 9000001, '2024-06-01T07:00:01Z', 1220);
  const res = await importFile(imp, 'a.gpx', fx('strava_ride.gpx'));
  const id = res.results[0].activity_id;
  assert.deepEqual(hidden(db), { [id]: 9000001 });
  assert.deepEqual(res.results[0].duplicate, ['hidden', 9000001]); assert.equal(res.summary.hidden_as_duplicate, 1);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM hidden_activities WHERE activity_id = ?', id).n, 1);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM activities').n, 2);              // nothing deleted
});

test('dedupe: a TCX of a run that is already in the library as a Garmin FIT-less Strava activity is hidden even without power', async () => {
  const { imp, db } = harness();
  db.run(`INSERT INTO activities (id, name, sport_type, start_date, start_date_local, moving_time, elapsed_time, average_heartrate, trainer, commute, raw_json, synced_at)
    VALUES (9000002, 'Run', 'Run', '2024-06-03T05:45:02Z', '2024-06-03T07:45:02', 590, 596, 154, 0, 0, '{"device_name":"Garmin Forerunner 245","device_watts":false}', 'x')`);
  const res = await importFile(imp, 'a.tcx', fx('garmin_run.tcx'));
  assert.deepEqual(hidden(db), { [res.results[0].activity_id]: 9000002 });
});

test('dedupe: the Strava copy arrives later and still wins over the file import (GPX/TCX never preferred on a tie)', async () => {
  const { imp, db } = harness();
  const res = await importFile(imp, 'a.gpx', fx('strava_ride.gpx'));
  assert.deepEqual(hidden(db), {});
  stravaRow(db, 9000003, '2024-06-01T07:00:00Z', 1221, { watts: 163 });
  const { run } = await import('../src/model/dedupe.js');
  run(db, '2024-06-01', NOW);
  assert.deepEqual(hidden(db), { [res.results[0].activity_id]: 9000003 });
});

test('dedupe: a power-meter Strava copy beats the GPX whose power is virtual; a ride on another day is untouched', async () => {
  const { imp, db } = harness();
  stravaRow(db, 9000004, '2024-06-02T17:30:00Z', 600, { watts: 215 }, 598);           // the Zwift ride, as Strava synced it
  await importFile(imp, 'z.gpx', fx('zwift_ride.gpx'));
  await importFile(imp, 'r.gpx', fx('strava_ride.gpx'));                          // another day
  const h = hidden(db);
  const zid = db.one("SELECT id FROM activities WHERE json_extract(raw_json, '$.source') = 'gpx' AND sport_type = 'VirtualRide'").id;
  assert.deepEqual(h, { [zid]: 9000004 });             // Zwift GPX has device_watts=false, the Strava copy (device_watts true) is primary
});

// ── public sample files (tests/fetch_track_samples.sh) ──────────────────────────────────────────────
test('public TCX: 116 km Garmin Edge 500 ride (5 MB, 7.8k points)', { skip: !haveSamples }, async () => {
  const t0 = performance.now();
  const [a] = await build(sample('15.tcx'), 'tcx');
  const ms = performance.now() - t0;
  const r = a.row;
  assert.equal(r.sport_type, 'Ride'); assert.equal(r.start_date, '2015-02-19T09:31:29Z');
  near(r.distance, 116367, 10, 'distance = lap total'); assert.equal(r.elapsed_time, 17250);
  assert.ok(r.moving_time > 14000 && r.moving_time <= 17250, `moving ${r.moving_time}`);
  near(r.average_heartrate, 139, 3, 'avg HR vs lap summary'); assert.equal(r.max_heartrate, 200);
  assert.ok(r.total_elevation_gain > 600 && r.total_elevation_gain < 2500, `gain ${r.total_elevation_gain}`);
  near(r.average_speed * 3.6, 24.6, 3, 'km/h'); assert.equal(a.raw.device_name, 'Garmin Edge 500'); assert.equal(r.calories, 2010);
  assert.ok(ms < 3000, `parse + build took ${ms.toFixed(0)} ms`);
  console.log(`      15.tcx: ${ms.toFixed(0)} ms for ${a.raw.file_import.points} points`);
});

test('public TCX: Sport=Other files stay Workout, MapMyRide with leading position-less points works', { skip: !haveSamples }, async () => {
  const [ski] = await build(sample('cross-country-skiing_activity_1.tcx'), 'tcx');
  assert.equal(ski.row.sport_type, 'Workout'); assert.ok(ski.row.average_heartrate > 130 && ski.row.average_heartrate < 150);
  assert.ok(ski.row.distance >= 5000 && ski.row.distance < 6000); assert.equal(ski.raw.device_name, 'vívoactive HR');
  const [mm] = await build(sample('mapmyride_biking.tcx'), 'tcx');
  assert.equal(mm.row.sport_type, 'Ride'); near(mm.row.distance, 15350, 5, 'distance'); near(mm.row.moving_time, 3100, 30, 'moving');
  assert.equal(mm.row.average_heartrate, null); assert.ok(mm.raw.map.summary_polyline.length > 100);
  const sup = await build(sample('sup_activity_1.tcx'), 'tcx');
  assert.equal(sup.length, 1); assert.ok(sup[0].row.distance > 1000);
});

test('public GPX: GPSBabel multi-track files (sparse sampling), untimed tracks skipped, one activity per timed track', { skip: !haveSamples }, async () => {
  const { imp, db } = harness();
  const a = await importFile(imp, 'cerknicko-jezero.gpx', sample('cerknicko-jezero.gpx'));
  const ins = a.results.filter((r) => r.action === 'inserted');
  assert.equal(ins.length, 5);
  assert.deepEqual(a.results.filter((r) => r.action === 'skipped').map((r) => r.reason), ['track 3/7: shorter than 60 s', 'track 6/7: shorter than 60 s']);
  const rows = db.all('SELECT distance, moving_time, elapsed_time, name FROM activities');
  for (const r of rows) assert.ok(r.moving_time <= r.elapsed_time && r.distance >= 0 && r.distance < 5000);
  assert.ok(rows.every((r) => /\(\d\/7\)$/.test(r.name)));
  const b = await importFile(imp, 'korita.gpx', sample('korita-zbevnica.gpx'));
  assert.ok(b.results.filter((r) => r.action === 'inserted').length >= 2);
  const c = await importFile(imp, 'nt.gpx', sample('cerknicko-without-times.gpx'));
  assert.equal(c.results[0].action, 'skipped');
});
