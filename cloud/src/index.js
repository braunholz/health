// Health Coach API — Cloudflare Worker (stateless router; 10 ms CPU on Workers Free).
// All data work happens in the athlete's Durable Object (AthleteDO, 30 s CPU per request).
//
// Routes (prefix /k/<READ_KEY> when the READ_KEY secret is set — the iOS app's base URL carries it):
//   GET  /                         dashboard page (dashboard.html with data injected)
//   GET  /app/summary.json | coach.json | activities.json | tracks.json | power.json | coach_engine.js
//   POST /app/health_upload.php    Apple Health days      ┐ X-Upload-Token header,
//   POST /app/feedback.php         coach feedback         │ same request / response
//   POST /app/sync_request.php     "sync now" from the app┘ shapes as the PHP files
//   POST|GET|DELETE /app/coach_chat, POST /app/coach_chat/apply   coach chat (B75), X-Upload-Token, src/coach_chat.js
//   POST /app/activity_exclude     mark an activity not mine / ignore for power / include again (B83), X-Upload-Token
//   POST|GET /app/gear_service.php  gear service log (B49), X-Upload-Token
//   POST /app/import?name=ride.fit  FIT / GPX / TCX (+ .gz) / .zip upload (≤ 95 MB)        ┐ X-Upload-Token
//   POST /app/import/start → {upload_id}; PUT /app/import/<id>/<n>; POST …/finish  │ (chunked, any size)
//   GET  /app/import/<job>  import job status + per-file results                   ┘
//   GET  braunholz.com/health/cb[/…]  Basic Auth (secret CB_AUTH_SHA256) → same files as /k/<READ_KEY>/…, key not exposed (src/private_dashboard.js)
//   GET|POST /strava/webhook       Strava push subscription (B51), workers.dev host only, public; secret STRAVA_VERIFY_TOKEN (src/strava_webhook.js)
//   GET  /polar/callback, POST /polar/webhook   Polar AccessLink (B40), workers.dev host only, secrets POLAR_CLIENT_ID/_SECRET/POLAR_WEBHOOK_SECRET (src/polar.js)
//   GET|POST /me/polar/connect, POST /me/polar/disconnect (also …/app/polar/* on the token and cb paths)
//   GET  /version                  public build info {ok, env, engine, api_compat, commit}; used by scripts/smoke_deploy.sh (the deploy gate, B87)
//   GET  /healthz                  liveness; /healthz/<HEALTH_KEY> = deep check (503 when stale)
//   /auth/*, GET /me               accounts and sign-in: e-mail code, passkeys, sessions (src/auth/); athlete routes also accept a session
//                                  (Authorization: Bearer hcs_… or cookie hc_session), also under the /me/ prefix: /me/app/summary.json, /me/app/health_upload.php, …
//   POST /me/export, GET /me/export/<id>[?status=1]  data export ZIP (B50, src/data_export.js); also …/app/export on the token and cb paths
//   GET  braunholz.com/ /de/ /privacy /imprint /terms /site.css /img/*  marketing website; POST /site/beta, GET /site/beta/confirm  beta sign-up (src/site.js)
//   GET  braunholz.com/ /de/ /privacy /imprint /terms /site.css /img/*   marketing website (B55); POST /site/beta + GET /site/beta/confirm = beta sign-up (src/site.js)
//   /admin/*                       Authorization: Bearer <ADMIN_TOKEN> (migration, rebuild, sync, status)
import CoachEngine from '../assets/coach_engine.mjs';
import { AthleteDO } from './athlete_do.js';
import { safeEqual, sha256hex } from './crypto.js';
import { handlePrivateDashboard, isCbHost } from './private_dashboard.js';
import { pwaResponse } from './pwa.js';
import { DirectoryDO } from './auth/directory.js';
import { handleAasa } from './auth/aasa.js';
import { cronAthletes, handleAuth, sessionFromRequest } from './auth/index.js';
import { handleSite } from './site.js';
import { WEBHOOK_PATH, handleStravaWebhook, isWebhookHost } from './strava_webhook.js';
import { CALLBACK_PATH as POLAR_CALLBACK, WEBHOOK_PATH as POLAR_WEBHOOK, handlePolarCallback, handlePolarOwner, handlePolarWebhook } from './polar.js';

export { AthleteDO, DirectoryDO };

const BACKUP_CRON = '37 2 * * *';   // UTC, must match [triggers] crons in wrangler.toml
const APP_FILES = new Set(['summary.json', 'coach.json', 'activities.json', 'tracks.json', 'power.json', 'coach_engine.js']);
const INGEST = { 'health_upload.php': '/ingest/health', 'feedback.php': '/ingest/feedback', 'sync_request.php': '/ingest/sync_request',
  'gear_service.php': '/ingest/gear_service' };   // gear_service.php: POST add/update/delete, GET list (B49)
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...SEC } });

// ── who is this? Phase 1: one athlete. Phase 2 swaps these resolvers for sessions / device tokens. ──
// The stub tells the DO its own name (X-Athlete, always overwritten here, so a client header never gets through): account athletes
// "u-…" keep their R2 originals under files/<athlete>/ (src/files.js).
const athleteStub = (env, name) => {
  const n = name || env.DEFAULT_ATHLETE || 'default';
  const stub = env.ATHLETE.get(env.ATHLETE.idFromName(`athlete:${n}`));
  return { fetch: (req) => { const r = new Request(req); r.headers.set('X-Athlete', n); return stub.fetch(r); } };
};

/** Upload token (X-Upload-Token) → athlete name, or null. Today: the iOS app's shared token (hash in UPLOAD_TOKEN_SHA256). */
async function athleteForUpload(request, env) {
  const tok = request.headers.get('X-Upload-Token') || '';
  if (!tok || !env.UPLOAD_TOKEN_SHA256) return null;
  return safeEqual(await sha256hex(tok), env.UPLOAD_TOKEN_SHA256.trim().toLowerCase()) ? (env.DEFAULT_ATHLETE || 'default') : null;
}
/** Read access: /k/<READ_KEY>/… path prefix (or X-Read-Key header) → [athlete, rest of path], or null. */
function athleteForRead(path, request, env) {
  if (!env.READ_KEY) return [env.DEFAULT_ATHLETE || 'default', path];
  const m = path.match(/^\/k\/([^/]+)(\/.*)?$/);
  if (m && safeEqual(m[1], env.READ_KEY)) return [env.DEFAULT_ATHLETE || 'default', m[2] || '/'];
  if (safeEqual(request.headers.get('X-Read-Key') || '', env.READ_KEY)) return [env.DEFAULT_ATHLETE || 'default', path];
  return null;
}
const isAdmin = (request, env) => !!env.ADMIN_TOKEN && safeEqual(request.headers.get('Authorization') || '', `Bearer ${env.ADMIN_TOKEN}`);

const forward = (stub, path, request, init = {}) =>
  stub.fetch(new Request(`https://athlete${path}`, { method: request.method, headers: request.headers, body: init.body ?? null }));

async function withSec(resp) {
  const r = new Response(resp.body, resp);
  for (const [k, v] of Object.entries(SEC)) r.headers.set(k, v);
  return r;
}

/**
 * Athlete write endpoints the web page uses (coach chat B75, feedback.php, sync_request.php): shared by the token / session path above
 * and by the Basic-Auth cb dashboard. `strip` = path below any /k/<key> prefix; `getWho` resolves the athlete (null = forbidden).
 * Returns null when `strip` is not one of these endpoints.
 */
export async function athleteWrite(env, strip, request, url, getWho) {
  // coach chat (B75): POST message, POST apply, GET history, DELETE history
  const cc = strip.match(/^\/app\/coach_chat(\/apply)?$/);
  if (cc) {
    const ok = cc[1] ? request.method === 'POST' : ['POST', 'GET', 'DELETE'].includes(request.method);
    if (!ok) return json({ ok: false, error: 'method not allowed' }, 405);
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    const body = request.method === 'POST' ? await request.text() : null;
    if (body && body.length > 20_000) return json({ ok: false, error: 'too large' }, 413);
    return withSec(await athleteStub(env, who).fetch(new Request(`https://athlete/ingest/coach_chat${cc[1] ? '_apply' : ''}${cc[1] ? '' : url.search}`, { method: request.method, body })));
  }
  // consent log (B106): GET state, POST {kind, granted, version?, client?}; session (/me/app/consent), upload token and cb path
  if (strip === '/app/consent') {
    if (!['GET', 'POST'].includes(request.method)) return json({ ok: false, error: 'method not allowed' }, 405);
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    const body = request.method === 'POST' ? await request.text() : null;
    if (body && body.length > 2_000) return json({ ok: false, error: 'too large' }, 413);
    return withSec(await athleteStub(env, who).fetch(new Request('https://athlete/ingest/consent', { method: request.method, body })));
  }
  // data export (B50): POST starts a job, GET /export/<id> = status (?status=1) or the ZIP once done. Session, upload token or cb Basic-Auth path.
  const ex = strip.match(/^(?:\/app)?\/export(?:\/([\w-]{1,40}))?$/);
  if (ex) {
    const ok = ex[1] ? request.method === 'GET' : request.method === 'POST';
    if (!ok) return json({ ok: false, error: 'method not allowed' }, 405);
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    const q = `athlete=${encodeURIComponent(who)}${ex[1] && url.searchParams.get('status') === '1' ? '&status=1' : ''}`;
    return withSec(await athleteStub(env, who).fetch(new Request(`https://athlete/ingest/${ex[1] ? `export/${ex[1]}` : 'export_start'}?${q}`, { method: ex[1] ? 'GET' : 'POST' })));
  }
  // B83 "not mine" / "ignore for power" / "include again": POST {id, reason: 'not_mine' | 'exclude_metrics' | null}; upload token, session (/me/…) or cb path
  if (strip === '/app/activity_exclude') {
    if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    const body = await request.text();
    if (body.length > 2_000) return json({ ok: false, error: 'too large' }, 413);
    return withSec(await athleteStub(env, who).fetch(new Request('https://athlete/ingest/activity_exclude', { method: 'POST', body })));
  }
  // Polar AccessLink (B40): connect (302 to Polar, or JSON {url} for POST / ?json=1) and disconnect; session (/me/polar/…), upload token and cb path
  const po = strip.match(/^(?:\/app)?\/polar\/(connect|disconnect)$/);
  if (po) {
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    return withSec(await handlePolarOwner(po[1], request, env, url, who, (n) => athleteStub(env, n)));
  }
  const ing = strip.match(/^\/app\/([\w.]+\.php)$/);
  if (ing && INGEST[ing[1]]) {
    const listing = ing[1] === 'gear_service.php' && request.method === 'GET';
    if (request.method !== 'POST' && !listing) return json({ ok: false, error: 'POST only' }, 405);
    const who = await getWho();
    if (!who) return json({ ok: false, error: 'forbidden' }, 403);
    const len = Number(request.headers.get('Content-Length') || 0);
    if (len > 2_000_000) return json({ ok: false, error: 'too large' }, 413);
    const body = ing[1] === 'sync_request.php' || listing ? null : await request.text();
    if (body && body.length > 2_000_000) return json({ ok: false, error: 'too large' }, 413);
    return withSec(await athleteStub(env, who).fetch(new Request(`https://athlete${INGEST[ing[1]]}`, { method: listing ? 'GET' : 'POST', body })));
  }
  return null;
}

/** Dashboard page / app files for an athlete; `rest` is the path below the read-key prefix. Shared by /k/<key>/… and braunholz.com/health/cb/…. */
async function readOutput(env, who, rest, request) {
  const pwa = pwaResponse(rest, request.method); if (pwa) return withSec(pwa);   // manifest + icons (static, no data)
  let name = null;
  if (rest === '/' || rest === '/index.html') name = 'index.html';
  else { const m = rest.match(/^\/app\/([\w.]+)$/); if (m && APP_FILES.has(m[1])) name = m[1]; }
  if (!name) return json({ ok: false, error: 'not found' }, 404);
  return withSec(await athleteStub(env, who).fetch(new Request(`https://athlete/out/${name}`, { method: request.method, headers: request.headers })));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let path = url.pathname;
    // Marketing website (B55): the few public pages on SITE_HOSTS + POST /site/beta; everything else falls through unchanged.
    const site = await handleSite(request, env, url);
    if (site) return site;
    // Passkeys on iOS: /.well-known/apple-app-site-association on the rpId host (404 until APPLE_TEAM_ID is set)
    const aasa = handleAasa(request, env, url);
    if (aasa) return aasa;
    // www.braunholz.com/health…: 301 to the apex (the private dashboard and the shut-off below live only there; routes
    // www.braunholz.com/health and www.braunholz.com/health/*). Other www paths never reach the Worker.
    if (url.hostname.toLowerCase() === 'www.braunholz.com' && (url.pathname === '/health' || url.pathname.startsWith('/health/'))) {
      return new Response(null, { status: 301, headers: { Location: `https://braunholz.com${url.pathname}${url.search}`, 'Cache-Control': 'no-store' } });
    }
    // braunholz.com/health/… outside /health/cb: the old FTP-hosted static dashboard (Host Europe) is shut off here (routes
    // braunholz.com/health and braunholz.com/health/*), so nothing of it reaches the public, whatever is still on that server.
    if (isCbHost(url) && (url.pathname === '/health' || url.pathname.startsWith('/health/'))
        && !(url.pathname === '/health/cb' || url.pathname.startsWith('/health/cb/'))) {
      return new Response('gone', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
    }
    // braunholz.com (route braunholz.com/health/cb*): Basic-Auth protected dashboard; this host NEVER reaches the resolvers below.
    // Writes from that page (feedback, coach chat, sync request) go through `write` = athleteWrite as the default athlete; the upload token is never involved.
    if (isCbHost(url)) return handlePrivateDashboard(request, env, url, (rest, req) => readOutput(env, env.DEFAULT_ATHLETE || 'default', rest, req),
      (rest, req) => athleteWrite(env, rest, req, new URL(req.url), async () => env.DEFAULT_ATHLETE || 'default'));
    // Strava push subscription: public by design (Strava cannot send our keys), validated in strava_webhook.js. Not under /k/<key>, not on other hosts.
    if (path === WEBHOOK_PATH) {
      if (!isWebhookHost(url)) return json({ ok: false, error: 'not found' }, 404);
      return handleStravaWebhook(request, env, ctx, url, () => athleteStub(env));
    }
    // Polar AccessLink (B40): OAuth callback (signed state) and webhook (HMAC signature); public, workers.dev host only, off without POLAR_CLIENT_ID / _SECRET
    if (path === POLAR_CALLBACK || path === POLAR_WEBHOOK) {
      if (!isWebhookHost(url)) return json({ ok: false, error: 'not found' }, 404);
      return withSec(path === POLAR_CALLBACK ? await handlePolarCallback(request, env, url, (n) => athleteStub(env, n))
        : await handlePolarWebhook(request, env, ctx, () => athleteStub(env)));
    }
    // /healthz: liveness only (public, no data). /healthz/<HEALTH_KEY>: deep check (build / sync / backup age), 503 when stale.
    if (path === '/healthz') return json({ ok: true, service: 'health-coach-api', env: env.ENVIRONMENT || 'unset' });
    // /version: what is actually running (engine version bundled into this Worker, commit passed at deploy time with --var COMMIT:<sha>). Public, no data.
    if (path === '/version') return json({ ok: true, env: env.ENVIRONMENT || 'unset', engine: CoachEngine.engineVersion, api_compat: CoachEngine.apiCompat, commit: env.COMMIT || 'unknown' });
    const hz = path.match(/^\/healthz\/([^/]+)$/);
    if (hz) {
      if (!env.HEALTH_KEY || !safeEqual(hz[1], env.HEALTH_KEY)) return json({ ok: false, error: 'not found' }, 404);
      const names = (env.ATHLETES || env.DEFAULT_ATHLETE || 'default').split(',').map((s) => s.trim()).filter(Boolean);
      const res = await Promise.all(names.map(async (n) => ({ athlete: n, ...(await (await athleteStub(env, n).fetch(new Request('https://athlete/health'))).json()) })));
      const ok = res.every((r) => r.ok);
      return json({ ok, env: env.ENVIRONMENT || 'unset', athletes: res.map(({ athlete, ...r }, i) => ({ athlete: `#${i + 1}`, ...r })) }, ok ? 200 : 503);
    }

    if (path === '/me' || path.startsWith('/auth/')) return handleAuth(request, env, url);

    // Accounts: a valid session (Bearer hcs_… or cookie) resolves to the account's own athlete. Legacy READ_KEY / upload token keep working
    // unchanged; they never start with "hcs_", so legacy traffic does not touch the directory. /me/<x> is the session-only spelling of /<x>.
    const sess = await sessionFromRequest(request, env);
    const sessWho = sess ? sess.account.athlete : null;
    if (path.startsWith('/me/')) {
      if (!sessWho) return json({ ok: false, error: 'not signed in' }, 401);
      path = path.slice(3);
    }

    if (path.startsWith('/admin/')) {
      if (!isAdmin(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
      const stub = athleteStub(env, url.searchParams.get('athlete'));
      // /admin/ingest/* = the athlete endpoints for any athlete (tests on a scratch athlete)
      const target = path.startsWith('/admin/ingest/') ? path.slice(6) : path;
      return withSec(await stub.fetch(new Request(`https://athlete${target}${url.search}`, { method: 'POST', body: request.method === 'GET' ? null : request.body })));
    }

    // ingest: accepted with or without the read-key prefix (the upload token authenticates)
    const strip = path.replace(/^\/k\/[^/]+/, '');
    // file import: FIT / ZIP upload (single request or chunked), job status
    const im = strip.match(/^\/app\/import(?:\/(start|[\w-]+))?(?:\/(\d+|finish))?$/);
    if (im) {
      const who = (await athleteForUpload(request, env)) || sessWho;
      if (!who) return json({ ok: false, error: 'forbidden' }, 403);
      let target;
      if (!im[1] && request.method === 'POST') target = `/ingest/import?name=${encodeURIComponent(url.searchParams.get('name') || '')}`;
      else if (im[1] === 'start' && request.method === 'POST') target = '/ingest/import_start';
      else if (im[1] && im[2] === 'finish' && request.method === 'POST') target = `/ingest/import_finish/${im[1]}`;
      else if (im[1] && im[2] && request.method === 'PUT') target = `/ingest/import_part/${im[1]}/${im[2]}`;
      else if (im[1] && !im[2] && request.method === 'GET') target = `/ingest/import_status/${im[1]}`;
      else return json({ ok: false, error: 'method not allowed' }, 405);
      return withSec(await athleteStub(env, who).fetch(new Request(`https://athlete${target}`, { method: 'POST', body: request.body })));
    }
    const wr = await athleteWrite(env, strip, request, url, async () => (await athleteForUpload(request, env)) || sessWho);
    if (wr) return wr;

    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ ok: false, error: 'method not allowed' }, 405);
    const legacy = athleteForRead(path, request, env);
    const rd = sessWho && !(env.READ_KEY && legacy) ? [sessWho, path] : legacy;   // a session wins unless a real read key was presented
    if (!rd) return json({ ok: false, error: 'not found' }, 404);    // don't reveal that the key is wrong
    return readOutput(env, rd[0], rd[1], request);
  },

  async scheduled(event, env, ctx) {
    const owner = (env.ATHLETES || env.DEFAULT_ATHLETE || 'default').split(',').map((s) => s.trim()).filter(Boolean);
    const backup = event.cron === BACKUP_CRON;            // nightly: dump every athlete to R2 (no-op without a bucket)
    // Account athletes (B36): a bounded, rotating slice of the directory per tick (CRON_ACCOUNTS_PER_TICK, default 100), so a growing
    // user base never blows the subrequest limit; the owner's athletes always run. A directory failure must not stop the owner's run.
    let accounts = [];
    try { accounts = await cronAthletes(env, backup ? 'backup' : 'cron', Math.min(Math.max(Number(env.CRON_ACCOUNTS_PER_TICK) || 100, 1), 400)); }
    catch (e) { console.error('cron: directory enumeration failed', String(e && e.message || e)); }
    const names = [...new Set([...owner, ...accounts])];
    for (const n of names) {
      ctx.waitUntil((async () => {
        const r = await athleteStub(env, n).fetch(new Request(backup ? `https://athlete/cron_backup?athlete=${encodeURIComponent(n)}` : 'https://athlete/cron', { method: 'POST' }));
        if (!r.ok) throw new Error(`${backup ? 'backup' : 'cron'} for athlete #${names.indexOf(n) + 1} answered ${r.status}`);   // failed run shows up in Workers Logs / invocation errors
      })());
    }
  },
};
