import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  fitSnow, snowAt, snowParamsAt, looError, looPredictions, packSnow, usableStations,
  MIN_STATIONS, SUPPORT_MARGIN_M, CONF_POOLED,
} from '../src/domain/snow.js';
import { normalizeStations } from '../src/domain/stations.js';
import { buildRegions, regionAt } from '../src/domain/regions.js';
import { gridBounds, gridSpec } from '../src/geo/mercator.js';

const NOW = new Date('2026-02-01T12:00:00Z');
const KM = 1000;

// ---------------------------------------------------------------- helpers

/** Deterministic uniform random numbers in [0, 1) (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

let seq = 0;
/** A Station in the contract shape; only the fields the snow model reads matter. */
function station(x, z, ele_m, hs_cm, extra = {}) {
  seq += 1;
  return {
    id: `s${seq}`, name: `Station ${seq}`, operator: 'Test', lon: 0, lat: 0, ele_m, x, z, regionId: null,
    time: '2026-02-01T11:30:00Z', age_h: 0.5, hs_cm, hs24_cm: null, hs48_cm: null, hs72_cm: null,
    ta_c: null, wind_kmh: null, gust_kmh: null, windDir_deg: null, rh_pct: null, ...extra,
  };
}

/** A square Region in model metres. */
function square(id, index, x0, z0, x1, z1) {
  return {
    id, index, name: id, treeline_m: 1700,
    multi: [[[[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]]]],
    center: [(x0 + x1) / 2, (z0 + z1) / 2],
    bbox: { x0, z0, x1, z1 },
  };
}
const REGION_A = square('DE-BY-30', 4, -60 * KM, -20 * KM, -20 * KM, 20 * KM); // stations, snowier
const REGION_B = square('DE-BY-42', 6, 20 * KM, -20 * KM, 60 * KM, 20 * KM); // stations, average
const REGION_C = square('DE-BY-52', 9, 90 * KM, -20 * KM, 130 * KM, 20 * KM); // no station
const REGIONS = [REGION_A, REGION_B, REGION_C];
/** In REGION_C, at least 35 km away from every synthetic station. */
const FAR = [115 * KM, 0];

/**
 * Stations drawn from a known field: HS = max(0, a (ele - z0) + offset(region) + noise).
 * 12 stations in A, 12 in B, the rest outside every region, none east of x = 80 km.
 */
function field({ n = 90, z0 = 900, a = 0.08, offsetA = 20, noise = 3, seed = 7 } = {}) {
  const rand = rng(seed);
  const stations = [];
  const within = (r) => [r.bbox.x0 + rand() * (r.bbox.x1 - r.bbox.x0), r.bbox.z0 + rand() * (r.bbox.z1 - r.bbox.z0)];
  for (let i = 0; i < n; i++) {
    let x, z;
    if (i < 12) [x, z] = within(REGION_A);
    else if (i < 24) [x, z] = within(REGION_B);
    else {
      do {
        x = -120 * KM + rand() * 200 * KM;
        z = -35 * KM + rand() * 70 * KM;
      } while (regionAt(REGIONS, x, z));
    }
    const regionId = regionAt(REGIONS, x, z)?.id ?? null;
    const ele = Math.round(i < 24 ? 1000 + rand() * 1600 : 400 + rand() * 2400);
    const offset = regionId === REGION_A.id ? offsetA : 0;
    const hs = Math.max(0, a * (ele - z0) + offset + noise * gauss(rand));
    stations.push(station(Math.round(x), Math.round(z), ele, Math.round(hs * 10) / 10, { regionId }));
  }
  return stations;
}

/** Stations on a line of elevations, 6 km apart along x; `depth(ele)` gives hs_cm. */
function transect(elevations, depth, x0 = 0) {
  return elevations.map((ele, i) => station(x0 + i * 6 * KM, 0, ele, depth(ele)));
}
const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/** Fails on NaN, Infinity or undefined anywhere in a plain value. */
function assertFinite(value, path = 'value') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} is ${value}`);
  } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    for (let i = 0; i < value.length; i++) assertFinite(value[i], `${path}[${i}]`);
  } else if (typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) assertFinite(v, `${path}.${key}`);
  } else {
    assert.fail(`${path} is ${typeof value}`);
  }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** What the shader computes from one packed texel. */
function shaderDepth(packed, i, j, ele) {
  const o = 4 * (j * packed.width + i);
  const [snowline, gradient, , cap] = packed.data.subarray(o, o + 4);
  return clamp(gradient * (ele - snowline), 0, cap);
}
function texelCentre(packed, i, j) {
  const b = packed.bounds;
  return [b.x0 + ((i + 0.5) / packed.width) * (b.x1 - b.x0), b.z0 + ((j + 0.5) / packed.height) * (b.z1 - b.z0)];
}
function assertPackedAgrees(model, packed, elevations) {
  for (let j = 0; j < packed.height; j++) {
    for (let i = 0; i < packed.width; i++) {
      const [x, z] = texelCentre(packed, i, j);
      for (const ele of elevations) {
        const want = snowAt(model, x, z, ele).hs_cm;
        const got = shaderDepth(packed, i, j, ele);
        assert.ok(Math.abs(got - want) < 2e-3, `texel ${i},${j} at ${ele} m: shader ${got}, snowAt ${want}`);
      }
      const conf = packed.data[4 * (j * packed.width + i) + 2];
      const inside = (model.support.minEle_m + model.support.maxEle_m) / 2;
      assert.ok(Math.abs(conf - snowAt(model, x, z, inside).conf) < 1e-6, `texel ${i},${j} confidence`);
    }
  }
}

// ---------------------------------------------------------------- usable stations

test('snow: stale stations and stations without depth stay out of the fit', () => {
  const fresh = field({ n: 40 });
  const stale = station(0, 0, 2000, 500, { time: '2026-02-01T05:00:00Z', age_h: 7 }); // 7 h old, far off the field
  const noDepth = station(5 * KM, 0, 1800, null);
  const undated = station(9 * KM, 0, 1700, 400, { time: null, age_h: null });
  const noElevation = station(12 * KM, 0, null, 300);
  const all = [...fresh, stale, noDepth, undated, noElevation];
  const before = structuredClone(all);

  assert.deepEqual(usableStations(all, { now: NOW }).map((s) => s.id), fresh.map((s) => s.id));
  const model = fitSnow(all, { now: NOW });
  assert.equal(model.n, 40);
  assert.deepEqual(model, fitSnow(fresh, { now: NOW }), 'unusable stations change nothing');
  assert.deepEqual(all, before, 'the station list is not modified');

  // The age is measured against `now`, not read from the station's own age_h.
  assert.equal(fitSnow(all, { now: new Date('2026-02-01T23:00:00Z') }), null, 'everything is older than 6 h');
  assert.equal(fitSnow(all, { now: NOW, maxAge_h: 8 }).n, 41, 'maxAge_h is honoured');
  assert.equal(fitSnow(all, { now: new Date('2026-02-01T23:00:00Z'), maxAge_h: 24 }).n, 41);
});

test('snow: too few usable stations give no model', () => {
  assert.equal(fitSnow([], { now: NOW }), null);
  assert.equal(fitSnow(undefined, { now: NOW }), null);
  const few = transect(range(1000, 1000 + 300 * (MIN_STATIONS - 2), 300), (ele) => 0.1 * (ele - 800));
  assert.equal(few.length, MIN_STATIONS - 1);
  assert.equal(fitSnow(few, { now: NOW }), null);
  assert.deepEqual(looError(few, { now: NOW }), { mae_cm: null, bias_cm: null, n: 0 });
  const enough = transect(range(1000, 1000 + 300 * (MIN_STATIONS - 1), 300), (ele) => 0.1 * (ele - 800));
  const model = fitSnow(enough, { now: NOW });
  assert.equal(model.n, MIN_STATIONS);
  assert.deepEqual(model.loo, { mae_cm: null, bias_cm: null, n: 0 }, 'leaving one out would drop below the minimum');
});

test('snow: the same sensor listed twice counts once', () => {
  const stations = field({ n: 30 });
  const twins = stations.slice(0, 5).map((s) => ({ ...s, id: `${s.id}-twin`, x: s.x + 8, hs_cm: s.hs_cm + 0.1 }));
  const model = fitSnow([...stations, ...twins], { now: NOW });
  assert.equal(model.n, 30);
  assert.equal(model.residuals.length, 30);
  assert.equal(model.loo.n, 30);
});

// ---------------------------------------------------------------- the fit

test('snow: model shape', () => {
  const stations = field();
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  assert.deepEqual(Object.keys(model), [
    'n', 'z0_m', 'a_cm_per_m', 'cap_cm', 'regionOffset_cm', 'residuals', 'support', 'loo', 'fittedAt', 'regions',
  ]);
  assert.equal(model.n, 90);
  assert.equal(model.fittedAt, '2026-02-01T12:00:00Z');
  const elevations = stations.map((s) => s.ele_m);
  assert.deepEqual(model.support, { minEle_m: Math.min(...elevations), maxEle_m: Math.max(...elevations) });
  assert.equal(model.residuals.length, 90);
  assert.deepEqual(Object.keys(model.residuals[0]), ['x', 'z', 'r_cm']);
  assert.deepEqual(Object.keys(model.loo), ['mae_cm', 'bias_cm', 'n']);
  assert.ok(model.cap_cm >= Math.max(...stations.map((s) => s.hs_cm)), 'the cap never cuts a measured depth');
  assert.equal(model.regions, REGIONS);
  assertFinite(model);
});

test('snow: a synthetic field is recovered (snow line, gradient, regional offset)', () => {
  const stations = field({ z0: 900, a: 0.08, offsetA: 20, noise: 3 });
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  assert.ok(Math.abs(model.z0_m - 900) <= 40, `snow line ${model.z0_m} m`);
  assert.ok(Math.abs(model.a_cm_per_m - 0.08) <= 0.006, `gradient ${model.a_cm_per_m} cm/m`);
  // 12 stations in A: shrink factor 12 / 15 on a true offset of 20 cm.
  assert.deepEqual(Object.keys(model.regionOffset_cm).sort(), [REGION_A.id, REGION_B.id]);
  assert.ok(Math.abs(model.regionOffset_cm[REGION_A.id] - 16) <= 3, `offset A ${model.regionOffset_cm[REGION_A.id]} cm`);
  assert.ok(Math.abs(model.regionOffset_cm[REGION_B.id]) <= 3, `offset B ${model.regionOffset_cm[REGION_B.id]} cm`);

  // Predictions against the truth, away from the hinge.
  const inA = snowAt(model, ...REGION_A.center, 2000);
  assert.ok(Math.abs(inA.hs_cm - (0.08 * 1100 + 20)) <= 6, `in A at 2000 m: ${inA.hs_cm} cm`);
  const inB = snowAt(model, ...REGION_B.center, 1500);
  assert.ok(Math.abs(inB.hs_cm - 0.08 * 600) <= 5, `in B at 1500 m: ${inB.hs_cm} cm`);
  assert.equal(snowAt(model, ...REGION_B.center, 600).hs_cm, 0, 'below the snow line');

  assert.equal(model.loo.n, 90);
  assert.ok(model.loo.mae_cm <= 5, `leave-one-out MAE ${model.loo.mae_cm} cm with 3 cm noise`);
  assert.ok(Math.abs(model.loo.bias_cm) <= 2, `leave-one-out bias ${model.loo.bias_cm} cm`);
});

test('snow: an exact hinge is reproduced exactly', () => {
  const stations = field({ z0: 1100, a: 0.1, offsetA: 0, noise: 0 });
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  assert.ok(Math.abs(model.z0_m - 1100) <= 1, `snow line ${model.z0_m}`);
  assert.ok(Math.abs(model.a_cm_per_m - 0.1) <= 0.0005, `gradient ${model.a_cm_per_m}`);
  assert.ok(model.loo.mae_cm <= 0.2);
  for (const s of stations) assert.ok(Math.abs(snowAt(model, s.x, s.z, s.ele_m).hs_cm - s.hs_cm) <= 0.3);
});

test('snow: one outlier station does not bend the fit', () => {
  const stations = field({ noise: 3 });
  const clean = fitSnow(stations, { now: NOW, regions: REGIONS });
  // 3 m too much at the top of the elevation range, where one station has the most leverage.
  const outlier = station(-90 * KM, 30 * KM, 2900, 0.08 * 2000 + 300);
  const bent = fitSnow([...stations, outlier], { now: NOW, regions: REGIONS });
  assert.ok(Math.abs(bent.z0_m - clean.z0_m) <= 15, `snow line moved ${bent.z0_m - clean.z0_m} m`);
  assert.ok(Math.abs(bent.a_cm_per_m - clean.a_cm_per_m) <= 0.003, `gradient moved ${bent.a_cm_per_m - clean.a_cm_per_m}`);
  const far = snowAt(bent, ...FAR, 2000).hs_cm;
  assert.ok(Math.abs(far - snowAt(clean, ...FAR, 2000).hs_cm) <= 3, 'far from the outlier nothing changes');

  // For comparison: a least-squares line through the same snowy stations bends several times as much.
  const leastSquares = (list) => {
    const snowy = list.filter((s) => s.hs_cm >= 1);
    const mz = snowy.reduce((sum, s) => sum + s.ele_m, 0) / snowy.length;
    const mh = snowy.reduce((sum, s) => sum + s.hs_cm, 0) / snowy.length;
    const slope = snowy.reduce((sum, s) => sum + (s.ele_m - mz) * (s.hs_cm - mh), 0) / snowy.reduce((sum, s) => sum + (s.ele_m - mz) ** 2, 0);
    return { slope, line: mz - mh / slope };
  };
  const ols = leastSquares(stations), olsBent = leastSquares([...stations, outlier]);
  assert.ok(Math.abs(olsBent.slope - ols.slope) > 0.006, `least squares gradient moved ${olsBent.slope - ols.slope}`);
  assert.ok(Math.abs(olsBent.line - ols.line) > 30, `least squares snow line moved ${olsBent.line - ols.line} m`);

  // Snow down to the lowest station: no bare station pins the snow line, the median intercept has to hold it.
  const deep = field({ z0: 200, noise: 3 });
  assert.ok(deep.every((s) => s.hs_cm >= 1));
  const deepClean = fitSnow(deep, { now: NOW });
  const deepBent = fitSnow([...deep, station(-90 * KM, 30 * KM, 2900, 0.08 * 2700 + 300)], { now: NOW });
  assert.ok(Math.abs(deepClean.z0_m - 200) <= 40, `snow line ${deepClean.z0_m} m`);
  assert.ok(Math.abs(deepBent.z0_m - deepClean.z0_m) <= 15, `snow line moved ${deepBent.z0_m - deepClean.z0_m} m`);
  assert.ok(Math.abs(deepBent.a_cm_per_m - deepClean.a_cm_per_m) <= 0.003);
});

test('snow: no station has snow -> the model draws nothing and has confidence 0', () => {
  const stations = transect(range(500, 2600, 150), () => 0);
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  assert.notEqual(model, null);
  assert.equal(model.a_cm_per_m, 0);
  assert.equal(model.cap_cm, 0);
  assert.deepEqual(model.regionOffset_cm, {});
  assertFinite(model);
  for (const ele of [0, 800, 2000, 4000]) {
    const at = snowAt(model, 12 * KM, 0, ele);
    assert.equal(at.hs_cm, 0);
    assert.equal(at.conf, 0);
  }
  const packed = packSnow(model, { x0: -50 * KM, z0: -20 * KM, x1: 150 * KM, z1: 20 * KM }, { width: 8, height: 4 });
  assertFinite(packed.data);
  for (let t = 0; t < 8 * 4; t++) {
    assert.equal(packed.data[4 * t + 1], 0, 'gradient');
    assert.equal(packed.data[4 * t + 2], 0, 'confidence');
    assert.equal(packed.data[4 * t + 3], 0, 'cap');
    assert.equal(shaderDepth(packed, t % 8, Math.floor(t / 8), 3000), 0);
  }
  // Depths below the 1 cm threshold are bare ground too.
  assert.equal(fitSnow(transect(range(500, 2600, 150), () => 0.4), { now: NOW }).a_cm_per_m, 0);
});

test('snow: bare below, snowy above -> the snow line lies between them', () => {
  // The snowy stations alone put the line at 600 m, but stations are bare up to 1000 m.
  const bare = transect(range(500, 1000, 100), () => 0);
  const snowy = transect(range(1200, 2600, 100), (ele) => 0.1 * (ele - 600), 40 * KM);
  const low = fitSnow([...bare, ...snowy], { now: NOW });
  assert.ok(low.z0_m >= 1000 && low.z0_m <= 1200, `snow line ${low.z0_m} m`);
  assert.equal(snowAt(low, 0, 0, 1000).hs_cm, 0, 'the highest bare station stays bare');
  // The gradient is refitted through the clamped line, so the upper stations are not all underestimated.
  const errors = snowy.map((s) => low.a_cm_per_m * (s.ele_m - low.z0_m) - s.hs_cm);
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  assert.ok(Math.abs(mean) <= 12, `pooled line is off by ${mean} cm on average`);

  // The snowy stations alone put the line at 1500 m, but 1300 m and 1400 m already carry snow.
  const bare2 = transect(range(500, 1100, 100), () => 0);
  const snowy2 = [
    ...transect([1300, 1400], () => 2, 40 * KM),
    ...transect(range(1800, 2800, 100), (ele) => 0.1 * (ele - 1500), 60 * KM),
  ];
  const high = fitSnow([...bare2, ...snowy2], { now: NOW });
  assert.ok(high.z0_m >= 1100 && high.z0_m <= 1300, `snow line ${high.z0_m} m`);
});

test('snow: interleaved bare and snowy stations leave the fitted snow line alone', () => {
  const snowy = transect(range(1200, 2600, 100), (ele) => 0.1 * (ele - 1000));
  const bare = [...transect([600, 800], () => 0, -30 * KM), station(-60 * KM, 0, 2000, 0)]; // a blown-off ridge
  const model = fitSnow([...snowy, ...bare], { now: NOW });
  assert.ok(Math.abs(model.z0_m - 1000) <= 1, `snow line ${model.z0_m} m`);
  assert.ok(Math.abs(model.a_cm_per_m - 0.1) <= 0.0005);
});

test('snow: a region without stations falls back to the pooled fit', () => {
  const stations = field({ offsetA: 20, noise: 3 });
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  assert.equal(REGION_C.id in model.regionOffset_cm, false);
  assert.equal(regionAt(REGIONS, ...FAR).id, REGION_C.id);
  for (const ele of [1200, 2000, 2700]) {
    const at = snowAt(model, ...FAR, ele);
    assert.ok(Math.abs(at.hs_cm - model.a_cm_per_m * (ele - model.z0_m)) < 1e-9, `pooled hinge at ${ele} m`);
  }
  const params = snowParamsAt(model, ...FAR);
  assert.equal(params.snowline_m, model.z0_m);
  assert.equal(params.gradient_cm_per_m, model.a_cm_per_m);

  // Without the polygons no regional offset is fitted at all: the model stays self-contained.
  const plain = fitSnow(stations, { now: NOW });
  assert.deepEqual(plain.regionOffset_cm, {});
  assert.equal(plain.regions, null);
  assert.equal(plain.z0_m, model.z0_m);
  assert.equal(plain.a_cm_per_m, model.a_cm_per_m);
});

test('snow: the regional offset applies inside the region only', () => {
  // Region A is 25 cm snowier; a point in A but far from A's stations still gets the shrunk offset.
  const base = transect(range(600, 2800, 100), (ele) => Math.max(0, 0.1 * (ele - 1000)), 20 * KM);
  const inA = [1400, 1700, 2000, 2300, 2600, 2900].map((ele, i) =>
    station(-58 * KM + i * 500, -18 * KM, ele, 0.1 * (ele - 1000) + 25, { regionId: REGION_A.id }));
  const model = fitSnow([...base, ...inA], { now: NOW, regions: REGIONS });
  const offset = model.regionOffset_cm[REGION_A.id];
  assert.ok(Math.abs(offset - (6 / 9) * 25) <= 1.5, `offset ${offset} cm`);
  const corner = [-22 * KM, 18 * KM]; // in A, about 50 km from A's stations
  assert.equal(regionAt(REGIONS, ...corner).id, REGION_A.id);
  const pooled = model.a_cm_per_m * (2000 - model.z0_m);
  assert.ok(Math.abs(snowAt(model, ...corner, 2000).hs_cm - (pooled + offset)) < 1e-6);
  const outside = [-18 * KM, 18 * KM]; // 4 km further east, outside A
  assert.ok(Math.abs(snowAt(model, ...outside, 2000).hs_cm - pooled) < 1e-6);
});

// ---------------------------------------------------------------- confidence and support

test('snow: confidence is high next to a station and low far from every station', () => {
  const stations = field();
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  const s = stations[30];
  const near = snowAt(model, s.x + 200, s.z, s.ele_m);
  assert.ok(near.conf > 0.8 && near.conf <= 1, `next to a station: ${near.conf}`);
  const far = snowAt(model, ...FAR, 1500);
  assert.equal(CONF_POOLED, 0.2, 'the pooled elevation fit alone is worth a little, not nothing');
  assert.equal(far.conf, CONF_POOLED);
  assert.equal(far.extrapolated, false);
  // Confidence falls monotonically while walking away from an isolated station.
  // The isolated station lies 60 cm above the line of the others.
  const lone = fitSnow([...transect(range(800, 2600, 300), (ele) => 0.1 * (ele - 700)), station(300 * KM, 0, 1500, 140)], { now: NOW });
  let last = Infinity;
  for (const d of [0, 2, 5, 10, 15, 20, 24.9, 25, 40]) {
    const conf = snowAt(lone, 300 * KM + d * KM, 0, 1500).conf;
    assert.ok(conf <= last, `at ${d} km: ${conf}`);
    last = conf;
  }
  assert.equal(last, CONF_POOLED);
  // The residual fades continuously towards the 25 km limit (no ring around a station).
  const atStation = snowAt(lone, 300 * KM, 0, 1500).hs_cm;
  const justInside = snowAt(lone, 300 * KM + 24.99 * KM, 0, 1500).hs_cm;
  const justOutside = snowAt(lone, 300 * KM + 25.01 * KM, 0, 1500).hs_cm;
  assert.ok(atStation - justOutside > 40, `the station lifts its surroundings: ${atStation} vs ${justOutside}`);
  assert.ok(Math.abs(justInside - justOutside) < 0.05, `${justInside} vs ${justOutside}`);
});

test('snow: elevations beyond the station range plus 300 m are flagged as extrapolated', () => {
  const stations = transect(range(1000, 2500, 100), (ele) => 0.1 * (ele - 800));
  const model = fitSnow(stations, { now: NOW });
  assert.deepEqual(model.support, { minEle_m: 1000, maxEle_m: 2500 });
  assert.equal(SUPPORT_MARGIN_M, 300);
  const at = (ele) => snowAt(model, 30 * KM, 0, ele);
  assert.equal(at(1000).extrapolated, false);
  assert.equal(at(2500).extrapolated, false);
  assert.equal(at(700).extrapolated, false, 'inside the margin');
  assert.equal(at(2800).extrapolated, false, 'inside the margin');
  assert.equal(at(699).extrapolated, true);
  assert.equal(at(2801).extrapolated, true);
  assert.equal(at(200).extrapolated, true);
  assert.equal(at(3500).extrapolated, true);
  // Confidence: full inside the station range, falling outside it.
  assert.equal(at(1700).conf, at(1000).conf);
  assert.ok(at(2650).conf < at(2500).conf);
  assert.ok(at(2801).conf < at(2650).conf);
  assert.ok(at(3500).conf < at(2801).conf);
  assert.ok(at(3500).conf > 0);
  assert.ok(at(850).conf < at(1000).conf);
  assert.ok(Math.abs(at(2800).conf - 0.5 * at(2500).conf) < 1e-9, 'half the confidence at the edge of the margin');
  // The depth itself keeps following the hinge, limited by the cap.
  assert.ok(at(3500).hs_cm <= model.cap_cm);
  assert.ok(at(2800).hs_cm > at(2500).hs_cm);
});

// ---------------------------------------------------------------- texture

test('snow: packSnow layout and agreement with snowAt', () => {
  const stations = field();
  const model = fitSnow(stations, { now: NOW, regions: REGIONS });
  const bounds = { x0: -125 * KM, z0: -40 * KM, x1: 135 * KM, z1: 40 * KM };
  const packed = packSnow(model, bounds);
  assert.equal(packed.width, 64);
  assert.equal(packed.height, 20);
  assert.ok(packed.data instanceof Float32Array);
  assert.equal(packed.data.length, 64 * 20 * 4);
  assert.deepEqual(packed.bounds, bounds);
  assertFinite(packed.data);
  assert.deepEqual(texelCentre(packed, 0, 0), [bounds.x0 + (260 * KM) / 128, bounds.z0 + (80 * KM) / 40]);

  // Texel = (snowline_m, gradient_cm_per_m, conf, cap_cm), row-major, row 0 at bounds.z0.
  const [x, z] = texelCentre(packed, 5, 3);
  const params = snowParamsAt(model, x, z);
  const o = 4 * (3 * 64 + 5);
  assert.deepEqual([...packed.data.subarray(o, o + 4)],
    [...new Float32Array([params.snowline_m, params.gradient_cm_per_m, params.conf, params.cap_cm])]);
  assert.equal(packed.data[o + 1], Math.fround(model.a_cm_per_m));
  assert.equal(packed.data[o + 3], model.cap_cm);

  assertPackedAgrees(model, packed, [300, 900, 1400, 2000, 2700, 3600]);
  const small = packSnow(model, bounds, { width: 7, height: 3 });
  assert.equal(small.data.length, 7 * 3 * 4);
  assertPackedAgrees(model, small, [900, 2000]);

  // The offsets and residuals really reach the texture: the snow line is not constant.
  const lines = new Set();
  for (let t = 0; t < 64 * 20; t++) lines.add(packed.data[4 * t]);
  assert.ok(lines.size > 100);
});

// ---------------------------------------------------------------- leave-one-out

test('snow: looError leaves each station out, refits and predicts it', () => {
  const stations = field({ z0: 1100, a: 0.1, offsetA: 0, noise: 0 });
  const outlier = station(-90 * KM, 30 * KM, 2000, 0.1 * 900 + 200);
  const all = [...stations, outlier];
  const opts = { now: NOW, regions: REGIONS };
  const model = fitSnow(all, opts);

  const loo = looError(all, opts);
  assert.deepEqual(loo, model.loo);
  assert.equal(loo.n, 91);

  const predictions = looPredictions(all, opts);
  assert.equal(predictions.length, 91);
  assert.deepEqual(Object.keys(predictions[0]), ['id', 'name', 'regionId', 'ele_m', 'hs_cm', 'pred_cm', 'err_cm']);
  const mae = predictions.reduce((sum, p) => sum + Math.abs(p.err_cm), 0) / predictions.length;
  const bias = predictions.reduce((sum, p) => sum + p.err_cm, 0) / predictions.length;
  assert.ok(Math.abs(loo.mae_cm - mae) < 0.06);
  assert.ok(Math.abs(loo.bias_cm - bias) < 0.06);

  // In the full model the outlier is mostly reproduced; left out, its neighbours cannot predict it.
  const own = predictions.find((p) => p.id === outlier.id);
  assert.ok(Math.abs(snowAt(model, outlier.x, outlier.z, outlier.ele_m).hs_cm - outlier.hs_cm) < 60);
  assert.ok(own.err_cm < -150, `left out, the outlier is underestimated by ${-own.err_cm} cm`);
  assert.ok(Math.abs(own.pred_cm - own.hs_cm - own.err_cm) < 0.11);
  assert.equal(own.hs_cm, outlier.hs_cm);
});

// ---------------------------------------------------------------- robustness

test('snow: no NaN for degenerate station sets or odd query points', () => {
  const sets = {
    'same elevation': range(0, 9, 1).map((i) => station(i * 5 * KM, 0, 1500, 20 + i * 5)),
    'same depth everywhere': transect(range(600, 2400, 200), () => 35),
    'more snow lower down': transect(range(600, 2400, 200), (ele) => 0.05 * (2600 - ele)),
    'one snowy station': [...transect(range(500, 1700, 200), () => 0), station(90 * KM, 0, 2400, 60)],
    'two snowy stations at one elevation': [
      ...transect(range(500, 1700, 200), () => 0), station(90 * KM, 0, 2400, 60), station(96 * KM, 0, 2400, 30),
    ],
    'one place, many elevations': range(600, 2400, 200).map((ele) => station(0, 0, ele, 0.1 * (ele - 500))),
    'very deep': transect(range(600, 2400, 200), (ele) => ele * 0.6),
    'the minimum number': transect(range(800, 800 + 400 * (MIN_STATIONS - 1), 400), (ele) => 0.1 * (ele - 700)),
    'broken stations mixed in': [
      ...transect(range(600, 2400, 200), (ele) => 0.1 * (ele - 500)),
      station(NaN, 0, 1500, 50), station(0, Infinity, 1500, 50), station(0, 0, NaN, 50), station(0, 0, 1500, NaN),
      station(0, 0, undefined, 50), station(3 * KM, 3 * KM, 1500, -5),
    ],
  };
  const points = [[0, 0], [7 * KM, 2 * KM], [500 * KM, -300 * KM], ...REGIONS.map((r) => r.center)];
  for (const [name, stations] of Object.entries(sets)) {
    const model = fitSnow(stations, { now: NOW, regions: REGIONS });
    assert.notEqual(model, null, name);
    assertFinite(model, name);
    for (const [x, z] of points) {
      for (const ele of [-100, 0, 700, 1500, 2600, 9000]) {
        const at = snowAt(model, x, z, ele);
        assertFinite(at, `${name} at ${x},${z},${ele}`);
        assert.ok(at.hs_cm >= 0 && at.hs_cm <= model.cap_cm, `${name}: depth ${at.hs_cm}`);
        assert.ok(at.conf >= 0 && at.conf <= 1, `${name}: confidence ${at.conf}`);
        assert.equal(typeof at.extrapolated, 'boolean');
      }
    }
    const packed = packSnow(model, { x0: -20 * KM, z0: -10 * KM, x1: 110 * KM, z1: 10 * KM }, { width: 9, height: 3 });
    assertFinite(packed.data, name);
    assertPackedAgrees(model, packed, [700, 1500, 2600]);
    assertFinite(looError(stations, { now: NOW, regions: REGIONS }), name);
  }
  assert.equal(fitSnow(sets['broken stations mixed in'], { now: NOW }).n, 10, 'only the ten sound stations are fitted');

  // No model (too few stations): the texture draws nothing.
  const empty = packSnow(null, { x0: 0, z0: 0, x1: 10 * KM, z1: 10 * KM }, { width: 4, height: 2 });
  assert.deepEqual([...empty.data], new Array(32).fill(0));

  // `now` may be a Date, epoch milliseconds or an ISO string.
  const sound = field({ n: 20 });
  assert.deepEqual(fitSnow(sound, { now: NOW.getTime() }), fitSnow(sound, { now: NOW }));
  assert.deepEqual(fitSnow(sound, { now: NOW.toISOString() }), fitSnow(sound, { now: NOW }));
  assert.equal(fitSnow(sound, { now: 'not a date' }), null, 'without a valid clock no reading counts as fresh');

  const model = fitSnow(field(), { now: NOW, regions: REGIONS });
  for (const args of [[NaN, 0, 1500], [0, NaN, 1500], [0, 0, NaN], [Infinity, 0, 1500], [0, 0, Infinity], [0, 0, undefined], []]) {
    assert.deepEqual(snowAt(model, ...args), { hs_cm: 0, conf: 0, extrapolated: true }, `snowAt(${args})`);
  }
  assert.deepEqual(snowAt(null, 0, 0, 1500), { hs_cm: 0, conf: 0, extrapolated: true });
});

test('snow: the model survives a JSON round trip', () => {
  const model = fitSnow(field(), { now: NOW, regions: REGIONS });
  const copy = JSON.parse(JSON.stringify(model));
  assert.deepEqual(copy, model);
  for (const [x, z] of [REGION_A.center, REGION_B.center, FAR, [3 * KM, 30 * KM]]) {
    assert.deepEqual(snowAt(copy, x, z, 1800), snowAt(model, x, z, 1800));
  }
});

// ---------------------------------------------------------------- the real feed

test('snow: the station feed of 2026-11-28 fits without surprises', () => {
  const root = resolve(import.meta.dirname, '..');
  const readJson = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  const regions = buildRegions(readJson('data/raw/regions/DE-BY_micro-regions.geojson'), readJson('data/raw/regions/names.de.json'));
  const feed = readJson('test/fixtures/stations-2026-11-28.json');
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions, now });
  const usable = usableStations(stations, { now });
  assert.equal(usable.length, 117, '125 snow stations in the box minus 8 twins');

  const model = fitSnow(stations, { now, regions });
  assertFinite(model);
  assert.equal(model.n, 117);
  assert.equal(model.loo.n, 117);
  assert.deepEqual(model.support, { minEle_m: 430, maxEle_m: 2580 });
  // Measured on this fixture: snow line 552 m, 2.3 cm per 100 m, leave-one-out MAE 7.7 cm, bias +0.8 cm.
  // A thin early-winter snowpack down to the valleys; the mean station depth is 20 cm.
  assert.ok(Math.abs(model.z0_m - 551.7) < 1, `snow line ${model.z0_m}`);
  assert.ok(Math.abs(model.a_cm_per_m - 0.022693) < 0.0001, `gradient ${model.a_cm_per_m}`);
  assert.equal(model.cap_cm, 116);
  assert.ok(Math.abs(model.loo.mae_cm - 7.7) <= 0.2, `leave-one-out MAE ${model.loo.mae_cm}`);
  assert.ok(Math.abs(model.loo.bias_cm - 0.8) <= 0.2, `leave-one-out bias ${model.loo.bias_cm}`);
  assert.deepEqual(Object.keys(model.regionOffset_cm).sort(),
    ['DE-BY-12', 'DE-BY-20', 'DE-BY-30', 'DE-BY-41', 'DE-BY-42', 'DE-BY-43', 'DE-BY-51', 'DE-BY-60'],
    'DE-BY-11 and DE-BY-52 have no snow station');
  for (const offset of Object.values(model.regionOffset_cm)) assert.ok(Math.abs(offset) <= 10, `regional offset ${offset} cm`);
  assert.deepEqual(looError(stations, { now, regions }), model.loo);

  const packed = packSnow(model, gridBounds(gridSpec()));
  assertFinite(packed.data);
  assertPackedAgrees(model, packed, [500, 1200, 1800, 2600]);

  // Zugspitzplatt (2250 m, 46 cm): the model is close at the station itself.
  const platt = stations.find((s) => s.name === 'Zugspitzplatt');
  const at = snowAt(model, platt.x, platt.z, platt.ele_m);
  assert.ok(Math.abs(at.hs_cm - platt.hs_cm) < 8, `Zugspitzplatt ${at.hs_cm} cm`);
  assert.ok(at.conf > 0.8);
  assert.equal(snowAt(model, platt.x, platt.z, 2962).extrapolated, true, 'the Zugspitze summit is above every station');
});
