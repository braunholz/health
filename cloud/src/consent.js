// Consent log (B106; App Store 5.1.2(i), GDPR Art. 9 and 7): what the athlete agreed to, when, on which text version, from which client.
// Append-only table `consents`; the latest row per kind decides. Contract: the "Consent" section of cloud/README.md.
//   GET  /ingest/consent                                  → {ok, version, consents: {kind: {granted, version, at, client, current}}}
//   POST /ingest/consent  {kind, granted, version?, client?} → same as GET (after the write)
// The text version is the date of the consent wording shown by the clients (iOS ConsentText.swift, web CONSENT_VERSION in dashboard.html).
// Changing the wording of a consent means bumping CONSENT_VERSION here and in both clients: everybody is asked again.
export const CONSENT_VERSION = '2026-12-15';
export const CONSENT_KINDS = ['health_data', 'ai_coach_anthropic'];
const CLIENTS = ['ios', 'web'];
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

/** Account athletes are "u-<id>"; everything else is the owner's own (legacy) athlete. */
const isAccount = (d) => !!d.fileScope();

/** Latest row per kind: {kind: {granted, version, at, client, current}}. `current` = granted on the present text (or the owner's "legacy"). */
export function consentState(d) {
  const out = {};
  for (const k of CONSENT_KINDS) {
    const r = d.db.one('SELECT granted, version, at, client FROM consents WHERE kind=? ORDER BY id DESC LIMIT 1', k);
    out[k] = r ? { granted: !!r.granted, version: r.version, at: r.at, client: r.client, current: !!r.granted && (r.version === CONSENT_VERSION || r.version === 'legacy') } : null;
  }
  return out;
}

/** Server-side guard for the Claude call. The owner's own athlete used the chat before consents existed: that use is logged once as "legacy". */
export function aiConsentOk(d, now = new Date()) {
  let s = consentState(d).ai_coach_anthropic;
  if (!s && !isAccount(d)) {
    d.db.run("INSERT INTO consents (kind, granted, version, at, client) VALUES ('ai_coach_anthropic', 1, 'legacy', ?, 'server')", now.toISOString());
    s = consentState(d).ai_coach_anthropic;
  }
  return !!(s && s.current);
}

export async function consentRoute(d, request, now = new Date()) {
  if (request.method === 'POST') {
    const b = await request.json().catch(() => null);
    if (!b || typeof b !== 'object') return json({ ok: false, error: 'expected JSON' }, 400);
    if (!CONSENT_KINDS.includes(b.kind)) return json({ ok: false, error: 'unknown kind' }, 400);
    if (typeof b.granted !== 'boolean') return json({ ok: false, error: 'granted must be true or false' }, 400);
    const version = b.version == null ? CONSENT_VERSION : b.version;
    if (typeof version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(version)) return json({ ok: false, error: 'bad version' }, 400);
    const client = CLIENTS.includes(b.client) ? b.client : 'ios';
    d.db.run('INSERT INTO consents (kind, granted, version, at, client) VALUES (?,?,?,?,?)', b.kind, b.granted ? 1 : 0, version, now.toISOString(), client);
  } else if (request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405);
  if (!isAccount(d)) aiConsentOk(d, now);   // GET shows the owner's legacy consent too
  return json({ ok: true, version: CONSENT_VERSION, consents: consentState(d) });
}
