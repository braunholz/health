// Account directory: ONE global Durable Object (SQLite) instead of D1. Why: no database id to create by hand (the class
// migration in wrangler.toml is enough), strongly consistent and serialised (one-time codes, attempt counters, rate limits and
// single-use challenges need atomic read-modify-write), and it is not on the hot path (athlete data never goes through it).
// Limit: one instance is one thread; fine for thousands of users; shard by email hash later if ever needed.
// Stores minimal data: normalised e-mail (+ lookup hash), passkey public keys, session TOKEN HASHES. No names, no IPs.
import { DurableObject } from 'cloudflare:workers';
import { DOSql } from '../db.js';

const MIN = 60_000, DAY = 86_400_000;
export const TTL = { code: 10 * MIN, reg: 15 * MIN, challenge: 5 * MIN, session: 30 * DAY, touch: 60 * MIN };
export const CODE_ATTEMPTS = 5;
export const BETA_TTL = 14 * DAY;   // an unconfirmed beta sign-up (and its link) lives 14 days

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL, email_hash TEXT NOT NULL UNIQUE, athlete TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, public_key TEXT NOT NULL, alg INTEGER NOT NULL,
     sign_count INTEGER NOT NULL, transports TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS credentials_account ON credentials(account_id)`,
  // kind 'session' (login) or 'reg' (short-lived registration session after the e-mail code); reg rows carry the verified e-mail
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, account_id TEXT, email TEXT, email_hash TEXT,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_touch INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id)`,
  `CREATE TABLE IF NOT EXISTS email_codes (email_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, kind TEXT NOT NULL, ref TEXT, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rate (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)`,
  // EXTENSION POINT (Sign in with Apple, not implemented): identities(provider, subject) → account. /auth/apple verifies the Apple
  // identity token and calls linkIdentity / accountByIdentity, then issues a normal session.
  // Website beta sign-up (B55): e-mail + consent time, double opt-in by a link whose token is stored hashed. Not an account.
  `CREATE TABLE IF NOT EXISTS beta_signups (email_hash TEXT PRIMARY KEY, email TEXT NOT NULL, token_hash TEXT NOT NULL, lang TEXT NOT NULL,
     consent_at INTEGER NOT NULL, mail_sent INTEGER NOT NULL, confirmed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS beta_token ON beta_signups(token_hash)`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL, PRIMARY KEY (provider, subject))`,
];

export class Directory {
  constructor(db, now = () => Date.now()) { this.db = db; this.now = now; for (const q of SCHEMA) db.run(q); }
  purge() {
    const t = this.now();
    for (const tb of ['email_codes', 'challenges']) this.db.run(`DELETE FROM ${tb} WHERE expires_at < ?`, t);
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', t);
    this.db.run('DELETE FROM rate WHERE window_start < ?', t - DAY);
  }
  /** Fixed-window counter. true = allowed (and counted), false = limit reached. */
  hit(key, limit, windowMs) {
    const t = this.now(), r = this.db.one('SELECT window_start, n FROM rate WHERE key=?', key);
    if (!r || t - r.window_start >= windowMs) { this.db.run('INSERT OR REPLACE INTO rate VALUES (?,?,1)', key, t); return { ok: true }; }
    if (r.n >= limit) return { ok: false, retry_after: Math.max(1, Math.ceil((r.window_start + windowMs - t) / 1000)) };
    this.db.run('UPDATE rate SET n=n+1 WHERE key=?', key); return { ok: true };
  }
  // ── e-mail codes ──
  putCode(emailHash, codeHash) { this.purge(); this.db.run('INSERT OR REPLACE INTO email_codes VALUES (?,?,?,0)', emailHash, codeHash, this.now() + TTL.code); return true; }
  /** 'ok' (consumed) | 'bad' | 'expired' (also: none requested, too many attempts) */
  checkCode(emailHash, codeHash, equal) {
    const r = this.db.one('SELECT * FROM email_codes WHERE email_hash=?', emailHash);
    if (!r) return 'expired';
    if (r.expires_at < this.now() || r.attempts >= CODE_ATTEMPTS) { this.db.run('DELETE FROM email_codes WHERE email_hash=?', emailHash); return 'expired'; }
    if (equal(r.code_hash, codeHash)) { this.db.run('DELETE FROM email_codes WHERE email_hash=?', emailHash); return 'ok'; }
    this.db.run('UPDATE email_codes SET attempts=attempts+1 WHERE email_hash=?', emailHash);
    return 'bad';
  }
  // ── challenges (single use) ──
  putChallenge(id, kind, ref) { this.purge(); this.db.run('INSERT INTO challenges VALUES (?,?,?,?)', id, kind, JSON.stringify(ref ?? null), this.now() + TTL.challenge); return true; }
  /** Always consumes the challenge, whether or not the later verification succeeds. */
  takeChallenge(id, kind) {
    const r = this.db.one('SELECT * FROM challenges WHERE id=?', id);
    this.db.run('DELETE FROM challenges WHERE id=?', id);
    if (!r || r.kind !== kind || r.expires_at < this.now()) return null;
    return { ref: JSON.parse(r.ref) };
  }
  // ── sessions ──
  putSession(tokenHash, { kind = 'session', accountId = null, email = null, emailHash = null }) {
    const t = this.now();
    this.db.run('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?)', tokenHash, kind, accountId, email, emailHash, t, t + (kind === 'reg' ? TTL.reg : TTL.session), t);
    return { expires_at: t + (kind === 'reg' ? TTL.reg : TTL.session) };
  }
  /** Returns the row for a valid session of `kind`; a login session slides to now+30 d (written at most once an hour). */
  getSession(tokenHash, kind = 'session') {
    const t = this.now(), s = this.db.one('SELECT * FROM sessions WHERE token_hash=? AND kind=?', tokenHash, kind);
    if (!s || s.expires_at < t) return null;
    if (kind === 'session' && t - s.last_touch > TTL.touch) { s.expires_at = t + TTL.session; this.db.run('UPDATE sessions SET expires_at=?, last_touch=? WHERE token_hash=?', s.expires_at, t, tokenHash); }
    if (kind === 'reg') return s;
    const a = this.accountById(s.account_id);
    return a ? { ...a, expires_at: s.expires_at } : null;
  }
  deleteSession(tokenHash) { this.db.run('DELETE FROM sessions WHERE token_hash=?', tokenHash); return true; }
  // ── accounts and credentials ──
  accountById(id) { return this.db.one('SELECT id, email, athlete, created_at FROM accounts WHERE id=?', id); }
  accountByEmailHash(h) { return this.db.one('SELECT id, email, athlete, created_at FROM accounts WHERE email_hash=?', h); }
  /** Creates the account (id and athlete name chosen by the caller) unless the e-mail already has one; adds the credential either way. */
  registerCredential({ userId, athlete, email, emailHash, credential }) {
    let acc = this.accountByEmailHash(emailHash);
    if (!acc) { this.db.run('INSERT INTO accounts VALUES (?,?,?,?,?)', userId, email, emailHash, athlete, this.now()); acc = this.accountById(userId); }
    if (this.db.one('SELECT 1 AS x FROM credentials WHERE id=?', credential.credentialId)) return null;
    this.db.run('INSERT INTO credentials VALUES (?,?,?,?,?,?,?)', credential.credentialId, acc.id, credential.publicKey, credential.alg, credential.signCount, JSON.stringify(credential.transports || []), this.now());
    return acc;
  }
  /** E-mail-only sign-in: the account for this e-mail, created (id and athlete chosen by the caller) when there is none yet. */
  ensureAccount({ userId, athlete, email, emailHash }) {
    const acc = this.accountByEmailHash(emailHash);
    if (acc) return acc;
    this.db.run('INSERT INTO accounts VALUES (?,?,?,?,?)', userId, email, emailHash, athlete, this.now());
    return this.accountById(userId);
  }
  credential(id) { const c = this.db.one('SELECT * FROM credentials WHERE id=?', id); return c ? { ...c, transports: JSON.parse(c.transports) } : null; }
  credentialsOf(accountId) { return this.db.all('SELECT id, transports, created_at FROM credentials WHERE account_id=? ORDER BY created_at', accountId).map((c) => ({ ...c, transports: JSON.parse(c.transports) })); }
  /** Compare-and-set so two parallel logins cannot both accept the same counter. */
  bumpCounter(id, from, to) { const before = this.db.one('SELECT sign_count FROM credentials WHERE id=?', id); if (!before || before.sign_count !== from) return false; this.db.run('UPDATE credentials SET sign_count=? WHERE id=?', to, id); return true; }
  /** GDPR: removes the account and everything keyed to it. */
  deleteAccount(id) {
    for (const q of ['DELETE FROM credentials WHERE account_id=?', 'DELETE FROM sessions WHERE account_id=?', 'DELETE FROM identities WHERE account_id=?', 'DELETE FROM accounts WHERE id=?']) this.db.run(q, id);
    return true;
  }
  // ── website beta list (B55) ──
  /** New sign-up or re-request for an unconfirmed address (new token). Returns 'new' | 'resend' | 'confirmed' (nothing stored or to send). */
  betaAdd(emailHash, email, tokenHash, lang) {
    const t = this.now();
    this.db.run('DELETE FROM beta_signups WHERE confirmed_at IS NULL AND consent_at < ?', t - BETA_TTL);
    const r = this.db.one('SELECT confirmed_at FROM beta_signups WHERE email_hash=?', emailHash);
    if (r && r.confirmed_at) return 'confirmed';
    this.db.run('INSERT OR REPLACE INTO beta_signups VALUES (?,?,?,?,?,0,NULL)', emailHash, email, tokenHash, lang, t);
    return r ? 'resend' : 'new';
  }
  betaMailSent(emailHash) { this.db.run('UPDATE beta_signups SET mail_sent=1 WHERE email_hash=?', emailHash); return true; }
  /** true when the token belongs to a sign-up that is (now or already) confirmed and not expired. */
  betaConfirm(tokenHash) {
    const t = this.now(), r = this.db.one('SELECT email_hash, consent_at, confirmed_at, lang FROM beta_signups WHERE token_hash=?', tokenHash);
    if (!r) return null;
    if (r.confirmed_at) return { lang: r.lang };
    if (r.consent_at < t - BETA_TTL) return null;
    this.db.run('UPDATE beta_signups SET confirmed_at=? WHERE email_hash=?', t, r.email_hash);
    return { lang: r.lang };
  }
  /** Cron: the next `limit` account athlete names after the stored cursor (ordered by account id). A short page wraps the cursor to the
   *  start, so small user bases are fully visited on every tick and large ones in a rotation. One cursor per kind ('cron', 'backup'). */
  cronBatch(kind, limit) {
    const key = `cursor:${kind === 'backup' ? 'backup' : 'cron'}`, n = Math.max(1, Math.min(Number(limit) || 100, 400));
    const cur = this.db.one('SELECT value FROM meta WHERE key=?', key)?.value || '';
    const rows = this.db.all('SELECT id, athlete FROM accounts WHERE id > ? ORDER BY id LIMIT ?', cur, n);
    this.db.run('INSERT OR REPLACE INTO meta VALUES (?,?)', key, rows.length < n ? '' : rows[rows.length - 1].id);
    return rows.map((r) => r.athlete);
  }
  /** One-time owner migration: 'ok' when `legacy` had no account and the account now points at it, else 'claimed' / 'unknown'. */
  claimLegacy(accountId, legacy) {
    if (!this.accountById(accountId)) return 'unknown';
    if (this.db.one('SELECT 1 AS x FROM accounts WHERE athlete=?', legacy)) return 'claimed';
    this.db.run('UPDATE accounts SET athlete=? WHERE id=?', legacy, accountId);
    return 'ok';
  }
  linkIdentity(provider, subject, accountId) { this.db.run('INSERT OR REPLACE INTO identities VALUES (?,?,?)', provider, subject, accountId); return true; }
  accountByIdentity(provider, subject) { const r = this.db.one('SELECT account_id FROM identities WHERE provider=? AND subject=?', provider, subject); return r ? this.accountById(r.account_id) : null; }
}

const OPS = new Set(['hit', 'putCode', 'checkCode', 'putChallenge', 'takeChallenge', 'putSession', 'getSession', 'deleteSession', 'accountById', 'accountByEmailHash',
  'registerCredential', 'ensureAccount', 'credential', 'credentialsOf', 'bumpCounter', 'deleteAccount', 'linkIdentity', 'accountByIdentity',
  'betaAdd', 'betaMailSent', 'betaConfirm', 'cronBatch', 'claimLegacy']);
/** POST {op, args} → {r}. Shared by the Durable Object and by tests. checkCode's comparator is fixed here (constant time). */
export async function directoryRpc(dir, request, safeEqual) {
  const { op, args } = await request.json();
  if (!OPS.has(op)) return new Response('{"error":"op"}', { status: 400 });
  const a = op === 'checkCode' ? [...args, safeEqual] : args;
  return new Response(JSON.stringify({ r: dir[op](...a) ?? null }), { headers: { 'Content-Type': 'application/json' } });
}

import { safeEqual } from '../crypto.js';
export class DirectoryDO extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.dir = new Directory(new DOSql(ctx.storage.sql)); }
  async fetch(request) { return directoryRpc(this.dir, request, safeEqual); }
}
