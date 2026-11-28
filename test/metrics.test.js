import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resampleLine, ascentDescent, orientUphill, tourProfile, regionShares } from '../src/domain/metrics.js';
import { createHeightfield } from '../src/terrain/heightfield.js';
import { gridSpec, gridToModel, toLonLat, toModel } from '../src/geo/mercator.js';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

// A plane rising 0.5 m per metre to the north (30 m cells at zoom 13 would be finer; zoom 11 is enough here).
const grid = gridSpec({ west: 11.45, east: 11.65, south: 47.45, north: 47.65 }, 11);
function fieldOf(fn) {
  const data = new Float32Array(grid.width * grid.height);
  for (let j = 0; j < grid.height; j++) {
    for (let i = 0; i < grid.width; i++) data[j * grid.width + i] = fn(...gridToModel(i, j, grid));
  }
  return createHeightfield({ data, grid });
}
const northSlope = fieldOf((x, z) => 1500 - 0.5 * z); // higher in the north, so the slope faces south
const lonLat = (x, z) => toLonLat(x, z);

test('resampleLine: even spacing in true metres, both ends kept', () => {
  const line = [lonLat(0, 0), lonLat(0, -1000), lonLat(400, -1000)];
  const { points, length_m } = resampleLine(line, 25);
  close(length_m, 1400, 1.5);
  close(points.length, 57, 1);
  close(points[0][0], 0, 1e-6);
  close(points[0][1], 0, 1e-6);
  const [lx, lz] = points[points.length - 1];
  close(lx, 400, 0.01);
  close(lz, -1000, 0.01);
  const step = Math.hypot(points[5][0] - points[4][0], points[5][1] - points[4][1]);
  close(step, 25, 0.2);
  assert.deepEqual(resampleLine([]).points, []);
  assert.equal(resampleLine([lonLat(0, 0)]).points.length, 1);
});

test('ascentDescent: hysteresis ignores small wiggles', () => {
  assert.deepEqual(ascentDescent([1000, 1004, 1001, 1005, 1002]), { ascent_m: 0, descent_m: 0 });
  assert.deepEqual(ascentDescent([1000, 1100, 1095, 1200, 1150]), { ascent_m: 200, descent_m: 50 });
  assert.deepEqual(ascentDescent([]), { ascent_m: 0, descent_m: 0 });
  assert.deepEqual(ascentDescent([null, 1000, NaN, 1030]), { ascent_m: 30, descent_m: 0 });
});

test('orientUphill: the line starts at its lower end', () => {
  const up = [lonLat(0, 500), lonLat(0, -500)];
  assert.deepEqual(orientUphill(up, northSlope), up);
  assert.deepEqual(orientUphill(up.slice().reverse(), northSlope), up);
});

test('tourProfile: figures on a uniform slope', () => {
  const line = [lonLat(0, 600), lonLat(0, -600)]; // 1200 m to the north, 600 m up
  const regions = [{ index: 4, bbox: { x0: -1e4, z0: -1e4, x1: 1e4, z1: 0 }, multi: [[[[-1e4, -1e4], [1e4, -1e4], [1e4, 0], [-1e4, 0]]]] }];
  const t = tourProfile(line, northSlope, { regions });
  close(t.length_m, 1200, 2);
  close(t.ascent_m, 600, 3);
  assert.equal(t.descent_m, 0);
  close(t.minEle_m, 1200, 2);
  close(t.maxEle_m, 1800, 2);
  assert.equal(t.top.index, t.profile.ele.length - 1);
  close(t.start.ele_m, 1200, 2);
  const mid = Math.floor(t.profile.ele.length / 2);
  close(t.profile.slope[mid], Math.atan(0.5) * 180 / Math.PI, 1);
  assert.equal(t.profile.aspect[mid], 180, 'the slope faces south');
  close(t.profile.corridorSlope[mid], t.profile.slope[mid], 1);
  assert.equal(t.profile.region[0], 0, 'start lies south of the test region');
  assert.equal(t.profile.region.at(-1), 4);
  const shares = regionShares(t.profile);
  close(shares[0] + shares[4], 1, 0.002);
  close(shares[4], 0.5, 0.03);
  const [sx, sz] = toModel(t.start.lon, t.start.lat);
  close(sx, 0, 1);
  close(sz, 600, 1);
});

test('tourProfile: corridor slope sees a steep step beside the line; outside the grid is null', () => {
  // flat ground with a cliff 80 m east of the line
  const cliff = fieldOf((x) => (x > 80 ? 1700 : 1500));
  const t = tourProfile([lonLat(0, 400), lonLat(0, -400)], cliff);
  const mid = Math.floor(t.profile.ele.length / 2);
  assert.equal(t.profile.slope[mid], 0);
  assert.ok(t.profile.corridorSlope[mid] > 30, `corridor slope ${t.profile.corridorSlope[mid]}`);
  const off = tourProfile([lonLat(5e5, 0), lonLat(5e5, -100)], cliff);
  assert.equal(off.profile.ele[0], null);
  assert.equal(off.minEle_m, null);
  assert.equal(off.top, null);
});
