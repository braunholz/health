// Mailer interface: { send({ to, subject, text }) → Promise<void> }. Selected by the MAILER var / secret:
//   "log"     dev / staging only: writes the message to the Worker log (never in production: a code in logs is a login for whoever reads logs)
//   "resend"  provider adapter STUB (no sending yet): fill in ResendMailer.send when a provider and sender domain are decided
//   object    tests inject { send } directly as env.MAILER
// Anything else (or unset): getMailer returns null and /auth/email/start answers 503. Cloudflare Email Service would be another adapter here.
const mask = (e) => e.replace(/^(.).*(@.*)$/, '$1***$2');

export class LogMailer {
  async send({ to, subject, text }) { console.log(`[mailer:log] to=${mask(to)} subject=${subject}\n${text}`); }
}
export class ResendMailer {
  constructor(apiKey, from) { this.apiKey = apiKey; this.from = from; }
  async send() { throw new Error('ResendMailer is a stub: POST https://api.resend.com/emails {from,to,subject,text} with Bearer RESEND_API_KEY'); }
}
export function getMailer(env) {
  const m = env.MAILER;
  if (m && typeof m === 'object' && typeof m.send === 'function') return m;
  if (m === 'log' && env.ENVIRONMENT !== 'production') return new LogMailer();
  if (m === 'resend' && env.RESEND_API_KEY) return new ResendMailer(env.RESEND_API_KEY, env.MAIL_FROM);
  return null;
}
export const codeMessage = (code) => ({
  subject: 'Dein Pacivo-Code',
  text: `Dein Code: ${code}\n\nEr gilt 10 Minuten. Wenn du ihn nicht angefordert hast, ignoriere diese Nachricht.\nYour code: ${code} (valid for 10 minutes).`,
});
