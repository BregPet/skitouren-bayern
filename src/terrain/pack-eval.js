// Plain-JS twin of the pack logic in the terrain shader (src/terrain/glsl/gefahr.js,
// gefahrenstellen.js, schnee.js). Pure: no three.js, no DOM.
//
// Both sides read the same textures, laid out as CONTRACT.md says:
//   bulletin pack  16 x 11 RGBA float, row = region index (row 0 = no region)
//     texels 0-2 / 3-5   am / pm bands: (lower_m, rating, blend at the lower bound in m, used)
//     texels 6,8,10,12   problem: (aspectMask, lower_m, upper_m, type index + 1; 7 and 8 are no hazards)
//     texels 7,9,11,13   problem: (period mask 1 am | 2 pm, blend lower, blend upper, used)
//     texel 14           (am band count, pm band count, problem count, treeline_m)
//     texel 15           (max am, max pm, 0, 0)
//   snow pack      W x H RGBA float over `bounds`, texel = (snowline_m, gradient_cm_per_m, conf, cap_cm)
// The mockup renders the layers flat into a float target and compares the pixels with these
// functions, so any change here needs the same change in the GLSL (and the other way round).
//
// Rules shared with src/domain/classify.js: a band covers lower <= ele < upper (hard step in
// evalBands, like ratingAt); a bound with a blend value b (100 m at a "treeline" bound) is drawn
// as a soft transition from bound - b to bound + b.

import { PROBLEM_MIN_SLOPE_DEG } from '../domain/classify.js';

/** Open elevation bounds are stored as -PACK_OPEN_M / +PACK_OPEN_M. */
export const PACK_OPEN_M = 1e5;
/** Packed problem types above this are no hazards (no_distinct_avalanche_problem, favourable_situation). */
export const HAZARD_TYPE_MAX = 6;

const MAX_BANDS = 3;
const MAX_PROBLEMS = 4;
const TEXEL_PROBLEMS = 6;
const TEXEL_COUNTS = 14;
const TEXEL_MAX = 15;
const PERIOD_INDEX = { am: 0, pm: 1 };

/** Offset of a texel in the bulletin pack, or -1 when there is no such row. */
function rowOffset(pack, regionIndex) {
  if (!pack || !pack.data || !Number.isInteger(regionIndex)) return -1;
  if (regionIndex < 1 || regionIndex >= pack.height) return -1;
  return regionIndex * pack.width * 4;
}

/** GLSL smoothstep. */
function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 0 below a lower bound, 1 above: soft from bound - blend to bound + blend, hard (bound inclusive) without a blend. */
function above(bound, blend, ele) {
  return blend > 0 ? smoothstep(bound - blend, bound + blend, ele) : ele >= bound ? 1 : 0;
}

/** 1 below an upper bound, 0 above; without a blend the bound itself is inside. */
function below(bound, blend, ele) {
  return blend > 0 ? 1 - smoothstep(bound - blend, bound + blend, ele) : ele <= bound ? 1 : 0;
}

/** Calls fn(offsetA, offsetB) for every problem slot of a region that is a hazard in the period. */
function forEachProblem(pack, regionIndex, period, fn) {
  const row = rowOffset(pack, regionIndex);
  const p = PERIOD_INDEX[period];
  if (row < 0 || p === undefined) return;
  const d = pack.data;
  const count = Math.min(MAX_PROBLEMS, d[row + TEXEL_COUNTS * 4 + 2]);
  for (let k = 0; k < count; k++) {
    const a = row + (TEXEL_PROBLEMS + 2 * k) * 4;
    const b = a + 4;
    if (!(d[b + 3] > 0.5)) continue;                       // slot not used
    if (d[a + 3] > HAZARD_TYPE_MAX + 0.5) continue;        // not a hazard
    if (((Math.round(d[b]) >> p) & 1) !== 1) continue;     // other period
    fn(a, b);
  }
}

const validSpot = (ele_m, sector, steepDeg) =>
  Number.isFinite(ele_m) && Number.isInteger(sector) && sector >= 0 && sector <= 7 && steepDeg >= PROBLEM_MIN_SLOPE_DEG;

const clampRating = (value) => Math.min(5, Math.max(0, Math.round(value) || 0));

/** Calls fn(lower_m, rating, blend_m) for every used band of a region and period, bottom up. */
function forEachBand(pack, regionIndex, period, fn) {
  const row = rowOffset(pack, regionIndex);
  const p = PERIOD_INDEX[period];
  if (row < 0 || p === undefined) return;
  const d = pack.data;
  const count = Math.min(MAX_BANDS, d[row + TEXEL_COUNTS * 4 + p]);
  for (let k = 0; k < count; k++) {
    const o = row + (p * MAX_BANDS + k) * 4;
    if (d[o + 3] > 0.5) fn(d[o], clampRating(d[o + 1]), d[o + 2]);
  }
}

/**
 * Danger rating 0..5 at an elevation: the rating of the highest band whose lower bound the
 * elevation reaches (lower bound inclusive, like ratingAt). Blend values are ignored here.
 * @param {{data:Float32Array,width:number,height:number}|null} pack packBulletin result
 * @param {number} regionIndex 1..10 (0 = no region)
 * @param {'am'|'pm'} period
 * @param {number} ele_m
 */
export function evalBands(pack, regionIndex, period, ele_m) {
  let rating = 0;
  if (!Number.isFinite(ele_m)) return rating;
  forEachBand(pack, regionIndex, period, (lower, bandRating) => {
    if (ele_m >= lower) rating = bandRating;
  });
  return rating;
}

/**
 * What the shader draws: weight of every rating 0..5 at an elevation (sums to 1). A bound with a
 * blend value (treeline) fades between its two bands; index 0 is "nothing".
 * @returns {number[]} six weights
 */
export function bandWeights(pack, regionIndex, period, ele_m) {
  const w = [1, 0, 0, 0, 0, 0];
  if (!Number.isFinite(ele_m)) return w;
  forEachBand(pack, regionIndex, period, (lower, rating, blend) => {
    const t = above(lower, blend, ele_m);
    if (t === 0) return;
    for (let r = 0; r < 6; r++) w[r] *= 1 - t;
    w[rating] += t;
  });
  return w;
}

/** Highest rating of a region in a period (texel 15). */
export function maxRating(pack, regionIndex, period) {
  const row = rowOffset(pack, regionIndex);
  const p = PERIOD_INDEX[period];
  if (row < 0 || p === undefined) return 0;
  return clampRating(pack.data[row + TEXEL_MAX * 4 + p]);
}

/**
 * Weight 0..1 with which the shader marks a spot as a problem zone: the largest weight over the
 * region's hazard problems. Aspect sector, period and steepness are hard tests; an elevation
 * bound with a blend value fades.
 * @param {{ele_m:number, sector:number, steepDeg:number}} spot sector 0..7 = N, NE, .. NW
 */
export function problemWeight(pack, regionIndex, period, { ele_m, sector, steepDeg } = {}) {
  let weight = 0;
  if (!validSpot(ele_m, sector, steepDeg)) return weight;
  forEachProblem(pack, regionIndex, period, (a, b) => {
    const d = pack.data;
    if (((Math.round(d[a]) >> sector) & 1) !== 1) return;
    weight = Math.max(weight, above(d[a + 1], d[b + 1], ele_m) * below(d[a + 2], d[b + 2], ele_m));
  });
  return weight;
}

/**
 * Does any of the region's hazard problems apply to a spot in the period? Hard test: sector in
 * the aspect mask, lower_m <= ele_m <= upper_m, steepness at least PROBLEM_MIN_SLOPE_DEG. Blend
 * values are ignored, packed types 7 and 8 are skipped.
 */
export function evalProblem(pack, regionIndex, period, { ele_m, sector, steepDeg } = {}) {
  let applies = false;
  if (!validSpot(ele_m, sector, steepDeg)) return applies;
  forEachProblem(pack, regionIndex, period, (a) => {
    const d = pack.data;
    if (((Math.round(d[a]) >> sector) & 1) !== 1) return;
    if (ele_m >= d[a + 1] && ele_m <= d[a + 2]) applies = true;
  });
  return applies;
}

/**
 * Snow depth and confidence at a model position: the four texels around (x, z) are blended
 * bilinearly (texel centres spread evenly inside `bounds`, edge values hold outside), then
 * hs = clamp(gradient * (ele - snowline), 0, cap).
 * `conf` is the texel confidence. If the pack also carries `support = { minEle_m, maxEle_m,
 * margin_m = 300 }` (the stations' elevation range, not part of packSnow itself), the confidence
 * falls off outside that range as conf / (1 + (outside / margin)^2), like snowAt in
 * src/domain/snow.js. `pack.strength` is a display factor and plays no part here.
 * @param {{data:Float32Array,width:number,height:number,bounds:{x0:number,z0:number,x1:number,z1:number}}|null} pack packSnow result
 * @returns {{hs_cm:number, conf:number}}
 */
export function evalSnow(pack, x, z, ele_m) {
  if (!pack || !pack.data || !pack.bounds || !Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(ele_m)) {
    return { hs_cm: 0, conf: 0 };
  }
  const { data, width, height, bounds } = pack;
  const fu = Math.min(width - 1, Math.max(0, ((x - bounds.x0) / (bounds.x1 - bounds.x0)) * width - 0.5));
  const fv = Math.min(height - 1, Math.max(0, ((z - bounds.z0) / (bounds.z1 - bounds.z0)) * height - 0.5));
  const i0 = Math.min(Math.floor(fu), Math.max(0, width - 2));
  const j0 = Math.min(Math.floor(fv), Math.max(0, height - 2));
  const i1 = Math.min(i0 + 1, width - 1);
  const j1 = Math.min(j0 + 1, height - 1);
  const tx = fu - i0;
  const tz = fv - j0;
  const texel = (i, j, c) => data[(j * width + i) * 4 + c];
  const mix = (c) =>
    (texel(i0, j0, c) * (1 - tx) + texel(i1, j0, c) * tx) * (1 - tz) +
    (texel(i0, j1, c) * (1 - tx) + texel(i1, j1, c) * tx) * tz;
  const snowline = mix(0);
  const gradient = mix(1);
  let conf = mix(2);
  const cap = mix(3);
  const s = pack.support;
  if (s && Number.isFinite(s.minEle_m) && Number.isFinite(s.maxEle_m)) {
    const q = Math.max(0, s.minEle_m - ele_m, ele_m - s.maxEle_m) / (s.margin_m ?? 300);
    conf /= 1 + q * q;
  }
  return { hs_cm: Math.min(cap, Math.max(0, gradient * (ele_m - snowline))), conf };
}

/**
 * Aspect sector 0..7 (N, NE, E, SE, S, SW, W, NW) of a surface normal's horizontal part:
 * aspect = atan2(nx, -nz), sectors centred on their direction. Flat ground (0, 0) is sector 0.
 */
export function sectorOfNormal(nx, nz) {
  const aspect = Math.atan2(nx, -nz || 0) * (180 / Math.PI);
  return (Math.floor(aspect / 45 + 0.5) + 8) % 8;
}
