// One Durable Object per athlete: their SQLite database (same tables as the Mac's strava.db),
// the Strava sync, the ingest of Apple Health / coach feedback, and the cached outputs
// (dashboard page + app JSON files), rebuilt whenever the data changes.
import { DurableObject } from 'cloudflare:workers';
import { DOSql } from './db.js';
import { IMPORT_TABLES } from './schema.js';
import { migrate } from './migrate.js';
import { backupKey, prune, writeBackup } from './backup.js';
import { Exporter } from './model/export.js';
import { generateHtml } from './model/html.js';
import { parseSitemap, SITEMAP_URL } from './model/workouts.js';
import { validSetting, MODE_PREFS, TERMS_PREFS, FOCUS_PREFS, STYLE_PREFS, CRUNCH_PREFS, RHYTHM_PREFS, SPORT_PREFS, cleanModules, cleanVenue, cleanStrength } from './model/load_model.js';
import { cleanLocation, loadWeather } from './weather.js';
import { run as dedupeRun } from './model/dedupe.js';
import { RateLimitError, StravaClient, UPSERT_ACTIVITY, activityRow, storeStream } from './strava.js';
import { localDate, phpGmdateC, pyIsoNow } from './util.js';
import { open, seal } from './crypto.js';
import { Importer } from './importer.js';
import { parseHealthDays, upsertHealthDays } from './model/health_ingest.js';
import { applyGearOp, GearError, gearServicesObject } from './model/gear_service.js';
import { apply as applyExclusions, MARK_REASONS, setMark } from './model/exclusions.js';
import { coachChatRoute, coachUsage } from './coach_chat.js';
import { consentRoute } from './consent.js';
import { weeklyReview } from './coach_review.js';
import { exportResponse, exportStep, markFailed, pruneExports, startExport } from './data_export.js';
import { receiveEvent, webhookStatus, webhookStep, removeActivity } from './strava_webhook.js';
import { polarConnect, polarConnected, polarDisconnect, polarEnabled, polarEvent, polarPull, polarStatus, polarStep } from './polar.js';
import DASHBOARD from '../assets/dashboard.html';
import ENGINE from '../assets/coach_engine.js.txt';
import OVERRIDE from '../assets/static_override.html';
import GEOJSON from '../assets/countries.geojson.txt';

const CHUNK = 1_000_000;
const TYPES = { 'summary.json': 'application/json; charset=utf-8', 'coach.json': 'application/json; charset=utf-8',
  'activities.json': 'application/json; charset=utf-8', 'tracks.json': 'application/json; charset=utf-8',
  'power.json': 'application/json; charset=utf-8',
  'coach_engine.js': 'application/javascript; charset=utf-8', 'index.html': 'text/html; charset=utf-8',
  'static.json': 'application/json; charset=utf-8' };
const PLAN_TYPES = ['block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip'];
const FB_TYPES = ['avail', 'pattern', 'feel', 'sick', 'well', 'rpe', 'core', 'lthr', 'hrmode', 'terms', 'focus', 'modules', 'style', 'crunch', 'rhythm', 'sport', 'runpace', 'venue', 'strength', 'event', 'home_location', 'note', ...PLAN_TYPES];
// Season plan inputs (B59), same rules as load_model.clean_plan (Python, Mac inbox) and _planInputs in coach_engine.js:
//   block {from, to, reason holiday|travel|illness|other} (1-60 days), week_easy {monday}, long_day {weekday 1-7 | null},
//   hours_week {monday?, hours 0-40 | null}, move {from, to}, skip {date}; delete = the same id with value null.
// `date` (kept for the 90-day window of the export) is the last day the entry matters: block → to, move → the later day.
const BLOCK_REASONS = ['holiday', 'travel', 'illness', 'other'];
const isoDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))
  && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
function planFields(e, row) {
  delete row.date;
  if ('value' in e && e.value === null) { row.value = null; return row; }   // deleted
  const t = e.type;
  if (t === 'block') {
    if (!isoDay(e.from) || !isoDay(e.to) || e.to < e.from) return null;
    if ((Date.parse(`${e.to}T12:00:00Z`) - Date.parse(`${e.from}T12:00:00Z`)) / 864e5 > 59) return null;
    Object.assign(row, { from: e.from, to: e.to, date: e.to, reason: BLOCK_REASONS.includes(e.reason) ? e.reason : 'other' });
  } else if (t === 'week_easy') {
    if (!isoDay(e.monday)) return null;
    Object.assign(row, { monday: e.monday, date: e.monday });
  } else if (t === 'long_day') {
    if (e.weekday == null) row.weekday = null;
    else if (numeric(e.weekday) && Number.isInteger(Number(e.weekday)) && Number(e.weekday) >= 1 && Number(e.weekday) <= 7) row.weekday = Number(e.weekday);
    else return null;
  } else if (t === 'hours_week') {
    if (e.hours == null) row.hours = null;
    else if (numeric(e.hours) && Number(e.hours) >= 0 && Number(e.hours) <= 40) row.hours = Math.round(Number(e.hours) * 4) / 4;
    else return null;
    if (e.monday != null) { if (!isoDay(e.monday)) return null; row.monday = e.monday; row.date = e.monday; }
  } else if (t === 'move') {
    if (!isoDay(e.from) || !isoDay(e.to) || e.from === e.to) return null;
    Object.assign(row, { from: e.from, to: e.to, date: e.from > e.to ? e.from : e.to });
  } else if (t === 'skip') {
    if (!isoDay(e.date)) return null;
    row.date = e.date;
  }
  return row;
}
// Races (B08): {type:'event', date, name, priority|value A|B|C, sport, duration_h | distance_km, elevation_m, notes};
// delete = same id with value null. Same rules as load_model.clean_event (Python, Mac inbox).
const EV_PRIO = ['A', 'B', 'C'];
const EV_SPORTS = ['road', 'gravel', 'mtb', 'granfondo', 'tt', 'run', 'trail', 'triathlon', 'duathlon', 'other'];
// B85: standard race distances (run: 5k, 10k, half, marathon; triathlon: sprint, olympic, 70.3, full; duathlon: sprint, standard)
const EV_DISTANCES = ['5k', '10k', 'hm', 'm', 'sprint', 'olympic', '70.3', 'full', 'standard'];
const evText = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
function eventFields(e, row) {
  const num = (v, lo, hi) => (numeric(v) && Number(v) > lo && Number(v) <= hi ? Math.round(Number(v) * 100) / 100 : undefined);
  if (EV_PRIO.includes(e.priority)) row.priority = e.priority;
  if ('value' in e) row.value = EV_PRIO.includes(e.value) ? e.value : null;
  if (row.value === null || (!row.priority && !row.value)) { row.value = null; return row; }   // deleted (the app omits a nil value)
  if (!row.date) return null;
  const name = evText(e.name, 80), notes = evText(e.notes, 500);
  if (name) row.name = name;
  if (notes) row.notes = notes;
  row.sport = EV_SPORTS.includes(e.sport) ? e.sport : 'other';
  const h = num(e.duration_h, 0, 48), km = num(e.distance_km, 0, 2000), el = num(e.elevation_m, -1, 20000);
  if (h !== undefined) row.duration_h = h;
  if (km !== undefined) row.distance_km = km;
  if (el !== undefined) row.elevation_m = el;
  if (EV_DISTANCES.includes(e.race_distance)) row.race_distance = e.race_distance;
  return row;
}
const FB_TAGS = ['legs', 'stress', 'sleep', 'sore'];
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numeric = (v) => isNum(v) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

// Free-text note (coach chat): {date, text ≤ 280}; stored and handed to the engine as context only. Delete = same id with value null.
function noteFields(e, row) {
  if ('value' in e && e.value === null) { delete row.date; row.value = null; return row; }
  const text = evText(e.text, 280);
  if (!row.date || !text) return null;
  row.text = text;
  return row;
}
/** One feedback entry as the app / chat sends it → the cleaned row to store, or null (invalid: dropped). Shared by feedback ingest and coach chat. */
export function cleanFeedback(e) {
  if (!e || typeof e !== 'object' || !FB_TYPES.includes(e.type)) return null;
  const id = String(e.id ?? '').replace(/[^\w-]/g, '');
  if (!id || id.length > 60) return null;
  const row = { id, type: e.type };
  if (typeof e.created === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(e.created)) row.created = e.created;
  if (typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) row.date = e.date;
  if (e.type === 'event') return eventFields(e, row) ? row : null;
  if (e.type === 'note') return noteFields(e, row);
  if (e.type === 'modules') {                      // B62: Coach module overrides {id: true|false}; value null = back to the preset
    delete row.date;
    if (e.value === null) { row.value = null; return row; }
    const m = cleanModules(e.modules);
    if (!m) return null;
    row.modules = m; return row;
  }
  if (e.type === 'venue') {                        // B82: indoor / outdoor per weekday {venue: {"1": auto|indoor|outdoor, …}}; the entry replaces the whole map
    delete row.date;
    const v = cleanVenue(e.venue);
    if (!v) return null;
    row.venue = v; return row;
  }
  if (e.type === 'strength') {                     // B93: strength profile {strength: {...}} (the entry replaces the whole profile); value null clears it
    delete row.date;
    if ('value' in e && e.value === null) { row.value = null; return row; }
    const p = cleanStrength(e.strength);
    if (!p) return null;
    row.strength = p; return row;
  }
  if (PLAN_TYPES.includes(e.type)) return planFields(e, row) ? row : null;
  if (e.type === 'home_location') {                // B16: only a rounded pair (2 decimals, about 1 km) is ever stored; value null clears it
    const loc = cleanLocation(e.lat, e.lon);
    delete row.date;
    if (loc) { row.lat = loc.lat; row.lon = loc.lon; return row; }
    return e.lat == null && e.lon == null ? row : null;       // no coordinates (the app omits a nil value) = cleared
  }
  if ('minutes' in e) row.minutes = numeric(e.minutes) ? Math.max(0, Math.min(600, Math.trunc(Number(e.minutes)))) : null;
  if ('value' in e) {
    const v = e.value;
    row.value = numeric(v) ? Number(v)
      : ['neck', 'body'].includes(v) || (e.type === 'hrmode' && MODE_PREFS.includes(v)) || (e.type === 'terms' && TERMS_PREFS.includes(v))
        || (e.type === 'focus' && FOCUS_PREFS.includes(v)) || (e.type === 'style' && STYLE_PREFS.includes(v))
        || (e.type === 'crunch' && CRUNCH_PREFS.includes(v)) || (e.type === 'rhythm' && RHYTHM_PREFS.includes(v))
        || (e.type === 'sport' && SPORT_PREFS.includes(v)) ? v : null;
  }
  if (numeric(e.activity)) row.activity = Math.trunc(Number(e.activity));
  if (Array.isArray(e.tags)) row.tags = e.tags.filter((t) => FB_TAGS.includes(t));
  if (e.days && typeof e.days === 'object') {
    const days = {};
    for (const [k, m] of Object.entries(e.days)) if (/^[1-7]$/.test(k)) days[k] = numeric(m) ? Math.max(0, Math.min(600, Math.trunc(Number(m)))) : null;
    row.days = days;
  }
  return validSetting(row) ? row : null;              // lthr 120-210 | null, hrmode auto/hr/power
}

export class AthleteDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new DOSql(ctx.storage.sql);
    ctx.blockConcurrencyWhile(async () => {
      const r = migrate(this.db, (f) => ctx.storage.transactionSync(f));
      if (r.applied.length || r.newer) console.log('schema', JSON.stringify(r));
    });
  }

  // ── tiny JSON key-value store in SQLite ──
  kvGet(key) { const r = this.db.one('SELECT value FROM kv WHERE key=?', key); return r ? JSON.parse(r.value) : null; }
  kvPut(key, value) { this.db.run('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES (?,?,?)', key, JSON.stringify(value), pyIsoNow()); }
  kvDel(key) { this.db.run('DELETE FROM kv WHERE key=?', key); }
  /** Alarm at `at` (ms) unless one is already due earlier. */
  async armAlarm(at) { const cur = await this.ctx.storage.getAlarm(); if (cur === null || cur > at) await this.ctx.storage.setAlarm(at); }
  // Strava app credentials and OAuth tokens are stored encrypted (AES-GCM, key = TOKEN_ENC_KEY secret)
  get store() {
    const SECRET = ['strava_oauth', 'strava_app', 'polar_oauth'];
    return {
      get: async (k) => (SECRET.includes(k) ? open(this.env, this.kvGet(k), k) : this.kvGet(k)),
      put: async (k, v) => this.kvPut(k, SECRET.includes(k) ? await seal(this.env, v, k) : v),
    };
  }

  /** Account athletes ("u-…") keep originals under files/<athlete>/ in R2; the owner's athletes keep files/<sha1>. The name comes from
   *  the Worker (X-Athlete, always overwritten there) and is remembered for alarms and cron. */
  fileScope() { const n = this.kvGet('athlete_key'); return /^u-[\w-]{8,64}$/.test(n || '') ? n : null; }
  noteAthlete(request) {
    const n = request.headers.get('X-Athlete');
    if (n && /^[\w-]{1,80}$/.test(n) && this.kvGet('athlete_key') !== n) this.kvPut('athlete_key', n);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    this.noteAthlete(request);
    try {
      if (p.startsWith('/out/')) return this.serve(decodeURIComponent(p.slice(5)), request);
      if (p === '/ingest/health') return this.ingestHealth(await request.json().catch(() => null));
      if (p === '/ingest/feedback') return this.ingestFeedback(await request.json().catch(() => null));
      if (p === '/ingest/coach_chat' || p === '/ingest/coach_chat_apply') return coachChatRoute(this, request, url, { cleanFeedback });
      if (p === '/ingest/consent') return consentRoute(this, request);
      if (p === '/ingest/sync_request') return this.syncRequest();
      if (p === '/ingest/polar_connect') { const r = await polarConnect(this, await request.json().catch(() => ({}))); return json({ ok: r.ok, error: r.error, connected: r.connected }, r.ok ? 200 : r.status); }   // B40, validated by the Worker (signed state)
      if (p === '/ingest/polar_disconnect') return json(await polarDisconnect(this));
      if (p === '/ingest/polar_event') return json(await polarEvent(this, await request.json().catch(() => ({}))));   // signature checked by the Worker
      if (p === '/admin/polar_pull') return json({ ok: true, ...(polarEnabled(this.env) && polarConnected(this) ? await polarPull(this, 'admin') : { error: 'not connected' }) });
      if (p === '/ingest/strava_event') return json(await receiveEvent(this, await request.json().catch(() => ({}))));   // validated by the Worker (strava_webhook.js)
      if (p === '/ingest/activity_exclude') return this.ingestActivityExclude(await request.json().catch(() => null));
      if (p === '/ingest/gear_service') return request.method === 'GET'
        ? json({ ok: true, services: gearServicesObject(this.db) })
        : this.ingestGearService(await request.json().catch(() => null));
      if (p === '/ingest/export_start') { this.exportAthlete(url); return this.exportStart(); }
      if (p.startsWith('/ingest/export/')) return exportResponse(this.db, this.env.FILES, this.exportAthlete(url), p.slice(15), url.searchParams.get('status') === '1');
      if (p === '/cron') return json(await this.tick('cron'));
      if (p === '/cron_backup') return json(await this.backup(url.searchParams.get('athlete') || 'default'));
      if (p === '/health') return json(this.health());
      if (p.startsWith('/ingest/import')) return this.importRoute(p, url, request);
      if (p === '/admin/export') return this.exportDump(url.searchParams.get('files') === '1');
      if (p === '/admin/wipe') {                     // scratch athletes only
        if ((this.kvGet('athlete_name') || '') === (this.env.DEFAULT_ATHLETE || 'default') || this.db.one("SELECT 1 AS x FROM config WHERE key='athlete'"))
          return json({ ok: false, error: 'refusing to wipe a real athlete' }, 403);
        this.db.run('DELETE FROM coach_chat');          // chat history goes with the athlete (deleteAll covers it too)
        await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll();
        return json({ ok: true, wiped: true });
      }
      if (p === '/account/empty') {                  // Worker-internal (owner claim): no data of any kind yet?
        const n = (t) => this.db.one(`SELECT COUNT(*) AS n FROM ${t}`).n;
        return json({ ok: true, empty: ['activities', 'health_metrics', 'coach_feedback', 'files', 'gear'].every((t) => n(t) === 0) });
      }
      if (p === '/account/wipe') {                   // Worker-internal (account deletion, src/auth/index.js); only accounts' own athletes "u-<id>", never "default"
        const name = url.searchParams.get('athlete') || '';
        if (!/^u-[\w-]{8,64}$/.test(name)) return json({ ok: false, error: 'refusing to wipe this athlete' }, 403);
        const bucket = this.env.BACKUPS || this.env.FILES;
        if (bucket) { let cursor; do { const l = await bucket.list({ prefix: `backups/${name}/`, cursor }); if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key)); cursor = l.truncated ? l.cursor : undefined; } while (cursor); }
        for (const prefix of [`exports/${name}/`, `files/${name}/`]) {   // exports and the account's original uploads (both live in FILES)
          const bucket = this.env.FILES || this.env.BACKUPS;
          if (bucket) { let cursor; do { const l = await bucket.list({ prefix, cursor }); if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key)); cursor = l.truncated ? l.cursor : undefined; } while (cursor); }
        }
        this.db.run('DELETE FROM coach_chat');          // same as /admin/wipe: chat history goes with the account
        await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll();
        return json({ ok: true, wiped: true });
      }
      if (p === '/admin/recheck') {                  // re-apply exclusion rules + duplicate detection
        const ex = applyExclusions(this.db), [n, added, removed] = dedupeRun(this.db, null);
        this.kvPut('dirty', true);
        return json({ ok: true, excluded: { n: ex[0], added: ex[1], removed: ex[2] }, duplicates: { n, added, removed } });
      }
      if (p === '/admin/status') return json(await this.status());
      if (p === '/admin/coach_review') {            // test trigger: ignores the Monday / once-a-week rule, honours chat switch, cap and no-data
        const n = url.searchParams.get('now'), now = n ? new Date(n) : new Date();
        if (Number.isNaN(now.getTime())) return json({ ok: false, error: 'bad now' }, 400);
        return json({ ok: true, ...(await weeklyReview(this, { cleanFeedback }, now, { force: true })) });
      }
      if (p === '/admin/coach_usage') return json(coachUsage(this, Number(url.searchParams.get('months')) || 3));
      if (p === '/admin/backup') return json(await this.backup(url.searchParams.get('athlete') || this.env.DEFAULT_ATHLETE || 'default'));
      if (p === '/admin/files_r2') return json(await this.filesR2(url.searchParams.get('step') || 'status', Number(url.searchParams.get('limit')) || 20));
      if (p === '/admin/import') return json(this.importRows(await request.json()));
      if (p === '/admin/rebuild') {
        const b = await request.json().catch(() => ({}));
        return json(await this.rebuild({ now: b.now ? new Date(b.now) : new Date(), force: true }));
      }
      if (p === '/admin/sync') return json(await this.sync('admin'));
      if (p === '/admin/strava_tokens') {
        const b = await request.json();
        if (!b.access_token && !b.refresh_token) return json({ ok: false, error: 'no token' }, 400);
        await this.store.put('strava_oauth', { access_token: b.access_token || null, refresh_token: b.refresh_token || null,
          expires_at: Number(b.expires_at) || 0 });
        this.kvDel('strava_deauth');                    // new tokens = re-authorized (webhook deauthorization flag)
        return json({ ok: true, expires_at: Number(b.expires_at) || 0 });
      }
      if (p === '/admin/strava_app') {                // the athlete's own Strava API application
        const b = await request.json();
        if (!b.client_id || !b.client_secret) return json({ ok: false, error: 'client_id and client_secret required' }, 400);
        await this.store.put('strava_app', { client_id: String(b.client_id), client_secret: String(b.client_secret) });
        return json({ ok: true });
      }
      if (p === '/admin/kv') {
        const b = await request.json();
        if (b.key === 'whatsonzwift_xml') { this.kvPut('whatsonzwift_pages', { pages: parseSitemap(b.value), at: Date.now() }); return json({ ok: true }); }
        return json({ ok: false, error: 'unknown key' }, 400);
      }
      return json({ ok: false, error: 'not found' }, 404);
    } catch (e) {
      console.error(p, e && e.stack || e);
      return json({ ok: false, error: String(e && e.message || e) }, 500);
    }
  }

  // ── outputs ──
  serve(name, request) {
    const o = this.db.one('SELECT * FROM outputs WHERE name=?', name);
    if (!o) return json({ ok: false, error: 'not built yet' }, 404);
    const headers = { 'Content-Type': o.content_type, ETag: `"${o.etag}"`, 'Cache-Control': 'no-cache',
      'Last-Modified': new Date(o.updated_at).toUTCString(), 'X-Content-Type-Options': 'nosniff' };
    if ((request.headers.get('If-None-Match') || '').includes(o.etag)) return new Response(null, { status: 304, headers });
    if (request.method === 'HEAD') return new Response(null, { headers: { ...headers, 'Content-Length': String(o.size) } });
    const sql = this.db;
    let i = 0;
    const body = new ReadableStream({
      pull(ctrl) {
        if (i >= o.chunks) { ctrl.close(); return; }
        const r = sql.one('SELECT data FROM output_chunks WHERE name=? AND idx=?', name, i++);
        ctrl.enqueue(new Uint8Array(r.data));
      },
    });
    return new Response(body, { headers: { ...headers, 'Content-Length': String(o.size) } });
  }

  async putOutput(name, text, now) {
    const bytes = new TextEncoder().encode(text);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 12)
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    const old = this.db.one('SELECT etag FROM outputs WHERE name=?', name);
    if (old && old.etag === hash) return false;
    const n = Math.max(1, Math.ceil(bytes.length / CHUNK));
    this.ctx.storage.transactionSync(() => {
      this.db.run('DELETE FROM output_chunks WHERE name=?', name);
      for (let i = 0; i < n; i++) this.db.run('INSERT INTO output_chunks VALUES (?,?,?)', name, i, bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
      this.db.run('INSERT OR REPLACE INTO outputs VALUES (?,?,?,?,?,?)', name, hash, TYPES[name] || 'application/octet-stream',
        bytes.length, n, now.toISOString());
    });
    return true;
  }

  async sitemapPages() {
    let s = this.kvGet('whatsonzwift_pages');
    if (!s || Date.now() - s.at > 7 * 86400e3) {
      try {
        const r = await fetch(SITEMAP_URL, { headers: { 'User-Agent': 'HealthCoach/1.0 (personal training dashboard)' } });
        if (r.ok) { s = { pages: parseSitemap(await r.text()), at: Date.now() }; this.kvPut('whatsonzwift_pages', s); }
      } catch (e) { console.warn('sitemap', String(e)); }
    }
    return s ? s.pages : [];
  }

  async rebuild({ now = new Date(), force = false } = {}) {
    const t0 = Date.now(), r0 = this.db.read, w0 = this.db.written;
    try {          // B84: rules may have changed (or new peak data arrived): re-evaluate; duplicates depend on exclusions
      const [, added, removed] = applyExclusions(this.db, now);
      if (added || removed) dedupeRun(this.db, null, now);
    } catch (e) { console.warn('exclusions not applied', String(e)); }
    const pages = await this.sitemapPages();
    const weather = (await this.weather(now)).data;       // cached ~3 h; null without a home location (B16)
    const ex = new Exporter(this.db, { now, tz: this.env.TIMEZONE || 'Europe/Berlin', pages, weather,
      geojson: () => GEOJSON, mapKey: '', envWeight: Number(this.env.BODY_WEIGHT_KG) || null,
      strava: { enabled: (this.env.SYNC_ENABLED || 'off') === 'on', deauthorized: !!this.kvGet('strava_deauth') },
      polar: { enabled: polarEnabled(this.env), connected: polarConnected(this) } });
    const res = ex.build(ENGINE);
    const html = generateHtml(res.static, { dashboard: DASHBOARD, engine: ENGINE, override: OVERRIDE });
    const changed = [];
    for (const [name, text] of [...Object.entries(res.app), ['index.html', html], ['static.json', JSON.stringify(res.static)]]) {
      if (await this.putOutput(name, text, now)) changed.push(name);
    }
    this.kvPut('last_build', { at: now.toISOString(), local_date: localDate(now, this.env.TIMEZONE || 'Europe/Berlin'),
      ms: Date.now() - t0, rows_read: this.db.read - r0, rows_written: this.db.written - w0, ...res.info });
    this.kvPut('dirty', false);
    return { ok: true, ms: Date.now() - t0, rows_read: this.db.read - r0, rows_written: this.db.written - w0, changed, ...res.info };
  }

  // ── Weather (B16) ──
  /** Newest home location from the app's settings: {lat, lon} rounded to 2 decimals, or null (never set / cleared). */
  homeLocation() {
    const r = this.db.one("SELECT json FROM coach_feedback WHERE type='home_location' ORDER BY created DESC, imported_at DESC LIMIT 1");
    if (!r) return null;
    try { const e = JSON.parse(r.json); return e ? cleanLocation(e.lat, e.lon) : null; } catch { return null; }
  }
  /** Forecast for the home location from the 3 h cache; fetches Open-Meteo when due. Never throws. */
  async weather(now = new Date(), fetchImpl = fetch) {
    const loc = this.homeLocation();
    const r = await loadWeather({ loc, cache: this.kvGet('weather'), now, fetchImpl });
    if (r.cache) { if (r.fetched) this.kvPut('weather', r.cache); }
    else if (this.kvGet('weather')) this.kvDel('weather');       // location cleared, or no forecast to use
    if (r.error) console.warn('weather', r.error);
    return r;
  }

  // ── Strava sync (daily_sync.py) ──
  async sync(trigger) {
    const now = new Date();
    const started = pyIsoNow(now);
    const s = new StravaClient(this.env, this.store);
    const out = { trigger, new: 0, streams: 0, gear: 0, weight: null, dedupe: null, error: null };
    try {
      // 1. new activities (Strava rows only: FIT / legacy imports have negative ids)
      const last = this.db.one('SELECT start_date FROM activities WHERE id > 0 ORDER BY start_date DESC LIMIT 1');
      const after = last ? Math.floor(Date.parse(last.start_date) / 1000) : null;
      for (let page = 1; page <= 5; page++) {
        if ((await s.room()) < 1) throw new RateLimitError('rate budget');
        const params = { page, per_page: 200 };
        if (after) params.after = after;
        const batch = await s.get('/athlete/activities', params);
        if (!batch.length) break;
        this.ctx.storage.transactionSync(() => { for (const a of batch) this.db.run(UPSERT_ACTIVITY, ...activityRow(a, now)); });
        out.new += batch.length;
        if (batch.length < 200) break;
      }
      // 1b. deletions (safety net for missed webhook events): at most every 20 h, list the last 60 days on Strava; a stored Strava
      //     activity in that window that Strava no longer lists is removed only after GET /activities/{id} answers 404 (as the webhook does)
      const rc = this.kvGet('strava_reconciled');
      if ((!rc || Date.now() - rc > 20 * 3600e3) && (await s.room()) >= 4) {
        const fromSec = Math.floor(Date.now() / 1000) - 60 * 86400;
        const seen = new Set();
        let complete = true;
        for (let page = 1; page <= 3; page++) {
          if ((await s.room()) < 2) { complete = false; break; }
          const b = await s.get('/athlete/activities', { page, per_page: 200, after: fromSec });
          for (const a of b) seen.add(Number(a.id));
          if (b.length < 200) break;
          if (page === 3) complete = false;
        }
        if (complete) {
          const cut = new Date(fromSec * 1000 + 3600e3).toISOString();   // an hour inside the window: no edge cases at the boundary
          const gone = this.db.all('SELECT id FROM activities WHERE id > 0 AND start_date >= ?', cut).map(r => Number(r.id)).filter(id => !seen.has(id));
          out.deleted = 0;
          for (const id of gone.slice(0, 20)) {
            if ((await s.room()) < 2) break;
            let still = true;
            try { await s.get(`/activities/${id}`); } catch (e) { if (e.status === 404) still = false; else if (e instanceof RateLimitError) throw e; }
            if (!still && removeActivity(this, id) !== null) out.deleted++;
          }
          if (out.deleted) this.kvPut('dirty', true);
          this.kvPut('strava_reconciled', Date.now());
        }
      }
      // 2. watts streams of powered activities without one
      const todo = this.db.all(`SELECT a.id FROM activities a
          WHERE a.id > 0 AND a.average_watts IS NOT NULL AND a.average_watts > 0
            AND NOT EXISTS (SELECT 1 FROM activity_streams s WHERE s.activity_id = a.id)
          ORDER BY a.start_date_local DESC LIMIT 25`);
      for (const { id } of todo) {
        if ((await s.room()) < 3) break;
        if (await this.fetchStream(s, id, now)) out.streams++;
      }
      // 3. athlete profile: weight (+ name / picture for the page header), at most every 20 h
      const prof = this.kvGet('athlete_checked');
      if ((!prof || Date.now() - prof > 20 * 3600e3) && (await s.room()) >= 2) {
        try {
          const a = await s.get('/athlete');
          if (isNum(a.weight) && a.weight >= 30 && a.weight <= 200) {
            this.db.run("INSERT OR REPLACE INTO config(key,value) VALUES('strava_weight', ?)",
              JSON.stringify({ kg: Math.round(a.weight * 10) / 10, date: now.toISOString().slice(0, 10) }));
            out.weight = a.weight;
          }
          if (a.id) this.db.run("INSERT OR REPLACE INTO config(key,value) VALUES('athlete', ?)",
            JSON.stringify({ id: a.id, firstname: a.firstname, lastname: a.lastname, profile: a.profile }));
          this.kvPut('athlete_checked', Date.now());
        } catch (e) { if (e instanceof RateLimitError) throw e; console.warn('athlete', String(e)); }
      }
      // 4. gear: used but unknown, then the stalest (weekly) — distance totals change with every ride
      const gearTodo = this.db.all(`
          SELECT gid FROM (SELECT DISTINCT json_extract(raw_json, '$.gear_id') AS gid FROM activities
                           WHERE id > 0 AND json_valid(raw_json)) WHERE gid IS NOT NULL
            AND gid NOT IN (SELECT id FROM gear)
          UNION ALL
          SELECT id FROM (SELECT id FROM gear WHERE synced_at < ? ORDER BY synced_at LIMIT 3)
          LIMIT 5`, new Date(Date.now() - 7 * 86400e3).toISOString());
      for (const { gid } of gearTodo) {
        if ((await s.room()) < 2) break;
        try {
          const d = await s.get(`/gear/${gid}`);
          this.db.run(`INSERT OR REPLACE INTO gear (id, name, brand_name, model_name, gear_type, frame_type, retired,
              primary_gear, strava_distance, raw_json, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
            gid, d.name || d.nickname || null, d.brand_name ?? null, d.model_name ?? null, gid.startsWith('b') ? 'bike' : 'shoe',
            d.frame_type ?? null, d.retired ? 1 : 0, d.primary ? 1 : 0, d.distance ?? null, JSON.stringify(d), pyIsoNow(now));
          out.gear++;
        } catch (e) { if (e instanceof RateLimitError) throw e; console.warn('gear', gid, String(e)); }
      }
    } catch (e) {
      out.error = String(e && e.message || e);
    }
    // 5. duplicates (the same session from two devices) and bookkeeping
    if (out.new || out.deleted) { const [n, added, removed] = dedupeRun(this.db, null, now); out.dedupe = { n, added, removed }; }
    if (!out.error) this.db.run("INSERT OR REPLACE INTO config(key,value) VALUES('last_sync', ?)", JSON.stringify(pyIsoNow(now)));
    out.calls = s.calls;
    this.db.run('INSERT INTO sync_log(started_at, finished_at, trigger, ok, summary) VALUES (?,?,?,?,?)',
      started, pyIsoNow(), trigger, out.error ? 0 : 1, JSON.stringify(out));
    this.db.run('DELETE FROM sync_log WHERE id < (SELECT MAX(id) - 500 FROM sync_log)');
    // rebuild when data changed, when the app asked (it waits for a new last_sync) or on a new day;
    // and at least hourly, so summary.json's sync block (last successful sync, B11) stays current
    const lb = this.kvGet('last_build');
    if (out.new || out.deleted || out.streams || out.gear || out.weight || trigger !== 'cron' || this.kvGet('dirty')
        || !lb || lb.local_date !== localDate(now, this.env.TIMEZONE || 'Europe/Berlin') || Date.now() - Date.parse(lb.at) > 60 * 60e3) {
      out.build = await this.rebuild({ now });
    }
    return out;
  }

  /** Watts stream of one activity -> storeStream (daily_sync.fetch_power_streams). False when skipped after a non-404 error; throws RateLimitError. */
  async fetchStream(s, id, now) {
    let watts;
    try {
      const raw = await s.get(`/activities/${id}/streams`, { keys: 'watts', key_by_type: 'true' });
      watts = raw?.watts?.data || [];
    } catch (e) {
      if (e instanceof RateLimitError) throw e;
      if (e.status !== 404) { console.warn('stream', id, String(e)); return false; }
      watts = [];
    }
    this.ctx.storage.transactionSync(() => storeStream(this.db, id, watts, now));
    return true;
  }

  /** Hourly (cron) and alarm entry point: sync when due, rebuild when the data or the day changed. */
  async tick(trigger) {
    const tz = this.env.TIMEZONE || 'Europe/Berlin';
    const imp = new Importer(this);
    if (imp.pending()) {                             // bulk import first, in chunks (one alarm per chunk)
      const more = await imp.step();
      if (more) { await this.ctx.storage.setAlarm(Date.now() + 500); return { trigger, import: 'running' }; }
    }
    const ex = this.db.one("SELECT id FROM export_jobs WHERE status='running' LIMIT 1");   // data export (B50): one chunk per alarm
    if (ex) {
      let more = false;
      try { more = await exportStep(this.db, this.env.FILES, this.exportAthlete(), ex.id); }
      catch (e) { console.error('export failed', e && e.stack || e); markFailed(this.db, ex.id, e); }
      if (more) { await this.ctx.storage.setAlarm(Date.now() + 300); return { trigger, export: 'running' }; }
    }
    const pol = await polarStep(this, trigger).catch((e) => ({ error: String(e && e.message || e) }));   // Polar (B40) before the Strava sync: its rebuild then includes the new data
    const wh = await webhookStep(this);              // Strava push events (B51): fetch queued activities, debounce the rebuild
    const pending = this.kvGet('pending') || {};
    const lastSync = this.db.one("SELECT value FROM config WHERE key='last_sync'");
    const since = lastSync ? Date.now() - Date.parse(JSON.parse(lastSync.value)) : Infinity;
    const enabled = (this.env.SYNC_ENABLED || 'off') === 'on' && !this.kvGet('strava_deauth');   // deauthorized at Strava: stop syncing
    let res = { trigger, synced: false };
    if (Object.keys(wh).length) res.webhook = wh;
    if (pol) res.polar = pol;
    if (enabled && (pending.sync || since > 50 * 60e3)) {
      this.kvPut('pending', { ...pending, sync: false });
      res.sync = await this.sync(pending.sync ? 'app' : trigger);
      res.synced = true;
    }
    const wx = await this.weather();                 // forecast refresh (about every 3 h): a new forecast rebuilds the plan
    if (wx.changed) this.kvPut('dirty', true);
    const lb = this.kvGet('last_build');
    if (!res.synced && (this.kvGet('dirty') || pending.rebuild || !lb || lb.local_date !== localDate(new Date(), tz))) {
      res.build = await this.rebuild();
    }
    this.kvPut('pending', { polar: !!(this.kvGet('pending') || {}).polar });   // keep a Polar pull that was queued meanwhile or hit a rate limit
    if (trigger === 'cron') {
      try { res.exports_pruned = await pruneExports(this.db, this.env.FILES, this.exportAthlete()); } catch (e) { console.error('export prune failed', e && e.message); }
    }
    if (trigger === 'cron') {                        // Monday morning review (B21): once per week, never fails the tick
      const rv = await weeklyReview(this, { cleanFeedback });
      if (rv.status !== 'skipped:not_monday_morning') res.review = rv.status;
    }
    return res;
  }

  async alarm() { await this.tick('alarm'); }

  /** R2 path segment of this athlete (the Worker passes the name; the DO remembers it for alarms and cron). */
  exportAthlete(url) {
    const n = url && url.searchParams.get('athlete');
    if (n && /^[\w-]{1,80}$/.test(n)) { if (this.kvGet('export_athlete') !== n) this.kvPut('export_athlete', n); return n; }
    return this.kvGet('export_athlete') || this.env.DEFAULT_ATHLETE || 'default';
  }
  async exportStart() {
    const r = startExport(this.db, this.env.FILES);
    if (r.created || r.resumed) await this.armAlarm(Date.now() + 100);
    return json(r.body, r.status);
  }

  // ── file import (FIT now, bulk ZIP B44) ──
  async importRoute(p, url, request) {
    const imp = new Importer(this);
    if (p === '/ingest/import') {                   // single request upload (≤ ~95 MB)
      const u8 = new Uint8Array(await request.arrayBuffer());
      if (!u8.length) return json({ ok: false, error: 'empty body' }, 400);
      const name = (url.searchParams.get('name') || 'upload.fit').replace(/[^\w .()+-]/g, '_').slice(0, 120);
      const { job, size } = await imp.upload(name, u8);
      if (size <= 5e6 && !/\.zip$/i.test(name) && !(u8[0] === 0x50 && u8[1] === 0x4b)) {
        const more = await imp.step();               // small single file: answer with the result
        await this.schedule({ rebuild: true }, 2000);
        if (more) await this.ctx.storage.setAlarm(Date.now() + 500);
      } else await this.ctx.storage.setAlarm(Date.now() + 200);
      return json({ ok: true, ...imp.status(job) });
    }
    if (p === '/ingest/import_start') {
      const b = await request.json().catch(() => ({}));
      const id = 'up_' + crypto.randomUUID();
      this.db.run(`INSERT INTO files (sha1, name, size, chunks, content_type, uploaded_at, storage, status, result)
        VALUES (?,?,0,0,'application/octet-stream',?,'do','uploading',NULL)`, id,
        String(b.name || 'upload.zip').replace(/[^\w .()+-]/g, '_').slice(0, 120), new Date().toISOString());
      return json({ ok: true, upload_id: id, part_max_bytes: 90_000_000 });
    }
    let m = p.match(/^\/ingest\/import_part\/(up_[\w-]+)\/(\d+)$/);
    if (m) {
      const f = imp.files.meta(m[1]);
      if (!f) return json({ ok: false, error: 'unknown upload' }, 404);
      const expected = this.kvGet(`upload_parts:${m[1]}`) || 0;
      if (Number(m[2]) !== expected) return json({ ok: false, error: `expected part ${expected}`, next_part: expected }, 409);
      const size = imp.files.appendPart(m[1], new Uint8Array(await request.arrayBuffer()));
      this.kvPut(`upload_parts:${m[1]}`, expected + 1);
      return json({ ok: true, received: size, next_part: expected + 1 });
    }
    m = p.match(/^\/ingest\/import_finish\/(up_[\w-]+)$/);
    if (m) {
      const f = imp.files.meta(m[1]);
      if (!f || f.status !== 'uploading') return json({ ok: false, error: 'unknown or finished upload' }, 404);
      this.db.run("UPDATE files SET status='stored' WHERE sha1=?", m[1]);
      this.db.run('DELETE FROM kv WHERE key=?', `upload_parts:${m[1]}`);
      if (this.env.FILES) {                         // chunked upload assembled in SQLite -> move to R2, free the chunks
        await imp.files.copyToR2(m[1]);
        if (!(await imp.files.verifyR2(m[1]))) return json({ ok: false, error: 'R2 verification failed' }, 500);
        imp.files.markR2(m[1]); imp.files.freeChunks(m[1]);
      }
      const job = imp.newJob([{ kind: 'file', file_key: m[1], path: f.name }]);
      await this.ctx.storage.setAlarm(Date.now() + 200);
      return json({ ok: true, ...imp.status(job) });
    }
    m = p.match(/^\/ingest\/import_status\/([\w-]+)$/);
    if (m) { const st = imp.status(m[1]); return st ? json({ ok: true, ...st }) : json({ ok: false, error: 'unknown job' }, 404); }
    return json({ ok: false, error: 'not found' }, 404);
  }

  // ── rollback / backup: full database as SQL (sqlite3 new.db < dump.sql) ──
  exportDump(withFiles) {
    const skip = new Set(['output_chunks', ...(withFiles ? [] : ['file_chunks'])]);
    const tables = this.db.all("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name");
    const q = (v) => {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
      if (v instanceof ArrayBuffer) return "X'" + [...new Uint8Array(v)].map((b) => b.toString(16).padStart(2, '0')).join('') + "'";
      return "'" + String(v).replaceAll("'", "''") + "'";
    };
    const db = this.db, enc = new TextEncoder();
    const MIN = -1e19;                                   // rowids can be negative (FIT / legacy ids)
    let ti = -1, last = MIN, header = true;
    const body = new ReadableStream({
      pull(ctrl) {
        if (header) {
          header = false;
          ctrl.enqueue(enc.encode(`-- Health Coach athlete export ${new Date().toISOString()}\nPRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n` +
            tables.filter((t) => !skip.has(t.name)).map((t) => t.sql.replace(/^CREATE TABLE /, 'CREATE TABLE IF NOT EXISTS ') + ';').join('\n') + '\n'));
          return;
        }
        for (;;) {
          if (ti >= 0 && ti < tables.length && !skip.has(tables[ti].name)) {
            const t = tables[ti].name;
            const rows = db.all(`SELECT rowid AS _rowid_, * FROM "${t}" WHERE rowid > ? ORDER BY rowid LIMIT 500`, last);
            if (rows.length) {
              last = rows[rows.length - 1]._rowid_;
              const cols = Object.keys(rows[0]).filter((c) => c !== '_rowid_');
              ctrl.enqueue(enc.encode(rows.map((r) => `INSERT OR REPLACE INTO "${t}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map((c) => q(r[c])).join(',')});`).join('\n') + '\n'));
              return;
            }
          }
          ti++; last = MIN;
          if (ti >= tables.length) { ctrl.enqueue(enc.encode('COMMIT;\n')); ctrl.close(); return; }
        }
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'application/sql; charset=utf-8',
      'Content-Disposition': `attachment; filename="health-coach-export-${new Date().toISOString().slice(0, 10)}.sql"` } });
  }

  /** Nightly backup to R2 (binding FILES, or BACKUPS if set). No bucket bound = logged no-op. Throws on failure so the cron run shows as failed. */
  async backup(athlete) {
    const bucket = this.env.BACKUPS || this.env.FILES;   // one bucket per environment: files/… and backups/…
    if (!bucket) { console.log(`backup: skipped for ${athlete} (no R2 bucket bound as FILES; see docs/DEVELOPMENT.md)`); return { ok: true, skipped: 'no-bucket' }; }
    const now = new Date();
    const key = backupKey(athlete, now);
    try {
      const r = await writeBackup(bucket, key, this.exportDump(false).body);
      const pruned = await prune(bucket, athlete);
      this.db.run('INSERT INTO backup_log(at, ok, target, bytes, note) VALUES (?,?,?,?,?)', now.toISOString(), 1, key, r.bytes, `pruned ${pruned}`);
      this.db.run('DELETE FROM backup_log WHERE id < (SELECT MAX(id) - 200 FROM backup_log)');
      console.log(`backup: ${key} ${r.bytes} bytes, pruned ${pruned}`);
      return { ok: true, key, bytes: r.bytes, pruned };
    } catch (e) {
      this.db.run('INSERT INTO backup_log(at, ok, target, bytes, note) VALUES (?,?,?,?,?)', now.toISOString(), 0, key, 0, String(e && e.message || e).slice(0, 300));
      console.error('backup FAILED', e && e.stack || e);
      throw e;
    }
  }

  /** Staleness checks for /healthz/<HEALTH_KEY> (never contains athlete data, only ages). */
  health() {
    const now = Date.now(), hours = (iso) => (iso ? (now - Date.parse(iso)) / 36e5 : null);
    const lb = this.kvGet('last_build');
    const ls = this.db.one('SELECT started_at, ok FROM sync_log ORDER BY id DESC LIMIT 1');
    const bk = this.db.one('SELECT at FROM backup_log WHERE ok=1 ORDER BY id DESC LIMIT 1');
    const lastBk = this.db.one('SELECT ok, at FROM backup_log ORDER BY id DESC LIMIT 1');
    const sync = (this.env.SYNC_ENABLED || 'off') === 'on';
    const deauth = !!this.kvGet('strava_deauth');
    const r2 = !!(this.env.BACKUPS || this.env.FILES);
    const since = this.db.one('SELECT applied_at FROM schema_migrations WHERE version=?', 4);   // first wake with backups available
    const grace = since ? hours(since.applied_at) : 0;
    const c = { build_age_h: hours(lb && lb.at), sync_age_h: hours(ls && ls.started_at), sync_enabled: sync,
      backup_age_h: hours(bk && bk.at), backups_enabled: r2, schema_version: this.kvGet('schema_version') };
    const problems = [];
    if (c.build_age_h == null || c.build_age_h > 36) problems.push('outputs not rebuilt for 36 h');
    if (sync && (c.sync_age_h == null || c.sync_age_h > 3)) problems.push('no Strava sync for 3 h');
    if (sync && ls && !ls.ok) problems.push('last Strava sync failed');
    if (sync && deauth) problems.push('Strava deauthorized: re-authorize, then POST /admin/strava_tokens');
    if (r2 && (c.backup_age_h == null ? grace > 36 : c.backup_age_h > 36)) problems.push('no backup for 36 h');
    if (r2 && lastBk && !lastBk.ok) problems.push('last backup failed');
    return { ok: problems.length === 0, problems, ...c };
  }

  /** Move originals stored in SQLite to R2. Steps (each idempotent, run repeatedly until remaining = 0):
   *    status  counts / bytes per storage            copy    copy up to `limit` files to R2 and verify, then switch reads to R2
   *    free    delete the SQLite chunks of files that are verified in R2 (the only destructive step; never run before copy+verify) */
  async filesR2(step, limit) {
    const fs = new Importer(this).files, db = this.db;
    const count = () => db.all("SELECT storage, status, COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM files GROUP BY storage, status");
    const chunkRows = () => db.one("SELECT COUNT(DISTINCT sha1) AS n FROM file_chunks").n;
    if (!this.env.FILES) return { ok: false, error: 'no R2 bucket bound as FILES' };
    if (step === 'status') return { ok: true, files: count(), files_with_chunks_in_do: chunkRows() };
    if (step === 'copy') {
      const todo = db.all("SELECT sha1 FROM files WHERE storage='do' AND status!='uploading' ORDER BY size LIMIT ?", limit);
      const done = [], failed = [];
      for (const { sha1 } of todo) {
        try {
          await fs.copyToR2(sha1);
          if (await fs.verifyR2(sha1)) { fs.markR2(sha1); done.push(sha1.slice(0, 8)); } else failed.push(sha1.slice(0, 8));
        } catch (e) { failed.push(`${sha1.slice(0, 8)}: ${String(e.message || e).slice(0, 80)}`); }
      }
      const remaining = db.one("SELECT COUNT(*) AS n FROM files WHERE storage='do' AND status!='uploading'").n;
      return { ok: failed.length === 0, copied: done.length, failed, remaining };
    }
    if (step === 'free') {
      // re-verify against R2 right before deleting, so a stale 'r2' mark can never lose data
      const rows = db.all("SELECT DISTINCT f.sha1 FROM files f JOIN file_chunks c ON c.sha1=f.sha1 WHERE f.storage='r2' LIMIT ?", limit);
      let freed = 0; const bad = [];
      for (const { sha1 } of rows) {
        if (await fs.verifyR2(sha1)) { fs.freeChunks(sha1); freed++; } else bad.push(sha1.slice(0, 8));
      }
      return { ok: bad.length === 0, freed, not_verified: bad, remaining: db.one("SELECT COUNT(DISTINCT f.sha1) AS n FROM files f JOIN file_chunks c ON c.sha1=f.sha1 WHERE f.storage='r2'").n };
    }
    return { ok: false, error: 'unknown step' };
  }

  async schedule(flags, delayMs) {
    this.kvPut('pending', { ...(this.kvGet('pending') || {}), ...flags });
    const cur = await this.ctx.storage.getAlarm();
    const at = Date.now() + delayMs;
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  // ── ingest (same request / response shapes as the PHP endpoints) ──
  async ingestHealth(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.days)) return json({ ok: false, error: 'expected {"days": [...]}' }, 400);
    const days = parseHealthDays(data);
    if (!days.length) return json({ ok: false, error: 'no valid days' }, 400);
    const src = String(data.source ?? 'ios_healthkit').replace(/[^\w .-]/g, '').slice(0, 40);
    const source = `ios_healthkit:${src}`.slice(0, 60), now = new Date(), ts = pyIsoNow(now);
    this.ctx.storage.transactionSync(() => {
      upsertHealthDays(this.db, days, source, ts);
    });
    this.kvPut('dirty', true);
    await this.schedule({ rebuild: true }, 5000);
    const t = now.toISOString().replace(/[-:]/g, '').replace(/\.(\d+)Z$/, (_, ms) => ms.padEnd(6, '0') + 'Z');
    return json({ ok: true, days: days.length, file: `health_${t}_${crypto.randomUUID().slice(0, 6)}.json` });
  }

  // B83: mark an activity not mine / exclude from power metrics / include again, then rebuild
  async ingestActivityExclude(data) {
    const id = data && Number.isSafeInteger(data.id) ? data.id : null;
    const reason = data && data.reason !== undefined ? data.reason : null;
    if (id === null || !(reason === null || MARK_REASONS.includes(reason))) return json({ ok: false, error: 'expected {"id": <activity id>, "reason": "not_mine" | "exclude_metrics" | null}' }, 400);
    let r;
    this.ctx.storage.transactionSync(() => { r = setMark(this.db, id, reason, new Date()); });
    if (!r) return json({ ok: false, error: 'unknown activity' }, 404);
    this.kvPut('dirty', true);
    await this.schedule({ rebuild: true }, 1000);
    return json({ ok: true, id, reason });
  }

  // gear service log (B49): add / update / delete one entry, then rebuild so the gear data shows it
  async ingestGearService(data) {
    let r;
    try { r = applyGearOp(this.db, data, pyIsoNow()); } catch (e) {
      if (e instanceof GearError) return json({ ok: false, error: e.message }, 400);
      throw e;
    }
    this.kvPut('dirty', true);
    await this.schedule({ rebuild: true }, 1000);
    return json({ ok: true, ...r });
  }

  async ingestFeedback(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.entries)) return json({ ok: false, error: 'expected {"entries": [...]}' }, 400);
    const out = data.entries.map(cleanFeedback).filter(Boolean);
    if (!out.length) return json({ ok: false, error: 'no valid entries' }, 400);
    await this.storeFeedback(out);
    return json({ ok: true, entries: out.length });
  }

  /** Write cleaned feedback rows (same id = same entry), then flag the build dirty and schedule the rebuild. */
  async storeFeedback(out) {
    const ts = pyIsoNow();
    this.ctx.storage.transactionSync(() => {
      for (const e of out) {
        this.db.run(`INSERT INTO coach_feedback (id, created, type, date, json, imported_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET created=excluded.created, type=excluded.type, date=excluded.date,
                                        json=excluded.json, imported_at=excluded.imported_at`,
          e.id.slice(0, 60), e.created ?? null, e.type, e.date ?? null, JSON.stringify(e), ts);
      }
    });
    this.kvPut('dirty', true);
    await this.schedule({ rebuild: true }, 3000);
  }

  async syncRequest() {
    const now = new Date();
    await this.schedule({ sync: true }, 1000);
    return json({ ok: true, requested_at: phpGmdateC(now) });
  }

  // ── migration ──
  importRows({ table, columns, rows, truncate = false }) {
    if (!IMPORT_TABLES.includes(table)) throw new Error(`table not importable: ${table}`);
    const have = this.db.columns(table);
    for (const c of columns) if (!have.has(c) || !/^\w+$/.test(c)) throw new Error(`unknown column ${table}.${c}`);
    const q = `INSERT OR REPLACE INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
    this.ctx.storage.transactionSync(() => {
      if (truncate) this.db.run(`DELETE FROM ${table}`);     // first batch of a full mirror
      if (table === 'activity_duplicates_ignore') {             // no primary key: replace by content
        for (const r of rows) this.db.run('DELETE FROM activity_duplicates_ignore WHERE activity_id=? AND other_id IS ?', r[0], r[1]);
      }
      for (const r of rows) this.db.run(q, ...r);
    });
    this.kvPut('dirty', true);
    return { ok: true, table, rows: rows.length };
  }

  async status() {
    const n = (t) => this.db.one(`SELECT COUNT(*) AS n FROM ${t}`).n;
    const tok = await this.store.get('strava_oauth').catch(() => null);
    const app = this.kvGet('strava_app');
    return {
      counts: Object.fromEntries(['activities', 'power_efforts', 'activity_streams', 'activity_metrics', 'gear', 'health_metrics',
        'coach_feedback', 'activity_duplicates', 'activity_excluded', 'track_countries'].map((t) => [t, n(t)])),
      last_build: this.kvGet('last_build'), pending: this.kvGet('pending'), dirty: this.kvGet('dirty'),
      strava: { token: tok ? { expires_at: tok.expires_at, has_access: !!tok.access_token, has_refresh: !!tok.refresh_token } : null,
        own_app: !!app,
        refresh: this.env.STRAVA_REFRESH || 'off', sync_enabled: this.env.SYNC_ENABLED || 'off', rate: this.kvGet('strava_rate') },
      last_syncs: this.db.all('SELECT started_at, trigger, ok, summary FROM sync_log ORDER BY id DESC LIMIT 5'),
      webhook: webhookStatus(this),
      polar: polarStatus(this),
      outputs: this.db.all('SELECT name, size, etag, updated_at FROM outputs ORDER BY name'),
      db_bytes: this.ctx.storage.sql.databaseSize,
    };
  }
}
