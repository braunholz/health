// Marketing website (B55): static pages from the generated bundle assets/site_bundle.txt (source: site/, built by scripts/sync_assets.py)
// and the beta sign-up (POST /site/beta, GET /site/beta/confirm). No cookies, no third parties, no tracking.
//
// Pages are served ONLY on the hosts in SITE_HOSTS (default braunholz.com) and ONLY for the paths in PAGES / site.css / img/*: on every other
// host, and for every other path, handleSite returns null and the normal routing continues (so /health/cb*, the app API and the
// workers.dev dashboard keep working unchanged). The two /site/beta routes work on any host.
import bundleText from '../assets/site_bundle.txt';
import { getMailer } from './auth/mailer.js';
import { normaliseEmail } from './auth/index.js';
import { sha256hex } from './crypto.js';

export const DEFAULT_SITE_HOSTS = ['braunholz.com'];
const PAGES = { '/': '/index.html', '/de/': '/de/index.html', '/privacy': '/privacy.html', '/imprint': '/imprint.html', '/terms': '/terms.html', '/site.css': '/site.css' };
const HOUR = 3_600_000;
let bundle = null;
const files = () => (bundle ||= JSON.parse(bundleText));

const CSP = "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const BASE = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY' };

const siteHosts = (env) => (env.SITE_HOSTS ? String(env.SITE_HOSTS).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_SITE_HOSTS);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function file(path, method) {
  const f = files()[path];
  if (!f) return null;
  const body = f.text !== undefined ? f.text : Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
  const asset = path === '/site.css' || path.startsWith('/img/');
  return new Response(method === 'HEAD' ? null : body, { headers: { 'Content-Type': f.type, 'Cache-Control': asset ? 'public, max-age=86400' : 'public, max-age=300', ...BASE } });
}

const MSG = {
  en: { lang: 'en', home: '/', back: 'Back to Pacivo',
    ok: ['Almost done', 'We sent you an e-mail. Please open the link in it to confirm your sign-up. Nothing is stored for sharing, and you can ask us to delete your address at any time.'],
    pending: ['Thank you', 'Your sign-up is saved. We cannot send the confirmation e-mail right now; it will follow as soon as our mail delivery is set up. You are on the list only after you confirm.'],
    done: ['Confirmed', 'Thank you. You are on the Pacivo beta list. We will write to you when a place is ready.'],
    badlink: ['Link not valid', 'This confirmation link is invalid or expired. Please sign up again.'],
    bad: ['Please check your input', 'We need a valid e-mail address and your consent to be able to save the sign-up.'],
    limit: ['Too many attempts', 'Please try again in a while.'] },
  de: { lang: 'de', home: '/de/', back: 'Zurück zu Pacivo',
    ok: ['Fast geschafft', 'Wir haben dir eine E-Mail geschickt. Bitte öffne den Link darin, um deine Anmeldung zu bestätigen. Deine Adresse wird nicht weitergegeben, und du kannst sie jederzeit löschen lassen.'],
    pending: ['Danke', 'Deine Anmeldung ist gespeichert. Die Bestätigungs-E-Mail können wir gerade nicht verschicken; sie folgt, sobald unser Mailversand eingerichtet ist. Auf der Liste bist du erst nach deiner Bestätigung.'],
    done: ['Bestätigt', 'Danke. Du stehst auf der Pacivo-Beta-Liste. Wir melden uns, sobald ein Platz frei ist.'],
    badlink: ['Link ungültig', 'Dieser Bestätigungslink ist ungültig oder abgelaufen. Bitte melde dich erneut an.'],
    bad: ['Bitte Eingabe prüfen', 'Wir brauchen eine gültige E-Mail-Adresse und deine Einwilligung, um die Anmeldung speichern zu können.'],
    limit: ['Zu viele Versuche', 'Bitte versuche es später noch einmal.'] },
};
function notice(lang, key, status = 200, wantsJson = false) {
  const m = MSG[lang] || MSG.en, [title, text] = m[key];
  const h = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...BASE };
  if (wantsJson) return new Response(JSON.stringify({ ok: status < 400, status: key }), { status, headers: { 'Content-Type': 'application/json', ...h } });
  const html = `<!doctype html><html lang="${m.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Pacivo</title><link rel="stylesheet" href="/site.css"></head><body><main id="main" class="wrap notice"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a class="btn" href="${m.home}">${esc(m.back)}</a></p></main></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...h } });
}

const mailText = (lang, link) => lang === 'de'
  ? { subject: 'Bitte bestätige deine Pacivo-Anmeldung', text: `Hallo,\n\ndu hast dich für die Pacivo-Beta angemeldet. Bitte bestätige deine E-Mail-Adresse mit diesem Link (14 Tage gültig):\n\n${link}\n\nWenn du dich nicht angemeldet hast, ignoriere diese Nachricht; dann wird nichts weiter gespeichert und die Adresse nach 14 Tagen gelöscht.\n\nPacivo` }
  : { subject: 'Please confirm your Pacivo sign-up', text: `Hello,\n\nyou signed up for the Pacivo beta. Please confirm your e-mail address with this link (valid for 14 days):\n\n${link}\n\nIf you did not sign up, ignore this message; nothing more is stored and the address is deleted after 14 days.\n\nPacivo` };

async function dir(env, op, ...args) {
  const stub = env.DIRECTORY.get(env.DIRECTORY.idFromName('directory'));
  const r = await stub.fetch(new Request('https://directory/op', { method: 'POST', body: JSON.stringify({ op, args }) }));
  if (!r.ok) throw new Error(`directory ${op} ${r.status}`);
  return (await r.json()).r;
}
const rnd = () => { const b = crypto.getRandomValues(new Uint8Array(24)); return 'hb_' + btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };

async function signup(request, env, url) {
  const wantsJson = (request.headers.get('Accept') || '').includes('application/json') && !(request.headers.get('Accept') || '').includes('text/html');
  const ct = request.headers.get('Content-Type') || '';
  if (Number(request.headers.get('Content-Length') || 0) > 4096) return notice('en', 'bad', 413, wantsJson);
  let f = {};
  try {
    if (ct.includes('application/json')) f = JSON.parse((await request.text()).slice(0, 4096) || '{}');
    else for (const [k, v] of (await request.formData()).entries()) f[k] = typeof v === 'string' ? v : '';
  } catch { return notice('en', 'bad', 400, wantsJson); }
  const lang = f.lang === 'de' ? 'de' : 'en';
  if (!env.DIRECTORY) return notice(lang, 'limit', 503, wantsJson);
  if (typeof f.website === 'string' && f.website.trim()) return notice(lang, 'ok', 200, wantsJson);   // honeypot: bots see a success page, nothing is stored
  const email = normaliseEmail(f.email);
  const consent = f.consent === 'on' || f.consent === true || f.consent === '1' || f.consent === 'true';
  if (!email || !consent) return notice(lang, 'bad', 400, wantsJson);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const eh = await sha256hex(`${env.AUTH_PEPPER || 'pacivo-email-v1'}:beta:${email}`);
  for (const [key, n] of [[`beta:ip:${ip}`, 10], [`beta:em:${eh}`, 3]]) {
    const r = await dir(env, 'hit', key, n, HOUR);
    if (!r.ok) return notice(lang, key.startsWith('beta:ip') ? 'limit' : 'ok', key.startsWith('beta:ip') ? 429 : 200, wantsJson);   // per address: same answer, nothing sent
  }
  const token = rnd();
  const state = await dir(env, 'betaAdd', eh, email, await sha256hex(token), lang);
  if (state === 'confirmed') return notice(lang, 'done', 200, wantsJson);
  const mailer = getMailer(env);
  if (!mailer) return notice(lang, 'pending', 202, wantsJson);
  try {
    await mailer.send({ to: email, ...mailText(lang, `${url.origin}/site/beta/confirm?t=${token}`) });
    await dir(env, 'betaMailSent', eh);
  } catch (e) {
    console.log('beta mail failed:', e && e.message);   // never log the address
    return notice(lang, 'pending', 202, wantsJson);
  }
  return notice(lang, 'ok', 200, wantsJson);
}

async function confirm(env, url) {
  const t = url.searchParams.get('t') || '';
  const lang = url.searchParams.get('l') === 'de' ? 'de' : 'en';
  if (!env.DIRECTORY || !/^hb_[\w-]{20,40}$/.test(t)) return notice(lang, 'badlink', 400);
  const r = await dir(env, 'betaConfirm', await sha256hex(t));
  return r ? notice(r.lang, 'done') : notice(lang, 'badlink', 400);
}

/** Response for the website routes, or null when the request is not one of them. */
export async function handleSite(request, env, url) {
  const path = url.pathname, m = request.method;
  if (path === '/site/beta') {
    if (m !== 'POST') return new Response('method not allowed', { status: 405, headers: { Allow: 'POST', ...BASE } });
    return signup(request, env, url);
  }
  if (path === '/site/beta/confirm') return m === 'GET' ? confirm(env, url) : new Response('method not allowed', { status: 405, headers: { Allow: 'GET', ...BASE } });
  if (!siteHosts(env).includes(url.hostname.toLowerCase())) return null;
  if (m !== 'GET' && m !== 'HEAD') return null;
  if (path === '/de') return new Response(null, { status: 301, headers: { Location: '/de/', ...BASE } });
  const target = PAGES[path] || (/^\/img\/[\w.-]+$/.test(path) ? path : null);
  return target ? file(target, m) || new Response('not found', { status: 404, headers: BASE }) : null;
}
