import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BBOX, ORIGIN, toModel, toLonLat, groundScale, lonLatToPixel, pixelToLonLat, pixelSizeModel,
  gridSpec, gridTiles, modelToGrid, gridToModel, lonLatToGrid, gridBounds,
} from '../src/geo/mercator.js';
import {
  pointInRing, pointInPolygon, pointInMultiPolygon, toMulti, mapMulti, multiBBox, multiArea,
  multiCentroid, distPointSegment, simplifyLine,
} from '../src/geo/polygon.js';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

test('mercator: origin maps to 0,0 and axes point east and south', () => {
  const [x0, z0] = toModel(ORIGIN.lon, ORIGIN.lat);
  close(x0, 0, 1e-6);
  close(z0, 0, 1e-6);
  assert.ok(toModel(ORIGIN.lon + 0.1, ORIGIN.lat)[0] > 0, 'east is +x');
  assert.ok(toModel(ORIGIN.lon, ORIGIN.lat + 0.1)[1] < 0, 'north is -z');
});

test('mercator: lon/lat round trip', () => {
  for (const [lon, lat] of [[9.9, 47.25], [13.2, 47.85], [10.9847, 47.4211], [12.92, 47.55]]) {
    const [x, z] = toModel(lon, lat);
    const [lon2, lat2] = toLonLat(x, z);
    close(lon2, lon, 1e-9);
    close(lat2, lat, 1e-9);
  }
});

test('mercator: model distances are true metres near the origin latitude', () => {
  // 0.1 degree of longitude at 47.55 N is 111319.49 * cos(47.55) * 0.1 metres on the sphere used here.
  const [xa] = toModel(11.5, ORIGIN.lat);
  const [xb] = toModel(11.6, ORIGIN.lat);
  close(xb - xa, 0.1 * (Math.PI / 180) * 6378137 * Math.cos((47.55 * Math.PI) / 180), 0.01);
  close(groundScale(ORIGIN.lat), 1, 1e-12);
  assert.ok(Math.abs(groundScale(47.2) - 1) < 0.007 && Math.abs(groundScale(47.9) - 1) < 0.007);
});

test('mercator: pixel helpers agree with the known z10 tile layout', () => {
  // Zugspitze (10.9847, 47.4211) lies in z10 tile x=543, y=358 (512 px tiles).
  const [px, py] = lonLatToPixel(10.9847, 47.4211, 10);
  assert.equal(Math.floor(px / 512), 543);
  assert.equal(Math.floor(py / 512), 358);
  const [lon, lat] = pixelToLonLat(px, py, 10);
  close(lon, 10.9847, 1e-9);
  close(lat, 47.4211, 1e-9);
  close(pixelSizeModel(10), 51.59, 0.01, 'z10 pixel size');
});

test('mercator: base grid covers the box with the 40 expected tiles', () => {
  const grid = gridSpec();
  assert.deepEqual(gridTiles(grid), { x0: 540, x1: 549, y0: 356, y1: 359 });
  assert.ok(grid.width > 4800 && grid.width < 4900, `width ${grid.width}`);
  assert.ok(grid.height > 1480 && grid.height < 1540, `height ${grid.height}`);
  // every corner of the box falls inside the grid
  for (const [lon, lat] of [[BBOX.west, BBOX.north], [BBOX.east, BBOX.south]]) {
    const [fi, fj] = lonLatToGrid(lon, lat, grid);
    assert.ok(fi >= -0.5 && fi <= grid.width - 0.5 && fj >= -0.5 && fj <= grid.height - 0.5);
  }
});

test('mercator: grid index round trip and bounds', () => {
  const grid = gridSpec();
  const [x, z] = gridToModel(100, 200, grid);
  const [fi, fj] = modelToGrid(x, z, grid);
  close(fi, 100, 1e-6);
  close(fj, 200, 1e-6);
  const b = gridBounds(grid);
  close(b.x1 - b.x0, grid.width * pixelSizeModel(10), 1e-3);
  close(b.z1 - b.z0, grid.height * pixelSizeModel(10), 1e-3);
  assert.ok(b.x0 < 0 && b.x1 > 0 && b.z0 < 0 && b.z1 > 0, 'origin lies inside the grid');
});

const square = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]; // closed, GeoJSON style
const hole = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];

test('polygon: point tests with holes and multipolygons', () => {
  assert.ok(pointInRing(5, 5, square));
  assert.ok(!pointInRing(11, 5, square));
  assert.ok(!pointInPolygon(5, 5, [square, hole]));
  assert.ok(pointInPolygon(2, 2, [square, hole]));
  const far = square.map(([a, b]) => [a + 100, b]);
  assert.ok(pointInMultiPolygon(105, 5, [[square, hole], [far]]));
  assert.ok(!pointInMultiPolygon(50, 5, [[square, hole], [far]]));
});

test('polygon: geometry helpers', () => {
  const multi = toMulti({ type: 'Polygon', coordinates: [square, hole] });
  assert.equal(multiArea(multi), 96);
  assert.deepEqual(multiBBox(multi), { minA: 0, maxA: 10, minB: 0, maxB: 10 });
  const [ca, cb] = multiCentroid(multi);
  close(ca, 5, 1e-9);
  close(cb, 5, 1e-9);
  const shifted = mapMulti(multi, (a, b) => [a + 1, b * 2]);
  assert.deepEqual(shifted[0][0][2], [11, 20]);
  assert.throws(() => toMulti({ type: 'Point', coordinates: [0, 0] }), TypeError);
});

test('polygon: distance and simplification', () => {
  close(distPointSegment([5, 3], [0, 0], [10, 0]), 3, 1e-12);
  close(distPointSegment([-4, 3], [0, 0], [10, 0]), 5, 1e-12);
  const line = [[0, 0], [1, 0.01], [2, -0.01], [3, 0], [3, 5]];
  assert.deepEqual(simplifyLine(line, 0.1), [[0, 0], [3, 0], [3, 5]]);
  assert.equal(simplifyLine(line, 0.001).length, 5);
});
