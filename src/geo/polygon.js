// Pure 2D polygon helpers. Pure: no three.js, no DOM.
//
// A ring is an array of [a, b] pairs ([lon, lat] or model [x, z]); it may be closed (GeoJSON
// style, last == first) or open. A polygon is [outerRing, ...holeRings]; a multipolygon is an
// array of polygons, exactly like GeoJSON `MultiPolygon.coordinates`.
// Every function is orientation-agnostic.

/** Even-odd ray cast. Points exactly on an edge may return either value. */
export function pointInRing(pa, pb, ring) {
  let inside = false;
  for (let i = 0, n = ring.length, j = n - 1; i < n; j = i++) {
    const [ai, bi] = ring[i];
    const [aj, bj] = ring[j];
    if (bi > pb !== bj > pb && pa < ((aj - ai) * (pb - bi)) / (bj - bi) + ai) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(pa, pb, polygon) {
  if (!pointInRing(pa, pb, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) if (pointInRing(pa, pb, polygon[i])) return false;
  return true;
}

export function pointInMultiPolygon(pa, pb, multi) {
  for (const polygon of multi) if (pointInPolygon(pa, pb, polygon)) return true;
  return false;
}

/** GeoJSON geometry (Polygon or MultiPolygon) -> multipolygon coordinates. */
export function toMulti(geometry) {
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  throw new TypeError(`toMulti: unsupported geometry type ${geometry.type}`);
}

/** Map every vertex of a multipolygon through fn(a, b) -> [a', b']. */
export function mapMulti(multi, fn) {
  return multi.map((polygon) => polygon.map((ring) => ring.map(([a, b]) => fn(a, b))));
}

/** { minA, maxA, minB, maxB } over all vertices. */
export function multiBBox(multi) {
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  for (const polygon of multi) for (const ring of polygon) for (const [a, b] of ring) {
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  }
  return { minA, maxA, minB, maxB };
}

/** Shoelace sum / 2 (sign depends on orientation and axis convention). */
export function ringSignedArea(ring) {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [a0, b0] = ring[i];
    const [a1, b1] = ring[(i + 1) % n];
    s += a0 * b1 - a1 * b0;
  }
  return s / 2;
}

/** Unsigned area of a multipolygon (holes subtracted). */
export function multiArea(multi) {
  let total = 0;
  for (const polygon of multi) {
    total += Math.abs(ringSignedArea(polygon[0]));
    for (let i = 1; i < polygon.length; i++) total -= Math.abs(ringSignedArea(polygon[i]));
  }
  return total;
}

/** Area centroid of a ring. Falls back to the vertex mean for degenerate rings. */
export function ringCentroid(ring) {
  let a = 0, ca = 0, cb = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [a0, b0] = ring[i];
    const [a1, b1] = ring[(i + 1) % n];
    const c = a0 * b1 - a1 * b0;
    a += c;
    ca += (a0 + a1) * c;
    cb += (b0 + b1) * c;
  }
  if (Math.abs(a) < 1e-12) {
    const n = ring.length;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  return [ca / (3 * a), cb / (3 * a)];
}

/** Centroid of the largest outer ring: a stable anchor for a label. */
export function multiCentroid(multi) {
  let best = null, bestArea = -1;
  for (const polygon of multi) {
    const a = Math.abs(ringSignedArea(polygon[0]));
    if (a > bestArea) { bestArea = a; best = polygon[0]; }
  }
  return ringCentroid(best);
}

/** Distance from point p to segment ab, all [a, b] pairs in the same metric frame. */
export function distPointSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker on an open polyline; tolerance in the units of the coordinates. */
export function simplifyLine(points, tolerance) {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxD = 0, index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distPointSegment(points[i], points[first], points[last]);
      if (d > maxD) { maxD = d; index = i; }
    }
    if (maxD > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
