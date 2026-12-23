// Accounts and sign-in: /auth/*, GET /me and the session lookup used by the athlete-data routes in src/index.js.
// Flow: e-mail code (sign-up / recovery)  →  registration session  →  passkey registration  →  login session.
// Later logins: passkey (discoverable credential, no e-mail needed). Sessions: opaque random token, stored hashed,
// httpOnly cookie for web + Bearer for the app, 30-day sliding expiry. Rate limits live in the directory DO.
import { safeEqual, sha256hex } from '../crypto.js';
import { b64uEncode, challengeOf, verifyAssertion, verifyRegistration } from './webauthn.js';
import { codeMessage, getMailer, langOf } from './mailer.js';
import { TTL } from './directory.js';

const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' };
const COOKIE = 'hc_session';
const HOUR = 3_600_000;
const reply = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...SEC, ...extra } });
const fail = (status, error, extra) => reply({ ok: false, error }, status, extra);
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

// ── directory access (one global Durable Object) ──
async function dir(env, op, ...args) {
  const stub = env.DIRECTORY.get(env.DIRECTORY.idFromName('directory'));
  const r = await stub.fetch(new Request('https://directory/op', { method: 'POST', body: JSON.stringify({ op, args }) }));
  if (!r.ok) throw new Error(`directory ${op} ${r.status}`);
  return (await r.json()).r;
}

/** Next slice of account athlete names for the cron (rotating cursor kept in the directory; `kind` = 'cron' | 'backup'). */
export async function cronAthletes(env, kind, limit) {
  if (!env.DIRECTORY) return [];
  return (await dir(env, 'cronBatch', kind, limit)) || [];
}

// ── config ──
export const authConfig = (env) => {
  const rpId = (env.AUTH_RP_ID || '').trim();
  const origins = (env.AUTH_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return rpId && origins.length && env.DIRECTORY ? { rpId, origins } : null;
};
const clientIp = (req) => req.headers.get('CF-Connecting-IP') || 'unknown';

// ── App Review account (B107) ──
// Apple's reviewer cannot read mail sent to our demo address. With REVIEW_EMAIL (var) AND REVIEW_CODE (6 digits, Worker secret, never in the repo)
// set, /auth/email/start for exactly that address sends nothing and /auth/email/verify accepts the fixed code. Everything after that is the normal
// flow (registration token → passkey). The account's athlete is the fixed synthetic athlete "review" (never "u-…"), and deleting it removes only the account, passkeys and sessions (the synthetic athlete stays), so the same address and code sign up again.
export const REVIEW_ATHLETE = 'review';
const reviewEmail = (env) => (/^\d{6}$/.test(String(env.REVIEW_CODE ?? '')) ? normaliseEmail(env.REVIEW_EMAIL) : null);
const isReviewEmail = (env, email) => { const r = reviewEmail(env); return !!r && !!email && safeEqual(r, email); };

// ── e-mail ──
export function normaliseEmail(raw) {
  if (typeof raw !== 'string') return null;
  const e = raw.normalize('NFKC').trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$/.test(e) ? e : null;
}
const emailHash = (env, e) => sha256hex(`${env.AUTH_PEPPER || 'pacivo-email-v1'}:${e}`);
const codeHash = (eh, code) => sha256hex(`${eh}:${code}`);
function newCode() {            // 6 digits, uniform (rejection sampling)
  for (;;) { const v = new DataView(rand(4).buffer).getUint32(0); if (v < 4_000_000_000) return String(v % 1_000_000).padStart(6, '0'); }
}

// ── tokens and cookies ──
const newToken = (prefix) => prefix + b64uEncode(rand(32));
const cookieOf = (req, name) => { for (const p of (req.headers.get('Cookie') || '').split(';')) { const i = p.indexOf('='); if (i > 0 && p.slice(0, i).trim() === name) return p.slice(i + 1).trim(); } return null; };
const sessionCookie = (tok, maxAge) => `${COOKIE}=${tok}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
const bearer = (req) => { const m = (req.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i); return m ? m[1] : null; };

/** CSRF: SameSite=Lax plus an Origin allow-list for state-changing requests. Safe methods never need it. */
export function originOk(request, env, { required }) {
  const o = request.headers.get('Origin');
  if (!o) return !required;
  return (authConfig(env)?.origins || []).includes(o);
}
const isSafe = (m) => m === 'GET' || m === 'HEAD' || m === 'OPTIONS';

/**
 * Session of this request, or null: { account: {id,email,athlete,…}, token, via: 'bearer'|'cookie' }.
 * Used by /auth/* and by the athlete-data routes. Tokens start with "hcs_"; the legacy READ_KEY / upload token never do, so
 * those requests never touch the directory. A cookie session on a state-changing request needs an allowed Origin.
 */
export async function sessionFromRequest(request, env) {
  if (!env.DIRECTORY) return null;
  const b = bearer(request), c = cookieOf(request, COOKIE);
  const cands = [[b, 'bearer'], [c, 'cookie']].filter(([t]) => t && t.startsWith('hcs_') && t.length < 100);
  for (const [token, via] of cands) {
    if (via === 'cookie' && !isSafe(request.method) && !originOk(request, env, { required: true })) continue;
    const account = await dir(env, 'getSession', await sha256hex(token), 'session');
    if (account) return { account, token, via };
  }
  return null;
}
export const athleteOf = (account) => account.athlete;

async function issueSession(env, account) {
  const token = newToken('hcs_');
  const { expires_at } = await dir(env, 'putSession', await sha256hex(token), { kind: 'session', accountId: account.id });
  return { token, expires_at, cookie: sessionCookie(token, TTL.session / 1000) };
}
const sessionBody = (s, account) => ({ ok: true, token: s.token, expires_at: new Date(s.expires_at).toISOString(), account: { id: account.id, email: account.email } });

async function body(request, max = 64 * 1024) {
  const t = await request.text();
  if (t.length > max) return null;
  try { const j = JSON.parse(t || '{}'); return j && typeof j === 'object' ? j : null; } catch { return null; }
}
async function limited(env, key, limit, windowMs) {
  const r = await dir(env, 'hit', key, limit, windowMs);
  return r.ok ? null : fail(429, 'too many requests', { 'Retry-After': String(r.retry_after) });
}

// ── owner migration: attach the legacy athlete to the owner's account ──
// Needs a session AND the legacy read key (X-Read-Key, constant-time compare). Once only: the legacy athlete must not belong to an account
// yet, and the caller's own account athlete must be empty. Afterwards the session resolves to the legacy athlete (no data is copied).
async function claimLegacy(request, env) {
  const s = await sessionFromRequest(request, env);
  if (!s) return fail(401, 'not signed in');
  const lim = await limited(env, `ip:claim:${clientIp(request)}`, 5, HOUR);
  if (lim) return lim;
  const legacy = env.DEFAULT_ATHLETE || 'default', key = request.headers.get('X-Read-Key') || '';
  if (!env.READ_KEY || !key || !safeEqual(key, env.READ_KEY)) {
    // lengths only, never the key: tells "no key configured" / "nothing sent" / "different key" apart in the Worker log
    console.log(JSON.stringify({ auth: 'claim_refused', why: !env.READ_KEY ? 'no READ_KEY' : !key ? 'no key sent' : 'key differs', sent: key.length, want: String(env.READ_KEY || '').length }));
    return fail(403, !env.READ_KEY ? 'read key not configured on this server' : !key ? 'no read key sent' : `read key not accepted (sent ${key.length} characters)`);
  }
  const own = s.account.athlete;
  if (own === REVIEW_ATHLETE) return fail(403, 'not allowed for the review account');
  if (own === legacy) return fail(409, 'already claimed');
  const e = await env.ATHLETE.get(env.ATHLETE.idFromName(`athlete:${own}`)).fetch(new Request('https://athlete/account/empty', { method: 'POST', headers: { 'X-Athlete': own } }));
  // X-Replace-Own-Data: 1 = the user confirmed that this new account's own data (typically the first Apple Health upload right after
  // sign-in) is thrown away; the account's own athlete "u-<id>" is wiped below after the claim, the legacy data stays untouched.
  const replace = request.headers.get('X-Replace-Own-Data') === '1';
  if (!e.ok) return fail(500, 'check failed');
  if (!replace && !(await e.json()).empty) return fail(409, 'this account already has data');
  if ((await dir(env, 'claimLegacy', s.account.id, legacy)) !== 'ok') return fail(409, 'already claimed');
  console.log(`owner claim: account ${s.account.id.slice(0, 6)}… now owns the legacy athlete`);   // no key, no e-mail
  // the new account's own athlete goes away (best effort; empty, or its data was given up with X-Replace-Own-Data)
  await env.ATHLETE.get(env.ATHLETE.idFromName(`athlete:${own}`)).fetch(new Request(`https://athlete/account/wipe?athlete=${encodeURIComponent(own)}`, { method: 'POST' })).catch(() => {});
  return reply({ ok: true, athlete: legacy });
}

// ── handlers ──
async function emailStart(request, env) {
  const b = await body(request); const email = normaliseEmail(b?.email);
  if (!email) return fail(400, 'invalid e-mail');
  if (isReviewEmail(env, email)) {                    // nothing is sent, no code is stored; the same limits as everybody
    const lim = await limited(env, `ip:start:${clientIp(request)}`, 10, HOUR);
    if (lim) return lim;
    await dir(env, 'hit', `em:start:${await emailHash(env, email)}`, 5, HOUR);
    console.log('review sign-in: code request answered without mail');          // marker only: no address, no code
    return reply({ ok: true });
  }
  const mailer = getMailer(env);
  if (!mailer) return fail(503, 'mail delivery not configured');
  const ip = clientIp(request), eh = await emailHash(env, email);
  const lim = await limited(env, `ip:start:${ip}`, 10, HOUR);
  if (lim) return lim;
  // Per-address limit answers the same {ok:true} but sends nothing: no oracle, and nobody can mail-bomb an address.
  if ((await dir(env, 'hit', `em:start:${eh}`, 5, HOUR)).ok) {
    const code = newCode();
    await dir(env, 'putCode', eh, await codeHash(eh, code));
    try { await mailer.send({ to: email, ...codeMessage(code, langOf(request.headers.get('Accept-Language'))) }); }
    catch (e) { console.error('mailer failed:', String(e && e.message || e).slice(0, 120)); return fail(503, 'mail delivery failed'); }   // no address in the log
  }
  return reply({ ok: true });         // identical for known and unknown addresses
}

async function emailVerify(request, env) {
  const b = await body(request); const email = normaliseEmail(b?.email), code = String(b?.code ?? '');
  if (!email || !/^\d{6}$/.test(code)) return fail(400, 'invalid or expired code');
  const lim = await limited(env, `ip:verify:${clientIp(request)}`, 30, HOUR);
  if (lim) return lim;
  const eh = await emailHash(env, email);
  let res;
  if (isReviewEmail(env, email)) {
    // fixed code: 10 tries per hour per address (every attempt counts, also a right one), then the same answer as any wrong code
    const h = await dir(env, 'hit', `em:verify:${eh}`, 10, HOUR);
    res = h.ok && safeEqual(code, String(env.REVIEW_CODE)) ? 'ok' : 'bad';
    if (res === 'ok') console.log('review sign-in: fixed code accepted');
  } else res = await dir(env, 'checkCode', eh, await codeHash(eh, code));
  if (res !== 'ok') return fail(400, 'invalid or expired code');       // wrong, expired, locked, never requested: one answer
  const token = newToken('hcr_');
  const { expires_at } = await dir(env, 'putSession', await sha256hex(token), { kind: 'reg', email, emailHash: eh });
  return reply({ ok: true, registration_token: token, expires_in: Math.round((expires_at - Date.now()) / 1000) });
}

async function regSession(request, env) {
  const t = bearer(request);
  if (!t || !t.startsWith('hcr_')) return null;
  const h = await sha256hex(t);
  const s = await dir(env, 'getSession', h, 'reg');
  return s ? { ...s, hash: h } : null;
}

async function registerOptions(request, env, cfg) {
  const s = await regSession(request, env);
  if (!s) return fail(401, 'registration session required');
  const lim = await limited(env, `ip:reg:${clientIp(request)}`, 30, HOUR);
  if (lim) return lim;
  const existing = await dir(env, 'accountByEmailHash', s.email_hash);     // e-mail proven → adding a passkey to the account = recovery
  const userId = existing ? existing.id : b64uEncode(rand(16));
  const challenge = b64uEncode(rand(32));
  await dir(env, 'putChallenge', challenge, 'reg', { reg: s.hash, userId });
  return reply({ ok: true, publicKey: {
    challenge, rp: { id: cfg.rpId, name: 'Pacivo' }, user: { id: userId, name: s.email, displayName: s.email },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none', timeout: 300000 } });
}

async function registerVerify(request, env, cfg) {
  const s = await regSession(request, env);
  if (!s) return fail(401, 'registration session required');
  const cred = await body(request);
  const ch = challengeOf(cred?.response?.clientDataJSON);
  const taken = ch && await dir(env, 'takeChallenge', ch, 'reg');                // single use, consumed even if verification fails
  if (!taken || !safeEqual(taken.ref.reg, s.hash)) return fail(400, 'registration failed: challenge');
  let c;
  try { c = await verifyRegistration(cred, { challenge: ch, origins: cfg.origins, rpId: cfg.rpId }); } catch (e) { console.log(JSON.stringify({ auth: 'register_verify_failed', why: String(e?.message || e).slice(0, 60) })); return fail(400, `registration failed: ${String(e?.message || 'invalid').slice(0, 60)}`); }
  const userId = taken.ref.userId;
  const acc = await dir(env, 'registerCredential', { userId, athlete: isReviewEmail(env, s.email) ? REVIEW_ATHLETE : `u-${userId}`, email: s.email, emailHash: s.email_hash, credential: c });
  if (!acc) return fail(400, 'registration failed');                             // credential id already registered
  await dir(env, 'deleteSession', s.hash);                                        // registration session is single use
  const sess = await issueSession(env, acc);
  return reply(sessionBody(sess, acc), 200, { 'Set-Cookie': sess.cookie });
}

// E-mail-only sign-in: the proven e-mail (registration session) becomes a login session without a passkey. For builds and devices
// that cannot create one (no Associated Domains, no iCloud Keychain); a passkey can be added on any later sign-in.
async function emailSession(request, env) {
  const s = await regSession(request, env);
  if (!s) return fail(401, 'registration session required');
  const lim = await limited(env, `ip:reg:${clientIp(request)}`, 30, HOUR);
  if (lim) return lim;
  const userId = b64uEncode(rand(16));
  const acc = await dir(env, 'ensureAccount', { userId, athlete: isReviewEmail(env, s.email) ? REVIEW_ATHLETE : `u-${userId}`, email: s.email, emailHash: s.email_hash });
  if (!acc) return fail(400, 'sign-in failed');
  await dir(env, 'deleteSession', s.hash);                                        // registration session is single use
  const sess = await issueSession(env, acc);
  return reply(sessionBody(sess, acc), 200, { 'Set-Cookie': sess.cookie });
}

async function loginOptions(request, env, cfg) {
  const lim = await limited(env, `ip:login:${clientIp(request)}`, 60, 10 * 60_000);
  if (lim) return lim;
  const challenge = b64uEncode(rand(32));
  await dir(env, 'putChallenge', challenge, 'login', null);
  // discoverable credential: no allowCredentials, so the response is the same for everybody (nothing to enumerate)
  return reply({ ok: true, publicKey: { challenge, rpId: cfg.rpId, userVerification: 'required', allowCredentials: [], timeout: 300000 } });
}

async function loginVerify(request, env, cfg) {
  const lim = await limited(env, `ip:login:${clientIp(request)}`, 60, 10 * 60_000);
  if (lim) return lim;
  const cred = await body(request);
  const ch = challengeOf(cred?.response?.clientDataJSON);
  const taken = ch && await dir(env, 'takeChallenge', ch, 'login');
  const stored = taken && typeof cred.id === 'string' ? await dir(env, 'credential', cred.id) : null;
  const bad = () => fail(401, 'sign-in failed');
  if (!taken || !stored) return bad();
  let count;
  try { count = await verifyAssertion(cred, { publicKey: stored.public_key, signCount: stored.sign_count }, { challenge: ch, origins: cfg.origins, rpId: cfg.rpId }); } catch { return bad(); }
  const uh = cred.response.userHandle;                                            // when present it must name the credential's account
  if (uh && !safeEqual(uh, stored.account_id)) return bad();
  if (!(await dir(env, 'bumpCounter', stored.id, stored.sign_count, count))) return bad();
  const acc = await dir(env, 'accountById', stored.account_id);
  if (!acc) return bad();
  const sess = await issueSession(env, acc);
  return reply(sessionBody(sess, acc), 200, { 'Set-Cookie': sess.cookie });
}

export async function handleAuth(request, env, url) {
  const path = url.pathname, m = request.method;
  const cfg = authConfig(env);
  if (!cfg) return fail(503, 'accounts not configured');
  // Browsers always send Origin on cross-site POSTs: when present it must be ours (app requests carry none).
  if (!isSafe(m) && !originOk(request, env, { required: false })) return fail(403, 'origin not allowed');

  if (path === '/me') {
    if (m !== 'GET') return fail(405, 'method not allowed');
    const s = await sessionFromRequest(request, env);
    if (!s) return fail(401, 'not signed in');
    const passkeys = await dir(env, 'credentialsOf', s.account.id);
    return reply({ ok: true, id: s.account.id, email: s.account.email, created_at: new Date(s.account.created_at).toISOString(), passkeys: passkeys.map((p) => ({ id: p.id.slice(0, 8), transports: p.transports, created_at: new Date(p.created_at).toISOString() })) });
  }
  const route = `${m} ${path}`;
  switch (route) {
    case 'POST /auth/email/start': return emailStart(request, env);
    case 'POST /auth/email/verify': return emailVerify(request, env);
    case 'POST /auth/email/session': return emailSession(request, env);
    case 'POST /auth/passkey/register/options': return registerOptions(request, env, cfg);
    case 'POST /auth/passkey/register/verify': return registerVerify(request, env, cfg);
    case 'POST /auth/passkey/login/options': return loginOptions(request, env, cfg);
    case 'POST /auth/passkey/login/verify': return loginVerify(request, env, cfg);
    case 'POST /auth/session/refresh': {           // rotates the token: the old one dies, the new one has a fresh 30 days
      const s = await sessionFromRequest(request, env);
      if (!s) return fail(401, 'not signed in');
      await dir(env, 'deleteSession', await sha256hex(s.token));
      const n = await issueSession(env, s.account);
      return reply(sessionBody(n, s.account), 200, { 'Set-Cookie': n.cookie });
    }
    case 'POST /auth/logout': {
      const s = await sessionFromRequest(request, env);
      if (s) await dir(env, 'deleteSession', await sha256hex(s.token));
      return reply({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
    }
    case 'DELETE /auth/account': {
      const s = await sessionFromRequest(request, env);
      if (!s) return fail(401, 'not signed in');
      if (s.account.athlete === REVIEW_ATHLETE) {     // demo account: looks like a normal deletion, but the shared synthetic athlete stays (no DO wipe, no R2 deletes)
        await dir(env, 'deleteAccount', s.account.id);
        return reply({ ok: true, deleted: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
      }
      // 1) the athlete's data first (a failure keeps the account so the user can retry), 2) the directory rows
      const w = await env.ATHLETE.get(env.ATHLETE.idFromName(`athlete:${s.account.athlete}`)).fetch(new Request(`https://athlete/account/wipe?athlete=${encodeURIComponent(s.account.athlete)}`, { method: 'POST' }));
      if (!w.ok) return fail(502, 'deletion failed, try again');
      await dir(env, 'deleteAccount', s.account.id);
      return reply({ ok: true, deleted: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
    }
    case 'POST /auth/claim-legacy': return claimLegacy(request, env);
    // EXTENSION POINT: Sign in with Apple. Verify the identity token (Apple JWKS, aud = bundle id, nonce), then
    // dir.accountByIdentity('apple', sub) or create + linkIdentity, then issueSession(). Not implemented.
    case 'POST /auth/apple': return fail(501, 'not implemented');
    default: return fail(404, 'not found');
  }
}
