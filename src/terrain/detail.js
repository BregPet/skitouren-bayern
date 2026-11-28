// Sharp terrain cells on top of the base mesh. Browser only.
//
// A cell is one zoom-12 tile (about 6.6 km): four zoom-13 Mapterhorn tiles give 1024 x 1024
// heights of 6.45 m, from which the cell gets its own geometry, normals and steepness. While a
// cell is loaded the base mesh is discarded inside it (a small mask texture tells the base
// shader), so the two never fight.
//
// No cracks, by construction:
//  - Vertices sit on pixel corners, so neighbouring cells share their rim vertices; the height
//    there is the mean of the four pixels around the corner, read through a one-pixel halo that
//    is copied from the loaded neighbour.
//  - Towards a side without a loaded neighbour the heights blend into the drawn base surface
//    (meshSurface) and reach it exactly on the rim. Every kink of the base surface along a cell
//    rim falls on a multiple of half a base cell, i.e. on a detail vertex (stride 1, 2 or 4).
//  - A short skirt under the rim covers what floating point leaves over.

import * as THREE from 'three';
import { pixelToModel, pixelSizeModel } from '../geo/mercator.js';
import { fetchTerrainTile, fetchOrthoTile, TERRAIN_TILE_SIZE } from './tiles.js';
import { STEEP_BYTE_PER_DEG } from './derive.js';

export const CELL_ZOOM = 12;
export const DETAIL_ZOOM = 13;
const PX = 2 * TERRAIN_TILE_SIZE;   // zoom-13 pixels per cell edge
const PAD = PX + 2;                 // plus a one-pixel halo
const R2D = 180 / Math.PI;
const ORTHO_TILE = 256;

/**
 * @param {object} cfg
 * @param {THREE.Object3D} cfg.world parent of the cell meshes
 * @param {object} cfg.data loadStatic result (base grid, region raster)
 * @param {(x:number,z:number)=>number} cfg.baseSurface drawn height of the base mesh
 * @param {(own:object)=>THREE.ShaderMaterial} cfg.createMaterial detail material with these own uniforms
 * @param {(bytes:Uint8Array,w:number,h:number)=>THREE.Texture} cfg.attributeTexture
 * @param {()=>void} cfg.invalidate request a redraw
 * @param {number} [cfg.maxCells] cap on loaded cells (pinned ones included)
 * @param {number} [cfg.stride] zoom-13 pixels per vertex: 1, 2 or 4
 * @param {number} [cfg.blend] width of the blend into the base, as a share of the cell edge
 * @param {number} [cfg.orthoZoom] zoom of the aerial photo (cell zoom + 2 = 16 tiles per cell)
 */
export function createDetail({
  world, data, baseSurface, createMaterial, attributeTexture, invalidate,
  maxCells = 12, stride = 2, blend = 0.1, skirt_m = 40, orthoZoom = 14, fadeSeconds = 0.5,
  reducedMotion = false, maxAnisotropy = 4, layer = null,
}) {
  if (![1, 2, 4].includes(stride)) throw new RangeError('detail: stride must be 1, 2 or 4');
  const { grid } = data;
  const perCell = grid.tileSize / 2 ** (CELL_ZOOM - grid.zoom);        // base cells per cell edge (128)
  const pxPerBase = PX / perCell;                                       // zoom-13 pixels per base cell (8)
  const pxSize = pixelSizeModel(DETAIL_ZOOM, TERRAIN_TILE_SIZE);        // metres
  const size = PX * pxSize;                                             // cell edge in metres

  // lattice of all cells that touch the base grid
  const tx0 = Math.floor(grid.px0 / perCell);
  const ty0 = Math.floor(grid.py0 / perCell);
  const cols = Math.floor((grid.px0 + grid.width - 1) / perCell) - tx0 + 1;
  const rows = Math.floor((grid.py0 + grid.height - 1) / perCell) - ty0 + 1;
  const [originX, originZ] = pixelToModel(tx0 * TERRAIN_TILE_SIZE, ty0 * TERRAIN_TILE_SIZE, CELL_ZOOM, TERRAIN_TILE_SIZE);
  const lattice = { x0: originX, z0: originZ, size, cols, rows, tx0, ty0 };

  // one byte per cell: fade 0..255 of the loaded cell; the base shader discards where it is set
  const maskBytes = new Uint8Array(cols * rows);
  const maskTexture = new THREE.DataTexture(maskBytes, cols, rows, THREE.RedFormat, THREE.UnsignedByteType);
  maskTexture.minFilter = maskTexture.magFilter = THREE.NearestFilter;
  maskTexture.generateMipmaps = false;
  maskTexture.needsUpdate = true;

  // geometry shared by all cells: an N x N vertex grid plus a ring of skirt vertices
  const N = PX / stride + 1;
  const M = N + 2;
  const gridAttr = new THREE.BufferAttribute(new Float32Array(M * M * 2), 2);
  for (let b = 0; b < M; b++) {
    for (let a = 0; a < M; a++) {
      gridAttr.array[(b * M + a) * 2] = Math.min(N - 1, Math.max(0, a - 1)) / (N - 1);
      gridAttr.array[(b * M + a) * 2 + 1] = Math.min(N - 1, Math.max(0, b - 1)) / (N - 1);
    }
  }
  const indexAttr = new THREE.BufferAttribute(new Uint32Array((M - 1) * (M - 1) * 6), 1);
  {
    let k = 0;
    const index = indexAttr.array;
    for (let b = 0; b < M - 1; b++) {
      for (let a = 0; a < M - 1; a++) {
        const nw = b * M + a, ne = nw + 1, sw = nw + M, se = sw + 1;
        index[k++] = nw; index[k++] = sw; index[k++] = ne;      // same split as the base mesh
        index[k++] = ne; index[k++] = sw; index[k++] = se;
      }
    }
  }

  /** @type {Map<string, object>} */
  const cells = new Map();
  const slots = new Array(cols * rows).fill(null);   // loaded cell per lattice position, for fast lookups
  const spare = [];             // buffers, textures and geometry of evicted cells, reused by the next one
  const listeners = new Set();
  let orthoOpacity = 0;
  let clock = 0;
  let failures = 0;
  let disposed = false;
  let orthoCanvas = null;
  const buildMs = { last: 0, max: 0 };      // main-thread time to turn four decoded tiles into a cell

  const keyOf = (tx, ty) => `${tx}/${ty}`;
  const ready = (tx, ty) => {
    const a = tx - tx0, b = ty - ty0;
    return a >= 0 && b >= 0 && a < cols && b < rows ? slots[b * cols + a] : null;
  };
  /** A cell can be loaded when the whole of it lies on the base mesh (its rim needs base heights). */
  const loadable = (tx, ty) =>
    tx * perCell >= grid.px0 + 0.5 && (tx + 1) * perCell <= grid.px0 + grid.width - 0.5 &&
    ty * perCell >= grid.py0 + 0.5 && (ty + 1) * perCell <= grid.py0 + grid.height - 0.5;
  const cellOrigin = (tx, ty) => [originX + (tx - tx0) * size, originZ + (ty - ty0) * size];

  function emit() {
    const list = [];
    let loading = 0;
    for (const cell of cells.values()) {
      if (cell.state === 'ready') list.push({ key: cell.key, x0: cell.x0, z0: cell.z0, x1: cell.x0 + size, z1: cell.z0 + size, pinned: cell.pinned });
      else loading++;
    }
    for (const fn of listeners) fn({ loading, cells: list, failed: failures });
  }

  // --- per-cell data -------------------------------------------------------------------------

  /** Copies the rim pixels of loaded neighbours into the halo; replicates the own rim elsewhere. */
  function fillHalo(cell) {
    const P = cell.P;
    const at = (dx, dy) => ready(cell.tx + dx, cell.ty + dy)?.P ?? null;
    const west = at(-1, 0), east = at(1, 0), north = at(0, -1), south = at(0, 1);
    for (let j = 1; j <= PX; j++) {
      P[j * PAD] = west ? west[j * PAD + PX] : P[j * PAD + 1];
      P[j * PAD + PX + 1] = east ? east[j * PAD + 1] : P[j * PAD + PX];
    }
    for (let i = 1; i <= PX; i++) {
      P[i] = north ? north[PX * PAD + i] : P[PAD + i];
      P[(PX + 1) * PAD + i] = south ? south[PAD + i] : P[PX * PAD + i];
    }
    // corners: the diagonal neighbour's pixel that touches the corner, else the mean of the two halo ends
    const corner = (dx, dy, a, b) => {
      const other = at(dx, dy);
      return other ? other[(dy < 0 ? PX : 1) * PAD + (dx < 0 ? PX : 1)] : 0.5 * (P[a] + P[b]);
    };
    P[0] = corner(-1, -1, 1, PAD);
    P[PX + 1] = corner(1, -1, PX, PAD + PX + 1);
    P[(PX + 1) * PAD] = corner(-1, 1, PX * PAD, (PX + 1) * PAD + 1);
    P[(PX + 1) * PAD + PX + 1] = corner(1, 1, PX * PAD + PX + 1, (PX + 1) * PAD + PX);
  }

  /** Normals and steepness of the pixels in [i0, i1) x [j0, j1) from the cell's own heights (Horn 3 x 3). */
  function deriveRect(cell, i0, j0, i1, j1) {
    const { P, attr } = cell;
    const k8 = 1 / (8 * pxSize);
    for (let j = j0; j < j1; j++) {
      let c = (j + 1) * PAD + i0 + 1;
      let o = (j * PX + i0) * 4;
      for (let i = i0; i < i1; i++, c++, o += 4) {
        const nw = P[c - PAD - 1], n = P[c - PAD], ne = P[c - PAD + 1];
        const w = P[c - 1], e = P[c + 1];
        const sw = P[c + PAD - 1], s = P[c + PAD], se = P[c + PAD + 1];
        const dhdx = (ne + 2 * e + se - (nw + 2 * w + sw)) * k8;
        const dhdz = (sw + 2 * s + se - (nw + 2 * n + ne)) * k8;
        const g2 = dhdx * dhdx + dhdz * dhdz;
        const inv = 127.5 / Math.sqrt(g2 + 1);
        attr[o] = Math.round(127.5 - dhdx * inv);
        attr[o + 1] = Math.round(127.5 - dhdz * inv);
        attr[o + 2] = Math.min(255, Math.round(Math.atan(Math.sqrt(g2)) * R2D * STEEP_BYTE_PER_DEG));
      }
    }
  }

  /** Alpha channel: inside Bavaria, bilinear from the base region raster. */
  function deriveMask(cell) {
    const { attr } = cell;
    const bi0 = cell.tx * perCell - grid.px0;      // base column of the cell's first base cell
    const bj0 = cell.ty * perCell - grid.py0;
    const inside = (i, j) => (data.regionId[Math.min(grid.height - 1, Math.max(0, j)) * grid.width + Math.min(grid.width - 1, Math.max(0, i))] & 128 ? 255 : 0);
    let all = inside(bi0, bj0), uniform = true;
    for (let j = -1; j <= perCell && uniform; j++) for (let i = -1; i <= perCell; i++) if (inside(bi0 + i, bj0 + j) !== all) { uniform = false; break; }
    if (uniform) {
      for (let o = 3; o < attr.length; o += 4) attr[o] = all;
      return;
    }
    for (let j = 0; j < PX; j++) {
      const fj = bj0 + (j + 0.5) / pxPerBase - 0.5;
      const j0 = Math.floor(fj), tz = fj - j0;
      for (let i = 0; i < PX; i++) {
        const fi = bi0 + (i + 0.5) / pxPerBase - 0.5;
        const i0 = Math.floor(fi), tx = fi - i0;
        const v = (inside(i0, j0) * (1 - tx) + inside(i0 + 1, j0) * tx) * (1 - tz) + (inside(i0, j0 + 1) * (1 - tx) + inside(i0 + 1, j0 + 1) * tx) * tz;
        attr[(j * PX + i) * 4 + 3] = Math.round(v);
      }
    }
  }

  /** Vertex heights: pixel-corner means, blended into the base surface towards unloaded neighbours. */
  function buildHeights(cell) {
    const { P, H } = cell;
    const open = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && !ready(cell.tx + dx, cell.ty + dy)) open.push(dx, dy);
    let minY = Infinity, maxY = -Infinity;
    for (let b = 0; b < N; b++) {
      const v = b / (N - 1);
      const z = cell.z0 + v * size;
      const row = b * stride * PAD;
      const nearRow = v < blend || v > 1 - blend;
      for (let a = 0; a < N; a++) {
        const p = row + a * stride;
        let h = 0.25 * (P[p] + P[p + 1] + P[p + PAD] + P[p + PAD + 1]);
        const u = a / (N - 1);
        if (open.length && (nearRow || u < blend || u > 1 - blend)) {
          let weight = 0;
          for (let k = 0; k < open.length; k += 2) {
            const dx = open[k], dy = open[k + 1];
            const ex = dx < 0 ? u : dx > 0 ? 1 - u : 0;
            const ez = dy < 0 ? v : dy > 0 ? 1 - v : 0;
            const t = Math.sqrt(ex * ex + ez * ez) / blend;        // 0 on the open side, 1 at the end of the blend
            if (t < 1) weight = Math.max(weight, 1 - t * t * (3 - 2 * t));
          }
          if (weight >= 1) h = baseSurface(cell.x0 + u * size, z);
          else if (weight > 0) h += (baseSurface(cell.x0 + u * size, z) - h) * weight;
        }
        H[(b + 1) * M + a + 1] = h;
        if (h < minY) minY = h;
        if (h > maxY) maxY = h;
      }
    }
    // skirt ring: the rim again, lowered
    for (let b = 1; b <= N; b++) {
      H[b * M] = H[b * M + 1] - skirt_m;
      H[b * M + M - 1] = H[b * M + M - 2] - skirt_m;
    }
    for (let a = 0; a < M; a++) {
      const src = Math.min(N, Math.max(1, a));
      H[a] = H[M + src] - skirt_m;
      H[(M - 1) * M + a] = H[(M - 2) * M + src] - skirt_m;
    }
    cell.minY = minY;
    cell.maxY = maxY;
    cell.heightAttr.needsUpdate = true;
    const centre = new THREE.Vector3(cell.x0 + size / 2, (minY + maxY) / 2 - skirt_m / 2, cell.z0 + size / 2);
    cell.geometry.boundingSphere = new THREE.Sphere(centre, Math.hypot(size / 2, size / 2, (maxY - minY + skirt_m) / 2));
    cell.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(cell.x0, minY - skirt_m, cell.z0), new THREE.Vector3(cell.x0 + size, maxY, cell.z0 + size));
  }

  /** Buffers, texture, geometry and material for one cell, taken from an evicted cell if possible. */
  function equip(cell) {
    const kit = spare.pop() ?? (() => {
      const attr = new Uint8Array(PX * PX * 4);
      const H = new Float32Array(M * M);
      const geometry = new THREE.BufferGeometry();
      const heightAttr = new THREE.BufferAttribute(H, 1);
      geometry.setAttribute('aGrid', gridAttr);
      geometry.setAttribute('aHeight', heightAttr);
      geometry.setIndex(indexAttr);
      const attrTexture = attributeTexture(attr, PX, PX);
      const uniforms = {
        uAttr: { value: attrTexture }, uOrtho: { value: blankTexture() }, uCell: { value: new THREE.Vector3() },
        uFade: { value: 0 }, uOrthoMix: { value: 0 },
      };
      const material = createMaterial(uniforms);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'terrain-detail';
      mesh.matrixAutoUpdate = false;
      if (layer !== null) mesh.layers.enable(layer);
      return { P: new Float32Array(PAD * PAD), attr, H, geometry, heightAttr, attrTexture, uniforms, material, mesh };
    })();
    Object.assign(cell, kit);
    cell.kit = kit;
  }

  function setFade(cell, fade) {
    cell.fade = fade;
    const byte = Math.round(Math.min(1, Math.max(0, fade)) * 255);
    maskBytes[(cell.ty - ty0) * cols + (cell.tx - tx0)] = byte;
    maskTexture.needsUpdate = true;
    cell.uniforms.uFade.value = byte / 255;      // the same quantised value on both sides of the cross-fade
  }

  /** The eight neighbours that are loaded. */
  function* neighbours(cell) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const other = (dx || dy) && ready(cell.tx + dx, cell.ty + dy);
      if (other) yield [other, dx, dy];
    }
  }

  /** A neighbour appeared or left: refresh this cell's halo, its rim normals and its heights. */
  function restitch(cell, dx, dy) {
    fillHalo(cell);
    if (dx === 0 || dy === 0) {
      // only the outermost pixel row or column facing the changed neighbour reads the halo
      if (dx < 0) deriveRect(cell, 0, 0, 1, PX);
      if (dx > 0) deriveRect(cell, PX - 1, 0, PX, PX);
      if (dy < 0) deriveRect(cell, 0, 0, PX, 1);
      if (dy > 0) deriveRect(cell, 0, PX - 1, PX, PX);
      cell.attrTexture.needsUpdate = true;
    }
    buildHeights(cell);
  }

  function attach(cell, tiles) {
    const started = performance.now();
    equip(cell);
    const P = cell.P;
    tiles.forEach((tile, t) => {
      const ox = (t % 2) * TERRAIN_TILE_SIZE, oy = (t >> 1) * TERRAIN_TILE_SIZE;
      for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
        P.set(tile.subarray(row * TERRAIN_TILE_SIZE, (row + 1) * TERRAIN_TILE_SIZE), (oy + row + 1) * PAD + ox + 1);
      }
    });
    cell.state = 'ready';
    cell.lastUsed = ++clock;
    slots[(cell.ty - ty0) * cols + (cell.tx - tx0)] = cell;
    fillHalo(cell);
    deriveRect(cell, 0, 0, PX, PX);
    deriveMask(cell);
    cell.attrTexture.needsUpdate = true;
    buildHeights(cell);
    cell.uniforms.uCell.value.set(cell.x0, cell.z0, size);
    cell.uniforms.uOrtho.value = blankTexture();
    cell.uniforms.uOrthoMix.value = 0;
    cell.ortho = { state: 'none', texture: null, fade: 0, abort: null };
    setFade(cell, reducedMotion ? 1 : 0);
    world.add(cell.mesh);
    cell.mesh.updateMatrix();
    for (const [other, dx, dy] of neighbours(cell)) restitch(other, -dx, -dy);
    if (orthoOpacity > 0) loadOrtho(cell);
    evict();
    buildMs.last = performance.now() - started;
    buildMs.max = Math.max(buildMs.max, buildMs.last);
    emit();
    invalidate();
  }

  let blank = null;
  function blankTexture() {
    if (!blank) {
      blank = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
      blank.needsUpdate = true;
    }
    return blank;
  }

  function dropOrtho(cell) {
    if (!cell.ortho) return;
    cell.ortho.abort?.abort();
    if (cell.ortho.texture) {
      cell.ortho.texture.image?.close?.();
      cell.ortho.texture.dispose();
    }
    cell.ortho = { state: 'none', texture: null, fade: 0, abort: null };
    if (cell.uniforms) {
      cell.uniforms.uOrtho.value = blankTexture();
      cell.uniforms.uOrthoMix.value = 0;
    }
  }

  function remove(cell) {
    cells.delete(cell.key);
    cell.abort?.abort();
    if (cell.state !== 'ready') return;
    cell.state = 'gone';
    slots[(cell.ty - ty0) * cols + (cell.tx - tx0)] = null;
    dropOrtho(cell);
    world.remove(cell.mesh);
    maskBytes[(cell.ty - ty0) * cols + (cell.tx - tx0)] = 0;
    maskTexture.needsUpdate = true;
    spare.push(cell.kit);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const other = (dx || dy) && ready(cell.tx + dx, cell.ty + dy);
      if (other) restitch(other, -dx, -dy);
    }
  }

  /** Keeps at most maxCells loaded: the least recently used unpinned cells go first. */
  function evict() {
    const loaded = [...cells.values()].filter((c) => c.state === 'ready');
    const free = loaded.filter((c) => !c.pinned).sort((a, b) => a.lastUsed - b.lastUsed);
    let over = loaded.length - maxCells;
    while (over-- > 0 && free.length) remove(free.shift());
  }

  async function load(cell) {
    cell.abort = new AbortController();
    const { signal } = cell.abort;
    try {
      const tiles = await Promise.all(
        [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => fetchTerrainTile(DETAIL_ZOOM, 2 * cell.tx + dx, 2 * cell.ty + dy, { signal })),
      );
      if (signal.aborted || disposed || cells.get(cell.key) !== cell) return;
      attach(cell, tiles);
    } catch (error) {
      if (cells.get(cell.key) === cell) cells.delete(cell.key);
      if (signal.aborted || disposed) return;
      failures++;
      console.warn(`detail: cell ${cell.key} failed: ${error.message}`);
      emit();
    }
  }

  // --- aerial photo ----------------------------------------------------------------------------

  async function loadOrtho(cell) {
    if (cell.ortho.state !== 'none') return;
    const n = 2 ** (orthoZoom - CELL_ZOOM);          // tiles per cell edge
    cell.ortho.state = 'loading';
    const abort = (cell.ortho.abort = new AbortController());
    const jobs = [];
    for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) {
      jobs.push(fetchOrthoTile(orthoZoom, cell.tx * n + dx, cell.ty * n + dy, { signal: abort.signal }).then((bitmap) => ({ bitmap, dx, dy }), () => null));
    }
    const tiles = (await Promise.all(jobs)).filter(Boolean);
    if (abort.signal.aborted || disposed || cell.state !== 'ready') {
      for (const t of tiles) t.bitmap.close();
      return;
    }
    const edge = n * ORTHO_TILE;
    orthoCanvas ??= new OffscreenCanvas(edge, edge);
    const ctx = orthoCanvas.getContext('2d');
    ctx.clearRect(0, 0, edge, edge);
    for (const { bitmap, dx, dy } of tiles) {
      ctx.drawImage(bitmap, dx * ORTHO_TILE, dy * ORTHO_TILE);
      bitmap.close();
    }
    const texture = new THREE.Texture(orthoCanvas.transferToImageBitmap());
    texture.flipY = false;                            // row 0 is the north edge, like every grid texture here
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.anisotropy = maxAnisotropy;
    texture.needsUpdate = true;
    cell.ortho = { state: 'ready', texture, fade: reducedMotion ? 1 : 0, abort: null, tiles: tiles.length };
    cell.uniforms.uOrtho.value = texture;
    cell.uniforms.uOrthoMix.value = orthoOpacity * cell.ortho.fade;
    invalidate();      // no change event: listeners care about heights, and those did not change
  }

  // --- sampling --------------------------------------------------------------------------------

  function cellAt(x, z) {
    const a = Math.floor((x - originX) / size), b = Math.floor((z - originZ) / size);
    return a >= 0 && b >= 0 && a < cols && b < rows ? slots[b * cols + a] : null;
  }

  /** Bilinear zoom-13 height in a loaded cell (the halo makes the outer half pixel valid too). */
  function bilinear(cell, x, z) {
    const fx = Math.min(PX, Math.max(0, (x - cell.x0) / pxSize + 0.5));
    const fz = Math.min(PX, Math.max(0, (z - cell.z0) / pxSize + 0.5));
    const i = Math.min(PX, Math.floor(fx)), j = Math.min(PX, Math.floor(fz));
    const tx = fx - i, tz = fz - j;
    const p = j * PAD + i;
    const P = cell.P;
    return (P[p] * (1 - tx) + P[p + 1] * tx) * (1 - tz) + (P[p + PAD] * (1 - tx) + P[p + PAD + 1] * tx) * tz;
  }

  return {
    lattice,
    maskTexture,
    vertexCount: M * M,
    triangleCount: (M - 1) * (M - 1) * 2,

    /** Load and pin the cells that touch a box in model metres; null unpins everything. */
    setBox(box) {
      const wanted = [];
      if (box) {
        const a0 = Math.floor((Math.min(box.x0, box.x1) - originX) / size), a1 = Math.floor((Math.max(box.x0, box.x1) - originX) / size);
        const b0 = Math.floor((Math.min(box.z0, box.z1) - originZ) / size), b1 = Math.floor((Math.max(box.z0, box.z1) - originZ) / size);
        const cx = (box.x0 + box.x1) / 2, cz = (box.z0 + box.z1) / 2;
        for (let b = Math.max(0, b0); b <= Math.min(rows - 1, b1); b++) {
          for (let a = Math.max(0, a0); a <= Math.min(cols - 1, a1); a++) {
            const tx = tx0 + a, ty = ty0 + b;
            if (!loadable(tx, ty)) continue;
            const [x0, z0] = cellOrigin(tx, ty);
            wanted.push({ tx, ty, x0, z0, d: Math.hypot(x0 + size / 2 - cx, z0 + size / 2 - cz) });
          }
        }
        wanted.sort((p, q) => p.d - q.d);
        wanted.length = Math.min(wanted.length, maxCells);       // more than the cap: keep those nearest the centre
      }
      const keep = new Set(wanted.map((w) => keyOf(w.tx, w.ty)));
      for (const cell of [...cells.values()]) {
        if (keep.has(cell.key)) continue;
        if (cell.pinned) cell.lastUsed = ++clock;
        cell.pinned = false;
        if (cell.state === 'loading') remove(cell);               // not wanted any more: stop the download
      }
      for (const w of wanted) {
        const key = keyOf(w.tx, w.ty);
        let cell = cells.get(key);
        if (cell) {
          cell.pinned = true;
          continue;
        }
        cell = { key, tx: w.tx, ty: w.ty, x0: w.x0, z0: w.z0, state: 'loading', pinned: true, lastUsed: ++clock, fade: 0 };
        cells.set(key, cell);
        load(cell);
      }
      evict();
      emit();
      invalidate();
    },

    /** Opacity 0..1 of the aerial photo on the loaded cells; the tiles load on first use. */
    setOrtho(opacity) {
      orthoOpacity = Math.min(1, Math.max(0, opacity));
      for (const cell of cells.values()) {
        if (cell.state !== 'ready') continue;
        if (orthoOpacity > 0) loadOrtho(cell);
        cell.uniforms.uOrthoMix.value = orthoOpacity * cell.ortho.fade;
      }
      invalidate();
    },

    /** Advances the fades; true while something still animates. */
    update(dt) {
      let busy = false;
      const step = reducedMotion ? 1 : dt / fadeSeconds;
      for (const cell of cells.values()) {
        if (cell.state !== 'ready') continue;
        if (cell.fade < 1) {
          setFade(cell, Math.min(1, cell.fade + step));
          busy = true;
        }
        if (cell.ortho.state === 'ready' && cell.ortho.fade < 1) {
          cell.ortho.fade = Math.min(1, cell.ortho.fade + step);
          cell.uniforms.uOrthoMix.value = orthoOpacity * cell.ortho.fade;
          busy = true;
        }
      }
      return busy;
    },

    /** True height from the zoom-13 data, or NaN where no cell is loaded. */
    heightAt(x, z) {
      const cell = cellAt(x, z);
      return cell ? bilinear(cell, x, z) : NaN;
    },

    /** Height of the drawn detail surface (its triangles), or NaN where no cell is loaded. */
    surfaceAt(x, z) {
      const cell = cellAt(x, z);
      if (!cell) return NaN;
      const fa = Math.min(N - 1, Math.max(0, ((x - cell.x0) / size) * (N - 1)));
      const fb = Math.min(N - 1, Math.max(0, ((z - cell.z0) / size) * (N - 1)));
      const a = Math.min(N - 2, Math.floor(fa)), b = Math.min(N - 2, Math.floor(fb));
      const u = fa - a, v = fb - b;
      const o = (b + 1) * M + a + 1;
      const H = cell.H;
      const nw = H[o], ne = H[o + 1], sw = H[o + M], se = H[o + M + 1];
      return u + v <= 1 ? nw + u * (ne - nw) + v * (sw - nw) : se + (1 - u) * (sw - se) + (1 - v) * (ne - se);
    },

    /** Slope facts from the zoom-13 data, or null where no cell is loaded. */
    sampleAt(x, z) {
      const cell = cellAt(x, z);
      if (!cell) return null;
      const dhdx = (bilinear(cell, x + pxSize, z) - bilinear(cell, x - pxSize, z)) / (2 * pxSize);
      const dhdz = (bilinear(cell, x, z + pxSize) - bilinear(cell, x, z - pxSize)) / (2 * pxSize);
      const len = Math.hypot(dhdx, 1, dhdz);
      const slopeDeg = Math.acos(1 / len) * R2D;
      return { ele_m: bilinear(cell, x, z), normal: [-dhdx / len, 1 / len, -dhdz / len], slopeDeg, steepDeg: slopeDeg };
    },

    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    stats() {
      let loaded = 0, loading = 0, pinned = 0, photos = 0;
      for (const cell of cells.values()) {
        if (cell.state === 'ready') loaded++;
        else loading++;
        if (cell.pinned) pinned++;
        if (cell.ortho?.state === 'ready') photos++;
      }
      return { loaded, loading, pinned, photos, failed: failures, maxCells, trianglesPerCell: (M - 1) * (M - 1) * 2, spare: spare.length, buildMs: { ...buildMs } };
    },

    dispose() {
      disposed = true;
      for (const cell of [...cells.values()]) remove(cell);
      for (const kit of spare) {
        kit.attrTexture.dispose();
        kit.material.dispose();
        kit.geometry.dispose();
      }
      spare.length = 0;
      maskTexture.dispose();
      blank?.dispose();
      listeners.clear();
    },
  };
}
