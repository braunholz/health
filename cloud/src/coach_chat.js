// Coach chat (B75): the athlete writes or dictates a message, the coach answers in a few plain sentences and may propose
// plan changes that the athlete confirms with one tap (POST apply). Nothing changes the plan without that tap.
// Contract: the "Coach chat" section of cloud/README.md. Runs inside the athlete Durable Object (athlete_do.js routes here).
//   POST /ingest/coach_chat         {message, context?, client_now?, voice?} → {ok, msg_id, reply, proposals, followup}
//   POST /ingest/coach_chat_apply   {msg_id, proposal_ids}                   → {ok, applied, note}
//   GET  /ingest/coach_chat?limit=  history;  DELETE /ingest/coach_chat  wipes it
// The model sees a small, server-built context (no GPS, no names, no raw health series) taken from the engine's view
// model (CoachEngine.model on the stored coach.json), cached per build. Entries go through cleanFeedback (the same validator as
// feedback.php) before they are stored in a proposal and again when applied.
import CoachEngine from '../assets/coach_engine.mjs';
import { addDays, localDate, weekday } from './util.js';
import { aiConsentOk } from './consent.js';

export const CHAT_TYPES = ['feel', 'rpe', 'sick', 'well', 'avail', 'event', 'block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip', 'note'];
// Value shapes shown to the model, one line per type. tests/coach_chat.test.mjs runs a sample of each through cleanFeedback.
export const SHAPES = {
  feel: '{date, value 2 worse|3 normal|4 good|5 great, tags?: legs|stress|sleep|sore[]}',
  rpe: '{activity: id from "recent", value 1 easy..4 very hard|5 could not finish}',
  sick: '{date, value "neck" (cold above the neck)|"body" (fever, chest, aches)}',
  well: '{date} (feeling well again)',
  avail: '{date, minutes 0-600} (time available that day, 0 = none)',
  event: '{date, name, priority A|B|C, sport road|gravel|mtb|granfondo|tt|run|other, duration_h? | distance_km?}',
  block: '{from, to, reason holiday|travel|illness|other} (from and to inclusive: to = the last day without training; 1-60 days)',
  week_easy: '{monday} (make that week a recovery week)',
  long_day: '{weekday 1-7, 1 = Monday | null} (preferred long-ride day)',
  hours_week: '{monday?, hours 0-40 | null} (hours available; without monday: the default for every week)',
  move: '{from, to} (move the session planned on from to to, same week)',
  skip: '{date} (no session that day)',
  note: '{date, text up to 280 chars} (context for the coach only; changes no plan)',
};
const NEED = {   // what an entry must carry to mean something (cleanFeedback alone lets {type:'feel'} through)
  feel: (r) => r.date && [2, 3, 4, 5].includes(r.value),
  rpe: (r) => Number.isInteger(r.activity) && [1, 2, 3, 4, 5].includes(r.value),
  sick: (r) => r.date && ['neck', 'body'].includes(r.value),
  well: (r) => !!r.date,
  avail: (r) => r.date && Number.isInteger(r.minutes),
  event: (r) => r.date && (r.priority || r.value),
  note: (r) => r.date && r.text,
};
export const LIMITS = { dailyMessages: 60, monthlyTokens: 2_000_000, keepDays: 90, reply: 400, proposals: 3, entries: 6, maxTokens: 2000, timeoutMs: 30000 };
const DEFAULT_MODEL = 'claude-sonnet-5-5';
// USD per million tokens (input, output), Claude API list prices Dec 2026 (platform.claude.com/docs/en/about-claude/pricing).
// Used only for the usage report; unknown models are reported without a price.
export const PRICES = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.10, 0.50], 'claude-opus-5-5': [4, 20] };
const priceKey = (m) => Object.keys(PRICES).find((k) => String(m || '').startsWith(k)) || null;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const iso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
export const mondayOf = (d) => addDays(d, -weekday(d));
export const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── prompt ──
/** Coach voice, rules, entry types and value shapes, today's date and the weekday dates of this and next week. */
export function systemPrompt(today) {
  const mon = mondayOf(today);
  const wk = (m) => DAYS.map((n, i) => `${n} ${addDays(m, i)}`).join(', ');
  return [
    'You are the athlete\'s endurance coach inside the Pacivo app. Answer in 1-3 short sentences, friendly, direct, plain words, like a human coach. No markdown, no emoji.',
    'Rules: use only the context below and never invent data; say so when you do not know. No medical diagnosis: with illness or pain suggest rest and a doctor if it persists. Never promise results.',
    'Nothing changes without the athlete\'s tap. When the message asks for or clearly implies a plan change, propose it (at most 3 proposals, each a short label, one line of detail and 1-6 entries). One proposal = one change the label names; put a feel or rpe the athlete reported in its own proposal. Questions and small talk get no proposals. Use the respond tool for every answer.',
    'Reply in the language the athlete writes in.',
    'What the plan tools mean (pick by intent, never by a similar word): block = days with NO training at all (holiday without the bike, travel, illness); never use it when the athlete wants to train. More or harder training in a period (a training camp, "more sessions over Christmas", "en bloc") = hours_week with more hours for each affected week (e.g. 1.5-2x their usual hours, at most about 15 h); the engine then plans the sessions and key workouts itself. Less training = hours_week with fewer hours or week_easy. Explain in one short sentence what the change will do to the plan.',
    'Use the season weeks in the context for anything beyond this week. If a request conflicts with an open item (e.g. a block over the same days, an open sick note), say so and propose fixing that item first (value null cancels it).',
    'Entry types and value shapes (dates are YYYY-MM-DD, weeks start on Monday):',
    ...CHAT_TYPES.map((t) => `- ${t}: ${SHAPES[t]}`),
    'To cancel an open block or sickness from "open", send {id: its id, type, value: null}.',
    `Today is ${DAYS[weekday(today)]} ${today}.`,
    `This week: ${wk(mon)}. Next week: ${wk(addDays(mon, 7))}.`,
    'Resolve weekday names to these dates ("Thursday" = the next one from today, unless the athlete says next week). Date ranges are inclusive: "Thursday to Saturday" = from Thursday\'s date to Saturday\'s date, never the day after.',
  ].join('\n');
}

export const RESPOND_TOOL = {
  name: 'respond',
  description: 'Answer the athlete and optionally propose plan changes for them to confirm.',
  input_schema: {
    type: 'object',
    properties: {
      reply: { type: 'string', description: `Plain text, at most ${LIMITS.reply} characters, no markdown` },
      proposals: {
        type: 'array', maxItems: LIMITS.proposals,
        items: {
          type: 'object', required: ['label', 'entries'],
          properties: {
            label: { type: 'string', description: 'Short button label, e.g. "Block Thu-Sat (travel)"' },
            detail: { type: 'string', description: 'One line: what changes' },
            entries: {
              type: 'array', maxItems: LIMITS.entries,
              items: { type: 'object', required: ['type', 'value'],
                properties: { id: { type: 'string', description: 'Only to delete an open entry' }, type: { type: 'string', enum: CHAT_TYPES }, value: { type: ['object', 'null'] } } },
            },
          },
        },
      },
      followup: { type: ['string', 'null'], description: 'Optional short question' },
    },
    required: ['reply'],
  },
};

// ── context (from the engine's view model; cached per build) ──
function readOutput(d, name) {
  const o = d.db.one('SELECT chunks FROM outputs WHERE name=?', name);
  if (!o) return null;
  const dec = new TextDecoder();
  let s = '';
  for (let i = 0; i < o.chunks; i++) s += dec.decode(new Uint8Array(d.db.one('SELECT data FROM output_chunks WHERE name=? AND idx=?', name, i).data), { stream: true });
  return s;
}
/** Engine view model for `today` from the latest stored coach.json (no rebuild, no export). {M, c} or null. */
export function loadModel(d, today) {
  try {
    const text = readOutput(d, 'coach.json');
    if (!text) return null;
    const c = JSON.parse(text);
    return { M: CoachEngine.model(c, today), c };
  } catch (e) { console.warn('coach chat: model unavailable', String(e && e.message || e)); return null; }
}
/** Open blocks / sickness from the feedback list the engine already holds (newest entry per id wins). */
function openItems(c, today) {
  const byId = new Map();
  for (const e of (c && c.feedback) || []) if (e && e.id) byId.set(e.id, e);
  const all = [...byId.values()], out = [];
  for (const e of all) if (e.type === 'block' && e.value !== null && e.to >= today) out.push({ id: e.id, type: 'block', from: e.from, to: e.to, reason: e.reason });
  const last = (t) => all.filter((e) => e.type === t && e.value !== null && e.date).sort((a, b) => (a.date < b.date ? -1 : 1)).pop();
  const sick = last('sick'), well = last('well');
  if (sick && sick.date >= addDays(today, -21) && !(well && well.date >= sick.date)) out.push({ id: sick.id, type: 'sick', since: sick.date, kind: sick.value });
  return out;
}
/** Small context object for the prompt: readiness + 3 numbers, this week, next 2 weeks, last 3 activities, open items. */
export function contextFrom(M, c, today) {
  const ctx = { today };
  if (M) {
    const rd = M.readiness || {}, g = M.glance || {}, w = g.week || {}, f = g.form || {};
    ctx.status = { readiness: rd.score != null ? `${rd.score}/100` : (rd.label || null), form: f.zone ? `${f.zone} (TSB ${f.tsb})` : null,
      week_load: w.target ? `${w.done}/${w.target} TSS, key sessions ${w.keyDone}/${w.keyPlanned}` : null };
    ctx.week = ((M.plan && M.plan.days) || []).filter((x) => x.sess || (x.done && x.done.length)).slice(0, 7).map((x) => ({
      date: x.date, day: x.weekday, session: x.sess ? clip(x.sess.name, 40) : null, min: x.sess ? x.sess.minutes : null,
      status: x.done && x.done.length ? 'done' : x.compliance && x.compliance.status === 'missed' ? 'missed' : x.isPast ? 'none' : 'planned',
      // B116: what was really done (a run in a cycling week is a run) and what the day had planned
      ...(x.done && x.done.length ? { done: clip(x.done.map((a) => `${a.type}, ${a.dur}`).join('; '), 80) } : {}),
      ...(x.done && x.done.length && x.planned ? { was_planned: clip(x.planned.name, 40) } : {}) }));
    // The whole season horizon (about 12 weeks), so questions about Christmas or a race weeks ahead can be answered.
    const S = M.season || {};
    ctx.season = {
      race: S.race ? clip([S.race.name, S.race.date, S.race.priority].filter(Boolean).join(' · '), 80) : null,
      notes: (S.notes || []).slice(0, 2).map((n) => clip(n, 120)),
      weeks: (S.weeks || []).filter((x) => x.monday >= mondayOf(today)).slice(0, 12).map((x) => ({
        monday: x.monday, plan: clip(x.short, 60), type: x.typeLabel || x.weekType || null,
        key: (x.keySessions || []).map((k) => clip(k.name || k.label || k, 30)).slice(0, 3),
        ...(x.userAdjusted && x.userAdjusted.blockedDays ? { blocked_days: x.userAdjusted.blockedDays } : {}),
        ...(x.race ? { race: clip(x.race.name || 'race', 30) } : {}),
        ...(x.reason ? { why: clip(x.reason, 110) } : {}) })),
    };
  }
  const acts = ((c && c.activities) || []).slice(-3).reverse();
  const fb = (c && c.feedback) || [];
  ctx.recent = acts.map((a) => {
    const r = fb.filter((e) => e.type === 'rpe' && e.activity === a.id && e.value !== null).pop();
    const fe = fb.filter((e) => e.type === 'feel' && e.date === a.date && e.value !== null).pop();
    return { id: a.id, date: a.date, type: a.sport_type, min: Math.round((a.mt || 0) / 60), tss: a.tss != null ? Math.round(a.tss) : null,
      ...(r ? { rpe: r.value } : {}), ...(fe ? { feel: fe.value } : {}) };
  });
  ctx.open = openItems(c, today);
  return ctx;
}
function cachedContext(d, today) {
  const lb = d.kvGet('last_build');
  const key = `${lb ? lb.at : ''}|${today}`;
  const hit = d.kvGet('chat_ctx');
  if (hit && hit.key === key) return hit.ctx;
  const m = loadModel(d, today);
  const ctx = contextFrom(m && m.M, m && m.c, today);
  d.kvPut('chat_ctx', { key, ctx });
  return ctx;
}

// ── usage (cost monitoring) ──
/** Per month (newest first, up to `months`) and model: coach answers, tokens in/out and the estimated cost in USD at list prices. */
export function coachUsage(d, months = 3) {
  const rows = d.db.all(`SELECT substr(at,1,7) AS month, COALESCE(model,'unknown') AS model, COUNT(*) AS replies,
      COALESCE(SUM(tokens_in),0) AS tokens_in, COALESCE(SUM(tokens_out),0) AS tokens_out
    FROM coach_chat WHERE role='coach' GROUP BY month, model ORDER BY month DESC, model`);
  const out = [];
  for (const r of rows) {
    let m = out.find((x) => x.month === r.month);
    if (!m) { if (out.length >= months) break; m = { month: r.month, replies: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0, models: [] }; out.push(m); }
    const k = priceKey(r.model), cost = k ? (r.tokens_in * PRICES[k][0] + r.tokens_out * PRICES[k][1]) / 1e6 : null;
    m.models.push({ model: r.model, replies: r.replies, tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_usd: cost == null ? null : +cost.toFixed(4) });
    m.replies += r.replies; m.tokens_in += r.tokens_in; m.tokens_out += r.tokens_out; m.cost_usd = +(m.cost_usd + (cost || 0)).toFixed(4);
  }
  const athleteMsgs = d.db.one("SELECT COUNT(*) AS n FROM coach_chat WHERE role='athlete' AND at >= ?", new Date(Date.now() - 30 * 86400e3).toISOString()).n;
  return { ok: true, model: d.env.COACH_MODEL || DEFAULT_MODEL, messages_30d: athleteMsgs, months: out, last_error: d.kvGet('chat_last_error') || null,
    note: 'cost = estimate at list prices; retention 90 days' };
}

// ── model call ──
/** Request body. Sonnet / Opus 5.5 reject forced tool use (400) and think adaptively by default: tool_choice auto +
 *  the prompt's "use the respond tool", low effort for a quick reply, room for the thinking in max_tokens. */
export function requestBody(model, system, messages, tool = RESPOND_TOOL) {
  const b = { model, max_tokens: LIMITS.maxTokens, system, messages, tools: [tool], tool_choice: { type: 'auto' } };
  if (/^claude-(sonnet|opus)-5-5/.test(model)) b.output_config = { effort: 'low' };
  return b;
}
const lastError = (d, status, text) => { try { d.kvPut('chat_last_error', { at: new Date().toISOString(), status, text: clip(text, 300) }); } catch { /* best effort */ } };

export async function callModel(d, system, messages, sleepImpl = sleep, tool = RESPOND_TOOL) {
  const body = JSON.stringify(requestBody(d.env.COACH_MODEL || DEFAULT_MODEL, system, messages, tool));
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await globalThis.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body, signal: AbortSignal.timeout(LIMITS.timeoutMs),
        headers: { 'content-type': 'application/json', 'x-api-key': d.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' } });
    } catch (e) { console.warn('coach chat: request failed', String(e && e.name || e)); lastError(d, 0, String(e && e.name || e)); return null; }
    if (r.status === 529 && attempt === 0) { await sleepImpl(800); continue; }     // overloaded: one retry
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.warn('coach chat: model answered', r.status, clip(t, 300)); lastError(d, r.status, t); return null;
    }
    const j = await r.json().catch(() => null);
    const content = (j && Array.isArray(j.content)) ? j.content : [];
    const tu = content.find((b) => b.type === 'tool_use' && b.name === tool.name);
    // tool_choice auto: a plain text answer (no tool call) is still a reply, just without proposals
    const text = content.filter((b) => b.type === 'text').map((b) => b.text || '').join(' ').trim();
    const input = tu && tu.input && typeof tu.input === 'object' ? tu.input : text && tool === RESPOND_TOOL ? { reply: text, proposals: [] } : null;
    if (!input) { lastError(d, r.status, `no reply (stop_reason ${j && j.stop_reason})`); return null; }
    const u = j.usage || {};
    return { input, model: String(j.model || d.env.COACH_MODEL || DEFAULT_MODEL),
      tokens_in: Math.max(0, Number(u.input_tokens) || 0), tokens_out: Math.max(0, Number(u.output_tokens) || 0) };
  }
  return null;
}

// ── validation ──
function cleanReply(s) {
  let t = clip(String(s ?? '').replace(/[*_`#>]+/g, ''), 2000);
  if (t.length > LIMITS.reply) { const cut = t.slice(0, LIMITS.reply), i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! ')); t = i > 150 ? cut.slice(0, i + 1) : cut.slice(0, LIMITS.reply - 1).trimEnd() + '…'; }
  return t;
}
/** One model entry → {id, type, value} in the contract shape (value = the cleaned row without id/type/created), or null. */
export function cleanEntry(raw, { clean, today, idBase, n, existing, now }) {
  if (!raw || typeof raw !== 'object' || !CHAT_TYPES.includes(raw.type)) return null;
  if (raw.value === null) {                                // delete: only an existing entry of that type
    const id = String(raw.id ?? '').replace(/[^\w-]/g, '');
    const row = id && existing(id);
    return row && row.type === raw.type ? { id, type: raw.type, value: null } : null;
  }
  if (!raw.value || typeof raw.value !== 'object' || Array.isArray(raw.value)) return null;
  const id = `${raw.type}-${idBase}-${n}`;
  const row = clean({ ...raw.value, id, type: raw.type, created: now.toISOString() });
  if (!row || (NEED[raw.type] && !NEED[raw.type](row))) return null;
  for (const k of ['date', 'from', 'to', 'monday']) if (row[k] && (row[k] < addDays(today, -35) || row[k] > addDays(today, 400))) return null;   // a typo year must not land in the plan
  const { id: _i, type: _t, created: _c, ...value } = row;
  return { id, type: raw.type, value };
}
export function validateResponse(input, deps) {
  const reply = cleanReply(input.reply);
  if (!reply) return null;
  const proposals = [];
  for (const p of Array.isArray(input.proposals) ? input.proposals.slice(0, 10) : []) {
    if (proposals.length >= LIMITS.proposals) break;
    if (!p || typeof p !== 'object' || !Array.isArray(p.entries) || !p.entries.length || p.entries.length > LIMITS.entries) continue;
    const label = clip(p.label, 60);
    const entries = p.entries.map((e, i) => cleanEntry(e, { ...deps, n: `${proposals.length + 1}${i}` }));
    if (!label || entries.some((e) => !e)) continue;       // one bad entry drops the whole proposal
    proposals.push({ id: `p${proposals.length + 1}`, label, detail: clip(p.detail, 140), entries });
  }
  const followup = typeof input.followup === 'string' && clip(input.followup, 160) ? clip(input.followup, 160) : null;
  return { reply, proposals, followup };
}

// ── storage ──
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
export function reviewText(rv) {   // plain text of a review (card fallback, and the turn the model sees later)
  const l = (t, a) => (a && a.length ? [`${t}: ${a.join('; ')}`] : []);
  return [rv.headline, ...l('Went well', rv.what_went_well), ...l('Watch', rv.watch), ...l('Next week', rv.next_week)].join('\n');
}
function history(d, limit) {
  const rows = d.db.all('SELECT msg_id, at, role, text, proposals, applied, kind FROM coach_chat ORDER BY at DESC, rowid DESC LIMIT ?', limit).reverse();
  return rows.map((r) => {
    const o = { msg_id: r.msg_id, at: r.at, role: r.role, text: r.text };
    if (r.kind === 'review') { const rv = parse(r.text); if (rv) { o.kind = 'review'; o.review = rv; o.text = reviewText(rv); } }
    const p = parse(r.proposals), a = parse(r.applied);
    if (p && p.length) o.proposals = p;
    if (a && a.length) o.applied = a;
    return o;
  });
}
export function insertTurn(d, now, today, row) {
  d.db.run('INSERT INTO coach_chat (msg_id, at, day, role, text, proposals, applied, tokens_in, tokens_out, model, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    row.msg_id, row.at, today, row.role, row.text, row.proposals ? JSON.stringify(row.proposals) : null, null, row.tokens_in ?? null, row.tokens_out ?? null, row.model ?? null, row.kind ?? null);
}
export const prune = (d, now) => d.db.run('DELETE FROM coach_chat WHERE at < ?', new Date(now.getTime() - LIMITS.keepDays * 86400e3).toISOString());

// ── routes ──
/** `deps`: {cleanFeedback}. Called by AthleteDO.fetch for /ingest/coach_chat and /ingest/coach_chat_apply. */
export async function coachChatRoute(d, request, url, deps, now = new Date()) {
  const apply = url.pathname.endsWith('_apply');
  if (!apply && request.method === 'GET') {
    const n = Number(url.searchParams.get('limit'));
    return json({ ok: true, messages: history(d, Number.isFinite(n) && n >= 1 ? Math.min(100, Math.trunc(n)) : 30) });
  }
  if (!apply && request.method === 'DELETE') { d.db.run('DELETE FROM coach_chat'); d.kvDel('chat_ctx'); return json({ ok: true }); }
  if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'expected JSON' }, 400);
  return apply ? applyProposals(d, body, deps, now) : message(d, body, deps, now);
}

async function message(d, body, deps, now) {
  const text = typeof body.message === 'string' ? body.message.trim() : '';
  if (!text || text.length > 1000) return json({ ok: false, error: 'message must be 1-1000 characters' }, 400);
  if ((d.env.COACH_CHAT || 'off') !== 'on' || !d.env.ANTHROPIC_API_KEY) return json({ ok: false, error: 'chat_off' });
  // B106: no call to Anthropic without the athlete's current consent (the owner's pre-existing use is logged once as "legacy")
  if (!aiConsentOk(d, now)) return json({ ok: false, error: 'consent_required', message: 'Please agree to sharing your training summary with Claude (Anthropic) first.' }, 428);
  const tz = d.env.TIMEZONE || 'Europe/Berlin', today = localDate(now, tz);
  const cap = Number(d.env.COACH_MONTHLY_TOKENS) || LIMITS.monthlyTokens;
  const sentToday = d.db.one("SELECT COUNT(*) AS n FROM coach_chat WHERE role='athlete' AND day=?", today).n;
  const month = d.db.one("SELECT COALESCE(SUM(COALESCE(tokens_in,0) + COALESCE(tokens_out,0)), 0) AS n FROM coach_chat WHERE role='coach' AND substr(at,1,7)=?", now.toISOString().slice(0, 7)).n;
  if (sentToday >= LIMITS.dailyMessages || month >= cap) return json({ ok: false, error: 'limit' });

  const ctx = cachedContext(d, today);
  const c = body.context && typeof body.context === 'object' ? body.context : {};
  const screen = [['screen', ['coach', 'plan'].includes(c.tab) ? c.tab : null], ['week', iso(c.week)], ['date', iso(c.date)]].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ');
  const turns = history(d, 6).map((m) => ({ role: m.role === 'athlete' ? 'user' : 'assistant', content: m.text }));
  while (turns.length && turns[0].role !== 'user') turns.shift();
  const messages = [...turns, { role: 'user', content: `Context: ${JSON.stringify(ctx)}\n${screen ? `The athlete is looking at: ${screen}.\n` : ''}${body.voice ? 'Dictated, so expect speech-to-text slips.\n' : ''}Message: ${text}` }];
  const r = await callModel(d, systemPrompt(today), messages, d.chatSleep);
  const idBase = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  const existing = (id) => { const x = d.db.one('SELECT type FROM coach_feedback WHERE id=?', id); return x ? { type: x.type } : null; };
  const v = r && validateResponse(r.input, { clean: deps.cleanFeedback, today, idBase, existing, now });
  if (!v) return json({ ok: false, error: 'unavailable' });

  const at = now.toISOString(), msg_id = `m-${idBase}`;
  d.ctx.storage.transactionSync(() => {
    insertTurn(d, now, today, { msg_id: `${msg_id}a`, at, role: 'athlete', text });
    insertTurn(d, now, today, { msg_id, at: new Date(now.getTime() + 1).toISOString(), role: 'coach', text: v.reply, proposals: v.proposals, tokens_in: r.tokens_in, tokens_out: r.tokens_out, model: r.model });
    prune(d, now);
  });
  return json({ ok: true, msg_id, reply: v.reply, proposals: v.proposals, followup: v.followup });
}

/** Mondays of the weeks an entry touches (long_day and note touch none). */
function affectedMondays(rows) {
  const s = new Set();
  for (const e of rows) {
    if (e.value === null) continue;
    if (e.type === 'block') for (let x = e.from; x <= e.to; x = addDays(x, 7)) { s.add(mondayOf(x)); if (mondayOf(addDays(x, 7)) > mondayOf(e.to)) { s.add(mondayOf(e.to)); break; } }
    else if (e.type === 'move') { s.add(mondayOf(e.from)); s.add(mondayOf(e.to)); }
    else if (e.type === 'skip') s.add(mondayOf(e.date));
    else if (e.monday) s.add(mondayOf(e.monday));
  }
  return [...s].sort();
}

async function applyProposals(d, body, deps, now) {
  const row = typeof body.msg_id === 'string' ? d.db.one("SELECT proposals, applied FROM coach_chat WHERE msg_id=? AND role='coach'", body.msg_id) : null;
  const proposals = row && parse(row.proposals);
  if (!proposals) return json({ ok: false, error: 'unknown msg_id' }, 404);
  const done = parse(row.applied) || [];
  const want = (Array.isArray(body.proposal_ids) ? body.proposal_ids : []).filter((id) => typeof id === 'string');
  const todo = proposals.filter((p) => want.includes(p.id) && !done.includes(p.id));     // re-applying is a no-op
  if (!todo.length) return json({ ok: true, applied: done, note: null });
  const rows = [];
  for (const p of todo) for (const e of p.entries) {
    const r = deps.cleanFeedback(e.value === null ? { id: e.id, type: e.type, value: null, created: now.toISOString() }
      : { ...e.value, id: e.id, type: e.type, created: now.toISOString() });
    if (r) rows.push(r);
  }
  if (!rows.length) return json({ ok: false, error: 'nothing valid to apply' }, 400);
  await d.storeFeedback(rows);
  const applied = [...done, ...todo.map((p) => p.id)];
  d.db.run('UPDATE coach_chat SET applied=? WHERE msg_id=?', JSON.stringify(applied), body.msg_id);

  let note = null;                                       // rebuild now (the scheduled one then finds nothing to change) to read the engine's note
  const mondays = affectedMondays(rows);
  if (mondays.length) {
    try {
      await d.rebuild({ now });
      const today = localDate(now, d.env.TIMEZONE || 'Europe/Berlin'), m = loadModel(d, today);
      d.kvPut('chat_ctx', { key: `${(d.kvGet('last_build') || {}).at || ''}|${today}`, ctx: contextFrom(m && m.M, m && m.c, today) });
      const w = m && m.M.season && m.M.season.weeks.find((x) => mondays.includes(x.monday));
      if (w) note = clip(`Week of ${w.label}: ${w.short}. ${w.reason}`, 280);
    } catch (e) { console.warn('coach chat: rebuild after apply failed', String(e && e.message || e)); }
  }
  return json({ ok: true, applied, note });
}
