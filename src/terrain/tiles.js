// Tile loading in the browser: terrarium terrain tiles (Mapterhorn) and aerial photo tiles
// (Bayerische Vermessungsverwaltung). Browser only.
//
// Terrain tiles carry heights in their RGB bytes, so every byte has to arrive untouched. The
// decode path is: fetch -> blob -> createImageBitmap without alpha premultiplication and without
// colour conversion -> upload to an RGBA8 texture on a private WebGL2 context -> readPixels from a
// framebuffer. No 2D canvas (it premultiplies and may colour-manage), no sampler (no filtering,
// no sRGB decode). selfTestDecoder() proves the path against the baked grid.

import { decodeTerrarium, quantizeHeights, dequantizeHeights } from './codec.js';

export const TERRAIN_TILE_SIZE = 512;
export const terrainTileUrl = (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;
/** Aerial photo, 256 px tiles; five host names share the load. Blank (transparent) outside Bavaria. */
export const orthoTileUrl = (z, x, y) => `https://wmtsod${1 + ((x + y) % 5)}.bayernwolke.de/wmts/by_dop/smerc/${z}/${x}/${y}`;

export const TERRAIN_ATTRIBUTION = 'Geländemodell: Mapterhorn';
export const ORTHO_ATTRIBUTION = 'Luftbild: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0)';

/** At most `limit` jobs at a time; the rest wait in order. An aborted job leaves the queue. */
function createQueue(limit) {
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < limit && waiting.length) {
      const job = waiting.shift();
      if (job.signal?.aborted) {
        job.reject(job.signal.reason ?? new DOMException('aborted', 'AbortError'));
        continue;
      }
      active++;
      job.run().then(job.resolve, job.reject).finally(() => {
        active--;
        next();
      });
    }
  };
  return (run, signal) =>
    new Promise((resolve, reject) => {
      waiting.push({ run, resolve, reject, signal });
      next();
    });
}

const terrainQueue = createQueue(4);
const orthoQueue = createQueue(10);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchBlob(url, signal) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.blob();
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
      await pause(300 * 2 ** attempt);
    }
  }
  throw new Error(`${url}: ${lastError.message}`);
}

// --- exact pixel read-back -----------------------------------------------------------------

let reader = null;

/** Private WebGL2 context with one texture on one framebuffer; nothing else ever touches it. */
function pixelReader() {
  if (reader && !reader.gl.isContextLost()) return reader;
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: true, premultipliedAlpha: false });
  if (!gl) throw new Error('tiles: WebGL2 is not available for the tile decoder');
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  reader = { gl, texture, framebuffer };
  return reader;
}

/**
 * The untouched RGBA bytes of an ImageBitmap, row 0 first (top of the image).
 * The bitmap must come from createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).
 */
export function readBitmapPixels(bitmap) {
  const { gl } = pixelReader();
  const { width, height } = bitmap;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('tiles: read-back framebuffer is incomplete');
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

/** Terrarium tile blob -> heights in metres, row-major, row 0 in the north. */
export async function decodeTerrainBlob(blob) {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    if (bitmap.width !== TERRAIN_TILE_SIZE || bitmap.height !== TERRAIN_TILE_SIZE) {
      throw new Error(`tiles: unexpected terrain tile size ${bitmap.width} x ${bitmap.height}`);
    }
    return decodeTerrarium(readBitmapPixels(bitmap), 4);
  } finally {
    bitmap.close();
  }
}

/**
 * One terrain tile as heights (Float32Array of 512 x 512).
 * @param {{signal?:AbortSignal}} [opts]
 */
export function fetchTerrainTile(z, x, y, { signal } = {}) {
  return terrainQueue(async () => decodeTerrainBlob(await fetchBlob(terrainTileUrl(z, x, y), signal)), signal);
}

/** One aerial photo tile as an ImageBitmap (256 px). The caller closes it. */
export function fetchOrthoTile(z, x, y, { signal } = {}) {
  return orthoQueue(async () => createImageBitmap(await fetchBlob(orthoTileUrl(z, x, y), signal)), signal);
}

/**
 * Decodes one terrain tile in the browser and compares it with the same cells of the baked base
 * grid. The baked heights are quantised to 0.25 m, so the decoded tile is quantised the same way
 * first: a correct decoder gives a maximum difference of exactly 0.
 * @param {{grid:object, heights:Float32Array}} data loadStatic result
 * @param {{z?:number,x?:number,y?:number}} [tile] a tile of the base zoom inside the grid
 * @returns {Promise<{tile:string, cells:number, maxDiff_m:number, maxRawDiff_m:number}>}
 *   maxRawDiff_m is the difference before quantising (at most 0.125 m if all is well)
 */
export async function selfTestDecoder(data, { z = 10, x = 543, y = 358 } = {}) {
  const { grid, heights } = data;
  if (z !== grid.zoom) throw new Error(`tiles: self-test needs a zoom-${grid.zoom} tile`);
  const tile = await fetchTerrainTile(z, x, y);
  const rounded = dequantizeHeights(quantizeHeights(tile));
  const size = TERRAIN_TILE_SIZE;
  let cells = 0, maxDiff = 0, maxRaw = 0;
  for (let py = 0; py < size; py++) {
    const j = y * size + py - grid.py0;
    if (j < 0 || j >= grid.height) continue;
    for (let px = 0; px < size; px++) {
      const i = x * size + px - grid.px0;
      if (i < 0 || i >= grid.width) continue;
      const baked = heights[j * grid.width + i];
      maxDiff = Math.max(maxDiff, Math.abs(rounded[py * size + px] - baked));
      maxRaw = Math.max(maxRaw, Math.abs(tile[py * size + px] - baked));
      cells++;
    }
  }
  return { tile: `${z}/${x}/${y}`, cells, maxDiff_m: maxDiff, maxRawDiff_m: maxRaw };
}
