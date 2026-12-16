// Marketing website (B55): the few public routes on braunholz.com, the untouched /health/cb route, and the beta sign-up (double opt-in, mocked mailer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const { Directory, directoryRpc } = await import('../src/auth/directory.js');
const { NodeSql } = await import('../src/db.js');
const { safeEqual } = await import('../src/crypto.js');

function harness(extra = {}) {
  let t = Date.parse('2026-12-02T10:00:00Z');
  const dir = new Directory(new NodeSql(new DatabaseSync(':memory:')), () => t);
  const mails = [];
  const env = { ENVIRONMENT: 'staging', DEFAULT_ATHLETE: 'default', READ_KEY: 'fake-read-key', SITE_HOSTS: 'braunholz.com', CB_AUTH_SHA256: 'x'.repeat(64),
    MAILER: { send: async (m) => { mails.push(m); } },
    DIRECTORY: { idFromName: (n) => n, get: () => ({ fetch: (req) => directoryRpc(dir, req, safeEqual) }) },
    ATHLETE: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{"athlete":true}') }) }, ...extra };
  const call = (url, { method = 'GET', form, json, headers = {}, ip = '2.2.2.2' } = {}) => worker.fetch(new Request(url, {
    method, headers: { 'CF-Connecting-IP': ip, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: form ? new URLSearchParams(form) : json ? JSON.stringify(json) : undefined }), env, { waitUntil() {} });
  return { env, call, dir, mails, advance: (ms) => { t += ms; } };
}
const SITE = 'https://braunholz.com';
const signup = (h, o = {}, ip) => h.call(`${SITE}/site/beta`, { method: 'POST', form: { email: 'Anna@Example.com', consent: 'on', lang: 'en', ...o }, ip });
const tokenOf = (h) => h.mails.at(-1).text.match(/t=(hb_[\w-]+)/)[1];

test('pages: only the listed paths on braunholz.com, with CSP and no cookies', async () => {
  const h = harness();
  for (const [p, needle, type] of [['/', 'Pacivo', 'text/html'], ['/de/', 'lang="de"', 'text/html'], ['/privacy', 'Entwurf – vor Veröffentlichung prüfen lassen', 'text/html'],
    ['/imprint', 'Angaben gemäß § 5 DDG', 'text/html'], ['/terms', 'Nutzungsbedingungen', 'text/html'], ['/site.css', '--pv-accent', 'text/css']]) {
    const r = await h.call(SITE + p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('Content-Type'), new RegExp(type), p);
    assert.ok((await r.text()).includes(needle), p);
    assert.match(r.headers.get('Content-Security-Policy'), /default-src 'none'/);
    assert.equal(r.headers.get('Set-Cookie'), null);
  }
  assert.equal((await h.call(SITE + '/de')).status, 301);
  assert.equal((await h.call(SITE + '/', { method: 'HEAD' })).status, 200);
  const html = await (await h.call(SITE + '/')).text();
  assert.ok(!/<script|https?:\/\/(?!braunholz\.com)/.test(html.replace(/xmlns="[^"]*"/g, '')), 'no scripts, no external URLs');
  // B109 hero artwork: served from the bundle as SVG (no scripts, no external refs), AI note on both pages
  const art = await h.call(SITE + '/img/hero-ride-run.svg');
  assert.equal(art.status, 200);
  assert.match(art.headers.get('Content-Type'), /image\/svg\+xml/);
  const svg = await art.text();
  assert.ok(svg.length < 60_000 && !/<script|href=|https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(svg), 'small, self-contained SVG');
  assert.ok(html.includes('src="/img/hero-ride-run.svg"') && html.includes('Illustration created with AI'));
  const de = await (await h.call(SITE + '/de/')).text();
  assert.ok(de.includes('src="/img/hero-ride-run.svg"') && de.includes('Mit KI erstellte Illustration'));
  // not listed → falls through to the normal routing (READ_KEY set: 404; the Worker never invents a page)
  for (const p of ['/img/nothing.png', '/index.html', '/privacy.html', '/app/summary.json', '/de/privacy', '/admin/x']) assert.notEqual((await h.call(SITE + p)).status, 200, p);
  // other hosts do not get the site
  assert.equal((await h.call('https://health-coach-api.x.workers.dev/')).status, 404);
  assert.equal((await h.call('https://health-coach-api.x.workers.dev/privacy')).status, 404);
  // POST to a page is not served
  assert.notEqual((await h.call(SITE + '/privacy', { method: 'POST' })).status, 200);
});

test('the private dashboard route is untouched: braunholz.com/health/cb still asks for Basic Auth', async () => {
  const h = harness();
  const r = await h.call(`${SITE}/health/cb/`);
  assert.equal(r.status, 401);
  assert.match(r.headers.get('WWW-Authenticate'), /Basic/);
  assert.equal((await h.call(`${SITE}/health/cb`)).status, 401);
});

test('beta sign-up: double opt-in, one mail, confirm once, stored consent', async () => {
  const h = harness();
  const r = await signup(h);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Almost done/);
  assert.equal(h.mails.length, 1);
  assert.equal(h.mails[0].to, 'anna@example.com');
  assert.match(h.mails[0].text, /https:\/\/braunholz\.com\/site\/beta\/confirm\?t=hb_/);
  const row = h.dir.db.one('SELECT * FROM beta_signups');
  assert.equal(row.consent_at, Date.parse('2026-12-02T10:00:00Z'));
  assert.equal(row.confirmed_at, null);
  assert.ok(!JSON.stringify(row).includes(tokenOf(h)), 'token only stored as hash');
  const c = await h.call(`${SITE}/site/beta/confirm?t=${tokenOf(h)}`);
  assert.equal(c.status, 200);
  assert.match(await c.text(), /Confirmed/);
  assert.ok(h.dir.db.one('SELECT confirmed_at FROM beta_signups').confirmed_at);
  assert.equal((await h.call(`${SITE}/site/beta/confirm?t=${tokenOf(h)}`)).status, 200);   // idempotent
  // signing up again once confirmed: friendly answer, no new mail
  assert.match(await (await signup(h)).text(), /Confirmed/);
  assert.equal(h.mails.length, 1);
});

test('beta sign-up: German mail and page, JSON answer, invalid and expired links', async () => {
  const h = harness();
  const r = await h.call(`${SITE}/site/beta`, { method: 'POST', json: { email: 'b@example.org', consent: true, lang: 'de' }, headers: { Accept: 'application/json' } });
  assert.deepEqual(await r.json(), { ok: true, status: 'ok' });
  assert.match(h.mails[0].subject, /bestätige/);
  assert.match(await (await h.call(`${SITE}/site/beta/confirm?t=${tokenOf(h)}`)).text(), /Bestätigt/);
  assert.equal((await h.call(`${SITE}/site/beta/confirm?t=hb_nonsense_nonsense_nonsense`)).status, 400);
  assert.equal((await h.call(`${SITE}/site/beta/confirm?t=bad`)).status, 400);
  assert.equal((await h.call(`${SITE}/site/beta/confirm`)).status, 400);
  const h2 = harness(); await signup(h2, { email: 'c@example.org' });
  h2.advance(15 * 86_400_000);
  assert.equal((await h2.call(`${SITE}/site/beta/confirm?t=${tokenOf(h2)}`)).status, 400);   // 14-day link expiry
  assert.equal((await h2.call(`${SITE}/site/beta`, { method: 'GET' })).status, 405);
});

test('beta sign-up: validation, honeypot, consent required, rate limits', async () => {
  const h = harness();
  assert.equal((await signup(h, { email: 'not-an-email' })).status, 400);
  assert.equal((await signup(h, { consent: '' })).status, 400);
  assert.equal(h.dir.db.all('SELECT * FROM beta_signups').length, 0);
  const bot = await signup(h, { website: 'http://spam.example' });          // honeypot: looks like success, stores and sends nothing
  assert.equal(bot.status, 200);
  assert.equal(h.dir.db.all('SELECT * FROM beta_signups').length, 0);
  assert.equal(h.mails.length, 0);
  for (let i = 0; i < 3; i++) await signup(h);                                // per address: 3 mails an hour, then the same answer but nothing sent
  const fourth = await signup(h);
  assert.equal(fourth.status, 200);
  assert.equal(h.mails.length, 3);
  const h2 = harness();
  let last;
  for (let i = 0; i < 11; i++) last = await signup(h2, { email: `u${i}@example.com` }, '9.9.9.9');   // per IP: 10 an hour
  assert.equal(last.status, 429);
  assert.equal(h2.mails.length, 10);
  assert.equal((await signup(h2, { email: 'other@example.com' }, '8.8.8.8')).status, 200);
});

test('beta sign-up without a mailer or with a failing mailer: stored as pending, polite answer', async () => {
  const h = harness({ MAILER: undefined });
  const r = await signup(h);
  assert.equal(r.status, 202);
  assert.match(await r.text(), /cannot send the confirmation/);
  const row = h.dir.db.one('SELECT mail_sent, confirmed_at FROM beta_signups');
  assert.deepEqual({ ...row }, { mail_sent: 0, confirmed_at: null });
  const f = harness({ MAILER: { send: async () => { throw new Error('boom'); } } });
  assert.equal((await signup(f, { lang: 'de' })).status, 202);
  assert.equal(f.dir.db.one('SELECT mail_sent FROM beta_signups').mail_sent, 0);
  // production without MAILER configured behaves the same (the log mailer is refused there)
  assert.equal((await signup(harness({ MAILER: 'log', ENVIRONMENT: 'production' }))).status, 202);
});
