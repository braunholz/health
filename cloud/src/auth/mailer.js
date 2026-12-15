// Mailer interface: { send({ to, subject, text, html? }) → Promise<void> }. Selected by the MAILER var / secret:
//   "log"     dev / staging only: writes the message to the Worker log (never in production: a code in logs is a login for whoever reads logs)
//   "resend"  Resend HTTP API (secret RESEND_API_KEY, var MAIL_FROM = verified sender, e.g. "Pacivo <login@braunholz.com>")
//   object    tests inject { send } directly as env.MAILER
// Anything else (or unset): getMailer returns null and /auth/email/start answers 503. Cloudflare Email Service would be another adapter here.
const mask = (e) => e.replace(/^(.).*(@.*)$/, '$1***$2');

export class LogMailer {
  async send({ to, subject, text }) { console.log(`[mailer:log] to=${mask(to)} subject=${subject}\n${text}`); }
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export class ResendMailer {
  constructor(apiKey, from, fetchImpl) { this.apiKey = apiKey; this.from = from; this.fetch = fetchImpl || ((...a) => fetch(...a)); }
  /** POST https://api.resend.com/emails. Throws on a non-2xx answer (the provider's body is never logged: it can echo the address). */
  async send({ to, subject, text, html }) {
    const r = await this.fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text, ...(html ? { html } : {}) }),
    });
    if (!r.ok) throw new Error(`resend answered ${r.status}`);
  }
}
export function getMailer(env) {
  const m = env.MAILER;
  if (m && typeof m === 'object' && typeof m.send === 'function') return m;
  if (m === 'log' && env.ENVIRONMENT !== 'production') return new LogMailer();
  if (m === 'resend' && env.RESEND_API_KEY && env.MAIL_FROM) return new ResendMailer(env.RESEND_API_KEY, env.MAIL_FROM);
  return null;
}
/** "de" when the Accept-Language header prefers German, else "en". */
export function langOf(header) {
  for (const part of String(header || '').split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase();
    if (/^de(-|$)/.test(tag)) return 'de';
    if (/^[a-z]{2,3}(-|$)|^\*$/.test(tag)) return 'en';
  }
  return 'en';
}
const COPY = {
  de: { subject: 'Dein Pacivo-Code', intro: 'Dein Pacivo-Code:', valid: 'Er gilt 10 Minuten.', ignore: 'Wenn du ihn nicht angefordert hast, ignoriere diese Nachricht.' },
  en: { subject: 'Your Pacivo code', intro: 'Your Pacivo code:', valid: 'It is valid for 10 minutes.', ignore: 'If you did not request it, ignore this message.' },
};
/** Code mail: plain text + minimal HTML, no links, no images, no tracking. */
export function codeMessage(code, lang = 'en') {
  const c = COPY[lang] || COPY.en;
  return {
    subject: c.subject,
    text: `${c.intro} ${code}\n\n${c.valid}\n${c.ignore}\n`,
    html: `<!doctype html><html lang="${lang === 'de' ? 'de' : 'en'}"><body style="font-family:-apple-system,Helvetica,Arial,sans-serif;color:#222">`
      + `<p>${esc(c.intro)}</p><p style="font-size:28px;letter-spacing:4px;font-weight:600">${esc(code)}</p><p>${esc(c.valid)} ${esc(c.ignore)}</p></body></html>`,
  };
}
