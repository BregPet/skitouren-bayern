// Key figures and the terrain profile of a tour line. Pure: no three.js, no DOM.

import { toModel, toLonLat, groundScale } from '../geo/mercator.js';
import { regionAt } from './regions.js';

export const PROFILE_STEP_M = 25;
export const CORRIDOR_M = 100;
export const ASCENT_HYSTERESIS_M = 10;

/** Points every `step_m` true metres along a lon/lat line, as model coordinates. Keeps both ends. */
export function resampleLine(line, step_m = PROFILE_STEP_M) {
  if (line.length === 0) return { points: [], length_m: 0 };
  const pts = line.map(([lon, lat]) => toModel(lon, lat));
  const scale = groundScale(line[Math.floor(line.length / 2)][1]);
  const out = [pts[0]];
  let total = 0; // true metres walked so far
  let next = step_m; // distance of the next sample
  for (let i = 1; i < pts.length; i++) {
    const [x0, z0] = pts[i - 1];
    const [x1, z1] = pts[i];
    const seg = Math.hypot(x1 - x0, z1 - z0) * scale;
    while (seg > 0 && next <= total + seg) {
      const t = (next - total) / seg;
      out.push([x0 + t * (x1 - x0), z0 + t * (z1 - z0)]);
      next += step_m;
    }
    total += seg;
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (pts.length > 1 && Math.hypot(last[0] - tail[0], last[1] - tail[1]) * scale > 1e-6) out.push(last);
  return { points: out, length_m: total };
}

/** Total ascent and descent, ignoring wiggles smaller than the hysteresis. */
export function ascentDescent(ele, hysteresis_m = ASCENT_HYSTERESIS_M) {
  let ascent = 0, descent = 0;
  let ref = ele.find(Number.isFinite);
  if (ref === undefined) return { ascent_m: 0, descent_m: 0 };
  for (const e of ele) {
    if (!Number.isFinite(e)) continue;
    if (e - ref >= hysteresis_m) { ascent += e - ref; ref = e; }
    else if (ref - e >= hysteresis_m) { descent += ref - e; ref = e; }
  }
  return { ascent_m: ascent, descent_m: descent };
}

/** The line as given, or reversed so that it starts at its lower end. */
export function orientUphill(line, hf) {
  if (line.length < 2) return line;
  const a = hf.heightAtLonLat(...line[0]);
  const b = hf.heightAtLonLat(...line[line.length - 1]);
  return Number.isFinite(a) && Number.isFinite(b) && a > b ? line.slice().reverse() : line;
}

// Offsets (in units of the corridor radius) at which the corridor slope is probed: the point
// itself plus two rings of eight directions.
const RING = [];
for (const r of [0.5, 1]) {
  for (let k = 0; k < 8; k++) RING.push([r * Math.cos((k * Math.PI) / 4), r * Math.sin((k * Math.PI) / 4)]);
}

/**
 * Terrain along a tour, sampled every `step_m` metres.
 * `slope` and `aspect` describe the terrain at the sample (not the direction of travel);
 * `corridorSlope` is the steepest terrain within `corridor_m` of it.
 * @param {number[][]} line [[lon, lat], ...], start first
 * @param {object} hf Heightfield covering the line (zoom 13 for tour figures)
 * @param {{regions?:object[], step_m?:number, corridor_m?:number}} [opts]
 */
export function tourProfile(line, hf, { regions = [], step_m = PROFILE_STEP_M, corridor_m = CORRIDOR_M } = {}) {
  const { points, length_m } = resampleLine(line, step_m);
  const n = points.length;
  const ele = new Array(n), slope = new Array(n), corridorSlope = new Array(n), aspect = new Array(n), region = new Array(n);
  let top = -1;
  for (let i = 0; i < n; i++) {
    const [x, z] = points[i];
    const h = hf.heightAt(x, z);
    const sa = hf.slopeAspectAt(x, z);
    let steepest = Number.isFinite(sa.slopeDeg) ? sa.slopeDeg : 0;
    for (const [dx, dz] of RING) {
      const s = hf.slopeAspectAt(x + dx * corridor_m, z + dz * corridor_m).slopeDeg;
      if (s > steepest) steepest = s;
    }
    ele[i] = Number.isFinite(h) ? Math.round(h) : null;
    slope[i] = Number.isFinite(sa.slopeDeg) ? Math.round(sa.slopeDeg) : null;
    aspect[i] = Number.isFinite(sa.aspectDeg) ? Math.round(sa.aspectDeg) % 360 : null;
    corridorSlope[i] = Math.round(steepest);
    region[i] = regionAt(regions, x, z)?.index ?? 0;
    if (ele[i] !== null && (top < 0 || ele[i] > ele[top])) top = i;
  }
  const finite = ele.filter((e) => e !== null);
  const { ascent_m, descent_m } = ascentDescent(finite);
  const pointOf = (i) => {
    const [x, z] = points[i];
    const [lon, lat] = toLonLat(x, z);
    return { lon: +lon.toFixed(5), lat: +lat.toFixed(5), ele_m: ele[i], x: Math.round(x), z: Math.round(z) };
  };
  return {
    length_m: Math.round(length_m),
    ascent_m: Math.round(ascent_m),
    descent_m: Math.round(descent_m),
    minEle_m: finite.length ? Math.min(...finite) : null,
    maxEle_m: finite.length ? Math.max(...finite) : null,
    start: n ? pointOf(0) : null,
    end: n ? pointOf(n - 1) : null,
    top: top >= 0 ? { ...pointOf(top), index: top } : null,
    profile: { step_m, ele, slope, corridorSlope, aspect, region },
  };
}

/** Share of the profile samples per region index, as { index: share }. */
export function regionShares(profile) {
  const counts = {};
  for (const r of profile.region) counts[r] = (counts[r] ?? 0) + 1;
  const n = profile.region.length || 1;
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, +(v / n).toFixed(3)]));
}
