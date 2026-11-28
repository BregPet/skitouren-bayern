// The terrain view: the sculpted block (base mesh, cut sides, table), its data layers, sharp
// detail cells with the aerial photo, picking and terrain facts. See CONTRACT.md, stream A1.
//
// Layers are float uniforms shared by the base mesh and all detail cells; nothing recompiles when
// a layer, the bulletin or the snow pack changes.

import * as THREE from 'three';
import { toLonLat, gridBounds } from '../geo/mercator.js';
import { buildTerrainGeometry, buildWallGeometry, buildTableGeometry, meshSurface } from '../terrain/mesh.js';
import {
  LAYERS, layerUniform, createTerrainShared, createTerrainMaterial, createWallMaterial, createTableMaterial, attributeTexture,
} from '../terrain/material.js';
import { createDetail } from '../terrain/detail.js';
import { sectorOfNormal } from '../terrain/pack-eval.js';

/** Camera layer that holds only the terrain meshes (used by `probe`). */
export const TERRAIN_LAYER = 5;

const R2D = 180 / Math.PI;
const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

/**
 * @param {object} app createScene result
 * @param {object} data loadStatic result
 * @param {object} [opts]
 * @param {number} [opts.stride] base mesh sampling in cells (2)
 * @param {number} [opts.baseY] elevation of the flat underside of the block in metres (-500)
 * @param {number} [opts.maxDetailCells] cap on loaded detail cells (12)
 * @param {number} [opts.detailStride] zoom-13 pixels per detail vertex: 1, 2 or 4 (2)
 * @param {number} [opts.orthoZoom] zoom of the aerial photo tiles (14: 16 tiles per cell)
 * @param {boolean} [opts.reducedMotion] jump instead of fading (default: the user's system setting)
 * @param {object} [opts.look] overrides for LOOK in src/terrain/material.js
 */
export function createTerrainView(app, data, opts = {}) {
  const {
    stride = 2, baseY = -500, maxDetailCells = 12, detailStride = 2, orthoZoom = 14, look,
    reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  } = opts;
  const { grid, hf } = data;
  const bounds = gridBounds(grid);
  const cell = (bounds.x1 - bounds.x0) / grid.width;
  const shared = createTerrainShared(data, { look });
  const U = shared.uniforms;

  // --- the block ---------------------------------------------------------------------------
  const baseGeometry = buildTerrainGeometry(hf, { stride, uv: false });
  const baseMaterial = createTerrainMaterial(shared);
  const base = new THREE.Mesh(baseGeometry, baseMaterial);
  base.name = 'terrain-base';
  base.frustumCulled = false;
  base.matrixAutoUpdate = false;
  base.layers.enable(TERRAIN_LAYER);

  const walls = new THREE.Mesh(buildWallGeometry(hf, { stride, baseY }), createWallMaterial(shared));
  walls.name = 'terrain-walls';
  walls.matrixAutoUpdate = false;

  // the block's footprint is the rim of the mesh: the centres of the outer cells
  const block = { x0: bounds.x0 + cell / 2, z0: bounds.z0 + cell / 2, x1: bounds.x1 - cell / 2, z1: bounds.z1 - cell / 2, height: 1 };
  const tableMaterial = createTableMaterial(shared, block);
  const table = new THREE.Mesh(buildTableGeometry(), tableMaterial);
  table.name = 'terrain-table';
  table.position.y = baseY;
  table.frustumCulled = false;
  table.updateMatrix();
  table.matrixAutoUpdate = false;

  const group = new THREE.Group();
  group.name = 'terrain';
  group.add(base, walls, table);
  app.world.add(group);

  const baseSurface = meshSurface(hf, stride);

  // --- detail cells ------------------------------------------------------------------------
  const detail = createDetail({
    world: group, data, baseSurface, attributeTexture,
    createMaterial: (own) => createTerrainMaterial(shared, { detail: true, own }),
    invalidate: app.invalidate,
    maxCells: maxDetailCells, stride: detailStride, orthoZoom, reducedMotion,
    maxAnisotropy: Math.min(8, app.renderer.capabilities.getMaxAnisotropy()),
    layer: TERRAIN_LAYER,
  });
  baseMaterial.uniforms.uCells.value = detail.maskTexture;
  U.uCellGrid.value.set(detail.lattice.x0, detail.lattice.z0, detail.lattice.size);

  // --- per-frame uniforms: exaggeration, exposure gain, haze range, shadow length ---------------
  // Runs from onBeforeRender of whichever terrain mesh is drawn first in a frame.
  let syncedFrame = -1;
  function sync(renderer, _scene, camera) {
    const frame = renderer.info.render.frame;
    if (frame === syncedFrame) return;
    syncedFrame = frame;
    const exag = app.world.scale.y;
    U.uExag.value = exag;
    // the look is tuned at one exposure; cancel whatever the scene uses instead
    U.uGain.value = renderer.toneMapping === THREE.NoToneMapping ? 1 : shared.look.exposure / renderer.toneMappingExposure;
    // haze reaches further the higher the camera is, so the model stays clear from above and
    // fades towards the horizon when the view is flat
    const height = Math.max(0, camera.position.y - baseY * exag);
    U.uHaze.value.x = 1 / Math.min(4e6, Math.max(1.6e5, height * 12));
    tableMaterial.uniforms.uBlockHeight.value = (1100 - baseY) * exag;
  }
  for (const mesh of [base, walls, table]) mesh.onBeforeRender = sync;
  const offSun = app.onSun((dir) => {
    U.uSun.value.copy(dir).normalize();
    app.invalidate();
  });

  // --- layers and fades ------------------------------------------------------------------------
  const fades = new Map();     // uniform holder -> { from, to, t, seconds }
  function fadeTo(holder, to, seconds) {
    if (reducedMotion || !(seconds > 0) || holder.value === to) {
      fades.delete(holder);
      holder.value = to;
    } else {
      fades.set(holder, { from: holder.value, to, t: 0, seconds });
    }
    app.invalidate();
  }
  const offFrame = app.onFrame((dt) => {
    let busy = detail.update(dt);
    for (const [holder, f] of fades) {
      f.t = Math.min(1, f.t + dt / f.seconds);
      const k = f.t * f.t * (3 - 2 * f.t);
      holder.value = f.from + (f.to - f.from) * k;
      if (f.t >= 1) fades.delete(holder);
      busy = true;
    }
    return busy;
  });
  const layerHolder = (name) => {
    const key = layerUniform(name);
    if (!key) throw new RangeError(`terrain view: unknown layer "${name}" (${LAYERS.join(', ')})`);
    return U[key];
  };
  /** Opacity a layer is heading for (its value once a running fade ends). */
  const settled = (holder) => fades.get(holder)?.to ?? holder.value;

  let highlight = 0;
  let disposed = false;
  const detailListeners = new Set();
  const offDetail = detail.onChange((event) => {
    for (const fn of detailListeners) fn(event);
  });

  // --- sampling --------------------------------------------------------------------------------
  function heightAt(x, z) {
    const h = detail.heightAt(x, z);
    return h === h ? h : hf.heightAt(x, z);
  }
  function surfaceAt(x, z) {
    const h = detail.surfaceAt(x, z);
    return h === h ? h : baseSurface(x, z);
  }

  function sampleAt(x, z) {
    const fi = (x - bounds.x0) / cell - 0.5;
    const fj = (z - bounds.z0) / cell - 0.5;
    if (!(fi >= 0 && fj >= 0 && fi <= grid.width - 1 && fj <= grid.height - 1)) return null;
    const k = Math.round(fj) * grid.width + Math.round(fi);
    const fine = detail.sampleAt(x, z);
    const normal = fine ? fine.normal : hf.normalAt(x, z);
    const [nx, ny, nz] = normal;
    return {
      ele_m: fine ? fine.ele_m : hf.heightAt(x, z),
      slopeDeg: Math.acos(Math.min(1, ny)) * R2D,
      steepDeg: fine ? fine.steepDeg : data.steep[k],
      aspectDeg: (Math.atan2(nx, -nz || 0) * R2D + 360) % 360,
      sector: sectorOfNormal(nx, nz),
      regionIndex: data.regionId[k] & 127,
      inBavaria: (data.regionId[k] & 128) !== 0,
    };
  }

  // --- picking: march the view ray over the drawn surface ----------------------------------------
  const ndc = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const inverse = new THREE.Matrix4();
  function pick(clientX, clientY) {
    const rect = app.renderer.domElement.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1, 0.5);
    app.camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);            // the exaggeration may have changed since the last frame
    origin.setFromMatrixPosition(app.camera.matrixWorld);
    dir.copy(ndc).unproject(app.camera).sub(origin);
    // into the model frame: the world group carries the vertical exaggeration (and nothing else by
    // contract, but any affine transform works here); the ray parameter stays the same
    inverse.copy(group.matrixWorld).invert();
    origin.applyMatrix4(inverse);
    const e = inverse.elements;
    const dx = e[0] * dir.x + e[4] * dir.y + e[8] * dir.z;
    const dy = e[1] * dir.x + e[5] * dir.y + e[9] * dir.z;
    const dz = e[2] * dir.x + e[6] * dir.y + e[10] * dir.z;
    const flat = Math.hypot(dx, dz);
    const top = data.meta.max_m + 60;

    // clip the ray to the box of the mesh
    let t0 = 0, t1 = Infinity;
    const slab = (o, d, lo, hi) => {
      if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
      const a = (lo - o) / d, b = (hi - o) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
      return t0 <= t1;
    };
    if (!slab(origin.x, dx, block.x0, block.x1) || !slab(origin.z, dz, block.z0, block.z1) || !slab(origin.y, dy, data.meta.min_m - 60, top)) return null;

    // height of the ray above the drawn surface (NaN on the very rim counts as "still above")
    const above = (t) => origin.y + dy * t - surfaceAt(origin.x + dx * t, origin.z + dz * t);
    if (above(t0) <= 0) return null;                    // enters through a cut side, below the surface
    // steps of a quarter base cell on the ground, then bisect the step that crosses the surface
    const step = flat > 1e-9 ? (cell * 0.25) / flat : t1 - t0;
    for (let ta = t0; ta < t1; ) {
      const tb = Math.min(ta + step, t1);
      if (above(tb) <= 0) {
        let lo = ta, hi = tb;
        for (let i = 0; i < 20; i++) {
          const mid = 0.5 * (lo + hi);
          if (above(mid) > 0) lo = mid; else hi = mid;
        }
        const x = origin.x + dx * hi, z = origin.z + dz * hi;
        const [lon, lat] = toLonLat(x, z);
        return { x, z, ele_m: heightAt(x, z), lon, lat };
      }
      ta = tb;
    }
    return null;
  }

  // --- self-check support: raw shader facts for a top-down raster ------------------------------
  /**
   * Renders the terrain flat (no light, no tone mapping) into a float target, looking straight
   * down on `box`, and returns what the shader computed per pixel:
   *   position (x, z, ele_m, region index + 1; 0 = no terrain),
   *   facts    (steepDeg, sector, hard rating, hard problem test),
   *   bands    (premultiplied danger colour, coverage) with the soft treeline blend,
   *   snow     (hs_cm, conf, soft problem weight, 1).
   * The mockup compares these with src/terrain/pack-eval.js.
   */
  function probe({ width = 256, height = 96, box = block } = {}) {
    const renderer = app.renderer;
    if (!renderer.extensions.has('EXT_color_buffer_float')) throw new Error('terrain view: float render targets are not available');
    const exag = app.world.scale.y;
    const camera = new THREE.OrthographicCamera((box.x0 - box.x1) / 2, (box.x1 - box.x0) / 2, (box.z1 - box.z0) / 2, (box.z0 - box.z1) / 2, 10, 1);
    const y = (data.meta.max_m + 2000) * exag;
    camera.position.set((box.x0 + box.x1) / 2, y, (box.z0 + box.z1) / 2);
    camera.up.set(0, 0, -1);
    camera.lookAt(camera.position.x, 0, camera.position.z);
    camera.far = y - (data.meta.min_m - 2000) * exag;
    camera.updateProjectionMatrix();
    camera.layers.set(TERRAIN_LAYER);

    const target = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: true,
    });
    const keep = {
      target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(),
      background: app.scene.background, debug: U.uDebug.value, aa: U.uAA.value,
    };
    const out = [];
    try {
      app.scene.background = null;
      U.uAA.value = 0;
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      for (let mode = 1; mode <= 4; mode++) {
        U.uDebug.value = mode;
        renderer.clear();
        renderer.render(app.scene, camera);
        const pixels = new Float32Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        out.push(pixels);
      }
    } finally {
      U.uDebug.value = keep.debug;
      U.uAA.value = keep.aa;
      app.scene.background = keep.background;
      renderer.setRenderTarget(keep.target);
      renderer.setClearColor(keep.color, keep.alpha);
      target.dispose();
      app.invalidate();
    }
    return { width, height, position: out[0], facts: out[1], bands: out[2], snow: out[3] };
  }

  app.invalidate();

  return {
    /** Layer opacity 0..1, immediately. */
    setLayer(name, opacity) {
      const holder = layerHolder(name);
      fades.delete(holder);
      holder.value = clamp01(opacity);
      app.invalidate();
    },
    /** Layer opacity 0..1, animated over `seconds` (jumps under prefers-reduced-motion). */
    fadeLayer(name, opacity, seconds = 0.4) {
      fadeTo(layerHolder(name), clamp01(opacity), seconds);
    },
    /** The opacity the layer has or is fading to. */
    getLayer(name) {
      return settled(layerHolder(name));
    },
    setPeriod(period) {
      U.uPeriod.value = period === 'pm' ? 1 : 0;
      app.invalidate();
    },
    /** packBulletin result, or null: then `gefahr` and `gefahrenstellen` draw nothing. */
    setBulletin(pack) {
      shared.setBulletin(pack ?? null);
      app.invalidate();
    },
    /**
     * packSnow result, or null: then `schnee` draws nothing. `pack.strength` (0.25..1, from
     * snowSkill) scales the layer; an optional `pack.support = { minEle_m, maxEle_m }` lets the
     * confidence fall off outside the stations' elevation range, like snowAt does.
     */
    setSnow(pack) {
      shared.setSnow(pack ?? null);
      app.invalidate();
    },
    /** Emphasise one region (index 1..10); 0 clears it. */
    setHighlightRegion(index) {
      const cls = Number.isInteger(index) ? shared.field.classOfIndex[index] ?? -1 : -1;
      highlight = cls >= 0 ? index : 0;
      if (highlight) {
        U.uHiMask.value.set(cls === 0 ? 1 : 0, cls === 1 ? 1 : 0, cls === 2 ? 1 : 0, cls === 3 ? 1 : 0);
        U.uHiBox.value.fromArray(shared.field.hiBox(index));
      }
      fadeTo(U.uHi, highlight ? 1 : 0, 0.25);
    },
    getHighlightRegion: () => highlight,
    /** Load and pin sharp cells for a box in model metres ({ x0, z0, x1, z1 }); null unpins. */
    setDetail(box) {
      detail.setBox(box ?? null);
    },
    /** Aerial photo on the detail cells, 0..1. Tiles are only requested once this is above 0. */
    setOrtho(opacity) {
      detail.setOrtho(clamp01(opacity));
    },
    pick,
    sampleAt,
    heightAt,
    /**
     * Height of the surface as it is drawn (triangles of the base mesh or of a loaded detail
     * cell). Use this, not heightAt, for anything that must lie exactly on the model.
     */
    surfaceAt,
    /** fn({ loading, cells, failed }) whenever detail cells change; returns an unsubscribe function. */
    onDetail(fn) {
      detailListeners.add(fn);
      return () => detailListeners.delete(fn);
    },
    probe,
    stats() {
      return {
        baseTriangles: baseGeometry.index.count / 3,
        detailTriangles: detail.stats().loaded * detail.triangleCount,
        detail: detail.stats(),
        field: { width: shared.field.width, height: shared.field.height },
      };
    },
    /** Objects of the view, for tools and tests. */
    objects: { group, base, walls, table },
    uniforms: U,
    dispose() {
      if (disposed) return;
      disposed = true;
      offSun();
      offFrame();
      offDetail();
      detailListeners.clear();
      detail.dispose();
      app.world.remove(group);
      baseGeometry.dispose();
      baseMaterial.dispose();
      walls.geometry.dispose();
      walls.material.dispose();
      table.geometry.dispose();
      tableMaterial.dispose();
      shared.dispose();
      app.invalidate();
    },
  };
}
