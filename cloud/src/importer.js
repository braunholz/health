// File import for one athlete: FIT (port of fit_import.py store/reconcile) and bulk ZIP archives
// (backlog B44: nested ZIPs, .fit / .gpx / .tcx and their .gz; Strava export activities.csv supplies name, type, gear).
// Work is queued per upload and processed in chunks from Durable Object alarms, so any archive size stays within
// the CPU / memory limits.
import { decodeFit, FitError } from './fit/decode.js';
import { buildActivities } from './fit/activity.js';
import { FileStore, inflate, sha1hex } from './files.js';
import { listZip, memSource, readEntry } from './zip.js';
import { parseGpx, parseTcx, sniffKind, TrackError } from './track/parse.js';
import { buildTrackActivity, sportFromText } from './track/activity.js';
import { UPSERT_ACTIVITY } from './strava.js';
import { storeMmp } from './model/power_mmp.js';
import { run as dedupeRun } from './model/dedupe.js';
import { pyIsoNow } from './util.js';

const ITEMS_PER_RUN = 25, BYTES_PER_RUN = 60e6, IN_MEMORY_MAX = 80e6;
const RELEVANT = /(\.fit|\.fit\.gz|\.gpx|\.gpx\.gz|\.tcx|\.tcx\.gz|\.zip)$/i;
const isZip = (u8) => u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
const isGz = (u8) => u8[0] === 0x1f && u8[1] === 0x8b;
const FILE_SOURCES = new Set(['fit', 'gpx', 'tcx']);        // raw_json.source of activities imported from files
const base = (p) => p.split('/').pop();

/** Insert/upsert one imported file activity (FIT, GPX or TCX) as its own row (fit_import.store). */
export function storeFit(db, ctx, act, now) {
  const ts = pyIsoNow(now);
  const { row, raw } = act, fid = row.id;
  const meta = raw.fit || raw.file_import;                      // FIT: raw.fit, GPX/TCX: raw.file_import
  let action;
  const ex = db.one("SELECT COALESCE(json_extract(raw_json, '$.fit.truncated'), json_extract(raw_json, '$.file_import.truncated')) AS t FROM activities WHERE id = ?", fid);
  if (meta.truncated && ex && ex.t === 0) action = 'kept';
  else {
    const cols = ['id', 'name', 'sport_type', 'start_date', 'start_date_local', 'distance', 'moving_time', 'elapsed_time',
      'total_elevation_gain', 'average_speed', 'max_speed', 'average_heartrate', 'max_heartrate', 'average_watts', 'max_watts',
      'weighted_avg_watts', 'average_cadence', 'calories', 'kudos_count', 'suffer_score', 'achievement_count', 'pr_count',
      'trainer', 'commute', 'description'];
    ctx.storage.transactionSync(() => {
      db.run(UPSERT_ACTIVITY, ...cols.map((c) => row[c] ?? null), JSON.stringify(raw), ts);
      db.run('INSERT OR REPLACE INTO activity_streams VALUES (?,?,?)', fid, act.watts.length ? JSON.stringify(act.watts) : null, ts);
      db.run('DELETE FROM power_efforts WHERE activity_id = ?', fid);
      storeMmp(db, fid, act.watts);                               // B77 power tab
      if (act.watts.length) {
        for (const [d, w] of Object.entries(act.efforts)) db.run('INSERT OR REPLACE INTO power_efforts VALUES (?,?,?)', fid, Number(d), w);
        if (act.np !== null) db.run('INSERT OR REPLACE INTO activity_metrics VALUES (?,?,?)', fid, act.np, ts);
      } else {
        db.run('INSERT OR IGNORE INTO power_efforts VALUES (?,?,?)', fid, -1, null);
        db.run('DELETE FROM activity_metrics WHERE activity_id = ?', fid);
      }
    });
    action = 'inserted';
  }
  db.run('INSERT OR REPLACE INTO fit_imports VALUES (?,?,?,?,?,?,?)', meta.file_sha1, act.session_index, meta.file_name, fid, fid, action, ts);
  return { action, activity_id: fid, start_date: row.start_date, sport_type: row.sport_type, name: row.name };
}

/** Strava export activities.csv → {"activities/123.fit.gz": {id, name, type, gear, description, commute}} */
export function parseStravaCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const hdr = rows.shift() || [];
  const col = (n) => hdr.findIndex((h) => h.trim().toLowerCase() === n);
  const iId = col('activity id'), iName = col('activity name'), iType = col('activity type'), iFile = col('filename');
  const iGear = col('activity gear'), iDesc = col('activity description'), iCommute = col('commute');
  const out = {};
  if (iFile < 0) return out;
  for (const r of rows) if (r[iFile]) out[r[iFile].trim()] = {
    id: r[iId] ? Number(r[iId]) : null, name: r[iName] ?? null, type: r[iType] ?? null, gear: (r[iGear] || '').trim() || null,
    description: (r[iDesc] || '').trim() || null, commute: iCommute >= 0 ? r[iCommute] ?? null : null };
  return out;
}

/** Strava activities.csv wins over what the file says: name, activity type (and the trainer flag that follows from a Virtual type), gear. */
export function applyCsv(act, csv, gearId = null) {
  const { row, raw } = act;
  if (csv.name) { row.name = csv.name; raw.name = csv.name; }
  if (csv.id) raw.strava_activity_id = csv.id;
  const type = sportFromText(csv.type);
  if (type && type !== row.sport_type) {
    row.sport_type = type; raw.sport_type = type; raw.type = type;
    if (/^Virtual/.test(type)) { row.trainer = 1; raw.trainer = true; }
  }
  if (csv.gear) raw.gear_name = csv.gear;
  if (gearId) raw.gear_id = gearId;
}

export class Importer {
  constructor(athlete) { this.a = athlete; this.db = athlete.db; this.ctx = athlete.ctx; this.files = new FileStore(athlete.db, athlete.ctx, athlete.env, athlete.fileScope ? athlete.fileScope() : null); }

  newJob(items) {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      this.db.run('INSERT INTO import_jobs VALUES (?,?,?,?,?,?,?)', id, now, now, 'queued', items.length, 0, JSON.stringify({ results: [] }));
      items.forEach((it, i) => this.db.run('INSERT INTO import_queue VALUES (?,?,?,?,?,?,?,NULL)', id, i, it.kind, it.file_key, it.path, it.entry ? JSON.stringify(it.entry) : null, 'queued'));
    });
    return id;
  }

  enqueue(jobId, items) {
    const max = this.db.one('SELECT MAX(seq) AS m FROM import_queue WHERE job_id=?', jobId).m ?? -1;
    items.forEach((it, i) => this.db.run('INSERT INTO import_queue VALUES (?,?,?,?,?,?,?,NULL)', jobId, max + 1 + i, it.kind, it.file_key, it.path, it.entry ? JSON.stringify(it.entry) : null, 'queued'));
    this.db.run('UPDATE import_jobs SET total = total + ? WHERE id=?', items.length, jobId);
  }

  /** Store an uploaded file and queue it. Returns {job, key}. */
  async upload(name, u8) {
    const key = await sha1hex(u8);
    await this.files.put(key, name, u8);
    return { job: this.newJob([{ kind: 'file', file_key: key, path: name }]), key, size: u8.length };
  }

  status(jobId) {
    const j = this.db.one('SELECT * FROM import_jobs WHERE id=?', jobId);
    if (!j) return null;
    const q = this.db.all('SELECT status, COUNT(*) AS n FROM import_queue WHERE job_id=? GROUP BY status', jobId);
    return { job: j.id, status: j.status, created_at: j.created_at, updated_at: j.updated_at, total: j.total, done: j.done,
      queue: Object.fromEntries(q.map((r) => [r.status, r.n])), ...JSON.parse(j.result || '{}') };
  }

  pending() { return this.db.one("SELECT id FROM import_jobs WHERE status IN ('queued','running') ORDER BY created_at LIMIT 1"); }

  /** Process queued items of the oldest job within the per-run budget. Returns true if work remains. */
  async step(now = new Date()) {
    const job = this.pending();
    if (!job) return false;
    const jid = job.id;
    this.db.run("UPDATE import_jobs SET status='running', updated_at=? WHERE id=?", now.toISOString(), jid);
    const st = JSON.parse(this.db.one('SELECT result FROM import_jobs WHERE id=?', jid).result || '{}');
    st.results ||= []; st.names ||= {};
    let items = 0, bytes = 0;
    for (;;) {
      if (items >= ITEMS_PER_RUN || bytes >= BYTES_PER_RUN) break;
      const it = this.db.one("SELECT * FROM import_queue WHERE job_id=? AND status='queued' ORDER BY seq LIMIT 1", jid);
      if (!it) break;
      items++;
      let res;
      try { res = await this.processItem(jid, it, st, now); bytes += res.bytes || 0; delete res.bytes; }
      catch (e) { res = { file: it.path, action: 'failed', error: String(e && e.message || e) }; }
      for (const r of [].concat(res)) if (r.action !== 'expanded' && r.action !== 'ignored') st.results.push(r);
      this.db.run("UPDATE import_queue SET status='done', result=? WHERE job_id=? AND seq=?", JSON.stringify(res).slice(0, 4000), jid, it.seq);
      this.db.run('UPDATE import_jobs SET done = done + 1, updated_at=? WHERE id=?', now.toISOString(), jid);
    }
    const left = this.db.one("SELECT COUNT(*) AS n FROM import_queue WHERE job_id=? AND status='queued'", jid).n;
    if (!left) this.finish(jid, st, now);
    else this.db.run('UPDATE import_jobs SET result=? WHERE id=?', JSON.stringify(st), jid);
    return !!left || !!this.pending();
  }

  finish(jid, st, now) {
    const ok = st.results.filter((r) => r.start_date);
    if (ok.length) {
      const since = ok.map((r) => r.start_date).sort()[0];
      dedupeRun(this.db, since.slice(0, 10), now);                  // same rule as the daily sync (FIT-aware)
      const dup = new Map();
      for (const r of this.db.all(`SELECT d.activity_id, d.duplicate_of, json_extract(a.raw_json,'$.source') AS ds,
          json_extract(p.raw_json,'$.source') AS ps FROM activity_duplicates d JOIN activities a ON a.id = d.activity_id
          JOIN activities p ON p.id = d.duplicate_of`)) {
        if (FILE_SOURCES.has(r.ds)) dup.set(r.activity_id, ['hidden', r.duplicate_of]);
        if (FILE_SOURCES.has(r.ps) && !dup.has(r.duplicate_of)) dup.set(r.duplicate_of, ['primary', r.activity_id]);
      }
      for (const r of ok) r.duplicate = dup.get(r.activity_id) || null;
      this.a.kvPut('dirty', true);
    }
    const count = (a) => st.results.filter((r) => r.action === a).length;
    st.summary = { inserted: count('inserted'), kept: count('kept'), failed: count('failed'), skipped: count('skipped'),
      hidden_as_duplicate: ok.filter((r) => r.duplicate && r.duplicate[0] === 'hidden').length };
    delete st.names;
    this.db.run("UPDATE import_jobs SET status='done', result=?, updated_at=? WHERE id=?", JSON.stringify(st), now.toISOString(), jid);
  }

  async source(key) {
    const m = this.files.meta(key);
    if (!m) throw new Error('file missing');
    if (m.size <= IN_MEMORY_MAX) return { bytes: await this.files.get(key), size: m.size };
    return { size: m.size, range: (s, n) => this.files.range(key, s, n) };
  }

  async processItem(jid, it, st, now) {
    let data, path = it.path;
    if (it.kind === 'file') {
      const src = await this.source(it.file_key);
      if (!src.bytes) return this.expandZip(jid, it.file_key, src, path);     // large archive: random access
      data = src.bytes;
    } else {
      const ent = JSON.parse(it.entry);
      const m = this.files.meta(it.file_key);
      const src = m.size <= IN_MEMORY_MAX ? memSource(await this.files.get(it.file_key)) : { size: m.size, range: (s, n) => this.files.range(it.file_key, s, n) };
      data = await readEntry(src, ent);
    }
    const bytes = data.length;
    if (isZip(data)) {
      if (it.kind === 'entry') {                                // nested archive → its own stored file
        const key = await sha1hex(data);
        await this.files.put(key, base(path), data);
        this.enqueue(jid, [{ kind: 'file', file_key: key, path }]);
        return { file: path, action: 'expanded', bytes };
      }
      return { ...(await this.expandZip(jid, it.file_key, memSource(data), path)), bytes };
    }
    let name = path;
    if (/\.csv$/i.test(name) && /activities\.csv$/i.test(name)) {
      Object.assign(st.names, parseStravaCsv(new TextDecoder().decode(data)));
      return { file: path, action: 'names', count: Object.keys(st.names).length, bytes };
    }
    if (isGz(data)) { data = await inflate(data, 'gzip'); name = name.replace(/\.gz$/i, ''); }
    if (/\.(gpx|tcx)$/i.test(name)) return this.importTrack(path, name, data, st, now, bytes);
    // FIT (by name or magic)
    const sha = await sha1hex(data);
    let acts;
    try { acts = await buildActivities(decodeFit(data), base(name), sha); }
    catch (e) { if (e instanceof FitError) return { file: path, action: 'failed', error: e.message, bytes }; throw e; }
    const csv = this.csvFor(st, path);
    const out = [];
    for (const act of acts) {
      if (csv) applyCsv(act, csv, this.gearId(csv.gear));
      out.push({ file: path, ...storeFit(this.db, this.ctx, act, now) });
    }
    out.bytes = bytes;
    return out.length === 1 ? { ...out[0], bytes } : Object.assign(out, { bytes });
  }

  csvFor(st, path) { return st.names[path] || st.names[path.replace(/^.*?(activities\/)/, '$1')] || null; }

  /** Strava gear name (activities.csv "Activity Gear") → gear.id, if that gear is already known; never creates gear. */
  gearId(name) {
    if (!name) return null;
    const g = this.db.one("SELECT id FROM gear WHERE lower(name) = lower(?) OR lower(trim(coalesce(brand_name,'') || ' ' || coalesce(model_name,''))) = lower(?) LIMIT 1", name, name);
    return g ? g.id : null;
  }

  /** GPX / TCX file (already inflated) → one activity per track / Activity element. */
  async importTrack(path, name, data, st, now, bytes) {
    const sha = await sha1hex(data);
    const kind = sniffKind(data) || (/\.tcx$/i.test(name) ? 'tcx' : 'gpx');
    let parsed;
    try { parsed = kind === 'tcx' ? parseTcx(data) : parseGpx(data); }
    catch (e) {
      if (e instanceof TrackError && e.skip) return { file: path, action: 'skipped', reason: e.message, bytes };
      return { file: path, action: 'failed', error: `${kind.toUpperCase()}: ${e.message}`, bytes };
    }
    const csv = this.csvFor(st, path);
    const out = [], errors = [];
    for (let i = 0; i < parsed.tracks.length; i++) {
      let act;
      try {
        act = await buildTrackActivity(parsed.tracks[i], { kind, fileName: base(name), fileSha1: sha, creator: parsed.creator, device: parsed.device,
          truncated: parsed.truncated, index: i, count: parsed.tracks.length, csv: csv && { ...csv, gear_id: this.gearId(csv.gear) } });
      } catch (e) { if (e instanceof TrackError) { errors.push(parsed.tracks.length > 1 ? new TrackError(`track ${i + 1}/${parsed.tracks.length}: ${e.message}`, true) : e); continue; } throw e; }
      out.push({ file: path, ...storeFit(this.db, this.ctx, act, now) });
    }
    if (out.length) for (const e of errors) out.push({ file: path, action: 'skipped', reason: e.message });   // unusable tracks of a multi-track file
    else {
      const e = errors[0];
      return e && e.skip ? { file: path, action: 'skipped', reason: e.message, bytes } : { file: path, action: 'failed', error: e ? e.message : 'no usable track', bytes };
    }
    return out.length === 1 ? { ...out[0], bytes } : Object.assign(out, { bytes });
  }

  async expandZip(jid, key, src, path) {
    const ents = (await listZip(src)).filter((e) => !e.name.startsWith('__MACOSX') && !base(e.name).startsWith('.'));
    const csv = ents.filter((e) => /(^|\/)activities\.csv$/i.test(e.name));
    const rel = ents.filter((e) => RELEVANT.test(e.name));
    const items = [...csv, ...rel].map((e) => ({ kind: 'entry', file_key: key, path: e.name, entry: e }));
    if (src.bytes === undefined && !this.files.meta(key)) throw new Error('archive not stored');
    // an in-memory nested archive must be stored to be re-read by later runs
    if (!this.files.meta(key)) await this.files.put(key, base(path), await src.range(0, src.size));
    this.enqueue(jid, items);
    return { file: path, action: 'expanded', entries: items.length, ignored: ents.length - items.length };
  }
}
