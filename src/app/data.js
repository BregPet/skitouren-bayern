// Loads the baked static data (terrain, regions, peaks, tours). Browser only.

import { decodeRaster, dequantizeHeights } from '../terrain/codec.js';
import { createHeightfield } from '../terrain/heightfield.js';

/** Default location of the static data, relative to the page (mockup pages pass '../data/static/'). */
export const staticBase = () => new URL('data/static/', document.baseURI).href;

async function get(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

/** JSON with a content-type check: dev servers and static hosts answer a missing file with HTML. */
export async function loadJson(url) {
  const res = await get(url);
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('json')) throw new Error(`${url}: expected JSON, got "${type}"`);
  return res.json();
}

const loadBytes = async (url) => (await get(url)).arrayBuffer();

async function loadImage(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/**
 * @param {{base?: string}} [opts] base URL of public/data/static/, with a trailing slash
 * @returns {Promise<{meta:object, grid:object, hf:object, heights:Float32Array, steep:Uint8Array,
 *   regionId:Uint8Array, regions:object[], peaks:object[], tours:object[], relief:HTMLImageElement|null,
 *   attribution:{terrain:string, regions:string}, issues:string[]}>}
 *   `hf` is the base Heightfield, `steep` whole degrees per cell, `regionId` see CONTRACT.md;
 *   `issues` lists optional files that could not be loaded (peaks, tours, relief shading).
 */
export async function loadStatic({ base = staticBase() } = {}) {
  const issues = [];
  const [meta, regionsDoc] = await Promise.all([loadJson(base + 'terrain.meta.json'), loadJson(base + 'regions.json')]);
  const { grid } = meta;
  const size = { width: grid.width, height: grid.height };
  const optional = async (name, loader, fallback) => {
    try {
      return await loader(base + name);
    } catch (error) {
      issues.push(`${name}: ${error.message}`);
      return fallback;
    }
  };
  const [quantised, steep, regionId, peaks, tours, relief] = await Promise.all([
    loadBytes(base + meta.heights.file).then((b) => decodeRaster(b, { dtype: 'u16', ...size, rowDelta: true })),
    loadBytes(base + meta.steep.file).then((b) => decodeRaster(b, { dtype: 'u8', ...size })),
    loadBytes(base + regionsDoc.raster.file).then((b) => decodeRaster(b, { dtype: 'u8', ...size })),
    optional('peaks.json', loadJson, []),
    optional('tours.json', loadJson, []),
    optional('relief-ao.png', loadImage, null),
  ]);
  const heights = dequantizeHeights(quantised);
  return {
    meta,
    grid,
    hf: createHeightfield({ data: heights, grid }),
    heights,
    steep,
    regionId,
    relief,
    regions: regionsDoc.regions,
    peaks,
    tours,
    attribution: { terrain: meta.attribution, regions: regionsDoc.attribution },
    issues,
  };
}
