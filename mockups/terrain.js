// Stream A1 mockup: the terrain view with a debug panel, a HUD and self-checks.
//
// URL parameters (all optional):
//   schnee, gefahr, gefahrenstellen, hangneigung, regionen = 0..1   layer opacities
//   period=am|pm          bulletin period
//   hi=<1..10>            highlight a region
//   packs=real|synthetic|none   real = fixtures in test/fixtures through the domain packers (default),
//                         synthetic = hand-built from the contract tables, none = setBulletin(null) / setSnow(null)
//   day=2026-04-08        bulletin fixture (real packs): 2026-02-15, -03-26, -04-08, -04-13, -04-25
//   detail=1 | lon,lat,halfKm   pin detail cells (1 = Rotwand, 11.93 / 47.65, 5 km to each side)
//   ortho=0..1            aerial photo on the detail cells
//   cam=lon,lat,distance_m,azimuthDeg,pitchDeg   camera (target on the surface at lon/lat)
//   sun=azimuthDeg,elevationDeg     ex=<vertical exaggeration>     exposure=<tone mapping exposure>
//   sky=turbidity,rayleigh,mieCoefficient,mieDirectionalG
//   check=1               run the self-checks (decoder against the baked grid, shader against pack-eval,
//                         pick reprojection, seams of the detail cells); 2 adds the detail cache walk,
//                         3 also disposes the view at the end
//   spin=1                orbit the camera so the frame-rate meter has frames to count
//   ui=0                  hide panel and HUD (screenshots)
//   stride, dstride, cells   base mesh stride, detail stride, detail cell cap
//   collect=<url>         POST the final report (mockups/bench/chrome.sh real)
// Headless shots with detail=... need a generous --virtual-time-budget (e.g. 200000): tile decoding
// is not network time, so the virtual clock runs on while cells are still arriving.
import * as THREE from 'three';
import { loadStatic, loadJson } from '../src/app/data.js';
import { createScene, viewPosition, OVERVIEW } from '../src/app/scene.js';
import { createTerrainView } from '../src/app/terrain-view.js';
import { LAYERS } from '../src/terrain/material.js';
import { selfTestDecoder, TERRAIN_ATTRIBUTION, ORTHO_ATTRIBUTION } from '../src/terrain/tiles.js';
import { evalBands, bandWeights, evalProblem, problemWeight, evalSnow, PACK_OPEN_M } from '../src/terrain/pack-eval.js';
import { DANGER_LINEAR } from '../src/terrain/glsl/palette.js';
import { toModel, gridBounds } from '../src/geo/mercator.js';
import { normalizeBulletin, packBulletin } from '../src/domain/bulletin.js';
import { normalizeStations } from '../src/domain/stations.js';
import { fitSnow, packSnow, snowSkill } from '../src/domain/snow.js';
import { createHud, createFpsMeter, params, report } from './lib/hud.js';

const P = params({
  schnee: 0, gefahr: 0, gefahrenstellen: 0, hangneigung: 0, regionen: 0,
  period: 'am', hi: 0, packs: 'real', day: '2026-04-08', detail: '', ortho: 0, cam: '', sun: '', ex: 0, exposure: 0, sky: '',
  check: 0, spin: 0, ui: 1, stride: 2, dstride: 2, cells: 12,
});
const ROTWAND = { lon: 11.93, lat: 47.65, halfKm: 5 };
const errors = [];
addEventListener('error', (e) => errors.push(e.message));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message ?? e.reason)));

const hud = P.ui ? createHud() : { set() {} };
const numbers = (text) => String(text).split(',').map(Number);

// --- synthetic packs, built by hand from the tables in CONTRACT.md -------------------------------

/** Every region 1 below 1,700 m and 2 above; region 4 gets 3 above 1,800 m; one problem on N, NE, E, NW above 1,800 m. */
function syntheticBulletin() {
  const width = 16, height = 11;
  const data = new Float32Array(width * height * 4);
  const put = (row, texel, r, g, b, a) => data.set([r, g, b, a], (row * width + texel) * 4);
  for (let row = 1; row <= 10; row++) {
    const upper = row === 4 ? [1800, 3] : [1700, 2];
    for (const first of [0, 3]) {
      put(row, first, -PACK_OPEN_M, 1, 0, 1);
      put(row, first + 1, upper[0], upper[1], row === 4 ? 0 : 100, 1);     // region 4 a fixed bound, the others "treeline"
    }
    put(row, 6, 1 | 2 | 4 | 128, 1800, PACK_OPEN_M, 2);                    // wind slab: N, NE, E, NW above 1,800 m
    put(row, 7, 3, 0, 0, 1);
    put(row, 14, 2, 2, 1, 1700);
    put(row, 15, upper[1], upper[1], 0, 0);
  }
  return { data, width, height };
}

/** Snow line 1,000 m in the west rising to 1,300 m in the east, 0.08 cm per m, confidence fading to the south. */
function syntheticSnow(bounds) {
  const width = 64, height = 20;
  const data = new Float32Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width, v = (j + 0.5) / height;
      data.set([1000 + 300 * u, 0.08, 1 - 0.85 * v, 400], (j * width + i) * 4);
    }
  }
  return { data, width, height, bounds };
}

async function realPacks(data, day) {
  // resolved at run time against the page (the dev server serves the project root)
  const fixture = (name) => new URL(`../test/fixtures/${name}`, location.href).href;
  const caaml = await loadJson(fixture(`bulletin-${day}.json`));
  const set = normalizeBulletin(caaml, data.regions);
  const feed = await loadJson(fixture('stations-2026-11-28.json'));
  const now = new Date(feed.fixture.fetchedAt);
  const stations = normalizeStations(feed, { regions: data.regions, now });
  const model = fitSnow(stations, { now, regions: data.regions });
  let snow = null, skill = null;
  if (model) {
    skill = snowSkill(model, stations, { now });
    snow = packSnow(model, gridBounds(data.grid));
    snow.strength = skill.strength;
    snow.support = model.support;      // optional: lets the confidence fall off outside the stations' elevation range
  }
  return { bulletin: packBulletin(set), snow, info: { day: set.day, split: set.hasDaytimeSplit, stations: stations.length, model, skill } };
}

// --- self-check: rendered pixels against pack-eval ----------------------------------------------

function comparePacks(view, data, packs, period, box, size) {
  view.setPeriod(period);
  const probe = view.probe({ width: size[0], height: size[1], box });
  const { grid } = data;
  const b = gridBounds(grid);
  const cell = (b.x1 - b.x0) / grid.width;
  const r = { samples: 0, rated: 0, region: 0, borderline: 0, rating: 0, colour: 0, problem: 0, problemWeight: 0, snow: 0, hits: 0, snowy: 0 };
  for (let p = 0; p < probe.width * probe.height; p++) {
    const o = p * 4;
    if (!(probe.position[o + 3] > 0.5)) continue;                 // no terrain in this pixel
    const x = probe.position[o], z = probe.position[o + 1], ele = probe.position[o + 2];
    const region = Math.round(probe.position[o + 3]) - 1;
    r.samples++;
    // the region the shader looked up must be the region of the base cell under the pixel
    const gi = (x - b.x0) / cell, gj = (z - b.z0) / cell;
    const i = Math.min(grid.width - 1, Math.max(0, Math.floor(gi)));
    const j = Math.min(grid.height - 1, Math.max(0, Math.floor(gj)));
    if ((data.regionId[j * grid.width + i] & 127) !== region) {
      // a pixel centre within a hair of a cell border may round to either side in float32
      const toBorder = Math.min(gi - Math.floor(gi), Math.ceil(gi) - gi, gj - Math.floor(gj), Math.ceil(gj) - gj);
      if (toBorder > 2e-3) r.region++;
      else r.borderline++;
    }
    const steepDeg = probe.facts[o], sector = Math.round(probe.facts[o + 1]);
    if (region > 0) r.rated++;

    // gefahr: hard rating, then the drawn colour with the soft treeline blend
    if (probe.facts[o + 2] !== evalBands(packs.bulletin, region, period, ele)) r.rating++;
    const w = bandWeights(packs.bulletin, region, period, ele);
    const want = [0, 0, 0, 1 - w[0]];
    for (let k = 1; k <= 5; k++) for (let c = 0; c < 3; c++) want[c] += w[k] * DANGER_LINEAR[k][c];
    for (let c = 0; c < 4; c++) if (Math.abs(probe.bands[o + c] - want[c]) > 2e-3) { r.colour++; break; }

    // gefahrenstellen: hard test and soft weight
    const spot = { ele_m: ele, sector, steepDeg };
    const applies = evalProblem(packs.bulletin, region, period, spot);
    if ((probe.facts[o + 3] > 0.5) !== applies) r.problem++;
    if (applies) r.hits++;
    if (Math.abs(probe.snow[o + 2] - problemWeight(packs.bulletin, region, period, spot)) > 2e-3) r.problemWeight++;

    // schnee: depth and confidence
    const s = evalSnow(packs.snow, x, z, ele);
    if (Math.abs(probe.snow[o] - s.hs_cm) > 0.02 + 1e-4 * s.hs_cm || Math.abs(probe.snow[o + 1] - s.conf) > 2e-3) r.snow++;
    if (s.hs_cm >= 1) r.snowy++;
  }
  return r;
}

function runPackCheck(view, data, packs, period) {
  const total = {};
  const region4 = data.regions.find((region) => region.index === 4).bbox;
  const runs = [
    [undefined, [384, 120]],                      // the whole block
    [region4, [256, 128]],                        // Werdenfelser Alpen up close
    [data.regions.find((region) => region.index === 10).bbox, [192, 192]],
  ];
  for (const per of ['am', 'pm']) {
    for (const [box, size] of runs) {
      const r = comparePacks(view, data, packs, per, box, size);
      for (const [k, v] of Object.entries(r)) total[k] = (total[k] ?? 0) + v;
    }
  }
  view.setPeriod(period);
  return total;
}

/** Picks on a grid of screen points; every hit must project back onto the point that was clicked. */
function checkPick(app, view) {
  const rect = app.renderer.domElement.getBoundingClientRect();
  app.camera.updateMatrixWorld();
  app.camera.matrixWorldInverse.copy(app.camera.matrixWorld).invert();
  const v = new THREE.Vector3();
  const r = { points: 0, hits: 0, maxOff_px: 0, ms_per_pick: 0 };
  const t0 = performance.now();
  for (let gy = 1; gy <= 8; gy++) {
    for (let gx = 1; gx <= 12; gx++) {
      const cx = rect.left + (rect.width * gx) / 13, cy = rect.top + (rect.height * gy) / 9;
      const hit = view.pick(cx, cy);
      r.points++;
      if (!hit) continue;
      r.hits++;
      v.set(hit.x, view.surfaceAt(hit.x, hit.z) * app.exaggeration, hit.z).project(app.camera);
      const off = Math.hypot((v.x * 0.5 + 0.5) * rect.width + rect.left - cx, (-v.y * 0.5 + 0.5) * rect.height + rect.top - cy);
      r.maxOff_px = Math.max(r.maxOff_px, +off.toFixed(3));
    }
  }
  r.ms_per_pick = +((performance.now() - t0) / r.points).toFixed(3);
  return r;
}

/**
 * Walks every edge of every loaded detail cell and compares the drawn surface 2 mm to either side.
 * A crack would show as a step; what remains is the slope times 4 mm.
 */
function checkSeams(view, cells) {
  const eps = 0.002;
  const r = { cells: cells.length, samples: 0, maxStep_m: 0 };
  for (const c of cells) {
    for (let k = 0; k < 600; k++) {
      const t = (k + 0.37) / 600;
      const x = c.x0 + t * (c.x1 - c.x0), z = c.z0 + t * (c.z1 - c.z0);
      for (const [px, pz, dx, dz] of [[c.x0, z, 1, 0], [c.x1, z, 1, 0], [x, c.z0, 0, 1], [x, c.z1, 0, 1]]) {
        const a = view.surfaceAt(px - dx * eps, pz - dz * eps), b = view.surfaceAt(px + dx * eps, pz + dz * eps);
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        r.samples++;
        r.maxStep_m = Math.max(r.maxStep_m, +Math.abs(a - b).toFixed(4));
      }
    }
  }
  return r;
}

// --- page ------------------------------------------------------------------------------------------

try {
  const t0 = performance.now();
  const data = await loadStatic({ base: new URL('../data/static/', location.href).href });
  const tLoad = performance.now();
  const app = createScene(document.getElementById('view'), P.ex ? { exaggeration: P.ex } : {});
  const view = createTerrainView(app, data, { stride: P.stride, detailStride: P.dstride, maxDetailCells: P.cells });
  const tView = performance.now();
  window.__terrain = { app, view, data };

  // look: what this page changes on the lead's scene (see the report for the proposed scene.js values)
  const sky = app.scene.children.find((o) => o.material?.uniforms?.turbidity);
  const LOOK_SCENE = { exposure: 0.5, sky: [2, 1.2, 0.003, 0.8], sun: [140, 24] };
  app.renderer.toneMappingExposure = P.exposure || LOOK_SCENE.exposure;
  if (sky) {
    const [turbidity, rayleigh, mie, g] = P.sky ? numbers(P.sky) : LOOK_SCENE.sky;
    Object.assign(sky.material.uniforms.turbidity, { value: turbidity });
    Object.assign(sky.material.uniforms.rayleigh, { value: rayleigh });
    Object.assign(sky.material.uniforms.mieCoefficient, { value: mie });
    Object.assign(sky.material.uniforms.mieDirectionalG, { value: g });
  }
  app.setSun(...(P.sun ? numbers(P.sun) : LOOK_SCENE.sun));

  // packs
  const state = { packs: null, source: P.packs, info: null, period: P.period === 'pm' ? 'pm' : 'am' };
  async function usePacks(source, day = P.day) {
    let packs = null;
    if (source === 'real') {
      try {
        packs = await realPacks(data, day);
      } catch (error) {
        errors.push(`real packs: ${error.message}`);
        source = 'synthetic';
      }
    }
    if (source === 'synthetic') packs = { bulletin: syntheticBulletin(), snow: syntheticSnow(gridBounds(data.grid)), info: { day: 'synthetisch' } };
    if (source === 'none') packs = { bulletin: null, snow: null, info: { day: 'keine Daten' } };
    state.packs = packs;
    state.source = source;
    view.setBulletin(packs.bulletin);
    view.setSnow(packs.snow);
  }
  await usePacks(P.packs);
  view.setPeriod(state.period);
  for (const name of LAYERS) view.setLayer(name, P[name]);
  if (P.hi) view.setHighlightRegion(P.hi);

  // camera
  function lookAt(lon, lat, distance, azimuthDeg = 0, pitchDeg = 45) {
    const [x, z] = toModel(lon, lat);
    const y = (view.surfaceAt(x, z) || 0) * app.exaggeration;
    app.controls.target.set(x, y, z);
    app.camera.position.fromArray(viewPosition({ target: [x, y, z], distance, azimuthDeg, pitchDeg }));
    app.controls.update();
    app.invalidate();
  }
  if (P.cam) lookAt(...numbers(P.cam));

  // detail
  const detailState = { loading: 0, cells: [], failed: 0 };
  let detailSettled = null;
  view.onDetail((event) => {
    Object.assign(detailState, event);
    if (event.loading === 0 && detailSettled) {
      detailSettled();
      detailSettled = null;
    }
  });
  function pinDetail(spec) {
    if (!spec) return view.setDetail(null);
    const [x, z] = toModel(spec.lon, spec.lat);
    const half = spec.halfKm * 1000;
    view.setDetail({ x0: x - half, z0: z - half, x1: x + half, z1: z + half });
  }
  /** Pins a box and resolves once nothing is loading any more (at once if every cell is there already). */
  function pinAndWait(spec) {
    const done = new Promise((resolve) => (detailSettled = resolve));
    pinDetail(spec);
    return done;
  }
  let detailReady = Promise.resolve();
  if (P.detail) {
    const [lon, lat, halfKm] = P.detail === '1' ? [ROTWAND.lon, ROTWAND.lat, ROTWAND.halfKm] : numbers(P.detail);
    detailReady = pinAndWait({ lon, lat, halfKm });
  }
  if (P.ortho) view.setOrtho(P.ortho);

  // frame-rate meter and orbit
  const meter = createFpsMeter({ warmupMs: 2000, measureMs: 5000 });
  const spinCentre = app.controls.target.clone();
  const spinStart = app.camera.position.clone().sub(spinCentre);
  let angle = 0;
  app.onFrame((dt) => {
    meter.tick();
    if (!P.spin) return false;
    angle += dt * 0.12;
    app.camera.position.copy(spinStart).applyAxisAngle(app.camera.up, Math.sin(angle) * 0.5).add(spinCentre);
    app.camera.lookAt(spinCentre);
    return true;
  });

  // self-checks (after the detail cells, so the probe and the seam walk cover them too)
  const checks = { decoder: null, packs: null, pick: null, seams: null };
  async function runChecks() {
    const guard = async (name, fn) => {
      try {
        checks[name] = await fn();
      } catch (error) {
        checks[name] = { error: error.message };
      }
    };
    await guard('decoder', () => selfTestDecoder(data));
    await guard('packs', () => runPackCheck(view, data, state.packs, state.period));
    await guard('pick', () => checkPick(app, view));
    await guard('seams', () => checkSeams(view, detailState.cells));
    if (P.check >= 2) {
      // pin one box after another: the cap must hold, pinned cells must stay, old ones must go
      await guard('lru', async () => {
        const snap = () => {
          const d = view.stats().detail;
          return `${d.loaded} loaded ${d.pinned} pinned`;
        };
        const out = { cap: P.cells };
        await pinAndWait(ROTWAND);
        out.rotwand = snap();
        const first = detailState.cells.map((c) => c.key);
        await pinAndWait({ lon: 10.985, lat: 47.421, halfKm: 5 });
        out.zugspitze = snap();
        await pinAndWait({ lon: 12.92, lat: 47.56, halfKm: 5 });
        out.watzmann = snap();
        out.firstBoxKept = first.filter((key) => detailState.cells.some((c) => c.key === key)).length;
        await pinAndWait({ lon: 11.5, lat: 47.55, halfKm: 40 });      // far more cells than the cap
        out.hugeBox = snap();
        pinDetail(null);
        out.unpinned = snap();
        out.seams = checkSeams(view, detailState.cells).maxStep_m;
        return out;
      });
    }
    if (P.check >= 3) {
      // tear the view down; the scene must keep rendering without it
      await guard('dispose', async () => {
        const before = errors.length;
        view.dispose();
        view.dispose();
        app.invalidate();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { errors: errors.length - before, worldChildren: app.world.children.length };
      });
    }
    return checks;
  }
  const checksDone = P.check ? detailReady.then(runChecks) : Promise.resolve();

  // --- panel ----------------------------------------------------------------------------------------
  const panel = document.getElementById('panel');
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  function slider(label, value, onInput, { min = 0, max = 1, step = 0.01 } = {}) {
    const out = el('output', { textContent: (+value).toFixed(2) });
    const input = el('input', { type: 'range', min, max, step, value });
    input.addEventListener('input', () => {
      out.textContent = (+input.value).toFixed(step >= 1 ? 0 : 2);
      onInput(+input.value);
    });
    out.textContent = (+value).toFixed(step >= 1 ? 0 : 2);
    return el('label', {}, label, input, out);
  }
  function toggle(label, pressed, onClick) {
    const button = el('button', { textContent: label, type: 'button' });
    button.setAttribute('aria-pressed', String(pressed));
    button.addEventListener('click', () => onClick(button));
    return button;
  }
  if (P.ui) {
    panel.hidden = false;
    panel.append(el('h2', { textContent: 'Ebenen' }));
    const names = { schnee: 'Schnee', gefahr: 'Gefahrenstufe', gefahrenstellen: 'Gefahrenstellen', hangneigung: 'Hangneigung', regionen: 'Regionen' };
    for (const name of LAYERS) panel.append(slider(names[name], P[name], (v) => view.setLayer(name, v)));
    const fadeAll = (to) => LAYERS.forEach((name) => view.fadeLayer(name, to, 0.6));
    panel.append(el('div', { className: 'row' },
      toggle('alle ein (Fade)', false, () => fadeAll(1)), toggle('alle aus (Fade)', false, () => fadeAll(0))));

    panel.append(el('h2', { textContent: 'Lagebericht' }));
    const am = toggle('Vormittag', state.period === 'am', () => setPeriod('am'));
    const pm = toggle('Nachmittag', state.period === 'pm', () => setPeriod('pm'));
    function setPeriod(period) {
      state.period = period;
      view.setPeriod(period);
      am.setAttribute('aria-pressed', String(period === 'am'));
      pm.setAttribute('aria-pressed', String(period === 'pm'));
    }
    panel.append(el('div', { className: 'row' }, am, pm));
    const source = el('select');
    for (const [value, text] of [['real:2026-04-08', 'Fixture 08.04.2026 (vm/nm)'], ['real:2026-02-15', 'Fixture 15.02.2026 (Waldgrenze)'],
      ['real:2026-04-13', 'Fixture 13.04.2026 (1500 m)'], ['real:2026-03-26', 'Fixture 26.03.2026 (Stufe 4)'], ['real:2026-04-25', 'Fixture 25.04.2026'],
      ['synthetic', 'synthetische Packs'], ['none', 'keine Daten (null)']]) source.append(el('option', { value, textContent: text }));
    source.value = state.source === 'real' ? `real:${P.day}` : state.source;
    source.addEventListener('change', () => {
      const [kind, day] = source.value.split(':');
      usePacks(kind, day);
    });
    panel.append(el('div', { className: 'row' }, source));
    const highlight = el('select');
    highlight.append(el('option', { value: 0, textContent: 'keine Region hervorheben' }));
    for (const region of data.regions) highlight.append(el('option', { value: region.index, textContent: `${region.index} ${region.name}` }));
    highlight.value = P.hi;
    highlight.addEventListener('change', () => view.setHighlightRegion(+highlight.value));
    panel.append(el('div', { className: 'row' }, highlight));

    panel.append(el('h2', { textContent: 'Detail' }));
    panel.append(el('div', { className: 'row' },
      toggle('Rotwand anheften', false, () => pinDetail(ROTWAND)),
      toggle('Zugspitze', false, () => pinDetail({ lon: 10.985, lat: 47.421, halfKm: 5 })),
      toggle('lösen', false, () => pinDetail(null))));
    panel.append(slider('Luftbild', P.ortho, (v) => view.setOrtho(v)));
    panel.append(el('div', { className: 'row' },
      toggle('Übersicht', false, () => {
        app.controls.target.fromArray(OVERVIEW.target);
        app.camera.position.fromArray(viewPosition(OVERVIEW));
        app.controls.update();
      }),
      toggle('zur Rotwand', false, () => lookAt(ROTWAND.lon, ROTWAND.lat, 14000, 20, 32))));

    panel.append(el('h2', { textContent: 'Licht' }));
    const sun = P.sun ? numbers(P.sun) : [...LOOK_SCENE.sun];
    panel.append(slider('Sonne Azimut', sun[0], (v) => app.setSun((sun[0] = v), sun[1]), { min: 0, max: 360, step: 1 }));
    panel.append(slider('Sonne Höhe', sun[1], (v) => app.setSun(sun[0], (sun[1] = v)), { min: 2, max: 70, step: 1 }));
    panel.append(slider('Überhöhung', app.exaggeration, (v) => (app.exaggeration = v), { min: 1, max: 3, step: 0.05 }));
    panel.append(el('div', { className: 'row' }, toggle('Selbsttests', false, () => runChecks())));
  }
  document.getElementById('credit').textContent = P.ui ? `${TERRAIN_ATTRIBUTION} · ${ORTHO_ATTRIBUTION} · ${data.attribution.regions}` : '';

  // pointer: pick and terrain facts
  let picked = null;
  app.renderer.domElement.addEventListener('pointermove', (event) => {
    const t = performance.now();
    const hit = view.pick(event.clientX, event.clientY);
    picked = hit ? { ...hit, ...view.sampleAt(hit.x, hit.z), ms: performance.now() - t } : null;
  });

  const describe = (check) => (check ? (check.error ? `Fehler: ${check.error}` : JSON.stringify(check)) : '–');
  setInterval(() => {
    const s = view.stats();
    hud.set({
      fps: meter.fps.toFixed(1),
      frames: app.renderedFrames,
      triangles: `${(s.baseTriangles / 1e6).toFixed(2)} M + ${(s.detailTriangles / 1e6).toFixed(2)} M detail`,
      detail: `${s.detail.loaded} geladen, ${s.detail.loading} laden, ${s.detail.pinned} fest, ${s.detail.photos} Luftbilder`,
      packs: `${state.source} ${state.packs?.info?.day ?? ''} ${state.period}`,
      'snow': state.packs?.snow ? `Stärke ${(state.packs.snow.strength ?? 1).toFixed(2)}` : '–',
      decoder: checks.decoder ? (checks.decoder.error ?? `max ${checks.decoder.maxDiff_m} m in ${checks.decoder.cells} Zellen`) : '–',
      'shader/eval': checks.packs ? (checks.packs.error ?? `${checks.packs.samples} Punkte, Abw. ${checks.packs.rating}/${checks.packs.colour}/${checks.packs.problem}/${checks.packs.snow}`) : '–',
      'pick/seams': checks.pick ? `${describe(checks.pick)} ${describe(checks.seams)}` : '–',
      pick: picked ? `${picked.ele_m.toFixed(0)} m, ${picked.slopeDeg.toFixed(0)}° (steil ${picked.steepDeg.toFixed(0)}°), Sektor ${picked.sector}, Region ${picked.regionIndex}, ${picked.ms.toFixed(1)} ms` : '–',
      errors: errors.length ? errors[0] : 0,
    });
  }, 250);

  report(`PROGRESS ready=1 errors=${errors.length} view_ms=${(tView - tLoad).toFixed(0)}`);

  // final report: once detail, checks and (when spinning) the frame-rate measurement are in
  await Promise.all([detailReady, checksDone]);
  if (P.ortho && P.detail) {
    // the photo tiles come after the terrain cells
    for (let i = 0; i < 200 && view.stats().detail.photos < view.stats().detail.loaded; i++) await new Promise((r) => setTimeout(r, 100));
  }
  app.invalidate();
  const bench = P.spin ? await meter.bench : null;
  const s = view.stats();
  const gl = app.renderer.getContext();
  const parts = [
    `ready=1 errors=${errors.length}`,
    bench ? `fps=${bench.fps.toFixed(1)} frames=${bench.frames} ms=${bench.ms.toFixed(0)}` : 'fps=n/a',
    `size=${innerWidth}x${innerHeight} dpr=${app.renderer.getPixelRatio()}`,
    `tri_base=${s.baseTriangles} tri_detail=${s.detailTriangles} cells=${s.detail.loaded} photos=${s.detail.photos} failed=${s.detail.failed} cell_build_ms_max=${s.detail.buildMs.max.toFixed(0)}`,
    `load_ms=${(tLoad - t0).toFixed(0)} view_ms=${(tView - tLoad).toFixed(0)}`,
    `packs=${state.source}`,
    checks.decoder ? `decoder=${describe(checks.decoder)}` : '',
    checks.packs ? `packcheck=${describe(checks.packs)}` : '',
    checks.pick ? `pick=${describe(checks.pick)}` : '',
    checks.seams ? `seams=${describe(checks.seams)}` : '',
    checks.lru ? `lru=${describe(checks.lru)}` : '',
    checks.dispose ? `dispose=${describe(checks.dispose)}` : '',
    `gl="${gl.getParameter(gl.VERSION)}"`,
    errors.length ? `first="${errors[0]}"` : '',
  ];
  report(parts.filter(Boolean).join(' '));
} catch (error) {
  errors.push(error.message);
  report(`ready=0 errors=${errors.length} first="${errors[0]}"`);
  hud.set({ error: error.stack ?? error.message });
  console.error(error);
}
