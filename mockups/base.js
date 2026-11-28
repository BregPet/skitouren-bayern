// Spike S1: load the baked terrain, build the base mesh, measure load and frame time.
//   ?stride=2        mesh sampling (cells)
//   ?spin=1          keep rendering (orbit) so the frame-rate meter has frames to count
//   ?collect=<url>   POST the final report (see mockups/bench/chrome.sh real)
import * as THREE from 'three';
import { loadStatic } from '../src/app/data.js';
import { createScene } from '../src/app/scene.js';
import { buildTerrainGeometry } from '../src/terrain/mesh.js';
import { deriveAttributes } from '../src/terrain/derive.js';
import { createHud, createFpsMeter, params, report } from './lib/hud.js';

const P = params({ stride: 2, spin: 1 });
const hud = createHud();
const errors = [];
addEventListener('error', (e) => errors.push(e.message));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));

try {
  const t0 = performance.now();
  const data = await loadStatic({ base: new URL('../data/static/', location.href).href });
  const tLoad = performance.now();

  const app = createScene(document.getElementById('view'));
  const geometry = buildTerrainGeometry(data.hf, { stride: P.stride });
  const tMesh = performance.now();

  // Normals, steepness and the Bavaria mask as one RGBA texture (the real material is stream A's job).
  const { width, height } = data.grid;
  const attr = deriveAttributes({ data: data.heights, width, height, cell: data.hf.cell, steep: data.steep, regionId: data.regionId });
  const tAttr = performance.now();
  const attrTex = new THREE.DataTexture(attr, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  attrTex.minFilter = THREE.LinearMipmapLinearFilter;
  attrTex.magFilter = THREE.LinearFilter;
  attrTex.generateMipmaps = true;
  attrTex.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    uniforms: { uAttr: { value: attrTex }, uSun: { value: app.sunDir } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vEle;
      void main() { vUv = uv; vEle = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAttr; uniform vec3 uSun;
      varying vec2 vUv; varying float vEle;
      void main() {
        vec4 a = texture2D(uAttr, vUv);
        vec2 nxz = a.rg * 2.0 - 1.0;
        vec3 n = vec3(nxz.x, sqrt(max(0.0, 1.0 - dot(nxz, nxz))), nxz.y);
        float steep = a.b * 90.0;
        vec3 low = vec3(0.36, 0.42, 0.33), high = vec3(0.93, 0.95, 0.98);
        vec3 col = mix(low, high, smoothstep(700.0, 2000.0, vEle));
        col = mix(col, vec3(0.45, 0.43, 0.42), smoothstep(38.0, 50.0, steep));
        float light = 0.35 + 0.85 * max(0.0, dot(n, normalize(uSun)));
        col *= light;
        col = mix(col * 0.45, col, a.a);          // dim outside Bavaria
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  app.world.add(mesh);
  const tReady = performance.now();

  const meter = createFpsMeter({ warmupMs: 1500, measureMs: 4000 });
  let angle = 0;
  app.onFrame((dt) => {
    meter.tick();
    if (!P.spin) return false;
    angle += dt * 0.15;
    const d = 235000;
    app.camera.position.set(Math.sin(angle) * d * 0.6, 150000, 4000 + Math.cos(angle) * d * 0.7);
    app.camera.lookAt(app.controls.target);
    return true;
  });

  const info = {
    cells: `${width} x ${height}`,
    stride: P.stride,
    triangles: (geometry.index.count / 3).toLocaleString('en'),
    'load ms': (tLoad - t0).toFixed(0),
    'mesh ms': (tMesh - tLoad).toFixed(0),
    'attr ms': (tAttr - tMesh).toFixed(0),
    'gpu': app.renderer.getContext().getParameter(app.renderer.getContext().VERSION),
  };
  setInterval(() => hud.set({ ...info, fps: meter.fps.toFixed(1), frames: app.renderedFrames }), 250);
  report(`PROGRESS ready=1 errors=${errors.length} triangles=${geometry.index.count / 3} load_ms=${(tReady - t0).toFixed(0)}`);
  window.__app = { app, data, mesh };

  meter.bench.then(({ fps, frames, ms }) => {
    report(`ready=1 errors=${errors.length} fps=${fps.toFixed(1)} frames=${frames} ms=${ms.toFixed(0)} stride=${P.stride} triangles=${geometry.index.count / 3} load_ms=${(tLoad - t0).toFixed(0)} mesh_ms=${(tMesh - tLoad).toFixed(0)} attr_ms=${(tAttr - tMesh).toFixed(0)}`);
  });
} catch (error) {
  errors.push(error.message);
  report(`ready=0 errors=${errors.length} first="${errors[0]}"`);
  hud.set({ error: error.stack ?? error.message });
}
