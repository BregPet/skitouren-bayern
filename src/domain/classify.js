// Shared classification rules: aspect sectors, slope and snow classes, danger rating by elevation,
// avalanche problem zones. Pure: no three.js, no DOM. The terrain shader implements the same rules
// on the texture written by packBulletin (src/domain/bulletin.js).

/** Aspect sectors; index i is bit i of an aspectMask. */
export const SECTORS = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);

/** A problem zone is only drawn on slopes at least this steep. */
export const PROBLEM_MIN_SLOPE_DEG = 30;
/** Half-width of the soft transition the shader draws around a "treeline" bound (bound - blend to bound + blend). */
export const TREELINE_BLEND_M = 100;
/** Lower limits of the steepness classes. */
export const SLOPE_CLASSES_DEG = Object.freeze([30, 35, 40]);
/** Colours of the steepness classes, same order. */
export const SLOPE_COLORS = Object.freeze(['#f5d800', '#f08a00', '#d9001b']);
/** Lower limits of snow depth classes 1..6; class 0 is "no snow". */
export const SNOW_CLASSES_CM = Object.freeze([1, 20, 50, 100, 150, 200]);
/** Colours of snow depth classes 1..6, same order. */
export const SNOW_COLORS = Object.freeze(['#eef4f8', '#dceaf5', '#b9d6ee', '#86b8e4', '#5590d6', '#3b5fc0']);
/** EAWS danger scale colours. */
export const DANGER_COLORS = Object.freeze({ 1: '#ccff66', 2: '#ffff00', 3: '#ff9900', 4: '#ff0000', 5: '#73161b' });

const R2D = 180 / Math.PI;

/**
 * Sector 0..7 of an aspect in degrees clockwise from north; each sector is centred on its
 * direction (N covers 337.5..22.5). Returns -1 when the aspect is not a finite number.
 */
export function sectorOfAspect(aspectDeg) {
  if (!Number.isFinite(aspectDeg)) return -1;
  return Math.round((((aspectDeg % 360) + 360) % 360) / 45) % 8;
}

/**
 * Aspect (downhill compass direction) of a surface normal's horizontal part, degrees in [0, 360).
 * Model frame: x = east, z = south. Flat ground (0, 0) yields 0; NaN in gives NaN out.
 */
export function aspectOfNormal(nx, nz) {
  const north = nz === 0 ? 0 : -nz; // avoid -0, which would turn flat ground into 180
  return ((Math.atan2(nx, north) * R2D) + 360) % 360;
}

/** Bit mask of sector names; anything that is not a sector name is ignored. */
export function aspectMask(aspects) {
  if (!Array.isArray(aspects)) return 0;
  let mask = 0;
  for (const aspect of aspects) {
    if (typeof aspect !== 'string') continue;
    const i = SECTORS.indexOf(aspect.trim().toUpperCase());
    if (i >= 0) mask |= 1 << i;
  }
  return mask;
}

/** Snow depth class 0..6: the number of SNOW_CLASSES_CM limits that hs_cm reaches. */
export function snowClass(hs_cm) {
  if (!Number.isFinite(hs_cm)) return 0;
  let cls = 0;
  while (cls < SNOW_CLASSES_CM.length && hs_cm >= SNOW_CLASSES_CM[cls]) cls++;
  return cls;
}

// Open bounds are -Infinity / +Infinity; JSON turns both into null, so null counts as open too.
const lowerOf = (o) => o.lower_m ?? -Infinity;
const upperOf = (o) => o.upper_m ?? Infinity;

/**
 * Danger rating 0..5 of a region at an elevation. A band covers lower_m <= ele_m < upper_m; the
 * treeline is a hard step here (the shader blends it over TREELINE_BLEND_M).
 * @param {object|null} regionBulletin RegionBulletin from normalizeBulletin
 * @param {'am'|'pm'} period
 * @param {number} ele_m
 */
export function ratingAt(regionBulletin, period, ele_m) {
  const bands = regionBulletin?.bands?.[period];
  if (!Array.isArray(bands) || !Number.isFinite(ele_m)) return 0;
  for (const band of bands) {
    if (!band || ele_m < lowerOf(band) || !(ele_m < upperOf(band))) continue;
    return Number.isInteger(band.rating) && band.rating >= 0 && band.rating <= 5 ? band.rating : 0;
  }
  return 0;
}

/**
 * Does an avalanche problem apply to a spot? True when the problem is valid in the period, the
 * elevation is inside its bounds (inclusive), the sector is in its aspect mask and the slope
 * reaches PROBLEM_MIN_SLOPE_DEG. A criterion left `undefined` is not tested; NaN never matches.
 * @param {object} problem Problem from normalizeBulletin
 * @param {'am'|'pm'} period
 * @param {{ele_m?:number, sector?:number, slopeDeg?:number}} [spot]
 */
export function problemApplies(problem, period, spot) {
  const { ele_m, sector, slopeDeg } = spot ?? {};
  if (!problem || typeof problem.period !== 'string') return false;
  if (problem.period !== 'all_day' && problem.period !== period) return false;
  if (ele_m !== undefined && !(ele_m >= lowerOf(problem) && ele_m <= upperOf(problem))) return false;
  if (sector !== undefined) {
    if (!Number.isInteger(sector) || sector < 0 || sector > 7) return false;
    if (((problem.aspectMask >> sector) & 1) !== 1) return false;
  }
  if (slopeDeg !== undefined && !(slopeDeg >= PROBLEM_MIN_SLOPE_DEG)) return false;
  return true;
}
