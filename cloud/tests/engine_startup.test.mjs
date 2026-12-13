// The Worker must start within Cloudflare's startup CPU limit. Loading the engine module used to take ~20 ms; building
// the session variant pools and the German table at load pushed it past 600 ms and Cloudflare refused the deploy
// (engine 36). Both are built on first use now. This guards the load time with a wide margin for slow CI runners.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

test('engine module loads fast (Worker startup limit)', async () => {
  const t = performance.now();
  await import(new URL('../assets/coach_engine.mjs', import.meta.url));
  const ms = performance.now() - t;
  assert.ok(ms < 150, `coach_engine.mjs took ${ms.toFixed(0)} ms to load; build heavy tables on first use, not at load`);
});
