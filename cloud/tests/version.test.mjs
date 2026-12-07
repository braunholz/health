// B87: /version (public build info for the deploy gate) and the routes the smoke script relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./helpers/worker_loader.mjs', import.meta.url);
const worker = (await import('../src/index.js')).default;
const call = (path, env = {}, init = {}) => worker.fetch(new Request('https://health-coach-api-staging.post-071.workers.dev' + path, init),
  { ENVIRONMENT: 'staging', READ_KEY: 'fake-read-key', DEFAULT_ATHLETE: 'default', ...env }, { waitUntil() {} });

test('/version reports engine, api_compat and commit, and equals the repo engine', async () => {
  const r = await call('/version', { COMMIT: 'abc1234' });
  assert.equal(r.status, 200);
  const j = await r.json();
  const src = readFileSync(new URL('../../coach_engine.js', import.meta.url), 'utf8');
  assert.equal(j.engine, Number(src.match(/const ENGINE_VERSION = (\d+);/)[1]));
  assert.equal(j.api_compat, Number(src.match(/const API_COMPAT = (\d+);/)[1]));
  assert.equal(j.commit, 'abc1234');
  assert.equal(j.env, 'staging');
  assert.equal((await (await call('/version')).json()).commit, 'unknown');
});

test('smoke script expectations: healthz ok, unknown route 404, admin without token 403, data without key 404', async () => {
  const h = await (await call('/healthz')).json();
  assert.equal(h.ok, true); assert.equal(h.env, 'staging');
  assert.equal((await call('/__smoke_unknown')).status, 404);
  assert.equal((await call('/admin/status')).status, 403);
  assert.equal((await call('/app/summary.json')).status, 404);
});
