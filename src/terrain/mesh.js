// Terrain geometry from a heightfield.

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
 * @param {{stride?:number}} [opts] sample every n-th cell (2 gives about 103 m spacing on the base grid)
 */
export function buildTerrainGeometry(hf, { stride = 2 } = {}) {
  const { width, height } = hf.grid;
  const bounds = gridBounds(hf.grid);
  const cell = (bounds.x1 - bounds.x0) / width;
  const cols = steps(width, stride);
  const rows = steps(height, stride);
  const nx = cols.length;
  const nz = rows.length;

  const position = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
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
      uv[v * 2] = (i + 0.5) / width;
      uv[v * 2 + 1] = (j + 0.5) / height;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  // Two triangles per quad, counter-clockwise seen from above (+y): (a, c, b) and (b, c, d)
  // with a = north-west, b = north-east, c = south-west, d = south-east.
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
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.boundingBox = new THREE.Box3(
    new THREE.Vector3(bounds.x0, minY, bounds.z0),
    new THREE.Vector3(bounds.x1, maxY, bounds.z1),
  );
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
  geometry.userData = { nx, nz, stride, bounds, minY, maxY };
  return geometry;
}
