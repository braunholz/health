// GPX 1.0/1.1 and TCX parsers on top of the streaming tokenizer. Both return the same shape:
//   { kind: 'gpx'|'tcx', creator, device, truncated, tracks: [Track] }
// A Track is a column store (one array per channel, NaN = not recorded), so a 100k-point file stays compact:
//   { name, type, sport, id, n, t (ms), lat, lon, ele, dist, hr, cad, pwr, spd, atemp, seg (segment number),
//     laps: [{time, dist, cal, maxSpeed}] }.  Channels that never had a value are null after seal().
import { saxParse } from './xml.js';

export class TrackError extends Error {
  constructor(msg, skip = false) { super(msg); this.skip = skip; }   // skip: not an activity (route, waypoints), not a corrupt file
}

const CHANNELS = ['t', 'lat', 'lon', 'ele', 'dist', 'hr', 'cad', 'pwr', 'spd', 'atemp'];

class Track {
  constructor() {
    this.name = null; this.type = null; this.sport = null; this.id = null; this.notes = null; this.n = 0; this.laps = [];
    for (const c of CHANNELS) this[c] = [];
    this.seg = [];
    this.has = new Set();
  }
  /** pt: {t, lat, lon, ele, ...}; absent / non-finite values are stored as NaN */
  push(pt, seg) {
    this.n++;
    for (const c of CHANNELS) {
      const v = pt[c];
      if (v === undefined || v === null || !Number.isFinite(v)) this[c].push(NaN);
      else { this[c].push(v); this.has.add(c); }
    }
    this.seg.push(seg);
  }
  seal() { for (const c of CHANNELS) if (c !== 't' && !this.has.has(c)) this[c] = null; return this; }
}

/** ISO 8601 → ms; a timestamp without zone designator is UTC (Date.parse would use the local zone). */
export function parseTime(s) {
  if (!s) return NaN;
  s = s.trim();
  if (!/(Z|[+-]\d\d(:?\d\d)?)$/i.test(s)) s += 'Z';
  return Date.parse(s);
}
const num = (s) => { if (s === '' || s === undefined) return NaN; const v = Number(s); return Number.isFinite(v) ? v : NaN; };

const DEVICE_RE = /(Garmin (?:Edge|Forerunner|fenix|epix|vivo|Venu|Instinct|Enduro)[\w \-+]*|Wahoo[\w \-]*|ELEMNT[\w \-]*|Hammerhead[\w \-]*|Karoo[\w \-]*|Zwift|Polar [\w \-]+|COROS [\w \-]+|Suunto [\w \-]+|Apple Watch[\w \-]*)/i;

// ── GPX ────────────────────────────────────────────────────────────────────────────────────────────
export function parseGpx(u8) {
  const out = { kind: 'gpx', creator: null, device: null, truncated: false, tracks: [] };
  let trk = null, seg = 0, pt = null;
  const { complete } = saxParse(u8, {
    open(name, attrs) {
      if (name === 'gpx') out.creator = attrs.creator || null;
      else if (name === 'trk') { trk = new Track(); seg = 0; }
      else if (name === 'trkseg' && trk) seg++;
      else if (name === 'trkpt' && trk) pt = { lat: num(attrs.lat), lon: num(attrs.lon) };
    },
    close(name, text, path) {
      if (pt) {                                         // inside a trackpoint
        switch (name) {
          case 'ele': pt.ele = num(text); break;
          case 'time': pt.t = parseTime(text); break;
          case 'hr': case 'heartrate': pt.hr = num(text); break;
          case 'cad': case 'cadence': pt.cad = num(text); break;
          case 'power': case 'watts': case 'PowerInWatts': pt.pwr = num(text); break;
          case 'atemp': pt.atemp = num(text); break;
          case 'speed': pt.spd = num(text); break;      // m/s
          case 'trkpt': trk.push(pt, seg); pt = null; break;
          default:
        }
      } else if (trk) {
        const parent = path[path.length - 2];
        if (name === 'name' && parent === 'trk') trk.name = text || null;
        else if (name === 'type' && parent === 'trk') trk.type = text || null;
        else if (name === 'trk') { if (trk.n) out.tracks.push(trk.seal()); trk = null; }
      }
    },
  });
  out.truncated = !complete;
  if (!out.tracks.length) throw new TrackError('no track points (trk/trkseg/trkpt) in GPX: route or waypoints only', true);
  const m = out.creator && DEVICE_RE.exec(out.creator);
  out.device = m ? m[1].trim() : null;
  return out;
}

// ── TCX ────────────────────────────────────────────────────────────────────────────────────────────
export function parseTcx(u8) {
  const out = { kind: 'tcx', creator: null, device: null, truncated: false, tracks: [] };
  let trk = null, seg = 0, pt = null, lap = null, inCreator = false;
  const { complete } = saxParse(u8, {
    open(name, attrs, path) {
      switch (name) {
        case 'Activity': trk = new Track(); trk.sport = attrs.Sport || null; seg = 0; inCreator = false; break;
        case 'Lap': if (trk) { lap = { time: NaN, dist: NaN, cal: NaN, maxSpeed: NaN }; trk.laps.push(lap); } break;
        case 'Track': if (trk) seg++; break;
        case 'Trackpoint': if (trk) pt = {}; break;
        case 'Creator': if (trk && path[path.length - 2] === 'Activity') inCreator = true; break;
        default:
      }
    },
    close(name, text, path) {
      const parent = path[path.length - 2];
      if (pt) {
        if (name === 'Trackpoint') { trk.push(pt, seg); pt = null; return; }
        if (name === 'Time' && parent === 'Trackpoint') pt.t = parseTime(text);
        else if (name === 'LatitudeDegrees') pt.lat = num(text);
        else if (name === 'LongitudeDegrees') pt.lon = num(text);
        else if (name === 'AltitudeMeters') pt.ele = num(text);
        else if (name === 'DistanceMeters' && parent === 'Trackpoint') pt.dist = num(text);
        else if (name === 'Value' && parent === 'HeartRateBpm') pt.hr = num(text);
        else if (name === 'Cadence' && parent === 'Trackpoint') pt.cad = num(text);     // bike cadence
        else if (name === 'RunCadence') pt.cad = num(text);                              // ActivityExtension v2
        else if (name === 'Watts') pt.pwr = num(text);                                   // TPX/Watts
        else if (name === 'Speed' && parent === 'TPX') pt.spd = num(text);
        return;
      }
      if (!trk) return;
      if (lap && parent === 'Lap') {
        if (name === 'TotalTimeSeconds') lap.time = num(text);
        else if (name === 'DistanceMeters') lap.dist = num(text);
        else if (name === 'Calories') lap.cal = num(text);
        else if (name === 'MaximumSpeed') lap.maxSpeed = num(text);
      }
      if (name === 'Lap') lap = null;
      else if (name === 'Id' && parent === 'Activity') trk.id = text || null;
      else if (name === 'Notes' && parent === 'Activity') trk.notes = text || null;
      else if (name === 'Name' && inCreator && parent === 'Creator') out.device = text || out.device;
      else if (name === 'Creator') inCreator = false;
      else if (name === 'Activity') { if (trk.n) out.tracks.push(trk.seal()); trk = null; }
    },
  });
  out.truncated = !complete;
  if (!out.tracks.length) throw new TrackError('no Activity with trackpoints in TCX (course or empty file)', true);
  return out;
}

/** Sniff by content (the first KB), so a mis-named file still works. */
export function sniffKind(u8) {
  const head = new TextDecoder('utf-8').decode(u8.subarray(0, 4096));
  if (/<TrainingCenterDatabase[\s>]/.test(head)) return 'tcx';
  if (/<gpx[\s>]/.test(head)) return 'gpx';
  return null;
}
