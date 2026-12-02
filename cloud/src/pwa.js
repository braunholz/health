// PWA files served next to index.html on /k/<READ_KEY>/ and braunholz.com/health/cb/ (no service worker: the data is live).
// start_url / icon paths are relative, so the same manifest works under any prefix. Colours = --pv-* tokens (light).
import { ICON_192, ICON_512 } from './pwa_icons.js';

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const MANIFEST = {
  name: 'Pacivo', short_name: 'Pacivo', description: 'Training coach', lang: 'en',
  start_url: './', scope: './', display: 'standalone', orientation: 'portrait',
  background_color: '#F5F3EF',   // --pv-bg
  theme_color: '#F5F3EF',        // matches <meta name="theme-color">
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }],
};
export const PWA_FILES = new Set(['manifest.webmanifest', 'icon-192.png', 'icon-512.png']);

/** `rest` = path below the read-key / cb prefix ('/manifest.webmanifest' ...). Response, or null if it is not a PWA file. */
export function pwaResponse(rest, method) {
  const m = rest.match(/^\/([\w.-]+)$/);
  if (!m || !PWA_FILES.has(m[1])) return null;
  if (method !== 'GET' && method !== 'HEAD') return null;
  const [type, body] = m[1] === 'manifest.webmanifest' ? ['application/manifest+json; charset=utf-8', JSON.stringify(MANIFEST)]
    : [ 'image/png', b64(m[1] === 'icon-192.png' ? ICON_192 : ICON_512)];
  return new Response(method === 'HEAD' ? null : body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' } });
}
