// Deterministic synthetic GPX / TCX fixtures for tests/import_gpx_tcx.test.mjs (no real athlete data).
// Run: node make_fixtures.mjs   (rewrites the *.gpx / *.tcx next to this file; the test expects exactly these numbers)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };     // LCG
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const M_LAT = 111_320, mLon = (lat) => 111_320 * Math.cos(lat * Math.PI / 180);

/** phases: [{dur, speed (m/s), bearing (deg), climb (m total)}], gaps: [[from, to]] seconds without points */
function simulate(lat0, lon0, t0, step, phases, gaps = [], jitter = 1.5) {
  const pts = [];
  let t = 0, lat = lat0, lon = lon0, ele = 300, dist = 0;
  for (const ph of phases) {
    const end = t + ph.dur;
    for (; t < end; t += step) {
      if (gaps.some(([a, z]) => t >= a && t < z)) continue;               // device paused: no points, no movement
      const v = ph.speed, b = ph.bearing * Math.PI / 180;
      const dx = Math.sin(b) * v * step, dy = Math.cos(b) * v * step;
      lat += dy / M_LAT; lon += dx / mLon(lat); dist += v * step; ele += ph.climb / ph.dur * step;
      const j = v === 0 ? jitter : 0.2;                                    // GPS noise: large at a standstill
      pts.push({ t, lat: lat + (rnd() - 0.5) * 2 * j / M_LAT, lon: lon + (rnd() - 0.5) * 2 * j / mLon(lat),
        ele: ele + (rnd() - 0.5) * 0.8, dist, v });
    }
  }
  return pts;
}
const f = (x, d) => x.toFixed(d);

// 1. Strava-style GPX: outdoor ride with real power meter, standstill (GPS jitter) and a 120 s auto-pause gap.
//    moving 1000 s, elapsed 1220 s, 7600 m, climb 60 m (plus +-0.4 m noise), avg power ~ 180 W while moving.
{
  const t0 = Date.parse('2024-06-01T07:00:00Z');
  const pts = simulate(48.83, 9.12, t0, 3, [
    { dur: 400, speed: 8, bearing: 0, climb: 0 }, { dur: 102, speed: 0, bearing: 0, climb: 0 },
    { dur: 399, speed: 7, bearing: 90, climb: 60 }, { dur: 321, speed: 8, bearing: 0, climb: 0 }], [[900, 1020]]);
  const body = pts.map((p) => {
    const w = p.v ? Math.round(180 + 40 * Math.sin(p.t / 30)) : 0, hr = Math.round(120 + p.t / 20 + (p.v ? 10 : -15));
    return `   <trkpt lat="${f(p.lat, 6)}" lon="${f(p.lon, 6)}">\n    <ele>${f(p.ele, 1)}</ele>\n    <time>${iso(t0 + p.t * 1000)}</time>\n` +
      `    <extensions>\n     <power>${w}</power>\n     <gpxtpx:TrackPointExtension>\n      <gpxtpx:atemp>17</gpxtpx:atemp>\n      <gpxtpx:hr>${hr}</gpxtpx:hr>\n` +
      `      <gpxtpx:cad>${p.v ? 88 : 0}</gpxtpx:cad>\n     </gpxtpx:TrackPointExtension>\n    </extensions>\n   </trkpt>`;
  }).join('\n');
  writeFileSync(join(dir, 'strava_ride.gpx'), `<?xml version="1.0" encoding="UTF-8"?>
<gpx creator="StravaGPX" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <metadata>
  <time>${iso(t0)}</time>
 </metadata>
 <trk>
  <name>Morning Ride &amp; Coffee</name>
  <type>cycling</type>
  <trkseg>
${body}
  </trkseg>
 </trk>
</gpx>
`);
}

// 2. Strava GPX of a Zwift ride (Watopia): power is virtual -> VirtualRide, device_watts false. 600 s, 2 s sampling.
{
  const t0 = Date.parse('2024-06-02T17:30:00Z');
  const pts = simulate(-11.6405, 166.9505, t0, 2, [{ dur: 600, speed: 9, bearing: 80, climb: 25 }], [], 0.1);
  const body = pts.map((p) => `<trkpt lat="${f(p.lat, 6)}" lon="${f(p.lon, 6)}"><ele>${f(p.ele, 1)}</ele><time>${iso(t0 + p.t * 1000)}</time>` +
    `<extensions><power>${Math.round(210 + 30 * Math.sin(p.t / 20))}</power><gpxtpx:TrackPointExtension><gpxtpx:hr>${140 + Math.round(p.t / 60)}</gpxtpx:hr><gpxtpx:cad>90</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>`).join('\n');
  writeFileSync(join(dir, 'zwift_ride.gpx'), `<?xml version="1.0" encoding="UTF-8"?>
<gpx creator="StravaGPX" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
<metadata><time>${iso(t0)}</time></metadata>
<trk><name>Zwift - Group Ride</name><type>cycling</type><trkseg>
${body}
</trkseg></trk>
</gpx>
`);
}

// 3. Garmin TCX run: laps with summary, trackpoint distance, HR, run cadence, speed. 600 s at 3 m/s = 1800 m.
{
  const t0 = Date.parse('2024-06-03T05:45:00Z');
  const pts = simulate(48.82, 9.13, t0, 5, [{ dur: 600, speed: 3, bearing: 45, climb: 8 }], [], 0.1);
  const tp = (p) => `<Trackpoint><Time>${iso(t0 + p.t * 1000).replace('Z', '.000Z')}</Time><Position><LatitudeDegrees>${f(p.lat, 7)}</LatitudeDegrees><LongitudeDegrees>${f(p.lon, 7)}</LongitudeDegrees></Position>` +
    `<AltitudeMeters>${f(p.ele, 1)}</AltitudeMeters><DistanceMeters>${f(p.dist, 1)}</DistanceMeters><HeartRateBpm><Value>${150 + Math.round(p.t / 60)}</Value></HeartRateBpm>` +
    `<Extensions><ns3:TPX><ns3:Speed>${f(p.v, 3)}</ns3:Speed><ns3:RunCadence>86</ns3:RunCadence></ns3:TPX></Extensions></Trackpoint>`;
  writeFileSync(join(dir, 'garmin_run.tcx'), `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<Activities><Activity Sport="Running"><Id>${iso(t0).replace('Z', '.000Z')}</Id>
<Lap StartTime="${iso(t0).replace('Z', '.000Z')}"><TotalTimeSeconds>600.0</TotalTimeSeconds><DistanceMeters>1800.0</DistanceMeters><MaximumSpeed>3.4</MaximumSpeed><Calories>120</Calories>
<AverageHeartRateBpm><Value>155</Value></AverageHeartRateBpm><MaximumHeartRateBpm><Value>160</Value></MaximumHeartRateBpm><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>
<Track>
${pts.map(tp).join('\n')}
</Track></Lap>
<Creator xsi:type="Device_t"><Name>Forerunner 245</Name><UnitId>1</UnitId><ProductID>3589</ProductID></Creator></Activity></Activities>
<Author xsi:type="Application_t"><Name>Garmin Connect</Name></Author>
</TrainingCenterDatabase>
`);
}

// 4. TCX indoor ride: no positions, Watts (TPX) + bike Cadence, device distance. 900 s at 9 m/s = 8100 m, two laps.
{
  const t0 = Date.parse('2024-06-04T18:00:00Z');
  const pts = simulate(0, 0, t0, 5, [{ dur: 900, speed: 9, bearing: 0, climb: 0 }], [], 0);
  const tp = (p) => `<Trackpoint><Time>${iso(t0 + p.t * 1000)}</Time><DistanceMeters>${f(p.dist, 1)}</DistanceMeters><HeartRateBpm><Value>${130 + Math.round(p.t / 45)}</Value></HeartRateBpm>` +
    `<Cadence>92</Cadence><Extensions><ns3:TPX><ns3:Watts>${Math.round(220 + 60 * Math.sin(p.t / 40))}</ns3:Watts></ns3:TPX></Extensions></Trackpoint>`;
  const half = pts.filter((p) => p.t < 450), rest = pts.filter((p) => p.t >= 450);
  const lap = (ps, tt, dd) => `<Lap StartTime="${iso(t0 + ps[0].t * 1000)}"><TotalTimeSeconds>${tt}</TotalTimeSeconds><DistanceMeters>${dd}</DistanceMeters><Calories>90</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>\n${ps.map(tp).join('\n')}\n</Track></Lap>`;
  writeFileSync(join(dir, 'trainer_ride.tcx'), `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
<Activities><Activity Sport="Biking"><Id>${iso(t0)}</Id>
${lap(half, 450, 4050)}
${lap(rest, 450, 4050)}
<Creator><Name>Wahoo KICKR</Name></Creator></Activity></Activities></TrainingCenterDatabase>
`);
}

// 5. GPX route without timestamps (planned route, must be skipped)
{
  const pts = simulate(48.8, 9.1, 0, 10, [{ dur: 200, speed: 5, bearing: 10, climb: 3 }], [], 0);
  writeFileSync(join(dir, 'route_no_times.gpx'), `<?xml version="1.0"?>
<gpx version="1.1" creator="Komoot" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Planned</name><trkseg>
${pts.map((p) => `<trkpt lat="${f(p.lat, 6)}" lon="${f(p.lon, 6)}"><ele>${f(p.ele, 1)}</ele></trkpt>`).join('\n')}
</trkseg></trk></gpx>
`);
}
console.log('fixtures written to', dir);
