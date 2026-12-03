// Strava push subscription (webhook), backlog B51. Two halves:
//
//  1. Worker side (handleStravaWebhook): public route /strava/webhook on the workers.dev host ONLY.
//       GET  hub.mode=subscribe&hub.challenge=X&hub.verify_token=Y  -> 200 {"hub.challenge":X}  (Strava's validation, must be < 2 s)
//       POST {object_type, object_id, aspect_type, updates, owner_id, subscription_id, event_time}  -> 200 at once, work via ctx.waitUntil
//     Secrets: STRAVA_VERIFY_TOKEN (required, 503 without it), STRAVA_SUBSCRIPTION_ID (optional secret/var; other ids are ignored).
//  2. Durable Object side (receiveEvent / webhookStep / webhookStatus; `host` = the AthleteDO): owner check, event log,
//     per-activity refresh (same code path as the sync: upsert + watts stream + exclusions/dedupe) from the DO alarm, debounced rebuild.
//
// Trust model: an event is only a HINT. Anyone who knows the (non-secret) athlete id and subscription id could POST one, so nothing in an
// event body is ever stored. Every event just queues "look at activity <id>"; the data comes from Strava with the athlete's own token
// (a forged id can only cost one API call). A delete event removes the local copy only after Strava answers 404 for that id, and a
// deauthorization event stops syncing only after Strava rejects the athlete's token (401).
import { compactBestEfforts } from './model/run_best.js';
import { safeEqual } from './crypto.js';
import { RateLimitError, StravaClient, UPSERT_ACTIVITY, activityRow } from './strava.js';
import { run as dedupeRun } from './model/dedupe.js';

export const WEBHOOK_PATH = '/strava/webhook';
export const MAX_BODY = 4096;                 // bytes; real events are ~200 bytes
export const FETCH_DELAY_MS = 2000;           // events within this window are fetched in one batch (one alarm)
export const REBUILD_DEBOUNCE_MS = 60_000;    // several events within this window -> one rebuild
export const LOG_MAX = 20;
export const PENDING_MAX = 50;
const MAX_ATTEMPTS = 5;
const OBJECT_TYPES = new Set(['activity', 'athlete']);
const ASPECTS = new Set(['create', 'update', 'delete']);
// DetailedActivity fields we do not keep (the list endpoint's SummaryActivity never had them; they only bloat raw_json)
const DROP_KEYS = ['segment_efforts', 'splits_metric', 'splits_standard', 'laps', 'best_efforts', 'photos', 'highlighted_kudosers',
  'available_zones', 'stats_visibility', 'embed_token', 'similar_activities', 'segment_leaderboard_opt_out'];

const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } });

/** Only the workers.dev host (production and staging Worker URLs). braunholz.com is handled earlier and never gets here. */
export const isWebhookHost = (url) => url.hostname.toLowerCase().endsWith('.workers.dev');

const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

/** JSON text -> normalized event, or null when it is not a well-formed Strava event. Nothing but these fields is kept. */
export function parseEvent(text) {
  let b;
  try { b = JSON.parse(text); } catch { return null; }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  if (!OBJECT_TYPES.has(b.object_type) || !ASPECTS.has(b.aspect_type)) return null;
  const object_id = posInt(b.object_id), owner_id = posInt(b.owner_id), subscription_id = posInt(b.subscription_id);
  if (!object_id || !owner_id || !subscription_id) return null;
  let event_time = null;
  if (b.event_time !== undefined && b.event_time !== null) {
    if (typeof b.event_time !== 'number' || !Number.isFinite(b.event_time) || b.event_time < 0) return null;
    event_time = Math.trunc(b.event_time);
  }
  let authorized_false = false;
  if (b.updates !== undefined && b.updates !== null) {
    const u = b.updates;
    if (typeof u !== 'object' || Array.isArray(u) || Object.keys(u).length > 20) return null;
    for (const v of Object.values(u)) if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) return null;
    authorized_false = u.authorized === 'false' || u.authorized === false;
  }
  return { object_type: b.object_type, aspect_type: b.aspect_type, object_id, owner_id, subscription_id, event_time, authorized_false };
}

/** Body as text, or null when it exceeds `max` bytes (stops reading at the limit). */
async function readLimited(request, max) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return new TextDecoder().decode(all);
}

/**
 * Worker entry for /strava/webhook (workers.dev host already checked by the caller).
 * @param getStub () => Durable Object stub of the athlete
 */
export async function handleStravaWebhook(request, env, ctx, url, getStub) {
  const secret = (env.STRAVA_VERIFY_TOKEN || '').trim();
  if (!secret) return jsonRes({ ok: false, error: 'not configured' }, 503);

  if (request.method === 'GET') {
    const p = url.searchParams;
    if (!safeEqual(p.get('hub.verify_token') || '', secret)) return jsonRes({ ok: false, error: 'forbidden' }, 403);
    const challenge = p.get('hub.challenge');
    if (p.get('hub.mode') !== 'subscribe' || !challenge || challenge.length > 256) return jsonRes({ ok: false, error: 'bad request' }, 400);
    return jsonRes({ 'hub.challenge': challenge });
  }

  if (request.method === 'POST') {
    const text = await readLimited(request, MAX_BODY);
    if (text === null) return jsonRes({ ok: false, error: 'too large' }, 413);
    const ev = parseEvent(text);
    if (!ev) return jsonRes({ ok: false, error: 'bad event' }, 400);
    const want = (env.STRAVA_SUBSCRIPTION_ID || '').toString().trim();
    if (want && String(ev.subscription_id) !== want) {
      console.log('strava webhook: event of another subscription ignored');
      return jsonRes({ ok: true, ignored: true });
    }
    // Acknowledge now (Strava gives 2 s); the Durable Object does the work, and its answer is not awaited.
    ctx.waitUntil((async () => {
      try {
        const r = await getStub().fetch(new Request('https://athlete/ingest/strava_event', { method: 'POST', body: JSON.stringify(ev) }));
        if (!r.ok) console.error('strava webhook: athlete answered', r.status);
      } catch (e) { console.error('strava webhook: athlete call failed', String(e && e.message || e)); }
    })());
    return jsonRes({ ok: true });
  }

  return new Response(JSON.stringify({ ok: false, error: 'method not allowed' }), { status: 405, headers: { 'Content-Type': 'application/json', Allow: 'GET, POST' } });
}

// ───────────────────────────── Durable Object side ─────────────────────────────

const iso = (ms) => new Date(ms).toISOString();
const syncEnabled = (host) => (host.env.SYNC_ENABLED || 'off') === 'on';

/** Strava athlete id of this athlete (filled by the sync's profile step), or null while unknown. */
export function ownerId(host) {
  const r = host.db.one("SELECT value FROM config WHERE key='athlete'");
  try { const id = r && JSON.parse(r.value).id; return Number.isSafeInteger(id) ? id : null; } catch { return null; }
}

function logEntry(host, entry) {
  const log = host.kvGet('webhook_log') || [];
  log.push(entry);
  host.kvPut('webhook_log', log.slice(-LOG_MAX));
}
/** Resolve the still-open (queued / pending) log lines of one object. */
function setResult(host, objectType, id, result, nowMs) {
  const log = host.kvGet('webhook_log') || [];
  let n = 0;
  for (const e of log) if (e.type === objectType && e.id === id && /^(queued|pending)/.test(e.result)) { e.result = result; e.done_at = iso(nowMs); n++; }
  if (n) host.kvPut('webhook_log', log);
}
function bumpIgnored(host, reason, nowMs) {
  const c = host.kvGet('webhook_ignored') || { count: 0 };
  host.kvPut('webhook_ignored', { count: c.count + 1, last_at: iso(nowMs), last_reason: reason });
}

/** An event the Worker already validated (shape, subscription). Quick: records it and arms the alarm; Strava is called later from tick(). */
export async function receiveEvent(host, ev, nowMs = Date.now()) {
  const owner = ownerId(host);
  if (owner === null) { bumpIgnored(host, 'athlete id unknown', nowMs); return { ok: true, ignored: 'athlete id unknown' }; }
  if (owner !== ev.owner_id) { bumpIgnored(host, 'other owner', nowMs); return { ok: true, ignored: 'other owner' }; }

  const key = ev.event_time === null ? null : `${ev.object_type}:${ev.aspect_type}:${ev.object_id}:${ev.event_time}`;
  if (key && (host.kvGet('webhook_log') || []).some((e) => e.key === key)) return { ok: true, duplicate: true };   // Strava retries / repeats
  const entry = { at: iso(nowMs), type: ev.object_type, aspect: ev.aspect_type, id: ev.object_id, key, result: 'queued' };

  if (ev.object_type === 'athlete') {
    if (!(ev.aspect_type === 'update' && ev.authorized_false)) { entry.result = 'ignored: athlete update'; logEntry(host, entry); return { ok: true, result: entry.result }; }
    if (host.kvGet('strava_deauth')) { entry.result = 'ignored: already deauthorized'; logEntry(host, entry); return { ok: true, result: entry.result }; }
    if (!syncEnabled(host)) { entry.result = 'skipped: sync off'; logEntry(host, entry); return { ok: true, result: entry.result }; }
    host.kvPut('webhook_deauth_check', { at: iso(nowMs), event_time: ev.event_time, attempts: 0 });
    entry.result = 'queued: verifying deauthorization';
  } else {
    if (host.kvGet('strava_deauth')) { entry.result = 'skipped: deauthorized'; logEntry(host, entry); return { ok: true, result: entry.result }; }
    if (!syncEnabled(host)) { entry.result = 'skipped: sync off'; logEntry(host, entry); return { ok: true, result: entry.result }; }
    const pend = host.kvGet('webhook_pending') || {};
    if (!pend[ev.object_id] && Object.keys(pend).length >= PENDING_MAX) {
      entry.result = 'dropped: too many pending (the hourly sync catches up)'; logEntry(host, entry); return { ok: true, result: entry.result };
    }
    pend[ev.object_id] = { aspect: ev.aspect_type, since: pend[ev.object_id]?.since || iso(nowMs), attempts: 0 };
    host.kvPut('webhook_pending', pend);
  }
  logEntry(host, entry);
  await host.armAlarm(nowMs + FETCH_DELAY_MS);
  return { ok: true, result: entry.result };
}

/** Remove a Strava activity and everything derived from it (only after Strava said 404 for a delete event). */
export function removeActivity(host, id) {
  const db = host.db;
  const row = db.one('SELECT start_date FROM activities WHERE id=? AND id>0', id);
  if (!row) return null;
  host.ctx.storage.transactionSync(() => {
    for (const q of ['DELETE FROM activities WHERE id=?', 'DELETE FROM power_efforts WHERE activity_id=?', 'DELETE FROM power_mmp WHERE activity_id=?', 'DELETE FROM activity_streams WHERE activity_id=?',
      'DELETE FROM activity_metrics WHERE activity_id=?', 'DELETE FROM activity_duplicates WHERE activity_id=? OR duplicate_of=?1',
      'DELETE FROM activity_excluded WHERE activity_id=?', 'DELETE FROM activity_exclusion_overrides WHERE activity_id=?', 'DELETE FROM activity_marks WHERE activity_id=?',
      'DELETE FROM activity_duplicates_ignore WHERE activity_id=? OR other_id=?1', 'DELETE FROM activity_merges WHERE part_id=? OR parent_id=?1']) db.run(q, id);
  });
  return row.start_date;
}

function slim(a) {
  const o = { ...a };
  const be = compactBestEfforts(a);    // B85: runs keep their 5k / 10k / half / marathon best efforts (compact)
  for (const k of DROP_KEYS) delete o[k];
  if (be) o.best_efforts = be;
  delete o.calories;            // DetailedActivity only: the sync's rows hold kilojoules in this column (SummaryActivity has no `calories`)
  if (o.map && typeof o.map === 'object') { o.map = { ...o.map }; delete o.map.polyline; }
  return o;
}

const isAuthError = (e) => e && (e.status === 401 || /token refresh failed: HTTP (400|401)/.test(String(e.message)));

/**
 * Called from tick() (DO alarm or cron): process queued events, then debounce the rebuild.
 * Rate limit or error: the activity stays pending (retried at the next tick, at the latest the hourly cron; the hourly sync would
 * also find a new activity). Returns a small summary (empty object when there was nothing to do).
 */
export async function webhookStep(host, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const out = {};
  let pend = host.kvGet('webhook_pending') || {};
  const check = host.kvGet('webhook_deauth_check');
  const ids = Object.keys(pend);

  if (ids.length || check) {
    if (!syncEnabled(host) || host.kvGet('strava_deauth')) {
      const why = host.kvGet('strava_deauth') ? 'skipped: deauthorized' : 'skipped: sync off';
      for (const id of ids) setResult(host, 'activity', Number(id), why, nowMs);
      if (check) setResult(host, 'athlete', ownerId(host), why, nowMs);
      host.kvPut('webhook_pending', {});
      host.kvDel('webhook_deauth_check');
    } else {
      const s = new StravaClient(host.env, host.store);
      let limited = false;

      if (check) {                                           // 1. deauthorization: believe it only if Strava rejects our token
        try {
          if ((await s.room()) < 1) throw new RateLimitError('rate budget');
          await s.get('/athlete');
          setResult(host, 'athlete', ownerId(host), 'ignored: token still valid (deauthorization not confirmed)', nowMs);
          host.kvDel('webhook_deauth_check');
          out.deauth = 'not confirmed';
        } catch (e) {
          if (e instanceof RateLimitError) { limited = true; setResult(host, 'athlete', ownerId(host), 'pending: rate limited', nowMs); }
          else if (isAuthError(e)) {
            host.kvPut('strava_deauth', { at: iso(nowMs), source: 'webhook', event_time: check.event_time ?? null });
            host.kvPut('webhook_pending', {}); pend = {};
            host.kvDel('webhook_deauth_check');
            setResult(host, 'athlete', ownerId(host), 'deauthorized: syncing stopped', nowMs);
            for (const id of ids) setResult(host, 'activity', Number(id), 'skipped: deauthorized', nowMs);
            out.deauth = 'confirmed';
          } else {
            const n = (check.attempts || 0) + 1;
            if (n >= MAX_ATTEMPTS) { host.kvDel('webhook_deauth_check'); setResult(host, 'athlete', ownerId(host), `failed: ${String(e.message || e).slice(0, 80)}`, nowMs); }
            else { host.kvPut('webhook_deauth_check', { ...check, attempts: n }); setResult(host, 'athlete', ownerId(host), `pending: ${String(e.message || e).slice(0, 80)}`, nowMs); }
          }
        }
      }

      // 2. activities (create / update / delete share one path: ask Strava about the id)
      const changed = [];                                     // start_dates of rows that changed (scope of the dedupe pass)
      if (!limited && !host.kvGet('strava_deauth')) {
        for (const id of Object.keys(pend).sort((a, b) => Date.parse(pend[a].since) - Date.parse(pend[b].since))) {
          const item = pend[id], aid = Number(id);
          if ((await s.room()) < 1) { limited = true; break; }
          try {
            let a = null;
            try { a = await s.get(`/activities/${aid}`); } catch (e) { if (e.status !== 404) throw e; }
            if (a) {
              const existed = !!host.db.one('SELECT 1 AS x FROM activities WHERE id=?', aid);
              const row = slim(a);
              host.ctx.storage.transactionSync(() => host.db.run(UPSERT_ACTIVITY, ...activityRow({ ...row, id: aid }, now)));
              let res = existed ? 'updated' : 'stored';
              // watts stream like the sync (powered, none yet); skipped when the budget is low: the next sync fills it in
              if ((row.average_watts || 0) > 0 && !host.db.one('SELECT 1 AS x FROM activity_streams WHERE activity_id=?', aid) && (await s.room()) >= 3) {
                if (await host.fetchStream(s, aid, now)) res += ' + stream';
              }
              changed.push(a.start_date || null);
              setResult(host, 'activity', aid, res, nowMs);
              delete pend[id];
            } else if (item.aspect === 'delete') {
              const start = removeActivity(host, aid);
              if (start !== null) changed.push(start);
              setResult(host, 'activity', aid, start !== null ? 'deleted' : 'deleted (was not stored)', nowMs);
              delete pend[id];
            } else if ((item.attempts || 0) + 1 >= 3) {      // create / update but Strava has no such activity (private / gone): keep what we have
              setResult(host, 'activity', aid, 'not found at Strava (kept as is)', nowMs);
              delete pend[id];
            } else { item.attempts = (item.attempts || 0) + 1; setResult(host, 'activity', aid, 'pending: not found yet', nowMs); }
          } catch (e) {
            if (e instanceof RateLimitError) { limited = true; setResult(host, 'activity', aid, 'pending: rate limited', nowMs); break; }
            item.attempts = (item.attempts || 0) + 1;
            const msg = String(e && e.message || e).slice(0, 80);
            if (item.attempts >= MAX_ATTEMPTS) { setResult(host, 'activity', aid, `failed: ${msg}`, nowMs); delete pend[id]; }
            else setResult(host, 'activity', aid, `pending: ${msg}`, nowMs);
          }
        }
        host.kvPut('webhook_pending', pend);
      }
      for (const id of Object.keys(pend)) if (limited) setResult(host, 'activity', Number(id), 'pending: rate limited', nowMs);

      if (changed.length) {
        const dates = changed.filter(Boolean).sort();
        const [n, added, removed] = dedupeRun(host.db, dates.length === changed.length ? dates[0] : null, now);   // exclusions + duplicates, like the sync
        out.dedupe = { n, added, removed };
        if (host.kvGet('webhook_rebuild_at') === null) host.kvPut('webhook_rebuild_at', nowMs + REBUILD_DEBOUNCE_MS);
        out.changed = changed.length;
      }
      out.pending = Object.keys(pend).length;
    }
  }

  // debounced rebuild: the first change opens a REBUILD_DEBOUNCE_MS window, every further event inside it shares the one rebuild
  const at = host.kvGet('webhook_rebuild_at');
  if (at !== null) {
    if (nowMs >= at) { host.kvPut('dirty', true); host.kvDel('webhook_rebuild_at'); out.rebuild = 'due'; }
    else { await host.armAlarm(at); out.rebuild = 'waiting'; }
  }
  return out;
}

/** Part of /admin/status. No secrets: only whether they are configured. */
export function webhookStatus(host) {
  const log = host.kvGet('webhook_log') || [];
  return {
    verify_token_configured: !!(host.env.STRAVA_VERIFY_TOKEN || '').trim(),
    subscription_id_check: !!(host.env.STRAVA_SUBSCRIPTION_ID || '').toString().trim(),
    athlete_id_known: ownerId(host) !== null,
    events: log.slice().reverse().map(({ at, type, aspect, id, result, done_at }) => ({ at, type: `${type}.${aspect}`, id, result, ...(done_at ? { done_at } : {}) })),
    pending: Object.keys(host.kvGet('webhook_pending') || {}).length + (host.kvGet('webhook_deauth_check') ? 1 : 0),
    rebuild_due_at: host.kvGet('webhook_rebuild_at') === null ? null : iso(host.kvGet('webhook_rebuild_at')),
    ignored: host.kvGet('webhook_ignored'),
    deauthorized: host.kvGet('strava_deauth'),
  };
}
