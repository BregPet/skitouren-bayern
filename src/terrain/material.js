// Materials and textures of the terrain view: one ShaderMaterial for the base mesh, the same
// shader with DETAIL for the sharp cells, plus the cut sides of the block and the table under it.
// Layers are float uniforms; nothing here recompiles after start-up.

import * as THREE from 'three';
import { gridBounds } from '../geo/mercator.js';
import { rasterizeMulti } from '../geo/raster.js';
import { deriveAttributes } from './derive.js';
import { paletteGlsl } from './glsl/palette.js';
import { vertexGlsl, commonGlsl } from './glsl/common.js';
import { reliefGlsl } from './glsl/relief.js';
import { schneeGlsl } from './glsl/schnee.js';
import { gefahrGlsl } from './glsl/gefahr.js';
import { gefahrenstellenGlsl } from './glsl/gefahrenstellen.js';
import { hangneigungGlsl } from './glsl/hangneigung.js';
import { regionenGlsl } from './glsl/regionen.js';

export const LAYERS = Object.freeze(['schnee', 'gefahr', 'gefahrenstellen', 'hangneigung', 'regionen']);
const LAYER_UNIFORM = { schnee: 'uSchnee', gefahr: 'uGefahr', gefahrenstellen: 'uGefahrenstellen', hangneigung: 'uHangneigung', regionen: 'uRegionen' };
export const layerUniform = (name) => LAYER_UNIFORM[name];

/** Reach of the region outline field in metres (to either side of an outline). */
export const FIELD_RANGE_M = 640;

/**
 * Default light of the model: a clear, cold winter morning (linear sRGB, before tone mapping).
 * Tuned for ACES tone mapping at `exposure`; the terrain view scales its output by
 * exposure / renderer.toneMappingExposure, so the model looks the same whatever exposure the
 * scene picks for its sky. `horizon` matches the Sky of mockups/terrain.js just above the horizon.
 */
export const LOOK = Object.freeze({
  sunColor: [2.55, 2.32, 2.00],     // low warm sun
  skyColor: [0.48, 0.61, 0.86],     // blue sky light fills the shade
  fillColor: [0.16, 0.18, 0.22],    // weak counter light
  horizon: [1.75, 2.15, 2.35],      // haze and far table: the sky just above the horizon
  table: [0.66, 0.72, 0.81],        // surface the block stands on
  wall: [0.050, 0.055, 0.066],      // cut sides of the block
  hazeAmount: 0.9,
  exposure: 0.5,                    // tone mapping exposure these values were tuned at
});

const fragmentMain = /* glsl */ `
void main() {
  vec2 xz = vPos.xz;
  float ele = vPos.y;

  // everything that needs screen-space derivatives comes first, before any discard
  float footprint = max(length(dFdx(xz)), length(dFdy(xz)));      // metres per pixel
  float eleW = uAA * 0.7 * fwidth(ele);
  vec4 attr = texture(uAttr, vUv);
  float steep = attr.b * 90.0;
  float steepW = uAA * 0.7 * fwidth(steep);
  vec4 sd = regionField(xz);
  #ifdef DETAIL
    vec4 photo = texture(uOrtho, vUv);
    if (uFade < 1.0 && dither(gl_FragCoord.xy) >= uFade) discard;
  #else
    // a loaded detail cell replaces the base here (screen-door cross-fade while it arrives)
    ivec2 cell = clamp(ivec2(floor((xz - uCellGrid.xy) / uCellGrid.z)), ivec2(0), textureSize(uCells, 0) - 1);
    float taken = texelFetch(uCells, cell, 0).r;
    if (taken > 0.0 && (taken >= 1.0 || dither(gl_FragCoord.xy) < taken)) discard;
  #endif

  vec2 nxz = attr.rg * 2.0 - 1.0;
  vec3 n = vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 1e-4)), nxz.y);   // true surface normal
  int sector = aspectSector(n);

  ivec2 rc = clamp(ivec2(floor((xz - uGrid.xy) * uGrid.zw * uGridSize)), ivec2(0), ivec2(uGridSize) - 1);
  int region = int(texelFetch(uRegion, rc, 0).r * 255.0 + 0.5) & 127;
  bool rated = uHasBulletin > 0.5 && region > 0 && region < textureSize(uBulletin, 0).y;

  float hardRating = 0.0, hardProblem = 0.0, problem = 0.0;
  vec4 bands = vec4(0.0);
  vec3 snow = vec3(0.0);
  if (rated && (uGefahr > 0.0 || uDebug > 0)) bands = dangerBands(region, ele, eleW, hardRating);
  if (rated && (uGefahrenstellen > 0.0 || uDebug > 0)) problem = problemZones(region, ele, sector, steep, steepW, hardProblem);
  if (uHasSnow > 0.5 && (uSchnee > 0.0 || uDebug > 0)) snow = snowDepth(xz, ele);

  // raw facts for the self-check (mockups/terrain.js compares them with src/terrain/pack-eval.js)
  if (uDebug == 1) { gl_FragColor = vec4(xz, ele, float(region) + 1.0); return; }
  if (uDebug == 2) { gl_FragColor = vec4(steep, float(sector), hardRating, hardProblem); return; }
  if (uDebug == 3) { gl_FragColor = bands; return; }
  if (uDebug == 4) { gl_FragColor = vec4(snow.xy, problem, 1.0); return; }

  // Both mesh levels use the overview grid here. Detail UVs start over at every tile.
  float occlusion = texture(uRelief, (xz - uGrid.xy) * uGrid.zw).r;
  vec3 col = reliefAlbedo(ele, steep, xz) * mix(0.35, 1.0, occlusion);
  float flatten = 0.0;      // layer colours take some of the shading out so they stay readable

  #ifdef DETAIL
    float photoA = uOrthoMix * photo.a * smoothstep(0.35, 0.65, attr.a);
    if (photoA > 0.0) {
      col = mix(col, photo.rgb / max(photo.a, 1e-3) * 1.18, photoA);
      flatten = 0.45 * photoA;                                   // the photo carries its own shading
    }
  #else
    float photoA = 0.0;
  #endif

  if (uSchnee > 0.0 && uHasSnow > 0.5) {
    vec4 s = layerSchnee(snow.xy, xz, n, steep, footprint);
    s.a *= uSchnee * uSnowStrength * 0.48;                       // a tint: the relief stays readable
    // summer photo under a winter layer: take its colour out where snow lies
    col = mix(col, vec3(luma(col)) * 1.12, photoA * min(1.0, s.a * 1.6) * 0.9);
    s.a *= 1.0 - 0.28 * photoA;
    col = over(col, s);
  }
  if (uGefahr > 0.0 && bands.a > 0.0) {
    vec4 g = layerGefahr(bands);
    float a = g.a * uGefahr * 0.60;
    col = mix(col, vec3(luma(col)), a * 0.55);                   // clean ground under the rating colour
    col = mix(col, g.rgb, a);
    flatten = max(flatten, a * 0.38);
  }
  if (uHangneigung > 0.0) {
    vec4 h = layerHangneigung(steep, steepW);
    h.a *= uHangneigung * 0.86;
    col = over(col, h);
    flatten = max(flatten, h.a * 0.5);
  }
  if (uGefahrenstellen > 0.0 && problem > 0.0) {
    vec4 p = layerGefahrenstellen(problem, xz, footprint);
    p.a *= uGefahrenstellen;
    col = over(col, p);
    flatten = max(flatten, p.a * 0.7);
  }

  col = shade(col, n, flatten);
  col = dimOutside(col, attr.a, flatten);
  if (uRegionen > 0.0) {
    vec4 l = layerRegionen(sd, footprint);
    col = mix(col, l.rgb, l.a * uRegionen);
  }
  if (uHi > 0.0) col = highlightRegion(col, sd, xz, footprint);
  col = applyHaze(col, vWorld);

  gl_FragColor = vec4(col * uGain, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const fragmentShader = [
  `const float FIELD_RANGE = ${FIELD_RANGE_M.toFixed(1)};`,
  commonGlsl, paletteGlsl, reliefGlsl, schneeGlsl, gefahrGlsl, gefahrenstellenGlsl, hangneigungGlsl, regionenGlsl, fragmentMain,
].join('\n');

const v3 = (rgb) => new THREE.Vector3(rgb[0], rgb[1], rgb[2]);

/** A float RGBA data texture read with texelFetch. */
function packTexture(pack) {
  const tex = new THREE.DataTexture(pack.data, pack.width, pack.height, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
const EMPTY_PACK = () => packTexture({ data: new Float32Array(4), width: 1, height: 1 });

function byteTexture(data, width, height, format, { nearest = false } = {}) {
  const tex = new THREE.DataTexture(data, width, height, format, THREE.UnsignedByteType);
  tex.minFilter = nearest ? THREE.NearestFilter : THREE.LinearMipmapLinearFilter;
  tex.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  tex.generateMipmaps = !nearest;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Normal / steepness / Bavaria texture (see deriveAttributes) with mipmaps. */
export function attributeTexture(bytes, width, height) {
  return byteTexture(bytes, width, height, THREE.RGBAFormat);
}

/**
 * Splits the regions into colour classes (at most four) so that two regions whose boxes come
 * within `margin` of each other never share a class. Returns the class per region index.
 */
function colourRegions(regions, margin) {
  const near = (a, b) =>
    a.bbox.x0 - margin < b.bbox.x1 && b.bbox.x0 - margin < a.bbox.x1 &&
    a.bbox.z0 - margin < b.bbox.z1 && b.bbox.z0 - margin < a.bbox.z1;
  const classOf = new Array(regions.length).fill(-1);
  const assign = (k) => {
    if (k === regions.length) return true;
    for (let c = 0; c < 4; c++) {
      let free = true;
      for (let j = 0; j < k && free; j++) free = !(classOf[j] === c && near(regions[k], regions[j]));
      if (!free) continue;
      classOf[k] = c;
      if (assign(k + 1)) return true;
    }
    classOf[k] = -1;
    return false;
  };
  if (!assign(0)) {
    console.warn('terrain: regions need more than four colour classes; outlines of same-class neighbours may merge');
    regions.forEach((_, k) => (classOf[k] = k % 4));
  }
  return classOf;
}

/**
 * Signed distance field of the region outlines on a lattice of every `step`-th base cell.
 * Channel c holds the distance to the outline of the regions in colour class c: byte 127.5 is on
 * the outline, 255 is `range` metres inside, 0 is `range` metres outside.
 * @param {object[]} regions Region[] (model-metre polygons)
 * @param {object} grid base grid
 * @returns {{data:Uint8Array,width:number,height:number,box:{x0:number,z0:number,x1:number,z1:number},
 *   classOfIndex:Int8Array, hiBox:(index:number)=>number[]|null}}
 */
export function buildRegionField(regions, grid, { step = 2, range = FIELD_RANGE_M } = {}) {
  const b = gridBounds(grid);
  const cell = ((b.x1 - b.x0) / grid.width) * step;                 // metres per field texel
  const width = Math.ceil(grid.width / step);
  const height = Math.ceil(grid.height / step);
  // the same lattice as a grid one zoom level per halving below the base, for rasterizeMulti
  const shift = Math.log2(step);
  const lattice = { zoom: grid.zoom - shift, tileSize: grid.tileSize, px0: grid.px0 / step, py0: grid.py0 / step, width, height };
  const toField = (x, z) => [(x - b.x0) / cell - 0.5, (z - b.z0) / cell - 0.5];

  const classes = colourRegions(regions, range + 2 * cell);
  const data = new Uint8Array(width * height * 4);
  const inside = new Uint8Array(width * height);
  const dist = new Float32Array(width * height);
  const reach = range / cell;
  for (let c = 0; c < 4; c++) {
    inside.fill(0);
    dist.fill(reach);
    regions.forEach((region, k) => {
      if (classes[k] !== c) return;
      rasterizeMulti(region.multi, lattice, (i0, i1, j) => inside.fill(1, j * width + i0, j * width + i1 + 1));
      for (const polygon of region.multi) {
        for (const ring of polygon) {
          let [ax, az] = toField(ring[ring.length - 1][0], ring[ring.length - 1][1]);
          for (const point of ring) {
            const [bx, bz] = toField(point[0], point[1]);
            const i0 = Math.max(0, Math.ceil(Math.min(ax, bx) - reach));
            const i1 = Math.min(width - 1, Math.floor(Math.max(ax, bx) + reach));
            const j0 = Math.max(0, Math.ceil(Math.min(az, bz) - reach));
            const j1 = Math.min(height - 1, Math.floor(Math.max(az, bz) + reach));
            const dx = bx - ax, dz = bz - az;
            const len2 = dx * dx + dz * dz;
            for (let j = j0; j <= j1; j++) {
              for (let i = i0; i <= i1; i++) {
                let t = len2 === 0 ? 0 : ((i - ax) * dx + (j - az) * dz) / len2;
                t = t < 0 ? 0 : t > 1 ? 1 : t;
                const d = Math.hypot(i - (ax + t * dx), j - (az + t * dz));
                const o = j * width + i;
                if (d < dist[o]) dist[o] = d;
              }
            }
            ax = bx;
            az = bz;
          }
        }
      }
    });
    for (let o = 0; o < dist.length; o++) {
      const signed = (inside[o] ? dist[o] : -dist[o]) / reach;      // -1..1
      data[o * 4 + c] = Math.round((signed * 0.5 + 0.5) * 255);
    }
  }

  const classOfIndex = new Int8Array(12).fill(-1);
  regions.forEach((region, k) => (classOfIndex[region.index] = classes[k]));
  const margin = range + 2 * cell;
  const hiBox = (index) => {
    const region = regions.find((r) => r.index === index);
    return region ? [region.bbox.x0 - margin, region.bbox.z0 - margin, region.bbox.x1 + margin, region.bbox.z1 + margin] : null;
  };
  return { data, width, height, box: { x0: b.x0, z0: b.z0, x1: b.x0 + width * cell, z1: b.z0 + height * cell }, classOfIndex, hiBox };
}

/**
 * Textures and uniforms shared by every terrain material.
 * @param {object} data loadStatic result
 * @param {{look?:object}} [opts]
 */
export function createTerrainShared(data, { look = {} } = {}) {
  const L = { ...LOOK, ...look };
  const { grid } = data;
  const { width, height } = grid;
  const b = gridBounds(grid);

  const attrBytes = deriveAttributes({ data: data.heights, width, height, cell: data.hf.cell, steep: data.steep, regionId: data.regionId });
  const attr = attributeTexture(attrBytes, width, height);
  const region = byteTexture(data.regionId, width, height, THREE.RedFormat, { nearest: true });
  const field = buildRegionField(data.regions, grid);
  const fieldTex = byteTexture(field.data, field.width, field.height, THREE.RGBAFormat);
  const relief = data.relief ? new THREE.Texture(data.relief) : byteTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat);
  // Row zero is north in both the PNG and the elevation grid.
  relief.flipY = false;
  relief.needsUpdate = true;

  const textures = { attr, region, relief, field: fieldTex, bulletin: EMPTY_PACK(), snow: EMPTY_PACK(), blank: byteTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, { nearest: true }) };

  const uniforms = {
    uRegion: { value: region },
    uRelief: { value: relief },
    uField: { value: fieldTex },
    uBulletin: { value: textures.bulletin },
    uSnow: { value: textures.snow },
    uGrid: { value: new THREE.Vector4(b.x0, b.z0, 1 / (b.x1 - b.x0), 1 / (b.z1 - b.z0)) },
    uGridSize: { value: new THREE.Vector2(width, height) },
    uFieldGrid: { value: new THREE.Vector4(field.box.x0, field.box.z0, 1 / (field.box.x1 - field.box.x0), 1 / (field.box.z1 - field.box.z0)) },
    uCellGrid: { value: new THREE.Vector3(0, 0, 1) },
    uSnowBox: { value: new THREE.Vector4(0, 0, 1, 1) },
    uSnowSize: { value: new THREE.Vector2(1, 1) },
    uSnowSupport: { value: new THREE.Vector3(0, 0, 0) },
    uSnowStrength: { value: 1 },
    uSchnee: { value: 0 }, uGefahr: { value: 0 }, uGefahrenstellen: { value: 0 }, uHangneigung: { value: 0 }, uRegionen: { value: 0 },
    uHasBulletin: { value: 0 }, uHasSnow: { value: 0 },
    uPeriod: { value: 0 },
    uHiMask: { value: new THREE.Vector4(0, 0, 0, 0) },
    uHiBox: { value: new THREE.Vector4(0, 0, 0, 0) },
    uHi: { value: 0 },
    uSun: { value: new THREE.Vector3(0.5, 0.4, 0.6).normalize() },
    uSunColor: { value: v3(L.sunColor) }, uSkyColor: { value: v3(L.skyColor) }, uFillColor: { value: v3(L.fillColor) },
    uExag: { value: 1 },
    uHorizon: { value: v3(L.horizon) },
    uHaze: { value: new THREE.Vector2(1e-6, L.hazeAmount) },
    uGain: { value: 1 },
    uDebug: { value: 0 },
    uAA: { value: 1 },
  };

  function setPack(name, pack) {
    const key = name === 'bulletin' ? 'uBulletin' : 'uSnow';
    const old = textures[name];
    const next = pack ? packTexture(pack) : EMPTY_PACK();
    textures[name] = next;
    uniforms[key].value = next;
    old.dispose();
  }

  return {
    look: L, uniforms, textures, field, attrBytes,
    setBulletin(pack) {
      setPack('bulletin', pack);
      uniforms.uHasBulletin.value = pack ? 1 : 0;
    },
    setSnow(pack) {
      setPack('snow', pack);
      uniforms.uHasSnow.value = pack ? 1 : 0;
      if (!pack) return;
      // pack.strength (snowSkill): the rougher the estimate, the fainter the tint
      uniforms.uSnowStrength.value = Number.isFinite(pack.strength) ? Math.min(1, Math.max(0, pack.strength)) : 1;
      const { x0, z0, x1, z1 } = pack.bounds;
      uniforms.uSnowBox.value.set(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0));
      uniforms.uSnowSize.value.set(pack.width, pack.height);
      const s = pack.support;
      if (s && Number.isFinite(s.minEle_m) && Number.isFinite(s.maxEle_m)) uniforms.uSnowSupport.value.set(s.minEle_m, s.maxEle_m, s.margin_m ?? 300);
      else uniforms.uSnowSupport.value.set(0, 0, 0);
    },
    dispose() {
      for (const tex of Object.values(textures)) tex.dispose();
    },
  };
}

/**
 * Terrain material. Shared uniforms are passed by reference, so a layer change reaches the base
 * mesh and every detail cell at once; `own` adds the per-mesh uniforms.
 * @param {object} shared createTerrainShared result
 * @param {{detail?:boolean, own?:object}} [opts]
 */
export function createTerrainMaterial(shared, { detail = false, own = {} } = {}) {
  const uniforms = {
    ...shared.uniforms,
    uAttr: { value: shared.textures.attr },
    uCells: { value: shared.textures.blank },
    uOrtho: { value: shared.textures.blank },
    uCell: { value: new THREE.Vector3(0, 0, 1) },
    uFade: { value: 1 },
    uOrthoMix: { value: 0 },
    ...own,
  };
  return new THREE.ShaderMaterial({
    name: detail ? 'terrain-detail' : 'terrain-base',
    defines: detail ? { DETAIL: 1 } : {},
    uniforms,
    vertexShader: vertexGlsl,
    fragmentShader,
  });
}

const hazeGlsl = /* glsl */ `
uniform vec3 uHorizon;
uniform vec2 uHaze;
uniform float uGain;
vec3 applyHaze(vec3 col, vec3 world) {
  float d = length(world - cameraPosition) * uHaze.x;
  return mix(col, uHorizon, uHaze.y * (1.0 - exp(-d * d)));
}
`;

/** Cut sides of the block: dark, matt, with faint level lines every 500 m. */
export function createWallMaterial(shared) {
  const u = shared.uniforms;
  return new THREE.ShaderMaterial({
    name: 'terrain-wall',
    uniforms: {
      uSun: u.uSun, uSunColor: u.uSunColor, uSkyColor: u.uSkyColor, uHorizon: u.uHorizon, uHaze: u.uHaze, uGain: u.uGain,
      uWall: { value: v3(shared.look.wall) },
    },
    vertexShader: /* glsl */ `
      out vec3 vPos; out vec3 vWorld; out vec3 vNormal;
      void main() {
        vPos = position;
        vNormal = normal;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun, uSunColor, uSkyColor, uWall;
      in vec3 vPos; in vec3 vWorld; in vec3 vNormal;
      ${hazeGlsl}
      void main() {
        vec3 n = normalize(vNormal);
        float level = abs(fract(vPos.y / 500.0 + 0.5) - 0.5) * 500.0;            // metres to the next 500 m level
        float line = 1.0 - smoothstep(0.0, 1.5 * fwidth(vPos.y) + 4.0, level);
        vec3 col = uWall * (1.0 + 0.45 * line);
        col *= uSunColor * max(dot(n, uSun), 0.0) * 0.8 + uSkyColor * 1.2;
        gl_FragColor = vec4(applyHaze(col, vWorld) * uGain, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** The table: a matt surface with a soft shadow around and behind the block, fading into the haze. */
export function createTableMaterial(shared, block) {
  const u = shared.uniforms;
  return new THREE.ShaderMaterial({
    name: 'terrain-table',
    uniforms: {
      uSun: u.uSun, uSunColor: u.uSunColor, uSkyColor: u.uSkyColor, uHorizon: u.uHorizon, uHaze: u.uHaze, uGain: u.uGain,
      uTable: { value: v3(shared.look.table) },
      uBlock: { value: new THREE.Vector4(block.x0, block.z0, block.x1, block.z1) },
      uBlockHeight: { value: block.height },
    },
    vertexShader: /* glsl */ `
      out vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun, uSunColor, uSkyColor, uTable;
      uniform vec4 uBlock;
      uniform float uBlockHeight;
      in vec3 vWorld;
      ${hazeGlsl}
      float outside(vec2 p, vec2 centre, vec2 half_) { return length(max(abs(p - centre) - half_, 0.0)); }
      void main() {
        vec2 centre = 0.5 * (uBlock.xy + uBlock.zw), half_ = 0.5 * (uBlock.zw - uBlock.xy);
        // the block takes sky light away around its foot (tight and broad), and throws a soft
        // shadow away from the sun: the footprint swept along the sun direction, as a distance test
        float d = outside(vWorld.xz, centre, half_);
        float tight = exp(-d / 1100.0);
        float broad = exp(-d / 8000.0);
        float reach = uBlockHeight / max(uSun.y, 0.12) * length(uSun.xz);
        vec2 sweep = -normalize(uSun.xz + 1e-5) * reach * 0.5;
        float thrown = 1.0 - smoothstep(reach * 0.3, reach * 0.62 + 1.0, outside(vWorld.xz, centre + sweep, half_));
        vec3 light = uSunColor * uSun.y * (1.0 - 0.8 * max(thrown, tight * 0.6)) + uSkyColor * (1.0 - 0.5 * tight - 0.25 * broad);
        gl_FragColor = vec4(applyHaze(uTable * light, vWorld) * uGain, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
