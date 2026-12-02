// Weather for the coach (B16): Open-Meteo forecast for the athlete's home location, compacted for coach.json.
//
// Privacy: the home location is only ever a rounded pair (2 decimals, about 1 km); the only outside call is the
// forecast request with that rounded pair (no key, no account, no athlete id). coach.json carries the forecast
// only, never the coordinates. The fetch is injectable (tests mock it); nothing here throws on network trouble.

export const WX_TTL_MS = 3 * 3600e3;          // forecast cache: about 3 hours
export const WX_STALE_MS = 24 * 3600e3;       // an older forecast is not used when the fetch fails
export const WX_DAYS = 7;                     // today + 6
const HOURLY = ['temperature_2m', 'precipitation', 'precipitation_probability', 'wind_speed_10m', 'wind_gusts_10m'];

/** 2 decimals (about 1 km), no negative zero. */
export function roundCoord(v) { const r = Math.round(Number(v) * 100) / 100; return r === 0 ? 0 : r; }

/** {lat, lon} rounded, or null when out of range / not numbers. */
export function cleanLocation(lat, lon) {
  if (lat === null || lon === null || lat === undefined || lon === undefined || lat === '' || lon === '') return null;
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  return { lat: roundCoord(la), lon: roundCoord(lo) };
}

export function forecastUrl(loc) {
  const q = new URLSearchParams({
    latitude: String(loc.lat), longitude: String(loc.lon), hourly: HOURLY.join(','), daily: 'sunrise,sunset',
    forecast_days: String(WX_DAYS), timezone: 'auto', wind_speed_unit: 'kmh', precipitation_unit: 'mm', temperature_unit: 'celsius',
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

const r1 = (v) => (v === null || v === undefined || !Number.isFinite(+v) ? null : Math.round(+v * 10) / 10);
const r0 = (v) => (v === null || v === undefined || !Number.isFinite(+v) ? null : Math.round(+v));
const nums = (a) => a.filter((x) => x !== null);

/** Local date and hour at the location (Open-Meteo reports the offset of its timezone). */
function localNow(now, offsetS) {
  const t = new Date(now.getTime() + (offsetS || 0) * 1000).toISOString();
  return { date: t.slice(0, 10), hour: +t.slice(11, 13) };
}

/**
 * Open-Meteo response -> {v, local_date, local_hour, days: {date: {tmax, tmin, rain, pop, wind, gust, sunrise, sunset, dl, h}}}.
 * h = 24 hourly values each (index = local hour): t °C, r mm, p % rain probability, w km/h wind, g km/h gusts.
 * Returns null for a response without usable hourly data.
 */
export function compactForecast(raw, now = new Date()) {
  const H = raw && raw.hourly, D = (raw && raw.daily) || {};
  if (!H || !Array.isArray(H.time) || !H.time.length) return null;
  const byDay = new Map();
  H.time.forEach((ts, i) => {
    if (typeof ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}/.test(ts)) return;
    const d = ts.slice(0, 10), hr = +ts.slice(11, 13);
    if (!byDay.has(d)) byDay.set(d, { t: Array(24).fill(null), r: Array(24).fill(null), p: Array(24).fill(null), w: Array(24).fill(null), g: Array(24).fill(null) });
    const o = byDay.get(d);
    o.t[hr] = r1(H.temperature_2m && H.temperature_2m[i]); o.r[hr] = r1(H.precipitation && H.precipitation[i]);
    o.p[hr] = r0(H.precipitation_probability && H.precipitation_probability[i]);
    o.w[hr] = r0(H.wind_speed_10m && H.wind_speed_10m[i]); o.g[hr] = r0(H.wind_gusts_10m && H.wind_gusts_10m[i]);
  });
  const sun = {};
  (D.time || []).forEach((d, i) => {
    const f = (s) => (typeof s === 'string' && /T\d{2}:\d{2}/.test(s) ? s.slice(11, 16) : null);
    sun[d] = { sunrise: f(D.sunrise && D.sunrise[i]), sunset: f(D.sunset && D.sunset[i]) };
  });
  const days = {};
  for (const [d, h] of [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, WX_DAYS)) {
    const s = sun[d] || { sunrise: null, sunset: null };
    const mins = (x) => (x ? +x.slice(0, 2) * 60 + +x.slice(3, 5) : null);
    const dl = s.sunrise && s.sunset ? Math.max(0, Math.round((mins(s.sunset) - mins(s.sunrise)) / 6) / 10) : null;
    const t = nums(h.t), p = nums(h.p), w = nums(h.w), g = nums(h.g);
    days[d] = {
      tmax: t.length ? Math.max(...t) : null, tmin: t.length ? Math.min(...t) : null,
      rain: r1(nums(h.r).reduce((x, y) => x + y, 0)), pop: p.length ? Math.max(...p) : null,
      wind: w.length ? Math.max(...w) : null, gust: g.length ? Math.max(...g) : null,
      sunrise: s.sunrise, sunset: s.sunset, dl, h,
    };
  }
  if (!Object.keys(days).length) return null;
  const ln = localNow(now, raw.utc_offset_seconds);
  return { v: 1, source: 'open-meteo', local_date: ln.date, local_hour: ln.hour, days };
}

/**
 * Cached forecast. cache = {at, key, data} (the Worker keeps it in its kv table).
 * Returns {data, cache, fetched, changed, error}; data null when there is no location or no forecast to use.
 * `fetchImpl` is injectable. Never throws.
 */
export async function loadWeather({ loc, cache, now = new Date(), fetchImpl = fetch }) {
  if (!loc) return { data: null, cache: null, fetched: false, changed: !!(cache && cache.data) };
  const key = `${loc.lat},${loc.lon}`;
  const age = cache && cache.key === key ? now.getTime() - cache.at : Infinity;
  if (age >= 0 && age < WX_TTL_MS && cache.data) return { data: cache.data, cache, fetched: false, changed: false };
  try {
    const r = await fetchImpl(forecastUrl(loc), { headers: { 'User-Agent': 'HealthCoach/1.0 (personal training dashboard)' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined });
    if (!r.ok) throw new Error(`forecast answered ${r.status}`);
    const data = compactForecast(await r.json(), now);
    if (!data) throw new Error('forecast without hourly data');
    const next = { at: now.getTime(), key, data };
    return { data, cache: next, fetched: true, changed: !cache || cache.key !== key || JSON.stringify(cache.data) !== JSON.stringify(data) };
  } catch (e) {
    if (cache && cache.key === key && cache.data && age < WX_STALE_MS) return { data: cache.data, cache, fetched: false, changed: false, error: String(e) };
    return { data: null, cache: null, fetched: false, changed: !!(cache && cache.data), error: String(e) };
  }
}
