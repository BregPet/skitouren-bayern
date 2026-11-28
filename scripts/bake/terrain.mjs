// Bakes the base terrain into public/data/static:
//   terrain.z10.bin   heights on the base grid (u16, 0.25 m steps, row-delta + gzip)
//   steep.z10.bin     slope in whole degrees that the steepest quarter of each base cell reaches,
//                     measured at zoom 12 (a 52 m cell alone would miss about a third of the 30 degree terrain)
//   terrain.meta.json grid and file descriptions
// The bake refuses to write unless known summit and lake heights come out right.
// Usage: node scripts/bake/terrain.mjs            bake (downloads missing tiles)
//        node scripts/bake/terrain.mjs --check    only verify the files already baked
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BBOX, BASE_ZOOM, TILE_SIZE, gridSpec, lonLatToGrid, pixelSizeModel } from '../../src/geo/mercator.js';
import { quantizeHeights, dequantizeHeights, encodeRaster, decodeRaster, HEIGHT_SCALE_M, HEIGHT_OFFSET_M } from '../../src/terrain/codec.js';
import { slopeDeg, blockQuantile } from '../../src/terrain/derive.js';
import { loadGrid, fetchTile, pool } from '../lib/tiles.mjs';

const root = resolve(import.meta.dirname, '../..');
const outDir = resolve(root, 'public/data/static');
const STEEP_ZOOM = 12;
const STEEP_QUANTILE = 0.75;
const checkOnly = process.argv.includes('--check');

// Reference heights. Summits: the highest cell within 3 cells must lie in [ele - 70, ele + 10]
// (a 52 m grid rounds sharp summits off). Lakes: the median of the 3 x 3 cells within 6 m.
const SUMMITS = [
  ['Zugspitze', 10.98528, 47.42111, 2962],
  ['Watzmann-Mittelspitze', 12.92194, 47.55444, 2713],
  ['Hochvogel', 10.43667, 47.38028, 2592],
  ['Nebelhorn', 10.3425, 47.42194, 2224],
  ['Wendelstein', 12.01222, 47.70333, 1838],
];
const LAKES = [
  ['Königssee', 12.978, 47.553, 603],
  ['Walchensee', 11.345, 47.5917, 801],
  ['Tegernsee', 11.742, 47.713, 725],
];

function spotChecks(heights, grid) {
  const at = (i, j) => heights[j * grid.width + i];
  const failures = [];
  for (const [name, lon, lat, ele] of SUMMITS) {
    const [fi, fj] = lonLatToGrid(lon, lat, grid).map(Math.round);
    let max = -Infinity;
    for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) max = Math.max(max, at(fi + di, fj + dj));
    const ok = max >= ele - 70 && max <= ele + 10;
    console.log(`  ${ok ? 'ok ' : 'FAIL'} ${name}: model ${max.toFixed(0)} m, reference ${ele} m`);
    if (!ok) failures.push(name);
  }
  for (const [name, lon, lat, level] of LAKES) {
    const [fi, fj] = lonLatToGrid(lon, lat, grid).map(Math.round);
    const values = [];
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) values.push(at(fi + di, fj + dj));
    values.sort((a, b) => a - b);
    const ok = Math.abs(values[4] - level) <= 6;
    console.log(`  ${ok ? 'ok ' : 'FAIL'} ${name}: model ${values[4].toFixed(1)} m, reference ${level} m`);
    if (!ok) failures.push(name);
  }
  return failures;
}

const grid = gridSpec(BBOX, BASE_ZOOM, TILE_SIZE);

if (checkOnly) {
  const meta = JSON.parse(await readFile(resolve(outDir, 'terrain.meta.json'), 'utf8'));
  const q = await decodeRaster(await readFile(resolve(outDir, meta.heights.file)), {
    dtype: 'u16', width: meta.grid.width, height: meta.grid.height, rowDelta: true,
  });
  const steep = await decodeRaster(await readFile(resolve(outDir, meta.steep.file)), {
    dtype: 'u8', width: meta.grid.width, height: meta.grid.height,
  });
  console.log(`baked ${meta.bakedAt}: ${meta.grid.width} x ${meta.grid.height} cells, steep raster ${steep.length} cells`);
  const failures = spotChecks(dequantizeHeights(q), meta.grid);
  if (failures.length) {
    console.error(`check failed: ${failures.join(', ')}`);
    process.exit(1);
  }
  console.log('check passed');
  process.exit(0);
}

console.log(`base grid z${grid.zoom}: ${grid.width} x ${grid.height} cells of ${pixelSizeModel(grid.zoom).toFixed(2)} m`);
const { data: heights } = await loadGrid(BBOX, BASE_ZOOM);
let min = Infinity, max = -Infinity;
for (const h of heights) {
  if (!Number.isFinite(h)) throw new Error('non-finite height in the mosaic');
  if (h < min) min = h;
  if (h > max) max = h;
}
console.log(`heights ${min.toFixed(0)} .. ${max.toFixed(0)} m`);
const failures = spotChecks(heights, grid);
if (failures.length) {
  console.error(`refusing to bake, spot checks failed: ${failures.join(', ')}`);
  process.exit(1);
}

// Steepness: slope at zoom 12 (about 13 m), then the upper quartile of each 4 x 4 block = one base cell.
// Measured on three test tiles: the maximum flags about 65 % of cells as 30 degrees or steeper where
// the true area share is about 46 %; the upper quartile gives about 53 %, cautious without flooding.
const factor = 2 ** (STEEP_ZOOM - BASE_ZOOM);
const block = TILE_SIZE / factor; // base cells per zoom-12 tile edge
const steep = new Uint8Array(grid.width * grid.height);
const tiles = [];
for (let ty = Math.floor(grid.py0 / block); ty <= Math.floor((grid.py0 + grid.height - 1) / block); ty++) {
  for (let tx = Math.floor(grid.px0 / block); tx <= Math.floor((grid.px0 + grid.width - 1) / block); tx++) tiles.push([tx, ty]);
}
const cell12 = pixelSizeModel(STEEP_ZOOM);
let done = 0;
await pool(tiles, 4, async ([tx, ty]) => {
  const tile = await fetchTile(STEEP_ZOOM, tx, ty);
  const maxima = blockQuantile(slopeDeg(tile, TILE_SIZE, TILE_SIZE, cell12), TILE_SIZE, TILE_SIZE, factor, STEEP_QUANTILE);
  for (let bj = 0; bj < block; bj++) {
    const j = ty * block + bj - grid.py0;
    if (j < 0 || j >= grid.height) continue;
    for (let bi = 0; bi < block; bi++) {
      const i = tx * block + bi - grid.px0;
      if (i < 0 || i >= grid.width) continue;
      steep[j * grid.width + i] = Math.min(90, Math.round(maxima[bj * block + bi]));
    }
  }
  if (++done % 100 === 0 || done === tiles.length) console.log(`steepness: ${done}/${tiles.length} zoom-${STEEP_ZOOM} tiles`);
});
let steep30 = 0;
for (const s of steep) if (s >= 30) steep30++;
console.log(`cells with a 30 degree slope or steeper: ${((100 * steep30) / steep.length).toFixed(1)} %`);

await mkdir(outDir, { recursive: true });
const heightBytes = await encodeRaster(quantizeHeights(heights), { width: grid.width, rowDelta: true });
const steepBytes = await encodeRaster(steep, { width: grid.width });
await writeFile(resolve(outDir, 'terrain.z10.bin'), heightBytes);
await writeFile(resolve(outDir, 'steep.z10.bin'), steepBytes);
const meta = {
  grid,
  pixel_m: pixelSizeModel(grid.zoom),
  heights: { file: 'terrain.z10.bin', dtype: 'u16', scale_m: HEIGHT_SCALE_M, offset_m: HEIGHT_OFFSET_M, codec: 'rowdelta+gzip' },
  steep: { file: 'steep.z10.bin', dtype: 'u8', unit: 'deg', codec: 'gzip', from: `slope reached by the steepest quarter of each cell, measured at zoom ${STEEP_ZOOM}` },
  min_m: Math.round(min),
  max_m: Math.round(max),
  attribution:
    'Geländemodell: Mapterhorn (tiles.mapterhorn.com); Bayern: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0); Österreich: BEV – Bundesamt für Eich- und Vermessungswesen (CC BY 4.0)',
  bakedAt: new Date().toISOString(),
};
await writeFile(resolve(outDir, 'terrain.meta.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(`wrote terrain.z10.bin ${(heightBytes.length / 1e6).toFixed(2)} MB, steep.z10.bin ${(steepBytes.length / 1e6).toFixed(2)} MB`);
