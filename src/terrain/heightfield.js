// A height grid with sampling helpers in the model frame. Pure: no three.js, no DOM.

import { modelToGrid, lonLatToGrid, pixelSizeModel } from '../geo/mercator.js';

const R2D = 180 / Math.PI;

/**
 * @param {{data: Float32Array, grid: {zoom:number,tileSize:number,px0:number,py0:number,width:number,height:number}}} src
 *   heights in metres, row-major, row 0 in the north
 */
export function createHeightfield({ data, grid }) {
  const { width, height } = grid;
  const cell = pixelSizeModel(grid.zoom, grid.tileSize);

  /** Bilinear height at a fractional grid index; NaN outside the grid. */
  function sample(fi, fj) {
    if (!(fi >= 0 && fj >= 0 && fi <= width - 1 && fj <= height - 1)) return NaN;
    const i0 = Math.min(Math.floor(fi), width - 2);
    const j0 = Math.min(Math.floor(fj), height - 2);
    const tx = fi - i0;
    const tz = fj - j0;
    const k = j0 * width + i0;
    const north = data[k] * (1 - tx) + data[k + 1] * tx;
    const south = data[k + width] * (1 - tx) + data[k + width + 1] * tx;
    return north * (1 - tz) + south * tz;
  }

  /** Like sample, but clamps the index into the grid (for derivative stencils at the border). */
  function sampleClamped(fi, fj) {
    return sample(Math.max(0, Math.min(width - 1, fi)), Math.max(0, Math.min(height - 1, fj)));
  }

  function heightAt(x, z) {
    const [fi, fj] = modelToGrid(x, z, grid);
    return sample(fi, fj);
  }

  function heightAtLonLat(lon, lat) {
    const [fi, fj] = lonLatToGrid(lon, lat, grid);
    return sample(fi, fj);
  }

  /** Unit surface normal [nx, ny, nz] (ny > 0) from central differences over one cell; NaN outside. */
  function normalAt(x, z) {
    const [fi, fj] = modelToGrid(x, z, grid);
    if (!(fi >= 0 && fj >= 0 && fi <= width - 1 && fj <= height - 1)) return [NaN, NaN, NaN];
    const dhdx = (sampleClamped(fi + 1, fj) - sampleClamped(fi - 1, fj)) / (2 * cell);
    const dhdz = (sampleClamped(fi, fj + 1) - sampleClamped(fi, fj - 1)) / (2 * cell);
    const len = Math.hypot(dhdx, 1, dhdz);
    return [-dhdx / len, 1 / len, -dhdz / len];
  }

  /** Slope in degrees and aspect (direction the slope faces, degrees clockwise from north). */
  function slopeAspectAt(x, z) {
    const [nx, ny, nz] = normalAt(x, z);
    if (Number.isNaN(ny)) return { slopeDeg: NaN, aspectDeg: NaN };
    const aspect = Math.atan2(nx, -nz) * R2D;
    return { slopeDeg: Math.acos(ny) * R2D, aspectDeg: (aspect + 360) % 360 };
  }

  return { grid, data, cell, sample, heightAt, heightAtLonLat, normalAt, slopeAspectAt };
}
