// Minimal ZIP reader (stored + deflate, ZIP64) on top of a random-access source, so a large
// archive never has to be in memory at once: source.size and source.range(start, len) → Uint8Array.
import { inflate } from './files.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 0x100000000;

export async function listZip(src) {
  const tailLen = Math.min(src.size, 65557 + 20);
  const tail = await src.range(src.size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not a ZIP file (no end of central directory)');
  let count = u16(tail, e + 10), cdSize = u32(tail, e + 12), cdOff = u32(tail, e + 16);
  if (e >= 20 && u32(tail, e - 20) === 0x07064b50) {               // ZIP64 locator
    const loc = u64(tail, e - 20 + 8);
    const z = await src.range(loc, 56);
    if (u32(z, 0) === 0x06064b50) { count = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48); }
  }
  const cd = await src.range(cdOff, cdSize);
  const dec = new TextDecoder();
  const out = [];
  for (let p = 0, k = 0; k < count && p + 46 <= cd.length; k++) {
    if (u32(cd, p) !== 0x02014b50) break;
    const method = u16(cd, p + 10), nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32);
    let csize = u32(cd, p + 20), usize = u32(cd, p + 24), off = u32(cd, p + 42);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {                                         // ZIP64 extra field
      const id = u16(cd, x), sz = u16(cd, x + 2);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xFFFFFFFF) { usize = u64(cd, q); q += 8; }
        if (csize === 0xFFFFFFFF) { csize = u64(cd, q); q += 8; }
        if (off === 0xFFFFFFFF) { off = u64(cd, q); q += 8; }
      }
      x += 4 + sz;
    }
    if (!name.endsWith('/')) out.push({ name, method, csize, usize, off });
    p = xend + clen;
  }
  return out;
}

export async function readEntry(src, ent) {
  const h = await src.range(ent.off, 30);
  if (u32(h, 0) !== 0x04034b50) throw new Error(`bad local header for ${ent.name}`);
  const start = ent.off + 30 + u16(h, 26) + u16(h, 28);
  const data = await src.range(start, ent.csize);
  if (ent.method === 0) return data;
  if (ent.method === 8) return inflate(data, 'deflate-raw');
  throw new Error(`unsupported ZIP compression method ${ent.method} (${ent.name})`);
}

/** In-memory source for small archives. */
export const memSource = (u8) => ({ size: u8.length, range: async (s, n) => u8.subarray(s, s + n) });
