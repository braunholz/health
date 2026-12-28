// Weekly review (B21): on Monday morning (first hourly cron run after 06:00 local) the coach writes a short review of last week
// and the coming one, stored as a coach_chat row with kind 'review' (text = its JSON) so it shows in the chat history. Its proposals
// work with the normal apply route. Contract: cloud/README.md §Coach chat, "Weekly review". Runs inside the athlete DO.
import { aiConsentOk } from './consent.js';
import { addDays, localDate, weekday } from './util.js';
import CoachEngine from '../assets/coach_engine.mjs';
import { CHAT_TYPES, SHAPES, LIMITS, RESPOND_TOOL, callModel, loadModel, contextFrom, validateResponse, insertTurn, prune, clip, mondayOf } from './coach_chat.js';

export const REVIEW_LIMITS = { headline: 80, well: 2, watch: 2, next: 3, proposals: 2, item: 120 };
const REVIEW_HOUR = 6;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const REVIEW_TOOL = {
  name: 'review',
  description: 'Write the athlete\'s weekly review and optionally propose plan changes for them to confirm.',
  input_schema: {
    type: 'object', required: ['headline'],
    properties: {
      headline: { type: 'string', description: `One plain sentence, at most ${REVIEW_LIMITS.headline} characters` },
      what_went_well: { type: 'array', maxItems: REVIEW_LIMITS.well, items: { type: 'string' }, description: 'Up to 2 short items' },
      watch: { type: 'array', maxItems: REVIEW_LIMITS.watch, items: { type: 'string' }, description: 'Up to 2 short items (what to keep an eye on)' },
      next_week: { type: 'array', maxItems: REVIEW_LIMITS.next, items: { type: 'string' }, description: 'Up to 3 short items for the coming week' },
      proposals: { ...RESPOND_TOOL.input_schema.properties.proposals, maxItems: REVIEW_LIMITS.proposals },
    },
  },
};

export function reviewPrompt(today) {
  return [
    'You are the athlete\'s endurance coach inside the Pacivo app. Write the weekly review, once, on Monday morning. Plain words, friendly, direct, like a human coach. No markdown, no emoji.',
    `Use the review tool. headline: one sentence, at most ${REVIEW_LIMITS.headline} characters. what_went_well: at most 2 short items. watch: at most 2 short items. next_week: at most 3 short items. Every item is one short sentence, at most ${REVIEW_LIMITS.item} characters.`,
    'Use only the context and never invent data; leave a list empty when there is nothing true to say. Compare planned and done sessions, key sessions hit or missed, TSS against the target, sleep and readiness trend, the athlete\'s notes, feel and RPE. No medical diagnosis; with illness or pain suggest rest and a doctor if it persists. Never promise results.',
    `Propose at most ${REVIEW_LIMITS.proposals} plan changes only when the data clearly calls for one (nothing changes without the athlete's tap); otherwise none. Entry types and value shapes (dates YYYY-MM-DD, weeks start on Monday):`,
    ...CHAT_TYPES.map((t) => `- ${t}: ${SHAPES[t]}`),
    'To cancel an open block or sickness from "open", send {id: its id, type, value: null}.',
    `Today is ${DAYS[weekday(today)]} ${today}. Reply in the language of the athlete's notes if there are any, else English.`,
  ].join('\n');
}

const avg = (a) => { const v = a.filter((x) => typeof x === 'number'); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/** Review context: last week's days (planned vs done), week totals, sleep / HRV / RHR trend, athlete's notes; plus the coming week.
 *  Returns {ctx, hasData} or null when no model is stored. */
export function reviewContext(d, today) {
  const cur = loadModel(d, today);
  if (!cur) return null;
  const lastMon = addDays(mondayOf(today), -7), lastSun = addDays(lastMon, 6);
  const c = cur.c, inWeek = (x) => x >= lastMon && x <= lastSun;
  let L = null;
  try { L = CoachEngine.model(c, lastSun); } catch { /* the week is then built from the activities alone */ }
  const acts = (c.activities || []).filter((a) => inWeek(a.date));
  const planDays = L && L.plan && L.plan.days ? L.plan.days.filter((x) => inWeek(x.date)) : [];
  const days = DAYS.map((n, i) => {
    const date = addDays(lastMon, i), pd = planDays.find((x) => x.date === date), done = acts.filter((a) => a.date === date);
    return { date, day: n, planned: pd && pd.sess ? { name: clip(pd.sess.name, 40), min: pd.sess.minutes, key: !!pd.sess.key } : null,
      done: done.map((a) => ({ type: a.sport_type, min: Math.round((a.mt || 0) / 60), tss: a.tss != null ? Math.round(a.tss) : null })),
      ...(pd && pd.compliance && pd.compliance.status ? { status: pd.compliance.status } : {}) };
  });
  const gw = (L && L.glance && L.glance.week) || {};
  const h = (c.health || []), hw = h.filter((x) => inWeek(x.date)), hp = h.filter((x) => x.date >= addDays(lastMon, -7) && x.date < lastMon);
  const trend = (k) => ({ week: r1(avg(hw.map((x) => x[k]))), before: r1(avg(hp.map((x) => x[k]))) });
  const fb = new Map();
  for (const e of c.feedback || []) if (e && e.id) fb.set(e.id, e);
  const rows = [...fb.values()].filter((e) => e.value !== null);
  const actDate = new Map((c.activities || []).map((a) => [a.id, a.date])), actSport = new Map((c.activities || []).map((a) => [a.id, a.sport_type]));
  const athlete = {
    feel: rows.filter((e) => e.type === 'feel' && inWeek(e.date)).map((e) => ({ date: e.date, value: e.value, ...(e.tags ? { tags: e.tags } : {}) })),
    rpe: rows.filter((e) => e.type === 'rpe' && inWeek(actDate.get(e.activity) || '')).map((e) => ({ date: actDate.get(e.activity), sport: actSport.get(e.activity), value: e.value })),   // B117: ordinary runs are rated too
    notes: rows.filter((e) => e.type === 'note' && inWeek(e.date)).map((e) => ({ date: e.date, text: clip(e.text, 280) })),
  };
  const next = contextFrom(cur.M, c, today);
  const ctx = {
    today, last_week: { monday: lastMon, days,
      totals: { tss_done: gw.done ?? null, tss_target: gw.target ?? null, key_done: gw.keyDone ?? null, key_planned: gw.keyPlanned ?? null,
        sessions: acts.length, minutes: acts.reduce((s, a) => s + Math.round((a.mt || 0) / 60), 0) },
      sleep_h: trend('sleep'), hrv_ms: trend('hrv'), rest_hr: trend('rhr'), athlete },
    now: { status: next.status, open: next.open }, coming_week: { days: next.week, season: next.season && { race: next.season.race, weeks: next.season.weeks.slice(0, 2) } },
  };
  return { ctx, hasData: acts.length > 0 || hw.length > 0 || athlete.feel.length + athlete.rpe.length + athlete.notes.length > 0 };
}

/** Local hour (0-23) in the time zone. */
const localHour = (now, tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));

/** Cron entry: Monday, first run after 06:00 local, once per week. `force` (admin) skips the Monday / once-per-week checks only.
 *  Returns {status} (stored | skipped:<why> | unavailable); never throws. */
export async function weeklyReview(d, deps, now = new Date(), { force = false } = {}) {
  try {
    if ((d.env.COACH_CHAT || 'off') !== 'on' || !d.env.ANTHROPIC_API_KEY) return { status: 'skipped:chat_off' };
    if (!aiConsentOk(d, now)) return { status: 'skipped:no_consent' };     // B106: the same consent as the chat
    const tz = d.env.TIMEZONE || 'Europe/Berlin', today = localDate(now, tz), monday = mondayOf(today);
    if (!force) {
      if (weekday(today) !== 0 || localHour(now, tz) < REVIEW_HOUR) return { status: 'skipped:not_monday_morning' };
      if (d.kvGet('review_week') === monday) return { status: 'skipped:done_this_week' };
    }
    const mark = () => { if (!force) d.kvPut('review_week', monday); };          // a skip is final for the week; a failed model call retries next hour
    const cap = Number(d.env.COACH_MONTHLY_TOKENS) || LIMITS.monthlyTokens;
    const month = d.db.one("SELECT COALESCE(SUM(COALESCE(tokens_in,0) + COALESCE(tokens_out,0)), 0) AS n FROM coach_chat WHERE role='coach' AND substr(at,1,7)=?", now.toISOString().slice(0, 7)).n;
    if (month >= cap) { mark(); return { status: 'skipped:limit' }; }
    const rc = reviewContext(d, today);
    if (!rc || !rc.hasData) { mark(); return { status: 'skipped:no_data' }; }

    const r = await callModel(d, reviewPrompt(today), [{ role: 'user', content: `Context: ${JSON.stringify(rc.ctx)}\nWrite the review of last week (${rc.ctx.last_week.monday}) and the coming week.` }], d.chatSleep, REVIEW_TOOL);
    if (!r) return { status: 'unavailable' };
    const i = r.input, list = (a, n) => (Array.isArray(a) ? a : []).map((x) => clip(typeof x === 'string' ? x : '', REVIEW_LIMITS.item)).filter(Boolean).slice(0, n);
    const headline = clip(i.headline, REVIEW_LIMITS.headline);
    if (!headline) return { status: 'unavailable' };
    const idBase = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    const existing = (id) => { const x = d.db.one('SELECT type FROM coach_feedback WHERE id=?', id); return x ? { type: x.type } : null; };
    const v = validateResponse({ reply: headline, proposals: Array.isArray(i.proposals) ? i.proposals.slice(0, REVIEW_LIMITS.proposals) : [] }, { clean: deps.cleanFeedback, today, idBase, existing, now });
    const review = { headline, what_went_well: list(i.what_went_well, REVIEW_LIMITS.well), watch: list(i.watch, REVIEW_LIMITS.watch), next_week: list(i.next_week, REVIEW_LIMITS.next), week: rc.ctx.last_week.monday };
    const msg_id = `r-${idBase}`;
    d.ctx.storage.transactionSync(() => {
      insertTurn(d, now, today, { msg_id, at: now.toISOString(), role: 'coach', text: JSON.stringify(review), kind: 'review', proposals: v ? v.proposals : [], tokens_in: r.tokens_in, tokens_out: r.tokens_out, model: r.model });
      prune(d, now);
    });
    mark();
    return { status: 'stored', msg_id, proposals: v ? v.proposals.length : 0 };
  } catch (e) { console.warn('weekly review failed', String(e && e.message || e)); return { status: 'unavailable' }; }
}
