// Downloads the terrain tiles the bakes need into data/cache/tiles (ignored by git, safe to delete):
//   zoom 10 (40 tiles) for the base model, zoom 12 (about 500 tiles) for the steepness raster.
// Usage: node scripts/fetch/terrain.mjs [zoom ...]     default: 10 12
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BBOX, gridSpec } from '../../src/geo/mercator.js';
import { fetchTileBytes, tilesOfGrid, pool } from '../lib/tiles.mjs';

const root = resolve(import.meta.dirname, '../..');
const zooms = process.argv.slice(2).map(Number).filter(Number.isFinite);
if (!zooms.length) zooms.push(10, 12);

for (const zoom of zooms) {
  const tiles = tilesOfGrid(gridSpec(BBOX, zoom));
  let done = 0, bytes = 0;
  const started = Date.now();
  await pool(tiles, 4, async ({ z, x, y }) => {
    const tile = await fetchTileBytes(z, x, y);
    bytes += tile.length;
    if (++done % 50 === 0 || done === tiles.length) {
      console.log(`z${zoom}: ${done}/${tiles.length} tiles, ${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - started) / 1000).toFixed(0)} s`);
    }
  });
}

// Source list of the tile provider, kept as the basis for the attribution line.
const res = await fetch('https://download.mapterhorn.com/attribution.json', {
  headers: { 'User-Agent': 'skitouren-bayern/0.1 (private use)' },
});
if (res.ok) {
  await mkdir(resolve(root, 'data/raw/terrain'), { recursive: true });
  await writeFile(resolve(root, 'data/raw/terrain/mapterhorn-attribution.json'), await res.text());
  console.log('saved data/raw/terrain/mapterhorn-attribution.json');
} else {
  console.warn(`attribution.json: HTTP ${res.status}`);
}
