// Private dashboard entry point: https://braunholz.com/health/cb  (Workers route braunholz.com/health/cb*, production only).
//
// Everything on the braunholz.com host is handled HERE and nowhere else: the request never reaches the /k/<READ_KEY>
// resolver, /admin or the ingest endpoints. Flow:
//   1. HTTP Basic Auth: SHA-256 of the decoded "user:password" must equal the secret CB_AUTH_SHA256 (hex, lower-case),
//      compared in constant time. Secret missing -> 503, wrong / missing credentials -> 401 (+ WWW-Authenticate).
//   2. /health/cb -> redirect to /health/cb/ ; /health/cb/<rest> is answered exactly like /k/<READ_KEY>/<rest>
//      (internal rewrite via the `read` callback, same athlete) so the read key never reaches the browser.
//      GET / HEAD: only the read files (index.html, app/*.json, coach_engine.js, manifest + icons), no uploads.
//      Writes by the page (owner only, same Basic Auth): POST app/feedback.php, app/coach_chat, app/coach_chat/apply, app/sync_request.php, app/activity_exclude
//      and GET app/coach_chat (history), via the `write` callback (= the athlete endpoints as the default athlete; the upload token
//      is never involved). Anything else (other paths, PUT / DELETE / PATCH) -> 404 / 405. Writes need the header X-Pacivo: 1 (a
//      non-simple header, so a foreign site cannot ride on the browser's cached Basic credentials) and a same-origin Origin if sent.
//   3. Every response carries Cache-Control: private, no-store and X-Robots-Tag: noindex.
// Brute-force brake: per client IP, failed logins are counted in the Cache API (per data centre, best effort).
// After MAX_FAILS failures within WINDOW_S the IP gets 429 until the window (which restarts on each failure) ends.
import { safeEqual, sha256hex } from './crypto.js';

export const CB_HOSTS = new Set(['braunholz.com']);   // apex only; no www route (see README). Add 'www.braunholz.com' here AND in wrangler.toml to enable.
export const CB_PREFIX = '/health/cb';
export const MAX_FAILS = 10;
export const WINDOW_S = 900;
/** the only writes allowed on the cb host: path (below the prefix) -> methods */
export const CB_WRITES = { '/app/feedback.php': ['POST'], '/app/coach_chat': ['POST', 'GET'], '/app/coach_chat/apply': ['POST'], '/app/sync_request.php': ['POST'],
  '/app/export': ['POST'], '/app/consent': ['POST', 'GET'],
  '/app/activity_exclude': ['POST'] };   // B83 not mine / ignore for power   // data export (B50); GET /app/export/<id> is allowed by the pattern below
export const CB_WRITE_MAX = 64_000;   // bytes (Content-Length); the athlete routes apply their own, tighter caps on top

const HDR = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const text = (status, body, extra = {}) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...HDR, ...extra } });

export const isCbHost = (url) => CB_HOSTS.has(url.hostname.toLowerCase());

/** "Authorization: Basic <b64>" -> "user:password" (UTF-8), or null. */
export function basicCredentials(request) {
  const m = /^Basic\s+([A-Za-z0-9+/=_-]+)\s*$/i.exec(request.headers.get('Authorization') || '');
  if (!m) return null;
  try {
    const bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch { return null; }
}

// ── brute-force brake (Cache API; skipped silently where unavailable or the IP is unknown) ──
const failKey = (ip) => new Request(`https://cb-auth-brake.invalid/fail/${encodeURIComponent(ip)}`);
const cacheStore = () => (typeof caches !== 'undefined' ? caches.default : null);
async function failCount(ip) {
  const c = cacheStore(); if (!c || !ip) return 0;
  try { const r = await c.match(failKey(ip)); return r ? Number(await r.text()) || 0 : 0; } catch { return 0; }
}
async function setFails(ip, n) {
  const c = cacheStore(); if (!c || !ip) return;
  try {
    if (n === 0) await c.delete(failKey(ip));
    else await c.put(failKey(ip), new Response(String(n), { headers: { 'Cache-Control': `max-age=${WINDOW_S}` } }));
  } catch { /* best effort */ }
}

/**
 * @param read async (rest, request) => Response   answers like /k/<READ_KEY><rest> (rest starts with '/')
 * @param write async (rest, request) => Response|null   the athlete write endpoint for `rest` (only called for CB_WRITES)
 * @returns Response (always: the caller must not fall through for a CB host)
 */
export async function handlePrivateDashboard(request, env, url, read, write) {
  if (!env.CB_AUTH_SHA256) return text(503, 'not configured');
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (await failCount(ip) >= MAX_FAILS) return text(429, 'too many attempts', { 'Retry-After': String(WINDOW_S) });
  const cred = basicCredentials(request);
  const ok = cred !== null && safeEqual(await sha256hex(cred), env.CB_AUTH_SHA256.trim().toLowerCase());
  if (!ok) {
    if (cred !== null) await setFails(ip, await failCount(ip) + 1);
    return text(401, 'authentication required', { 'WWW-Authenticate': 'Basic realm="Pacivo", charset="UTF-8"' });
  }
  if (await failCount(ip)) await setFails(ip, 0);

  // authenticated from here on
  const path = url.pathname;
  if (path === CB_PREFIX) return new Response(null, { status: 302, headers: { Location: `${CB_PREFIX}/${url.search}`, ...HDR } });
  if (!path.startsWith(`${CB_PREFIX}/`)) return text(404, 'not found');     // /health/cbfoo, /health/CB/, /health/cb%2F.. ...
  const rest = path.slice(CB_PREFIX.length);
  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const wm = Object.prototype.hasOwnProperty.call(CB_WRITES, rest) ? CB_WRITES[rest] : /^\/app\/export\/[\w-]{1,40}$/.test(rest) ? ['GET'] : null;
  if (wm && (!isRead || (request.method === 'GET' && wm.includes('GET')))) {
    if (!write || !wm.includes(request.method)) return text(405, 'method not allowed', { Allow: wm.join(', ') });
    if (request.headers.get('X-Pacivo') !== '1') return text(403, 'forbidden');
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return text(403, 'forbidden');
    if (Number(request.headers.get('Content-Length') || 0) > CB_WRITE_MAX) return text(413, 'too large');
    const w = await write(rest, request);
    if (!w) return text(404, 'not found');
    const wr = new Response(w.body, w);
    for (const [k, v] of Object.entries(HDR)) wr.headers.set(k, v);
    return wr;
  }
  if (!isRead) return text(405, 'method not allowed', { Allow: wm ? wm.join(', ') : 'GET, HEAD' });
  const resp = await read(rest, request);
  const r = new Response(resp.body, resp);
  for (const [k, v] of Object.entries(HDR)) r.headers.set(k, v);
  return r;
}
