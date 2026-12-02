// Weather for the coach (B16): home location (rounded, never precise), Open-Meteo compaction, 3 h cache, failure handling,
// coach.json carries the forecast and never the coordinates. The forecast request is MOCKED: no network in tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const { AthleteDO } = await import('../src/athlete_do.js');
const { Exporter } = await import('../src/model/export.js');
const W = await import('../src/weather.js');

function makeDO() {
  const sqlite = new DatabaseSync(':memory:');
  let alarm = null;
  const sql = { databaseSize: 0, exec(q, ...p) { const rows = sqlite.prepare(q).all(...p); return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator](), rowsRead: 0, rowsWritten: 0 }; } };
  const ctx = { storage: { sql, transactionSync: (f) => f(), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; }, deleteAll: async () => {} },
    blockConcurrencyWhile: (f) => f() };
  return new AthleteDO(ctx, { ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', TIMEZONE: 'Europe/Berlin' });
}
const fb = async (d, entries) => { const r = await d.ingestFeedback({ entries }); return [r.status, await r.json()]; };

// An Open-Meteo style response for 7 days from 2026-11-30, timezone Europe/Berlin (UTC+1)
function raw(extra = {}) {
  const time = [], t = [], r = [], p = [], w = [], g = [];
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) {
    time.push(new Date(Date.UTC(2026, 10, 30 + d, h)).toISOString().slice(0, 13) + ':00');
    t.push(d === 2 ? -1.26 : 6 + h / 10); r.push(d === 1 && h >= 8 && h < 12 ? 2 : 0); p.push(d === 1 ? 80 : 10); w.push(12.4); g.push(d === 3 ? 61.6 : 22);
  }
  const dt = [], sr = [], ss = [];
  for (let d = 0; d < 7; d++) { const day = new Date(Date.UTC(2026, 10, 30 + d)).toISOString().slice(0, 10); dt.push(day); sr.push(`${day}T07:55`); ss.push(`${day}T16:25`); }
  return { utc_offset_seconds: 3600, hourly: { time, temperature_2m: t, precipitation: r, precipitation_probability: p, wind_speed_10m: w, wind_gusts_10m: g },
           daily: { time: dt, sunrise: sr, sunset: ss }, ...extra };
}
const okFetch = (log, body = raw()) => async (url) => { log.push(String(url)); return /open-meteo/.test(String(url)) ? { ok: true, json: async () => body } : { ok: false, status: 404 }; };
const NOW = new Date('2026-11-30T09:30:00Z');       // 10:30 in Berlin

test('location: rounded to 2 decimals, validated, never anything finer', () => {
  assert.deepEqual(W.cleanLocation(48.80897, 9.06512), { lat: 48.81, lon: 9.07 });
  assert.deepEqual(W.cleanLocation('48.8049', '9.0001'), { lat: 48.8, lon: 9 });
  assert.deepEqual(W.cleanLocation(-0.004, 0.004), { lat: 0, lon: 0 });
  for (const bad of [[91, 0], [0, 181], [NaN, 1], [null, 1], ['x', 1], [undefined, undefined], ['', '']]) assert.equal(W.cleanLocation(...bad), null, String(bad));
});

test('feedback home_location: stored rounded, newest replaces, value null clears, junk is dropped', async () => {
  const d = makeDO();
  assert.equal(d.homeLocation(), null);
  let [s, b] = await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-11-30T08:00:00Z', lat: 48.80897, lon: 9.06512, date: '2026-11-30' }]);
  assert.equal(s, 200); assert.equal(b.entries, 1);
  assert.deepEqual(d.homeLocation(), { lat: 48.81, lon: 9.07 });
  const stored = JSON.parse(d.db.one("SELECT json FROM coach_feedback WHERE type='home_location'").json);
  assert.equal(stored.lat, 48.81); assert.equal(stored.lon, 9.07); assert.equal('date' in stored, false);
  assert.ok(!JSON.stringify(stored).includes('48.808'), 'no precise value is stored');
  await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-01T08:00:00Z', lat: 52.5200, lon: 13.4049 }]);
  assert.deepEqual(d.homeLocation(), { lat: 52.52, lon: 13.4 });
  assert.equal(d.db.all("SELECT 1 FROM coach_feedback WHERE type='home_location'").length, 1, 'one entry, replaced');
  [s] = await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-02T08:00:00Z', lat: 200, lon: 5 }]);
  assert.equal(s, 400, 'out of range: dropped (nothing else in the request)');
  assert.deepEqual(d.homeLocation(), { lat: 52.52, lon: 13.4 });
  [s, b] = await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-03T08:00:00Z', value: null }]);
  assert.equal(s, 200); assert.equal(d.homeLocation(), null, 'cleared');
  await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-04T08:00:00Z', lat: 48.8, lon: 9.1 }]);
  [s] = await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-05T08:00:00Z' }]);      // the app omits a nil value
  assert.equal(s, 200); assert.equal(d.homeLocation(), null, 'cleared without a value key');
  const cleared = JSON.parse(d.db.one("SELECT json FROM coach_feedback WHERE type='home_location'").json);
  assert.equal('lat' in cleared, false, 'clearing removes the coordinates from the database');
});

test('forecast request: rounded coordinates only, the documented hourly and daily variables, no athlete data', () => {
  const u = new URL(W.forecastUrl({ lat: 48.81, lon: 9.07 }));
  assert.equal(u.origin + u.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(u.searchParams.get('latitude'), '48.81'); assert.equal(u.searchParams.get('longitude'), '9.07');
  assert.equal(u.searchParams.get('hourly'), 'temperature_2m,precipitation,precipitation_probability,wind_speed_10m,wind_gusts_10m');
  assert.equal(u.searchParams.get('daily'), 'sunrise,sunset');
  assert.equal(u.searchParams.get('forecast_days'), '7'); assert.equal(u.searchParams.get('timezone'), 'auto');
  assert.deepEqual([...u.searchParams.keys()].sort(), ['daily', 'forecast_days', 'hourly', 'latitude', 'longitude', 'precipitation_unit', 'temperature_unit', 'timezone', 'wind_speed_unit']);
});

test('compaction: 7 days, 24 hourly values, rounding, daylight, local date and hour', () => {
  const c = W.compactForecast(raw(), NOW);
  assert.equal(c.v, 1); assert.equal(c.local_date, '2026-11-30'); assert.equal(c.local_hour, 10);
  assert.deepEqual(Object.keys(c.days), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  const d1 = c.days['2026-12-01'];
  assert.equal(d1.h.t.length, 24); assert.equal(d1.h.r[9], 2); assert.equal(d1.rain, 8); assert.equal(d1.pop, 80);
  assert.equal(d1.sunrise, '07:55'); assert.equal(d1.sunset, '16:25'); assert.equal(d1.dl, 8.5);
  assert.equal(c.days['2026-12-02'].tmin, -1.3); assert.equal(c.days['2026-12-03'].gust, 62); assert.equal(c.days['2026-11-30'].wind, 12);
  assert.ok(!('lat' in c) && !('lon' in c) && !('latitude' in c), 'no coordinates in the compact forecast');
  assert.ok(JSON.stringify(c).length < 9000, 'compact: ' + JSON.stringify(c).length);
  assert.equal(W.compactForecast({}, NOW), null); assert.equal(W.compactForecast({ hourly: { time: [] } }, NOW), null);
  // missing values stay null
  const holes = raw(); holes.hourly.precipitation_probability = holes.hourly.time.map(() => null);
  assert.equal(W.compactForecast(holes, NOW).days['2026-12-01'].pop, null);
});

test('cache: one request per 3 h, a new location refetches, no location = no request', async () => {
  const log = [], f = okFetch(log), loc = { lat: 48.81, lon: 9.07 };
  let r = await W.loadWeather({ loc, cache: null, now: NOW, fetchImpl: f });
  assert.equal(r.fetched, true); assert.equal(r.changed, true); assert.equal(log.length, 1);
  const later = new Date(NOW.getTime() + 2.9 * 3600e3);
  const r2 = await W.loadWeather({ loc, cache: r.cache, now: later, fetchImpl: f });
  assert.equal(r2.fetched, false); assert.equal(r2.changed, false); assert.equal(log.length, 1, 'cache hit');
  const r3 = await W.loadWeather({ loc, cache: r.cache, now: new Date(NOW.getTime() + 3.1 * 3600e3), fetchImpl: f });
  assert.equal(r3.fetched, true); assert.equal(log.length, 2);
  const r4 = await W.loadWeather({ loc: { lat: 52.52, lon: 13.4 }, cache: r3.cache, now: later, fetchImpl: f });
  assert.equal(r4.fetched, true); assert.equal(log.length, 3); assert.match(log[2], /latitude=52.52/);
  const none = await W.loadWeather({ loc: null, cache: r4.cache, now: later, fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(none.data, null); assert.equal(none.fetched, false);
});

test('failures: the forecast of the last 24 h is kept, older is dropped, nothing throws', async () => {
  const loc = { lat: 48.81, lon: 9.07 }, log = [];
  const first = await W.loadWeather({ loc, cache: null, now: NOW, fetchImpl: okFetch(log) });
  const boom = async () => { throw new Error('network down'); };
  const http500 = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const junk = async () => ({ ok: true, json: async () => ({ nope: 1 }) });
  for (const f of [boom, http500, junk]) {
    const soon = await W.loadWeather({ loc, cache: first.cache, now: new Date(NOW.getTime() + 5 * 3600e3), fetchImpl: f });
    assert.ok(soon.data && soon.fetched === false && soon.error, 'stale forecast kept');
    const old = await W.loadWeather({ loc, cache: first.cache, now: new Date(NOW.getTime() + 25 * 3600e3), fetchImpl: f });
    assert.equal(old.data, null); assert.equal(old.cache, null);
  }
  const nocache = await W.loadWeather({ loc, cache: null, now: NOW, fetchImpl: boom });
  assert.equal(nocache.data, null); assert.ok(nocache.error);
});

test('durable object: weather() uses the kv cache, follows the location, and clears when the location is cleared', async () => {
  const d = makeDO(), log = [], f = okFetch(log);
  assert.equal((await d.weather(NOW, f)).data, null); assert.equal(log.length, 0, 'no location: feature off, no request');
  await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-11-30T08:00:00Z', lat: 48.80897, lon: 9.06512 }]);
  const a = await d.weather(NOW, f);
  assert.ok(a.data && a.fetched && a.changed); assert.match(log[0], /latitude=48\.81&longitude=9\.07/); assert.ok(!log[0].includes('48.808'));
  const b = await d.weather(new Date(NOW.getTime() + 3600e3), f);
  assert.equal(b.fetched, false); assert.equal(log.length, 1);
  assert.ok(d.kvGet('weather').data);
  assert.equal(d.kvGet('weather').key, '48.81,9.07', 'the cache key is the rounded pair');
  await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-12-01T08:00:00Z', value: null }]);
  assert.equal((await d.weather(NOW, f)).data, null); assert.equal(d.kvGet('weather'), null, 'cache dropped with the location');
});

test('coach.json: forecast included when there is one, never the coordinates, home_location is not in feedback[]', async () => {
  const d = makeDO(), f = okFetch([]);
  await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-11-30T08:00:00Z', lat: 48.80897, lon: 9.06512 },
               { id: 'core', type: 'core', created: '2026-11-30T08:00:00Z', value: 3 }]);
  const wx = (await d.weather(NOW, f)).data;
  const ex = new Exporter(d.db, { now: NOW, weather: wx });
  const coach = ex.coach({ power: [], ef: [], rows: [] });
  assert.deepEqual(coach.weather, wx);
  assert.deepEqual(coach.feedback.map((e) => e.type), ['core']);
  const text = JSON.stringify(coach);
  assert.ok(!/48\.8|9\.06|9\.07|home_location/.test(text), 'no location in coach.json');
  const off = new Exporter(d.db, { now: NOW }).coach({ power: [], ef: [], rows: [] });
  assert.equal('weather' in off, false, 'no location, no weather key');
});

test('tick: builds with the forecast, a fresh cache does not rebuild, a changed forecast does', async () => {
  const d = makeDO(), real = globalThis.fetch, log = [];
  const coachJson = () => { const r = d.db.one("SELECT data FROM output_chunks WHERE name='coach.json' AND idx=0"); return JSON.parse(new TextDecoder().decode(new Uint8Array(r.data))); };
  const n = () => log.filter((u) => /open-meteo/.test(u)).length;
  try {
    globalThis.fetch = okFetch(log);
    let res = await d.tick('cron');                              // no location: builds once, no request, no weather key
    assert.ok(res.build); assert.equal(log.filter((u) => /open-meteo/.test(u)).length, 0); assert.equal('weather' in coachJson(), false);
    res = await d.tick('cron');
    assert.equal(res.build, undefined, 'nothing changed: no rebuild');
    await fb(d, [{ id: 'home_location', type: 'home_location', created: '2026-11-30T08:00:00Z', lat: 48.81, lon: 9.07 }]);
    res = await d.tick('cron');                                  // location set: forecast fetched, plan rebuilt with it
    assert.equal(n(), 1); assert.ok(res.build);
    assert.ok(coachJson().weather && coachJson().weather.days);
    assert.ok(!/48\.81|9\.07/.test(JSON.stringify(coachJson())), 'no coordinates in the published file');
    res = await d.tick('cron');
    assert.equal(n(), 1, 'cache hit'); assert.equal(res.build, undefined);
    const cache = d.kvGet('weather'); d.kvPut('weather', { ...cache, at: cache.at - 4 * 3600e3 });          // 4 h old
    const wet = raw(); wet.hourly.precipitation = wet.hourly.precipitation.map(() => 1);
    globalThis.fetch = okFetch(log, wet);
    res = await d.tick('cron');
    assert.equal(n(), 2); assert.ok(res.build, 'a different forecast rebuilds the plan');
    assert.equal(coachJson().weather.days['2026-12-02'].rain, 24);
  } finally { globalThis.fetch = real; }
});
