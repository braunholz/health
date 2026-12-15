// Original upload files, stored in the athlete's SQLite in 1 MB chunks (R2 isn't enabled on the
// account; when it is, bind a bucket as FILES and put()/get() switch to it — same keys).
const CHUNK = 1_000_000;
const R2_PART = 8 * 1024 * 1024;       // multipart part size when moving a chunked file to R2 (>= 5 MiB required)

export async function sha1hex(u8) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', u8))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class FileStore {
  /** `scope`: account athlete name ("u-…") whose originals live under files/<scope>/<sha1> (so account deletion can remove them);
   *  null = the owner's legacy athletes, keyed globally as files/<sha1> (unchanged, never migrated). */
  constructor(db, ctx, env, scope = null) { this.db = db; this.ctx = ctx; this.r2 = env.FILES || null; this.scope = scope; }
  rk(key) { return this.scope ? `files/${this.scope}/${key}` : `files/${key}`; }

  /** Store bytes under key (idempotent). */
  async put(key, name, u8, contentType = 'application/octet-stream', status = 'stored') {
    const have = this.db.one('SELECT size FROM files WHERE sha1=?', key);
    if (have && have.size === u8.length) return false;
    const n = Math.ceil(u8.length / CHUNK);
    if (this.r2) await this.r2.put(this.rk(key), u8);
    this.ctx.storage.transactionSync(() => {
      this.db.run('DELETE FROM file_chunks WHERE sha1=?', key);
      if (!this.r2) for (let i = 0; i < n; i++) this.db.run('INSERT INTO file_chunks VALUES (?,?,?)', key, i, u8.subarray(i * CHUNK, (i + 1) * CHUNK));
      this.db.run(`INSERT OR REPLACE INTO files (sha1, name, size, chunks, content_type, uploaded_at, storage, status, result)
        VALUES (?,?,?,?,?,?,?,?,NULL)`, key, name, u8.length, n, contentType, new Date().toISOString(), this.r2 ? 'r2' : 'do', status);
    });
    return true;
  }

  /** Chunked upload: append one part (parts must arrive in order). */
  appendPart(key, u8) {
    const f = this.db.one('SELECT size, chunks, status FROM files WHERE sha1=?', key);
    if (!f || f.status !== 'uploading') throw new Error('unknown or finished upload');
    const n = Math.ceil(u8.length / CHUNK);
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < n; i++) this.db.run('INSERT INTO file_chunks VALUES (?,?,?)', key, f.chunks + i, u8.subarray(i * CHUNK, (i + 1) * CHUNK));
      this.db.run('UPDATE files SET size = size + ?, chunks = chunks + ? WHERE sha1=?', u8.length, n, key);
    });
    return f.size + u8.length;
  }

  meta(key) { return this.db.one('SELECT * FROM files WHERE sha1=?', key); }

  /** Whole file (for files that fit in memory). */
  async get(key) {
    const f = this.meta(key);
    if (!f) return null;
    if (f.storage === 'r2' && this.r2) return new Uint8Array(await (await this.r2.get(this.rk(key))).arrayBuffer());
    const out = new Uint8Array(f.size);
    let off = 0;
    for (const r of this.db.iter('SELECT data FROM file_chunks WHERE sha1=? ORDER BY idx', key)) {
      const u = new Uint8Array(r.data); out.set(u, off); off += u.length;
    }
    return out;
  }

  /** Random access (ZIP central directory / entries of large archives). Chunks may differ in size
   *  for chunked uploads, so walk the chunk sizes. */
  async range(key, start, len) {
    const f = this.meta(key);
    if (f.storage === 'r2' && this.r2) {
      return new Uint8Array(await (await this.r2.get(this.rk(key), { range: { offset: start, length: len } })).arrayBuffer());
    }
    if (!this._index || this._index.key !== key) {
      const sizes = this.db.all('SELECT idx, length(data) AS n FROM file_chunks WHERE sha1=? ORDER BY idx', key);
      let o = 0;
      this._index = { key, parts: sizes.map((s) => { const p = [s.idx, o, s.n]; o += s.n; return p; }) };
    }
    const out = new Uint8Array(len);
    let w = 0;
    for (const [idx, o, n] of this._index.parts) {
      if (o + n <= start || o >= start + len) continue;
      const u = new Uint8Array(this.db.one('SELECT data FROM file_chunks WHERE sha1=? AND idx=?', key, idx).data);
      const a = Math.max(start, o) - o, b = Math.min(start + len, o + n) - o;
      out.set(u.subarray(a, b), w); w += b - a;
    }
    return out.subarray(0, w);
  }

  /** Copy one DO-stored file to R2 (`files/<key>`, or `files/<athlete>/<key>` for account athletes), streaming through 8 MiB parts. Does NOT change the database. */
  async copyToR2(key) {
    const f = this.meta(key);
    if (!this.r2) throw new Error('no R2 bucket bound');
    if (!f || f.storage !== 'do') throw new Error('not a DO-stored file');
    if (f.size <= R2_PART) { await this.r2.put(this.rk(key), await this.get(key)); return f.size; }
    const up = await this.r2.createMultipartUpload(this.rk(key));
    const parts = [];
    try {
      let buf = [], n = 0;
      const flush = async () => {
        const b = new Uint8Array(n); let o = 0;
        for (const c of buf) { b.set(c, o); o += c.length; }
        parts.push(await up.uploadPart(parts.length + 1, b)); buf = []; n = 0;
      };
      for (const r of this.db.iter('SELECT data FROM file_chunks WHERE sha1=? ORDER BY idx', key)) {
        const u = new Uint8Array(r.data); buf.push(u); n += u.length;
        if (n >= R2_PART) await flush();
      }
      if (n || !parts.length) await flush();
      await up.complete(parts);
    } catch (e) { await up.abort().catch(() => {}); throw e; }
    return f.size;
  }

  /** Is the R2 copy complete? Size must match; for content-addressed keys (sha1 of the bytes) and files that fit
   *  in memory the SHA-1 is recomputed from R2 as well. */
  async verifyR2(key) {
    const f = this.meta(key);
    const head = await this.r2.head(this.rk(key));
    if (!head || head.size !== f.size) return false;
    if (/^[0-9a-f]{40}$/.test(key) && f.size <= 64 * 1024 * 1024) {
      const o = await this.r2.get(this.rk(key));
      return (await sha1hex(new Uint8Array(await o.arrayBuffer()))) === key;
    }
    return true;
  }

  /** Switch a verified file to R2 (reads now come from R2) and optionally free its SQLite chunks. */
  markR2(key) { this.db.run("UPDATE files SET storage='r2' WHERE sha1=? AND storage='do'", key); }
  freeChunks(key) { this.db.run('DELETE FROM file_chunks WHERE sha1=?', key); }

  delete(key) { this.db.run('DELETE FROM file_chunks WHERE sha1=?', key); this.db.run('DELETE FROM files WHERE sha1=?', key);
    if (this.r2) this.r2.delete(this.rk(key)).catch(() => {}); }
}

/** Decompress with the runtime's DecompressionStream ('gzip' | 'deflate-raw'). */
export async function inflate(u8, format) {
  const ds = new DecompressionStream(format);
  const out = new Response(new Blob([u8]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}
