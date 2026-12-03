// FIT decoder — port of fit_import.py section 1 (no dependencies). Decodes only the messages the
// importer needs; everything else is skipped by size. Keep in step with the Python file.
import { pyRound } from '../util.js';

export class FitError extends Error {}

// base type (low 5 bits) → [code, size, invalid]
const BASE = {
  0: ['B', 1, 0xFF], 1: ['b', 1, 0x7F], 2: ['B', 1, 0xFF], 3: ['h', 2, 0x7FFF], 4: ['H', 2, 0xFFFF],
  5: ['i', 4, 0x7FFFFFFF], 6: ['I', 4, 0xFFFFFFFF], 7: ['s', 1, null], 8: ['f', 4, 'nan'], 9: ['d', 8, 'nan'],
  10: ['B', 1, 0], 11: ['H', 2, 0], 12: ['I', 4, 0], 13: ['B', 1, 0xFF], 14: ['q', 8, 0x7FFFFFFFFFFFFFFFn],
  15: ['Q', 8, 0xFFFFFFFFFFFFFFFFn], 16: ['Q', 8, 0n],
};
export const MSG = { 0: 'file_id', 12: 'sport', 18: 'session', 20: 'record', 21: 'event', 23: 'device_info', 26: 'workout', 27: 'workout_step', 34: 'activity' };
const FIELDS = {
  file_id: { 0: ['type', 1, 0], 1: ['manufacturer', 1, 0], 2: ['product', 1, 0], 3: ['serial_number', 1, 0], 4: ['time_created', 1, 0], 8: ['product_name', 1, 0] },
  sport: { 0: ['sport', 1, 0], 1: ['sub_sport', 1, 0], 3: ['name', 1, 0] },
  session: { 253: ['timestamp', 1, 0], 0: ['event', 1, 0], 2: ['start_time', 1, 0], 3: ['start_lat', 1, 0], 4: ['start_lon', 1, 0],
    5: ['sport', 1, 0], 6: ['sub_sport', 1, 0], 7: ['total_elapsed_time', 1000, 0], 8: ['total_timer_time', 1000, 0],
    9: ['total_distance', 100, 0], 11: ['total_calories', 1, 0], 14: ['avg_speed', 1000, 0], 15: ['max_speed', 1000, 0],
    16: ['avg_heart_rate', 1, 0], 17: ['max_heart_rate', 1, 0], 18: ['avg_cadence', 1, 0], 20: ['avg_power', 1, 0],
    21: ['max_power', 1, 0], 22: ['total_ascent', 1, 0], 23: ['total_descent', 1, 0], 34: ['normalized_power', 1, 0],
    48: ['total_work', 1, 0], 110: ['sport_profile_name', 1, 0], 124: ['enhanced_avg_speed', 1000, 0], 125: ['enhanced_max_speed', 1000, 0] },
  record: { 253: ['timestamp', 1, 0], 0: ['lat', 1, 0], 1: ['lon', 1, 0], 2: ['altitude', 5, 500], 3: ['heart_rate', 1, 0],
    4: ['cadence', 1, 0], 5: ['distance', 100, 0], 6: ['speed', 1000, 0], 7: ['power', 1, 0], 73: ['enhanced_speed', 1000, 0],
    78: ['enhanced_altitude', 5, 500] },
  event: { 253: ['timestamp', 1, 0], 0: ['event', 1, 0], 1: ['event_type', 1, 0] },
  device_info: { 253: ['timestamp', 1, 0], 0: ['device_index', 1, 0], 1: ['device_type', 1, 0], 2: ['manufacturer', 1, 0],
    3: ['serial_number', 1, 0], 4: ['product', 1, 0], 5: ['software_version', 100, 0], 25: ['source_type', 1, 0], 27: ['product_name', 1, 0] },
  workout: { 4: ['sport', 1, 0], 6: ['num_valid_steps', 1, 0], 8: ['wkt_name', 1, 0] },
  // duration_value is milliseconds for a time step, the step to loop back to for a repeat step (target_value = repeat count)
  workout_step: { 254: ['message_index', 1, 0], 0: ['wkt_step_name', 1, 0], 1: ['duration_type', 1, 0], 2: ['duration_value', 1, 0],
    3: ['target_type', 1, 0], 4: ['target_value', 1, 0], 5: ['custom_target_value_low', 1, 0], 6: ['custom_target_value_high', 1, 0],
    7: ['intensity', 1, 0], 8: ['notes', 1, 0], 19: ['secondary_target_type', 1, 0], 20: ['secondary_target_value', 1, 0],
    21: ['secondary_custom_target_value_low', 1, 0], 22: ['secondary_custom_target_value_high', 1, 0] },
  activity: { 253: ['timestamp', 1, 0], 0: ['total_timer_time', 1000, 0], 1: ['num_sessions', 1, 0], 5: ['local_timestamp', 1, 0] },
};
const CRC = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];

export function fitCrc(u8, start, end, crc = 0) {
  for (let i = start; i < end; i++) {
    const b = u8[i];
    let tmp = CRC[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ tmp ^ CRC[b & 0xF];
    tmp = CRC[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ tmp ^ CRC[(b >> 4) & 0xF];
  }
  return crc;
}

function compile(little, fdefs) {
  const layout = [];
  let off = 0;
  for (const [num, size, btype] of fdefs) {
    const [code, bsize, inv] = BASE[btype & 0x1F] || ['B', 1, 0xFF];
    if (code === 's' || size % bsize) layout.push([num, code === 's' ? 'str' : 'raw', 1, null, off, size, 0]);
    else layout.push([num, code, size / bsize, inv, off, size, bsize]);
    off += size;
  }
  return layout;
}

function readVal(dv, code, p, little) {
  switch (code) {
    case 'B': return dv.getUint8(p);
    case 'b': return dv.getInt8(p);
    case 'h': return dv.getInt16(p, little);
    case 'H': return dv.getUint16(p, little);
    case 'i': return dv.getInt32(p, little);
    case 'I': return dv.getUint32(p, little);
    case 'f': return dv.getFloat32(p, little);
    case 'd': return dv.getFloat64(p, little);
    case 'q': return dv.getBigInt64(p, little);
    case 'Q': return dv.getBigUint64(p, little);
  }
  return null;
}
function clean(inv, v) {
  if (inv === 'nan') return Number.isNaN(v) || !Number.isFinite(v) || Math.abs(v) > 3.0e38 ? null : v;
  if (v === inv) return null;
  return typeof v === 'bigint' ? Number(v) : v;
}
const utf8 = new TextDecoder('utf-8');

/** {messages: {name: [rec]}, warnings, truncated, unread_share} — throws FitError if not FIT. */
export function decodeFit(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const msgs = Object.fromEntries(Object.values(MSG).map((n) => [n, []]));
  const warnings = [];
  let truncated = false, pos = 0, nfiles = 0, unread = 0;
  while (pos + 12 <= u8.length) {
    const hsize = u8[pos];
    const sig = String.fromCharCode(u8[pos + 8], u8[pos + 9], u8[pos + 10], u8[pos + 11]);
    if ((hsize !== 12 && hsize !== 14) || sig !== '.FIT') {
      if (nfiles === 0) throw new FitError('not a FIT file (bad header)');
      warnings.push(`trailing garbage after FIT file #${nfiles} at byte ${pos}`);
      break;
    }
    const dataSize = dv.getUint32(pos + 4, true);
    if (hsize === 14) {
      const hcrc = dv.getUint16(pos + 12, true);
      if (hcrc && hcrc !== fitCrc(u8, pos, pos + 12)) warnings.push('header CRC mismatch');
    }
    const start = pos + hsize;
    let end = pos + hsize + dataSize;
    if (dataSize === 0 || end > u8.length) {
      warnings.push('data size in header exceeds file length (truncated file)');
      truncated = true; end = u8.length;
    } else if (end + 2 <= u8.length) {
      if (dv.getUint16(end, true) !== fitCrc(u8, pos, end)) warnings.push('file CRC mismatch');
    } else { truncated = true; warnings.push('file CRC missing (truncated file)'); }
    nfiles++;
    const stop = decodeRecords(u8, dv, start, end, msgs, warnings);
    if (stop !== null) { truncated = true; unread = Math.max(unread, end - stop); break; }
    pos = end + 2;
  }
  if (nfiles === 0) throw new FitError('not a FIT file (too short)');
  return { messages: msgs, warnings, truncated, unread_share: pyRound(unread / Math.max(1, u8.length), 3) };
}

function decodeRecords(u8, dv, pos, end, msgs, warnings) {
  const defs = new Map();
  let lastTs = null;
  while (pos < end) {
    const hdr = u8[pos++];
    let local, ts = null, d;
    if (hdr & 0x80) {
      local = (hdr >> 5) & 0x3;
      const offset = hdr & 0x1F;
      if (lastTs !== null) {
        ts = (lastTs & ~0x1F) + offset;
        if (offset < (lastTs & 0x1F)) ts += 0x20;
        if (ts < 0) ts += 2 ** 32;      // JS bit ops are signed 32-bit
        lastTs = ts;
      }
      d = defs.get(local);
    } else if (hdr & 0x40) {
      local = hdr & 0x0F;
      const dev = hdr & 0x20;
      if (pos + 5 > end) { warnings.push(`truncated definition at byte ${pos}`); return pos; }
      const arch = u8[pos + 1], little = !(arch & 1);
      const gnum = dv.getUint16(pos + 2, little);
      const nf = u8[pos + 4];
      pos += 5;
      if (pos + 3 * nf > end) { warnings.push(`truncated definition at byte ${pos}`); return pos; }
      const fdefs = [];
      for (let i = 0; i < nf; i++) fdefs.push([u8[pos + 3 * i], u8[pos + 3 * i + 1], u8[pos + 3 * i + 2]]);
      pos += 3 * nf;
      let devSize = 0;
      if (dev) {
        if (pos + 1 > end) return pos;
        const nd = u8[pos++];
        if (pos + 3 * nd > end) { warnings.push(`truncated definition at byte ${pos}`); return pos; }
        for (let i = 0; i < nd; i++) devSize += u8[pos + 3 * i + 1];
        pos += 3 * nd;
      }
      const size = fdefs.reduce((a, f) => a + f[1], 0) + devSize;
      const name = MSG[gnum] ?? null;
      let tsOff = null, off = 0;
      for (const [fnum, fsize] of fdefs) { if (fnum === 253 && fsize === 4) tsOff = off; off += fsize; }
      defs.set(local, { name, size, layout: name ? compile(little, fdefs) : null, little, tsOff });
      continue;
    } else {
      local = hdr & 0x0F;
      d = defs.get(local);
    }
    if (d === undefined) {
      warnings.push(`data message for undefined local type ${local} at byte ${pos - 1}; rest of file unreadable`);
      return pos - 1;
    }
    if (pos + d.size > end) { warnings.push(`truncated record at byte ${pos - 1}`); return pos - 1; }
    if (d.name === null) {
      if (d.tsOff !== null) {
        const v = dv.getUint32(pos + d.tsOff, d.little);
        if (v !== 0xFFFFFFFF) lastTs = v;
      }
      pos += d.size;
      continue;
    }
    const fmap = FIELDS[d.name], rec = {};
    for (const [num, code, n, inv, off, size, bsize] of d.layout) {
      let v;
      if (code === 'str') {
        const bytes = u8.subarray(pos + off, pos + off + size);
        const z = bytes.indexOf(0);
        v = utf8.decode(z < 0 ? bytes : bytes.subarray(0, z)) || null;
      } else if (code === 'raw') v = null;
      else {
        const vals = [];
        for (let k = 0; k < n; k++) vals.push(clean(inv, readVal(dv, code, pos + off + k * bsize, d.little)));
        v = n === 1 ? vals[0] : (vals.some((x) => x !== null) ? vals : null);
      }
      if (num === 253 && Number.isInteger(v)) lastTs = v;
      const f = fmap[num];
      if (f === undefined || v === null || Array.isArray(v)) continue;
      const [fname, scale, o] = f;
      rec[fname] = scale !== 1 || o ? v / scale - o : v;
    }
    pos += d.size;
    if (hdr & 0x80 && ts !== null && !('timestamp' in rec)) rec.timestamp = ts;
    msgs[d.name].push(rec);
  }
  return null;
}
