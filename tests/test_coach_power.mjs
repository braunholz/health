// Power tab (B77): CoachEngine.power() on synthetic power.json data only.
//   TZ=Europe/Berlin node tests/test_coach_power.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { durability, mmp, MMP_DURS, KJ_LEVELS, KJ_DURS } from '../cloud/src/model/power_mmp.js';

(0, eval)(fs.readFileSync(new URL('../coach_engine.js', import.meta.url), 'utf8'));
const E = globalThis.CoachEngine;
const TODAY = '2026-11-20';
const D = MMP_DURS;
const ompd = (t, cp, wp, pm, A) => { const p = wp / t * (1 - Math.exp(-t * (pm - cp) / wp)) + cp; return t > 1800 ? p - A * Math.log(t / 1800) : p; };
const pj = (acts, weight = { series: [['2025-01-01', 75]], fallback: null, source: 'health' }) =>
  ({ version: 1, generated: TODAY, durations: D, kj_levels: KJ_LEVELS, kj_durations: KJ_DURS, activities: acts, weight });
const ride = (id, date, p, extra = {}) => ({ id, date, name: `Synthetic ${id}`, sport: 'Ride', indoor: false, kj: 1500, mt: 7200, p, ...extra });
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
let n = 0;
const t = (name, fn) => { fn(); n++; };

t('known OmPD parameters are recovered from their own curve', () => {
  const cp = 260, wp = 21000, pm = 1100, A = 28;
  const R = E.power(pj([ride(1, add(TODAY, -10), D.map(d => Math.round(ompd(d, cp, wp, pm, A))))]), { today: TODAY, window: '90d', ftp: 250 });
  assert.ok(R.hasData && R.model, 'model');
  assert.ok(Math.abs(R.model.cp - cp) / cp < 0.03, `CP ${R.model.cp}`);
  assert.ok(Math.abs(R.model.wPrime - wp) / wp < 0.12, `W' ${R.model.wPrime}`);
  assert.ok(Math.abs(R.model.pmax - pm) / pm < 0.08, `Pmax ${R.model.pmax}`);
  assert.ok(Math.abs(R.model.ftp - ompd(3600, cp, wp, pm, A)) < 5, `mFTP ${R.model.ftp}`);
  assert.equal(R.model.confidence, 'medium');                           // one ride: high needs 6 rides in the window
  assert.ok(R.model.rmsePct < 1.5, `rmse ${R.model.rmsePct}`);
  assert.equal(R.ftp.current, 250);
  assert.equal(R.model.curve.length, D.length);
});

t('2-parameter CP: exact hyperbola over 2-20 min gives CP and W′ back', () => {
  const p = D.map(d => Math.round(300 + 18000 / d));
  const R = E.power(pj([ride(1, add(TODAY, -3), p)]), { today: TODAY });
  assert.ok(Math.abs(R.model.cp2.cp - 300) <= 2, `cp2 ${R.model.cp2.cp}`);
  assert.ok(Math.abs(R.model.cp2.wPrime - 18000) / 18000 < 0.03, `w' ${R.model.cp2.wPrime}`);
});

t('envelope fit: sub-maximal rides below the best do not drag the model down', () => {
  const cp = 240, wp = 18000, pm = 950, A = 25, top = D.map(d => Math.round(ompd(d, cp, wp, pm, A)));
  const easy = [2, 3, 4, 5].map(i => ride(10 + i, add(TODAY, -i * 5), top.map((w, j) => Math.round(w * (0.7 + 0.03 * ((i + j) % 4))))));
  const holes = top.map((w, j) => (j % 3 === 1 ? Math.round(w * 0.85) : w));   // the best ride is sub-maximal at some durations
  const R = E.power(pj([ride(1, add(TODAY, -2), holes), ...easy]), { today: TODAY });
  assert.ok(Math.abs(R.model.cp - cp) / cp < 0.04, `CP ${R.model.cp}`);
});

t('windows: 42 days, 90 days, year, custom, compare with all time and previous period', () => {
  const p = (k) => D.map(d => Math.round(k * ompd(d, 250, 20000, 1000, 25)));
  const acts = [ride(1, '2025-06-01', p(1.10)), ride(2, add(TODAY, -60), p(1.0)), ride(3, add(TODAY, -5), p(0.95))];
  const R42 = E.power(pj(acts), { today: TODAY, window: '42d' });
  assert.equal(R42.rides, 1);
  assert.equal(R42.curve[D.indexOf(300)].id, 3);
  assert.equal(R42.compare.key, 'all');
  assert.equal(R42.compareCurve[D.indexOf(300)].id, 1);
  const R90 = E.power(pj(acts), { today: TODAY, window: '90d', compare: 'prev' });
  assert.equal(R90.rides, 2);
  assert.equal(R90.curve[D.indexOf(300)].id, 2);
  assert.equal(R90.compare.to, add(R90.window.from, -1));
  assert.equal(E.power(pj(acts), { today: TODAY, window: 'year' }).rides, 2);
  assert.equal(E.power(pj(acts), { today: TODAY, window: 'lastyear' }).rides, 1);
  const RC = E.power(pj(acts), { today: TODAY, window: 'custom', from: '2025-05-01', to: '2025-07-01' });
  assert.equal(RC.rides, 1);
  assert.equal(E.power(pj(acts), { today: TODAY, window: 'all' }).compare, null);
  const RS = E.power(pj(acts), { today: TODAY, window: 'season' });
  assert.equal(RS.window.from, '2026-11-01');
});

t('sport filter: road, gravel, indoor', () => {
  const p = D.map(d => Math.round(ompd(d, 250, 20000, 1000, 25)));
  const acts = [ride(1, add(TODAY, -3), p), ride(2, add(TODAY, -4), p, { sport: 'GravelRide' }), ride(3, add(TODAY, -5), p, { sport: 'VirtualRide', indoor: true }),
    ride(4, add(TODAY, -6), p, { indoor: true })];
  assert.equal(E.power(pj(acts), { today: TODAY, sport: 'road' }).rides, 1);
  assert.equal(E.power(pj(acts), { today: TODAY, sport: 'gravel' }).rides, 1);
  assert.equal(E.power(pj(acts), { today: TODAY, sport: 'indoor' }).rides, 2);
  assert.equal(E.power(pj(acts), { today: TODAY }).rides, 4);
});

// a curve with chosen W/kg at 5 s, 1 min, 5 min and FTP (75 kg), smooth in between (piecewise log-linear)
function shaped(w5, w60, w300, wftp) {
  const kg = 75, pts = [[1, w5 * 1.1], [5, w5], [60, w60], [300, w300], [1200, wftp * 1.05], [3600, wftp], [18000, wftp * 0.75]];
  return D.map(d => {
    let i = 0; while (i < pts.length - 2 && d > pts[i + 1][0]) i++;
    const [d0, a0] = pts[i], [d1, a1] = pts[i + 1], f = (Math.log(d) - Math.log(d0)) / (Math.log(d1) - Math.log(d0));
    return Math.round(kg * (a0 + (a1 - a0) * Math.max(0, Math.min(1, f))));
  });
}
const pheno = (c, o = {}) => E.power(pj([ride(1, add(TODAY, -3), c)]), { today: TODAY, ...o }).profile;
t('profile ratings and phenotypes', () => {
  const sp = pheno(shaped(20, 9.5, 4.2, 3.2));
  assert.equal(sp.phenotype.key, 'sprinter', JSON.stringify(sp.items.map(x => x.rating)));
  assert.ok(sp.strengths.some(s => /sprint/.test(s)) && sp.limiters.some(s => /threshold/.test(s)));
  const tt = pheno(shaped(12, 6.5, 5.6, 4.9));
  assert.equal(tt.phenotype.key, 'tt');
  const pu = pheno(shaped(13, 10, 6.6, 3.6));
  assert.equal(pu.phenotype.key, 'pursuiter');
  const ar = pheno(shaped(17, 8.6, 5.0, 4.2));
  assert.equal(ar.phenotype.key, 'allrounder', JSON.stringify(ar.items.map(x => x.rating.score)));
  // the same numbers rate higher on the women's table
  const f = pheno(shaped(17, 8.6, 5.0, 4.2), { sex: 'f' });
  assert.ok(f.items[3].rating.score > ar.items[3].rating.score);
  assert.equal(E.power(pj([ride(1, add(TODAY, -3), shaped(17, 8.6, 5, 4.2))], { series: [], fallback: null }), { today: TODAY }).profile.phenotype, null);
});

t('W/kg uses the weight on the day of the effort', () => {
  const p = D.map(d => Math.round(ompd(d, 250, 20000, 1000, 25)));
  const R = E.power(pj([ride(1, '2026-10-01', p)], { series: [['2026-01-01', 80], ['2026-09-15', 70]], fallback: null }), { today: TODAY, window: 'all' });
  assert.equal(R.curve[D.indexOf(300)].wkg, Math.round(p[D.indexOf(300)] / 70 * 100) / 100);
});

t('durability: streams with a late effort, then engine % retained', () => {
  // 250 W steady (≈ 0.9 MJ/h), a 5-min 300 W effort at the start and one at 340 W after ~2.5 h
  const s = Array(3 * 3600).fill(200);
  for (let i = 600; i < 900; i++) s[i] = 300;
  for (let i = 9000; i < 9300; i++) s[i] = 330;
  const dur = durability(s);
  assert.ok(dur[1000] && dur[1000][1] === 330, JSON.stringify(dur));
  assert.equal(dur[3000], undefined);                                   // 3 h at ~200 W ≈ 2.2 MJ
  const p = mmp(s), a = ride(1, add(TODAY, -2), p.slice(0, p.findLastIndex(x => x != null) + 1),
    { k: KJ_LEVELS.map(kj => dur[kj] || null) });
  const R = E.power(pj([a]), { today: TODAY });
  assert.equal(R.durability.rows[0].pct[1], 100);                       // the late 5-min effort is the best one
  assert.equal(R.durability.rows[1].n, 1);
  assert.match(R.durability.text, /kJ you still hold/);
});

t('records: new all-time bests in the last 90 days, with links', () => {
  const p = k => D.map(d => Math.round(k * ompd(d, 250, 20000, 1000, 25)));
  const R = E.power(pj([ride(1, '2025-03-01', p(1.0)), ride(2, add(TODAY, -10), p(1.03)), ride(3, add(TODAY, -60), p(0.9))]), { today: TODAY });
  assert.ok(R.records.length >= 10);
  const r = R.records.find(x => x.d === 1200);
  assert.equal(r.id, 2); assert.equal(r.within, 28); assert.ok(r.gainPct > 2.5 && r.gainPct < 3.5);
});

t('trend: best per month over 12 months', () => {
  const p = D.map(d => Math.round(ompd(d, 250, 20000, 1000, 25)));
  const R = E.power(pj([ride(1, '2026-11-02', p), ride(2, '2026-03-10', p), ride(3, '2025-10-01', p)]), { today: TODAY });
  assert.equal(R.trend.months.length, 12);
  assert.equal(R.trend.months[11], '2026-11');
  const s5 = R.trend.series.find(x => x.d === 300);
  assert.equal(s5.w.filter(x => x != null).length, 2);
});

t('no data, and model.power only when the coach object carries power.json', () => {
  const R = E.power(null, { today: TODAY });
  assert.equal(R.hasData, false);
  assert.equal(E.power(pj([]), { today: TODAY }).hasData, false);
  const p = D.map(d => Math.round(ompd(d, 250, 20000, 1000, 25)));
  const R2 = E.power({ power: pj([ride(1, add(TODAY, -3), p)]) }, { today: TODAY });
  assert.equal(R2.rides, 1);
  assert.equal(JSON.parse(E.powerJSON(JSON.stringify(pj([ride(1, add(TODAY, -3), p)])), JSON.stringify({ today: TODAY }))).rides, 1);
});

// B89: a synthetic athlete whose recent window has one all-out 20 min (indoor, short ride), a steady gravel hour and an easy
// indoor hour; an older all-out road hour; years-old indoor bests above everything. Rounded, made-up numbers.
function keyed(pts, base, len) {
  pts = [[1, pts[0][1] * 1.9], [5, pts[0][1] * 1.6], ...pts];
  return D.filter(d => d <= len).map(d => {
    const L = pts[pts.length - 1];
    if (d >= L[0]) return Math.round((L[1] * L[0] + base * (d - L[0])) / d);
    let i = 0; while (d > pts[i + 1][0]) i++;
    const [d0, a0] = pts[i], [d1, a1] = pts[i + 1], f = (Math.log(d) - Math.log(d0)) / (Math.log(d1) - Math.log(d0));
    return Math.round(Math.exp(Math.log(a0) + f * (Math.log(a1) - Math.log(a0))));
  });
}
const B89 = pj([
  ride(1, add(TODAY, -100), keyed([[60, 600], [300, 380], [1200, 350], [1800, 340], [3600, 320]], 200, 10800)),
  ride(2, add(TODAY, -70), keyed([[60, 500], [180, 420], [300, 390], [600, 320], [1200, 290]], 200, 10800)),
  ride(3, add(TODAY, -40), keyed([[60, 420], [300, 340], [600, 320], [1200, 320]], 150, 1500), { sport: 'VirtualRide', indoor: true }),
  ride(4, add(TODAY, -25), keyed([[60, 460], [180, 380], [300, 340], [600, 310], [1200, 270], [1800, 250], [3600, 230]], 190, 10800), { sport: 'GravelRide' }),
  ride(5, add(TODAY, -10), keyed([[60, 470], [180, 370], [300, 330], [600, 300]], 190, 10800), { sport: 'GravelRide' }),
  ride(7, add(TODAY, -15), keyed([[60, 400], [300, 330], [600, 280]], 170, 3600), { sport: 'VirtualRide', indoor: true }),
  ride(6, '2018-03-01', keyed([[60, 620], [300, 420], [1200, 370], [3600, 330]], 230, 5400), { sport: 'VirtualRide', indoor: true }),
]);

t('B89: a steady hour and short indoor rides do not drag the modelled FTP down', () => {
  // engine v24 gave 273 W (all bike) and 185 W (indoor) here: the free decay A bent the curve to the steady hours
  const R = E.power(B89, { today: TODAY, window: '90d', ftp: 310 });
  assert.ok(R.model.ftp >= 295 && R.model.ftp <= 310, `ftp ${R.model.ftp}`);
  assert.ok(R.model.decay <= 0.13 * R.model.cp + 0.5, `A ${R.model.decay}`);
  assert.equal(R.model.ftpSource, 'test');
  assert.equal(R.model.ftp, Math.round(0.95 * 320));
  assert.match(R.model.ftpDetail, /^From your 20 min 320 W on \d+ \w{3} \(95%\)\. The model alone gives \d+ W\.$/);
  assert.equal(R.model.ftpEffort.id, 3);
  const I = E.power(B89, { today: TODAY, window: '90d', sport: 'indoor' });
  assert.ok(I.model.ftp >= 290, `indoor ftp ${I.model.ftp}`);
});

t('B89: an all-out hour on the curve is the test; the model agrees or is lifted to it', () => {
  const Y = E.power(B89, { today: TODAY, window: 'year' });
  assert.equal(Y.model.ftp, 320);
  assert.equal(Y.model.ftpEffort.d, 3600);
  const cp = 260, wp = 21000, pm = 1100, A = 28;
  const R = E.power(pj([ride(1, add(TODAY, -10), D.map(d => Math.round(ompd(d, cp, wp, pm, A))))]), { today: TODAY });
  assert.equal(R.model.ftpSource, 'model');
  assert.match(R.model.ftpDetail, /^From the model at 60 min\. Your 1 h \d+ W on \d+ \w{3} agrees\.$/);
});

t('B89: no hard threshold effort in the window: older tested efforts count, decayed, with low confidence', () => {
  const R = E.power(B89, { today: TODAY, window: 'season' });          // from 1 Nov: a gravel ride and an easy indoor hour
  assert.equal(R.model.ftpSource, 'older');
  assert.equal(R.model.ftpConfidence, 'low');
  assert.ok(R.model.ftp > R.model.ftpModel + 20, `${R.model.ftp} vs model ${R.model.ftpModel}`);
  assert.ok(R.model.ftpEffort.pct < 98 && R.model.ftpEffort.pct >= 88, JSON.stringify(R.model.ftpEffort));
  assert.match(R.model.ftpDetail, /before this window, counted at \d+%/);
});

t('B89: bests of the last 12 months and per sport; old indoor bests keep blocking only all-time records', () => {
  const R = E.power(B89, { today: TODAY, window: '90d' });
  assert.equal(R.records.length, 0);
  assert.deepEqual(R.recordsYear.map(r => [r.d, r.w, r.prev, r.id]), [[300, 390, 380, 2]]);
  assert.deepEqual(R.recordsSport.map(x => [x.sport, x.n]), [['road', 1], ['gravel', 4]]);
  assert.equal(R.recordsText, '1 best of the last 12 months in 90 days. Road: 1 new best. Gravel: 4 new bests.');
  assert.match(R.text, /1 best of the last 12 months in 90 days\./);
  const G = E.power(B89, { today: TODAY, window: '90d', sport: 'gravel' });
  assert.equal(G.recordsSport.length, 0);
  assert.equal(G.recordsText, '4 new all-time bests in 90 days.');
  assert.equal(E.power({ power: B89 }, { today: TODAY }).recordsYear.length, 1);
  const de = E.power(B89, { today: TODAY, window: 'season', lang: 'de' });
  assert.match(de.model.ftpDetail, /vor diesem Zeitraum, mit \d+% gewertet/);
  assert.match(E.power(B89, { today: TODAY, window: '90d', lang: 'de' }).recordsText, /^1 Bestleistung der letzten 12 Monate in 90 Tagen\. Straße: 1 neue Bestleistung\. Gravel: 4 neue Bestleistungen\.$/);
});

console.log(`power profile: ${n} tests passed (engine v${E.engineVersion})`);
