// Snow depth estimate from station readings (see CONTRACT.md, stream C2). Pure: no three.js, no DOM.
//
// The stations are the only reference; this model fills the space between them and says how far
// it can be trusted. It has three layers:
//
//   1. Pooled hinge over all usable stations: HS = max(0, a (ele - z0)). `a` is the Theil-Sen
//      slope (median of the pairwise slopes) of the stations with snow, `z0` follows from the
//      median intercept. If bare and snowy stations do not interleave in elevation, `z0` is
//      clamped between the highest bare and the lowest snowy station and `a` is then refitted
//      as the median slope through the clamped line.
//   2. Regional offset: n / (n + 3) * median(residual) of the n stations inside a region.
//   3. Local residual: inverse-distance mean of what is left, w = 1 / (d^2 + (3 km)^2) inside
//      25 km, shrunk towards zero where the weights are small.
//
// Layers 2 and 3 shift the linear part before the hinge, so everything is one local snow line:
//   HS(x, z, ele) = clamp(a (ele - snowline(x, z)), 0, cap),  snowline = z0 - (offset + residual) / a
// `snowParamsAt` returns exactly these numbers, `packSnow` writes them into a texture and
// `snowAt` evaluates the same expression, so the map and the cards cannot disagree.
//
// Confidence = spatial part (0.2 for the pooled fit alone, towards 1 next to stations) times an
// elevation part (1 inside the station range, 0.5 at 300 m outside it). Beyond those 300 m the
// result is flagged `extrapolated`. If no station has snow the model draws nothing (confidence 0).

import { regionAt } from './regions.js';
import { dedupeStations, stationAge_h } from './stations.js';

/** A station counts as snow-covered from this depth (first class of SNOW_CLASSES_CM). */
export const SNOW_MIN_CM = 1;
/** Fewer usable stations than this give no model. */
export const MIN_STATIONS = 5;
/** Elevation margin around the station range that still counts as supported. */
export const SUPPORT_MARGIN_M = 300;
/** Reach of a station's residual and the core radius of its weight. */
export const RESIDUAL_RADIUS_M = 25000;
export const RESIDUAL_CORE_M = 3000;
/** Spatial confidence of the pooled fit where no station is within reach. */
export const CONF_POOLED = 0.2;

/** Shrinkage of the regional offset: n / (n + REGION_SHRINK). */
const REGION_SHRINK = 3;
/** Bounds and fallback of the gradient in cm per metre of elevation. */
const A_MIN = 0.005;
const A_MAX = 1;
const A_DEFAULT = 0.05;
/** Station pairs closer in elevation than this say nothing about the gradient. */
const PAIR_MIN_DZ_M = 1;
/** Stations this close above a clamped snow line are left out of the gradient refit. */
const PIVOT_MIN_DZ_M = 50;

const R2 = RESIDUAL_RADIUS_M ** 2;
const CORE2 = RESIDUAL_CORE_M ** 2;
/** Dimensionless weight (1 at the station), lowered so that it reaches 0 at the radius. */
const W_EDGE = CORE2 / (R2 + CORE2);
const weight = (d2) => (d2 < R2 ? CORE2 / (d2 + CORE2) - W_EDGE : 0);
/** Weight sum at which the residual counts half: one station 10 km away. */
const W_HALF = weight(10000 ** 2);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Round to `digits` decimals; never returns -0. */
const round = (v, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
};

/** Median of a non-empty array of numbers (sorts a copy). */
function median(values) {
  const sorted = Float64Array.from(values).sort();
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median of the pairwise slopes d(hs) / d(ele); NaN if no pair differs in elevation. */
function theilSenSlope(stations) {
  const n = stations.length;
  const slopes = new Float64Array((n * (n - 1)) / 2);
  let count = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dz = stations[j].ele_m - stations[i].ele_m;
      if (Math.abs(dz) >= PAIR_MIN_DZ_M) slopes[count++] = (stations[j].hs_cm - stations[i].hs_cm) / dz;
    }
  }
  return count ? median(slopes.subarray(0, count)) : NaN;
}

/**
 * Stations that enter the fit: a depth, an elevation, a position and a reading not older than
 * `maxAge_h` at `now`. The same sensor listed twice counts once.
 */
export function usableStations(stations, { now = new Date(), maxAge_h = 6 } = {}) {
  const list = Array.isArray(stations) ? stations : [];
  return dedupeStations(list.filter((s) => {
    if (!s || !finite(s.hs_cm) || s.hs_cm < 0 || !finite(s.ele_m) || !finite(s.x) || !finite(s.z)) return false;
    const age = stationAge_h(s, now);
    return age !== null && age <= maxAge_h;
  }));
}

/** The shift of the linear part that makes the hinge match a station (bare stations only pull down). */
const shiftNeeded = (station, base) =>
  (station.hs_cm >= SNOW_MIN_CM ? station.hs_cm - base : Math.min(0, station.hs_cm - base));

/** Layers 1 to 3 on stations that are already filtered. No leave-one-out here. */
function fitCore(stations, regions) {
  let minEle = Infinity, maxEle = -Infinity, maxHs = 0, bareMax = -Infinity, snowMin = Infinity;
  const snowy = [];
  for (const s of stations) {
    minEle = Math.min(minEle, s.ele_m);
    maxEle = Math.max(maxEle, s.ele_m);
    maxHs = Math.max(maxHs, s.hs_cm);
    if (s.hs_cm >= SNOW_MIN_CM) {
      snowy.push(s);
      snowMin = Math.min(snowMin, s.ele_m);
    } else {
      bareMax = Math.max(bareMax, s.ele_m);
    }
  }
  const model = {
    n: stations.length, z0_m: maxEle, a_cm_per_m: 0, cap_cm: 0, regionOffset_cm: {},
    residuals: stations.map((s) => ({ x: s.x, z: s.z, r_cm: 0 })),
    support: { minEle_m: minEle, maxEle_m: maxEle },
    regions,
  };
  if (!snowy.length) return model;

  let a = theilSenSlope(snowy);
  a = clamp(finite(a) ? a : A_DEFAULT, A_MIN, A_MAX);
  let z0 = median(snowy.map((s) => s.ele_m - s.hs_cm / a));
  if (bareMax <= snowMin) {
    const clamped = clamp(z0, bareMax, snowMin);
    if (clamped !== z0) {
      z0 = clamped;
      const slopes = snowy.filter((s) => s.ele_m - z0 >= PIVOT_MIN_DZ_M).map((s) => s.hs_cm / (s.ele_m - z0));
      if (slopes.length) a = clamp(median(slopes), A_MIN, A_MAX);
    }
  }
  a = round(a, 6);
  z0 = round(z0, 1);
  const pooled = (s) => a * (s.ele_m - z0);

  const offsets = {};
  for (const region of regions ?? []) {
    const shifts = stations.filter((s) => s.regionId === region.id).map((s) => shiftNeeded(s, pooled(s)));
    if (shifts.length) offsets[region.id] = round((shifts.length / (shifts.length + REGION_SHRINK)) * median(shifts), 1);
  }

  model.z0_m = z0;
  model.a_cm_per_m = a;
  model.cap_cm = Math.ceil(1.5 * maxHs + 20);
  model.regionOffset_cm = offsets;
  model.residuals = stations.map((s) => ({
    x: s.x, z: s.z, r_cm: round(shiftNeeded(s, pooled(s) + (offsets[s.regionId] ?? 0)), 1),
  }));
  return model;
}

/**
 * The local hinge at a point: HS = clamp(gradient * (ele - snowline), 0, cap). `conf` is the
 * spatial confidence only (no elevation part). This is one texel of `packSnow`.
 */
export function snowParamsAt(model, x, z) {
  const a = model?.a_cm_per_m;
  if (!(a > 0)) return { snowline_m: finite(model?.z0_m) ? model.z0_m : 0, gradient_cm_per_m: 0, conf: 0, cap_cm: 0 };
  if (!finite(x) || !finite(z)) return { snowline_m: model.z0_m, gradient_cm_per_m: a, conf: 0, cap_cm: model.cap_cm };

  let sum = 0, weighted = 0;
  for (const r of model.residuals) {
    const dx = r.x - x, dz = r.z - z;
    const w = weight(dx * dx + dz * dz);
    sum += w;
    weighted += w * r.r_cm;
  }
  // Inverse-distance mean, shrunk by sum / (sum + W_HALF): it fades to zero at the radius.
  const residual = weighted / (sum + W_HALF);
  const near = sum / (sum + W_HALF);

  let offset = 0;
  if (model.regions) {
    const id = regionAt(model.regions, x, z)?.id;
    if (id !== undefined) offset = model.regionOffset_cm[id] ?? 0;
  }
  return {
    snowline_m: model.z0_m - (offset + residual) / a,
    gradient_cm_per_m: a,
    conf: CONF_POOLED + (1 - CONF_POOLED) * near,
    cap_cm: model.cap_cm,
  };
}

/**
 * Estimated snow depth at model point (x, z) and elevation `ele_m`.
 * @returns {{hs_cm:number, conf:number, extrapolated:boolean}} conf in 0..1; `extrapolated` is true
 *   more than 300 m below the lowest or above the highest station. Never NaN: without a model or
 *   with a non-finite input the answer is depth 0 with confidence 0.
 */
export function snowAt(model, x, z, ele_m) {
  if (!model || !finite(x) || !finite(z) || !finite(ele_m)) return { hs_cm: 0, conf: 0, extrapolated: true };
  const p = snowParamsAt(model, x, z);
  const outside = Math.max(0, model.support.minEle_m - ele_m, ele_m - model.support.maxEle_m);
  return {
    hs_cm: clamp(p.gradient_cm_per_m * (ele_m - p.snowline_m), 0, p.cap_cm),
    conf: p.conf / (1 + (outside / SUPPORT_MARGIN_M) ** 2),
    extrapolated: outside > SUPPORT_MARGIN_M,
  };
}

/** Leave-one-out on stations that are already filtered: refit without each one and predict it. */
function leaveOneOut(usable, regions) {
  if (usable.length - 1 < MIN_STATIONS) return [];
  return usable.map((station, i) => {
    const model = fitCore(usable.filter((_, j) => j !== i), regions);
    return { station, pred_cm: snowAt(model, station.x, station.z, station.ele_m).hs_cm };
  });
}

function summarize(predictions) {
  const n = predictions.length;
  if (!n) return { mae_cm: null, bias_cm: null, n: 0 };
  let abs = 0, signed = 0;
  for (const { station, pred_cm } of predictions) {
    abs += Math.abs(pred_cm - station.hs_cm);
    signed += pred_cm - station.hs_cm;
  }
  return { mae_cm: round(abs / n, 1), bias_cm: round(signed / n, 1), n };
}

const regionList = (regions) => (Array.isArray(regions) && regions.length ? regions : null);

/**
 * Fit the snow model. Pass `regions` (Region[]) to get regional offsets; the model keeps the list
 * as `model.regions` because `snowAt` and `packSnow` need the polygons to look a point up.
 * Without it the model has no regional layer.
 * @param {object[]} stations Station[] from normalizeStations (not modified)
 * @param {{now?: Date, maxAge_h?: number, regions?: object[]}} [options]
 * @returns {object|null} SnowModel, or null with fewer than MIN_STATIONS usable stations
 */
export function fitSnow(stations, { now = new Date(), maxAge_h = 6, regions = null } = {}) {
  const usable = usableStations(stations, { now, maxAge_h });
  if (usable.length < MIN_STATIONS) return null;
  const list = regionList(regions);
  const core = fitCore(usable, list);
  return {
    n: core.n,
    z0_m: core.z0_m,
    a_cm_per_m: core.a_cm_per_m,
    cap_cm: core.cap_cm,
    regionOffset_cm: core.regionOffset_cm,
    residuals: core.residuals,
    support: core.support,
    loo: summarize(leaveOneOut(usable, list)),
    fittedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    regions: list,
  };
}

/**
 * Leave-one-out prediction of every usable station, in station order.
 * `err_cm` = predicted - measured. Empty if a refit would have too few stations.
 */
export function looPredictions(stations, { now = new Date(), maxAge_h = 6, regions = null } = {}) {
  return leaveOneOut(usableStations(stations, { now, maxAge_h }), regionList(regions)).map(({ station, pred_cm }) => ({
    id: station.id,
    name: station.name,
    regionId: station.regionId ?? null,
    ele_m: station.ele_m,
    hs_cm: station.hs_cm,
    pred_cm: round(pred_cm, 1),
    err_cm: round(pred_cm - station.hs_cm, 1),
  }));
}

/**
 * Leave-one-out error of the whole method (same options as fitSnow): mean absolute error and
 * bias (predicted - measured) in cm over `n` stations; null values if n is 0.
 */
export function looError(stations, { now = new Date(), maxAge_h = 6, regions = null } = {}) {
  return summarize(leaveOneOut(usableStations(stations, { now, maxAge_h }), regionList(regions)));
}

/**
 * Local hinge parameters on a regular grid for the terrain shader.
 * Texel (i, j) at index 4 * (j * width + i) = (snowline_m, gradient_cm_per_m, conf, cap_cm) at
 * x = x0 + (i + 0.5) / width * (x1 - x0), z = z0 + (j + 0.5) / height * (z1 - z0).
 * The shader computes hs = clamp(gradient * (ele - snowline), 0, cap). `conf` is the spatial
 * confidence; the elevation part is left to the shader, which reads the stations' elevation
 * range from `support = { minEle_m, maxEle_m, margin_m }` (null without a model).
 * @param {object|null} model SnowModel; null gives a texture that draws nothing
 * @param {{x0:number,z0:number,x1:number,z1:number}} bounds model metres
 */
export function packSnow(model, bounds, { width = 64, height = 20 } = {}) {
  const data = new Float32Array(width * height * 4);
  const { x0, z0, x1, z1 } = bounds;
  for (let j = 0; j < height; j++) {
    const z = z0 + ((j + 0.5) / height) * (z1 - z0);
    for (let i = 0; i < width; i++) {
      const p = snowParamsAt(model, x0 + ((i + 0.5) / width) * (x1 - x0), z);
      const o = 4 * (j * width + i);
      data[o] = p.snowline_m;
      data[o + 1] = p.gradient_cm_per_m;
      data[o + 2] = p.conf;
      data[o + 3] = p.cap_cm;
    }
  }
  const support = model?.support ? { ...model.support, margin_m: SUPPORT_MARGIN_M } : null;
  return { data, width, height, bounds: { x0, z0, x1, z1 }, support };
}

/**
 * How much the estimated snow surface deserves to be seen: 1 minus the typical leave-one-out
 * error relative to the typical measured depth, kept between 0.25 and 1. A thin early-winter
 * pack with an error of a third of its depth is drawn at two thirds strength; without an error
 * figure the surface stays at the faintest setting.
 * @param {object|null} model SnowModel
 * @param {object[]} stations Station[]
 * @returns {{strength:number, relError:number|null, medianDepth_cm:number|null, mae_cm:number|null}}
 */
export function snowSkill(model, stations, opts = {}) {
  const depths = usableStations(stations, opts).map((s) => s.hs_cm).filter((v) => v >= SNOW_MIN_CM).sort((a, b) => a - b);
  const medianDepth_cm = depths.length ? depths[Math.floor(depths.length / 2)] : null;
  const mae_cm = model?.loo?.mae_cm ?? null;
  const relError = mae_cm !== null && medianDepth_cm ? mae_cm / medianDepth_cm : null;
  const strength = relError === null ? 0.25 : Math.max(0.25, Math.min(1, 1 - relError));
  return { strength, relError, medianDepth_cm, mae_cm };
}
