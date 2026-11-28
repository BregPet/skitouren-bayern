// Terrain geometry from a heightfield: the base mesh, the cut sides of the block, and the exact
// height of the drawn (triangulated) surface.

import * as THREE from 'three';
import { gridBounds } from '../geo/mercator.js';

/** 0, stride, 2*stride, ... and always the last index. */
function steps(count, stride) {
  const out = [];
  for (let i = 0; i < count - 1; i += stride) out.push(i);
  out.push(count - 1);
  return out;
}

/**
 * One indexed grid mesh for a heightfield, in the model frame (x east, y elevation in true
 * metres, z south). `uv` addresses the cell in grid-aligned textures: u = (i + 0.5) / width,
 * v = (j + 0.5) / height with row 0 in the north, so data textures must use `flipY = false`.
 * No vertex normals: the terrain material shades from a normal texture.
 * @param {object} hf Heightfield
 * @param {{stride?:number, uv?:boolean}} [opts] sample every n-th cell (2 gives about 103 m spacing
 *   on the base grid); `uv: false` leaves the uv attribute out (the terrain material derives it
 *   from the position)
 */
export function buildTerrainGeometry(hf, { stride = 2, uv: withUv = true } = {}) {
  const { width, height } = hf.grid;
  const bounds = gridBounds(hf.grid);
  const cell = (bounds.x1 - bounds.x0) / width;
  const cols = steps(width, stride);
  const rows = steps(height, stride);
  const nx = cols.length;
  const nz = rows.length;

  const position = new Float32Array(nx * nz * 3);
  const uv = withUv ? new Float32Array(nx * nz * 2) : null;
  let minY = Infinity, maxY = -Infinity;
  for (let r = 0; r < nz; r++) {
    const j = rows[r];
    for (let c = 0; c < nx; c++) {
      const i = cols[c];
      const v = r * nx + c;
      const y = hf.data[j * width + i];
      position[v * 3] = bounds.x0 + (i + 0.5) * cell;
      position[v * 3 + 1] = y;
      position[v * 3 + 2] = bounds.z0 + (j + 0.5) * cell;
      if (uv) {
        uv[v * 2] = (i + 0.5) / width;
        uv[v * 2 + 1] = (j + 0.5) / height;
      }
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  // Two triangles per quad, counter-clockwise seen from above (+y): (a, c, b) and (b, c, d)
  // with a = north-west, b = north-east, c = south-west, d = south-east. meshSurface() and the
  // detail cells rely on this split (diagonal from north-east to south-west).
  const index = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let r = 0; r < nz - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c;
      const b = a + 1;
      const cc = a + nx;
      const d = cc + 1;
      index[k++] = a; index[k++] = cc; index[k++] = b;
      index[k++] = b; index[k++] = cc; index[k++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  if (uv) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.boundingBox = new THREE.Box3(
    new THREE.Vector3(bounds.x0, minY, bounds.z0),
    new THREE.Vector3(bounds.x1, maxY, bounds.z1),
  );
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
  geometry.userData = { nx, nz, stride, bounds, minY, maxY };
  return geometry;
}

/**
 * Vertical sides from the rim of the base mesh down to a flat base at `baseY`, so the model reads
 * as a cut block. Uses the same rim vertices as buildTerrainGeometry (same stride), so there is
 * no gap between the surface and its sides. Normals point outwards.
 * @param {object} hf Heightfield
 * @param {{stride?:number, baseY?:number}} [opts]
 */
export function buildWallGeometry(hf, { stride = 2, baseY = 0 } = {}) {
  const { width, height } = hf.grid;
  const bounds = gridBounds(hf.grid);
  const cell = (bounds.x1 - bounds.x0) / width;
  const cols = steps(width, stride);
  const rows = steps(height, stride);
  const xOf = (i) => bounds.x0 + (i + 0.5) * cell;
  const zOf = (j) => bounds.z0 + (j + 0.5) * cell;
  const hAt = (i, j) => hf.data[j * width + i];

  // each side as a run of rim points, ordered so that the outward normal is on the left of the walk
  const sides = [
    { n: [0, 0, -1], pts: cols.map((i) => [xOf(i), hAt(i, 0), zOf(0)]).reverse() },                      // north
    { n: [0, 0, 1], pts: cols.map((i) => [xOf(i), hAt(i, height - 1), zOf(height - 1)]) },              // south
    { n: [-1, 0, 0], pts: rows.map((j) => [xOf(0), hAt(0, j), zOf(j)]) },                               // west
    { n: [1, 0, 0], pts: rows.map((j) => [xOf(width - 1), hAt(width - 1, j), zOf(j)]).reverse() },      // east
  ];
  const count = sides.reduce((s, side) => s + side.pts.length, 0);
  const position = new Float32Array(count * 2 * 3);
  const normal = new Float32Array(count * 2 * 3);
  const index = new Uint32Array((count - sides.length) * 6);
  let v = 0, k = 0;
  for (const side of sides) {
    const first = v;
    for (const [x, y, z] of side.pts) {
      position.set([x, y, z, x, baseY, z], v * 3);
      normal.set([...side.n, ...side.n], v * 3);
      v += 2;
    }
    for (let a = first; a + 2 < v; a += 2) {
      // top a, bottom a + 1, next top a + 2, next bottom a + 3; counter-clockwise seen from outside
      index[k++] = a; index[k++] = a + 1; index[k++] = a + 2;
      index[k++] = a + 2; index[k++] = a + 1; index[k++] = a + 3;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The table under the block: a flat grid at y = 0 that reaches `reach` metres from the origin.
 * Lines are dense near the model and spread out geometrically, because one giant quad loses
 * the precision of its interpolated world position (the shadow around the block needs it).
 * @param {number} [reach] half edge length in metres
 */
export function buildTableGeometry(reach = 2.5e6) {
  const half = [0];
  for (let v = 12000; v < reach; v *= 1.4) half.push(v);
  half.push(reach);
  const axis = [...half.slice(1).reverse().map((v) => -v), ...half];
  const n = axis.length;
  const position = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) position.set([axis[i], 0, axis[j]], (j * n + i) * 3);
  const index = new Uint16Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      index[k++] = a; index[k++] = c; index[k++] = b;
      index[k++] = b; index[k++] = c; index[k++] = d;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Height of the drawn base surface: the triangles of buildTerrainGeometry at the same stride,
 * not the bilinear heightfield. Lines and markers that must sit on the model, the detail cells
 * (which have to meet the base without a crack) and picking use this.
 * @param {object} hf Heightfield
 * @param {number} [stride]
 * @returns {(x:number, z:number) => number} metres, NaN outside the mesh
 */
export function meshSurface(hf, stride = 2) {
  const { width, height } = hf.grid;
  const data = hf.data;
  const bounds = gridBounds(hf.grid);
  const cell = (bounds.x1 - bounds.x0) / width;
  const lastCol = Math.ceil((width - 1) / stride) - 1;    // index of the last quad column
  const lastRow = Math.ceil((height - 1) / stride) - 1;
  return function surfaceAt(x, z) {
    const fi = (x - bounds.x0) / cell - 0.5;
    const fj = (z - bounds.z0) / cell - 0.5;
    if (!(fi >= 0 && fj >= 0 && fi <= width - 1 && fj <= height - 1)) return NaN;
    const c = Math.min(Math.floor(fi / stride), lastCol);
    const r = Math.min(Math.floor(fj / stride), lastRow);
    const i0 = c * stride, i1 = Math.min(i0 + stride, width - 1);
    const j0 = r * stride, j1 = Math.min(j0 + stride, height - 1);
    const u = (fi - i0) / (i1 - i0);
    const v = (fj - j0) / (j1 - j0);
    const a = data[j0 * width + i0], b = data[j0 * width + i1];
    const cc = data[j1 * width + i0], d = data[j1 * width + i1];
    // triangles (a, c, b) and (b, c, d): the diagonal runs from b (north-east) to c (south-west)
    return u + v <= 1 ? a + u * (b - a) + v * (cc - a) : d + (1 - u) * (cc - d) + (1 - v) * (b - d);
  };
}
