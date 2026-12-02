// Port of vo2max.py: weekly VO2max from best 5-min power / body weight, merged with Apple Watch.
import { addDays, bisectLeft, bisectRight, maxBy, mean, median, pyRound, weekday } from '../util.js';
import { BIKE, BIKE_PH } from './load_model.js';

const WINDOW = 90, MIN_PAIRS = 4;

export function estimate(p5, kg) {
  const wkg = p5 / kg;
  return pyRound(((10.8 * wkg + 7) + (8.87 * wkg + 16.6)) / 2, 1);
}

export function computeVo2max(db, today, envWeight = null) {
  let efforts = [];
  if (db.hasTable('power_efforts')) {
    efforts = db.all(`
      SELECT substr(a.start_date_local,1,10) AS d, pe.watts AS w, a.name AS name, a.id AS id
      FROM power_efforts pe JOIN activities a ON a.id = pe.activity_id
      WHERE pe.duration = 300 AND pe.watts > 0 AND a.sport_type IN (${BIKE_PH})
        AND json_extract(a.raw_json, '$.device_watts') = 1
      ORDER BY 1`, ...BIKE).map((r) => [r.d, r.w, r.name, r.id]);
  }
  let weights = [], apple = [];
  if (db.hasTable('health_metrics')) {
    const cols = db.columns('health_metrics');
    if (cols.has('weight_kg')) weights = db.all('SELECT date, weight_kg FROM health_metrics WHERE weight_kg BETWEEN 30 AND 200 ORDER BY date').map((r) => [r.date, r.weight_kg]);
    if (cols.has('vo2max')) apple = db.all('SELECT date, vo2max FROM health_metrics WHERE vo2max BETWEEN 15 AND 95 ORDER BY date').map((r) => [r.date, r.vo2max]);
  }
  let stravaKg = null;
  const row = db.hasTable('config') ? db.one("SELECT value FROM config WHERE key = 'strava_weight'") : null;
  if (row) { try { const v = Number(JSON.parse(row.value).kg); stravaKg = Number.isFinite(v) ? v : null; } catch { stravaKg = null; } }

  const wdates = weights.map((w) => w[0]);
  const weightAt = (iso) => {
    if (weights.length) {
      const lo = addDays(iso, -60);
      const i = bisectLeft(wdates, lo), j = bisectRight(wdates, iso);
      if (j > i) return [median(weights.slice(i, j).map((w) => w[1])), 'health'];
      const k = bisectRight(wdates, iso);
      return [k ? weights[k - 1][1] : weights[0][1], 'health'];
    }
    if (stravaKg) return [stravaKg, 'strava'];
    if (envWeight) return [envWeight, 'settings'];
    return [null, null];
  };

  const edates = efforts.map((e) => e[0]);
  const adates = apple.map((a) => a[0]);
  if (!efforts.length && !apple.length) return { weeks: [], latest: null };
  const first = [...edates.slice(0, 1), ...adates.slice(0, 1)].sort()[0];
  let mon = addDays(first, -weekday(first));
  let weeks = [];
  while (mon <= today) {
    const end = addDays(mon, 6) < today ? addDays(mon, 6) : today;
    const lo = addDays(end, -(WINDOW - 1));
    const i = bisectLeft(edates, lo), j = bisectRight(edates, end);
    const best = j > i ? maxBy(efforts.slice(i, j), (e) => e[1]) : null;
    const [kg] = weightAt(end);
    const cyc = best && kg ? estimate(best[1], kg) : null;
    const ai = bisectLeft(adates, mon), aj = bisectRight(adates, end);
    let ap;
    if (aj > ai) ap = pyRound(mean(apple.slice(ai, aj).map((a) => a[1])), 1);
    else {
      const k = bisectRight(adates, end);
      ap = k && adates[k - 1] >= addDays(end, -30) ? apple[k - 1][1] : null;
    }
    weeks.push({ mon, cyc, apple: ap, p5: best ? pyRound(best[1]) : null, effort: best ? best[0] : null,
      kg: kg ? pyRound(kg, 1) : null });
    mon = addDays(mon, 7);
  }
  const pairs = weeks.filter((w) => w.cyc != null && w.apple != null).map((w) => w.cyc - w.apple).slice(-52);
  const offset = pairs.length >= MIN_PAIRS ? pyRound(median(pairs), 1) : null;
  for (const w of weeks) {
    w.apple_cal = w.apple != null && offset != null ? pyRound(w.apple + offset, 1) : null;
    if (w.cyc != null) { w.merged = w.cyc; w.src = 'cycling'; }
    else if (w.apple_cal != null) { w.merged = w.apple_cal; w.src = 'apple'; }
    else if (w.apple != null && !pairs.length) { w.merged = w.apple; w.src = 'apple_raw'; }
    else { w.merged = null; w.src = null; }
  }
  weeks = weeks.filter((w) => ['cyc', 'apple', 'merged', 'p5'].some((k) => w[k] != null));
  const cur = weeks.length ? weeks[weeks.length - 1] : null;
  const lastEff = efforts.length ? efforts[efforts.length - 1][0] : null;
  let bestNow = null;
  if (cur && cur.effort) bestNow = [...efforts].reverse().find((e) => e[0] === cur.effort) || null;
  const [kgNow, ksrcNow] = weightAt(today);
  const latest = {
    value: cur ? cur.merged : null, source: cur ? cur.src : null, week: cur ? cur.mon : null,
    cycling: cur ? cur.cyc : null, p5: cur ? cur.p5 : null,
    effort_date: bestNow ? bestNow[0] : null, effort_name: bestNow ? bestNow[2] : null,
    effort_id: bestNow ? bestNow[3] : null,
    apple: apple.length ? apple[apple.length - 1][1] : null,
    apple_date: apple.length ? apple[apple.length - 1][0] : null,
    offset, pairs: pairs.length,
    weight_kg: kgNow ? pyRound(kgNow, 1) : null, weight_source: ksrcNow,
    last_effort: lastEff, window_days: WINDOW,
  };
  return { weeks, latest };
}
