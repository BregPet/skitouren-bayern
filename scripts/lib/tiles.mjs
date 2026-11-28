// Terrain tiles for the scripts: Mapterhorn terrarium WebP, cached on disk, decoded with sharp.
//
// Source: https://tiles.mapterhorn.com/{z}/{x}/{y}.webp (512 px, lossless VP8L, terrarium encoding).
// In Bavaria the data is the Bavarian DGM1 (CC BY 4.0, Bayerische Vermessungsverwaltung –
// www.geodaten.bayern.de); on the Austrian side BEV ALS-DGM.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import sharp from 'sharp';
import { decodeTerrarium } from '../../src/terrain/codec.js';
import { gridSpec, gridTiles, TILE_SIZE } from '../../src/geo/mercator.js';

const root = resolve(import.meta.dirname, '../..');
export const TILE_CACHE = resolve(root, 'data/cache/tiles');
const UA = { 'User-Agent': 'skitouren-bayern/0.1 (private use)' };

export const tileUrl = (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;
const tilePath = (z, x, y) => resolve(TILE_CACHE, String(z), String(x), `${y}.webp`);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Raw tile bytes from the cache, downloading once if missing. */
export async function fetchTileBytes(z, x, y) {
  const file = tilePath(z, x, y);
  if (existsSync(file)) return readFile(file);
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(tileUrl(z, x, y), { headers: UA });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      return bytes;
    } catch (error) {
      lastError = error;
      await pause(500 * 2 ** attempt);
    }
  }
  throw new Error(`tile ${z}/${x}/${y}: ${lastError.message}`);
}

/** Decodes one tile to heights in metres (row-major, TILE_SIZE²). Never resizes before decoding. */
export async function decodeTile(bytes) {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  if (info.width !== TILE_SIZE || info.height !== TILE_SIZE || info.channels < 3) {
    throw new Error(`unexpected tile shape ${info.width}x${info.height}x${info.channels}`);
  }
  return decodeTerrarium(data, info.channels);
}

export async function fetchTile(z, x, y) {
  return decodeTile(await fetchTileBytes(z, x, y));
}

/** Runs fn over items with a fixed number of workers. */
export async function pool(items, concurrency, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

/** All tiles a grid touches, as [{ z, x, y }]. */
export function tilesOfGrid(grid) {
  const { x0, x1, y0, y1 } = gridTiles(grid);
  const tiles = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z: grid.zoom, x, y });
  return tiles;
}

/**
 * Height mosaic for a lon/lat box at a zoom.
 * @returns {Promise<{data: Float32Array, grid: object}>}
 */
export async function loadGrid(box, zoom, { concurrency = 4, onTile } = {}) {
  const grid = gridSpec(box, zoom, TILE_SIZE);
  const data = new Float32Array(grid.width * grid.height);
  const tiles = tilesOfGrid(grid);
  await pool(tiles, concurrency, async ({ z, x, y }, index) => {
    const tile = await fetchTile(z, x, y);
    // overlap of this tile with the grid, in global pixels
    const tx0 = x * TILE_SIZE;
    const ty0 = y * TILE_SIZE;
    const ia = Math.max(grid.px0, tx0);
    const ib = Math.min(grid.px0 + grid.width, tx0 + TILE_SIZE);
    const ja = Math.max(grid.py0, ty0);
    const jb = Math.min(grid.py0 + grid.height, ty0 + TILE_SIZE);
    for (let py = ja; py < jb; py++) {
      const src = (py - ty0) * TILE_SIZE + (ia - tx0);
      data.set(tile.subarray(src, src + (ib - ia)), (py - grid.py0) * grid.width + (ia - grid.px0));
    }
    onTile?.(index + 1, tiles.length);
  });
  return { data, grid };
}
