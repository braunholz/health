// Apple App Site Association for passkeys (webcredentials): https://<AUTH_RP_ID>/.well-known/apple-app-site-association
// Served only on the rpId host, only when APPLE_TEAM_ID is set (else 404). APPLE_BUNDLE_IDS = comma-separated bundle ids
// (default com.braunholz.HealthDashboard; Debug builds use the ".dev" suffix, see HealthDashboard/Config/*.xcconfig).
// No redirect, Content-Type application/json, as Apple's CDN and the OS require. Public by design: the team id is not a secret.
export const AASA_PATH = '/.well-known/apple-app-site-association';
const ID = /^[A-Za-z0-9.-]{1,155}$/;

export function handleAasa(request, env, url) {
  if (url.pathname !== AASA_PATH) return null;
  const notFound = () => new Response('{"ok":false,"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } });
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound();
  const team = (env.APPLE_TEAM_ID || '').trim();
  const rp = (env.AUTH_RP_ID || '').trim().toLowerCase();
  if (!/^[A-Z0-9]{10}$/.test(team) || !rp || url.hostname.toLowerCase() !== rp) return notFound();
  const bundles = (env.APPLE_BUNDLE_IDS || 'com.braunholz.HealthDashboard').split(',').map((s) => s.trim()).filter((s) => ID.test(s));
  if (!bundles.length) return notFound();
  return new Response(JSON.stringify({ webcredentials: { apps: bundles.map((b) => `${team}.${b}`) } }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
  });
}
