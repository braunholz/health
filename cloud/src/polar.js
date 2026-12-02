// Polar AccessLink v3 (backlog B40). Two halves, like strava_webhook.js:
//  1. Worker side: OAuth connect URL with a signed state, /polar/callback, /polar/webhook (HMAC signature check).
//  2. Durable Object side (`host` = the AthleteDO): token exchange + user registration, transaction pull of exercises
//     (summary + FIT -> the normal FIT import, then the usual dedupe), daily activity, sleep and nightly recharge -> health_metrics.
// Off unless the secrets POLAR_CLIENT_ID and POLAR_CLIENT_SECRET are set. Tokens are stored encrypted (TOKEN_ENC_KEY) like Strava's.
// Apple Health keeps precedence: Polar only fills health fields Apple Health did not provide (see fillHealthDays).
import { safeEqual } from './crypto.js';
import { decodeFit, FitError } from './fit/decode.js';
import { buildActivities } from './fit/activity.js';
import { sha1hex } from './files.js';
import { storeFit } from './importer.js';
import { run as dedupeRun } from './model/dedupe.js';
import { parseHealthDays, ALL_HEALTH_FIELDS } from './model/health_ingest.js';
import { RateLimitError } from './strava.js';
import { pyIsoNow } from './util.js';

export const WEBHOOK_PATH = '/polar/webhook';
export const CALLBACK_PATH = '/polar/callback';
const AUTH_URL = 'https://flow.polar.com/oauth2/authorization';
const TOKEN_URL = 'https://polarremote.com/v2/oauth2/token';
const API = 'https://www.polaraccesslink.com/v3';
const API_ORIGIN = 'https://www.polaraccesslink.com';
const STATE_TTL_MS = 10 * 60e3;
const MAX_CALLS = 40;                         // subrequests per pull (Worker limit headroom)
const PULL_EVERY_MS = 50 * 60e3;              // hourly cron pull, plus webhook-triggered ones
const MAX_WEBHOOK_BODY = 8192;
const DEFAULT_BASE = 'https://health-coach-api.post-071.workers.dev';

export const polarEnabled = (env) => !!(env.POLAR_CLIENT_ID && env.POLAR_CLIENT_SECRET);
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } });
const page = (title, msg, status = 200) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:32em;margin:3em auto;padding:0 1em"><h1>${title}</h1><p>${msg}</p>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } });

async function hmac(keyBytes, data) {
  const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, typeof data === 'string' ? enc(data) : data);
}

// ───────────────────────────── Worker side ─────────────────────────────

/** Signed, short-lived OAuth state: base64url(JSON {a: athlete, e: expiry ms}) "." hex HMAC (key derived from TOKEN_ENC_KEY). */
export async function signState(env, athlete, nowMs = Date.now()) {
  if (!env.TOKEN_ENC_KEY) throw new Error('TOKEN_ENC_KEY secret missing');
  const body = b64u(enc(JSON.stringify({ a: athlete, e: nowMs + STATE_TTL_MS })));
  return `${body}.${hex(await hmac(enc(`polar-state:${env.TOKEN_ENC_KEY}`), body))}`;
}
/** -> athlete name, or null for a forged / expired / malformed state. */
export async function verifyState(env, state, nowMs = Date.now()) {
  try {
    const [body, sig] = String(state || '').split('.');
    if (!body || !sig || !env.TOKEN_ENC_KEY) return null;
    if (!safeEqual(sig, hex(await hmac(enc(`polar-state:${env.TOKEN_ENC_KEY}`), body)))) return null;
    const s = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return typeof s.a === 'string' && s.a && Number.isFinite(s.e) && s.e > nowMs ? s.a : null;
  } catch { return null; }
}

/** The callback must be on the workers.dev host (braunholz.com only routes /health/cb*). Override with the var POLAR_REDIRECT_URI. */
export function redirectUri(env, url) {
  if (env.POLAR_REDIRECT_URI) return env.POLAR_REDIRECT_URI;
  return url && url.hostname.endsWith('.workers.dev') ? `${url.origin}${CALLBACK_PATH}` : `${DEFAULT_BASE}${CALLBACK_PATH}`;
}

/** connect / disconnect for the signed-in athlete (called by athleteWrite in index.js after authentication). `who` = athlete name. */
export async function handlePolarOwner(op, request, env, url, who, getStub) {
  if (!polarEnabled(env)) return jsonRes({ ok: false, error: 'polar not configured' }, 503);
  if (op === 'connect') {
    if (!env.TOKEN_ENC_KEY) return jsonRes({ ok: false, error: 'not configured' }, 503);
    const q = new URLSearchParams({ response_type: 'code', client_id: env.POLAR_CLIENT_ID, redirect_uri: redirectUri(env, url), scope: 'accesslink.read_all', state: await signState(env, who) });
    const target = `${AUTH_URL}?${q}`;
    if (request.method === 'GET' && url.searchParams.get('json') !== '1') return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
    return jsonRes({ ok: true, url: target });
  }
  if (request.method !== 'POST') return jsonRes({ ok: false, error: 'method not allowed' }, 405);
  const r = await getStub(who).fetch(new Request('https://athlete/ingest/polar_disconnect', { method: 'POST' }));
  return jsonRes(await r.json(), r.status);
}

/** GET /polar/callback?code=&state= (public, validated by the signed state). */
export async function handlePolarCallback(request, env, url, getStub) {
  if (!polarEnabled(env)) return jsonRes({ ok: false, error: 'not found' }, 404);
  if (request.method !== 'GET') return jsonRes({ ok: false, error: 'method not allowed' }, 405);
  const who = await verifyState(env, url.searchParams.get('state'));
  if (!who) return page('Polar', 'This link is invalid or has expired. Start again from the dashboard.', 400);
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error') || !code || code.length > 512) return page('Polar not connected', 'Polar did not grant access. You can close this page.', 400);
  const r = await getStub(who).fetch(new Request('https://athlete/ingest/polar_connect', { method: 'POST', body: JSON.stringify({ code, redirect_uri: redirectUri(env, url) }) }));
  return r.ok ? page('Polar connected', 'Your Polar data will appear within the hour. You can close this page.')
    : page('Polar not connected', 'Something went wrong while connecting. Try again later.', 502);
}

/** POST /polar/webhook: header Polar-Webhook-Signature = hex HMAC-SHA256(raw body, signature_secret_key). Secret: POLAR_WEBHOOK_SECRET (503 without it). */
export async function handlePolarWebhook(request, env, ctx, getStub) {
  const secret = (env.POLAR_WEBHOOK_SECRET || '').trim();
  if (!polarEnabled(env) || !secret) return jsonRes({ ok: false, error: 'not configured' }, 503);
  if (request.method !== 'POST') return new Response(JSON.stringify({ ok: false, error: 'method not allowed' }), { status: 405, headers: { 'Content-Type': 'application/json', Allow: 'POST' } });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > MAX_WEBHOOK_BODY) return jsonRes({ ok: false, error: 'too large' }, 413);
  const want = hex(await hmac(enc(secret), raw));
  if (!safeEqual((request.headers.get('Polar-Webhook-Signature') || '').trim().toLowerCase(), want)) return jsonRes({ ok: false, error: 'forbidden' }, 403);
  let ev;
  try { ev = JSON.parse(new TextDecoder().decode(raw)); } catch { return jsonRes({ ok: false, error: 'bad event' }, 400); }
  if (!ev || typeof ev !== 'object' || typeof ev.event !== 'string') return jsonRes({ ok: false, error: 'bad event' }, 400);
  if (ev.event === 'PING') return jsonRes({ ok: true });
  const user_id = Number.isSafeInteger(ev.user_id) && ev.user_id > 0 ? ev.user_id : null;
  ctx.waitUntil((async () => {
    try {
      const r = await getStub().fetch(new Request('https://athlete/ingest/polar_event', { method: 'POST', body: JSON.stringify({ event: ev.event.slice(0, 40), user_id }) }));
      if (!r.ok) console.error('polar webhook: athlete answered', r.status);
    } catch (e) { console.error('polar webhook: athlete call failed', String(e && e.message || e)); }
  })());
  return jsonRes({ ok: true });
}

// ───────────────────────────── Durable Object side ─────────────────────────────

export class PolarClient {
  constructor(host) { this.host = host; this.calls = 0; }
  /** Absolute URLs given by Polar are only followed on the AccessLink origin (the bearer token never goes elsewhere). */
  static own(u) { try { return new URL(u).origin === API_ORIGIN; } catch { return false; } }

  async token() {
    const t = await this.host.store.get('polar_oauth');
    if (!t || !t.access_token) throw new Error('no Polar token');
    return t;
  }
  async fetch(url, init = {}) {
    if (this.calls >= MAX_CALLS) throw new RateLimitError('per-run call budget used');
    this.calls++;
    const r = await fetch(url, { ...init, headers: { 'User-Agent': 'HealthCoach/1.0', ...(init.headers || {}) } });
    this.noteLimits(r.headers);
    if (r.status === 429) throw new RateLimitError('Polar rate limit (429)');
    return r;
  }
  /** Polar sends "15min,24h" style pairs: RateLimit-Usage / RateLimit-Limit. */
  noteLimits(h) {
    const pick = (n) => (h.get(n) || '').split(',').map((x) => Number(x.trim()));
    const usage = pick('ratelimit-usage'), limit = pick('ratelimit-limit');
    if (usage.length === 2 && limit.length === 2 && [...usage, ...limit].every(Number.isFinite)) this.host.kvPut('polar_rate', { usage, limit, at: Date.now() });
  }
  /** Calls still allowed now from the last seen usage (the 15-minute window starts at :00/:15/:30/:45 like Strava's; stale windows count as 0). */
  room() {
    const r = this.host.kvGet('polar_rate');
    let left = MAX_CALLS - this.calls;
    if (!r) return left;
    const now = new Date(), at = new Date(r.at);
    const q = (d) => Math.floor(d.getTime() / 900000), day = (d) => d.toISOString().slice(0, 10);
    const u15 = q(now) === q(at) ? r.usage[0] : 0, uDay = day(now) === day(at) ? r.usage[1] : 0;
    return Math.max(0, Math.min(left, r.limit[0] - 10 - u15, r.limit[1] - 50 - uDay));
  }
  async api(method, urlOrPath, { json, accept = 'application/json' } = {}) {
    const t = await this.token();
    const url = urlOrPath.startsWith('http') ? urlOrPath : `${API}${urlOrPath}`;
    if (!PolarClient.own(url)) throw new Error('refusing a foreign URL from Polar');
    const headers = { Authorization: `Bearer ${t.access_token}`, Accept: accept };
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    return this.fetch(url, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  }
  async getJson(url) {
    const r = await this.api('GET', url);
    if (r.status === 204) return null;
    if (!r.ok) { const e = new Error(`Polar GET: HTTP ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  }
}

const status = (host) => host.kvGet('polar_status') || {};
const setStatus = (host, patch) => host.kvPut('polar_status', { ...status(host), ...patch });
const g = (o, k) => (o ? (o[k] ?? o[k.replace(/-/g, '_')]) : undefined);

/** OAuth code -> token, then register the user (409 = already registered, fine). Tokens are stored encrypted. */
export async function polarConnect(host, { code, redirect_uri }) {
  const env = host.env;
  if (!polarEnabled(env)) return { ok: false, error: 'polar not configured', status: 503 };
  const basic = btoa(`${env.POLAR_CLIENT_ID}:${env.POLAR_CLIENT_SECRET}`);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(code || '') });
  if (redirect_uri) body.set('redirect_uri', redirect_uri);
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { Authorization: `Basic ${basic}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'HealthCoach/1.0' }, body });
  if (!r.ok) { setStatus(host, { error: `token exchange failed: HTTP ${r.status}` }); return { ok: false, error: 'token exchange failed', status: 502 }; }
  const d = await r.json();
  const userId = Number(d.x_user_id);
  if (!d.access_token || !Number.isSafeInteger(userId)) return { ok: false, error: 'bad token response', status: 502 };
  let member = host.kvGet('polar_member');
  if (!member) { member = crypto.randomUUID(); host.kvPut('polar_member', member); }
  const reg = await fetch(`${API}/users`, { method: 'POST', headers: { Authorization: `Bearer ${d.access_token}`, Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'HealthCoach/1.0' }, body: JSON.stringify({ 'member-id': member }) });
  if (!reg.ok && reg.status !== 409) { setStatus(host, { error: `user registration failed: HTTP ${reg.status}` }); return { ok: false, error: 'registration failed', status: 502 }; }
  await host.store.put('polar_oauth', { access_token: d.access_token, user_id: userId, token_type: d.token_type || 'bearer' });
  host.kvPut('polar_status', { connected_at: pyIsoNow(), last_pull: null, last_ok: null, error: null, counts: null, unauthorized: false });
  const p = host.kvGet('pending') || {};
  host.kvPut('pending', { ...p, polar: true });             // first pull right away
  await host.armAlarm(Date.now() + 1000);
  return { ok: true, connected: true };
}

/** Deregister at Polar (best effort), forget the token. Imported data stays (the athlete's own history). */
export async function polarDisconnect(host) {
  const t = await host.store.get('polar_oauth').catch(() => null);
  let remote = null;
  if (t && t.access_token && polarEnabled(host.env)) {
    try {
      const r = await fetch(`${API}/users/${t.user_id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${t.access_token}`, 'User-Agent': 'HealthCoach/1.0' } });
      remote = r.status;
    } catch (e) { remote = 'error'; }
  }
  host.kvDel('polar_oauth'); host.kvDel('polar_status'); host.kvDel('polar_rate'); host.kvDel('polar_member');
  const p = host.kvGet('pending') || {};
  if (p.polar) host.kvPut('pending', { ...p, polar: false });
  return { ok: true, connected: false, remote };
}

/** Webhook hint: only queues a pull when the Polar user id is this athlete's (or absent). Nothing from the event is stored. */
export async function polarEvent(host, ev) {
  if (!polarEnabled(host.env)) return { ok: true, ignored: 'off' };
  const t = await host.store.get('polar_oauth').catch(() => null);
  if (!t) return { ok: true, ignored: 'not connected' };
  if (ev.user_id && ev.user_id !== t.user_id) { setStatus(host, { ignored: (status(host).ignored || 0) + 1 }); return { ok: true, ignored: 'other user' }; }
  setStatus(host, { last_event: { at: pyIsoNow(), event: String(ev.event || '').slice(0, 40) } });
  const p = host.kvGet('pending') || {};
  host.kvPut('pending', { ...p, polar: true });
  await host.armAlarm(Date.now() + 2000);
  return { ok: true, queued: true };
}

/** Called from the DO tick: pull when queued by a webhook or when the last pull is older than ~50 min. Null = nothing to do. */
export async function polarStep(host, trigger, now = new Date()) {
  if (!polarEnabled(host.env)) return null;
  const st = status(host);
  if (!st.connected_at || st.unauthorized) return null;
  const p = host.kvGet('pending') || {};
  const since = st.last_pull ? Date.now() - Date.parse(st.last_pull) : Infinity;
  if (!p.polar && since < PULL_EVERY_MS) return null;
  if (p.polar) host.kvPut('pending', { ...p, polar: false });
  return polarPull(host, p.polar ? 'webhook' : trigger, now);
}

const HEALTH_SOURCE = 'polar';
const hhmm = (iso) => { const m = /T(\d\d):(\d\d)/.exec(iso || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const dayOf = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Polar sleep night -> health_metrics fields (date = wake-up date). Durations are seconds. */
export function mapSleep(n) {
  const date = dayOf(n.date); if (!date) return null;
  const light = num(n.light_sleep), deep = num(n.deep_sleep), rem = num(n.rem_sleep), intr = num(n.total_interruption_duration);
  const o = { date };
  if (light != null && deep != null && rem != null) o.sleep_hours = (light + deep + rem) / 3600;
  if (deep != null) o.sleep_deep_min = deep / 60;
  if (rem != null) o.sleep_rem_min = rem / 60;
  if (light != null) o.sleep_core_min = light / 60;           // Polar "light" ~ Apple "core"
  if (intr != null) o.sleep_awake_min = intr / 60;
  const t0 = Date.parse(n.sleep_start_time), t1 = Date.parse(n.sleep_end_time);
  if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) o.sleep_inbed_min = (t1 - t0) / 60000;
  const on = hhmm(n.sleep_start_time), wk = hhmm(n.sleep_end_time);
  if (wk != null) o.sleep_wake_min = wk;
  if (on != null) o.sleep_onset_min = dayOf(n.sleep_start_time) < date ? on - 1440 : on;   // evening before -> negative (no time zone needed)
  return o;
}
/** Polar Nightly Recharge -> HRV (RMSSD, ms) in hrv_rmssd_ms, average night heart rate in hr_night_min, breathing rate. */
export function mapRecharge(r) {
  const date = dayOf(r.date); if (!date) return null;
  const o = { date };
  const hrv = num(r.heart_rate_variability_avg), hr = num(r.heart_rate_avg), br = num(r.breathing_rate_avg);
  if (hrv != null) o.hrv_rmssd_ms = hrv;           // RMSSD: own column, Apple's SDNN fields stay untouched
  if (hr != null) o.hr_night_min = hr;             // average night heart rate into the night HR field (not resting HR)
  if (br != null) o.resp_rate = br;
  return o;
}
/** Polar daily activity summary -> steps and active energy. */
export function mapActivity(a) {
  const date = dayOf(g(a, 'date')); if (!date) return null;
  const o = { date };
  const steps = num(g(a, 'active-steps')), kcal = num(g(a, 'active-calories'));
  if (steps != null) o.steps = steps;
  if (kcal != null) o.active_kcal = kcal;
  return o;
}

/**
 * Upsert Polar day rows with Apple Health first: a field that already has a value is never overwritten, except in a row that
 * only Polar has written (source 'polar'; later Polar pulls may refine its own values). A later Apple Health upload overwrites
 * Polar's values as usual (its upsert is COALESCE(new, old)). The row's `source` stays Apple's once Apple wrote it.
 */
export function fillHealthDays(db, days, ts) {
  const cols = ALL_HEALTH_FIELDS;
  const sql = `INSERT INTO health_metrics (date, ${cols.join(', ')}, source, imported_at)
    VALUES (?${', ?'.repeat(cols.length)}, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      ${cols.map((k) => `${k} = CASE WHEN source = '${HEALTH_SOURCE}' THEN COALESCE(excluded.${k}, ${k}) ELSE COALESCE(${k}, excluded.${k}) END`).join(',\n      ')},
      source = COALESCE(source, excluded.source), imported_at = COALESCE(imported_at, excluded.imported_at)`;
  for (const d of days) db.run(sql, d.date, ...cols.map((k) => (k in d ? d[k] : null)), HEALTH_SOURCE, ts);
}

/** One transaction: POST creates it (204 = nothing new), the listing is fetched, `each(url)` runs per item, PUT commits. */
async function transaction(c, uid, kind, listKey, each) {
  const r = await c.api('POST', `/users/${uid}/${kind}-transactions`);
  if (r.status === 204) return { n: 0 };
  if (!r.ok) { const e = new Error(`Polar ${kind}-transactions: HTTP ${r.status}`); e.status = r.status; throw e; }
  const tx = await r.json();
  const uri = tx['resource-uri'] || tx.resource_uri;
  if (!uri || !PolarClient.own(uri)) throw new Error('bad transaction response');
  const list = await c.getJson(uri);
  const urls = (list && (list[listKey] || list[listKey.replace(/-/g, '_')])) || [];
  let ok = true;
  for (const u of urls) { if (c.room() < 3) throw new RateLimitError('rate budget'); if (!(await each(u))) ok = false; }
  if (ok) { const cr = await c.api('PUT', uri); if (!cr.ok && cr.status !== 204) console.warn('polar commit', kind, cr.status); }
  return { n: urls.length, committed: ok };
}

/** Pull exercises (FIT import), daily activity, sleep and nightly recharge. Never throws; the outcome is in polar_status. */
export async function polarPull(host, trigger, now = new Date()) {
  const c = new PolarClient(host);
  const out = { trigger, exercises: 0, imported: 0, skipped: 0, days: 0, dedupe: null, error: null };
  const days = new Map();
  const addDay = (o) => { if (o) days.set(o.date, { ...(days.get(o.date) || {}), ...o }); };
  let starts = [];
  try {
    const t = await c.token(), uid = t.user_id;
    // 1. exercises: summary + FIT -> the FIT importer's storeFit; committed only when every exercise was handled
    await transaction(c, uid, 'exercise', 'exercises', async (url) => {
      const sum = await c.getJson(url);
      out.exercises++;
      const fr = await c.api('GET', `${url}/fit`, { accept: '*/*' });
      if (fr.status === 404 || fr.status === 204) { out.skipped++; return true; }   // no FIT (manual entry, no sensor data): nothing to import
      if (!fr.ok) { const e = new Error(`Polar exercise FIT: HTTP ${fr.status}`); e.status = fr.status; throw e; }
      const u8 = new Uint8Array(await fr.arrayBuffer());
      const id = String((sum && sum.id) || url.split('/').pop()).replace(/[^\w-]/g, '').slice(0, 40);
      let acts;
      try { acts = await buildActivities(decodeFit(u8), `polar-${id}.fit`, await sha1hex(u8)); }
      catch (e) { if (e instanceof FitError) { out.skipped++; console.warn('polar exercise', id, e.message); return true; } throw e; }
      for (const act of acts) {
        act.raw.polar = { exercise_id: id, device: (sum && sum.device) || null };
        const r = storeFit(host.db, host.ctx, act, now);
        if (r.action === 'inserted') out.imported++;
        starts.push(r.start_date);
      }
      return true;
    });
    // 2. daily activity (steps, active energy)
    await transaction(c, uid, 'activity', 'activity-log', async (url) => { addDay(mapActivity(await c.getJson(url))); return true; });
    // 3. sleep and nightly recharge: the last 28 days, not transactional (idempotent)
    if (c.room() >= 2) {
      const sl = await c.getJson(`${API}/users/sleep`);
      for (const n of (sl && sl.nights) || []) addDay(mapSleep(n));
      const rc = await c.getJson(`${API}/users/nightly-recharge`);
      for (const r of (rc && rc.recharges) || []) addDay(mapRecharge(r));
    }
  } catch (e) {
    out.error = String(e && e.message || e);
    if (e && e.status === 401) { setStatus(host, { unauthorized: true }); out.error = 'unauthorized (token revoked at Polar): reconnect'; }
  }
  // what was fetched is stored even when a later step failed
  const rows = parseHealthDays({ days: [...days.values()] }) || [];
  if (rows.length) { host.ctx.storage.transactionSync(() => fillHealthDays(host.db, rows, pyIsoNow(now))); out.days = rows.length; }
  if (starts.length) {
    const since = starts.sort()[0].slice(0, 10);
    const [n, added, removed] = dedupeRun(host.db, since, now);
    out.dedupe = { n, added, removed };
  }
  if (out.imported || out.days) host.kvPut('dirty', true);
  const rl = out.error && /rate limit|budget/.test(out.error);
  if (rl) { const p = host.kvGet('pending') || {}; host.kvPut('pending', { ...p, polar: true }); }   // retry at the next tick
  out.calls = c.calls;
  setStatus(host, { last_pull: pyIsoNow(now), last_ok: out.error ? status(host).last_ok || null : pyIsoNow(now), error: out.error,
    counts: { exercises: out.exercises, imported: out.imported, skipped: out.skipped, days: out.days }, rate_limited: !!rl });
  return out;
}

/** For /admin/status: never contains tokens. */
export function polarStatus(host) {
  const st = status(host);
  return { enabled: polarEnabled(host.env), connected: !!st.connected_at && !st.unauthorized, connected_at: st.connected_at || null,
    last_pull: st.last_pull || null, last_ok: st.last_ok || null, error: st.error || null, unauthorized: !!st.unauthorized,
    counts: st.counts || null, rate: host.kvGet('polar_rate'), rate_limited: !!st.rate_limited, last_event: st.last_event || null,
    ignored: st.ignored || 0, webhook_secret: !!(host.env.POLAR_WEBHOOK_SECRET || '').trim() };
}
export const polarConnected = (host) => { const st = status(host); return !!st.connected_at && !st.unauthorized; };
