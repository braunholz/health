// Node module-customisation hooks so the Worker entry (src/index.js) can be imported in plain Node tests:
//   *.html / *.txt  -> default export = file text (what wrangler's [[rules]] Text does)
//   cloudflare:workers -> tiny stub (DurableObject base class)
// Registered by tests/private_dashboard.test.mjs via module.register(); no network, no wrangler.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'stub:cloudflare-workers', shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url === 'stub:cloudflare-workers') {
    return { format: 'module', shortCircuit: true, source: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }' };
  }
  if (/\.(html|txt)$/.test(url) && url.startsWith('file:')) {
    const text = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(text)};` };
  }
  return next(url, context);
}
