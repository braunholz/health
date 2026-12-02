// Port of workouts_lib.py: indoor workout library (Zwift, MyWhoosh) measured from your own rides,
// with links to whatsonzwift.com. The sitemap is fetched by the Durable Object (weekly) and passed in.
import { cmp, maxBy, mean, pyRound } from '../util.js';
import { mergeGroups, mergedWatts, partIds } from './merge.js';

export const SITEMAP_URL = 'https://whatsonzwift.com/sitemap.xml';
const PLATFORMS = [['Zwift - ', 'Zwift'], ['MyWhoosh - ', 'MyWhoosh'], ['MyWoosh - ', 'MyWhoosh']];
const SKIP = /^(Race:|Group Ride:|.*Meetup\b|.*\bRace\b|Watopia$|London$|Innsbruck$|Richmond$|France$|Makuri Islands$|Yorkshire$|New York$|Scotland$|Paris$|Bologna$|Crit City$)/i;
const SUFFIX = /\s+(on .+ )?in (Watopia|London|Innsbruck|Richmond|France|Makuri Islands|Yorkshire|New York|Scotland|Paris|Bologna|Crit City|Neokyo)$/;

export function workoutName(raw) {
  for (const [pre, plat] of PLATFORMS) {
    if (raw.startsWith(pre)) {
      let n = raw.slice(pre.length).replace(SUFFIX, '').trim();
      if (n.includes(' on ') && plat === 'Zwift') n = n.replace(/\s+on [^,]+$/, '');
      n = n.replace(/\s{2,}/g, ' ');
      return !n || SKIP.test(n) ? [null, null] : [n, plat];
    }
  }
  return [null, null];
}

function profile(watts, ftp, mt) {
  if (!watts || !watts.length || !ftp) return null;
  const w = watts.map((v) => v || 0);
  const n = w.length, k = 10;
  const cs = [0];
  for (const v of w) cs.push(cs[cs.length - 1] + v);
  const edges = [['rec', 0, 0.56], ['end', 0.56, 0.76], ['tempo', 0.76, 0.88], ['sst', 0.88, 0.95],
    ['thr', 0.95, 1.06], ['vo2', 1.06, 1.21], ['ana', 1.21, 99]];
  const mins = Object.fromEntries(edges.map(([nm]) => [nm, 0.0]));
  const scale = (mt || n) / n / 60;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n, i + k / 2), lo = Math.max(0, i - k / 2);
    const r = (cs[hi] - cs[lo]) / (hi - lo) / ftp;
    for (const [nm, a, b] of edges) if (a <= r && r < b) { mins[nm] += scale; break; }
  }
  const r30 = [];
  for (let i = 0; i < Math.max(1, n - 29); i++) {
    let s = 0;
    for (let q = i; q < Math.min(n, i + 30); q++) s += w[q];
    r30.push(s / 30);
  }
  const np = r30.length ? mean(r30.map((x) => x ** 4)) ** 0.25 : 0;
  const out = {};
  for (const [kk, v] of Object.entries(mins)) out[kk] = pyRound(v, 1);
  return [out, pyRound(np / ftp, 2)];
}

function code(m, IF) {
  const hi = m.vo2 + m.ana;
  if (hi >= 10) return ['VO2', pyRound(hi)];
  if (m.thr >= 20 || (m.thr + m.vo2 >= 22 && m.thr >= 10)) return ['THR', pyRound(m.thr + m.vo2)];
  if (m.sst + m.thr + m.vo2 >= 18 && m.vo2 >= 5 && m.thr >= 5) return ['THR', pyRound(m.sst + m.thr + m.vo2)];
  if (m.sst + m.thr >= 24) return ['SST', pyRound(m.sst + m.thr)];
  if (hi >= 1.5 && hi < 10 && IF < 0.80 && m.thr + m.sst < 12) return ['OPEN', pyRound(hi, 1)];
  if (IF < 0.62 && hi < 1) return ['REC', 0];
  if (IF < 0.80 && m.tempo + m.sst + m.thr < 15 && hi < 1.5) return ['END', 0];
  return [null, 0];
}

/** Parse sitemap XML → [[url, lastmod]] of workout pages. */
export function parseSitemap(xml) {
  const out = [];
  const re = /<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g;
  let m;
  while ((m = re.exec(xml))) {
    const u = m[1], lm = m[2] || '';
    if (u.includes('/workouts/') && u.replace(/\/+$/, '').split('/').length >= 6) out.push([u, lm]);
  }
  return out;
}

const c = (s) => s.toLowerCase().replaceAll('×', 'x').replaceAll('+', 'plus').replace(/[^a-z0-9]/g, '');
const lastSeg = (u) => u.replace(/\/+$/, '').split('/').slice(-1)[0];

export function wozLink(name, pages) {
  if (!pages || !pages.length) return null;
  const cn = c(name);
  const exact = pages.filter(([u]) => c(lastSeg(u)) === cn);
  if (exact.length) {
    const ok = exact.filter((x) => !x[0].includes('-to-burn'));
    return maxBy(ok.length ? ok : exact, (x) => x[1])[0];
  }
  const tail = pages.filter(([u]) => cn.length >= 8 && c(lastSeg(u)).endsWith(cn));
  if (tail.length) {
    const ok = tail.filter((x) => !x[0].includes('-to-burn'));
    return maxBy(ok.length ? ok : tail, (x) => x[1])[0];
  }
  const segs = name.split(/\s*[:|]\s*/).filter((x) => c(x));
  if (segs.length < 2) return null;
  const words = new Set((name.toLowerCase().match(/[a-z]+|\d{4}/g) || [])
    .filter((w) => w.length >= 4 && !['workout', 'zwift', 'group'].includes(w)));
  const num = name.match(/Workout\s*#?\s*(\d+)/);
  let best = null, score = 0;
  const titles = segs.slice(1).map((x, i) => [x, i]).sort((a, b) => (c(b[0]).length - c(a[0]).length) || (a[1] - b[1])).map((x) => x[0]);
  for (const title of titles) {
    const t = c(title);
    if (t.length < 6) continue;
    for (const [u] of pages) {
      const slug = u.replace(/\/+$/, '').split('/').slice(-1)[0];
      if (!c(slug).endsWith(t)) continue;
      if (num && !new RegExp(`^0?${num[1]}-`).test(slug)) continue;
      let sc = 0;
      for (const w of words) if (u.toLowerCase().includes(w) && !title.toLowerCase().includes(w)) sc++;
      if (sc > score || (sc === score && best && best.includes('-to-burn'))) { best = u; score = sc; }
    }
    if (best) break;
  }
  return score >= 1 ? best : null;
}

export function buildWorkouts(db, m, pages, since = '2023-01-01') {
  const lib = new Map();
  const groups = mergeGroups(db), parts = partIds(db, groups);
  for (const r0 of db.all(`
      SELECT a.id, a.name, substr(a.start_date_local,1,10) AS d, a.moving_time AS mt, s.watts_json
      FROM activities a JOIN activity_streams s ON s.activity_id = a.id
      WHERE a.sport_type = 'VirtualRide' AND a.start_date_local >= ? AND s.watts_json IS NOT NULL
        AND a.id NOT IN (SELECT activity_id FROM hidden_activities)
      ORDER BY a.start_date_local`, since)) {
    let r = r0, watts = null;
    if (parts.has(r.id)) continue;                  // folded into their parent below
    if (groups.has(r.id)) {                         // merged activity: one ride, joined stream
      watts = mergedWatts(db, r.id, groups);
      if (watts === null) continue;
      const ids = groups.get(r.id).map(([m]) => m);
      const mt = db.all(`SELECT moving_time FROM activities WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)
        .map((x) => x.moving_time).filter((x) => x).reduce((a, b) => a + b, 0);
      r = { ...r, mt };
    }
    const [name, plat] = workoutName(r.name || '');
    if (!name) continue;
    const ftp = m.ftp_at(r.d);
    let prof = null;
    try { prof = profile(watts || JSON.parse(r.watts_json), ftp, r.mt); } catch { prof = null; }
    if (!prof) continue;
    const [mins, IF] = prof;
    const [cd, work] = code(mins, IF);
    const key = plat + '\u0000' + name;
    if (!lib.has(key)) lib.set(key, []);
    const zones = {};
    for (const [kk, v] of Object.entries(mins)) if (v >= 1) zones[kk] = pyRound(v);
    lib.get(key).push({ code: cd, work, mins: pyRound((r.mt || 0) / 60), IF, d: r.d, id: r.id, zones });
  }
  const out = [];
  for (const [key, rides0] of lib) {
    const [plat, name] = key.split('\u0000');
    let rides = rides0;
    if (Math.max(...rides.map((x) => x.IF)) >= 0.75) rides = rides.filter((x) => x.IF >= 0.6);
    const codes = rides.filter((x) => x.code).map((x) => x.code);
    if (!codes.length) continue;
    const uniq = [...new Set(codes)];
    const best = maxBy(uniq, (k) => [codes.filter((x) => x === k).length,
      rides.filter((x) => x.code === k).map((x) => x.d).sort().slice(-1)[0]]);
    const ride = maxBy(rides.filter((x) => x.code === best), (x) => x.d);
    out.push({ name, platform: plat, count: rides.length, last: rides.map((x) => x.d).sort().slice(-1)[0],
      code: best, work: ride.work, mins: ride.mins, IF: ride.IF, id: ride.id, zones: ride.zones,
      url: plat === 'Zwift' ? wozLink(name, pages) : null });
  }
  return out.sort((a, b) => cmp(a.code, b.code) || (b.count - a.count));
}
