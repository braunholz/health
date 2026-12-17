// Accounts and sign-in (B36): e-mail code → passkey registration → login → /me → logout → delete, plus the failure modes.
// Real WebAuthn messages are generated here with WebCrypto (a software authenticator); no network, fake secrets only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const { Directory, directoryRpc } = await import('../src/auth/directory.js');
const { NodeSql } = await import('../src/db.js');
const { safeEqual } = await import('../src/crypto.js');
const W = await import('../src/auth/webauthn.js');
const { b64uEncode: b64u } = W;

const RP = 'pacivo.test', ORIGIN = 'https://pacivo.test';
const READ_KEY = 'fake-read-key', UPLOAD = 'fake-upload-token';
const sha = (s) => createHash('sha256').update(s).digest();

// ── tiny CBOR encoder + software authenticator ──
function cbor(v) {
  const head = (m, n) => n < 24 ? [m << 5 | n] : n < 256 ? [m << 5 | 24, n] : [m << 5 | 25, n >> 8, n & 255];
  if (typeof v === 'number') return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === 'string') { const b = new TextEncoder().encode(v); return Uint8Array.from([...head(3, b.length), ...b]); }
  if (v instanceof Uint8Array) return Uint8Array.from([...head(2, v.length), ...v]);
  if (v instanceof Map) return Uint8Array.from([...head(5, v.size), ...[...v].flatMap(([k, x]) => [...cbor(k), ...cbor(x)])]);
  throw new Error('cbor');
}
function rawToDer(raw) {
  const int = (b) => { b = [...b]; while (b[0] === 0 && b.length > 1) b.shift(); if (b[0] & 0x80) b.unshift(0); return [2, b.length, ...b]; };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}
class Authenticator {
  constructor(alg = -7) { this.alg = alg; this.counter = 0; this.id = crypto.getRandomValues(new Uint8Array(32)); }
  async init() {
    this.keys = this.alg === -7
      ? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      : await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', this.keys.publicKey);
    const d = (s) => Uint8Array.from(Buffer.from(s, 'base64url'));
    this.cose = this.alg === -7 ? cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, d(jwk.x)], [-3, d(jwk.y)]])) : cbor(new Map([[1, 3], [3, -257], [-1, d(jwk.n)], [-2, d(jwk.e)]]));
    return this;
  }
  authData({ rpId = RP, flags = 0x05, withKey = false, counter = this.counter }) {
    const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, counter);
    const parts = [sha(rpId), Uint8Array.of(flags | (withKey ? 0x40 : 0)), c];
    if (withKey) parts.push(new Uint8Array(16), Uint8Array.of(0, this.id.length), this.id, this.cose);
    return Uint8Array.from(parts.flatMap((p) => [...p]));
  }
  async create(challenge, o = {}) {
    const cd = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: o.origin ?? ORIGIN }));
    const att = cbor(new Map([['fmt', o.fmt ?? 'none'], ['attStmt', new Map()], ['authData', this.authData({ ...o, withKey: true })]]));
    return { id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', response: { clientDataJSON: b64u(cd), attestationObject: b64u(att), transports: ['internal'] } };
  }
  async get(challenge, userHandle, o = {}) {
    if (o.counter === undefined) this.counter++;
    const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin ?? ORIGIN }));
    const ad = this.authData({ ...o, counter: o.counter ?? this.counter });
    const signed = Uint8Array.from([...ad, ...sha(cd)]);
    let sig = new Uint8Array(await crypto.subtle.sign(this.alg === -7 ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', this.keys.privateKey, signed));
    if (this.alg === -7) sig = rawToDer(sig);
    return { id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(sig), userHandle } };
  }
}

// ── harness ──
function harness(extra = {}) {
  let t = Date.parse('2026-12-01T10:00:00Z');
  const dir = new Directory(new NodeSql(new DatabaseSync(':memory:')), () => t);
  const mails = [], wiped = [], athleteCalls = [], state = { hasData: false };
  const env = {
    ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', READ_KEY, UPLOAD_TOKEN_SHA256: sha(UPLOAD).toString('hex'),
    AUTH_RP_ID: RP, AUTH_ORIGINS: ORIGIN, MAILER: { send: async (m) => { mails.push(m); } },
    DIRECTORY: { idFromName: (n) => n, get: () => ({ fetch: (req) => directoryRpc(dir, req, safeEqual) }) },
    ATHLETE: { idFromName: (n) => n, get: (name) => ({ fetch: async (req) => {
      const u = new URL(req.url); athleteCalls.push([name, u.pathname]);
      if (u.pathname === '/account/wipe') { wiped.push(u.searchParams.get('athlete')); return new Response('{"ok":true}'); }
      if (u.pathname === '/account/empty') return new Response(JSON.stringify({ ok: true, empty: !state.hasData }));
      return new Response(JSON.stringify({ who: name.replace(/^athlete:/, ''), path: u.pathname }), { headers: { 'Content-Type': 'application/json' } });
    } }) },
    ...extra,
  };
  const call = (path, { method = 'POST', json, headers = {}, ip = '1.1.1.1' } = {}) => worker.fetch(new Request(`https://api.test${path}`, {
    method, headers: { 'CF-Connecting-IP': ip, Origin: ORIGIN, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : undefined }), env, { waitUntil() {} });
  return { env, call, dir, mails, wiped, athleteCalls, state, advance: (ms) => { t += ms; } };
}
const codeOf = (h) => h.mails.at(-1).text.match(/\d{6}/)[0];
async function emailToReg(h, email = 'Test@Example.com', ip) {
  assert.equal((await h.call('/auth/email/start', { json: { email }, ip })).status, 200);
  const r = await h.call('/auth/email/verify', { json: { email, code: codeOf(h) }, ip });
  assert.equal(r.status, 200);
  return (await r.json()).registration_token;
}
async function registerPasskey(h, auth, reg, o = {}) {
  const opt = await (await h.call('/auth/passkey/register/options', { headers: { Authorization: `Bearer ${reg}` } })).json();
  const r = await h.call('/auth/passkey/register/verify', { json: await auth.create(opt.publicKey.challenge, o), headers: { Authorization: `Bearer ${reg}` } });
  return { r, opt };
}
async function login(h, auth, userHandle, o = {}) {
  const opt = await (await h.call('/auth/passkey/login/options')).json();
  return h.call('/auth/passkey/login/verify', { json: await auth.get(opt.publicKey.challenge, userHandle, o) });
}

test('full flow: e-mail code → passkey → login → /me → logout → delete', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const reg = await emailToReg(h);
  assert.match(h.mails[0].to, /^test@example\.com$/);                       // normalised
  const { r, opt } = await registerPasskey(h, auth, reg);
  assert.equal(r.status, 200);
  const s1 = await r.json();
  assert.match(s1.token, /^hcs_/);
  assert.match(r.headers.get('Set-Cookie'), /hc_session=hcs_.*HttpOnly; Secure; SameSite=Lax/);
  assert.equal(opt.publicKey.attestation, 'none');
  // registration token is single use
  assert.equal((await h.call('/auth/passkey/register/options', { headers: { Authorization: `Bearer ${reg}` } })).status, 401);
  // login with the passkey (userHandle = account id)
  const lr = await login(h, auth, opt.publicKey.user.id);
  assert.equal(lr.status, 200);
  const s2 = await lr.json();
  assert.equal(s2.account.id, opt.publicKey.user.id);
  // /me with Bearer, and with the cookie
  const me = await (await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s2.token}` } })).json();
  assert.equal(me.email, 'test@example.com'); assert.equal(me.passkeys.length, 1);
  assert.equal((await h.call('/me', { method: 'GET', headers: { Cookie: `hc_session=${s2.token}` } })).status, 200);
  assert.equal((await h.call('/me', { method: 'GET' })).status, 401);
  // athlete data via session: own athlete, /me/ prefix and plain path
  const d1 = await (await h.call('/me/app/summary.json', { method: 'GET', headers: { Authorization: `Bearer ${s2.token}` } })).json();
  assert.equal(d1.who, `u-${me.id}`); assert.equal(d1.path, '/out/summary.json');
  const d2 = await (await h.call('/app/coach.json', { method: 'GET', headers: { Authorization: `Bearer ${s2.token}` } })).json();
  assert.equal(d2.who, `u-${me.id}`);
  const up = await h.call('/me/app/health_upload.php', { json: { days: [] }, headers: { Authorization: `Bearer ${s2.token}` } });
  assert.equal((await up.json()).who, `u-${me.id}`);
  assert.equal((await h.call('/me/app/summary.json', { method: 'GET' })).status, 401);
  // refresh rotates
  const rf = await (await h.call('/auth/session/refresh', { headers: { Authorization: `Bearer ${s2.token}` } })).json();
  assert.notEqual(rf.token, s2.token);
  assert.equal((await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s2.token}` } })).status, 401);
  // logout
  assert.equal((await h.call('/auth/logout', { headers: { Authorization: `Bearer ${rf.token}` } })).status, 200);
  assert.equal((await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${rf.token}` } })).status, 401);
  // delete account
  const s3 = await (await login(h, auth, undefined)).json();
  const del = await h.call('/auth/account', { method: 'DELETE', headers: { Authorization: `Bearer ${s3.token}` } });
  assert.equal(del.status, 200);
  assert.deepEqual(h.wiped, [`u-${me.id}`]);
  assert.equal((await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s3.token}` } })).status, 401);
  for (const tb of ['accounts', 'credentials', 'sessions']) assert.equal(h.dir.db.one(`SELECT COUNT(*) AS n FROM ${tb}`).n, 0, tb);
  assert.equal((await login(h, auth, undefined)).status, 401);                // passkey no longer known
});

test('RS256 passkeys register and log in', async () => {
  const h = harness(), auth = await new Authenticator(-257).init();
  const { r, opt } = await registerPasskey(h, auth, await emailToReg(h));
  assert.equal(r.status, 200);
  assert.equal((await login(h, auth, opt.publicKey.user.id)).status, 200);
});

test('wrong code, expired code, lockout after 5 tries: one identical answer', async () => {
  const h = harness();
  await h.call('/auth/email/start', { json: { email: 'a@b.de' } });
  const good = codeOf(h), bad = good === '000000' ? '111111' : '000000';
  const wrong = await h.call('/auth/email/verify', { json: { email: 'a@b.de', code: bad } });
  assert.equal(wrong.status, 400); const body = await wrong.text();
  h.advance(11 * 60_000);
  const exp = await h.call('/auth/email/verify', { json: { email: 'a@b.de', code: good } });
  assert.equal(exp.status, 400); assert.equal(await exp.text(), body);
  const unknown = await h.call('/auth/email/verify', { json: { email: 'never@asked.de', code: '123456' } });
  assert.equal(await unknown.text(), body);
  await h.call('/auth/email/start', { json: { email: 'c@d.de' }, ip: '2.2.2.2' });
  const g2 = codeOf(h), b2 = g2 === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await h.call('/auth/email/verify', { json: { email: 'c@d.de', code: b2 }, ip: '3.3.3.3' });
  assert.equal((await h.call('/auth/email/verify', { json: { email: 'c@d.de', code: g2 }, ip: '3.3.3.3' })).status, 400);   // locked even with the right code
});

test('rate limits: per IP and per e-mail; no enumeration', async () => {
  const h = harness();
  for (let i = 0; i < 5; i++) assert.equal((await h.call('/auth/email/start', { json: { email: 'x@y.de' }, ip: '4.4.4.4' })).status, 200);
  assert.equal(h.mails.length, 5);
  const sixth = await h.call('/auth/email/start', { json: { email: 'x@y.de' }, ip: '5.5.5.5' });
  assert.equal(sixth.status, 200); assert.equal(h.mails.length, 5);          // same answer, nothing sent
  for (let i = 0; i < 5; i++) await h.call('/auth/email/start', { json: { email: `u${i}@y.de` }, ip: '4.4.4.4' });
  const lim = await h.call('/auth/email/start', { json: { email: 'z@y.de' }, ip: '4.4.4.4' });   // 11th from that IP
  assert.equal(lim.status, 429); assert.ok(Number(lim.headers.get('Retry-After')) > 0);
  h.advance(61 * 60_000);
  assert.equal((await h.call('/auth/email/start', { json: { email: 'z@y.de' }, ip: '4.4.4.4' })).status, 200);
  // known and unknown e-mail look the same
  const h2 = harness(), a = await new Authenticator().init();
  await registerPasskey(h2, a, await emailToReg(h2, 'known@x.de'));
  const k = await h2.call('/auth/email/start', { json: { email: 'known@x.de' } }), u = await h2.call('/auth/email/start', { json: { email: 'unknown@x.de' } });
  assert.equal(await k.text(), await u.text());
  assert.equal((await h.call('/auth/email/start', { json: { email: 'not-an-email' } })).status, 400);
});

test('replayed challenge, unknown challenge, bad origin, wrong rpId, wrong type, no UV, bad attestation', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { r, opt } = await registerPasskey(h, auth, await emailToReg(h));
  assert.equal(r.status, 200);
  // login: replay the same assertion
  const lo = await (await h.call('/auth/passkey/login/options')).json();
  const a1 = await auth.get(lo.publicKey.challenge, opt.publicKey.user.id);
  assert.equal((await h.call('/auth/passkey/login/verify', { json: a1 })).status, 200);
  assert.equal((await h.call('/auth/passkey/login/verify', { json: a1 })).status, 401);
  // challenge that was never issued
  assert.equal((await h.call('/auth/passkey/login/verify', { json: await auth.get(b64u(new Uint8Array(32)), undefined) })).status, 401);
  // expired challenge
  const lo2 = await (await h.call('/auth/passkey/login/options')).json();
  const a2 = await auth.get(lo2.publicKey.challenge, undefined); h.advance(6 * 60_000);
  assert.equal((await h.call('/auth/passkey/login/verify', { json: a2 })).status, 401);
  // bad origin (cred origin not allowed), wrong rpId hash, UP missing, UV missing
  for (const o of [{ origin: 'https://evil.test' }, { rpId: 'evil.test' }, { flags: 0x04 }, { flags: 0x01 }]) {
    assert.equal((await login(h, auth, undefined, o)).status, 401, JSON.stringify(o));
  }
  // registration variants
  for (const o of [{ origin: 'https://evil.test' }, { rpId: 'evil.test' }, { fmt: 'packed' }, { flags: 0x01 }]) {
    const reg = await emailToReg(h, 'second@x.de', '9.9.9.9');
    const x = await registerPasskey(h, await new Authenticator().init(), reg, o);
    assert.equal(x.r.status, 400, JSON.stringify(o));
  }
  // registration challenge cannot be replayed or used with another registration session
  const regA = await emailToReg(h, 'third@x.de', '8.8.8.8'), regB = await emailToReg(h, 'fourth@x.de', '8.8.8.8');
  const optA = await (await h.call('/auth/passkey/register/options', { headers: { Authorization: `Bearer ${regA}` } })).json();
  const cred = await (await new Authenticator().init()).create(optA.publicKey.challenge);
  assert.equal((await h.call('/auth/passkey/register/verify', { json: cred, headers: { Authorization: `Bearer ${regB}` } })).status, 400);
  assert.equal((await h.call('/auth/passkey/register/verify', { json: cred, headers: { Authorization: `Bearer ${regA}` } })).status, 400);   // consumed by the failed attempt
});

test('coach chat routes accept an account session (also under /me/) and still refuse anonymous calls', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { opt } = await registerPasskey(h, auth, await emailToReg(h));
  const s = await (await login(h, auth, opt.publicKey.user.id)).json();
  const bearer = { Authorization: `Bearer ${s.token}` };
  const me = await (await h.call('/me', { method: 'GET', headers: bearer })).json();
  for (const [path, method, json] of [['/app/coach_chat?limit=5', 'GET'], ['/me/app/coach_chat', 'POST', { message: 'hi' }], ['/app/coach_chat/apply', 'POST', { msg_id: 'x', proposal_ids: [] }]]) {
    const r = await h.call(path, { method, json, headers: bearer });
    assert.equal(r.status, 200, path); assert.equal((await r.json()).who, `u-${me.id}`);
  }
  assert.ok(h.athleteCalls.some(([n, p]) => n === `athlete:u-${me.id}` && p === '/ingest/coach_chat_apply'));
  assert.equal((await h.call('/app/coach_chat', { method: 'GET' })).status, 403);
});

test('origin check: foreign Origin rejected on /auth POST; cookie writes need an allowed Origin; Bearer needs none', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { opt } = await registerPasskey(h, auth, await emailToReg(h));
  const s = await (await login(h, auth, opt.publicKey.user.id)).json();
  assert.equal((await h.call('/auth/email/start', { json: { email: 'q@q.de' }, headers: { Origin: 'https://evil.test' } })).status, 403);
  const ck = { Cookie: `hc_session=${s.token}` };
  assert.equal((await h.call('/auth/logout', { headers: { ...ck, Origin: 'https://evil.test' } })).status, 403);
  const noOrigin = await worker.fetch(new Request('https://api.test/auth/account', { method: 'DELETE', headers: ck }), h.env, { waitUntil() {} });
  assert.equal(noOrigin.status, 401);                                         // cookie ignored without Origin
  const up = await worker.fetch(new Request('https://api.test/me/app/health_upload.php', { method: 'POST', headers: { ...ck, Origin: 'https://evil.test' }, body: '{}' }), h.env, { waitUntil() {} });
  assert.equal(up.status, 401);
  const bearer = await worker.fetch(new Request('https://api.test/me', { headers: { Authorization: `Bearer ${s.token}` } }), h.env, { waitUntil() {} });
  assert.equal(bearer.status, 200);
  assert.equal(h.wiped.length, 0);
});

test('sign-count regression is rejected; counters of 0 are tolerated; sessions slide', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { opt } = await registerPasskey(h, auth, await emailToReg(h));
  const uh = opt.publicKey.user.id;
  assert.equal((await login(h, auth, uh)).status, 200);                      // counter 1
  assert.equal((await login(h, auth, uh)).status, 200);                      // counter 2
  assert.equal((await login(h, auth, uh, { counter: 2 })).status, 401);      // equal → clone suspected
  assert.equal((await login(h, auth, uh, { counter: 1 })).status, 401);      // lower
  assert.equal((await login(h, auth, uh, { counter: 9 })).status, 200);
  const zero = await new Authenticator().init();
  const { opt: o2 } = await registerPasskey(h, zero, await emailToReg(h, 'zero@x.de', '7.7.7.7'));
  assert.equal((await login(h, zero, o2.publicKey.user.id, { counter: 0 })).status, 200);
  assert.equal((await login(h, zero, o2.publicKey.user.id, { counter: 0 })).status, 200);
  // wrong userHandle
  assert.equal((await login(h, auth, o2.publicKey.user.id, { counter: 20 })).status, 401);
  // sliding expiry: use after 29 days keeps the session alive past day 30; unused for 31 days it dies
  const s = await (await login(h, auth, uh, { counter: 30 })).json();
  const get = () => h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s.token}` } });
  h.advance(29 * 86_400_000); assert.equal((await get()).status, 200);
  h.advance(29 * 86_400_000); assert.equal((await get()).status, 200);
  h.advance(31 * 86_400_000); assert.equal((await get()).status, 401);
});

test('existing account: e-mail code + new passkey = recovery, same account and athlete', async () => {
  const h = harness();
  const a1 = await new Authenticator().init(), a2 = await new Authenticator().init();
  const { opt } = await registerPasskey(h, a1, await emailToReg(h, 'me@x.de'));
  const { r, opt: opt2 } = await registerPasskey(h, a2, await emailToReg(h, 'ME@x.de', '6.6.6.6'));
  assert.equal(r.status, 200); assert.equal(opt2.publicKey.user.id, opt.publicKey.user.id);
  assert.equal(h.dir.db.one('SELECT COUNT(*) AS n FROM accounts').n, 1);
  assert.equal(h.dir.db.one('SELECT COUNT(*) AS n FROM credentials').n, 2);
});

test('legacy access unchanged: read key, upload token, admin; and not configured / mailer cases', async () => {
  const h = harness();
  const read = await (await h.call(`/k/${READ_KEY}/app/summary.json`, { method: 'GET' })).json();
  assert.deepEqual([read.who, read.path], ['default', '/out/summary.json']);
  assert.equal((await h.call('/k/wrong/app/summary.json', { method: 'GET' })).status, 404);
  assert.equal((await h.call('/app/summary.json', { method: 'GET' })).status, 404);
  const up = await h.call(`/k/${READ_KEY}/app/feedback.php`, { json: { entries: [] }, headers: { 'X-Upload-Token': UPLOAD } });
  assert.equal((await up.json()).who, 'default');
  assert.equal((await h.call('/app/feedback.php', { json: {}, headers: { 'X-Upload-Token': 'nope' } })).status, 403);
  // legacy traffic never touches the directory
  const noDir = harness({ DIRECTORY: undefined });
  assert.equal((await noDir.call(`/k/${READ_KEY}/app/coach.json`, { method: 'GET' })).status, 200);
  assert.equal((await noDir.call('/auth/email/start', { json: { email: 'a@b.de' } })).status, 503);
  // a stale/bogus session header does not break the read key
  assert.equal((await h.call(`/k/${READ_KEY}/app/coach.json`, { method: 'GET', headers: { Authorization: 'Bearer hcs_bogus' } })).status, 200);
  // production without a mailer: 503; log mailer refused in production
  assert.equal((await harness({ MAILER: undefined }).call('/auth/email/start', { json: { email: 'a@b.de' } })).status, 503);
  assert.equal((await harness({ MAILER: 'log', ENVIRONMENT: 'production' }).call('/auth/email/start', { json: { email: 'a@b.de' } })).status, 503);
  assert.equal((await h.call('/auth/apple', { json: {} })).status, 501);
});

test('webauthn unit: DER signature parsing and malformed input', () => {
  const raw = new Uint8Array(64).fill(1); raw[0] = 0x80; raw[32] = 0;       // r needs a 0x00 pad, s has a leading zero
  assert.deepEqual([...W.derToRaw(rawToDer(raw))], [...raw]);
  assert.throws(() => W.cborDecode(Uint8Array.of(0xa1)), /truncated/);
  assert.throws(() => W.parseAuthData(new Uint8Array(10)), /short/);
});

test('owner claim: session + legacy read key attaches the legacy athlete once; wrong key, no session, account with data, second claim refused', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { r } = await registerPasskey(h, auth, await emailToReg(h));
  const tok = (await r.json()).token, B = { Authorization: `Bearer ${tok}` };
  const claim = (headers = {}, ip) => h.call('/auth/claim-legacy', { headers: { ...B, ...headers }, ip });
  const me = await (await h.call('/me', { method: 'GET', headers: B })).json();
  assert.equal((await h.call('/auth/claim-legacy', { headers: { 'X-Read-Key': READ_KEY } })).status, 401);   // no session
  assert.equal((await claim()).status, 403);                                                                 // no key
  assert.equal((await claim({ 'X-Read-Key': 'wrong' })).status, 403);
  assert.equal(h.dir.accountById(me.id).athlete, `u-${me.id}`);
  h.state.hasData = true;                                                                                    // account already has data
  assert.equal((await claim({ 'X-Read-Key': READ_KEY })).status, 409);
  h.state.hasData = false;
  const ok = await claim({ 'X-Read-Key': READ_KEY });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).athlete, 'default');
  assert.deepEqual(h.wiped, [`u-${me.id}`]);                                                                 // the empty new athlete is removed
  const d = await (await h.call('/me/app/summary.json', { method: 'GET', headers: B })).json();
  assert.equal(d.who, 'default');                                                                            // session now serves the legacy data
  assert.equal((await claim({ 'X-Read-Key': READ_KEY })).status, 409);                                       // one time
  // another account cannot take it either
  const h2 = harness(); h2.dir.db.run('INSERT INTO accounts VALUES (?,?,?,?,?)', 'x1', 'o@example.test', 'hx', 'default', 1);
  const a2 = await new Authenticator().init();
  const t2 = (await (await registerPasskey(h2, a2, await emailToReg(h2, 'new@example.com'))).r.json()).token;
  assert.equal((await h2.call('/auth/claim-legacy', { headers: { Authorization: `Bearer ${t2}`, 'X-Read-Key': READ_KEY } })).status, 409);
  // rate limit: 5 attempts per hour per IP
  const h3 = harness(), a3 = await new Authenticator().init();
  const t3 = (await (await registerPasskey(h3, a3, await emailToReg(h3))).r.json()).token;
  for (let i = 0; i < 5; i++) assert.equal((await h3.call('/auth/claim-legacy', { headers: { Authorization: `Bearer ${t3}`, 'X-Read-Key': 'bad' }, ip: '9.9.9.9' })).status, 403);
  assert.equal((await h3.call('/auth/claim-legacy', { headers: { Authorization: `Bearer ${t3}`, 'X-Read-Key': READ_KEY }, ip: '9.9.9.9' })).status, 429);
});

// ── App Review account (B107): fixed code for one address, nothing sent, athlete "review", not deletable ──
const REVIEW = { REVIEW_EMAIL: 'AppReview@Example.com', REVIEW_CODE: '424242' };
test('review account: fixed code only for REVIEW_EMAIL, nothing sent, passkey as usual, athlete "review"', async () => {
  const h = harness(REVIEW), auth = await new Authenticator().init();
  const st = await h.call('/auth/email/start', { json: { email: 'appreview@example.com' } });
  assert.equal(st.status, 200); assert.deepEqual(await st.json(), { ok: true });
  assert.equal(h.mails.length, 0);                                           // no mail, no stored code
  assert.equal(h.dir.db.one('SELECT COUNT(*) AS n FROM email_codes').n, 0);
  // right code for another address, wrong code for the review address
  assert.equal((await h.call('/auth/email/verify', { json: { email: 'other@example.com', code: '424242' } })).status, 400);
  assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '000000' } })).status, 400);
  const v = await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' } });
  assert.equal(v.status, 200);
  const reg = (await v.json()).registration_token;
  const { r, opt } = await registerPasskey(h, auth, reg);
  assert.equal(r.status, 200);
  const acc = h.dir.db.one('SELECT athlete, email FROM accounts');
  assert.equal(acc.athlete, 'review'); assert.equal(acc.email, 'appreview@example.com');
  // data routes resolve to the fixed athlete; later logins are plain passkey logins
  const s = await (await login(h, auth, opt.publicKey.user.id)).json();
  const d = await (await h.call('/me/app/summary.json', { method: 'GET', headers: { Authorization: `Bearer ${s.token}` } })).json();
  assert.equal(d.who, 'review');
  // claiming the owner's athlete stays forbidden
  assert.equal((await h.call('/auth/claim-legacy', { headers: { Authorization: `Bearer ${s.token}`, 'X-Read-Key': READ_KEY } })).status, 403);
  // deletion succeeds for the reviewer but never touches the shared athlete
  const del = await h.call('/auth/account', { method: 'DELETE', headers: { Authorization: `Bearer ${s.token}` } });
  assert.equal(del.status, 200); assert.equal((await del.json()).deleted, true);
  assert.deepEqual(h.wiped, []); assert.ok(!h.athleteCalls.some(([, p]) => p === '/account/wipe'));
  for (const tb of ['accounts', 'credentials', 'sessions']) assert.equal(h.dir.db.one(`SELECT COUNT(*) AS n FROM ${tb}`).n, 0, tb);
  assert.equal((await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s.token}` } })).status, 401);
  assert.equal((await login(h, auth, undefined)).status, 401);                // old passkey is gone
  // same address + code again: a fresh account bound to athlete "review"
  const a3 = await new Authenticator().init();
  const v2 = await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' } });
  assert.equal(v2.status, 200);
  assert.equal((await registerPasskey(h, a3, (await v2.json()).registration_token)).r.status, 200);
  assert.equal(h.dir.db.one('SELECT athlete FROM accounts').athlete, 'review');
  // a normal address in the same Worker still gets a real mail and a "u-…" athlete
  const a2 = await new Authenticator().init();
  const reg2 = await emailToReg(h, 'real@example.com');
  assert.equal(h.mails.length, 1);
  assert.equal((await registerPasskey(h, a2, reg2)).r.status, 200);
  assert.match(h.dir.db.one("SELECT athlete FROM accounts WHERE email='real@example.com'").athlete, /^u-/);
});

test('review account: off unless both REVIEW_EMAIL and a 6-digit REVIEW_CODE are set', async () => {
  for (const extra of [{}, { REVIEW_EMAIL: 'appreview@example.com' }, { REVIEW_CODE: '424242' }, { REVIEW_EMAIL: 'appreview@example.com', REVIEW_CODE: '12345' }]) {
    const h = harness(extra);
    await h.call('/auth/email/start', { json: { email: 'appreview@example.com' } });
    assert.equal(h.mails.length, 1);                                         // a normal mail was sent
    assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' } })).status, 400);
    assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '12345' } })).status, 400);
  }
});

test('review account: rate limits still apply (start per IP, verify tries per address and per IP)', async () => {
  const h = harness(REVIEW);
  for (let i = 0; i < 10; i++) assert.equal((await h.call('/auth/email/start', { json: { email: 'appreview@example.com' }, ip: '6.6.6.6' })).status, 200);
  const lim = await h.call('/auth/email/start', { json: { email: 'appreview@example.com' }, ip: '6.6.6.6' });
  assert.equal(lim.status, 429); assert.ok(Number(lim.headers.get('Retry-After')) > 0);
  assert.equal(h.mails.length, 0);
  // 10 attempts per hour on the address (from different IPs), then even the right code is refused until the window passes
  for (let i = 0; i < 10; i++) assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '111111' }, ip: `7.7.7.${i}` })).status, 400);
  assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' }, ip: '7.7.8.1' })).status, 400);
  h.advance(61 * 60_000);
  assert.equal((await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' }, ip: '7.7.8.1' })).status, 200);
  // per-IP verify limit (30 / h) holds as well
  const h2 = harness(REVIEW);
  for (let i = 0; i < 30; i++) await h2.call('/auth/email/verify', { json: { email: `x${i}@example.com`, code: '424242' }, ip: '8.8.8.8' });
  assert.equal((await h2.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' }, ip: '8.8.8.8' })).status, 429);
});

test('review account: logs a marker without the code or the address', async () => {
  const h = harness(REVIEW), lines = [], orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try {
    await h.call('/auth/email/start', { json: { email: 'appreview@example.com' } });
    await h.call('/auth/email/verify', { json: { email: 'appreview@example.com', code: '424242' } });
  } finally { console.log = orig; }
  assert.ok(lines.some((l) => /review sign-in/.test(l)));
  assert.ok(!lines.some((l) => l.includes('424242') || /appreview/i.test(l)));
});

test('e-mail-only sign-in: proven e-mail → session without a passkey; same account later; token single use', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const reg = await emailToReg(h);
  const r = await h.call('/auth/email/session', { headers: { Authorization: `Bearer ${reg}` } });
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.match(s.token, /^hcs_/);
  const me = await (await h.call('/me', { method: 'GET', headers: { Authorization: `Bearer ${s.token}` } })).json();
  assert.equal(me.email, 'test@example.com'); assert.equal(me.passkeys.length, 0);
  assert.equal((await h.call('/auth/email/session', { headers: { Authorization: `Bearer ${reg}` } })).status, 401);   // single use
  assert.equal((await h.call('/auth/email/session')).status, 401);
  // next sign-in by e-mail lands in the same account; a passkey added then belongs to it too
  const reg2 = await emailToReg(h);
  const { r: pr } = await registerPasskey(h, auth, reg2);
  assert.equal((await pr.json()).account.id, s.account.id);
});

test('owner claim with X-Replace-Own-Data: an account that already has data can still link after confirming; its own athlete is wiped', async () => {
  const h = harness(), auth = await new Authenticator().init();
  const { r } = await registerPasskey(h, auth, await emailToReg(h));
  const B = { Authorization: `Bearer ${(await r.json()).token}` };
  const me = await (await h.call('/me', { method: 'GET', headers: B })).json();
  h.state.hasData = true;                                                    // e.g. the first Apple Health upload after sign-in
  const refused = await h.call('/auth/claim-legacy', { headers: { ...B, 'X-Read-Key': READ_KEY } });
  assert.equal(refused.status, 409); assert.equal((await refused.json()).error, 'this account already has data');
  const ok = await h.call('/auth/claim-legacy', { headers: { ...B, 'X-Read-Key': READ_KEY, 'X-Replace-Own-Data': '1' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(h.wiped, [`u-${me.id}`]);
  assert.equal(h.dir.accountById(me.id).athlete, 'default');
  const again = await h.call('/auth/claim-legacy', { headers: { ...B, 'X-Read-Key': READ_KEY, 'X-Replace-Own-Data': '1' } });
  assert.equal(again.status, 409); assert.equal((await again.json()).error, 'already claimed');   // never wipes "default"
});
