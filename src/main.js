// The app: state, live data, the 3D views and the interface, wired together.
//
// URL parameters
//   ?datum=2026-02-15     archived bulletin of that day (labelled "Archiv"); stations and weather stay live
//   ?fixture=2026-02-15   recorded data set from public/data/fixtures/<name>/, no live requests
//   ?tour=osm:r2667740    open a tour      ?region=DE-BY-42   open a region      ?zeit=pm   afternoon
//   ?layer=schnee,-gefahr switch layers on, or off with a leading minus
//   ?cam=lon,lat,distance_m,azimuthDeg,pitchDeg    start view      ?intro=0   no opening flight
//   ?probe=1              test hook: window.__app, and the title reports "ready=1 errors=0"

import { createScene, OVERVIEW } from './app/scene.js';
import { loadStatic } from './app/data.js';
import { createTerrainView } from './app/terrain-view.js';
import { createToursView } from './app/tours-view.js';
import { createLabels, injectStyle } from './app/labels.js';
import { createStationPins } from './app/pins.js';
import { createCameraRig } from './app/camera.js';
import { createUi } from './app/ui/index.js';
import { buildViewModel, normalizeFilter, LAYER_ORDER } from './app/viewmodel.js';
import { S } from './app/strings.de.js';
import { createSource } from './live/source.js';
import { toModel, toLonLat, gridBounds } from './geo/mercator.js';
import { normalizeBulletin, packBulletin } from './domain/bulletin.js';
import { ratingAt } from './domain/classify.js';
import { normalizeStations } from './domain/stations.js';
import { fitSnow, packSnow, snowSkill, snowAt } from './domain/snow.js';
import { normalizeWeather, summarizeWeather } from './domain/weather.js';
import { tourConditions } from './domain/conditions.js';

const params = new URLSearchParams(location.search);
const PROBE = params.get('probe') === '1';
const FIXTURE = params.get('fixture');
const DATUM = /^\d{4}-\d{2}-\d{2}$/.test(params.get('datum') ?? '') ? params.get('datum') : null;

/** Layers drawn by the terrain shader and how strongly a switched-on layer is drawn. */
const SHADER_LAYERS = { schnee: 1, gefahr: 0.8, gefahrenstellen: 1, hangneigung: 0.9, regionen: 1 };
const DEFAULT_LAYERS = Object.freeze({
  schnee: false, gefahr: true, gefahrenstellen: false, hangneigung: false, regionen: true,
  touren: true, gipfel: true, stationen: true,
  ...(FIXTURE ? {} : { orthofoto: false }),
});
/** Weather for a region is asked for at its centre, at a typical touring elevation. */
const REGION_WEATHER_ELE_M = 1600;
/** Sharp terrain is loaded this far around a selected tour. */
const DETAIL_MARGIN_M = 400;
/** Sun per half of the day: from the south-east in the morning, from the south-west in the afternoon. */
const SUN = { am: [140, 24], pm: [222, 22] };
/**
 * The start view: the whole range seen from the south-west, like a model on a table. On a tall,
 * narrow free area (a phone) the camera looks further east, so the range runs up the screen.
 */
const OVERVIEW_LOOK = { wide: { azimuthDeg: 34, pitchDeg: 37, padding: 0.02 }, tall: { azimuthDeg: 66, pitchDeg: 40, padding: 0.02 } };
const TALL_BELOW = 0.75; // free width / free height
const HOVER_MS = 90;
const MINUTE_MS = 60_000;
const STALE_AFTER_MS = 15 * MINUTE_MS;

const errors = [];
addEventListener('error', (event) => errors.push(event.message));
addEventListener('unhandledrejection', (event) => errors.push(String(event.reason?.message ?? event.reason)));

const $ = (id) => document.getElementById(id);

function loadingDone() {
  const el = $('loading');
  if (!el) return;
  el.classList.add('is-done');
  setTimeout(() => { el.hidden = true; }, 600);
}

function loadingFailed(error) {
  const el = $('loading-error');
  if (el) {
    el.textContent = S.app.loadFailed(String(error?.message ?? error));
    el.hidden = false;
  }
  if (PROBE) document.title = `ready=0 errors=${errors.length + 1}`;
}

async function main() {
  const container = $('view');
  const staticData = await loadStatic();
  const { regions } = staticData;
  const tourList = staticData.tours;
  const regionById = new Map(regions.map((r) => [r.id, r]));
  const tourById = new Map(tourList.map((t) => [t.id, t]));

  // ---------------------------------------------------------------- state and data

  const state = {
    now: new Date(),
    layers: { ...DEFAULT_LAYERS },
    period: params.get('zeit') === 'pm' ? 'pm' : 'am',
    regionId: regionById.has(params.get('region')) ? params.get('region') : null,
    tourId: tourById.has(params.get('tour')) ? params.get('tour') : null,
    stationId: null,
    filter: normalizeFilter(null),
    sources: {
      bulletin: { state: 'loading', fetchedAt: null, error: null, archive: !!(DATUM || FIXTURE) },
      stations: { state: 'loading', fetchedAt: null, error: null },
      weather: { state: 'loading', fetchedAt: null, error: null },
    },
    hover: null,
    flying: false,
  };
  let layersChosen = false; // true once the URL or the user has set a layer
  for (const entry of (params.get('layer') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const off = entry.startsWith('-');
    const name = off ? entry.slice(1) : entry;
    if (name in state.layers) {
      state.layers[name] = !off;
      layersChosen = true;
    }
  }

  const data = {
    regions,
    tours: tourList,
    bulletin: null,
    stations: [],
    snowModel: null,
    snowSkill: null,
    weatherByRegion: {},
    card: null,
    attribution: staticData.attribution,
  };
  // Weather is kept as hourly series and summarised for `state.now`, so "now" and "next 24 hours"
  // follow the clock while the page stays open.
  let regionSeries = {};        // region id -> series at the region centre
  const tourSeries = new Map(); // tour id -> series at its highest point

  const source = FIXTURE
    ? createSource({ mode: 'fixture', fixture: FIXTURE, base: new URL('data/', document.baseURI).href })
    : createSource({ mode: 'live', datum: DATUM });

  // ---------------------------------------------------------------- 3D views

  const app = createScene(container);
  const terrain = createTerrainView(app, staticData);
  // the surface as it is drawn (base triangles or a loaded detail cell), so nothing floats or sinks
  const heightAt = (x, z) => terrain.surfaceAt(x, z);
  const tours = createToursView(app, tourList, { heightAt });
  const pins = createStationPins(app, container, { heightAt });
  const labels = createLabels(app, container, { heightAt });
  const rig = createCameraRig(app, { heightAt });
  labels.setPeaks(staticData.peaks);
  labels.setTours(tourList);
  labels.setBlockers(() => pins.rects());
  pins.onChange(() => labels.refresh());
  terrain.onDetail((event) => {
    if (event?.loading) return;
    tours.redrape(heightAt);
    labels.refresh();
  });
  injectStyle('skt-main-style', '.skt-on-tour canvas { cursor: pointer !important; }');

  // ---------------------------------------------------------------- interface

  let renderQueued = false;
  let lastVm = null;
  let filterKey = '';

  function renderNow() {
    renderQueued = false;
    const vm = buildViewModel(state, data);
    lastVm = vm;
    ui.update(vm);
    // the tours the list shows are the tours the model shows
    const filtered = (vm.tours?.groups ?? []).flatMap((group) => group.tours.map((tour) => tour.id));
    const key = filtered.join('|');
    if (key !== filterKey) {
      filterKey = key;
      tours.setFilter(filtered.length === tourList.length ? null : new Set(filtered));
    }
  }
  function render() {
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(renderNow);
  }

  const ui = createUi($('ui'), {
    onAction,
    onInsets: (insets) => {
      rig.setInset(insets);
      labels.setInset(insets);
    },
  });
  const insets = () => ui.insets();

  // The ten regions, framed between the panels.
  const rangeBox = regions.reduce((box, { bbox }) => ({
    x0: Math.min(box.x0, bbox.x0), z0: Math.min(box.z0, bbox.z0), x1: Math.max(box.x1, bbox.x1), z1: Math.max(box.z1, bbox.z1),
  }), { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity });
  const overviewView = () => {
    if (!regions.length) return OVERVIEW;
    const inset = insets();
    const freeWidth = innerWidth - inset.left - inset.right;
    const freeHeight = innerHeight - inset.top - inset.bottom;
    const look = freeWidth < freeHeight * TALL_BELOW ? OVERVIEW_LOOK.tall : OVERVIEW_LOOK.wide;
    return rig.viewOfBox(rangeBox, { inset, ...look });
  };

  // ---------------------------------------------------------------- applying state to the views

  function applyLayers(animate = true) {
    for (const [name, opacity] of Object.entries(SHADER_LAYERS)) {
      const target = state.layers[name] ? opacity : 0;
      if (animate) terrain.fadeLayer(name, target);
      else terrain.setLayer(name, target);
    }
    tours.setVisible(state.layers.touren);
    labels.setVisible('touren', state.layers.touren);
    labels.setVisible('gipfel', state.layers.gipfel);
    pins.setVisible(state.layers.stationen);
    terrain.setOrtho(state.layers.orthofoto ? 1 : 0);
  }

  function applyPeriod() {
    terrain.setPeriod(state.period);
    app.setSun(...SUN[state.period]);
  }

  function refreshCard() {
    const tour = tourById.get(state.tourId);
    data.card = tour
      ? tourConditions(tour, {
        bulletin: data.bulletin,
        archive: state.sources.bulletin.archive === true,
        snowModel: data.snowModel,
        stations: data.stations,
        weather: tourSeries.has(tour.id) ? summarizeWeather(tourSeries.get(tour.id), state.now) : null,
        now: state.now,
      })
      : null;
  }

  function summarizeRegions() {
    data.weatherByRegion = Object.fromEntries(
      Object.entries(regionSeries).map(([id, series]) => [id, summarizeWeather(series, state.now)]),
    );
  }

  function syncUrl() {
    const q = new URLSearchParams(location.search);
    const put = (key, value) => (value ? q.set(key, value) : q.delete(key));
    put('tour', state.tourId);
    put('region', state.regionId);
    put('zeit', state.period === 'pm' ? 'pm' : null);
    const changed = LAYER_ORDER.filter((name) => state.layers[name] !== DEFAULT_LAYERS[name]).map((name) => (state.layers[name] ? name : `-${name}`));
    put('layer', layersChosen && changed.length ? changed.join(',') : null);
    const text = q.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',');
    history.replaceState(null, '', `${location.pathname}${text ? `?${text}` : ''}${location.hash}`);
  }

  // ---------------------------------------------------------------- selection

  function selectTour(id, { fly = true } = {}) {
    const tour = tourById.get(id) ?? null;
    state.tourId = tour ? tour.id : null;
    if (state.flying) stopFlight();
    tours.setSelected(state.tourId);
    labels.setSelectedTour(state.tourId);
    if (!FIXTURE) {
      const box = tour ? tours.bounds(tour.id) : null;
      terrain.setDetail(box && {
        x0: box.x0 - DETAIL_MARGIN_M, z0: box.z0 - DETAIL_MARGIN_M, x1: box.x1 + DETAIL_MARGIN_M, z1: box.z1 + DETAIL_MARGIN_M,
      });
    }
    refreshCard();
    if (tour) loadTourWeather(tour);
    syncUrl();
    if (tour && fly) {
      renderNow(); // The opened card can change the screen area available to the route.
      rig.flyToPoints(tours.routePoints(tour.id), { inset: insets() });
    } else render();
  }

  function selectRegion(id, { fly = true } = {}) {
    const region = regionById.get(id) ?? null;
    state.regionId = region ? region.id : null;
    terrain.setHighlightRegion(region ? region.index : 0);
    syncUrl();
    if (region && fly) {
      renderNow();
      rig.flyToBox(region.bbox, { inset: insets(), pitchDeg: 52 });
    } else render();
  }

  function selectStation(id) {
    state.stationId = id ?? null;
    pins.setSelected(state.stationId);
    render();
  }

  let flight = null;
  function stopFlight() {
    flight?.stop();
    flight = null;
    state.flying = false;
  }
  function flyTour() {
    if (state.flying) {
      stopFlight();
      render();
      return;
    }
    if (!state.tourId) return;
    const mine = rig.flyAlong(tours.routePoints(state.tourId), { inset: insets() });
    flight = mine;
    state.flying = true;
    render();
    mine.done.then(() => {
      if (flight !== mine) return;
      flight = null;
      state.flying = false;
      render();
    });
  }

  function onAction(action) {
    switch (action?.type) {
      case 'refresh':
        refresh({ force: true });
        return;
      case 'layer':
        if (!(action.name in state.layers)) return;
        state.layers[action.name] = !!action.on;
        layersChosen = true;
        applyLayers();
        syncUrl();
        break;
      case 'period':
        state.period = action.period === 'pm' ? 'pm' : 'am';
        applyPeriod();
        syncUrl();
        break;
      case 'region':
        selectRegion(action.id);
        return;
      case 'tour':
        selectTour(action.id);
        return;
      case 'tour-hover':
        tours.setHover(action.id ?? null);
        return;
      case 'station':
        selectStation(action.id);
        return;
      case 'filter':
        state.filter = normalizeFilter(action.filter);
        break;
      case 'fly-tour':
        flyTour();
        return;
      case 'overview':
        stopFlight();
        state.stationId = null;
        pins.setSelected(null);
        selectRegion(null);
        selectTour(null, { fly: false });
        rig.flyTo(overviewView());
        return;
      default:
        console.warn('unknown action', action);
        return;
    }
    render();
  }

  // ---------------------------------------------------------------- live data

  const regionPoints = regions.map((region) => {
    const [lon, lat] = toLonLat(region.center[0], region.center[1]);
    return { id: region.id, lon: +lon.toFixed(4), lat: +lat.toFixed(4), ele_m: REGION_WEATHER_ELE_M };
  });
  const tourPoint = (tour) => {
    const at = tour.summit ?? tour.start;
    return { id: tour.id, lon: at.lon, lat: at.lat, ele_m: Math.round(tour.maxEle_m ?? at.ele_m) };
  };

  function setSource(name, result, usable) {
    const entry = state.sources[name];
    entry.fetchedAt = result.fetchedAt ?? null;
    entry.error = result.error ?? null;
    entry.state = usable ? (result.stale ? 'stale' : 'ok') : result.missing ? 'missing' : 'error';
  }

  /** Runs one source's normaliser; a broken payload marks that source as failed instead of stopping the app. */
  function guarded(name, result, apply) {
    try {
      apply();
    } catch (error) {
      console.error(name, error);
      setSource(name, { ...result, error: String(error?.message ?? error) }, false);
    }
    refreshCard();
    render();
  }

  function applyBulletin(result) {
    guarded('bulletin', result, () => {
      state.sources.bulletin.archive = result.archive === true;
      const set = result.value ? normalizeBulletin(result.value, regions) : null;
      data.bulletin = set;
      terrain.setBulletin(set ? packBulletin(set) : null);
      setSource('bulletin', result, !!set);
      // Out of season there is nothing to tint by danger: show the snow estimate instead.
      if (!layersChosen) {
        state.layers.schnee = !set;
        applyLayers();
      }
    });
  }

  function applyStations(result) {
    guarded('stations', result, () => {
      const stations = result.value ? normalizeStations(result.value, { regions, now: state.now }) : [];
      const model = stations.length ? fitSnow(stations, { now: state.now, regions }) : null;
      const skill = snowSkill(model, stations, { now: state.now });
      data.stations = stations;
      data.snowModel = model;
      data.snowSkill = skill;
      const pack = model ? packSnow(model, gridBounds(staticData.grid)) : null;
      if (pack) pack.strength = skill.strength;
      terrain.setSnow(pack);
      pins.setStations(stations);
      if (state.stationId && !stations.some((s) => s.id === state.stationId)) state.stationId = null;
      pins.setSelected(state.stationId);
      setSource('stations', result, !!result.value);
    });
  }

  function applyWeather(result) {
    guarded('weather', result, () => {
      const series = result.value ? normalizeWeather(result.value, regionPoints) : {};
      regionSeries = Object.fromEntries(Object.entries(series).filter(([, s]) => s));
      summarizeRegions();
      setSource('weather', result, Object.keys(regionSeries).length > 0);
    });
  }

  async function loadTourWeather(tour, { force = false, again = false } = {}) {
    if (!force && !again && tourSeries.has(tour.id)) return;
    const point = tourPoint(tour);
    const result = await source.weather([point], { force });
    try {
      const series = result.value ? normalizeWeather(result.value, [point])[point.id] : null;
      if (series) tourSeries.set(tour.id, series);
    } catch (error) {
      console.error('tour weather', error);
    }
    if (state.tourId === tour.id) {
      refreshCard();
      render();
    }
  }

  let refreshing = null;
  let lastRefresh = 0;
  /** `force` skips the cache ("Aktualisieren"); `quiet` keeps the shown states while it loads (background refresh). */
  function refresh({ force = false, quiet = false } = {}) {
    if (refreshing) return refreshing;
    if (!quiet) {
      for (const entry of Object.values(state.sources)) entry.state = 'loading';
      render();
    }
    const jobs = {
      bulletin: source.bulletin({ force }),
      stations: source.stations({ force }),
      weather: source.weather(regionPoints, { force }),
    };
    const run = async () => {
      if (FIXTURE) {
        // a recorded set is read at the moment it was recorded, so ages and "valid until" stay true
        const [stations, weather, bulletin] = await Promise.all([jobs.stations, jobs.weather, jobs.bulletin]);
        const taken = stations.fetchedAt ?? weather.fetchedAt ?? bulletin.fetchedAt;
        state.now = taken ? new Date(taken) : new Date();
      } else {
        state.now = new Date();
      }
      const tour = tourById.get(state.tourId);
      await Promise.all([
        jobs.stations.then(applyStations),
        jobs.bulletin.then(applyBulletin),
        jobs.weather.then(applyWeather),
        tour ? loadTourWeather(tour, { force, again: true }) : null,
      ]);
      // other tours' series are fetched again when their card opens
      for (const id of [...tourSeries.keys()]) if (id !== state.tourId) tourSeries.delete(id);
    };
    refreshing = run()
      .catch((error) => {
        console.error('refresh', error);
        errors.push(String(error?.message ?? error));
        ui.toast(S.app.refreshFailed);
      })
      .finally(() => {
        refreshing = null;
        lastRefresh = Date.now(); // also after a failure: the next try waits for the next interval
        render();
      });
    return refreshing;
  }

  // ---------------------------------------------------------------- pointer: hover readout, clicks

  const canvas = app.renderer.domElement;
  let pointer = null, down = null, hoverAt = 0, hoverKey = '';

  function setHover(next) {
    const key = next ? [Math.round(next.ele_m), Math.round(next.slopeDeg), Math.round(next.steepDeg), Math.round(next.aspectDeg / 5), next.regionIndex, next.inBavaria].join('|') : '';
    if (key === hoverKey) return;
    hoverKey = key;
    state.hover = next;
    render();
  }

  canvas.addEventListener('pointermove', (event) => { pointer = [event.clientX, event.clientY]; });
  canvas.addEventListener('pointerleave', () => {
    pointer = null;
    tours.setHover(null);
    container.classList.remove('skt-on-tour');
    setHover(null);
  });
  canvas.addEventListener('pointerdown', (event) => { down = [event.clientX, event.clientY]; });
  canvas.addEventListener('pointerup', (event) => {
    const start = down;
    down = null;
    if (!start || event.button > 0 || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5) return;
    if (pins.pick(event.clientX, event.clientY) !== null) return; // the pin layer reports its own click
    const id = tours.pick(event.clientX, event.clientY);
    if (id && id !== state.tourId) selectTour(id);
  });
  pins.onSelect((station) => {
    state.stationId = station?.id ?? null;
    render();
  });

  app.onFrame((dt, now) => {
    if (!pointer || down || rig.isFlying || now - hoverAt < HOVER_MS) return false;
    const [x, y] = pointer;
    pointer = null;
    hoverAt = now;
    const id = pins.hovered === null ? tours.pick(x, y) : null;
    tours.setHover(id);
    container.classList.toggle('skt-on-tour', id !== null);
    const hit = terrain.pick(x, y);
    const sample = hit ? terrain.sampleAt(hit.x, hit.z) : null;
    setHover(sample ? { ...sample, x: hit.x, z: hit.z } : null);
    return false;
  });

  // ---------------------------------------------------------------- start

  applyPeriod();
  applyLayers(false);
  renderNow(); // the panels exist from here on, so their insets are known

  const cam = (params.get('cam') ?? '').split(',').map(Number);
  const instant = PROBE || params.get('intro') === '0';
  if (state.regionId) selectRegion(state.regionId, { fly: false });
  if (state.tourId) selectTour(state.tourId, { fly: false });

  if (cam.length >= 3 && cam.slice(0, 3).every(Number.isFinite)) {
    const [lon, lat, distance, azimuthDeg = 0, pitchDeg = 45] = cam;
    const [x, z] = toModel(lon, lat);
    rig.setView({ target: [x, (heightAt(x, z) || 0) * app.exaggeration, z], distance, azimuthDeg, pitchDeg });
  } else if (state.tourId) {
    rig.setView(rig.viewOfRoute(tours.routePoints(state.tourId), { inset: insets() }));
  } else if (state.regionId) {
    rig.setView(rig.viewOfBox(regionById.get(state.regionId).bbox, { inset: insets(), pitchDeg: 52 }));
  } else if (instant) {
    rig.setView(overviewView());
  } else {
    rig.intro({ end: overviewView() });
  }
  loadingDone();

  if (staticData.issues.length) console.warn('static data', staticData.issues);

  // Keep "vor 5 Minuten", "gültig bis" and the weather's "now" honest while the page stays open,
  // and fetch again once the data is older than the cache keeps it.
  if (!FIXTURE) {
    const tick = () => {
      if (refreshing || document.hidden) return;
      if (Date.now() - lastRefresh > STALE_AFTER_MS) {
        refresh({ quiet: true });
        return;
      }
      state.now = new Date();
      summarizeRegions();
      refreshCard();
      render();
    };
    setInterval(tick, MINUTE_MS);
    document.addEventListener('visibilitychange', tick);
  }

  const ready = refresh();

  if (PROBE) {
    window.__app = {
      state, data, app, terrain, tours, labels, pins, rig, ui, source, errors,
      vm: () => lastVm,
      refresh,
      onAction,
      /** Terrain and data facts at a coordinate, as the map draws them. */
      sampleAt(lon, lat) {
        const [x, z] = toModel(lon, lat);
        const sample = terrain.sampleAt(x, z);
        if (!sample) return null;
        const region = regions.find((r) => r.index === sample.regionIndex) ?? null;
        const rb = region && data.bulletin ? data.bulletin.regions[region.id] : null;
        return {
          ...sample,
          regionId: region?.id ?? null,
          rating: rb ? { am: ratingAt(rb, 'am', sample.ele_m), pm: ratingAt(rb, 'pm', sample.ele_m) } : null,
          snow: data.snowModel ? snowAt(data.snowModel, x, z, sample.ele_m) : null,
        };
      },
    };
    ready.then(() => {
      renderNow();
      requestAnimationFrame(() => requestAnimationFrame(() => { document.title = `ready=1 errors=${errors.length}`; }));
    });
  }
}

main().catch((error) => {
  console.error(error);
  errors.push(String(error?.message ?? error));
  loadingFailed(error);
});
