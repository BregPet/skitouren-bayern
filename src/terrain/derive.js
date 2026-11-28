// Rasters derived from a height grid: slope, block maxima, shading attributes.
// Pure: no three.js, no DOM.

const R2D = 180 / Math.PI;

/**
 * Horn 3x3 gradient per cell (edges replicate the border sample).
 * Calls fn(index, dhdx, dhdz) with the east and south derivatives in metres per metre.
 */
export function forEachGradient(data, width, height, cell, fn) {
  const k8 = 1 / (8 * cell);
  for (let j = 0; j < height; j++) {
    const jn = j > 0 ? j - 1 : j;
    const js = j < height - 1 ? j + 1 : j;
    for (let i = 0; i < width; i++) {
      const iw = i > 0 ? i - 1 : i;
      const ie = i < width - 1 ? i + 1 : i;
      const nw = data[jn * width + iw], n = data[jn * width + i], ne = data[jn * width + ie];
      const w = data[j * width + iw], e = data[j * width + ie];
      const sw = data[js * width + iw], s = data[js * width + i], se = data[js * width + ie];
      const dhdx = (ne + 2 * e + se - (nw + 2 * w + sw)) * k8;
      const dhdz = (sw + 2 * s + se - (nw + 2 * n + ne)) * k8;
      fn(j * width + i, dhdx, dhdz);
    }
  }
}

/** Slope in degrees per cell. */
export function slopeDeg(data, width, height, cell, out = new Float32Array(width * height)) {
  forEachGradient(data, width, height, cell, (k, dhdx, dhdz) => {
    out[k] = Math.atan(Math.hypot(dhdx, dhdz)) * R2D;
  });
  return out;
}

/**
 * Quantile over factor x factor blocks (q = 1 is the maximum, 0.75 the value the highest quarter
 * of the block reaches, 0.5 the upper median). `values` is width x height; the result is
 * (width / factor) x (height / factor), both of which must be whole numbers.
 */
export function blockQuantile(values, width, height, factor, q = 1, out) {
  const w = width / factor;
  const h = height / factor;
  if (!Number.isInteger(w) || !Number.isInteger(h)) throw new RangeError('blockQuantile: size is not a multiple of the factor');
  const result = out ?? new Float32Array(w * h);
  const block = new Float32Array(factor * factor);
  const rank = Math.min(block.length - 1, Math.max(0, Math.ceil(q * block.length) - 1));
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let n = 0;
      for (let dj = 0; dj < factor; dj++) {
        const row = (j * factor + dj) * width + i * factor;
        for (let di = 0; di < factor; di++) block[n++] = values[row + di];
      }
      block.sort();
      result[j * w + i] = block[rank];
    }
  }
  return result;
}

/** Degrees 0..90 <-> byte 0..255 for the steepness channel. */
export const STEEP_BYTE_PER_DEG = 255 / 90;

/**
 * Shading attributes per cell as RGBA bytes for one texture:
 *   R, G = unit normal x and z mapped from [-1, 1] to [0, 255]  (y = sqrt(1 - x² - z²), always up)
 *   B    = steepness in degrees * 255 / 90 (from `steep` if given, else this grid's own slope)
 *   A    = 255 inside Bavaria, 0 outside (bit 7 of `regionId`); 255 everywhere without `regionId`
 * @param {{data:Float32Array,width:number,height:number,cell:number,steep?:Uint8Array,regionId?:Uint8Array}} src
 *   `steep` holds whole degrees per cell
 */
export function deriveAttributes({ data, width, height, cell, steep, regionId }, out = new Uint8Array(width * height * 4)) {
  forEachGradient(data, width, height, cell, (k, dhdx, dhdz) => {
    const len = Math.hypot(dhdx, 1, dhdz);
    const p = k * 4;
    out[p] = Math.round((-dhdx / len) * 127.5 + 127.5);
    out[p + 1] = Math.round((-dhdz / len) * 127.5 + 127.5);
    const deg = steep ? steep[k] : Math.atan(Math.hypot(dhdx, dhdz)) * R2D;
    out[p + 2] = Math.min(255, Math.round(deg * STEEP_BYTE_PER_DEG));
    out[p + 3] = regionId ? (regionId[k] & 128 ? 255 : 0) : 255;
  });
  return out;
}
