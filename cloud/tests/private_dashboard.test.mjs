// braunholz.com/health/cb: Basic-Auth entry point of the Worker.  node --test cloud/tests/   (no network, no wrangler)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;

const READ_KEY = 'test-read-key-not-real';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const basic = (s) => 'Basic ' + Buffer.from(s, 'utf8').toString('base64');
const GOOD = basic('tester:correct horse');

// Fake athlete Durable Object: answers /out/<name> like AthleteDO.serve would (fixed bodies, no real data).
const calls = [];
const env = (extra = {}) => ({
  ENVIRONMENT: 'production', DEFAULT_ATHLETE: 'default', READ_KEY, CB_AUTH_SHA256: sha('tester:correct horse'),
  ATHLETE: { idFromName: (n) => n, get: () => ({ fetch: async (req) => {
    const p = new URL(req.url).pathname; calls.push(p);
    if (p === '/out/index.html') return new Response('<html>dashboard</html>', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache', ETag: '"x"' } });
    if (p === '/out/summary.json') return new Response('{"fake":true}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' } });
    return new Response('{"ok":false}', { status: 404 });
  } }) },
  ...extra,
});
const go = (url, init = {}, e = env()) => worker.fetch(new Request(url, init), e, { waitUntil() {} });
const auth = (a = GOOD) => ({ headers: { Authorization: a } });

test('no credentials -> 401 with Basic challenge, no body leak', async () => {
  const r = await go('https://braunholz.com/health/cb/');
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('WWW-Authenticate'), 'Basic realm="Pacivo", charset="UTF-8"');
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.ok(!(await r.text()).includes('dashboard'));
});

test('wrong password / wrong user / garbage header -> 401', async () => {
  for (const a of [basic('tester:wrong'), basic('other:correct horse'), basic('tester:correct horse '), 'Basic !!!notbase64', 'Bearer abc', basic('')]) {
    assert.equal((await go('https://braunholz.com/health/cb/', auth(a))).status, 401, a);
  }
});

test('secret missing -> 503 not configured (even with credentials)', async () => {
  const r = await go('https://braunholz.com/health/cb/', auth(), env({ CB_AUTH_SHA256: undefined }));
  assert.equal(r.status, 503);
  assert.equal(await r.text(), 'not configured');
});

test('secret is compared case-insensitively on the hex (upper-case / whitespace tolerated)', async () => {
  const r = await go('https://braunholz.com/health/cb/', auth(), env({ CB_AUTH_SHA256: ' ' + sha('tester:correct horse').toUpperCase() + '\n' }));
  assert.equal(r.status, 200);
});

test('correct auth: /health/cb/ serves index.html with private/no-store + noindex', async () => {
  const r = await go('https://braunholz.com/health/cb/', auth());
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '<html>dashboard</html>');
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(r.headers.get('X-Robots-Tag'), 'noindex');
  assert.ok(calls.includes('/out/index.html'));
});

test('UTF-8 passwords work', async () => {
  const e = env({ CB_AUTH_SHA256: sha('tester:pässwörd€') });
  assert.equal((await go('https://braunholz.com/health/cb/', auth(basic('tester:pässwörd€')), e)).status, 200);
});

test('/health/cb redirects to /health/cb/ (after auth, query kept) and never exposes the read key', async () => {
  assert.equal((await go('https://braunholz.com/health/cb')).status, 401);
  const r = await go('https://braunholz.com/health/cb?x=1', auth());
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('Location'), '/health/cb/?x=1');
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
});

test('app/summary.json (and index.html) reachable under /health/cb/', async () => {
  const r = await go('https://braunholz.com/health/cb/app/summary.json', auth());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { fake: true });
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await go('https://braunholz.com/health/cb/index.html', auth())).status, 200);
  assert.equal((await go('https://braunholz.com/health/cb/', { method: 'HEAD', ...auth() })).status, 200);
});

test('read key appears in no response header or body', async () => {
  for (const u of ['/health/cb/', '/health/cb/app/summary.json', '/health/cb', '/health/cb/nope']) {
    const r = await go('https://braunholz.com' + u, auth());
    assert.ok(![...r.headers.values()].some((v) => v.includes(READ_KEY)));
    assert.ok(!(await r.text()).includes(READ_KEY));
  }
});

test('only read files: unknown files 404, uploads / ingest / import not exposed, writes refused', async () => {
  for (const p of ['/health/cb/app/health_upload.php', '/health/cb/app/import', '/health/cb/app/gear_service.php', '/health/cb/app/feedback.php', '/health/cb/app/sync_request.php', '/health/cb/admin/status', '/health/cb/healthz', '/health/cb/k/' + READ_KEY + '/']) {
    const r = await go('https://braunholz.com' + p, { method: 'GET', ...auth() });
    assert.equal(r.status, 404, p);
  }
  const before = calls.length;
  for (const p of ['/health/cb/app/health_upload.php', '/health/cb/app/import', '/health/cb/']) {
    const r = await go('https://braunholz.com' + p, { method: 'POST', body: 'x', ...auth() });
    assert.equal(r.status, 405, p);
  }
  assert.equal(calls.length, before, 'no write ever reaches the Durable Object');
});

test('no auth bypass via encoded paths, double slashes, case variants, dot segments', async () => {
  const paths = ['/health/cb%2F', '/health/cb%2F..', '/health/cb%2Fapp/summary.json', '//health/cb/', '//health/cb', '/health//cb/',
    '/Health/cb/', '/health/CB/', '/HEALTH/CB/app/summary.json', '/health/cb/%2e%2e/cb/', '/health/cb/..%2f', '/health/cbx', '/health/cb%00/',
    '/health/cb/./', '/health/cb/..;/', '/health/cb%5C', `/k/${READ_KEY}/`, '/admin/status', '/app/health_upload.php', '/healthz'];   // '/' is the public landing page since B55 (tests/site.test.mjs)
  for (const p of paths) {
    const noAuth = await go('https://braunholz.com' + p);
    assert.ok([401, 410].includes(noAuth.status), `${p} must challenge or be gone (old /health pages: 410)`);
    assert.ok(!(await noAuth.text()).includes('dashboard'));
    // even WITH valid credentials nothing outside /health/cb/ is served or leaks the Worker's other routes
    const r = await go('https://braunholz.com' + p, auth());
    assert.ok([200, 302, 404, 410].includes(r.status), `${p} -> ${r.status}`);
    if (r.status === 200) assert.ok(new URL('https://braunholz.com' + p).pathname.startsWith('/health/cb/'), `${p} served from outside /health/cb/`);
  }
  // X-Read-Key / the read-key path give nothing on this host
  const sneaky = await go(`https://braunholz.com/k/${READ_KEY}/`, { headers: { 'X-Read-Key': READ_KEY } });
  assert.equal(sneaky.status, 401);
});

test('host matching is exact and case-insensitive; www and look-alike hosts are not the CB host', async () => {
  assert.equal((await go('https://BRAUNHOLZ.com/health/cb/')).status, 401);
  // other hosts behave as before: /k/<key>/ works without Basic Auth, /health/cb is just an unknown path
  for (const h of ['health-coach-api.post-071.workers.dev', 'braunholz.com.evil.example', 'notbraunholz.com']) {
    assert.equal((await go(`https://${h}/health/cb/`, auth())).status, 404, h);
    const k = await go(`https://${h}/k/${READ_KEY}/`);
    assert.equal(k.status, 200, h);
    assert.equal(await k.text(), '<html>dashboard</html>');
    assert.equal((await go(`https://${h}/k/wrong/`)).status, 404, h);
  }
  assert.equal((await go('https://health-coach-api.post-071.workers.dev/healthz')).status, 200);
});

test('/k/<READ_KEY>/ unchanged: index, app files, unknown file', async () => {
  const w = 'https://health-coach-api.post-071.workers.dev';
  assert.equal((await go(`${w}/k/${READ_KEY}/app/summary.json`)).status, 200);
  assert.equal((await go(`${w}/k/${READ_KEY}/app/nope.json`)).status, 404);
  assert.equal((await go(`${w}/k/${READ_KEY}/admin`)).status, 404);
});

test('brute-force brake: 10 failures from one IP -> 429, even for the right password; other IPs unaffected', async () => {
  const store = new Map();
  globalThis.caches = { default: {
    match: async (req) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
    put: async (req, resp) => { store.set(req.url, await resp.text()); },
    delete: async (req) => store.delete(req.url),
  } };
  try {
    const ip = (a, i) => ({ headers: { Authorization: a, 'CF-Connecting-IP': i } });
    assert.equal((await go('https://braunholz.com/health/cb/', { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status, 401);
    assert.equal(store.size, 0, 'a request without credentials is not a failure');
    for (let i = 0; i < 10; i++) assert.equal((await go('https://braunholz.com/health/cb/', ip(basic('tester:bad' + i), '203.0.113.9'))).status, 401);
    const blocked = await go('https://braunholz.com/health/cb/', ip(GOOD, '203.0.113.9'));
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('Retry-After'), '900');
    assert.equal((await go('https://braunholz.com/health/cb/', ip(GOOD, '203.0.113.10'))).status, 200);
    // a success resets that IP's counter
    await go('https://braunholz.com/health/cb/', ip(basic('tester:bad'), '203.0.113.10'));
    assert.equal(store.size, 2);
    assert.equal((await go('https://braunholz.com/health/cb/', ip(GOOD, '203.0.113.10'))).status, 200);
    assert.equal(store.size, 1);
  } finally { delete globalThis.caches; }
});

test('wrangler.toml: production-only route for braunholz.com/health/cb*, staging has none', async () => {
  const { readFile } = await import('node:fs/promises');
  const toml = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const routes = toml.match(/^\[\[env\.([a-z]+)\.routes\]\][^\[]*/gm) || [];
  // B55 added the website routes (exact paths, see tests/site.test.mjs); the cb route stays exactly as it was
  assert.ok(routes.every((r) => /^\[\[env\.production\.routes\]\]/.test(r) && /zone_name = "braunholz\.com"/.test(r)), 'production only, one zone');
  const patterns = routes.map((r) => r.match(/pattern = "([^"]+)"/)[1]);
  assert.ok(patterns.includes('braunholz.com/health/cb*'));
  const SITE = ['braunholz.com/', 'braunholz.com/de', 'braunholz.com/de/', 'braunholz.com/img/*', 'braunholz.com/imprint', 'braunholz.com/privacy', 'braunholz.com/site.css', 'braunholz.com/site/beta*', 'braunholz.com/terms'];
  const AASA = 'braunholz.com/.well-known/apple-app-site-association';   // passkeys (B36): exact path, 404 from the Worker until APPLE_TEAM_ID is set
  assert.ok(patterns.includes(AASA));
  const OLD = ['braunholz.com/health', 'braunholz.com/health/*', 'www.braunholz.com/health', 'www.braunholz.com/health/*'];   // close the old static dashboard (410, src/index.js)
  assert.ok(OLD.every((p) => patterns.includes(p)));
  assert.ok(patterns.filter((p) => p !== 'braunholz.com/health/cb*' && p !== AASA && !OLD.includes(p)).every((p) => SITE.includes(p)), 'only the cb route, the AASA path, the old-dashboard shut-off and the exact website routes');
  assert.ok(!/^routes\s*=|^\[\[routes\]\]/m.test(toml), 'no top-level route (would apply to staging)');
});

// ── writes from the page (owner, Basic Auth) ──
const seen = [];
const wenv = (extra = {}) => env({
  UPLOAD_TOKEN_SHA256: sha('upl-token'),
  ATHLETE: { idFromName: (n) => n, get: () => ({ fetch: async (req) => {
    seen.push({ path: new URL(req.url).pathname, method: req.method, body: req.body ? await req.text() : null, tok: req.headers.get('X-Upload-Token') });
    return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });
  } }) }, ...extra });
const post = (path, body = '{"entries":[]}', h = {}, e = wenv(), method = 'POST') =>
  go('https://braunholz.com/health/cb' + path, { method, body: method === 'GET' ? undefined : body, headers: { Authorization: GOOD, 'X-Pacivo': '1', 'Content-Type': 'application/json', ...h } }, e);

test('cb writes: the four endpoints reach the default athlete, no upload token involved', async () => {
  seen.length = 0;
  for (const [p, dest] of [['/app/feedback.php', '/ingest/feedback'], ['/app/coach_chat', '/ingest/coach_chat'], ['/app/coach_chat/apply', '/ingest/coach_chat_apply'], ['/app/sync_request.php', '/ingest/sync_request']]) {
    const r = await post(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(seen.at(-1).path, dest);
    assert.equal(seen.at(-1).tok, null);
  }
  const g = await post('/app/coach_chat?limit=30', '', {}, wenv(), 'GET');   // history
  assert.equal(g.status, 200); assert.equal(seen.at(-1).method, 'GET');
});

test('cb writes: no / wrong Basic Auth -> 401 and nothing is forwarded', async () => {
  seen.length = 0;
  for (const h of [{ Authorization: '' }, { Authorization: basic('tester:wrong') }, { Authorization: 'Bearer abc' }]) {
    const hh = { ...h }; if (!hh.Authorization) delete hh.Authorization;
    const r = await go('https://braunholz.com/health/cb/app/feedback.php', { method: 'POST', body: '{}', headers: { 'X-Pacivo': '1', ...hh } });
    assert.equal(r.status, 401);
  }
  assert.equal(seen.length, 0);
});

test('cb writes: upload token alone does not authenticate on the cb host', async () => {
  seen.length = 0;
  const r = await go('https://braunholz.com/health/cb/app/feedback.php', { method: 'POST', body: '{}', headers: { 'X-Upload-Token': 'upl-token', 'X-Pacivo': '1' } });
  assert.equal(r.status, 401); assert.equal(seen.length, 0);
});

test('cb writes: other paths and methods are refused', async () => {
  seen.length = 0;
  for (const p of ['/app/health_upload.php', '/app/gear_service.php', '/app/import', '/app/import/start', '/admin/ingest/health', '/app/coach_chat/', '/app/coach_chat/apply/x', '/app/feedback.php/x', '/index.html', '/app/summary.json', '/app/constructor']) {
    const r = await post(p); assert.ok([404, 405].includes(r.status), `${p} -> ${r.status}`);
  }
  for (const m of ['PUT', 'DELETE', 'PATCH']) for (const p of ['/app/feedback.php', '/app/coach_chat', '/app/coach_chat/apply', '/app/sync_request.php']) {
    const r = await post(p, '{}', {}, wenv(), m); assert.equal(r.status, 405, `${m} ${p}`);
  }
  assert.equal((await post('/app/feedback.php', '', {}, wenv(), 'GET')).status, 404);        // GET on a POST-only endpoint is not a read file
  assert.equal((await post('/app/apply', '{}')).status, 405);
  assert.equal(seen.length, 0);
});

test('cb writes: need X-Pacivo and a same-origin Origin (CSRF with cached Basic credentials)', async () => {
  seen.length = 0;
  const noHdr = await go('https://braunholz.com/health/cb/app/feedback.php', { method: 'POST', body: '{}', headers: { Authorization: GOOD } });
  assert.equal(noHdr.status, 403);
  assert.equal((await post('/app/feedback.php', '{}', { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/app/feedback.php', '{}', { Origin: 'https://braunholz.com' })).status, 200);
  assert.equal(seen.length, 1);
});

test('cb writes: size limits (cb cap, chat cap, feedback cap)', async () => {
  seen.length = 0;
  const big = (n) => JSON.stringify({ x: 'a'.repeat(n) });
  assert.equal((await post('/app/feedback.php', big(70_000), { 'Content-Length': '70000' })).status, 413);
  assert.equal((await post('/app/coach_chat', big(30_000))).status, 413);              // chat body cap 20 kB (no Content-Length given)
  assert.equal((await post('/app/coach_chat', big(5_000))).status, 200);
  assert.equal(seen.length, 1);
});

test('cb writes: not configured -> 503, no athlete call', async () => {
  seen.length = 0;
  const r = await post('/app/feedback.php', '{}', {}, wenv({ CB_AUTH_SHA256: undefined }));
  assert.equal(r.status, 503); assert.equal(seen.length, 0);
});

test('PWA files: manifest + icons on cb (after login) and on /k/<key>/, relative paths', async () => {
  assert.equal((await go('https://braunholz.com/health/cb/manifest.webmanifest')).status, 401);
  for (const url of ['https://braunholz.com/health/cb/', `https://x.workers.dev/k/${READ_KEY}/`]) {
    const init = url.includes('braunholz') ? auth() : {};
    const m = await go(url + 'manifest.webmanifest', init);
    assert.equal(m.status, 200); assert.match(m.headers.get('Content-Type'), /manifest\+json/);
    const j = await m.json();
    assert.equal(j.name, 'Pacivo'); assert.equal(j.display, 'standalone'); assert.equal(j.start_url, './');
    for (const n of [192, 512]) {
      const r = await go(url + `icon-${n}.png`, init);
      assert.equal(r.status, 200); assert.equal(r.headers.get('Content-Type'), 'image/png');
      const b = Buffer.from(await r.arrayBuffer()); assert.equal(b.readUInt32BE(16), n);   // IHDR width
    }
  }
});

test('old static dashboard: every braunholz.com/health path outside /health/cb is 410, with or without credentials', async () => {
  for (const p of ['/health', '/health/', '/health/index.html', '/health/app/coach.json', '/health/app/activities.json', '/health/cbx', '/health/data/x']) {
    for (const init of [{}, auth()]) {
      const r = await go(`https://braunholz.com${p}`, init);
      assert.equal(r.status, 410, p);
      assert.equal(r.headers.get('X-Robots-Tag'), 'noindex');
    }
  }
  assert.equal((await go('https://braunholz.com/health/cb/')).status, 401);   // the private dashboard is unchanged
});

test('www.braunholz.com/health… redirects to the apex (the bookmark with www used to land on the old server)', async () => {
  for (const p of ['/health', '/health/cb', '/health/cb/', '/health/app/coach.json']) {
    const r = await go(`https://www.braunholz.com${p}?x=1`);
    assert.equal(r.status, 301, p);
    assert.equal(r.headers.get('Location'), `https://braunholz.com${p}?x=1`);
  }
  assert.equal((await go('https://www.braunholz.com/k/x/')).status, 404);   // nothing else on www
});
