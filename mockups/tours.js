// Stream A2 mockup: tour lines, labels, station pins and camera flights on a plain terrain.
//
// URL parameters (all optional; for headless screenshots and measurements):
//   ?tour=<id>            select a tour and fly to it        ?hover=<id>     hover state of a tour
//   ?cam=tx,ty,tz,distance,azimuth,pitch[,fov]               any view (world metres, degrees)
//   ?region=<id>          frame a region (DE-BY-42)           ?filter=<id>    only the tours of a region
//   ?station=<id>         select a station pin                ?hoverstation=<id>
//   ?tours=0 ?labels=0 ?summits=0 ?pins=0                     switch a layer off
//   ?intro=1              play the opening move               ?introk=0..1    pose at a share of it
//   ?along=1              fly along the selected tour         ?alongk=0..1    pose at a share of it
//   ?motion=1             animate although the system asks for reduced motion (headless runs force it)
//   ?inset=0              do not keep the subject clear of the debug panel
//   ?panel=0 ?hud=0       hide the debug panel / the HUD      ?spin=1         orbit (frame-rate runs)
//   ?stride=2             terrain mesh sampling               ?terrain=view   use stream A1's terrain view
//   ?detail=1             with terrain=view: load sharp terrain under the selected tour (network)
//   ?flow=<fps>           redraw rate of the flow on the selected tour (default 30)
//   ?dump=pins|labels     put the shown pins or labels into the report as JSON
//   ?selftest=1           picking, click, hover and flight-cancel checks with synthetic events
//   ?collect=<url>        POST the final report (mockups/bench/chrome.sh real)
import * as THREE from 'three';
import { loadStatic } from '../src/app/data.js';
import { createScene, OVERVIEW } from '../src/app/scene.js';
import { buildTerrainGeometry, meshSurface } from '../src/terrain/mesh.js';
import { deriveAttributes } from '../src/terrain/derive.js';
import { normalizeStations, dedupeStations } from '../src/domain/stations.js';
import { createToursView } from '../src/app/tours-view.js';
import { createLabels } from '../src/app/labels.js';
import { createStationPins } from '../src/app/pins.js';
import { createCameraRig } from '../src/app/camera.js';
import { createHud, createFpsMeter, params, report } from './lib/hud.js';

const P = params({
  tour: '', hover: '', cam: '', region: '', filter: '', station: '', hoverstation: '', tours: 1, labels: 1, summits: 1, pins: 1,
  intro: 0, introk: -1, along: 0, alongk: -1, motion: 0, inset: 1, panel: 1, hud: 1, spin: 0, stride: 2, terrain: '', flow: 30, dump: '', selftest: 0, detail: 0,
});
const errors = [];
addEventListener('error', (e) => errors.push(e.message));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message ?? e.reason)));
const $ = (id) => document.getElementById(id);
if (!P.panel) $('panel').hidden = true;
const hud = P.hud ? createHud() : { set() {} };

/** A plain relief shader (copied from mockups/base.js); the real material is stream A1's. */
function plainTerrain(app, data, stride) {
  const { width, height } = data.grid;
  const geometry = buildTerrainGeometry(data.hf, { stride });
  const attr = deriveAttributes({ data: data.heights, width, height, cell: data.hf.cell, steep: data.steep, regionId: data.regionId });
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
  app.world.add(new THREE.Mesh(geometry, material));
  return { heightAt: meshSurface(data.hf, stride), name: `plain, stride ${stride}` };
}

try {
  const t0 = performance.now();
  const [data, feed] = await Promise.all([
    loadStatic({ base: new URL('../data/static/', location.href).href }),
    fetch(new URL('../test/fixtures/stations-2026-11-28.json', location.href)).then((r) => r.json()),
  ]);
  const tLoad = performance.now();
  const container = $('view');
  const app = createScene(container);
  const motion = P.motion ? false : undefined; // undefined: follow the system setting

  // ---- terrain: stream A1's view if asked for and working, else the plain relief
  let terrain = null;
  if (P.terrain === 'view') {
    try {
      const mod = await import(/* @vite-ignore */ new URL('../src/app/terrain-view.js', import.meta.url).href);
      const view = mod.createTerrainView(app, data);
      // surfaceAt is the drawn surface (base triangles or a loaded detail cell); heightAt is not
      terrain = { heightAt: view.surfaceAt ?? view.heightAt, name: 'terrain-view (A1)', view };
    } catch (error) {
      errors.push(`terrain view: ${error.message}`);
    }
  }
  terrain ??= plainTerrain(app, data, P.stride);
  const { heightAt } = terrain;

  // ---- the four modules of this stream
  const tours = createToursView(app, data.tours, { heightAt, reducedMotion: motion, flowFps: P.flow });
  // pins before labels: both lay out after a rendered frame, and the labels keep clear of the pins
  const pins = createStationPins(app, container, { heightAt });
  const labels = createLabels(app, container, { heightAt });
  const rig = createCameraRig(app, { heightAt, reducedMotion: motion });
  labels.setPeaks(data.peaks);
  labels.setTours(data.tours);
  labels.setBlockers(() => pins.rects());
  pins.onChange(() => labels.refresh());
  const stations = dedupeStations(normalizeStations(feed, { regions: data.regions, now: new Date(feed.fixture.fetchedAt) }));
  pins.setStations(stations);
  // sharper terrain arrived (or left): lay the lines onto it again
  terrain.view?.onDetail?.((event) => { if (!event?.loading) { tours.redrape(heightAt); labels.refresh(); } });

  tours.setVisible(!!P.tours);
  labels.setVisible('gipfel', !!P.labels);
  labels.setVisible('touren', !!P.summits);
  pins.setVisible(!!P.pins);

  // the debug panel covers the right edge: flights keep their subject clear of it, labels stay out
  const inset = () => (P.inset && P.panel ? { right: 274 } : undefined);
  labels.setInset(inset() ?? null);
  const tourById = new Map(data.tours.map((tour) => [tour.id, tour]));
  let selected = null;
  // flights started from the URL: the final report waits for them
  const flights = [];
  const watch = (name, promise) => {
    const started = performance.now();
    flights.push(Promise.resolve(promise).then((arrived) => `${name}=${arrived ? 'arrived' : 'cancelled'}:${((performance.now() - started) / 1000).toFixed(1)}s`));
    return promise;
  };
  // lowest height of the camera above the ground during flights (must stay positive)
  let minClear = Infinity, flightFrames = 0;

  function select(id, { fly = true } = {}) {
    selected = id && tourById.has(id) ? id : null;
    tours.setSelected(selected);
    labels.setSelectedTour(selected);
    for (const li of $('tours').children) li.classList.toggle('sel', li.dataset.id === selected);
    if (P.detail && terrain.view?.setDetail) {
      // sharp terrain under the selected tour (stream A1); its arrival triggers the redrape above
      const box = selected ? tours.bounds(selected) : null;
      terrain.view.setDetail(box ? { x0: box.x0 - 400, z0: box.z0 - 400, x1: box.x1 + 400, z1: box.z1 + 400 } : null);
    }
    return selected && fly ? rig.flyToPoints(tours.routePoints(selected), { inset: inset() }) : null;
  }

  // ---- drape check: how far is the drawn line from the surface it was laid on?
  let drapeDev = 0;
  for (const tour of data.tours) {
    const pts = tours.routePoints(tour.id);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      for (const k of [0.25, 0.5, 0.75]) {
        const x = a.x + (b.x - a.x) * k, z = a.z + (b.z - a.z) * k;
        const y = (a.y + (b.y - a.y) * k) / app.exaggeration;
        const h = heightAt(x, z);
        if (Number.isFinite(h)) drapeDev = Math.max(drapeDev, Math.abs(h - y));
      }
    }
  }

  // ---- debug panel
  const list = $('tours');
  for (const region of data.regions) {
    const group = data.tours.filter((tour) => tour.regionId === region.id);
    $('region').add(new Option(`${region.name} (${group.length})`, region.id));
    $('filter').add(new Option(`Only ${region.name}`, region.id));
    if (!group.length) continue;
    const head = document.createElement('li');
    head.className = 'group';
    head.textContent = region.name;
    list.append(head);
    for (const tour of group) {
      const li = document.createElement('li');
      li.dataset.id = tour.id;
      li.innerHTML = `${tour.name} <small>${tour.kind}${tour.variants.length ? ` +${tour.variants.length}` : ''}</small>`;
      li.addEventListener('click', () => select(tour.id === selected ? null : tour.id));
      li.addEventListener('mouseenter', () => tours.setHover(tour.id));
      li.addEventListener('mouseleave', () => tours.setHover(null));
      list.append(li);
    }
  }
  const regionById = new Map(data.regions.map((region) => [region.id, region]));
  const flyToRegion = (id) => regionById.has(id) && rig.flyToBox(regionById.get(id).bbox, { inset: inset(), pitchDeg: 52 });
  const setFilter = (id) => tours.setFilter(id ? new Set(data.tours.filter((tour) => tour.regionId === id).map((tour) => tour.id)) : null);
  $('intro').onclick = () => rig.intro();
  $('overview').onclick = () => { select(null); rig.flyTo(OVERVIEW); };
  $('along').onclick = () => selected && rig.flyAlong(tours.routePoints(selected), { inset: inset() });
  $('stop').onclick = () => rig.stop();
  $('region').onchange = (e) => flyToRegion(e.target.value);
  $('filter').onchange = (e) => setFilter(e.target.value);
  $('t-tours').onchange = (e) => tours.setVisible(e.target.checked);
  $('t-labels').onchange = (e) => labels.setVisible('gipfel', e.target.checked);
  $('t-summits').onchange = (e) => labels.setVisible('touren', e.target.checked);
  $('t-pins').onchange = (e) => pins.setVisible(e.target.checked);
  $('t-tours').checked = !!P.tours; $('t-labels').checked = !!P.labels; $('t-summits').checked = !!P.summits; $('t-pins').checked = !!P.pins;

  // ---- pointer: pins first (they sit on top), then tours
  const canvas = app.renderer.domElement;
  let pointer = null, down = null, pickMs = 0;
  canvas.addEventListener('pointermove', (e) => { pointer = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerleave', () => { pointer = null; tours.setHover(null); container.classList.remove('on-tour'); });
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    const start = down;
    down = null;
    if (!start || Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 5 || e.button > 0) return;
    if (pins.pick(e.clientX, e.clientY) !== null) return; // the pin layer handles its own click
    const id = tours.pick(e.clientX, e.clientY);
    if (id) select(id);
    else if (selected) select(null);
  });
  pins.onSelect((station) => console.info('station', station.id, station.name, station.hs_cm));

  // ---- frame loop: hover picking (once per frame), orbit for frame-rate runs, HUD
  const meter = createFpsMeter({ warmupMs: 2000, measureMs: 5000 });
  let angle = 0;
  app.onFrame((dt) => {
    meter.tick();
    if (pointer && !down) {
      const t = performance.now();
      const id = pins.hovered === null ? tours.pick(pointer[0], pointer[1]) : null;
      pickMs += (performance.now() - t - pickMs) / 20;
      tours.setHover(id);
      container.classList.toggle('on-tour', id !== null);
      pointer = null;
    }
    if (rig.isFlying) {
      const p = app.camera.position;
      const ground = heightAt(p.x, p.z);
      if (Number.isFinite(ground)) minClear = Math.min(minClear, p.y - ground * app.exaggeration);
      flightFrames++;
    }
    if (!P.spin) return false;
    angle += dt * 10;
    rig.setView({ ...spinBase, azimuthDeg: spinBase.azimuthDeg + angle });
    return true;
  });

  // ---- URL state
  if (P.filter) { setFilter(P.filter); $('filter').value = P.filter; }
  if (P.region) watch('region', flyToRegion(P.region));
  if (P.tour) watch('tour', select(P.tour));
  if (P.hover) tours.setHover(P.hover);
  if (P.station) pins.setSelected(P.station);
  if (P.hoverstation) pins.setHover(P.hoverstation);
  if (P.cam) {
    const c = P.cam.split(',').map(Number);
    if (c.length >= 6 && c.every(Number.isFinite)) {
      rig.setView({ target: c.slice(0, 3), distance: c[3], azimuthDeg: c[4], pitchDeg: c[5], fov: c[6] ?? OVERVIEW.fov });
    }
  }
  if (P.introk >= 0) rig.setView(rig.tracks.intro().at(P.introk));
  if (P.alongk >= 0 && selected) rig.setView(rig.tracks.along(tours.routePoints(selected)).at(P.alongk));
  if (P.intro) watch('intro', rig.intro());
  if (P.along && selected) watch('along', rig.flyAlong(tours.routePoints(selected), { inset: inset() }).done);
  const spinBase = rig.getView();

  const fixed = (v, n = 1) => (Number.isFinite(v) ? v.toFixed(n) : '-');
  const viewText = () => {
    const v = rig.getView();
    return `${v.target.map((n) => Math.round(n)).join(',')},${Math.round(v.distance)},${fixed(v.azimuthDeg)},${fixed(v.pitchDeg)}`;
  };
  setInterval(() => hud.set({
    fps: fixed(meter.fps),
    frames: app.renderedFrames,
    terrain: terrain.name,
    tours: `${data.tours.length} tours, ${tours.stats.segments} segments, drape ${fixed(tours.stats.drape_ms)} ms`,
    'drape dev m': fixed(drapeDev, 2),
    labels: `${labels.stats.shown} of ${labels.stats.candidates}  pass ${fixed(labels.stats.pass_avg_ms, 2)} ms  move ${fixed(labels.stats.move_avg_ms, 3)} ms`,
    pins: `${pins.stats.chips} chips ${pins.stats.dots} dots  pass ${fixed(pins.stats.pass_avg_ms, 2)} ms  move ${fixed(pins.stats.move_avg_ms, 3)} ms`,
    'pick ms': fixed(pickMs, 3),
    flying: `${rig.isFlying}  min clearance ${fixed(minClear, 0)} m`,
    cam: viewText(),
    size: `window ${innerWidth}x${innerHeight}  canvas ${canvas.clientWidth}x${canvas.clientHeight}  renderer ${app.renderer.getSize(new THREE.Vector2()).toArray().join('x')}  aspect ${app.camera.aspect.toFixed(3)}`,
    errors: errors.length ? errors[0] : 0,
  }), 250);

  const summary = () => `errors=${errors.length} tours=${data.tours.length} segments=${tours.stats.segments} drape_ms=${fixed(tours.stats.drape_ms)} drape_dev_m=${fixed(drapeDev, 2)}`
    + ` stations=${stations.length} labels=${labels.stats.shown} chips=${pins.stats.chips} dots=${pins.stats.dots}`
    + ` labels_pass_ms=${fixed(labels.stats.pass_avg_ms, 2)} labels_move_ms=${fixed(labels.stats.move_avg_ms, 3)}`
    + ` pins_pass_ms=${fixed(pins.stats.pass_avg_ms, 2)} pins_move_ms=${fixed(pins.stats.move_avg_ms, 3)} cam=${viewText()}`
    + (errors.length ? ` first="${errors[0]}"` : '');
  report(`PROGRESS ready=1 load_ms=${fixed(tLoad - t0, 0)} ${summary()}`);
  window.__a2 = { app, data, tours, labels, pins, rig, stations, select, errors };

  let selftest = '';
  if (P.selftest) {
    // Interaction checks with synthetic pointer events: picking, click, hover, cancel. Needs
    // animation frames, so run it in real time (chrome.sh real), not under --virtual-time-budget.
    const rect = canvas.getBoundingClientRect();
    const toClient = (p) => {
      app.camera.updateMatrixWorld();
      const v = new THREE.Vector3(p.x, p.y, p.z).project(app.camera);
      return [rect.left + (v.x + 1) * 0.5 * rect.width, rect.top + (1 - v.y) * 0.5 * rect.height];
    };
    const fire = (type, x, y, extra = {}) => canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, button: 0, bubbles: true, ...extra }));
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out = [];
    // 1. every tour is hit at 60 % of its route, in its own view, and not 30 pixels beside it
    let own = 0, any = 0, off = 0, pickTime = 0;
    for (const tour of data.tours) {
      const pts = tours.routePoints(tour.id);
      rig.setView(rig.viewOfRoute(pts));
      const [x, y] = toClient(pts[Math.floor(pts.length * 0.6)]);
      const t = performance.now();
      const hit = tours.pick(x, y);
      pickTime += performance.now() - t;
      if (hit === tour.id) own++;
      if (hit) any++;
      if (tours.pick(x + 5, y + 4) === hit && hit) off++;
    }
    out.push(`pick_own=${own}/${data.tours.length} pick_any=${any} pick_5px=${off} pick_ms=${(pickTime / data.tours.length).toFixed(3)}`);
    // 2. a click selects, a click on open ground clears, a drag does neither
    const tour = data.tours.find((t) => t.id === 'osm:r2667740') ?? data.tours[0];
    const pts = tours.routePoints(tour.id);
    select(null);
    rig.setView(rig.viewOfRoute(pts));
    await frame();
    const [cx, cy] = toClient(pts[Math.floor(pts.length * 0.6)]);
    fire('pointermove', cx, cy);
    await frame();
    out.push(`hover=${tours.hovered === tour.id}`);
    fire('pointerdown', cx, cy); fire('pointerup', cx + 30, cy + 30);
    out.push(`drag_selects=${selected !== null}`);
    fire('pointerdown', cx, cy); fire('pointerup', cx, cy);
    out.push(`click_selects=${selected === tour.id}`);
    rig.stop();
    rig.setView(rig.viewOfRoute(pts));
    fire('pointerdown', 40, rect.height - 40); fire('pointerup', 40, rect.height - 40);
    out.push(`click_away_clears=${selected === null}`);
    // 3. pins: every chip on screen is hit in its middle; a click selects it and reports the station
    rig.setView(OVERVIEW);
    await frame();
    await new Promise((r) => setTimeout(r, 400));
    await frame();
    let picked = null;
    pins.onSelect((station) => { picked = station.id; });
    const chips = [...container.querySelectorAll('.skt-pin.is-on.is-chip .skt-pin__chip')];
    let chipHits = 0, firstChip = null;
    for (const chip of chips) {
      const r = chip.getBoundingClientRect();
      const id = pins.pick(r.x + r.width / 2, r.y + r.height / 2);
      if (id !== null) { chipHits++; firstChip ??= [r.x + r.width / 2, r.y + r.height / 2, id]; }
    }
    out.push(`chips_hit=${chipHits}/${chips.length}`);
    if (firstChip) {
      fire('pointerdown', firstChip[0], firstChip[1]); fire('pointerup', firstChip[0], firstChip[1]);
      out.push(`pin_click=${picked === firstChip[2] && pins.selected === firstChip[2]} tour_untouched=${selected === null}`);
      fire('pointermove', firstChip[0], firstChip[1]);
      await frame();
      out.push(`pin_hover=${pins.hovered === firstChip[2]} cursor=${getComputedStyle(canvas).cursor} inline=${canvas.style.cursor || "none"}`);
    }
    // 4. user input cancels a flight (needs ?motion=1 when reduced motion is forced)
    const flight = rig.flyTo({ ...OVERVIEW, azimuthDeg: 90 }, 5);
    await frame();
    const wasFlying = rig.isFlying;
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }));
    const arrived = await Promise.race([flight, new Promise((r) => setTimeout(() => r('timeout'), 8000))]);
    out.push(`flying=${wasFlying} wheel_cancels=${arrived === false && !rig.isFlying}`);
    const second = rig.flyTo(OVERVIEW, 5);
    await frame();
    fire('pointerdown', 300, 300);
    fire('pointerup', 300, 300);
    out.push(`pointer_cancels=${(await Promise.race([second, new Promise((r) => setTimeout(() => r('timeout'), 8000))])) === false}`);
    selftest = `selftest ${out.join(' ')}`;
  }

  if (P.dump) {
    // state of the DOM layers as JSON in the report (headless debugging)
    setTimeout(() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
      const out = P.dump === 'pins'
        ? [...container.querySelectorAll('.skt-pin.is-on')].map((el) => ({ t: el.textContent, c: el.className.replace('skt-pin is-on', ''), at: el.style.transform }))
        : [...container.querySelectorAll('.skt-label')].filter((el) => !el.style.transform.includes('-9999'))
          .map((el) => ({ t: el.textContent, c: el.className.replace('skt-label', '').trim(), o: getComputedStyle(el).opacity, r: rect(el.firstChild) }));
      report(`PROGRESS dump=${JSON.stringify(out)}`);
      // also on the page, so a screenshot of the same run shows it
      const pre = document.body.appendChild(document.createElement('pre'));
      pre.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;margin:0;font:10px/1.25 ui-monospace,monospace;color:#111;white-space:pre-wrap;z-index:20';
      pre.textContent = out.map((o) => JSON.stringify(o)).join('  ');
    }, 4000);
  }

  Promise.all([meter.bench, Promise.all(flights)]).then(([{ fps, frames, ms }, done]) => {
    const flown = done.length ? ` ${done.join(' ')} flight_frames=${flightFrames} min_clear_m=${fixed(minClear, 0)}` : '';
    report(`ready=1 fps=${fps.toFixed(1)} frames=${frames} ms=${ms.toFixed(0)}${flown} ${selftest} ${summary()}`);
  });
} catch (error) {
  errors.push(error.message);
  report(`ready=0 errors=${errors.length} first="${errors[0]}"`);
  hud.set({ error: error.stack ?? error.message });
}
