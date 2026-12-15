// Self-service full data export (B50: GDPR Art. 20, EU Data Act). One STORE-only ZIP per job, written to R2 `exports/<athlete>/<id>.zip`
// in chunks (one DO alarm per chunk, multipart upload resumed between steps; the not-yet-uploaded tail lives in export_jobs.buf).
// Contents: README.txt, activities.csv/.json, health_daily.csv, feedback.json, coach_chat.json, settings.json, plan_inputs.json,
// gear.json, files_index.json and files/ (the original uploads, never extra GPS dumps). Never tokens, client secrets or keys.
export const EXPORT_TTL_MS = 7 * 864e5;
export const EXPORT_PER_DAY = 2;
const PART = 8 * 1024 * 1024;                 // multipart part size (R2 needs >= 5 MiB except the last)
export const LIMITS = { stepBytes: 48 * 1024 * 1024 };   // a step stops after the file that crosses this many bytes (tests lower it)
const PLAN_TYPES = ['block', 'week_easy', 'long_day', 'hours_week', 'move', 'skip'];
const SETTING_TYPES = ['lthr', 'hrmode', 'home_location', 'core', 'strength'];   // B93: sessions per week and the strength profile
const SECRET_KEY = /token|secret|passw|api[_-]?key|authorization|credential|private[_-]?key|client[_-]?id|^code$/i;
const GPS_KEYS = new Set(['map', 'start_latlng', 'end_latlng', 'polyline', 'summary_polyline']);

// ── helpers ──
const enc = new TextEncoder();
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u8, crc = 0) { let c = ~crc >>> 0; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return ~c >>> 0; }
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };

/** Drop secret-looking keys (and, with `gps`, location tracks) at any depth. */
export function scrub(v, gps = false) {
  if (Array.isArray(v)) return v.map((x) => scrub(x, gps));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k) && !(gps && GPS_KEYS.has(k))) o[k] = scrub(x, gps);
    return o;
  }
  return v;
}
export function csv(rows, cols) {
  const cell = (x) => { if (x == null) return ''; const s = String(x); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const safeName = (n) => String(n || 'file').replace(/[^\w .()+-]/g, '_').slice(0, 100);

// ── streaming STORE-only ZIP writer (data descriptors; 32-bit sizes, so an export is limited to < 4 GB) ──
export class ZipWriter {
  constructor(entries = [], offset = 0, now = new Date()) {
    this.entries = entries; this.offset = offset; this.cur = null;
    const d = now; this.dos = { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
      date: ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() };
  }
  _emit(u8) { this.offset += u8.length; return u8; }
  begin(name) {
    const n = enc.encode(name), h = new Uint8Array(30 + n.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0808, true);   // data descriptor + UTF-8 names
    v.setUint16(10, this.dos.time, true); v.setUint16(12, this.dos.date, true); v.setUint16(26, n.length, true); h.set(n, 30);
    this.cur = { name, off: this.offset, crc: 0, size: 0 };
    return this._emit(h);
  }
  data(u8) { this.cur.crc = crc32(u8, this.cur.crc); this.cur.size += u8.length; return this._emit(u8); }
  end() {
    const c = this.cur, d = new Uint8Array(16), v = new DataView(d.buffer);
    if (c.size > 0xFFFFFFFF || this.offset > 0xFFFFFFFF) throw new Error('export too large for one ZIP (4 GB)');
    v.setUint32(0, 0x08074b50, true); v.setUint32(4, c.crc, true); v.setUint32(8, c.size, true); v.setUint32(12, c.size, true);
    this.entries.push({ name: c.name, off: c.off, crc: c.crc, size: c.size }); this.cur = null;
    return this._emit(d);
  }
  /** Central directory + end record. */
  finish() {
    const parts = [], start = this.offset;
    for (const e of this.entries) {
      const n = enc.encode(e.name), h = new Uint8Array(46 + n.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, 0x0808, true);
      v.setUint16(12, this.dos.time, true); v.setUint16(14, this.dos.date, true); v.setUint32(16, e.crc, true);
      v.setUint32(20, e.size, true); v.setUint32(24, e.size, true); v.setUint16(28, n.length, true); v.setUint32(42, e.off, true); h.set(n, 46);
      parts.push(h);
    }
    const size = parts.reduce((s, p) => s + p.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
    if (this.entries.length > 0xFFFF || start + size > 0xFFFFFFFF) throw new Error('export too large for one ZIP');
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, this.entries.length, true); v.setUint16(10, this.entries.length, true);
    v.setUint32(12, size, true); v.setUint32(16, start, true);
    parts.push(end);
    return parts;
  }
}

// ── the files of the ZIP built from the athlete's SQLite ──
const cols = (db, t) => [...db.columns(t)];
function activityRows(db) {
  const rows = db.all('SELECT * FROM activities ORDER BY start_date');
  return rows.map((r) => { const raw = parse(r.raw_json); return { ...r, raw: raw ? scrub(raw, true) : null }; });
}
export function buildDocuments(db, { athlete, now = new Date() } = {}) {
  const acts = activityRows(db);
  const actCols = cols(db, 'activities').filter((c) => c !== 'raw_json');
  const health = db.all('SELECT * FROM health_metrics ORDER BY date');
  const fb = db.all('SELECT * FROM coach_feedback ORDER BY created, id').map((r) => ({ id: r.id, created: r.created, type: r.type, date: r.date, ...scrub(parse(r.json) || {}) }));
  const chat = db.hasTable('coach_chat') ? db.all('SELECT * FROM coach_chat ORDER BY at').map((r) => ({ ...r, proposals: parse(r.proposals), applied: parse(r.applied) })) : [];
  const config = {};
  for (const r of db.all('SELECT key, value FROM config')) if (!SECRET_KEY.test(r.key)) config[r.key] = scrub(parse(r.value) ?? r.value);
  const latest = {};
  for (const e of fb) if (SETTING_TYPES.includes(e.type)) latest[e.type] = e;
  const gear = db.all('SELECT * FROM gear ORDER BY id').map((g) => ({ ...g, raw_json: undefined, raw: scrub(parse(g.raw_json)) }));
  const services = db.hasTable('gear_service') ? db.all('SELECT * FROM gear_service ORDER BY gear_id, done_at') : [];
  const tbl = (t, order) => (db.hasTable(t) ? db.all(`SELECT * FROM ${t} ORDER BY ${order}`) : []);
  const exclusions = { marks: tbl('activity_marks', 'activity_id'), excluded: tbl('activity_excluded', 'activity_id'), overrides: tbl('activity_exclusion_overrides', 'activity_id') };   // B83
  const consents = db.hasTable('consents') ? db.all('SELECT kind, granted, version, at, client FROM consents ORDER BY id').map((r) => ({ ...r, granted: !!r.granted })) : [];   // B106
  const J = (o) => JSON.stringify(o, null, 1) + '\n';
  const docs = {
    'activities.csv': csv(acts, actCols),
    'activities.json': J(acts.map(({ raw_json, raw, ...r }) => ({ ...r, strava_raw: raw }))),
    'health_daily.csv': csv(health, cols(db, 'health_metrics')),
    'feedback.json': J(fb),
    'coach_chat.json': J(chat),
    'settings.json': J({ settings: latest, config, strava_connected: !!db.one("SELECT 1 AS x FROM kv WHERE key='strava_oauth'") }),
    'plan_inputs.json': J(fb.filter((e) => PLAN_TYPES.includes(e.type))),
    'gear.json': J({ gear, service_log: services }),
    'exclusions.json': J(exclusions),
    'consents.json': J(consents),
  };
  return { docs, counts: { activities: acts.length, health_days: health.length, feedback: fb.length, chat_messages: chat.length, gear: gear.length } };
}

export function readme(counts, now) {
  return `Pacivo data export
Created: ${now.toISOString()} (UTC). Format: one ZIP, UTF-8 text files, no encryption. Valid for download for 7 days.
This is everything stored about you, in open formats (GDPR Art. 20, EU Data Act). It contains no passwords, tokens, client secrets or keys.

activities.csv / activities.json   ${counts.activities} activities. Distance in metres, times in seconds, speed in m/s, elevation in metres,
                                   heart rate in bpm, power in watts, calories in kcal. start_date is UTC, start_date_local is local time.
                                   activities.json adds "strava_raw" (the Strava summary without map or GPS fields).
health_daily.csv                   ${counts.health_days} days from Apple Health: hrv_ms, resting_hr (bpm), sleep_hours and sleep_*_min (minutes),
                                   steps, vo2max (ml/kg/min), weight_kg, resp_rate (per min), spo2_pct, wrist_temp_c (degrees C).
feedback.json                      ${counts.feedback} entries you gave the coach (feel, availability, plan changes, settings, notes), newest last.
coach_chat.json                    ${counts.chat_messages} coach chat messages (role athlete or coach, text, proposals, what was applied).
settings.json                      Current settings (heart-rate threshold, mode, rounded home location, strength sessions per week and
                                   strength profile: where you train, equipment, preferences) and stored profile values.
plan_inputs.json                   Season plan inputs: blocks, easy weeks, long-ride day, weekly hours, moves, skips.
exclusions.json                    Activities you marked "not mine" or "ignore for power" (reason, time) and the rule-based exclusions.
consents.json                      Your consents (Apple Health data, AI coach by Anthropic): granted or withdrawn, text version, time, app or web.
gear.json                          ${counts.gear} bikes and shoes with their service log (service intervals in km).
files/                             The original files you uploaded (FIT, GPX, TCX, ZIP), unchanged. files_index.json lists them.
                                   GPS tracks exist only inside these original files; nothing else in this export contains locations
                                   except the rounded home location in settings.json.
`;
}

// ── job store (export_jobs table) and the step runner ──
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
export const exportKey = (athlete, id) => `exports/${athlete}/${id}.zip`;

export function jobPublic(j, now = Date.now()) {
  if (!j) return null;
  const st = parse(j.state) || {};
  const expired = j.status === 'done' && Date.parse(j.expires_at) <= now;
  return { id: j.id, status: expired ? 'expired' : j.status, created_at: j.created_at, expires_at: j.expires_at,
    progress: { files_done: st.fileIdx || 0, files_total: Array.isArray(st.files) ? st.files.length : st.files_total || 0 }, size: j.status === 'done' ? j.size : null, error: j.status === 'failed' ? j.error : null };
}

/** Start (or return the running) job. Rate limit: EXPORT_PER_DAY jobs per rolling 24 h. */
export function startExport(db, bucket, now = new Date()) {
  if (!bucket) return { status: 503, body: { ok: false, error: 'export is not available (no storage bound)' } };
  const running = db.one("SELECT * FROM export_jobs WHERE status='running' ORDER BY created_at DESC LIMIT 1");
  if (running) return { status: 200, body: { ok: true, ...jobPublic(running, now.getTime()) }, resumed: true };
  const n = db.one('SELECT COUNT(*) AS n FROM export_jobs WHERE created_at > ?', new Date(now.getTime() - 864e5).toISOString()).n;
  if (n >= EXPORT_PER_DAY) return { status: 429, body: { ok: false, error: `at most ${EXPORT_PER_DAY} exports per day` } };
  const id = newId();
  db.run("INSERT INTO export_jobs (id, created_at, status, state, expires_at, size) VALUES (?,?, 'running', ?, ?, 0)",
    id, now.toISOString(), JSON.stringify({ stage: 'meta' }), new Date(now.getTime() + EXPORT_TTL_MS).toISOString());
  return { status: 202, body: { ok: true, ...jobPublic(db.one('SELECT * FROM export_jobs WHERE id=?', id), now.getTime()) }, created: id };
}

/** Where the bytes of an uploaded original are: DO chunks, or R2 under the per-athlete key, else the legacy global key. */
async function* fileBytes(db, bucket, athlete, f) {
  if (f.storage === 'r2') {
    for (const key of [`files/${athlete}/${f.sha1}`, `files/${f.sha1}`]) {
      const o = await bucket.get(key);
      if (!o) continue;
      const r = o.body.getReader();
      for (;;) { const { value, done } = await r.read(); if (done) return; yield value; }
    }
    throw new Error('missing');
  }
  const rows = db.all('SELECT data FROM file_chunks WHERE sha1=? ORDER BY idx', f.sha1);
  if (!rows.length && f.size) throw new Error('missing');
  for (const r of rows) yield new Uint8Array(r.data);
}

/** One chunk of work. Returns true when more steps are needed. Throws on failure (caller marks the job failed). */
export async function exportStep(db, bucket, athlete, jobId, now = new Date()) {
  const job = db.one("SELECT * FROM export_jobs WHERE id=? AND status='running'", jobId);
  if (!job) return false;
  const st = parse(job.state) || { stage: 'meta' };
  const key = exportKey(athlete, job.id);
  const created = new Date(job.created_at);
  const zip = new ZipWriter(st.entries || [], st.offset || 0, created);
  if (!st.uploadId) st.uploadId = (await bucket.createMultipartUpload(key)).uploadId;
  const upload = bucket.resumeMultipartUpload(key, st.uploadId);
  st.parts = st.parts || [];
  let buf = job.buf ? [new Uint8Array(job.buf)] : [], size = buf.length ? buf[0].length : 0;
  const flush = async () => {
    const b = new Uint8Array(size); let o = 0;
    for (const c of buf) { b.set(c, o); o += c.length; }
    const p = await upload.uploadPart(st.parts.length + 1, b);
    st.parts.push({ partNumber: p.partNumber, etag: p.etag }); buf = []; size = 0;
  };
  const out = async (u8) => { if (!u8.length) return; buf.push(u8); size += u8.length; if (size >= PART) await flush(); };
  const entry = async (name, u8) => { await out(zip.begin(name)); await out(zip.data(u8)); await out(zip.end()); };
  let done = false, bytes = 0, total = 0;
  try {
    if (st.stage === 'meta') {
      const { docs, counts } = buildDocuments(db, { athlete, now: created });
      await entry('README.txt', enc.encode(readme(counts, created)));
      for (const [name, text] of Object.entries(docs)) await entry(name, enc.encode(text));
      st.files = db.all("SELECT sha1, name, size, uploaded_at, storage FROM files WHERE status IS NULL OR status != 'uploading' ORDER BY uploaded_at, sha1");
      st.fileIdx = 0; st.index = []; st.stage = 'files';
    }
    while (st.stage === 'files' && st.fileIdx < st.files.length && bytes < LIMITS.stepBytes) {
      const f = st.files[st.fileIdx];
      const path = `files/${f.sha1.slice(0, 8)}_${safeName(f.name)}`;
      let included = true;
      await out(zip.begin(path));
      try { for await (const c of fileBytes(db, bucket, athlete, f)) { bytes += c.length; await out(zip.data(c)); } }
      catch (e) { if (e.message !== 'missing') throw e; included = false; }
      await out(zip.end());                         // a missing original stays as an empty entry, flagged in files_index.json
      st.index.push({ sha1: f.sha1, name: f.name, size: f.size, uploaded_at: f.uploaded_at, path, included });
      st.fileIdx++;
    }
    if (st.stage === 'files' && st.fileIdx >= st.files.length) {
      await entry('files_index.json', enc.encode(JSON.stringify(st.index, null, 1) + '\n'));
      total = zip.offset;
      for (const p of zip.finish()) { total += p.length; await out(p); }
      if (size || !st.parts.length) await flush();
      await upload.complete(st.parts);
      done = true;
    }
  } catch (e) { await upload.abort().catch(() => {}); throw e; }
  if (done) {
    db.run("UPDATE export_jobs SET status='done', state=?, buf=NULL, size=? WHERE id=?", JSON.stringify({ files_total: st.files.length, fileIdx: st.fileIdx }), total, job.id);
    return false;
  }
  st.entries = zip.entries; st.offset = zip.offset;
  db.run('UPDATE export_jobs SET state=?, buf=? WHERE id=?', JSON.stringify(st), size ? joinBytes(buf, size) : null, job.id);
  return true;
}
function joinBytes(buf, size) { const b = new Uint8Array(size); let o = 0; for (const c of buf) { b.set(c, o); o += c.length; } return b; }

export function markFailed(db, jobId, e) {
  db.run("UPDATE export_jobs SET status='failed', buf=NULL, error=? WHERE id=?", String(e && e.message || e).slice(0, 200), jobId);
}

/** Cron: delete expired exports (R2 objects and rows; failed / abandoned jobs after 7 days as well). Returns how many. */
export async function pruneExports(db, bucket, athlete, now = new Date()) {
  const old = db.all('SELECT id, status, state FROM export_jobs WHERE expires_at <= ?', now.toISOString());
  for (const j of old) {
    if (bucket) {
      if (j.status === 'running') { const st = parse(j.state); if (st && st.uploadId) await bucket.resumeMultipartUpload(exportKey(athlete, j.id), st.uploadId).abort().catch(() => {}); }
      await bucket.delete(exportKey(athlete, j.id)).catch(() => {});
    }
    db.run('DELETE FROM export_jobs WHERE id=?', j.id);
  }
  return old.length;
}

/** Status or the ZIP itself. `wantStatus`: always JSON. */
export async function exportResponse(db, bucket, athlete, id, wantStatus, now = new Date()) {
  const j = db.one('SELECT * FROM export_jobs WHERE id=?', id);
  const H = { 'Content-Type': 'application/json' };
  if (!j) return new Response(JSON.stringify({ ok: false, error: 'unknown export' }), { status: 404, headers: H });
  const pub = jobPublic(j, now.getTime());
  if (pub.status === 'expired') return new Response(JSON.stringify({ ok: false, ...pub }), { status: 410, headers: H });
  if (pub.status !== 'done' || wantStatus) return new Response(JSON.stringify({ ok: true, ...pub }), { status: 200, headers: H });
  const o = bucket && await bucket.get(exportKey(athlete, id));
  if (!o) return new Response(JSON.stringify({ ok: false, error: 'export file is gone' }), { status: 410, headers: H });
  return new Response(o.body, { status: 200, headers: { 'Content-Type': 'application/zip', 'Content-Length': String(j.size),
    'Content-Disposition': `attachment; filename="pacivo-export-${j.created_at.slice(0, 10)}.zip"`, 'Cache-Control': 'private, no-store' } });
}
