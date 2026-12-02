// Small helpers that reproduce Python semantics the original exporter relies on
// (round-half-even, bisect, ISO date arithmetic, statistics.mean/median).

/** Python's round(x, n): correctly rounded on the exact binary value, ties to even. */
export function pyRound(x, n = 0) {
  if (x === null || x === undefined || !Number.isFinite(x)) return x;
  const s = x.toFixed(Math.min(100, n + 25));        // exact digits (enough for our magnitudes)
  const dot = s.indexOf('.');
  const tail = s.slice(dot + 1 + n);                 // digits after the rounding position
  if (tail[0] === '5' && /^5?0*$/.test(tail) && /^-?\d+\.\d*?50*$/.test(x.toFixed(100))) {
    // exact tie: keep the even neighbour
    const kept = s.slice(0, dot + 1 + n).replace(/\.$/, '');
    const lastDigit = Number(kept.replace(/[^0-9]/g, '').slice(-1));
    const base = Number(kept);
    if (lastDigit % 2 === 0) return base === 0 ? 0 : base;
    const step = 10 ** -n;
    return Number((base + (x < 0 ? -step : step)).toFixed(n));
  }
  const r = Number(x.toFixed(n));
  return r === 0 ? 0 : r;                              // no -0
}

/** Python int(x) for floats (truncation). */
export const pyInt = (x) => Math.trunc(x);

export function bisectLeft(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}
export function bisectRight(a, x) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (x < a[mid]) hi = mid; else lo = mid + 1; }
  return lo;
}

/** 'YYYY-MM-DD' + n days (calendar arithmetic in UTC, like datetime.date). */
export function addDays(iso, n) {
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Monday=0 … Sunday=6 (Python date.weekday()). */
export function weekday(iso) { return (new Date(iso.slice(0, 10) + 'T00:00:00Z').getUTCDay() + 6) % 7; }

/** Today's date in an IANA time zone. */
export function localDate(now, tz) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
export const utcDate = (now) => now.toISOString().slice(0, 10);

/** datetime.now(timezone.utc).isoformat() style: 2026-11-27T21:15:55.806000+00:00 */
export const pyIsoNow = (now = new Date()) => now.toISOString().replace('Z', '000+00:00');
/** PHP gmdate('c'): 2026-11-27T21:15:55+00:00 */
export const phpGmdateC = (now = new Date()) => now.toISOString().replace(/\.\d+Z$/, '+00:00');

/** Exact-ish summation (Neumaier) — statistics.mean sums exactly via fractions. */
export function fsum(arr) {
  let sum = 0, c = 0;
  for (const v of arr) {
    const t = sum + v;
    if (Math.abs(sum) >= Math.abs(v)) c += (sum - t) + v; else c += (v - t) + sum;
    sum = t;
  }
  return sum + c;
}
export const mean = (arr) => fsum(arr) / arr.length;
/** statistics.median */
export function median(arr) {
  const v = [...arr].sort((a, b) => a - b), n = v.length;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}
/** Python sorted() numeric */
export const sortedNum = (arr) => [...arr].sort((a, b) => a - b);
/** Python max(iterable, key) returning the first maximal element */
export function maxBy(arr, key) {
  let best, bk, first = true;
  for (const x of arr) { const k = key(x); if (first || cmp(k, bk) > 0) { best = x; bk = k; first = false; } }
  return best;
}
/** Compare scalars or tuples (arrays) like Python. Booleans compare as 0/1. */
export function cmp(a, b) {
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length;
  }
  if (typeof a === 'boolean') a = +a;
  if (typeof b === 'boolean') b = +b;
  return a < b ? -1 : a > b ? 1 : 0;
}
export const truthy = (v) => !(v === null || v === undefined || v === 0 || v === '' || v === false || Number.isNaN(v));
