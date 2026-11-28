// Scanline polygon fill on a grid. Pure: no three.js, no DOM.

import { modelToGrid } from './mercator.js';

/**
 * Fills every grid cell whose centre lies inside a multipolygon (even-odd rule over all rings,
 * so holes work as long as the polygons of one multipolygon do not overlap each other).
 * @param {number[][][][]} multi model coordinates [x, z], GeoJSON MultiPolygon nesting
 * @param {{width:number,height:number}} grid
 * @param {(i0:number, i1:number, j:number) => void} span called per row with the inclusive cell range
 */
export function rasterizeMulti(multi, grid, span) {
  const { width, height } = grid;
  const rows = new Array(height);
  for (const polygon of multi) {
    for (const ring of polygon) {
      const n = ring.length;
      let [fi0, fj0] = modelToGrid(ring[n - 1][0], ring[n - 1][1], grid);
      for (let k = 0; k < n; k++) {
        const [fi1, fj1] = modelToGrid(ring[k][0], ring[k][1], grid);
        if (fj0 !== fj1) {
          const lo = Math.min(fj0, fj1);
          const hi = Math.max(fj0, fj1);
          // rows j with lo <= j < hi cross this edge (half-open, so shared vertices count once)
          const jStart = Math.max(0, Math.ceil(lo));
          const jEnd = Math.min(height - 1, Math.ceil(hi) - 1);
          for (let j = jStart; j <= jEnd; j++) {
            const t = (j - fj0) / (fj1 - fj0);
            (rows[j] ??= []).push(fi0 + t * (fi1 - fi0));
          }
        }
        fi0 = fi1;
        fj0 = fj1;
      }
    }
  }
  for (let j = 0; j < height; j++) {
    const xs = rows[j];
    if (!xs) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k]));
      const i1 = Math.min(width - 1, Math.ceil(xs[k + 1]) - 1);
      if (i1 >= i0) span(i0, i1, j);
    }
  }
}
