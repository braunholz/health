// Strava API client for one athlete: OAuth refresh, rate-limit bookkeeping, and the
// daily_sync.py port (activities, watts streams → power efforts + NP, athlete weight, gear).
// Strava API terms: data is shown only to the athlete it belongs to and is not used for AI.
import { pyIsoNow, pyRound } from './util.js';
import { storeMmp } from './model/power_mmp.js';

const API = 'https://www.strava.com/api/v3';
export const POWER_DURATIONS = [5, 10, 30, 60, 120, 180, 300, 600, 1200, 1800, 3600, 5400, 7200, 10800];
const MAX_CALLS = 40;               // Workers Free: 50 subrequests per invocation (keep headroom)
const MAX_STREAMS = 25;             // per run; hourly runs catch up on a backlog

export function computeNp(watts) {
  const n = watts.length;
  if (n < 30) return null;
  const w = watts.map((x) => x || 0.0);
  let win = 0;
  for (let i = 0; i < 30; i++) win += w[i];
  const rolling = [win / 30];
  for (let i = 30; i < n; i++) { win += w[i] - w[i - 30]; rolling.push(win / 30); }
  let s = 0;
  for (const x of rolling) s += x ** 4;
  return pyRound((s / rolling.length) ** 0.25, 1);
}

export function bestAvgPower(watts, dur) {
  const n = watts.length;
  if (n < dur) return null;
  const w = watts.map((x) => x || 0.0);
  let win = 0;
  for (let i = 0; i < dur; i++) win += w[i];
  let best = win;
  for (let i = dur; i < n; i++) { win += w[i] - w[i - dur]; if (win > best) best = win; }
  const r = best / dur;
  return r > 0 ? pyRound(r, 1) : null;
}

export class RateLimitError extends Error {}

export class StravaClient {
  /** store: {get(key), put(key, value)} JSON kv of the athlete's DO */
  constructor(env, store) { this.env = env; this.store = store; this.calls = 0; }

  /** The athlete's own Strava API application (single-player mode), else the Worker-wide bootstrap app. */
  async app() {
    const a = await this.store.get('strava_app');
    if (a && a.client_id && a.client_secret) return a;
    if (this.env.STRAVA_CLIENT_ID && this.env.STRAVA_CLIENT_SECRET) {
      return { client_id: this.env.STRAVA_CLIENT_ID, client_secret: this.env.STRAVA_CLIENT_SECRET };
    }
    throw new Error('no Strava API application configured for this athlete');
  }

  async token() {
    let t = await this.store.get('strava_oauth');
    if (!t && this.env.STRAVA_REFRESH_TOKEN) t = { refresh_token: this.env.STRAVA_REFRESH_TOKEN, expires_at: 0 };
    if (!t) throw new Error('no Strava token for this athlete');
    if ((t.expires_at || 0) < Date.now() / 1000 + 300) {
      if ((this.env.STRAVA_REFRESH || 'off') !== 'on') {
        throw new Error('access token expired and STRAVA_REFRESH is off (staging: the Mac owns the refresh token)');
      }
      const app = await this.app();
      const r = await this.fetch('https://www.strava.com/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret,
          grant_type: 'refresh_token', refresh_token: t.refresh_token }),
      }, false);
      if (!r.ok) throw new Error(`token refresh failed: HTTP ${r.status}`);
      const d = await r.json();
      t = { ...t, access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at };
      await this.store.put('strava_oauth', t);       // refresh tokens rotate: keep the newest
    }
    return t.access_token;
  }

  async fetch(url, init = {}, track = true) {
    if (this.calls >= MAX_CALLS) throw new RateLimitError('per-run call budget used');
    this.calls++;
    const r = await fetch(url, { ...init, headers: { 'User-Agent': 'HealthCoach/1.0', ...(init.headers || {}) } });
    if (track) await this.noteLimits(r.headers);
    if (r.status === 429) throw new RateLimitError('Strava rate limit (429)');
    return r;
  }

  /** Strava reports usage as "15min,daily" (overall and read-only limits). */
  async noteLimits(h) {
    const pick = (n) => (h.get(n) || '').split(',').map(Number);
    const usage = pick('x-readratelimit-usage').length === 2 ? pick('x-readratelimit-usage') : pick('x-ratelimit-usage');
    const limit = pick('x-readratelimit-limit').length === 2 ? pick('x-readratelimit-limit') : pick('x-ratelimit-limit');
    if (usage.length === 2 && limit.length === 2 && usage.every(Number.isFinite)) {
      await this.store.put('strava_rate', { usage, limit, at: Date.now() });
    }
  }

  /** Calls still allowed now, from the last seen usage (15-min windows start at :00/:15/:30/:45 UTC). */
  async room() {
    const r = await this.store.get('strava_rate');
    let left = MAX_CALLS - this.calls;
    if (!r) return Math.min(left, 30);
    const now = new Date(), at = new Date(r.at);
    const q = (d) => Math.floor(d.getTime() / 900000), day = (d) => d.toISOString().slice(0, 10);
    const u15 = q(now) === q(at) ? r.usage[0] : 0, uDay = day(now) === day(at) ? r.usage[1] : 0;
    left = Math.min(left, r.limit[0] - 10 - u15, r.limit[1] - 50 - uDay);
    return Math.max(0, left);
  }

  async get(path, params = {}) {
    const tok = await this.token();
    const qs = new URLSearchParams(params).toString();
    const r = await this.fetch(`${API}${path}${qs ? '?' + qs : ''}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (!r.ok) { const e = new Error(`GET ${path}: HTTP ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  }
}

export function activityRow(a, now) {
  return [a.id, a.name ?? null, a.sport_type || a.type || null, a.start_date ?? null, a.start_date_local ?? null,
    a.distance ?? null, a.moving_time ?? null, a.elapsed_time ?? null, a.total_elevation_gain ?? null,
    a.average_speed ?? null, a.max_speed ?? null, a.average_heartrate ?? null, a.max_heartrate ?? null,
    a.average_watts ?? null, a.max_watts ?? null, a.weighted_avg_watts ?? null, a.average_cadence ?? null,
    a.calories || (a.kilojoules ?? null), a.kudos_count ?? null, a.suffer_score ?? null,
    a.achievement_count ?? null, a.pr_count ?? null, a.trainer ? 1 : 0, a.commute ? 1 : 0,
    a.description ?? null, JSON.stringify(a), pyIsoNow(now)];
}
export const UPSERT_ACTIVITY = `INSERT OR REPLACE INTO activities (
  id, name, sport_type, start_date, start_date_local, distance, moving_time, elapsed_time,
  total_elevation_gain, average_speed, max_speed, average_heartrate, max_heartrate, average_watts,
  max_watts, weighted_avg_watts, average_cadence, calories, kudos_count, suffer_score,
  achievement_count, pr_count, trainer, commute, description, raw_json, synced_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

/** Store a watts stream and its derived power efforts / NP (daily_sync.fetch_power_streams). */
export function storeStream(db, aid, watts, now) {
  const ts = pyIsoNow(now);
  db.run('INSERT OR REPLACE INTO activity_streams VALUES (?,?,?)', aid, watts && watts.length ? JSON.stringify(watts) : null, ts);
  if (watts && watts.length) {
    for (const d of POWER_DURATIONS) {
      const w = bestAvgPower(watts, d);
      if (w !== null) db.run('INSERT OR REPLACE INTO power_efforts VALUES (?,?,?)', aid, d, w);
    }
    const np = computeNp(watts);
    if (np !== null) db.run('INSERT OR REPLACE INTO activity_metrics VALUES (?,?,?)', aid, np, ts);
  } else {
    db.run('INSERT OR IGNORE INTO power_efforts VALUES (?,?,?)', aid, -1, null);
  }
  if (db.hasTable('power_mmp')) storeMmp(db, aid, watts);        // B77: power tab curve, right away
}
