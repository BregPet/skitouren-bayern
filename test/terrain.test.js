import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeTerrarium, quantizeHeights, dequantizeHeights, deltaEncodeRows, deltaDecodeRows,
  encodeRaster, decodeRaster, gzip, gunzip,
} from '../src/terrain/codec.js';
import { createHeightfield } from '../src/terrain/heightfield.js';
import { slopeDeg, blockQuantile, deriveAttributes, STEEP_BYTE_PER_DEG } from '../src/terrain/derive.js';
import { rasterizeMulti } from '../src/geo/raster.js';
import { gridSpec, gridToModel, pixelSizeModel } from '../src/geo/mercator.js';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

// A small grid around the model origin, filled from a height function of model x, z.
const grid = gridSpec({ west: 11.5, east: 11.6, south: 47.5, north: 47.6 }, 10);
const cell = pixelSizeModel(10);
function fieldOf(fn) {
  const data = new Float32Array(grid.width * grid.height);
  for (let j = 0; j < grid.height; j++) {
    for (let i = 0; i < grid.width; i++) data[j * grid.width + i] = fn(...gridToModel(i, j, grid));
  }
  return data;
}

test('codec: terrarium decoding', () => {
  // 2962 m = 35730 above -32768 -> R 139, G 146, B 0; a quarter metre is B 64
  const rgb = Uint8Array.of(139, 146, 0, 139, 146, 64, 128, 0, 0);
  assert.deepEqual([...decodeTerrarium(rgb, 3)], [2962, 2962.25, 0]);
  const rgba = Uint8Array.of(139, 146, 0, 255, 127, 255, 128, 255);
  assert.deepEqual([...decodeTerrarium(rgba, 4)], [2962, -0.5]);
});

test('codec: quantised heights keep quarter-metre precision', () => {
  const heights = Float32Array.of(-500, 0, 603.25, 2962, 15883.75);
  const back = dequantizeHeights(quantizeHeights(heights));
  assert.deepEqual([...back], [...heights]);
  assert.equal(quantizeHeights(Float32Array.of(-9999))[0], 0, 'clamps low');
  assert.equal(quantizeHeights(Float32Array.of(99999))[0], 65535, 'clamps high');
});

test('codec: row delta round trip including wrap-around', () => {
  const width = 7;
  const values = Uint16Array.of(0, 65535, 1, 40000, 39999, 12, 12, 500, 501, 499, 65535, 0, 3, 3);
  const encoded = deltaEncodeRows(values, width);
  assert.notDeepEqual([...encoded], [...values]);
  assert.equal(encoded[8], 2, 'second row: 500 -> 501 is a step of +1, zigzag 2');
  assert.equal(encoded[9], 3, 'second row: 501 -> 499 is a step of -2, zigzag 3');
  assert.deepEqual([...deltaDecodeRows(encoded, width)], [...values]);
});

test('codec: raster container round trip', async () => {
  const width = 64, height = 48;
  const heights = new Uint16Array(width * height);
  for (let i = 0; i < heights.length; i++) heights[i] = 4000 + Math.round(600 * Math.sin(i / 37) + 300 * Math.cos(i / 501));
  const bytes = await encodeRaster(heights, { width, rowDelta: true });
  assert.ok(bytes.length < heights.byteLength, 'compresses');
  assert.deepEqual([...(await decodeRaster(bytes, { dtype: 'u16', width, height, rowDelta: true }))], [...heights]);

  const mask = new Uint8Array(width * height).map((_, i) => (i % 5 === 0 ? 131 : 3));
  const maskBytes = await encodeRaster(mask, { width });
  assert.deepEqual([...(await decodeRaster(maskBytes, { dtype: 'u8', width, height }))], [...mask]);
  assert.deepEqual([...(await gunzip(await gzip(Uint8Array.of(1, 2, 3))))], [1, 2, 3]);

  await assert.rejects(() => decodeRaster(maskBytes, { dtype: 'u8', width, height: height + 1 }), RangeError);
  await assert.rejects(() => encodeRaster(mask, { width, rowDelta: true }), TypeError);
});

test('heightfield: bilinear sampling and NaN outside', () => {
  const hf = createHeightfield({ data: fieldOf((x, z) => 1000 + 0.1 * x - 0.2 * z), grid });
  close(hf.heightAt(0, 0), 1000, 1e-3);
  close(hf.heightAt(123.4, -567.8), 1000 + 12.34 + 113.56, 1e-2);
  close(hf.heightAtLonLat(11.55, 47.55), 1000, 1e-2);
  assert.ok(Number.isNaN(hf.heightAt(1e6, 0)));
  assert.ok(Number.isNaN(hf.slopeAspectAt(1e6, 0).slopeDeg));
});

test('heightfield: slope and aspect follow the contract convention', () => {
  // rises to the east -> the slope faces west (270)
  let hf = createHeightfield({ data: fieldOf((x) => 1000 + 0.5 * x), grid });
  let sa = hf.slopeAspectAt(0, 0);
  close(sa.slopeDeg, Math.atan(0.5) * 180 / Math.PI, 1e-3);
  close(sa.aspectDeg, 270, 1e-3);
  // rises to the north (north is -z) -> faces south (180)
  hf = createHeightfield({ data: fieldOf((x, z) => 1000 - Math.tan(Math.PI / 6) * z), grid });
  sa = hf.slopeAspectAt(200, 300);
  close(sa.slopeDeg, 30, 1e-3);
  close(sa.aspectDeg, 180, 1e-3);
  // rises to the south-west -> faces north-east (45)
  hf = createHeightfield({ data: fieldOf((x, z) => 1000 - 0.2 * x + 0.2 * z), grid });
  close(hf.slopeAspectAt(0, 0).aspectDeg, 45, 1e-3);
  const [nx, ny, nz] = hf.normalAt(0, 0);
  close(Math.hypot(nx, ny, nz), 1, 1e-9);
  assert.ok(nx > 0 && nz < 0 && ny > 0, 'normal leans downhill: east and north');
});

test('derive: slope raster, block maxima and attribute bytes', () => {
  const data = fieldOf((x, z) => 1000 - Math.tan(Math.PI / 6) * z);
  const slope = slopeDeg(data, grid.width, grid.height, cell);
  const mid = Math.floor(grid.height / 2) * grid.width + Math.floor(grid.width / 2);
  close(slope[mid], 30, 0.05);

  const blocks = Float32Array.of(1, 2, 5, 0, 3, 4, 0, 9, 0, 0, 7, 0, 8, 0, 0, 6);
  assert.deepEqual([...blockQuantile(blocks, 4, 4, 2)], [4, 9, 8, 7], 'q = 1 is the maximum');
  assert.deepEqual([...blockQuantile(blocks, 4, 4, 2, 0.75)], [3, 5, 0, 6], 'third of four values');
  assert.deepEqual([...blockQuantile(blocks, 4, 4, 2, 0.5)], [2, 0, 0, 0], 'upper median');
  assert.throws(() => blockQuantile(new Float32Array(9), 3, 3, 2), RangeError);

  const regionId = new Uint8Array(grid.width * grid.height).fill(4);
  regionId[mid] = 132; // region 4, inside Bavaria
  const steep = new Uint8Array(grid.width * grid.height).fill(45);
  const attr = deriveAttributes({ data, width: grid.width, height: grid.height, cell, steep, regionId });
  const p = mid * 4;
  close(attr[p], 127.5, 1, 'no east-west tilt');
  close((attr[p + 1] - 127.5) / 127.5, Math.sin(Math.PI / 6), 0.01, 'normal leans south (+z)');
  assert.equal(attr[p + 2], Math.round(45 * STEEP_BYTE_PER_DEG));
  assert.equal(attr[p + 3], 255);
  assert.equal(attr[p + 4 + 3], 0, 'neighbour is outside Bavaria');
  const own = deriveAttributes({ data, width: grid.width, height: grid.height, cell });
  close(own[p + 2], 30 * STEEP_BYTE_PER_DEG, 1, 'falls back to the grid slope');
  assert.equal(own[p + 3], 255);
});

test('raster: fills cell centres inside a polygon with a hole', () => {
  const corner = (i, j) => gridToModel(i - 0.5, j - 0.5, grid); // outer corner of cell (i, j)
  const ring = (i0, j0, i1, j1) => [corner(i0, j0), corner(i1, j0), corner(i1, j1), corner(i0, j1), corner(i0, j0)];
  const multi = [[ring(10, 5, 20, 15), ring(13, 8, 16, 11)], [ring(30, 5, 32, 7)]];
  const hit = new Uint8Array(grid.width * grid.height);
  rasterizeMulti(multi, grid, (i0, i1, j) => { for (let i = i0; i <= i1; i++) hit[j * grid.width + i]++; });
  const count = hit.reduce((s, v) => s + v, 0);
  assert.equal(count, 10 * 10 - 3 * 3 + 2 * 2);
  assert.equal(Math.max(...hit), 1, 'no cell is filled twice');
  assert.equal(hit[5 * grid.width + 10], 1);
  assert.equal(hit[9 * grid.width + 14], 0, 'hole');
  assert.equal(hit[6 * grid.width + 31], 1, 'second polygon');
  assert.equal(hit[4 * grid.width + 10], 0);
});
