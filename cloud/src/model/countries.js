// Port of export_static.py's country lookup (first track point, point-in-polygon against
// Natural Earth 110m). Results are cached per activity in track_countries.
import { pyRound } from '../util.js';

export function decodePolylineFirst(s) {
  if (!s || s.length < 2) return null;
  let lat = 0, lon = 0, i = 0;
  for (let axis = 0; axis < 2; axis++) {
    let result = 0, shift = 0;
    while (i < s.length) {
      const b = s.charCodeAt(i) - 63;
      i++;
      result |= (b & 0x1f) << shift;
      shift += 5;
      if (b < 0x20) break;
    }
    const delta = result & 1 ? ~(result >> 1) : result >> 1;
    if (axis === 0) lat += delta; else lon += delta;
  }
  return [lat / 1e5, lon / 1e5];
}

function bbox(rings) {
  let lo0 = Infinity, la0 = Infinity, lo1 = -Infinity, la1 = -Infinity;
  for (const ring of rings) for (const [lon, lat] of ring) {
    if (lon < lo0) lo0 = lon; if (lon > lo1) lo1 = lon; if (lat < la0) la0 = lat; if (lat > la1) la1 = lat;
  }
  return [lo0, la0, lo1, la1];
}
function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi) inside = !inside;
  }
  return inside;
}
function ringCentroid(ring) {
  const n = ring.length;
  if (n < 3) return null;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % n];
    const cross = x1 * y2 - x2 * y1;
    a += cross; cx += (x1 + x2) * cross; cy += (y1 + y2) * cross;
  }
  if (a === 0) return null;
  a /= 2;
  return [cx / (6 * a), cy / (6 * a)];
}

export function loadCountries(geojsonText) {
  const g = JSON.parse(geojsonText);
  const polys = [], centroids = {};
  for (const feat of g.features) {
    const p = feat.properties;
    const iso2 = p.ISO_A2 || p.POSTAL || p.ADM0_A3;
    const name = p.NAME_EN || p.NAME || p.ADMIN;
    if (!iso2 || iso2 === '-99') continue;
    const geom = feat.geometry;
    let polygons;
    if (geom.type === 'Polygon') polygons = [geom.coordinates];
    else if (geom.type === 'MultiPolygon') polygons = geom.coordinates;
    else continue;
    polys.push([iso2, name, bbox(polygons.map((pp) => pp[0])), polygons]);
    let largest = polygons[0];
    for (const pp of polygons) if (pp[0].length > largest[0].length) largest = pp;
    const cc = ringCentroid(largest[0]);
    if (cc) centroids[iso2] = [pyRound(cc[1], 4), pyRound(cc[0], 4)];
  }
  return [polys, centroids];
}

export function countryForPoint(lat, lon, polys) {
  for (const [iso2, name, [lo0, la0, lo1, la1], polygons] of polys) {
    if (!(lo0 <= lon && lon <= lo1 && la0 <= lat && lat <= la1)) continue;
    for (const poly of polygons) {
      if (pointInRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => pointInRing(lon, lat, h))) return [iso2, name];
    }
  }
  return null;
}
