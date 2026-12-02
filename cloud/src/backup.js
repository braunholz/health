// Nightly backup: one gzip'd SQL dump per athlete into an R2 bucket bound as FILES (backups/ prefix).
// R2 is optional: without the binding this is a logged no-op, so the Worker deploys and runs before R2 is enabled.
const PART = 8 * 1024 * 1024;          // R2 multipart parts must be >= 5 MiB (except the last)
export const KEEP = 30;                // newest dumps kept per athlete

export const backupKey = (athlete, now = new Date()) => `backups/${athlete}/${now.toISOString().slice(0, 10)}.sql.gz`;

/** Stream `sqlBody` (a ReadableStream of SQL text) gzip'd into R2. Returns {key, bytes}. */
export async function writeBackup(bucket, key, sqlBody) {
  const reader = sqlBody.pipeThrough(new CompressionStream('gzip')).getReader();
  const upload = await bucket.createMultipartUpload(key);
  const parts = [];
  let chunks = [], size = 0, total = 0;
  const flush = async () => {
    const buf = new Uint8Array(size); let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.length; }
    parts.push(await upload.uploadPart(parts.length + 1, buf));
    total += size; chunks = []; size = 0;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value); size += value.length;
      if (size >= PART) await flush();
    }
    if (size || !parts.length) await flush();
    await upload.complete(parts);
  } catch (e) {
    await upload.abort().catch(() => {});
    throw e;
  }
  return { key, bytes: total };
}

/** Delete all but the newest `keep` dumps of one athlete. Returns how many were removed. */
export async function prune(bucket, athlete, keep = KEEP) {
  const prefix = `backups/${athlete}/`;
  const keys = [];
  let cursor;
  do {
    const l = await bucket.list({ prefix, cursor });
    keys.push(...l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  keys.sort();                                           // names carry the date: oldest first
  const old = keys.slice(0, Math.max(0, keys.length - keep));
  if (old.length) await bucket.delete(old);
  return old.length;
}
